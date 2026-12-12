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

test("pi: a later phase's task is blocked by the first phase's tasks and ready lists only the first", async () => {
  const app = await start();
  const made = await app.call(phases(["Design", ["PiLink design one", "PiLink design two"]], ["Build", ["PiLink build"]]));
  expect(made.isError, made.content?.[0]?.text).toBeUndefined();
  expect(await blockers("PiLink build")).toEqual(await refs("PiLink design one", "PiLink design two"));
  const queue = await ready();
  expect(queue).toContain("PiLink design one");
  expect(queue).not.toContain("PiLink build");
});

test("pi: a create refused because a blocker is gone fails the call and leaves no half-made task", async () => {
  const app = await start({ before: (args: string[], opts: any) => args[0] === "create" && args.includes("--blocked-by")
    ? run(args.map((x, i) => args[i - 1] === "--blocked-by" ? "pitest#zzzz" : x), opts.cwd, opts.timeout) : undefined });
  const result = await app.call(phases(["A", ["PiGone a"]], ["B", ["PiGone b"]]));
  expect(result.isError).toBe(true);
  expect((await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === "PiGone b")).toEqual([]);
});

test("pi: a later-phase task started first is accepted and stays blocked", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiFirst a"]], ["B", ["PiFirst b"]]));
  expect((await app.call({ op: "start", task: "PiFirst b" })).isError).toBeUndefined();
  expect(await blockers("PiFirst b")).toEqual(await refs("PiFirst a"));
});

test("pi: a task of the earlier phase that is blocked still blocks the next phase's new task", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiHeld a1", "PiHeld a2"]], ["B", ["PiHeld b"]]));
  expect((await app.call({ op: "block", task: "PiHeld a1", reason: "Waiting on a vendor reply" })).isError).toBeUndefined();
  expect((await app.call({ op: "append", phase: "B", items: ["PiHeld b2"] })).isError).toBeUndefined();
  expect(await blockers("PiHeld b2")).toEqual(await refs("PiHeld a1", "PiHeld a2"));
});

test("pi: init with replace uses neither a task it removes nor a closed one as a blocker", async () => {
  const app = await start();
  await app.call(phases(["A", ["PiRepl a1", "PiRepl a2"]], ["B", ["PiRepl b"]]));
  const result = await app.call({ op: "init", list: [{ phase: "A", items: ["PiRepl a2"] }, { phase: "B", items: ["PiRepl b", "PiRepl b2"] }], replace: true });
  expect(result.isError, result.content?.[0]?.text).toBeUndefined();
  expect((await show(`pitest#${(await taskOf("PiRepl a1")).short_id}`)).issue.status).toBe("closed");
  expect(await blockers("PiRepl b2")).toEqual(await refs("PiRepl a2"));
});

