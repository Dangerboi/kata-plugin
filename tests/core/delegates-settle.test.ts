import { expect, test } from "bun:test";
import { NO_JOB } from "../../core/kata-cli";
import { findingHandle } from "../../core/delegates";
import { handBackNotice } from "../../core/model";
import { slotAddress, slotKey, toSlot } from "../../core/inbox";
import { EVIDENCE, expectRejection, finishes, holdKata, MESSAGE, notifyHas } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// Delegate settle: handing back, rolling back, failed assignments, closed issues, and forks that share a delegate name.
const { run, cwd, kata, show, deleteIssue, labels, fault, lead, LEAD, taskOf, refOf, closeByDelegate, expectRolledBack, savedDelegates, withSnapshot, resume } = delegatesFixture();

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

// Kata after 0.24.0 has `kata notify --no-replace`; 0.24.0 refuses the flag.
let noReplace: Promise<boolean> | undefined;
const kataHasNoReplace = () => noReplace ??= notifyHas({ run, cwd }, "--no-replace");
async function handBackOverHeldRequest(name: string) {
  const a = lead(); const parent = await a.plan([`Build the ${name} widget`, "Lead step"]);
  const ref = await refOf(parent, `Build the ${name} widget`);
  await a.delegates.apply(a.started(name, `Build the ${name} widget`), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await kata(["notify", ref, "--to", `lead-actor/${LEAD}`, "--message", `held-request-${name}`, "--json"]);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  return { ref, view, slot: leadSlot(view) };
}
// The lead's request slot on the issue: the message it holds now.
function leadSlot(view: Awaited<ReturnType<typeof show>>): string {
  const [, held] = Object.entries(view.issue.metadata).find(([key]) => slotAddress(key) === `lead-actor/${LEAD}`) ?? [];
  return toSlot(typeof held === "string" ? JSON.parse(held) : held)?.message ?? "";
}

test("a second delegate that exits without closing replaces the plugin's own earlier hand-back notice on the lead's slot", async () => {
  const text = "Build the hbtwice widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started("hbtwiceA", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceA" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "hbtwiceA", outcome: "completed" }, NO_JOB);
  expect(leadSlot(await show(ref))).toContain("Subagent hbtwiceA completed without closing");
  await a.delegates.apply(a.started("hbtwiceB", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceB" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "hbtwiceB", outcome: "completed" }, NO_JOB);
  expect(leadSlot(await show(ref))).toContain("Subagent hbtwiceB completed without closing");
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
for (const [refusal, answer] of [["an old CLI", usageRefusal], ["an old daemon", { code: 3, stdout: JSON.stringify({ error: { code: "daemon_api_too_old", message: "notify --no-replace needs a newer daemon" } }), stderr: "" }]] as const) test(`a hand back still sends the plain notify when ${refusal} refuses --no-replace`, async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...answer } : out; };
  const name = refusal === "an old CLI" ? "hbcli" : "hbdaemon", text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started(name, text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false]);
  expect(JSON.stringify((await show(ref)).issue.metadata)).toContain(`Subagent ${name} completed without closing`);
});

