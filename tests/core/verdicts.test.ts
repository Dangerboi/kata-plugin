import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { createVerdicts, isVerdict, type Verdict, type VerdictDeps } from "../../core/verdicts";
import { replyFactsLines, verdictText } from "../../core/inbox";

// The verdict reader against a fake Kata: the cursor, the lookup cap, the throttle and the rules for who counts.
const LEAD = "lead-mate";
const uid = (n: number) => `01M8VF5GSHGYQC4AABXF3R${String(n).padStart(4, "0")}`;
// `o.uid`: the reply's comment uid, when it is not the one its event id names (a reply that takes an id a restored daemon gives again).
function replyEvent(id: number, target: number, o: { kind?: string; teammate?: string; actor?: string; body?: string; issue?: string; uid?: string } = {}) {
	return { event_id: id, type: "issue.commented", project_name: "proj", issue_short_id: "vrfy", related_issue_short_id: o.issue ?? `t${String(target).padStart(3, "0")}x`, actor: o.actor ?? "lead-actor",
		payload: { reply_to_uid: uid(target), reply_kind: o.kind ?? "refute", comment_uid: o.uid ?? uid(id), teammate: o.teammate ?? "verifier", body: o.body ?? "no" } };
}
function harness(o: { session?: () => string | undefined; headGate?: Promise<void>; afterFetch?: (read: number) => Promise<void> | undefined; events?: any[]; authors?: Record<string, string>; handle?: string; delegates?: [string, string][]; head?: number; findings?: Record<string, string>; findingHandles?: Record<string, string>; issues?: string[]; pageFails?: () => boolean; showFails?: () => boolean; purgedBefore?: number; restored?: boolean } = {}) {
	const delivered: { verdict: Verdict; live: boolean }[] = [], shows: string[] = [], reads: number[] = [], debugged: unknown[] = [];
	let cursor: number | undefined, clock = 0;
	const heads: number[] = [];
	const timers: { fn: () => void; ms: number }[] = [];
	const events = o.events ?? [];
	const deps: VerdictDeps = {
		now: () => clock, intervalMs: () => LIMITS.inboxPollMs, session: o.session ?? (() => "s1"), head: async () => { await o.headGate; return o.head ?? 0; }, cursor: { get: () => cursor, set: id => { cursor = id; } }, freshHead: head => { heads.push(head); },
		events: async (after, limit) => {
			reads.push(after);
			// The page is fetched when the call starts; `afterFetch` holds the answer back, as a slow Kata does.
			// A daemon restored from an older database, as Kata after 0.24.0 answers a cursor past its head: a reset to that head.
			const page = events.filter(e => e.event_id > after).slice(0, limit), next = page.at(-1)?.event_id ?? Math.max(after, events.at(-1)?.event_id ?? 0), daemonHead = events.at(-1)?.event_id ?? 0;
			await o.afterFetch?.(reads.length);
			if (o.pageFails?.()) throw new Error("kata is down");
			if (o.purgedBefore !== undefined && after < o.purgedBefore) return JSON.stringify({ events: [], reset_required: true, next_after_id: o.purgedBefore });
			if (o.restored && after > daemonHead) return JSON.stringify({ events: [], reset_required: true, next_after_id: daemonHead });
			return JSON.stringify({ events: page, next_after_id: next });
		},
		show: async ref => {
			shows.push(ref);
			if (o.showFails?.()) throw new Error("show failed");
			const short = ref.slice(ref.indexOf("#") + 1), teammate = o.authors?.[short.slice(0, 4)];
			return JSON.stringify({ comments: teammate ? [{ uid: uid(Number(short.slice(1, 4))), author: "lead-actor", teammate, ...(o.handle !== undefined ? { handle: o.handle } : {}) }] : [] });
		},
		actor: async () => "lead-actor", issues: () => o.issues ?? Array.from({ length: 99 }, (_, i) => `proj#t${String(i + 1).padStart(3, "0")}x`), finding: found => o.findings?.[found] === undefined ? undefined : { teammate: o.findings[found], handle: o.findingHandles?.[found] }, delegates: () => new Map(o.delegates ?? [["builder", "Builder"]]), leadTeammate: () => LEAD,
		setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; }, clearTimer: handle => { const at = timers.indexOf(handle as (typeof timers)[number]); if (at >= 0) timers.splice(at, 1); },
		deliver: (verdict, live) => delivered.push({ verdict, live }), debug: e => debugged.push(e),
	};
	// `fire` runs the timer the reader set, as the session's clock would, and waits for the read it starts.
	const fire = async () => { const timer = timers.shift(); timer?.fn(); await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)); return timer; };
	return { v: createVerdicts(deps), timers, fire, delivered, shows, reads, debugged, cursor: () => cursor, heads, tick: (ms: number) => { clock += ms; } };
}
const authors = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => [`t${String(n).padStart(3, "0")}`, "builder"]));

