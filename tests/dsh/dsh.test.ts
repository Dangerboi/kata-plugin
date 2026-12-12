import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVIDENCE, MESSAGE, inboxChildren, realKata, unique, until, poll } from "../support/kata-fixture";
import { dshHost, type DshHost } from "./dsh-host";
import { quote } from "../../core/shell-lex";
import * as dsh from "../../plugins/dsh/src/kata";
import { createKataExec, shellOutcome } from "../../plugins/dsh/src/host";
import type { DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import { settingsOf } from "../../core/settings";
import { settingsOver } from "../support/core-settings";
import { nodePlatform } from "../../plugins/dsh/core/node-host";
import { gate, listOfCall, storedButNotApplied, type Refusal } from "../../plugins/dsh/src/todo";
import type { Planner } from "../../plugins/dsh/src/lead";

const PROJECT = "dshtest";
const AUTHOR = "dsh-builder";
const root = path.resolve(import.meta.dir, "../..");
const store = realKata({ prefix: "dsh", author: AUTHOR, project: PROJECT, adopt: true });
const { cwd, show, kata, sessionParents, commentsOf, binary } = store;

// The adapter's executable: the real binary, behind a wrapper that records every call.
const calls = path.join(store.scratch, "dsh-calls.log");
const wrapper = path.join(store.scratch, "dsh-kata.sh");
const down = path.join(store.scratch, "dsh-down");
writeFileSync(wrapper, `#!/bin/bash\necho "$@" >> "${calls}"\nif [ -e "${down}" ]; then echo "kata is down" >&2; exit 7; fi\nexec "${binary}" "$@"\n`);
chmodSync(wrapper, 0o755);
const kataCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);

// What the plugin writes for the person goes to stderr; the tests read it and keep the run's own output clean.
const stderr: string[] = [];
const realError = console.error;
beforeEach(() => { stderr.length = 0; console.error = (...parts: unknown[]) => { stderr.push(parts.join(" ")); }; });

