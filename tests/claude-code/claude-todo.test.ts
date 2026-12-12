import { expect, test } from "bun:test";
import path from "node:path";
import { claudeKata, entering, PROJECT, KEYS, savedSessions, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, attachmentIdOf, docbankLink, EVIDENCE, eventually, fakeAgentsview, holdKata, holdNext, MESSAGE, shortened, unique } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/claude-code/core/limits";
import { quote } from "../../core/shell-lex";

// The Claude mod's todo tool and session handling, against a real Kata: a hand-made `$` stands in for the engine.
const { host, kata, show, text, closesOf, cwd, issue, binary, sessionParents, sh, expiry } = claudeKata("claude-todo");

// The session the lead saves its plan under: a task added now lands in that session's record.
const boundTo = async (h: ClaudeHost) => {
	const marker = `Bound probe ${unique()}`;
	if ((await h.todo({ op: "append", items: [marker] })).isError) await h.todo({ op: "init", items: [marker] });
	const saved = savedSessions(h.store);
	await eventually(async () => saved.ids().filter(id => saved.hasText(id, marker)).length, 1);
	return saved.ids().find(id => saved.hasText(id, marker));
};

const bash = (h: ClaudeHost, command: string, engine: (e: any) => any = e => e) => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command }, engine);
const parentOf = async (id: string) => (await sessionParents("claude", id, true))[0];
const childrenOf = async (parent: any) => (await show(parent.short_id)).children as any[];

// The id of a session that was started and used no plan, whose record the next host finds with nothing left to do.
async function idleSession(store: Map<string, unknown>) {
	const idle = host({ store });
	await idle.start();
	await idle.todo({ op: "view" });
	await eventually(async () => savedSessions(store).has(idle.state.session), true);
	return idle.state.session;
}

// A started session whose first Kata close fails, so it owes the close, with the core's queue held on the next call a test arms.
async function owingSession(store: Map<string, unknown>) {
	const failing = holdKata(
		argv => argv.includes("close"),
		() => {
			throw new Error("Kata went away");
		}
	);
	failing.release();
	const gate = holdNext();
	const h = host({
		store,
		before: async (argv, init) => {
			await gate.before(argv, init);
			return failing.before(argv, init);
		}
	});
	await h.start();
	await h.todo({ op: "init", items: ["Plan of the old session"] });
	await h.todo({ op: "done", task: "Plan of the old session", message: MESSAGE, evidence: EVIDENCE });
	return { h, gate };
}

test("tool.list takes the task tools out, keeps TaskStop and adds todo with the core's schema", async () => {
	const h = host();
	await h.start();
	const { value } = await h.toolList();
	expect(value.map((t: any) => t.name).sort()).toEqual(["Bash", "TaskStop", "todo"]);
	const todo = value.find((t: any) => t.name === "todo");
	expect(todo.mcp).toBe(false);
	expect(todo.inputSchema.properties.op.enum).toContain("init");
	expect(todo.inputSchema.required).toEqual(["op"]);
});

test("todo init, start, done and view run against Kata; done closes from evidence recorded for the Claude session", async () => {
	const h = host({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "true" } });
	await h.start();
	const init = await h.todo({ op: "init", items: ["Write the parser", "Test the parser"] });
	expect(init.isError, init.result).toBeUndefined();
	expect(init.result).toContain("Write the parser");
	const parent = await parentOf(h.state.session);
	expect(parent.title).toBeTruthy();
	const children = await childrenOf(parent);
	expect(children.map(c => c.title).sort()).toEqual(["Test the parser", "Write the parser"]);

	const view = await h.todo({ op: "view" });
	expect(view.result).toContain("[/] Write the parser");
	const done = await h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
	expect(done.result).toContain("[x] Write the parser");
	const closed = children.find(c => c.title === "Write the parser");
	expect((await show(closed.short_id)).issue.status).toBe("closed");
	const close = (await closesOf(closed.short_id))[0];
	expect(close.payload.transcript).toMatchObject({ agent: "claude", session_id: h.state.session });
	expect((await h.todo({ op: "view" })).result).toContain("[/] Test the parser");
});

test("a plan parent whose comments print more than $.process.run keeps is still read: the plan shows, and an item closes", async () => {
	// The engine keeps 4 MiB of a run's stdout; 16 KiB reaches that cut with one long report.
	const h = host({ stdoutLimit: 16_384 });
	await h.start();
	await h.todo({ op: "init", items: ["Read the long report", "Act on it"] });
	const parent = await parentOf(h.state.session);
	await kata(["comment", parent.short_id, "--body", `Report from a delegate:\n${"A long finding. ".repeat(4_000)}`, "--json"]);
	const view = await h.todo({ op: "view" });
	expect(view.isError, view.result).toBeUndefined();
	expect(view.result).toContain("Act on it");
	const done = await h.todo({ op: "done", task: "Read the long report", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
	expect(done.result).toContain("[x] Read the long report");
	const closed = (await childrenOf(parent)).find(c => c.title === "Read the long report");
	expect((await show(closed.short_id)).issue.status).toBe("closed");
});

test("todo body becomes the automatic parent's body on init and a single appended task's body on append, and is refused where it has no issue to land on", async () => {
	const h = host();
	await h.start();
	expect((await h.todo({ op: "init", items: ["Body first"], body: "Why this plan exists." })).isError).toBeUndefined();
	const parent = await parentOf(h.state.session);
	expect((await show(parent.short_id)).issue.body).toBe("Why this plan exists.");
	expect((await childrenOf(parent)).find(c => c.title === "Body first").body ?? "").toBe("");

	expect((await h.todo({ op: "append", items: ["Body second"], body: "What this task is for." })).isError).toBeUndefined();
	expect((await h.todo({ op: "append", items: ["Body third"] })).isError).toBeUndefined();
	const children = await childrenOf(parent);
	expect(children.find(c => c.title === "Body second").body).toBe("What this task is for.");
	expect(children.find(c => c.title === "Body third").body ?? "").toBe("");

	const many = await h.todo({ op: "append", items: ["Body fourth", "Body fifth"], body: "One body" });
	expect(many.isError).toBe(true);
	expect(many.result).toContain("several items");
	expect((await childrenOf(parent)).map(c => c.title)).not.toContain("Body fourth");

	const ticketItem = await h.todo({ op: "append", items: [`${PROJECT}#${parent.short_id}: Body ticket`], body: "No" });
	expect(ticketItem.isError).toBe(true);
	expect(ticketItem.result).toContain("ticket item");

	const again = await h.todo({ op: "init", items: ["Body replacement"], replace: true, body: "No" });
	expect(again.isError).toBe(true);
	expect(again.result).toContain("creates none");
	expect((await childrenOf(parent)).map(c => c.title)).toContain("Body first");

	const withRef = await h.todo({ op: "init", items: ["Body sixth"], ref: parent.short_id, body: "No" });
	expect(withRef.isError).toBe(true);
	expect(withRef.result).toContain("init with ref");
});

test("a Bash kata close of the lead records its session, also through the auto-mode refusal; the switch still turns it off", async () => {
	const closeCommand = (ref: string) => `kata close ${ref} --done --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])} && ls`;
	const h = host({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "true" } });
	await h.start();
	const ref = await issue("Closed from the lead's shell");
	expect((await bash(h, `kata show ${ref}`)).command).toBe(`kata show ${ref}`);
	const refused = await bash(h, closeCommand(ref), () => ({ deny: "a hook changed this call's input after auto mode reviewed it" }));
	const exact = refused.deny.split("exactly like this: ")[1];
	expect(exact.endsWith("&& ls")).toBe(true);
	expect((await bash(h, exact)).command).toBe(exact);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await closesOf(ref))[0].payload.transcript).toMatchObject({ agent: "claude", session_id: h.state.session });

	const off = host({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "false" } });
	await off.start();
	const quiet = await issue("Closed with recording off");
	const ranQuiet = await sh((await bash(off, closeCommand(quiet))).command);
	expect(ranQuiet.code, ranQuiet.stderr).toBe(0);
	expect((await closesOf(quiet))[0].payload.transcript).toBeUndefined();
});

test("with no switch in Claude Code's environment a close names the session, passes no switch, and Kata's config decides", async () => {
	const h = host();
	await h.start();
	const ref = await issue("Closed with no switch");
	const rewritten = (await bash(h, `kata close ${ref} --done --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`)).command;
	expect(rewritten).toContain("KATA_TRANSCRIPT_SESSION_ID=");
	expect(rewritten).not.toContain("KATA_CLOSE_TRANSCRIPT_ENABLED");
	const ran = await sh(rewritten);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await closesOf(ref))[0].payload.transcript).toBeUndefined();
});

test("a failed call is an error result carrying the plan", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Only task"] });
	const refused = await h.todo({ op: "done", task: "Only task", message: "   ", evidence: EVIDENCE });
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("Only task");
});

test("a call of a subagent the lead does not track is refused and never reaches the lead's plan", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Lead task"] });
	const sub = await h.todo({ op: "done", task: "Lead task", message: MESSAGE, evidence: EVIDENCE }, "agent-7");
	expect(sub.isError).toBe(true);
	expect((await h.todo({ op: "view" })).result).toContain("[/] Lead task");
});

test("the prompt carries the plan after a compaction, not after the model's own todo calls", async () => {
	const h = host();
	await h.start();
	expect((await h.prompt()).context).toBeUndefined();
	await h.todo({ op: "init", items: ["Carry the plan"] });
	expect((await h.prompt()).context).toBeUndefined();
	await h.todo({ op: "append", items: ["Second item"] });
	expect((await h.prompt()).context).toBeUndefined();
	await h.fire("session.compact", { trigger: "auto", messages: [] });
	const after = await h.prompt();
	expect(after.context[0]).toContain("Carry the plan");
	expect(after.context[0]).toContain("Second item");
	expect((await h.prompt()).context).toBeUndefined();
});

test("a todo call's result counts as the plan sent: the next prompt carries a plan section only for a change made outside the model's calls", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	expect((await h.prompt()).context).toBeUndefined();
	await h.todo({ op: "append", items: ["Second item"] });
	expect((await h.prompt()).context).toBeUndefined();
	await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-parser");
	await h.agentCall("agent-parser", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-parser", "The parser module is implemented and verified.");
	await h.stop();
	const outside = await h.prompt();
	expect(outside.context).toHaveLength(1);
	expect(outside.context[0]).toContain("Implement parser module");
	expect((await h.prompt()).context).toBeUndefined();
});

