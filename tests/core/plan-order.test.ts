import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
import { nativeMemory, savedNative, type NativePhase } from "../../core/native-mirror";
import { phasesOf } from "../../core/wording";
import type { Task } from "../../core/model";
import { ompCore } from "../support/core-host";

const PROJECT = "delegates-test";
const { binary, cwd, run } = realKata({ prefix: "planord", author: "v2-builder", project: PROJECT, adopt: true });

const task = (content: string, phase = "Tasks") => ({ content, phase, ref: `p#${content}`, status: "pending" }) as unknown as Task;
const names = (tasks: Task[]) => tasks.map(t => t.content);

test("the tasks a list names take the places of its listed tasks in its order, and the others keep theirs, within each phase", () => {
  const tasks = [task("a"), task("sub", "Subagents"), task("held"), task("b"), task("c"), task("x", "Subagents"), task("y", "Subagents")];
  const [main, subs] = phasesOf(tasks, ["c", "b", "x", "a"]);
  expect(names(main!.tasks)).toEqual(["c", "held", "b", "a"]);
  expect(names(subs!.tasks)).toEqual(["sub", "x", "y"]);
  expect(phasesOf(tasks).map(p => names(p.tasks))).toEqual([["a", "held", "b", "c"], ["sub", "x", "y"]]);
});

test("the saved order is an array, so titles that are whole numbers keep it", () => {
  const next = nativeMemory(undefined);
  for (const [content, status] of [["10", "pending"], ["2", "pending"], ["1", "pending"]] as const) next.prev.set(content, status);
  next.order = ["10", "2", "1"];
  const saved = JSON.parse(JSON.stringify(savedNative(next)));
  expect(Object.keys(saved.prev)).toEqual(["1", "2", "10"]);
  expect(nativeMemory(saved).order).toEqual(["10", "2", "1"]);
});

const list = (...contents: string[]): NativePhase[] => [{ name: "Tasks", tasks: contents.map(content => ({ content, status: "pending" as const })) }];

test("a list that only reorders the one mirrored is mirrored again, so the order is kept", async () => {
  const id = `planord-${unique()}`, entries: any[] = [];
  const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input) });
  const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  const [a, b] = [`Parse ${unique()}`, `Docs ${unique()}`];
  await core.todo.mirror(ctx, list(a, b));
  expect((await core.todo.listed(ctx))?.list[0]?.tasks.map(t => t.content)).toEqual([a, b]);
  // The host asks about a change from the reversed list, which the mirror has not seen.
  await core.todo.listRefusal(ctx, list(b, a), list(b, a));
  expect((await core.todo.listed(ctx))?.list[0]?.tasks.map(t => t.content)).toEqual([b, a]);
});
