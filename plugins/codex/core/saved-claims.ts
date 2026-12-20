// Generated from core/saved-claims.ts; edit there.
// A saved claim (`Memory.unqualified`) is a bare claim whose pin may outlast its hook: the claim's own step and a later hook both finish it. What a pinned ref needs
// next is decided here once, and a verdict is applied to the record only as it is now.
import { LIMITS } from "./limits";
import type { SavedClaim } from "./engine-state";

// What the saved claim's pinned ref is, as the plan and the session know it.
export interface PinnedClaim {
	// The record is of a ticket the lead was told to claim (a claim of its own, never adopted or told).
	hinted: boolean;
	// The pinned ref is one the lead was told to claim.
	hintedRef: boolean;
	// The pinned ref is a plan item, or any ref is the configured parent's (the claim's step recovers its expiry; nothing is kept).
	plans: boolean;
	// The plan has had a task or ticket item; without one a claim is adopted as the parent, not kept.
	planned: boolean;
	// The pinned ref names the plan parent, or its claim was told or noticed already.
	settled: boolean;
	// Kata's parent is configured: a claim is then told as fixed instead of kept.
	configured: boolean;
}

// `finish` drops the record (`tell`: what the lead is then told); `keep` runs the keep step first, and a keep that failed is a retry.
export type SavedNext = { how: "finish"; tell?: "fixed" } | { how: "keep"; tell?: "kept" };

export function savedClaimNext(c: PinnedClaim): SavedNext {
	if (c.hinted) return !c.hintedRef || c.plans ? { how: "finish" } : { how: "keep" };
	if (c.hintedRef) return { how: "finish" };
	if (!c.configured && !c.planned) return { how: "finish" };
	if (c.settled) return { how: "finish" };
	return c.configured ? { how: "finish", tell: "fixed" } : { how: "keep", tell: "kept" };
}

// Drops the record `entry`, or counts a try against it (a record at its last try is dropped). A record the claim's step or another hook deleted or replaced meanwhile
// is not `entry` any more and is left as it is. True when the map changed, for the caller to save.
export function settleSaved(records: Map<string, SavedClaim>, key: string, entry: SavedClaim, how: "finish" | "retry"): boolean {
	if (records.get(key) !== entry) return false;
	const tries = (entry.tries ?? 0) + 1;
	if (how === "finish" || tries >= LIMITS.savedClaimTries) records.delete(key); else records.set(key, { ...entry, tries });
	return true;
}
