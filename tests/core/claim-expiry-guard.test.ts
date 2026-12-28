import { expect, test } from "bun:test";
import { createIssueGuard, LapsedRefused, type TimedClaim } from "../../core/issue-guard";
import { META, ownedBy, type KataIssue } from "../../core/model";

// The rules of `KATA_KEEP_CLAIM_EXPIRY` in the ownership check itself, over an issue a stub Kata shows and writes, with a clock the test moves.
const NOW = Date.parse("2026-03-01T12:00:00Z");
const LATER = "2026-03-01T13:00:00Z", RENEWED = "2026-03-01T15:00:00Z";
const REF = "proj#abc1", ME = "worker-a";

function world(issue: Partial<KataIssue> = {}, { option = "1", parent = undefined as string | undefined } = {}) {
	const issues = new Map<string, any>([[REF, { uid: "u1", short_id: "abc1", qualified_id: REF, title: "T", status: "open", owner: ME, revision: 1, assignment_expires_on: LATER, ...issue, metadata: { teammate: "mate-a", ...issue.metadata } }]]);
	const clock = { now: NOW }, marks = new Map<string, TimedClaim>(), calls: string[][] = [], lapsed: { ref: string; held: boolean; waited: boolean }[] = [];
	const down = { read: false };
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
		kata: { run, fresh: (job: unknown) => job, show: async (_job: unknown, ref: string) => { if (down.read) throw new Error("daemon down"); calls.push(["show", ref]); return { issue: structuredClone(issues.get(ref)) }; } } as never,
		setting: name => name === "KATA_KEEP_CLAIM_EXPIRY" ? option : name === "KATA_AUTHOR" ? ME : undefined,
		session: () => ({ id: "s1", down: false, parent, ownSessions: ["s1"], teammate: "mate-a" }),
		isLead: () => true, hinted: () => {}, dropped: () => {}, retryTakeover: "",
		delegates: () => ({ heldBy: metadata => !!metadata?.["omp.subagent_id"], holds: () => false, returnClosed: async () => {}, renewed: () => {} }),
		timed: () => marks, saved: () => {}, reclaimed: () => {}, lapsed: (ref, held, waited) => lapsed.push({ ref, held, waited }),
		resumed: async (_job, _ref, _cwd, shown) => { calls.push(["resumed"]); return shown; },
	});
	// `whoami` answers nothing, so the actor is the author setting's.
	const job = {} as never;
	const set = (change: Record<string, unknown>, ref = REF) => Object.assign(issues.get(ref), change);
	const writes = () => calls.filter(args => args[0] !== "show" && args[0] !== "status");
	const take = (mayClaim: boolean | "check" = "check", ref = REF) => guard.owned(job, ref, "/w", { mayClaim });
	return { guard, job, issues, clock, marks, calls, lapsed, down, set, writes, take };
}
const lapses: [string, (set: (change: Record<string, unknown>) => void, clock: { now: number }) => void][] = [
	["another actor owns it", set => set({ owner: "worker-b" })],
	["nobody owns it", set => set({ owner: undefined, assignment_expires_on: undefined })],
	["its deadline passed while Kata still shows the owner", (_set, clock) => { clock.now = Date.parse(LATER); }],
];
for (const [name, lapse] of lapses) test(`a timed claim is lapsed once ${name}: refused, never claimed back, told once`, async () => {
	const w = world();
	await w.take();
	expect(w.marks.get(REF)).toEqual({ held: true, expires: LATER });
	w.calls.length = 0;
	lapse(w.set, w.clock);
	for (const mayClaim of [true, "check"] as const) await expect(w.take(mayClaim)).rejects.toThrow(/claim it again \(kata claim proj#abc1 --ttl 1h\)/);
	expect(w.writes()).toEqual([]);
	expect(w.lapsed).toEqual([{ ref: REF, held: false, waited: false }]);
});

test("a claim of the worker's own brings a lapsed issue back, and the next lapse is told again", async () => {
	const w = world();
	await w.take();
	w.clock.now = Date.parse(LATER);
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	w.set({ assignment_expires_on: RENEWED });
	await w.take();
	expect(w.marks.get(REF)).toEqual({ held: true, expires: RENEWED });
	w.set({ owner: "worker-b" });
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	expect(w.lapsed.length).toBe(2);
});

test("a renewed deadline replaces the saved one, and a claim made permanent loses its mark", async () => {
	const w = world();
	await w.take();
	w.set({ assignment_expires_on: RENEWED });
	await w.take();
	expect(w.marks.get(REF)).toEqual({ held: true, expires: RENEWED });
	w.set({ assignment_expires_on: undefined });
	await w.take();
	expect(w.marks.size).toBe(0);
	w.clock.now = Date.parse(RENEWED);
	await w.take();
	expect(w.lapsed).toEqual([]);
});

test("a claim with a TTL first seen after the sweep or another owner is not adopted", async () => {
	for (const change of [{ owner: undefined, assignment_expires_on: undefined }, { owner: "worker-b" }]) {
		const w = world(change);
		w.guard.claimed(REF);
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
	expect(w.marks.get(REF)).toEqual({ held: true, expires: LATER });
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

test("with the option off the deadline is dropped as before, with no mark, no refusal and no read of its own", async () => {
	const w = world({}, { option: "" });
	w.guard.claimed(REF);
	await w.guard.guardWrite(w.job, ["comment", REF], "/w");
	expect(await w.guard.gone(w.job, REF, "/w", structuredClone(w.issues.get(REF)))).toBe(false);
	expect(await w.guard.waitDropped(w.job, REF, "/w")).toBe(false);
	expect(w.calls).toEqual([]);
	await w.take(true);
	expect(w.writes().map(args => args[0])).toContain("assign");
	expect(w.writes().flat()).not.toContain(META.timedBy);
	expect(w.marks.size).toBe(0);
});

test("with the option on adopting a claim keeps its deadline and names the actor that holds it timed", async () => {
	const w = world();
	await w.guard.dropExpiry(w.job, REF, "/w");
	expect(w.writes().map(args => args[0])).not.toContain("assign");
	expect(w.issues.get(REF).metadata[META.timedBy]).toBe(ME);
	expect(w.issues.get(REF).assignment_expires_on).toBe(LATER);
});

// The dead worker left its teammate, its subagent's marks and its session on the ticket.
const LEFT = { [META.timedBy]: "worker-dead", teammate: "mate-dead", "omp.subagent_id": "s-dead", "todo.session": "dead-session", [META.phase]: "P" };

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

test("the same marks stand while this actor's own claim holds them", async () => {
	const w = world({ metadata: { ...LEFT, [META.timedBy]: ME } });
	await expect(w.take()).rejects.toThrow("delegate");
	expect(w.writes()).toEqual([]);
});

test("a claim taken again drops the PR wait the lapsed one left, and the user's claim lifts a lapse", async () => {
	const wait = JSON.stringify({ kind: "merge", prs: ["https://example.com/pull/1"], message: "Waiting on merge of https://example.com/pull/1" });
	const w = world({ metadata: { [META.wait]: wait } });
	await w.take();
	w.set({ owner: undefined, assignment_expires_on: undefined });
	await expect(w.take()).rejects.toThrow(LapsedRefused);
	expect(w.lapsed).toEqual([{ ref: REF, held: false, waited: true }]);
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

// Kata shows no claim time, so a renewal in time first read after the old deadline cannot be told from a lapse and a new claim.
test("a renewal first read after the old deadline drops what was owed under the claim", async () => {
	const w = world();
	await w.take();
	w.set({ assignment_expires_on: RENEWED });
	w.clock.now = Date.parse(LATER) + 1;
	await w.take();
	expect(w.lapsed).toEqual([{ ref: REF, held: true, waited: false }]);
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
