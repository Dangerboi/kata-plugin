import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { EVIDENCE, expectRejection, finishes, holdKata, MESSAGE } from "./kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// Delegate settle: handing back, rolling back, failed assignments, closed issues, and forks that share a delegate name.
const { kata, show, deleteIssue, labels, fault, lead, LEAD, taskOf, refOf, closeByDelegate, expectRolledBack, savedDelegates } = delegatesFixture();

for (const outcome of ["completed", "aborted"] as const) test(`a delegate that ran a tool and exits ${outcome} with its issue open hands it back: comment, needs-human, needs-review, task back to the lead`, async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gamma widget");
  await a.delegates.apply(a.started("gamma", "Build the gamma widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "gamma" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "gamma", outcome }, NO_JOB);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", "work.attention": "needs-human", "omp.status": outcome });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(JSON.stringify(view)).toContain(`${outcome} without closing its Kata issue`);
  expect(await a.delegated("Build the gamma widget")).toBe(false);
});

test("an issue the lead closes after a delegate handed it back loses the hand-back's flag, message and notify at the next todo call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma2 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gamma2 widget");
  await a.delegates.apply(a.started("gamma2", "Build the gamma2 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "gamma2" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "gamma2", outcome: "completed" }, NO_JOB);
  const handedBack = (await show(ref)).issue.metadata;
  expect(handedBack["work.attention"]).toBe("needs-human");
  expect(Object.keys(handedBack).filter(k => k.startsWith("notify."))).toHaveLength(1);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const view = await show(ref);
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok", "omp.status": "completed" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("the lead's own done on a handed-back item clears the hand-back's flag, message and notify in the same call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma4 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gamma4 widget");
  await a.delegates.apply(a.started("gamma4", "Build the gamma4 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "gamma4" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "gamma4", outcome: "completed" }, NO_JOB);
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toHaveLength(1);
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the gamma4 widget", message: MESSAGE, evidence: EVIDENCE }, NO_JOB);
  expect(done.isError).toBeUndefined();
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  expect(labels(view)).not.toContain("needs-review");
});

test("a failed write while tidying an older version's block leaves the status for a retry, with the flag and message already cleared", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sigma widget");
  for (const [key, value] of [["todo.status", "blocked"], ["work.attention", "stuck"], ["work.attention_msg", "Waiting on review"]]) await kata(["meta", "set", ref, key, value, "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  fault.failing = args => args[0] === "meta" && args[3] === "todo.status";
  await a.view();
  fault.failing = undefined;
  const partial = (await show(ref)).issue.metadata;
  expect(partial).toMatchObject({ "todo.status": "blocked", "work.attention": "ok" });
  expect(partial["work.attention_msg"]).toBeUndefined();
  await a.view();
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("completed");
});

test("a closed issue a dead delegate still marks is returned to the lead by the next plan read", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omega widget");
  for (const [key, value] of [["teammate", "mate-omega"], ["omp.subagent_id", "omega"], ["omp.session_id", a.id], ["omp.status", "running"]]) await kata(["meta", "set", ref, key, value, "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-omega", "--json"]);
  await a.view();
  const metadata = (await show(ref)).issue.metadata;
  expect(metadata["omp.subagent_id"]).toBeUndefined();
  expect(metadata).toMatchObject({ teammate: LEAD, "omp.status": "ended", "todo.status": "completed" });
});

test("a delegate told to leave its issue open whose issue the lead closed before the settle read it leaves no delegate keys on the closed issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi2 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the psi2 widget");
  await a.delegates.apply(a.started("psi2", "Build the psi2 widget. Leave the Kata issue open."), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "psi2" }, NO_JOB);
  let armed = false;
  fault.holding = async args => {
    if (args[0] === "meta" && args[3] === "omp.status") armed = true;
    else if (armed && args[0] === "show") { armed = false; await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "psi2", outcome: "completed" }, NO_JOB);
  fault.holding = undefined;
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a hand-back flag a person set on an issue the lead closes stays", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma3 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gamma3 widget");
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "Ask the user which API to keep.", "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect((await show(ref)).issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "needs-human", "work.attention_msg": "Ask the user which API to keep." });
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
  // Queued behind the held assignment, this call would never return.
  const returned = await finishes(a.delegates.apply({ type: "nextUse", id: "iota" }, NO_JOB));
  held.release();
  await Promise.all([first, second]);
  expect(returned).toBe(true);
  expect(await a.delegate("iota").assignment()).toContain((await taskOf(parent, "Build the iota widget")).short_id);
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
  let refused = 0;
  fault.failing = args => { const hit = args[0] === "meta" && args[1] === "unset" && args[3] === "omp.status"; if (hit) refused++; return hit; };
  await a.delegates.apply({ type: "exited", id: "iota", outcome: "ended" }, NO_JOB);
  expect(refused).toBeGreaterThan(0);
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

// A fork that reserved the source's task while it was free, before the source's own delegate of that name took it.
async function forkReserving(a: ReturnType<typeof lead>, text: string) {
  const f = lead({ entries: a.entries, id: a.id, fork: true });
  await f.view();
  await f.delegates.check([text], "fork-call", undefined, NO_JOB);
  return f;
}

