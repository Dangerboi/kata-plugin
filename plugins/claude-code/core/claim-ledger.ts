// Generated from core/claim-ledger.ts; edit there.
// The claim ledger of a session under `KATA_KEEP_CLAIM_EXPIRY`: all it keeps of its timed claims, saved whole in its snapshot and handed to
// the next instance of a /reload as it stands. What the entries mean is decided in `./issue-guard`.
import { digest } from "./model";
import { sameRef } from "./refs";
import { isRecord } from "./status";

// The TTL a claim asked for, in seconds; `true` when the command does not show the number.
export type ClaimTtl = number | true;
// A claim the worker or one of its subagents made of `ref`, at `at` by the plugin's clock.
export type SeenClaim = { ref: string; ttl: ClaimTtl; at: number };
// The mark of a timed claim the session takes on (the states: see `./issue-guard`). `expires`: the last deadline seen. `wait`: the plugin's
// wait record on the issue while held. `dropped`: a wait record whose merge may close nothing any more. `told`: the lead was told of the lapse.
export type TimedClaim = { held?: true; expires?: string; lapsed?: true; stale?: true; wait?: string; dropped?: string; told?: true };
// An issue no longer claimed after a timed claim of this actor's. `own`: this session released a mark of its own; `claimed`: this session has
// claimed the issue since.
export type Freed = { own?: true; claimed?: true };
// `session`: whose ledger this is, when handed to the next instance of a /reload.
export type SavedClaims = { session?: string; marks?: [string, TimedClaim][]; seen?: SeenClaim[]; freed?: [string, Freed][]; released?: [string, number][]; setBack?: string[]; dropped?: string[] };

export interface ClaimLedger {
	find(ref: string): [string, TimedClaim] | undefined;
	marks(): [string, TimedClaim][];
	readonly size: number;
	// Keeps `mark` as the mark of `ref`, or removes the mark.
	set(ref: string, mark: TimedClaim | undefined): void;
	// The claim of `ref` is over: its mark and what was seen of it go. Answers the ref the mark was kept under, if it had one.
	release(ref: string): string | undefined;
	// `release` by the worker or the plugin at `at`, the issue still open: a mark it had was this session's own.
	letGo(ref: string, at: number): string | undefined;
	releasedSince(ref: string, at: number): boolean;
	// Keeps the later of this claim and the one already seen of its issue.
	saw(claim: SeenClaim): void;
	// The last claim seen of `ref`, forgotten once a read has taken it in.
	seenOf(ref: string): SeenClaim | undefined;
	forgetSeen(ref: string): void;
	// A read showed `ref` released from a timed claim of this actor's, or `noteOwned`: held again, by a claim this session has not made.
	noteFreed(ref: string): void;
	noteOwned(ref: string): void;
	claimedHere(ref: string): void;
	// What was freed of `ref`, once this session has claimed it since.
	reclaimed(ref: string): Freed | undefined;
	unfree(ref: string): void;
	// A read of a plan step: whether it is held back from in progress, because its claim lapsed and no start has been made since.
	heldBack(ref: string, inProgress: boolean, lapsed: boolean): boolean;
	started(ref: string): void;
	// The owed closes and PR waits a lapse dropped, so that a saved list restored later (`/tree`) does not bring one back.
	drop(id: string): void;
	undrop(id: string): void;
	wasDropped(id: string): boolean;
	// Issues' refs changed. Answers the marks' old and new refs.
	rename(moved: (ref: string) => string): [string, string][];
	saved(): SavedClaims | undefined;
	// What the next instance of a /reload takes over; `session`: the one bound here, if any yet.
	hand(session: string | undefined): SavedClaims;
	// Replaces the ledger by what a snapshot saved; after `adopt` of the same session's ledger, which is newer, it keeps what it has once.
	restore(saved: SavedClaims | undefined, session: string | undefined): void;
	// Takes over the ledger of the instance this one replaces.
	adopt(saved: SavedClaims | undefined): void;
	clear(): void;
}

const entries = <V>(saved: unknown, fits: (value: unknown) => boolean): [string, V][] =>
	Array.isArray(saved) ? saved.filter((e): e is [string, V] => Array.isArray(e) && typeof e[0] === "string" && fits(e[1])) : [];
const strings = (saved: unknown): string[] => Array.isArray(saved) ? saved.filter((s): s is string => typeof s === "string") : [];

