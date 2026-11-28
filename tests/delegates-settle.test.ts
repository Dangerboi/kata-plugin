import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { expectRejection, holdKata } from "./kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// Delegate settle: handing back, rolling back, failed assignments, closed issues, and forks that share a delegate name.
const { kata, show, deleteIssue, labels, fault, lead, LEAD, taskOf, refOf, closeByDelegate, heldByAnotherDelegate, expectRolledBack, savedDelegates } = delegatesFixture();

test("a delegate that ran a tool and exits with its issue open hands it back: comment, needs-human, needs-review, task back to the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gamma widget");
  await a.delegates.apply(a.started("gamma", "Build the gamma widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "gamma" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "gamma", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", "work.attention": "needs-human", "omp.status": "completed" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(JSON.stringify(view)).toContain("completed without closing its Kata issue");
  expect(await a.delegated("Build the gamma widget")).toBe(false);
});

test("a delegate that exits having run no tool has its assignment rolled back, with no needs-review", async () => {
  const a = lead(); const parent = await a.plan(["Build the delta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the delta widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("delta", "Build the delta widget"), NO_JOB);
  expect((await show(ref)).issue.metadata["omp.subagent_id"]).toBe("delta");
  await a.delegates.apply({ type: "exited", id: "delta", outcome: "ended" }, NO_JOB);
  expectRolledBack(await show(ref), before);
  expect(await a.delegated("Build the delta widget")).toBe(false);
});

test("a delegate that ran a tool is handed back at exit, never rolled back", async () => {
  const a = lead(); const parent = await a.plan(["Build the epsilon widget"]);
  const ref = await refOf(parent, "Build the epsilon widget");
  await a.delegates.apply(a.started("epsilon", "Build the epsilon widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "epsilon" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "epsilon", outcome: "aborted" }, NO_JOB);
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a failed assignment is a named state; the delegate's next use retries it", async () => {
  const a = lead(); const parent = await a.plan(["Build the zeta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the zeta widget");
  const delegate = a.delegate("zeta");
  fault.failing = args => args[0] === "meta" && args[3] === "omp.subagent_id";
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"), NO_JOB);
  expect(await delegate.assignment()).toBeUndefined();
  expect(await delegate.unassigned()).toContain("delegation service permission denied");
  expect(await a.delegated("Build the zeta widget")).toBe(true);
  fault.failing = undefined;
  await a.delegates.apply({ type: "nextUse", id: "zeta" }, NO_JOB);
  expect(await delegate.assignment()).toContain(ref);
  expect((await show(ref)).issue.metadata["omp.subagent_id"]).toBe("zeta");
});

test("a delegate's next use waits for its own assignment, not for the ones queued behind it", async () => {
  const a = lead(); const parent = await a.plan(["Build the iota widget", "Build the kappa gadget"]);
  const later = await taskOf(parent, "Build the kappa gadget");
  const held = holdKata(args => args.some(arg => arg.includes(later.short_id)));
  fault.holding = held.before;
  const first = a.delegates.apply(a.started("iota", "Build the iota widget"), NO_JOB);
  const second = a.delegates.apply(a.started("kappa-gadget", "Build the kappa gadget"), NO_JOB);
  // Resolves while the later assignment is still held; queued behind it, this call would never return.
  await a.delegates.apply({ type: "nextUse", id: "iota" }, NO_JOB);
  expect(await a.delegate("iota").assignment()).toContain((await taskOf(parent, "Build the iota widget")).short_id);
  held.release();
  await Promise.all([first, second]);
});

test("a next use that joins a still-queued assignment retries it once if that attempt fails", async () => {
  const a = lead(); const parent = await a.plan(["Build the lambda widget", "Lead step"]);
  const task = await taskOf(parent, "Build the lambda widget");
  let failures = 1;
  fault.failing = args => args[0] === "meta" && args[3] === "omp.subagent_id" && failures-- > 0;
  const start = a.delegates.apply(a.started("lambda", "Build the lambda widget"), NO_JOB);
  await a.delegates.apply({ type: "nextUse", id: "lambda" }, NO_JOB);
  await start;
  expect(await a.delegate("lambda").assignment()).toContain(task.short_id);
});

test("a delegate whose assignment failed is handed back when it exits, even with no tool run", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the eta widget");
  fault.failing = args => args[0] === "meta" && args[3] === "omp.subagent_id";
  await a.delegates.apply(a.started("eta", "Build the eta widget"), NO_JOB);
  fault.failing = args => args[0] === "label";
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" }, NO_JOB);
  // The hand back cannot finish while the write keeps failing; it runs again on the next settlement.
  fault.failing = undefined;
  await a.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(await a.delegated("Build the eta widget")).toBe(false);
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback that failed partway finishes on the next settle instead of refusing the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the iota widget", "Lead step"]);
  const ref = await refOf(parent, "Build the iota widget");
  await a.delegates.apply(a.started("iota", "Build the iota widget"), NO_JOB);
  fault.failing = args => args[0] === "meta" && args[1] === "unset" && args[3] === "omp.status";
  await a.delegates.apply({ type: "exited", id: "iota", outcome: "ended" }, NO_JOB);
  expect(await a.delegated("Build the iota widget")).toBe(true);
  fault.failing = undefined;
  await a.view();
  const view = await show(ref);
  expect(await a.delegated("Build the iota widget")).toBe(false);
  for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id"]) expect(view.issue.metadata[key]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a write between the hand back's read and its status write is refused, and the next settle finishes the hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await refOf(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "tau" }, NO_JOB);
  let written = false;
  fault.holding = async args => { if (args[0] === "meta" && args[3] === "todo.status" && !written) { written = true; await kata(["meta", "set", ref, "note", "a person's write", "--json"]); } };
  await a.delegates.apply({ type: "exited", id: "tau", outcome: "completed" }, NO_JOB);
  fault.holding = undefined;
  expect(written).toBe(true);
  const refused = (await show(ref)).issue;
  expect(refused.metadata).toMatchObject({ teammate: "mate-tau", "omp.subagent_id": "tau" });
  expect(refused.metadata["todo.status"]).not.toBe("pending");
  expect(a.core.session.owes()).toBe(true);
  await a.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", note: "a person's write" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a resumed delegate whose settle never finished keeps its issue instead of handing it back mid-work", async () => {
  const a = lead(); const parent = await a.plan(["Build the kappa widget", "Lead step"]);
  const ref = await refOf(parent, "Build the kappa widget");
  await a.delegates.apply(a.started("kappa", "Build the kappa widget"), NO_JOB);
  fault.failing = args => args[0] === "meta" && args[3] === "todo.status";
  await a.delegates.apply({ type: "exited", id: "kappa", outcome: "ended" }, NO_JOB);
  fault.failing = undefined;
  await a.delegates.apply({ type: "nextUse", id: "kappa" }, NO_JOB);
  await a.view();
  const view = await show(ref);
  expect(view.issue.metadata["omp.subagent_id"]).toBe("kappa");
  expect(view.issue.metadata.teammate).toBe("mate-kappa");
  expect(await a.delegated("Build the kappa widget")).toBe(true);
});
test("a delegate whose issue was deleted settles instead of waiting forever", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the chi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "chi" }, NO_JOB);
  await deleteIssue(ref);
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" }, NO_JOB);
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "chi", state: "settled" }]);
});

