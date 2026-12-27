import { expect, test } from "bun:test";
import type { Delegates } from "../../core/delegates";
import { EVIDENCE, expectRejection, finishes, holdKata, memoryDelegateStore, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys, META, sessionParentKeys } from "../../core/model";
import { findingLines, settled, todoText } from "./delegates-findings-helpers";
import { strandedAttention } from "../../core/delegate-text";
import { NO_JOB } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import { owes } from "../../core/saved-state";

// Delegate settle: handing back, rolling back, failed assignments, closed issues, and forks that share a delegate name.
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");
const { kata, show, run, deleteIssue, labels, fault, lead, LEAD, taskOf, childRef, closeByDelegate, expectRolledBack, resume, reportsOf, heldByAnotherDelegate, sessionParents, withSnapshot, latestSnapshot } = delegatesFixture();

for (const outcome of ["completed", "aborted"] as const) test(`a delegate that ran a tool and exits ${outcome} with its issue open hands it back: comment, needs-human, needs-review, task back to the lead`, async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma widget");
  await a.delegates.apply(a.started("gamma", "Build the gamma widget"));
  await a.delegates.apply({ type: "ranTool", id: "gamma" });
  await a.delegates.apply({ type: "exited", id: "gamma", outcome });
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", "work.attention": "needs-human", [DELEGATE.status]: outcome });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(JSON.stringify(view)).toContain(`${outcome} without closing its Kata issue`);
  expect(await a.delegated("Build the gamma widget")).toBe(false);
});

test("a failed write while tidying an older version's block leaves the status for a retry, with the flag and message already cleared", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sigma widget");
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
  const ref = await childRef(parent, "Build the omega widget");
  for (const [key, value] of [["teammate", "mate-omega"], [DELEGATE.subagent, "omega"], [SESSION.session, a.id], [DELEGATE.status, "running"]]) await kata(["meta", "set", ref, key, value, "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-omega", "--json"]);
  await a.view();
  const metadata = (await show(ref)).issue.metadata;
  expect(metadata[DELEGATE.subagent]).toBeUndefined();
  expect(metadata).toMatchObject({ teammate: LEAD, [DELEGATE.status]: "ended", "todo.status": "completed" });
});

test("a delegate told to leave its issue open whose issue the lead closed before the settle read it leaves no delegate keys on the closed issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the psi2 widget");
  await a.delegates.apply(a.started("psi2", "Build the psi2 widget. Leave the Kata issue open."));
  await a.delegates.apply({ type: "ranTool", id: "psi2" });
  let armed = false;
  fault.holding = async args => {
    if (args[0] === "meta" && args[3] === DELEGATE.status) armed = true;
    else if (armed && args[0] === "show") { armed = false; await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "psi2", outcome: "completed" });
  fault.holding = undefined;
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a hand-back flag a person set on an issue the lead closes stays", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma3 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma3 widget");
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "Ask the user which API to keep.", "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect((await show(ref)).issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "needs-human", "work.attention_msg": "Ask the user which API to keep." });
});

test("a delegate that exits having run no tool has its assignment rolled back, with no needs-review", async () => {
  const a = lead(); const parent = await a.plan(["Build the delta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the delta widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("delta", "Build the delta widget"));
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("delta");
  await a.delegates.apply({ type: "exited", id: "delta", outcome: "ended" });
  expectRolledBack(await show(ref), before);
  expect(await a.delegated("Build the delta widget")).toBe(false);
});

test("a failed assignment is a named state; the delegate's next use retries it", async () => {
  const a = lead(); const parent = await a.plan(["Build the zeta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the zeta widget");
  const delegate = a.delegate("zeta");
  fault.failing = args => args[0] === "meta" && args[3] === DELEGATE.subagent;
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  expect(await delegate.assignment()).toBeUndefined();
  expect(await delegate.unassigned()).toContain("delegation service permission denied");
  expect(await a.delegated("Build the zeta widget")).toBe(true);
  fault.failing = undefined;
  await a.delegates.retryAssignment("zeta", { wake: false });
  expect(await delegate.assignment()).toContain(ref);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("zeta");
});

test("a delegate's next use waits for its own assignment, not for the ones queued behind it", async () => {
  const a = lead(); const parent = await a.plan(["Build the iota widget", "Build the kappa gadget"]);
  const later = await taskOf(parent, "Build the kappa gadget");
  const held = holdKata(args => args.some(arg => arg.includes(later.short_id)));
  fault.holding = held.before;
  const first = a.delegates.apply(a.started("iota", "Build the iota widget"));
  const second = a.delegates.apply(a.started("kappa-gadget", "Build the kappa gadget"));
  // Queued behind the held assignment, this call would never return.
  const returned = await finishes(a.delegates.retryAssignment("iota", { wake: false }));
  held.release();
  await Promise.all([first, second]);
  expect(returned).toBe(true);
  expect(await a.delegate("iota").assignment()).toContain((await taskOf(parent, "Build the iota widget")).short_id);
});

test("a next use that joins a still-queued assignment retries it once if that attempt fails", async () => {
  const a = lead(); const parent = await a.plan(["Build the lambda widget", "Lead step"]);
  const task = await taskOf(parent, "Build the lambda widget");
  let failures = 1;
  fault.failing = args => args[0] === "meta" && args[3] === DELEGATE.subagent && failures-- > 0;
  const start = a.delegates.apply(a.started("lambda", "Build the lambda widget"));
  await a.delegates.retryAssignment("lambda", { wake: false });
  await start;
  expect(await a.delegate("lambda").assignment()).toContain(task.short_id);
});

test("a delegate whose assignment failed is handed back when it exits, even with no tool run", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the eta widget");
  fault.failing = args => args[0] === "meta" && args[3] === DELEGATE.subagent;
  await a.delegates.apply(a.started("eta", "Build the eta widget"));
  fault.failing = args => args[0] === "label";
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" });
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
  const ref = await childRef(parent, "Build the iota widget");
  await a.delegates.apply(a.started("iota", "Build the iota widget"));
  let refused = 0;
  fault.failing = args => { const hit = args[0] === "meta" && args[1] === "unset" && args[3] === DELEGATE.status; if (hit) refused++; return hit; };
  await a.delegates.apply({ type: "exited", id: "iota", outcome: "ended" });
  expect(refused).toBeGreaterThan(0);
  expect(await a.delegated("Build the iota widget")).toBe(true);
  fault.failing = undefined;
  await a.view();
  const view = await show(ref);
  expect(await a.delegated("Build the iota widget")).toBe(false);
  for (const key of [DELEGATE.subagent, SESSION.session, DELEGATE.status, DELEGATE.parentAgent]) expect(view.issue.metadata[key]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a write between the hand back's read and its status write is refused, and the next settle finishes the hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  await a.delegates.apply({ type: "ranTool", id: "tau" });
  let written = false;
  fault.holding = async args => { if (args[0] === "meta" && args[3] === "todo.status" && !written) { written = true; await kata(["meta", "set", ref, "note", "a person's write", "--json"]); } };
  await a.delegates.apply({ type: "exited", id: "tau", outcome: "completed" });
  fault.holding = undefined;
  expect(written).toBe(true);
  const refused = (await show(ref)).issue;
  expect(refused.metadata).toMatchObject({ teammate: "mate-tau", [DELEGATE.subagent]: "tau" });
  expect(refused.metadata["todo.status"]).not.toBe("pending");
  expect(a.core.session.owes()).toBe(true);
  await a.view();
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", note: "a person's write" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a resumed delegate whose settle never finished keeps its issue instead of handing it back mid-work", async () => {
  const a = lead(); const parent = await a.plan(["Build the kappa widget", "Lead step"]);
  const ref = await childRef(parent, "Build the kappa widget");
  await a.delegates.apply(a.started("kappa", "Build the kappa widget"));
  fault.failing = args => args[0] === "meta" && args[3] === "todo.status";
  await a.delegates.apply({ type: "exited", id: "kappa", outcome: "ended" });
  fault.failing = undefined;
  await a.delegates.retryAssignment("kappa", { wake: false });
  await a.view();
  const view = await show(ref);
  expect(view.issue.metadata[DELEGATE.subagent]).toBe("kappa");
  expect(view.issue.metadata.teammate).toBe("mate-kappa");
  expect(await a.delegated("Build the kappa widget")).toBe(true);
});
test("a delegate whose issue was deleted settles instead of waiting forever", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget"));
  await a.delegates.apply({ type: "ranTool", id: "chi" });
  await deleteIssue(ref);
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" });
  expect(settled(a, "chi")).toBe(true);
});

test("a delegate that exits with its issue closed leaves it closed and returns it to the lead, so a new plan can retire it", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the theta widget");
  await a.delegates.apply(a.started("theta", "Build the theta widget"));
  await closeByDelegate(ref, "mate-theta");
  await a.delegates.apply({ type: "exited", id: "theta", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "completed", [DELEGATE.status]: "completed" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  await a.plan(["Lead step", "Build the eta widget"]);
  const retired = await show(ref);
  expect(retired.issue.status).toBe("closed");
  expect(retired.issue.metadata["todo.removed"]).toBe(true);
});

// A fork that reserved the source's task while it was free, before the source's own delegate of that name took it.
async function forkReserving(a: ReturnType<typeof lead>, text: string) {
  const f = lead({ entries: a.entries, id: a.id, fork: true });
  await f.view();
  await f.delegates.check([text], "fork-call", undefined);
  return f;
}

for (const closed of [true, false]) test(`a forked session's refused delegate with the same name leaves the source delegate's ${closed ? "closed" : "open"} issue alone`, async () => {
  const name = closed ? "omicron2" : "omicron3", title = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([title, "Lead step"]);
  const ref = await childRef(parent, title);
  const f = await forkReserving(a, title);
  await a.delegates.apply(a.started(name, title));
  await f.delegates.apply(f.started(name, title, { teammate: `mate-${name}-fork`, call: "fork-call" }));
  expect(await f.delegate(name).assignment()).toBeUndefined();
  if (closed) await closeByDelegate(ref, `mate-${name}`);
  else await f.delegates.apply({ type: "ranTool", id: name });
  await f.delegates.apply({ type: "exited", id: name, outcome: "failed" });
  const view = await show(ref);
  expect(view.issue.status).toBe(closed ? "closed" : "open");
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: `mate-${name}`, [DELEGATE.subagent]: name, [SESSION.session]: a.id, [DELEGATE.status]: "running", ...(closed ? {} : { "todo.status": "in_progress" }) });
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  expect(JSON.stringify(view.comments ?? [])).not.toContain("without closing its Kata issue");
});

test("a delegate that closes its issue as wontfix and exits leaves it abandoned and returned to the lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget"));
  await kata(["close", ref, "--wontfix", "--message", "Not needed: the sigma widget is covered by the existing module already.", "--teammate", "mate-sigma", "--json"]);
  await a.delegates.apply({ type: "exited", id: "sigma", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "abandoned" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a lead with no record of the delegate returns its closed plan item when a new plan replaces the list", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  await closeByDelegate(ref, "mate-tau");
  // The same session resumed: its plan is adopted again, but no record in memory holds the item.
  const b = lead({ entries: a.entries, id: a.id });
  await b.plan(["Lead step", "Build the upsilon widget"]);
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.removed": true, [DELEGATE.status]: "ended", "todo.status": "completed" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a closed plan item whose delegate has not exited still refuses a new plan", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the phi widget");
  await a.delegates.apply(a.started("phi", "Build the phi widget"));
  await closeByDelegate(ref, "mate-phi");
  await expectRejection(a.plan(["Lead step", "Build the psi widget"]), /belongs to a delegate/);
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-phi", [DELEGATE.subagent]: "phi" });
});

