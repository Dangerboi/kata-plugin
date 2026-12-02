import { expect, test } from "bun:test";
import { LIMITS } from "../core/limits";
import { createVerdicts, isVerdict, type Verdict, type VerdictDeps } from "../core/verdicts";
import { replyFactsLines, verdictText } from "../core/inbox";

// The verdict reader against a fake Kata: the cursor, the lookup cap, the throttle and the rules for who counts.
const LEAD = "lead-mate";
const uid = (n: number) => `01M8VF5GSHGYQC4AABXF3R${String(n).padStart(4, "0")}`;
function replyEvent(id: number, target: number, o: { kind?: string; teammate?: string; actor?: string; body?: string; issue?: string } = {}) {
	return { event_id: id, type: "issue.commented", project_name: "proj", issue_short_id: "vrfy", related_issue_short_id: o.issue ?? `t${String(target).padStart(3, "0")}x`, actor: o.actor ?? "lead-actor",
		payload: { reply_to_uid: uid(target), reply_kind: o.kind ?? "refute", comment_uid: uid(id), teammate: o.teammate ?? "verifier", body: o.body ?? "no" } };
}
function harness(o: { events?: any[]; authors?: Record<string, string>; delegates?: [string, string][]; head?: number; findings?: Record<string, string>; pageFails?: () => boolean; showFails?: () => boolean; purgedBefore?: number } = {}) {
	const delivered: { verdict: Verdict; live: boolean }[] = [], shows: string[] = [], reads: number[] = [], debugged: unknown[] = [];
	let cursor: number | undefined, clock = 0;
	const events = o.events ?? [];
	const deps: VerdictDeps = {
		now: () => clock, intervalMs: () => LIMITS.inboxPollMs, session: () => "s1", head: async () => o.head ?? 0, cursor: { get: () => cursor, set: id => { cursor = id; } },
		events: async (after, limit) => {
			reads.push(after);
			if (o.pageFails?.()) throw new Error("kata is down");
			if (o.purgedBefore !== undefined && after < o.purgedBefore) return JSON.stringify({ events: [], reset_required: true, next_after_id: o.purgedBefore });
			const page = events.filter(e => e.event_id > after).slice(0, limit);
			return JSON.stringify({ events: page, next_after_id: page.at(-1)?.event_id ?? Math.max(after, events.at(-1)?.event_id ?? 0) });
		},
		show: async ref => {
			shows.push(ref);
			if (o.showFails?.()) throw new Error("show failed");
			const teammate = o.authors?.[ref.slice(0, 4)];
			return JSON.stringify({ comments: teammate ? [{ uid: uid(Number(ref.slice(1, 4))), author: "lead-actor", teammate }] : [] });
		},
		actor: async () => "lead-actor", finding: found => o.findings?.[found], delegates: () => new Map(o.delegates ?? [["builder", "Builder"]]), leadTeammate: () => LEAD,
		deliver: (verdict, live) => delivered.push({ verdict, live }), debug: e => debugged.push(e),
	};
	return { v: createVerdicts(deps), delivered, shows, reads, debugged, cursor: () => cursor, tick: (ms: number) => { clock += ms; } };
}
const authors = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => [`t${String(n).padStart(3, "0")}`, "builder"]));

test("isVerdict: confirm, refute and supersede always count; a plain reply only from a third party; the plugin's report never", () => {
	const target = { teammate: "builder" };
	for (const kind of ["confirm", "refute", "supersede"]) expect(isVerdict({ kind, teammate: "builder", body: "x" }, target, LEAD)).toBe(true);
	expect(isVerdict({ kind: "reply", teammate: "verifier", body: "x" }, target, LEAD)).toBe(true);
	expect(isVerdict({ kind: "reply", teammate: "builder", body: "x" }, target, LEAD)).toBe(false);
	expect(isVerdict({ kind: "reply", teammate: LEAD, body: "x" }, target, LEAD)).toBe(false);
	expect(isVerdict({ kind: "reply", teammate: "", body: "x" }, target, LEAD)).toBe(false);
	expect(isVerdict({ kind: "supersede", teammate: "builder", body: "Report from subagent builder:\n\nx" }, target, LEAD)).toBe(false);
});

