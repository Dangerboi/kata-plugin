import { expect, test } from "bun:test";
import { branchHasText, createAsides } from "../core/asides";

test("a sent message is reported at the turn start that finds it committed, and as dropped by the one that does not, with no waiting", () => {
	const asides = createAsides(), told: string[] = [];
	asides.deliver(() => {}, "kept", 0, ok => told.push(`kept:${ok}`));
	asides.deliver(() => {}, "lost", 0, ok => told.push(`lost:${ok}`));
	asides.settle(text => text === "kept");
	expect(told).toEqual(["kept:true", "lost:false"]);
	asides.settle(() => true);
	expect(told).toHaveLength(2);
});

test("a send that throws reports a drop and throws, and ending the session reports what is pending as dropped", () => {
	const asides = createAsides(), told: boolean[] = [];
	expect(() => asides.deliver(() => { throw new Error("no host"); }, "x", 0, ok => told.push(ok))).toThrow("no host");
	asides.deliver(() => {}, "y", 0, ok => told.push(ok));
	asides.drop();
	expect(told).toEqual([false, false]);
});

test("an identical earlier message does not confirm a dropped aside: only entries after the send count", () => {
	const user = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
	const branch = [user("same text"), { type: "custom_message", customType: "kata.inbox", content: "two" }];
	expect(branchHasText(branch, "same text")).toBe(true);
	expect(branchHasText(branch, "same text", branch.length)).toBe(false);
	branch.push(user("same text"));
	expect(branchHasText(branch, "same text", 2)).toBe(true);
	expect(branchHasText(branch, "two", 2)).toBe(false);
	expect(branchHasText(undefined, "one")).toBe(false);
});
