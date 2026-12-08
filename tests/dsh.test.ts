import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVIDENCE, MESSAGE, inboxChildren, realKata, unique, until } from "./kata-fixture";
import { dshHost, type DshHost } from "./dsh-host";
import { quote } from "../core/shell-lex";
import * as dsh from "../plugins/dsh/kata";
import { DOMAIN, shellOutcome } from "../plugins/dsh/host";
import { ATTENTION_HARNESS } from "../plugins/dsh/settings";

const PROJECT = "dshtest";
const AUTHOR = "dsh-builder";
const root = path.resolve(import.meta.dir, "..");
const store = realKata({ prefix: "dsh", author: AUTHOR, project: PROJECT, adopt: true });
const { cwd, show, kata, sessionParents, commentsOf, binary } = store;

// The adapter's executable: the real binary, behind a wrapper that records every call.
const calls = path.join(store.scratch, "dsh-calls.log");
const wrapper = path.join(store.scratch, "dsh-kata.sh");
writeFileSync(wrapper, `#!/bin/bash\necho "$@" >> "${calls}"\nexec "${binary}" "$@"\n`);
chmodSync(wrapper, 0o755);
const kataCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);

const hosts: DshHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.shutdown())); rmSync(calls, { force: true }); });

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

test("the package dsh installs loads under Node from its built entry", () => {
	const dir = path.join(root, "plugins", "dsh");
	const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
	expect(manifest.main).toBe("./lib/kata.js");
	expect(manifest.exports["."]).toBe("./lib/kata.js");
	expect(manifest.dsh.bundle.patch).toBe("./cordis.patch.yml");
	expect(readFileSync(path.join(dir, "cordis.patch.yml"), "utf8")).toContain(`name: '${manifest.name}'`);
	expect(manifest.engines.dsh).toBe(">=0.2.3-alpha.3 <0.3.0");
	// The source alone does not load in Node: its imports have no extensions. The build is what dsh imports.
	const out = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "dsh-lib-"));
	const build = Bun.spawnSync(["bun", "build", "./kata.ts", "--target=node", "--format=esm", `--outfile=${out}/kata.js`], { cwd: dir, stderr: "pipe" });
	expect(build.exitCode, build.stderr.toString()).toBe(0);
	const load = Bun.spawnSync(["node", "--input-type=module", "-e", `const m = await import(${JSON.stringify(`${out}/kata.js`)}); console.log(JSON.stringify({ name: m.name, inject: m.inject, apply: typeof m.apply, version: m.PLUGIN_VERSION }))`], { stderr: "pipe" });
	expect(load.exitCode, load.stderr.toString()).toBe(0);
	expect(JSON.parse(load.stdout.toString())).toEqual({ name: "kata", inject: ["subprocess", "storageDomain", "systemPrompt", "commands"], apply: "function", version: manifest.version });
});

test("apply registers /kata with an input hint and the contract as a system-prompt section", async () => {
	const { host, id } = await startLead();
	expect(host.commands.get("kata").input.hint).toBe("status | inbox | refresh");
	expect(host.sections.map(section => section.name)).toEqual(["kata:contract"]);
	// Kata's contract, as its agent-contract-hook prints it, comes first.
	expect(host.system(id)).toMatch(/^[\s\S]*kata quickstart[\s\S]*\n\nYour todo_write list is mirrored into Kata/);
	// What todo_write does in Kata goes with it: close first, then send the item completed.
	expect(host.system(id)).toContain("Close before completed: run kata close <ref> --done");
	const status = await host.runCommand(id, "kata", "status");
	expect(status.kind).toBe("success");
	expect(status.text).toContain("attention");
	expect(status.text).toContain("plugin");
	expect((await host.runCommand(id, "kata", "unknown")).text).toBe("Usage: /kata [status|inbox|refresh]");
});

test("a command registration failure does not prevent the plugin from loading", async () => {
	const host = dshHost({ cwd, config: { executable: wrapper } });
	host.ctx.commands.register = () => { throw new Error("command unavailable"); };
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(`session-${unique()}`);
	expect(host.sections.map(section => section.name)).toContain("kata:contract");
});

test("a contract: false row leaves Kata's contract out and keeps the todo_write rules", async () => {
	const { host, id } = await startLead({ contract: false });
	expect(host.system(id)).toStartWith("Your todo_write list is mirrored into Kata");
	expect(host.system(id)).not.toContain("kata quickstart");
});

test("Kata's attention hook is told a harness it accepts, never dsh", async () => {
	expect(ATTENTION_HARNESS).toBe("pi");
	const ticket = `${PROJECT}#${await store.issue("Attention ticket")}`;
	// Attention starts for the session's KATA_REF issue, which the session's actor holds.
	await kata(["claim", ticket, "--json"]);
	const { host, id } = await startLead({ ref: ticket });
	await host.callTool(id, "todo_write", todos(["Attend", "pending"]));
	const attention = kataCalls().filter(call => call.startsWith("agent-hook attention-native"));
	expect(attention.length).toBeGreaterThan(0);
	expect(attention.every(call => call.startsWith(`agent-hook attention-native pi `))).toBe(true);
	expect(attention.some(call => call.includes(`--session ${id}`))).toBe(true);
});

