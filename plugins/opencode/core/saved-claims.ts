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
	// Who asks: the claim's own step, which adopts a claim nothing keeps, or a later hook, which keeps what the step would have.
	who: "step" | "hook";
}

// `finish` drops the record (`tell`: what the lead is then told); `keep` runs the keep step first, and a keep that failed is a retry. `plan`: the claim is a planned ticket's
// (or the configured parent's), so the step brings its expiry back and recovers it, as the claim's own step does, instead of starting attention.
// `adopt`: nothing keeps the claim for the step, which adopts its issue as the plan's parent (a claim before the plan has planned, or the plan's own parent re-claimed); a hook has nothing to do.
export type SavedNext = { how: "finish"; tell?: "fixed"; adopt?: true } | { how: "keep"; tell?: "kept"; plan?: true };

export function savedClaimNext(c: PinnedClaim): SavedNext {
	// The plan's own parent: the configured one, like a planned ticket, brings its expiry back and recovers a lapsed claim. Another is adopted by the claim's step; a later hook does a plain
	// keep instead (owner checked, expiry dropped, attention started, a swept claim recovered), which does not make an automatic parent explicit as adoption does. Nothing is told of it.
	const parent = (): SavedNext => c.configured ? { how: "keep", plan: true } : c.who === "step" ? { how: "finish", adopt: true } : { how: "keep" };
	if (c.hinted) {
		if (!c.hintedRef) return { how: "finish" };
		if (c.inPlan) return { how: "keep", plan: true };
		if (c.namesParent) return parent();
		return c.configured ? { how: "finish" } : { how: "keep" };
	}
	if (c.hintedRef) return { how: "finish" };
	if (c.inPlan) return { how: "keep", plan: true };
	if (c.namesParent) return parent();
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
