import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { savedSnapshot } from "../../core/saved-state";
import { claudeKata, entering, PROJECT, type ClaudeHost } from "./claude-fixture";
import { runtime } from "../../plugins/claude-code/src/lead";
import { assignmentOf, attachmentIdOf, docbankLink, EVIDENCE, eventually, fakeAgentsview, holdKata, holdNext, MESSAGE, shortened, unique } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/claude-code/core/limits";
import { quote } from "../../core/shell-lex";

// The Claude mod's todo tool and session handling, against a real Kata: a hand-made `$` stands in for the engine.
const { host, kata, show, text, closesOf, cwd, issue, binary, sessionParents, sh, expiry, env } = claudeKata("claude-todo");

const bash = (h: ClaudeHost, command: string, engine: (e: any) => any = e => e) => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command }, engine);
const parentOf = async (id: string) => (await sessionParents("claude", id, true))[0];
const childrenOf = async (parent: any) => (await show(parent.short_id)).children as any[];
const entriesOf = (store: Map<string, unknown>, id: string) => ((store.get(`session/${id}`) as any)?.entries ?? []) as any[];
const snapshotOf = (store: Map<string, unknown>, id: string) => savedSnapshot(entriesOf(store, id), "claude") as any;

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

test("an empty KATA_CLOSE_TRANSCRIPT_ENABLED reaches the plugin's own close and a Bash close rewrite as '', so Kata's config decides", async () => {
	const closeCommand = (ref: string) => `kata close ${ref} --done --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`;
	const h = host({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "" } });
	await h.start();
	const ref = await issue("Closed with the switch empty");
	const rewritten = (await bash(h, closeCommand(ref))).command;
	expect(rewritten).toContain("KATA_CLOSE_TRANSCRIPT_ENABLED=''");
	expect(rewritten).not.toContain("KATA_CLOSE_TRANSCRIPT_ENABLED='true'");
	const ran = await sh(rewritten);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await closesOf(ref))[0].payload.transcript).toBeUndefined();

	await h.todo({ op: "init", items: ["Only task"] });
	const done = await h.todo({ op: "done", task: "Only task", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
	const parent = await parentOf(h.state.session);
	const [child] = await childrenOf(parent);
	expect((await closesOf(child.short_id))[0].payload.transcript).toBeUndefined();
});

test("a failed call is an error result carrying the plan, and a bad op is refused before Kata", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Only task"] });
	const refused = await h.todo({ op: "done", task: "Only task", message: "   ", evidence: EVIDENCE });
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("Only task");
	const before = h.calls.length;
	const unknown = await h.todo({ op: "explode" });
	expect(unknown.isError).toBe(true);
	expect(h.calls.length).toBe(before);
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
	const key = `session/${first.state.session}`;
	expect(store.has(key)).toBe(true);
	expect([...store.keys()].filter(k => k.startsWith("session/"))).toEqual([key]);
	await first.end("clear");
	expect(store.has(key)).toBe(true);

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
	expect(h.store.has(`session/${old}`)).toBe(true);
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
	expect(h.store.has(`session/${h.state.session}`)).toBe(false);
});

test("start prunes ended sessions past their keep time and keeps recent ones, running ones and one that still owes work", async () => {
	const store = new Map<string, unknown>();
	const day = 86_400_000,
		now = Date.now();
	const record = (updatedAt: number, endedAt?: number) => ({ directory: cwd, entries: [], updatedAt, ...(endedAt ? { endedAt } : {}) });
	const owing = host({ store });
	await owing.start();
	await owing.todo({ op: "init", items: ["Still open at the end"] });
	await owing.end("prompt_input_exit");
	const owingKey = `session/${owing.state.session}`;
	store.set(owingKey, { ...(store.get(owingKey) as object), updatedAt: now - 10 * day, endedAt: now - 10 * day });
	store.set("session/old-ended", record(now - 20 * day, now - 10 * day));
	store.set("session/recent-ended", record(now - day, now - day));
	store.set("session/stale-running", record(now - 40 * day));
	store.set("session/other-running", record(now - day));
	const h = host({ store });
	await h.start();
	await eventually(async () => ["session/old-ended", "session/stale-running"].filter(key => store.has(key)), []);
	expect(["session/recent-ended", "session/other-running", owingKey].filter(key => !store.has(key))).toEqual([]);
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
	const owingKey = `session/${owing.state.session}`;
	const owed = store.get(owingKey) as { entries: unknown[] };
	store.set(owingKey, { ...owed, entries: [...owed.entries, pad], updatedAt: now - 3 * day, endedAt: now - 3 * day });
	store.set("session/older-done", { entries: [pad], updatedAt: now - 2 * day, endedAt: now - 2 * day });
	store.set("session/newer-done", { entries: [pad], updatedAt: now - day, endedAt: now - day });
	store.set("session/running", { entries: [pad], updatedAt: now - day });
	const h = host({ store });
	await h.start();
	await eventually(async () => ["session/older-done", "session/newer-done"].filter(key => store.has(key)), []);
	expect([owingKey, "session/running"].filter(key => !store.has(key))).toEqual([]);
});

test("an unknown op is refused with the ops there are and changes nothing", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Only task"] });
	const before = (await h.todo({ op: "view" })).result;
	const bad = await h.todo({ op: "bogus" });
	expect(bad.isError).toBe(true);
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
	failing = `session/${h.state.session}`;
	expect((await h.todo({ op: "view" })).isError).toBe(true);
	await h.todo({ op: "init", items: ["New session's task"] });
	await eventually(async () => JSON.stringify(entriesOf(store, h.state.session)).includes("New session's task"), true);
	expect(JSON.stringify(entriesOf(store, old))).not.toContain("New session's task");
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
	expect(store.has(`session/${origin}`)).toBe(true);
	expect(store.has(`session/${source.state.session}`)).toBe(true);
});