test("a delegate that exits with its issue closed leaves it closed and returns it to the lead, so a new plan can retire it", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the theta widget");
  await a.delegates.apply(a.started("theta", "Build the theta widget"), NO_JOB);
  await closeByDelegate(ref, "mate-theta");
  await a.delegates.apply({ type: "exited", id: "theta", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "completed", "omp.status": "completed" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  await a.plan(["Lead step", "Build the eta widget"]);
  const retired = await show(ref);
  expect(retired.issue.status).toBe("closed");
  expect(retired.issue.metadata["todo.removed"]).toBe(true);
});

test("a refused delegate that exits leaves the closed issue of the delegate holding it alone", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omicron widget");
  await a.delegates.check(["Build the omicron widget"], "rho-call", undefined, NO_JOB);
  // Between the check and the start, another session's delegate takes the task: the holder refuses rho's assignment.
  await heldByAnotherDelegate(ref, "omicron");
  await a.delegates.apply(a.started("rho", "Build the omicron widget", { call: "rho-call" }), NO_JOB);
  expect(await a.delegate("rho").unassigned()).toContain("belongs to a delegate");
  await closeByDelegate(ref, "mate-omicron");
  await a.delegates.apply({ type: "exited", id: "rho", outcome: "failed" }, NO_JOB);
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-omicron", "omp.subagent_id": "omicron", "omp.status": "running" });
});

