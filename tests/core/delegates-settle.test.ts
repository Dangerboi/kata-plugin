import { LIMITS } from "../../core/limits";
import { expect, test } from "bun:test";
import { handBackNotice } from "../../core/delegate-text";
import { slotKey, slotOf } from "../../core/inbox";
import { describe } from "../../core/delegate-record";
import { EVIDENCE, expectRejection, finishes, holdKata, MESSAGE, notifyHas } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys, sessionParentKeys } from "../../core/model";
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");

// Delegate settle: handing back, rolling back, failed assignments, closed issues, and forks that share a delegate name.
const { run, cwd, kata, show, deleteIssue, labels, fault, lead, LEAD, taskOf, childRef, closeByDelegate, expectRolledBack, withSnapshot, resume } = delegatesFixture();

// Whether the delegate's exit is settled: nothing more is written to its issue.
const settled = (a: ReturnType<typeof lead>, id: string) => describe(a.store.get(id)!).settled;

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

// Kata after 0.24.0 has `kata notify --no-replace`; 0.24.0 refuses the flag.
let noReplace: Promise<boolean> | undefined;
const kataHasNoReplace = () => noReplace ??= notifyHas({ run, cwd }, "--no-replace");
async function handBackOverHeldRequest(name: string) {
  const a = lead(); const parent = await a.plan([`Build the ${name} widget`, "Lead step"]);
  const ref = await childRef(parent, `Build the ${name} widget`);
  await a.delegates.apply(a.started(name, `Build the ${name} widget`));
  await a.delegates.apply({ type: "ranTool", id: name });
  await kata(["notify", ref, "--to", `lead-actor/${LEAD}`, "--message", `held-request-${name}`, "--json"]);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  const view = await show(ref);
  return { ref, view, slot: await leadSlot(ref) };
}
// The message `to`'s request slot on an issue holds now, as Kata's inbox shows it ("" when the slot is empty).
async function slotText(ref: string, to: string): Promise<string> {
  const requests: { ref: string; message: string }[] = (await kata(["inbox", "--for", to, "--json"])).requests;
  return requests.find(r => ref.endsWith(r.ref))?.message ?? "";
}
const leadSlot = (ref: string) => slotText(ref, `lead-actor/${LEAD}`);
// A closed issue is not in the inbox: its slot is read from the metadata it is kept in.
const closedSlotText = async (ref: string, to: string) => slotOf((await show(ref)).issue.metadata[slotKey(to)])?.message ?? "";

test("a second delegate that exits without closing replaces the plugin's own earlier hand-back notice on the lead's slot", async () => {
  const text = "Build the hbtwice widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbtwiceA", text));
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceA" });
  await a.delegates.apply({ type: "exited", id: "hbtwiceA", outcome: "completed" });
  expect(await leadSlot(ref)).toContain("Subagent hbtwiceA completed without closing");
  await a.delegates.apply(a.started("hbtwiceB", text));
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceB" });
  await a.delegates.apply({ type: "exited", id: "hbtwiceB", outcome: "completed" });
  expect(await leadSlot(ref)).toContain("Subagent hbtwiceB completed without closing");
});

test("a hand back leaves a request someone else left the lead on that issue where Kata can refuse to replace it, and replaces it where it cannot", async () => {
  const { view, slot } = await handBackOverHeldRequest("hbheld");
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  const kept = await kataHasNoReplace();
  expect(slot).toEqual(kept ? "held-request-hbheld" : expect.stringContaining("Subagent hbheld completed without closing"));
});

const usageRefusal = { code: 2, stdout: "", stderr: JSON.stringify({ error: { kind: "usage", message: "unknown flag: --no-replace", exit_code: 2 } }) };
const heldAnswer = (message: string) => ({ code: 5, stdout: "", stderr: JSON.stringify({ error: { kind: "conflict", code: "notification_held", message: "the lead holds a request on this issue", exit_code: 5, data: { from: "someone", message } } }) });

test("a hand back after an old CLI refused --no-replace sends only the plain notify, and each hand back lands", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...usageRefusal } : out; };
  const a = lead(); const parent = await a.plan(["Build the hbrem1 widget", "Build the hbrem2 widget", "Lead step"]);
  for (const name of ["hbrem1", "hbrem2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    sent.length = 0;
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
    expect(sent.map(args => args.includes("--no-replace"))).toEqual(name === "hbrem1" ? [true, false] : [false]);
    expect(await leadSlot(ref)).toContain(`Subagent ${name} completed without closing`);
  }
});

test("a hand back after an old daemon refused --no-replace tries the flag again, and each hand back lands as a plain notify", async () => {
  const sent: string[][] = [];
  const refusal = { code: 3, stdout: JSON.stringify({ error: { code: "daemon_api_too_old", message: "notify --no-replace needs a newer daemon" } }), stderr: "" };
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...refusal } : out; };
  const a = lead(); const parent = await a.plan(["Build the hbdrem1 widget", "Build the hbdrem2 widget", "Lead step"]);
  for (const name of ["hbdrem1", "hbdrem2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
    expect(await leadSlot(ref)).toContain(`Subagent ${name} completed without closing`);
  }
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false, true, false]);
});

