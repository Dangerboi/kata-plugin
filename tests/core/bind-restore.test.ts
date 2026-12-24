import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { daemonUnavailable, federationOffline } from "../support/kata-errors";
import { MISSING_ID } from "../support/kata-fixture";
import { snapshotEntry } from "../../core/saved-state";
import { LIMITS } from "../../core/limits";
import { statusText } from "../../core/session-status";

// A lead's bind restores the saved snapshot and parent before it asks Kata anything; a bind that fails keeps the last good snapshot.
const { kata, show, fault, lead, deleteIssue, PROJECT, ticketRef, sessionParents, reportsOf, reopenings, resume } = delegatesFixture();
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
  const kept = snapshots(b.entries).length;
  refuseShow();
  await b.view().catch(() => {});
  // The live plan, not only the snapshot, holds the restored parent while Kata is down.
  expect((await b.view()).view?.parent).toBe(parent);
  await b.delegates.apply(b.started("scout", "Survey the layout"));
  expect(snapshots(b.entries).length).toBeGreaterThan(kept);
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
  let reads = 0;
  const branch = b.ctx.sessionManager.getBranch;
  b.ctx.sessionManager.getBranch = () => { reads++; return branch(); };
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
  // The saved snapshot is not read again: a full bind reads the branch for it.
  expect(reads).toBe(0);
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
  const result = await b.core.todo.apply(b.ctx, "view", { ref: `${PROJECT}#${MISSING_ID}` });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain("not found");
  // An answer from a working Kata is not an outage: the missing parent is not held as the plan's, so a later save cannot write it back.
  expect(result.view?.parent).toBeUndefined();
  expect((await b.view()).view?.parent).toBeUndefined();
});


test("a retry that fails with an answer other than an outage ends the pending step, and the next call binds with its own ref", async () => {
  const explicit = await ticketRef("Explicit epic"), other = await ticketRef("Other epic");
  const a = lead();
  const first = await a.core.todo.apply(a.ctx, "init", { ref: explicit, items: ["First"] });
  expect(first.failed, first.text).toBeFalsy();
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  await deleteIssue(explicit);
  fault.refuse = undefined;
  const result = await b.core.todo.apply(b.ctx, "init", { ref: other, items: ["Next"] });
  expect(result.failed, result.text).toBeFalsy();
  expect(result.view?.parent).toBe(other);
  expect((await b.view()).view?.parent).toBe(other);
});

test("an automatic parent deleted while the bind step is pending ends that step: neither the snapshot nor the next retry brings it back", async () => {
  const a = lead(); const parent = await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  expect(lastPlan(b.entries)).toMatchObject({ parent });
  await deleteIssue(parent);
  // The retry of the step is refused once more; the todo call's own read of the parent then finds it gone.
  let refused = 0;
  fault.refuse = args => args[0] === "show" && refused++ === 0 ? daemonUnavailable() : undefined;
  await b.core.todo.apply(b.ctx, "append", { items: ["Second"] }).catch(() => {});
  fault.refuse = undefined;
  // Saved before any retry runs: the deleted parent is not the snapshot's plan.
  expect(lastPlan(b.entries)?.parent).toBeUndefined();
  expect((await b.view()).view?.parent).toBeUndefined();
  expect(lastPlan(b.entries)?.parent).toBeUndefined();
});

// A lead whose automatic parent holds only an untracked report and was closed by a person.
async function closedLead() {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  // A person closes it before the session ends: a resume leaves it closed, unlike one the plugin closed.
  await kata(["close", old.qualified_id, "--wontfix", "--message", "Closed by hand in this test, so the parent counts as closed by a person.", "--json"]);
  await a.core.session.shutdown(a.ctx);
  return { a, old: old.qualified_id as string };
}
const openParents = async (id: string) => (await sessionParents("omp", id, true)).filter((i: any) => i.status === "open").map((i: any) => i.qualified_id);

test("a child start while the bind is pending runs the Kata step first: an automatic parent a person closed stays closed and the child gets a new one", async () => {
  const { a, old } = await closedLead();
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  fault.refuse = undefined;
  await b.core.tools.call(b.ctx, { startsChild: true });
  const open = await openParents(a.id);
  expect(open).toHaveLength(1);
  expect(open[0]).not.toBe(old);
  expect(await reopenings(old)).toBe(0);
});

test("a fork's shutdown while the bind is pending runs the Kata step first, so the automatic parent it shares is closed with it", async () => {
  const a = lead(); await a.view();
  await a.scout("sigma-scout", "core, docs, plugins, scripts and tests.");
  const [parent] = await sessionParents("omp", a.id, true);
  const b = lead({ entries: a.entries, id: a.id, fork: true });
  refuseShow();
  await b.view().catch(() => {});
  fault.refuse = undefined;
  await b.core.session.shutdown(b.ctx);
  expect((await show(parent.qualified_id)).issue.status).toBe("closed");
});