test("a hand back after an old CLI refused --no-replace sends only the plain notify", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...usageRefusal } : out; };
  const a = lead(); const parent = await a.plan(["Build the hbrem1 widget", "Build the hbrem2 widget", "Lead step"]);
  for (const name of ["hbrem1", "hbrem2"]) {
    const ref = await refOf(parent, `Build the ${name} widget`);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`), NO_JOB);
    await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
    sent.length = 0;
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
    expect(sent.map(args => args.includes("--no-replace"))).toEqual(name === "hbrem1" ? [true, false] : [false]);
    expect(leadSlot(await show(ref))).toContain(`Subagent ${name} completed without closing`);
  }
});

test("a hand back after an old daemon refused --no-replace tries the flag again", async () => {
  const sent: string[][] = [];
  const refusal = { code: 3, stdout: JSON.stringify({ error: { code: "daemon_api_too_old", message: "notify --no-replace needs a newer daemon" } }), stderr: "" };
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...refusal } : out; };
  const a = lead(); await a.plan(["Build the hbdrem1 widget", "Build the hbdrem2 widget", "Lead step"]);
  for (const name of ["hbdrem1", "hbdrem2"]) {
    await a.delegates.apply(a.started(name, `Build the ${name} widget`), NO_JOB);
    await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
  }
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false, true, false]);
});

test("a hand back whose --no-replace notify is held by someone else's request sends no second notify and still completes", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return heldAnswer("a question"); };
  const text = "Build the hbconf widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started("hbconf", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hbconf" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "hbconf", outcome: "completed" }, NO_JOB);
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true]);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a hand back whose --no-replace notify is held by a hand-back notice sends the plain notify, which replaces it", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? heldAnswer(handBackNotice("earlier", "completed", "x-1")) : out; };
  const text = "Build the hbown widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started("hbown", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hbown" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "hbown", outcome: "completed" }, NO_JOB);
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false]);
  expect(leadSlot(await show(ref))).toContain("Subagent hbown completed without closing");
});

test("a follow-up on a handed-back issue clears the flag, its message, the label and the notify when the label write moves the revision", async () => {
  const a = lead(); const parent = await a.plan(["Build the hb1 widget", "Lead step"]);
  const ref = await refOf(parent, "Build the hb1 widget");
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hb1" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "hb1", outcome: "completed" }, NO_JOB);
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
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "hb1" }, NO_JOB);
  fault.rewrite = undefined;
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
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

// The finding line: the lead's next todo result names the handle of each settled delegate's finding.
type Lead = ReturnType<typeof lead> & { parent: string };
const todoText = async (a: ReturnType<typeof lead>, task: string) => (await a.core.todo.apply(a.ctx, "start", { task }, NO_JOB)).content[0].text as string;
const findingLines = (text: string) => text.split("\n").filter(line => line.includes("its finding is"));
const commentsBy = async (ref: string, teammate: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.teammate === teammate);
const handleIn = (ref: string, comment: { handle: string }) => `${ref}:${comment.handle.replace(/^c:/, "")}`;
// A delegate that works `title`, runs a tool and exits `outcome` without closing, having `reported` (or not) and written `own` comments first.
async function runs(a: Lead, name: string, title: string, { own = [], report, outcome = "completed" }: { own?: string[]; report?: string; outcome?: "completed" | "failed" | "aborted" | "ended" } = {}) {
  await a.delegates.apply(a.started(name, title), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  for (const body of own) await kata(["comment", await refOf(a.parent, title), "--teammate", `mate-${name}`, "--body", body, "--json"]);
  if (report) await a.delegates.apply({ type: "reported", id: name, text: report }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: name, outcome }, NO_JOB);
}
const withParent = async (titles: string[]): Promise<Lead> => { const a = Object.assign(lead(), { parent: "" }); a.parent = await a.plan([...titles, "Lead step", "Lead step two", "Lead step three"]); return a; };

test("a delegate that wrote its own comment and exited without closing is named in the lead's next todo result, with that comment's handle and no extra read", async () => {
  const a = await withParent(["Build the fa1 widget"]);
  const ref = await refOf(a.parent, "Build the fa1 widget");
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === ref) shows++; };
  await runs(a, "fa1", "Build the fa1 widget", { own: ["Built it; the notes are here."], report: "Built the fa1 widget." });
  fault.holding = undefined;
  const [mine] = await commentsBy(ref, "mate-fa1");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa1 finished ${ref}; its finding is ${handleIn(ref, mine)}`]);
  const baseline = shows;
  // The same delegate with no comment of its own needs one more read, for the report it posts.
  const b = await withParent(["Build the fa1b widget"]);
  const refB = await refOf(b.parent, "Build the fa1b widget");
  shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === refB) shows++; };
  await runs(b, "fa1b", "Build the fa1b widget", { report: "Built the fa1b widget." });
  fault.holding = undefined;
  expect(shows).toBe(baseline + 1);
});

