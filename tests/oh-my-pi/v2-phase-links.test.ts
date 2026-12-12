import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, so `kata ready` lists only the first phase.
// The rule is tested in tests/core/phase-links.test.ts; these tests drive it through omp's todo tool and its native list.
const { kata, show, refOf, host } = v2Fixture();
const ready = async () => (await kata(["ready", "--json"])).issues.map((i: any) => i.title) as string[];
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
const refs = async (...titles: string[]) => (await Promise.all(titles.map(async t => refOf((await taskOf(t)).short_id)))).sort();
const phases = (...lists: [string, string[]][]) => ({ op: "init", list: lists.map(([phase, items]) => ({ phase, items })) });

test("a later phase's task is blocked by every task of the first phase, and ready lists only the first", async () => {
  const app = host(); await app.event("session_start");
  const made = await app.call(phases(["Design", ["Link design one", "Link design two"]], ["Build", ["Link build one"]]));
  expect(made.isError, made.content?.[0]?.text).toBeUndefined();
  expect(await blockers("Link build one")).toEqual(await refs("Link design one", "Link design two"));
  expect(await blockers("Link design one")).toEqual([]);
  const queue = await ready();
  expect(queue).toContain("Link design one");
  expect(queue).toContain("Link design two");
  expect(queue).not.toContain("Link build one");
});

