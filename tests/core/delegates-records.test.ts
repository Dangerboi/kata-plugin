import { expect, test } from "bun:test";
import { describe, savedForm } from "../../core/delegate-record";
import { holdKata } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys } from "../../core/model";
import { findingHelpers } from "./delegates-findings-helpers";

// A delegate's record: its archive id, the spawn reserved for it, and the record kept across wakes and lead sessions.
const DELEGATE = delegateKeys("omp");
const fixture = delegatesFixture();
const { kata, show, labels, fault, lead, childRef, closeByDelegate, expectRolledBack } = fixture;
const { withParent } = findingHelpers(fixture);

test("a delegate's archive id stays on its issue through the hand back and a close, and kata list finds the issue by it", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Build the psi widget", "Lead step"]);
  const chi = await childRef(parent, "Build the chi widget"), psi = await childRef(parent, "Build the psi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget", { archiveId: "omp:chi-header" }));
  await a.delegates.apply(a.started("psi", "Build the psi widget", { archiveId: "omp:psi-header" }));
  await a.delegates.apply({ type: "ranTool", id: "chi" });
  await a.delegates.apply({ type: "ranTool", id: "psi" });
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" });
  await closeByDelegate(psi, "mate-psi");
  await a.delegates.apply({ type: "exited", id: "psi", outcome: "completed" });
  const handedBack = (await show(chi)).issue, closed = (await show(psi)).issue;
  expect(handedBack.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(handedBack.metadata[DELEGATE.archive]).toBe("omp:chi-header");
  expect(closed.status).toBe("closed");
  expect(closed.metadata[DELEGATE.archive]).toBe("omp:psi-header");
  const found = (await kata(["list", "--status", "all", "--meta", `${DELEGATE.archive}=omp:psi-header`, "--json"])).issues;
  expect(found.map((i: any) => i.short_id)).toEqual([closed.short_id]);
});

test("a rolled back assignment unsets the archive key it wrote, or restores the value it found", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Build the alef widget", "Lead step"]);
  const omega = await childRef(parent, "Build the omega widget"), alef = await childRef(parent, "Build the alef widget");
  await kata(["meta", "set", alef, DELEGATE.archive, "omp:earlier", "--json"]);
  const before = await show(omega);
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-header" }));
  await a.delegates.apply(a.started("alef", "Build the alef widget", { archiveId: "omp:alef-header" }));
  expect((await show(omega)).issue.metadata[DELEGATE.archive]).toBe("omp:omega-header");
  await a.delegates.apply({ type: "exited", id: "omega", outcome: "ended" });
  await a.delegates.apply({ type: "exited", id: "alef", outcome: "ended" });
  expectRolledBack(await show(omega), before);
  expect((await show(alef)).issue.metadata[DELEGATE.archive]).toBe("omp:earlier");
  expect((await show(alef)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("an archive id that arrives after the delegate closed its issue is written to the closed issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the beth widget", "Lead step"]);
  const ref = await childRef(parent, "Build the beth widget");
  await a.delegates.apply(a.started("beth", "Build the beth widget"));
  await a.delegates.apply({ type: "ranTool", id: "beth" });
  await closeByDelegate(ref, "mate-beth");
  await a.delegates.apply({ type: "archived", id: "beth", archiveId: "omp:beth-header" });
  expect((await show(ref)).issue).toMatchObject({ status: "closed", metadata: { [DELEGATE.archive]: "omp:beth-header" } });
});