const hosts: DshHost[] = [];
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// Every test also watches the process for a rejection nobody handled: dsh treats one as a fatal load failure and exits, so a plugin
// that leaks one ends the user's turn. The fake host records what the process reports; a leak lands in the test that raised it.
afterEach(async () => {
	await pause(100);
	// The teardown is part of what must not leak: errors are read after it ran.
	const all = hosts.splice(0);
	await Promise.all(all.map(host => host.shutdown()));
	const leaked = all.flatMap(host => host.errors);
	console.error = realError;
	rmSync(calls, { force: true });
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
const todos = (...items: [string, string][]) => ({ todos: items.map(([content, status]) => ({ content, status })) });
const qref = (issue: any) => issue.qualified_id ?? `${PROJECT}#${issue.short_id}`;
async function planOf(id: string) {
	const [parent] = await sessionParents("dsh", id, true);
	const children = [...(await show(qref(parent))).children ?? []].sort((a: any, b: any) => Date.parse(a.created_at) - Date.parse(b.created_at));
	return { parent, children };
}
const close = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);

test("refusal plans can be sent to dsh after a block or drop", async () => {
	const tasks = [
		{ content: "Blocked", status: "blocked", blocker: "Waiting", ref: "test#blocked" },
		{ content: "Dropped", status: "abandoned", ref: "test#dropped" },
		{ content: "Duplicate", status: "pending", ref: "test#same" },
		{ content: "Duplicate", status: "pending", ref: "test#same" },
		{ content: "Start", status: "pending", ref: "test#start" },
	];
	const planner = {
		unstarted: new Set<string>(), batch: async (fn: any) => fn({}), refusal: async () => undefined, accepted: () => [], accept: async () => {},
		todo: async (op: string) => ({ text: "start failed", body: "start failed", told: [], notice: "start failed", ...op === "start" ? { failed: "error" as const } : {}, view: { parent: "test#parent", phases: [{ name: "Work", tasks }] } }),
	} as unknown as Planner;
	const blocked = { content: "Blocked", status: "in_progress" as const };
	const dropped = { content: "Dropped", status: "completed" as const };
	const duplicate = { content: "Duplicate", status: "pending" as const };
	const start = { content: "Start", status: "pending" as const };
	for (const items of [
		[{ ...blocked, status: "completed" as const }, dropped, duplicate, start],
		[blocked, dropped, { ...duplicate, status: "in_progress" as const }, start],
		[blocked, dropped, duplicate, { ...start, status: "in_progress" as const }],
	]) {
		const result = await gate(planner, items);
		expect("refusal" in result).toBe(true);
		const refusal = (result as { refusal: string }).refusal;
		const json = refusal.slice(refusal.lastIndexOf("\n") + 1);
		expect(listOfCall(JSON.parse(json))).toEqual([blocked, dropped, duplicate, start]);
	}
});

test("only an outage is reported as Kata being unreachable when the plan cannot be read", async () => {
	const failing = (failure: { notice: string; outage?: true }) => ({
		unstarted: new Set<string>(), batch: async (fn: any) => fn({}), accepted: () => [], accept: async () => {},
		todo: async () => ({ text: "read failed", failed: "error" as const, ...failure }),
	}) as unknown as Planner;
	const items = [{ content: "Anything", status: "pending" as const }];
	const refused = await gate(failing({ notice: "Kata agent identity changed" }), items);
	expect(refused).toMatchObject({ refusal: expect.stringContaining("Kata could not read the plan"), stage: "read" });
	expect("outage" in refused).toBe(false);
	const neutral = storedButNotApplied(refused as Refusal);
	expect(neutral).toContain("Kata could not read its plan");
	expect(neutral).toContain("Kata agent identity changed");
	expect(neutral).toContain("The next todo_write reconciles it");
	expect(neutral).not.toContain("changed nothing");
	expect(neutral).not.toContain("reached");
	const down = await gate(failing({ notice: "down", outage: true }), items);
	expect(down).toMatchObject({ outage: true });
	expect(storedButNotApplied(down as Refusal)).toContain("Kata could not be reached, so nothing was written to Kata (down)");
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

test("a successful append remains session-owned when a later start fails", async () => {
	let accepted = ["Existing"];
	const tasks = [{ content: "Existing", status: "pending", ref: "test#old" }];
	const planner = {
		id: "lead", unstarted: new Set<string>(),
		batch: async (fn: any) => fn({}),
		refusal: async () => undefined,
		accepted: () => accepted,
		accept: async (items: string[]) => { accepted = items; },
		todo: async (op: string, params: any) => {
			if (op === "append") tasks.push(...params.items.map((content: string) => ({ content, status: "pending", ref: "test#new" })));
			return { text: op === "start" ? "start failed" : "ok", body: op === "start" ? "start failed" : "ok", told: [], notice: "", ...op === "start" ? { failed: "error" as const } : {}, view: { parent: "test#parent", phases: [{ name: "Work", tasks: [...tasks] }] } };
		},
	} as unknown as Planner;
	await gate(planner, [{ content: "Existing", status: "in_progress" }, { content: "Added", status: "pending" }]);
	const next = await gate(planner, [{ content: "Existing", status: "pending" }]);
	expect("refusal" in next && next.refusal).toContain('"Added" is missing from the list: keep it, or drop it in your shell first');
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
	expect((await host.runCommand(id, "kata", "unknown")).text).toBe("Usage: /kata [status|inbox|refresh]");
	await host.childStarts(id, "command-child", "command-child", false);
	expect((await host.runCommand("command-child", "kata", "status")).text).toBe("/kata answers in the main session only.");
	await host.callTool(id, "todo_write", todos(["Refresh me", "pending"]));
	const before = kataCalls().length;
	expect((await host.runCommand(id, "kata", "refresh")).text).toBe("Kata plan refreshed.");
	expect(kataCalls().length).toBeGreaterThan(before);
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
	const confirmed = path.join(store.scratch, "dsh-confirmed-kata.sh");
	writeFileSync(confirmed, `#!/bin/bash\nif [ "$1" = whoami ]; then echo '{"actor":"${AUTHOR}","source":"daemon"}'; else exec "${binary}" "$@"; fi\n`);
	chmodSync(confirmed, 0o755);
	const { host, id } = await startLead({ executable: confirmed });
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
	expect(refused.denied).toContain(`"Ship it" is open in Kata as ${qref(task)}. Close it first: kata close ${qref(task)}`);
	expect(refused.executed).toBe(false);
	await close(qref(task));
	const accepted = await host.callTool(id, "todo_write", todos(["Ship it", "completed"]));
	expect(accepted.denied).toBeUndefined();
	expect(host.todoWrites.get(id)!.at(-1)).toEqual([{ content: "Ship it", status: "completed" }]);
});

test("a list that leaves out an open item is refused with the command that drops it", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Keep me", "pending"], ["Drop me", "pending"]));
	const refused = await host.callTool(id, "todo_write", todos(["Keep me", "pending"]));
	expect(refused.denied).toContain(`The new list leaves out tasks that are still open in Kata:\n- "Drop me"`);
	expect(refused.denied).toContain("--wontfix");
	const drop = (await planOf(id)).children.find((c: any) => c.title === "Drop me");
	await kata(["close", qref(drop), "--wontfix", "--message", "No longer needed: this fixture run drops the item to check the refusal goes away.", "--json"]);
	expect((await host.callTool(id, "todo_write", todos(["Keep me", "pending"]))).denied).toBeUndefined();
});

test("a list dsh rejects itself writes nothing to Kata", async () => {
	const { host, id } = await startLead();
	const before = kataCalls().length;
	await host.callTool(id, "todo_write", todos(["Twice", "pending"], [" Twice ", "pending"]), () => ({ error: "todos[1].content duplicates \"Twice\"" }));
	expect(kataCalls().slice(before).filter(call => call.startsWith("create"))).toEqual([]);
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
	const before = kataCalls().length;
	const run = await host.callTool(id, "todo_write", todos(["Two active", "in_progress"], ["Also active", "in_progress"]), () => ({ error: "only one item may be in_progress" }));
	expect(run.executed).toBe(true);
	expect(kataCalls().slice(before).filter(call => call.startsWith("create"))).toEqual([]);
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
		writeFileSync(down, "");
		return { value: { todos: args.todos }, text: "Updated todo list: 2 items." };
	});
	rmSync(down, { force: true });
	expect(run.text).toContain("dsh stored this list, but Kata could not be reached, so nothing was written to Kata");
	expect(run.text).toContain("kata is down");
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
	expect(run.text).not.toContain("Nothing was changed");
	expect(run.text).toContain("The next todo_write reconciles it");
	expect(run.text).toContain(`"First" is already started in Kata`);
});

