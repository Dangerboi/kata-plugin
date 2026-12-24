import { expect, test } from "bun:test";
import path from "node:path";
import { PROJECT, savedSessions, type ClaudeHost } from "./claude-fixture";
import { EVIDENCE, eventually, MESSAGE, unique } from "../support/kata-fixture";
import { quote } from "../../core/shell-lex";
import { daemonUnavailable } from "../support/kata-errors";
import { claudeTodo, bash, running } from "./claude-todo-host";

// The Claude mod's todo tool and session handling, against a real Kata: a hand-made `$` stands in for the engine.
// Here: the tool itself, the plan the prompt carries, turn ends, refused calls and Workflow waits.
const { host, kata, show, closesOf, cwd, issue, binary, sh, parentOf, childrenOf } = claudeTodo();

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

	// The same refusal arriving as an error result.
	const errored = await bash(h, closeCommand(ref), () => ({ isError: true, text: "a hook changed this call's input after auto mode reviewed it" }));
	expect(errored.deny).toContain("exactly like this: ");
	// A command that ran and failed keeps its result, whatever its output quotes.
	const ranAndFailed = await bash(h, closeCommand(ref), () => ({ isError: true, text: "Exit code 1\nthe issue says: a hook changed this call's input after auto mode reviewed it" }));
	expect(ranAndFailed.deny).toBeUndefined();
	expect(ranAndFailed.text).toContain("Exit code 1");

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

test("the end of the process closes the finished plan's parent and keeps the session for a resume", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Last task"] });
	await h.todo({ op: "done", task: "Last task", message: MESSAGE, evidence: EVIDENCE });
	const parent = await parentOf(h.state.session);
	await h.end("prompt_input_exit");
	expect((await show(parent.short_id)).issue.status).toBe("closed");
	expect(savedSessions(h.store).isEnded(h.state.session)).toBe(true);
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

test("while todo is refused the Stop reminder and the plan section name kata close and kata comment, and a todo call that works brings todo back", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Ship the fix", "Write the note"] });
	// A compaction makes the next prompt carry the plan section again.
	const section = async () => {
		await h.fire("session.compact", { trigger: "auto", messages: [] }, () => ({ messages: [] }));
		return ((await h.prompt()).context as string[]).find(c => c.startsWith("<kata_todo>"));
	};
	h.thread.push(refusal("todo"));
	// Stop comes before the turn end: the refusal of this very turn already words the reminder.
	const gone = (await h.stop()).block;
	for (const text of [gone, await section()]) {
		expect(text).toContain("Ship the fix");
		expect(text).toContain("kata close");
		expect(text).toContain("kata comment");
		expect(text).not.toMatch(/todo (tool|tasks|op)|update the plan|block the/);
	}
	expect((await h.todo({ op: "view" })).isError).toBeUndefined();
	const back = (await h.stop()).block;
	expect(back).toContain("todo tasks");
	expect(back).toContain("block with a reason");
	expect(back).not.toContain("kata comment");
	const restored = await section();
	expect(restored).toContain("todo tool is backed by Kata");
	expect(restored).not.toContain("kata close");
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

test("a failed run is told while another run holds the task, naming that run, though the host drops the notification", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Reviewed task"] });
	await h.todo({ op: "start", task: "Reviewed task" });
	await launchWorkflow(h, "toolu_fail_a", "first");
	await launchWorkflow(h, "toolu_fail_b", "second");
	await h.fire("prompt.submit", { text: "<tool-use-id>toolu_fail_a</tool-use-id><status>failed</status>", wait: true, origin: { kind: "task-notification" } }, () => ({ drop: "busy" }));
	const result = (await h.todo({ op: "view" })).result as string;
	const line = result.split("\n").find(l => l.includes("Workflow first ended (failed)"));
	expect(line).toContain("still waits on Workflow second");
	expect(line).not.toContain("mark each done");
});

test("the line for an ended run names a ticket action by its ticket and row text", async () => {
	const h = host();
	await h.start();
	const ticket = `${PROJECT}#${await issue("Parser ticket")}`;
	await h.todo({ op: "init", items: [`${ticket}: build the parser`] });
	await h.todo({ op: "start", task: `${ticket}: build the parser` });
	await launchWorkflow(h, "toolu_row");
	const ended = await h.prompt("<task-notification>\n<tool-use-id>toolu_row</tool-use-id>\n<status>completed</status>\n</task-notification>", "task-notification");
	const line = ended.context.join("\n");
	expect(line).toContain(`${ticket} ("build the parser") waited on it`);
	expect(line).not.toContain("item:");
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

test("todo view names the outage while Kata is unreachable", async () => {
	const h = host({ before: async argv => argv[0] === "gh" || argv[0] === "agentsview" ? undefined : daemonUnavailable() as never });
	await h.start();
	expect((await h.todo({ op: "view" })).result).toContain("Kata is unreachable");
});
