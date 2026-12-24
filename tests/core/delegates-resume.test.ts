import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DelegateEvent } from "../../core/delegates";
import { finishedEntry, snapshotEntry } from "../../core/saved-state";
import { EVIDENCE, holdKata, MESSAGE, planParent } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys, sessionParentKeys } from "../../core/model";
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");

// A lead resumed after a delegate's settle was cut short: saved records, restore points, forks and /tree.
const { PROJECT, cwd, issue, kata, show, reopenings, sessionParents, deleteIssue, labels, fault, lead, LEAD, childRef, ticketRef, resume, heldByAnotherDelegate, expectRolledBack, savedDelegates, latestSnapshot, requestsFor, withSnapshot, reportsOf } = delegatesFixture();

// The entries a lead that died while Kata was still answering its delegate's start at `call` would have left: copied at the moment that call is held, the start then let go on.
async function diedAt(a: ReturnType<typeof lead>, event: DelegateEvent, call: (args: string[]) => boolean) {
  const held = holdKata(call);
  fault.holding = held.before;
  const starting = a.delegates.apply(event);
  await held.entered;
  const entries = structuredClone(a.entries);
  held.release();
  await starting;
  fault.holding = undefined;
  return entries;
}

test("a lead resumed with a delegate's hand back unfinished finishes it: needs-review, needs-human, a request to the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the xi widget");
  await a.delegates.apply(a.started("xi", "Build the xi widget"));
  await a.delegates.apply({ type: "ranTool", id: "xi" });
  fault.failing = args => args[0] === "label";
  await a.delegates.apply({ type: "exited", id: "xi", outcome: "completed" });
  fault.failing = undefined;
  expect(labels(await show(ref))).not.toContain("needs-review");
  const b = await resume(a);
  // Resuming settles in the background on the lead's queue, so a todo view returns only after the settle is done.
  await b.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "work.attention": "needs-human", [DELEGATE.status]: "completed" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(await requestsFor(ref)).toBeGreaterThan(0);
  // Handed back, the delegate stays known as ended, for a follow-up that resumes the issue; nothing of it is owed.
  expect(b.delegates.agent("xi")?.ended).toBe(true);
  expect(b.core.session.owes()).toBe(false);
});

test("a lead resumed before a delegate's report was posted posts it from the saved record", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the rho gadget");
  await a.delegates.apply(a.started("rho-gadget", "Build the rho gadget"));
  await a.delegates.apply({ type: "ranTool", id: "rho-gadget" });
  await a.delegates.apply({ type: "reported", id: "rho-gadget", text: "Built the rho gadget; its tests still fail." });
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "rho-gadget", outcome: "completed" });
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  expect((await reportsOf(ref)).map(c => c.body)).toEqual(["Report from subagent rho-gadget (it left no comment of its own):\n\nBuilt the rho gadget; its tests still fail."]);
});

test("a lead resumed with a delegate that ran no tool rolls its assignment back", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omicron widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("omicron", "Build the omicron widget"));
  let refused = 0;
  fault.failing = args => { const hit = args[0] === "meta" && args[1] === "unset" && args[3] === DELEGATE.status; if (hit) refused++; return hit; };
  await a.delegates.apply({ type: "exited", id: "omicron", outcome: "ended" });
  fault.failing = undefined;
  expect(refused).toBeGreaterThan(0);
  const b = await resume(a);
  await b.view();
  const view = await show(ref);
  expectRolledBack(view, before);
});

test("a saved delegate with no exit is settled as aborted when the lead is resumed", async () => {
  const a = lead(); const parent = await a.plan(["Build the pi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the pi widget");
  await a.delegates.apply(a.started("pi-w", "Build the pi widget"));
  await a.delegates.apply({ type: "ranTool", id: "pi-w" });
  const b = await resume(a);
  await b.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata[DELEGATE.status]).toBe("aborted");
  expect(JSON.stringify(view)).toContain("aborted without closing its Kata issue");
});

test("a fork does not settle the source's delegates", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget", "Lead step"]);
  const ref = await childRef(parent, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"));
  await a.delegates.apply({ type: "ranTool", id: "rho" });
  const f = await resume(a, { fork: true });
  // A fork that wrongly settled would queue it in the background; the view returns only after that queue.
  await f.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-rho", [DELEGATE.subagent]: "rho", [DELEGATE.status]: "running" });
});