test("with Kata out of reach the list goes into a session-local plan, and nothing can be completed", async () => {
	const { host, id } = await startLead({ executable: path.join(store.scratch, "no-such-kata") });
	const run = await host.callTool(id, "todo_write", todos(["Unreachable", "in_progress"]));
	expect(run.denied).toBeUndefined();
	expect(run.text).toContain("Session-local plan");
	const done = await host.callTool(id, "todo_write", todos(["Unreachable", "completed"]));
	expect(done.denied).toContain(`"Unreachable" cannot be completed while Kata is unreachable`);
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
		const step = host.step(childId!);
		expect(await Promise.race([step.then(() => "done"), pause(5_000).then(() => "waited")])).toBe("done");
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

test("a resumed session restores its plan and restarts attention", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume attention")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ ref, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Survive a restart", "pending"]));
	const saved: any = storage.get("kata_dsh/leads")!.get(id);
	expect(saved.directory).toBe(cwd);
	expect(saved.accepted[id]).toEqual(["Survive a restart"]);
	await host.shutdown();
	writeFileSync(calls, "");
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
	await host.shutdown();
	const records = storage.get("kata_dsh/leads")!;
	const future = { directory: cwd, accepted: {}, entries: [{ type: "custom", customType: "io.kata.dsh.state", data: { version: 2, sessionId: "future" } }], ended: true };
	records.set("garbage", { directory: 7 });
	records.set("future", future);
	// A record in the readable shape with fields this version does not know is still readable.
	records.set("extra", { directory: cwd, accepted: {}, entries: [], futureField: 1 });
	// One without `accepted` is not.
	records.set("no-accepted", { directory: cwd, entries: [] });
	stderr.length = 0;
	const again = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	expect(stderr.filter(line => line.includes("could not be read"))).toEqual(["[kata] 3 saved sessions could not be read; they will not resume"]);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a bad neighbour", "in_progress"]))).denied).toBeUndefined();
	await again.shutdown();
	// The records stay in storage as they were: a later version that can read them still can, and the restart pass did not end them.
	expect(records.get("garbage")).toEqual({ directory: 7 });
	expect(records.get("future")).toEqual(future);
	expect(records.get("no-accepted")).toEqual({ directory: cwd, entries: [] });
});

