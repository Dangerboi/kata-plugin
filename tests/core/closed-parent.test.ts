import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";

// A plan whose parent was named explicitly (KATA_REF) is never reopened for new work: when that parent is closed, a new plain task is refused before any child is written.
const { kata, show, reopenings, ticketRef, lead, LEAD } = delegatesFixture();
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

test("a claim the plugin did not see does not move the plan: the closed explicit parent still refuses, and the claimed issue gets no child", async () => {
  const { a, parent } = await finishedPlan();
  const next = await ticketRef("Follow-up issue");
  await kata(["claim", next, "--json"]);
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"] });
  expect(result.failed).toBe("error");
  expect(result.text).toContain(`kata reopen ${parent}`);
  expect((await show(next)).children ?? []).toEqual([]);
  await expectUntouched(parent);
});

test("a claim on a finished plan under a closed explicit parent moves the plan there", async () => {
  delete process.env.KATA_REF;
  const parent = await ticketRef("Finished epic"), next = await ticketRef("Next issue");
  const a = lead();
  const first = await a.core.todo.apply(a.ctx, "init", { items: ["First step"], ref: parent });
  expect(first.failed, first.text).toBeUndefined();
  for (const child of (await show(parent)).children) await closeWith(child.qualified_id);
  await closeWith(parent);
  // As the shell route sends the lead's own claim: under its teammate.
  await kata(["claim", next, "--json"]);
  await kata(["meta", "set", next, "teammate", LEAD, "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${next}` }, content: "", details: { exitCode: 0 } });
  expect(await a.core.tools.keptClaim(a.ctx)).toContain(`go under ${next}`);
  const appended = await a.core.todo.apply(a.ctx, "append", { items: ["Follow-up"] });
  expect(appended.failed, appended.text).toBeUndefined();
  expect((await show(next)).children.map((c: any) => c.title)).toEqual(["Follow-up"]);
  expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["First step"]);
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

test("KATA_REF naming the closed parent is told to change KATA_REF, not to claim", async () => {
  const { a } = await finishedPlan();
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"] });
  expect(result.failed).toBe("error");
  expect(result.text).toContain("set KATA_REF to the new issue, or unset it");
  expect(result.text).not.toContain("kata claim");
});

test("without KATA_REF the refusal of a closed explicit parent advises a new session bound by a claim", async () => {
  const parent = await ticketRef("Bound epic");
  const a = lead();
  const first = await a.core.todo.apply(a.ctx, "init", { items: ["First step"], ref: parent });
  expect(first.failed, first.text).toBeUndefined();
  for (const child of (await show(parent)).children) await closeWith(child.qualified_id);
  await closeWith(parent);
  const result = await a.core.todo.apply(a.ctx, "append", { items: ["Follow-up"] });
  expect(result.failed).toBe("error");
  expect(result.text).toContain("kata claim");
  expect(result.text).not.toContain("KATA_REF");
  await expectUntouched(parent);
});

test("each spawn whose Kata task line meets a closed explicit parent gets its own line with the parent's recovery, and none is bound to the closed parent", async () => {
  const { a, parent } = await finishedPlan();
  for (const [name, title] of [["closed-one", "Delegated follow-up"], ["closed-two", "Another delegated job"]]) {
    await a.delegates.apply(a.started(name, `Do the work.\nKata task: ${title}`));
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }
  const text = (await a.core.todo.apply(a.ctx, "view", {})).text as string;
  const told = text.split("\n").filter(line => line.includes("ran untracked"));
  expect(told).toHaveLength(2);
  expect(told[0]).toContain("Delegated follow-up");
  expect(told[1]).toContain("Another delegated job");
  for (const line of told) {
    expect(line).toContain(`because ${parent} is closed`);
    expect(line).toContain("and spawn the subagent again");
    expect(line).not.toContain("repeat the call");
    expect(line).not.toContain("no task was created");
    expect(line).toContain(`kata reopen ${parent}`);
    expect(line).toContain("set KATA_REF to the new issue, or unset it");
    expect(line).not.toContain("name it in the prompt");
    expect(line).not.toContain("as context");
  }
  await expectUntouched(parent);
});

test("an init ref naming a closed issue is refused before the plan moves to it", async () => {
  const open = await ticketRef("Open epic");
  const a = lead();
  const first = await a.core.todo.apply(a.ctx, "init", { items: ["Kept step"], ref: open });
  expect(first.failed, first.text).toBeUndefined();
  const closed = await ticketRef("Closed epic");
  await closeWith(closed);
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Follow-up"], ref: closed });
  expect(result.failed).toBe("error");
  expect(result.text).toContain(`kata reopen ${closed}`);
  expect((await show(closed)).children ?? []).toEqual([]);
  const after = await a.core.todo.apply(a.ctx, "view", {});
  expect(after.view?.parent).toBe(open);
});

test("a restore that asked Kata nothing is no session start: the start after it leaves an automatic parent closed by someone else", async () => {
  const a = lead();
  const parent = await a.plan(["Only step"]);
  for (const child of (await show(parent)).children) await closeWith(child.qualified_id);
  await closeWith(parent);
  const b = lead({ entries: a.entries, id: a.id });
  await b.core.session.restore(b.ctx);
  await b.core.session.start(b.ctx);
  expect((await b.view()).view?.parent).toBeUndefined();
});