test("/branch binds the fork's own id as a fork of the session it leaves, and a later /clear is no fork", async () => {
	const store = new Map<string, unknown>();
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Shared by the branch"] });
	const origin = running.state.session;
	await branch(running);
	expect((await running.todo({ op: "view" })).result).toContain("Shared by the branch");
	expect(entriesOf(store, running.state.session).length).toBeGreaterThan(0);
	expect(store.has(`session/${origin}`)).toBe(true);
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
	expect(runtime()?.latest?.held.id).toBe(origin);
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
	expect(entriesOf(store, x).length).toBe(0);
	expect(store.has(`session/${s}`)).toBe(true);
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
	expect(entriesOf(store, f1).length).toBeGreaterThan(0);
	expect(await viewOf(running)).toContain("Shared twice");
});

test("a load binds the new session at once, before any later hook", async () => {
	const running = host();
	await running.start();
	await running.todo({ op: "init", items: ["Plan of the source"] });
	const target = crypto.randomUUID();
	expect(await resume(running, target)).toEqual({ id: target });
	expect(runtime()?.latest?.held.id).toBe(target);
	await branch(running);
	expect(runtime()?.latest?.held.id).toBe(running.state.session);
	await clear(running);
	expect(runtime()?.latest?.held.id).toBe(running.state.session);
});

test("a plan's load (its own text rows, no handle) starts fresh like a /clear, and a /rewind keeps the session and its plan", async () => {
	const running = host();
	await running.start();
	await running.todo({ op: "init", items: ["Plan of the source"] });
	const origin = running.state.session;
	await load(running, { id: origin, messages: KEPT.slice(0, 1) }, origin);
	expect(runtime()?.latest?.held.id).toBe(origin);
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
	expect(entriesOf(fork.store, fork.state.session).length).toBeGreaterThan(0);
	expect(originWrites(fork)).toEqual([{ key: "origin", value: fork.state.session, lasts: "transcript" }]);
});

test("a fork whose source record is gone, or whose transcript value names an unknown session, starts fresh without failing", async () => {
	const source = await sourceWithPlan("Left with the pruned record");
	const gone = processOver(source);
	source.store.delete(`session/${source.state.session}`);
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
	expect([...resumed.store.keys()].filter(k => k.startsWith("session/"))).toEqual([`session/${source.state.session}`]);
});

test("a fork of a fork shares the plan through the intermediate session, and not the first one's when that record is gone", async () => {
	const a = await sourceWithPlan("Passed down the chain");
	const b = processOver(a);
	await b.start();
	const c = processOver(b);
	await c.start();
	expect(await viewOf(c)).toContain("Passed down the chain");
	const d = processOver(c);
	c.store.delete(`session/${c.state.session}`);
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
	expect(snapshotOf(fork.store, fork.state.session).plan.parent).toBe(ref);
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
	const owed = (id: string) => snapshotOf(source.store, id);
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
	expect(snapshotOf(c.store, c.state.session).ownSessions).toEqual(expect.arrayContaining([c.state.session, b.state.session, a.state.session]));
	const done = await c.todo({ op: "done", task: "Held by the first session", message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError, done.result).toBeUndefined();
});

test("a start costs one state read and one origin write, and each later session one origin write", async () => {
	const h = host();
	let gets = 0;
	const state = h.$.state.get;
	h.$.state.get = async (ref: any) => (gets++, state(ref));
	await h.start();
	expect([gets, originWrites(h).length]).toEqual([1, 1]);
	h.state.session = crypto.randomUUID();
	await viewOf(h);
	expect(originWrites(h)).toHaveLength(2);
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
	expect(h.writes.every(w => w.key === "origin" || w.key === "sent" || w.lasts === undefined)).toBe(true);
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
	expect(store.has(`session/${first.state.session}`)).toBe(true);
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
	await eventually(async () => snapshotOf(store, a)?.sessionId === a && snapshotOf(store, x)?.sessionId === x, true);
	expect(view.result).toContain("Plan of the resumed session");
	expect(snapshotOf(store, x).plan.tasks.map((t: any) => t.content)).toEqual(["Plan of the resumed session"]);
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
	await eventually(async () => {
		const record = store.get(`session/${a}`) as any;
		return JSON.stringify(record?.entries ?? []).includes("Plan the late write touches") && (record?.endedAt ?? 0) > 0;
	}, true);
});

test("a process that exits before a queued switch has run ends the record of the session it switched to", async () => {
	const store = new Map<string, unknown>();
	const recordOf = (id: string) => store.get(`session/${id}`) as any;
	// X has an open plan and a record that was never ended (its process was killed).
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of the resumed session"] });
	const x = first.state.session;
	await eventually(async () => recordOf(x) !== undefined, true);
	expect(recordOf(x).endedAt).toBeUndefined();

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
	expect(recordOf(x).endedAt).toBeGreaterThan(0);
	gate.release();
	await Promise.all([writing, switching]);
});

test("a process that exits before a queued switch has run deletes the switched-to record that has no work, whatever the old session owes", async () => {
	const store = new Map<string, unknown>();
	const x = crypto.randomUUID();
	// X was resumed from a record with nothing left to do.
	store.set(`session/${x}`, { directory: cwd, entries: [], updatedAt: Date.now() });
	const { h, gate } = await owingSession(store);
	gate.arm();
	const writing = h.todo({ op: "view" });
	await gate.entered;
	// /resume X while A's call holds the core's queue: the switch job is queued behind it.
	h.state.session = x;
	const { result: switching } = await entering(() => h.todo({ op: "view" }));
	await h.end("prompt_input_exit");
	expect(store.has(`session/${x}`)).toBe(false);
	gate.release();
	await Promise.all([writing, switching]);
});

test("a switch ends the session it leaves with that session's own debts, also when two switches wait on a slow call", async () => {
	const store = new Map<string, unknown>();
	const b = crypto.randomUUID(),
		c = crypto.randomUUID();
	store.set(`session/${b}`, { directory: cwd, entries: [], updatedAt: Date.now() });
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
	await eventually(async () => store.has(`session/${b}`), false);
	await eventually(async () => ((store.get(`session/${a}`) as any)?.endedAt ?? 0) > 0, true);
});

test("a git commit -F file naming a ref of the plan is denied, a clean file passes", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Guarded plan item"] });
	const ref = `${PROJECT}#${(await parentOf(h.state.session)).short_id}`;
	const folder = mkdtempSync(path.join(tmpdir(), "claude-ref-guard-"));
	try {
		writeFileSync(path.join(folder, "ref.txt"), `fix\n\nCloses ${ref}\n`); writeFileSync(path.join(folder, "clean.txt"), "fix the thing\n");
		const fire = (command: string) => h.fire("tool.call", { tool: "Bash", tool_use_id: `g-${crypto.randomUUID()}`, command }, () => ({ result: "ok", text: "ok" }));
		for (const command of [`git commit -F ${path.join(folder, "ref.txt")}`, `git commit --file=${path.join(folder, "ref.txt")}`]) expect((await fire(command)).deny, command).toContain(ref);
		for (const command of [`git commit -F ${path.join(folder, "clean.txt")}`, `git commit -F ${path.join(folder, "missing.txt")}`]) expect((await fire(command)).deny, command).toBeUndefined();
	} finally { rmSync(folder, { recursive: true, force: true }); }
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
	expect((await show(ticket)).issue.metadata["claude.subagent_id"]).toBeDefined();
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

test("a message of 40 characters or more goes to Kata as written, and several evidence entries are all listed in order, whitespace collapsed", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Long message", "Many proofs"] });
	await h.todo({ op: "done", task: "Long message", message: MESSAGE, evidence: EVIDENCE });
	const many = await h.todo({ op: "done", task: "Many proofs", message: "Done", evidence: ["commit:abc1234", "test:bun\ttest\nall"] });
	expect(many.isError, many.result).toBeUndefined();
	const children = await childrenOf(await parentOf(h.state.session));
	const byTitle = (title: string) => children.find(c => c.title === title).short_id;
	expect(await sentMessage(byTitle("Long message"))).toStartWith(`${MESSAGE} (task: Long message;`);
	expect(await sentMessage(byTitle("Many proofs"))).toStartWith("Done; verified by commit:abc1234, test:bun test all (task: Many proofs;");
});

test("a short message is still refused without evidence, and when the evidence and title leave it under 40 characters nothing closes", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["x"] });
	const bare = await h.todo({ op: "done", task: "x", message: "ok", evidence: [] });
	expect(bare.isError).toBe(true);
	expect(bare.result).toContain("evidence");
	const child = await onlyChild(h);
	expect((await closesOf(child.short_id)).length).toBe(0);
	expect((await show(child.short_id)).issue.status).toBe("open");
});

