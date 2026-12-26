import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daemonWhoami, MESSAGE, finishes, inboxChildren, unique, until, poll } from "../support/kata-fixture";
import { internalFailure } from "../support/kata-errors";
import { kataWrapper } from "../support/kata-wrapper";
import { dshHost } from "./dsh-host";
import * as dsh from "../../plugins/dsh/src/kata";
import { createKataExec, shellOutcome } from "../../plugins/dsh/src/host";
import { settingsOf } from "../../core/settings";
import { quote } from "../../core/shell-lex";
import { settingsOver } from "../support/core-settings";
import { listOfCall } from "../../plugins/dsh/src/todo";
import { dshFixture, PROJECT, AUTHOR, todos } from "./dsh-fixture";

// The dsh plugin's todo_write mirroring, commands, start-up lines, compaction and reminders.
const { store, cwd, show, kata, sessionParents, binary, qref, sh, kataBehind, kataCalls, wrapper, stderr, hosts, startLead, finish, planOf, close } = dshFixture();
const root = path.resolve(import.meta.dir, "../..");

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
	expect(JSON.parse(load.stdout.toString())).toEqual({ name: "kata", inject: ["subprocess", "storageDomain", "systemPrompt", "commands", "agents", "tools"], apply: "function" });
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

test("a lead that ends leaves the attention marker to another lead of the process on the same ref", async () => {
	const ticket = `${PROJECT}#${await store.issue("Shared attention ticket")}`;
	await kata(["claim", ticket, "--json"]);
	const { host, id } = await startLead({ ref: ticket });
	const other = `session-${unique()}`;
	await host.createLead(other);
	const marker = process.env.KATA_ATTENTION_HOST;
	expect(marker).toBeDefined();
	// A lead's marker is withdrawn before its end is called.
	const ended = (session: string) => until(() => kataCalls().some(call => call.startsWith("agent-hook attention-native pi end ") && call.includes(`--session ${session} `)));
	host.dispose(other);
	expect(await ended(other)).toBe(true);
	expect(process.env.KATA_ATTENTION_HOST).toBe(marker);
	host.dispose(id);
	expect(await ended(id)).toBe(true);
	expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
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

test("a completed item whose task a person reopened is told as reopened before any close command", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Ship it again", "in_progress"], ["Keep open", "pending"]));
	const task = (await planOf(id)).children.find((c: any) => c.title === "Ship it again");
	await close(qref(task));
	expect((await host.callTool(id, "todo_write", todos(["Ship it again", "completed"], ["Keep open", "pending"]))).denied).toBeUndefined();
	await kata(["reopen", qref(task), "--json"]);
	const refused = await host.callTool(id, "todo_write", todos(["Ship it again", "completed"], ["Keep open", "pending"]));
	expect(refused.denied).toContain("was reopened in Kata");
	expect(refused.denied).toContain("in_progress");
	expect(refused.denied).not.toContain("is open in Kata as");
	expect((await host.callTool(id, "todo_write", todos(["Ship it again", "in_progress"], ["Keep open", "pending"]))).denied).toBeUndefined();
});

test("a completed item standing for a dropped task that a person reopened is told as reopened after its drop", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Set it aside", "pending"], ["Keep going", "pending"]));
	const task = (await planOf(id)).children.find((c: any) => c.title === "Set it aside");
	await kata(["close", qref(task), "--wontfix", "--message", "Closed by the test as dropped, before a person reopens the issue again.", "--json"]);
	expect((await host.callTool(id, "todo_write", todos(["Set it aside", "completed"], ["Keep going", "pending"]))).denied).toBeUndefined();
	await kata(["reopen", qref(task), "--json"]);
	const refused = await host.callTool(id, "todo_write", todos(["Set it aside", "completed"], ["Keep going", "pending"]));
	expect(refused.denied).toContain("after it was dropped");
	expect(refused.denied).toContain("in_progress");
	expect(refused.denied).not.toContain("is open in Kata as");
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

test("a persistent shell's result reads its exit code from the last line of its text only", () => {
	const outcome = (value: string) => shellOutcome({ isError: false, value });
	const printed = "[Command finished with exit code 0]";
	expect(outcome(printed)).toEqual({ failed: false, exitCode: 0 });
	expect(outcome("boom\n[Command finished with exit code 2]")).toEqual({ failed: true, exitCode: 2 });
	// The command printed the line itself, then failed, or ran out of time.
	expect(outcome(`${printed}\n[Command finished with exit code 1]`)).toEqual({ failed: true, exitCode: 1 });
	expect(outcome(`Your command timed out after 300 seconds or experienced an OOM error. Below is partial output:\n${printed}\n[Command timed out or OOM]\nThe persistent bash shell was reset; the next bash call starts from the workspace with a fresh current directory and environment.`)).toEqual({ failed: true, exitCode: null });
});

// `dsh-tool-bash-persistent`'s result for a command that finished: a string, which names no folder.
const persistentRan = (output: string, exitCode = 0) => {
	const value = `${output ? `${output}\n` : ""}[Command finished with exit code ${exitCode}]`;
	return { value, text: value };
};
// Its result for a command that ran out of time, after which the next call opens a new shell.
const persistentTimedOut = () => {
	const value = "Your command timed out after 300 seconds or experienced an OOM error. Below is partial output:\n[Command timed out or OOM]\nThe persistent bash shell was reset; the next bash call starts from the workspace with a fresh current directory and environment.";
	return { value, text: value };
};

test("a claim of a qualified ref in the persistent shell makes it the plan parent", async () => {
	const ref = `${PROJECT}#${await store.issue("Claimed in the persistent shell")}`;
	const { host, id } = await startLead({ liveInbox: false });
	const claim = `kata claim ${ref} --agent`;
	await host.callTool(id, "bash", { command: claim }, async () => persistentRan((await sh(claim)).stdout));
	await host.callTool(id, "todo_write", todos(["Step under the claim", "pending"]));
	expect((await show(ref)).children).toHaveLength(1);
});

// What happens to a lead's persistent shell before it claims, and the folder the claim is then read in: the session's first one, or the one dsh moved it to.
for (const [form, before, shellIn] of [
	["opened after dsh moved the session", [], "moved"],
	["opened before dsh moved the session", ["run"], "first"],
	["opened by a call the session moved under while it waited for approval", ["approved"], "moved"],
	["opened again after a timeout that followed the move", ["run", "move", "timeout"], "moved"],
	["opened again after a call aborted while it ran", ["run", "move", "aborted"], "moved"],
	["opened again after a call that failed", ["run", "move", "failed"], "moved"],
	["opened by a command the session moved under while it ran", ["run while moving"], "first"],
	["beside a subagent's own shell", ["run", "move", "subagent timeout"], "first"],
	["opened again after another listener threw", ["run", "move", "thrown"], "moved"],
	["opened again after dsh loaded the tool again", ["run", "move", "reloaded"], "moved"],
	["kept across a call to a hidden tool", ["run", "move", "hidden"], "first"],
	["kept across a refused call", ["run", "move", "refused"], "first"],
	["kept across a call cancelled before it ran", ["run", "move", "cancelled"], "first"],
	["kept across a call cancelled as dsh dispatched it", ["run", "move", "cancelled at dispatch"], "first"],
	["kept across an empty command", ["run", "move", "empty"], "first"],
	["of a session that ended and resumed", ["run", "move", "ended"], "moved"],
] as const) test(`a bare claim in a persistent shell ${form} is looked up in that shell's folder`, async () => {
	const project = `dshshell${shellIn}${unique()}`;
	const elsewhere = mkdtempSync(path.join(store.scratch, "elsewhere-"));
	await kata(["init", "--project", project, "--json"], elsewhere);
	const folder = shellIn === "moved" ? elsewhere : cwd;
	const short = (await kata(["create", `Claimed by its short id, shell ${form}`, "--json"], folder)).issue.short_id;
	await kata(["claim", short, "--json"], folder);
	const { host, id } = await startLead({ liveInbox: false });
	const run = (body = () => persistentRan(""), cancel?: AbortController) => host.callTool(id, "bash", { command: "true" }, body, { cancel });
	for (const step of before) {
		if (step === "move") host.moveTo(id, elsewhere);
		else if (step === "run") await run();
		else if (step === "run while moving") await run(() => { host.moveTo(id, elsewhere); return persistentRan(""); });
		else if (step === "subagent timeout") {
			const { childId } = await host.spawnSubagent(id, { prompt: "Look around.", description: "Look around" });
			await host.callTool(childId!, "bash", { command: "true" }, persistentTimedOut);
		}
		else if (step === "thrown") {
			let armed = true;
			host.ctx.on("tools/execute", async (_exec: unknown, next: () => unknown) => {
				if (!armed) return next();
				armed = false;
				await next();
				throw new Error("another listener timed out");
			});
			await run(persistentTimedOut);
			expect(host.errors.splice(0)).toEqual([new Error("another listener timed out")]);
		}
		else if (step === "hidden") { host.hideTool("bash"); await run(); host.hideTool("bash", false); }
		else if (step === "reloaded") host.reloadTool("bash");
		else if (step === "timeout") await run(persistentTimedOut);
		else if (step === "aborted") { const cancel = new AbortController(); await run(() => { cancel.abort(); return persistentRan(""); }, cancel); }
		else if (step === "cancelled") { const cancel = new AbortController(); cancel.abort(); await run(undefined, cancel); }
		else if (step === "cancelled at dispatch") {
			const cancel = new AbortController();
			// Registered after the plugin's own listener, so it runs between that one and the tool.
			host.ctx.on("tools/execute", (_exec: unknown, next: () => unknown) => { cancel.abort(); return next(); });
			await run(undefined, cancel);
		}
		else if (step === "failed") await host.callTool(id, "bash", { command: "true" }, () => ({ error: "persistent bash send failed" }));
		else if (step === "empty") await host.callTool(id, "bash", { command: " " }, () => ({ error: "invalid arguments: command must be a non-empty string", info: { name: "ToolArgsError", code: "INVALID_ARGS" } }));
		else if (step === "refused") { host.setPreDecision("deny"); await run(); host.setPreDecision("allow"); }
		else if (step === "ended") { host.dispose(id); await host.createLead(id, "resume"); }
		else {
			host.setPreDecision("ask");
			const approval = host.holdApproval();
			const first = run();
			await approval.reached;
			host.moveTo(id, elsewhere);
			approval.release();
			await first;
			host.setPreDecision("allow");
		}
	}
	host.moveTo(id, elsewhere);
	await host.callTool(id, "bash", { command: `kata claim ${short} --agent` }, () => persistentRan(""));
	await host.callTool(id, "todo_write", todos(["Step after the claim", "pending"]));
	expect((await show(`${shellIn === "moved" ? project : PROJECT}#${short}`)).children).toHaveLength(1);
});

test("a failed kata claim in the persistent shell binds nothing", async () => {
	const ref = `${PROJECT}#${await store.issue("Refused in the persistent shell")}`;
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "bash", { command: `kata claim ${ref} --agent` }, () => persistentRan("kata: already claimed", 4));
	await host.callTool(id, "todo_write", todos(["Step without a claim", "pending"]));
	expect((await show(ref)).children ?? []).toHaveLength(0);
});

test("a test run in the persistent shell is recorded without a folder, so a close may cite it with the one a cd left", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Tested in the shell", "pending"], ["Stays open", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	await host.callTool(id, "bash", { command: "bun test ./other.test.ts" });
	await host.callTool(id, "bash", { command: "cd /tmp" }, () => persistentRan(""));
	await host.callTool(id, "bash", { command: "bun test ./a.test.ts" }, () => persistentRan("1 pass"));
	const closing = `kata close ${ref} --done --message ${quote(MESSAGE)} --test ${quote("cd /tmp && bun test ./a.test.ts")} --json`;
	await host.callTool(id, "bash", { command: closing }, async () => ({ value: { kind: "foreground", exitCode: 0, cwd }, text: (await sh(closing)).stdout }));
	expect((await show(ref)).issue.status).toBe("closed");
	expect((await host.callTool(id, "todo_write", todos(["Tested in the shell", "completed"], ["Stays open", "pending"]))).text).not.toContain("saw no such");
});

