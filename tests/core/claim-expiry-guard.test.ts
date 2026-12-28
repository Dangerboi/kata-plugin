import { expect, test } from "bun:test";
import { createClaimLedger, type TimedClaim } from "../../core/claim-ledger";
import { createIssueGuard, LapsedRefused, type Lapse, type LapseEnd } from "../../core/issue-guard";
import { KataError } from "../../core/kata-cli";
import { CLAIM_EXPIRED, META, ownedBy, type KataIssue } from "../../core/model";

// The rules of `KATA_KEEP_CLAIM_EXPIRY` in the ownership check itself, over an issue a stub Kata shows and writes, with a clock the test moves.
const NOW = Date.parse("2026-03-01T12:00:00Z");
const LATER = "2026-03-01T13:00:00Z", RENEWED = "2026-03-01T15:00:00Z";
const REF = "proj#abc1", ME = "worker-a";

function world(issue: Partial<KataIssue> = {}, { option = "1", parent = undefined as string | undefined } = {}) {
	const issues = new Map<string, any>([[REF, { uid: "u1", short_id: "abc1", qualified_id: REF, title: "T", status: "open", owner: ME, revision: 1, assignment_expires_on: LATER, ...issue, metadata: { teammate: "mate-a", ...issue.metadata } }]]);
	const clock = { now: NOW }, claims = createClaimLedger(() => {}), calls: string[][] = [], lapsed: ({ ref: string } & Lapse)[] = [], timeouts: (number | undefined)[] = [];
	const down = { read: false, during: undefined as (() => void) | undefined }, live = { subagent: false, claimed: undefined as number | undefined }, ended: LapseEnd[] = [];
	const run = async (_job: unknown, args: string[]) => {
		calls.push(args);
		if (args[0] === "status") return JSON.stringify({ actor: ME });
		const [verb, sub] = args, shown = issues.get(verb === "meta" ? args[2]! : args[1]!);
		if (verb === "meta") {
			if (sub === "set") shown.metadata = { ...shown.metadata, [args[3]!]: JSON.parse(args[4]!) };
			else { const { [args[3]!]: _gone, ...rest } = shown.metadata; shown.metadata = rest; }
			shown.revision++;
		}
		if (verb === "claim") { shown.owner = ME; shown.revision++; }
		if (verb === "assign") { delete shown.assignment_expires_on; shown.revision++; return JSON.stringify({ issue: shown }); }
		return "{}";
	};
	const guard = createIssueGuard({
		namespace: "omp", exec: async () => ({ code: 0, stdout: "" }), path: { resolve: (...parts) => parts.join("/") }, debug: () => {}, now: () => clock.now,
		kata: { run, fresh: (job: unknown) => job, show: async (_job: unknown, ref: string, _cwd?: string, options?: { timeout?: number }) => { timeouts.push(options?.timeout); if (down.read) throw new Error("daemon down"); calls.push(["show", ref]); if (!issues.has(ref)) throw new KataError("issue not found", { exit: 4, code: "issue_not_found" }); const shown = structuredClone(issues.get(ref)); down.during?.(); down.during = undefined; return { issue: shown }; } } as never,
		setting: name => name === "KATA_KEEP_CLAIM_EXPIRY" ? option : name === "KATA_AUTHOR" ? ME : undefined,
		session: () => ({ id: "s1", down: false, parent, ownSessions: ["s1"], teammate: "mate-a" }),
		isLead: () => true, hinted: () => {}, dropped: () => {}, retryTakeover: "",
		delegates: () => ({ heldBy: metadata => !!metadata?.["omp.subagent_id"], holds: () => false, returnClosed: async () => {}, renewed: () => {}, liveOn: () => live.subagent, takeClaims: ref => { const ttl = live.claimed; live.claimed = undefined; return ttl ? [{ ref, ttl, at: clock.now }] : []; } }),
		claims, over: (_ref, how) => ended.push(how), lapsed: (ref, lapse) => lapsed.push({ ref, ...lapse }),
		resumed: async (_job, _ref, _cwd, shown) => { calls.push(["resumed"]); return shown; },
	});
	// `whoami` answers nothing, so the actor is the author setting's.
	const job = {} as never;
	const set = (change: Record<string, unknown>, ref = REF) => Object.assign(issues.get(ref), change);
	const writes = () => calls.filter(args => args[0] !== "show" && args[0] !== "status");
	const take = (mayClaim: boolean | "check" = "check", ref = REF) => guard.owned(job, ref, "/w", { mayClaim });
	return { guard, job, issues, clock, claims, calls, lapsed, ended, down, live, timeouts, set, writes, take };
}
// Every state of a mark against every read and every other event (the table of `TimedClaim`). An entry is the state after it, then what it
// found lapsed: `!` a lapse, `~` what was owed dropped though the claim is held, `x` closed by another.
// A claim of three hours that shows the later deadline was made before the first one; a claim of one hour, after it.
const HOURS_3 = 3 * 3600, HOUR = 3600;
const STATES: Record<string, TimedClaim | undefined> = {
	none: undefined,
	claimed: { held: true },
	held: { held: true, expires: LATER },
	renewing: { held: true, expires: LATER },
	reclaiming: { held: true, expires: LATER },
	lapsed: { held: true, lapsed: true },
	retaken: { held: true, expires: LATER, stale: true },
	retakenUntimed: { stale: true },
};
// The states with a claim seen since the last read, and its TTL.
const SEEN: Record<string, number> = { claimed: HOURS_3, renewing: HOURS_3, reclaiming: HOUR };
const SWEPT = { [META.attention]: "needs-human", [META.attentionMsg]: CLAIM_EXPIRED };
// `deleted`: Kata has no such issue.
const OPEN_READS: Record<string, Partial<KataIssue> | "deleted"> = {
	untimed: { assignment_expires_on: undefined },
	same: {},
	renewed: { assignment_expires_on: RENEWED },
	past: { assignment_expires_on: "2026-03-01T11:00:00Z" },
	other: { owner: "worker-b" },
	unowned: { owner: undefined, assignment_expires_on: undefined },
	closedOwn: { status: "closed", assignment_expires_on: undefined },
	closedOther: { status: "closed", owner: "worker-b", assignment_expires_on: undefined },
	// Read only after the first deadline, with another one.
	late: { assignment_expires_on: RENEWED },
	// Another deadline, with what shows that the claim was lost in between: the sweep's flag, or another actor's timed claim.
	swept: { assignment_expires_on: RENEWED, metadata: SWEPT },
	marked: { assignment_expires_on: RENEWED, metadata: { [META.timedBy]: "worker-b" } },
	deleted: "deleted",
};
const EVENTS = ["proven claim", "unproven claim", "release"] as const;
//                       untimed    same       renewed    past       other      unowned    closedOwn closedOther late         swept        marked       deleted proven     unproven   release
const TABLE: Record<string, string[]> = {
	none:           ["none",    "held",    "held",    "lapsed!", "none",    "none",    "none",   "none",     "held",      "held",      "held",      "none", "held",    "none",    "none"],
	claimed:        ["none",    "held",    "held",    "lapsed!", "lapsed!", "lapsed!", "none",   "nonex",    "held",      "held",      "held",      "none", "held",    "held",    "none"],
	held:           ["none",    "held",    "held",    "lapsed!", "lapsed!", "lapsed!", "none",   "nonex",    "held~",     "retaken~",  "retaken~",  "none", "held",    "held",    "none"],
	renewing:       ["none",    "held",    "held",    "lapsed!", "lapsed!", "lapsed!", "none",   "nonex",    "held",      "held",      "retaken~",  "none", "held",    "held",    "none"],
	reclaiming:     ["none",    "held",    "retaken~", "lapsed!", "lapsed!", "lapsed!", "none",  "nonex",    "retaken~",  "retaken~",  "retaken~",  "none", "held",    "held",    "none"],
	lapsed:         ["retaken", "retaken", "retaken", "lapsed",  "lapsed",  "lapsed",  "none",   "none",     "retaken",   "retaken",   "retaken",   "none", "lapsed",  "lapsed",  "none"],
	retaken:        ["retaken", "retaken", "retaken", "lapsed!", "lapsed!", "lapsed!", "none",   "nonex",    "retaken~",  "retaken~",  "retaken~",  "none", "retaken", "retaken", "none"],
	retakenUntimed: ["retaken", "retaken", "retaken", "lapsed!", "none",    "none",    "none",   "none",     "retaken",   "retaken",   "retaken",   "none", "retaken", "retaken", "none"],
};
const stateOf = (mark: TimedClaim | undefined) => !mark ? "none" : mark.lapsed ? "lapsed" : mark.stale ? "retaken" : mark.held ? "held" : "other";

