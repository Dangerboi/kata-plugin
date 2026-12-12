import { expect, test } from "bun:test";
import { NO_JOB } from "../../core/kata-cli";
import { delegateKeys } from "../../core/model";
import { eventually, EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// A done on an item whose child issues belong to agents of a Workflow run is held and made whole once they close; anything that moves the item meanwhile drops it.
// The Workflow hosts only deliver the agents' events; the rule is the core's.
const { lead, resume, show, ticketRef, closeByDelegate, labels } = delegatesFixture();
const DELEGATE = delegateKeys("omp");

type Lead = ReturnType<typeof lead>;
const ITEM = "Implement parser module";
const TEXT = `Work "${ITEM}"`;

/** Two agents of one run name the item: the first holds it, the second gets a child issue under it. Both have run a tool and the first has handed the item back. */
async function shared(a: Lead, run: string, first = "w1", second = "w2") {
  const spawn = async (id: string, call: string) => { await a.delegates.check([TEXT], call, { run }, NO_JOB); await a.delegates.apply(a.started(id, TEXT, { call, run }), NO_JOB); };
  await spawn(first, `${first}-call`);
  await spawn(second, `${second}-call`);
  const item = a.delegates.agent(first)!.ref!, child = a.delegates.agent(second)!.ref!;
  expect(child).not.toBe(item);
  for (const id of [second, first]) {
    await a.delegates.apply({ type: "ranTool", id }, NO_JOB);
    await a.delegates.apply({ type: "reported", id, text: `${id} finished.` }, NO_JOB);
    await a.delegates.apply({ type: "exited", id, outcome: "completed" }, NO_JOB);
  }
  await a.view();
  await eventually(async () => (await show(item)).issue.metadata[DELEGATE.subagent], undefined);
  return { item, child };
}
const lead_done = (a: Lead, task = ITEM) => a.core.todo.apply(a.ctx, "done", { task, message: MESSAGE, evidence: EVIDENCE }, NO_JOB);
const settle = async (a: Lead) => { await a.view(); await a.view(); };

test("the lead's done on an item whose child issues are open is held and made once they close", async () => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, "wf_d");
  const done = await lead_done(a);
  expect(done.failed, done.text).toBeFalsy();
  expect(done.text).toContain(child);
  expect((await show(item)).issue.status).toBe("open");
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await eventually(async () => (await show(item)).issue.status, "closed");
});

test("a held done does not land once the lead blocked or started the item again, or once another agent took it up", async () => {
  const cases: [string, (a: Lead) => Promise<unknown>][] = [
    ["the lead blocks it", (a) => a.core.todo.apply(a.ctx, "block", { task: ITEM, reason: "waiting on the review" }, NO_JOB)],
    ["the lead starts it again", (a) => a.core.todo.apply(a.ctx, "start", { task: ITEM }, NO_JOB)],
    ["another run's agent takes it up", async (a) => {
      await a.delegates.check([TEXT], "late-call", { run: "wf_other" }, NO_JOB);
      await a.delegates.apply(a.started("late", TEXT, { call: "late-call", run: "wf_other" }), NO_JOB);
      await a.delegates.apply({ type: "ranTool", id: "late" }, NO_JOB);
      await a.delegates.apply({ type: "exited", id: "late", outcome: "completed" }, NO_JOB);
    }],
  ];
  for (const [name, change] of cases) {
    const a = lead();
    await a.plan([ITEM, "Lead step"]);
    const { item, child } = await shared(a, `wf_${cases.findIndex(c => c[0] === name)}`);
    expect((await lead_done(a)).failed).toBeFalsy();
    await change(a);
    await closeByDelegate(child, "mate-w2");
    await settle(a);
    expect((await show(item)).issue.status, name).toBe("open");
  }
});

test("the lead's done on the last item of a ticket whose children are agents' child issues is held and closes the ticket once they close", async () => {
  const ticket = await ticketRef("Parser ticket");
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: ${ITEM}`] }, NO_JOB);
  const { child } = await shared(a, "wf_k");
  expect((await lead_done(a)).failed).toBeFalsy();
  expect((await show(ticket)).issue.status).toBe("open");
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await eventually(async () => (await show(ticket)).issue.status, "closed");
});

test("a held done survives the session's restart: the children are still the agents' and the item closes after them", async () => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, "wf_s");
  expect((await lead_done(a)).failed).toBeFalsy();
  const b = await resume(a);
  await b.view();
  expect((await show(item)).issue.status).toBe("open");
  await closeByDelegate(child, "mate-w2");
  await settle(b);
  await eventually(async () => (await show(item)).issue.status, "closed");
});

test("a held done keeps its comment and the done close carries the lead's message", async () => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, "wf_c");
  await a.core.todo.apply(a.ctx, "done", { task: ITEM, message: MESSAGE, evidence: EVIDENCE }, NO_JOB);
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await eventually(async () => (await show(item)).issue.status, "closed");
  const shown = await show(item);
  expect(shown.issue.closed_reason).toBe("done");
  expect((shown.comments ?? []).some((c: { body: string }) => c.body.includes(MESSAGE.slice(0, 40)))).toBe(true);
  expect(labels(shown)).not.toContain("needs-review");
});