test("a lead derives a session inbox from a daemon-confirmed actor, unless switched off", async () => {
	const confirmed = path.join(store.scratch, "dsh-confirmed-kata.sh");
	writeFileSync(confirmed, `#!/bin/bash\nif [ "$1" = whoami ]; then echo '{"actor":"${AUTHOR}","source":"daemon"}'; else exec "${binary}" "$@"; fi\n`);
	chmodSync(confirmed, 0o755);
	const previous = process.env.KATA_DSH_SESSION_INBOX;
	try {
		delete process.env.KATA_DSH_SESSION_INBOX;
		const enabled = await startLead({ executable: confirmed });
		const result = await enabled.host.callTool(enabled.id, "todo_write", todos(["Inbox work", "pending"]));
		expect(result.text).toMatch(/this session's Kata inbox is dsh-builder\/dsh-[^ ;]+/);
		process.env.KATA_DSH_SESSION_INBOX = "off";
		const disabled = await startLead({ executable: confirmed });
		const off = await disabled.host.callTool(disabled.id, "todo_write", todos(["Other work", "pending"]));
		expect(off.text).not.toContain("this session's Kata inbox is");
	} finally {
		if (previous === undefined) delete process.env.KATA_DSH_SESSION_INBOX; else process.env.KATA_DSH_SESSION_INBOX = previous;
	}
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
	expect(refused.denied).toContain(`"Ship it" is open in Kata as ${qref(task)}. Close it first, in your shell: kata close ${qref(task)}`);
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
	expect(refused.denied).toContain(`"Drop me" is missing from the list: keep it, or drop it in your shell first: kata close`);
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
	expect(await sessionParents("dsh", id, true)).toEqual([]);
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
	const a = await host.spawnSubagent(id, { prompt: 'Work the plan item "Echo alpha".', description: "Echo alpha", name: "alpha-runner" });
	const b = await host.spawnSubagent(id, { prompt: 'Work the plan item "Echo beta".', description: "Echo beta", name: "beta-runner" });
	expect((await host.step(a.childId!))[0]).toContain(qref(alpha));
	expect((await host.step(b.childId!))[0]).toContain(qref(beta));
});

test("a continued local child proceeds without waiting for a new binding", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Continue work", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Continue work".', description: "Continue work", name: "continuing" });
	await host.step(childId!);
	await host.endSubagent(id, childId!, "completed");
	await host.childStarts(id, childId!, "continuing");
	const began = Date.now();
	await host.step(childId!);
	expect(Date.now() - began).toBeLessThan(2000);
}, 20000);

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
	expect((await host.callTool(childId!, "bash", { command: `KATA_TEAMMATE=other ${wanted}`, description: "comment" })).denied).toContain("KATA_TEAMMATE");
});

test("a spawn the plan refuses is denied before dsh starts a child", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Once only", "pending"]));
	expect((await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "first" })).denied).toBeUndefined();
	const again = await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "second" });
	expect(again.denied).toBeTruthy();
});

test("the plan is saved in a version-1 storage domain and a resumed session goes on from it", async () => {
	expect(DOMAIN.name).toBe("kata_dsh");
	expect(DOMAIN.version).toBe(1);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({}, storage);
	await host.callTool(id, "todo_write", todos(["Survive a restart", "pending"]));
	const saved: any = storage.get("kata_dsh/leads")!.get(id);
	expect(saved.directory).toBe(cwd);
	expect(saved.accepted[id]).toEqual(["Survive a restart"]);
	await host.shutdown();
	const again = dshHost({ cwd, config: { executable: wrapper }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a restart", "in_progress"]))).denied).toBeUndefined();
	expect((await planOf(id)).children.map((c: any) => c.metadata?.["todo.status"])).toEqual(["in_progress"]);
});

test("a stored record the domain cannot read fails the plugin's start", async () => {
	const storage = new Map([["kata_dsh/leads", new Map<string, unknown>([["broken", { directory: 1 }]])]]);
	const host = dshHost({ cwd, config: { executable: wrapper }, storage });
	await expect(host.start(dsh)).rejects.toThrow("not a saved Kata lead");
});

test("a disposed session's end finishes before the plugin's teardown closes the store", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({}, storage);
	await host.callTool(id, "todo_write", todos(["Left open", "pending"]));
	host.dispose(id);
	await host.shutdown();
	hosts.splice(hosts.indexOf(host), 1);
	expect(host.errors).toEqual([]);
	// An open plan task keeps the session saved, flagged as ended.
	expect((storage.get("kata_dsh/leads")!.get(id) as any).ended).toBe(true);
});

test("/kata answers in the main session only", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Command check", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Command check".', description: "Command check", name: "cmd" });
	expect((await host.runCommand(childId!, "kata", "status")).text).toBe("/kata answers in the main session only.");
});


test("unknown todo item fields are left for native validation without Kata writes", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", { todos: [{ content: "Bad item", status: "pending", extra: true }] }, () => ({ error: "unknown key" }));
	expect(await sessionParents("dsh", id, true)).toEqual([]);
});

