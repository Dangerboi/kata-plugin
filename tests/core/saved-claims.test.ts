import { expect, test } from "bun:test";
import type { SavedClaim } from "../../core/engine-state";
import { LIMITS } from "../../core/limits";
import { savedClaimNext, settleSaved } from "../../core/saved-claims";

const entry = (extra: Partial<SavedClaim> = {}): SavedClaim => ({ ref: "7", workspace: "/w", hinted: true, ...extra });

test("a try or a finish against a record that was deleted meanwhile does not bring it back", () => {
  const records = new Map<string, SavedClaim>();
  const stale = entry();
  records.set("k", stale);
  records.delete("k");
  expect(settleSaved(records, "k", stale, "retry")).toBe(false);
  expect(records.size).toBe(0);
});

test("a try against a record that was replaced meanwhile leaves the replacement as it is", () => {
  const records = new Map<string, SavedClaim>();
  const stale = entry(), current = entry({ tries: 1 });
  records.set("k", current);
  expect(settleSaved(records, "k", stale, "retry")).toBe(false);
  expect(records.get("k")).toBe(current);
});

test("tries count against the current record and the last one drops it", () => {
  const records = new Map<string, SavedClaim>();
  let current = entry();
  records.set("k", current);
  for (let n = 1; n < LIMITS.savedClaimTries; n++) {
    expect(settleSaved(records, "k", current, "retry")).toBe(true);
    current = records.get("k")!;
    expect(current.tries).toBe(n);
  }
  expect(settleSaved(records, "k", current, "retry")).toBe(true);
  expect(records.has("k")).toBe(false);
});

const pinned = { hinted: false, hintedRef: false, inPlan: false, namesParent: false, configured: false, planned: true, told: false };

test("a hinted record is kept, with a planned ticket's recovery for a planned or configured-parent claim; one that is no hinted ref finishes", () => {
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true })).toEqual({ how: "keep" });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, inPlan: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, configured: true, namesParent: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, configured: true })).toEqual({ how: "finish" });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: false })).toEqual({ how: "finish" });
});

test("a saved claim is kept and told only in a plan that has planned, as fixed under a configured parent; a planned ticket's is recovered and not told", () => {
  expect(savedClaimNext(pinned)).toEqual({ how: "keep", tell: "kept" });
  expect(savedClaimNext({ ...pinned, planned: false })).toEqual({ how: "finish" });
  expect(savedClaimNext({ ...pinned, told: true })).toEqual({ how: "finish" });
  expect(savedClaimNext({ ...pinned, configured: true, planned: false })).toEqual({ how: "finish", tell: "fixed" });
  expect(savedClaimNext({ ...pinned, inPlan: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, configured: true, namesParent: true })).toEqual({ how: "keep", plan: true });
});