test("a subagent's compaction and a precompute leave what the lead holds, and the lead's own compaction resets it", async () => {
	const h = host({ options: { kataExecutable: binary, contract: true } });
	await h.start();
	await h.todo({ op: "init", items: ["Carry the plan"] });
	await h.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
	expect((await h.prompt()).context).toHaveLength(2);
	await h.fire("session.compact", { trigger: "auto", agentId: "agent-7", messages: [] }, () => ({ messages: [] }));
	await h.fire("session.compact", { trigger: "precompute", messages: [] }, () => ({ messages: [] }));
	expect((await h.prompt()).context).toBeUndefined();
	await h.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
	expect((await h.prompt()).context).toHaveLength(2);
});

test("a compaction that lands while a prompt is being sent leaves the plan and the contract to the next prompt", async () => {
	const h = host({ options: { kataExecutable: binary, contract: true } });
	await h.start();
	await h.todo({ op: "init", items: ["Carry the plan"] });
	await h.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
	let sending!: () => void;
	const reached = new Promise<void>(resolve => (sending = resolve));
	let release!: () => void;
	const gate = new Promise<void>(resolve => (release = resolve));
	const first = h.fire("prompt.submit", { text: "go", wait: true, origin: { kind: "composer" } }, async e => {
		sending();
		await gate;
		return e;
	});
	await reached;
	await h.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
	release();
	await first;
	expect((await h.prompt()).context).toHaveLength(2);
});

test("a todo call the person interrupted does not count its plan as sent", async () => {
	const h = host();
	await h.start();
	const aborted = new AbortController();
	aborted.abort();
	await h.todo({ op: "init", items: ["Carry the plan"] }, undefined, undefined, { signal: aborted.signal });
	expect((await h.prompt()).context[0]).toContain("Carry the plan");
});

test("a plugin reload does not send again what the model already holds", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Survives a reload"] });
	await first.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
	expect((await first.prompt()).context).toHaveLength(1);
	const reloaded = host({ store, held: first.held, session: first.state.session });
	await reloaded.start();
	expect((await reloaded.prompt()).context).toBeUndefined();
});

test("a prompt the engine drops leaves the plan to be sent with the next prompt", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Carry the plan"] });
	await h.fire("session.compact", { trigger: "auto", messages: [] });
	let offered: string[] | undefined;
	const dropped = await h.fire("prompt.submit", { text: "go", wait: true, origin: { kind: "composer" } }, e => {
		offered = e.context;
		return { drop: "not now" };
	});
	expect(dropped).toEqual({ drop: "not now" });
	expect(offered?.join("\n")).toContain("Carry the plan");
	expect((await h.prompt()).context[0]).toContain("Carry the plan");
	expect((await h.prompt()).context).toBeUndefined();
});

test("the contract section is added only when the plugin option asks for it", async () => {
	const off = host();
	await off.start();
	expect((await off.prompt()).context).toBeUndefined();
	const on = host({ options: { kataExecutable: binary, contract: true } });
	await on.start();
	expect((await on.prompt()).context).toHaveLength(1);
	expect((await on.prompt()).context).toBeUndefined();
});

test("contractSource option overrides the environment when contract is enabled", async () => {
	const option = path.join(cwd, "option-contract.md"), fallback = path.join(cwd, "env-contract.md");
	const h = host({ options: { kataExecutable: binary, contract: true, contractSource: option }, env: { KATA_CONTRACT_SOURCE: fallback } });
	await h.start();
	await h.prompt();
	expect(h.calls.find((call: any) => call.argv.includes("agent-contract-hook"))?.argv).toContain(option);
});

test("stop reminds of open tasks three times at most, only after progress and not after a question", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reminded task"] });
	await h.prompt("go");
	const progress = () => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command: "true" }, () => ({ result: "ok", text: "ok" }));
	expect((await h.stop()).block).toContain("Reminded task");
	expect((await h.stop()).block).toBeUndefined();
	await progress();
	expect((await h.stop("Which file did you mean?")).block).toBeUndefined();
	expect((await h.stop()).block).toContain("Reminded task");
	await progress();
	expect((await h.stop()).block).toContain("Reminded task");
	await progress();
	expect((await h.stop()).block).toBeUndefined();
	expect((await h.fire("classic.Stop", { stop_hook_active: false, agent_id: "a1" })).block).toBeUndefined();
});

test("session state is saved per session id and a resumed session picks its plan back up", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Survives a restart"] });
	expect(savedSessions(store).ids()).toEqual([first.state.session]);
	await first.end("clear");
	expect(savedSessions(store).has(first.state.session)).toBe(true);

	const resumed = host({ store, session: first.state.session });
	await resumed.start();
	expect((await resumed.prompt()).context[0]).toContain("Survives a restart");
	expect((await resumed.todo({ op: "view" })).result).toContain("Survives a restart");
});

test("a session id that changes without a start (resume, clear) rebinds the core and leaves the plan behind", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Old session task"] });
	const old = h.state.session;
	h.state.session = crypto.randomUUID();
	const view = await h.todo({ op: "view" });
	expect(view.result).not.toContain("Old session task");
	expect(savedSessions(h.store).has(old)).toBe(true);
	h.state.session = old;
	expect((await h.todo({ op: "view" })).result).toContain("Old session task");
});

test("the end of the process closes the finished plan's parent and forgets the session", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Last task"] });
	await h.todo({ op: "done", task: "Last task", message: MESSAGE, evidence: EVIDENCE });
	const parent = await parentOf(h.state.session);
	await h.end("prompt_input_exit");
	expect((await show(parent.short_id)).issue.status).toBe("closed");
	expect(savedSessions(h.store).has(h.state.session)).toBe(false);
});

test("start prunes a session past its keep time, ended or still running, and keeps recent ones and an ended one that still owes work", async () => {
	const store = new Map<string, unknown>();
	const day = 86_400_000;
	// A session whose own clock ran `ago` behind, so what it saved looks that old to the next start.
	const aged = async (ago: number, end: boolean) => {
		const h = host({ store });
		h.$.clock.now = async () => Date.now() - ago;
		await h.start();
		await h.todo({ op: "init", items: [`Open task of ${ago}`] });
		if (end) await h.end("prompt_input_exit");
		return h.state.session;
	};
	// Newest first: a start prunes by its own clock, so an older session made after a newer one finds it in its future and leaves it.
	const recentRunning = await aged(day, false), owingEnded = await aged(10 * day, true), staleRunning = await aged(40 * day, false), owingStale = await aged(40 * day, true);
	const saved = savedSessions(store);
	for (const id of [staleRunning, recentRunning, owingEnded, owingStale]) await eventually(async () => saved.has(id), true);
	const h = host({ store });
	await h.start();
	await eventually(async () => [staleRunning, owingStale].filter(id => saved.has(id)), []);
	expect([recentRunning, owingEnded].filter(id => !saved.has(id))).toEqual([]);
});

test("over the store budget, start evicts ended sessions that owe nothing before older ones that owe work, counting bytes", async () => {
	const store = new Map<string, unknown>();
	const day = 86_400_000,
		now = Date.now();
	// 700,000 bytes of UTF-8 in 350,000 characters: three of them pass the 2 MiB budget only when bytes are counted.
	const pad = { type: "custom", customType: "padding", data: "é".repeat(350_000) };
	const owing = host({ store });
	await owing.start();
	await owing.todo({ op: "init", items: ["Owed after the end"] });
	await owing.end("prompt_input_exit");
	const saved = savedSessions(store), owingId = owing.state.session;
	const owed = store.get(saved.key(owingId)) as { entries: unknown[] };
	saved.plant(owingId, { entries: [...owed.entries, pad], updatedAt: now - 3 * day, endedAt: now - 3 * day });
	saved.plant("older-done", { entries: [pad], updatedAt: now - 2 * day, endedAt: now - 2 * day });
	saved.plant("newer-done", { entries: [pad], updatedAt: now - day, endedAt: now - day });
	saved.plant("running", { entries: [pad], updatedAt: now - day });
	const h = host({ store });
	await h.start();
	await eventually(async () => ["older-done", "newer-done"].filter(id => saved.has(id)), []);
	expect([owingId, "running"].filter(id => !saved.has(id))).toEqual([]);
});

test("an unknown op is refused with the ops there are and changes nothing", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Only task"] });
	const before = (await h.todo({ op: "view" })).result;
	const calls = h.calls.length;
	const bad = await h.todo({ op: "bogus" });
	expect(bad.isError).toBe(true);
	expect(h.calls.length).toBe(calls);
	expect(bad.result).toMatch(/op must be one of init, start, done/);
	expect((await h.todo({ op: "view" })).result).toBe(before);
});

// Claude Code does not check a plugin tool's input against its schema, and a model sometimes sends `items: [["a"], ["b"]]`.
test("an init whose items are not strings is refused naming the field, and the plan stays usable", async () => {
	const h = host();
	await h.start();
	for (const bad of [{ items: [["Write notes"], ["Verify notes"]] }, { list: [{ phase: "Smoke", items: [["Write notes"]] }] }]) {
		const refused = await h.todo({ op: "init", ...bad });
		expect(refused.isError).toBe(true);
		expect(refused.result).toMatch(/items\[0\] must be a string/);
		expect(refused.result).not.toContain("trim is not a function");
	}
	const ok = await h.todo({ op: "init", items: ["Write notes", "Verify notes"] });
	expect(ok.isError, ok.result).toBeUndefined();
	expect(ok.result).toContain("Verify notes");
});

test("a switch whose saved record fails to load is retried at the next hook instead of staying on the previous session", async () => {
	let failing: string | undefined;
	const store = new (class extends Map<string, unknown> {
		has(key: string) {
			if (key !== failing) return super.has(key);
			failing = undefined;
			throw new Error("store unreadable");
		}
	})();
	const h = host({ store });
	await h.start();
	await h.todo({ op: "init", items: ["Old session's task"] });
	const old = h.state.session;
	h.state.session = crypto.randomUUID();
	failing = savedSessions(store).key(h.state.session);
	expect((await h.todo({ op: "view" })).isError).toBe(true);
	await h.todo({ op: "init", items: ["New session's task"] });
	await eventually(async () => savedSessions(store).hasText(h.state.session, "New session's task"), true);
	expect(savedSessions(store).hasText(old, "New session's task")).toBe(false);
});

