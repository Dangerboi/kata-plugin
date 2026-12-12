import { expect, test } from "bun:test";
import { branchHasText, createAsides } from "../../core/asides";

const user = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
/** A `done` that records its outcome and a promise of it, so a test waits on the report and not on a count of ticks. */
const outcome = () => {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	return { told: promise, done: (committed: boolean) => resolve(committed), seen: () => Promise.race([promise, Promise.resolve("pending")]) };
};

test("a message sent while idle is told by the settle that finds it, and waits one turn start for its own turn's commit", async () => {
	const asides = createAsides(), a = outcome(), b = outcome();
	asides.deliver(() => {}, "own turn", 0, false, a.done);
	asides.deliver(() => {}, "later", 0, false, b.done);
	asides.settle([]);
	expect(await a.seen()).toBe("pending");
	asides.settle([user("own turn"), user("later")]);
	expect([await a.told, await b.told]).toEqual([true, true]);
});

test("a message sent while the agent worked is on the branch by the next turn start or it is given up", async () => {
	const asides = createAsides(), kept = outcome(), cleared = outcome();
	asides.deliver(() => {}, "steered", 0, true, kept.done);
	asides.deliver(() => {}, "cleared by Esc", 0, true, cleared.done);
	asides.settle([user("steered")]);
	expect([await kept.told, await cleared.told]).toEqual([true, false]);
});

test("a message sent while idle that is still missing one turn start later is given up", async () => {
	const asides = createAsides(), a = outcome();
	asides.deliver(() => {}, "never", 0, false, a.done);
	asides.settle([]);
	asides.settle([]);
	expect(await a.told).toBe(false);
});

test("only the send's own rejection, a throw or a drop gives a message up before its turn", async () => {
	const asides = createAsides(), rejected = outcome(), sent = outcome(), thrown = outcome(), dropped = outcome();
	asides.deliver(() => Promise.reject(new Error("PromptDroppedError")), "a", 0, false, rejected.done);
	expect(await rejected.told).toBe(false);
	asides.deliver(() => Promise.resolve(), "b", 0, false, sent.done);
	expect(() => asides.deliver(() => { throw new Error("no host"); }, "c", 0, false, thrown.done)).toThrow("no host");
	expect(await thrown.told).toBe(false);
	expect(await sent.seen()).toBe("pending");
	asides.deliver(() => {}, "d", 0, false, dropped.done);
	asides.drop();
	expect([await sent.told, await dropped.told]).toEqual([false, false]);
});

test("an identical earlier message does not confirm a message: only entries after the send count", async () => {
	const asides = createAsides(), a = outcome();
	asides.deliver(() => {}, "same text", 1, false, a.done);
	asides.settle([user("same text")]);
	expect(await a.seen()).toBe("pending");
	asides.settle([user("same text"), user("same text")]);
	expect(await a.told).toBe(true);
});

test("an entry from before the last compaction or reset does not confirm a message", async () => {
	const asides = createAsides(), a = outcome();
	asides.deliver(() => {}, "x", 0, false, a.done);
	asides.settle([user("x"), { type: "compaction" }]);
	expect(await a.seen()).toBe("pending");
	asides.settle([user("x"), { type: "compaction" }, user("x")]);
	expect(await a.told).toBe(true);
});

test("a settle with nothing pending judges nothing: a message sent after it is judged by the next turn start", async () => {
	const asides = createAsides(), a = outcome();
	asides.settle([]);
	asides.deliver(() => {}, "after", 0, true, a.done);
	asides.settle([user("after")]);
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
