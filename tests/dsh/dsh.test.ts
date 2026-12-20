import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daemonWhoami, EVIDENCE, MESSAGE, finishes, inboxChildren, realKata, unique, until, poll } from "../support/kata-fixture";
import { internalFailure } from "../support/kata-errors";
import { kataWrapper } from "../support/kata-wrapper";
import { dshHost, savedLeads, type DshHost } from "./dsh-host";
import { quote } from "../../core/shell-lex";
import * as dsh from "../../plugins/dsh/src/kata";
import { createKataExec, shellOutcome } from "../../plugins/dsh/src/host";
import type { DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import { settingsOf } from "../../core/settings";
import { settingsOver } from "../support/core-settings";
import { nodePlatform } from "../../plugins/dsh/core/node-host";
import { LIMITS } from "../../plugins/dsh/core/limits";
import { listOfCall } from "../../plugins/dsh/src/todo";
import { PLUGIN_SETS } from "../../plugins/dsh/core/wording";

const PROJECT = "dshtest";
const AUTHOR = "dsh-builder";
const root = path.resolve(import.meta.dir, "../..");
const store = realKata({ prefix: "dsh", author: AUTHOR, project: PROJECT, adopt: true });
const { cwd, show, kata, sessionParents, commentsOf, binary, qref, sh } = store;

// The adapter's executable: the real binary, behind a wrapper that records every call.
const kataBehind = kataWrapper(store.scratch, { target: binary, name: "dsh-kata" });
const { kataCalls } = kataBehind, wrapper = kataBehind.path;

// What the plugin writes for the person goes to stderr; the tests read it and keep the run's own output clean.
const stderr: string[] = [];
const realError = console.error;
beforeEach(() => { stderr.length = 0; console.error = (...parts: unknown[]) => { stderr.push(parts.join(" ")); }; });

const hosts: DshHost[] = [];
// Every test also watches the process for a rejection nobody handled: dsh treats one as a fatal load failure and exits, so a plugin
// that leaks one ends the user's turn. The fake host records what the process reports; a leak lands in the test that raised it.
afterEach(async () => {
	// The teardown is part of what must not leak: errors are read after it ran.
	const all = hosts.splice(0);
	await Promise.all(all.map(host => host.shutdown()));
	const leaked = all.flatMap(host => host.errors);
	console.error = realError;
	kataBehind.reset();
	expect(leaked).toEqual([]);
});

async function startLead(config: Record<string, unknown> = {}, storage?: Map<string, Map<string, unknown>>) {
	const host = dshHost({ cwd, config: { executable: wrapper, debugFile: path.join(store.scratch, "dsh-debug.log"), ...config }, storage });
	hosts.push(host);
	await host.start(dsh);
	const id = `session-${unique()}`;
	await host.createLead(id);
	return { host, id };
}
// Shuts a host down inside its test, so what the teardown wrote or leaked is read there.
async function finish(host: DshHost) {
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	expect(host.errors).toEqual([]);
}
const todos = (...items: [string, string][]) => ({ todos: items.map(([content, status]) => ({ content, status })) });
async function planOf(id: string) {
	const [parent] = await sessionParents("dsh", id, true);
	const children = [...(await show(qref(parent))).children ?? []].sort((a: any, b: any) => Date.parse(a.created_at) - Date.parse(b.created_at));
	return { parent, children };
}
const close = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);

test("a refusal ends with the list that can be sent to dsh again, a blocked item as in_progress and a dropped one as completed", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Blocked", "in_progress"], ["Dropped", "pending"], ["Waiting", "pending"]));
	const [blocked, dropped] = (await planOf(id)).children;
	await kata(["meta", "set", qref(blocked), "todo.status", "blocked", "--json"]);
	await kata(["meta", "set", qref(blocked), "work.attention_msg", "Waiting", "--json"]);
	await kata(["close", qref(dropped), "--wontfix", "--message", "No longer needed: this fixture run drops the item to check the resend list.", "--json"]);
	const refused = await host.callTool(id, "todo_write", todos(["Blocked", "pending"], ["Dropped", "completed"], ["Waiting", "pending"]));
	expect(refused.denied).toContain(`"Blocked" is already started in Kata`);
	const resend = JSON.parse(refused.denied!.slice(refused.denied!.lastIndexOf("\n") + 1));
	expect(resend).toEqual(todos(["Blocked", "in_progress"], ["Dropped", "completed"], ["Waiting", "pending"]));
	expect(listOfCall(resend)).toBeDefined();
	expect((await host.callTool(id, "todo_write", resend)).denied).toBeUndefined();
});

test("a plan Kata fails to read for another reason than an outage is not reported as Kata being unreachable", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Kept", "pending"]));
	const run = await host.callTool(id, "todo_write", todos(["Kept", "pending"], ["More", "pending"]), async args => {
		kataBehind.refuse("show*", internalFailure("Kata agent identity changed"));
		return { value: { todos: args.todos }, text: "Updated todo list: 2 items." };
	});
	expect(run.text).toContain("dsh stored this list, but Kata could not read its plan, so nothing was written to Kata");
	expect(run.text).toContain("Kata agent identity changed");
	expect(run.text).toContain("The next todo_write reconciles it");
	expect(run.text).not.toContain("could not be reached");
});

test("resending a blocked item while adding work leaves the block in place", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Wait for review", "in_progress"]));
	const ref = qref((await planOf(id)).children[0]);
	await kata(["meta", "set", ref, "todo.status", "blocked", "--json"]);
	await kata(["meta", "set", ref, "work.attention_msg", "Waiting for review", "--json"]);
	const result = await host.callTool(id, "todo_write", todos(["Wait for review", "in_progress"], ["Other work", "pending"]));
	expect(result.denied).toBeUndefined();
	expect((await show(ref)).issue.metadata["todo.status"]).toBe("blocked");
});

test("an item appended before a later start failed cannot be left out of the next list", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Existing", "pending"]));
	kataBehind.refuse("claim*", internalFailure("start failed"));
	await host.callTool(id, "todo_write", todos(["Existing", "in_progress"], ["Added", "pending"]));
	kataBehind.refuse(undefined);
	const next = await host.callTool(id, "todo_write", todos(["Existing", "pending"]));
	expect(next.denied).toContain('"Added"');
	expect(next.denied).toContain("--wontfix");
});

