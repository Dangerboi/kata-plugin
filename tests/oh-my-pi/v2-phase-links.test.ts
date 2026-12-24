import { expect, test } from "bun:test";
import { eventually } from "../support/kata-fixture";
import { OMP_KEYS } from "../support/host-keys";
import { internalFailure } from "../support/kata-errors";
import type { TodoPhase } from "./omp-native-todo";
import { v2Fixture } from "./v2-fixture";

// A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, so `kata ready` lists only the first phase.
// The rule is tested in tests/core/phase-links.test.ts; these tests drive it through omp's todo tool and its native list.
const { kata, show, refOf, host, down, scratch } = v2Fixture();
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

const textOf = (result: any) => (result.content as { text: string }[]).map(c => c.text).join("\n");
const phaseOf = async (title: string) => (await taskOf(title)).metadata["todo.phase"];
// The plan's phase order: the parent's, or that of its items' creation where the plugin saved none.
const savedOrder = async (title: string): Promise<string[]> => {
  const { issue, children } = await show((await taskOf(title)).parent.qualified_id), saved = issue.metadata["todo.phases"];
  if (saved) return JSON.parse(saved);
  const items = (children as { id: number; metadata: Record<string, string> }[]).toSorted((a, b) => a.id - b.id);
  return [...new Set(items.map(item => item.metadata["todo.phase"]!))];
};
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

// Refuses the phase write of the task `refusing` names.
async function refusedRename(refusing: { ref?: string }) {
  const app = host({ before: (args: string[]) => refusing.ref && args.includes("set") && args.includes("todo.phase") && args.includes(refusing.ref) ? internalFailure("refused") : undefined });
  await app.event("session_start");
  return app;
}

test("a phase write Kata refuses fails nothing else, is told once, and is made by a later pass", async () => {
  const refusing: { ref?: string } = {};
  const app = await refusedRename(refusing);
  await app.call(phases(["Build", ["Retry one"]], ["Ship", ["Retry ship"]]));
  refusing.ref = refOf((await taskOf("Retry one")).short_id);
  await app.edit(renamed(app.list(), "Build", "Implementation", "Retry new"));
  await app.edit(app.list());
  expect(app.mirrorFailures()).toEqual([]);
  expect(await phaseOf("Retry one")).toBe("Build");
  // The refused item's old phase stays ahead of the new one, so no link turns round.
  expect(await savedOrder("Retry ship")).toEqual(["Build", "Implementation", "Ship"]);
  expect(await blockers("Retry one")).toEqual([]);
  expect(await blockers("Retry new")).toEqual(await refs("Retry one"));
  const told = async () => textOf(await app.call({ op: "view" })).split("\n").filter(l => l.startsWith("Kata:") && l.includes('"Retry one"') && l.includes('"Build"'));
  // A call that changes the list shows the plan with its refs, refused write or not.
  const first = (await app.call({ op: "start", task: "Retry ship" })).content.map((part: { text: string }) => part.text).join("\n");
  expect(first).toContain((await taskOf("Retry ship")).short_id);
  expect(first.split("\n").filter(l => l.includes('"Retry one"') && l.includes('"Build"'))).toHaveLength(1);
  expect(await told()).toEqual([]);
  refusing.ref = undefined;
  const list = app.list();
  list.find(p => p.name === "Implementation")!.tasks[1]!.status = "in_progress";
  await app.edit(list);
  expect(await phaseOf("Retry one")).toBe("Implementation");
  expect(await savedOrder("Retry ship")).toEqual(["Implementation", "Ship"]);
  expect(await blockers("Retry new")).toEqual([]);
});

test("a phase emptied of its items but kept in the list leaves the item Kata has in it ahead", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Design", ["Empty design"]], ["Build", ["Empty build"]], ["Ship", ["Empty ship"]]));
  const [design, build, ship] = app.list();
  await app.edit([{ ...design!, tasks: [] }, { ...build!, tasks: [...build!.tasks, ...design!.tasks] }, ship!]);
  expect(await savedOrder("Empty ship")).toEqual(["Design", "Build", "Ship"]);
  expect(await blockers("Empty design")).toEqual([]);
});

test("a delegated item deleted with its phase is not put behind the later phases", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Design", ["Kept design"]], ["Build", ["Kept build"]]));
  await app.event("tool_call", { toolName: "task", toolCallId: "kept", input: { task: 'Finish "Kept design"' } });
  await app.emit("task:subagent:lifecycle", { id: "kept", status: "started", sessionFile: `${scratch}/kept.jsonl`, parentToolCallId: "kept", index: 0 });
  await eventually(async () => (await taskOf("Kept design")).metadata[OMP_KEYS.subagent], "kept");
  await app.edit(app.list().filter(phase => phase.name !== "Design"));
  expect(await savedOrder("Kept build")).toEqual(["Design", "Build"]);
  expect(await blockers("Kept design")).toEqual([]);
  expect(await blockers("Kept build")).toEqual(await refs("Kept design"));
});