test("when the folder dsh moved the session to is gone, a commit's message file is read from the first folder", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Commit after the folder went", "pending"]));
	writeFileSync(path.join(cwd, "message.txt"), `work on ${qref((await planOf(id)).children[0])}\n`);
	host.moveTo(id, path.join(path.dirname(cwd), "gone"));
	expect((await host.callTool(id, "bash", { command: "git commit -F message.txt" })).denied).toBeTruthy();
});

test("when the folder dsh moved a subagent to is gone, its Kata command is routed for the first folder", async () => {
	// The gone folder lies in another project's, so a command judged from it would be routed there.
	const other = mkdtempSync(path.join(store.scratch, "gone-parent-"));
	await kata(["init", "--project", "dshgoneparent", "--json"], other);
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Look around after the folder went", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Look around after the folder went".', description: "Look around after the folder went", name: "stranded" });
	await host.step(childId!);
	const wanted = async () => (await host.callTool(childId!, "bash", { command: "kata create Found --body x", description: "create" })).denied?.split("\n").at(-1);
	const home = await wanted();
	expect(home).toContain("--project 'dshtest'");
	host.moveTo(childId!, path.join(other, "gone"));
	expect(await wanted()).toBe(home);
});

test("when the folder dsh moved the session to is gone, a relative workdir is read from the first folder", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Folder gone", "pending"]));
	const command = `git commit -m "work on ${qref((await planOf(id)).children[0])}"`;
	const outside = mkdtempSync(path.join(path.dirname(cwd), "outside-"));
	// Read from the gone folder, the workdir would land inside the guarded first folder.
	host.moveTo(id, path.join(cwd, "gone"));
	expect((await host.callTool(id, "bash", { command, workdir: path.relative(cwd, outside) })).denied).toBeUndefined();
});