test("a hand back whose --no-replace notify is held by someone else's request sends no second notify and still completes", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return heldAnswer("a question"); };
  const text = "Build the hbconf widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbconf", text));
  await a.delegates.apply({ type: "ranTool", id: "hbconf" });
  await a.delegates.apply({ type: "exited", id: "hbconf", outcome: "completed" });
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true]);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a hand back whose --no-replace notify is held by a hand-back notice sends the plain notify, which replaces it", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? heldAnswer(handBackNotice("earlier", "completed", "x-1")) : out; };
  const text = "Build the hbown widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbown", text));
  await a.delegates.apply({ type: "ranTool", id: "hbown" });
  await a.delegates.apply({ type: "exited", id: "hbown", outcome: "completed" });
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false]);
  expect(await leadSlot(ref)).toContain("Subagent hbown completed without closing");
});

test("a follow-up on a handed-back issue clears the flag, its message, the label and the notify when the label write moves the revision", async () => {
  const a = lead(); const parent = await a.plan(["Build the hb1 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the hb1 widget");
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "hb1" });
  await a.delegates.apply({ type: "exited", id: "hb1", outcome: "completed" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
  // Kata after 0.24 bumps the revision on a label write, and its output shows the revision it leaves.
  fault.rewrite = async (args, out) => {
    const at = args.indexOf("label");
    if (at < 0 || args[at + 1] !== "rm" || out.code !== 0) return out;
    const target = args[at + 2]!;
    await kata(["meta", "set", target, "test.bump", "1", "--json"]);
    const written = JSON.parse(out.stdout);
    return { ...out, stdout: JSON.stringify({ ...written, issue: { ...written.issue, revision: (await show(target)).issue.revision } }) };
  };
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "hb1" });
  fault.rewrite = undefined;
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("an issue the lead closes after a delegate handed it back loses the hand-back's flag, message and notify at the next todo call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma2 widget");
  await a.delegates.apply(a.started("gamma2", "Build the gamma2 widget"));
  await a.delegates.apply({ type: "ranTool", id: "gamma2" });
  await a.delegates.apply({ type: "exited", id: "gamma2", outcome: "completed" });
  const handedBack = (await show(ref)).issue.metadata;
  expect(handedBack["work.attention"]).toBe("needs-human");
  expect(Object.keys(handedBack).filter(k => k.startsWith("notify."))).toHaveLength(1);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const view = await show(ref);
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok", [DELEGATE.status]: "completed" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("the lead's own done on a handed-back item clears the hand-back's flag, message and notify in the same call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma4 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma4 widget");
  await a.delegates.apply(a.started("gamma4", "Build the gamma4 widget"));
  await a.delegates.apply({ type: "ranTool", id: "gamma4" });
  await a.delegates.apply({ type: "exited", id: "gamma4", outcome: "completed" });
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toHaveLength(1);
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the gamma4 widget", message: MESSAGE, evidence: EVIDENCE });
  expect(done.failed).toBeUndefined();
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  expect(labels(view)).not.toContain("needs-review");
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

// The finding line: the lead's next todo result names the handle of each settled delegate's finding.
type Lead = ReturnType<typeof lead> & { parent: string };
const todoText = async (a: ReturnType<typeof lead>, task: string) => (await a.core.todo.apply(a.ctx, "start", { task })).text as string;
const findingLines = (text: string) => text.split("\n").filter(line => line.includes("its finding is"));
const commentsBy = async (ref: string, teammate: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.teammate === teammate);
// The line names the delegate, what it did, its issue and the comment of its finding: the issue's ref and the comment's handle suffix.
function expectFinding(lines: string[], name: string, verb: string, ref: string, comment: { handle: string }) {
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`${name} ${verb} ${ref}`);
  expect(lines[0]).toEndWith(`${ref}:${comment.handle.replace(/^c:/, "")}`);
}
// A delegate that works `title`, runs a tool and exits `outcome` without closing, having `reported` (or not) and written `own` comments first.
async function runs(a: Lead, name: string, title: string, { own = [], report, outcome = "completed" }: { own?: string[]; report?: string; outcome?: "completed" | "failed" | "aborted" | "ended" } = {}) {
  await a.delegates.apply(a.started(name, title));
  await a.delegates.apply({ type: "ranTool", id: name });
  for (const body of own) await kata(["comment", await childRef(a.parent, title), "--teammate", `mate-${name}`, "--body", body, "--json"]);
  if (report) await a.delegates.apply({ type: "reported", id: name, text: report });
  await a.delegates.apply({ type: "exited", id: name, outcome });
}
const withParent = async (titles: string[]): Promise<Lead> => { const a = Object.assign(lead(), { parent: "" }); a.parent = await a.plan([...titles, "Lead step", "Lead step two", "Lead step three"]); return a; };

test("a delegate that wrote its own comment and exited without closing is named in the lead's next todo result, with that comment's handle and no extra read", async () => {
  const a = await withParent(["Build the fa1 widget"]);
  const ref = await childRef(a.parent, "Build the fa1 widget");
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === ref) shows++; };
  await runs(a, "fa1", "Build the fa1 widget", { own: ["Built it; the notes are here."], report: "Built the fa1 widget." });
  fault.holding = undefined;
  const [mine] = await commentsBy(ref, "mate-fa1");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa1", "finished", ref, mine);
  const baseline = shows;
  // The same delegate with no comment of its own needs one more read, for the report it posts.
  const b = await withParent(["Build the fa1b widget"]);
  const refB = await childRef(b.parent, "Build the fa1b widget");
  shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === refB) shows++; };
  await runs(b, "fa1b", "Build the fa1b widget", { report: "Built the fa1b widget." });
  fault.holding = undefined;
  expect(shows).toBe(baseline + 1);
});