test("a disposed session's end finishes before the plugin's teardown closes the store", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({}, storage);
	await host.callTool(id, "todo_write", todos(["Left open", "pending"]));
	host.dispose(id);
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	// An open plan task keeps the session saved, flagged as ended.
	expect((storage.get("kata_dsh/leads")!.get(id) as any).ended).toBe(true);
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


test("a lead stopping with open work receives a reminder", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Finish this work", "in_progress"]));
	await host.turnStopping(id);
	expect(host.steers.map(entry => JSON.stringify(entry.message.content)).join("\n")).toContain("Finish this work");
});

test("startup bounds the number of ended leads it retries", async () => {
	const source = new Map<string, Map<string, unknown>>();
	const lead = await startLead({ liveInbox: false }, source);
	await lead.host.callTool(lead.id, "todo_write", todos(["Open sweep item", "pending"]));
	await lead.host.shutdown();
	await close(qref((await planOf(lead.id)).children[0]));
	const saved: any = source.get("kata_dsh/leads")!.get(lead.id);
	const ref = qref((await planOf(lead.id)).children[0]);
	saved.entries.find((entry: any) => entry.customType === "io.kata.dsh.state").data.pendingCloses = [[ref, { key: ref, message: MESSAGE, evidence: EVIDENCE, cwd }]];
	const records = new Map<string, unknown>();
	for (let i = 0; i < 7; i++) records.set(`ended-${i}`, structuredClone(saved));
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: new Map([["kata_dsh/leads", records]]) });
	hosts.push(host);
	await host.start(dsh);
	await host.shutdown();
	expect(records.size).toBe(2);
});

test("startup retries owed closes beyond resumable-only leads", async () => {
	const ref = `${PROJECT}#${await store.issue("Sweep owed close")}`;
	const records = new Map<string, unknown>();
	for (let i = 0; i < 5; i++) records.set(`resumable-${i}`, { directory: cwd, entries: [], accepted: {}, ended: true });
	records.set("owes-close", { directory: cwd, accepted: {}, ended: true, entries: [{ type: "custom", customType: "io.kata.dsh.state", data: {
		version: 1, sessionId: "owes-close", plan: { tasks: [] }, autoParents: [], retries: [],
		pendingCloses: [[ref, { key: ref, message: MESSAGE, evidence: EVIDENCE, cwd }]],
	} }] });
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: new Map([["kata_dsh/leads", records]]) });
	hosts.push(host);
	await host.start(dsh);
	await host.shutdown();
	expect((await show(ref)).issue.status).toBe("closed");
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
	expect((storage.get("kata_dsh/leads")!.get(id) as any).accepted[childId!]).toEqual(["Child work"]);
	await host.endSubagent(id, childId!, "completed", "Finished planning.");
	expect((storage.get("kata_dsh/leads")!.get(id) as any).accepted[childId!]).toBeUndefined();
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
	expect(await until(() => kataLines().length > 0)).toBe(true);
	await pause(200);
	expect(kataLines()).toHaveLength(1);
	expect(kataLines()[0]).toContain("executable or KATA_DSH_EXECUTABLE");
	expect(kataLines()[0]).toContain(missing);
	// A second lead of the same process writes none, and neither does a tool call that cannot reach Kata.
	await host.createLead(`second-${unique()}`);
	await host.callTool(id, "todo_write", todos(["Offline work", "pending"]));
	await pause(200);
	expect(kataLines()).toHaveLength(1);
});