test("starting a closed item a past delegate still marks reopens it on the first call", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi2 widget");
  await a.delegates.apply(a.started("chi2", "Build the chi2 widget"));
  await closeByDelegate(ref, "mate-chi2");
  const b = lead({ entries: a.entries, id: a.id });
  const result = await b.core.todo.apply(b.ctx, "start", { task: "Build the chi2 widget" });
  expect(result.failed, result.text).toBeFalsy();
  const view = await show(ref);
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "in_progress" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("the turn-end reminder lists a task whose delegate handed it back while the turn end waited", async () => {
  const a = lead(); await a.plan(["Build the zeta widget"]);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  await a.delegates.apply({ type: "ranTool", id: "zeta" });
  // The hand back's writes fail, so it is still queued when the turn ends; the plan the turn end reads still shows the task delegated.
  fault.failing = args => ["label", "comment", "meta", "notify"].includes(args[0]);
  await a.delegates.apply({ type: "exited", id: "zeta", outcome: "aborted" });
  fault.failing = undefined;
  expect(await a.core.session.stop(a.ctx, [])).toContain("Build the zeta widget");
});

test("returning a closed issue unsets this host's delegate key and leaves the key of another host's running delegate", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omega2 widget");
  for (const [key, value] of [["teammate", "mate-omega2"], [DELEGATE.subagent, "omega2"], [SESSION.session, a.id], [DELEGATE.status, "running"], ["claude-code.subagent_id", "other-host-agent"]]) await kata(["meta", "set", ref, key, value, "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-omega2", "--json"]);
  await a.view();
  const metadata = (await show(ref)).issue.metadata;
  expect(metadata[DELEGATE.subagent]).toBeUndefined();
  expect(metadata["claude-code.subagent_id"]).toBe("other-host-agent");
});

