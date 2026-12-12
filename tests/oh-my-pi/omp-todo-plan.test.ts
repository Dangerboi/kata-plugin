import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { shortened, withBound } from "../support/kata-fixture";
import type { TodoPhase } from "./omp-native-todo";

// The lead's omp `todo` result carries the plan section once its own list is applied in Kata, and the next prompt then skips the plan.
const { host } = v2Fixture();
type Host = ReturnType<typeof host>;
type Status = TodoPhase["tasks"][number]["status"];
const quick = (body: () => Promise<void>) => shortened(LIMITS, "todoApplyMs", 4000, body);

const READS = 3;
const PLAN = "Current plan (refs in parentheses)";
const prompt = (app: Host) => app.event("before_agent_start", { systemPrompt: ["base"] });
const textOf = (result: { content: { text: string }[] }) => result.content.map(c => c.text).join("\n");
// A list change the model's own result did not carry (the user's /todo): the plan the model last read is behind.
const outside = (app: Host, items: [string, Status][]) => app.edit([{ name: "Tasks", tasks: items.map(([content, status]) => ({ content, status })) }]);
// A real delay on purpose: the result must already be waiting on the held replace when it is released, and the wait runs on the platform's timers.
const sleep = (ms: number) => Bun.sleep(ms);

test("a todo result carries the plan once its list is applied, and the next prompt sends none", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const started = await app.call({ op: "start", task: "Plan two" });
  expect(textOf(started)).toContain(PLAN);
  expect(textOf(started)).toMatch(/Plan two \(\S+#\w+\)/);
  expect((await prompt(app))?.message).toBeUndefined();
  const done = await app.done("Plan two");
  expect(textOf(done)).toContain(PLAN);
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
});

test("the plan goes out again when it changed outside the model's calls", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  expect((await prompt(app))?.message).toBeUndefined();
  await outside(app, [["Plan one", "pending"], ["Plan two", "pending"], ["Plan extra", "pending"]]);
  expect((await prompt(app)).message.content).toContain("Current plan");
  await app.event("session_shutdown");
});

test("a compaction or a changed branch between the result and the next prompt sends the plan again", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  const branch = app.ctx.sessionManager.getBranch();
  await app.init(["Plan one", "Plan two"]);
  branch.push({ type: "message", id: "turn-1" });
  await app.call({ op: "start", task: "Plan two" });
  expect((await prompt(app))?.message).toBeUndefined();
  branch.push({ type: "compaction", id: "compacted" });
  expect((await prompt(app)).message.content).toContain("Current plan");
  branch.pop();
  // /tree to another branch: the leaf the result was shown at is gone.
  branch.splice(0, branch.length, { type: "message", id: "elsewhere" });
  expect((await prompt(app)).message.content).toContain("Current plan");
  await app.event("session_shutdown");
});

test("a result whose replace arrives after the result began waits for it and still carries the plan", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const release = app.holdReplace();
  const began = performance.now();
  const call = app.call({ op: "start", task: "Plan two" });
  await sleep(300);
  release();
  const result = await call;
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 2);
  expect(textOf(result)).toContain(PLAN);
  await app.settled();
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
});

test("a replace held past the bound leaves the result without the plan and the next prompt sends it; later results do not wait again", quick(async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const release = app.holdReplace();
  const began = performance.now();
  const held = await app.call({ op: "start", task: "Plan two" });
  const took = performance.now() - began;
  expect(took).toBeGreaterThanOrEqual(LIMITS.todoApplyMs - 500);
  expect(took).toBeLessThan(LIMITS.todoApplyMs + 4000);
  expect(textOf(held)).not.toContain(PLAN);
  // The stall rule: the wait that ran out spares the next result its own.
  const again = performance.now();
  const next = await app.done("Plan two");
  expect(performance.now() - again).toBeLessThan(LIMITS.todoApplyMs / 2);
  expect(textOf(next)).not.toContain(PLAN);
  release(); await app.settled();
  expect((await prompt(app)).message.content).toContain("Current plan");
  await app.event("session_shutdown");
}), 30_000);

test("two todo calls in a row each carry the plan once their list applied, and the prompt after them sends none", async () => {
  const app = host({ queuedReplace: true }); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two", "Plan three"]);
  await app.settled();
  const first = await app.call({ op: "start", task: "Plan two" });
  const second = await app.done("Plan two");
  await app.settled();
  expect(textOf(first)).toContain(PLAN);
  expect(textOf(second)).toContain(PLAN);
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
});

