import { expect, test } from "bun:test";
import { internalFailure } from "../support/kata-errors";
import type { TodoPhase } from "./omp-native-todo";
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

const phaseOf = async (title: string) => (await taskOf(title)).metadata["todo.phase"];
const savedOrder = async (title: string) => JSON.parse((await show((await taskOf(title)).parent.qualified_id)).issue.metadata["todo.phases"]);
// The list as `/todo edit` leaves it after renaming phase `from`, with `added` as a new item of it.
function renamed(list: TodoPhase[], from: string, to: string, added: string) {
  const phase = list.find(p => p.name === from)!;
  phase.name = to;
  phase.tasks.push({ content: added, status: "pending" });
  return list;
}

test("a renamed phase moves its tasks, dropped ones too, so a new item waits on nothing", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Rename one", "Rename two"]], ["Ship", ["Rename ship"]]));
  await app.call({ op: "drop", task: "Rename two" });
  await app.edit(renamed(app.list(), "Build", "Implementation", "Rename new"));
  expect(app.mirrorFailures()).toEqual([]);
  for (const title of ["Rename one", "Rename two", "Rename new"]) expect(await phaseOf(title)).toBe("Implementation");
  expect(await blockers("Rename new")).toEqual([]);
  // The link to the dropped task is closed and holds nothing back, so it stays.
  expect(await blockers("Rename ship")).toEqual(await refs("Rename one", "Rename two", "Rename new"));
});

test("a phase write Kata refuses is made by the next pass, after a new item was added under the new name", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args.includes("todo.phase") && args.includes("set") ? internalFailure("refused") : undefined });
  await app.event("session_start");
  await app.call(phases(["Build", ["Retry one"]], ["Ship", ["Retry ship"]]));
  refusing = true;
  await app.edit(renamed(app.list(), "Build", "Implementation", "Retry new"));
  expect(await phaseOf("Retry one")).toBe("Build");
  refusing = false;
  const list = app.list();
  list.find(p => p.name === "Implementation")!.tasks[1]!.status = "in_progress";
  await app.edit(list);
  expect(await phaseOf("Retry one")).toBe("Implementation");
  expect(await savedOrder("Retry ship")).toEqual(["Implementation", "Ship"]);
  expect(await blockers("Retry new")).toEqual([]);
});

test("items moved into a phase the list already had keep their phase in Kata", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Moved one"]], ["Ship", ["Moved ship"]]));
  const [build, ship] = app.list();
  await app.edit([{ name: ship!.name, tasks: [...ship!.tasks, ...build!.tasks] }]);
  expect(await phaseOf("Moved one")).toBe("Build");
});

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

