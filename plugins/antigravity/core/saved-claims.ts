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
	// The pinned ref is a plan item.
	inPlan: boolean;
	// The pinned ref names the plan parent.
	namesParent: boolean;
	// Kata's parent is configured: a claim is then told as fixed instead of kept.
	configured: boolean;
	// The plan has had a task or ticket item; without one a claim is adopted as the parent, not kept.
	planned: boolean;
	// The claim was told or noticed already.
	told: boolean;
}

// `finish` drops the record (`tell`: what the lead is then told); `keep` runs the keep step first, and a keep that failed is a retry. `plan`: the claim is a planned ticket's
// (or the configured parent's), so the step brings its expiry back and recovers it, as the claim's own step does, instead of starting attention.
// `adopt`: nothing keeps the claim, so the claim's own step adopts its issue as the plan's parent (a claim before the plan has planned); a hook has nothing to do.
export type SavedNext = { how: "finish"; tell?: "fixed"; adopt?: true } | { how: "keep"; tell?: "kept"; plan?: true };

export function savedClaimNext(c: PinnedClaim): SavedNext {
	if (c.hinted) {
		if (!c.hintedRef) return { how: "finish" };
		if (c.inPlan || c.configured) return c.inPlan || c.namesParent ? { how: "keep", plan: true } : { how: "finish" };
		return { how: "keep" };
	}
	if (c.hintedRef) return { how: "finish" };
	// The plan's own parent, like a planned ticket, brings its expiry back and recovers a lapsed claim; nothing is told of it.
	if (c.inPlan || c.namesParent) return { how: "keep", plan: true };
	if (c.told) return { how: "finish" };
	if (c.configured) return { how: "finish", tell: "fixed" };
	return c.planned ? { how: "keep", tell: "kept" } : { how: "finish", adopt: true };
}

// Drops the record `entry`, or counts a try against it (a record at its last try is dropped). A record the claim's step or another hook deleted or replaced meanwhile
// is not `entry` any more and is left as it is. True when the map changed, for the caller to save.
export function settleSaved(records: Map<string, SavedClaim>, key: string, entry: SavedClaim, how: "finish" | "retry"): boolean {
	if (records.get(key) !== entry) return false;
	const tries = (entry.tries ?? 0) + 1;
	if (how === "finish" || tries >= LIMITS.savedClaimTries) records.delete(key); else records.set(key, { ...entry, tries });
	return true;
}
