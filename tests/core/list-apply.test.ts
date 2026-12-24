import { expect, test } from "bun:test";
import { applyList, type ListWrite } from "../../core/list-apply";
import { diffTodoList } from "../../core/list-diff";
import type { TodoResult } from "../../core/core-api";
import { NO_JOB } from "../../core/kata-cli";
import type { ListHold, Planner } from "../../core/plan-lead";

// The write half of a whole-list todo tool, as OpenCode's todowrite and dsh's todo_write both run it.
const result = (body: string, held?: string, failed = false, told: string[] = []): TodoResult => ({ text: [body, ...told].join("\n"), body, told, notice: "", failed, view: { phases: [{ name: "Plan", tasks: [{ content: "A", status: "pending", ref: "demo#a", ...(held ? { held } : {}) }] }] } } as unknown as TodoResult);
const planner = (answers: TodoResult[]): Planner & { calls: string[] } => {
  const calls: string[] = [];
  const holds = new Map<string, ListHold>();
  return { id: "s", calls, holds, hold: (ref, state) => { if (state) holds.set(ref, state); else holds.delete(ref); }, batch: fn => fn(NO_JOB), seen: () => undefined, past: () => new Map(), once: () => true, refusal: async () => undefined, todo: async name => { calls.push(name); return answers.shift() ?? result("view"); } };
};
const write = (over: Partial<ListWrite<true>> & Pick<ListWrite<true>, "planner" | "result" | "ops">): ListWrite<true> => ({
  job: NO_JOB, items: [{ content: "A", status: "in_progress" }], accepted: new Set(), init: undefined,
  coreOp: op => [op.op, {}], stay: { held: (task, held) => `${task} held by ${held.delegate}`, unstarted: task => `${task} unstarted`, skipped: wrote => wrote ? "REST WRITTEN" : "SKIPPED" },
  tail: () => "TAIL", accept: async () => undefined, ...over,
});

test("a start held for a delegate's ticket does not run, and a resent in_progress does not start it until the list sends it pending", async () => {
  const p = planner([]);
  const held = result("plan", "child", false, ["Kata: held"]);
  const first = await applyList(write({ planner: p, result: held, ops: [{ op: "start", task: "A" }] }));
  expect(first).toMatchObject({ ok: true, text: expect.stringContaining("A held by child") });
  expect(p.calls).toEqual(["view"]);
  // The delegate let go, yet the hand-back is still the lead's to review.
  const again = await applyList(write({ planner: p, result: result("plain"), ops: [{ op: "start", task: "A" }] }));
  expect(again).toMatchObject({ ok: true, text: expect.stringContaining("A unstarted") });
  expect(p.calls).toEqual(["view", "view"]);
  const pending = await applyList(write({ planner: p, items: [{ content: "A", status: "pending" }], result: result("plain"), ops: [] }));
  expect(pending.ok).toBe(true);
  const started = await applyList(write({ planner: p, result: result("plain"), ops: [{ op: "start", task: "A" }] }));
  expect(p.calls).toContain("start");
  expect(started.ok && started.text).not.toContain("unstarted");
});

const handedBack = { ...result("plain"), view: { phases: [{ name: "Plan", tasks: [{ content: "A", status: "pending", ref: "demo#a", handedBack: true }] }] } } as unknown as TodoResult;
const start = [{ op: "start" as const, task: "A" }];

test("a handed-back item starts only once the list sent it pending, and a refused cancellation releases nothing", async () => {
  const p = planner([result("view"), result("close refused", undefined, true)]);
  await applyList(write({ planner: p, result: handedBack, ops: start }));
  expect(p.calls).toEqual(["view"]);
  const refused = await applyList(write({ planner: p, items: [{ content: "A", status: "cancelled" }], result: handedBack, ops: [{ op: "drop", task: "A", message: "no" }] }));
  expect(refused.ok).toBe(false);
  expect(p.holds.get("demo#a")).toBe("held");
  await applyList(write({ planner: p, items: [{ content: "A", status: "pending" }], result: handedBack, ops: [] }));
  expect(p.holds.get("demo#a")).toBe("released");
  await applyList(write({ planner: p, result: handedBack, ops: start }));
  expect(p.calls.filter(name => name === "start")).toHaveLength(1);
  expect(p.holds.has("demo#a")).toBe(false);
});

test("an append that names unusable tickets runs again without them and keeps the first op's init", async () => {
  const unusable = { ...result("Todo item \"B\" names a closed ticket.", undefined, true), notice: "Todo item \"B\" names a closed ticket.", unresolved: [{ content: "B" }] };
  const p = planner([unusable, result("made"), result("started")]);
  const params: unknown[] = [];
  const done = await applyList(write({ planner: p, result: result("plan"), init: true, items: [{ content: "A", status: "in_progress" }, { content: "B", status: "in_progress" }], ops: [{ op: "append", items: ["A", "B"] }, ...start, { op: "start", task: "B" }], coreOp: (op, init) => { params.push([op, init]); return [op.op, {}]; } }));
  expect(params).toEqual([[{ op: "append", items: ["A", "B"] }, true], [{ op: "append", items: ["A"] }, true], [{ op: "start", task: "A" }, undefined]]);
  expect(done.ok && done.text).toContain("\"B\" names a closed ticket.");
  expect(done.ok && done.text).toContain("REST WRITTEN");
});