test("every state of a mark moves as the table says, on every read and event", async () => {
	const columns = [...Object.keys(OPEN_READS), ...EVENTS];
	expect(Object.keys(TABLE)).toEqual(Object.keys(STATES));
	const got: Record<string, string[]> = {};
	for (const [state, mark] of Object.entries(STATES)) {
		got[state] = [];
		for (const column of columns) {
			const read = OPEN_READS[column];
			const w = world(read === "deleted" ? {} : read);
			if (mark) w.claims.set(REF, { ...mark });
			if (SEEN[state]) w.claims.saw({ ref: REF, ttl: SEEN[state], at: NOW });
			if (column === "late") w.clock.now = Date.parse(LATER) + 1;
			if (column === "proven claim") w.guard.claimed(REF, true, HOUR);
			else if (column === "unproven claim") w.guard.claimed(REF, false, HOUR);
			else if (column === "release") w.guard.released(REF);
			else if (read === "deleted") { w.issues.delete(REF); expect(await w.guard.gone(w.job, REF, "/w")).toBe(false); }
			else await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)));
			const [lapse] = w.lapsed;
			got[state]!.push(stateOf(w.claims.find(REF)?.[1]) + (!lapse ? "" : lapse.closed ? "x" : lapse.held ? "~" : "!"));
		}
	}
	expect(got).toEqual(TABLE);
});