test("each finished delegate is saved once per change of its own, not again with every later change of the lead", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  await a.scout("g1-scout", "First.");
  const saves = (id: string) => a.entries.filter(e => e.customType === finishedEntry("omp", id)).length;
  const first = saves("g1-scout");
  expect(first).toBeGreaterThan(0);
  for (const n of [2, 3, 4]) await a.scout(`g${n}-scout`, "More.");
  expect(saves("g1-scout")).toBe(first);
  const b = await resume(a);
  expect(b.store.records().map(r => r.id).sort()).toEqual(["g1-scout", "g2-scout", "g3-scout", "g4-scout"]);
});

test("a session saved by an earlier version, with finished delegates in its snapshot, restores them and keeps them past the next resume", async () => {
  const a = lead(); await a.plan(["Lead step", "Lead step two"]);
  await a.scout("lg-scout", "Legacy.");
  // An earlier version kept every saved record in the snapshot and wrote no finished entries.
  const records = savedDelegates(a.entries), snapshot = latestSnapshot(a.entries);
  const legacy = [...structuredClone(a.entries.filter(e => !e.customType.startsWith(finishedEntry("omp", "")))), { type: "custom", customType: snapshotEntry("omp"), data: { ...structuredClone(snapshot), delegates: records } }];
  const b = await resume(a, { entries: legacy });
  expect(b.delegates.agent("lg-scout")?.id).toBe("lg-scout");
  expect((await b.core.todo.apply(b.ctx, "start", { task: "Lead step" })).failed).toBeFalsy();
  const c = await resume(b);
  expect(c.delegates.agent("lg-scout")?.id).toBe("lg-scout");
});

test("a delegate that finished and runs again is restored from the snapshot that holds its new run, not from its older finished entry", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  await a.scout("again-scout", "First.");
  // The process dies while the second run is still going.
  await a.delegates.apply(a.started("again-scout", "List the top-level directories of the repository"));
  const b = await resume(a);
  await b.view();
  expect(b.store.get("again-scout")).toMatchObject({ followUp: true, exited: "aborted" });
});

test("a /tree to before a delegate finished saves its finished record again on the new branch at the lead's next change", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  const older = a.entries.length;
  await a.scout("tr-scout", "Done.");
  a.entries.splice(older);
  await a.core.session.tree(a.ctx);
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Lead step" })).failed).toBeFalsy();
  const b = await resume(a);
  expect(b.delegates.agent("tr-scout")?.id).toBe("tr-scout");
});

test("a fork takes back none of its source's finished delegates from the entries it copied", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  await a.scout("fk-scout", "Done.");
  expect((await resume(a)).delegates.agent("fk-scout")?.id).toBe("fk-scout");
  const f = await resume(a, { fork: true });
  expect(f.delegates.agent("fk-scout")).toBeUndefined();
});

test("a /tree back to an older snapshot does not settle an already settled delegate again", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  const older = a.entries.length;
  const b = await resume(a);
  await b.view();
  expect(labels(await show(ref))).not.toContain("needs-review");
  // A later holder takes the task; a second rollback or hand back would clear its keys or re-flag it.
  await kata(["assign", ref, "later-actor", "--json"]);
  await heldByAnotherDelegate(ref, "later");
  b.entries.splice(older);
  b.store.drop("tau");
  await b.core.session.tree(b.ctx);
  await b.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-later", [DELEGATE.subagent]: "later", [DELEGATE.status]: "running" });
});

test("a lead resumed with a delegate whose assignment was cut off after its first writes rolls the issue back", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the upsilon widget");
  const before = await show(ref);
  // The lead dies after the assignment's restore point was saved, before its first write landed.
  const cut = await diedAt(a, a.started("upsilon", "Build the upsilon widget"), args => args[0] === "meta" && args[1] === "set" && args[3] === "teammate");
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expectRolledBack(view, before);
});

test("a new process resuming from an older snapshot leaves an issue a later holder took untouched", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the phi widget");
  await a.delegates.apply(a.started("phi", "Build the phi widget"));
  const older = a.entries.length;
  await a.delegates.apply({ type: "exited", id: "phi", outcome: "ended" });
  await kata(["assign", ref, "later-actor", "--json"]);
  await heldByAnotherDelegate(ref, "later", [[SESSION.session, "later-session"]]);
  const notified = await requestsFor(ref);
  // The older snapshot still lists phi as assigned: a settle that finished elsewhere never updated it.
  const c = lead({ entries: a.entries.slice(0, older), id: a.id });
  await c.core.session.start(c.ctx);
  await c.view();
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(await requestsFor(ref)).toBe(notified);
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-later", [DELEGATE.subagent]: "later", [DELEGATE.status]: "running", [SESSION.session]: "later-session" });
});

