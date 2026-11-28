import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { holdKata } from "./kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// A lead resumed after a delegate's settle was cut short: saved records, restore points, forks and /tree.
const { kata, show, issue, labels, fault, lead, LEAD, refOf, resume, heldByAnotherDelegate, expectRolledBack, savedDelegates, requestsFor, withSnapshot, reportsOf } = delegatesFixture();

test("a lead resumed with a delegate's hand back unfinished finishes it: needs-review, needs-human, a request to the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the xi widget");
  await a.delegates.apply(a.started("xi", "Build the xi widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "xi" }, NO_JOB);
  fault.failing = args => args[0] === "label";
  await a.delegates.apply({ type: "exited", id: "xi", outcome: "completed" }, NO_JOB);
  fault.failing = undefined;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "xi", ranTool: true, exited: "completed", state: "assigned" }]);
  expect(labels(await show(ref))).not.toContain("needs-review");
  const b = await resume(a);
  // Resuming settles in the background on the lead's queue, so a todo view returns only after the settle is done.
  await b.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "work.attention": "needs-human", "omp.status": "completed" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(await requestsFor(ref)).toBeGreaterThan(0);
  // Handed back, the record stays saved as ended, for a follow-up that resumes the issue; nothing of it is owed.
  expect(savedDelegates(b.entries)).toMatchObject([{ id: "xi", state: "handed-back" }]);
  expect(b.core.session.owes()).toBe(false);
});

test("a lead resumed before a delegate's report was posted posts it from the saved record", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the rho gadget");
  await a.delegates.apply(a.started("rho-gadget", "Build the rho gadget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "rho-gadget" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "rho-gadget", text: "Built the rho gadget; its tests still fail." }, NO_JOB);
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "rho-gadget", outcome: "completed" }, NO_JOB);
  fault.failing = undefined;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "rho-gadget", report: "Built the rho gadget; its tests still fail." }]);
  const b = await resume(a);
  await b.view();
  expect((await reportsOf(ref)).map(c => c.body)).toEqual(["Report from subagent rho-gadget (it left no comment of its own):\n\nBuilt the rho gadget; its tests still fail."]);
});

test("a lead resumed with a delegate that ran no tool rolls its assignment back", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omicron widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("omicron", "Build the omicron widget"), NO_JOB);
  fault.failing = args => args[0] === "meta" && args[1] === "unset" && args[3] === "omp.status";
  await a.delegates.apply({ type: "exited", id: "omicron", outcome: "ended" }, NO_JOB);
  fault.failing = undefined;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "omicron", exited: "ended" }]);
  expect(savedDelegates(a.entries)[0].ranTool).toBeFalsy();
  const b = await resume(a);
  await b.view();
  const view = await show(ref);
  expectRolledBack(view, before);
});

test("a saved delegate with no exit is settled as aborted when the lead is resumed", async () => {
  const a = lead(); const parent = await a.plan(["Build the pi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the pi widget");
  await a.delegates.apply(a.started("pi-w", "Build the pi widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "pi-w" }, NO_JOB);
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "pi-w", ranTool: true }]);
  expect(savedDelegates(a.entries)[0].exited).toBeUndefined();
  const b = await resume(a);
  await b.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata["omp.status"]).toBe("aborted");
  expect(JSON.stringify(view)).toContain("aborted without closing its Kata issue");
});

test("a fork does not settle the source's delegates", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget", "Lead step"]);
  const ref = await refOf(parent, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "rho" }, NO_JOB);
  const f = await resume(a, { fork: true });
  // A fork that wrongly settled would queue it in the background; the view returns only after that queue.
  await f.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-rho", "omp.subagent_id": "rho", "omp.status": "running" });
  expect(savedDelegates(f.entries.slice(a.entries.length))).toBeUndefined();
});

test("a /tree back to an older snapshot does not settle an already settled delegate again", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await refOf(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"), NO_JOB);
  const older = a.entries.length;
  const b = await resume(a);
  await b.view();
  expect(labels(await show(ref))).not.toContain("needs-review");
  // A later holder takes the task; a second rollback or hand back would clear its keys or re-flag it.
  await kata(["assign", ref, "later-actor", "--json"]);
  await heldByAnotherDelegate(ref, "later");
  b.entries.splice(older);
  expect(savedDelegates(b.entries)).toMatchObject([{ id: "tau", state: "assigned" }]);
  // Empty memory again, as if the record had never been held: only the `newSession` check keeps /tree from restoring it.
  b.store.drop("tau");
  await b.core.session.tree(b.ctx);
  await b.view();
  expect(b.store.get("tau")).toBeUndefined();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-later", "omp.subagent_id": "later", "omp.status": "running" });
});

