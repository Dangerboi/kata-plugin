import { expect, test } from "bun:test";
import { branchHasText, createAsides } from "../../core/asides";

const user = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
/** A `done` that records its outcome and a promise of it, so a test waits on the report and not on a count of ticks. */
const outcome = () => {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	return { told: promise, done: (committed: boolean) => resolve(committed), seen: () => Promise.race([promise, Promise.resolve("pending")]) };
};

/** Asides over a host whose branch and idle flag the test sets; `starts(branch)` is a turn start whose setup has finished. */
const host = (branch: unknown[] = [], idle = true) => {
	const state = { branch, idle };
	const asides = createAsides({ branch: () => state.branch, idle: () => state.idle });
	return { asides, state, starts: (next: unknown[]) => asides.turn(next, async () => {}) };
};

test("a message sent while idle is told by the turn start that finds it, and waits one turn start for its own turn's commit", async () => {
	const { asides, starts } = host(), a = outcome(), b = outcome();
	asides.deliver(() => {}, "own turn", a.done);
	asides.deliver(() => {}, "later", b.done);
	await starts([]);
	expect(await a.seen()).toBe("pending");
	await starts([user("own turn"), user("later")]);
	expect([await a.told, await b.told]).toEqual([true, true]);
});

test("a message sent while the agent worked is on the branch by the next turn start or it is given up", async () => {
	const { asides, state, starts } = host(), kept = outcome(), cleared = outcome();
	await starts([]);
	state.idle = false;
	asides.deliver(() => {}, "steered", kept.done);
	asides.deliver(() => {}, "cleared by Esc", cleared.done);
	await starts([user("steered")]);
	expect([await kept.told, await cleared.told]).toEqual([true, false]);
});

test("a message sent after the turn ended, or while the host reports idle, counts as sent while idle", async () => {
	const { asides, state, starts } = host(), ended = outcome(), idle = outcome();
	await starts([]);
	state.idle = false;
	asides.turnEnded();
	asides.deliver(() => {}, "after the end", ended.done);
	state.idle = true;
	asides.deliver(() => {}, "host idle", idle.done);
	await starts([]);
	expect([await ended.seen(), await idle.seen()]).toEqual(["pending", "pending"]);
	await starts([]);
	expect([await ended.told, await idle.told]).toEqual([false, false]);
});

test("a message sent while a turn starts is not in the run that is starting: it is judged one turn start later", async () => {
	const { asides, state } = host([], false), a = outcome();
	await asides.turn([], async () => { asides.deliver(() => {}, "during setup", a.done); });
	expect(await a.seen()).toBe("pending");
	state.branch = [user("during setup")];
	await asides.turn(state.branch, async () => {});
	expect(await a.told).toBe(true);
});

test("a message sent while idle that is still missing one turn start later is given up", async () => {
	const { asides, starts } = host(), a = outcome();
	asides.deliver(() => {}, "never", a.done);
	await starts([]);
	await starts([]);
	expect(await a.told).toBe(false);
});

test("only the send's own rejection, a throw or a drop gives a message up before its turn", async () => {
	const { asides } = host(), rejected = outcome(), sent = outcome(), thrown = outcome(), dropped = outcome();
	asides.deliver(() => Promise.reject(new Error("PromptDroppedError")), "a", rejected.done);
	expect(await rejected.told).toBe(false);
	asides.deliver(() => Promise.resolve(), "b", sent.done);
	expect(() => asides.deliver(() => { throw new Error("no host"); }, "c", thrown.done)).toThrow("no host");
	expect(await thrown.told).toBe(false);
	expect(await sent.seen()).toBe("pending");
	asides.deliver(() => {}, "d", dropped.done);
	asides.contextLost();
	expect([await sent.told, await dropped.told]).toEqual([false, false]);
});

test("an identical earlier message does not confirm a message: only entries after the send count", async () => {
	const { asides, starts } = host([user("same text")]), a = outcome();
	asides.deliver(() => {}, "same text", a.done);
	await starts([user("same text")]);
	expect(await a.seen()).toBe("pending");
	await starts([user("same text"), user("same text")]);
	expect(await a.told).toBe(true);
});

test("an entry from before the last compaction or reset does not confirm a message", async () => {
	const { asides, starts } = host(), a = outcome();
	asides.deliver(() => {}, "x", a.done);
	await starts([user("x"), { type: "compaction" }]);
	expect(await a.seen()).toBe("pending");
	await starts([user("x"), { type: "compaction" }, user("x")]);
	expect(await a.told).toBe(true);
});

test("a turn start with nothing pending judges nothing: a message sent after it is judged by the next turn start", async () => {
	const { asides, state, starts } = host(), a = outcome();
	await starts([]);
	state.idle = false;
	asides.deliver(() => {}, "after", a.done);
	await starts([user("after")]);
	expect(await a.told).toBe(true);
});

test("branchHasText reads user messages and custom messages, in string or text-part content", () => {
	const branch = [user("one "), { type: "custom_message", customType: "kata.inbox", content: "two" }, { type: "custom", data: {} }];
	expect(branchHasText(branch, "one")).toBe(true);
	expect(branchHasText(branch, "two")).toBe(true);
	expect(branchHasText(branch, "three")).toBe(false);
	expect(branchHasText(branch, "one", 1)).toBe(false);
	expect(branchHasText(undefined, "one")).toBe(false);
});
