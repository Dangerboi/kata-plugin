import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { EVIDENCE, MESSAGE, planParent } from "../support/kata-fixture";

// A step that is planned again, or comes back after it was finished: which issue holds it, and what a reopen in Kata does to the plan.
const { lead, show, kata, childRef, closesOf, reopenings, ticketRef, fault } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const proof = { message: MESSAGE, evidence: EVIDENCE };
const titled = async (parent: string, title: string): Promise<any[]> => ((await show(parent)).children as any[]).filter(c => c.title === title);
const statuses = async (parent: string, title: string) => (await titled(parent, title)).map(c => c.status).sort();
const tasks = async (a: Lead) => (await ok(a, "view")).view!.phases.flatMap(phase => phase.tasks);
const creates = () => { const made: string[][] = []; fault.holding = async args => { if (args[0] === "create") made.push(args); }; return made; };

test("a finished plan planned again with the same titles gets new issues, the parent stays open until they close, and the finished ones keep their proof", async () => {
  const steps = ["Read the code", "Change the code", "Run the tests"];
  const a = lead();
  const parent = await a.plan(steps);
  for (const task of steps) await ok(a, "done", { task, ...proof });
  await ok(a, "init", { items: steps });
  for (const task of steps) expect(await statuses(parent, task)).toEqual(["closed", "open"]);
  expect((await show(parent)).issue.status).toBe("open");

  // The same call again, as after a lost answer, reuses the open issues.
  await ok(a, "init", { items: steps });
  for (const task of steps) expect(await titled(parent, task)).toHaveLength(2);

  for (const task of steps) await ok(a, "done", { task, ...proof });
  for (const task of steps) {
    expect(await statuses(parent, task)).toEqual(["closed", "closed"]);
    for (const child of await titled(parent, task)) expect((await closesOf(child.short_id))[0].payload.evidence.length).toBeGreaterThan(0);
  }
});

test("an append of a finished step makes a new issue; an append of an open one asks Kata for none", async () => {
  const a = lead();
  const parent = await a.plan(["Repeat me", "Keep the plan open"]);
  await ok(a, "done", { task: "Repeat me", ...proof });
  // With a body the key's first request had none of, Kata answers `idempotency_mismatch`, naming the finished issue.
  await ok(a, "append", { items: ["Repeat me"], body: "Once more, with what was missed." });
  expect(await statuses(parent, "Repeat me")).toEqual(["closed", "open"]);
  const made = creates();
  await ok(a, "append", { items: ["Repeat me"] });
  expect(made).toEqual([]);
  expect(await titled(parent, "Repeat me")).toHaveLength(2);
  expect(await reopenings((await titled(parent, "Repeat me"))[0].short_id)).toBe(0);
});

test("a dropped step named again by init is reopened, not made anew", async () => {
  const a = lead();
  const parent = await a.plan(["Set aside", "Keep the plan open"]);
  const ref = await childRef(parent, "Set aside");
  await ok(a, "drop", { task: "Set aside", message: "Set aside for now because the input it needs has not arrived yet." });
  await ok(a, "init", { items: ["Set aside", "Keep the plan open"] });
  expect(await statuses(parent, "Set aside")).toEqual(["open"]);
  expect(await reopenings(ref)).toBe(1);
});

test("a dropped step renamed since is left closed, and appending the old title makes a new issue", async () => {
  const a = lead();
  const parent = await a.plan(["Old title", "Keep the plan open"]);
  const ref = await childRef(parent, "Old title");
  await ok(a, "drop", { task: "Old title", message: "Set aside for now because the input it needs has not arrived yet." });
  await kata(["edit", ref, "--title", "A person's new title", "--json"]);
  await ok(a, "append", { items: ["Old title"] });
  expect(await statuses(parent, "Old title")).toEqual(["open"]);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a dropped step moved under another issue since is left closed there, and appending it makes a new child", async () => {
  const elsewhere = await ticketRef("Another umbrella");
  const a = lead();
  const parent = await a.plan(["Moved step", "Keep the plan open"]);
  const ref = await childRef(parent, "Moved step");
  await ok(a, "drop", { task: "Moved step", message: "Set aside for now because the input it needs has not arrived yet." });
  await kata(["edit", ref, "--parent", elsewhere, "--json"]);
  await ok(a, "append", { items: ["Moved step"] });
  expect(await statuses(parent, "Moved step")).toEqual(["open"]);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a finished task that was reopened reads as reopened until it is started again", async () => {
  const a = lead();
  const parent = await a.plan(["Came back", "Keep the plan open"]);
  const ref = await childRef(parent, "Came back");
  const row = async () => (await tasks(a)).find(t => t.content === "Came back" && t.status !== "completed")!;
  expect((await row()).reopened).toBeUndefined();
  await ok(a, "done", { task: "Came back", ...proof });
  await kata(["reopen", ref, "--json"]);
  expect((await row()).reopened).toBe("completed");
  await ok(a, "start", { task: "Came back" });
  expect((await row()).reopened).toBeUndefined();
  await ok(a, "drop", { task: "Came back", message: "Set aside for now because the input it needs has not arrived yet." });
  await kata(["reopen", ref, "--json"]);
  expect((await row()).reopened).toBe("abandoned");
});