test("isVerdict: confirm, refute and supersede always count; a plain reply only from a third party; the plugin's report never", () => {
	const target = { teammate: "builder" };
	for (const kind of ["confirm", "refute", "supersede"]) expect(isVerdict({ kind, teammate: "builder", body: "x" }, target, LEAD)).toBe(true);
	expect(isVerdict({ kind: "reply", teammate: "verifier", body: "x" }, target, LEAD)).toBe(true);
	expect(isVerdict({ kind: "reply", teammate: "builder", body: "x" }, target, LEAD)).toBe(false);
	expect(isVerdict({ kind: "reply", teammate: LEAD, body: "x" }, target, LEAD)).toBe(false);
	expect(isVerdict({ kind: "reply", teammate: "", body: "x" }, target, LEAD)).toBe(true);
	expect(isVerdict({ kind: "reply", teammate: "", body: "x" }, target, "")).toBe(false);
	expect(isVerdict({ kind: "reply", teammate: "", body: "Subagent Builder exited without closing its Kata issue. Review the work and supply evidence before closing." }, target, LEAD)).toBe(false);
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

test("a comment handle with nothing after its colon is named by its uid tail", async () => {
	const t = harness({ events: [replyEvent(5, 1)], authors, handle: "c:" });
	t.v.arm(); await t.v.poll({ force: true });
	const text = t.delivered[0].verdict.text;
	expect(text).toContain(`c:${uid(1).toLowerCase().slice(-6)}`);
	expect(text).not.toMatch(/c:(\s|$)/);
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

test("a target that cannot be read does not hold the later verdicts, and is let go on the third read", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2)], authors, showFails: () => t.shows.at(-1)?.includes("t001") === true });
	t.v.arm();
	await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([6]);
	expect(t.cursor()).toBe(0);
	await t.v.poll({ force: true });
	expect(t.cursor()).toBe(0);
	await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([6]);
	expect(t.cursor()).toBe(6);
});

test("a read that failed is read again by its own timer, live, with no prompt or tool result", async () => {
	let down = true;
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => down });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.timers).toHaveLength(1);
	expect(t.timers[0]!.ms).toBe(LIMITS.inboxPollMs);
	down = false;
	await t.fire();
	expect(t.delivered.map(d => [d.verdict.id, d.live])).toEqual([[5, true]]);
	expect(t.timers).toEqual([]);
});

test("a read cut by the lookup cap is read again by its own timer and reaches the rest", async () => {
	const all = Array.from({ length: LIMITS.verdictLookups + 3 }, (_, i) => replyEvent(10 + i, i + 1));
	const t = harness({ events: all, authors });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered).toHaveLength(LIMITS.verdictLookups);
	await t.fire();
	expect(t.delivered.map(d => d.verdict.id)).toEqual(all.map(e => e.event_id));
	expect(t.timers).toEqual([]);
});

test("re-reads of a Kata that stays down are bounded, and a prompt's read after them starts them again", async () => {
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => true });
	t.v.arm(); await t.v.poll({ force: true });
	while (t.timers.length) await t.fire();
	expect(t.reads).toHaveLength(1 + LIMITS.verdictRetries);
	await t.v.poll({ force: true });
	expect(t.timers).toHaveLength(1);
});

test("a read that fails after stop arms no re-read timer", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => true, afterFetch: () => gate });
	t.v.arm();
	const read = t.v.poll({ force: true });
	await new Promise(resolve => setTimeout(resolve, 0));
	t.v.stop();
	release();
	await read;
	expect(t.timers).toEqual([]);
});

test("stop also cancels a forced read queued behind the running one: no read starts after it and no timer is armed", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => true, afterFetch: () => gate });
	t.v.arm();
	const first = t.v.poll({ force: true });
	await new Promise(resolve => setTimeout(resolve, 0));
	const second = t.v.poll({ force: true, live: true });
	t.v.stop();
	release();
	await Promise.all([first, second]);
	expect(t.reads).toHaveLength(1);
	expect(t.timers).toEqual([]);
});