test("the finding line reads: the delegate, what it did, its issue, and the handle ref:suffix of the comment Kata holds", async () => {
  const a = await withParent(["Build the fa0 widget"]);
  const ref = await childRef(a.parent, "Build the fa0 widget");
  await runs(a, "fa0", "Build the fa0 widget", { report: "Built the fa0 widget." });
  const [report] = await commentsBy(ref, "mate-fa0");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa0 finished ${ref}; its finding is ${ref}:${report.handle.slice("c:".length)}`]);
});

test("a delegate that left no comment gets its posted report named, by the comment the post returned", async () => {
  const a = await withParent(["Build the fa2 widget"]);
  const ref = await childRef(a.parent, "Build the fa2 widget");
  await runs(a, "fa2", "Build the fa2 widget", { report: "Built the fa2 widget; all green." });
  const [report] = await commentsBy(ref, "mate-fa2");
  expect(report.body).toStartWith("Report from subagent fa2");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa2", "finished", ref, report);
});

test("a delegate with two comments of its own is named by the newest, and its body never reaches the line", async () => {
  const a = await withParent(["Build the fa3 widget"]);
  const ref = await childRef(a.parent, "Build the fa3 widget");
  await runs(a, "fa3", "Build the fa3 widget", { own: ["First: a & b", "Second: <done> & verified"], report: "Built it." });
  const mine = await commentsBy(ref, "mate-fa3");
  expect(mine).toHaveLength(2);
  const lines = findingLines(await todoText(a, "Lead step"));
  expectFinding(lines, "fa3", "finished", ref, mine[1]);
  expect(lines[0]).not.toMatch(/[<&]/);
});

test("a delegate that closed its own issue after a comment is named by that comment", async () => {
  const a = await withParent(["Build the fa4 widget"]);
  const ref = await childRef(a.parent, "Build the fa4 widget");
  await a.delegates.apply(a.started("fa4", "Build the fa4 widget"));
  await kata(["comment", ref, "--teammate", "mate-fa4", "--body", "All done, closing.", "--json"]);
  await closeByDelegate(ref, "mate-fa4");
  await a.delegates.apply({ type: "exited", id: "fa4", outcome: "completed" });
  const [mine] = await commentsBy(ref, "mate-fa4");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa4", "finished", ref, mine);
});

test("a delegate that closed with a message and no comment gets its report posted and named", async () => {
  const a = await withParent(["Build the fa5 widget"]);
  const ref = await childRef(a.parent, "Build the fa5 widget");
  await a.delegates.apply(a.started("fa5", "Build the fa5 widget"));
  await closeByDelegate(ref, "mate-fa5");
  await a.delegates.apply({ type: "reported", id: "fa5", text: "Closed it; the widget is built." });
  await a.delegates.apply({ type: "exited", id: "fa5", outcome: "completed" });
  const [report] = (await commentsBy(ref, "mate-fa5")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa5", "finished", ref, report);
});

test("two delegates that settle before the lead's next todo call get one line each, in the order they settled, and a second call repeats neither", async () => {
  const a = await withParent(["Build the fa6 widget", "Build the fa6b widget"]);
  const ref = await childRef(a.parent, "Build the fa6 widget"), refB = await childRef(a.parent, "Build the fa6b widget");
  await runs(a, "fa6", "Build the fa6 widget", { report: "First built." });
  await runs(a, "fa6b", "Build the fa6b widget", { report: "Second built." });
  const [one] = await commentsBy(ref, "mate-fa6"), [two] = await commentsBy(refB, "mate-fa6b");
  const lines = findingLines(await todoText(a, "Lead step"));
  expect(lines).toHaveLength(2);
  expectFinding([lines[0]!], "fa6", "finished", ref, one);
  expectFinding([lines[1]!], "fa6b", "finished", refB, two);
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([]);
});

test("a view result carries the finding line once, and the next todo result does not repeat it", async () => {
  const a = await withParent(["Build the fa7 widget"]);
  await runs(a, "fa7", "Build the fa7 widget", { report: "Built." });
  expect(findingLines((await a.view()).text)).toHaveLength(1);
  expect(findingLines((await a.view()).text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate's own todo result never carries the lead's finding line", async () => {
  const a = await withParent(["Build the fa8 widget", "Build the fa8b widget"]);
  await runs(a, "fa8", "Build the fa8 widget", { report: "Built." });
  await a.delegates.apply(a.started("fa8b", "Build the fa8b widget"));
  expect(findingLines(await a.delegate("fa8b").unassigned())).toEqual([]);
  expect(findingLines((await a.delegate("fa8b").todo("view", {})).text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
});

test("a follow-up's new report replaces the finding and is named once; the first one is not named again", async () => {
  const a = await withParent(["Build the fa9 widget"]);
  const ref = await childRef(a.parent, "Build the fa9 widget");
  await runs(a, "fa9", "Build the fa9 widget", { report: "First pass." });
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
  await a.delegates.apply(a.started("fa9", "Build the fa9 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fa9" });
  await a.delegates.apply({ type: "reported", id: "fa9", text: "Second pass." });
  await a.delegates.apply({ type: "exited", id: "fa9", outcome: "completed" });
  const newest = (await commentsBy(ref, "mate-fa9")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Second pass.");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fa9", "finished", ref, newest);
  expect(findingLines(await todoText(a, "Lead step three"))).toEqual([]);
});

test("a settle that fails after its report was posted is retried and names the same comment once", async () => {
  const a = await withParent(["Build the fb1 widget"]);
  const ref = await childRef(a.parent, "Build the fb1 widget");
  await a.delegates.apply(a.started("fb1", "Build the fb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb1" });
  await a.delegates.apply({ type: "reported", id: "fb1", text: "Built fb1." });
  // The report lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.includes("--idempotency-key") && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fb1", outcome: "completed" });
  await a.core.session.stop(a.ctx, []);
  fault.failing = undefined;
  const reports = (await commentsBy(ref, "mate-fb1")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(1);
  const lines = findingLines(await todoText(a, "Lead step"));
  expectFinding(lines, "fb1", "finished", ref, reports[0]);
});

test("a report Kata already holds under its key with a shorter body settles the delegate instead of staying owed", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await childRef(a.parent, "Build the fb3 widget");
  await a.delegates.apply(a.started("fb3", "Build the fb3 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb3" });
  await a.delegates.apply({ type: "reported", id: "fb3", text: "Built fb3, in full." });
  // A host that exited mid-write left a shortened copy of the report under the key the settle's retry will use.
  let planted = false;
  fault.holding = async args => {
    const at = args.indexOf("--idempotency-key");
    if (args[0] !== "comment" || at < 0 || !args[at + 1].includes("-report:") || planted) return;
    planted = true;
    await kata(["comment", ref, "--teammate", "mate-fb3", "--idempotency-key", args[at + 1], "--body", "Report from subagent fb3: Built", "--json"]);
  };
  await a.delegates.apply({ type: "exited", id: "fb3", outcome: "completed" });
  fault.holding = undefined;
  expect(planted).toBe(true);
  expect(settled(a, "fb3")).toBe(true);
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a read that fails after the report was posted still settles the delegate, with no line and no saved finding", async () => {
  const a = await withParent(["Build the fb2 widget"]);
  const ref = await childRef(a.parent, "Build the fb2 widget");
  await a.delegates.apply(a.started("fb2", "Build the fb2 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb2" });
  await a.delegates.apply({ type: "reported", id: "fb2", text: "Built fb2." });
  // Only the read that follows the report's post fails: the settle's later comment and reads go through.
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fb2", outcome: "completed" });
  fault.holding = fault.failing = undefined;
  expect(settled(a, "fb2")).toBe(true);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

// A read after the report's post that Kata cut short, or that lacks the posted comment, gives no handle: the settle completes, nothing is named or saved.
for (const [what, change] of [
  ["comments_truncated", (shown: any) => ({ ...shown, comments_truncated: true })],
  ["a comment list without the posted one", (shown: any) => ({ ...shown, comments: [] })],
] as const) test(`a read with ${what} after the report's post names nothing and saves no finding`, async () => {
  const a = await withParent([`Build the fd1 ${what.length} widget`]);
  const title = `Build the fd1 ${what.length} widget`, ref = await childRef(a.parent, title), name = `fd1${what.length}`;
  let posted = false;
  fault.rewrite = (args, out) => {
    if (args[0] === "comment") posted = true;
    if (!posted || args[0] !== "show" || args[1] !== ref || out.code) return out;
    return { ...out, stdout: JSON.stringify(change(JSON.parse(out.stdout))) };
  };
  await runs(a, name, title, { report: "Built it." });
  fault.rewrite = undefined;
  expect(await reportsBy(ref, `mate-${name}`)).toHaveLength(1);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate that left no comment and no report is not named", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await childRef(a.parent, "Build the fb3 widget");
  await runs(a, "fb3", "Build the fb3 widget");
  expect(await commentsBy(ref, "mate-fb3")).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a plugin report written earlier under the delegate's teammate is not its own comment: the follow-up report still posts and is named", async () => {
  const a = await withParent(["Build the fb4 widget"]);
  const ref = await childRef(a.parent, "Build the fb4 widget");
  await a.delegates.apply(a.started("fb4", "Build the fb4 widget"));
  await kata(["comment", ref, "--teammate", "mate-fb4", "--body", "Report from subagent fb4:\n\nEarlier text.", "--json"]);
  await a.delegates.apply({ type: "ranTool", id: "fb4" });
  await a.delegates.apply({ type: "reported", id: "fb4", text: "Built fb4." });
  await a.delegates.apply({ type: "exited", id: "fb4", outcome: "completed" });
  const reports = (await commentsBy(ref, "mate-fb4")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(2);
  expectFinding(findingLines(await todoText(a, "Lead step")), "fb4", "finished", ref, reports[1]);
});

test("a lead that never calls todo again sees nothing else: no inbox message and no extra comment on its issue", async () => {
  const a = await withParent(["Build the fb5 widget"]);
  const ref = await childRef(a.parent, "Build the fb5 widget");
  await runs(a, "fb5", "Build the fb5 widget", { report: "Built." });
  expect(JSON.stringify((await show(ref)).comments)).not.toContain("its finding is");
  expect(findingLines(await a.core.session.stop(a.ctx, []) ?? "")).toEqual([]);
});

for (const [outcome, word] of [["failed", "failed"], ["aborted", "was aborted on"]] as const) test(`a delegate that ${outcome} is named as "${word}" with its finding's handle`, async () => {
  const a = await withParent([`Build the fc-${outcome} widget`]);
  const title = `Build the fc-${outcome} widget`, ref = await childRef(a.parent, title);
  await runs(a, `fc-${outcome}`, title, { report: "Stopped half way.", outcome });
  const [report] = await commentsBy(ref, `mate-fc-${outcome}`);
  expectFinding(findingLines(await todoText(a, "Lead step")), `fc-${outcome}`, word, ref, report);
});

test("a delegate whose issue another delegate took over before it exited posts nothing and is not named", async () => {
  const a = await withParent(["Build the fc3 widget"]);
  const ref = await childRef(a.parent, "Build the fc3 widget");
  await a.delegates.apply(a.started("fc3", "Build the fc3 widget"));
  await kata(["meta", "set", ref, DELEGATE.subagent, "someone-else", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fc3", text: "Tried." });
  await a.delegates.apply({ type: "exited", id: "fc3", outcome: "completed" });
  expect(await commentsBy(ref, "mate-fc3")).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a follow-up that rolls back an idle assignment still names its posted report", async () => {
  const a = await withParent(["Build the fc4 widget"]);
  const ref = await childRef(a.parent, "Build the fc4 widget");
  await runs(a, "fc4", "Build the fc4 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fc4", "Build the fc4 widget"));
  await a.delegates.apply({ type: "reported", id: "fc4", text: "Only an answer, no tool run." });
  await a.delegates.apply({ type: "exited", id: "fc4", outcome: "completed" });
  const newest = (await commentsBy(ref, "mate-fc4")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Only an answer");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fc4", "finished", ref, newest);
});

test("a Kata outage during the settle names nothing until the retry has posted the report and read it back", async () => {
  const a = await withParent(["Build the fc5 widget"]);
  const ref = await childRef(a.parent, "Build the fc5 widget");
  await a.delegates.apply(a.started("fc5", "Build the fc5 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fc5" });
  await a.delegates.apply({ type: "reported", id: "fc5", text: "Built fc5." });
  fault.unreachable = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "fc5", outcome: "completed" });
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
  fault.unreachable = undefined;
  await a.core.session.stop(a.ctx, []);
  const [report] = await commentsBy(ref, "mate-fc5");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fc5", "finished", ref, report);
});