test("a dropped step reopened and then finished in Kata reads as done at once, and appending it makes a new issue though the dropped mark is still there", async () => {
  const a = lead();
  const parent = await a.plan(["Dropped then done", "Keep the plan open"]);
  const ref = await childRef(parent, "Dropped then done");
  await ok(a, "drop", { task: "Dropped then done", message: "Set aside for now because the input it needs has not arrived yet." });
  await kata(["reopen", ref, "--json"]);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  // The mark's rewrite fails, so every read below meets the stale one.
  fault.failing = args => args[0] === "meta" && args[2] === ref && args[3] === "todo.status";
  try {
    expect((await tasks(a)).find(t => t.content === "Dropped then done")!.status).toBe("completed");
    await ok(a, "append", { items: ["Dropped then done"] });
  } finally { fault.failing = undefined; }
  expect(await statuses(parent, "Dropped then done")).toEqual(["closed", "open"]);
  expect(await reopenings(ref)).toBe(1);
});

test("a ticket item done with its ticket is open again once somebody reopens the ticket, in the session and after a resume, and closes it again", async () => {
  const [now, later] = [await ticketRef("Reopened at once"), await ticketRef("Reopened before a resume")];
  const [first, second] = [`${now}: ship it`, `${later}: ship it`];
  const a = lead();
  const parent = planParent(await ok(a, "init", { items: [first, second, "Keep the plan open"] }));
  expect(parent).toBeTruthy();
  const statusOf = async (who: Lead, content: string) => (await tasks(who)).find(t => t.content === content)!.status;
  await ok(a, "done", { task: first, ...proof });
  await ok(a, "done", { task: second, ...proof });
  await kata(["reopen", now, "--json"]);
  expect(await statusOf(a, first)).toBe("pending");
  // A list host must not finish it again with the proof it has already spent.
  expect((await tasks(a)).find(t => t.content === first)!.reopened).toBe("completed");
  expect(await statusOf(a, second)).toBe("completed");

  await kata(["reopen", later, "--json"]);
  const b = lead(a);
  expect(await statusOf(b, second)).toBe("pending");
  await ok(b, "done", { task: second, ...proof });
  expect((await show(later)).issue.status).toBe("closed");
  expect(await closesOf(later)).toHaveLength(2);
});

test("an open step renamed or moved by a person is left as theirs, and the step gets an issue of its own", async () => {
  const elsewhere = await ticketRef("Umbrella for a moved step");
  const a = lead();
  const parent = await a.plan(["Renamed while open", "Moved while open", "Keep the plan open"]);
  const [renamed, moved] = [await childRef(parent, "Renamed while open"), await childRef(parent, "Moved while open")];
  await kata(["edit", renamed, "--title", "A person's own title", "--json"]);
  await kata(["edit", moved, "--parent", elsewhere, "--json"]);
  await ok(a, "append", { items: ["Renamed while open"] });
  await ok(a, "append", { items: ["Moved while open"] });
  expect(await statuses(parent, "Renamed while open")).toEqual(["open"]);
  expect(await statuses(parent, "Moved while open")).toEqual(["open"]);
  expect((await show(renamed)).issue.title).toBe("A person's own title");
});

// A local plan has no parent. Its replay reaches one with finished steps when the session's binding is gone (a `/tree` to before the plan)
// but its automatic parent is still open in Kata, found again by the session's id.
test("a plan made while Kata was down replays into new issues, not into the finished ones of the same titles", async () => {
  const before = lead();
  const parent = await before.plan(["Run the tests", "Write the notes", "Keep the plan open"]);
  for (const task of ["Run the tests", "Write the notes"]) await ok(before, "done", { task, ...proof });
  const finished = await titled(parent, "Write the notes");

  const offline = lead({ entries: [], id: before.id });
  fault.unreachable = () => true;
  await ok(offline, "init", { items: ["Run the tests", "Write the notes"] });
  await ok(offline, "start", { task: "Run the tests" });
  await ok(offline, "done", { task: "Write the notes", ...proof });
  fault.unreachable = undefined;
  await ok(offline, "view");
  const running = await titled(parent, "Run the tests");
  expect(running.map(c => [c.status, c.metadata["todo.status"]]).sort()).toEqual([["closed", "completed"], ["open", "in_progress"]]);
  const notes = await titled(parent, "Write the notes");
  expect(notes.map(c => c.status)).toEqual(["closed", "closed"]);
  expect(await closesOf(finished[0].short_id)).toHaveLength(1);
});
