import { expect, test } from "bun:test";
import { branchHasText, createAsides } from "../core/asides";

const user = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });

test("a sent message is told by the settle that finds it on the branch, and stays pending until then", () => {
	const asides = createAsides(), told: string[] = [];
	asides.deliver(() => {}, "kept", 0, ok => told.push(`kept:${ok}`));
	asides.deliver(() => {}, "later", 0, ok => told.push(`later:${ok}`));
	asides.settle([user("kept")]);
	expect(told).toEqual(["kept:true"]);
	asides.settle([user("kept"), user("later")]);
	expect(told).toEqual(["kept:true", "later:true"]);
});

test("only the send's own rejection, a throw, a forget or a drop makes a message dropped", async () => {
	const asides = createAsides(), told: string[] = [];
	asides.deliver(() => Promise.reject(new Error("PromptDroppedError")), "a", 0, ok => told.push(`a:${ok}`));
	await Promise.resolve(); await Promise.resolve();
	expect(told).toEqual(["a:false"]);
	asides.deliver(() => Promise.resolve(), "b", 0, ok => told.push(`b:${ok}`));
	await Promise.resolve(); await Promise.resolve();
	expect(told).toEqual(["a:false"]);
	expect(() => asides.deliver(() => { throw new Error("no host"); }, "c", 0, ok => told.push(`c:${ok}`))).toThrow("no host");
	asides.forget();
	asides.deliver(() => {}, "d", 0, ok => told.push(`d:${ok}`));
	asides.drop();
	expect(told).toEqual(["a:false", "c:false", "b:false", "d:false"]);
});

test("an identical earlier message does not confirm an aside: only entries after the send count", () => {
	const asides = createAsides(), told: boolean[] = [];
	asides.deliver(() => {}, "same text", 1, ok => told.push(ok));
	asides.settle([user("same text")]);
	expect(told).toEqual([]);
	asides.settle([user("same text"), user("same text")]);
	expect(told).toEqual([true]);
});

test("an entry from before the last compaction or reset does not confirm a message", () => {
	const asides = createAsides(), told: boolean[] = [];
	asides.deliver(() => {}, "x", 0, ok => told.push(ok));
	asides.settle([user("x"), { type: "compaction" }]);
	expect(told).toEqual([]);
	asides.settle([user("x"), { type: "compaction" }, user("x")]);
	expect(told).toEqual([true]);
});

test("branchHasText reads user messages and custom messages, in string or text-part content", () => {
	const branch = [user("one "), { type: "custom_message", customType: "kata.inbox", content: "two" }, { type: "custom", data: {} }];
	expect(branchHasText(branch, "one")).toBe(true);
	expect(branchHasText(branch, "two")).toBe(true);
	expect(branchHasText(branch, "three")).toBe(false);
	expect(branchHasText(branch, "one", 1)).toBe(false);
	expect(branchHasText(undefined, "one")).toBe(false);
});