test("the package dsh installs loads under Node from its built entry", () => {
	const dir = path.join(root, "plugins", "dsh");
	// The source alone does not load in Node: its imports have no extensions. The build is what dsh imports.
	const out = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "dsh-lib-"));
	const build = Bun.spawnSync(["bun", "build", "./src/kata.ts", "--target=node", "--format=esm", `--outfile=${out}/kata.js`], { cwd: dir, stderr: "pipe" });
	expect(build.exitCode, build.stderr.toString()).toBe(0);
	const load = Bun.spawnSync(["node", "--input-type=module", "-e", `const m = await import(${JSON.stringify(`${out}/kata.js`)}); console.log(JSON.stringify({ name: m.name, inject: m.inject, apply: typeof m.apply }))`], { stderr: "pipe" });
	expect(load.exitCode, load.stderr.toString()).toBe(0);
	expect(JSON.parse(load.stdout.toString())).toEqual({ name: "kata", inject: ["subprocess", "storageDomain", "systemPrompt", "commands", "agents"], apply: "function" });
	// The dsh packages are type-only imports of the source (pinned in the root package.json); dsh provides the services at run time.
	expect(readFileSync(`${out}/kata.js`, "utf8")).not.toMatch(/(?:from|import|require)\s*\(?\s*["']@deepseek-ai\//);
});

test("apply registers /kata with an input hint and the contract as a system-prompt section", async () => {
	const { host, id } = await startLead();
	expect(host.commands.get("kata")?.input?.hint).toBe("status | inbox | refresh");
	expect(host.sections.map(section => section.name)).toEqual(["kata:contract"]);
	// Kata's contract, as its agent-contract-hook prints it, comes first.
	expect(host.system(id)).toMatch(/^[\s\S]*kata quickstart[\s\S]*\n\nYour todo_write list is mirrored into Kata/);
	// What todo_write does in Kata goes with it: close first, then send the item completed.
	expect(host.system(id)).toContain("Close before completed: run kata close <ref> --done");
	const status = await host.runCommand(id, "kata", "status");
	expect(status.kind).toBe("success");
	expect(status.text).toMatch(/^attention\s+plugin$/m);
	expect((await host.runCommand(id, "kata", "unknown")).text).toContain("Usage: /kata");
	await host.childStarts(id, "command-child", "command-child", false);
	expect((await host.runCommand("command-child", "kata", "status")).text).toContain("main session only");
	await host.callTool(id, "todo_write", todos(["Refresh me", "pending"]));
	const before = kataCalls().length;
	expect((await host.runCommand(id, "kata", "refresh")).text).toContain("refreshed");
	expect(kataCalls().slice(before).some(call => call.startsWith("show"))).toBe(true);
	const disabled = await startLead({ liveInbox: false, contract: false });
	expect((await disabled.host.runCommand(disabled.id, "kata", "status")).text).toContain("live inbox off");
	expect(disabled.host.system(disabled.id)).toStartWith("Your todo_write list is mirrored into Kata");
	expect(disabled.host.system(disabled.id)).not.toContain("kata quickstart");
});

test("a command registration failure does not prevent the plugin from loading", async () => {
	const host = dshHost({ cwd, config: { executable: wrapper } });
	host.ctx.commands.register = () => { throw new Error("command unavailable"); };
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(`session-${unique()}`);
	expect(host.sections.map(section => section.name)).toContain("kata:contract");
});

test("Kata's attention hook is told a harness it accepts, never dsh", async () => {
	const ticket = `${PROJECT}#${await store.issue("Attention ticket")}`;
	// Attention starts for the session's KATA_REF issue, which the session's actor holds.
	await kata(["claim", ticket, "--json"]);
	const { id } = await startLead({ ref: ticket });
	await poll(async () => (await show(ticket)).issue.metadata?.["work.attention"], value => value === "ok", 8000).then(value => expect(value).toBe("ok"));
	const attention = kataCalls().filter(call => call.startsWith("agent-hook attention-native"));
	expect(attention.length).toBeGreaterThan(0);
	expect(attention.every(call => call.startsWith(`agent-hook attention-native pi `))).toBe(true);
	expect(attention.some(call => call.includes(`--session ${id}`))).toBe(true);
});

test("a lead derives a session inbox from a daemon-confirmed actor", async () => {
	const confirmed = kataWrapper(store.scratch, { target: binary, name: "dsh-confirmed-kata" });
	confirmed.answer("whoami*", daemonWhoami(AUTHOR));
	const { host, id } = await startLead({ executable: confirmed.path });
	const result = await host.callTool(id, "todo_write", todos(["Inbox work", "pending"]));
	expect(result.text).toMatch(/this session's Kata inbox is dsh-builder\/dsh-[^ ;]+/);
});

test("the first todo_write creates the automatic parent and its tasks, and the result names them", async () => {
	const { host, id } = await startLead();
	const run = await host.callTool(id, "todo_write", todos(["Write the parser", "pending"], ["Test the parser", "in_progress"]));
	expect(run.denied).toBeUndefined();
	const { parent, children } = await planOf(id);
	expect(parent.metadata["dsh.auto_parent"]).toBe(true);
	expect(children.map((c: any) => [c.title, c.metadata?.["todo.status"]])).toEqual([["Write the parser", "pending"], ["Test the parser", "in_progress"]]);
	expect(run.text).toContain("Updated todo list");
	expect(run.text).toContain(qref(parent));
	// The native tool recorded the list as sent.
	expect(host.todoWrites.get(id)).toEqual([todos(["Write the parser", "pending"], ["Test the parser", "in_progress"]).todos]);
});

test("a completed item is refused while its issue is open, and accepted once it is closed with evidence", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Ship it", "in_progress"]));
	const [task] = (await planOf(id)).children;
	const refused = await host.callTool(id, "todo_write", todos(["Ship it", "completed"]));
	expect(refused.denied).toContain(`"Ship it" is open in Kata as ${qref(task)}`);
	expect(refused.denied).toContain(`kata close ${qref(task)}`);
	expect(refused.executed).toBe(false);
	await close(qref(task));
	const accepted = await host.callTool(id, "todo_write", todos(["Ship it", "completed"]));
	expect(accepted.denied).toBeUndefined();
	expect(host.todoWrites.get(id)!.at(-1)).toEqual([{ content: "Ship it", status: "completed" }]);
});

test("a list dsh rejects itself writes nothing to Kata", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Twice", "pending"], [" Twice ", "pending"]), () => ({ error: "todos[1].content duplicates \"Twice\"" }));
	expect(await sessionParents("dsh", id, true)).toEqual([]);
	await host.callTool(id, "todo_write", { todos: [{ content: "Bad item", status: "pending", extra: true }] }, () => ({ error: "unknown key" }));
	expect(await sessionParents("dsh", id, true)).toEqual([]);
});

test("a list the user denies writes nothing to Kata, and a later allowed list does", async () => {
	const { host, id } = await startLead();
	host.setPreDecision("ask");
	host.setApproval("denied");
	const refused = await host.callTool(id, "todo_write", todos(["Denied work", "pending"]));
	expect(refused.denied).toBeTruthy();
	expect(await sessionParents("dsh", id, true)).toEqual([]);
	host.setApproval("allowed");
	expect((await host.callTool(id, "todo_write", todos(["Allowed work", "pending"]))).denied).toBeUndefined();
	expect((await planOf(id)).children.map((c: any) => c.title)).toEqual(["Allowed work"]);
	host.setPreDecision("allow");
});

test("a well-formed list whose tool body fails writes nothing to Kata", async () => {
	const { host, id } = await startLead();
	const run = await host.callTool(id, "todo_write", todos(["Two active", "in_progress"], ["Also active", "in_progress"]), () => ({ error: "only one item may be in_progress" }));
	expect(run.executed).toBe(true);
	expect(await sessionParents("dsh", id, true)).toEqual([]);
});

test("the plan is written to Kata after the tool body ran, and the result names it", async () => {
	const { host, id } = await startLead();
	let during: unknown[] | undefined;
	const run = await host.callTool(id, "todo_write", todos(["Written after", "pending"]), async args => {
		during = await sessionParents("dsh", id, true);
		return { value: { todos: args.todos }, text: "Updated todo list: 1 items." };
	});
	expect(during).toEqual([]);
	const { parent, children } = await planOf(id);
	expect(children.map((c: any) => c.title)).toEqual(["Written after"]);
	expect(run.text).toContain(qref(parent));
});

test("a list Kata cannot be reached for after the tool stored it says so, without claiming nothing changed", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Kept", "pending"]));
	const run = await host.callTool(id, "todo_write", todos(["Kept", "pending"], ["Lost write", "pending"]), async args => {
		kataBehind.kataDown();
		return { value: { todos: args.todos }, text: "Updated todo list: 2 items." };
	});
	kataBehind.kataDown(false);
	expect(run.text).toContain("dsh stored this list, but Kata could not be reached");
	expect(run.text).toContain("selected daemon is unavailable");
	expect(run.text).toContain("The next todo_write reconciles it");
	expect((await planOf(id)).children.map((c: any) => c.title)).toEqual(["Kept"]);
});

