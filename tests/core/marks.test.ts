import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { strandedAttention } from "../../core/delegate-text";
import { LIMITS } from "../../core/limits";
import { isPrWaitMessage, mergeWaiting, META, oursToChange, sessionParentKeys, type Wait } from "../../core/model";
import { EVIDENCE, labelNames, MESSAGE, withBound } from "../support/kata-fixture";

// Which attention marks are the plugin's to change, and what it does with a person's.
const KEYS = sessionParentKeys("omp");
const PR = "https://github.com/o/r/pull/7";
const { kata, show, commentsOf, lead, resume, childRef, ticketRef, closesOf, fault } = delegatesFixture();
type Lead = ReturnType<typeof lead>;

const call = async (a: Lead, op: string, params: Record<string, unknown>) => {
  const result = await a.core.todo.apply(a.ctx, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const set = async (ref: string, values: Record<string, string>) => {
  for (const [key, value] of Object.entries(values)) await kata(["meta", "set", ref, key, value, "--json"]);
};
const metaOf = async (ref: string) => (await show(ref)).issue.metadata as Record<string, unknown>;
const question = { [META.attention]: "needs-human", [META.attentionMsg]: "Which API do I keep?" };
const wait = (kind: Wait["kind"], message: string, was?: Wait["was"]) => ({ [META.wait]: JSON.stringify({ kind, prs: kind === "block" ? [] : [PR], message, ...(was ? { was } : {}) }) });
const takeBack = (s: Lead) => withBound(LIMITS, 10_000, () => s.core.session.beforePrompt(s.ctx, {}));

const flag = (attention: string | undefined, message?: string, more: Record<string, unknown> = {}) =>
  ({ ...(attention ? { [META.attention]: attention } : {}), ...(message ? { [META.attentionMsg]: message } : {}), ...more });
for (const [name, meta, ours] of [
  ["nothing", {}, true],
  ["a cleared flag", flag("ok"), true],
  ["a note beside ok", flag("ok", "Mind the release."), false],
  ["a bare flag", flag("needs-human"), false],
  ["a question in a person's words", flag("needs-human", "Which API?"), false],
  ["a block as written", flag("stuck", "The vendor", wait("block", "The vendor")), true],
  ["a half-cleared block", flag("ok", "The vendor", wait("block", "The vendor")), true],
  ["a stuck somebody edited off a blocked task", flag("stuck", "The vendor, and legal", wait("block", "The vendor")), false],
  ["a blocked task's stuck in other words", flag("stuck", "The vendor, and legal", { ...wait("block", "The vendor"), [META.status]: "blocked" }), true],
  ["a block somebody escalated", flag("needs-human", "The vendor", { ...wait("block", "The vendor"), [META.status]: "blocked" }), false],
  ["a block without a record", flag("stuck", "The vendor", { [META.status]: "blocked" }), true],
  ["a bare needs-human on a blocked task", flag("needs-human", undefined, { [META.status]: "blocked" }), false],
  ["an earlier release's block over its PR block", flag("stuck", "The vendor", { [META.status]: "blocked", [META.prUrl]: PR, [META.prWait]: `Waiting on review of ${PR}` }), true],
  ["a PR wait being replaced", flag("needs-human", "Waiting on review of https://github.com/o/r/pull/8", wait("review", "Waiting on review of https://github.com/o/r/pull/8", ["needs-human", "Waiting on review of x"])), true],
  ["the message being replaced", flag("needs-human", "Waiting on review of x", wait("review", `Waiting on review of ${PR}`, ["needs-human", "Waiting on review of x"])), true],
  ["a PR block as written", flag("needs-human", `Waiting on review of ${PR}: eyes`, { [META.prWait]: `Waiting on review of ${PR}: eyes` }), true],
  ["a PR block somebody added to", flag("needs-human", `Waiting on review of ${PR}: eyes, not mine`, { [META.prWait]: `Waiting on review of ${PR}: eyes`, [META.prUrl]: PR }), false],
  ["a review wait without a record", flag("needs-human", `Waiting on review of ${PR}`, { [META.prUrl]: PR }), true],
  ["a merge wait", flag("needs-human", `Waiting on merge of ${PR}`), true],
  ["an end mark", flag("needs-human", "session ended with tasks still open"), true],
  ["an end mark turned stuck", flag("stuck", "session ended with tasks still open"), false],
  ["a hand back", flag("needs-human", "Subagent a ended without closing its issue; review its report and verification."), true],
  ["Kata's claim expiry", flag("needs-human", "claim expired without hand-off"), true],
  ["Kata's session end", flag("needs-human", "session ended without hand-off"), true],
] as const) test(`${name} is ${ours ? "the plugin's" : "not the plugin's"} to change`, () => {
  expect(oursToChange(meta)).toBe(ours);
});

test("a block over somebody else's question leaves it, comments its reason and says the question stands; done keeps it", async () => {
  const a = lead(); const parent = await a.plan(["Asked widget", "Lead step"]);
  const ref = await childRef(parent, "Asked widget");
  await set(ref, question);
  await call(a, "start", { task: "Asked widget" });
  const blocked = await call(a, "block", { task: "Asked widget", reason: "The vendor is down" });
  expect(blocked.text).toContain(`the question on ${ref}`);
  expect((await commentsOf(ref)).join("\n")).toContain("The vendor is down");
  expect(await metaOf(ref)).toMatchObject(question);
  await call(a, "done", { task: "Asked widget", message: MESSAGE, evidence: EVIDENCE });
  expect(await metaOf(ref)).toMatchObject(question);
});

for (const op of ["drop", "done"] as const) test(`${op} of a task waiting on its PR takes the plugin's wait off the closed issue`, async () => {
  const a = lead(); const parent = await a.plan([`Waits then ${op}`, "Lead step"]);
  const ref = await childRef(parent, `Waits then ${op}`);
  await call(a, "block", { task: `Waits then ${op}`, reason: "review", evidence: [`pr:${PR}`] });
  await call(a, op, { task: `Waits then ${op}`, message: MESSAGE, evidence: EVIDENCE });
  const meta = await metaOf(ref);
  expect(meta[META.attention]).toBe("ok");
  expect(meta[META.attentionMsg]).toBeUndefined();
});

test("the review label stays when the attention beside it is no longer the end's", async () => {
  const a = lead(); const parent = await a.plan(["Escalated alpha"]);
  await a.core.session.shutdown(a.ctx);
  await set(parent, { [META.attention]: "stuck" });
  const b = await resume(a);
  b.core.session.input("go on");
  await takeBack(b);
  expect(labelNames(await show(parent))).toContain("needs-review");
  expect(await metaOf(parent)).toMatchObject({ [META.attention]: "stuck" });
});

test("at a session's end a note a person left stays, and only the label and comment are added", async () => {
  const a = lead(); const parent = await a.plan(["Noted alpha"]);
  await set(parent, { [META.attentionMsg]: "Ship on Friday." });
  await a.core.session.shutdown(a.ctx);
  expect(await metaOf(parent)).toMatchObject({ [META.attention]: "ok", [META.attentionMsg]: "Ship on Friday.", [KEYS.endedMarks]: "label" });
  expect(labelNames(await show(parent))).toContain("needs-review");
});

test("an automatic parent with somebody's question stays open and the lead is told once; without it, the plugin's end marks go before the close", async () => {
  const a = lead(); const parent = await a.plan(["Parented alpha"]);
  await set(parent, question);
  const done = await call(a, "done", { task: "Parented alpha", message: MESSAGE, evidence: EVIDENCE });
  const next = await call(a, "view", {});
  expect((done.text + next.text).split(`automatic parent ${parent}`)).toHaveLength(2);
  await a.core.session.shutdown(a.ctx);
  expect((await show(parent)).issue.status).toBe("open");
  expect(await metaOf(parent)).toMatchObject(question);

  const b = lead(); const marked = await b.plan(["Parented beta"]);
  await b.core.session.shutdown(b.ctx);
  await kata(["close", await childRef(marked, "Parented beta"), "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  const c = await resume(b);
  await c.core.session.shutdown(c.ctx);
  expect((await closesOf(marked)).length).toBe(1);
  expect((await metaOf(marked))[META.attention]).toBe("ok");
  expect((await metaOf(marked))[META.attentionMsg]).toBeUndefined();
});

test("dropping a ticket step keeps a person's flag and says it stands", async () => {
  const ticket = await ticketRef("Flagged ticket");
  const a = lead(); await a.plan(["Lead step"]);
  await call(a, "append", { items: [`${ticket}: first pass`] });
  await call(a, "start", { task: `${ticket}: first pass` });
  await set(ticket, question);
  const dropped = await call(a, "drop", { task: `${ticket}: first pass`, message: "Not needed after all: the earlier pass already covered it." });
  expect(dropped.text).toContain(`the question on ${ticket}`);
  expect(await metaOf(ticket)).toMatchObject(question);
});

test("an end after a person edited the end message keeps their words", async () => {
  const a = lead(); const parent = await a.plan(["Twice ended alpha"]);
  await a.core.session.shutdown(a.ctx);
  await set(parent, { [META.attentionMsg]: "Waiting on the release." });
  const b = await resume(a);
  await b.core.session.shutdown(b.ctx);
  expect(await metaOf(parent)).toMatchObject({ [META.attention]: "needs-human", [META.attentionMsg]: "Waiting on the release." });
});

test("a block over a note beside ok keeps the note in a comment, and a PR block over a question shows once the question is gone", async () => {
  const a = lead(); const parent = await a.plan(["Noted widget", "Owed widget"]);
  const noted = await childRef(parent, "Noted widget"), owed = await childRef(parent, "Owed widget");
  await set(noted, { [META.attention]: "ok", [META.attentionMsg]: "Mind the release." });
  await call(a, "block", { task: "Noted widget", reason: "The vendor is down" });
  expect((await commentsOf(noted)).join("\n")).toContain("Mind the release.");
  await set(owed, question);
  await call(a, "block", { task: "Owed widget", reason: "review", evidence: [`pr:${PR}`] });
  expect(await metaOf(owed)).toMatchObject(question);
  await set(owed, { [META.attention]: "ok" });
  await call(a, "view", {});
  expect(await metaOf(owed)).toMatchObject({ [META.attention]: "needs-human", [META.attentionMsg]: `Waiting on review of ${PR}: review` });
});

test("a task unblocked and started again after its PR wait lost its URL ends with no flag", async () => {
  const a = lead(); const parent = await a.plan(["Lost URL widget"]);
  const ref = await childRef(parent, "Lost URL widget");
  await call(a, "block", { task: "Lost URL widget", reason: "review", evidence: [`pr:${PR}`] });
  await kata(["meta", "unset", ref, META.prUrl, "--json"]);
  await call(a, "view", {});
  await call(a, "unblock", { task: "Lost URL widget" });
  expect((await metaOf(ref))[META.attention]).toBe("ok");
  await call(a, "start", { task: "Lost URL widget" });
  expect((await metaOf(ref))[META.attention]).toBe("ok");
});

// A cut after each write of the writer and of the clearer: the next plan read ends where the whole write would have.
for (const cut of [1, 2, 3, 4]) test(`a PR block over a PR block cut after write ${cut} is finished by the next plan read`, async () => {
  const title = `Cut widget ${cut}`, next = "https://github.com/o/r/pull/8";
  const a = lead(); const parent = await a.plan([title]);
  const ref = await childRef(parent, title);
  await call(a, "block", { task: title, reason: "review", evidence: [`pr:${PR}`] });
  let writes = 0;
  fault.failing = args => args[0] === "meta" && (args[3] === META.wait || args[3] === META.attentionMsg || args[3] === META.attention) && ++writes > cut;
  await a.core.todo.apply(a.ctx, "block", { task: title, reason: "review", evidence: [`pr:${next}`] });
  fault.failing = undefined;
  await call(a, "view", {});
  const meta = await metaOf(ref);
  expect(meta[META.attention]).toBe("needs-human");
  expect(meta[META.attentionMsg]).toBe(`Waiting on review of ${next}: review`);
});

for (const cut of [0, 1, 2]) test(`an unblock cut after write ${cut} leaves a wait the next read shows whole, and a second unblock ends it`, async () => {
  const title = `Half cleared widget ${cut}`;
  const a = lead(); const parent = await a.plan([title]);
  const ref = await childRef(parent, title);
  await call(a, "block", { task: title, reason: "The vendor is down" });
  let writes = 0;
  fault.failing = args => args[0] === "meta" && (args[3] === META.wait || args[3] === META.attentionMsg || args[3] === META.attention) && ++writes > cut;
  await a.core.todo.apply(a.ctx, "unblock", { task: title });
  fault.failing = undefined;
  await call(a, "view", {});
  // Cut after its last attention write, both are cleared, which reads as a withdrawal; otherwise the wait is whole again.
  expect(await metaOf(ref)).toMatchObject(cut === 2 ? { [META.attention]: "ok" } : { [META.attention]: "stuck", [META.attentionMsg]: "The vendor is down" });
  await call(a, "unblock", { task: title });
  const meta = await metaOf(ref);
  expect(meta[META.attention]).toBe("ok");
  expect(meta[META.wait]).toBeUndefined();
});

for (const op of ["start", "done", "drop", "rm"] as const) test(`${op} of a blocked task removes its wait's record`, async () => {
  const title = `Recorded then ${op}`;
  const a = lead(); const parent = await a.plan([title, "Lead step"]);
  const ref = await childRef(parent, title);
  await call(a, "block", { task: title, reason: "The vendor is down" });
  if (op === "start") await call(a, "unblock", { task: title });
  await call(a, op, { task: title, message: MESSAGE, evidence: EVIDENCE });
  expect((await metaOf(ref))[META.wait]).toBeUndefined();
});

test("a close by hand and a reopening leave no record, so the task is not read as waiting", async () => {
  const a = lead(); const parent = await a.plan(["Closed by hand", "Lead step"]);
  const ref = await childRef(parent, "Closed by hand");
  await call(a, "block", { task: "Closed by hand", reason: "review", evidence: [`pr:${PR}`] });
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await call(a, "view", {});
  expect((await metaOf(ref))[META.wait]).toBeUndefined();
  await kata(["reopen", ref, "--json"]);
  await call(a, "view", {});
  expect((await metaOf(ref))[META.attention]).toBe("ok");
});

test("a ticket with three items shows the wait left over, and the agent's own work.pr_url stays", async () => {
  const ticket = await ticketRef("Three item ticket"), own = "https://github.com/o/r/pull/99";
  const a = lead(); await a.plan(["Lead step"]);
  const items = ["one", "two", "three"].map(name => `${ticket}: ${name}`);
  await call(a, "append", { items });
  await call(a, "block", { task: items[0]!, reason: "review", evidence: [`pr:${PR}`] });
  await call(a, "block", { task: items[1]!, reason: "Legal" });
  await call(a, "start", { task: items[2]! });
  await set(ticket, { [META.prUrl]: own });
  await call(a, "drop", { task: items[2]!, message: "Not needed after all: the earlier steps already cover it." });
  await call(a, "view", {});
  // The agent's URL is not the plan's to move, so the sibling's PR wait is not written over it.
  expect((await metaOf(ticket))[META.prUrl]).toBe(own);
  await call(a, "drop", { task: items[0]!, message: "Not needed after all: the earlier steps already cover it." });
  await call(a, "view", {});
  expect(await metaOf(ticket)).toMatchObject({ [META.attention]: "stuck", [META.attentionMsg]: "Legal", [META.prUrl]: own });
});

test("an earlier release's blocks, its URL and todo.pr_wait left over, are the plugin's and go with the work", async () => {
  const a = lead(); const parent = await a.plan(["Old blocked widget"]);
  const ref = await childRef(parent, "Old blocked widget");
  await set(ref, { [META.status]: "blocked", [META.prUrl]: PR, [META.prWait]: `Waiting on review of ${PR}`, [META.attention]: "stuck", [META.attentionMsg]: "Blocked in the omp plan." });
  await call(a, "view", {});
  await call(a, "unblock", { task: "Old blocked widget" });
  expect((await metaOf(ref))[META.attention]).toBe("ok");
  expect((await commentsOf(ref)).join("\n")).toContain("Blocked in the omp plan.");
});

test("a new pending step on a ticket an earlier step completed sets its todo.status back to pending", async () => {
  const ticket = await ticketRef("Two step ticket");
  const a = lead(); await a.plan(["Lead step"]);
  await call(a, "append", { items: [`${ticket}: first pass`] });
  await set(ticket, { [META.status]: "completed" });
  await call(a, "append", { items: [`${ticket}: second pass`] });
  expect((await metaOf(ticket))[META.status]).toBe("pending");
});

const reason = "Not needed after all: the earlier steps already cover it.";
const NEXT = "https://github.com/o/r/pull/8";
const onReview = (pr: string) => ({ [META.attention]: "needs-human", [META.attentionMsg]: `Waiting on review of ${pr}: review`, [META.prUrl]: pr });
const ticketSteps = async (title: string, names: string[]) => {
  const ticket = await ticketRef(title);
  const a = lead(); await a.plan(["Lead step"]);
  const items = names.map(name => `${ticket}: ${name}`);
  await call(a, "append", { items });
  const block = (at: number, pr?: string, why = "review") => call(a, "block", { task: items[at]!, reason: why, ...(pr ? { evidence: [`pr:${pr}`] } : {}) });
  return { a, ticket, items, block };
};

test("an unblocked PR step's URL stays the plugin's, so the other step's wait comes back when the work ends", async () => {
  const { a, ticket, items, block } = await ticketSteps("Unblocked step", ["one", "two", "three"]);
  await block(0, NEXT);
  await block(1, PR);
  await call(a, "start", { task: items[2]! });
  await call(a, "unblock", { task: items[1]! });
  await call(a, "done", { task: items[2]!, message: MESSAGE, evidence: EVIDENCE });
  await call(a, "view", {});
  expect(await metaOf(ticket)).toMatchObject(onReview(NEXT));
});

test("a step's merged PR finishes it while another step of the ticket is in progress", async () => {
  const { a, ticket, items, block } = await ticketSteps("Merged while working", ["one", "two", "three"]);
  await block(0, PR);
  await block(1, NEXT);
  await call(a, "start", { task: items[2]! });
  fault.refuse = args => args[0] === "pr" ? { code: 0, stderr: "", stdout: JSON.stringify({ state: args[2] === PR ? "MERGED" : "OPEN" }) } : undefined;
  const b = await resume(a);
  await b.core.tools.idle(5000);
  expect((await call(b, "view", {})).text).not.toContain("close it yourself");
  expect((await commentsOf(ticket)).join("\n")).toContain(PR);
});

test("an init that leaves out a ticket step waiting on several PRs writes nothing to the ticket", async () => {
  const { a, ticket, items } = await ticketSteps("Left out step", ["one"]);
  await call(a, "block", { task: items[0]!, reason: "review", evidence: [`pr:${PR}`, `pr:${NEXT}`] });
  const before = await metaOf(ticket);
  await call(a, "init", { items: ["Something else"], replace: true });
  expect(await metaOf(ticket)).toEqual(before);
  expect(oursToChange(before)).toBe(true);
});

test("a ticket left on a dropped step's flag loses it when the step worked on is paused", async () => {
  const { a, ticket, items, block } = await ticketSteps("Stale flag", ["one", "two"]);
  await call(a, "start", { task: items[1]! });
  await block(0, undefined, "Legal");
  await call(a, "drop", { task: items[0]!, message: reason });
  await call(a, "append", { items: [`${ticket}: three`] });
  await call(a, "start", { task: `${ticket}: three` });
  await call(a, "view", {});
  expect((await metaOf(ticket))[META.attention]).toBe("ok");
});

// The first block cut after each of its writes, on a plan task and on a ticket.
for (const cut of [1, 2, 3, 4, 5]) for (const on of ["task", "ticket"] as const) test(`a first PR block on a ${on} cut after write ${cut} is finished by the next plan read`, async () => {
  const title = `First cut ${on} ${cut}`;
  let a: Lead, ref: string, name: string;
  if (on === "task") {
    a = lead(); const parent = await a.plan([title]);
    ref = await childRef(parent, title); name = title;
  } else {
    const steps = await ticketSteps(title, ["one"]);
    a = steps.a; ref = steps.ticket; name = steps.items[0]!;
  }
  let writes = 0;
  const keys: string[] = [META.wait, META.status, META.prUrl, META.attentionMsg, META.attention];
  fault.failing = args => args[0] === "meta" && args[2] === ref && keys.includes(args[3]!) && ++writes > cut;
  await a.core.todo.apply(a.ctx, "block", { task: name, reason: "review", evidence: [`pr:${PR}`] });
  fault.failing = undefined;
  await call(a, "view", {});
  expect(await metaOf(ref)).toMatchObject(onReview(PR));
});

test("a changed block on a ticket that was cut off is written by the next plan read", async () => {
  const { a, ticket, items, block } = await ticketSteps("Changed block cut", ["one"]);
  await block(0, PR);
  fault.failing = args => args[0] === "meta" && args[1] === "set" && args[3] === META.attentionMsg;
  await a.core.todo.apply(a.ctx, "block", { task: items[0]!, reason: "review", evidence: [`pr:${NEXT}`] });
  fault.failing = undefined;
  await call(a, "view", {});
  expect(await metaOf(ticket)).toMatchObject(onReview(NEXT));
});

test("a state recorded for the earlier PR is neither told for the new one nor deleted", async () => {
  const a = lead(); const parent = await a.plan(["Moved PR widget"]);
  const ref = await childRef(parent, "Moved PR widget");
  await call(a, "block", { task: "Moved PR widget", reason: "review", evidence: [`pr:${PR}`] });
  await set(ref, { [META.prState]: "merged" });
  await set(ref, { [META.prUrl]: NEXT });
  const told = (await call(a, "view", {})).text + (await call(a, "view", {})).text;
  expect(told).not.toContain("as merged");
  expect((await metaOf(ref))[META.prState]).toBe("merged");
});

test("a question over a shown wait brings the wait back once flag and message are cleared; clearing without one withdraws it", async () => {
  const a = lead(); const parent = await a.plan(["Questioned wait", "Withdrawn wait"]);
  const asked = await childRef(parent, "Questioned wait"), withdrawn = await childRef(parent, "Withdrawn wait");
  for (const task of ["Questioned wait", "Withdrawn wait"]) await call(a, "block", { task, reason: "review", evidence: [`pr:${PR}`] });
  const clear = async (ref: string) => { await set(ref, { [META.attention]: "ok" }); await kata(["meta", "unset", ref, META.attentionMsg, "--json"]); };
  await set(asked, question);
  await call(a, "view", {});
  await clear(asked);
  await clear(withdrawn);
  await call(a, "view", {});
  expect(await metaOf(asked)).toMatchObject(onReview(PR));
  expect((await metaOf(withdrawn))[META.attentionMsg]).toBeUndefined();
});

test("a wait a person cleared by hand does not hold a follow-up off, and one under a released key still reads as the plugin's", () => {
  const released = { ...flag("needs-human", `Waiting on review of ${PR}: again`, wait("review", `Waiting on review of ${PR}: again`)), [META.prWait]: `Waiting on review of ${PR}: before` };
  expect(isPrWaitMessage(released, PR)).toBe(true);
  expect(mergeWaiting({ ...flag("ok", undefined, wait("merge", `Waiting on merge of ${PR}`)), [META.prUrl]: PR })).toBe(false);
});

test("the same block sent again restores a removed message and leaves a text somebody wrote over it", async () => {
  const a = lead(); const parent = await a.plan(["Resent widget", "Edited widget"]);
  const resent = await childRef(parent, "Resent widget"), edited = await childRef(parent, "Edited widget");
  const block = (task: string) => call(a, "block", { task, reason: "The vendor is down" });
  await block("Resent widget");
  await block("Edited widget");
  await kata(["meta", "unset", resent, META.attentionMsg, "--json"]);
  await set(edited, { [META.attentionMsg]: "The vendor, and legal" });
  await block("Resent widget");
  await block("Edited widget");
  expect(await metaOf(resent)).toMatchObject({ [META.attention]: "stuck", [META.attentionMsg]: "The vendor is down" });
  expect(await metaOf(edited)).toMatchObject({ [META.attentionMsg]: "The vendor, and legal" });
});

test("a ticket block whose process died at its first write is written after a resume", async () => {
  const { a, ticket, items } = await ticketSteps("Killed block", ["one"]);
  let saved: any[] | undefined;
  fault.failing = args => {
    if (args[0] !== "meta" || args[2] !== ticket || args[3] !== META.wait) return false;
    saved ??= structuredClone(a.entries);
    return true;
  };
  await a.core.todo.apply(a.ctx, "block", { task: items[0]!, reason: "review", evidence: [`pr:${PR}`] });
  fault.failing = undefined;
  const b = await resume(a, { entries: saved! });
  await call(b, "view", {});
  expect(await metaOf(ticket)).toMatchObject(onReview(PR));
});

test("a plain block brought back to a ticket keeps the PR URL an unblock left", async () => {
  const { a, ticket, items, block } = await ticketSteps("Kept URL", ["one", "two", "three"]);
  await block(0, PR);
  await call(a, "unblock", { task: items[0]! });
  await block(1, undefined, "Legal");
  await call(a, "start", { task: items[2]! });
  await call(a, "done", { task: items[2]!, message: MESSAGE, evidence: EVIDENCE });
  await call(a, "view", {});
  expect(await metaOf(ticket)).toMatchObject({ [META.attention]: "stuck", [META.attentionMsg]: "Legal", [META.prUrl]: PR });
});

test("a blocked step's wait is not written over a Workflow agent's mark for open child issues", async () => {
  const { a, ticket, block } = await ticketSteps("Stranded mark", ["one"]);
  await block(0, undefined, "Legal");
  const mark = { [META.attention]: "stuck", [META.attentionMsg]: strandedAttention("builder", ["kata#1"]) };
  await set(ticket, mark);
  await call(a, "view", {});
  expect(await metaOf(ticket)).toMatchObject(mark);
});