test("a delegate's archive id leaves the lead's session id alone: the issue still names the lead's session, and the resumed lead's parent is found by it", async () => {
  const a = lead(); const parent = await a.plan(["Build the zayin widget", "Lead step"]);
  const ref = await childRef(parent, "Build the zayin widget");
  await a.delegates.apply(a.started("zayin", "Build the zayin widget", { archiveId: "omp:zayin-header" }));
  await a.delegates.apply({ type: "ranTool", id: "zayin" });
  const meta = (await show(ref)).issue.metadata;
  expect(meta[DELEGATE.archive]).toBe("omp:zayin-header");
  expect(meta[SESSION.session]).toBe(a.id);
  const b = await resume(a);
  expect((await b.view()).text).toContain("Build the zayin widget");
  expect((await show(ref)).issue.metadata[SESSION.session]).toBe(a.id);
  expect((await sessionParents("omp", a.id, true)).map((p: any) => p.qualified_id)).toContain(parent);
  expect((await sessionParents("omp", "omp:zayin-header")).length).toBe(0);
});

test("a saved delegate record without an archive id settles on resume and writes no archive key; the earlier value stays", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the eta widget");
  await a.delegates.apply(a.started("eta", "Build the eta widget", { archiveId: "omp:eta-header" }));
  await a.delegates.apply({ type: "ranTool", id: "eta" });
  const older = withSnapshot(a.entries, record => { delete record.archiveId; });
  const writes: string[][] = [];
  fault.holding = async args => { if (args[0] === "meta" && args.includes(DELEGATE.archive)) writes.push(args); };
  const b = await resume(a, { entries: older });
  fault.holding = undefined;
  await b.view();
  expect(writes).toEqual([]);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata[DELEGATE.archive]).toBe("omp:eta-header");
});

test("a started delegate saved before its restore point existed leaves the issue alone on resume", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the psi widget");
  // A sibling's save during the first read: the record has its binding but nothing was written or captured yet.
  const cut = await diedAt(a, a.started("psi", "Build the psi widget"), () => true);
  // The live assignment ends rolled back, so Kata shows the issue as that unwritten record left it.
  await a.delegates.apply({ type: "exited", id: "psi", outcome: "ended" });
  const before = await show(ref);
  expect(before.issue.metadata[DELEGATE.subagent]).toBeUndefined();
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
  const ref = await childRef(parent, "Build the sigma widget");
  // The lead claimed its plan tasks; release this one so the delegate's capture finds it unowned (restore.claimed).
  await kata(["unassign", ref, "--json"]);
  // The lead dies after the restore point (issue unowned at capture) was saved, before the first write landed.
  const cut = await diedAt(a, a.started("sigma", "Build the sigma widget"), args => args[0] === "meta" && args[1] === "set" && args[3] === "teammate");
  // The live assignment ends rolled back, then someone else claims the issue under another teammate.
  await a.delegates.apply({ type: "exited", id: "sigma", outcome: "ended" });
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

// A session whose automatic parent holds only an untracked delegate's report and closed when the session ended (a report-only parent closes at session end only): the closed one stays closed, new work goes under a new one.
async function closedLead() {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  await a.core.session.shutdown(a.ctx);
  const [old] = await sessionParents("omp", a.id, true);
  expect((await show(old.qualified_id)).issue.status).toBe("closed");
  return { a, old: old.qualified_id as string };
}
// The same, but a person closed the parent before the session ended.
async function personClosedLead() {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  await kata(["close", old.qualified_id, "--wontfix", "--message", "Closed by hand in this test, so the parent counts as closed by a person.", "--json"]);
  await a.core.session.shutdown(a.ctx);
  return { a, old: old.qualified_id as string };
}

test("a plan task after a resume or a reload on an automatic parent a person closed goes under a new open one, and the closed one keeps its close", async () => {
  const { a, old } = await personClosedLead();
  const reason = (await show(old)).issue.closed_reason;
  const b = await resume(a);
  const parent = await b.plan(["Next step"]);
  expect(parent).not.toBe(old);
  expect((await show(parent)).issue.status).toBe("open");
  expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["Next step"]);
  expect(await reopenings(old)).toBe(0);
  expect((await show(old)).issue).toMatchObject({ status: "closed", closed_reason: reason });
});

test("an append after a resume on an automatic parent a person closed starts the new parent as an init does", async () => {
  const { a, old } = await personClosedLead();
  const b = await resume(a);
  const result = await b.core.todo.apply(b.ctx, "append", { items: ["Appended step"] });
  expect(result.failed, result.text).toBeUndefined();
  const parent = planParent(result);
  expect(parent).not.toBe(old);
  expect((await show(parent)).issue.status).toBe("open");
  expect(await reopenings(old)).toBe(0);
});