test("a list whose plan changed between the check and the write says Kata took none of it", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["First", "pending"]));
	const [first] = (await planOf(id)).children;
	const run = await host.callTool(id, "todo_write", todos(["First", "pending"], ["Second", "pending"]), async args => {
		await kata(["meta", "set", qref(first), "todo.status", "in_progress", "--json"]);
		return { value: { todos: args.todos }, text: "Updated todo list: 2 items." };
	});
	expect(run.text).toContain("dsh stored this list, but Kata took none of it");
	expect(run.text).toContain("The next todo_write reconciles it");
	expect(run.text).toContain(`"First" is already started in Kata`);
});

test("with Kata out of reach the list goes into a session-local plan, and nothing can be completed", async () => {
	const { host, id } = await startLead({ executable: path.join(store.scratch, "no-such-kata") });
	const run = await host.callTool(id, "todo_write", todos(["Unreachable", "in_progress"]));
	expect(run.denied).toBeUndefined();
	expect(run.text).toContain("Session-local plan");
	const done = await host.callTool(id, "todo_write", todos(["Unreachable", "completed"]));
	expect(done.denied).toContain(`"Unreachable" cannot be completed`);
});

test("a bash result reads its exit code from value, as dsh reports a failed command", () => {
	// Captured from dsh 0.2.3-alpha.4: `ls /nonexistent-dir`.
	expect(shellOutcome({ isError: false, value: { kind: "foreground", exitCode: 2, signal: null, timedOut: false, aborted: false } })).toEqual({ failed: true, exitCode: 2 });
	expect(shellOutcome({ isError: false, value: { kind: "foreground", exitCode: 0, signal: null, timedOut: false, aborted: false } })).toEqual({ failed: false, exitCode: 0 });
	expect(shellOutcome({ isError: false, value: { exitCode: 0, timedOut: true } }).failed).toBe(true);
	// No exit code proves nothing.
	expect(shellOutcome({ isError: false, value: { kind: "background" } })).toEqual({ failed: true, exitCode: null });
});

test("a subagent binds through dsh's catalog, gets its assignment, and is handed back from subagent/end", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId, denied } = await host.spawnSubagent(id, { prompt: "Plan item Count the files: run ls and report.", description: "Count the files", name: "counter" });
	expect(denied).toBeUndefined();
	const [assignment] = await host.step(childId!);
	expect(assignment).toContain("You are subagent counter. Your Kata issue is");
	expect(assignment).toContain(qref(task));
	// A later step carries no second copy.
	expect(await host.step(childId!, 2)).toEqual([]);
	await host.callTool(childId!, "send_message", { agent: "lead", message: "Counted 2 files with ls -A | wc -l." });
	await host.endSubagent(id, childId!, "completed", "Result sent to lead.");
	expect(host.system(childId!)).toBe("");
	await host.turnStopping(id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("Counted 2 files");
});

test("two subagents started together bind to their own items by name", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Echo alpha", "pending"], ["Echo beta", "pending"]));
	const [alpha, beta] = (await planOf(id)).children;
	await host.callTool(id, "subagent", { prompt: 'Work "Echo alpha".', description: "Echo alpha", name: "alpha-runner" }, async () => {
		await host.childStarts(id, "alpha-child", "alpha-runner");
		await host.spawnSubagent(id, { prompt: 'Work "Echo beta".', description: "Echo beta", name: "beta-runner" }, "beta-child");
		return { value: { name: "alpha-runner" }, text: "started" };
	});
	expect((await host.step("alpha-child"))[0]).toContain(qref(alpha));
	expect((await host.step("beta-child"))[0]).toContain(qref(beta));
});

test("a continued local child proceeds without waiting for a new binding", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Continue work", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Continue work".', description: "Continue work", name: "continuing" });
	await host.step(childId!);
	await host.endSubagent(id, childId!, "completed");
	await host.childStarts(id, childId!, "continuing");
	const original = nodePlatform.setTimer;
	let fireBindingTimeout: (() => void) | undefined;
	nodePlatform.setTimer = (fire, ms) => { fireBindingTimeout = fire; return original(fire, ms); };
	try {
		// The step takes back the exit the child's earlier run recorded (a few Kata calls); it never waits for the binding's timeout.
		expect(await finishes(host.step(childId!))).toBe(true);
	} finally {
		fireBindingTimeout?.();
		nodePlatform.setTimer = original;
	}
});

test("a repeated catalog name cannot bind a second child to an ambiguous name", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["First item", "pending"], ["Second item", "pending"]));
	const [task] = (await planOf(id)).children;
	const first = await host.spawnSubagent(id, { prompt: 'Work "First item".', description: "First item", name: "reused" });
	expect((await host.step(first.childId!))[0]).toContain(qref(task));
	const second = await host.spawnSubagent(id, { prompt: 'Work "Second item".', description: "Second item", name: "reused" });
	expect(await host.step(second.childId!)).toEqual([]);
});

test("a Kata task line creates and assigns a plan item for a subagent", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Existing work", "pending"]));
	const { childId, denied } = await host.spawnSubagent(id, { prompt: "Kata task: Inspect the parser", description: "Inspect parser", name: "inspector" });
	expect(denied).toBeUndefined();
	const task = (await planOf(id)).children.find((item: any) => item.title === "Inspect the parser");
	expect(task).toBeDefined();
	expect((await host.step(childId!))[0]).toContain(qref(task));
});

test("a subagent's Kata command without its teammate is refused with the exact command, which then runs", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Delegate the close", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Delegate the close".', description: "Delegate the close", name: "closer" });
	await host.step(childId!);
	const command = `kata comment ${qref(task)} --body ${quote("progress")}`;
	const refused = await host.callTool(childId!, "bash", { command, description: "comment" });
	expect(refused.denied).toContain("Run Kata as your teammate, with this exact command instead:");
	// The delegate types these itself, against its assignment's "no --as or KATA_AUTHOR": the refusal says they are the plugin's.
	expect(refused.denied).toContain(PLUGIN_SETS);
	const wanted = refused.denied!.split("\n").at(-1)!;
	expect(wanted).toContain("--teammate");
	expect((await host.callTool(childId!, "bash", { command: wanted, description: "comment" })).denied).toBeUndefined();
});

test("a spawn the plan refuses is denied before dsh starts a child", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Once only", "pending"]));
	expect((await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "first" })).denied).toBeUndefined();
	const again = await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "second" });
	expect(again.denied).toContain("Kata task: <title>");
});

test("a claim the plan keeps its parent against is told with the claim's own result, once, and not again with the next todo result", async () => {
	const other = `${PROJECT}#${await store.issue("Late claim")}`;
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Plan item", "pending"]));
	const claim = `kata claim ${other} --agent`;
	const ran = async () => ({ value: { kind: "foreground", exitCode: 0, signal: null, timedOut: false, aborted: false }, text: (await sh(claim)).stdout });
	const told = await host.callTool(id, "bash", { command: claim, cwd }, ran);
	expect(told.text).toMatch(new RegExp(`Kata: claimed ${other}\\. This session still adds todo_write items under \\S+\\. Start a fresh session and claim ${other} before the first todo_write to put new todo_write items there\\.`));
	expect((await host.callTool(id, "bash", { command: claim, cwd }, ran)).text).not.toContain("still adds");
	const next = await host.callTool(id, "todo_write", todos(["Plan item", "pending"], ["More", "pending"]));
	expect(next.text).not.toContain("not the plan parent");
	expect(next.text).not.toContain("still adds");
});