test("a short message with a no-change audit still goes through the audit close with the extended text", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Check the config"] });
	const done = await h.todo({ op: "done", task: "Check the config", message: "Nothing to do", evidence: ["no-change-audit:the config already had the value"] });
	expect(done.isError, done.result).toBeUndefined();
	const child = await onlyChild(h);
	expect(await sentMessage(child.short_id)).toStartWith("Nothing to do; verified by no-change-audit:the config already had the value (task: Check the config;");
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

test("a refused done with nothing seen carries today's text; evidence given closes with no suggestion", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A", "Task B"] });
	await h.todo({ op: "start", task: "Task A" });
	const bare = await bareDone(h, "Task A");
	expect(bare.result).not.toContain(SEEN);
	await ran(h, "bun test");
	const closed = await h.todo({ op: "done", task: "Task A", message: MESSAGE, evidence: EVIDENCE });
	expect(closed.isError, closed.result).toBeUndefined();
	expect(closed.result).not.toContain(SEEN);
	const children = await childrenOf(await parentOf(h.state.session));
	expect((await closesOf(children.find(c => c.title === "Task A").short_id)).length).toBe(1);
});

test("a short message without evidence, and no message at all, are refused with the suggestion; a short message with evidence is not refused", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "cargo test");
	for (const params of [{ message: "ok", evidence: [] }, { evidence: [] }, {}]) {
		const refused = await h.todo({ op: "done", task: "Task A", ...params });
		expect(refused.isError).toBe(true);
		expect(refused.result).toContain(`${SEEN}test:cargo test (exit 0).`);
	}
	const nothing = await h.todo({ op: "done", task: "Task A", message: MESSAGE, evidence: ["test:cargo test"] });
	expect(nothing.isError, nothing.result).toBeUndefined();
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

test("only a test whose success the command proves is listed", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	for (const command of ["bun test; true", "bun test | tee log", "bun test || true"]) await ran(h, command);
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
	await ran(h, "cd pkg && bun test");
	await ran(h, "CI=1 pytest -q");
	expect((await bareDone(h, "Task A")).result).toContain(`${SEEN}test:pytest -q (exit 0), test:bun test (exit 0)`);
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

test("calls before the task's latest start are not listed, and a repeated start does not restart the window", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A", "Task B"] });
	await ran(h, "npm test");
	await h.todo({ op: "start", task: "Task B" });
	expect((await bareDone(h, "Task B")).result).not.toContain(SEEN);
	await ran(h, "git commit -m x", "[main aaa1111] x");
	await h.todo({ op: "start", task: "Task B" });
	expect((await bareDone(h, "Task B")).result).toContain("commit:aaa1111");
	await h.todo({ op: "block", task: "Task B", reason: "waiting" });
	await h.todo({ op: "unblock", task: "Task B" });
	await h.todo({ op: "start", task: "Task B" });
	expect((await bareDone(h, "Task B")).result).not.toContain(SEEN);
});

test("a task in Kata at bind and never started lists the calls since bind; two tasks in progress list the same run", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A", "Task B"] });
	await h.todo({ op: "start", task: "Task A" });
	await h.todo({ op: "start", task: "Task B" });
	await ran(h, "go test ./...");
	for (const task of ["Task A", "Task B"]) expect((await bareDone(h, task)).result).toContain(`${SEEN}test:go test ./... (exit 0)`);
});

test("a task made after commits and never started lists only the calls after it appeared", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await ran(h, "git commit -m x", "[main bbb2222] x");
	await h.todo({ op: "append", items: ["Late task"] });
	await h.todo({ op: "view" });
	expect((await bareDone(h, "Late task")).result).not.toContain(SEEN);
	await ran(h, "yarn test");
	expect((await bareDone(h, "Late task")).result).toContain("test:yarn test (exit 0)");
});

