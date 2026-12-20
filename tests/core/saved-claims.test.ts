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

const pinned = { who: "hook" as const, hinted: false, hintedRef: false, inPlan: false, namesParent: false, configured: false, planned: true, told: false };

test("a hinted record is kept, with a planned ticket's recovery for a planned or configured-parent claim; one that is no hinted ref finishes", () => {
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true })).toEqual({ how: "keep" });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, inPlan: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, configured: true, namesParent: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: true, configured: true })).toEqual({ how: "finish" });
  expect(savedClaimNext({ ...pinned, hinted: true, hintedRef: false })).toEqual({ how: "finish" });
});

test("a saved claim is kept and told only in a plan that has planned, as fixed under a configured parent; a planned ticket's is recovered and not told", () => {
  expect(savedClaimNext(pinned)).toEqual({ how: "keep", tell: "kept" });
  expect(savedClaimNext({ ...pinned, planned: false })).toEqual({ how: "finish", adopt: true });
  expect(savedClaimNext({ ...pinned, told: true })).toEqual({ how: "finish" });
  expect(savedClaimNext({ ...pinned, configured: true, planned: false })).toEqual({ how: "finish", tell: "fixed" });
  expect(savedClaimNext({ ...pinned, inPlan: true })).toEqual({ how: "keep", plan: true });
  expect(savedClaimNext({ ...pinned, configured: true, namesParent: true })).toEqual({ how: "keep", plan: true });
});

// The decision for every combination of what `savedClaimNext` reads, stated as rules in order. No rule is a catch-all: a combination no rule names fails the test, and an
// implementation that drops a rule decides some combination differently from the one stated here.
type Inputs = Parameters<typeof savedClaimNext>[0];
const RULES: { name: string; when: (c: Inputs) => boolean; next: ReturnType<typeof savedClaimNext> }[] = [
  { name: "a hinted record of a ref that was never hinted finishes", when: c => c.hinted && !c.hintedRef, next: { how: "finish" } },
  { name: "a hinted ticket in the plan is recovered", when: c => c.hinted && c.inPlan, next: { how: "keep", plan: true } },
  { name: "a hinted configured parent is recovered, by step and hook", when: c => c.hinted && c.hintedRef && !c.inPlan && c.namesParent && c.configured, next: { how: "keep", plan: true } },
  { name: "a hinted claim of the plan parent is adopted by the step, as any claim of it", when: c => c.hinted && c.hintedRef && !c.inPlan && c.namesParent && !c.configured && c.who === "step", next: { how: "finish", adopt: true } },
  { name: "a hinted claim of the plan parent is kept with attention by a hook, as any claim of it", when: c => c.hinted && c.hintedRef && !c.inPlan && c.namesParent && !c.configured && c.who === "hook", next: { how: "keep" } },
  { name: "a hinted ticket under a configured parent is left alone", when: c => c.hinted && c.hintedRef && !c.inPlan && !c.namesParent && c.configured, next: { how: "finish" } },
  { name: "a hinted ticket outside the plan is kept", when: c => c.hinted && c.hintedRef && !c.inPlan && !c.namesParent && !c.configured, next: { how: "keep" } },
  { name: "a told ticket's claim, not hinted, finishes", when: c => !c.hinted && c.hintedRef, next: { how: "finish" } },
  { name: "a planned ticket is recovered", when: c => !c.hinted && !c.hintedRef && c.inPlan, next: { how: "keep", plan: true } },
  { name: "the configured parent is recovered and told nothing", when: c => !c.hinted && !c.hintedRef && !c.inPlan && c.namesParent && c.configured, next: { how: "keep", plan: true } },
  { name: "the plan's own parent is left to the claim's step to adopt", when: c => !c.hinted && !c.hintedRef && !c.inPlan && c.namesParent && !c.configured && c.who === "step", next: { how: "finish", adopt: true } },
  { name: "the plan's own parent is kept with attention by a hook, and told nothing", when: c => !c.hinted && !c.hintedRef && !c.inPlan && c.namesParent && !c.configured && c.who === "hook", next: { how: "keep" } },
  { name: "a claim told already finishes", when: c => !c.hinted && !c.hintedRef && !c.inPlan && !c.namesParent && c.told, next: { how: "finish" } },
  { name: "a claim under a configured parent is told as fixed", when: c => !c.hinted && !c.hintedRef && !c.inPlan && !c.namesParent && !c.told && c.configured, next: { how: "finish", tell: "fixed" } },
  { name: "a claim in a plan that has planned is kept and told", when: c => !c.hinted && !c.hintedRef && !c.inPlan && !c.namesParent && !c.told && !c.configured && c.planned, next: { how: "keep", tell: "kept" } },
  { name: "a claim before the plan has planned is left to the claim's step", when: c => !c.hinted && !c.hintedRef && !c.inPlan && !c.namesParent && !c.told && !c.configured && !c.planned, next: { how: "finish", adopt: true } },
];

test("every combination of the inputs has a stated decision", () => {
  const keys = ["hinted", "hintedRef", "inPlan", "namesParent", "configured", "planned", "told"] as const;
  for (let bits = 0; bits < 2 << keys.length; bits++) {
    const flags = Object.fromEntries(keys.map((key, n) => [key, !!(bits & 1 << n)]));
    const c = { ...flags, who: bits & 1 << keys.length ? "hook" : "step" } as unknown as Inputs;
    // The rules are disjoint except where an earlier row is meant to win; the first that names the combination decides it.
    const rule = RULES.find(r => r.when(c));
    expect(rule, JSON.stringify(c)).toBeDefined();
    expect(savedClaimNext(c), `${rule!.name}: ${JSON.stringify(c)}`).toEqual(rule!.next);
  }
});