test("a deleted automatic parent and one a person closed both start a new parent after a resume, and neither comes back", async () => {
  const gone = lead(); await gone.view();
  const deleted = await gone.plan(["Deleted plan"]);
  await deleteIssue(deleted);
  const afterDelete = await (await resume(gone)).plan(["After the delete"]);
  expect(afterDelete).not.toBe(deleted);
  expect((await show(afterDelete)).issue.status).toBe("open");
  const { a, old } = await personClosedLead();
  const afterClose = await (await resume(a)).plan(["After the close"]);
  expect(afterClose).not.toBe(old);
  expect((await show(afterClose)).issue.status).toBe("open");
  expect((await show(old)).issue.status).toBe("closed");
});

test("resuming twice before any work makes no new automatic parent; the work then makes exactly one", async () => {
  const { a, old } = await personClosedLead();
  const b = await resume(a), c = await resume(b);
  expect((await sessionParents("omp", a.id, true)).map((p: any) => p.qualified_id)).toEqual([old]);
  const parent = await c.plan(["First work"]);
  expect((await sessionParents("omp", a.id, true)).map((p: any) => p.qualified_id).sort()).toEqual([old, parent].sort());
  const d = await resume(c);
  const more = await d.core.todo.apply(d.ctx, "append", { items: ["More work"] });
  expect(more.failed, more.text).toBeUndefined();
  expect(planParent(more)).toBe(parent);
});

test("a running session reopens its own closed automatic parent for a plan task", async () => {
  const { a, old } = await closedLead();
  expect(await a.plan(["Running session work"])).toBe(old);
  expect((await show(old)).issue.status).toBe("open");
  expect(await reopenings(old)).toBe(1);
});

test("a fork made in a new process of a session whose automatic parent a person closed leaves it closed and starts its own", async () => {
  const { a, old } = await personClosedLead();
  const f = await resume(a, { fork: true });
  const parent = await f.plan(["Fork work"]);
  expect(parent).not.toBe(old);
  expect((await show(old)).issue.status).toBe("closed");
  expect(await reopenings(old)).toBe(0);
});

test("a spawn that delegates a ticket does not reopen a closed automatic parent", async () => {
  const { a, old } = await closedLead();
  const before = await reopenings(old);
  await a.core.tools.call(a.ctx, { startsChild: true });
  expect((await show(old)).issue.status).toBe("closed");
  expect(await reopenings(old)).toBe(before);
});

test("a rebind (/tree) after a resume does not bring back an automatic parent a person closed", async () => {
  const { a, old } = await personClosedLead();
  const b = await resume(a);
  await b.core.session.start(b.ctx);
  const parent = await b.plan(["After the tree move"]);
  expect(parent).not.toBe(old);
  expect((await show(parent)).issue.status).toBe("open");
  expect(await reopenings(old)).toBe(0);
  expect((await show(old)).issue.status).toBe("closed");
});

test("a /tree to before the resume keeps a parent a person closed closed: the next plan task starts a new one", async () => {
  const { a, old } = await personClosedLead();
  const before = a.entries.length;
  const b = await resume(a);
  b.entries.splice(before);
  await b.core.session.start(b.ctx);
  const parent = await b.plan(["After the earlier point"]);
  expect(parent).not.toBe(old);
  expect(await reopenings(old)).toBe(0);
});

test("an append after two resumes on an automatic parent a person closed starts the new parent", async () => {
  const { a, old } = await personClosedLead();
  const c = await resume(await resume(a));
  const result = await c.core.todo.apply(c.ctx, "append", { items: ["Appended after two resumes"] });
  expect(result.failed, result.text).toBeUndefined();
  const parent = planParent(result);
  expect(parent).not.toBe(old);
  expect((await show(parent)).issue.status).toBe("open");
  expect(await reopenings(old)).toBe(0);
});

test("a fork of a resumed session reopens the automatic parent the plugin closed, and makes no second one", async () => {
  const { a, old } = await closedLead();
  const b = await resume(a);
  const f = await resume(b, { fork: true });
  expect(await f.plan(["Fork work after a resume"])).toBe(old);
  expect(await reopenings(old)).toBe(1);
  expect(await sessionParents("omp", a.id, true)).toHaveLength(1);
});

