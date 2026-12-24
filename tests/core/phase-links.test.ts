import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { ompCore } from "../support/core-host";
import { EVIDENCE, hostTimers, later, MESSAGE, MISSING_ID, unique } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import type { NativePhase } from "../../core/native-mirror";

// The phase links the core writes for a plan: a task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, so `kata ready` lists only the first phase.
// The hosts only pass the plan through; each keeps one test that its adapter does.
const { lead, show, kata, issue, fault, ticketRef, PROJECT, binary, run, cwd } = delegatesFixture();
const IDLE_MS = 5000;

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const done = (a: Lead, task: string) => ok(a, "done", { task, message: MESSAGE, evidence: EVIDENCE });
const phases = (...lists: [string, string[]][]) => ({ list: lists.map(([phase, items]) => ({ phase, items })) });
const ready = async () => (await kata(["ready", "--json"])).issues.map((i: { title: string }) => i.title) as string[];
const all = async (title: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === title && i.parent);
const taskOf = async (title: string) => {
  const found = await all(title);
  if (found.length !== 1) throw new Error(`Expected one task "${title}", found ${found.length}`);
  return found[0];
};
const refOf = (short: string) => `${PROJECT}#${short}`;
const blockers = async (title: string) => {
  const task = await taskOf(title);
  const child = (await show(task.parent.qualified_id)).children.find((c: any) => c.short_id === task.short_id);
  return ((child.blocked_by ?? []) as { qualified_id: string }[]).map(b => b.qualified_id).sort();
};
const refs = async (...titles: string[]) => (await Promise.all(titles.map(async t => refOf((await taskOf(t)).short_id)))).sort();
const statusOf = async (ref: string) => (await show(ref)).issue.status;
const linkWrites = (calls: string[][]) => calls.filter(a => a[0] === "edit" && a.some(x => x === "--remove-blocked-by" || x === "--blocked-by"));
const recordCalls = () => { const calls: string[][] = []; fault.holding = async args => { calls.push([...args]); }; return calls; };

test("a later phase's tasks are blocked by every task of the phase before it only, a one-phase plan has no links, and ready lists only the first phase", async () => {
  const a = lead();
  const calls = recordCalls();
  await ok(a, "init", phases(["P1", ["Chain a1", "Chain a2"]], ["P2", ["Chain b1", "Chain b2"]], ["P3", ["Chain c"]]));
  expect(await blockers("Chain a1")).toEqual([]);
  expect(await blockers("Chain b1")).toEqual(await refs("Chain a1", "Chain a2"));
  expect(await blockers("Chain b2")).toEqual(await refs("Chain a1", "Chain a2"));
  expect(await blockers("Chain c")).toEqual(await refs("Chain b1", "Chain b2"));
  const queue = await ready();
  expect(queue).toEqual(expect.arrayContaining(["Chain a1", "Chain a2"]));
  for (const title of ["Chain b1", "Chain b2", "Chain c"]) expect(queue).not.toContain(title);
  calls.length = 0;
  const flat = lead();
  await ok(flat, "init", { items: ["Flat one", "Flat two"] });
  expect(calls.filter(c => c[0] === "create").every(c => !c.includes("--blocked-by"))).toBe(true);
  expect(await blockers("Flat two")).toEqual([]);
});

test("with sixty open tasks in the first phase, the next phase's task is blocked by all of them", async () => {
  const a = lead();
  await ok(a, "init", phases(["Many", Array.from({ length: 60 }, (_, n) => `Wide first ${n}`)], ["After", ["Wide after"]]));
  expect(await blockers("Wide after")).toHaveLength(60);
  expect(await ready()).not.toContain("Wide after");
}, 120_000);

test("a ticket item is neither blocked nor a blocker, and a phase of only ticket items is skipped", async () => {
  const [ticket, other] = [await ticketRef("Linked ticket"), await ticketRef("Later ticket")];
  const a = lead();
  await ok(a, "init", phases(["A", ["Mixed a"]], ["T", [`${ticket}: ticket step`]], ["C", ["Mixed c", `${other}: later ticket step`]]));
  expect(await blockers("Mixed c")).toEqual(await refs("Mixed a"));
  for (const ref of [ticket, other]) expect((await show(ref)).issue.blocked_by ?? []).toEqual([]);
  expect(await ready()).toContain((await show(ticket)).issue.title);
});

test("an appended task is blocked by the phase before its own, none when that phase is closed, and the tasks already in later phases are left alone; a blocked task of the earlier phase still blocks", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Early a1", "Early a2"]], ["B", ["Early b"]]));
  const before = await blockers("Early b");
  await ok(a, "append", { phase: "A", items: ["Early a3"] });
  expect(await blockers("Early a3")).toEqual([]);
  expect(await blockers("Early b")).toEqual(before);
  await ok(a, "block", { task: "Early a1", reason: "Waiting on a vendor reply" });
  await ok(a, "append", { phase: "B", items: ["Early b2"] });
  expect(await blockers("Early b2")).toEqual(await refs("Early a1", "Early a2", "Early a3"));

  const closed = lead();
  await ok(closed, "init", phases(["A", ["Done a"]], ["B", ["Done b"]]));
  await done(closed, "Done a");
  await ok(closed, "append", { phase: "B", items: ["Done b2"] });
  expect(await blockers("Done b2")).toEqual([]);
});

