import { expect, test } from "bun:test";
import { createAppliedLists, listDigest } from "../../core/applied-lists";

// What a lead's omp todo result waits on: per session, the newest list a mirror pass applied and the outcome of each list a pass covered.
// Timers the test runs by hand: `expire()` is the time running out for every wait still armed; none is ever left to the clock.
function make() {
  const armed = new Map<object, { ms: number; fire: () => void }>();
  const lists = createAppliedLists({
    setTimer: (fire, ms) => { const handle = {}; armed.set(handle, { ms, fire }); return handle; },
    clearTimer: handle => { armed.delete(handle as object); },
  });
  return Object.assign(lists, { armed, expire() { for (const timer of [...armed.values()]) timer.fire(); } });
}
const A = "a", B = "b", C = "c";

test("an unchanged list is covered at once by the newest applied list, and a failed pass answers false", async () => {
  const lists = make();
  expect(lists.outcome("s", A, lists.mark())).toBeUndefined();
  lists.applied("s", A, true, lists.arrive());
  const waiting = lists.wait("s", A, lists.mark(), 5_000);
  expect(waiting.ran).toBe(false);
  expect(await waiting.done).toBe(true);
  lists.applied("s", B, false, lists.arrive());
  expect(await lists.wait("s", B, lists.mark(), 5_000).done).toBe(false);
});

test("a result waits for its own list's pass and wakes when it ends", async () => {
  const lists = make();
  const since = lists.mark();
  const waiting = lists.wait("s", A, since, 5_000);
  expect(waiting.ran).toBe(true);
  expect(lists.armed.size).toBe(1);
  lists.applied("s", A, true, lists.arrive());
  expect(await waiting.done).toBe(true);
  expect(lists.armed.size).toBe(0);
});

test("a list a newer one replaced in omp's queue is covered by the pass that arrived after the result began, and by a pass that covered it as skipped", async () => {
  const lists = make();
  lists.applied("s", A, true, lists.arrive());
  // The result for B began; omp's queue collapsed B into C, so only C's pass ever reaches the core.
  const since = lists.mark();
  const waiting = lists.wait("s", B, since, 5_000);
  lists.applied("s", C, true, lists.arrive());
  expect(await waiting.done).toBe(true);
  // A pass that ran for an older list that arrived before the result began does not cover it.
  const older = make();
  const arrived = older.arrive();
  const late = older.wait("s", B, older.mark(), 60);
  older.applied("s", A, true, arrived);
  older.expire();
  expect(await late.done).toBeUndefined();
  // A pass skipped for a newer list is answered by the newer pass.
  const skipped = make();
  skipped.skipped("s", B);
  skipped.applied("s", C, false, skipped.arrive());
  expect(skipped.outcome("s", B, skipped.mark())).toBe(false);
});

test("a result that took its outcome leaves nothing for a later call that returns to the same list", async () => {
  const lists = make();
  lists.applied("s", A, true, lists.arrive());
  lists.applied("s", B, true, lists.arrive());
  lists.take("s", A);
  // The model calls back to A: its replace has not arrived, B is the newest applied.
  const again = lists.wait("s", A, lists.mark(), 60);
  expect(again.ran).toBe(true);
  lists.expire();
  expect(await again.done).toBeUndefined();
});

test("a wait with no time left only looks, and a session the core forgot starts clean", async () => {
  const lists = make();
  const none = lists.wait("s", A, lists.mark(), 0);
  expect(none.ran).toBe(false);
  expect(await none.done).toBeUndefined();
  lists.applied("s", A, true, lists.arrive());
  lists.forget("s");
  expect(lists.outcome("s", A, lists.mark())).toBeUndefined();
});

test("a list's digest ignores everything but phase names and each task's text and status", () => {
  const one = listDigest([{ name: "P", tasks: [{ content: "x", status: "pending" }] }]);
  expect(listDigest([{ name: "P", tasks: [{ content: "x", status: "pending", notes: "n" } as any] }])).toBe(one);
  expect(listDigest([{ name: "P", tasks: [{ content: "x", status: "completed" }] }])).not.toBe(one);
});

test("a fresh wait reads no pass that arrived before it, even one for the same list, so a retry that runs out of time does not read back its old failure", async () => {
  const lists = make();
  lists.applied("s", A, false, lists.arrive());
  lists.take("s", A);
  const retried = lists.mark();
  const waiting = lists.wait("s", A, retried, 60, true);
  expect(waiting.ran).toBe(true);
  lists.expire();
  expect(await waiting.done).toBeUndefined();
  const landing = lists.wait("s", A, retried, 5_000, true);
  lists.applied("s", A, true, lists.arrive());
  expect(await landing.done).toBe(true);
});
