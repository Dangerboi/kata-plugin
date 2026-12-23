import { expect, test } from "bun:test";
import { applyList, type ListWrite } from "../../core/list-apply";
import type { TodoResult } from "../../core/core-api";
import { NO_JOB } from "../../core/kata-cli";
import type { Planner } from "../../core/plan-lead";

// The write half of a whole-list todo tool, as OpenCode's todowrite and dsh's todo_write both run it.
const result = (body: string, held?: string, failed = false, told: string[] = []): TodoResult => ({ text: [body, ...told].join("\n"), body, told, notice: "", failed, view: { phases: [{ name: "Plan", tasks: [{ content: "A", status: "pending", ref: "demo#a", ...(held ? { held } : {}) }] }] } } as unknown as TodoResult);
const planner = (answers: TodoResult[]): Planner & { calls: string[] } => {
  const calls: string[] = [];
  return { id: "s", calls, unstarted: new Set<string>(), batch: fn => fn(NO_JOB), seen: () => undefined, past: () => new Map(), once: () => true, refusal: async () => undefined, todo: async name => { calls.push(name); return answers.shift() ?? result("view"); } };
};
const write = (over: Partial<ListWrite<true>> & Pick<ListWrite<true>, "planner" | "result" | "ops">): ListWrite<true> => ({
  job: NO_JOB, items: [{ content: "A", status: "in_progress" }], accepted: new Set(), init: undefined,
  coreOp: op => [op.op, {}], stay: { held: (task, held) => `${task} held by ${held.delegate}`, unstarted: task => `${task} unstarted` },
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