test("a later-phase task started first is accepted and stays blocked", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["First a"]], ["B", ["First b"]]));
  await ok(a, "start", { task: "First b" });
  expect(await blockers("First b")).toEqual(await refs("First a"));
});

test("completing the whole first phase frees the next with no link edit from the core", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Free a1", "Free a2"]], ["B", ["Free b"]]));
  const calls = recordCalls();
  await done(a, "Free a1");
  await done(a, "Free a2");
  expect(await ready()).toContain("Free b");
  expect(linkWrites(calls)).toEqual([]);
});

test("rm of a task whose close lands writes no link edit and its dependants are free", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Rm a"]], ["B", ["Rm b"]], ["C", ["Rm c"]]));
  const held = (await refs("Rm b"))[0]!;
  const calls = recordCalls();
  await ok(a, "rm", { task: "Rm b" });
  expect(linkWrites(calls)).toEqual([]);
  expect(await statusOf(held)).toBe("closed");
  const [blocker] = await blockers("Rm c");
  expect(blocker ? await statusOf(blocker) : "closed").toBe("closed");
});

test("rm whose close Kata defers removes the dependants' links to the removed task", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Held a"]], ["B", ["Held b"]], ["C", ["Held c"]]));
  const held = (await refs("Held b"))[0]!;
  expect(await blockers("Held c")).toEqual([held]);
  fault.throttled = args => args[0] === "close";
  await ok(a, "rm", { task: "Held b" });
  expect(await blockers("Held c")).toEqual([]);
  expect(await ready()).toContain("Held c");
});

// Kata after 0.24 bumps both ends of a link write. On a Kata that does not, the harness bumps the target of each link the core writes, as that Kata does;
// either way every close is throttled until `lift`, and a close pended before the core's own link write still lands once the throttle clears.
let bumpsLinks: Promise<boolean> | undefined;
const kataBumpsLinks = () => bumpsLinks ??= (async () => {
  const [target, source] = [await issue("Link bump probe target"), await issue("Link bump probe source")];
  const before = (await show(target)).issue.revision;
  await kata(["edit", source, "--blocked-by", target, "--json"]);
  const bumped = (await show(target)).issue.revision !== before;
  for (const ref of [source, target].map(refOf)) await kata(["delete", ref, "--force", "--confirm", `DELETE ${ref}`, "--json"]);
  return bumped;
})();
function linkBumping(a: Lead) {
  let throttled = true;
  const bump = async (ref: string) => { if (!await kataBumpsLinks()) await kata(["meta", "set", ref, "test.bump", String(Date.now()), "--json"]); };
  fault.throttled = args => args[0] === "close" && throttled;
  fault.holding = async args => {
    if (args[0] === "edit") { const at = args.indexOf("--remove-blocked-by"); if (at >= 0) await bump(args[at + 1]!); }
    if (args[0] === "create") for (let at = args.indexOf("--blocked-by"); at >= 0; at = args.indexOf("--blocked-by", at + 1)) await bump(args[at + 1]!);
  };
  const timers = hostTimers(a.ctx);
  return { lift: () => { throttled = false; }, retry: () => { for (const timer of [...timers]) timer.run(); } };
}

test("a rm whose close Kata defers still closes the task once the throttle clears, though its dependants' link edits moved its revision", async () => {
  const a = lead();
  const { lift, retry } = linkBumping(a);
  await ok(a, "init", phases(["A", ["Bumped a"]], ["B", ["Bumped b"]], ["C", ["Bumped c"]]));
  const held = (await refs("Bumped b"))[0]!;
  await ok(a, "rm", { task: "Bumped b" });
  expect(await blockers("Bumped c")).toEqual([]);
  expect(await statusOf(held)).toBe("open");
  lift();
  await later(async () => { retry(); await a.core.tools.idle(IDLE_MS); });
  expect(await statusOf(held)).toBe("closed");
});

test("a drop whose close Kata defers still closes the task once the throttle clears, though a task appended behind it moved its revision", async () => {
  const a = lead();
  const { lift, retry } = linkBumping(a);
  await ok(a, "init", phases(["A", ["Survey the storage layer"]], ["B", ["Draft the migration guide"]]));
  const held = (await refs("Survey the storage layer"))[0]!;
  await ok(a, "drop", { task: "Survey the storage layer" });
  await ok(a, "append", { phase: "B", items: ["Benchmark cold start"] });
  expect(await blockers("Benchmark cold start")).toEqual([held]);
  lift();
  await later(async () => { retry(); await a.core.tools.idle(IDLE_MS); });
  expect(await statusOf(held)).toBe("closed");
});