test("with no Kata the plan stays session-local and the call is not an error", async () => {
	const h = host({ options: { kataExecutable: "/nonexistent/kata" } });
	await h.start();
	const init = await h.todo({ op: "init", items: ["Offline task"] });
	expect(init.isError, init.result).toBeUndefined();
	expect(init.result).toContain("Session-local plan");
});

// Claude Code 2.1.335 runs a swap inside `session.load`: the leaving session's SessionEnd, then the new id is bound, then `next`
// resolves `{ id }`. A /branch keeps the running conversation's rows (each with its `handle`), a /clear none, a /resume names the
// session; a /rewind keeps the id and ends nothing.
const KEPT = [{ role: "user", handle: "m1" }, { role: "assistant", handle: "m2" }];
const load = (h: ClaudeHost, input: Record<string, unknown>, to: string, reason?: string) =>
	h.fire("session.load", input, async () => {
		if (reason) await h.end(reason);
		h.state.session = to;
		return { id: to };
	});
const branch = (h: ClaudeHost) => load(h, { messages: KEPT }, crypto.randomUUID(), "resume");
const resume = (h: ClaudeHost, id: string = crypto.randomUUID()) => load(h, { id }, id, "resume");
const clear = (h: ClaudeHost) => load(h, { messages: [] }, crypto.randomUUID(), "clear");

test("a fork starts with its source's plan and leaves the source resumable", async () => {
	const store = new Map<string, unknown>();
	const source = host({ store });
	await source.start();
	await source.todo({ op: "init", items: ["Shared by the fork"] });
	const origin = source.state.session;
	await branch(source);
	expect((await source.todo({ op: "view" })).result).toContain("Shared by the fork");
	expect(savedSessions(store).has(origin)).toBe(true);
	expect(savedSessions(store).has(source.state.session)).toBe(true);
});

test("/branch binds the fork's own id as a fork of the session it leaves, and a later /clear is no fork", async () => {
	const store = new Map<string, unknown>();
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Shared by the branch"] });
	const origin = running.state.session;
	await branch(running);
	expect((await running.todo({ op: "view" })).result).toContain("Shared by the branch");
	expect(savedSessions(store).has(running.state.session)).toBe(true);
	expect(savedSessions(store).has(origin)).toBe(true);
	// A later /clear is no fork.
	await clear(running);
	expect((await running.todo({ op: "view" })).result).not.toContain("Shared by the branch");
});

test("a /branch a hook vetoes switches nothing and leaves no mark: a later /clear gets no plan from the source", async () => {
	const running = host();
	await running.start();
	await running.todo({ op: "init", items: ["Plan of the source"] });
	const origin = running.state.session;
	expect(await running.fire("session.load", { messages: KEPT }, () => ({ skip: "on hold" }))).toEqual({ skip: "on hold" });
	expect(await boundTo(running)).toBe(origin);
	await clear(running);
	expect(await viewOf(running)).not.toContain("Plan of the source");
});

test("a /branch after a /resume of another session branches from that session, which keeps its own plan", async () => {
	const store = new Map<string, unknown>();
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Plan of S"] });
	const s = running.state.session;
	await resume(running);
	const x = running.state.session;
	await branch(running);
	// X has no saved record of its own, yet it is bound as itself, not as a fork of S.
	expect(await viewOf(running)).not.toContain("Plan of S");
	expect(savedSessions(store).hasText(x, "Plan of S")).toBe(false);
	expect(savedSessions(store).has(s)).toBe(true);
});

test("a /branch after a /resume of a session with a plan gives the fork that session's plan", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of X"] });
	const x = first.state.session;
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Plan of S"] });
	await resume(running, x);
	await branch(running);
	const view = await viewOf(running);
	expect(view).toContain("Plan of X");
	expect(view).not.toContain("Plan of S");
});

test("two /branches in a row each start from the session they were made in", async () => {
	const store = new Map<string, unknown>();
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Shared twice"] });
	await branch(running);
	const f1 = running.state.session;
	await branch(running);
	expect(savedSessions(store).has(f1)).toBe(true);
	expect(await viewOf(running)).toContain("Shared twice");
});

test("a load binds the new session at once, before any later hook", async () => {
	const running = host();
	await running.start();
	await running.todo({ op: "init", items: ["Plan of the source"] });
	const target = crypto.randomUUID();
	expect(await resume(running, target)).toEqual({ id: target });
	expect(await boundTo(running)).toBe(target);
	await branch(running);
	expect(await boundTo(running)).toBe(running.state.session);
	await clear(running);
	expect(await boundTo(running)).toBe(running.state.session);
});

test("a plan's load (its own text rows, no handle) starts fresh like a /clear, and a /rewind keeps the session and its plan", async () => {
	const running = host();
	await running.start();
	await running.todo({ op: "init", items: ["Plan of the source"] });
	const origin = running.state.session;
	await load(running, { id: origin, messages: KEPT.slice(0, 1) }, origin);
	expect(await boundTo(running)).toBe(origin);
	expect(await viewOf(running)).toContain("Plan of the source");
	await load(running, { messages: [{ role: "user" }] }, crypto.randomUUID(), "clear");
	expect(await viewOf(running)).not.toContain("Plan of the source");
});

// `claude --resume <source> --fork-session`: a new process under a new id, over the values the source's transcript kept. It raises
// no `session.load`; its first hook binds it.
const originWrites = (h: ClaudeHost) => h.writes.filter(w => w.key === "origin");
const processOver = (source: ClaudeHost, extra: Partial<Parameters<typeof host>[0]> = {}) =>
	host({ store: source.store, held: source.kept(), ...extra });
async function sourceWithPlan(...items: string[]) {
	const source = host();
	await source.start();
	await source.todo({ op: "init", items });
	return source;
}
const viewOf = async (h: ClaudeHost) => (await h.todo({ op: "view" })).result as string;

test("a --fork-session process binds as a fork of the session its transcript names: same plan and parent, no new automatic parent", async () => {
	const source = await sourceWithPlan("Shared by the new process");
	const parent = await parentOf(source.state.session);
	const fork = processOver(source);
	await fork.start();
	expect(await viewOf(fork)).toContain("Shared by the new process");
	expect(fork.state.session).not.toBe(source.state.session);
	expect(await parentOf(fork.state.session)).toBeUndefined();
	expect((await sessionParents("claude", source.state.session, true)).map((p: any) => p.short_id)).toEqual([parent.short_id]);
	expect(savedSessions(fork.store).has(fork.state.session)).toBe(true);
	expect(originWrites(fork)).toEqual([{ key: "origin", value: fork.state.session, lasts: "transcript" }]);
});

test("a fork whose source record is gone, or whose transcript value names an unknown session, starts fresh without failing", async () => {
	const source = await sourceWithPlan("Left with the pruned record");
	const gone = processOver(source);
	savedSessions(source.store).forget(source.state.session);
	await gone.start();
	expect(await viewOf(gone)).not.toContain("Left with the pruned record");
	const edited = host({ held: new Map([["origin", crypto.randomUUID()]]), store: gone.store });
	await edited.start();
	expect((await edited.todo({ op: "view" })).isError).toBeUndefined();
	expect(await viewOf(edited)).not.toContain("Left with the pruned record");
});

test("a resume (the value names the session itself) is not a fork", async () => {
	const source = await sourceWithPlan("Resumed in place");
	const resumed = processOver(source, { session: source.state.session });
	await resumed.start();
	expect(await viewOf(resumed)).toContain("Resumed in place");
	expect(savedSessions(resumed.store).ids()).toEqual([source.state.session]);
});

test("a fork of a fork shares the plan through the intermediate session, and not the first one's when that record is gone", async () => {
	const a = await sourceWithPlan("Passed down the chain");
	const b = processOver(a);
	await b.start();
	const c = processOver(b);
	await c.start();
	expect(await viewOf(c)).toContain("Passed down the chain");
	const d = processOver(c);
	savedSessions(c.store).forget(c.state.session);
	await d.start();
	expect(await viewOf(d)).not.toContain("Passed down the chain");
});

test("a fork binds from the value at whichever hook runs first", async () => {
	const source = await sourceWithPlan("Shared at the first hook");
	const early = processOver(source);
	expect(await viewOf(early)).toContain("Shared at the first hook");
	await early.start();
	expect(originWrites(early)).toHaveLength(1);
	const guarded = processOver(source);
	await guarded.start();
	expect(await viewOf(guarded)).toContain("Shared at the first hook");
});

test("a fork of a session whose automatic parent is closed leaves it closed and starts a new automatic parent", async () => {
	const source = await sourceWithPlan("Finished before the fork");
	const parent = await parentOf(source.state.session);
	await source.todo({ op: "done", task: "Finished before the fork", message: MESSAGE, evidence: EVIDENCE });
	await text(["close", `${PROJECT}#${parent.short_id}`, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0]]);
	const fork = processOver(source);
	await fork.start();
	await fork.todo({ op: "init", items: ["Next plan of the fork"] });
	const own = await parentOf(fork.state.session);
	expect(own).toBeDefined();
	expect(own.short_id).not.toBe(parent.short_id);
	expect((await show(parent.short_id)).issue.status).toBe("closed");
});

test("a --fork-session process on a closed automatic parent is a full new start: a ticket it then claims becomes its plan's parent", async () => {
	const source = await sourceWithPlan("Finished before the claim");
	const parent = await parentOf(source.state.session);
	await source.todo({ op: "done", task: "Finished before the claim", message: MESSAGE, evidence: EVIDENCE });
	await text(["close", `${PROJECT}#${parent.short_id}`, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0]]);
	const fork = processOver(source);
	await fork.start();
	const ref = await issue("Claimed by the fork");
	const command = `true; kata claim ${ref}`;
	await fork.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, runs(command));
	await fork.todo({ op: "init", items: ["Under the claimed ticket"] });
	expect((await show(ref)).children?.some((child: any) => child.title === "Under the claimed ticket") ?? false).toBe(true);
});