test("the list is capped at the newest 3 tests and 3 commits, a repeated command listed once", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	for (const command of ["bun test", "npm test", "pnpm test", "yarn test", "yarn test", "go test"]) await ran(h, command);
	for (const sha of ["1111111", "2222222", "3333333", "4444444"]) await ran(h, "git commit -m x", `[main ${sha}] x`);
	const line = (await bareDone(h, "Task A")).result.split("\n").find((l: string) => l.startsWith("Kata: seen"));
	expect(line).toStartWith(`${SEEN}test:go test (exit 0), test:yarn test (exit 0), test:pnpm test (exit 0), commit:4444444, commit:3333333, commit:2222222.`);
});

test("a subagent's shell calls are not the lead's record", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test", "ok", { agentId: "sub-1" });
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
});

test("a refused done lists jest and vitest runs", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "jest");
	await ran(h, "vitest run");
	expect((await bareDone(h, "Task A")).result).toContain("test:vitest run (exit 0), test:jest (exit 0)");
});

test("plan tasks carry the plan label and the automatic parent does not", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Claude labelled one", "Claude labelled two"] });
	const parent = await parentOf(h.state.session);
	const labelsOf = async (ref: string) => ((await show(ref)).labels ?? []).map((l: any) => l.label);
	for (const child of await childrenOf(parent)) expect(await labelsOf(child.short_id)).toContain("kata-plan");
	expect(await labelsOf(parent.short_id)).not.toContain("kata-plan");
});

test("a later phase's task is blocked by the first phase's tasks in Kata, and the ready queue lists only the first", async () => {
	const h = host();
	await h.start();
	const made = await h.todo({ op: "init", list: [{ phase: "Design", items: ["Claude link design one", "Claude link design two"] }, { phase: "Build", items: ["Claude link build"] }] });
	expect(made.isError, made.result).toBeUndefined();
	const parent = await parentOf(h.state.session);
	const kids = await childrenOf(parent);
	const build = kids.find(c => c.title === "Claude link build");
	const design = kids.filter(c => c.title.startsWith("Claude link design")).map(c => c.qualified_id).sort();
	expect(build.blocked_by.map((b: any) => b.qualified_id).sort()).toEqual(design);
	expect(kids.filter(c => c.title.startsWith("Claude link design")).every(c => !c.blocked_by?.length)).toBe(true);
});

test("a plan task that repeats an open backlog issue is created and the todo result names the issue", async () => {
	const backlog = JSON.parse(await text(["create", "Tidy the claude cache", "--force-new", "--json"])).issue.short_id as string;
	const h = host();
	await h.start();
	const result = await h.todo({ op: "init", items: ["Tidy the claude cache"] });
	expect(result.result).toContain(`${PROJECT}#${backlog} ("Tidy the claude cache")`);
	expect((await h.todo({ op: "append", items: ["Next claude step"] })).result).not.toContain("looks like open issue");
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
});

test("a block that parks a task on its PR starts nothing: a pending ticket item and a pending plain task both stay pending", async () => {
	const h = host();
	await h.start();
	const ticket = `${PROJECT}#${await issue("Ticket after a parked block")}: next step`;
	await h.todo({ op: "init", items: ["Ship it", ticket] });
	const held = await h.todo({ op: "block", task: "Ship it", reason: "review", evidence: [`pr:${PR}`] });
	expect(held.isError, held.result).toBeUndefined();
	expect(held.result).toMatch(/\[ \] .*next step/);
	expect(held.result).not.toContain("Started");
	await h.todo({ op: "init", items: ["Ship two", "Plain follow-up"], replace: true });
	const plain = await h.todo({ op: "block", task: "Ship two", reason: "review", evidence: [`pr:${PR}`] });
	expect(plain.result).toMatch(/\[ \] Plain follow-up/);
	expect(plain.result).not.toContain("Started");
});

test("while a task is parked on its PR, a later append starts nothing and never claims a pending ticket item", async () => {
	const h = host();
	await h.start();
	const ref = `${PROJECT}#${await issue("Ticket after a parked block and an append")}`;
	await h.todo({ op: "init", items: ["Ship it", `${ref}: next step`] });
	await h.todo({ op: "block", task: "Ship it", reason: "review", evidence: [`pr:${PR}`] });
	const appended = await h.todo({ op: "append", items: ["Write notes"] });
	expect(appended.isError, appended.result).toBeUndefined();
	expect(appended.result).toMatch(/\[ \] .*next step/);
	expect(appended.result).toMatch(/\[ \] Write notes/);
	expect((await metaOf(ref))["todo.status"]).not.toBe("in_progress");
});

test("block without pr: is unchanged; a block whose pr: is not one https URL is refused and changes nothing; other kinds on a block are ignored", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Plain wait", "Bad pr", "Mixed kinds", "Spaced"] });
	const plain = await h.todo({ op: "block", task: "Plain wait", reason: "waiting" });
	expect(plain.isError, plain.result).toBeUndefined();
	const plainMeta = await metaOf((await childNamed(h, "Plain wait")).short_id);
	expect(plainMeta["work.attention"]).toBe("stuck");
	expect(plainMeta["work.pr_url"]).toBeUndefined();
	for (const evidence of [["pr:not-a-url"], ["pr:http://github.com/o/r/pull/9"], [`pr:${PR}`, "pr:https://github.com/o/r/pull/10"], ["pr:"]]) {
		const refused = await h.todo({ op: "block", task: "Bad pr", reason: "review", evidence });
		expect(refused.isError).toBe(true);
		expect(refused.result).toContain("pr:");
		expect((await metaOf((await childNamed(h, "Bad pr")).short_id))["todo.status"]).not.toBe("blocked");
	}
	const mixed = await h.todo({ op: "block", task: "Mixed kinds", reason: "review", evidence: ["test:bun test", `pr:${PR}`] });
	expect(mixed.isError, mixed.result).toBeUndefined();
	expect((await metaOf((await childNamed(h, "Mixed kinds")).short_id))["work.pr_url"]).toBe(PR);
	const spaced = await h.todo({ op: "block", task: "Spaced", evidence: [`pr: ${PR}`] });
	expect(spaced.isError, spaced.result).toBeUndefined();
	const spacedMeta = await metaOf((await childNamed(h, "Spaced")).short_id);
	expect(spacedMeta["work.pr_url"]).toBe(PR);
	expect(spacedMeta["work.attention_msg"]).toBe(`Waiting on review of ${PR}`);
});