test("a claim the plan keeps its parent against is told with the claim's own result, once, and not again with the next todo result", async () => {
	const other = `${PROJECT}#${await store.issue("Late claim")}`;
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Plan item", "pending"]));
	const claim = `kata claim ${other} --agent`;
	const ran = async () => ({ value: { kind: "foreground", exitCode: 0, signal: null, timedOut: false, aborted: false }, text: (await sh(claim)).stdout });
	const told = await host.callTool(id, "bash", { command: claim, workdir: cwd }, ran);
	expect(told.text).toMatch(new RegExp(`Kata: claimed ${other}\\. This session still adds todo_write items under \\S+: `));
	expect(told.text).toContain(`claim ${other} again`);
	expect((await host.callTool(id, "bash", { command: claim, workdir: cwd }, ran)).text).not.toContain("still adds");
	const next = await host.callTool(id, "todo_write", todos(["Plan item", "pending"], ["More", "pending"]));
	expect(next.text).not.toContain("not the plan parent");
	expect(next.text).not.toContain("still adds");
});

for (const [form, moves, workdirOf] of [
	["an absolute workdir", false, (other: string) => ({ workdir: other })],
	["a relative workdir", false, (other: string) => ({ workdir: path.relative(cwd, other) })],
	["a workdir relative to the folder dsh moved the session to", true, () => ({ workdir: "../work" })],
	["no workdir after dsh moved the session there", true, () => ({})],
] as const) test(`a claim run in another folder (${form}) is read in that folder's project and becomes the plan parent`, async () => {
	const other = path.join(mkdtempSync(path.join(store.scratch, "other-")), "work");
	mkdirSync(other);
	await kata(["init", "--project", "dshother", "--json"], other);
	const { issue } = await kata(["create", `Work of the other folder, ${form}`, "--json"], other);
	const { host, id } = await startLead({ liveInbox: false });
	if (moves) host.moveTo(id, other);
	expect((await kata(["claim", issue.short_id, "--json"], other)).issue.owner).toBe(AUTHOR);
	await host.callTool(id, "bash", { command: `kata claim ${issue.short_id} --agent`, ...workdirOf(other) });
	const planned = await host.callTool(id, "todo_write", todos(["Step in the other folder", "pending"]));
	expect(planned.text).toContain(`dshother#${issue.short_id}`);
});