test("a fork acts on the tasks its source holds, and a session that already has its own record binds as itself", async () => {
	const source = await sourceWithPlan("Held by the source", "Other");
	await source.todo({ op: "start", task: "Held by the source" });
	const fork = processOver(source);
	await fork.start();
	const done = await fork.todo({ op: "done", task: "Held by the source", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
	// A reload of the fork's process, the live value still naming the source: the fork's own record exists, so it is no fork again.
	const reloaded = host({ store: fork.store, held: source.kept(), session: fork.state.session });
	await reloaded.start();
	expect(await viewOf(reloaded)).toContain("Other");
	expect(originWrites(reloaded)).toEqual([{ key: "origin", value: fork.state.session, lasts: "transcript" }]);
});

test("with Kata down at a fork's start the fork binds locally, still writes its own id and throws nothing", async () => {
	const source = await sourceWithPlan("Shared while Kata is down");
	const down = processOver(source, {
		before: async () => {
			throw new Error("Kata went away");
		}
	});
	await down.start();
	expect(originWrites(down)).toEqual([{ key: "origin", value: down.state.session, lasts: "transcript" }]);
});

test("a fork of a session on an explicit parent binds that parent as for any fork: same parent, its items, no automatic parent of its own", async () => {
	const ref = `${PROJECT}#${await issue("Explicit parent of the source")}`;
	const source = host();
	await source.start();
	expect((await source.todo({ op: "init", items: ["Under the explicit parent"], ref })).isError).toBeUndefined();
	const fork = processOver(source);
	await fork.start();
	expect(await viewOf(fork)).toContain("Under the explicit parent");
	expect(await parentOf(fork.state.session)).toBeUndefined();
	expect(savedSessions(fork.store).snapshot(fork.state.session).plan.parent).toBe(ref);
	expect((await fork.todo({ op: "append", items: ["Added by the fork"] })).isError).toBeUndefined();
	expect((await childrenOf({ short_id: ref.split("#")[1] })).map(c => c.title)).toEqual(expect.arrayContaining(["Under the explicit parent", "Added by the fork"]));
});

test("a fork does not inherit its source's unfinished delegates or pending closes: the source's record keeps them", async () => {
	const source = host();
	await source.start();
	await source.todo({ op: "init", items: ["Implement parser module"] });
	await source.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-survivor");
	await source.agentCall("agent-survivor", "Read");
	await source.end();
	const owed = (id: string) => savedSessions(source.store).snapshot(id);
	expect(owed(source.state.session).delegates?.length).toBeGreaterThan(0);
	const fork = processOver(source);
	await fork.start();
	await fork.todo({ op: "view" });
	await fork.end("clear");
	const forked = owed(fork.state.session);
	expect(forked.delegates ?? []).toEqual([]);
	expect(forked.pendingCloses ?? []).toEqual([]);
	expect(forked.retries ?? []).toEqual([]);
	expect(owed(source.state.session).delegates?.length).toBeGreaterThan(0);
});

test("a fork's own sessions grow along the chain: C counts B and A as its source, so it can act on a task A holds", async () => {
	const a = await sourceWithPlan("Held by the first session", "Other");
	await a.todo({ op: "start", task: "Held by the first session" });
	const b = processOver(a);
	await b.start();
	const c = processOver(b);
	await c.start();
	expect(savedSessions(c.store).snapshot(c.state.session).ownSessions).toEqual(expect.arrayContaining([c.state.session, b.state.session, a.state.session]));
	const done = await c.todo({ op: "done", task: "Held by the first session", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
});

test("a fork's start sweeps the parked PRs it shares, once, on the background runner, and closes the one gh reports merged", async () => {
	const source = host();
	await source.start();
	await source.todo({ op: "init", items: ["Parked in the source"] });
	expect((await source.todo({ op: "block", task: "Parked in the source", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	const gh = fakeGh({ [PR]: "MERGED" });
	const fork = processOver(source, { before: gh.before });
	await fork.start();
	await eventually(async () => (await show((await childNamed(source, "Parked in the source")).short_id)).issue.status, "closed");
	expect(gh.asked).toEqual([PR]);
	expect(fork.background.filter(argv => argv[0] === "gh")).toHaveLength(1);
	expect(fork.calls.filter(c => c.argv[0] === "gh")).toEqual([]);
});

test("a /clear in the process starts fresh and every session writes its own id once per bind, a parent change alone writing nothing", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Before the clear"] });
	await h.todo({ op: "append", items: ["More"] });
	expect(originWrites(h)).toHaveLength(1);
	h.state.session = crypto.randomUUID();
	h.writes.length = 0;
	expect(await viewOf(h)).not.toContain("Before the clear");
	expect(originWrites(h)).toEqual([{ key: "origin", value: h.state.session, lasts: "transcript" }]);
});

test.each([
	["with an explicit parent", undefined, async () => ({ ref: `${PROJECT}#${await issue("Explicit parent")}` })],
	["that is session-local", { kataExecutable: "/nonexistent/kata" }, async () => ({})]
] as const)("a plan %s survives the end of the process and a resume", async (_name, options, extra) => {
	const store = new Map<string, unknown>();
	const first = host({ store, options });
	await first.start();
	expect((await first.todo({ op: "init", items: ["Keep through the exit"], ...(await extra()) })).isError).toBeUndefined();
	await first.end("prompt_input_exit");
	expect(savedSessions(store).has(first.state.session)).toBe(true);
	const resumed = host({ store, session: first.state.session, options });
	await resumed.start();
	expect((await resumed.todo({ op: "view" })).result).toContain("Keep through the exit");
});

test("a job of the old session still queued at a resume runs for that session and leaves the resumed one's snapshot alone", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of the resumed session"] });
	// X has a delegate still running when its process ends: a resume of X settles it, which sends its issue back for review.
	const spawned = await first.spawn({ prompt: "Plan of the resumed session", description: "Planner" }, "agent-of-x");
	const issueRef = assignmentOf(spawned.prompt).ref;
	expect(issueRef).not.toBe("");
	await first.agentCall("agent-of-x", "Read");
	const x = first.state.session;
	await first.end();

	const gate = holdNext();
	const h = host({ store, before: gate.before });
	await h.start();
	const a = h.state.session;
	gate.arm();
	const writing = h.todo({ op: "init", items: ["Plan of the old session"] });
	await gate.entered;
	const { result: queued } = await entering(() => h.todo({ op: "view" }));
	// /resume X while both still run.
	h.state.session = x;
	const { result: resumed } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await writing;
	await queued;
	const view = await resumed;
	await eventually(async () => savedSessions(store).snapshot(a)?.sessionId === a && savedSessions(store).snapshot(x)?.sessionId === x, true);
	expect(view.result).toContain("Plan of the resumed session");
	expect(savedSessions(store).snapshot(x).plan.tasks.map((t: any) => t.content)).toEqual(["Plan of the resumed session"]);
	await eventually(async () => ((await show(issueRef)).labels ?? []).some((label: any) => label.label === "needs-review"), true);
}, 30_000);

test("a write that lands after its session ended keeps the record ended", async () => {
	const store = new Map<string, unknown>();
	const gate = holdNext();
	const h = host({ store, before: gate.before });
	await h.start();
	const a = h.state.session;
	gate.arm();
	const writing = h.todo({ op: "init", items: ["Plan the late write touches"] });
	await gate.entered;
	const { result: queued } = await entering(() => h.todo({ op: "view" }));
	// A new session replaces A while A's plan write still runs.
	h.state.session = crypto.randomUUID();
	const { result: switching } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await Promise.all([writing, queued, switching]);
	await eventually(async () => savedSessions(store).hasText(a, "Plan the late write touches") && savedSessions(store).isEnded(a), true);
});

test("a process that exits before a queued switch has run ends the record of the session it switched to", async () => {
	const store = new Map<string, unknown>();
	const saved = savedSessions(store);
	// X has an open plan and a record that was never ended (its process was killed).
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of the resumed session"] });
	const x = first.state.session;
	await eventually(async () => saved.has(x), true);
	expect(saved.isEnded(x)).toBe(false);

	const gate = holdNext();
	const h = host({ store, before: gate.before });
	await h.start();
	gate.arm();
	const writing = h.todo({ op: "init", items: ["Plan of the old session"] });
	await gate.entered;
	// /resume X while A's plan write holds the core's queue: the switch job is queued behind it.
	h.state.session = x;
	const { result: switching } = await entering(() => h.todo({ op: "view" }));
	await h.end("prompt_input_exit");
	expect(saved.isEnded(x)).toBe(true);
	gate.release();
	await Promise.all([writing, switching]);
});

test("a process that exits before a queued switch has run deletes the switched-to record that has no work, whatever the old session owes", async () => {
	const store = new Map<string, unknown>();
	// X was resumed from a record with nothing left to do.
	const x = await idleSession(store);
	const { h, gate } = await owingSession(store);
	gate.arm();
	const writing = h.todo({ op: "view" });
	await gate.entered;
	// /resume X while A's call holds the core's queue: the switch job is queued behind it.
	h.state.session = x;
	const { result: switching } = await entering(() => h.todo({ op: "view" }));
	await h.end("prompt_input_exit");
	expect(savedSessions(store).has(x)).toBe(false);
	gate.release();
	await Promise.all([writing, switching]);
});

test("a switch ends the session it leaves with that session's own debts, also when two switches wait on a slow call", async () => {
	const store = new Map<string, unknown>();
	const b = await idleSession(store), c = crypto.randomUUID();
	const { h, gate } = await owingSession(store);
	const a = h.state.session;
	gate.arm();
	const writing = h.todo({ op: "view" });
	await gate.entered;
	// The switch to c queues behind the one to b, which waits out the bind bound on the held queue; shortened, the wait ends sooner and the events keep their order.
	let toB!: Promise<unknown>, toC!: Promise<unknown>;
	await shortened(LIMITS, "sessionReadyMs", 4000, async () => {
		h.state.session = b;
		toB = (await entering(() => h.todo({ op: "view" }))).result;
		h.state.session = c;
		toC = (await entering(() => h.todo({ op: "view" }))).result;
	})();
	gate.release();
	await Promise.all([writing, toB, toC]);
	await eventually(async () => savedSessions(store).has(b), false);
	await eventually(async () => savedSessions(store).isEnded(a), true);
});

test("Write, Edit and a git commit that name a ref of the plan are denied until the refGuard option is off", async () => {
	for (const off of [false, true]) {
		const h = host(off ? { options: { kataExecutable: binary, refGuard: false } } : {});
		await h.start();
		await h.todo({ op: "init", items: ["Guarded plan item"] });
		const ref = `${PROJECT}#${(await parentOf(h.state.session)).short_id}`;
		const file = `${cwd}/notes.ts`;
		const fire = (call: Record<string, unknown>) => h.fire("tool.call", { tool_use_id: `g-${crypto.randomUUID()}`, ...call }, () => ({ result: "ok", text: "ok" }));
		const attempts = [
			{ tool: "Write", file_path: file, content: `// tracked as ${ref}` },
			{ tool: "Edit", file_path: file, old_string: "x", new_string: `// ${ref}` },
			{ tool: "MultiEdit", file_path: file, edits: [{ old_string: "x", new_string: `// ${ref}` }] },
			{ tool: "Bash", command: `git commit -m "fix ${ref}"` },
		];
		for (const attempt of attempts) {
			const result = await fire(attempt);
			if (off) { expect(result.deny).toBeUndefined(); continue; }
			expect(result.deny).toContain(ref);
			expect(result.deny).toContain("do not resolve");
			expect(result.deny).not.toContain("KATA_REF_GUARD");
		}
		for (const attempt of [{ tool: "Write", file_path: file, content: "// README.md#tasks" }, { tool: "Write", file_path: "/tmp/outside-notes.ts", content: ref }, { tool: "Bash", command: `kata comment ${ref} -m "note ${ref}"` }]) {
			expect((await fire(attempt)).deny).toBeUndefined();
		}
	}
});

// What the engine's Bash does with a command once the hook has seen it: the shell runs it and the result goes back.
const runs = (command: string) => async () => ({ isError: (await sh(command)).code !== 0 });

test("Claude adopts a claim proved by the Bash result", async () => {
	const h = host();
	await h.start();
	const ref = await issue("Shell claim");
	const command = `true; kata claim ${ref}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, runs(command));
	await h.todo({ op: "init", items: ["Shell child"] });
	expect((await show(ref)).children?.some((child: any) => child.title === "Shell child") ?? false).toBe(true);
});

test("Claude tells the lead, on the Bash result itself and once, that a piped claim did not bind, and an untracked agent then reports on the claimed issue", async () => {
	const h = host();
	await h.start();
	const ref = await issue("Piped claim");
	const command = `kata claim ${ref} --if-unowned | tail -1`;
	const first = await bash(h, command, async () => ({ result: "ok", text: "ok", isError: (await sh(command)).code !== 0 }));
	expect(String(first.context)).toContain("not the plan parent");
	expect(String(first.context)).toContain("todo init");
	const again = await bash(h, `kata claim ${ref} --if-unowned | tail -1`, () => ({ result: "ok", text: "ok" }));
	expect(again.context).toBeUndefined();
	await h.spawn({ prompt: "Survey the unrelated build system.", description: "Survey" }, "agent-survey");
	await h.agentTurn("agent-survey", "The layout is flat.");
	expect(await sessionParents("claude", h.state.session, true)).toEqual([]);
	expect(((await show(ref)).comments ?? []).some((c: any) => c.body.startsWith("Report from subagent"))).toBe(true);
});

test("Claude learns an issue from a Bash result that has only stdout", async () => {
	const h = host();
	await h.start();
	const call = (command: string, result: unknown = "ok") => h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, () => ({ result }));
	await call("kata next --agent", { stdout: "OK next issue=z7x2" });
	expect((await call('git commit -m "fix z7x2"')).deny).toBeDefined();
});

test("a Bash kata claim --ttl of a held ticket loses the TTL, by its qualified ref and by its bare short id", async () => {
	const h = host();
	await h.start();
	const [first, second] = [await issue("Held ticket"), await issue("Bare id held ticket")];
	const init = await h.todo({ op: "init", items: [`${PROJECT}#${first}: write the greeting`, `${PROJECT}#${second}: bump the version`] });
	expect(init.isError, init.result).toBeUndefined();
	for (const [ref, command] of [[first, `kata claim ${PROJECT}#${first} --ttl 2m`], [second, `kata claim ${second} --ttl 2m`]]) {
		await bash(h, command, runs(command));
		expect((await show(ref)).issue.owner).toBe("claude-builder");
		expect(await expiry(ref)).toBeNull();
	}
});

test("an item naming a ticket the session's own subagent already holds joins the plan, and the lead may not finish it", async () => {
	const h = host(); await h.start();
	const ticket = `${PROJECT}#${await issue("Delegated ticket")}`;
	await h.spawn({ prompt: `Work ${ticket} and report back.`, description: "Ticket work" }, "agent-held");
	expect((await show(ticket)).issue.metadata[KEYS.subagent]).toBeDefined();
	const item = `${ticket}: make the change`;
	const init = await h.todo({ op: "init", items: [item] });
	expect(init.isError, String(init.result)).toBeFalsy();
	const done = await h.todo({ op: "done", task: item, message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError).toBe(true);
	expect(String(done.result)).toMatch(/delegated/i);
});

// A message under 40 characters keeps the agent's words and gains the evidence; the task title is already in the wrapper.
const sentMessage = async (ref: string) => (await closesOf(ref))[0].payload.message as string;
const onlyChild = async (h: ClaudeHost) => (await childrenOf(await parentOf(h.state.session)))[0];

test("a done with a short message and evidence closes with the message, the evidence and the task title, and the comment says the same", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Update README link"] });
	const done = await h.todo({ op: "done", task: "Update README link", message: "Fixed link", evidence: ["test:bun test"] });
	expect(done.isError, done.result).toBeUndefined();
	const child = await onlyChild(h);
	expect(await sentMessage(child.short_id)).toBe(`Fixed link; verified by test:bun test (task: Update README link; ${child.qualified_id ?? child.short_id})`);
	expect((await show(child.short_id)).comments.map((c: any) => c.body).join("\n")).toContain("Done: Fixed link; verified by test:bun test\nEvidence: test:bun test");
});

test("a drop with a short reason is unchanged", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Maybe later"] });
	const dropped = await h.todo({ op: "drop", task: "Maybe later", message: "no" });
	expect(dropped.isError, dropped.result).toBeUndefined();
	const child = await onlyChild(h);
	expect(await sentMessage(child.short_id)).toContain("Reason: no.");
});

// A refused done lists what the lead's shell ran that it could have cited.
const ran = (h: ClaudeHost, command: string, output = "ok", extra: Record<string, unknown> = {}, engine?: (e: any) => any) =>
	h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command, ...extra }, engine ?? (() => ({ result: output })));
const bareDone = (h: ClaudeHost, task: string) => h.todo({ op: "done", task, message: MESSAGE, evidence: [] });
const SEEN = "Kata: seen since this task started: ";

test("a refused done names the passing test the shell ran since the task started", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test");
	const refused = await bareDone(h, "Task A");
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("evidence");
	expect(refused.result.split("\n").find((l: string) => l.startsWith("Kata: seen"))).toStartWith(`${SEEN}test:bun test (exit 0).`);
	expect((await childrenOf(await parentOf(h.state.session)))[0].status).toBe("open");
});

test("a test that failed, a backgrounded one and a failed commit are not listed", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test", "ok", {}, () => ({ isError: true, result: "Exit code 1" }));
	await ran(h, "npm test", "ok", { run_in_background: true });
	await ran(h, "git commit -m x", "nothing to commit, working tree clean", {}, () => ({ isError: true, result: "Exit code 1" }));
	await ran(h, "git commit -m x", "no bracket line here");
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
});

test("the commit sha comes from git's own line, also when the hook forwards only stdout", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, 'git commit -m "x"', "[main (root-commit) abc1234] x\n 1 file changed");
	await ran(h, "git add . && git commit -m y", { stdout: "[detached HEAD def5678] y" } as any);
	const refused = (await bareDone(h, "Task A")).result;
	expect(refused).toContain("commit:abc1234");
	expect(refused).toContain("commit:def5678");
});