test("a resumed session restores its plan and restarts attention", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume attention")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ ref, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Survive a restart", "pending"]));
	await finish(host);
	kataBehind.forgetCalls();
	const again = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a restart", "in_progress"]))).denied).toBeUndefined();
	expect(((await show(ref)).children ?? []).map((c: any) => c.metadata?.["todo.status"])).toEqual(["in_progress"]);
	expect(await until(() => kataCalls().some(call => call.includes(`attention-native pi start --session ${id}`)))).toBe(true);
});

test("a stored record the plugin cannot read is skipped and counted, and the readable ones still resume", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume beside a bad record")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ ref, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Survive a bad neighbour", "pending"]));
	await finish(host);
	savedLeads(storage).set("garbage", { directory: 7 });
	stderr.length = 0;
	const again = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	expect(stderr.filter(line => line.includes("could not be read"))).toEqual([expect.stringContaining("1 saved session")]);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a bad neighbour", "in_progress"]))).denied).toBeUndefined();
});

test("a disposed session's end finishes before the plugin's teardown closes the store, and the session resumes its plan", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({}, storage);
	await host.callTool(id, "todo_write", todos(["Left open", "pending"]));
	host.dispose(id);
	await finish(host);
	const again = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Left open", "in_progress"]))).denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => [child.title, child.metadata?.["todo.status"]])).toEqual([["Left open", "in_progress"]]);
});

test("a started item cannot regress to pending and names a comment instead of a blocker", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Wait here", "in_progress"]));
	const result = await host.callTool(id, "todo_write", todos(["Wait here", "pending"]));
	expect(result.denied).toContain("keep it in_progress");
	expect(result.denied).toContain("kata comment");
	expect(result.denied).not.toContain("blocker");
});

test("external children do not claim tasks", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["External work", "pending"]));
	await host.callTool(id, "subagent", { prompt: 'Work "External work".', description: "External work", name: "external" }, async () => {
		await host.childStarts(id, "external-child", "external", false);
		return { value: { name: "external" }, text: "started" };
	});
	expect(await host.step("external-child")).toEqual([]);
	expect((await planOf(id)).children[0].metadata?.["todo.status"]).toBe("pending");
});

test("an ask decision still guards a write containing the current Kata ref", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Guard this", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	host.setPreDecision("ask");
	const result = await host.callTool(id, "write", { file_path: path.join(cwd, "guard.txt"), content: ref });
	expect(result.denied).toBeTruthy();
	const added = await host.callTool(id, "todo_write", todos(["Guard this", "pending"], ["Added", "pending"]));
	expect(added.denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => child.title)).toContain("Added");
	const refused = await host.callTool(id, "todo_write", todos(["Guard this", "completed"], ["Added", "pending"]));
	expect(refused.denied).toBeTruthy();
});

test("live inbox requests wake an idle lead through followup", async () => {
	const address = `${AUTHOR}/dsh-live`;
	process.env.KATA_INBOX_USER = address;
	const { host, id } = await startLead();
	const ref = await store.issue("Live dsh request");
	expect(await until(() => inboxChildren(cwd).length > 0)).toBe(true);
	await kata(["notify", ref, "--to", address, "--message", "dsh-live-ping", "--json"]);
	expect(await until(() => host.followups.length > 0)).toBe(true);
	expect(host.followups[0].agent).toBe(id);
	expect(JSON.stringify(host.followups[0].message.content)).toContain("dsh-live-ping");
	await host.shutdown();
	expect(await until(() => inboxChildren(cwd).length === 0)).toBe(true);
});


test("the lead's first pre-step after a compaction carries the plan", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Later step work", "pending"]));
	await host.compact(id);
	expect((await host.step(id)).join("\n")).toContain("Later step work");
});


// Sessions dsh stored when it exited, made by running them: `resumable` leads with an open item (ended, nothing owed) and `owing` leads
// whose subagent still held its item when the lead ended with Kata out of reach (the hand-back is owed to the next start).
async function leftBehind(count: { resumable?: number; owing?: number }) {
	const storage = new Map<string, Map<string, unknown>>();
	const children = new Map<string, string>();
	const ended = async (n: number, work: (host: DshHost, id: string) => Promise<void>, behind = wrapper) => {
		const host = dshHost({ cwd, config: { executable: behind, contract: false, liveInbox: false }, storage });
		hosts.push(host);
		await host.start(dsh);
		const ids = Array.from({ length: n }, () => `session-${unique()}`);
		await Promise.all(ids.map(async id => { await host.createLead(id); await work(host, id); }));
		// The sweep reads leads in storage order, the order of each lead's first save; setting up in parallel makes that the order Kata
		// answered in, so the lists returned follow it (callers index them).
		const order = [...storage.get("kata_dsh/leads")!.keys()];
		const place = (id: string) => { const at = order.indexOf(id); if (at < 0) throw new Error(`lead ${id} was never saved`); return at; };
		ids.sort((a, b) => place(a) - place(b));
		return { host, ids };
	};
	const resumable = await ended(count.resumable ?? 0, async (host, id) => { await host.callTool(id, "todo_write", todos(["Still open", "pending"])); });
	for (const id of resumable.ids) resumable.host.dispose(id);
	await finish(resumable.host);
	const down = kataWrapper(store.scratch, { target: binary, name: `dsh-owing-${unique()}` });
	const owing = await ended(count.owing ?? 0, async (host, id) => {
		await host.callTool(id, "todo_write", todos(["Held work", "pending"]));
		const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Held work".', description: "Held work", name: `worker${unique()}` });
		await host.step(childId!);
		children.set(id, childId!);
	}, down.path);
	const tasks = await Promise.all(owing.ids.map(async id => qref((await planOf(id)).children[0])));
	down.kataDown();
	for (const id of owing.ids) owing.host.dispose(id);
	await finish(owing.host);
	return { storage, resumable: resumable.ids, owing: owing.ids, tasks, children };
}
const statusOf = async (ref: string) => (await show(ref)).issue.status;
const heldBy = async (ref: string): Promise<string | undefined> => (await show(ref)).issue.owner;
const sweeping = async (storage: Map<string, Map<string, unknown>>, behind = wrapper, config: Record<string, unknown> = {}) => {
	const host = dshHost({ cwd, config: { executable: behind, contract: false, liveInbox: false, ...config }, storage });
	hosts.push(host);
	await host.start(dsh);
	await finish(host);
};

test("startup bounds the number of ended leads it retries", async () => {
	const { storage, tasks } = await leftBehind({ owing: 7 });
	expect(await Promise.all(tasks.map(heldBy))).toEqual(tasks.map(() => AUTHOR));
	await sweeping(storage);
	expect((await Promise.all(tasks.map(heldBy))).filter(owner => owner === undefined)).toHaveLength(5);
});

test("startup finishes the hand-backs owed beyond resumable-only leads", async () => {
	const { storage, tasks } = await leftBehind({ resumable: 5, owing: 1 });
	await sweeping(storage);
	expect(await heldBy(tasks[0])).toBeUndefined();
});

test("storage records are not changed before a failed put", async () => {
	const id = `lead-${unique()}`;
	const borrowed = { directory: store.cwd, entries: [], accepted: {} };
	const before = structuredClone(borrowed);
	const host = dshHost({ cwd: store.cwd, config: { executable: store.binary, liveInbox: false } });
	const open = host.ctx.storageDomain.open;
	host.ctx.storageDomain.open = async (spec: DomainSpec) => {
		const domain = await open(spec);
		const table = domain.table("leads");
		return { ...domain, table: () => ({ ...table, get: () => borrowed, put: async () => { throw new Error("write failed"); } }) };
	};
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Borrowed record", "pending"]));
	expect(borrowed).toEqual(before);
});