test("a commit message with a Kata ref is refused in the session's folder and passes in a repository outside it, named by workdir", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Commit guard", "pending"]));
	const command = `git commit -m "work on ${qref((await planOf(id)).children[0])}"`;
	const outside = mkdtempSync(path.join(store.scratch, "outside-"));
	expect((await host.callTool(id, "bash", { command })).denied).toBeTruthy();
	expect((await host.callTool(id, "bash", { command, workdir: outside })).denied).toBeUndefined();
	expect((await host.callTool(id, "bash", { command, workdir: cwd })).denied).toBeTruthy();
	// Moved by dsh, the session's repository is the new folder, and the plan's workspace stays guarded.
	const text = command.slice(command.indexOf('"'));
	expect((await host.callTool(id, "write", { path: path.join(outside, "a.txt"), content: text })).denied).toBeUndefined();
	host.moveTo(id, outside);
	expect((await host.callTool(id, "bash", { command })).denied).toBeTruthy();
	expect((await host.callTool(id, "bash", { command, workdir: cwd })).denied).toBeTruthy();
	expect((await host.callTool(id, "bash", { command, workdir: outside })).denied).toBeTruthy();
	expect((await host.callTool(id, "write", { path: path.join(outside, "a.txt"), content: text })).denied).toBeTruthy();
});