test("a subagent's shell calls are not the lead's record", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test", "ok", { agentId: "sub-1" });
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
});

test("a done citing docbank:<path> links the file to the task's issue and closes with the attachment; docbank evidence on a drop is ignored", async () => {
	const link = docbankLink({ kata: async args => JSON.parse(await text(args)) });
	const h = host({ before: link.before });
	await h.start();
	await h.todo({ op: "init", items: ["Deliver the report", "Dropped item"] });
	const done = await h.todo({ op: "done", task: "Deliver the report", message: MESSAGE, evidence: ["docbank:/reports/r.pdf"] });
	expect(done.isError, done.result).toBeUndefined();
	const dropped = await h.todo({ op: "drop", task: "Dropped item", message: "Not needed any more because the work moved elsewhere.", evidence: ["docbank:/reports/r.pdf"] });
	expect(dropped.isError, dropped.result).toBeUndefined();
	const child = (await childrenOf(await parentOf(h.state.session))).find(c => c.title === "Deliver the report");
	expect(link.links).toHaveLength(1);
	expect(link.links[0][3]).toEndWith(child.short_id);
	expect(link.links[0]).toContain("--reuse-existing");
	const id = attachmentIdOf("/reports/r.pdf");
	expect((await closesOf(child.short_id))[0].payload.evidence.some((e: any) => e.type === "attachment" && e.attachment_id === id)).toBe(true);
});

// A block that cites a PR parks the task on it; a later session start closes it once gh says the PR merged.
const PR = "https://github.com/o/r/pull/9";
const metaOf = async (ref: string) => (await show(ref)).issue.metadata as Record<string, unknown>;
const childNamed = async (h: ClaudeHost, title: string) => (await childrenOf(await parentOf(h.state.session))).find(c => c.title === title);
const ghAnswer = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: exitCode ? "gh: not logged in" : "", isStdoutTruncated: false, isStderrTruncated: false });
// A gh that answers `gh pr view <url> --json state` from `states` (a url's state, `fail` for a nonzero exit, `missing` for no executable); every other call goes to Kata.
function fakeGh(states: Record<string, string>) {
	const asked: string[] = [];
	return {
		asked,
		states,
		before: async (argv: string[]) => {
			if (argv[0] !== "gh") return undefined;
			expect(argv.slice(1, 3)).toEqual(["pr", "view"]);
			expect(argv.slice(4)).toEqual(["--json", "state"]);
			asked.push(argv[3]);
			const state = states[argv[3]] ?? "OPEN";
			if (state === "missing") throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
			return state === "fail" ? ghAnswer("", 1) : ghAnswer(JSON.stringify({ state }));
		}
	};
}
// A session that parks `titles` on `urls` and ends, and the store it leaves.
async function parked(titles: string[], urls: string[]) {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: titles });
	for (const [i, title] of titles.entries()) {
		const blocked = await first.todo({ op: "block", task: title, reason: "review", evidence: [`pr:${urls[i]}`] });
		expect(blocked.isError, blocked.result).toBeUndefined();
	}
	await first.end("clear");
	return { store, session: first.state.session };
}

