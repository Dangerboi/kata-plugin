import { expect, test } from "bun:test";
import { PROJECT, savedSessions, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, fakeAgentsview, MESSAGE, unique } from "../support/kata-fixture";
import { claudeTodo, originWrites, viewOf, ran, bareDone, SEEN, PR, fakeGh } from "./claude-todo-host";
import { internalFailure } from "../support/kata-errors";

// Which plan a /branch, a /resume, a /clear, a rewind and a --fork-session process bind.
const { host, show, text, issue, sessionParents, parentOf, childrenOf, runs, childNamed } = claudeTodo();

// The session the lead saves its plan under: a task added now lands in that session's record.
const boundTo = async (h: ClaudeHost) => {
	const marker = `Bound probe ${unique()}`;
	if ((await h.todo({ op: "append", items: [marker] })).isError) await h.todo({ op: "init", items: [marker] });
	const saved = savedSessions(h.store);
	await eventually(async () => saved.ids().filter(id => saved.hasText(id, marker)).length, 1);
	return saved.ids().find(id => saved.hasText(id, marker));
};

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
const processOver = (source: ClaudeHost, extra: Partial<Parameters<typeof host>[0]> = {}) =>
	host({ store: source.store, held: source.kept(), ...extra });

async function sourceWithPlan(...items: string[]) {
	const source = host();
	await source.start();
	await source.todo({ op: "init", items });
	return source;
}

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

test("a fork of a session whose automatic parent a person closed leaves it closed and starts a new automatic parent", async () => {
	const source = await sourceWithPlan("Finished before the fork");
	const parent = await parentOf(source.state.session);
	await source.todo({ op: "done", task: "Finished before the fork", message: MESSAGE, evidence: EVIDENCE });
	// The done closed the parent for the plugin: reopened and closed by hand, it is one a person closed.
	await text(["reopen", `${PROJECT}#${parent.short_id}`]);
	await text(["close", `${PROJECT}#${parent.short_id}`, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0]]);
	const fork = processOver(source);
	await fork.start();
	await fork.todo({ op: "init", items: ["Next plan of the fork"] });
	const own = await parentOf(fork.state.session);
	expect(own).toBeDefined();
	expect(own.short_id).not.toBe(parent.short_id);
	expect((await show(parent.short_id)).issue.status).toBe("closed");
});

test("a --fork-session process on an automatic parent a person closed is a full new start: a ticket it then claims becomes its plan's parent", async () => {
	const source = await sourceWithPlan("Finished before the claim");
	const parent = await parentOf(source.state.session);
	await source.todo({ op: "done", task: "Finished before the claim", message: MESSAGE, evidence: EVIDENCE });
	// The done closed the parent for the plugin: reopened and closed by hand, it is one a person closed.
	await text(["reopen", `${PROJECT}#${parent.short_id}`]);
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
	expect((await fork.todo({ op: "append", items: ["Added by the fork"] })).isError).toBeUndefined();
	await fork.end();
	const resumed = host({ store: fork.store, session: fork.state.session });
	await resumed.start();
	expect((await resumed.todo({ op: "append", items: ["Added after the resume"] })).isError).toBeUndefined();
	expect((await childrenOf({ short_id: ref.split("#")[1] })).map(c => c.title)).toEqual(expect.arrayContaining(["Under the explicit parent", "Added by the fork", "Added after the resume"]));
});

test("a fork does not inherit its source's unfinished delegates or pending closes: the source's record keeps them", async () => {
	const source = host();
	await source.start();
	await source.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await source.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-survivor");
	const { ref } = assignmentOf(/<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(spawned.prompt)![1]);
	await source.agentCall("agent-survivor", "Read");
	await source.end();
	const handedBack = async () => ((await show(ref)).labels ?? []).some((label: any) => label.label === "needs-review");
	const fork = processOver(source);
	await fork.start();
	await fork.todo({ op: "view" });
	await fork.end("clear");
	await fork.idle();
	expect(await handedBack()).toBe(false);
	const resumed = host({ store: source.store, session: source.state.session });
	await resumed.start();
	await resumed.idle();
	expect(await handedBack()).toBe(true);
});