test("the rest is said to be written only when something was and nothing failed", async () => {
  const unusable = { ...result("unusable", undefined, true), notice: "unusable", unresolved: [{ content: "B" }] };
  const only = await applyList(write({ planner: planner([unusable]), result: result("plan"), items: [{ content: "B", status: "pending" }], ops: [{ op: "append", items: ["B"] }] }));
  expect(only.ok && only.text).toContain("SKIPPED");
  const failing = await applyList(write({ planner: planner([unusable, result("made"), result("refused", undefined, true)]), result: result("plan"), ops: [{ op: "append", items: ["B", "C"] }, ...start] }));
  expect(failing.ok === false && failing.message).toContain("SKIPPED");
  expect(failing.ok === false && failing.message).not.toContain("REST WRITTEN");
});

test("a handed-back ticket with two items is released by either title sent pending", async () => {
  const rows = [{ content: "A", status: "pending", ref: "demo#t", handedBack: true }, { content: "B", status: "completed", ref: "demo#t" }];
  const two = { ...result("plain"), view: { phases: [{ name: "Plan", tasks: rows }] } } as unknown as TodoResult;
  const p = planner([two, two]);
  const items = (a: string) => [{ content: "A", status: a }, { content: "B", status: "completed" }];
  await applyList(write({ planner: p, items: items("pending"), result: two, ops: [] }));
  await applyList(write({ planner: p, items: items("in_progress"), result: two, ops: start }));
  expect(p.calls).toContain("start");
});

test("a hold is its issue's: it ends once the issue leaves the plan, so a new item of that title starts", async () => {
  const p = planner([]);
  await applyList(write({ planner: p, result: handedBack, ops: start }));
  const replaced = { ...result("plain"), view: { phases: [{ name: "Plan", tasks: [{ content: "A", status: "pending", ref: "demo#new" }] }] } } as unknown as TodoResult;
  await applyList(write({ planner: p, result: replaced, ops: start }));
  expect(p.calls).toContain("start");
  expect(p.holds.size).toBe(0);
});

test("a list refused on its first change says nothing was changed, and one that failed later does not", async () => {
  const failed = { ...result("refused", undefined, true), unchanged: true as const };
  const first = await applyList(write({ planner: planner([failed]), result: result("plan"), ops: start }));
  expect(first).toMatchObject({ ok: false, unchanged: true, message: expect.stringContaining("Nothing was changed.") });
  const later = await applyList(write({ planner: planner([result("made"), failed]), result: result("plan"), ops: [{ op: "append", items: ["B"] }, ...start] }));
  expect(later.ok === false && later.message).toContain("Earlier changes");
  const partial = await applyList(write({ planner: planner([result("partly", undefined, true)]), result: result("plan"), ops: [{ op: "append", items: ["B", "C"] }] }));
  expect(partial.ok === false && partial.message).toContain("Earlier changes");
});

test("a failed op returns what the earlier results said, the plan, and stores what was accepted so far", async () => {
  const p = planner([result("plan", undefined, false, ["Kata: first note"]), result("could not start", undefined, true)]);
  const accepted = new Set(["kept"]);
  const stored: string[][] = [];
  const done = await applyList(write({ planner: p, result: result("plan", undefined, false, ["Kata: opening note"]), accepted, ops: [{ op: "append", items: ["B"] }, { op: "start", task: "A" }], accept: async contents => { stored.push(contents); } }));
  expect(done.ok).toBe(false);
  if (!done.ok) {
    expect(done.message.split("\n")[0]).toBe("could not start");
    expect(done.message).toContain("Kata: opening note");
    expect(done.message).toContain("Kata: first note");
    expect(done.message).toEndWith(" TAIL");
    expect(done.message.split("\n").at(-1)).toContain("Earlier changes");
  }
  expect(stored).toEqual([["kept", "B"]]);
});

test("an item whose issue left the plan is named in the result", async () => {
  const done = await applyList(write({ planner: planner([]), result: result("plan"), ops: [], gone: ["B"] }));
  expect(done.ok && done.text).toContain('"B" has no issue in this plan any more');
  expect(done.ok && done.text).toContain("renamed");
});

test("an append leaves its items not taken before it writes, so the next list makes the rest", async () => {
  const stored: string[][] = [];
  const killed = planner([]);
  killed.todo = async () => { throw new Error("killed"); };
  await expect(applyList(write({ planner: killed, result: result("plan"), accepted: new Set(["A", "B"]), ops: [{ op: "append", items: ["A", "B"] }], accept: async contents => { stored.push(contents); } }))).rejects.toThrow("killed");
  const retry = diffTodoList([{ content: "A", status: "pending" }], new Set(stored.at(-1)), [{ content: "A", status: "pending" }, { content: "B", status: "pending" }], { tool: "todowrite" }, undefined, new Map(), true);
  expect(retry).toEqual({ ops: [{ op: "append", items: ["B"] }] });
});