test("the first folder stays guarded after a claim in the folder dsh moved the session to takes the plan there", async () => {
	const other = mkdtempSync(path.join(store.scratch, "moved-"));
	await kata(["init", "--project", "dshmoved", "--json"], other);
	const { issue } = await kata(["create", "Moved work", "--json"], other);
	await kata(["claim", issue.short_id, "--json"], other);
	const { host, id } = await startLead({ liveInbox: false });
	host.moveTo(id, other);
	await host.callTool(id, "bash", { command: `kata claim ${issue.short_id} --agent` });
	expect((await host.callTool(id, "todo_write", todos(["Step", "pending"]))).text).toContain(`dshmoved#${issue.short_id}`);
	const command = `git commit -m "work on dshmoved#${issue.short_id}"`;
	expect((await host.callTool(id, "bash", { command, workdir: cwd })).denied).toBeTruthy();
	// A commit dsh runs on another machine is judged as one in the first folder.
	expect((await host.callTool(id, "bash", { command, workdir: "/srv/app" }, undefined, { host: { id: "box" } })).denied).toBeTruthy();
});

test("a session whose folder dsh cannot look up is judged in its first one", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["No folder", "pending"]));
	const command = `git commit -m "work on ${qref((await planOf(id)).children[0])}"`;
	host.ctx.get = () => ({ get: () => { throw new Error("the projection failed"); } });
	expect((await host.callTool(id, "bash", { command })).denied).toBeTruthy();
	expect((await host.callTool(id, "bash", { command: "true" })).denied).toBeUndefined();
});

for (const target of [{ host: { id: "box" } }, { environment: { id: "box" } }]) test(`a claim dsh runs on another machine (${Object.keys(target)[0]}) is not read in the local folder its workdir happens to name`, async () => {
	const other = mkdtempSync(path.join(store.scratch, "remote-"));
	await kata(["init", "--project", "dshremote", "--json"], other);
	const { issue } = await kata(["create", `Same path on another machine (${Object.keys(target)[0]})`, "--json"], other);
	await kata(["claim", issue.short_id, "--json"], other);
	const { host, id } = await startLead({ liveInbox: false });
	// dsh's result names that machine's folder.
	const ran = () => ({ value: { kind: "foreground", exitCode: 0, cwd: other }, text: "" });
	await host.callTool(id, "bash", { command: `kata claim ${issue.short_id} --agent`, workdir: other }, ran, target);
	host.moveTo(id, other);
	await host.callTool(id, "bash", { command: `kata claim ${issue.short_id} --agent` }, ran, target);
	host.moveTo(id, cwd);
	expect((await host.callTool(id, "todo_write", todos(["Local step", "pending"]))).text).not.toContain("dshremote#");
});