test("block with pr:<url> parks the task: the PR is recorded, attention asks for review, the task is blocked", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Ship the change"] });
	const blocked = await h.todo({ op: "block", task: "Ship the change", reason: "review", evidence: [`pr:${PR}`] });
	expect(blocked.isError, blocked.result).toBeUndefined();
	expect(blocked.result).toContain("Ship the change");
	const meta = await metaOf((await childNamed(h, "Ship the change")).short_id);
	expect(meta["work.pr_url"]).toBe(PR);
	expect(meta["work.attention"]).toBe("needs-human");
	expect(meta["work.attention_msg"]).toBe(`Waiting on review of ${PR}: review`);
	expect(meta["todo.status"]).toBe("blocked");

	await h.todo({ op: "unblock", task: "Ship the change" });
	const released = await metaOf((await childNamed(h, "Ship the change")).short_id);
	expect(released["work.attention"]).toBe("ok");
	expect(released["work.pr_url"]).toBe(PR);
	await h.todo({ op: "block", task: "Ship the change", reason: "waiting on a person" });
	const stuck = await metaOf((await childNamed(h, "Ship the change")).short_id);
	expect(stuck["work.attention"]).toBe("stuck");
	expect(stuck["work.attention_msg"]).toBe("waiting on a person");
});

test("a resumed session closes a task parked on a merged PR with pr:<url>, and tells the lead once; OPEN and CLOSED PRs stay parked", async () => {
	const { store, session } = await parked(["Merged one", "Still open", "Closed unmerged"], [PR, "https://github.com/o/r/pull/10", "https://github.com/o/r/pull/11"]);
	const gh = fakeGh({ [PR]: "MERGED", "https://github.com/o/r/pull/10": "OPEN", "https://github.com/o/r/pull/11": "CLOSED" });
	const h = host({ store, session, before: gh.before });
	await h.start();
	const merged = await childNamed(h, "Merged one");
	await eventually(async () => (await show(merged.short_id)).issue.status, "closed");
	const close = (await closesOf(merged.short_id))[0];
	expect(close.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
	expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
	expect(close.payload.message).toContain(PR);
	expect(close.payload.message).toContain("Merged one");
	const meta = await metaOf(merged.short_id);
	expect(meta["todo.status"]).toBe("completed");
	expect(meta["work.attention"]).not.toBe("needs-human");
	const open = await childNamed(h, "Still open"), closed = await childNamed(h, "Closed unmerged");
	for (const child of [open, closed]) {
		expect((await show(child.short_id)).issue.status).toBe("open");
		expect((await metaOf(child.short_id))["todo.status"]).toBe("blocked");
	}
	const next = await h.todo({ op: "append", items: ["The next job"] });
	const mergedLines = next.result.split("\n").filter((l: string) => l.startsWith("Kata:") && l.includes(PR));
	expect(mergedLines).toHaveLength(1);
	expect(mergedLines[0]).toContain(`${merged.qualified_id} ("Merged one")`);
	expect(mergedLines[0]).toContain("closed");
	expect((await h.todo({ op: "append", items: ["The job after"] })).result).not.toMatch(/^Kata: PR /m);
	expect(gh.asked.sort()).toEqual([PR, "https://github.com/o/r/pull/10", "https://github.com/o/r/pull/11"].sort());
	// gh runs on the spawn a hook's end does not cancel, never on the start event's own run.
	expect(h.background.filter(argv => argv[0] === "gh")).toHaveLength(3);
	expect(h.calls.filter(c => c.argv[0] === "gh")).toEqual([]);
});

test("the sweep asks gh once per PR and for at most parkedPrMax of them", async () => {
	const shared = await parked(["Twin one", "Twin two"], [PR, PR]);
	const gh = fakeGh({ [PR]: "MERGED" });
	const h = host({ store: shared.store, session: shared.session, before: gh.before });
	await h.start();
	await eventually(async () => (await childrenOf(await parentOf(h.state.session))).map(c => c.status).sort(), ["closed", "closed"]);
	expect(gh.asked).toEqual([PR]);

	// The sweep asks in order; the last PR it may ask is merged, so its task closing means no later PR was going to be asked.
	const urls = Array.from({ length: LIMITS.parkedPrMax + 2 }, (_, i) => `https://github.com/o/r/pull/${100 + i}`);
	const many = await parked(urls.map((_, i) => `Many ${i}`), urls);
	const manyGh = fakeGh({ [urls[LIMITS.parkedPrMax - 1]!]: "MERGED" });
	const m = host({ store: many.store, session: many.session, before: manyGh.before });
	await m.start();
	await eventually(async () => (await childNamed(m, `Many ${LIMITS.parkedPrMax - 1}`)).status, "closed");
	expect(manyGh.asked).toEqual(urls.slice(0, LIMITS.parkedPrMax));
}, 60_000);

test("a gh that is missing or fails leaves the parked task alone and unannounced, is asked again at the next start, and a PR on another host is asked about too", async () => {
	const other = "https://git.example.com/o/r/pull/9";
	for (const state of ["missing", "fail"]) {
		const { store, session } = await parked(["Unknown PR", "Private host"], [PR, other]);
		// The second PR is asked after the first; its merge closing the task shows the sweep went past the failed ask.
		const gh = fakeGh({ [PR]: state, [other]: "MERGED" });
		const h = host({ store, session, before: gh.before });
		await h.start();
		await eventually(async () => (await childNamed(h, "Private host")).status, "closed");
		expect(gh.asked).toEqual([PR, other]);
		expect((await childNamed(h, "Unknown PR")).status).toBe("open");
		const view = await h.todo({ op: "view" });
		expect(view.isError).toBeUndefined();
		expect(view.result.split("\n").filter((l: string) => l.startsWith("Kata:") && l.includes(PR))).toEqual([]);
		await h.end("clear");
		const again = fakeGh({ [PR]: "MERGED" });
		const next = host({ store, session, before: again.before });
		await next.start();
		await eventually(async () => (await childNamed(next, "Unknown PR")).status, "closed");
		expect(again.asked).toEqual([PR]);
	}
}, 60_000);

test("the sweep asks about no task whose wait stopped being the PR's, and none when Kata is down at the start", async () => {
	const second = "https://github.com/o/r/pull/10";
	const { store, session } = await parked(["Re-blocked", "Control"], [PR, second]);
	const probe = host({ store, session });
	await probe.start();
	await probe.todo({ op: "block", task: "Re-blocked", reason: "waiting on a person" });
	await probe.end("clear");
	const gh = fakeGh({ [PR]: "MERGED", [second]: "MERGED" });
	const h = host({ store, session, before: gh.before });
	await h.start();
	await eventually(async () => (await childNamed(h, "Control")).status, "closed");
	expect(gh.asked).toEqual([second]);
	expect((await childNamed(h, "Re-blocked")).status).toBe("open");

	const waiting = await parked(["Waiting while down"], [PR]);
	const down = fakeGh({ [PR]: "MERGED" });
	let tried = 0;
	const offline = host({ store: waiting.store, session: waiting.session, before: async argv => {
		if (argv[0] === "gh") return down.before(argv);
		tried++;
		throw Object.assign(new Error("spawn kata ENOENT"), { code: "ENOENT" });
	} });
	await offline.start();
	await offline.todo({ op: "view" });
	expect(tried).toBeGreaterThan(0);
	expect(down.asked).toEqual([]);
});

test("a model's own done on a parked task goes the normal path, keeps work.pr_url and ends the wait", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Merged by me"] });
	await h.todo({ op: "block", task: "Merged by me", reason: "review", evidence: [`pr:${PR}`] });
	const done = await h.todo({ op: "done", task: "Merged by me", message: MESSAGE, evidence: [`pr:${PR}`] });
	expect(done.isError, done.result).toBeUndefined();
	const child = await childNamed(h, "Merged by me");
	expect((await show(child.short_id)).issue.status).toBe("closed");
	const meta = await metaOf(child.short_id);
	expect(meta["work.pr_url"]).toBe(PR);
	expect(meta["work.attention"]).toBe("ok");
});

// What the lead's own session is labelled with, and what the sweep and a plan task's close leave out of it.
const labelling = (gh: ReturnType<typeof fakeGh>) => {
	const av = fakeAgentsview();
	process.env.KATA_AGENTSVIEW_LABELS = "on";
	const before = (argv: string[]) => argv[0] === "agentsview"
		? av.run(argv.slice(1), { cwd: "", timeout: 0 }).then(r => ({ exitCode: r.code, stdout: r.stdout, stderr: r.stderr ?? "" }))
		: gh.before(argv);
	return { av, before };
};