test("a fork's own sessions grow along the chain: C counts B and A as its source, so it can act on a task A holds", async () => {
	const a = await sourceWithPlan("Held by the first session", "Other");
	await a.todo({ op: "start", task: "Held by the first session" });
	const b = processOver(a);
	await b.start();
	const c = processOver(b);
	await c.start();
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

// What the lead's own session is labelled with.
const labelling = (gh: ReturnType<typeof fakeGh>) => {
	const av = fakeAgentsview();
	process.env.KATA_AGENTSVIEW_LABELS = "on";
	const before = (argv: string[]) => argv[0] === "agentsview"
		? av.run(argv.slice(1), { cwd: "", timeout: 0 }).then(r => ({ exitCode: r.code, stdout: r.stdout, stderr: r.stderr ?? "" }))
		: gh.before(argv);
	return { av, before };
};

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

test("a /branch whose first bind fails still shows its source's items when it is resumed later", async () => {
	const store = new Map<string, unknown>();
	let failing = false;
	const running = host({ store, before: async () => failing ? { exitCode: 1, stdout: "", stderr: internalFailure("the store is locked").stderr, isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await running.start();
	await running.todo({ op: "init", items: ["Shared before the failed bind"] });
	failing = true;
	await branch(running);
	const fork = running.state.session;
	await running.idle();
	await running.end("prompt_input_exit");
	failing = false;
	const back = host({ store, session: fork });
	await back.start();
	expect(await viewOf(back)).toContain("Shared before the failed bind");
});

test("returning to a running branch ends the session it was branched from", async () => {
	const store = new Map<string, unknown>();
	const running = host({ store });
	await running.start();
	await running.todo({ op: "init", items: ["Shared with the running branch"] });
	const source = running.state.session, saved = savedSessions(store);
	await branch(running);
	const fork = running.state.session;
	await resume(running, source);
	await eventually(async () => saved.isEnded(source), false);
	await resume(running, fork);
	await eventually(async () => saved.isEnded(source), true);
	expect(saved.isEnded(fork)).toBe(false);
	expect(await viewOf(running)).toContain("Shared with the running branch");
});

test("after a /clear a call that finds no plan leaves no error behind for the next view", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Left behind by the clear"] });
	await load(h, { messages: [] }, crypto.randomUUID(), "clear");
	expect((await h.todo({ op: "done", task: "Left behind by the clear" })).result).toContain("No todo plan yet");
	const view = (await h.todo({ op: "view" })).result;
	expect(view).toContain("No todo plan.");
	expect(view).not.toContain("unavailable");
});

test("a session resumed after everything was done reopens its parent, and a fork of a fork of it keeps the plan", async () => {
	const source = await sourceWithPlan("Done before the exit");
	const parent = await parentOf(source.state.session);
	await source.todo({ op: "done", task: "Done before the exit", message: MESSAGE, evidence: EVIDENCE });
	await source.end("prompt_input_exit");
	expect((await show(parent.short_id)).issue.status).toBe("closed");
	const resumed = processOver(source, { session: source.state.session });
	await resumed.start();
	expect((await resumed.todo({ op: "append", items: ["Follow-up after the exit"] })).isError).toBeUndefined();
	expect((await show(parent.short_id)).issue.status).toBe("open");
	const first = processOver(resumed);
	await first.start();
	const second = processOver(first);
	await second.start();
	expect(await viewOf(second)).toContain("Follow-up after the exit");
	expect(await viewOf(second)).toContain("Done before the exit");
});

test("a resumed session whose items were all done keeps the issue it was told to plan under", async () => {
	const source = host();
	await source.start();
	const ref = await issue("Epic for a resume");
	await source.todo({ op: "init", ref, items: ["Done under the epic"] });
	await source.todo({ op: "done", task: "Done under the epic", message: MESSAGE, evidence: EVIDENCE });
	await source.end("prompt_input_exit");
	const resumed = processOver(source, { session: source.state.session });
	await resumed.start();
	expect((await resumed.todo({ op: "append", items: ["Follow-up under the epic"] })).isError).toBeUndefined();
	expect((await show(ref)).children?.map((child: any) => child.title)).toContain("Follow-up under the epic");
});