for (const [form, workdir, target, cited, told] of [
	["another machine backs a close that cites it with that machine's folder", "/srv/app", { host: { id: "box" } }, "/srv/app", false],
	["this machine backs a close that cites it with its folder", "/tmp", {}, "/tmp", false],
	["this machine does not back a close that cites it with another folder", "/tmp", {}, "/srv/app", true],
] as const) test(`a test run on ${form}`, async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Tested elsewhere", "pending"], ["Stays open", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	// Another run is known, so a run that was not recorded would be told.
	await host.callTool(id, "bash", { command: "bun test ./other.test.ts" });
	await host.callTool(id, "bash", { command: "bun test ./a.test.ts", workdir }, () => ({ value: { kind: "foreground", exitCode: 0, cwd: workdir }, text: "1 pass" }), target);
	const closing = `kata close ${ref} --done --message ${quote(MESSAGE)} --test ${quote(`cd ${cited} && bun test ./a.test.ts`)} --json`;
	await host.callTool(id, "bash", { command: closing }, async () => ({ value: { kind: "foreground", exitCode: 0, cwd }, text: (await sh(closing)).stdout }));
	expect((await show(ref)).issue.status).toBe("closed");
	expect((await host.callTool(id, "todo_write", todos(["Tested elsewhere", "completed"], ["Stays open", "pending"]))).text.includes("saw no such")).toBe(told);
});

test("a claim is read in the folder its result names, though dsh moved the session while it ran", async () => {
	const other = mkdtempSync(path.join(store.scratch, "ran-in-"));
	await kata(["init", "--project", "dshran", "--json"], other);
	const { issue } = await kata(["create", "Claimed before the move", "--json"], other);
	await kata(["claim", issue.short_id, "--json"], other);
	const { host, id } = await startLead({ liveInbox: false });
	host.moveTo(id, other);
	await host.callTool(id, "bash", { command: `kata claim ${issue.short_id} --agent` }, () => { host.moveTo(id, cwd); return { value: { kind: "foreground", exitCode: 0, cwd: other }, text: "" }; });
	expect((await host.callTool(id, "todo_write", todos(["Step where it ran", "pending"]))).text).toContain(`dshran#${issue.short_id}`);
});

test("a plan parent nobody owns is told with the claim command", async () => {
	const ref = `${PROJECT}#${await store.issue("Unowned plan parent")}`;
	const { host, id } = await startLead({ ref, liveInbox: false });
	expect((await host.callTool(id, "todo_write", todos(["Under it", "pending"]))).text).toContain(`run \`kata claim ${ref}\` to own it`);
});

test("a lead without todo_write gets neither the plan nor the reminder, and both once a preset offers it, in program mode too", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Work it cannot reach", "pending"]));
	await host.compact(id);
	host.offers("web_search", "web_fetch");
	expect((await host.step(id)).join("\n")).not.toContain("Work it cannot reach");
	await host.turnStopping(id);
	expect(host.steers).toEqual([]);
	host.offers("run_code");
	expect((await host.step(id, 1, 2)).join("\n")).toContain("Work it cannot reach");
	host.offers("todo_write", "bash");
	await host.turnStopping(id);
	expect(host.steers).toHaveLength(1);
});

test("a lead whose tools dsh cannot look up still gets its plan", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Still told", "pending"]));
	await host.compact(id);
	host.ctx.tools.get = () => { throw new Error("the selected tool registry is unavailable"); };
	expect((await host.step(id)).join("\n")).toContain("Still told");
});