test("a save after the bind set a newer parent but could not read its tasks writes the restored plan, not the empty one", async () => {
  // The saved parent closed with its session; the session made a new one since, which the bind sets and then reads.
  const { a, old } = await closedLead();
  const next = await (await resume(a)).plan(["Next step"]);
  const b = lead({ entries: a.entries, id: a.id });
  const kept = snapshots(b.entries).length;
  let shows = 0, release!: () => void, held!: () => void;
  const reached = new Promise<void>(resolve => { held = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  fault.refuse = async args => { if (args[0] !== "show" || ++shows < 2) return undefined; held(); await gate; return daemonUnavailable(); };
  const binding = b.view().catch(() => {});
  await reached;
  const started = b.delegates.apply(b.started("scout", "Survey the layout"));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(snapshots(b.entries).length).toBeGreaterThan(kept);
  expect(lastPlan(b.entries).parent).toBe(old);
  expect(next).not.toBe(old);
  release();
  await Promise.all([binding, started]);
});

test("a report that settles when Kata answers again settles once, whichever call found Kata back first", async () => {
  const a = lead(); await a.view();
  await a.scout("tau-scout", "Nothing unusual in the layout.");
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  fault.refuse = undefined;
  let attempts = 0;
  fault.holding = async args => { if (args[0] === "comment") attempts++; };
  await b.delegates.apply(b.started("upsilon-scout", "Survey the layout"));
  await b.delegates.apply({ type: "reported", id: "upsilon-scout", text: "Plain make." });
  await b.delegates.apply({ type: "exited", id: "upsilon-scout", outcome: "completed" });
  expect(attempts).toBe(1);
});

// A bind that fails with an answer other than an outage leaves the lead unbound with its restored parent.
async function failedBind(explicit?: string) {
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { ...(explicit ? { ref: explicit } : {}), items: ["First"] });
  const b = lead({ entries: a.entries, id: a.id });
  fault.failing = args => args[0] === "show";
  await b.view().catch(() => {});
  fault.failing = undefined;
  return b;
}
const untracked = async (b: ReturnType<typeof lead>, name: string) => {
  await b.delegates.apply(b.started(name, "Survey the layout"));
  await b.delegates.apply({ type: "reported", id: name, text: `${name} report` });
  await b.delegates.apply({ type: "exited", id: name, outcome: "completed" });
};

test("a report that settles before the bind did posts on the session's open automatic parent", async () => {
  const b = await failedBind();
  const [parent] = await sessionParents("omp", b.id, true);
  await untracked(b, "chi-scout");
  expect((await reportsOf(parent.qualified_id)).map(c => c.body)).toContainEqual(expect.stringContaining("chi-scout report"));
});

test("a report that settles before the bind did waits for an explicit parent, and no automatic parent is made", async () => {
  const explicit = await ticketRef("Explicit epic");
  const b = await failedBind(explicit);
  await untracked(b, "psi-scout");
  expect(await reportsOf(explicit)).toEqual([]);
  expect(await sessionParents("omp", b.id, true)).toEqual([]);
});

test("a session whose bind never restored reports that it holds work, though its empty state holds none", async () => {
  const b = lead();
  b.ctx.sessionManager.getBranch = () => { throw new Error("branch unreadable"); };
  await b.view().catch(() => {});
  expect(await b.core.session.end(b.ctx)).toBe(true);
});

test("a hub outage on the plan parent holds it as the restored plan and leaves the scope as it is, as every other hub outage does", async () => {
  const a = lead(); const parent = await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id });
  fault.refuse = args => args[0] === "show" ? federationOffline() : undefined;
  await b.view().catch(() => {});
  expect((await b.core.session.view(b.ctx)).outage).toBeFalsy();
  expect(lastPlan(b.entries)).toMatchObject({ parent });
});

test("an explicit parent held while Kata is down keeps its parent and tasks in the live plan and the snapshot", async () => {
  const explicit = await ticketRef("Explicit epic");
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { ref: explicit, items: ["First"] });
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  expect((await b.view()).view?.parent).toBe(explicit);
  expect(lastPlan(b.entries)).toMatchObject({ parent: explicit });
});

test("a fork's parent from its source is held while Kata is down", async () => {
  const a = lead(); const parent = await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id, fork: true });
  refuseShow();
  await b.view().catch(() => {});
  expect((await b.view()).view?.parent).toBe(parent);
});