test("a fork made in the resumed session's own process reopens the source's parent the plugin closed", async () => {
  const { a, old } = await closedLead();
  const b = await resume(a);
  const forkId = `${a.id}-fork`;
  const forkCtx = { ...b.ctx, sessionManager: { getSessionId: () => forkId, getBranch: () => b.entries, getHeader: () => ({ parentSession: a.id }) } };
  await b.core.session.start(forkCtx);
  const result = await b.core.todo.apply(forkCtx, "init", { items: ["Fork work"] });
  expect(result.failed, result.text).toBeUndefined();
  expect(planParent(result)).toBe(old);
  expect(await reopenings(old)).toBe(1);
});

test("a parent the session made after the resume and then closed is reopened after a /tree, as in a running session", async () => {
  const { a, old } = await personClosedLead();
  const b = await resume(a);
  await b.scout("chi-scout", "tests only.");
  await b.core.session.shutdown(b.ctx);
  const [next] = (await sessionParents("omp", a.id, true)).filter((p: any) => p.qualified_id !== old);
  expect((await show(next.qualified_id)).issue.status).toBe("closed");
  await b.core.session.start(b.ctx);
  expect(await b.plan(["After the second parent closed"])).toBe(next.qualified_id);
  expect(await reopenings(next.qualified_id)).toBe(1);
});

test("a /tree to before the resume binds the session's open parent made since", async () => {
  const { a, old } = await personClosedLead();
  const before = a.entries.length;
  const b = await resume(a);
  const made = await b.plan(["Open task on the new parent"]);
  b.entries.splice(before);
  await b.core.session.start(b.ctx);
  const view = (await b.view()).text as string;
  expect(view).toContain("Open task on the new parent");
  expect(made).not.toBe(old);
  expect(await reopenings(old)).toBe(0);
});

test("a /tree to before the resume reopens the closed parent the session made since, and an in-process fork from there shares the source's open one", async () => {
  const { a, old } = await personClosedLead();
  const before = a.entries.length;
  const b = await resume(a);
  await b.scout("psi-scout", "tests only.");
  await b.core.session.shutdown(b.ctx);
  const [next] = (await sessionParents("omp", a.id, true)).filter((p: any) => p.qualified_id !== old);
  expect((await show(next.qualified_id)).issue.status).toBe("closed");
  b.entries.splice(before);
  await b.core.session.start(b.ctx);
  expect(await b.plan(["After the tree move"])).toBe(next.qualified_id);
  expect(await reopenings(next.qualified_id)).toBe(1);
  expect(await reopenings(old)).toBe(0);
  const forkCtx = { ...b.ctx, sessionManager: { getSessionId: () => `${a.id}-fork-2`, getBranch: () => b.entries.slice(0, before), getHeader: () => ({ parentSession: a.id }) } };
  await b.core.session.start(forkCtx);
  const view = (await b.core.todo.apply(forkCtx, "view", {})).text as string;
  expect(view).toContain("After the tree move");
});

test("a resume from a branch point whose stored parent is the first one, with a closed second parent since, starts a new parent and does not reopen the second", async () => {
  const { a, old } = await personClosedLead();
  const before = a.entries.length;
  const b = await resume(a);
  await b.scout("omega-scout", "tests only.");
  await b.core.session.shutdown(b.ctx);
  const [second] = (await sessionParents("omp", a.id, true)).filter((p: any) => p.qualified_id !== old);
  const cut = await resume(b, { entries: b.entries.slice(0, before) });
  const parent = await cut.plan(["After resuming from the earlier point"]);
  expect(parent).not.toBe(old);
  expect(parent).not.toBe(second.qualified_id);
  expect(await reopenings(second.qualified_id)).toBe(0);
});

test("a fork that made its own parent keeps it after a /tree to the fork point", async () => {
  const { a } = await closedLead();
  const b = await resume(a);
  const forkId = `${a.id}-fork-own`;
  const at = b.entries.length;
  const forkCtx = { ...b.ctx, sessionManager: { getSessionId: () => forkId, getBranch: () => b.entries, getHeader: () => ({ parentSession: a.id }) } };
  await b.core.session.start(forkCtx);
  expect((await b.core.todo.apply(forkCtx, "init", { items: ["Fork's own work"] })).failed).toBeUndefined();
  const back = { ...forkCtx, sessionManager: { ...forkCtx.sessionManager, getBranch: () => b.entries.slice(0, at) } };
  await b.core.session.start(back);
  expect((await b.core.todo.apply(back, "view", {})).text).toContain("Fork's own work");
});