// `cut`: Kata goes away right after the rename's one phase write, so only a later pass can finish the order.
for (const cut of [undefined, "an outage", "a refusal"]) test(`a rename beside a deleted phase keeps that phase behind the renamed one${cut ? `, also after ${cut} cuts the pass` : ""}`, async () => {
  let armed = false, away = false;
  const app = host({ before: (args: string[]) => {
    if (away) return down();
    if (armed && args.includes("set") && args.includes("todo.phase")) { armed = false; if (cut === "a refusal") return internalFailure("refused"); away = true; }
    return undefined;
  } });
  await app.event("session_start");
  const name = (title: string) => `${title}${cut ? ` after ${cut}` : ""}`;
  const [build, review, ship] = [name("Beside build"), name("Beside review"), name("Beside ship")];
  await app.call(phases(["Build", [build]], ["Ship", [ship]]));
  // A phase added between two is one the plan has to save the order of: it differs from the order the tasks were made in.
  const [first, last] = app.list();
  await app.edit([first!, { name: "Review", tasks: [{ content: review, status: "pending" }] }, last!]);
  await app.event("tool_call", { toolName: "task", toolCallId: "beside", input: { task: `Finish "${review}"` } });
  await app.emit("task:subagent:lifecycle", { id: "beside", status: "started", sessionFile: `${scratch}/${name("beside")}.jsonl`, parentToolCallId: "beside", index: 0 });
  await eventually(async () => (await taskOf(review)).metadata[OMP_KEYS.subagent], "beside");
  const list = app.list().filter(phase => phase.name !== "Review");
  list[0]!.name = "Implementation";
  armed = !!cut;
  await app.edit(list);
  if (cut) {
    away = false;
    // omp sends a list only when it changed.
    list[1]!.tasks.push({ content: name("Beside later"), status: "pending" });
    await app.edit(list);
  }
  expect(await savedOrder(ship)).toEqual(["Implementation", "Review", "Ship"]);
  expect(await blockers(build)).toEqual([]);
  expect(await blockers(review)).toEqual(await refs(build));
});

test("a second plan's phase follows the finished one's", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["First plan"]]));
  await kata(["close", refOf((await taskOf("First plan")).short_id), "--done", "--message", "Closed by the test to finish the first plan before a second is sent.", "--test", "true", "--json"]);
  await app.call(phases(["Polish", ["Second plan"]]));
  expect(await savedOrder("Second plan")).toEqual(["Build", "Polish"]);
});

test("a second rename after an incomplete one gathers the phase's tasks again", async () => {
  const refusing: { ref?: string } = {};
  const app = await refusedRename(refusing);
  await app.call(phases(["Build", ["Twice one", "Twice two"]], ["Ship", ["Twice ship"]]));
  refusing.ref = refOf((await taskOf("Twice two")).short_id);
  await app.edit(renamed(app.list(), "Build", "Implementation", "Twice new"));
  expect([await phaseOf("Twice one"), await phaseOf("Twice two")]).toEqual(["Implementation", "Build"]);
  refusing.ref = undefined;
  await app.edit(renamed(app.list(), "Implementation", "Delivery", "Twice later"));
  for (const title of ["Twice one", "Twice two", "Twice new", "Twice later"]) expect(await phaseOf(title)).toBe("Delivery");
});

test("a rename back after an incomplete one takes the moved task back", async () => {
  const refusing: { ref?: string } = {};
  const app = await refusedRename(refusing);
  await app.call(phases(["Build", ["Undo one", "Undo two"]], ["Ship", ["Undo ship"]]));
  refusing.ref = refOf((await taskOf("Undo two")).short_id);
  await app.edit(renamed(app.list(), "Build", "Implementation", "Undo new"));
  await app.edit(renamed(app.list(), "Implementation", "Build", "Undo later"));
  for (const title of ["Undo one", "Undo two", "Undo new", "Undo later"]) expect(await phaseOf(title)).toBe("Build");
  expect(await savedOrder("Undo ship")).toEqual(["Build", "Ship"]);
});