test("a view, a failed call and a non-list result carry no plan", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  expect(textOf(await app.call({ op: "view" }))).not.toContain(PLAN);
  const failed = await app.call({ op: "done", task: "No such task" });
  expect(failed.isError).toBe(true);
  expect(textOf(failed)).not.toContain(PLAN);
  await app.event("session_shutdown");
});

test("a mirror Kata refuses leaves the result without the plan, and reports once", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "create" ? { code: 1, stdout: "", stderr: "create refused by the test" } : undefined });
  await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  refusing = true;
  const appended = await app.call({ op: "append", items: ["Plan two"] });
  expect(textOf(appended)).not.toContain(PLAN);
  expect(app.mirrorFailures()).toHaveLength(1);
  expect(String(app.mirrorFailures()[0]![0])).toContain("create refused by the test");
  await app.event("session_shutdown");
});

test("a result does not wait for the plan while Kata is down, and carries none", async () => {
  let away = false;
  const app = host({ before: () => away ? daemonUnavailable() : undefined });
  await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  away = true;
  await app.call({ op: "start", task: "Plan one" });
  const began = performance.now();
  const result = await app.call({ op: "start", task: "Plan two" });
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 2);
  expect(textOf(result)).not.toContain(PLAN);
  away = false;
  await app.event("session_shutdown");
});

test("a todo result with a Kata notice and the plan section puts the Kata lines first and the plan last", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const dropped = textOf(await app.call({ op: "drop", task: "Plan two" }));
  expect(dropped).toContain("Kata: closed");
  expect(dropped).toContain(PLAN);
  expect(dropped.indexOf("Kata: closed")).toBeLessThan(dropped.indexOf(PLAN));
  await app.event("session_shutdown");
});

test("a stall ends on its own: results inside the window do not renew it", quick(async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const release = app.holdReplace();
  const stalled = await app.call({ op: "start", task: "Plan two" });
  expect(textOf(stalled)).not.toContain(PLAN);
  // Inside the window, with Kata still held: no wait, so nothing here may start the window again.
  await sleep(LIMITS.todoApplyMs * 0.6);
  const inside = await app.call({ op: "append", items: ["Plan three"] });
  expect(textOf(inside)).not.toContain(PLAN);
  release(); await app.settled();
  // The first stall ended 0.6 windows ago and a renewed one would still run: this result waits for its replace and carries the plan.
  await sleep(LIMITS.todoApplyMs * 0.6);
  const after = await app.call({ op: "append", items: ["Plan four"] });
  expect(textOf(after)).toContain(PLAN);
  expect(textOf(after)).toContain("Plan four");
  await app.event("session_shutdown");
}), 40_000);

test("a call that leaves the list unchanged (omp sends no replace) returns at once, with the plan only when the model has not read its text", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  expect(textOf(await app.call({ op: "start", task: "Plan two" }))).toContain(PLAN);
  const began = performance.now();
  const same = await app.call({ op: "start", task: "Plan two" });
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 4);
  // The model read this plan in the result before: no section, and the next prompt sends none either.
  expect(textOf(same)).not.toContain(PLAN);
  expect((await prompt(app))?.message).toBeUndefined();
  // The user's /todo changed the plan behind the model's back; the next call leaves that list as it is, and its result brings the plan up to date.
  await outside(app, [["Plan one", "pending"], ["Plan two", "in_progress"], ["Plan extra", "pending"]]);
  const again = performance.now();
  const brought = await app.call({ op: "start", task: "Plan two" });
  expect(performance.now() - again).toBeLessThan(LIMITS.todoApplyMs / 4);
  expect(textOf(brought)).toContain("Plan extra");
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
}, 30_000);

test("calls in one assistant message each carry the plan once their list is applied, whatever the queue held meanwhile, and the prompt after them sends none", async () => {
  const app = host({ queuedReplace: true }); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two", "Plan three"]);
  await app.settled();
  const release = app.holdReplace();
  const began = performance.now();
  const run = app.batch([{ op: "start", task: "Plan two" }, { op: "append", items: ["Plan four"] }, { op: "start", task: "Plan three" }]);
  await sleep(300);
  release();
  const results = await run;
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 2);
  for (const result of results) expect(textOf(result)).toContain(PLAN);
  expect(textOf(results[2]!)).toContain("Plan four");
  await app.settled();
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
}, 30_000);