test("a Kata below the minimum is named with both versions", async () => {
	await startLead({ executable: stubKata("dsh-old-kata.sh", "0.23.0"), ...withoutDebugFile });
	expect(await until(() => kataLines().length > 0)).toBe(true);
	await pause(200);
	expect(kataLines()).toHaveLength(1);
	expect(kataLines()[0]).toMatch(/Kata 0\.23\.0 is below the minimum 0\.\d+\.\d+/);
});

test("a working Kata writes only the ready line, and no line holds prompt or plan text", async () => {
	const { host, id } = await startLead({ ...withoutDebugFile });
	await host.callTool(id, "todo_write", todos(["Distinctive plan wording", "pending"]));
	await host.step(id);
	await host.turnStopping(id);
	expect(await until(() => kataLines().length > 0)).toBe(true);
	await pause(200);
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
	let carried = false;
	for (let tries = 0; tries < 40 && !carried; tries++) {
		carried = (await host.step(id)).join("\n").includes("Slow plan item");
		if (!carried) await new Promise(done => setTimeout(done, 250));
	}
	expect(carried).toBe(true);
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
async function lifecycle(host: DshHost, id: string, resumed: string): Promise<number> {
	const started = Date.now();
	await host.createLead(id);
	const startMs = Date.now() - started;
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
	await host.shutdown();
	return startMs;
}
const endedRecords = (ref = `${PROJECT}#1`) => new Map<string, Map<string, unknown>>([["kata_dsh/leads", new Map<string, unknown>([
	["resumed", { directory: cwd, entries: [], accepted: {}, ended: true }],
	["owes-close", { directory: cwd, accepted: {}, ended: true, entries: [{ type: "custom", customType: "io.kata.dsh.state", data: {
		version: 1, sessionId: "owes-close", plan: { tasks: [] }, autoParents: [], retries: [],
		pendingCloses: [[ref, { key: ref, message: MESSAGE, evidence: EVIDENCE, cwd }]],
	} }] }],
])]]);

test("the whole lifecycle leaks no rejection when the Kata executable is missing", async () => {
	const host = dshHost({ cwd, config: { executable: path.join(store.scratch, "no-such-kata"), liveInbox: false }, storage: endedRecords() });
	hosts.push(host);
	await host.start(dsh);
	await lifecycle(host, `lead-${unique()}`, "resumed");
});

test("the whole lifecycle leaks no rejection when Kata answers only after its timeout", async () => {
	const hanging = path.join(store.scratch, "dsh-slow-kata.sh");
	writeFileSync(hanging, `#!/bin/bash\nexec sleep 20\n`);
	chmodSync(hanging, 0o755);
	const host = dshHost({ cwd, config: { executable: hanging, liveInbox: false }, storage: endedRecords() });
	hosts.push(host);
	await host.start(dsh);
	// The lead's start returns within dsh's waits for the bind (10 s) and the contract (1 s) however long Kata takes.
	expect(await lifecycle(host, `lead-${unique()}`, "resumed")).toBeLessThan(10_000 + 1_000 + 3_000);
}, 240_000);

// A Kata that answers each call after a pause while its flag file exists, so a test slows one stretch of a run.
function slowKata(name: string, seconds: number) {
	const flag = path.join(store.scratch, `${name}.flag`);
	rmSync(flag, { force: true });
	const file = path.join(store.scratch, `${name}.sh`);
	writeFileSync(file, `#!/bin/bash\nif [ -e "${flag}" ]; then sleep ${seconds}; fi\nexec "${binary}" "$@"\n`);
	chmodSync(file, 0o755);
	return { executable: file, slow: () => writeFileSync(flag, ""), fast: () => rmSync(flag, { force: true }) };
}

// The lead store with controls: saves of the session `only` (all, when unset) fail while `failing` is set, and wait for `gate` while it is set.
function controlStore(host: DshHost, only?: string) {
	const control: { failing: boolean; gate?: Promise<void> } = { failing: false };
	const open = host.ctx.storageDomain.open;
	host.ctx.storageDomain.open = async (spec: DomainSpec) => {
		const domain = await open(spec);
		const table = domain.table("leads");
		return { ...domain, table: () => ({ ...table, put: async (key: string, value: unknown) => {
			if (only !== undefined && key !== only) return table.put(key, value);
			await control.gate;
			if (control.failing) throw new Error("write failed");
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

test("a subagent's long last message is posted whole as its report", async () => {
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

test("a child the lead continues after the lead's exit and resume is not waited for, and runs untracked", async () => {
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
	const started = Date.now();
	const messages = await second.step(childId!);
	// The step does not wait out the binding (24 s) for a spawn call that never comes, and carries no assignment: the issue went back
	// to the lead at the exit, so the resumed lead holds no record of the plain child to take up again.
	expect(Date.now() - started).toBeLessThan(8_000);
	expect(messages).toEqual([]);
	expect((await show(qref(task))).issue.status).toBe("open");
});

test("a lead stopped in the middle of its end is marked as ending before the end runs", async () => {
	const kataSlow = slowKata("end-order", 0.7);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ executable: kataSlow.executable, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Left in the middle", "pending"]));
	kataSlow.slow();
	host.dispose(id);
	// The end's Kata calls each take 0.7 s: the mark is there long before the first returns.
	expect(await until(() => (storage.get("kata_dsh/leads")!.get(id) as { ending?: boolean } | undefined)?.ending === true, 400)).toBe(true);
	kataSlow.fast();
});

test("a session's own unreadable record is neither overwritten nor deleted", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const id = `session-${unique()}`;
	const garbage = { directory: cwd, entries: "not entries", accepted: {} };
	storage.set("kata_dsh/leads", new Map<string, unknown>([[id, garbage]]));
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(id, "resume");
	await host.callTool(id, "todo_write", todos(["Plan beside a bad record", "pending"]));
	expect((await planOf(id)).children.map((child: any) => child.title)).toEqual(["Plan beside a bad record"]);
	host.dispose(id);
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	expect(storage.get("kata_dsh/leads")!.get(id)).toEqual(garbage);
	// What the session saved went beside it, so the new plan's state is not lost.
	const beside = storage.get("kata_dsh/leads")!.get(`${id}-fresh`) as { accepted: Record<string, string[]> };
	expect(beside.accepted[id]).toEqual(["Plan beside a bad record"]);
});

test("records that keep failing do not hold back the ended sessions behind them", async () => {
	const ref = `${PROJECT}#${await store.issue("Sweep rotation close")}`;
	// A Kata that is out of reach for the sessions that "never finish": their ends keep failing, and their records stay saved.
	const outage = path.join(store.scratch, "dsh-outage-for.sh");
	writeFileSync(outage, `#!/bin/bash\ncase "$*" in *nosuchissue*) echo "kata: daemon unavailable" >&2; exit 7;; esac\nexec "${binary}" "$@"\n`);
	chmodSync(outage, 0o755);
	const owing = (key: string, target: string) => ({ directory: cwd, accepted: {}, ended: true, entries: [{ type: "custom", customType: "io.kata.dsh.state", data: {
		version: 1, sessionId: key, plan: { tasks: [] }, autoParents: [], retries: [],
		pendingCloses: [[target, { key: target, message: MESSAGE, evidence: EVIDENCE, cwd }]],
	} }] });
	const records = new Map<string, unknown>();
	// Six that cannot finish sort before the one that can.
	for (let i = 0; i < 6; i++) records.set(`a-failing-${i}`, owing(`a-failing-${i}`, `${PROJECT}#nosuchissue${i}`));
	records.set("z-closable", owing("z-closable", ref));
	const storage = new Map([["kata_dsh/leads", records]]);
	for (let start = 0; start < 2; start++) {
		const host = dshHost({ cwd, config: { executable: outage, contract: false, liveInbox: false }, storage });
		hosts.push(host);
		await host.start(dsh);
		await host.shutdown();
		hosts.splice(hosts.indexOf(host), 1);
		if (start === 0) expect([...records.keys()].filter(key => key.startsWith("a-failing")).length).toBe(6);
	}
	expect((await show(ref)).issue.status).toBe("closed");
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
	await pause(1500);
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
	const started = Date.now();
	await host.createLead(`session-${unique()}`, "resume");
	expect(Date.now() - started).toBeLessThan(4_000);
	release();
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
	const shutdown = host.shutdown();
	await pause(200);
	release();
	await Promise.all([resumed, shutdown]);
	await pause(300);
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

test("a session killed in the audit of an end, with every item closed, is swept and its parent closed", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "pending"]));
	const { parent, children } = await planOf(id);
	await close(qref(children[0]));
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "completed"]));
	// What dsh's storage held when the process died: the lead's saves, and the mark of an end that started.
	const record = { ...structuredClone(storage.get("kata_dsh/leads")!.get(id) as object), ending: true };
	host.dispose(id);
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	expect((await show(qref(parent))).issue.status).toBe("closed");
	await kata(["reopen", qref(parent), "--json"]);
	const next = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: new Map([["kata_dsh/leads", new Map<string, unknown>([[id, record]])]]) });
	hosts.push(next);
	await next.start(dsh);
	expect(await poll(async () => (await show(qref(parent))).issue.status, status => status === "closed", 15_000)).toBe("closed");
}, 60_000);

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
	await pause(1500);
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
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	expect((await show(qref(parent))).issue.status).toBe("closed");
	// Nothing owed and nothing left to resume: no record is left for the next start to finish.
	expect(storage.get("kata_dsh/leads")!.size).toBe(0);
});