test("a /tree after resuming from before a closed second parent starts a new parent: a parent an earlier process made is not reopened", async () => {
  const { a, old } = await personClosedLead();
  const before = a.entries.length;
  const b = await resume(a);
  await b.scout("tau-scout", "tests only.");
  await b.core.session.shutdown(b.ctx);
  const [second] = (await sessionParents("omp", a.id, true)).filter((p: any) => p.qualified_id !== old);
  const cut = await resume(b, { entries: b.entries.slice(0, before) });
  await cut.core.session.start(cut.ctx);
  const parent = await cut.plan(["After the tree move from the earlier point"]);
  expect(parent).not.toBe(old);
  expect(parent).not.toBe(second.qualified_id);
  expect(await reopenings(second.qualified_id)).toBe(0);
});

// The finding line, told once: the told flag rides the saved delegate record.
const todoLines = async (a: ReturnType<typeof lead>, task: string) => ((await a.core.todo.apply(a.ctx, "start", { task })).text as string).split("\n").filter(line => line.includes("its finding is"));
async function settledWithReport(a: ReturnType<typeof lead>, name: string, title: string) {
  await a.delegates.apply(a.started(name, title));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "reported", id: name, text: `Built ${name}.` });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
}

test("a lead resumed after its finding line was told does not tell it again; one that never saw it tells it on its next todo call", async () => {
  const a = lead(); const parent = await a.plan(["Build the fd1 widget", "Lead step", "Lead step two"]);
  const ref = await childRef(parent, "Build the fd1 widget");
  await settledWithReport(a, "fd1", "Build the fd1 widget");
  await a.core.todo.command(a.ctx, "");
  // Reloaded before the line was told: the saved record owes it.
  const before = await resume(a);
  expect(await todoLines(before, "Lead step")).toEqual([expect.stringContaining(`fd1 reported on ${ref}; its finding is ${ref}:`)]);
  await before.view();
  const after = await resume(before);
  expect(await todoLines(after, "Lead step two")).toEqual([]);
});

test("a fork of the lead gets no finding line, and the source keeps owing its own", async () => {
  const a = lead(); await a.plan(["Build the fd2 widget", "Lead step", "Lead step two"]);
  await settledWithReport(a, "fd2", "Build the fd2 widget");
  await a.core.todo.command(a.ctx, "");
  const f = await resume(a, { fork: true });
  expect(await todoLines(f, "Lead step")).toEqual([]);
  expect(await todoLines(a, "Lead step two")).toHaveLength(1);
});

test("a resumed delegate is told again which tickets are context only", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const item = await childRef(parent, "Build the phi widget");
  const outside = await ticketRef("Background");
  const text = `Work "Build the phi widget"; see ${outside}`;
  await a.delegates.apply(a.started("phi", text));
  await a.delegates.apply({ type: "ranTool", id: "phi" });
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "phi", planRef: item, contextRefs: [outside] }]);
  const b = await resume(a, { live: ["phi"] });
  expect(await b.delegate("phi").assignment()).toContain(`Context only: ${outside}.`);
});

test("a task's web URL reaches the core's lookup but is never saved or put in the plan view: the daemon's address changes between runs", async () => {
  // A daemon with its web UI served prints `web_url` on the shown issue (at the top, not inside `issue`) and on each child.
  fault.rewrite = (args, out) => {
    if (args[0] !== "show" || out.code !== 0) return out;
    const shown = JSON.parse(out.stdout);
    shown.web_url = `http://127.0.0.1:7777/issues/${shown.issue.short_id}`;
    for (const child of shown.children ?? []) child.web_url = `http://127.0.0.1:7777/issues/${child.short_id}`;
    return { ...out, stdout: JSON.stringify(shown) };
  };
  const a = lead(); const ticket = await ticketRef("Linked ticket");
  await a.plan(["Plain task", `${ticket}: follow the ticket`]);
  const planned = ((await a.view()).view as any).phases.flatMap((p: any) => p.tasks) as { ref: string; url?: string }[];
  expect(JSON.stringify(planned)).not.toContain("127.0.0.1:7777");
  expect(a.core.todo.urlOf(planned[0].ref)).toMatch(/^http:\/\/127\.0\.0\.1:7777\/issues\/\w+$/);
  expect(a.core.todo.urlOf(ticket)).toBe(`http://127.0.0.1:7777/issues/${ticket.split("#")[1]}`);
  expect(a.core.todo.urlOf("nobody#none")).toBeUndefined();
  // A later change saves the session again.
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Plain task" })).failed).toBeFalsy();
  expect(JSON.stringify(a.entries)).not.toContain("127.0.0.1:7777");
  // A close the throttle defers is retried from a saved copy of its task: it holds no address either.
  fault.throttled = args => args[0] === "close";
  await a.core.todo.apply(a.ctx, "done", { task: "Plain task", message: MESSAGE, evidence: EVIDENCE });
  fault.throttled = undefined;
  expect(a.core.session.owes()).toBe(true);
  expect(JSON.stringify(a.entries)).not.toContain("127.0.0.1:7777");
  // A resumed session carries none of the old address: it reads the daemon's current one.
  fault.rewrite = undefined;
  const b = await resume(a);
  expect(JSON.stringify((await b.view()).view)).not.toContain("127.0.0.1:7777");
  expect(b.core.todo.urlOf(ticket) ?? "").not.toContain("127.0.0.1:7777");
});