test("a delegate that left no comment gets its posted report named, by the comment the post returned", async () => {
  const a = await withParent(["Build the fa2 widget"]);
  const ref = await refOf(a.parent, "Build the fa2 widget");
  await runs(a, "fa2", "Build the fa2 widget", { report: "Built the fa2 widget; all green." });
  const [report] = await commentsBy(ref, "mate-fa2");
  expect(report.body).toStartWith("Report from subagent fa2");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa2 finished ${ref}; its finding is ${handleIn(ref, report)}`]);
});

test("a delegate with two comments of its own is named by the newest, and its body never reaches the line", async () => {
  const a = await withParent(["Build the fa3 widget"]);
  const ref = await refOf(a.parent, "Build the fa3 widget");
  await runs(a, "fa3", "Build the fa3 widget", { own: ["First: a & b", "Second: <done> & verified"], report: "Built it." });
  const mine = await commentsBy(ref, "mate-fa3");
  expect(mine).toHaveLength(2);
  const lines = findingLines(await todoText(a, "Lead step"));
  expect(lines).toEqual([`Kata: fa3 finished ${ref}; its finding is ${handleIn(ref, mine[1])}`]);
  expect(lines[0]).not.toMatch(/[<&]/);
});

test("a delegate that closed its own issue after a comment is named by that comment", async () => {
  const a = await withParent(["Build the fa4 widget"]);
  const ref = await refOf(a.parent, "Build the fa4 widget");
  await a.delegates.apply(a.started("fa4", "Build the fa4 widget"), NO_JOB);
  await kata(["comment", ref, "--teammate", "mate-fa4", "--body", "All done, closing.", "--json"]);
  await closeByDelegate(ref, "mate-fa4");
  await a.delegates.apply({ type: "exited", id: "fa4", outcome: "completed" }, NO_JOB);
  const [mine] = await commentsBy(ref, "mate-fa4");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa4 finished ${ref}; its finding is ${handleIn(ref, mine)}`]);
});

