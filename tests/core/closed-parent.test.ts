import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";

// A plan whose parent was named explicitly (KATA_REF) is never reopened for new work: when that parent is closed, a new plain task is refused before any child is written.
const { kata, show, reopenings, ticketRef, lead } = delegatesFixture();
const closeWith = (ref: string) => kata(["close", ref, "--done", "--message", "Finished and verified in this session, nothing left to do.", "--evidence", "external:checked", "--json"]);

async function finishedPlan() {
  const parent = await ticketRef("Explicit epic");
  process.env.KATA_REF = parent;
  const a = lead();
  expect(await a.plan(["First step"])).toBe(parent);
  for (const child of (await show(parent)).children) await closeWith(child.qualified_id);
  await closeWith(parent);
  expect((await show(parent)).issue.status).toBe("closed");
  return { a, parent };
}

async function expectUntouched(parent: string) {
  const shown = await show(parent);
  expect(shown.issue.status).toBe("closed");
  expect(shown.children.map((c: any) => c.title)).toEqual(["First step"]);
  expect(await reopenings(parent)).toBe(0);
}

test("new tasks under a closed explicit parent are refused with the way back, and no child is written", async () => {
  const { a, parent } = await finishedPlan();
  const init = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"] });
  expect(init.failed).toBe("error");
  expect(init.text).toContain(`kata reopen ${parent}`);
  expect(init.text).toContain("new session");
  const append = await a.core.todo.apply(a.ctx, "append", { items: ["Another follow-up"] });
  expect(append.failed).toBe("error");
  await expectUntouched(parent);
});

test("a second claim does not move the plan: the closed explicit parent still refuses, and the claimed issue gets no child", async () => {
  const { a, parent } = await finishedPlan();
  const next = await ticketRef("Follow-up issue");
  await kata(["claim", next, "--json"]);
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"] });
  expect(result.failed).toBe("error");
  expect(result.text).toContain(`kata reopen ${parent}`);
  expect((await show(next)).children ?? []).toEqual([]);
  await expectUntouched(parent);
});

test("a ticket-only list under a closed explicit parent is not refused", async () => {
  const { a, parent } = await finishedPlan();
  const ticket = await ticketRef("Follow-up ticket");
  const result = await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: do the follow-up`] });
  expect(result.failed, result.text).toBeUndefined();
  await expectUntouched(parent);
});

test("a closed explicit parent reopened by the user takes new tasks again", async () => {
  const { a, parent } = await finishedPlan();
  await kata(["reopen", parent, "--json"]);
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"] });
  expect(result.failed, result.text).toBeUndefined();
  expect((await show(parent)).children.map((c: any) => c.title).sort()).toEqual(["First step", "Follow-up"]);
});
