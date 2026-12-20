import { expect, test } from "bun:test";
import { delegateKeys } from "../../core/model";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// A done on an item whose child issues belong to agents of a Workflow run is held and made whole once they close; anything that moves the item meanwhile drops it.
// The Workflow hosts only deliver the agents' events; the rule is the core's.
const { lead, resume, show, ticketRef, closeByDelegate, labels, fault, run, cwd } = delegatesFixture();
const DELEGATE = delegateKeys("omp");
const IDLE_MS = 5000;

type Lead = ReturnType<typeof lead>;
const ITEM = "Implement parser module";
const TEXT = `Work "${ITEM}"`;

/** Two agents of one run name the item: the first holds it, the second gets a child issue under it. Both have run a tool and the first has handed the item back. */
async function shared(a: Lead, run: string, first = "w1", second = "w2") {
  const spawn = async (id: string, call: string) => { await a.delegates.check([TEXT], call, { run }); await a.delegates.apply(a.started(id, TEXT, { call, run })); };
  await spawn(first, `${first}-call`);
  await spawn(second, `${second}-call`);
  const item = a.delegates.agent(first)!.ref!, child = a.delegates.agent(second)!.ref!;
  expect(child).not.toBe(item);
  for (const id of [second, first]) {
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `${id} finished.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  await a.view();
  await a.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.metadata[DELEGATE.subagent]).toBe(undefined);
  return { item, child };
}
const lead_done = (a: Lead, task = ITEM) => a.core.todo.apply(a.ctx, "done", { task, message: MESSAGE, evidence: EVIDENCE });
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
  await a.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.status).toBe("closed");
});

// One test per case, each with its own 15 s budget: a plan, a shared item, a held done and a settle against a real Kata take
// about 1 s alone and 5 to 7 s at load 40 (2026-12-13); the three in one test timed out under load.
const undoneCases: [string, (a: Lead) => Promise<unknown>][] = [
  ["the lead blocks it", (a) => a.core.todo.apply(a.ctx, "block", { task: ITEM, reason: "waiting on the review" })],
  ["the lead starts it again", (a) => a.core.todo.apply(a.ctx, "start", { task: ITEM })],
  ["another run's agent takes it up", async (a) => {
    await a.delegates.check([TEXT], "late-call", { run: "wf_other" });
    await a.delegates.apply(a.started("late", TEXT, { call: "late-call", run: "wf_other" }));
    await a.delegates.apply({ type: "ranTool", id: "late" });
    await a.delegates.apply({ type: "exited", id: "late", outcome: "completed" });
  }],
];
undoneCases.forEach(([name, change], index) => test(`a held done does not land once ${name}`, async () => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, `wf_${index}`);
  expect((await lead_done(a)).failed).toBeFalsy();
  await change(a);
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  expect((await show(item)).issue.status).toBe("open");
}));

test("the lead's done on the last item of a ticket whose children are agents' child issues is held and closes the ticket once they close", async () => {
  const ticket = await ticketRef("Parser ticket");
  const a = lead();
  await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: ${ITEM}`] });
  const { child } = await shared(a, "wf_k");
  expect((await lead_done(a)).failed).toBeFalsy();
  expect((await show(ticket)).issue.status).toBe("open");
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await a.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("closed");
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
  await b.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.status).toBe("closed");
});

test("a held done keeps its comment and the done close carries the lead's message", async () => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, "wf_c");
  await a.core.todo.apply(a.ctx, "done", { task: ITEM, message: MESSAGE, evidence: EVIDENCE });
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await a.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.status).toBe("closed");
  const shown = await show(item);
  expect(shown.issue.closed_reason).toBe("done");
  expect((shown.comments ?? []).some((c: { body: string }) => c.body.includes(MESSAGE.slice(0, 40)))).toBe(true);
  expect(labels(shown)).not.toContain("needs-review");
});

// What the item held at the moment each of its closes was sent (the tidy after a close resets the attention).
const watchCloses = (item: string) => {
  const atClose: unknown[] = [];
  fault.refuse = async args => { if (args[0] === "close" && args[1] === item) { const m = (await show(item)).issue.metadata; atClose.push({ attention: m["work.attention"], message: m["work.attention_msg"] }); } return undefined; };
  return atClose;
};
const blockedThenHeld = async (run: string) => {
  const a = lead();
  await a.plan([ITEM, "Lead step"]);
  const { item, child } = await shared(a, run);
  expect((await a.core.todo.apply(a.ctx, "block", { task: ITEM, reason: "waiting on a decision" })).failed).toBeFalsy();
  expect(((await show(item)).issue.metadata as any)["work.attention"]).toBe("stuck");
  expect((await lead_done(a)).failed).toBeFalsy();
  expect((await show(item)).issue.status).toBe("open");
  expect(((await show(item)).issue.metadata as any)["work.attention"]).toBe("stuck");
  return { a, item, child };
};

test("a held done of a blocked item clears the plugin's own stuck block just before the retry's close", async () => {
  const { a, item, child } = await blockedThenHeld("wf_s1");
  const atClose = watchCloses(item);
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await a.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.status).toBe("closed");
  expect(atClose).toEqual([{ attention: "ok", message: undefined }]);
});

test("a held done leaves another writer's attention where it is when the retry's close is sent", async () => {
  const { a, item, child } = await blockedThenHeld("wf_s2");
  await run(["meta", "set", item, "work.attention_msg", "someone else"], cwd);
  const atClose = watchCloses(item);
  await closeByDelegate(child, "mate-w2");
  await settle(a);
  await a.core.tools.idle(IDLE_MS);
  expect((await show(item)).issue.status).toBe("closed");
  expect(atClose).toEqual([{ attention: "stuck", message: "someone else" }]);
});