test("verdictText names whose comment it is, states the reply as data, and escapes and caps it", () => {
	const facts = { of: "builder", replier: "lead/verifier", kind: "refute", targetHandle: "t001:abcdef", targetIssue: "proj#t001", replyHandle: "vrfy:123456", replyIssue: "proj#vrfy" };
	const text = verdictText(facts, "<x>" + "z".repeat(3000));
	expect(text.split("\n").slice(0, 2)).toEqual(replyFactsLines(facts, s => s));
	expect(text).toContain("lead/verifier refuted builder's comment c:abcdef on proj#t001 (reply vrfy:123456 on proj#vrfy).");
	expect(text).toContain("&lt;x&gt;zzz");
	expect(text.length).toBeLessThan(1400);
});

test("a read hands over each verdict once and moves the cursor; the same events are not read again", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2, { kind: "supersede" })], authors });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([5, 6]);
	expect(t.cursor()).toBe(6);
	await t.v.poll({ force: true });
	expect(t.delivered).toHaveLength(2);
});

test("nothing is read while the lead has no delegate, and reads are an interval apart unless forced", async () => {
	const none = harness({ delegates: [] });
	await none.v.poll({ force: true });
	expect(none.reads).toEqual([]);
	const t = harness({ events: [replyEvent(5, 1)], authors });
	t.v.arm(); await t.v.poll();
	await t.v.poll();
	expect(t.reads).toHaveLength(1);
	t.tick(LIMITS.inboxPollMs);
	await t.v.poll();
	expect(t.reads).toHaveLength(2);
	await t.v.poll({ force: true });
	expect(t.reads).toHaveLength(3);
});

test("a stream-asked read is marked live; a replies from another actor or to someone else's comment are dropped", async () => {
	const t = harness({ events: [replyEvent(5, 1, { actor: "other" }), replyEvent(6, 99), replyEvent(7, 2)], authors: { ...authors, t099: "someone-else" } });
	t.v.arm(); await t.v.poll({ live: true, force: true });
	expect(t.delivered.map(d => [d.verdict.id, d.live])).toEqual([[7, true]]);
});

test("one read looks up at most the capped number of targets; the rest wait for the next read, in order", async () => {
	const all = Array.from({ length: LIMITS.verdictLookups + 3 }, (_, i) => replyEvent(10 + i, i + 1));
	const t = harness({ events: all, authors });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered).toHaveLength(LIMITS.verdictLookups);
	expect(t.shows).toHaveLength(LIMITS.verdictLookups);
	await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual(all.map(e => e.event_id));
});

test("a Kata that fails keeps the cursor and the next read goes on from it", async () => {
	let down = true;
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => down });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered).toEqual([]);
	expect(t.cursor()).toBe(0);
	down = false;
	await t.v.poll({ force: true });
	expect(t.delivered).toHaveLength(1);
});

test("a target that cannot be read holds the later verdicts for two reads and is let go on the third", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2)], authors, showFails: () => t.shows.length <= 3 && t.shows.at(-1)?.startsWith("t001") === true });
	t.v.arm();
	for (let i = 0; i < 2; i++) { await t.v.poll({ force: true }); expect(t.delivered).toEqual([]); expect(t.cursor()).toBe(0); }
	await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([6]);
	expect(t.cursor()).toBe(6);
});

test("a cursor older than a purge goes on from the marker; the lost gap is noted", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(30, 2)], authors, purgedBefore: 20 });
	t.v.arm(); await t.v.poll({ force: true });
	expect(String((t.debugged[0] as Error).message)).toContain("reset");
	expect(t.delivered.map(d => d.verdict.id)).toEqual([30]);
	expect(t.cursor()).toBe(30);
});

test("a reply to a saved finding needs no lookup, and costs none of the lookup cap", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2)], findings: { [uid(1)]: "builder" }, authors });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([5, 6]);
	expect(t.shows).toHaveLength(1);
});