test("a rename while Kata is away with a half-replayed local plan makes no second issue", async () => {
  let away = true, half = true;
  const app = host({ before: (args: string[]) => away || (half && args[0] === "create" && args.includes("Half two")) ? down() : undefined });
  await app.event("session_start");
  await app.call(phases(["Build", ["Half one", "Half two"]], ["Ship", ["Half ship"]]));
  away = false;
  // omp sends a list only when it changed, so each edit adds an item.
  const add = (content: string) => { const list = app.list(); list[1]!.tasks.push({ content, status: "pending" }); return list; };
  await app.edit(add("Half later"));
  expect(await phaseOf("Half one")).toBe("Build");
  const list = add("Half last");
  list[0]!.name = "Implementation";
  await app.edit(list);
  half = false;
  await app.edit(add("Half done"));
  // `taskOf` fails on a second issue of a title.
  for (const title of ["Half one", "Half two"]) expect(await phaseOf(title)).toBe("Implementation");
});

test("a dropped task set back to pending after its phase was renamed is reopened, not made again", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Back one", "Back two"]], ["Ship", ["Back ship"]]));
  await app.call({ op: "drop", task: "Back two" });
  await app.edit(renamed(app.list(), "Build", "Implementation", "Back new"));
  const list = app.list();
  list[0]!.tasks.find(t => t.content === "Back two")!.status = "pending";
  await app.edit(list);
  // `taskOf` fails on a second issue of the title.
  expect((await taskOf("Back two")).status).toBe("open");
  expect(await phaseOf("Back two")).toBe("Implementation");
});

test("a new phase under a renamed one's old name makes its own issue, not the one that moved away", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Again one", "Again two"]], ["Ship", ["Again ship"]]));
  await app.edit(renamed(app.list(), "Build", "Implementation", "Again new"));
  const moved = await taskOf("Again two");
  const without = app.list();
  without[0]!.tasks = without[0]!.tasks.filter(t => t.content !== "Again two");
  await app.edit(without);
  await app.edit([...app.list(), { name: "Build", tasks: [{ content: "Again two", status: "pending" }] }]);
  const issues = (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === "Again two");
  expect(issues.map((i: any) => [i.short_id === moved.short_id, i.status, i.metadata["todo.phase"]]).sort()).toEqual([[false, "open", "Build"], [true, "closed", "Implementation"]]);
});

test("a phase renamed to a name that starts with a dash moves its tasks", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Dash one"]], ["Ship", ["Dash ship"]]));
  await app.edit(renamed(app.list(), "Build", "-later", "Dash new"));
  expect(app.mirrorFailures()).toEqual([]);
  expect(await phaseOf("Dash one")).toBe("-later");
});

test("a delegated task goes under its renamed phase", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Handed one"]], ["Ship", ["Handed ship"]]));
  await app.event("tool_call", { toolName: "task", toolCallId: "handed", input: { task: 'Finish "Handed one"' } });
  await app.emit("task:subagent:lifecycle", { id: "handed", status: "started", sessionFile: `${scratch}/handed.jsonl`, parentToolCallId: "handed", index: 0 });
  await eventually(async () => (await taskOf("Handed one")).metadata[OMP_KEYS.subagent], "handed");
  await app.edit(renamed(app.list(), "Build", "Implementation", "Handed new"));
  expect(await phaseOf("Handed one")).toBe("Implementation");
});

test("two phases gathered into one new name take their tasks with them", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Gather one"]], ["Ship", ["Gather ship"]]));
  const [build, ship] = app.list();
  await app.edit([{ name: "Everything", tasks: [...build!.tasks, ...ship!.tasks] }]);
  expect(await phaseOf("Gather one")).toBe("Everything");
  expect(await phaseOf("Gather ship")).toBe("Everything");
});

test("a rename Kata could not be reached for is made by the next pass", async () => {
  let away = false;
  const app = host({ before: (args: string[]) => away && args.includes("todo.phase") && args.includes("set") ? down() : undefined });
  await app.event("session_start");
  await app.call(phases(["Build", ["Away one"]], ["Ship", ["Away ship"]]));
  away = true;
  await app.edit(renamed(app.list(), "Build", "Implementation", "Away new"));
  expect(await phaseOf("Away one")).toBe("Build");
  away = false;
  const list = app.list();
  list.find(p => p.name === "Implementation")!.tasks[1]!.status = "in_progress";
  await app.edit(list);
  expect(await phaseOf("Away one")).toBe("Implementation");
  expect(await phaseOf("Away new")).toBe("Implementation");
});

test("items moved into a phase the list already had keep their phase in Kata", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["Build", ["Moved one", "Moved not"]], ["Ship", ["Moved ship"]]));
  const [build, ship] = app.list();
  await app.edit([{ ...build!, tasks: build!.tasks.slice(1) }, { ...ship!, tasks: [...ship!.tasks, build!.tasks[0]!] }]);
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