test("a delegate with a very long name that exits without closing is handed back with a message a later close recognises and clears", async () => {
  const name = `fz3-${"n".repeat(500)}`;
  const a = lead(); const parent = await a.plan(["Build the fz3 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the fz3 widget");
  await a.delegates.apply(a.started(name, "Build the fz3 widget"));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const metadata = (await show(ref)).issue.metadata;
  expect(metadata["work.attention"]).toBe("ok");
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

// A run of `name` on `text` that used a tool and ended without closing its issue.
async function worked(a: ReturnType<typeof lead>, name: string, text: string, report: string, during?: () => Promise<unknown>) {
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  await during?.();
  await a.delegates.apply({ type: "reported", id: name, text: report });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
}
const bodies = async (ref: string) => ((await show(ref)).comments ?? []).map((c: { body: string }) => c.body) as string[];

for (const [value, message] of [["needs-human", "Which API do I keep?"], ["stuck", "The fixture server never starts."], ["needs-human", undefined]] as const) test(`a ${value} flag the subagent set itself${message ? "" : " with no message"} survives the hand back, which still adds the comment, label and notice`, async () => {
  const text = `Build the own-${value}-${message ? "said" : "bare"} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "own", text, "I need an answer first.", async () => {
    await kata(["meta", "set", ref, "work.attention", value, "--json"]);
    if (message) await kata(["meta", "set", ref, "work.attention_msg", message, "--json"]);
    const own = a.delegate("own");
    await own.shell(`kata meta set ${ref} work.attention ${value}`);
    if (message) await own.shell(`kata meta set ${ref} work.attention_msg "${message}"`);
  });
  const view = await show(ref);
  expect(view.issue.metadata["work.attention"]).toBe(value);
  expect(view.issue.metadata["work.attention_msg"]).toBe(message);
  expect(labels(view)).toContain("needs-review");
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toHaveLength(1);
  expect((await bodies(ref)).join("\n")).toContain("I need an answer first.");
  // A later run that works takes the hand back's label off.
  await a.delegates.apply(a.started("own", text));
  await a.delegates.apply({ type: "ranTool", id: "own" });
  expect(labels(await show(ref))).not.toContain("needs-review");
});

// Claude Code, OpenCode and dsh report no result of a subagent's command to the core: the route before it is all they share.
test("a flag a subagent's routed command sets is its own, so its follow-up takes it off", async () => {
  const text = "Build the routed-flag widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "routed", text, "I need an answer first.", async () => {
    await a.delegate("routed").route(`kata meta set ${ref} work.attention needs-human`);
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  });
  await a.delegates.apply(a.started("routed", text));
  await a.delegates.apply({ type: "ranTool", id: "routed" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
});

test("a flag a follow-up sets while its old marks are still coming off stays its own", async () => {
  const text = "Build the overlapping-flag widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  const ask = () => a.delegate("overlap").route(`kata meta set ${ref} work.attention needs-human`);
  const answered = () => kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await worked(a, "overlap", text, "I need an answer first.");
  await a.delegates.apply(a.started("overlap", text));
  let asked: Promise<unknown> | undefined;
  fault.holding = async args => { if (args[0] === "label" && args[1] === "rm") asked ??= ask(); };
  await a.delegates.apply({ type: "ranTool", id: "overlap" });
  fault.holding = undefined;
  await asked;
  await answered();
  await a.delegates.apply({ type: "exited", id: "overlap", outcome: "completed" });
  await a.delegates.apply(a.started("overlap", text));
  await a.delegates.apply({ type: "ranTool", id: "overlap" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
});

// Asking again with the text already there writes nothing in Kata, so only the plugin's own note of it can keep the question.
// The third point asks with the message alone: a flag set again after its write landed is a write of its own.
for (const [when, slug, key, value, at] of [
  ["between the label removal and the flag write", "between", "work.attention", "needs-human", (args: string[]) => args[1] === "unset" && args[3] === META.handedBack],
  ["while the flag write is on its way", "flag-write", "work.attention", "needs-human", (args: string[]) => args[1] === "set" && args[3] === META.attention],
  ["while the message removal is on its way", "message-write", "work.attention_msg", "Which API do I keep?", (args: string[]) => args[1] === "unset" && args[3] === META.attentionMsg],
] as const) test(`a question the follow-up asks again ${when} stands`, async () => {
  const text = `Build the reasked-${slug} widget`, name = `reask-${slug}`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  const ask = async (k: string, v: string) => {
    await a.delegate(name).route(`kata meta set ${ref} ${k} "${v}"`);
    await kata(["meta", "set", ref, k, v, "--json"]);
  };
  await worked(a, name, text, "I need an answer first.", async () => {
    await ask("work.attention", "needs-human");
    await ask("work.attention_msg", "Which API do I keep?");
  });
  await a.delegates.apply(a.started(name, text));
  let asked = false;
  fault.holding = async args => { if (!asked && args[0] === "meta" && at(args)) { asked = true; await ask(key, value); } };
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.holding = undefined;
  expect(asked).toBe(true);
  expect((await show(ref)).issue.metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" });
});

// Only the result shows that the server is Kata's and that the call set anything.
for (const [slug, noted, result] of [
  ["its own", true, (ref: string) => ({ structuredContent: { changed: true, issue: { ref, qualified_ref: ref }, project: { name: ref.split("#")[0] } } })],
  ["refused", false, () => ({ isError: true, content: [{ type: "text", text: "revision conflict" }] })],
  ["another server's", false, () => ({ structuredContent: { ok: true } })],
] as const) test(`a flag set through a set_metadata call that is ${slug} ${noted ? "comes off" : "stays"} at the follow-up`, async () => {
  const text = `Build the mcp-flag widget, ${slug}`, name = `tooled-${slug.replace(/\W+/g, "-")}`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, name, text, "I need an answer first.", async () => {
    const input = { ref, patch: { "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" } };
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
    await kata(["meta", "set", ref, "work.attention_msg", "Which API do I keep?", "--json"]);
    a.core.mcp.learn("mcp__kata__kata_set_metadata", { input, ...result(ref) }, { ctx: undefined, delegate: name });
  });
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  const { metadata } = (await show(ref)).issue;
  expect(metadata["work.attention"]).toBe(noted ? "ok" : "needs-human");
  expect(metadata["work.attention_msg"]).toBe(noted ? undefined : "Which API do I keep?");
});

// A first run that asked a question and ended, and its follow-up started, its prompt ending in `tail`.
async function askedAndResumed(slug: string, tail = "") {
  const text = `Build the owed-${slug} widget`, name = `owed-${slug}`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  const ask = async (k: string, v: string) => {
    await a.delegate(name).route(`kata meta set ${ref} ${k} "${v}"`);
    await kata(["meta", "set", ref, k, v, "--json"]);
  };
  await worked(a, name, text, "I need an answer first.", async () => {
    await ask("work.attention", "needs-human");
    await ask("work.attention_msg", "Which API do I keep?");
  });
  await a.delegates.apply(a.started(name, `${text}${tail}`));
  return { a, name, ref, ask, text, metadata: async () => (await show(ref)).issue.metadata };
}
const asked = { "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" };

test("a question asked again while the follow-up's clear waits its turn stands", async () => {
  const { a, name, ref, metadata } = await askedAndResumed("queued");
  const cleared = a.delegates.apply({ type: "ranTool", id: name });
  a.delegates.noteFlagSet(undefined, name, { ref, key: "attention", value: "needs-human" });
  await cleared;
  expect(await metadata()).toMatchObject(asked);
});

test("a write-back refused for a moved revision is made on a fresh read", async () => {
  const { a, name, ask, metadata } = await askedAndResumed("moved");
  let done = false;
  // The message removal commits and the run writes its message again before the plugin hears of the removal.
  fault.refuse = async (args, opts) => {
    if (done || !(args[0] === "meta" && args[1] === "unset" && args[3] === META.attentionMsg)) return undefined;
    done = true;
    const out = await run(args, opts.cwd);
    await ask("work.attention_msg", "Which API do I keep?");
    return out;
  };
  await a.delegates.apply({ type: "ranTool", id: name });
  expect(await metadata()).toMatchObject(asked);
});

for (const withdrawn of [false, true]) test(`a write-back an outage stopped ${withdrawn ? "leaves alone what the run has removed since" : "is made by a later settle"}`, async () => {
  const slug = withdrawn ? "withdrawn" : "outage";
  const { a, name, ref, ask, metadata } = await askedAndResumed(slug);
  let done = false;
  fault.holding = async args => { if (!done && args[0] === "meta" && args[1] === "unset" && args[3] === META.attentionMsg) { done = true; await ask("work.attention_msg", "Which API do I keep?"); } };
  fault.unreachable = args => args[0] === "meta" && args[1] === "set" && (args[3] === META.attentionMsg || (args[3] === META.attention && !!args[4]?.includes("needs-human")));
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.holding = fault.unreachable = undefined;
  expect((await metadata())["work.attention_msg"]).toBeUndefined();
  if (withdrawn) await a.delegate(name).route(`kata meta unset ${ref} work.attention_msg`);
  await a.core.session.settle(a.ctx);
  expect((await metadata())["work.attention"]).toBe("needs-human");
  expect((await metadata())["work.attention_msg"]).toBe(withdrawn ? undefined : "Which API do I keep?");
});

// The run asks again while the clear removes the message, so the clear owes the question back.
const askDuringClear = (again: () => Promise<unknown>) => {
  let done = false;
  fault.holding = async args => { if (!done && args[0] === "meta" && args[1] === "unset" && args[3] === META.attentionMsg) { done = true; await again(); } };
};

test("a write-back of a value Kata refuses puts back the flag the clear lowered, as the run's own", async () => {
  const { a, name, ref, text, metadata } = await askedAndResumed("refused-value");
  // Only the plugin's note: Kata refuses the command itself.
  askDuringClear(() => a.delegate(name).route(`kata meta set ${ref} work.attention blocked`));
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.holding = undefined;
  expect(await metadata()).toMatchObject(asked);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  expect((await metadata())["work.attention"]).toBe("ok");
});

for (const [code, lasting] of [["invalid_metadata_value", true], ["access_unavailable", false]] as const) test(`a write-back refused with ${code} is ${lasting ? "dropped" : "made by a later settle"}`, async () => {
  const { a, name, ask, metadata } = await askedAndResumed(code.replaceAll("_", "-"));
  askDuringClear(() => ask("work.attention_msg", "Which API do I keep?"));
  fault.refuse = args => args[0] === "meta" && args[1] === "set" && args[3] === META.attention && args[4]?.includes("needs-human") ? { code: lasting ? 3 : 1, stdout: "", stderr: JSON.stringify({ error: { code, message: "refused" } }) } : undefined;
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.holding = fault.refuse = undefined;
  await a.core.session.settle(a.ctx);
  expect((await metadata())["work.attention"]).toBe(lasting ? "ok" : "needs-human");
});

// The clear's write-back and the settle's own both fail, so the exit's flag write is what is left to carry the question.
for (const [key, value, tail] of [
  [META.attentionMsg, "Which API", ""],
  [META.attention, "needs-human", ""],
  [META.attention, "needs-human", ". Leave the Kata issue open."],
] as const) test(`an exit that still owes the ${key} write-back raises the run's own question${tail && " though told to leave the issue open"}`, async () => {
  const { a, name, metadata, ask } = await askedAndResumed(`carried-${key.replace(/\W+/g, "-")}${tail && "-open"}`, tail);
  askDuringClear(() => ask("work.attention_msg", "Which API do I keep?"));
  let failures = 2;
  fault.unreachable = args => args[0] === "meta" && args[1] === "set" && args[3] === key && !!args[4]?.includes(value) && failures-- > 0;
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  expect(await metadata()).toMatchObject(asked);
});

test("a follow-up that runs on across a restart takes off the flag its earlier run set", async () => {
  const text = "Build the reloaded-flag widget", name = "reloaded";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegate(name).route(`kata meta set ${ref} work.attention needs-human`);
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  // The exit is saved, and nothing settles it before the process ends.
  fault.unreachable = () => true;
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  fault.unreachable = undefined;
  const b = await resume(a, { live: [name] });
  await b.core.session.settle(b.ctx);
  await b.delegates.apply({ type: "ranTool", id: name });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
});

test("a question asked while the follow-up's wake is still queued stands", async () => {
  const text = "Build the early-flag widget", name = "early";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, name, text, "Done for now.");
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let holding = true;
  fault.holding = async () => { if (holding) await held; };
  const slow = a.core.session.settle(a.ctx), started = a.delegates.apply(a.started(name, text)), used = a.delegates.apply({ type: "ranTool", id: name });
  a.delegates.noteFlagSet(undefined, name, { ref, key: "attention", value: "needs-human" });
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  holding = false; release();
  await Promise.all([slow, started, used]);
  await a.core.session.settle(a.ctx);
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
});

// A run handed back, and Kata held before its follow-up starts: `during` reports what happens meanwhile, all of it before Kata answers again.
async function heldFollowUp(name: string, during: (a: ReturnType<typeof lead>, ref: string) => Promise<unknown>[]) {
  const text = `Build the ${name}-run widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, name, text, "Done for now.");
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  let holding = true;
  fault.holding = async () => { if (holding) await held; };
  const slow = a.core.session.settle(a.ctx), reported = [a.delegates.apply(a.started(name, text)), ...during(a, ref)];
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  holding = false; release();
  await Promise.all([slow, ...reported]);
  await a.core.session.settle(a.ctx);
  fault.holding = undefined;
  return show(ref);
}

for (const report of ["Second words.", undefined]) test(`a third run keeps its item and its question when the whole second run${report ? "" : ", with no report,"} fell inside its own slow start`, async () => {
  const name = report ? "third" : "third-silent";
  const { issue } = await heldFollowUp(name, (a, ref) => {
    const events = [a.delegates.apply({ type: "ranTool", id: name }), a.delegates.exit(name, { outcome: "completed", report }), a.delegates.start({ id: name, sessionId: name, leadSessionId: a.id, text: "Go on." }), a.delegates.used(name)];
    a.delegates.noteFlagSet(undefined, name, { ref, key: "attention", value: "needs-human" });
    return events;
  });
  expect(issue.metadata.teammate).not.toBe(LEAD);
  expect(issue.metadata["work.attention"]).toBe("needs-human");
});

for (const via of ["woken", "retryAssignment"] as const) test(`a run reported by \`${via}\` that ends inside its own slow start is handed back`, async () => {
  const name = `ended-${via.toLowerCase()}`;
  const view = await heldFollowUp(name, (a, ref) => {
    const events = [a.delegates[via](name), a.delegates.apply({ type: "ranTool", id: name })];
    a.delegates.noteFlagSet(undefined, name, { ref, key: "attention", value: "needs-human" });
    return [...events, a.delegates.apply({ type: "reported", id: name, text: "Which API do I keep?" }), a.delegates.apply({ type: "exited", id: name, outcome: "completed" })];
  });
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  expect(await bodies(view.issue.qualified_id ?? view.issue.short_id)).toContainEqual(expect.stringContaining("Which API do I keep?"));
});

test("a run that `woken` reports and that ends behind the slow start of the run before it is handed back with its report", async () => {
  const name = "thrice";
  const view = await heldFollowUp(name, a => [
    a.delegates.exit(name, { outcome: "failed", report: "Second words." }), a.delegates.woken(name), a.delegates.exit(name, { outcome: "failed", report: "Third words." }),
  ]);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect((await bodies(view.issue.qualified_id ?? view.issue.short_id)).join("\n")).toMatch(/Second words\.[^]*Third words\./);
});

for (const next of [undefined, "woken", "start"] as const) test(`a run that ends for good after its idle turn was settled, and before its wake ran, ${next ? `leaves the item to the run \`${next}\` reports next` : "is handed back with its report"}`, async () => {
  const text = "Build the background widget", other = "Build the neighbour widget";
  const a = lead(); const parent = await a.plan([text, other, "Lead step"]);
  const ref = await childRef(parent, text), otherRef = await childRef(parent, other);
  for (const [name, task] of [["background", text], ["neighbour", other]] as const) {
    await a.delegates.apply(a.started(name, task));
    await a.delegates.apply({ type: "ranTool", id: name });
  }
  const first = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  // The drain waits before its first call, then again at the neighbour's, once the idle turn is settled.
  fault.holding = async args => { await first.promise; if (args.includes(otherRef)) { reached.resolve(); await second.promise; } };
  const events = [a.delegates.exit("background", { outcome: "completed", waiting: true, report: "Waiting for the build." }), a.delegates.exit("neighbour", { outcome: "completed", report: "Neighbour done." }), a.delegates.woken("background")];
  first.resolve();
  await reached.promise;
  events.push(a.delegates.exit("background", { outcome: "completed", report: "The build passed." }));
  if (next === "woken") events.push(a.delegates.woken("background"));
  if (next === "start") events.push(a.delegates.start({ id: "background", sessionId: "background", leadSessionId: a.id, text: "Go on." }));
  second.resolve();
  await Promise.all(events);
  fault.holding = undefined;
  if (next) {
    expect((await show(ref)).issue.metadata.teammate).not.toBe(LEAD);
    await a.delegates.exit("background", { outcome: "completed", report: "Nothing to add." });
    expect((await bodies(ref)).join("\n")).toContain("Nothing to add.");
  }
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect((await bodies(ref)).join("\n")).toContain("The build passed.");
});

test("a tool a run uses before the host could wake it counts for that run", async () => {
  const text = "Build the eager widget", name = "eager";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  const held = holdKata();
  fault.holding = held.before;
  const earlier = a.delegates.exit(name, { outcome: "completed", report: "First words." });
  await held.entered;
  a.delegates.begins(name);
  const used = a.delegates.used(name);
  held.release(); fault.holding = undefined;
  await Promise.all([earlier, used]);
  await a.delegates.woken(name);
  await a.delegates.exit(name, { outcome: "completed", report: "Second words." });
  // Not rolled back, as the end of a run that used no tool is.
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a question a follow-up's first tool asks stays when another process assigns the follow-up later", async () => {
  const text = "Build the relayed-flag widget", name = "relayed";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, name, text, "Done for now.");
  fault.unreachable = () => true;
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.unreachable = undefined;
  await a.delegate(name).route(`kata meta set ${ref} work.attention needs-human`);
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await a.core.session.settle(a.ctx);
  const b = await resume(a, { live: [name] });
  await b.delegates.retryAssignment(name);
  await b.core.session.settle(b.ctx);
  const { labels: left, issue } = await show(ref);
  expect(left.map((l: { label: string }) => l.label)).not.toContain("needs-review");
  expect(issue.metadata["work.attention"]).toBe("needs-human");
});

test("a question answered after the hand-back is not put back when the agent goes on", async () => {
  const { a, name, ref, ask, metadata } = await askedAndResumed("answered");
  askDuringClear(() => ask("work.attention_msg", "Which API do I keep?"));
  let answered = false;
  // The write-back lands, and its answer and the settle's read are lost.
  fault.rewrite = (args, out) => { if (!answered && args[0] === "meta" && args[1] === "set" && args[3] === META.attentionMsg && !!args[4]?.includes("Which API")) { answered = true; return { code: 7, stdout: "", stderr: '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"gone","exit_code":7}}' }; } return out; };
  await a.delegates.apply({ type: "ranTool", id: name });
  fault.holding = fault.rewrite = undefined;
  expect(await metadata()).toMatchObject(asked);
  let reads = 1;
  fault.unreachable = args => args[0] === "show" && reads-- > 0;
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  fault.unreachable = undefined;
  await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
  await kata(["meta", "unset", ref, "work.attention_msg", "--json"]);
  await a.delegates.apply(a.started(name, "Build the owed-answered widget"));
  await a.core.session.settle(a.ctx);
  expect((await metadata())["work.attention"]).toBe("ok");
});

test("an exit posts its report while the write-back it still owes keeps failing", async () => {
  const { a, name, ref, ask } = await askedAndResumed("unsettled");
  askDuringClear(() => ask("work.attention_msg", "Which API do I keep?"));
  fault.unreachable = args => args[0] === "meta" && args[1] === "set" && args[3] === META.attentionMsg && !!args[4]?.includes("Which API");
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "reported", id: name, text: "Second pass done." });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  expect(await reported(ref)).toContain("Second pass done.");
});

test("a follow-up takes off its flag though the run removed the message it had set", async () => {
  const text = "Build the unsaid-flag widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  const run = async (command: string, args: string[]) => { await a.delegate("unsaid").route(command); await kata([...args, "--json"]); };
  await worked(a, "unsaid", text, "I need an answer first.", async () => {
    await run(`kata meta set ${ref} work.attention needs-human`, ["meta", "set", ref, "work.attention", "needs-human"]);
    await run(`kata meta set ${ref} work.attention_msg "Which API?"`, ["meta", "set", ref, "work.attention_msg", "Which API?"]);
    await run(`kata meta unset ${ref} work.attention_msg`, ["meta", "unset", ref, "work.attention_msg"]);
  });
  await a.delegates.apply(a.started("unsaid", text));
  await a.delegates.apply({ type: "ranTool", id: "unsaid" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
});

test("a report with a NUL is known again as the one its record holds", async () => {
  const text = "Build the NUL-report widget";
  const a = lead(); await a.plan([text, "Lead step"]);
  await a.delegates.apply(a.started("nul", text));
  await a.delegates.apply({ type: "reported", id: "nul", text: "before\0after" });
  expect((a.store.get("nul") as any).report).toBe("beforeafter");
});

test("a follow-up takes up an item whose merge wait somebody cleared by hand", async () => {
  const text = "Build the withdrawn-merge widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "withdrawn", text, "First pass.");
  const record = JSON.stringify({ kind: "merge", prs: ["https://example.test/pr/3"], message: "Waiting on merge of https://example.test/pr/3" });
  for (const [key, value] of [["todo.status", "completed"], ["todo.wait", record], ["work.attention", "ok"], ["work.pr_url", "https://example.test/pr/3"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await a.delegates.apply(a.started("withdrawn", text));
  await a.delegates.apply({ type: "ranTool", id: "withdrawn" });
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

test("a question a person asked while the subagent was running survives its follow-up", async () => {
  const text = "Build the asked-during widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "asked", text, "Done for now.", async () => {
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
    await kata(["meta", "set", ref, "work.attention_msg", "Which API do I keep?", "--json"]);
  });
  await a.delegates.apply(a.started("asked", text));
  await a.delegates.apply({ type: "ranTool", id: "asked" });
  expect((await show(ref)).issue.metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" });
});

for (const [state, metadata] of [
  ["blocked", [["todo.status", "blocked"], ["work.attention", "stuck"], ["work.attention_msg", "Waiting on the vendor"]]],
  ["parked on a PR", [["todo.status", "blocked"], ["work.attention", "needs-human"], ["work.attention_msg", "Waiting on review of https://example.test/pr/1"], ["work.pr_url", "https://example.test/pr/1"]]],
  ["done but for its PR", [["todo.status", "completed"], ["work.attention", "needs-human"], ["work.attention_msg", "Waiting on merge of https://example.test/pr/2"], ["work.pr_url", "https://example.test/pr/2"]]],
  ["done but for its PR, with a condition someone added", [["todo.status", "completed"], ["work.attention", "needs-human"], ["work.attention_msg", "Waiting on merge of https://example.test/pr/2, only after the security sign-off"], ["work.pr_url", "https://example.test/pr/2"]]],
] as const) test(`a follow-up to a finished subagent whose item is ${state} leaves the item as it was, though it runs tools, and its report is one comment`, async () => {
  const text = `Build the waiting-${state.replaceAll(" ", "-")} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "asked", text, "First pass.");
  for (const [key, value] of metadata) await kata(["meta", "set", ref, key, value, "--json"]);
  const look = async () => { const view = await show(ref), { issue } = view; return { status: issue.status, owner: issue.owner, labels: labels(view), metadata: issue.metadata }; };
  const before = await look(), comments = (await bodies(ref)).length;
  await worked(a, "asked", text, "The answer to your question.", async () => expect(await look()).toEqual(before));
  expect(await look()).toEqual(before);
  const added = (await bodies(ref)).slice(comments);
  expect(added).toHaveLength(1);
  expect(added[0]).toContain("The answer to your question.");
  // A report on a waiting item does not say its author finished it.
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([expect.stringContaining(`asked reported on ${ref}`)]);
  // The wait over, a further follow-up takes the item up again.
  for (const [key, value] of [["todo.status", "pending"], ["work.attention", "ok"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await a.delegates.apply(a.started("asked", text));
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

test("a finished subagent that closes its item on a follow-up without a comment adds its report, after the question that was all the issue held", async () => {
  const text = "Build the asked-closer widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "closer", text, "Which folder do I count?");
  await worked(a, "closer", text, "Counted the second folder: 3 files.", () => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-closer", "--json"]));
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect((await bodies(ref)).filter(body => body.includes("Counted the second folder"))).toHaveLength(1);
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("the plugin's stuck flag for open child issues is no question of the subagent's: a follow-up that works clears it", async () => {
  const text = "Build the stranded widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "stranded", text, "First pass.");
  await kata(["meta", "set", ref, "work.attention", "stuck", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", strandedAttention("stranded", ["delegates-test#ab12"]), "--json"]);
  await a.delegates.apply(a.started("stranded", text));
  await a.delegates.apply({ type: "ranTool", id: "stranded" });
  const { metadata } = (await show(ref)).issue;
  expect(metadata["work.attention"]).toBe("ok");
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

test("a subagent's own message is not taken for a run's or a PR wait's sentence", async () => {
  const text = "Build the tests widget";
  for (const [index, message] of ["tests failed: which database do I use?", "Waiting on review of my plan: is it right?"].entries()) {
    const a = lead(); const parent = await a.plan([`${text} ${index}`, "Lead step"]);
    const ref = await childRef(parent, `${text} ${index}`);
    await worked(a, "tests", `${text} ${index}`, "Asked.", async () => {
      await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
      await kata(["meta", "set", ref, "work.attention_msg", message, "--json"]);
    });
    expect((await show(ref)).issue.metadata["work.attention_msg"]).toBe(message);
  }
});

for (const [name, first] of [["left no report", ""], ["posted its question itself", "comment"]] as const) test(`a finished subagent that ${name} and closes its item on a follow-up without a comment adds that run's report`, async () => {
  const text = `Build the closer-${first || "silent"} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "quiet", text, "", first ? () => kata(["comment", ref, "--body", "Which folder do I count?", "--teammate", "mate-quiet", "--json"]) : undefined);
  await worked(a, "quiet", text, "Counted the second folder: 3 files.", () => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-quiet", "--json"]));
  expect((await bodies(ref)).filter(body => body.includes("Counted the second folder"))).toHaveLength(1);
});

test("an answer is added to a waiting item that closed while the subagent answered", async () => {
  const text = "Build the merged widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "merged", text, "First pass.");
  for (const [key, value] of [["todo.status", "completed"], ["work.attention", "needs-human"], ["work.attention_msg", "Waiting on merge of https://example.test/pr/4"], ["work.pr_url", "https://example.test/pr/4"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await worked(a, "merged", text, "The answer after the merge.", () => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]));
  expect((await bodies(ref)).join("\n")).toContain("The answer after the merge.");
});

test("a follow-up's first tool use is held only so long by a slow Kata, and the marks still come off afterwards", async () => {
  const text = "Build the slow widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "slow", text, "First pass.");
  await a.delegates.apply(a.started("slow", text));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "label" && args[1] === "rm") await gate; };
  await a.delegates.used("slow");
  expect(labels(await show(ref))).toContain("needs-review");
  release();
  fault.holding = undefined;
  await a.core.tools.idle(10_000);
  expect(labels(await show(ref))).not.toContain("needs-review");
}, 20_000);

test("a waiting ticket a finished subagent was only asked about is not counted as taken by it", async () => {
  const text = "Build the asked-only widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "askedonly", text, "First pass.");
  for (const [key, value] of [["todo.status", "blocked"], ["work.attention_msg", "Waiting on the vendor"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await worked(a, "askedonly", text, "The answer.");
  expect((a.delegates as any).tookRef(ref)).toBe(false);
});

test("an agent not yet assigned when its plan was left takes its item up again on a later follow-up", async () => {
  const text = "Build the late widget";
  const a = lead(undefined, undefined, undefined, Object.assign(memoryDelegateStore(), { left: () => [] }));
  const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  fault.unreachable = () => true;
  await a.delegates.apply(a.started("late", text));
  (a.delegates as any).leave(NO_JOB);
  fault.unreachable = undefined;
  await a.delegates.retryAssignment("late", { wake: false });
  await a.delegates.apply({ type: "ranTool", id: "late" });
  await a.delegates.apply({ type: "exited", id: "late", outcome: "completed" });
  await a.delegates.apply(a.started("late", text));
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

test("a subagent asked about a waiting item while its plan is left takes the item up once the wait is over", async () => {
  const text = "Build the left-waiting widget";
  const a = lead(undefined, undefined, undefined, Object.assign(memoryDelegateStore(), { left: () => [] }));
  const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "leftwait", text, "First pass.");
  for (const [key, value] of [["todo.status", "blocked"], ["work.attention_msg", "Waiting on the vendor"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await worked(a, "leftwait", text, "The answer.", async () => (a.delegates as any).leave(NO_JOB));
  await kata(["meta", "set", ref, "todo.status", "pending", "--json"]);
  await a.delegates.apply(a.started("leftwait", text));
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

test("the same answer given again later about a waiting item is a comment of its own", async () => {
  const text = "Build the twice widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "twice", text, "First pass.");
  for (const [key, value] of [["todo.status", "blocked"], ["work.attention_msg", "Waiting on the vendor"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  // Said again right after itself it could be a retry of the same post, and stays one comment, as a reply does.
  for (const answer of ["Still failing.", "One check left.", "Still failing."]) await worked(a, "twice", text, answer);
  expect((await bodies(ref)).filter(body => body.includes("Still failing."))).toHaveLength(2);
});

test("the review label comes off at the first tool use also when the lead already answered the question and cleared the notice", async () => {
  const text = "Build the answered widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "answered", text, "Asked.", async () => {
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
    await kata(["meta", "set", ref, "work.attention_msg", "Which API do I keep?", "--json"]);
  });
  for (const key of Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))) await kata(["notify", ref, "--to", key.slice("notify.".length), "--clear", "--json"]);
  await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
  await a.delegates.apply(a.started("answered", text));
  await a.delegates.apply({ type: "ranTool", id: "answered" });
  expect(labels(await show(ref))).not.toContain("needs-review");
});

test("a question an idle agent asked stays when its next turn works, since a wake does not say it was answered", async () => {
  const text = "Build the idle-asker widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("idler", text));
  await a.delegates.apply({ type: "ranTool", id: "idler" });
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "Which API do I keep?", "--json"]);
  await a.delegates.apply({ type: "exited", id: "idler", outcome: "completed", waiting: true });
  await a.delegates.woken("idler");
  await a.delegates.used("idler");
  const { metadata } = (await show(ref)).issue;
  expect(metadata["work.attention"]).toBe("needs-human");
  expect(metadata["work.attention_msg"]).toBe("Which API do I keep?");
});

test("a question a follow-up asked again before it went idle stays when its next turn works, though the idle settle failed", async () => {
  const { a, name, ask, metadata } = await askedAndResumed("idle");
  await a.delegates.apply({ type: "ranTool", id: name });
  expect((await metadata())["work.attention"]).toBe("ok");
  await ask("work.attention", "needs-human");
  await ask("work.attention_msg", "Which API do I keep?");
  fault.unreachable = () => true;
  await a.delegates.exit(name, { outcome: "completed", waiting: true, report: "Still waiting." });
  await a.delegates.woken(name);
  fault.unreachable = undefined;
  await a.delegates.used(name);
  await a.core.session.settle(a.ctx);
  expect(await metadata()).toMatchObject(asked);
});

test("a follow-up takes up an item reopened after its PR merged, though a person flagged it in words of their own", async () => {
  const text = "Build the reopened widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "again", text, "First pass.");
  for (const [key, value] of [["todo.status", "completed"], ["work.pr_url", "https://example.test/pr/5"], ["work.attention", "needs-human"], ["work.attention_msg", "Still broken on the phone"]]) await kata(["meta", "set", ref, key!, value!, "--json"]);
  await a.delegates.apply(a.started("again", text));
  await a.delegates.apply({ type: "ranTool", id: "again" });
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

// What the reports on an issue say, without their headings.
const reported = async (ref: string) => (await reportsOf(ref)).map(comment => comment.body.slice(comment.body.indexOf("\n\n") + 2));

test("the report of a delegate whose assignment failed is kept until it is posted, also by a resumed lead", async () => {
  const a = lead(); const parent = await a.plan(["Build the omicron widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omicron widget");
  fault.failing = args => args[0] === "show" && args[1] === ref;
  await a.delegates.apply(a.started("omicron", "Build the omicron widget"));
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("omicron", { outcome: "completed", report: "Omicron findings." });
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  expect(await reported(ref)).toEqual(["Omicron findings."]);
});

test("a delegate whose assignment failed before it was bound leaves its report on the plan parent after a restart", async () => {
  const a = lead(); const parent = await a.plan(["Build the pi widget", "Lead step"]);
  await a.delegates.check(["Build the pi widget"], "pi-call", undefined);
  fault.unreachable = () => true;
  await a.delegates.apply(a.started("pi-unbound", "Build the pi widget", { call: "pi-call" }));
  await a.delegates.exit("pi-unbound", { outcome: "completed", report: "Pi findings." });
  fault.unreachable = undefined;
  const b = await resume(a);
  await b.view();
  expect(await reported(parent)).toEqual(["Pi findings."]);
});

test("a follow-up of a delegate whose first run left nothing to resume posts its report on the plan parent", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget"]);
  await a.delegates.apply(a.started("quiet-scout", "Look around the repository"));
  await a.delegates.apply({ type: "exited", id: "quiet-scout", outcome: "completed" });
  await a.delegates.woken("quiet-scout");
  await a.delegates.exit("quiet-scout", { outcome: "completed", report: "Found it on the second look." });
  expect(await reported(parent)).toEqual(["Found it on the second look."]);
});

test("a tool a continued delegate runs before its queued wake counts for the new run", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the phi widget");
  await a.delegates.apply(a.started("phi", "Build the phi widget"));
  await a.delegates.used("phi");
  await a.delegates.exit("phi", { outcome: "completed" });
  await kata(["label", "rm", ref, "needs-review", "--json"]);
  const again = a.delegates.apply(a.started("phi", "Carry on"));
  await a.delegates.used("phi");
  await again;
  await a.delegates.exit("phi", { outcome: "completed" });
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a report the refused settle never posted goes ahead of the report of the run that goes on, as a comment of its own", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi2 widget");
  await a.delegates.apply(a.started("chi2", "Build the chi2 widget"));
  await a.delegates.used("chi2");
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("chi2", { outcome: "completed", report: "First run." });
  fault.failing = undefined;
  await a.delegates.woken("chi2");
  await a.delegates.exit("chi2", { outcome: "completed", report: "Second run." });
  expect(await reported(ref)).toEqual(["First run.", "Second run."]);
});

test("after a refused settle, a run that goes on posts its report beside the first run's own comment, and not the first run's report", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the psi2 widget");
  await a.delegates.apply(a.started("psi2", "Build the psi2 widget"));
  await a.delegates.used("psi2");
  await kata(["comment", ref, "--body", "My own note.", "--teammate", "mate-psi2", "--json"]);
  fault.failing = args => args[0] === "label";
  await a.delegates.exit("psi2", { outcome: "completed", report: "First run." });
  fault.failing = undefined;
  await a.delegates.woken("psi2");
  await a.delegates.exit("psi2", { outcome: "completed", report: "Second run." });
  expect(await reported(ref)).toEqual(["Second run."]);
});

test("a hand back whose last write landed unanswered does not lose the next run's report", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget"));
  await a.delegates.used("omega");
  fault.refuse = async (args, opts) => args[0] === "meta" && args[1] === "unset" && args[3] === DELEGATE.subagent ? (await run(args, opts.cwd), { code: 1, stdout: "", stderr: "the answer was lost" }) : undefined;
  await a.delegates.exit("omega", { outcome: "completed", report: "First run." });
  fault.refuse = undefined;
  await a.delegates.woken("omega");
  await a.delegates.exit("omega", { outcome: "completed", report: "Second run." });
  expect(await reported(ref)).toEqual(["First run.", "Second run."]);
});

test("a woken idle teammate whose issue another took keeps the report of its next turn", async () => {
  const a = lead(); const parent = await a.plan(["Build the san widget", "Lead step"]);
  const ref = await childRef(parent, "Build the san widget");
  await a.delegates.apply(a.started("san", "Build the san widget", { isTeammate: true }));
  await a.delegates.used("san");
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("san", { outcome: "completed", report: "First turn." });
  fault.failing = undefined;
  await heldByAnotherDelegate(ref, "other-holder");
  await a.delegates.woken("san");
  await a.delegates.exit("san", { outcome: "completed", report: "Second turn." });
  expect(await reported(ref)).toEqual(["First turn.", "Second turn."]);
});

test("a delegate restored as lost that goes on keeps its answer, also when the rollback of the restore was refused", async () => {
  const a = lead(); const parent = await a.plan(["Build the sho widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sho widget");
  await a.delegates.apply(a.started("sho", "Build the sho widget"));
  fault.failing = args => args[0] === "meta" && args[1] === "unset";
  const b = await resume(a);
  await b.view();
  fault.failing = undefined;
  await b.delegates.woken("sho");
  await b.delegates.exit("sho", { outcome: "completed", report: "Answered after all." });
  expect(await reported(ref)).toEqual(["Answered after all."]);
});

test("a report held for a run that goes on keeps the session owed", async () => {
  const a = lead(); await a.plan(["Build the qoppa widget"]);
  await a.delegates.apply(a.started("survey", "Look around the repository"));
  // The session as a whole also owes its automatic parent's close.
  expect((a.delegates as unknown as Delegates).owes()).toBe(false);
  a.delegates.holdReport("survey", "An earlier turn's findings.");
  expect((a.delegates as unknown as Delegates).owes()).toBe(true);
});

test("a follow-up that works leaves a question a person set", async () => {
  const text = "Build the asked widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "asked", text, "First pass.");
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "Which API do I keep?", "--json"]);
  await a.delegates.apply(a.started("asked", text));
  await a.delegates.apply({ type: "ranTool", id: "asked" });
  expect((await show(ref)).issue.metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" });
});

test("a report that arrives while a settle posts the one before is posted by the run that goes on", async () => {
  const a = lead(); const parent = await a.plan(["Build the dzeta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the dzeta widget");
  await a.delegates.apply(a.started("dzeta", "Build the dzeta widget"));
  await a.delegates.used("dzeta");
  let arrived = false;
  fault.holding = async args => { if (args[0] === "comment" && !arrived) { arrived = true; await a.delegates.apply({ type: "reported", id: "dzeta", text: "Later words." }); } };
  fault.failing = args => args[0] === "label";
  await a.delegates.exit("dzeta", { outcome: "completed", report: "First words." });
  fault.holding = fault.failing = undefined;
  await a.delegates.woken("dzeta");
  await a.delegates.exit("dzeta", { outcome: "completed" });
  expect((await reported(ref)).join("\n")).toContain("Later words.");
});

test("a finished record that starts over keeps the line the lead was not told", async () => {
  const a = lead(); await a.plan(["Build the stigma widget", "Lead step"]);
  await a.delegates.apply(a.started("wanderer", "Look around the repository"));
  await a.delegates.apply({ type: "exited", id: "wanderer", outcome: "completed" });
  await a.delegates.apply(a.started("wanderer", "Look around the repository"));
  expect(await todoText(a, "Lead step")).toContain("wanderer");
});

// A follow-up whose first tool use met an outage: the question its earlier run asked is still up.
async function missedClear(slug: string) {
  const resumed = await askedAndResumed(slug);
  fault.unreachable = () => true;
  await resumed.a.delegates.apply({ type: "ranTool", id: resumed.name });
  return resumed;
}

for (const via of ["wake", "next use"] as const) test(`a tool run before the ${via} takes the earlier exit back still leaves the earlier question to be taken off`, async () => {
  const { a, name, metadata } = await missedClear(`early-tool-${via.replace(" ", "-")}`);
  await a.delegates.exit(name, { outcome: "completed" });
  fault.unreachable = undefined;
  const run = a.delegates.begins(name);
  await a.delegates.used(name);
  if (via === "wake") await a.delegates.woken(name, undefined, run);
  else await a.delegates.retryAssignment(name, { wake: false });
  expect((await metadata())["work.attention"]).toBe("ok");
});

test("a real end queued behind an idle turn's exit that never settled leaves the next turn a follow-up", async () => {
  const { a, name, metadata } = await missedClear("dropped-end");
  await a.delegates.exit(name, { outcome: "completed", waiting: true });
  await a.delegates.exit(name, { outcome: "completed" });
  await a.delegates.woken(name);
  fault.unreachable = undefined;
  await a.delegates.used(name);
  expect((await metadata())["work.attention"]).toBe("ok");
});

test("a question an idle agent asked stays when its next turn works, though its follow-up was not assigned", async () => {
  const text = "Build the unassigned-asker widget", name = "unassigned-asker";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, name, text, "First pass.");
  fault.failing = args => args[0] === "show" && args[1] === ref;
  await a.delegates.apply(a.started(name, text));
  fault.failing = undefined;
  await a.delegates.apply({ type: "ranTool", id: name });
  for (const [key, field, value] of [[META.attention, "attention", "needs-human"], [META.attentionMsg, "message", "Which API do I keep?"]] as const) {
    a.delegates.noteFlagSet(undefined, name, { ref, key: field, value });
    await kata(["meta", "set", ref, key, value, "--json"]);
  }
  fault.unreachable = () => true;
  await a.delegates.exit(name, { outcome: "completed", waiting: true });
  fault.unreachable = undefined;
  await a.delegates.woken(name);
  await a.delegates.used(name);
  expect((await show(ref)).issue.metadata).toMatchObject(asked);
});

test("a question a person set while the subagent ran stays through its follow-up", async () => {
  const text = "Build the questioned widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "quizzed", text, "First pass.", async () => {
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
    await kata(["meta", "set", ref, "work.attention_msg", "Which release is this for?", "--json"]);
  });
  await a.delegates.apply(a.started("quizzed", text));
  await a.delegates.apply({ type: "ranTool", id: "quizzed" });
  expect((await show(ref)).issue.metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": "Which release is this for?" });
});

for (const lost of [false, true]) test(`a turn that ends while the settle posts the turn before leaves that report to its post${lost ? ", and a post that fails is made later" : ", which lands once"}`, async () => {
  const name = `koppa-${lost ? "lost" : "landed"}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  let arrived = false;
  fault.holding = async args => { if (args[0] === "comment" && !arrived) { arrived = true; await a.delegates.apply({ type: "reported", id: name, text: "Later words.", turn: true }); } };
  if (lost) fault.failing = args => args[0] === "comment";
  await a.delegates.exit(name, { outcome: "completed", report: "First words.", turn: true });
  fault.holding = fault.failing = undefined;
  await a.view();
  expect(await reported(ref)).toEqual(lost ? ["First words.", "Later words."] : ["First words."]);
});

test("an answer held through a wake is posted by itself when the next run commented for itself and its issue closed", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the xi widget");
  await a.delegates.apply(a.started("xi", "Build the xi widget"));
  await a.delegates.used("xi");
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("xi", { outcome: "completed", report: "The answer." });
  fault.failing = undefined;
  await a.delegates.woken("xi");
  await kata(["comment", ref, "--body", "Done, see the branch.", "--teammate", "mate-xi", "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", "mate-xi", "--json"]);
  await a.delegates.exit("xi", { outcome: "completed", report: "Closed it." });
  expect(await reported(ref)).toEqual(["The answer."]);
});

test("a held report Kata refuses for good is tried once, and the lead is told of it with its words", async () => {
  const a = lead(); await a.plan(["Build the qoph widget", "Lead step"]);
  await worked(a, "qoph", "Build the qoph widget", "First pass.");
  let tries = 0;
  fault.refuse = args => args[0] === "comment" ? (tries++, { code: 3, stdout: "", stderr: JSON.stringify({ error: { code: "validation", message: "this body is refused" } }) }) : undefined;
  a.delegates.holdReport("qoph", "An earlier turn's findings.");
  const told = `${(await a.view()).text}\n${(await a.view()).text}`;
  expect(tries).toBe(1);
  expect(told).toContain("this body is refused");
  expect(told).toContain("An earlier turn's findings.");
});

const OVERLOADED = "the server is overloaded", FAILED = `Failed: ${OVERLOADED}`;

for (const tracked of [true, false]) for (const lost of [false, true]) test(`a failed turn's reason goes behind the answer of the turn before it, ${tracked ? "on its item" : "for an untracked subagent"}${lost ? ", also when the first post fails" : ""}`, async () => {
  const name = `sampi-${tracked ? "item" : "stray"}-${lost ? "lost" : "landed"}`, text = tracked ? `Build the ${name} widget` : "Look around the repository";
  const a = lead(); const parent = await a.plan([tracked ? text : "Lead step"]);
  const ref = tracked ? await childRef(parent, text) : parent;
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  await a.delegates.apply({ type: "reported", id: name, text: "The earlier answer.", turn: true });
  if (lost) fault.failing = args => args[0] === "comment";
  await a.delegates.exit(name, { outcome: "failed", reason: OVERLOADED, turn: true });
  fault.failing = undefined;
  await a.view();
  await a.view();
  expect(await reported(ref)).toEqual(["The earlier answer.", FAILED]);
});

for (const lost of [false, true]) test(`a turn that fails while the answer before it is being posted ${lost ? "keeps that answer when the post fails" : "adds only its reason"}`, async () => {
  const name = `stigma-${lost ? "lost" : "landed"}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text, { isTeammate: true }));
  await a.delegates.used(name);
  let failed: Promise<void> | undefined;
  // The exit queues behind the post it arrives during, so it is not waited for here.
  fault.holding = async args => {
    if (args[0] !== "comment" || failed) return;
    failed = a.delegates.exit(name, { outcome: "failed", reason: OVERLOADED, turn: true });
    if (lost) fault.failing = first => first[0] === "comment";
  };
  await a.delegates.exit(name, { outcome: "completed", report: "The earlier answer.", turn: true });
  await failed;
  fault.holding = fault.failing = undefined;
  await a.view();
  await a.view();
  expect(await reported(ref)).toEqual(["The earlier answer.", FAILED]);
});

test("an answer held through a wake is posted by itself when a teammate's next turn commented for itself on its open issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the heta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the heta widget");
  await a.delegates.apply(a.started("heta", "Build the heta widget", { isTeammate: true }));
  await a.delegates.used("heta");
  await a.delegates.exit("heta", { outcome: "completed", report: "First turn." });
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("heta", { outcome: "completed", report: "Second turn." });
  await a.delegates.woken("heta");
  fault.failing = undefined;
  await kata(["comment", ref, "--body", "My own note.", "--teammate", "mate-heta", "--json"]);
  await a.delegates.exit("heta", { outcome: "completed", report: "Third turn." });
  expect(await reported(ref)).toEqual(["First turn.", "Second turn."]);
});

for (const lost of [false, true]) test(`a use while an exit's settle posts the report ${lost ? "keeps the report when the post fails" : "does not post it again"}`, async () => {
  const name = `koppa-use-${lost ? "lost" : "landed"}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  // The use waits for the settle whose Kata call it arrives in, so that call cannot wait for the use.
  let use: Promise<void> | undefined;
  fault.holding = async args => { if (args[0] === "comment") use ??= a.delegates.retryAssignment(name, { wake: false }); };
  if (lost) fault.failing = args => args[0] === "comment";
  await a.delegates.exit(name, { outcome: "completed", report: "First words." });
  await use;
  fault.holding = fault.failing = undefined;
  if (lost) await a.delegates.exit(name, { outcome: "completed" });
  await a.view();
  expect(await reported(ref)).toEqual(["First words."]);
});

// Where a use can land in a hand back: the status it writes, the report, the flag and the lead's notice.
const HAND_BACK_CALLS: [string, (args: string[]) => boolean][] = [
  ["status write", args => args[0] === "meta" && args[3] === DELEGATE.status],
  ["report post", args => args[0] === "comment"],
  ["flag write", args => args[0] === "meta" && args[3] === META.attention],
  ["notice", args => args[0] === "notify"],
];
for (const [point, applies] of HAND_BACK_CALLS) test(`a use during a settle's ${point} waits for the hand back, then takes the item up again`, async () => {
  const name = `mem-${point.replace(" ", "-")}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  const held = holdKata(applies);
  fault.holding = held.before;
  const ending = a.delegates.exit(name, { outcome: "completed", report: "First words." });
  await held.entered;
  const use = a.delegates.retryAssignment(name, { wake: false });
  held.release();
  await Promise.all([ending, use]);
  fault.holding = undefined;
  const view = await show(ref);
  expect(view.issue.metadata).toMatchObject({ teammate: `mate-${name}`, [DELEGATE.subagent]: name });
  expect(JSON.stringify(view)).not.toContain("undefined");
  await a.delegates.used(name);
  expect(labels(await show(ref))).not.toContain("needs-review");
  expect(await reported(ref)).toEqual(["First words."]);
});

test("a report and an end that arrive while the earlier exit settles are the later run's", async () => {
  const text = "Build the nun widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("nun", text));
  await a.delegates.used("nun");
  const held = holdKata(args => args[0] === "comment");
  fault.holding = held.before;
  const first = a.delegates.exit("nun", { outcome: "completed", report: "First words." });
  await held.entered;
  const events = [a.delegates.retryAssignment("nun", { wake: false }), a.delegates.used("nun"), a.delegates.exit("nun", { outcome: "completed", report: "Second words." })];
  held.release();
  await Promise.all([first, ...events]);
  fault.holding = undefined;
  await a.view();
  expect(await reported(ref)).toEqual(["First words.", "Second words."]);
  expect((await show(ref)).issue.metadata.teammate).toBe(LEAD);
  expect(a.store.get("nun")).toMatchObject({ state: "handed-back" });
});

test("a tool use during a rollback takes the item up again, and counts for the new run", async () => {
  const text = "Build the samek widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("samek", text));
  const held = holdKata(args => args[0] === "meta" && args[1] === "unset" && args[3] === DELEGATE.subagent);
  fault.holding = held.before;
  const ending = a.delegates.exit("samek", { outcome: "completed" });
  await held.entered;
  const use = a.delegates.retryAssignment("samek");
  held.release();
  await Promise.all([ending, use]);
  fault.holding = undefined;
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-samek", [DELEGATE.subagent]: "samek" });
  await a.delegates.exit("samek", { outcome: "completed" });
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a use while an idle turn's settle has a later end queued takes the item up again after both", async () => {
  const text = "Build the ayin widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("ayin", text));
  await a.delegates.used("ayin");
  await a.delegates.apply({ type: "reported", id: "ayin", text: "Waiting for the build." });
  const held = holdKata(args => args[0] === "comment");
  fault.holding = held.before;
  const idling = a.delegates.apply({ type: "exited", id: "ayin", outcome: "completed", waiting: true });
  await held.entered;
  const events = [a.delegates.apply({ type: "exited", id: "ayin", outcome: "completed" }), a.delegates.retryAssignment("ayin", { wake: false })];
  held.release();
  await Promise.all([idling, ...events]);
  fault.holding = undefined;
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-ayin", [DELEGATE.subagent]: "ayin" });
});


const REFUSAL = { code: 3, stdout: "", stderr: JSON.stringify({ error: { code: "validation", message: "this body is refused" } }) };
const ownNote = (ref: string, teammate: string) => kata(["comment", ref, "--body", "My own note.", "--teammate", teammate, "--json"]);

test("an answer held from a first run is posted though the next turn commented for itself", async () => {
  const a = lead(); const parent = await a.plan(["Build the san2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the san2 widget");
  await a.delegates.apply(a.started("san2", "Build the san2 widget", { isTeammate: true }));
  await a.delegates.used("san2");
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit("san2", { outcome: "completed", report: "First turn." });
  await a.delegates.woken("san2");
  fault.failing = undefined;
  await ownNote(ref, "mate-san2");
  await a.delegates.exit("san2", { outcome: "completed", report: "Second turn." });
  expect(await reported(ref)).toEqual(["First turn."]);
});

test("an answer Kata refuses for good is dropped and told, and the next run's report is posted and its item handed back", async () => {
  const a = lead(); const parent = await a.plan(["Build the samekh widget", "Lead step"]);
  const ref = await childRef(parent, "Build the samekh widget");
  await a.delegates.apply(a.started("samekh", "Build the samekh widget"));
  await a.delegates.used("samekh");
  fault.refuse = args => args[0] === "comment" && args.some(arg => arg.includes("Refused words.")) ? REFUSAL : undefined;
  await a.delegates.exit("samekh", { outcome: "completed", report: "Refused words." });
  await a.delegates.woken("samekh");
  await a.delegates.used("samekh");
  await a.delegates.exit("samekh", { outcome: "completed", report: "Good words." });
  const told = (await a.view()).text;
  expect(await reported(ref)).toEqual(["Good words."]);
  expect((await show(ref)).issue.metadata.teammate).toBe(LEAD);
  expect(told).toContain("this body is refused");
  expect(told).toContain("Refused words.");
});

test("an answer refused in the same words a second time is told a second time", async () => {
  const a = lead(); await a.plan(["Build the ayin widget", "Lead step"]);
  await worked(a, "ayin", "Build the ayin widget", "First pass.");
  fault.refuse = args => args[0] === "comment" ? REFUSAL : undefined;
  for (let time = 0; time < 2; time++) {
    a.delegates.holdReport("ayin", "The same words.");
    expect(`${(await a.view()).text}\n${(await a.view()).text}`).toContain("The same words.");
  }
});

test("a refused answer of a session that was left is sent once and kept until that session can be told", async () => {
  const a = lead(); const parent = await a.plan(["Build the pe widget", "Lead step"]);
  const ref = await childRef(parent, "Build the pe widget");
  a.store.put({ id: "pe", sessionId: "pe", leadSessionId: "a-left-session", leadTeammate: LEAD, teammate: "mate-pe", state: "settled", exited: "completed", ref, binding: { parent, workspace: a.ctx.cwd }, text: "", earlier: [{ text: "Left words." }] } as any);
  let tries = 0;
  fault.refuse = args => args[0] === "comment" ? (tries++, REFUSAL) : undefined;
  await a.view();
  const told = (await a.view()).text;
  expect(tries).toBe(1);
  expect(told).not.toContain("Left words.");
  expect((a.store.get("pe") as any).earlier).toMatchObject([{ text: "Left words." }]);
  expect((a.delegates as unknown as Delegates).owes()).toBe(false);
});

test("a refused plan parent is no refusal of the answer waiting for it", async () => {
  const a = lead(); await a.view();
  a.store.put({ id: "tsadi", sessionId: "tsadi", leadSessionId: a.id, leadTeammate: LEAD, teammate: "mate-tsadi", state: "settled", exited: "completed", text: "", earlier: [{ text: "Waiting words." }] } as any);
  fault.refuse = args => args[0] === "create" ? REFUSAL : undefined;
  await a.view();
  fault.refuse = undefined;
  expect((a.store.get("tsadi") as any).earlier).toEqual([{ text: "Waiting words." }]);
  await a.view();
  const [parent] = await sessionParents("omp", a.id, true);
  expect(await reported(parent.qualified_id)).toEqual(["Waiting words."]);
});

test("the same failure reason twice, with an outage between, is posted twice", async () => {
  const text = "Build the qof2 widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("qof2", text));
  await a.delegates.used("qof2");
  await a.delegates.exit("qof2", { outcome: "failed", reason: OVERLOADED });
  await a.delegates.woken("qof2");
  await a.delegates.used("qof2");
  fault.failing = args => args[0] === "show";
  await a.delegates.exit("qof2", { outcome: "failed", reason: OVERLOADED });
  await a.delegates.woken("qof2");
  fault.failing = undefined;
  await a.delegates.used("qof2");
  await a.delegates.exit("qof2", { outcome: "completed", report: "Third." });
  expect(await reported(ref)).toEqual([FAILED, FAILED, "Third."]);
});

for (const landed of [true, false]) test(`an answer whose post a process died in, with a use waiting, is posted once by the next one when the comment ${landed ? "landed" : "did not land"}`, async () => {
  const name = `resh-${landed ? "landed" : "lost"}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  let saved: any[] | undefined, use: Promise<void> | undefined;
  // What the process had saved while the comment was out, a use already waiting for its settle.
  fault.holding = async args => {
    if (args[0] !== "comment" || saved) return;
    use = a.delegates.retryAssignment(name, { wake: false });
    saved = structuredClone(a.entries);
    if (!landed) fault.failing = first => first[0] === "comment";
  };
  await a.delegates.exit(name, { outcome: "completed", report: "First words." });
  await use;
  fault.holding = fault.failing = undefined;
  const b = await resume(a, { entries: saved });
  await b.view();
  expect(await reported(ref)).toEqual(["First words."]);
});

for (const landed of [true, false]) test(`an answer whose failed post a use kept is posted once by the next process when the comment ${landed ? "landed" : "did not land"}`, async () => {
  const name = `tsadi-${landed ? "landed" : "lost"}`, text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  if (landed) fault.rewrite = (args, out) => args[0] === "comment" ? { code: 1, stdout: "", stderr: "timed out" } : out;
  else fault.failing = args => args[0] === "comment";
  await a.delegates.exit(name, { outcome: "completed", report: "First words." });
  await a.delegates.retryAssignment(name, { wake: false });
  const saved = structuredClone(a.entries);
  fault.rewrite = fault.failing = undefined;
  const b = await resume(a, { entries: saved });
  await b.view();
  expect(await reported(ref)).toEqual(["First words."]);
});

test("an answer whose post timed out after it landed is not posted again under another note", async () => {
  const a = lead(); const parent = await a.plan(["Build the shin widget", "Lead step"]);
  const ref = await childRef(parent, "Build the shin widget");
  await a.delegates.apply(a.started("shin", "Build the shin widget", { isTeammate: true }));
  await a.delegates.used("shin");
  fault.rewrite = (args, out) => args[0] === "comment" ? { code: 1, stdout: "", stderr: "timed out" } : out;
  await a.delegates.exit("shin", { outcome: "completed", report: "First turn." });
  await a.delegates.woken("shin");
  fault.rewrite = undefined;
  await a.delegates.exit("shin", { outcome: "completed", report: "Second turn." });
  expect(await reported(ref)).toEqual(["First turn.", "Second turn."]);
});

test("a use that arrives before an untracked report is posted never posts an empty one, and the report lands once", async () => {
  const a = lead(); await a.view();
  let use: Promise<void> | undefined;
  // The plan parent is made between the settle's start and the comment.
  fault.holding = async args => { if (args[0] === "create") use ??= a.delegates.retryAssignment("tav", { wake: false }); };
  await a.scout("tav", "The scout's finding.");
  await use;
  fault.holding = undefined;
  const [parent] = await sessionParents("omp", a.id, true);
  expect(await reported(parent.qualified_id)).toEqual(["The scout's finding."]);
});

test("an answer held behind a stop the host worded is posted", async () => {
  const a = lead(); const parent = await a.plan(["Build the vav widget", "Lead step"]);
  const ref = await childRef(parent, "Build the vav widget");
  await a.delegates.apply(a.started("vav", "Build the vav widget"));
  await a.delegates.apply({ type: "reported", id: "vav", text: "The answer.", turn: true });
  await a.delegates.exit("vav", { outcome: "aborted", report: "Failed: aborted", turn: true, synthetic: true });
  expect(await reported(ref)).toEqual(["The answer."]);
});

test("a Workflow agent's item is not dropped when a stop the host worded follows its answer", async () => {
  const a = lead(undefined, undefined, () => true); await a.plan(["Lead step"]);
  await a.delegates.apply(a.started("zayin", "Look into the parser", { run: "wf_zayin", runAgent: 1 }));
  const ref = a.delegates.agent("zayin")!.ref!;
  await a.delegates.apply({ type: "reported", id: "zayin", text: "The answer.", turn: true });
  await a.delegates.exit("zayin", { outcome: "aborted", report: "Failed: aborted", turn: true, synthetic: true });
  expect((await show(ref)).issue.status).toBe("open");
  expect(await reported(ref)).toContain("The answer.");
});

test("a failed turn's reason reaches the issue the subagent had commented on itself", async () => {
  const text = "Build the het2 widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("het2", text));
  await a.delegates.used("het2");
  await ownNote(ref, "mate-het2");
  await a.delegates.apply({ type: "reported", id: "het2", text: "The earlier answer.", turn: true });
  await a.delegates.exit("het2", { outcome: "failed", reason: OVERLOADED, turn: true });
  expect(await reported(ref)).toEqual(["The earlier answer.", FAILED]);
});

test("a turn that reports while the settle reads the issue is posted by its own exit, also beside an earlier comment", async () => {
  const a = lead(); const parent = await a.plan(["Build the tet widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tet widget");
  await a.delegates.apply(a.started("tet", "Build the tet widget", { isTeammate: true }));
  await a.delegates.used("tet");
  await a.delegates.exit("tet", { outcome: "completed", report: "First.", turn: true });
  await ownNote(ref, "mate-tet");
  let third: Promise<void> | undefined;
  // The exit queues behind the settle it arrives during, so it is not waited for here.
  fault.holding = async args => { if (args[0] === "show" && args[1] === ref && !third) third = a.delegates.exit("tet", { outcome: "completed", report: "Third.", turn: true }); };
  await a.delegates.exit("tet", { outcome: "completed", report: "Second.", turn: true });
  await third;
  fault.holding = undefined;
  await a.view();
  expect(await reported(ref)).toEqual(["First.", "Second.", "Third."]);
});

test("answers an earlier release saved as one text are posted as one comment, cut to the report limit", async () => {
  const a = lead(); const parent = await a.plan(["Build the yod widget", "Lead step"]);
  const ref = await childRef(parent, "Build the yod widget");
  await a.delegates.apply(a.started("yod", "Build the yod widget"));
  await a.delegates.used("yod");
  const b = await resume(a, { entries: withSnapshot(a.entries, record => { record.held = `${"a".repeat(100_000)}\n\n${"b".repeat(100_000)}`; }) });
  await b.view();
  const [report, ...others] = await reported(ref);
  expect(others).toEqual([]);
  expect(report!.startsWith("a".repeat(100_000))).toBe(true);
  expect(report!.endsWith(`\n\n(cut at ${LIMITS.reportChars} characters)`)).toBe(true);
});

test("a late answer Kata refuses for good is tried once and told, and the host need not keep it", async () => {
  const a = lead(); await a.plan(["Build the dalet widget", "Lead step"]);
  await worked(a, "dalet", "Build the dalet widget", "First pass.");
  let tries = 0;
  fault.refuse = args => args[0] === "comment" ? (tries++, REFUSAL) : undefined;
  expect(await a.delegates.lateReport("dalet", "Late words.")).toBe(true);
  expect(tries).toBe(1);
  expect((await a.view()).text).toContain("Late words.");
});

test("a short answer held after a longer one that contains its words is posted too", async () => {
  const a = lead(); const parent = await a.plan(["Build the gimel widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gimel widget");
  await worked(a, "gimel", "Build the gimel widget", "First pass.");
  for (const text of ["Done. Tests pass.", "Done."]) a.delegates.holdReport("gimel", text);
  await a.view();
  expect((await reported(ref)).slice(-2)).toEqual(["Done. Tests pass.", "Done."]);
});

test("a finished record with an answer still to be sent keeps its session owed", async () => {
  const a = lead(); await a.plan(["Build the lamed widget", "Lead step"]);
  await worked(a, "lamed", "Build the lamed widget", "First pass.");
  expect((a.delegates as unknown as Delegates).owes()).toBe(false);
  a.delegates.holdReport("lamed", "Owed words.");
  fault.failing = args => args[0] === "comment";
  await a.view();
  expect((a.delegates as unknown as Delegates).owes()).toBe(true);
  expect(owes(latestSnapshot(a.entries))).toBe(true);
  fault.failing = undefined;
  await a.view();
  expect((a.delegates as unknown as Delegates).owes()).toBe(false);
  expect(owes(latestSnapshot(a.entries))).toBe(false);
});

test("the same failure after a close, twice over a reopen, is two comments", async () => {
  const text = "Build the mem widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "mem2", text, "First pass.");
  for (let time = 0; time < 2; time++) {
    if (time) await kata(["reopen", ref, "--json"]);
    await a.delegates.apply(a.started("mem2", text));
    await a.delegates.used("mem2");
    await closeByDelegate(ref, "mate-mem2");
    await a.delegates.exit("mem2", { outcome: "failed", reason: OVERLOADED });
  }
  expect((await reported(ref)).filter(body => body === FAILED)).toHaveLength(2);
});

test("a lost run's answer is kept once through failed tries, and told once when Kata refuses it", async () => {
  const a = lead(); const parent = await a.plan(["Build the nun widget", "Lead step"]);
  const ref = await childRef(parent, "Build the nun widget");
  a.store.put({ id: "nun2", sessionId: "nun2", leadSessionId: a.id, leadTeammate: LEAD, teammate: "mate-nun2", state: "settled", exited: "aborted", lostExit: true, ref, binding: { parent, workspace: a.ctx.cwd }, text: "" } as any);
  fault.failing = args => args[0] === "comment";
  for (let time = 0; time < 2; time++) await expectRejection(a.delegates.lateReport("nun2", "Lost words.", undefined, true), /permission denied/);
  expect((a.store.get("nun2") as any).earlier).toHaveLength(1);
  fault.failing = undefined;
  fault.refuse = args => args[0] === "comment" ? REFUSAL : undefined;
  expect(await a.delegates.lateReport("nun2", "Lost words.", undefined, true)).toBe(true);
  expect((a.store.get("nun2") as any).earlier).toBeUndefined();
  expect((await a.view()).text.match(/Lost words\./g)).toHaveLength(1);
});

test("a settle retried after an earlier answer landed still names the subagent's own comment as its finding", async () => {
  const text = "Build the kaf widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("kaf2", text));
  await a.delegates.used("kaf2");
  await ownNote(ref, "mate-kaf2");
  const own = (await show(ref)).comments.at(-1).uid;
  a.delegates.holdReport("kaf2", "Earlier words.");
  fault.failing = args => args[0] === "label";
  await a.delegates.exit("kaf2", { outcome: "completed", report: "Answer." });
  fault.failing = undefined;
  await a.view();
  expect((a.store.get("kaf2") as any).finding.uid).toBe(own);
});

test("a failure is posted on the closed issue after a host-worded stop was taken back", async () => {
  const text = "Build the samekh2 widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await worked(a, "stale", text, "First pass.");
  await a.delegates.apply(a.started("stale", text));
  await a.delegates.used("stale");
  fault.unreachable = () => true;
  await a.delegates.exit("stale", { outcome: "aborted", report: "Failed: aborted", synthetic: true });
  await a.delegates.woken("stale");
  fault.unreachable = undefined;
  await a.delegates.used("stale");
  await closeByDelegate(ref, "mate-stale");
  await a.delegates.exit("stale", { outcome: "failed", reason: OVERLOADED });
  expect(await reported(ref)).toContain(FAILED);
});

test("a report a plugin that knows no `sent` replaced is posted under a key of its own", async () => {
  const text = "Build the ayin2 widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("older", text));
  await a.delegates.used("older");
  fault.rewrite = (args, out) => args[0] === "comment" ? { code: 1, stdout: "", stderr: "timed out" } : out;
  await a.delegates.exit("older", { outcome: "completed", report: "Old words." });
  fault.rewrite = undefined;
  (a.store.get("older") as any).report = "New words.";
  await a.view();
  expect(await reported(ref)).toEqual(["Old words.", "New words."]);
});

test("a retried settle of a report that landed saves nothing new, and notes its end once", async () => {
  const a = lead(); const parent = await a.plan(["Build the qoph widget", "Lead step"]);
  await a.delegates.apply(a.started("qoph", "Build the qoph widget", { parent, workspace: a.ctx.cwd }));
  await a.delegates.used("qoph");
  fault.failing = args => args[0] === "meta" && args[1] === "unset" && args[3] === DELEGATE.subagent;
  await a.delegates.exit("qoph", { outcome: "completed", report: "Landed words.", end: "end-1" });
  await a.view();
  const saved = JSON.stringify(a.store.get("qoph"));
  await a.view();
  fault.failing = undefined;
  expect(JSON.stringify(a.store.get("qoph"))).toBe(saved);
  expect((a.store.get("qoph") as any).landed).toEqual(["end-1"]);
});

test("a report whose reply a closed issue refused is not noted as taken", async () => {
  const a = lead(); const parent = await a.plan(["Build the resh2 widget", "Lead step"]);
  await a.delegates.apply(a.started("resh2", "Build the resh2 widget", { parent, workspace: a.ctx.cwd, isTeammate: true }));
  await a.delegates.used("resh2");
  await a.delegates.exit("resh2", { outcome: "completed", report: "First words.", end: "end-1" });
  await a.delegates.woken("resh2");
  fault.refuse = args => args[0] === "comment" && args.includes("--reply") && args.some(arg => arg.includes("Second words.")) ? { code: 4, stdout: "", stderr: JSON.stringify({ error: { code: "issue_closed", message: "the issue is closed" } }) } : undefined;
  await a.delegates.exit("resh2", { outcome: "completed", report: "Second words.", end: "end-2" });
  fault.refuse = undefined;
  expect((a.store.get("resh2") as any).landed).toEqual(["end-1"]);
});

test("an answer the lead recorded from an end file is told once when a notice brings it again", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau2 widget", "Lead step"]);
  await a.delegates.apply(a.started("tau2", "Build the tau2 widget", { parent, workspace: a.ctx.cwd }));
  await a.delegates.used("tau2");
  const record = structuredClone(a.store.get("tau2")) as any;
  fault.failing = args => args[0] === "comment";
  a.delegates.restore([record], NO_JOB, undefined, [{ id: "tau2", end: "end-1", outcome: "completed", report: "Replayed words.", record }]);
  await a.view();
  await a.delegates.woken("tau2");
  a.delegates.restore([{ ...record, earlier: [{ text: "Replayed words.", refused: "this body is refused", end: "end-1" }] }], NO_JOB, undefined, [{ id: "tau2", end: "end-2", outcome: "ended", recorded: true }]);
  await a.view();
  expect((a.store.get("tau2") as any).earlier).toHaveLength(1);
  fault.failing = undefined;
  fault.refuse = args => args[0] === "comment" && args.some(arg => arg.includes("Replayed words.")) ? REFUSAL : undefined;
  await a.delegates.exit("tau2", { outcome: "completed", report: "Next words." });
  const told = `${(await a.view()).text}\n${(await a.view()).text}`;
  expect(told.split("Replayed words.")).toHaveLength(2);
});

test("a use behind the settle of a failed assignment keeps its text, and the retry takes the item", async () => {
  const text = "Build the lamedh widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  fault.unreachable = () => true;
  await a.delegates.apply(a.started("lamedh", text));
  fault.unreachable = undefined;
  // A call of the lead's ahead in the queue: the exit's settle has not run when the use arrives.
  const held = holdKata();
  fault.holding = held.before;
  const busy = a.view();
  await held.entered;
  const ending = a.delegates.apply({ type: "exited", id: "lamedh", outcome: "completed" });
  const use = a.delegates.retryAssignment("lamedh", { wake: false });
  held.release();
  await Promise.all([busy, ending, use]);
  fault.holding = undefined;
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: "mate-lamedh", [DELEGATE.subagent]: "lamedh" });
});

// A turn's stop settles every record as well, and the lead goes on after it.
for (const via of ["retryAssignment", "woken"] as const) test(`a run reported by \`${via}\` while a turn's stop settles the earlier exit gets the item back`, async () => {
  const text = `Build the ${via} widget`, name = `yod-${via}`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.used(name);
  // The exit's own settle meets an outage, so the stop makes it.
  fault.failing = args => args[0] === "comment";
  await a.delegates.exit(name, { outcome: "completed", report: "Words." });
  fault.failing = undefined;
  const held = holdKata(args => args[0] === "comment");
  fault.holding = held.before;
  const stop = a.core.session.settle(a.ctx);
  await held.entered;
  const use = via === "woken" ? a.delegates.woken(name) : a.delegates.retryAssignment(name, { wake: false });
  held.release();
  await Promise.all([stop, use]);
  fault.holding = undefined;
  // `woken` returns once its own work is done; the stop may still be reading the plan.
  await a.view();
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: `mate-${name}`, [DELEGATE.subagent]: name });
});

test("a second use that waits for a wake the lead's end overtook takes nothing up either", async () => {
  const text = "Build the kuf widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("kuf", text));
  await a.delegates.used("kuf");
  const held = holdKata(args => args[0] === "comment");
  fault.holding = held.before;
  const ending = a.delegates.exit("kuf", { outcome: "completed", report: "Words." });
  await held.entered;
  const closing = a.core.session.shutdown(a.ctx);
  const uses = [a.delegates.woken("kuf"), a.delegates.woken("kuf")];
  held.release();
  await Promise.all([ending, closing, ...uses]);
  fault.holding = undefined;
  const { issue } = await show(ref);
  expect(issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending" });
  expect(issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a use that waits behind the lead's end takes nothing up again", async () => {
  const text = "Build the tet widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("tet", text));
  await a.delegates.used("tet");
  const held = holdKata(args => args[0] === "comment");
  fault.holding = held.before;
  const ending = a.delegates.exit("tet", { outcome: "completed", report: "Words." });
  await held.entered;
  const closing = a.core.session.shutdown(a.ctx);
  const use = a.delegates.retryAssignment("tet", { wake: false });
  held.release();
  await Promise.all([ending, closing, use]);
  fault.holding = undefined;
  const { issue } = await show(ref);
  expect(issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending" });
  expect(issue.metadata[DELEGATE.subagent]).toBeUndefined();
});
