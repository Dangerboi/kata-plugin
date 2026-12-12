import { expect, test } from "bun:test";
import { createReplyStore, replyLookups, trustedInbox } from "../../core/inbox";
import { LIMITS } from "../../core/limits";

// The reply notices of one inbox read: which of them a lookup is asked for, and how a looked-up row reads.
const request = (n: number, message = `latest: refute c:abcde${n} by actor/v: no`) => ({ ref: `demo#t${String(n).padStart(3, "0")}x`, message, from: "actor", teammate: "v", re: `01M8VF5GSHGYQC4AABXF3R${String(n).padStart(4, "0")}`, kind: "refute", title: `Task ${n}` });
const show = (ref: string) => Promise.resolve(JSON.stringify({ comments: [{ uid: "x" }], ref }));

test("a notice past the lookup cap is named once the earlier ones are answered, so no notice keeps the fallback text for good", async () => {
	const requests = Array.from({ length: LIMITS.replyLookups + 3 }, (_, i) => request(i + 1));
	const store = createReplyStore();
	const first = replyLookups(requests, "actor", LIMITS.replyLookups, store.get);
	expect(first.map(r => r.ref)).toEqual(requests.slice(0, LIMITS.replyLookups).map(r => r.ref));
	for (const r of first) await store.load(r.ref, r.re, show);
	expect(replyLookups(requests, "actor", LIMITS.replyLookups, store.get).map(r => r.ref)).toEqual(requests.slice(LIMITS.replyLookups).map(r => r.ref));
});

test("a looked-up reply row keeps the request's own message beside the reply facts, and drops only Kata's own latest line", () => {
	const target = { targetHandle: "t001x:abcdef", targetIssue: "demo#t001x", replyHandle: "vrfy:123456", replyIssue: "demo#vrfy" };
	const row = (r: ReturnType<typeof request>) => trustedInbox([r], "actor", "actor/lead", undefined, () => target);
	expect(row(request(1, "Please re-check the empty case"))).toContain("message=\"Please re-check the empty case actor/v refuted your comment c:abcdef on demo#t001x");
	const plain = row(request(1));
	expect(plain).toContain("message=\"actor/v refuted your comment c:abcdef");
	expect(plain).not.toContain("latest:");
});