test("a finished delegate's accepted list is removed from the lead record", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: binary, liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	const id = `lead-${unique()}`;
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Delegate work", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Delegate work".', description: "Delegate work", name: "planner" });
	await host.step(childId!);
	await host.callTool(childId!, "todo_write", todos(["Child work", "pending"]));
	expect((savedLeads(storage).get(id) as any).accepted[childId!]).toEqual(["Child work"]);
	await host.endSubagent(id, childId!, "completed", "Finished planning.");
	expect((savedLeads(storage).get(id) as any).accepted[childId!]).toBeUndefined();
});

// A stub Kata for the start-line tests: `version --json` says what it is told, anything else fails with no output.
function stubKata(name: string, version: string): string {
	const file = path.join(store.scratch, name);
	writeFileSync(file, `#!/bin/bash\nif [ "$1" = version ]; then echo '{"kata_api_version":1,"version":"${version}"}'; exit 0; fi\nexit 1\n`);
	chmodSync(file, 0o755);
	return file;
}
const kataLines = () => stderr.filter(line => line.startsWith("[kata] "));
const withoutDebugFile = { debugFile: undefined };

test("a missing Kata executable writes one line that names the executable setting, once per process", async () => {
	const missing = path.join(store.scratch, "no-such-kata");
	const { host, id } = await startLead({ executable: missing, ...withoutDebugFile });
	// A second lead of the same process writes none, and neither does a tool call that cannot reach Kata.
	await host.createLead(`second-${unique()}`);
	await host.callTool(id, "todo_write", todos(["Offline work", "pending"]));
	await finish(host);
	const lines = kataLines().filter(line => line.includes("executable or KATA_DSH_EXECUTABLE"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain(missing);
});

test("a Kata below the minimum is named with both versions", async () => {
	const { host } = await startLead({ executable: stubKata("dsh-old-kata.sh", "0.23.0"), ...withoutDebugFile });
	await finish(host);
	expect(kataLines().filter(line => /Kata 0\.23\.0 is below the minimum 0\.\d+\.\d+/.test(line))).toHaveLength(1);
});

test("a working Kata writes only the ready line, and no line holds prompt or plan text", async () => {
	const { host, id } = await startLead({ ...withoutDebugFile });
	await host.callTool(id, "todo_write", todos(["Distinctive plan wording", "pending"]));
	await host.step(id);
	await host.turnStopping(id);
	await finish(host);
	expect(kataLines()).toHaveLength(1);
	expect(kataLines()[0]).toMatch(/^\[kata\] ready: workspace .* \(project dshtest\), kata \d/);
	expect(stderr.join("\n")).not.toContain("Distinctive plan wording");
});

test("a step that fails repeatedly writes one stderr line per step kind, and debugFile keeps every error", async () => {
	const debugFile = path.join(store.scratch, "dsh-step-debug.log");
	rmSync(debugFile, { force: true });
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false, debugFile } });
	host.ctx.storageDomain.open = async () => ({ table: () => ({ get: () => undefined, keys: () => [], put: async () => { throw new Error("write failed"); }, delete: async () => true }), close: async () => {} }) as any;
	hosts.push(host);
	await host.start(dsh);
	const id = `lead-${unique()}`;
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["First", "pending"]));
	await host.callTool(id, "todo_write", todos(["First", "pending"], ["Second", "pending"]));
	expect(kataLines().filter(line => line.startsWith("[kata] store: "))).toEqual(["[kata] store: write failed"]);
	expect(readFileSync(debugFile, "utf8").split("\n").filter(line => line.includes("write failed")).length).toBeGreaterThanOrEqual(2);
});

test("an unknown option and an unreadable switch warn, and the ref guard and contract keep their defaults", () => {
	const typo = settingsOver("dsh", { refguard: false, defaultproject: "vault" }, {});
	expect(typo.report().warnings).toEqual(["refguard is not an option; did you mean refGuard?", "defaultproject is not an option; did you mean defaultProject?"]);
	expect(typo.env("KATA_REF_GUARD")).toBeUndefined();
	expect(settingsOver("dsh", { refGuard: "off" }, {}).env("KATA_REF_GUARD")).toBe("off");
	expect(settingsOver("dsh", { nonsense: 1 }, {}).report().warnings).toEqual(["nonsense is not an option"]);
	expect(settingsOver("dsh", { contract: "off" }, {}).on("contract")).toBe(false);
	expect(settingsOver("dsh", { contract: "off" }, {}).report().warnings).toEqual([]);
	expect(settingsOver("dsh", { contract: "no" }, {}).on("contract")).toBe(false);
	expect(settingsOver("dsh", { contract: false }, {}).on("contract")).toBe(false);
	expect(settingsOver("dsh", { contract: "maybe" }, {}).on("contract")).toBe(true);
	expect(settingsOver("dsh", { contract: "maybe" }, {}).report().warnings).toEqual(['contract option "maybe" is not on/off; treated as on']);
	expect(settingsOver("dsh", { executable: 5, debugFile: ["x"] }, {}).report().warnings).toEqual(["executable must be text, not 5; it is ignored", 'debugFile must be text, not ["x"]; it is ignored']);
	expect(settingsOver("dsh", {}, {}).report().warnings).toEqual([]);
	// Every option the reference documents is known.
	expect(settingsOf("dsh").flatMap(setting => setting.hosts.dsh?.option ?? [])).toEqual(expect.arrayContaining(["executable", "ref", "defaultProject", "author", "teammate", "refGuard", "contract", "debugFile", "liveInbox"]));
});

test("/kata status shows a warnings row only when the plugin row has a warning", async () => {
	const bad = await startLead({ refguard: false });
	expect(stderr).toContain("[kata] refguard is not an option; did you mean refGuard?");
	expect((await bad.host.runCommand(bad.id, "kata", "status")).text).toMatch(/^warnings {3}refguard is not an option; did you mean refGuard\?$/m);
	const good = await startLead();
	expect((await good.host.runCommand(good.id, "kata", "status")).text).not.toMatch(/^warnings/m);
});

test("a lead told its plan is told it again after its context is compacted, and not before", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Remember this plan", "pending"]));
	expect((await host.step(id)).join("\n")).not.toContain("Remember this plan");
	await host.compact(id);
	expect((await host.step(id)).join("\n")).toContain("Remember this plan");
	expect((await host.step(id)).join("\n")).not.toContain("Remember this plan");
});

test("a plan Kata was too slow to give is sent once Kata answers, not counted as told", async () => {
	const kataSlow = slowKata("plan-slow", 0.7);
	const { host, id } = await startLead({ executable: kataSlow.executable, liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Slow plan item", "pending"]));
	await host.spawnSubagent(id, { prompt: 'Work the plan item "Slow plan item".', description: "Slow plan item", name: "slowpoke" });
	// The lead holds no record of the plan after a compaction, so its next step asks for it.
	await host.compact(id);
	kataSlow.slow();
	expect((await host.step(id)).join("\n")).not.toContain("Slow plan item");
	kataSlow.fast();
	// The step that gave up leaves its read running behind the slow Kata: a step after it ends carries the plan.
	const carried = await poll(async () => (await host.step(id)).join("\n"), text => text.includes("Slow plan item"), 10_000);
	expect(carried).toContain("Slow plan item");
	expect((await host.step(id)).join("\n")).not.toContain("Slow plan item");
});

test("a fresh lead's plan, carried by its todo result, is not sent again at the next step", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Told by the result", "pending"]));
	expect((await host.step(id)).join("\n")).not.toContain("Told by the result");
});

test("a compaction that failed re-sends nothing", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Keep this plan", "pending"]));
	await host.step(id);
	await host.compact(id, { message: "the summary model refused" });
	expect(await host.step(id)).toEqual([]);
});