test("a forced poll made after stop, while the cancelled read still runs, starts a read of its own", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const t = harness({ events: [replyEvent(5, 1)], authors, afterFetch: read => read === 1 ? gate : undefined });
	t.v.arm();
	const first = t.v.poll({ force: true });
	await new Promise(resolve => setTimeout(resolve, 0));
	const cancelled = t.v.poll({ force: true });
	t.v.stop();
	const after = t.v.poll({ force: true });
	release();
	await Promise.all([first, cancelled, after]);
	expect(t.reads).toHaveLength(2);
});

test("polls that start no read of their own do not start the retries over", async () => {
	const t = harness({ events: [replyEvent(5, 1)], authors, pageFails: () => true });
	t.v.arm(); await t.v.poll({ force: true });
	for (let pass = 0; t.timers.length && pass < LIMITS.verdictRetries + 2; pass++) { await t.v.poll(); await t.fire(); }
	expect(t.reads).toHaveLength(1 + LIMITS.verdictRetries);
});

test("a re-read timer is dropped when its session has ended", async () => {
	let session = "s1";
	const t = harness({ events: [replyEvent(5, 1)], authors, session: () => session, pageFails: () => true });
	t.v.arm(); await t.v.poll({ force: true });
	session = "s2";
	await t.fire();
	expect(t.reads).toHaveLength(1);
	expect(t.timers).toEqual([]);
});

test("a cursor older than a purge goes on from the marker; the lost gap is noted", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(30, 2)], authors, purgedBefore: 20 });
	t.v.arm(); await t.v.poll({ force: true });
	expect(String((t.debugged[0] as Error).message)).toContain("reset");
	expect(t.delivered.map(d => d.verdict.id)).toEqual([30]);
	expect(t.cursor()).toBe(30);
	expect(t.heads).toEqual([0]);
});

test("a cursor past the head of a daemon restored from an older database moves down to that head, and the same read goes on from there", async () => {
	const events = [replyEvent(5, 1), replyEvent(30, 2)];
	// A reply written while Kata answers the read that finds the restore.
	const t = harness({ events, authors, head: 9000, restored: true, afterFetch: read => { if (read === 1) events.push(replyEvent(31, 3)); return undefined; } });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.reads).toEqual([9000, 30]);
	expect(t.heads).toEqual([9000, 30]);
	expect(t.delivered.map(d => d.verdict)).toMatchObject([{ id: 31, uid: uid(31) }]);
	expect(t.cursor()).toBe(31);
});

test("a verdict handed over past an unreadable reply does not hide a new reply that takes its event id, though the held cursor is not past the restored head", async () => {
	const events: any[] = [replyEvent(11, 1), replyEvent(12, 2)];
	const t = harness({ events, authors, head: 10, restored: true, findings: { [uid(2)]: "builder" }, showFails: () => true });
	t.v.arm(); await t.v.poll({ force: true });
	// 11's target cannot be read: the cursor stays before it, and 12 is handed over now.
	expect(t.delivered.map(d => d.verdict.id)).toEqual([12]);
	expect(t.cursor()).toBe(10);
	// The daemon comes back from a database whose head is 11: Kata sends no reset to a cursor at 10, and the next reply takes id 12 again.
	events.splice(1, 1, replyEvent(12, 2, { uid: "01M8VF5GSHGYQC4AABXF3RNEW1", body: "a new reply" }));
	await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([12, 12]);
	expect(t.delivered[1].verdict.text).toContain("a new reply");
});

test("a new reply that takes the event id of an unreadable one from a restored daemon gets its own lookups", async () => {
	const events: any[] = [replyEvent(11, 1)];
	const t = harness({ events, authors, head: 10, showFails: () => true });
	t.v.arm();
	for (let n = 1; n < LIMITS.verdictAttempts; n++) await t.v.poll({ force: true });
	expect(t.cursor()).toBe(10);
	// The daemon comes back from a database whose head is 10, and the next reply takes id 11 again: one more failed lookup does not let it go.
	events.splice(0, 1, replyEvent(11, 1, { uid: "01M8VF5GSHGYQC4AABXF3RNEW2" }));
	await t.v.poll({ force: true });
	expect(t.cursor()).toBe(10);
});