export function createClaimLedger(changed: () => void): ClaimLedger {
	const marks = new Map<string, TimedClaim>(), seen = new Map<string, SeenClaim>(), freed = new Map<string, Freed>(), releasedAt = new Map<string, number>(), setBack = new Set<string>(), dropped = new Set<string>();
	// The session whose ledger was taken over and is not yet bound.
	let adopted: string | undefined;
	const lookup = <V>(map: Map<string, V>, ref: string): [string, V] | undefined => {
		for (const entry of map) if (sameRef(entry[0], ref)) return entry;
	};
	const forget = <V>(map: Map<string, V>, ref: string): string | undefined => {
		const found = lookup(map, ref);
		if (found) { map.delete(found[0]); changed(); }
		return found?.[0];
	};
	function clear(): void {
		marks.clear(); seen.clear(); freed.clear(); releasedAt.clear(); setBack.clear(); dropped.clear();
	}
	function load(saved: SavedClaims | undefined): void {
		clear();
		for (const [ref, mark] of entries<TimedClaim>(saved?.marks, isRecord)) marks.set(ref, { ...mark });
		for (const claim of Array.isArray(saved?.seen) ? saved.seen : []) if (typeof claim?.ref === "string" && typeof claim.at === "number") seen.set(claim.ref, { ...claim });
		for (const [ref, entry] of entries<Freed>(saved?.freed, isRecord)) freed.set(ref, { ...entry });
		for (const [ref, at] of entries<number>(saved?.released, value => typeof value === "number")) releasedAt.set(ref, at);
		for (const ref of strings(saved?.setBack)) setBack.add(ref);
		for (const id of strings(saved?.dropped)) dropped.add(id);
	}
	function release(ref: string): string | undefined {
		forget(seen, ref);
		if (setBack.delete(ref)) changed();
		return forget(marks, ref);
	}
	function saved(): SavedClaims | undefined {
		if (!marks.size && !seen.size && !freed.size && !releasedAt.size && !setBack.size && !dropped.size) return undefined;
		return structuredClone({
			...(marks.size ? { marks: [...marks] } : {}), ...(seen.size ? { seen: [...seen.values()] } : {}), ...(freed.size ? { freed: [...freed] } : {}),
			...(releasedAt.size ? { released: [...releasedAt] } : {}), ...(setBack.size ? { setBack: [...setBack] } : {}), ...(dropped.size ? { dropped: [...dropped] } : {}),
		});
	}
	return {
		find: ref => lookup(marks, ref),
		marks: () => [...marks],
		get size() { return marks.size; },
		set(ref, mark) {
			const had = marks.get(ref);
			if (!mark) { if (marks.delete(ref)) changed(); return; }
			marks.set(ref, mark);
			if (JSON.stringify(had) !== JSON.stringify(mark)) changed();
		},
		release,
		letGo(ref, at) {
			releasedAt.set(ref, at);
			const key = release(ref);
			if (key) freed.set(key, { own: true });
			changed();
			return key;
		},
		releasedSince: (ref, at) => (lookup(releasedAt, ref)?.[1] ?? -Infinity) >= at,
		saw(claim) {
			const found = lookup(seen, claim.ref);
			if (found && found[1].at > claim.at) return;
			if (found) seen.delete(found[0]);
			seen.set(claim.ref, claim);
			changed();
		},
		seenOf: ref => lookup(seen, ref)?.[1],
		forgetSeen(ref) { forget(seen, ref); },
		noteFreed(ref) {
			const had = freed.get(ref);
			if (had && !had.claimed) return;
			freed.set(ref, had?.own ? { own: true } : {});
			changed();
		},
		noteOwned(ref) { if (freed.get(ref)?.claimed === undefined && freed.delete(ref)) changed(); },
		claimedHere(ref) {
			const had = freed.get(ref);
			if (had && !had.claimed) { freed.set(ref, { ...had, claimed: true }); changed(); }
		},
		reclaimed: ref => freed.get(ref)?.claimed ? freed.get(ref) : undefined,
		unfree(ref) { if (freed.delete(ref)) changed(); },
		heldBack(ref, inProgress, lapsed) {
			if (!inProgress) { if (setBack.delete(ref)) changed(); return false; }
			if (lapsed && !setBack.has(ref)) { setBack.add(ref); changed(); }
			return setBack.has(ref);
		},
		started(ref) { if (setBack.delete(ref)) changed(); },
		drop(id) { const key = digest(id); if (!dropped.has(key)) { dropped.add(key); changed(); } },
		undrop(id) { if (dropped.delete(digest(id))) changed(); },
		wasDropped: id => dropped.has(digest(id)),
		rename(moved) {
			const renamed: [string, string][] = [];
			const rekey = <V>(map: Map<string, V>, value: (kept: V, ref: string) => V, note?: (from: string, to: string) => void) => {
				const all = [...map];
				map.clear();
				for (const [ref, kept] of all) {
					const to = moved(ref);
					map.set(to, value(kept, to));
					if (to !== ref) note?.(ref, to);
				}
			};
			rekey(marks, mark => mark, (from, to) => renamed.push([from, to]));
			rekey(seen, (claim, ref) => ({ ...claim, ref }));
			rekey(freed, entry => entry);
			rekey(releasedAt, at => at);
			const steps = [...setBack];
			setBack.clear();
			for (const ref of steps) setBack.add(moved(ref));
			return renamed;
		},
		saved,
		hand: session => ({ ...saved(), session: session ?? adopted }),
		restore(snapshot, session) {
			if (adopted === undefined || adopted !== session) load(snapshot);
			adopted = undefined;
		},
		adopt(handed) {
			load(handed);
			adopted = handed?.session;
		},
		clear,
	};
}