test("a subagent's compaction re-sends its assignment, never the lead's plan", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Delegated work", "pending"]));
	await host.step(id);
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Delegated work".', description: "Delegated work", name: "worker" });
	expect((await host.step(childId!)).join("\n")).toContain(qref(task));
	expect(await host.step(childId!)).toEqual([]);
	await host.compact(childId!);
	expect((await host.step(childId!)).join("\n")).toContain(qref(task));
	expect((await host.step(id)).join("\n")).not.toContain("Delegated work");
});

test("a compaction nobody told the plan before sends nothing extra", async () => {
	const { host, id } = await startLead();
	await host.compact(id);
	expect(await host.step(id)).toEqual([]);
});

// The whole life of a lead and one subagent, against a Kata that is not there or never answers: nothing the plugin does may leave a
// rejection unhandled (the afterEach of this file fails the test when the process reports one).
async function lifecycle(host: DshHost, id: string, resumed: string): Promise<void> {
	await host.createLead(resumed, "resume");
	await host.step(id);
	await host.callTool(id, "todo_write", todos(["Walk the lifecycle", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Walk the lifecycle".', description: "Walk the lifecycle", name: "walker" });
	if (childId) await host.step(childId);
	await host.callTool(id, "bash", { command: "kata list", description: "list" });
	await host.runCommand(id, "kata", "status");
	await host.turnStopping(id);
	if (childId) await host.endSubagent(id, childId, "completed", "Done.");
	host.dispose(id);
	host.dispose(resumed);
	await finish(host);
}

test("the whole lifecycle leaks no rejection when the Kata executable is missing", async () => {
	const { storage, resumable } = await leftBehind({ resumable: 1, owing: 1 });
	const host = dshHost({ cwd, config: { executable: path.join(store.scratch, "no-such-kata"), liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	const id = `lead-${unique()}`;
	await host.createLead(id);
	await lifecycle(host, id, resumable[0]);
});

// Every wait the plugin has on Kata, cut short, so a Kata that never answers costs a test the waits' count, not their length.
async function withShortWaits(body: () => Promise<void>) {
	const limits = LIMITS as unknown as Record<string, number>, saved = { ...limits };
	for (const [key, value] of Object.entries(saved)) if (key.endsWith("Ms") && value > 300) limits[key] = 300;
	try { await body(); } finally { Object.assign(limits, saved); }
}

test("the whole lifecycle leaks no rejection when Kata answers only after its timeout", async () => {
	const { storage, resumable } = await leftBehind({ resumable: 1, owing: 1 });
	const hanging = path.join(store.scratch, "dsh-slow-kata.sh");
	writeFileSync(hanging, `#!/bin/bash\nexec sleep 20\n`);
	chmodSync(hanging, 0o755);
	await withShortWaits(async () => {
		const host = dshHost({ cwd, config: { executable: hanging, liveInbox: false }, storage });
		hosts.push(host);
		await host.start(dsh);
		// The lead's start returns within its waits for the bind and the contract however long Kata takes.
		const id = `lead-${unique()}`;
		expect(await finishes(host.createLead(id), 3_000)).toBe(true);
		await lifecycle(host, id, resumable[0]);
	});
}, 60_000);

// A Kata that answers each call after a pause while `slow()` is on, so a test slows one stretch of a run.
function slowKata(name: string, seconds: number) {
	const behind = kataWrapper(store.scratch, { target: binary, name });
	behind.slow(undefined);
	return { executable: behind.path, slow: () => behind.slow(seconds * 1000), fast: () => behind.slow(undefined) };
}

// The lead store with controls: saves of the session `only` (all, when unset) fail while `failing` is set, and wait for `gate` while it is set.
function controlStore(host: DshHost, only?: string) {
	const control: { failing: boolean; failed: number; gate?: Promise<void> } = { failing: false, failed: 0 };
	const open = host.ctx.storageDomain.open;
	host.ctx.storageDomain.open = async (spec: DomainSpec) => {
		const domain = await open(spec);
		const table = domain.table("leads");
		return { ...domain, table: () => ({ ...table, put: async (key: string, value: unknown) => {
			if (only !== undefined && key !== only) return table.put(key, value);
			await control.gate;
			if (control.failing) { control.failed++; throw new Error("write failed"); }
			return table.put(key, value);
		} }) };
	};
	return control;
}

test("a subagent's early message is not its report once it made a tool call after it", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Report the right thing", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Report the right thing".', description: "Report the right thing", name: "reporter" });
	await host.step(childId!);
	await host.callTool(childId!, "send_message", { agent: "lead", message: "EARLY-PROGRESS-NOTE" });
	await host.callTool(childId!, "bash", { command: "echo more work", description: "more" });
	await host.endSubagent(id, childId!, "completed", "FINAL-ANSWER-TEXT");
	await host.turnStopping(id);
	const comments = (await commentsOf(qref(task))).join("\n");
	expect(comments).toContain("FINAL-ANSWER-TEXT");
	expect(comments).not.toContain("EARLY-PROGRESS-NOTE");
});

test("a subagent's last message stays its report when no tool call came after it", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Report by message", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Report by message".', description: "Report by message", name: "messenger" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await host.callTool(childId!, "send_message", { agent: "lead", message: "HAND-BACK-MESSAGE" });
	await host.endSubagent(id, childId!, "completed", "Result sent to lead.");
	await host.turnStopping(id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("HAND-BACK-MESSAGE");
});

test("a subagent's long last message reaches Kata whole through the call's stdin", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Report at length", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Report at length".', description: "Report at length", name: "lengthy" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	const text = "r".repeat(50_000);
	await host.endSubagent(id, childId!, "completed", text);
	await host.turnStopping(id);
	const comments = (await commentsOf(qref(task))).join("\n");
	expect(comments).toContain(text);
	expect(comments).not.toContain("(cut at");
});

test("a child the lead continues after the lead's exit and resume is not waited for, and takes its assignment back", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Continue after exit", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Continue after exit".', description: "Continue after exit", name: "continued" });
	await first.host.step(childId!);
	// The first process exits with the child's issue assigned: the lead's end hands it back to the lead.
	await first.host.shutdown();
	hosts.splice(hosts.indexOf(first.host), 1);
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	await second.start(dsh);
	await second.createLead(first.id, "resume");
	await second.continueChild(first.id, childId!);
	// The step does not wait out the binding for a spawn call that never comes; the resumed lead's records are back, so it carries the assignment again.
	const step = second.step(childId!);
	expect(await finishes(step)).toBe(true);
	expect((await step).join("\n")).toContain("Your Kata issue is");
	expect((await show(qref(task))).issue.status).toBe("open");
});

test("a lead whose end was cut short in the middle is finished by the next start", async () => {
	const held = kataWrapper(store.scratch, { target: binary, name: "dsh-end-held" });
	const { host, id } = await startLead({ executable: held.path, liveInbox: false, contract: false });
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "pending"]));
	const { parent, children } = await planOf(id);
	await close(qref(children[0]));
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "completed"]));
	held.holdCalls("close");
	host.dispose(id);
	// The end is in the audit of the plan's parent: dsh's storage holds what the process leaves behind when it dies here.
	expect(await until(() => held.kataCalls().some(call => call.startsWith(`close ${qref(parent)}`)))).toBe(true);
	const died = new Map([...host.storage].map(([key, table]) => [key, new Map(structuredClone([...table]))]));
	held.releaseCalls();
	await finish(host);
	expect(await statusOf(qref(parent))).toBe("closed");
	await kata(["reopen", qref(parent), "--json"]);
	const next = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: died });
	hosts.push(next);
	await next.start(dsh);
	await finish(next);
	expect(await statusOf(qref(parent))).toBe("closed");
});