test("the sweep leaves a session alone that this process resumes", async () => {
	const ref = `${PROJECT}#${await store.issue("Resumed not swept")}`;
	const id = `session-${unique()}`;
	const record = { directory: cwd, accepted: {}, ended: true, entries: [{ type: "custom", customType: "io.kata.dsh.state", data: {
		version: 1, sessionId: id, plan: { tasks: [] }, autoParents: [], retries: [],
		pendingCloses: [[ref, { key: ref, message: MESSAGE, evidence: EVIDENCE, cwd }]],
	} }] };
	const storage = new Map([["kata_dsh/leads", new Map<string, unknown>([[id, record]])]]);
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	// dsh creates the resumed session a little after it loads the plugin.
	await pause(400);
	// A sweep that had taken the session would have ended it by now and run the close it owes.
	expect((await show(ref)).issue.status).toBe("open");
	await host.createLead(id, "resume");
	await pause(500);
	expect((storage.get("kata_dsh/leads")!.get(id) as { ended?: boolean } | undefined)?.ended).toBeUndefined();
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
	await pause(1500);
	await second.turnStopping(first.id);
	expect(await poll(async () => (await commentsOf(qref(task))).join("\n"), text => /gapchild/.test(text), 20_000)).toMatch(/gapchild/);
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
	const started = Date.now();
	await step;
	expect(Date.now() - started).toBeLessThan(8_000);
});

test("a spawn dsh refused releases the lead's other children once no spawn is in flight", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refused in flight", "pending"], ["Succeeds in flight", "pending"]));
	// Call A reached dsh's approval, which has not answered yet.
	host.setPreDecision("ask");
	host.setApproval("denied");
	const release = host.holdApproval();
	const refused = host.spawnSubagent(id, { prompt: 'Work "Refused in flight".', description: "Refused in flight", name: "refused" });
	await pause(1500);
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
	expect(await Promise.race([step!.then(() => "done"), pause(500).then(() => "held")])).toBe("held");
	release();
	expect((await refused).denied).toBeDefined();
	const started = Date.now();
	await step;
	expect(Date.now() - started).toBeLessThan(8_000);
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
	// dsh continues the child some time after the lead is back, once the lead's records are in.
	await pause(1000);
	await second.continueChild(first.id, childId!);
	expect((await second.step(childId!)).join("\n")).toContain("Your Kata issue is");
}, 60_000);

test("dsh's stop reminder names only what todo_write can do, and leaves an item title with 'todo' alone", async () => {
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
	await pause(300);
	const started = Date.now();
	stop.abort();
	expect((await call).killed).toBe(true);
	expect(Date.now() - started).toBeLessThan(5000);
}, 15_000);