test("an issue another actor closed is refused as closed, with no claim asked for", async () => {
	const w = world();
	await w.take();
	w.set({ status: "closed", owner: "worker-b", assignment_expires_on: undefined });
	const refusals: unknown[] = [await w.guard.guardWrite(w.job, ["comment", REF], "/w").catch(error => String(error))];
	w.claims.set(REF, { held: true, expires: LATER });
	refusals.push(await w.take().catch(error => String(error)));
	for (const refused of refusals) {
		expect(refused).toContain("the issue is closed now");
		expect(refused).not.toContain("kata claim");
	}
});

// The dead worker left its teammate, its subagent's marks and its session on the ticket.
const LEFT = { [META.timedBy]: "worker-dead", teammate: "mate-dead", "omp.subagent_id": "s-dead", "todo.session": "dead-session", [META.phase]: "P" };

const lapses: [string, (set: (change: Record<string, unknown>) => void, clock: { now: number }) => void][] = [
	["another actor owns it", set => set({ owner: "worker-b" })],
	["nobody owns it", set => set({ owner: undefined, assignment_expires_on: undefined })],
	["its deadline passed while Kata still shows the owner", (_set, clock) => { clock.now = Date.parse(LATER); }],
];
for (const [name, lapse] of lapses) test(`a timed claim is lapsed once ${name}: refused, never claimed back, told once`, async () => {
	const w = world();
	await w.take();
	expect(w.claims.find(REF)?.[1]).toEqual({ held: true, expires: LATER });
	w.calls.length = 0;
	lapse(w.set, w.clock);
	for (const mayClaim of [true, "check"] as const) await expect(w.take(mayClaim)).rejects.toThrow(/claim it again \(kata claim proj#abc1 --ttl 1h\)/);
	expect(w.writes()).toEqual([]);
	expect(w.lapsed).toEqual([{ ref: REF, held: false, waited: false, closed: false }]);
});

test("a claim of the worker's own brings a lapsed issue back, and the next lapse is told again", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER);
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	w.set({ assignment_expires_on: RENEWED });
	await w.take();
	expect(w.claims.find(REF)?.[1]).toEqual({ held: true, expires: RENEWED });
	w.set({ owner: "worker-b" });
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	expect(w.lapsed.length).toBe(2);
});