test("an automatic parent a person closed, held while Kata is down, is left closed when Kata answers", async () => {
  const { a, old } = await closedLead();
  const b = lead({ entries: a.entries, id: a.id });
  refuseShow();
  await b.view().catch(() => {});
  fault.refuse = undefined;
  const view = await b.view();
  expect(view.failed).toBeFalsy();
  expect(view.view?.parent).toBeUndefined();
  expect((await show(old)).issue.status).toBe("closed");
  expect(await reopenings(old)).toBe(0);
});

test("a parent set while the bind step is pending ends that step: the next call does not put the old parent back", async () => {
  const other = await ticketRef("Other epic"), parent = await ticketRef("First epic");
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { ref: parent, items: ["First"] });
  const b = lead({ entries: a.entries, id: a.id });
  const bare = parent.split("#").at(-1)!;
  fault.refuse = args => args[0] === "show" && args.some(arg => arg === parent || arg === bare) ? daemonUnavailable() : undefined;
  await b.view().catch(() => {});
  const result = await b.core.todo.apply(b.ctx, "init", { ref: other, replace: true, items: ["Next"] });
  expect(result.failed, result.text).toBeFalsy();
  expect(lastPlan(b.entries)).toMatchObject({ parent: other });
  fault.refuse = undefined;
  expect((await b.view()).view?.parent).toBe(other);
  expect((await b.view()).view?.parent).toBe(other);
  expect(lastPlan(b.entries)).toMatchObject({ parent: other });
});

// A session whose explicit parent is stored, and an open automatic parent of the same session left by an earlier run.
async function storedExplicitWithLeftover() {
  const explicit = await ticketRef("Explicit epic");
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { ref: explicit, items: ["First"] });
  const x = lead({ entries: [], id: a.id });
  await x.view();
  await x.scout("leftover-scout", "Looked around.");
  const [auto] = await sessionParents("omp", a.id, true);
  expect(auto).toBeDefined();
  return { a, explicit, auto: auto.qualified_id as string };
}

test("a report that settles when the bind could not read the saved parent waits: the stored explicit parent is unknown, so a leftover automatic parent is not posted on", async () => {
  const { a, auto } = await storedExplicitWithLeftover();
  const b = lead({ entries: a.entries, id: a.id });
  b.ctx.sessionManager.getBranch = () => { throw new Error("branch unreadable"); };
  await b.view().catch(() => {});
  await untracked(b, "omega-scout");
  expect((await reportsOf(auto)).map(c => c.body).join("\n")).not.toContain("omega-scout report");
});

test("a child start while the bind never restored makes no automatic parent", async () => {
  const b = lead();
  b.ctx.sessionManager.getBranch = () => { throw new Error("branch unreadable"); };
  await b.view().catch(() => {});
  await b.core.tools.call(b.ctx, { startsChild: true });
  expect(await sessionParents("omp", b.id, true)).toEqual([]);
});

test("a child start carrying another session's context leaves the entered session in place", async () => {
  const a = lead(); await a.view();
  const b = lead(); await b.view();
  const parent = (await b.core.tools.call(b.ctx, { startsChild: true })).parent;
  const lead2 = await b.core.tools.call(a.ctx, { startsChild: true });
  expect(lead2.parent).toBe(parent);
  expect((await b.view()).view?.parent).toBe(parent);
  expect(await openParents(a.id)).not.toContain(parent);
});

test("a core that never entered a resumed session restores the stored parent on its first child start and makes no new automatic parent", async () => {
  const a = lead(); const parent = await a.plan(["First", "Second"]);
  const before = await openParents(a.id);
  const b = lead({ entries: a.entries, id: a.id });
  const got = await b.core.tools.call(b.ctx, { startsChild: true });
  expect(got.parent).toBe(parent);
  expect(await openParents(a.id)).toEqual(before);
});

const heldDuringHubOutage = async () => {
  const a = lead(); await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id });
  let shows = 0, offline = true;
  fault.refuse = args => { if (args[0] !== "show" || !offline) return undefined; shows++; return federationOffline(); };
  await b.view().catch(() => {});
  return { b, shows: () => shows, restore: () => { offline = false; } };
};

// The shows one unforced todo call makes; the call's own reads are the same every time, so a retry of the held step shows as more.
const showsOf = async (b: ReturnType<typeof lead>, shows: () => number) => {
  const before = shows();
  await b.core.todo.apply(b.ctx, "start", { task: "First" }).catch(() => {});
  return shows() - before;
};

