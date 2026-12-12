import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

// The pi todo tool against a real Kata: a later phase's plan task is blocked by the open plain tasks of the phase before it.
// The rule is tested in tests/core/phase-links.test.ts; this test drives it through pi's tool.
const { kata, show, host } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const taskOf = async (title: string) => {
  const found = (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === title && i.parent);
  if (found.length !== 1) throw new Error(`Expected one task "${title}", found ${found.length}`);
  return found[0];
};
const blockers = async (title: string) => {
  const task = await taskOf(title);
  const child = (await show(task.parent.qualified_id)).children.find((c: any) => c.short_id === task.short_id);
  return ((child.blocked_by ?? []) as { qualified_id: string }[]).map(b => b.qualified_id).sort();
};
const refs = async (...titles: string[]) => (await Promise.all(titles.map(async t => `pitest#${(await taskOf(t)).short_id}`))).sort();
const phases = (...lists: [string, string[]][]) => ({ op: "init", list: lists.map(([phase, items]) => ({ phase, items })) });

test("pi: a task of the earlier phase that is blocked still blocks the next phase's new task", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiHeld a1", "PiHeld a2"]], ["B", ["PiHeld b"]]));
  expect((await app.call({ op: "block", task: "PiHeld a1", reason: "Waiting on a vendor reply" })).isError).toBeUndefined();
  expect((await app.call({ op: "append", phase: "B", items: ["PiHeld b2"] })).isError).toBeUndefined();
  expect(await blockers("PiHeld b2")).toEqual(await refs("PiHeld a1", "PiHeld a2"));
});