test("a started item cannot regress to pending and names a comment instead of a blocker", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Wait here", "in_progress"]));
	const result = await host.callTool(id, "todo_write", todos(["Wait here", "pending"]));
	expect(result.denied).toContain("keep it in_progress");
	expect(result.denied).toContain("kata comment");
	expect(result.denied).not.toContain("blocker");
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

test("with the live inbox off a request enters the conversation once, and its withdrawal once", async () => {
	const address = `${AUTHOR}/dsh-per-step`;
	process.env.KATA_INBOX_USER = address;
	const { host, id } = await startLead({ liveInbox: false });
	const ref = await store.issue("Per-step dsh request");
	await kata(["notify", ref, "--to", address, "--message", "dsh-step-ping", "--json"]);
	const step = async () => (await host.step(id)).join("\n");
	// A step dsh drops leaves what it would have told due.
	expect((await host.step(id, 1, 1, false)).join("\n")).toContain("dsh-step-ping");
	expect(await step()).toContain("dsh-step-ping");
	expect(await step()).toBe("");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
	expect(await step()).toContain("empty now");
	expect(await step()).toBe("");
});

test("a resumed conversation is not told a standing request again, and is told it was withdrawn meanwhile", async () => {
	const address = `${AUTHOR}/dsh-resumed`;
	process.env.KATA_INBOX_USER = address;
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	const ref = await store.issue("Resumed dsh request");
	await kata(["notify", ref, "--to", address, "--message", "dsh-resume-ping", "--json"]);
	expect((await host.step(id)).join("\n")).toContain("dsh-resume-ping");
	// No plan: only the standing request keeps the ended session's record.
	const resume = async (previous: typeof host) => {
		previous.dispose(id);
		await finish(previous);
		const next = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
		hosts.push(next);
		await next.start(dsh);
		await next.createLead(id, "resume");
		return next;
	};
	const second = await resume(host);
	expect(await second.step(id)).toEqual([]);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
	const third = await resume(second);
	expect((await third.step(id)).join("\n")).toContain("empty now");
});

test("the lead's first pre-step after a compaction carries the plan", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Later step work", "pending"]));
	await host.compact(id);
	expect((await host.step(id)).join("\n")).toContain("Later step work");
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

// A Kata that answers each call after a pause while `slow()` is on, so a test slows one stretch of a run.
function slowKata(name: string, seconds: number) {
	const behind = kataWrapper(store.scratch, { target: binary, name });
	behind.slow(undefined);
	return { executable: behind.path, slow: () => behind.slow(seconds * 1000), fast: () => behind.slow(undefined) };
}

test("a lead whose answer asks the user something is not reminded", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Add todo export", "in_progress"]));
	await host.says(id, "**Which format?**");
	await host.turnStopping(id);
	expect(host.steers).toHaveLength(0);
});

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

test("an item somebody else holds may be left out, and is refused as completed by its owner's name", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Theirs", "pending"], ["Mine", "pending"]));
	const [theirs] = (await planOf(id)).children;
	await kata(["claim", qref(theirs), "--as", "bob", "--force", "--json"]);
	const before = (await show(qref(theirs))).issue;
	const refused = await host.callTool(id, "todo_write", todos(["Theirs", "completed"], ["Mine", "pending"]));
	expect(refused.denied).toContain("owned by bob");
	expect(refused.denied).not.toContain(`kata close ${qref(theirs)}`);
	expect((await host.callTool(id, "todo_write", todos(["Mine", "pending"]))).denied).toBeUndefined();
	expect((await show(qref(theirs))).issue).toEqual(before);
});

test("a list may leave out a task waiting on a PR: it stays open in Kata and the result names it", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Under review", "pending"], ["Mine", "pending"]));
	const [first, second] = (await planOf(id)).children;
	const reviewed = first.title === "Under review" ? first : second, ref = qref(reviewed), url = "https://github.com/o/r/pull/9";
	for (const [key, value] of [["work.pr_url", url], ["work.attention", "needs-human"], ["work.attention_msg", `Waiting on merge of ${url}`], ["todo.status", "completed"]]) await kata(["meta", "set", ref, key, value, "--json"]);
	const before = (await show(ref)).issue;
	const sent = await host.callTool(id, "todo_write", todos(["Mine", "in_progress"]));
	expect(sent.denied).toBeUndefined();
	expect(JSON.stringify(sent)).toContain("stay open in Kata");
	expect((await show(ref)).issue).toEqual(before);
});

