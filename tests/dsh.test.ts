import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVIDENCE, MESSAGE, inboxChildren, realKata, unique, until, poll } from "./kata-fixture";
import { dshHost, type DshHost } from "./dsh-host";
import { quote } from "../core/shell-lex";
import * as dsh from "../plugins/dsh/kata";
import { shellOutcome } from "../plugins/dsh/host";
import { OPTIONS, resolveSettings } from "../plugins/dsh/settings";
import { nodePlatform } from "../plugins/dsh/node-host";
import { gate, listOfCall } from "../plugins/dsh/todo";
import type { Planner } from "../plugins/dsh/lead";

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
	const leaked = hosts.flatMap(host => host.errors);
	await Promise.all(hosts.splice(0).map(host => host.shutdown()));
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
		batch: async (fn: any) => fn({}), accepted: () => [], accept: async () => {},
		todo: async (op: string) => ({ text: "start failed", isError: op === "start", kata: { parent: "test#parent", phases: [{ tasks }] } }),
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
		id: "lead",
		batch: async (fn: any) => fn({}),
		accepted: () => accepted,
		accept: async (items: string[]) => { accepted = items; },
		todo: async (op: string, params: any) => {
			if (op === "append") tasks.push(...params.items.map((content: string) => ({ content, status: "pending", ref: "test#new" })));
			return { text: op === "start" ? "start failed" : "ok", isError: op === "start", kata: { parent: "test#parent", phases: [{ tasks: [...tasks] }] } };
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
	const build = Bun.spawnSync(["bun", "build", "./kata.ts", "--target=node", "--format=esm", `--outfile=${out}/kata.js`], { cwd: dir, stderr: "pipe" });
	expect(build.exitCode, build.stderr.toString()).toBe(0);
	const load = Bun.spawnSync(["node", "--input-type=module", "-e", `const m = await import(${JSON.stringify(`${out}/kata.js`)}); console.log(JSON.stringify({ name: m.name, inject: m.inject, apply: typeof m.apply }))`], { stderr: "pipe" });
	expect(load.exitCode, load.stderr.toString()).toBe(0);
	expect(JSON.parse(load.stdout.toString())).toEqual({ name: "kata", inject: ["subprocess", "storageDomain", "systemPrompt", "commands"], apply: "function" });
	// The dsh packages are type-only imports of the source (pinned in the root package.json); dsh provides the services at run time.
	expect(readFileSync(`${out}/kata.js`, "utf8")).not.toMatch(/(?:from|import|require)\s*\(?\s*["']@deepseek-ai\//);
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
	const { host, id } = await startLead({ ref: ticket });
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
	await host.callTool(id, "todo_write", { todos: [{ content: "Bad item", status: "pending", extra: true }] }, () => ({ error: "unknown key" }));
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
		const step = host.step(childId!);
		await Promise.resolve();
		await Promise.resolve();
		let settled = false;
		void step.then(() => { settled = true; });
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(settled).toBe(true);
		await step;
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
	records.set("garbage", "not a record");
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
	expect(records.get("garbage")).toBe("not a record");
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


test("the lead's first pre-step carries the plan", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Later step work", "pending"]));
	expect((await host.step(id)).join("\n")).toContain("Later step work");
});


test("a lead stopping with open work receives a reminder", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Finish this work", "in_progress"]));
	await host.turnStopping(id);
	expect(host.steers.map(entry => entry.message.content[0].text).join("\n")).toContain("Finish this work");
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
	host.ctx.storageDomain.open = async (spec: unknown) => {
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
	expect(kataLines()[0]).toContain("`executable` option or KATA_DSH_EXECUTABLE");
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
	expect(kataLines().filter(line => line.startsWith("[kata] todo gate: "))).toEqual(["[kata] todo gate: write failed"]);
	expect(readFileSync(debugFile, "utf8").split("\n").filter(line => line.includes("write failed")).length).toBeGreaterThanOrEqual(2);
});

test("an unknown option and an unreadable switch warn, and the ref guard and contract keep their defaults", () => {
	const typo = resolveSettings({ refguard: false, defaultproject: "vault" }, {});
	expect(typo.warnings).toEqual(["refguard is not an option; did you mean refGuard?", "defaultproject is not an option; did you mean defaultProject?"]);
	expect(typo.env("KATA_REF_GUARD")).toBeUndefined();
	expect(resolveSettings({ refGuard: "off" }, {}).env("KATA_REF_GUARD")).toBe("off");
	expect(resolveSettings({ nonsense: 1 }, {}).warnings).toEqual(["nonsense is not an option"]);
	expect(resolveSettings({ contract: "off" }, {})).toMatchObject({ contract: false, warnings: [] });
	expect(resolveSettings({ contract: "no" }, {}).contract).toBe(false);
	expect(resolveSettings({ contract: false }, {}).contract).toBe(false);
	expect(resolveSettings({ contract: "maybe" }, {})).toMatchObject({ contract: true, warnings: ['contract: "maybe" is not on or off; the default stays'] });
	expect(resolveSettings({ executable: 5, debugFile: ["x"] }, {}).warnings).toEqual(["executable must be text, not 5; it is ignored", 'debugFile must be text, not ["x"]; it is ignored']);
	expect(resolveSettings({}, {}).warnings).toEqual([]);
	// Every option the reference documents is known.
	expect(OPTIONS).toEqual(expect.arrayContaining(["executable", "ref", "defaultProject", "author", "teammate", "refGuard", "contract", "debugFile", "liveInbox", "todoTool", "subagentTool"]));
});

test("/kata status shows a warnings row only when the plugin row has a warning", async () => {
	const bad = await startLead({ refguard: false });
	expect(stderr).toContain("[kata] refguard is not an option; did you mean refGuard?");
	expect((await bad.host.runCommand(bad.id, "kata", "status")).text).toMatch(/^warnings {3}refguard is not an option; did you mean refGuard\?$/m);
	const good = await startLead();
	expect((await good.host.runCommand(good.id, "kata", "status")).text).not.toMatch(/^warnings/m);
});

test("a lead told its plan is told it again after its context is compacted or cleared, and not before", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Remember this plan", "pending"]));
	expect((await host.step(id)).join("\n")).toContain("Remember this plan");
	expect((await host.step(id)).join("\n")).not.toContain("Remember this plan");
	await host.compact(id);
	expect((await host.step(id)).join("\n")).toContain("Remember this plan");
	expect((await host.step(id)).join("\n")).not.toContain("Remember this plan");
	await host.clear(id);
	expect((await host.step(id)).join("\n")).toContain("Remember this plan");
	expect((await host.step(id)).join("\n")).not.toContain("Remember this plan");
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