test("a lead resumed with a delegate whose assignment was cut off after its first writes rolls the issue back", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await refOf(parent, "Build the upsilon widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget"), NO_JOB);
  // The saved record never reached `assigned`: it has its restore point and binding but no ref.
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; });
  expect(savedDelegates(cut)).toMatchObject([{ id: "upsilon", state: "started" }]);
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expectRolledBack(view, before);
});

test("a new process resuming from an older snapshot leaves an issue a later holder took untouched", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the phi widget");
  await a.delegates.apply(a.started("phi", "Build the phi widget"), NO_JOB);
  const older = a.entries.length;
  await a.delegates.apply({ type: "exited", id: "phi", outcome: "ended" }, NO_JOB);
  await kata(["assign", ref, "later-actor", "--json"]);
  await heldByAnotherDelegate(ref, "later", [["omp.session_id", "later-session"]]);
  const notified = await requestsFor(ref);
  // The older snapshot still lists phi as assigned: a settle that finished elsewhere never updated it.
  const c = lead({ entries: a.entries.slice(0, older), id: a.id });
  expect(savedDelegates(c.entries)).toMatchObject([{ id: "phi", state: "assigned" }]);
  await c.core.session.start(c.ctx);
  await c.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(await requestsFor(ref)).toBe(notified);
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-later", "omp.subagent_id": "later", "omp.status": "running", "omp.session_id": "later-session" });
});

test("a started delegate saved before its restore point existed leaves the issue alone on resume", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the psi widget");
  await a.delegates.apply(a.started("psi", "Build the psi widget"), NO_JOB);
  // A sibling's save during the first show: the record has its binding but nothing was written or captured yet.
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; delete record.restore; });
  expect(savedDelegates(cut)).toMatchObject([{ id: "psi", state: "started", binding: {} }]);
  // The live assignment ends rolled back, so Kata shows the issue as that unwritten record left it.
  await a.delegates.apply({ type: "exited", id: "psi", outcome: "ended" }, NO_JOB);
  const before = await show(ref);
  expect(before.issue.metadata["omp.subagent_id"]).toBeUndefined();
  const notified = await requestsFor(ref);
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(await requestsFor(ref)).toBe(notified);
  expect(view.issue.metadata).toEqual(before.issue.metadata);
  expect(view.issue.owner).toBe(before.issue.owner);
});

test("a started delegate saved with its restore point leaves an issue another actor claimed since untouched on resume", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sigma widget");
  // The lead claimed its plan tasks; release this one so the delegate's capture finds it unowned (restore.claimed).
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply(a.started("sigma", "Build the sigma widget"), NO_JOB);
  // The saved record is cut off before its ref: it has its restore point (issue unowned at capture) and its binding.
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; });
  expect(savedDelegates(cut)).toMatchObject([{ id: "sigma", state: "started", restore: { claimed: true } }]);
  // The live assignment ends rolled back, then someone else claims the issue under another teammate.
  await a.delegates.apply({ type: "exited", id: "sigma", outcome: "ended" }, NO_JOB);
  await kata(["assign", ref, "later-actor", "--json"]);
  await kata(["meta", "set", ref, "teammate", "mate-later", "--json"]);
  const before = await show(ref);
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata).toEqual(before.issue.metadata);
  expect(labels(view)).not.toContain("needs-review");
});

test("an assignment saves its restore point before its first write", async () => {
  const a = lead(); await a.plan(["Build the omega widget", "Lead step"]);
  const held = holdKata(args => args[0] === "meta" && args[1] === "set" && args[3] === "teammate");
  fault.holding = held.before;
  const start = a.delegates.apply(a.started("omega", "Build the omega widget"), NO_JOB);
  await held.entered;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "omega", state: "started", restore: { meta: {} } }]);
  held.release();
  await start;
});