test("a result omp discarded does not count as read: the next prompt sends the plan", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  expect((await prompt(app))?.message).toBeUndefined();
  app.discardResults = true;
  const result = await app.call({ op: "start", task: "Plan two" });
  expect(textOf(result)).toContain(PLAN);
  expect((await prompt(app)).message.content).toContain("Current plan");
  await app.event("session_shutdown");
});

test("a /tree to the entry before the result drops the plan the result carried", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  const branch = app.ctx.sessionManager.getBranch();
  await app.init(["Plan one", "Plan two"]);
  app.discardResults = true;
  branch.push({ type: "message", id: "assistant-call", message: { role: "assistant" } });
  expect(textOf(await app.call({ op: "start", task: "Plan two" }))).toContain(PLAN);
  expect((await prompt(app)).message.content).toContain("Current plan");
  // The same result, once committed: the plan counts as read.
  branch.push({ type: "message", id: "committed", message: { role: "toolResult", toolCallId: "fixture-2" } });
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
});

test("a new session does not inherit the plan the old one's result carried", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  expect(textOf(await app.call({ op: "start", task: "Plan two" }))).toContain(PLAN);
  await app.switchSession("omp-todo-plan-new");
  // The new session holds no plan; the old session's record must not announce a clear.
  expect((await prompt(app))?.message).toBeUndefined();
  await app.event("session_shutdown");
});

test("a plugin reload between the result and the prompt loses the record: the plan is sent again", async () => {
  const a = host(); await a.event("session_start"); await a.contractReady;
  await a.init(["Plan one", "Plan two"]);
  expect(textOf(await a.call({ op: "start", task: "Plan two" }))).toContain(PLAN);
  const entries = structuredClone(a.ctx.sessionManager.getBranch());
  await a.event("session_shutdown");
  const resumed = host({ sid: a.sid, entries });
  await resumed.event("session_start"); await resumed.contractReady;
  // The resumed session binds in the background; the prompt waits for that bind only `boundMs`, which a loaded machine may outrun.
  try { await withBound(LIMITS, 10_000, async () => expect((await prompt(resumed)).message.content).toContain("Current plan")); }
  finally { await resumed.event("session_shutdown"); }
});

test("a list applied by the apply catch-up covers an unchanged call at once, though the queue's replace is held", async () => {
  const app = host({ queuedReplace: true }); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  await app.settled();
  const release = app.holdReplace();
  await outside(app, [["Plan one", "pending"], ["Plan two", "in_progress"], ["Plan extra", "pending"]]);
  const began = performance.now();
  const result = await app.call({ op: "start", task: "Plan two" });
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 2);
  expect(textOf(result)).toContain("Plan extra");
  release(); await app.settled();
  await app.event("session_shutdown");
}, 30_000);

test("a drop's own mirror covers its list, so the result carries the plan though the queue's replace is held", async () => {
  const app = host({ queuedReplace: true }); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  await app.settled();
  const release = app.holdReplace();
  const began = performance.now();
  const dropped = textOf(await app.call({ op: "drop", task: "Plan two" }));
  expect(performance.now() - began).toBeLessThan(LIMITS.todoApplyMs / 2);
  expect(dropped).toContain("Kata: closed");
  expect(dropped).toContain(PLAN);
  release(); await app.settled();
  await app.event("session_shutdown");
}, 30_000);

test("a drop whose retry mirror succeeds carries the plan, though an earlier pass for the same list failed", async () => {
  // The pass of the user's edit fails before any step ran (Kata refuses its three reads), so the task is still unmirrored
  // when the result mirrors the same list itself, and that retry lands.
  let reads = 0, refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "show" && reads++ < READS ? { code: 1, stdout: "", stderr: "refused by the test" } : undefined });
  await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  refusing = true;
  await outside(app, [["Plan one", "in_progress"], ["Plan two", "abandoned"]]);
  const dropped = textOf(await app.call({ op: "drop", task: "Plan two" }));
  expect(reads).toBeGreaterThan(READS);
  expect(dropped).toContain(PLAN);
  await app.event("session_shutdown");
}, 30_000);
