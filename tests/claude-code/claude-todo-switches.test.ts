import { expect, test } from "bun:test";
import { entering, PROJECT, savedSessions } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, holdKata, holdNext, MESSAGE, shortened } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/claude-code/core/limits";
import { claudeTodo, originWrites, viewOf } from "./claude-todo-host";

// A session switch or end while jobs are still queued, and what the session left behind still gets.
const { host, kata, show, issue, parentOf, childrenOf } = claudeTodo();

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
	await h.idle();
	expect(view.result).toContain("Plan of the resumed session");
	const again = async (session: string) => {
		const back = host({ store, session });
		await back.start();
		return viewOf(back);
	};
	const [ofX, ofA] = [await again(x), await again(a)];
	expect(ofX).toContain("Plan of the resumed session");
	expect(ofX).not.toContain("Plan of the old session");
	expect(ofA).toContain("Plan of the old session");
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

for (const reason of ["clear", "resume"]) {
	test(`a /${reason} audits the session it leaves as an end: an empty parent closes, one with open tasks is marked for review`, async () => {
		const empty = host();
		await empty.start();
		await empty.prompt("Look around the repository");
		await empty.todo({ op: "init", items: ["Soon gone"] });
		const emptyParent = await parentOf(empty.state.session);
		const child = (await childrenOf(emptyParent))[0];
		await kata(["delete", `${PROJECT}#${child.short_id}`, "--force", "--confirm", `DELETE ${PROJECT}#${child.short_id}`, "--json"]);
		await empty.end(reason);
		empty.state.session = crypto.randomUUID();
		await empty.prompt("after the switch");
		await eventually(async () => (await show(emptyParent.short_id)).issue.status, "closed");

		const busy = host();
		await busy.start();
		await busy.todo({ op: "init", items: ["Still open here"] });
		const busyParent = await parentOf(busy.state.session);
		await busy.end(reason);
		busy.state.session = crypto.randomUUID();
		await busy.prompt("after the switch");
		await eventually(async () => ((await show(busyParent.short_id)).labels ?? []).some((l: any) => l.label === "needs-review"), true);
		expect((await show(busyParent.short_id)).issue.status).toBe("open");
	});
}

test("coming back to a session while the end of its record is still being written keeps what it saves then", async () => {
	const store = new Map<string, unknown>();
	const h = host({ store });
	await h.start();
	const first = h.state.session;
	await h.todo({ op: "view" });
	await eventually(async () => savedSessions(store).has(first), true);
	const removing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	const remove = h.$.store.delete;
	h.$.store.delete = async (key: string) => {
		if (key === savedSessions(store).key(first)) { removing.resolve(); await release.promise; }
		return remove(key);
	};
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "view" });
	await removing.promise;
	h.state.session = first;
	const back = h.todo({ op: "init", items: ["Planned after coming back"] });
	// Long enough for the plan to be saved, were its save not to wait for the delete.
	await Bun.sleep(1500);
	release.resolve();
	await back;
	await h.idle();
	expect(savedSessions(store).hasText(first, "Planned after coming back")).toBe(true);
}, 20_000);