test("a renewed deadline replaces the saved one, and a claim made permanent loses its mark", async () => {
	const w = world();
	await w.take();
	w.set({ assignment_expires_on: RENEWED });
	await w.take();
	expect(w.claims.find(REF)?.[1]).toEqual({ held: true, expires: RENEWED });
	w.set({ assignment_expires_on: undefined });
	await w.take();
	expect(w.claims.size).toBe(0);
	w.clock.now = Date.parse(RENEWED);
	await w.take();
	expect(w.lapsed).toEqual([]);
});

test("a claim with a TTL first seen after the sweep or another owner is not adopted", async () => {
	for (const change of [{ owner: undefined, assignment_expires_on: undefined }, { owner: "worker-b" }]) {
		const w = world(change);
		w.guard.claimed(REF, true, 3600);
		await expect(w.take(true)).rejects.toThrow(LapsedRefused);
		expect(w.writes()).toEqual([]);
	}
});

test("a read that fails is no lapse", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER);
	w.down.read = true;
	await expect(w.guard.guardWrite(w.job, ["comment", REF, "--body", "x"], "/w")).rejects.toThrow("daemon down");
	expect(w.claims.find(REF)?.[1]).toEqual({ held: true, expires: LATER });
	expect(w.lapsed).toEqual([]);
});

test("every kind of write to a lapsed issue is refused before it is sent, a link to it included", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER);
	for (const args of [["comment", REF], ["claim", REF, "--ttl", "60s"], ["unassign", REF], ["assign", REF, ME], ["close", REF, "--done"], ["reopen", REF], ["notify", REF],
		["label", "add", REF, "l"], ["meta", "set", REF, "k", "v"], ["checklist", "tick", REF], ["edit", "proj#other", "--blocked-by", REF], ["edit", REF, "--title", "t"],
		["create", "--parent", REF, "--", "child"], ["docbank", "attachments", "link", REF, "x"], ["agent-hook", "attention-native", "pi", "start", "--ref", REF]]) {
		await expect(w.guard.guardWrite(w.job, args, "/w")).rejects.toThrow(LapsedRefused);
	}
	for (const args of [["show", REF], ["edit", "proj#other", "--blocked-by", "proj#third"], ["create", "--parent", "proj#other", "--", "child"]]) await w.guard.guardWrite(w.job, args, "/w");
});

test("a delegate still running keeps its marks when the lead's claim is taken again", async () => {
	const w = world({ metadata: { "omp.subagent_id": "s-live", teammate: "mate-s" } });
	w.live.subagent = true;
	w.claims.set(REF, { held: true, lapsed: true });
	await w.guard.dropExpiry(w.job, REF, "/w");
	expect(w.issues.get(REF).metadata).toMatchObject({ "omp.subagent_id": "s-live", teammate: "mate-s" });
});

test("a delegate's claim makes the next deadline its own, so nothing owed is dropped", async () => {
	const w = world();
	await w.take();
	w.set({ assignment_expires_on: RENEWED });
	w.clock.now = Date.parse(LATER) + 1;
	w.live.claimed = 3 * 3600;
	await w.take();
	expect(w.lapsed).toEqual([]);
});

test("a close or release the plugin writes ends the claim once it landed, and the guard's read keeps the write's time limit", async () => {
	for (const args of [["close", REF, "--done"], ["unassign", REF]]) {
		const w = world();
		await w.take();
		w.timeouts.length = 0;
		const landed = await w.guard.guardWrite(w.job, args, "/w", 1500);
		expect(w.timeouts).toEqual([1500]);
		expect(w.claims.size).toBe(1);
		landed!();
		expect(w.claims.size).toBe(0);
		expect(w.ended).toEqual([args[0] === "close" ? "closed" : "released"]);
	}
});