test("the PR sweep closes a ticket item's ticket without labelling the lead with it; a ticket item that is not the last one only marks done and the notice says the ticket is open", async () => {
	const [whole, shared] = [`${PROJECT}#${await issue("Sweep whole ticket")}`, `${PROJECT}#${await issue("Sweep shared ticket")}`];
	const first = host();
	await first.start();
	const items = [`${whole}: ship the whole`, `${shared}: ship part one`, `${shared}: ship part two`];
	await first.todo({ op: "init", items });
	for (const item of items.slice(0, 2)) expect((await first.todo({ op: "block", task: item, reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	const [store, session] = [first.store, first.state.session];
	await first.end("clear");
	const gh = fakeGh({ [PR]: "MERGED" }), { av, before } = labelling(gh);
	const h = host({ store, session, before });
	await h.start();
	await eventually(async () => (await show(whole)).issue.status, "closed");
	const next = await h.todo({ op: "append", items: ["Something after"] });
	const lines = next.result.split("\n").filter((l: string) => l.startsWith("Kata: PR "));
	expect(lines.some((l: string) => l.includes(`${whole} ("${whole}: ship the whole")`) && l.includes("closed"))).toBe(true);
	expect(lines.some((l: string) => l.includes(`${shared} ("${shared}: ship part one")`) && l.includes("still open"))).toBe(true);
	expect((await show(shared)).issue.status).toBe("open");
	// A close the lead's own shell makes of a ticket outside the plan is labelled: once its label is there, a label the sweep's closes would have added is too.
	const outside = await issue("Sweep sentinel");
	await text(["close", outside, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this at all.", "--json"]);
	await bash(h, `kata close ${PROJECT}#${outside} --wontfix --message x`, () => ({ result: "ok" }));
	await eventually(async () => av.labels.some(l => l.includes(`${PROJECT}#${outside}`)), true);
	expect(av.labels.filter(l => l.includes(whole) || l.includes(shared))).toEqual([]);
});

test("a close of a plan task in the lead's shell does not label the lead; one of a ticket outside the plan does", async () => {
	const { av, before } = labelling(fakeGh({}));
	const h = host({ before });
	await h.start();
	await h.todo({ op: "init", items: ["Shell closed task"] });
	const task = await childNamed(h, "Shell closed task"), outside = await issue("Shell closed outside");
	const parent = await parentOf(h.state.session);
	await eventually(async () => av.labels, [`${h.state.session} kata=${parent.qualified_id}`]);
	for (const ref of [task.short_id, outside]) {
		await text(["close", ref, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this at all.", "--json"]);
		await bash(h, `kata close ${PROJECT}#${ref} --wontfix --message x`, () => ({ result: "ok" }));
	}
	await eventually(async () => av.labels.some(l => l.includes(`${PROJECT}#${outside}`)), true);
	expect(av.labels).toEqual([`${h.state.session} kata=${parent.qualified_id}`, `${h.state.session} kata=${PROJECT}#${outside}`]);
});

test("a /branch fork of the running process keeps the record of the shell's runs", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test");
	await branch(h);
	const refused = await bareDone(h, "Task A");
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain(`${SEEN}test:bun test (exit 0)`);
});

test("a /clear and a /branch fork are new sessions: each is labelled under its own id, with the parent it adopts or creates", async () => {
	const { av, before } = labelling(fakeGh({}));
	const h = host({ before });
	await h.start();
	await h.todo({ op: "init", items: ["Before the clear"] });
	const [first, parent] = [h.state.session, await parentOf(h.state.session)];
	await eventually(async () => av.labels, [`${first} kata=${parent.qualified_id}`]);
	await branch(h);
	await h.todo({ op: "view" });
	const fork = h.state.session;
	await eventually(async () => av.labels, [`${first} kata=${parent.qualified_id}`, `${fork} kata=${parent.qualified_id}`]);
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "init", items: ["After the clear"] });
	const cleared = h.state.session, created = await parentOf(cleared);
	expect(created.qualified_id).not.toBe(parent.qualified_id);
	await eventually(async () => av.labels, [`${first} kata=${parent.qualified_id}`, `${fork} kata=${parent.qualified_id}`, `${cleared} kata=${created.qualified_id}`]);
});

test("the sent-plan record lasts with the transcript, so a rewind restores the record of that point", async () => {
	const sentWrites = (h: ClaudeHost) => h.writes.filter(w => w.key === "sent");
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Rewind the plan"] });
	await h.prompt();
	await h.fire("session.compact", { trigger: "auto", messages: [] });
	expect(sentWrites(h).length).toBeGreaterThan(1);
	expect(sentWrites(h).every(w => w.lasts === "transcript")).toBe(true);
	expect(h.kept().has("sent")).toBe(true);
});

// Claude Code drops a hook-added tool mid-session and answers its calls with this text (the engine's form for any tool name).
const refusal = (tool: string, uuid = `row-${unique()}`) => ({
	role: "user",
	text: "",
	toolUses: [],
	uuid,
	toolResults: [{ tool_use_id: "toolu_1", isError: true, text: `<tool_use_error>Error: No such tool available: ${tool}. ${tool} is still listed for this conversation, but nothing in this session provides it right now.</tool_use_error>` }]
});

const bashRows = (n: number) => Array.from({ length: n }, (_, i) => [
	{ role: "assistant", text: "", uuid: `a-bash-${i}`, toolUses: [{ tool_use_id: `toolu_b${i}`, tool: "Bash", input: {}, text: "ok" }] },
	{ role: "user", text: "", toolUses: [], uuid: `u-bash-${i}`, toolResults: [{ tool_use_id: `toolu_b${i}`, text: "ok" }] }
]).flat();

const todoRows = (id: string, isError = false) => [
	{ role: "assistant", text: "", uuid: `a-${id}`, toolUses: [{ tool_use_id: id, tool: "todo", input: {}, text: isError ? "No such task" : "ok", ...(isError ? { isError } : {}) }] },
	{ role: "user", text: "", toolUses: [], uuid: `u-${id}`, toolResults: [{ tool_use_id: id, text: isError ? "No such task" : "ok", ...(isError ? { isError } : {}) }] }
];

// Claude marks todo unavailable the turn it finds a refusal; the toast is the mark's only edge, so a second toast on a later refusal shows the mark was cleared before it.
const HINT = "Finish the plan with the kata CLI";
const hinted = async (h: ClaudeHost) => ((await h.prompt()).context ?? []).join("\n").includes(HINT);

test("a refused todo call at turn end is told once: a toast, one tool re-list, and a line on the next prompt only", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	expect(h.invalidated.filter(e => e === "tool.list")).toHaveLength(1);
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	expect(h.invalidated.filter(e => e === "tool.list")).toHaveLength(1);
	expect(await hinted(h)).toBe(true);
	expect(await hinted(h)).toBe(false);
});

test("a refusal of another tool is ignored; a todo call that works, or one the core answers with an error, clears the mark so the next refusal is told again", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("WebFetch"));
	await h.turnComplete();
	expect(h.toasts).toEqual([]);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	expect((await h.todo({ op: "init", items: ["Back again"] })).isError).toBeUndefined();
	expect(await hinted(h)).toBe(false);
	// The refusal still in the last rows is the old one: it is not told again.
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(2);
	expect((await h.todo({ op: "done", task: "No such task anywhere" })).isError).toBe(true);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(3);
});

test.each([
	["a todo call that worked", () => todoRows("toolu_ok"), 0],
	["a todo call the core answered with an error", () => todoRows("toolu_e1", true), 0],
	["rows of other tools", () => bashRows(5), 1]
])("a refused todo call followed in the same turn by %s: told %i time(s)", async (_, after, toasts) => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"), ...after());
	await h.turnComplete();
	expect(h.toasts).toHaveLength(toasts);
	h.thread.push(...bashRows(5));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(toasts);
	expect(await hinted(h)).toBe(toasts === 1);
});

test("a new session (/clear, /resume) starts with todo available and its model is not hinted; a refusal found in its first turn is told and hinted", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "init", items: ["Fresh session plan"] });
	expect(await hinted(h)).toBe(false);
	h.state.session = crypto.randomUUID();
	await h.prompt();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(2);
	expect(await hinted(h)).toBe(true);
});

test("a cursor row compaction removed does not bring back a refusal a todo call already cleared, and a refusal written after it is found", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo", "row-old"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	await h.todo({ op: "init", items: ["Cleared after the refusal"] });
	// Compaction rewrote the transcript: the cursor row is gone, the refusal stays with the clearing call's result row after it.
	h.thread.splice(0, h.thread.length, refusal("todo", "row-old-2"), ...todoRows("toolu_c"), ...bashRows(1));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(2);

	const fresh = host();
	await fresh.start();
	fresh.thread.push(refusal("WebFetch", "row-before"));
	await fresh.turnComplete();
	fresh.thread.splice(0, fresh.thread.length, ...bashRows(3), refusal("todo"));
	await fresh.turnComplete();
	expect(fresh.toasts).toHaveLength(1);
});

test("a todo call that works while the turn end reads does not let the older refusal mark again", async () => {
	const h = host();
	await h.start();
	h.thread.push(...bashRows(1));
	await h.turnComplete();
	h.thread.push(refusal("todo"));
	const messages = h.$.session.messages;
	let release!: () => void;
	const gate = new Promise<void>(resolve => (release = resolve));
	let reading!: () => void;
	const started = new Promise<void>(resolve => (reading = resolve));
	h.$.session.messages = async (args: any) => {
		const rows = await messages(args);
		reading();
		await gate;
		return rows;
	};
	const ended = h.turnComplete();
	await started;
	expect((await h.todo({ op: "init", items: ["During the scan"] })).isError).toBeUndefined();
	release();
	await ended;
	expect(h.toasts).toEqual([]);
	expect(await hinted(h)).toBe(false);
});

test("a refusal an earlier process wrote, still in the rows after a resume or a compaction, is not told; a refusal after it is", async () => {
	const h = host();
	const old = refusal("todo", "row-old-process");
	h.thread.push(old, ...bashRows(1));
	await h.start();
	await h.prompt();
	h.thread.splice(0, h.thread.length, old);
	await h.turnComplete();
	expect(h.toasts).toEqual([]);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
});

test("a /clear while a turn end reads the rows does not mark the new session, and a subagent's turn end never marks", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete("agent-1");
	expect(h.toasts).toEqual([]);
	const messages = h.$.session.messages;
	h.$.session.messages = async (args: any) => {
		const rows = await messages(args);
		h.state.session = crypto.randomUUID();
		return rows;
	};
	await h.turnComplete();
	expect(h.toasts).toEqual([]);
	expect(await hinted(h)).toBe(false);
});

// A todo op reads the plan parent once and checks a task from the row that read returned: no `kata show` of the task itself.

// The parent is read once to load the plan; only an op that closed a task reads it again, for the audit of an automatic parent.

// A host's `before` that lets the load's parent read through and writes to `ref` ahead of the next Kata call: the plan's row for it is stale from then on.
const staleAfterLoad = (ref: () => string, then?: (argv: string[], init: any) => Promise<unknown> | undefined) => {
	let armed = false, seen = 0;
	return {
		arm: () => { armed = true; seen = 0; },
		before: async (argv: string[], init: any) => {
			if (armed && ++seen === 2) { armed = false; await kata(["meta", "set", ref(), "zz.note", "changed by another writer", "--json"]); }
			return then?.(argv, init);
		}
	};
};