// A follow-up's report and the exit note are replies to the delegate's earlier report, plain where Kata refuses the reply.
const reportsBy = async (ref: string, teammate: string) => (await commentsBy(ref, teammate)).filter((c: any) => c.body.startsWith("Report from subagent"));
async function followUp(a: Lead, name: string, title: string, text: string, ranTool = true) {
  await a.delegates.apply(a.started(name, title));
  if (ranTool) await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "reported", id: name, text });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
}

test("a follow-up's report is a reply to the delegate's earlier report, the first report and the exit note's target stay as they were, and the finding moves to the reply", async () => {
  const a = await withParent(["Build the fg1 widget"]);
  const ref = await childRef(a.parent, "Build the fg1 widget");
  await runs(a, "fg1", "Build the fg1 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await followUp(a, "fg1", "Build the fg1 widget", "Second pass.");
  const [first, second] = await reportsBy(ref, "mate-fg1");
  expect(first.reply_to_uid).toBeUndefined();
  expect(second.body).toContain("Second pass.");
  expect(second.reply_to_uid).toBe(first.uid);
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fg1", "finished", ref, second);
});

test("a follow-up run in which the delegate also wrote a comment is named by the newest comment under its teammate, which is the report the settle posted after it", async () => {
  const a = await withParent(["Build the fg1b widget"]);
  const ref = await childRef(a.parent, "Build the fg1b widget");
  await runs(a, "fg1b", "Build the fg1b widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg1b", "Build the fg1b widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg1b" });
  await kata(["comment", ref, "--teammate", "mate-fg1b", "--body", "Second pass, in my own words.", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fg1b", text: "Second pass." });
  await a.delegates.apply({ type: "exited", id: "fg1b", outcome: "completed" });
  const [first, own, newest] = (await commentsBy(ref, "mate-fg1b")).filter((c: any) => !c.body.includes("without closing its Kata issue"));
  expect(first.body).toStartWith("Report from subagent");
  expect(own.body).toBe("Second pass, in my own words.");
  expect(newest.body).toContain("Second pass.");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fg1b", "finished", ref, newest);
});

test("a follow-up after a delegate's own comment replies to that comment", async () => {
  const a = await withParent(["Build the fg2 widget"]);
  const ref = await childRef(a.parent, "Build the fg2 widget");
  await runs(a, "fg2", "Build the fg2 widget", { own: ["Built it; notes here."] });
  const [mine] = await commentsBy(ref, "mate-fg2");
  await todoText(a, "Lead step");
  await followUp(a, "fg2", "Build the fg2 widget", "More to say.");
  const [report] = await reportsBy(ref, "mate-fg2");
  expect(report.reply_to_uid).toBe(mine.uid);
});

test("the exit note of a delegate that left its issue open is a reply to its report", async () => {
  const a = await withParent(["Build the fg3 widget"]);
  const ref = await childRef(a.parent, "Build the fg3 widget");
  await runs(a, "fg3", "Build the fg3 widget", { report: "Built fg3." });
  const [report] = await reportsBy(ref, "mate-fg3");
  const note = ((await show(ref)).comments ?? []).find((c: any) => c.body.includes("without closing its Kata issue"));
  expect(note.reply_to_uid).toBe(report.uid);
  expect(report.reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier handle was never read is posted plain", async () => {
  const a = await withParent(["Build the fg4 widget"]);
  const ref = await childRef(a.parent, "Build the fg4 widget");
  await a.delegates.apply(a.started("fg4", "Build the fg4 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg4" });
  await a.delegates.apply({ type: "reported", id: "fg4", text: "First." });
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fg4", outcome: "completed" });
  fault.holding = fault.failing = undefined;
  await followUp(a, "fg4", "Build the fg4 widget", "Second.");
  const reports = await reportsBy(ref, "mate-fg4");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier comment Kata cannot find posts its report plain and surfaces no error", async () => {
  const a = await withParent(["Build the fg5 widget"]);
  const ref = await childRef(a.parent, "Build the fg5 widget");
  await runs(a, "fg5", "Build the fg5 widget", { report: "First." });
  const gone = withSnapshot(a.entries, record => { record.finding.handle = `${ref}:zzzzzz`; });
  const b = Object.assign(await resume(a, { entries: gone }), { parent: a.parent });
  await followUp(b, "fg5", "Build the fg5 widget", "Second.");
  const reports = await reportsBy(ref, "mate-fg5");
  expect(reports).toHaveLength(2);
  expect(reports[1].body).toContain("Second.");
  expect(reports[1].reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier report sits on an issue that was closed since posts nothing on it", async () => {
  const a = await withParent(["Build the fg6b widget"]);
  const ref = await childRef(a.parent, "Build the fg6b widget");
  await runs(a, "fg6b", "Build the fg6b widget", { report: "First." });
  await a.view();
  await kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
  const attempts: string[][] = [];
  fault.holding = async args => { if (args[0] === "comment" && args.some(x => x.includes("Second, after the close."))) attempts.push(args); };
  await followUp(a, "fg6b", "Build the fg6b widget", "Second, after the close.");
  fault.holding = undefined;
  expect(attempts).toEqual([]);
  expect((await reportsBy(ref, "mate-fg6b")).filter((c: any) => c.body.includes("Second, after the close."))).toEqual([]);
});

test("a follow-up that repeats a reply already made to its target posts plain instead of being dropped", async () => {
  const a = await withParent(["Build the fg6 widget"]);
  const ref = await childRef(a.parent, "Build the fg6 widget");
  await runs(a, "fg6", "Build the fg6 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg6");
  await kata(["comment", ref, "--teammate", "mate-fg6", "--reply", first.handle, "--body", "An earlier answer to it.", "--json"]);
  await followUp(a, "fg6", "Build the fg6 widget", "Second.");
  const posted = (await reportsBy(ref, "mate-fg6")).filter((c: any) => c.body.includes("Second."));
  expect(posted).toHaveLength(1);
  expect(posted[0].reply_to_uid).toBeUndefined();
});

test("an outage while a follow-up's reply posts is retried at the next settle and the report lands once, as a reply", async () => {
  const a = await withParent(["Build the fg7 widget"]);
  const ref = await childRef(a.parent, "Build the fg7 widget");
  await runs(a, "fg7", "Build the fg7 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg7");
  await todoText(a, "Lead step");
  fault.unreachable = args => args[0] === "comment";
  await followUp(a, "fg7", "Build the fg7 widget", "Second.");
  expect((await reportsBy(ref, "mate-fg7")).filter((c: any) => c.body.includes("Second."))).toEqual([]);
  fault.unreachable = undefined;
  await a.core.session.stop(a.ctx, []);
  const posted = (await reportsBy(ref, "mate-fg7")).filter((c: any) => c.body.includes("Second."));
  expect(posted).toHaveLength(1);
  expect(posted[0].reply_to_uid).toBe(first.uid);
});

// A held report is bounded by every path that sets it from events (the first fold of a settle trims it before a failed settle holds the result again), so a record
// holding more than the limit with no newer report is set up on the store, as a snapshot saved before the limit applied would restore it.
test("reports held back with no newer report are posted cut to the report limit", async () => {
  const a = await withParent(["Build the fh1 widget"]);
  const ref = await childRef(a.parent, "Build the fh1 widget");
  await a.delegates.apply(a.started("fh1", "Build the fh1 widget", { isTeammate: true }));
  await a.delegates.apply({ type: "ranTool", id: "fh1" });
  a.store.get("fh1")!.held = `${"a".repeat(100_000)}\n\n${"b".repeat(100_000)}`;
  await a.delegates.apply({ type: "exited", id: "fh1", outcome: "aborted" });
  const [report, ...others] = await reportsBy(ref, "mate-fh1");
  expect(others).toEqual([]);
  const limit = LIMITS.reportChars;
  expect(report.body.endsWith(`\n\n(cut at ${limit} characters)`)).toBe(true);
  expect(report.body).toContain("a".repeat(100_000));
  expect(report.body.length).toBeLessThan(limit + 200);
});

test("a settle retried after a follow-up's reply landed finds that reply again and posts nothing twice", async () => {
  const a = await withParent(["Build the fg8 widget"]);
  const ref = await childRef(a.parent, "Build the fg8 widget");
  await runs(a, "fg8", "Build the fg8 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg8");
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg8", "Build the fg8 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg8" });
  await a.delegates.apply({ type: "reported", id: "fg8", text: "Second." });
  // The reply lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fg8", outcome: "completed" });
  fault.failing = undefined;
  await a.view();
  const reports = await reportsBy(ref, "mate-fg8");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBe(first.uid);
  expect(settled(a, "fg8")).toBe(true);
});

test("a delegate's first report is a plain comment", async () => {
  const a = await withParent(["Build the fg9 widget"]);
  const ref = await childRef(a.parent, "Build the fg9 widget");
  await runs(a, "fg9", "Build the fg9 widget", { report: "First." });
  expect((await reportsBy(ref, "mate-fg9"))[0].reply_to_uid).toBeUndefined();
});

test("a follow-up that rolls back an idle assignment posts its report as a reply", async () => {
  const a = await withParent(["Build the fh1 widget"]);
  const ref = await childRef(a.parent, "Build the fh1 widget");
  await runs(a, "fh1", "Build the fh1 widget", { report: "First pass." });
  const [first] = await reportsBy(ref, "mate-fh1");
  await todoText(a, "Lead step");
  await followUp(a, "fh1", "Build the fh1 widget", "Only an answer.", false);
  const newest = (await reportsBy(ref, "mate-fh1")).at(-1);
  expect(newest.body).toContain("Only an answer.");
  expect(newest.reply_to_uid).toBe(first.uid);
});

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

// Hand-back clears pass `--if-from <the sender the slot was read with>`: a slot another sender filled since survives.
// Kata 0.24.0 has no `kata notify --if-from`: the plugin falls back to the plain clear there, which empties any slot.
let ifFrom: Promise<boolean> | undefined;
const kataHasIfFrom = () => ifFrom ??= notifyHas({ run, cwd }, "--if-from");
// What a lead slot another sender filled before the clear holds afterwards.
const survivor = async (text: string) => (await kataHasIfFrom()) ? text : "";
// The clears one tidy sends: with --if-from, then on a Kata without the flag the plain clear after the refusal.
const clearFlags = async () => (await kataHasIfFrom()) ? [true] : [true, false];
const isClear = (args: string[]) => args[0] === "notify" && args.includes("--clear");
// Replaces the slot a clear is about to empty with another sender's request, once.
// A closed issue takes no notify, so there the other sender's slot is written as metadata.
function replaceBeforeClear(ref: string, closed = false) {
  const cleared: string[] = [];
  fault.holding = async args => {
    if (!isClear(args) || cleared.length) return;
    const to = args[args.indexOf("--to") + 1]!;
    cleared.push(to);
    if (closed) await kata(["meta", "set", ref, slotKey(to), JSON.stringify({ from: "mallory", message: "x" }), "--json"]);
    else await kata(["notify", ref, "--to", to, "--message", "x", "--json"], undefined, { KATA_AUTHOR: "mallory" });
  };
  return cleared;
}
async function handedBack(name: string) {
  const text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  return { a, ref, text };
}

test("a follow-up's take-back leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref, text } = await handedBack("ifa");
  const cleared = replaceBeforeClear(ref);
  await a.delegates.apply(a.started("ifa", text));
  await a.delegates.apply({ type: "ranTool", id: "ifa" });
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await slotText(ref, `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the close tidy leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref } = await handedBack("ifb");
  const cleared = replaceBeforeClear(ref, true);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await closedSlotText(ref, `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the exit note's reply slot clear leaves a slot another sender filled meanwhile", async () => {
  const a = await withParent(["Build the ifc widget"]);
  const ref = await childRef(a.parent, "Build the ifc widget");
  const cleared = replaceBeforeClear(ref);
  await runs(a, "ifc", "Build the ifc widget", { report: "Built ifc." });
  expect(cleared).toHaveLength(1);
  expect(await slotText(ref, cleared[0]!)).toBe(await survivor("x"));
});

test("the close tidy clears each hand-back notice with the sender its own slot holds", async () => {
  const { a, ref } = await handedBack("ifd");
  const sent: string[][] = [];
  await kata(["notify", ref, "--to", "bob/mate", "--message", handBackNotice("other", "completed", ref), "--json"], undefined, { KATA_AUTHOR: "mallory" });
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const fromOf = (to: string) => { const args = sent.find(s => s[s.indexOf("--to") + 1] === to && s.includes("--if-from"))!; return args[args.indexOf("--if-from") + 1]; };
  if (await kataHasIfFrom()) {
    expect(fromOf(`lead-actor/${LEAD}`)).toBe("lead-actor");
    expect(fromOf("bob/mate")).toBe("mallory");
  } else {
    // After the first refusal the core sends only the plain clear, one per slot.
    expect(sent.filter(args => !args.includes("--if-from")).map(args => args[args.indexOf("--to") + 1]).sort()).toEqual([`lead-actor/${LEAD}`, "bob/mate"].sort());
  }
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a CLI that refuses --if-from gets the plain clear, and the next clear in that core sends only the plain clear", async () => {
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  const a = lead(); const parent = await a.plan(["Build the iff1 widget", "Build the iff2 widget", "Lead step"]);
  const refs: string[] = [];
  for (const name of ["iff1", "iff2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }
  for (const [at, ref] of refs.entries()) {
    sent.length = 0;
    await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
    await a.view();
    expect(sent.map(args => args.includes("--if-from"))).toEqual(at === 0 ? [true, false] : [false]);
    expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  }
});

test("an outage during the plain clear after an --if-from refusal latches nothing: the next settle asks with --if-from again", async () => {
  const { a, ref } = await handedBack("ifg");
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  fault.unreachable = args => isClear(args) && !args.includes("--if-from");
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view().catch(() => {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  fault.unreachable = undefined; sent.length = 0;
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a daemon outage on a clear is no flag refusal: no plain clear, nothing latched, and the retry sends --if-from", async () => {
  const { a, ref } = await handedBack("ifh");
  const sent: string[][] = [];
  fault.unreachable = args => { if (!isClear(args)) return false; sent.push(args); return true; };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view().catch(() => {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true]);
  fault.unreachable = undefined; sent.length = 0;
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual(await clearFlags());
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a slot with a blank sender is cleared with the plain clear", async () => {
  const { a, ref } = await handedBack("ifi");
  const [key] = Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."));
  await kata(["meta", "set", ref, key!, JSON.stringify({ from: "", message: handBackNotice("ifi", "completed", ref) }), "--json"]);
  const sent: string[][] = [];
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("--if-from");
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a slot already cleared before the close tidy's clear runs is no error, and the rest of the tidy and other recipients' slots stay as they were", async () => {
  const { a, ref } = await handedBack("ifj");
  await kata(["notify", ref, "--to", "carol/other", "--message", "a person's own request", "--json"], undefined, { KATA_AUTHOR: "mallory" });
  const emptied: string[] = [];
  fault.holding = async args => {
    if (!isClear(args) || !args.includes("--if-from") || emptied.length) return;
    emptied.push(args[args.indexOf("--to") + 1]!);
    await kata(["notify", ref, "--to", emptied[0]!, "--clear", "--json"]);
  };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const view = await show(ref);
  expect(emptied).toEqual([`lead-actor/${LEAD}`]);
  expect(await closedSlotText(ref, `lead-actor/${LEAD}`)).toBe("");
  expect(await closedSlotText(ref, "carol/other")).toBe("a person's own request");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata["todo.status"]).toBe("completed");
});

test("a slot another delegate of the same lead filled meanwhile is cleared: --if-from compares the actor alone", async () => {
  const { a, ref, text } = await handedBack("ifk");
  const cleared: string[] = [];
  // Same actor as the lead, another teammate: the sender Kata keeps is the actor.
  fault.holding = async args => {
    if (!isClear(args) || cleared.length) return;
    cleared.push(args[args.indexOf("--to") + 1]!);
    await kata(["notify", ref, "--to", cleared[0]!, "--message", "x", "--teammate", "mate-sibling", "--json"]);
  };
  await a.delegates.apply(a.started("ifk", text));
  await a.delegates.apply({ type: "ranTool", id: "ifk" });
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await slotText(ref, `lead-actor/${LEAD}`)).toBe("");
});

test("a delegate's own core tidying a closed task of its plan clears the hand-back slot with --if-from too", async () => {
  const text = "Build the ifl widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("ifl", text));
  const own = a.delegate("ifl");
  expect((await own.todo("init", { items: ["Ifl sub step"] })).failed).toBeUndefined();
  const sub = await childRef(ref, "Ifl sub step");
  await kata(["notify", sub, "--to", `lead-actor/${LEAD}`, "--message", handBackNotice("ifl", "completed", sub), "--json"]);
  await closeByDelegate(sub, "mate-ifl");
  const sent: string[][] = [];
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await own.todo("view", {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual(await clearFlags());
  expect(sent[0]![sent[0]!.indexOf("--if-from") + 1]).toBe("lead-actor");
  expect(Object.keys((await show(sub)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a resumed lead's new core asks with --if-from again once, after the earlier core fell back to the plain clear", async () => {
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  const a = lead(); const parent = await a.plan(["Build the ifm1 widget", "Build the ifm2 widget", "Lead step"]);
  const refs: string[] = [];
  for (const name of ["ifm1", "ifm2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }
  await kata(["close", refs[0]!, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  sent.length = 0;
  const b = await resume(a);
  await kata(["close", refs[1]!, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await b.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  expect(Object.keys((await show(refs[1]!)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

// Notices about a delegate are told by what they are about, not by a key the session may trim.
const fillToldKeys = async (a: Lead, prefix: string) => {
  for (let i = 0; i < LIMITS.toldNoticeKeys + 20; i++) a.core.todo.tell(a.ctx, `${prefix}:${i}`, `Kata: filler ${prefix} ${i}.`);
  await a.view();
};

test("a finding is told once however many other notices the session has told", async () => {
  const a = await withParent(["Build the fz1 widget"]);
  const ref = await childRef(a.parent, "Build the fz1 widget");
  await runs(a, "fz1", "Build the fz1 widget", { report: "Built the fz1 widget." });
  expectFinding(findingLines(await todoText(a, "Lead step")), "fz1", "finished", ref, (await commentsBy(ref, "mate-fz1"))[0]);
  await fillToldKeys(a, "fz1");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([]);
});

test("a delegate that fails before any tool again with the same reason is told again, and each only once", async () => {
  const a = await withParent(["Build the fz2 widget"]);
  const failures = async (task: string) => (await todoText(a, task)).split("\n").filter(line => line.includes("boom fz2"));
  await a.delegates.apply(a.started("fz2", "Build the fz2 widget"));
  await a.delegates.apply({ type: "exited", id: "fz2", outcome: "failed", reason: "boom fz2" });
  expect(await failures("Lead step")).toHaveLength(1);
  await fillToldKeys(a, "fz2");
  expect(await failures("Lead step two")).toHaveLength(0);
  await a.delegates.woken("fz2");
  await a.delegates.apply({ type: "exited", id: "fz2", outcome: "failed", reason: "boom fz2" });
  expect(await failures("Lead step three")).toHaveLength(1);
  expect(await failures("Lead step three")).toHaveLength(0);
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