test("a restore between two pages of one read keeps a cursor held before an unreadable reply, and the retry reads that reply again", async () => {
	const events: any[] = [replyEvent(11, 1), ...Array.from({ length: LIMITS.verdictPage }, (_, i) => ({ event_id: 12 + i, type: "issue.created" }))];
	// After the first page, the daemon comes back from a database whose head is 300; a reply takes id 301 while Kata answers the reset.
	const restore = (read: number) => { if (read === 1) events.splice(events.findIndex(e => e.event_id === 300) + 1); if (read === 2) events.push(replyEvent(301, 2)); return undefined; };
	const t = harness({ events, authors, head: 10, restored: true, findings: { [uid(2)]: "builder" }, showFails: () => true, afterFetch: restore });
	t.v.arm(); await t.v.poll({ force: true });
	// The read goes on from the restored head; the held reply is looked up once in it, not again.
	expect(t.reads).toEqual([10, 510, 300]);
	expect(t.heads).toEqual([10, 300]);
	expect(t.shows).toHaveLength(1);
	expect(t.delivered.map(d => d.verdict.id)).toEqual([301]);
	expect(t.cursor()).toBe(10);
	// The retry reads from the held cursor: the reply is looked up again, and the verdict past the head is not handed over twice.
	await t.fire();
	expect(t.reads.at(-1)).toBe(10);
	expect(t.shows).toHaveLength(2);
	expect(t.delivered).toHaveLength(1);
});

test("a cursor held at exactly the restored head lets go of the reply it was held before, which the restore took away", async () => {
	const events: any[] = [{ event_id: 249, type: "issue.created" }, replyEvent(250, 1), ...Array.from({ length: LIMITS.verdictPage - 2 }, (_, i) => ({ event_id: 251 + i, type: "issue.created" }))];
	const t = harness({ events, authors, head: 248, restored: true, showFails: () => true, afterFetch: read => { if (read === 1) events.splice(1); return undefined; } });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.cursor()).toBe(249);
	expect(t.timers).toEqual([]);
});

test("a reply to a saved finding needs no lookup, and costs none of the lookup cap", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2)], findings: { [uid(1)]: "builder" }, authors });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([5, 6]);
	expect(t.shows).toHaveLength(1);
});

test("a verdict on a saved finding names it by the handle saved with the finding, not the uid's last six characters", async () => {
	const t = harness({ events: [replyEvent(5, 1)], findings: { [uid(1)]: "builder" }, findingHandles: { [uid(1)]: "c:" + uid(1).toLowerCase().slice(-9) } });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.shows).toEqual([]);
	expect(t.delivered[0]!.verdict.text).toContain(`comment c:${uid(1).toLowerCase().slice(-9)} on`);
});

test("a reply to a comment on an issue that is no delegate's, and no saved finding, is not looked up", async () => {
	const t = harness({ events: [replyEvent(5, 1), replyEvent(6, 2, { issue: "zzzz" })], authors, issues: ["proj#t001x"] });
	t.v.arm(); await t.v.poll({ force: true });
	expect(t.delivered.map(d => d.verdict.id)).toEqual([5]);
	expect(t.shows).toEqual(["proj#t001x"]);
	expect(t.cursor()).toBe(6);
});

test("a forced read asked for while one runs waits for it and reads again, live, so an event that landed after the first page is delivered at once", async () => {
	const events: any[] = [];
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const t = harness({ events, authors, afterFetch: read => read === 1 ? gate : undefined });
	t.v.arm();
	const running = t.v.poll();
	await new Promise(resolve => setTimeout(resolve, 0));
	events.push(replyEvent(5, 1));
	const forced = t.v.poll({ live: true, force: true });
	release();
	await Promise.all([running, forced]);
	expect(t.delivered.map(d => [d.verdict.id, d.live])).toEqual([[5, true]]);
	expect(t.cursor()).toBe(5);
});

test("a read that outlives its session neither delivers into the next session nor moves its cursor", async () => {
	let session = "s1", release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const t = harness({ events: [replyEvent(5, 1)], authors, session: () => session, afterFetch: () => gate });
	t.v.arm();
	const running = t.v.poll({ force: true });
	await new Promise(resolve => setTimeout(resolve, 0));
	session = "s2";
	release();
	await running;
	expect(t.delivered).toEqual([]);
	expect(t.cursor()).toBe(0);
});

test("a head that resolved while another session was current is asked for again when the first comes back", async () => {
	let session = "s1", open!: () => void;
	const headGate = new Promise<void>(resolve => { open = resolve; });
	const t = harness({ events: [replyEvent(5, 1)], authors, session: () => session, headGate, head: 3 });
	t.v.arm();
	session = "s2"; open(); await new Promise(resolve => setTimeout(resolve, 0));
	expect(t.cursor()).toBeUndefined();
	session = "s1";
	t.v.arm(); await new Promise(resolve => setTimeout(resolve, 0));
	expect(t.cursor()).toBe(3);
});