test("a lead resumed with the records its host kept while another session was live goes on from those: a failed exit that ran a tool is handed back", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget"));
  const atLeave = structuredClone(a.entries);
  // The delegate went on after the host's session moved: its tool use and exit reached the host's record only.
  fault.failing = args => args[0] === "label";
  await a.delegates.apply({ type: "ranTool", id: "sigma" });
  await a.delegates.apply({ type: "exited", id: "sigma", outcome: "failed" });
  fault.failing = undefined;
  const kept = savedDelegates(a.entries).filter(r => r.id === "sigma");
  expect(kept[0]).toMatchObject({ ranTool: true });
  const b = await resume(a, { entries: atLeave, leftBehind: { records: kept, done: [] } });
  await b.view();
  expect(labels(await show(ref))).toContain("needs-review");
  expect(b.delegates.agent("sigma")?.ended).toBe(true);
});

test("a lead resumed with only its entries ends a delegate they hold as lost: its assignment is rolled back", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the upsilon widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget"));
  const b = await resume(a);
  await b.view();
  expectRolledBack(await show(ref), before);
});

test("a record the host kept as ended and no longer saved is not brought back from the snapshot", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  expect(savedDelegates(a.entries).map(r => r.id)).toContain("tau");
  const b = await resume(a, { leftBehind: { records: [], done: ["tau"] } });
  await b.view();
  expect(b.delegates.agent("tau")).toBeUndefined();
});