test("a started item cannot regress to pending and names a comment instead of a blocker", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Wait here", "in_progress"]));
	const result = await host.callTool(id, "todo_write", todos(["Wait here", "pending"]));
	expect(result.denied).toContain("keep it in_progress");
	expect(result.denied).toContain("kata comment");
	expect(result.denied).not.toContain("blocker");
});

test("external children do not claim tasks and ended children stop receiving assignments", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["External work", "pending"]));
	await host.callTool(id, "subagent", { prompt: 'Work "External work".', description: "External work", name: "external" }, async () => {
		await host.childStarts(id, "external-child", "external", false);
		return { value: { name: "external" }, text: "started" };
	});
	expect(await host.step("external-child")).toEqual([]);
	expect((await planOf(id)).children[0].metadata?.["todo.status"]).toBe("pending");
	await host.endSubagent(id, "external-child", "completed");
	expect(await host.step("external-child")).toEqual([]);
});

test("an ask decision still guards a write containing the current Kata ref", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Guard this", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	host.setPreDecision("ask");
	const result = await host.callTool(id, "write", { file_path: path.join(cwd, "guard.txt"), content: ref });
	expect(result.denied).toBeTruthy();
});

test("configured tool names gate todos and bind subagents", async () => {
	const { host, id } = await startLead({ todoTool: "tasks", subagentTool: "delegate" });
	await host.callTool(id, "tasks", todos(["Custom tools", "pending"]));
	const task = (await planOf(id)).children[0];
	await host.callTool(id, "delegate", { prompt: 'Work "Custom tools".', description: "Custom tools", name: "custom" }, async () => {
		await host.childStarts(id, "custom-child", "custom");
		return { value: { name: "custom" }, text: "started" };
	});
	expect((await host.step("custom-child"))[0]).toContain(qref(task));
});

test("refresh reloads the plan from Kata", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refresh me", "pending"]));
	const before = kataCalls().length;
	expect((await host.runCommand(id, "kata", "refresh")).text).toBe("Kata plan refreshed.");
	expect(kataCalls().length).toBeGreaterThan(before);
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
	expect(host.followups[0].message.content[0].text).toContain("dsh-live-ping");
	await host.shutdown();
	expect(await until(() => inboxChildren(cwd).length === 0)).toBe(true);
});


test("a later step gets the initial plan when earlier steps were skipped", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Later step work", "pending"]));
	expect((await host.step(id, 2)).join("\n")).toContain("Later step work");
});


test("a lead stopping with open work receives a reminder", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Finish this work", "in_progress"]));
	await host.turnStopping(id);
	expect(host.steers.map(entry => entry.message.content[0].text).join("\n")).toContain("Finish this work");
});

test("an ask decision still refuses completion of open work", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Ship it", "in_progress"]));
	host.setPreDecision("ask");
	const result = await host.callTool(id, "todo_write", todos(["Ship it", "completed"]));
	expect(result.denied).toBeTruthy();
	expect(host.todoWrites.get(id)).toHaveLength(1);
});

test("an ask decision mirrors a new item", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["A", "pending"]));
	host.setPreDecision("ask");
	const result = await host.callTool(id, "todo_write", todos(["A", "pending"], ["B", "pending"]));
	expect(result.denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => child.title)).toContain("B");
});

test("liveInbox false disables the live follower", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	expect((await host.runCommand(id, "kata", "status")).text).toContain("live inbox off");
});

test("a missing Kata executable does not stall lead creation", async () => {
	const host = dshHost({ cwd, config: { executable: path.join(store.scratch, "missing-kata"), liveInbox: false } });
	hosts.push(host);
	await host.start(dsh);
	const start = Date.now();
	await host.createLead(`missing-${unique()}`);
	expect(Date.now() - start).toBeLessThan(3000);
});

test("a swept ended lead restarts attention on resume", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const ref = `${PROJECT}#${await store.issue("Resume attention")}`;
	await kata(["claim", ref, "--json"]);
	const make = () => { const host = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage }); hosts.push(host); return host; };
	const id = `session-${unique()}`;
	const first = make();
	await first.start(dsh);
	await first.createLead(id);
	await first.callTool(id, "todo_write", { todos: [{ content: "Left open", status: "pending" }] });
	await first.shutdown();
	const swept = make();
	await swept.start(dsh);
	await swept.shutdown();
	writeFileSync(calls, "");
	const resumed = make();
	await resumed.start(dsh);
	await resumed.createLead(id, "resume");
	await resumed.callTool(id, "todo_write", { todos: [{ content: "Left open", status: "pending" }] });
	expect(kataCalls().some(call => call.includes(`attention-native pi start --session ${id}`))).toBe(true);
});

test("startup bounds the number of ended leads it retries", async () => {
	const records = new Map<string, unknown>();
	for (let i = 0; i < 30; i++) records.set(`ended-${i}`, { directory: cwd, entries: [], accepted: {}, ended: true });
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: new Map([["kata_dsh/leads", records]]) });
	hosts.push(host);
	await host.start(dsh);
	await host.shutdown();
	expect(kataCalls().length).toBeLessThan(30);
});