test("unblock keeps work.pr_url and clears attention; a block without pr: after a parked one returns attention to stuck", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Parked then released", "Parked then stuck"] });
	await h.todo({ op: "block", task: "Parked then released", reason: "review", evidence: [`pr:${PR}`] });
	await h.todo({ op: "unblock", task: "Parked then released" });
	const released = await metaOf((await childNamed(h, "Parked then released")).short_id);
	expect(released["work.attention"]).toBe("ok");
	expect(released["work.pr_url"]).toBe(PR);
	await h.todo({ op: "block", task: "Parked then stuck", reason: "review", evidence: [`pr:${PR}`] });
	await h.todo({ op: "block", task: "Parked then stuck", reason: "waiting on a person" });
	const stuck = await metaOf((await childNamed(h, "Parked then stuck")).short_id);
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

test("a gh that is missing, fails or reports no state leaves the parked task alone, says nothing to the model, and is asked again at the next start", async () => {
	const { store, session } = await parked(["Unknown PR"], [PR]);
	for (const state of ["missing", "fail"]) {
		const gh = fakeGh({ [PR]: state });
		const h = host({ store, session, before: gh.before });
		await h.start();
		await eventually(async () => gh.asked.length, 1);
		const child = await childNamed(h, "Unknown PR");
		expect((await show(child.short_id)).issue.status).toBe("open");
		const view = await h.todo({ op: "view" });
		expect(view.isError).toBeUndefined();
		expect(view.result).not.toMatch(/^Kata:/m);
		await h.end("clear");
	}
	const gh = fakeGh({ [PR]: "MERGED" });
	const h = host({ store, session, before: gh.before });
	await h.start();
	await eventually(async () => (await show((await childNamed(h, "Unknown PR")).short_id)).issue.status, "closed");
});

test("the sweep skips a task another session holds, and a plan task whose attention is not needs-human", async () => {
	const { store, session } = await parked(["Held elsewhere", "Own wait", "Control"], [PR, "https://github.com/o/r/pull/10", "https://github.com/o/r/pull/11"]);
	const gh = fakeGh({ [PR]: "MERGED", "https://github.com/o/r/pull/10": "MERGED", "https://github.com/o/r/pull/11": "MERGED" });
	const probe = host({ store, session });
	await probe.start();
	const held = await childNamed(probe, "Held elsewhere"), own = await childNamed(probe, "Own wait");
	await probe.end("clear");
	await text(["meta", "set", held.short_id, "todo.session", JSON.stringify("another-session"), "--json-value"]);
	await text(["meta", "set", own.short_id, "work.attention", JSON.stringify("stuck"), "--json-value"]);
	const h = host({ store, session, before: gh.before });
	await h.start();
	await h.todo({ op: "view" });
	await eventually(async () => (await show((await childNamed(h, "Control")).short_id)).issue.status, "closed");
	expect(gh.asked).toEqual(["https://github.com/o/r/pull/11"]);
	expect((await show(held.short_id)).issue.status).toBe("open");
	expect((await show(own.short_id)).issue.status).toBe("open");
});

test("two tasks parked on one PR cost one gh call and both close; of 12 PRs only the first 10 are asked", async () => {
	const shared = await parked(["Twin one", "Twin two"], [PR, PR]);
	const gh = fakeGh({ [PR]: "MERGED" });
	const h = host({ store: shared.store, session: shared.session, before: gh.before });
	await h.start();
	await eventually(async () => (await childrenOf(await parentOf(h.state.session))).map(c => c.status).sort(), ["closed", "closed"]);
	expect(gh.asked).toEqual([PR]);

	const titles = Array.from({ length: 12 }, (_, i) => `Many ${i}`), urls = titles.map((_, i) => `https://github.com/o/r/pull/${100 + i}`);
	const many = await parked(titles, urls);
	const manyGh = fakeGh({});
	const m = host({ store: many.store, session: many.session, before: manyGh.before });
	await m.start();
	await eventually(async () => manyGh.asked.length, 10);
	await Bun.sleep(200);
	expect(manyGh.asked).toEqual(urls.slice(0, 10));
}, 40_000);

test("the same sweep run twice closes once, and a task the model closed itself is not checked again", async () => {
	const { store, session } = await parked(["Twice swept"], [PR]);
	const gh = fakeGh({ [PR]: "MERGED" });
	const a = host({ store, session, before: gh.before }), b = host({ store, session, before: gh.before });
	await Promise.all([a.start(), b.start()]);
	const child = await childNamed(a, "Twice swept");
	await eventually(async () => (await show(child.short_id)).issue.status, "closed");
	await Bun.sleep(300);
	expect(await closesOf(child.short_id)).toHaveLength(1);
	const before = gh.asked.length;
	const c = host({ store, session, before: gh.before });
	await c.start();
	await c.todo({ op: "view" });
	await Bun.sleep(200);
	expect(gh.asked.length).toBe(before);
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

test("a Kata that is down at the start skips the sweep: no gh call", async () => {
	const { store, session } = await parked(["Waiting while down"], [PR]);
	const gh = fakeGh({ [PR]: "MERGED" });
	const h = host({ store, session, before: async (argv, init) => argv[0] === "gh" ? gh.before(argv) : (() => { throw Object.assign(new Error("spawn kata ENOENT"), { code: "ENOENT" }); })() });
	await h.start();
	await Bun.sleep(300);
	expect(gh.asked).toEqual([]);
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
	await Bun.sleep(200);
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
	await eventually(async () => av.labels.length, 2);
	await Bun.sleep(200);
	expect(av.labels).toEqual([`${h.state.session} kata=${parent.qualified_id}`, `${h.state.session} kata=${PROJECT}#${outside}`]);
});

test("a resumed session bound to an explicit parent sweeps the PRs it parked; a new session there leaves them to the session that holds them", async () => {
	const parent = `${PROJECT}#${await issue("Explicit sweep parent")}`;
	const first = host({ env: { KATA_REF: parent } });
	await first.start();
	await first.todo({ op: "init", items: ["Explicit parked"] });
	expect((await first.todo({ op: "block", task: "Explicit parked", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	const [store, session] = [first.store, first.state.session];
	await first.end("clear");
	const gh = fakeGh({ [PR]: "MERGED" });
	const stranger = host({ env: { KATA_REF: parent }, before: gh.before });
	await stranger.start();
	await stranger.todo({ op: "view" });
	await Bun.sleep(200);
	const child = (await show(parent)).children.find((c: any) => c.title === "Explicit parked");
	expect((await show(child.short_id)).issue.status).toBe("open");
	expect(gh.asked).toEqual([]);
	const second = host({ store, session, env: { KATA_REF: parent }, before: gh.before });
	await second.start();
	await eventually(async () => (await show(child.short_id)).issue.status, "closed");
	expect(gh.asked).toEqual([PR]);
});

test("block with pr: and done with docbank: take a task by its ref, and a block with no task takes the current one", async () => {
	const link = docbankLink({ kata: async args => JSON.parse(await text(args)) });
	const h = host({ before: link.before });
	await h.start();
	await h.todo({ op: "init", items: ["By ref block", "By ref done", "Current block", "Current done"] });
	const kids = await childrenOf(await parentOf(h.state.session));
	const ref = (title: string) => kids.find(c => c.title === title).qualified_id as string;
	expect((await h.todo({ op: "block", task: ref("By ref block"), reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	expect((await metaOf(ref("By ref block")))["work.pr_url"]).toBe(PR);
	await h.todo({ op: "start", task: "Current block" });
	expect((await h.todo({ op: "block", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	expect((await metaOf(ref("Current block")))["work.pr_url"]).toBe(PR);
	const byRef = await h.todo({ op: "done", task: ref("By ref done"), message: MESSAGE, evidence: ["docbank:/reports/ref.pdf"] });
	expect(byRef.isError, byRef.result).toBeUndefined();
	await h.todo({ op: "start", task: "Current done" });
	const current = await h.todo({ op: "done", message: MESSAGE, evidence: ["docbank:/reports/current.pdf"] });
	expect(current.isError, current.result).toBeUndefined();
	for (const title of ["By ref done", "Current done"]) {
		const id = attachmentIdOf(title === "By ref done" ? "/reports/ref.pdf" : "/reports/current.pdf");
		expect((await closesOf(kids.find(c => c.title === title).short_id))[0].payload.evidence.some((e: any) => e.type === "attachment" && e.attachment_id === id)).toBe(true);
	}
});

test("a plan task and an automatic parent take the configured default priority", async () => {
	const config = path.join(env.KATA_HOME!, "config.toml");
	writeFileSync(config, "[create]\ndefault_priority = 2\n");
	try {
		const h = host();
		await h.start();
		await h.todo({ op: "init", items: ["Prioritised child"] });
		const parent = await parentOf(h.state.session);
		expect((await show(parent.short_id)).issue.priority).toBe(2);
		expect((await childNamed(h, "Prioritised child")).priority).toBe(2);
	} finally { writeFileSync(config, ""); }
});

test("a new task repeating an issue that another host's automatic parent is does not raise a look-alike line", async () => {
	const other = JSON.parse(await text(["create", "Tidy the shared cache", "--force-new", "--meta", "pi.auto_parent=true", "--json"])).issue.short_id as string;
	const real = JSON.parse(await text(["create", "Tidy the shared cache", "--force-new", "--json"])).issue.short_id as string;
	const h = host();
	await h.start();
	const result = await h.todo({ op: "init", items: ["Tidy the shared cache"] });
	expect(result.result).toContain(`${PROJECT}#${real}`);
	expect(result.result).not.toContain(`${PROJECT}#${other}`);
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

test("the sweep leaves a parked task a subagent holds, and a done citing an open PR is not looked up: it closes as any done does", async () => {
	const { store, session } = await parked(["Handed to a subagent"], [PR]);
	const probe = host({ store, session });
	await probe.start();
	const child = await childNamed(probe, "Handed to a subagent");
	await probe.end("clear");
	await text(["meta", "set", child.short_id, "claude.subagent_id", JSON.stringify("agent-held-pr"), "--json-value"]);
	await text(["meta", "set", child.short_id, "teammate", JSON.stringify("delegate-held-pr"), "--json-value"]);
	const gh = fakeGh({ [PR]: "MERGED" });
	const h = host({ store, session, before: gh.before });
	await h.start();
	await h.todo({ op: "view" });
	await Bun.sleep(300);
	expect(gh.asked).toEqual([]);
	expect((await show(child.short_id)).issue.status).toBe("open");

	const open = fakeGh({ [PR]: "OPEN" });
	const own = host({ before: open.before });
	await own.start();
	await own.todo({ op: "init", items: ["Cites an open PR"] });
	const done = await own.todo({ op: "done", task: "Cites an open PR", message: MESSAGE, evidence: [`pr:${PR}`] });
	expect(done.isError, done.result).toBeUndefined();
	expect(open.asked).toEqual([]);
	expect((await show((await childNamed(own, "Cites an open PR")).short_id)).issue.status).toBe("closed");
});

test("a PR on a host that is not github.com is asked about once per start, and a gh that cannot read it leaves the task parked", async () => {
	const url = "https://git.example.com/o/r/pull/9";
	const { store, session } = await parked(["On a private host"], [url]);
	const gh = fakeGh({ [url]: "fail" });
	const first = host({ store, session, before: gh.before });
	await first.start();
	await eventually(async () => gh.asked.length, 1);
	const child = await childNamed(first, "On a private host");
	await first.todo({ op: "view" });
	expect((await show(child.short_id)).issue.status).toBe("open");
	expect((await metaOf(child.short_id))["work.pr_url"]).toBe(url);
	await first.end("clear");
	const answered = fakeGh({ [url]: "MERGED" });
	const second = host({ store, session, before: answered.before });
	await second.start();
	await eventually(async () => (await show(child.short_id)).issue.status, "closed");
	expect(answered.asked).toEqual([url]);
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

test("a look-alike line queued before a call failed is shown once by a view, and a reload does not show it again", async () => {
	const backlog = JSON.parse(await text(["create", "Rebuild the claude index", "--force-new", "--json"])).issue.short_id as string;
	const store = new Map<string, unknown>();
	let failing = true;
	const before = async (argv: string[]) => {
		if (failing && argv.includes("create") && argv.includes("Second item of the failed claude call")) return { exitCode: 3, stdout: "", isStdoutTruncated: false, isStderrTruncated: false, stderr: '{"error":{"kind":"validation","code":"validation","message":"Kata refused this title","exit_code":3}}\n' };
	};
	const h = host({ store, before });
	await h.start();
	const failed = await h.todo({ op: "init", items: ["Rebuild the claude index", "Second item of the failed claude call"] });
	expect(failed.isError).toBe(true);
	expect(failed.result).not.toContain("looks like open issue");
	const found = (await h.todo({ op: "view" })).result.split("\n").filter((line: string) => line.includes("looks like open issue"));
	expect(found).toHaveLength(1);
	expect(found[0]).toContain(`${PROJECT}#${backlog}`);
	expect((await h.todo({ op: "view" })).result).not.toContain("looks like open issue");
	failing = false;
	const reloaded = host({ store, held: h.held, session: h.state.session, before });
	await reloaded.start();
	const next = await reloaded.todo({ op: "init", items: ["Rebuild the claude index", "Second item of the failed claude call"] });
	expect(next.isError, next.result).toBeUndefined();
	expect(next.result).not.toContain("looks like open issue");
	expect((await reloaded.todo({ op: "append", items: ["A later claude step"] })).result).not.toContain("looks like open issue");
});

test("an issue that carries a plan phase but no plan label raises no look-alike line", async () => {
	await text(["create", "Reindex the claude archive", "--force-new", "--meta", "todo.phase=Old", "--json"]);
	const h = host();
	await h.start();
	const result = await h.todo({ op: "init", items: ["Reindex the claude archive"] });
	expect(result.isError, result.result).toBeUndefined();
	expect(result.result).not.toContain("looks like open issue");
});

test("a [create] section Kata rejects fails the first list with Kata's message and no local plan", async () => {
	const config = path.join(env.KATA_HOME!, "config.toml");
	for (const [body, message] of [["[create]\ndefault_priority = 9\n", /default_priority must be an integer between 0 and 4/], ["[create]\ndefault_priorty = 2\n", /unknown create key/]] as const) {
		writeFileSync(config, body);
		try {
			const h = host();
			await h.start();
			const result = await h.todo({ op: "init", items: ["Rejected claude config"] });
			expect(result.isError).toBe(true);
			expect(result.result).toMatch(message);
			expect(result.result).not.toContain("Session-local plan");
		} finally { writeFileSync(config, ""); }
	}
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

test("a refused todo call at turn end is told once: a toast, one tool re-list, and a line on the next prompt only", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(h.toasts).toEqual(["Kata: todo is unavailable in this session; use the kata CLI"]);
	expect(h.invalidated.filter(e => e === "tool.list")).toHaveLength(1);
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
	expect(h.invalidated.filter(e => e === "tool.list")).toHaveLength(1);
	const first = await h.prompt();
	expect(first.context.join("\n")).toContain("Finish the plan with the kata CLI");
	expect(((await h.prompt()).context ?? []).join("\n")).not.toContain("kata CLI instead");
});

test("a todo call that works again clears the unavailable mark, and a refusal of another tool is ignored", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("WebFetch"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	expect((await h.todo({ op: "init", items: ["Back again"] })).isError).toBeUndefined();
	expect(runtime()!.todoGone.refused).toBe(false);
	// The refusal still in the last rows is the old one: it does not mark again.
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
});

test("a refused todo call followed by one that worked in the same turn does not mark todo unavailable", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	h.thread.push({ role: "assistant", text: "", uuid: "a-ok", toolUses: [{ tool_use_id: "toolu_2", tool: "todo", input: {}, text: "ok" }] });
	h.thread.push({ role: "user", text: "", toolUses: [], uuid: "u-ok", toolResults: [{ tool_use_id: "toolu_2", text: "ok" }] });
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
	expect(((await h.prompt()).context ?? []).join("\n")).not.toContain("kata CLI instead");
});

const bashRows = (n: number) => Array.from({ length: n }, (_, i) => [
	{ role: "assistant", text: "", uuid: `a-bash-${i}`, toolUses: [{ tool_use_id: `toolu_b${i}`, tool: "Bash", input: {}, text: "ok" }] },
	{ role: "user", text: "", toolUses: [], uuid: `u-bash-${i}`, toolResults: [{ tool_use_id: `toolu_b${i}`, text: "ok" }] }
]).flat();

test("a refused todo call followed by many other rows in the same turn is still marked, once", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	h.thread.push(...bashRows(5));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	expect(h.toasts).toHaveLength(1);
	h.thread.push(...bashRows(5));
	await h.turnComplete();
	expect(h.toasts).toHaveLength(1);
});

test("a todo call the core answered with an error still clears the unavailable mark", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	const out = await h.todo({ op: "done", task: "No such task anywhere" });
	expect(out.isError).toBe(true);
	expect(runtime()!.todoGone.refused).toBe(false);
});

test("a new session (/clear, /resume) starts with todo available and its model is not hinted", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "init", items: ["Fresh session plan"] });
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(((await h.prompt()).context ?? []).join("\n")).not.toContain("kata CLI instead");
});

test("a refusal found in the first turn after a session swap stays marked when the next hook runs", async () => {
	const h = host();
	await h.start();
	h.state.session = crypto.randomUUID();
	await h.prompt();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	const first = await h.prompt();
	expect(runtime()!.todoGone.refused).toBe(true);
	expect((first.context ?? []).join("\n")).toContain("Finish the plan with the kata CLI");
});

const erroredTodo = (id: string) => [
	{ role: "assistant", text: "", uuid: `a-${id}`, toolUses: [{ tool_use_id: id, tool: "todo", input: {}, text: "No such task", isError: true }] },
	{ role: "user", text: "", toolUses: [], uuid: `u-${id}`, toolResults: [{ tool_use_id: id, isError: true, text: "No such task" }] }
];

test("a refused todo call followed by a todo call that errored in the core in the same turn does not mark", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"), ...erroredTodo("toolu_e1"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
});

test("a todo call that threw in the hook clears the unavailable mark", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	const rt = runtime()!;
	const apply = rt.core.todo.apply;
	rt.core.todo.apply = async () => {
		throw new Error("boom");
	};
	try {
		expect((await h.todo({ op: "init", items: ["Throws"] })).isError).toBe(true);
	} finally {
		rt.core.todo.apply = apply;
	}
	expect(rt.todoGone.refused).toBe(false);
});

test("a cursor row compaction removed does not bring back a refusal a todo call already cleared", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo", "row-old"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
	await h.todo({ op: "init", items: ["Cleared after the refusal"] });
	expect(runtime()!.todoGone.refused).toBe(false);
	// Compaction rewrote the transcript: the cursor row is gone, the refusal stays with the clearing call's result row after it.
	h.thread.splice(0, h.thread.length,
		refusal("todo", "row-old-2"),
		{ role: "assistant", text: "", uuid: "a-clear", toolUses: [{ tool_use_id: "toolu_c", tool: "todo", input: {}, text: "ok" }] },
		{ role: "user", text: "", toolUses: [], uuid: "u-clear", toolResults: [{ tool_use_id: "toolu_c", text: "ok" }] },
		...bashRows(1));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
});

test("a refusal written after a compaction removed the cursor row is found", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("WebFetch", "row-before"));
	await h.turnComplete();
	h.thread.splice(0, h.thread.length, ...bashRows(3), refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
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
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
});

test("a compaction that drops the cursor row after a resume does not bring back an old refusal", async () => {
	const h = host();
	const old = refusal("todo", "row-old-process");
	h.thread.push(old, ...bashRows(1));
	await h.start();
	await h.prompt();
	h.thread.splice(0, h.thread.length, old);
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
});

test("a refusal an earlier process wrote is not found after a resume attaches the session", async () => {
	const h = host();
	h.thread.push(refusal("todo"));
	await h.start();
	await h.prompt();
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
	h.thread.push(refusal("todo"));
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(true);
});

test("a /clear while a turn end reads the rows does not mark the new session", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	const messages = h.$.session.messages;
	h.$.session.messages = async (args: any) => {
		const rows = await messages(args);
		h.state.session = crypto.randomUUID();
		return rows;
	};
	await h.turnComplete();
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
});

test("a subagent's turn end never marks todo unavailable", async () => {
	const h = host();
	await h.start();
	h.thread.push(refusal("todo"));
	await h.turnComplete("agent-1");
	expect(runtime()!.todoGone.refused).toBe(false);
	expect(h.toasts).toEqual([]);
});

// A todo op reads the plan parent once and checks a task from the row that read returned: no `kata show` of the task itself.
test("block, unblock, start, done and rm of an open plan task read no task beyond the claim's own re-read", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Read once alpha", "Read once beta", "Read once gamma"] });
	const parent = await parentOf(h.state.session);
	const refs = new Map((await childrenOf(parent)).map((c: any) => [c.title, c.short_id as string]));
	const taskShows = async (run: () => Promise<any>, title: string) => {
		const before = h.calls.length;
		const out = await run();
		expect(out.isError, out.result).toBeUndefined();
		return h.calls.slice(before).filter(c => c.argv.includes("show") && c.argv.some(a => a === refs.get(title) || a.endsWith(`#${refs.get(title)}`))).length;
	};
	expect(await taskShows(() => h.todo({ op: "block", task: "Read once alpha", reason: "Waiting on a review of the first part." }), "Read once alpha")).toBe(0);
	expect(await taskShows(() => h.todo({ op: "unblock", task: "Read once alpha" }), "Read once alpha")).toBe(0);
	// The claim of an unowned task is read back once (it has no revision guard); the ownership check before it reads nothing.
	expect(await taskShows(() => h.todo({ op: "start", task: "Read once beta" }), "Read once beta")).toBe(1);
	expect(await taskShows(() => h.todo({ op: "done", task: "Read once beta", message: MESSAGE, evidence: EVIDENCE }), "Read once beta")).toBe(0);
	expect(await taskShows(() => h.todo({ op: "rm", task: "Read once gamma" }), "Read once gamma")).toBe(0);
	const gamma = (await show(refs.get("Read once gamma")!)).issue;
	expect(gamma.status).toBe("closed");
	expect(gamma.metadata["todo.removed"]).toBe(true);
});

// The parent is read once to load the plan; only an op that closed a task reads it again, for the audit of an automatic parent.
test("an op reads the plan parent once, and again only when it closed a task; a drop reads no task of its own", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Audit alpha", "Audit beta", "Audit gamma", "Audit delta"] });
	const parent = await parentOf(h.state.session);
	const refs = new Map((await childrenOf(parent)).map((c: any) => [c.title, c.short_id as string]));
	const showsOf = (since: number, r: string) => h.calls.slice(since).filter(c => c.argv.includes("show") && c.argv.some(a => a === r || a.endsWith(`#${r}`))).length;
	const reads = async (params: Record<string, unknown>, task?: string) => {
		const before = h.calls.length;
		const out = await h.todo(params);
		expect(out.isError, out.result).toBeUndefined();
		return { parent: showsOf(before, parent.short_id), task: task ? showsOf(before, refs.get(task)!) : 0 };
	};
	expect((await reads({ op: "start", task: "Audit alpha" })).parent).toBe(1);
	expect((await reads({ op: "block", task: "Audit alpha", reason: "Waiting on a review of the first part." })).parent).toBe(1);
	expect((await reads({ op: "unblock", task: "Audit alpha" })).parent).toBe(1);
	expect((await reads({ op: "done", task: "Audit alpha", message: MESSAGE, evidence: EVIDENCE })).parent).toBe(2);
	expect(await reads({ op: "drop", task: "Audit beta" }, "Audit beta")).toEqual({ parent: 2, task: 0 });
	expect(await reads({ op: "rm", task: "Audit gamma" }, "Audit gamma")).toEqual({ parent: 2, task: 0 });
});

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