test("a delegate that never ran a tool and is restored as aborted does not have its mid-run text posted", async () => {
  const a = lead(); const parent = await a.plan(["Build the mid widget", "Lead step"]);
  const ref = await childRef(parent, "Build the mid widget");
  await a.delegates.apply(a.started("mid", "Build the mid widget"));
  await a.delegates.apply({ type: "reported", id: "mid", text: "Looking at the layout now." });
  // Another delegate's start saves the lead's snapshot, which carries that text.
  await a.delegates.apply(a.started("other", "Survey the unrelated build system"));
  const b = await resume(a);
  await b.view();
  const view = await show(ref);
  expect(view.comments ?? []).toHaveLength(0);
  expect(view.issue.metadata["opencode.subagent_id"] ?? view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("new work after a resume reopens the automatic parent the plugin closed, and makes no second one", async () => {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  await a.core.session.shutdown(a.ctx);
  const [old] = await sessionParents("omp", a.id, true);
  const b = await resume(await resume(a));
  expect(await b.plan(["Follow-up after the resume"])).toBe(old.qualified_id);
  expect((await show(old.qualified_id)).issue.status).toBe("open");
  expect((await sessionParents("omp", a.id, true))).toHaveLength(1);
});

test("a /tree after a resume reopens the automatic parent the plugin closed, once, for new work", async () => {
  const { a, old } = await closedLead();
  const before = a.entries.length;
  const b = await resume(a);
  b.entries.splice(before);
  await b.core.session.start(b.ctx);
  expect(await b.plan(["After the tree move"])).toBe(old);
  expect(await reopenings(old)).toBe(1);
  expect(await sessionParents("omp", a.id, true)).toHaveLength(1);
});

test("a parent a fork closed is reopened by its source, which makes no second one", async () => {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  const f = await resume(a, { fork: true });
  await f.view();
  await f.core.session.shutdown(f.ctx);
  expect((await show(old.qualified_id)).issue.status).toBe("closed");
  const b = await resume(a);
  expect(await b.plan(["Back in the source"])).toBe(old.qualified_id);
  expect(await sessionParents("omp", a.id, true)).toHaveLength(1);
});

test("the plugin's close of a parent is still its own when everything after the close is cut off", async () => {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  let closed = false;
  fault.failing = args => { if (closed) return true; closed = args[0] === "close"; return false; };
  await a.core.session.shutdown(a.ctx);
  fault.failing = undefined;
  expect((await show(old.qualified_id)).issue.status).toBe("closed");
  const b = await resume(a);
  expect(await b.plan(["After the cut-off close"])).toBe(old.qualified_id);
});

test("a project renamed in Kata keeps the parent the plugin closed, and the report of a running delegate", async () => {
  const gone = lead(); await gone.view();
  await gone.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  await gone.core.session.shutdown(gone.ctx);
  const [old] = await sessionParents("omp", gone.id, true);
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the upsilon widget");
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget"));
  await a.delegates.apply({ type: "ranTool", id: "upsilon" });
  const renamed = `${PROJECT}-moved`, toml = path.join(cwd, ".kata.toml"), before = readFileSync(toml, "utf8");
  const now = (was: string) => `${renamed}#${was.split("#")[1]}`;
  await kata(["projects", "rename", PROJECT, renamed, "--json"]);
  try {
    writeFileSync(toml, before.replace(PROJECT, renamed));
    await a.view();
    await a.delegates.apply({ type: "reported", id: "upsilon", text: "Built the upsilon widget." });
    await a.delegates.apply({ type: "exited", id: "upsilon", outcome: "completed" });
    expect((await reportsOf(now(ref))).map(c => c.body).join("\n")).toContain("Built the upsilon widget.");
    const b = await resume(gone);
    expect(await b.plan(["After the rename"])).toBe(now(old.qualified_id));
  } finally {
    await kata(["projects", "rename", renamed, PROJECT, "--json"]);
    writeFileSync(toml, before);
  }
});

test("a fork that ends does not flag the parent while the source's mark is on an open task", async () => {
  const a = lead(); const parent = await a.plan(["Source keeps working", "Another step"]);
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Source keeps working" })).failed).toBeFalsy();
  const f = await resume(a, { fork: true });
  await f.view();
  await f.core.session.shutdown(f.ctx);
  expect(labels(await show(parent))).not.toContain("needs-review");
});

test("a step deleted while the session was away leaves with a line after the resume", async () => {
  const a = lead(); const parent = await a.plan(["Deleted while away", "Lead step"]);
  await deleteIssue(await childRef(parent, "Deleted while away"));
  const b = await resume(a);
  expect((await b.core.todo.apply(b.ctx, "view", {})).text).toContain("Deleted while away");
});

test("a parent a person closed after the plugin's own close never happened stays closed", async () => {
  const a = lead(); await a.view();
  await a.scout("kappa-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  let cut = false;
  fault.failing = args => cut ||= args[0] === "close";
  await a.core.session.shutdown(a.ctx);
  fault.failing = undefined;
  expect((await show(old.qualified_id)).issue.status).toBe("open");
  await kata(["close", old.qualified_id, "--wontfix", "--message", "Closed by hand in this test, so the parent counts as closed by a person.", "--json"]);
  const b = await resume(a);
  expect(await b.plan(["After the person's close"])).not.toBe(old.qualified_id);
  expect((await show(old.qualified_id)).issue.status).toBe("closed");
});

test("an outage while the close is read holds the parent for a retry, and the read is bounded", async () => {
  const { a, old } = await closedLead();
  const reads: string[][] = [];
  fault.holding = async args => { if (args[0] === "audit") reads.push(args); };
  fault.unreachable = args => args[0] === "audit";
  const b = await resume(a);
  await b.view().catch(() => {});
  fault.unreachable = undefined;
  expect(await b.plan(["After the outage"])).toBe(old);
  expect(reads[0]).toContain("--until");
});

test("a parent the plugin closed and a person then moved to another project is still reopened", async () => {
  const { a, old } = await closedLead();
  const target = "delegates-moved-to";
  await kata(["projects", "create", target, "--json"]);
  await kata(["move", old, target, "--json"]);
  const b = await resume(a);
  expect(await b.plan(["After the move"])).toBe(`${target}#${old.split("#")[1]}`);
});

test("a purge that hides the close event leaves the plugin's close message to say whose it was", async () => {
  const { a, old } = await closedLead();
  const doomed = `${PROJECT}#${await issue("Purged after the close")}`;
  await kata(["purge", doomed, "--force", "--confirm", `PURGE ${doomed}`, "--json"]);
  const b = await resume(a);
  expect(await b.plan(["After the purge"])).toBe(old);
});

test("one project that cannot answer does not end the search for a moved parent's close", async () => {
  const { a, old } = await closedLead();
  const target = "delegates-moved-past-error";
  await kata(["projects", "create", target, "--json"]);
  await kata(["move", old, target, "--json"]);
  const moved = await resume(a);
  await moved.view();
  fault.failing = args => args[0] === "audit" && args.includes(target);
  const b = await resume(moved);
  await b.view();
  fault.failing = undefined;
  expect(await b.plan(["After the error"])).toBe(`${target}#${old.split("#")[1]}`);
});