for (const closed of [true, false]) test(`a forked session's refused delegate with the same name leaves the source delegate's ${closed ? "closed" : "open"} issue alone`, async () => {
  const name = closed ? "omicron2" : "omicron3", title = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([title, "Lead step"]);
  const ref = await refOf(parent, title);
  const f = await forkReserving(a, title);
  await a.delegates.apply(a.started(name, title), NO_JOB);
  await f.delegates.apply(f.started(name, title, { teammate: `mate-${name}-fork`, call: "fork-call" }), NO_JOB);
  expect(await f.delegate(name).assignment()).toBeUndefined();
  if (closed) await closeByDelegate(ref, `mate-${name}`);
  else await f.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await f.delegates.apply({ type: "exited", id: name, outcome: "failed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.status).toBe(closed ? "closed" : "open");
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: `mate-${name}`, "omp.subagent_id": name, "omp.session_id": a.id, "omp.status": "running", ...(closed ? {} : { "todo.status": "in_progress" }) });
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

test("the turn-end reminder lists a task whose delegate handed it back while the turn end waited", async () => {
  const a = lead(); await a.plan(["Build the zeta widget"]);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "zeta" }, NO_JOB);
  // The hand back's writes fail, so it is still queued when the turn ends; the plan the turn end reads still shows the task delegated.
  fault.failing = args => ["label", "comment", "meta", "notify"].includes(args[0]);
  await a.delegates.apply({ type: "exited", id: "zeta", outcome: "aborted" }, NO_JOB);
  fault.failing = undefined;
  expect(await a.core.session.stop(a.ctx, [])).toContain("Build the zeta widget");
});

test("a delegate's archive id stays on its issue through the hand back and a close, and kata list finds the issue by it", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Build the psi widget", "Lead step"]);
  const chi = await refOf(parent, "Build the chi widget"), psi = await refOf(parent, "Build the psi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget", { archiveId: "omp:chi-header" }), NO_JOB);
  await a.delegates.apply(a.started("psi", "Build the psi widget", { archiveId: "omp:psi-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "chi" }, NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "psi" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" }, NO_JOB);
  await closeByDelegate(psi, "mate-psi");
  await a.delegates.apply({ type: "exited", id: "psi", outcome: "completed" }, NO_JOB);
  const handedBack = (await show(chi)).issue, closed = (await show(psi)).issue;
  expect(handedBack.metadata["omp.subagent_id"]).toBeUndefined();
  expect(handedBack.metadata["omp.delegate_session_id"]).toBe("omp:chi-header");
  expect(closed.status).toBe("closed");
  expect(closed.metadata["omp.delegate_session_id"]).toBe("omp:psi-header");
  const found = (await kata(["list", "--status", "all", "--meta", "omp.delegate_session_id=omp:psi-header", "--json"])).issues;
  expect(found.map((i: any) => i.short_id)).toEqual([closed.short_id]);
});

test("a rolled back assignment unsets the archive key it wrote, or restores the value it found", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Build the alef widget", "Lead step"]);
  const omega = await refOf(parent, "Build the omega widget"), alef = await refOf(parent, "Build the alef widget");
  await kata(["meta", "set", alef, "omp.delegate_session_id", "omp:earlier", "--json"]);
  const before = await show(omega);
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-header" }), NO_JOB);
  await a.delegates.apply(a.started("alef", "Build the alef widget", { archiveId: "omp:alef-header" }), NO_JOB);
  expect((await show(omega)).issue.metadata["omp.delegate_session_id"]).toBe("omp:omega-header");
  await a.delegates.apply({ type: "exited", id: "omega", outcome: "ended" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "alef", outcome: "ended" }, NO_JOB);
  expectRolledBack(await show(omega), before);
  expect((await show(alef)).issue.metadata["omp.delegate_session_id"]).toBe("omp:earlier");
  expect((await show(alef)).issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("an archive id that arrives after the delegate closed its issue is written to the closed issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the beth widget", "Lead step"]);
  const ref = await refOf(parent, "Build the beth widget");
  await a.delegates.apply(a.started("beth", "Build the beth widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "beth" }, NO_JOB);
  await closeByDelegate(ref, "mate-beth");
  await a.delegates.apply({ type: "archived", id: "beth", archiveId: "omp:beth-header" }, NO_JOB);
  expect((await show(ref)).issue).toMatchObject({ status: "closed", metadata: { "omp.delegate_session_id": "omp:beth-header" } });
});

test("a failed archive write never blocks the assignment or the settle", async () => {
  const a = lead(); const parent = await a.plan(["Build the gimel widget", "Lead step"]);
  const ref = await refOf(parent, "Build the gimel widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set" && args[3] === "omp.delegate_session_id";
  await a.delegates.apply(a.started("gimel", "Build the gimel widget", { archiveId: "omp:gimel-header" }), NO_JOB);
  expect((await show(ref)).issue.metadata).toMatchObject({ "omp.subagent_id": "gimel", "todo.status": "in_progress" });
  await a.delegates.apply({ type: "ranTool", id: "gimel" }, NO_JOB);
  await closeByDelegate(ref, "mate-gimel");
  await a.delegates.apply({ type: "exited", id: "gimel", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(view.issue.metadata["omp.delegate_session_id"]).toBeUndefined();
});

test("an archive id whose write failed at the assignment is written at the settle", async () => {
  const a = lead(); const parent = await a.plan(["Build the daleth widget", "Lead step"]);
  const ref = await refOf(parent, "Build the daleth widget");
  fault.failing = args => args[0] === "meta" && args[1] === "set" && args[3] === "omp.delegate_session_id";
  await a.delegates.apply(a.started("daleth", "Build the daleth widget", { archiveId: "omp:daleth-header" }), NO_JOB);
  expect((await show(ref)).issue.metadata["omp.delegate_session_id"]).toBeUndefined();
  fault.failing = undefined;
  await a.delegates.apply({ type: "ranTool", id: "daleth" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "daleth", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.metadata["omp.delegate_session_id"]).toBe("omp:daleth-header");
  expect(view.issue.metadata["omp.status"]).toBe("completed");
});