test("with the option off the deadline is dropped as before, with no mark, no refusal and no read of its own", async () => {
	const w = world({}, { option: "" });
	w.guard.claimed(REF, true, 3600);
	w.guard.released(REF);
	await w.guard.guardWrite(w.job, ["comment", REF], "/w");
	expect(await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)))).toBe(false);
	expect(await w.guard.waitDropped(w.job, REF, "/w")).toBe(false);
	expect(w.calls).toEqual([]);
	await w.take(true);
	expect(w.writes().map(args => args[0])).toContain("assign");
	expect(w.writes().flat()).not.toContain(META.timedBy);
	expect(w.claims.size).toBe(0);
});

test("with the option on adopting a claim keeps its deadline and names the actor that holds it timed", async () => {
	const w = world();
	await w.guard.dropExpiry(w.job, REF, "/w");
	expect(w.writes().map(args => args[0])).not.toContain("assign");
	expect(w.issues.get(REF).metadata[META.timedBy]).toBe(ME);
	expect(w.issues.get(REF).assignment_expires_on).toBe(LATER);
});

test("the next worker takes over what another actor's timed claim left on the issue", async () => {
	for (const owner of [ME, undefined]) {
		const w = world({ owner, assignment_expires_on: owner ? LATER : undefined, metadata: { ...LEFT } });
		await w.take(true);
		const metadata = w.issues.get(REF).metadata;
		expect(metadata.teammate).toBe("mate-a");
		expect(metadata["omp.subagent_id"]).toBeUndefined();
		expect(metadata["todo.session"]).toBeUndefined();
		expect(metadata[META.timedBy]).toBe(owner ? ME : undefined);
	}
});

// The same name's own marks: another live session under it cannot be told from a dead one, unless Kata shows the claim was lost in between.
test("this actor's own marks are replaced after the sweep or a release, and stand otherwise", async () => {
	const mine = { ...LEFT, [META.timedBy]: ME };
	const held = world({ metadata: { ...mine } });
	await expect(held.take()).rejects.toThrow("delegate");
	expect(held.writes()).toEqual([]);

	const swept = world({ metadata: { ...mine, [META.attention]: "needs-human", [META.attentionMsg]: CLAIM_EXPIRED } });
	await swept.take(true);
	const released = world({ owner: undefined, assignment_expires_on: undefined, metadata: { ...mine } });
	await released.guard.gone(released.job, REF, "/w", structuredClone(released.issues.get(REF)));
	released.set({ owner: ME, assignment_expires_on: LATER });
	released.guard.claimed(REF, true, 3600);
	await released.take(true);
	for (const w of [swept, released]) {
		expect(w.issues.get(REF).metadata.teammate).toBe("mate-a");
		expect(w.issues.get(REF).metadata["omp.subagent_id"]).toBeUndefined();
	}
});

test("a claim taken again drops the PR wait the lapsed one left, and the user's claim lifts a lapse", async () => {
	const wait = JSON.stringify({ kind: "merge", prs: ["https://example.com/pull/1"], message: "Waiting on merge of https://example.com/pull/1" });
	const w = world({ metadata: { [META.wait]: wait } });
	await w.take();
	w.set({ owner: undefined, assignment_expires_on: undefined });
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	expect(w.lapsed).toEqual([{ ref: REF, held: false, waited: true, closed: false }]);
	expect(await w.guard.waitDropped(w.job, REF, "/w")).toBe(true);
	await w.guard.reclaim(w.job, REF, "/w", true);
	expect(w.writes()).toContainEqual(["claim", REF, "--if-unowned"]);
	await w.take(true);
	expect(w.calls).toContainEqual(["resumed"]);
});

