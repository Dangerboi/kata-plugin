import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

// The pi todo tool against a real Kata: a later phase's plan task is blocked by the open plain tasks of the phase before it.
const { run, kata, show, host } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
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
const refs = async (...titles: string[]) => (await Promise.all(titles.map(async t => `pitest#${(await taskOf(t)).short_id}`))).sort();
const phases = (...lists: [string, string[]][]) => ({ op: "init", list: lists.map(([phase, items]) => ({ phase, items })) });
const edits = (calls: string[][]) => calls.filter(a => a[0] === "edit" && (a.includes("--remove-blocked-by") || a.includes("--blocked-by")));

test("pi: a later phase's task is blocked by the first phase's tasks and ready lists only the first", async () => {
  const app = await start();
  const made = await app.call(phases(["Design", ["PiLink design one", "PiLink design two"]], ["Build", ["PiLink build"]]));
  expect(made.isError, made.content?.[0]?.text).toBeUndefined();
  expect(await blockers("PiLink build")).toEqual(await refs("PiLink design one", "PiLink design two"));
  const queue = await ready();
  expect(queue).toContain("PiLink design one");
  expect(queue).not.toContain("PiLink build");
});

test("pi: a one-phase plan sends no --blocked-by", async () => {
  const app = await start();
  await app.call({ op: "init", items: ["PiFlat one", "PiFlat two"] });
  expect(app.calls.filter(a => a[0] === "create").some(a => a.includes("--blocked-by"))).toBe(false);
});

test("pi: a task appended to a phase whose earlier phase is closed has no links, and one appended to the first phase is unblocked", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiApp a"]], ["B", ["PiApp b"]]));
  await app.call({ op: "append", phase: "A", items: ["PiApp a2"] });
  expect(await blockers("PiApp a2")).toEqual([]);
  expect(await blockers("PiApp b")).toEqual(await refs("PiApp a"));
  for (const title of ["PiApp a", "PiApp a2"]) expect((await app.call({ op: "done", task: title, message: "Finished the step and checked it by hand.", evidence: ["test:bun test"] })).isError).toBeUndefined();
  await app.call({ op: "append", phase: "B", items: ["PiApp b2"] });
  expect(await blockers("PiApp b2")).toEqual([]);
  expect(await ready()).toContain("PiApp b");
});

test("pi: rm of a task whose close lands writes no link edit", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiRm a"]], ["B", ["PiRm b"]], ["C", ["PiRm c"]]));
  const mark = app.calls.length;
  expect((await app.call({ op: "rm", task: "PiRm b" })).isError).toBeUndefined();
  expect(edits(app.calls.slice(mark))).toEqual([]);
  expect((await show(`pitest#${(await taskOf("PiRm b")).short_id}`)).issue.status).toBe("closed");
});

test("pi: a create refused because a blocker is gone fails the call and leaves no half-made task", async () => {
  const app = await start({ before: (args: string[], opts: any) => args[0] === "create" && args.includes("--blocked-by")
    ? run(args.map((x, i) => args[i - 1] === "--blocked-by" ? "pitest#zzzz" : x), opts.cwd, opts.timeout) : undefined });
  const result = await app.call(phases(["A", ["PiGone a"]], ["B", ["PiGone b"]]));
  expect(result.isError).toBe(true);
  expect((await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === "PiGone b")).toEqual([]);
});

test("pi: a later-phase task started first is accepted and a ticket item is never linked", async () => {
  const ticket = (await kata(["create", "PiLink ticket", "--json"])).issue.short_id as string;
  const app = await start();
  await app.call(phases(["A", ["PiFirst a"]], ["B", ["PiFirst b", `pitest#${ticket}: ticket step`]]));
  expect((await app.call({ op: "start", task: "PiFirst b" })).isError).toBeUndefined();
  expect(await blockers("PiFirst b")).toEqual(await refs("PiFirst a"));
  expect((await show(`pitest#${ticket}`)).issue.blocked_by ?? []).toEqual([]);
});

test("pi: a task of the earlier phase that is blocked still blocks the next phase's new task, and a reopened task keeps its link with no plugin write", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiHeld a1", "PiHeld a2"]], ["B", ["PiHeld b"]]));
  expect((await app.call({ op: "block", task: "PiHeld a1", reason: "Waiting on a vendor reply" })).isError).toBeUndefined();
  expect((await app.call({ op: "append", phase: "B", items: ["PiHeld b2"] })).isError).toBeUndefined();
  expect(await blockers("PiHeld b2")).toEqual(await refs("PiHeld a1", "PiHeld a2"));
  const stored = await blockers("PiHeld b");
  expect((await app.call({ op: "done", task: "PiHeld b", message: "Finished the step and checked it by hand.", evidence: ["test:bun test"] })).isError).toBeUndefined();
  const mark = app.calls.length;
  expect((await app.call({ op: "start", task: "PiHeld b" })).isError).toBeUndefined();
  expect((await show(`pitest#${(await taskOf("PiHeld b")).short_id}`)).issue.status).toBe("open");
  expect(edits(app.calls.slice(mark))).toEqual([]);
  expect(await blockers("PiHeld b")).toEqual(stored);
});

test("pi: init with replace uses neither a task it removes nor a closed one as a blocker", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiRepl a1", "PiRepl a2"]], ["B", ["PiRepl b"]]));
  const result = await app.call({ op: "init", list: [{ phase: "A", items: ["PiRepl a2"] }, { phase: "B", items: ["PiRepl b", "PiRepl b2"] }], replace: true });
  expect(result.isError, result.content?.[0]?.text).toBeUndefined();
  expect((await show(`pitest#${(await taskOf("PiRepl a1")).short_id}`)).issue.status).toBe("closed");
  expect(await blockers("PiRepl b2")).toEqual(await refs("PiRepl a2"));
});

test("pi: kata next never answers a later phase's task while an earlier plain task is open", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiNext a"]], ["B", ["PiNext b"]]));
  expect((await kata(["next", "--json"])).issue?.title).not.toBe("PiNext b");
});

test("pi: a create that failed mid-init is retried with its blockers read from the tasks Kata holds", async () => {
  let down = true;
  const app = await start({ before: (args: string[]) => { if (down && args[0] === "create" && args.includes("PiMid b")) throw new Error("kata is down"); } });
  expect((await app.call(phases(["A", ["PiMid a"]], ["B", ["PiMid b"]]))).isError).toBe(true);
  down = false;
  expect((await app.call(phases(["A", ["PiMid a"]], ["B", ["PiMid b"]]))).isError).toBeUndefined();
  expect(await blockers("PiMid b")).toEqual(await refs("PiMid a"));
});