test("a replay after the earlier phase closed adopts the task and leaves its stored links as they are", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Replay a"]], ["B", ["Replay b"]]));
  const stored = await blockers("Replay b");
  expect(stored).toEqual(await refs("Replay a"));
  await done(a, "Replay a");
  await ok(a, "drop", { task: "Replay b" });
  await ok(a, "init", phases(["B", ["Replay sibling"]]));
  const calls = recordCalls();
  await ok(a, "append", { phase: "B", items: ["Replay b"] });
  expect(calls.filter(c => c[0] === "create").every(c => !c.includes("--blocked-by"))).toBe(true);
  expect(linkWrites(calls)).toEqual([]);
  expect(await blockers("Replay b")).toEqual(stored);
  expect(await all("Replay b")).toHaveLength(1);
});

test("init with replace uses neither a task it removes nor a closed one as a blocker", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Repl a1", "Repl a2"]], ["B", ["Repl b"]]));
  await ok(a, "init", { list: [{ phase: "A", items: ["Repl a2"] }, { phase: "B", items: ["Repl b", "Repl b2"] }], replace: true });
  expect(await statusOf(refOf((await taskOf("Repl a1")).short_id))).toBe("closed");
  expect(await blockers("Repl b2")).toEqual(await refs("Repl a2"));
});

test("a create Kata refuses because a blocker is gone fails the call and leaves no half-made task", async () => {
  const a = lead();
  fault.holding = async args => {
    if (args[0] !== "create") return;
    for (let at = args.indexOf("--blocked-by"); at >= 0; at = args.indexOf("--blocked-by", at + 1)) args[at + 1] = `${PROJECT}#${MISSING_ID}`;
  };
  const result = await call(a, "init", phases(["A", ["Gone a"]], ["B", ["Gone b"]]));
  expect(result.failed).toBeTruthy();
  expect(await all("Gone b")).toEqual([]);
});

test("while the plan is local, a task done locally is not an open blocker once the plan replays into Kata", async () => {
  const a = lead();
  fault.unreachable = args => args[0] === "create" || args[0] === "show";
  await call(a, "init", phases(["A", ["Local a1", "Local a2"]], ["B", ["Local b"]]));
  await done(a, "Local a1");
  fault.unreachable = undefined;
  await ok(a, "append", { phase: "B", items: ["Local b2"] });
  expect(await blockers("Local b")).toEqual(await refs("Local a2"));
});

const list = (...phases: [string, Record<string, "pending" | "in_progress" | "completed">][]): NativePhase[] =>
  phases.map(([name, tasks]) => ({ name, tasks: Object.entries(tasks).map(([content, status]) => ({ content, status })) }));
function native() {
  const entries: any[] = [], id = `phase-links-${unique()}`;
  const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => {
    await fault.holding?.(args, opts);
    return fault.unreachable?.(args) ? daemonUnavailable() : run(args, opts.cwd, opts.timeout, undefined, opts.input);
  } });
  const sessionManager = { getSessionId: () => id, getBranch: () => entries };
  return { core, ctx: { cwd, sessionManager } };
}

test("a reopened task keeps its link in Kata and the core writes none", async () => {
  const { core, ctx } = native();
  await core.todo.mirror(ctx, list(["A", { "Reopen a": "pending" }], ["B", { "Reopen b": "pending" }]));
  const stored = await blockers("Reopen b");
  expect(stored).toEqual(await refs("Reopen a"));
  const ref = refOf((await taskOf("Reopen b")).short_id);
  await kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
  await core.todo.mirror(ctx, list(["A", { "Reopen a": "pending" }], ["B", { "Reopen b": "completed" }]));
  const calls = recordCalls();
  await core.todo.mirror(ctx, list(["A", { "Reopen a": "pending" }], ["B", { "Reopen b": "pending" }]));
  await core.tools.idle(IDLE_MS);
  expect(await statusOf(ref)).toBe("open");
  expect(linkWrites(calls)).toEqual([]);
  expect(await blockers("Reopen b")).toEqual(stored);
});

test("the phase order a host's list shows does not change which phase blocks a new task: Kata's first-seen order wins", async () => {
  const { core, ctx } = native();
  await core.todo.mirror(ctx, list(["First", { "Order first": "pending" }], ["Second", { "Order second": "pending" }]));
  await core.todo.mirror(ctx, list(["Second", { "Order second": "pending" }], ["First", { "Order first": "pending" }]));
  const result = await core.todo.apply(ctx, "append", { phase: "Third", items: ["Order third"] });
  expect(result.failed, result.text).toBeFalsy();
  expect(await blockers("Order third")).toEqual(await refs("Order second"));
});

test("a create that failed mid-init is retried by the next change with its blockers read from the tasks Kata already holds", async () => {
  const { core, ctx } = native();
  fault.unreachable = args => args[0] === "create" && args.includes("Midway b");
  await core.todo.mirror(ctx, list(["A", { "Midway a": "pending" }], ["B", { "Midway b": "pending" }]));
  expect(await all("Midway b")).toEqual([]);
  fault.unreachable = undefined;
  await core.todo.mirror(ctx, list(["A", { "Midway a": "pending" }], ["B", { "Midway b": "pending", "Midway c": "pending" }]));
  expect(await blockers("Midway b")).toEqual(await refs("Midway a"));
  expect(await blockers("Midway c")).toEqual(await refs("Midway a"));
});