test("a held step that failed on a hub outage is not retried by later calls inside the backoff window", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const first = await showsOf(b, shows);
  expect(await showsOf(b, shows)).toBe(first);
  expect(await showsOf(b, shows)).toBe(first);
  fault.skew = 16_000;
  expect(await showsOf(b, shows)).toBeGreaterThan(first);
});

test("a held step is retried by an unforced call once the clock passes the backoff", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const before = shows();
  fault.skew = 16_000;
  await b.core.todo.apply(b.ctx, "start", { task: "First" }).catch(() => {});
  expect(shows()).toBeGreaterThan(before);
});

test("the backoff doubles with each failed retry", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const inside = await showsOf(b, shows);
  fault.skew = 16_000;
  expect(await showsOf(b, shows)).toBeGreaterThan(inside);
  fault.skew = 16_000 + 20_000;
  expect(await showsOf(b, shows)).toBe(inside);
  fault.skew = 16_000 + 31_000;
  expect(await showsOf(b, shows)).toBeGreaterThan(inside);
});

test("the backoff stops doubling at the five-minute cap", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const inside = await showsOf(b, shows);
  let skew = 0;
  for (const delay of [15_000, 30_000, 60_000, 120_000, 240_000]) {
    fault.skew = skew += delay;
    expect(await showsOf(b, shows)).toBeGreaterThan(inside);
  }
  fault.skew = skew += LIMITS.hubRetryMaxMs - 1_000;
  expect(await showsOf(b, shows)).toBe(inside);
  fault.skew = skew += 1_000;
  expect(await showsOf(b, shows)).toBeGreaterThan(inside);
});

test("a todo view retries the held step at once, inside the backoff window", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const before = shows();
  await b.view().catch(() => {});
  expect(shows()).toBeGreaterThan(before);
});

test("omp's native view retries the held step at once only when forced, and the host's own view leaves it", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const before = shows();
  await b.core.todo.view(b.ctx).catch(() => {});
  expect(shows()).toBe(before);
  await b.core.todo.view(b.ctx, { force: true }).catch(() => {});
  expect(shows()).toBeGreaterThan(before);
});

test("the status view shows the held step's hub outage while the scope stays as it is, and shows none once a retry succeeds", async () => {
  const { b, restore } = await heldDuringHubOutage();
  const down = await b.core.session.view(b.ctx);
  expect(down.hubOutage).toBeDefined();
  expect(down.outage).toBeFalsy();
  expect(statusText(down)).toContain("Kata's hub is unreachable, retrying");
  restore();
  const up = await b.core.session.view(b.ctx);
  expect(up.hubOutage).toBeUndefined();
  expect(statusText(up)).not.toContain("hub is unreachable");
});

test("a read the host makes for itself, not the model's view, leaves the held step inside the backoff window", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const before = shows();
  await b.core.todo.apply(b.ctx, "view", {}, { quiet: true }).catch(() => {});
  const internal = shows() - before;
  const mid = shows();
  await b.view().catch(() => {});
  expect(shows() - mid).toBeGreaterThan(internal);
});

test("a retry forced inside the backoff window that fails again keeps the wait it found", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const inside = await showsOf(b, shows);
  await b.view().catch(() => {});
  fault.skew = 16_000;
  expect(await showsOf(b, shows)).toBeGreaterThan(inside);
});

test("a shutdown inside the backoff window leaves the held step alone", async () => {
  const { b, shows } = await heldDuringHubOutage();
  const before = shows();
  await b.core.session.shutdown(b.ctx);
  const within = shows() - before;
  const mid = shows();
  fault.skew = 16_000;
  await b.core.session.shutdown(b.ctx);
  expect(shows() - mid).toBeGreaterThan(within);
});

test("a held step that ends because the plan took another parent no longer shows the hub outage", async () => {
  const other = await ticketRef("Other epic");
  const a = lead(); const parent = await a.plan(["First"]);
  const b = lead({ entries: a.entries, id: a.id });
  fault.refuse = args => args[0] === "show" && args.includes(parent) ? federationOffline() : undefined;
  await b.view().catch(() => {});
  expect((await b.core.session.view(b.ctx)).hubOutage).toBeDefined();
  fault.refuse = undefined;
  const result = await b.core.todo.apply(b.ctx, "init", { ref: other, replace: true, items: ["Next"] });
  expect(result.failed, result.text).toBeFalsy();
  fault.refuse = args => args[0] === "show" && args.includes(parent) ? federationOffline() : undefined;
  expect((await b.core.session.view(b.ctx)).hubOutage).toBeUndefined();
});

test("the status of another session does not show the held step's hub outage", async () => {
  const { b } = await heldDuringHubOutage();
  const other = lead();
  await other.view();
  expect((await b.core.session.view(other.ctx)).hubOutage).toBeUndefined();
});