test("records that keep failing do not hold back the ended sessions behind them", async () => {
	const { storage, tasks } = await leftBehind({ owing: 7 });
	// Kata refuses every hand-back in the first start: five sessions are tried and keep their records.
	const outage = kataWrapper(store.scratch, { target: binary, name: "dsh-outage-for" });
	outage.refuse("unassign*");
	await sweeping(storage, outage.path);
	expect(await Promise.all(tasks.map(heldBy))).toEqual(tasks.map(() => AUTHOR));
	// The next start tries first the sessions it has not tried, so the last two are handed back whatever happens to the others.
	await sweeping(storage);
	const owners = await Promise.all(tasks.map(heldBy));
	expect(owners.slice(5)).toEqual([undefined, undefined]);
	expect(owners.filter(owner => owner === undefined)).toHaveLength(5);
}, 60_000);

test("a lead whose end could not save is gone, and a resume of its session starts a fresh one", async () => {
	const ref = `${PROJECT}#${await store.issue("End save failure")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	const control = controlStore(host);
	hosts.push(host);
	await host.start(dsh);
	const id = `session-${unique()}`;
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Survive a failed end save", "pending"]));
	const starts = () => kataCalls().filter(call => call.includes(`attention-native pi start --session ${id}`)).length;
	expect(await until(() => starts() === 1)).toBe(true);
	control.failing = true;
	host.dispose(id);
	// The end saves its mark and then its result; both fail.
	expect(await until(() => control.failed >= 2)).toBe(true);
	control.failing = false;
	await host.createLead(id, "resume");
	expect(await until(() => starts() === 2)).toBe(true);
});

test("a todo call that changed Kata is not refused because its list could not be saved", async () => {
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage: new Map() });
	const control = controlStore(host);
	hosts.push(host);
	await host.start(dsh);
	const id = `session-${unique()}`;
	await host.createLead(id);
	control.failing = true;
	const run = await host.callTool(id, "todo_write", todos(["Saved in Kata, not in dsh storage", "pending"]));
	expect(run.denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => child.title)).toEqual(["Saved in Kata, not in dsh storage"]);
});

test("a resume waits for the end of its own session and for no other", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	const first = `session-${unique()}`;
	const control = controlStore(host, first);
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(first);
	await host.callTool(first, "todo_write", todos(["Slow to end", "pending"]));
	let release!: () => void;
	control.gate = new Promise<void>(resolve => { release = resolve; });
	host.dispose(first);
	try { expect(await finishes(host.createLead(`session-${unique()}`, "resume"))).toBe(true); }
	finally { release(); }
});

test("a resume that waited while the plugin shut down builds no lead on the closed store", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume during shutdown")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	const id = `session-${unique()}`;
	const control = controlStore(host, id);
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Resume across shutdown", "pending"]));
	const starts = () => kataCalls().filter(call => call.includes(`attention-native pi start --session ${id}`)).length;
	expect(await until(() => starts() === 1)).toBe(true);
	let release!: () => void;
	control.gate = new Promise<void>(resolve => { release = resolve; });
	host.dispose(id);
	const resumed = host.createLead(id, "resume");
	const listed = host.nextAgentsList();
	const shutdown = host.shutdown();
	// The teardown lists the agents once it has marked itself closed; the end it waits for is held until then.
	await listed;
	release();
	await Promise.all([resumed, shutdown]);
	expect(starts()).toBe(1);
});

test("a spawn dsh refused after the plugin reserved its item leaves the item free", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Reserved then refused", "pending"]));
	host.setPreDecision("ask");
	host.setApproval("denied");
	const refused = await host.spawnSubagent(id, { prompt: 'Work "Reserved then refused".', description: "Reserved then refused", name: "first" });
	expect(refused.denied).toBeDefined();
	host.setPreDecision("allow");
	const again = await host.spawnSubagent(id, { prompt: 'Work "Reserved then refused".', description: "Reserved then refused", name: "second" });
	expect(again.denied).toBeUndefined();
}, 30_000);

test("a plugin that loads again under live sessions takes them up and does not end them", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Keep going across a reload", "pending"]));
	// The earlier instance goes. dsh keeps the session running and sends the new instance no `agent/created`.
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	const run = await second.callTool(first.id, "todo_write", todos(["Keep going across a reload", "in_progress"]));
	expect(run.denied).toBeUndefined();
	const { parent, children } = await planOf(first.id);
	expect(children.map((child: any) => child.metadata?.["todo.status"])).toEqual(["in_progress"]);
	// The sweep left the live session alone: its plan's parent is still open.
	expect(parent.status).toBe("open");
});

test("a subagent's message is not its report after a call dsh refused", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refused call after message", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Refused call after message".', description: "Refused call after message", name: "refused" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "echo first", description: "first" });
	await host.callTool(childId!, "send_message", { agent: "lead", message: "MESSAGE-BEFORE-REFUSED-CALL" });
	host.setPreDecision("deny");
	await host.callTool(childId!, "bash", { command: "echo refused", description: "refused" });
	host.setPreDecision("allow");
	await host.endSubagent(id, childId!, "completed", "ANSWER-AFTER-REFUSED-CALL");
	await host.turnStopping(id);
	const comments = (await commentsOf(qref(task))).join("\n");
	expect(comments).toContain("ANSWER-AFTER-REFUSED-CALL");
	expect(comments).not.toContain("MESSAGE-BEFORE-REFUSED-CALL");
});

test("a plugin that loads again takes up the running subagents of a live lead", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Child runs across a reload", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Child runs across a reload".', description: "Child runs across a reload", name: "survivor" });
	await first.host.step(childId!);
	// It has acted, so the core would hand its issue back with a note if it took the child for gone.
	await first.host.callTool(childId!, "bash", { command: "echo working", description: "work" });
	// The earlier instance goes; dsh keeps both sessions running.
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(childId!, first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	// Its Kata commands still carry its teammate: the call is refused with the exact command, as before the reload.
	const command = `kata comment ${qref(task)} --body ${quote("progress")}`;
	// The child was registered when the plugin loaded; its Kata commands are refused until they carry its teammate.
	const refused = await poll(() => second.callTool(childId!, "bash", { command, description: "comment" }), run => run.denied !== undefined, 15_000);
	expect(refused.denied).toContain("Run Kata as your teammate, with this exact command instead:");
	// The reload raised no alarm on the live child: no "exited without closing" note, no needs-human flag.
	const quiet = await show(qref(task));
	expect((quiet.comments ?? []).map((comment: any) => comment.body).join("\n")).not.toMatch(/without closing/);
	expect(quiet.issue.metadata?.["work.attention"]).not.toBe("needs-human");
	// Its end is recorded: its report reaches the issue.
	await second.endSubagent(first.id, childId!, "completed", "SURVIVOR-REPORT");
	await second.turnStopping(first.id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("SURVIVOR-REPORT");
}, 60_000);

test("at an exit dsh unloads the app's fiber, with its agents still listed: every lead ends, audit and parent close included", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Closed before the exit", "pending"]));
	const { parent, children } = await planOf(id);
	await close(qref(children[0]));
	await host.callTool(id, "todo_write", todos(["Closed before the exit", "completed"]));
	await finish(host);
	expect(await statusOf(qref(parent))).toBe("closed");
	// Nothing owed and nothing left to resume: no record is left for the next start to finish.
	expect(savedLeads(storage).size).toBe(0);
});

test("the sweep leaves a session alone that this process resumes", async () => {
	const { storage, tasks, owing, children } = await leftBehind({ owing: 2 });
	const [resumedTask, sweptTask] = tasks;
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage });
	hosts.push(host);
	// dsh still runs the resumed session's subagent when the plugin loads.
	host.live(children.get(owing[0])!, owing[0]);
	await host.start(dsh);
	// dsh creates the resumed session a little after it loads the plugin.
	await host.createLead(owing[0], "resume");
	// The teardown waits for the sweep and then leaves the running session as it is.
	await host.reload();
	hosts.splice(hosts.indexOf(host), 1);
	expect(host.errors).toEqual([]);
	expect(await heldBy(sweptTask)).toBeUndefined();
	expect(await heldBy(resumedTask)).toBe(AUTHOR);
});

test("a subagent that ended while the plugin was unloaded is ended when its lead is taken up", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Ends in the reload gap", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Ends in the reload gap".', description: "Ends in the reload gap", name: "gapchild" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.reload();
	// The child ends after the old instance unloaded and before the new one loads: no instance hears of it.
	await first.host.endSubagent(first.id, childId!, "completed", "GAP-REPORT");
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	expect(await poll(async () => { await second.turnStopping(first.id); return (await commentsOf(qref(task))).join("\n"); }, text => /gapchild/.test(text), 20_000)).toMatch(/gapchild/);
}, 60_000);

test("a new child's first step carries its assignment, however early the step comes", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["First step assignment", "pending"]));
	const childId = `child-${unique()}`;
	let early: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "First step assignment".', description: "First step assignment", name: "early" }, async () => {
		await host.childStarts(id, childId, "early");
		// The child's first step comes right at its start, before the lead's call has returned.
		early = host.step(childId);
		return { value: { name: "early" }, text: "started" };
	});
	expect((await early!).join("\n")).toContain("Your Kata issue is");
});

test("a child of the lead that started during another spawn is not held for that spawn's binding", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Spawn in flight", "pending"]));
	const other = `child-${unique()}`;
	let step: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "Spawn in flight".', description: "Spawn in flight", name: "inflight" }, async () => {
		await host.childStarts(id, `child-${unique()}`, "inflight");
		// A child of the same lead the plugin has no spawn for (a Workflow's agent, a continuation) starts while the call is in flight.
		await host.continueChild(id, other);
		step = host.step(other);
		return { value: { name: "inflight" }, text: "started" };
	});
	expect(await finishes(step!)).toBe(true);
});

test("a spawn dsh refused releases the lead's other children once no spawn is in flight", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refused in flight", "pending"], ["Succeeds in flight", "pending"]));
	// Call A reached dsh's approval, which has not answered yet.
	host.setPreDecision("ask");
	host.setApproval("denied");
	const { release, reached } = host.holdApproval();
	const refused = host.spawnSubagent(id, { prompt: 'Work "Refused in flight".', description: "Refused in flight", name: "refused" });
	await reached;
	host.setPreDecision("allow");
	// Call B succeeds, and an unrelated child of the lead starts meanwhile.
	const other = `child-${unique()}`;
	let step: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "Succeeds in flight".', description: "Succeeds in flight", name: "succeeds" }, async () => {
		await host.childStarts(id, `child-${unique()}`, "succeeds");
		await host.continueChild(id, other);
		step = host.step(other);
		return { value: { name: "succeeds" }, text: "started" };
	});
	// A is still in flight: the other child is held.
	expect(await finishes(step!, 500)).toBe(false);
	release();
	expect((await refused).denied).toBeDefined();
	expect(await finishes(step!)).toBe(true);
}, 60_000);

test("a child that ends while its lead is being taken up has its end recorded", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Ends during take-up", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Ends during take-up".', description: "Ends during take-up", name: "uptake" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(childId!, first.id);
	await second.start(dsh);
	// The child ends at once, before the lead's start has put its records back.
	await second.endSubagent(first.id, childId!, "completed", "UPTAKE-REPORT");
	await second.turnStopping(first.id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("UPTAKE-REPORT");
}, 60_000);

test("a child that ran a tool before the lead's exit gets its assignment again when the lead resumes and continues it", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Acted before the exit", "pending"]));
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Acted before the exit".', description: "Acted before the exit", name: "acted" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.shutdown();
	hosts.splice(hosts.indexOf(first.host), 1);
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	await second.start(dsh);
	await second.createLead(first.id, "resume");
	// dsh continues the child once the lead is back; createLead returns after the lead's delegate records are restored.
	await second.continueChild(first.id, childId!);
	expect((await second.step(childId!)).join("\n")).toContain("Your Kata issue is");
}, 60_000);

test("a lead stopping with open work is reminded, in what todo_write can do", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Add todo export", "in_progress"]));
	await host.turnStopping(id);
	const text = host.steers.map(entry => JSON.stringify(entry.message.content)).join("\n");
	expect(text).toContain("Add todo export");
	// todo_write cannot block or drop an item, and has no ops: the advice is the Kata commands and keeping the item in the list.
	expect(text).not.toMatch(/\b(block|drop)\b/i);
	expect(text).not.toMatch(/todo (op=|done|drop|append|rm|init|start|view)/);
	expect(text).toContain("--wontfix --message");
	expect(text).toContain("keep the remaining items in the list");
});

test("a Kata call still running when the plugin's teardown ends is killed, not left to its timeout", async () => {
	const hanging = path.join(store.scratch, "dsh-hang-forever.sh");
	writeFileSync(hanging, `#!/bin/bash\nexec sleep 30\n`);
	chmodSync(hanging, 0o755);
	const stop = new AbortController();
	const exec = createKataExec(dshHost({ cwd, config: {} }).ctx.subprocess as never, settingsOver("dsh", {}), stop.signal);
	const call = exec(hanging, ["list"], { cwd, timeout: 120_000 });
	stop.abort();
	expect(await finishes(call)).toBe(true);
	expect((await call).killed).toBe(true);
}, 15_000);

// The lead's note for a close that cites a test it never ran is owed only for a session dsh created (`startup`); one it resumed, or found running when the plugin loaded, ran things this plugin never saw.
test("a dsh lead that starts owes the note for a close citing a test it never ran, one dsh resumes does not", async () => {
	const noteOf = async (source: "startup" | "resume") => {
		const host = dshHost({ cwd, config: { executable: wrapper, debugFile: path.join(store.scratch, "dsh-debug.log") } });
		hosts.push(host);
		await host.start(dsh);
		const id = `session-${unique()}`;
		await host.createLead(id, source);
		await host.callTool(id, "todo_write", todos(["Cited test", "in_progress"]));
		await host.callTool(id, "bash", { command: "ls", description: "ls" });
		const closed = await host.callTool(id, "bash", { command: `kata close ${PROJECT}#9 --done --message '${MESSAGE}' --test 'bun test'`, description: "close" });
		const again = await host.callTool(id, "todo_write", todos(["Cited test", "in_progress"], ["More", "pending"]));
		return [closed.text, again.text, ...await host.step(id)].join("\n");
	};
	expect(await noteOf("startup")).toContain("cites test:bun test");
	expect(await noteOf("resume")).not.toContain("cites test:");
});