test("the user's claim of a lapsed issue takes this actor's expired claim, never another actor's", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER);
	await w.guard.reclaim(w.job, REF, "/w", false);
	expect(w.writes()).toContainEqual(["claim", REF]);
	w.set({ owner: "worker-b" });
	w.calls.length = 0;
	await w.guard.reclaim(w.job, REF, "/w", false);
	expect(w.writes()).toEqual([]);
});

test("an own release seen unowned leaves another session's later claim alone until this one claims it", async () => {
	const w = world({ owner: undefined, assignment_expires_on: undefined, metadata: { ...LEFT, [META.timedBy]: ME } });
	await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)));
	w.set({ owner: ME, assignment_expires_on: LATER });
	await expect(w.take(true)).rejects.toThrow("delegate");
	expect(w.writes()).toEqual([]);
});

test("what was seen freed ends once a read shows the issue held again", async () => {
	const w = world({ owner: undefined, assignment_expires_on: undefined, metadata: { ...LEFT, [META.timedBy]: ME } });
	await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)));
	w.set({ owner: ME, assignment_expires_on: LATER });
	await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)));
	w.guard.claimed(REF, true);
	await expect(w.take(true)).rejects.toThrow("delegate");
	expect(w.writes()).toEqual([]);
});

test("a read under way when a claim was made leaves its TTL to the read that shows it", async () => {
	const w = world();
	await w.take();
	w.down.during = () => { w.clock.now += 1; w.guard.claimed(REF, true, 3 * 3600); w.set({ assignment_expires_on: RENEWED }); };
	await w.take();
	w.clock.now = Date.parse(LATER) + 1;
	await w.take();
	expect(w.lapsed).toEqual([]);
});

test("the ledger saves a dropped close by its digest, not by what it held", () => {
	const claims = createClaimLedger(() => {});
	claims.drop("held\0abc1\0the whole close message");
	expect(claims.wasDropped("held\0abc1\0the whole close message")).toBe(true);
	expect(JSON.stringify(claims.saved())).not.toContain("close message");
});

// With no claim seen, a renewal in time first read after the old deadline cannot be told from a lapse and a new claim.
test("a renewal first read after the old deadline drops what was owed under the claim", async () => {
	const w = world();
	await w.take();
	w.set({ assignment_expires_on: RENEWED });
	w.clock.now = Date.parse(LATER) + 1;
	await w.take();
	expect(w.lapsed).toEqual([{ ref: REF, held: true, waited: false, closed: false, unknown: true }]);
});

test("a step nobody owns is not started under a lapsed parent", async () => {
	const child = "proj#kid1";
	const w = world({}, { parent: REF });
	w.issues.set(child, { uid: "u2", short_id: "kid1", qualified_id: child, title: "K", status: "open", revision: 1, metadata: { [META.phase]: "P" } });
	await w.guard.owned(w.job, REF, "/w", { mayClaim: "check", who: { parent: true } });
	w.set({ owner: "worker-b" });
	await expect(w.take(true, child)).rejects.toThrow(/kata claim proj#abc1 --ttl 1h/);
	expect(w.writes()).toEqual([]);
});

test("a detached end with a deadline guard does not follow once the deadline passed", () => {
	const guard = { owner: ME, teammates: [""], deadline: true as const };
	expect(ownedBy({ owner: ME, assignment_expires_on: "2000-01-01T00:00:00Z" }, guard)).toBe(false);
	expect(ownedBy({ owner: ME, assignment_expires_on: "2999-01-01T00:00:00Z" }, guard)).toBe(true);
	expect(ownedBy({ owner: ME }, guard)).toBe(true);
});

test("a claim made after the deadline drops what was owed, though the plugin saw it", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER) + 1;
	w.set({ assignment_expires_on: RENEWED });
	// Two hours asked for and a deadline at 15:00: made at 13:00, when the first one ended.
	w.guard.claimed(REF, true, 2 * 3600);
	await w.take();
	expect(w.lapsed).toEqual([{ ref: REF, held: true, waited: false, closed: false }]);
});