test("a delegate that closed with a message and no comment gets its report posted and named", async () => {
  const a = await withParent(["Build the fa5 widget"]);
  const ref = await refOf(a.parent, "Build the fa5 widget");
  await a.delegates.apply(a.started("fa5", "Build the fa5 widget"), NO_JOB);
  await closeByDelegate(ref, "mate-fa5");
  await a.delegates.apply({ type: "reported", id: "fa5", text: "Closed it; the widget is built." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fa5", outcome: "completed" }, NO_JOB);
  const [report] = (await commentsBy(ref, "mate-fa5")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa5 finished ${ref}; its finding is ${handleIn(ref, report)}`]);
});

test("two delegates that settle before the lead's next todo call get one line each, in the order they settled, and a second call repeats neither", async () => {
  const a = await withParent(["Build the fa6 widget", "Build the fa6b widget"]);
  const ref = await refOf(a.parent, "Build the fa6 widget"), refB = await refOf(a.parent, "Build the fa6b widget");
  await runs(a, "fa6", "Build the fa6 widget", { report: "First built." });
  await runs(a, "fa6b", "Build the fa6b widget", { report: "Second built." });
  const [one] = await commentsBy(ref, "mate-fa6"), [two] = await commentsBy(refB, "mate-fa6b");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa6 finished ${ref}; its finding is ${handleIn(ref, one)}`, `Kata: fa6b finished ${refB}; its finding is ${handleIn(refB, two)}`]);
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([]);
});

test("a view result carries the finding line once, and the next todo result does not repeat it", async () => {
  const a = await withParent(["Build the fa7 widget"]);
  await runs(a, "fa7", "Build the fa7 widget", { report: "Built." });
  expect(findingLines((await a.view()).content[0].text)).toHaveLength(1);
  expect(findingLines((await a.view()).content[0].text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate's own todo result never carries the lead's finding line", async () => {
  const a = await withParent(["Build the fa8 widget", "Build the fa8b widget"]);
  await runs(a, "fa8", "Build the fa8 widget", { report: "Built." });
  await a.delegates.apply(a.started("fa8b", "Build the fa8b widget"), NO_JOB);
  expect(findingLines(await a.delegate("fa8b").unassigned())).toEqual([]);
  expect(findingLines((await a.delegate("fa8b").todo("view", {})).content[0].text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
});

test("a follow-up's new report replaces the finding and is named once; the first one is not named again", async () => {
  const a = await withParent(["Build the fa9 widget"]);
  const ref = await refOf(a.parent, "Build the fa9 widget");
  await runs(a, "fa9", "Build the fa9 widget", { report: "First pass." });
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
  await a.delegates.apply(a.started("fa9", "Build the fa9 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fa9" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fa9", text: "Second pass." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fa9", outcome: "completed" }, NO_JOB);
  const newest = (await commentsBy(ref, "mate-fa9")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Second pass.");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([`Kata: fa9 finished ${ref}; its finding is ${handleIn(ref, newest)}`]);
  expect(findingLines(await todoText(a, "Lead step three"))).toEqual([]);
});

test("a settle that fails after its report was posted is retried and names the same comment once", async () => {
  const a = await withParent(["Build the fb1 widget"]);
  const ref = await refOf(a.parent, "Build the fb1 widget");
  await a.delegates.apply(a.started("fb1", "Build the fb1 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fb1" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fb1", text: "Built fb1." }, NO_JOB);
  // The report lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.includes("--idempotency-key") && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fb1", outcome: "completed" }, NO_JOB);
  await a.core.session.stop(a.ctx, []);
  fault.failing = undefined;
  const reports = (await commentsBy(ref, "mate-fb1")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(1);
  const lines = findingLines(await todoText(a, "Lead step"));
  expect(lines).toEqual([`Kata: fb1 finished ${ref}; its finding is ${handleIn(ref, reports[0])}`]);
});

test("a report Kata already holds under its key with a shorter body settles the delegate instead of staying owed", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await refOf(a.parent, "Build the fb3 widget");
  await a.delegates.apply(a.started("fb3", "Build the fb3 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fb3" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fb3", text: "Built fb3, in full." }, NO_JOB);
  // A host that exited mid-write left a shortened copy of the report under the key the settle's retry will use.
  let planted = false;
  fault.holding = async args => {
    const at = args.indexOf("--idempotency-key");
    if (args[0] !== "comment" || at < 0 || !args[at + 1].includes("-report:") || planted) return;
    planted = true;
    await kata(["comment", ref, "--teammate", "mate-fb3", "--idempotency-key", args[at + 1], "--body", "Report from subagent fb3: Built", "--json"]);
  };
  await a.delegates.apply({ type: "exited", id: "fb3", outcome: "completed" }, NO_JOB);
  fault.holding = undefined;
  expect(planted).toBe(true);
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "fb3", state: "handed-back" }]);
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a read that fails after the report was posted still settles the delegate, with no line and no saved finding", async () => {
  const a = await withParent(["Build the fb2 widget"]);
  const ref = await refOf(a.parent, "Build the fb2 widget");
  await a.delegates.apply(a.started("fb2", "Build the fb2 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fb2" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fb2", text: "Built fb2." }, NO_JOB);
  // Only the read that follows the report's post fails: the settle's later comment and reads go through.
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fb2", outcome: "completed" }, NO_JOB);
  fault.holding = fault.failing = undefined;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "fb2", state: "handed-back" }]);
  expect(savedDelegates(a.entries)[0].finding).toBeUndefined();
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

// A read after the report's post that Kata cut short, or that lacks the posted comment, gives no handle: the settle completes, nothing is named or saved.
for (const [what, change] of [
  ["comments_truncated", (shown: any) => ({ ...shown, comments_truncated: true })],
  ["a comment list without the posted one", (shown: any) => ({ ...shown, comments: [] })],
] as const) test(`a read with ${what} after the report's post names nothing and saves no finding`, async () => {
  const a = await withParent([`Build the fd1 ${what.length} widget`]);
  const title = `Build the fd1 ${what.length} widget`, ref = await refOf(a.parent, title), name = `fd1${what.length}`;
  let posted = false;
  fault.rewrite = (args, out) => {
    if (args[0] === "comment") posted = true;
    if (!posted || args[0] !== "show" || args[1] !== ref || out.code) return out;
    return { ...out, stdout: JSON.stringify(change(JSON.parse(out.stdout))) };
  };
  await runs(a, name, title, { report: "Built it." });
  fault.rewrite = undefined;
  expect(await reportsBy(ref, `mate-${name}`)).toHaveLength(1);
  expect(savedDelegates(a.entries)[0].finding).toBeUndefined();
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate that left no comment and no report is not named", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await refOf(a.parent, "Build the fb3 widget");
  await runs(a, "fb3", "Build the fb3 widget");
  expect(await commentsBy(ref, "mate-fb3")).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a plugin report written earlier under the delegate's teammate is not its own comment: the follow-up report still posts and is named", async () => {
  const a = await withParent(["Build the fb4 widget"]);
  const ref = await refOf(a.parent, "Build the fb4 widget");
  await a.delegates.apply(a.started("fb4", "Build the fb4 widget"), NO_JOB);
  await kata(["comment", ref, "--teammate", "mate-fb4", "--body", "Report from subagent fb4:\n\nEarlier text.", "--json"]);
  await a.delegates.apply({ type: "ranTool", id: "fb4" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fb4", text: "Built fb4." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fb4", outcome: "completed" }, NO_JOB);
  const reports = (await commentsBy(ref, "mate-fb4")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(2);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fb4 finished ${ref}; its finding is ${handleIn(ref, reports[1])}`]);
});

test("a lead that never calls todo again sees nothing else: no inbox message and no extra comment on its issue", async () => {
  const a = await withParent(["Build the fb5 widget"]);
  const ref = await refOf(a.parent, "Build the fb5 widget");
  await runs(a, "fb5", "Build the fb5 widget", { report: "Built." });
  expect(JSON.stringify((await show(ref)).comments)).not.toContain("its finding is");
  expect(findingLines(await a.core.session.stop(a.ctx, []) ?? "")).toEqual([]);
});

for (const [outcome, word] of [["failed", "failed"], ["aborted", "was aborted on"]] as const) test(`a delegate that ${outcome} is named as "${word}" with its finding's handle`, async () => {
  const a = await withParent([`Build the fc-${outcome} widget`]);
  const title = `Build the fc-${outcome} widget`, ref = await refOf(a.parent, title);
  await runs(a, `fc-${outcome}`, title, { report: "Stopped half way.", outcome });
  const [report] = await commentsBy(ref, `mate-fc-${outcome}`);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fc-${outcome} ${word} ${ref}; its finding is ${handleIn(ref, report)}`]);
});

test("a delegate whose issue another delegate took over before it exited posts nothing and is not named", async () => {
  const a = await withParent(["Build the fc3 widget"]);
  const ref = await refOf(a.parent, "Build the fc3 widget");
  await a.delegates.apply(a.started("fc3", "Build the fc3 widget"), NO_JOB);
  await kata(["meta", "set", ref, "omp.subagent_id", "someone-else", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fc3", text: "Tried." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fc3", outcome: "completed" }, NO_JOB);
  expect(await commentsBy(ref, "mate-fc3")).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a follow-up that rolls back an idle assignment still names its posted report", async () => {
  const a = await withParent(["Build the fc4 widget"]);
  const ref = await refOf(a.parent, "Build the fc4 widget");
  await runs(a, "fc4", "Build the fc4 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fc4", "Build the fc4 widget"), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fc4", text: "Only an answer, no tool run." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fc4", outcome: "completed" }, NO_JOB);
  const newest = (await commentsBy(ref, "mate-fc4")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Only an answer");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([`Kata: fc4 finished ${ref}; its finding is ${handleIn(ref, newest)}`]);
});

test("a Kata outage during the settle names nothing until the retry has posted the report and read it back", async () => {
  const a = await withParent(["Build the fc5 widget"]);
  const ref = await refOf(a.parent, "Build the fc5 widget");
  await a.delegates.apply(a.started("fc5", "Build the fc5 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fc5" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fc5", text: "Built fc5." }, NO_JOB);
  fault.unreachable = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "fc5", outcome: "completed" }, NO_JOB);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
  fault.unreachable = undefined;
  await a.core.session.stop(a.ctx, []);
  const [report] = await commentsBy(ref, "mate-fc5");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([`Kata: fc5 finished ${ref}; its finding is ${handleIn(ref, report)}`]);
});

// A follow-up's report and the exit note are replies to the delegate's earlier report, plain where Kata refuses the reply.
const reportsBy = async (ref: string, teammate: string) => (await commentsBy(ref, teammate)).filter((c: any) => c.body.startsWith("Report from subagent"));
async function followUp(a: Lead, name: string, title: string, text: string, ranTool = true) {
  await a.delegates.apply(a.started(name, title), NO_JOB);
  if (ranTool) await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: name, text }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
}

test("a follow-up's report is a reply to the delegate's earlier report, the first report and the exit note's target stay as they were, and the finding moves to the reply", async () => {
  const a = await withParent(["Build the fg1 widget"]);
  const ref = await refOf(a.parent, "Build the fg1 widget");
  await runs(a, "fg1", "Build the fg1 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await followUp(a, "fg1", "Build the fg1 widget", "Second pass.");
  const [first, second] = await reportsBy(ref, "mate-fg1");
  expect(first.reply_to_uid).toBeUndefined();
  expect(second.body).toContain("Second pass.");
  expect(second.reply_to_uid).toBe(first.uid);
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([`Kata: fg1 finished ${ref}; its finding is ${handleIn(ref, second)}`]);
});

test("a follow-up run in which the delegate also wrote a comment is named by the newest comment under its teammate, which is the report the settle posted after it", async () => {
  const a = await withParent(["Build the fg1b widget"]);
  const ref = await refOf(a.parent, "Build the fg1b widget");
  await runs(a, "fg1b", "Build the fg1b widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg1b", "Build the fg1b widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fg1b" }, NO_JOB);
  await kata(["comment", ref, "--teammate", "mate-fg1b", "--body", "Second pass, in my own words.", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fg1b", text: "Second pass." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "fg1b", outcome: "completed" }, NO_JOB);
  const [first, own, newest] = (await commentsBy(ref, "mate-fg1b")).filter((c: any) => !c.body.includes("without closing its Kata issue"));
  expect(first.body).toStartWith("Report from subagent");
  expect(own.body).toBe("Second pass, in my own words.");
  expect(newest.body).toContain("Second pass.");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([`Kata: fg1b finished ${ref}; its finding is ${handleIn(ref, newest)}`]);
});

test("a follow-up after a delegate's own comment replies to that comment", async () => {
  const a = await withParent(["Build the fg2 widget"]);
  const ref = await refOf(a.parent, "Build the fg2 widget");
  await runs(a, "fg2", "Build the fg2 widget", { own: ["Built it; notes here."] });
  const [mine] = await commentsBy(ref, "mate-fg2");
  await todoText(a, "Lead step");
  await followUp(a, "fg2", "Build the fg2 widget", "More to say.");
  const [report] = await reportsBy(ref, "mate-fg2");
  expect(report.reply_to_uid).toBe(mine.uid);
});

test("the exit note of a delegate that left its issue open is a reply to its report", async () => {
  const a = await withParent(["Build the fg3 widget"]);
  const ref = await refOf(a.parent, "Build the fg3 widget");
  await runs(a, "fg3", "Build the fg3 widget", { report: "Built fg3." });
  const [report] = await reportsBy(ref, "mate-fg3");
  const note = ((await show(ref)).comments ?? []).find((c: any) => c.body.includes("without closing its Kata issue"));
  expect(note.reply_to_uid).toBe(report.uid);
  expect(report.reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier handle was never read is posted plain", async () => {
  const a = await withParent(["Build the fg4 widget"]);
  const ref = await refOf(a.parent, "Build the fg4 widget");
  await a.delegates.apply(a.started("fg4", "Build the fg4 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fg4" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fg4", text: "First." }, NO_JOB);
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fg4", outcome: "completed" }, NO_JOB);
  fault.holding = fault.failing = undefined;
  expect(savedDelegates(a.entries)[0].finding).toBeUndefined();
  await followUp(a, "fg4", "Build the fg4 widget", "Second.");
  const reports = await reportsBy(ref, "mate-fg4");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier comment Kata cannot find posts its report plain and surfaces no error", async () => {
  const a = await withParent(["Build the fg5 widget"]);
  const ref = await refOf(a.parent, "Build the fg5 widget");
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
  const ref = await refOf(a.parent, "Build the fg6b widget");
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
  const ref = await refOf(a.parent, "Build the fg6 widget");
  await runs(a, "fg6", "Build the fg6 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg6");
  await kata(["comment", ref, "--teammate", "mate-fg6", "--reply", handleIn(ref, first), "--body", "An earlier answer to it.", "--json"]);
  await followUp(a, "fg6", "Build the fg6 widget", "Second.");
  const posted = (await reportsBy(ref, "mate-fg6")).filter((c: any) => c.body.includes("Second."));
  expect(posted).toHaveLength(1);
  expect(posted[0].reply_to_uid).toBeUndefined();
});

test("an outage while a follow-up's reply posts is retried at the next settle and the report lands once, as a reply", async () => {
  const a = await withParent(["Build the fg7 widget"]);
  const ref = await refOf(a.parent, "Build the fg7 widget");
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
  const ref = await refOf(a.parent, "Build the fh1 widget");
  await a.delegates.apply(a.started("fh1", "Build the fh1 widget", { isTeammate: true }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fh1" }, NO_JOB);
  (a as any).store.get("fh1").held = `${"a".repeat(100_000)}\n\n${"b".repeat(100_000)}`;
  await a.delegates.apply({ type: "exited", id: "fh1", outcome: "aborted" }, NO_JOB);
  const [report, ...others] = await reportsBy(ref, "mate-fh1");
  expect(others).toEqual([]);
  expect(report.body.endsWith("\n\n(cut at 160000 characters)")).toBe(true);
  expect(report.body).toContain("a".repeat(100_000));
  expect(report.body).not.toContain("b".repeat(100_000));
  expect(report.body.length).toBeLessThan(160_000 + 200);
});

test("a settle retried after a follow-up's reply landed finds that reply again and posts nothing twice", async () => {
  const a = await withParent(["Build the fg8 widget"]);
  const ref = await refOf(a.parent, "Build the fg8 widget");
  await runs(a, "fg8", "Build the fg8 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg8");
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg8", "Build the fg8 widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "fg8" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "fg8", text: "Second." }, NO_JOB);
  // The reply lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fg8", outcome: "completed" }, NO_JOB);
  fault.failing = undefined;
  await a.view();
  const reports = await reportsBy(ref, "mate-fg8");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBe(first.uid);
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "fg8", state: "handed-back" }]);
});

test("a delegate's first report is a plain comment", async () => {
  const a = await withParent(["Build the fg9 widget"]);
  const ref = await refOf(a.parent, "Build the fg9 widget");
  await runs(a, "fg9", "Build the fg9 widget", { report: "First." });
  expect((await reportsBy(ref, "mate-fg9"))[0].reply_to_uid).toBeUndefined();
});

test("a follow-up that rolls back an idle assignment posts its report as a reply", async () => {
  const a = await withParent(["Build the fh1 widget"]);
  const ref = await refOf(a.parent, "Build the fh1 widget");
  await runs(a, "fh1", "Build the fh1 widget", { report: "First pass." });
  const [first] = await reportsBy(ref, "mate-fh1");
  await todoText(a, "Lead step");
  await followUp(a, "fh1", "Build the fh1 widget", "Only an answer.", false);
  const newest = (await reportsBy(ref, "mate-fh1")).at(-1);
  expect(newest.body).toContain("Only an answer.");
  expect(newest.reply_to_uid).toBe(first.uid);
});

test("a finding's handle is the delegate's ref and Kata's suffix, qualified as the ref is", () => {
  expect(findingHandle("abcd", "c:x7k2m9")).toBe("abcd:x7k2m9");
  expect(findingHandle("proj#abcd", "c:x7k2m9")).toBe("proj#abcd:x7k2m9");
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

// Hand-back clears pass `--if-from <the sender the slot was read with>`: a slot another sender filled since survives.
const slotText = (view: Awaited<ReturnType<typeof show>>, to: string): string => {
  const [, held] = Object.entries(view.issue.metadata).find(([key]) => slotAddress(key) === to) ?? [];
  return held === undefined ? "" : toSlot(typeof held === "string" ? JSON.parse(held) : held)?.message ?? "";
};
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
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started(name, text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
  return { a, ref, text };
}

test("a follow-up's take-back leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref, text } = await handedBack("ifa");
  const cleared = replaceBeforeClear(ref);
  await a.delegates.apply(a.started("ifa", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "ifa" }, NO_JOB);
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(slotText(await show(ref), `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the close tidy leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref } = await handedBack("ifb");
  const cleared = replaceBeforeClear(ref, true);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(slotText(await show(ref), `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the exit note's reply slot clear leaves a slot another sender filled meanwhile", async () => {
  const a = await withParent(["Build the ifc widget"]);
  const ref = await refOf(a.parent, "Build the ifc widget");
  const cleared = replaceBeforeClear(ref);
  await runs(a, "ifc", "Build the ifc widget", { report: "Built ifc." });
  expect(cleared).toHaveLength(1);
  expect(slotText(await show(ref), cleared[0]!)).toBe(await survivor("x"));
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
    const ref = await refOf(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`), NO_JOB);
    await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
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
  expect(slotText(view, `lead-actor/${LEAD}`)).toBe("");
  expect(slotText(view, "carol/other")).toBe("a person's own request");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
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
  await a.delegates.apply(a.started("ifk", text), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "ifk" }, NO_JOB);
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(slotText(await show(ref), `lead-actor/${LEAD}`)).toBe("");
});

test("a delegate's own core tidying a closed task of its plan clears the hand-back slot with --if-from too", async () => {
  const text = "Build the ifl widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await refOf(parent, text);
  await a.delegates.apply(a.started("ifl", text), NO_JOB);
  const own = a.delegate("ifl");
  expect((await own.todo("init", { items: ["Ifl sub step"] })).isError).toBeUndefined();
  const sub = await refOf(ref, "Ifl sub step");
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
    const ref = await refOf(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`), NO_JOB);
    await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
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
