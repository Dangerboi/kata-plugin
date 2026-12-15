import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import { snapshotEntry } from "../../core/saved-state";

// A lead's bind restores the saved snapshot and parent before it asks Kata anything; a bind that fails keeps the last good snapshot.
const { show, fault, lead, deleteIssue, PROJECT } = delegatesFixture();
const snapshots = (entries: any[]) => entries.filter(e => e.customType === snapshotEntry("omp"));
const lastPlan = (entries: any[]) => snapshots(entries).at(-1).data.plan;
const refuseShow = () => { fault.refuse = args => args[0] === "show" ? daemonUnavailable() : undefined; };

test("a bind that fails before it restored the snapshot writes none, so the next bind finds the last good one", async () => {
  const a = lead(); const parent = await a.plan(["First", "Second"]);
  const b = lead({ entries: a.entries, id: a.id });
  const kept = snapshots(b.entries).length;
  b.ctx.sessionManager.getBranch = () => { throw new Error("branch unreadable"); };
  await b.view().catch(() => {});
  await b.view().catch(() => {});
  expect(snapshots(b.entries)).toHaveLength(kept);
  expect(lastPlan(b.entries)).toMatchObject({ parent });
  expect(lastPlan(b.entries).tasks.map((t: any) => t.content)).toEqual(["First", "Second"]);
});

test("a Kata that cannot be reached for the plan parent counts as down: the lead keeps the restored parent and tasks, and a save keeps them", async () => {
  const a = lead(); const parent = await a.plan(["First", "Second"]);
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  await b.view().catch(() => {});
  expect(lastPlan(b.entries)).toMatchObject({ parent });
  expect(lastPlan(b.entries).tasks.map((t: any) => t.content)).toEqual(["First", "Second"]);
});

test("a save while the bind waits for Kata writes the restored snapshot, not an empty one", async () => {
  const a = lead(); const parent = await a.plan(["First", "Second"]);
  const b = lead({ entries: a.entries, id: a.id });
  let release!: () => void, held!: () => void;
  const reached = new Promise<void>(resolve => { held = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "show") { held(); await gate; } };
  const binding = b.view();
  await reached;
  const started = b.delegates.apply(b.started("scout", "Survey the layout"));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(lastPlan(b.entries)).toMatchObject({ parent });
  expect(lastPlan(b.entries).tasks).toHaveLength(2);
  release();
  await Promise.all([binding, started]);
});

test("when Kata answers again the step that failed runs once, without a new bind, and a save meanwhile keeps the restored plan", async () => {
  const a = lead(); const parent = await a.plan(["First", "Second"]);
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  const shows: string[][] = [];
  let release!: () => void, held!: () => void;
  const reached = new Promise<void>(resolve => { held = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  fault.refuse = undefined;
  fault.holding = async args => { if (args[0] === "show") { shows.push(args); held(); await gate; } };
  const retrying = b.view();
  await reached;
  const started = b.delegates.apply(b.started("scout", "Survey the layout"));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(lastPlan(b.entries)).toMatchObject({ parent });
  expect(lastPlan(b.entries).tasks).toHaveLength(2);
  release();
  const [view] = await Promise.all([retrying, started]);
  expect(view.failed).toBeFalsy();
  expect(view.text).toContain("First");
  // The pin and its read of the parent, once each: the retry does not start the bind again.
  expect(shows).toHaveLength(2);
  expect((await b.view()).failed).toBeFalsy();
  expect((await show(parent)).children).toHaveLength(2);
});

test("a stored automatic parent Kata reports as not found is forgotten, and the lead binds without it", async () => {
  const a = lead(); const parent = await a.plan(["First"]);
  await deleteIssue(parent);
  const b = lead({ entries: a.entries, id: a.id });
  const view = await b.view();
  expect(view.failed).toBeFalsy();
  expect(view.text).not.toContain("First");
  expect(lastPlan(b.entries)?.parent).toBeUndefined();
});

test("an explicit parent Kata reports as not found fails the call and is not held as an outage", async () => {
  const a = lead(); await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id });
  const result = await b.core.todo.apply(b.ctx, "view", { ref: `${PROJECT}#zzzz` });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain("not found");
  // An answer from a working Kata is not an outage: the missing parent is not held as the plan's, so a later save cannot write it back.
  expect(result.view?.parent).toBeUndefined();
  expect((await b.view()).view?.parent).toBeUndefined();
});