test("a claim moves a finished plan: the whole list resent keeps its finished item without a new issue", async () => {
	const next = `${PROJECT}#${await store.issue("Dsh next parent")}`;
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "todo_write", todos(["Old step", "pending"]));
	const [old] = (await planOf(id)).children;
	await kata(["close", qref(old), "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed.", "--json"]);
	const claim = `kata claim ${next} --agent`;
	const ran = async () => ({ value: { kind: "foreground", exitCode: 0, signal: null, timedOut: false, aborted: false }, text: (await sh(claim)).stdout });
	expect((await host.callTool(id, "bash", { command: claim, workdir: cwd }, ran)).text).toContain(`go under ${next}`);
	const moved = await host.callTool(id, "todo_write", todos(["Old step", "completed"], ["New step", "pending"]));
	expect(moved.denied).toBeUndefined();
	expect(((await show(next)).children ?? []).map((c: any) => c.title)).toEqual(["New step"]);
});

test("a task waiting on a PR that no list ever held is named once when a list leaves it out", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Mine", "pending"]));
	const [parent] = await sessionParents("dsh", id);
	const url = "https://github.com/o/r/pull/11";
	const made = await kata(["create", "Waiting elsewhere", "--parent", `${PROJECT}#${parent.short_id}`, "--meta", "todo.phase=Tasks", "--force-new", "--json"]);
	const ref = `${PROJECT}#${made.issue.short_id}`;
	for (const [key, value] of [["work.pr_url", url], ["work.attention", "needs-human"], ["work.attention_msg", `Waiting on merge of ${url}`], ["todo.status", "completed"]]) await kata(["meta", "set", ref, key, value, "--json"]);
	const first = await host.callTool(id, "todo_write", todos(["Mine", "in_progress"]));
	expect(JSON.stringify(first)).toContain("stay open in Kata");
	const second = await host.callTool(id, "todo_write", todos(["Mine", "pending"]));
	expect(JSON.stringify(second)).not.toContain("stay open in Kata");
});

test("an item whose PR is not merged yet is sent completed and waits on the merge, with its issue open", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Under review", "in_progress"]));
	const ref = qref((await planOf(id)).children[0]);
	const refused = await host.callTool(id, "todo_write", todos(["Under review", "completed"]));
	expect(refused.denied).toContain("work.pr_url");
	await kata(["meta", "set", ref, "work.pr_url", "https://github.com/o/r/pull/9", "--json"]);
	for (let turn = 0; turn < 2; turn++) expect((await host.callTool(id, "todo_write", todos(["Under review", "completed"]))).denied).toBeUndefined();
	const { issue } = await show(ref);
	expect(issue.status).toBe("open");
	expect(issue.metadata["todo.status"]).toBe("completed");
	expect(issue.metadata["work.attention"]).toBe("needs-human");
});

test("a ticket dsh cannot use is named, and the rest of the list is written", async () => {
	const { host, id } = await startLead();
	const run = await host.callTool(id, "todo_write", todos([`${PROJECT}#zzzz: missing`, "pending"], ["Usable", "in_progress"]));
	expect(run.denied).toBeUndefined();
	expect(run.text).toContain(`${PROJECT}#zzzz`);
	const { children } = await planOf(id);
	expect(children.map((c: any) => [c.title, c.metadata?.["todo.status"]])).toEqual([["Usable", "in_progress"]]);
});

test("a claim whose ref the plugin cannot read is said with the next todo_write result, once", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	await host.callTool(id, "bash", { command: `kata claim "$ref"`, workdir: cwd }, async () => ({ value: { kind: "foreground", exitCode: 0, signal: null, timedOut: false, aborted: false }, text: "" }));
	const next = await host.callTool(id, "todo_write", todos(["Plan item", "pending"]));
	expect(next.text).toContain("could not read which ticket `kata claim $ref` claimed");
	expect((await host.callTool(id, "todo_write", todos(["Plan item", "pending"], ["More", "pending"]))).text).not.toContain("kata claim $ref");
});