test("a failed archive write never blocks the assignment or the settle", async () => {
  const a = lead(); const parent = await a.plan(["Build the gimel widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gimel widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set" && args[3] === DELEGATE.archive;
  await a.delegates.apply(a.started("gimel", "Build the gimel widget", { archiveId: "omp:gimel-header" }));
  expect((await show(ref)).issue.metadata).toMatchObject({ [DELEGATE.subagent]: "gimel", "todo.status": "in_progress" });
  await a.delegates.apply({ type: "ranTool", id: "gimel" });
  await closeByDelegate(ref, "mate-gimel");
  await a.delegates.apply({ type: "exited", id: "gimel", outcome: "completed" });
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata[DELEGATE.archive]).toBeUndefined();
});

test("an archive id whose write failed at the assignment is written at the settle", async () => {
  const a = lead(); const parent = await a.plan(["Build the daleth widget", "Lead step"]);
  const ref = await childRef(parent, "Build the daleth widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set" && args[3] === DELEGATE.archive;
  await a.delegates.apply(a.started("daleth", "Build the daleth widget", { archiveId: "omp:daleth-header" }));
  expect((await show(ref)).issue.metadata[DELEGATE.archive]).toBeUndefined();
  fault.failing = undefined;
  await a.delegates.apply({ type: "ranTool", id: "daleth" });
  await a.delegates.apply({ type: "exited", id: "daleth", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.metadata[DELEGATE.archive]).toBe("omp:daleth-header");
  expect(view.issue.metadata[DELEGATE.status]).toBe("completed");
});

test("a spawn whose check cannot reach Kata keeps its text for its delegate, and a replay during the outage keeps it", async () => {
  const a = await withParent(["Build the fz4 widget"]);
  fault.unreachable = () => true;
  await a.delegates.reserve(["Build the fz4 widget"], "call-fz4");
  expect(a.delegates.spawnText("call-fz4")).toBe("Build the fz4 widget");
  await a.delegates.replay();
  fault.unreachable = undefined;
  expect(a.delegates.spawnText("call-fz4")).toBe("Build the fz4 widget");
});

test("a spawn replayed during an outage keeps the time it was first checked at", async () => {
  const a = await withParent(["Build the fz7 widget"]);
  fault.unreachable = () => true;
  await a.delegates.reserve(["Build the fz7 widget"], "call-fz7");
  const [saved] = a.delegates.pending();
  a.delegates.releaseAll();
  fault.skew = 5000;
  a.delegates.restorePending([saved!], 60_000);
  await a.delegates.replay();
  fault.unreachable = undefined;
  expect(a.delegates.pending().map(call => call.at)).toEqual([saved!.at]);
});

test("a spawn kept during an outage is dropped when its children start, the last one of a call with several", async () => {
  const a = await withParent(["Build the fz8 widget", "Build the fz9 widget"]);
  fault.unreachable = () => true;
  await a.delegates.reserve(["Build the fz8 widget", "Build the fz9 widget"], "call-fz8");
  fault.unreachable = undefined;
  expect(a.delegates.pending()).toHaveLength(1);
  await a.delegates.apply(a.started("fz8", "Build the fz8 widget", { call: "call-fz8", index: 0 }));
  expect(a.delegates.pending()).toHaveLength(1);
  expect(a.delegates.spawnText("call-fz8", 1)).toBe("Build the fz9 widget");
  await a.delegates.apply(a.started("fz9", "Build the fz9 widget", { call: "call-fz8", index: 1 }));
  expect(a.delegates.pending()).toEqual([]);
});

test("a settle whose close Kata throttles outside the settlement arms the settlement's timer, so it runs again without another turn", async () => {
  const a = lead(); await a.plan(["Build the fz5 widget", "Lead step"]);
  const timers: number[] = [];
  Object.assign(a.ctx, { setTimeout: (_run: () => void, ms: number) => { timers.push(ms); return {}; }, clearTimer: () => {} });
  const text = 'Complete "Build the fz5 widget"';
  await a.delegates.check([text], "fz5-1", { run: "wf_fz5" });
  await a.delegates.apply(a.started("fz5a", text, { call: "fz5-1", run: "wf_fz5" }));
  await a.delegates.check([text], "fz5-2", { run: "wf_fz5" });
  await a.delegates.apply(a.started("fz5b", text, { call: "fz5-2", run: "wf_fz5" }));
  expect(a.store.get("fz5b")?.pluginIssue?.kind).toBe("child");
  timers.length = 0;
  fault.throttled = args => args[0] === "close";
  await a.delegates.apply({ type: "exited", id: "fz5b", outcome: "aborted" });
  fault.throttled = undefined;
  expect(timers.length).toBeGreaterThan(0);
});

// The context of another session of the same process, as a host's switch gives it.
const sessionCtx = (a: ReturnType<typeof lead>, id: string) => ({ ...a.ctx, sessionManager: { getSessionId: () => id, getBranch: () => [], getHeader: () => ({}) } });

test("a reference to a delegate's record held across a wake of its ended run sees the new run: nothing of the old one stays, and the new spawn's reservation is its own", async () => {
  // A delegate that named nothing and was cut off has no issue or parent to resume. Its next run, started while the settle of that exit is
  // still queued, is queued behind it and finds the record ended with nothing to resume.
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step"]);
  await a.delegates.apply(a.started("sigma", "List the top-level directories of the repository", { untracked: true, archiveId: "old-archive" }));
  const held = a.store.get("sigma")!;
  const text = 'Complete "Build the sigma widget"';
  await a.delegates.check([text], "sigma-call", undefined);
  const exiting = a.delegates.apply({ type: "exited", id: "sigma", outcome: "failed", reason: "old failure" });
  const waking = a.delegates.apply(a.started("sigma", text, { call: "sigma-call", index: 0 }));
  await Promise.all([exiting, waking]);
  expect(a.store.get("sigma")).toBe(held);
  const now = held as any;
  expect(now.text).toBe(text);
  expect(describe(held).ended).toBe(false);
  for (const key of ["failure", "archiveId", "exited", "report", "reportedOn", "finding", "listed"]) expect(now[key]).toBeUndefined();
  expect(now.planRef).toBeDefined();
  expect(now.state).not.toBe("untracked");
});

test("a reference to a delegate's record held across a start after its settle ran is the new run's record", async () => {
  const a = lead();
  await a.delegates.apply(a.started("omega", "List the top-level directories of the repository", { untracked: true }));
  await a.delegates.apply({ type: "exited", id: "omega", outcome: "aborted" });
  await a.view();
  const held = a.store.get("omega")!;
  expect(describe(held).settled).toBe(true);
  await a.delegates.apply(a.started("omega", "List the top-level directories again"));
  expect(a.store.get("omega")).toBe(held);
  expect((held as any).text).toBe("List the top-level directories again");
  expect(describe(held).settled).toBe(false);
  expect(describe(held).ended).toBe(false);
});

test("a retry for a delegate of another lead session leaves it undecided and the live plan alone until its session is live again", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set";
  await a.delegates.apply(a.started("gamma", "Build the gamma widget"));
  fault.failing = undefined;
  const record = a.store.get("gamma")!;
  expect((record as any).state).toBe("failed");
  const other = sessionCtx(a, "other-lead");
  await a.core.session.start(other);
  await a.core.todo.apply(other, "init", { items: ["Other plan item"] });
  const planned = (await a.core.todo.apply(other, "view", {})).text;
  const before = await show(ref);
  await a.delegates.retryAssignment(record, { wake: false });
  expect((record as any).state).toBe("failed");
  expect((await show(ref)).issue.revision).toBe(before.issue.revision);
  expect((await a.core.todo.apply(other, "view", {})).text).toBe(planned);
  await a.core.session.start(a.ctx, { live: new Set(["gamma"]) });
  await a.delegates.retryAssignment(record, { wake: false });
  expect((record as any).state).toBe("assigned");
});

// Records kept per lead session, as omp's bus keeps them: `get` finds only the live session's, `put` files a record under its own lead session.
function sessionStore() {
  const all = new Map<string, any>();
  let live = "";
  const store: any = {
    records: (lead?: string) => [...all.values()].filter(r => r.leadSessionId === (lead ?? live)),
    get: (id: string) => { const r = all.get(`${live}\0${id}`); store.onGet?.(id); return r; },
    put: (r: any) => { all.set(`${r.leadSessionId}\0${r.id}`, r); },
    of: (ctx: any) => [...all.values()].find(r => r.sessionId === ctx.sessionManager.getSessionId()), drop: () => {},
    // Called after each lookup by id, to move the live session at a known step.
    onGet: undefined as ((id: string) => void) | undefined,
  };
  return { store, live: (id: string) => { live = id; } };
}

test("an event for one lead session's delegate does not wait for the wake of another session's delegate with the same id", async () => {
  // One core whose lead session changes, over records kept per lead session as omp's bus does.
  const { store, live: setLive } = sessionStore();
  const a = lead(undefined, undefined, undefined, store);
  setLive(a.id);
  const parent = await a.plan(["Build the tau widget", "Lead step"]);
  await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("twin", "Build the tau widget"));
  await a.delegates.apply({ type: "ranTool", id: "twin" });
  await a.delegates.apply({ type: "exited", id: "twin", outcome: "completed" });
  await a.view();
  const mine = a.store.get("twin")!;
  expect(describe(mine).settled).toBe(true);
  const other = sessionCtx(a, "other-lead");
  setLive("other-lead");
  await a.core.session.start(other);
  await a.delegates.apply(a.started("twin", "List the top-level directories", { untracked: true, leadSessionId: "other-lead" }));
  const theirs = a.store.get("twin")!;
  expect(theirs).not.toBe(mine);
  // The first session's delegate wakes behind a Kata call another job holds; the live session's event must not wait for that wake.
  const held = holdKata();
  fault.holding = held.before;
  const busy = a.core.todo.apply(other, "view", {});
  await held.entered;
  const waking = a.delegates.retryAssignment(mine, { wake: true });
  try {
    await a.delegates.apply({ type: "ranTool", id: "twin", record: theirs });
    expect((theirs as any).ranTool).toBe(true);
  } finally { held.release(); fault.holding = undefined; await busy; await waking; }
});

test("a retry or a turn of a delegate of another lead session, passed as its record, takes back its unsettled exit and leaves it undecided; an id finds nothing", async () => {
  const { store, live } = sessionStore();
  const a = lead(undefined, undefined, undefined, store);
  live(a.id);
  const parent = await a.plan(["Build the gamma widget", "Lead step"]);
  await childRef(parent, "Build the gamma widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set";
  await a.delegates.apply(a.started("gamma", "Build the gamma widget"));
  fault.failing = undefined;
  const record = a.store.get("gamma")! as any;
  expect(record.state).toBe("failed");
  const other = sessionCtx(a, "other-lead");
  live("other-lead");
  await a.core.session.start(other);
  await a.core.todo.apply(other, "init", { items: ["Other plan item"] });
  await a.delegates.apply({ type: "exited", id: "gamma", outcome: "failed", record });
  expect(record.exited).toBe("failed");
  // An id is the live session's: it finds no delegate, and nothing of the other session's record changes.
  await a.delegates.retryAssignment("gamma", { wake: false });
  await a.delegates.woken("gamma");
  expect(record.exited).toBe("failed");
  // Its own record is taken back; the plan is not the lead's, so it stays undecided.
  await a.delegates.retryAssignment(record, { wake: false });
  expect(record.exited).toBeUndefined();
  expect(record.state).toBe("failed");
  await a.delegates.apply({ type: "exited", id: "gamma", outcome: "failed", record });
  await a.delegates.woken(record);
  expect(record.exited).toBeUndefined();
  expect(record.state).toBe("failed");
  live(a.id);
  await a.core.session.start(a.ctx, { live: new Set(["gamma"]) });
  await a.delegates.retryAssignment(record, { wake: false });
  expect(record.state).toBe("assigned");
});

test("a woken delegate named by an id finds its record again in the queue: one the live session no longer holds is left alone", async () => {
  const { store, live } = sessionStore();
  const a = lead(undefined, undefined, undefined, store);
  live(a.id);
  const parent = await a.plan(["Build the delta widget", "Lead step"]);
  await childRef(parent, "Build the delta widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set";
  await a.delegates.apply(a.started("delta", "Build the delta widget"));
  fault.failing = undefined;
  const record = a.store.get("delta")! as any;
  const other = sessionCtx(a, "other-lead");
  live("other-lead");
  await a.core.session.start(other);
  await a.core.todo.apply(other, "init", { items: ["Other plan item"] });
  await a.delegates.apply({ type: "exited", id: "delta", outcome: "failed", record });
  // A held job of the other session's lead core is queued ahead; the id is then the first session's again, and moves on before the job runs.
  const held = holdKata();
  fault.holding = held.before;
  const busy = a.core.todo.apply(other, "append", { items: ["Another item"] });
  await held.entered;
  live(a.id);
  // woken looks the id up twice before it queues its job (behind the held call): the live session moves on after the second.
  let lookups = 0;
  store.onGet = (id: string) => { if (id === "delta" && ++lookups === 2) live("other-lead"); };
  const waking = a.delegates.woken("delta");
  held.release(); fault.holding = undefined;
  await Promise.all([busy, waking]);
  expect(record.exited).toBe("failed");
});

test("a run that ends while the settle of its earlier exit is still running, after the lead woke it, is settled with its own report", async () => {
  const a = lead();
  const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget"));
  await a.delegates.apply({ type: "ranTool", id: "omega" });
  await a.delegates.apply({ type: "reported", id: "omega", text: "FIRST-REPORT" });
  const held = holdKata();
  fault.holding = held.before;
  const first = a.delegates.apply({ type: "exited", id: "omega", outcome: "completed" });
  await held.entered;
  const woken = a.delegates.woken("omega");
  const second = a.delegates.apply({ type: "reported", id: "omega", text: "SECOND-REPORT" }).then(() => a.delegates.apply({ type: "exited", id: "omega", outcome: "completed" }));
  held.release();
  await Promise.all([first, woken, second]);
  const after = await show(ref);
  expect(after.comments.map((c: any) => c.body).join("\n")).toContain("SECOND-REPORT");
  // The run is over: its issue is handed back, not left assigned to it.
  expect(after.issue.metadata.teammate).not.toBe("mate-omega");
});

test("a delegate woken after its end was queued behind the settle of an idle turn keeps the report of the run that goes on", async () => {
  const a = lead();
  const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  await a.delegates.apply({ type: "ranTool", id: "tau" });
  await a.delegates.apply({ type: "reported", id: "tau", text: "IDLE-REPORT" });
  const held = holdKata();
  fault.holding = held.before;
  const idling = a.delegates.apply({ type: "exited", id: "tau", outcome: "completed", waiting: true });
  await held.entered;
  const ending = a.delegates.apply({ type: "exited", id: "tau", outcome: "completed" });
  const woken = a.delegates.woken("tau");
  held.release();
  await Promise.all([idling, ending, woken]);
  await a.delegates.apply({ type: "reported", id: "tau", text: "SECOND-REPORT" });
  await a.delegates.apply({ type: "exited", id: "tau", outcome: "completed" });
  const after = await show(ref);
  expect(after.comments.map((c: any) => c.body).join("\n")).toContain("SECOND-REPORT");
  expect(after.issue.metadata.teammate).not.toBe("mate-tau");
});

test("an untracked run's report still to be posted is saved once its exit was taken back", () => {
  const record = { id: "sigma", sessionId: "sigma", leadSessionId: "lead", state: "untracked", text: "", held: "FIRST-REPORT" } as any;
  expect(savedForm(record)).toMatchObject([{ id: "sigma", held: "FIRST-REPORT" }]);
});