test("a start that sends another task back stops on a task another writer changed since the plan was read, and the other task stays in progress", async () => {
	let beta = "";
	const stale = staleAfterLoad(() => beta);
	const h = host({ before: stale.before });
	await h.start();
	await h.todo({ op: "init", items: ["Stale alpha", "Stale beta"] });
	const kids = await childrenOf(await parentOf(h.state.session));
	beta = kids.find(c => c.title === "Stale beta").qualified_id;
	await h.todo({ op: "start", task: "Stale alpha" });
	stale.arm();
	const out = await h.todo({ op: "start", task: "Stale beta" });
	expect(out.isError).toBe(true);
	expect(out.result).toContain("changed since the task was selected");
	const meta = async (title: string) => (await show(kids.find(c => c.title === title).qualified_id)).issue.metadata;
	expect((await meta("Stale alpha"))["todo.status"]).toBe("in_progress");
	expect((await meta("Stale beta"))["todo.status"]).toBe("pending");
});

test("a done that links Docbank files stops on a task another writer changed since the plan was read, before it links anything", async () => {
	let ref = "";
	const link = docbankLink({ kata: async args => JSON.parse(await text(args)) });
	const stale = staleAfterLoad(() => ref, link.before);
	const h = host({ before: stale.before });
	await h.start();
	await h.todo({ op: "init", items: ["Stale report"] });
	ref = (await childrenOf(await parentOf(h.state.session)))[0].qualified_id;
	await h.todo({ op: "start", task: "Stale report" });
	stale.arm();
	const out = await h.todo({ op: "done", task: "Stale report", message: MESSAGE, evidence: ["docbank:/reports/stale.pdf"] });
	expect(out.isError).toBe(true);
	expect(out.result).toContain("changed since the task was selected");
	expect(link.links).toHaveLength(0);
});

test("init that replaces a plan checks the tasks it touches from the parent's own read, and append adds its new tasks without reading the parent again", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reread alpha", "Reread beta"] });
	const parent = await parentOf(h.state.session);
	const kids = await childrenOf(parent);
	const refs = kids.map(c => c.short_id as string);
	const shows = (since: number, of: string[]) => h.calls.slice(since).filter(c => c.argv.includes("show") && c.argv.some(a => of.some(r => a === r || a.endsWith(`#${r}`)))).length;
	let before = h.calls.length;
	const replaced = await h.todo({ op: "init", items: ["Reread alpha", "Reread gamma"], replace: true });
	expect(replaced.isError, replaced.result).toBeUndefined();
	expect(shows(before, refs)).toBe(0);
	before = h.calls.length;
	const added = await h.todo({ op: "append", items: ["Reread delta"] });
	expect(added.isError, added.result).toBeUndefined();
	expect(added.result).toContain("Reread delta");
	expect(shows(before, [parent.short_id])).toBe(1);
});

test("an appended item citing a ticket gets its own issue, a related link and one lead line; ticket items, the plan's parent and unknown projects give none", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Cite base"] });
	const parent = await parentOf(h.state.session);
	const t = await issue("Cited ticket");
	const cited = `${PROJECT}#${t}`;
	const result = await h.todo({ op: "append", items: [`Review the gaps (${cited})`] });
	expect(String(result.result)).toContain(`cites ${cited}`);
	const item = (await childrenOf(parent)).find(c => c.title === `Review the gaps (${cited})`);
	expect(JSON.stringify((await show(item.short_id)).links ?? [])).toContain(t);
	const github = `Read the GitHub thread ${PROJECT}#2041`;
	for (const entry of [`${cited}: review`, `Review the parent (${PROJECT}#${parent.short_id})`, "Mention nope#abcd", github]) {
		const other = await h.todo({ op: "append", items: [entry] });
		expect(String(other.result)).not.toContain(" cites ");
	}
	expect((await childrenOf(parent)).some(c => c.title === github)).toBe(true);
	// The first cited ref Kata lacks is skipped; a ref that is already a plan item is no cite.
	const later = `${PROJECT}#${await issue("Later cited ticket")}`;
	const second = await h.todo({ op: "append", items: [`Port ${PROJECT}#2041 and ${cited} into ${later}`] });
	expect(String(second.result)).toContain(`cites ${later}`);
});

test("items that cite tickets in one call are told in one line", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Cite batch base"] });
	const [t1, t2] = [await issue("First cited"), await issue("Second cited")];
	const lines = String((await h.todo({ op: "append", items: [`Check ${PROJECT}#${t1}`, `Check ${PROJECT}#${t2}`] })).result).split("\n").filter(line => line.includes(" cites "));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain(`${PROJECT}#${t1}`);
	expect(lines[0]).toContain(`${PROJECT}#${t2}`);
	// A ticket the same call plans as its own item is no cite.
	const t3 = `${PROJECT}#${await issue("Planned in the same call")}`;
	const same = await h.todo({ op: "append", items: [`${t3}: fix the parser`, `Write tests for ${t3}`] });
	expect(String(same.result)).not.toContain(" cites ");
	const t4 = `${PROJECT}#${await issue("Planned after its cite")}`;
	const swapped = await h.todo({ op: "append", items: [`Write tests for ${t4}`, `${t4}: fix the lexer`] });
	expect(String(swapped.result)).not.toContain(" cites ");
});

test("a claim of the plan parent leaves no stale note, and an init that binds another parent clears notes of earlier claims", async () => {
	const h = host();
	await h.start();
	const ok = () => ({ result: "ok", text: "ok" });
	const a = await issue("Claimed plan parent");
	const stray = await issue("Stray claim");
	await bash(h, `kata claim ${stray} --if-unowned | tail -1`, ok);
	await bash(h, `kata claim ${a} --if-unowned | tail -1`, ok);
	await h.todo({ op: "init", ref: a, items: ["Under A"] });
	const after = await bash(h, "true", ok);
	expect(String(after.context ?? "")).not.toContain("not the plan parent");
	await bash(h, `kata claim ${a} --if-unowned | tail -1`, ok);
	const again = await bash(h, "true", ok);
	expect(String(again.context ?? "")).not.toContain("not the plan parent");
});

// A Workflow the lead launched: the tasks it has in progress wait on it, and a Stop or a notification ends the wait.
const launchWorkflow = (h: ClaudeHost, call: string, name = "research") =>
	h.fire("tool.call", { tool: "Workflow", tool_use_id: call, script: `export const meta = { name: "${name}" };\nagent({ prompt: "Scan" });` }, () => ({ result: { status: "async_launched", taskId: `task_${call}`, runId: "wf_w" }, text: "launched" }));
const stopWith = (h: ClaudeHost, background_tasks?: unknown[]) => h.fire("classic.Stop", { stop_hook_active: false, last_assistant_message: "Done for now.", ...(background_tasks ? { background_tasks } : {}) });
const running = (type: string) => ({ id: "bg1", type, status: "running", description: "work" });

test("a Stop with a Workflow, a subagent or a shell running does not remind or count; a monitor alone does not silence it", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reminded task"] });
	await h.todo({ op: "start", task: "Reminded task" });
	await h.prompt("go");
	for (const type of ["workflow", "subagent", "shell"]) expect((await stopWith(h, [running(type)])).block, type).toBeUndefined();
	const progress = () => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command: "true" }, () => ({ result: "ok", text: "ok" }));
	expect((await stopWith(h, [running("monitor")])).block).toContain("Reminded task");
	await progress();
	expect((await stopWith(h, [])).block).toContain("Reminded task");
});

test("a task in progress waits on a launched Workflow, shows it, and is the lead's again when its notification arrives", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task", "Pending task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_wait_1");
	expect(((await h.todo({ op: "view" })).result as string)).toContain("Reviewed task (");
	expect(((await h.todo({ op: "view" })).result as string)).toContain("waiting on Workflow research");
	await h.prompt("go");
	const reminded = (await stopWith(h)).block as string;
	expect(reminded).toContain("Pending task");
	expect(reminded).not.toContain("Reviewed task");
	const ended = await h.prompt("<task-notification>\n<task-id>task_toolu_wait_1</task-id>\n<tool-use-id>toolu_wait_1</tool-use-id>\n<status>failed</status>\n</task-notification>", "task-notification");
	expect(ended.context.join("\n")).toContain("ended (failed)");
	expect(((await h.todo({ op: "view" })).result as string)).not.toContain("waiting on Workflow");
});

test("a Stop that lists no Workflow ends the waits, and the next result tells the lead to review", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_wait_2");
	await stopWith(h, [running("workflow")]);
	expect(((await h.todo({ op: "view" })).result as string)).toContain("waiting on Workflow research");
	await stopWith(h, []);
	expect(((await h.todo({ op: "view" })).result as string)).toContain("Workflow research ended");
});

test("two Workflow launches over one in-progress task: the task waits until the last ends, and a task closed meanwhile is not named", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task", "Other task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_two_a", "first");
	await launchWorkflow(h, "toolu_two_b", "second");
	const note = (id: string) => h.prompt(`<task-notification>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`, "task-notification");
	expect((await note("toolu_two_a")).context.join("\n")).not.toContain("ended");
	expect(((await h.todo({ op: "view" })).result as string)).toContain("waiting on Workflow");
	expect((await note("toolu_two_b")).context.join("\n")).toContain("Workflow second ended");
	await h.todo({ op: "start", task: "Other task" });
	await launchWorkflow(h, "toolu_two_c", "third");
	await h.todo({ op: "done", task: "Other task", message: MESSAGE, evidence: EVIDENCE });
	expect((await note("toolu_two_c")).context?.join("\n") ?? "").not.toContain("ended");
});

test("a task-notification prompt that is dropped leaves its wait-ended line for the next todo result", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_drop");
	await h.fire("prompt.submit", { text: "<tool-use-id>toolu_drop</tool-use-id><status>failed</status>", wait: true, origin: { kind: "task-notification" } }, () => ({ drop: "busy" }));
	expect(((await h.todo({ op: "view" })).result as string)).toContain("Workflow research ended (failed)");
});

test("a Stop that ends two waits over one task names the task once", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_once_a", "first");
	await launchWorkflow(h, "toolu_once_b", "second");
	await stopWith(h, []);
	const result = (await h.todo({ op: "view" })).result as string;
	expect(result.split("\n").filter(line => line.includes("waited on it"))).toHaveLength(1);
});