// A fork that reserved the source's task while it was free, before the source's own delegate of that name took it.
async function forkReserving(a: ReturnType<typeof lead>, text: string) {
  const f = lead({ entries: a.entries, id: a.id, fork: true });
  await f.view();
  await f.delegates.check([text], "fork-call", undefined, NO_JOB);
  return f;
}

test("a forked session's refused delegate with the same name leaves the source delegate's closed issue alone", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron2 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omicron2 widget");
  const f = await forkReserving(a, "Build the omicron2 widget");
  await a.delegates.apply(a.started("omicron2", "Build the omicron2 widget"), NO_JOB);
  await f.delegates.apply(f.started("omicron2", "Build the omicron2 widget", { teammate: "mate-omicron2-fork", call: "fork-call" }), NO_JOB);
  // The fork's delegate reached the refused state against this issue: it got no assignment.
  expect(await f.delegate("omicron2").assignment()).toBeUndefined();
  await closeByDelegate(ref, "mate-omicron2");
  await f.delegates.apply({ type: "exited", id: "omicron2", outcome: "failed" }, NO_JOB);
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-omicron2", "omp.subagent_id": "omicron2", "omp.session_id": a.id, "omp.status": "running" });
});

test("a forked session's refused delegate with the same name leaves the source delegate's open issue alone", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron3 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omicron3 widget");
  const f = await forkReserving(a, "Build the omicron3 widget");
  await a.delegates.apply(a.started("omicron3", "Build the omicron3 widget"), NO_JOB);
  await f.delegates.apply(f.started("omicron3", "Build the omicron3 widget", { teammate: "mate-omicron3-fork", call: "fork-call" }), NO_JOB);
  expect(await f.delegate("omicron3").assignment()).toBeUndefined();
  await f.delegates.apply({ type: "ranTool", id: "omicron3" }, NO_JOB);
  await f.delegates.apply({ type: "exited", id: "omicron3", outcome: "failed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.status).toBe("open");
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-omicron3", "omp.subagent_id": "omicron3", "omp.session_id": a.id, "omp.status": "running", "todo.status": "in_progress" });
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  expect(JSON.stringify(view.comments ?? [])).not.toContain("without closing its Kata issue");
});

test("a delegate that closes its issue as wontfix and exits leaves it abandoned and returned to the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget"), NO_JOB);
  await kata(["close", ref, "--wontfix", "--message", "Not needed: the sigma widget is covered by the existing module already.", "--teammate", "mate-sigma", "--json"]);
  await a.delegates.apply({ type: "exited", id: "sigma", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "abandoned" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a lead with no record of the delegate returns its closed plan item when a new plan replaces the list", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await refOf(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"), NO_JOB);
  await closeByDelegate(ref, "mate-tau");
  // The same session resumed: its plan is adopted again, but no record in memory holds the item.
  const b = lead({ entries: a.entries, id: a.id });
  await b.plan(["Lead step", "Build the upsilon widget"]);
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.removed": true, "omp.status": "ended", "todo.status": "completed" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a closed plan item whose delegate has not exited still refuses a new plan", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the phi widget");
  await a.delegates.apply(a.started("phi", "Build the phi widget"), NO_JOB);
  await closeByDelegate(ref, "mate-phi");
  await expectRejection(a.plan(["Lead step", "Build the psi widget"]), /belongs to a delegate/);
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-phi", "omp.subagent_id": "phi" });
});

test("starting a closed item a past delegate still marks reopens it on the first call", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi2 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the chi2 widget");
  await a.delegates.apply(a.started("chi2", "Build the chi2 widget"), NO_JOB);
  await closeByDelegate(ref, "mate-chi2");
  const b = lead({ entries: a.entries, id: a.id });
  const result = await b.core.todo.apply(b.ctx, "start", { task: "Build the chi2 widget" }, NO_JOB);
  expect(result.isError, result.content[0].text).toBeFalsy();
  const view = await show(ref);
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "in_progress" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});
