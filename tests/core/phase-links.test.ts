import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { ompCore } from "../support/core-host";
import { EVIDENCE, hostTimers, later, MESSAGE, MISSING_ID, unique } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import type { NativePhase } from "../../core/native-mirror";

// The phase links the core writes for a plan: a task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, so `kata ready` lists only the first phase.
// The hosts only pass the plan through; each keeps one test that its adapter does.
const { lead, resume, show, kata, issue, fault, ticketRef, PROJECT, binary, run, cwd } = delegatesFixture();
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
const pending = (name: string, ...items: string[]): NativePhase => ({ name, tasks: items.map(content => ({ content, status: "pending" as const })) });
const blockers = async (title: string) => {
  const task = await taskOf(title);
  const child = (await show(task.parent.qualified_id)).children.find((c: any) => c.short_id === task.short_id);
  return ((child.blocked_by ?? []) as { qualified_id: string }[]).map(b => b.qualified_id).sort();
};
const refs = async (...titles: string[]) => (await Promise.all(titles.map(async t => refOf((await taskOf(t)).short_id)))).sort();
const statusOf = async (ref: string) => (await show(ref)).issue.status;
const linkWrites = (calls: string[][]) => calls.filter(a => a[0] === "edit" && a.some(x => /^--(remove-)?(blocked-by|blocks)$/.test(x)));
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

test("an appended task is blocked by the phase before its own, none when that phase is closed, and later phases wait on it too; a blocked task of the earlier phase still blocks", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Early a1", "Early a2"]], ["B", ["Early b"]]));
  await ok(a, "append", { phase: "A", items: ["Early a3"] });
  expect(await blockers("Early a3")).toEqual([]);
  expect(await blockers("Early b")).toEqual(await refs("Early a1", "Early a2", "Early a3"));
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

test("rm of a phase's only task links the next phase to the one before it", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Rm a"]], ["B", ["Rm b"]], ["C", ["Rm c"]]));
  const held = (await refs("Rm b"))[0]!;
  await ok(a, "rm", { task: "Rm b" });
  expect(await statusOf(held)).toBe("closed");
  expect(await blockers("Rm c")).toEqual(expect.arrayContaining(await refs("Rm a")));
});

test("rm whose close Kata defers removes the dependants' links to the removed task", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Held a"]], ["B", ["Held b"]], ["C", ["Held c"]]));
  const held = (await refs("Held b"))[0]!;
  expect(await blockers("Held c")).toEqual([held]);
  fault.throttled = args => args[0] === "close";
  await ok(a, "rm", { task: "Held b" });
  expect(await blockers("Held c")).not.toContain(held);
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
  expect(await blockers("Bumped c")).not.toContain(held);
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
// A core over omp's own list; `entries` and `id` start another process of the same session.
function native(entries: any[] = [], id = `phase-links-${unique()}`) {
  const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => {
    await fault.holding?.(args, opts);
    return fault.unreachable?.(args) ? daemonUnavailable() : run(args, opts.cwd, opts.timeout, undefined, opts.input);
  } });
  const sessionManager = { getSessionId: () => id, getBranch: () => entries };
	return { core, ctx: { cwd, sessionManager }, entries, id };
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

test("a phase inserted in or reordered on a host's own list relinks in the list's order, and a new phase the list lacks goes last", async () => {
  const { core, ctx } = native();
  await core.todo.mirror(ctx, list(["First", { "Order first": "pending" }], ["Third", { "Order third": "pending" }]));
  await core.todo.mirror(ctx, list(["First", { "Order first": "pending" }], ["Second", { "Order second": "pending" }], ["Third", { "Order third": "pending" }]));
  expect(await blockers("Order second")).toEqual(await refs("Order first"));
  expect(await blockers("Order third")).toEqual(await refs("Order second"));
  await core.todo.mirror(ctx, list(["Second", { "Order second": "pending" }], ["First", { "Order first": "pending" }], ["Third", { "Order third": "pending" }]));
  expect(await blockers("Order second")).toEqual([]);
  expect(await blockers("Order first")).toEqual(await refs("Order second"));
  const result = await core.todo.apply(ctx, "append", { phase: "Fourth", items: ["Order fourth"] });
  expect(result.failed, result.text).toBeFalsy();
  expect(await blockers("Order fourth")).toEqual(await refs("Order third"));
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

const statusKey = async (title: string) => (await show(refOf((await taskOf(title)).short_id))).issue.metadata["todo.status"];

test("an inserted phase and a reordered plan relink the recorded links, the next task follows the submitted order, and a hand-added link survives", async () => {
  const hand = await ticketRef("Hand-added blocker");
  const a = lead();
  await ok(a, "init", phases(["A", ["Move a"]], ["C", ["Move c"]]));
  await kata(["edit", (await refs("Move c"))[0]!, "--blocked-by", hand, "--json"]);
  await ok(a, "init", phases(["A", ["Move a"]], ["B", ["Move b"]], ["C", ["Move c"]]));
  expect(await blockers("Move b")).toEqual(await refs("Move a"));
  expect(await blockers("Move c")).toEqual([...await refs("Move b"), hand].sort());
  await done(a, "Move a");
  expect(await statusKey("Move b")).toBe("in_progress");
  expect(await statusKey("Move c")).toBe("pending");

  await ok(a, "init", phases(["C", ["Move c"]], ["B", ["Move b"]]));
  expect(await blockers("Move c")).toEqual([hand]);
  expect(await blockers("Move b")).toEqual(expect.arrayContaining(await refs("Move c")));
  await ok(a, "append", { phase: "D", items: ["Move d"] });
  expect(await blockers("Move d")).toEqual(await refs("Move b"));
});

test("a recorded link removed in Kata stays removed, until the order makes another link due", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Cut a"]], ["B", ["Cut b"]]));
  const [first] = await refs("Cut a");
  await kata(["edit", (await refs("Cut b"))[0]!, "--remove-blocked-by", first!, "--json"]);
  for (let n = 0; n < 2; n++) await ok(a, "init", phases(["A", ["Cut a"]], ["B", ["Cut b"]]));
  expect(await blockers("Cut b")).toEqual([]);
  await ok(a, "append", { phase: "A", items: ["Cut a2"] });
  expect(await blockers("Cut b")).toEqual(await refs("Cut a2"));
});

test("a plan saved without link records keeps its links through a reorder", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Kept a"]], ["B", ["Kept b"]]));
  for (const ref of await refs("Kept a", "Kept b")) await kata(["meta", "unset", ref, "todo.blocked_by", "--json"]);
  const stored = await blockers("Kept b");
  const calls = recordCalls();
  await ok(a, "init", phases(["B", ["Kept b"]], ["A", ["Kept a"]]));
  expect(linkWrites(calls)).toEqual([]);
  expect(await blockers("Kept b")).toEqual(stored);
  expect(await blockers("Kept a")).toEqual([]);
});

test("a done does not start a task with an open blocker, one marked someday or one scheduled later, and says which waits on what", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Gate design", "Gate notes"]], ["B", ["Gate build"]]));
  await ok(a, "block", { task: "Gate design", reason: "Waiting on a vendor reply" });
  await ok(a, "start", { task: "Gate notes" });
  const blocked = await done(a, "Gate notes");
  expect(blocked.text).toContain(`"Gate build" waits on "Gate design"`);
  expect(await statusKey("Gate build")).toBe("pending");

  const b = lead();
  await ok(b, "init", { items: ["Later one", "Later two", "Later three"] });
  const [two, three] = [(await refs("Later two"))[0]!, (await refs("Later three"))[0]!];
  await kata(["meta", "set", two, "someday", "true", "--json-value", "--json"]);
  await kata(["schedule", three, "2099-01-01", "--json"]);
  const parked = await done(b, "Later one");
  expect(parked.text).toContain(`"Later two" is marked someday`);
  expect([await statusKey("Later two"), await statusKey("Later three")]).toEqual(["pending", "pending"]);
  await kata(["meta", "unset", two, "someday", "--json"]);
  await kata(["meta", "set", two, "scheduled_on", "2099-01-01", "--json"]);
  // Without the finished step: repeated, it would get a new issue, which would start.
  expect((await ok(b, "init", { items: ["Later two", "Later three"] })).text).toContain(`"Later two" is scheduled for 2099-01-01`);
});

test("a done that changes nothing starts nothing, also for an item closed outside the plan", async () => {
  const a = lead();
  await ok(a, "init", { items: ["Once one", "Once two", "Once three"] });
  await done(a, "Once one");
  await ok(a, "block", { task: "Once two", reason: "Waiting on a vendor reply" });
  await done(a, "Once one");
  expect(await statusKey("Once three")).toBe("pending");

  const b = lead();
  await ok(b, "init", { items: ["Outside one", "Outside two"] });
  await kata(["close", (await refs("Outside one"))[0]!, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
  await done(b, "Outside one");
  expect(await statusKey("Outside two")).toBe("pending");
});

test("a task whose close is only deferred does not stop the next one starting", async () => {
  const a = lead();
  await ok(a, "init", { items: ["Owed one", "Owed two"] });
  fault.throttled = args => args[0] === "close";
  await call(a, "done", { task: "Owed one", message: MESSAGE, evidence: EVIDENCE });
  await ok(a, "init", { items: ["Owed one", "Owed two"] });
  expect(await statusKey("Owed two")).toBe("in_progress");
});

test("a refused automatic start is a line in the result of the done that succeeded", async () => {
  const a = lead();
  await ok(a, "init", { items: ["Refuse one", "Refuse two"] });
  const two = (await refs("Refuse two"))[0]!;
  await kata(["unassign", two, "--json"]);
  fault.failing = args => args[0] === "claim" && args[1] === two;
  const result = await done(a, "Refuse one");
  expect(result.text).toContain(`"Refuse two" was not started`);
  expect(await statusOf((await refs("Refuse one"))[0]!)).toBe("closed");
});

test("a start of a closed or reassigned ticket is refused before the task in progress goes back to pending", async () => {
  for (const [title, spoil] of [["closed", (ref: string) => kata(["close", ref, "--wontfix", "--message", "This ticket is no longer wanted by anybody, so it is closed unplanned", "--json"])], ["reassigned", (ref: string) => kata(["assign", ref, "somebody-else", "--json"])]] as const) {
    const ticket = await ticketRef(`Unstartable ${title}`);
    const a = lead();
    await ok(a, "init", { items: [`Busy ${title}`, `${ticket}: ${title} step`] });
    await spoil(ticket);
    expect((await call(a, "start", { task: ticket })).failed).toBeTruthy();
    expect(await statusKey(`Busy ${title}`)).toBe("in_progress");
  }
});

const uidOf = async (title: string) => (await show(refOf((await taskOf(title)).short_id))).issue.uid as string;
const recordOf = async (title: string) => (await show(refOf((await taskOf(title)).short_id))).issue.metadata["todo.blocked_by"] as string;

test("a new plan neither blocks nor is blocked by a task the old one left waiting on a PR; in the plan, that task holds the next phase back", async () => {
  const a = lead();
  await ok(a, "init", phases(["Old", ["Parked x"]], ["Next", ["Parked next"]]));
  await ok(a, "block", { task: "Parked x", evidence: ["pr:https://github.com/o/r/pull/1"] });
  await ok(a, "start", { task: "Parked next" });
  await ok(a, "block", { task: "Parked next", reason: "Waiting on a vendor reply" });
  const held = await ok(a, "init", phases(["Old", ["Parked x"]], ["Next", ["Parked next", "Parked more"]]));
  expect(held.text).toContain("whose PR is not merged");
  await ok(a, "init", { ...phases(["New", ["Parked y"]]), replace: true });
  await ok(a, "append", { phase: "New", items: ["Parked z"] });
  expect(await blockers("Parked x")).toEqual([]);
  expect(await blockers("Parked y")).toEqual([]);
  expect(await blockers("Parked z")).toEqual([]);
});

test("the record holds uids, and a crash between it and the link is told apart from a person's removal", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Crash a"]], ["B", ["Crash b"]], ["C", ["Crash c"]]));
  expect(await recordOf("Crash b")).toBe(await uidOf("Crash a"));
	fault.unreachable = args => args[0] === "edit";
	await ok(a, "init", phases(["B", ["Crash b"]], ["A", ["Crash a"]], ["C", ["Crash c"]]));
	fault.unreachable = undefined;
  const reordered = phases(["B", ["Crash b"]], ["A", ["Crash a"]], ["C", ["Crash c"]]);
  await ok(a, "init", reordered);
  expect(await blockers("Crash a")).toEqual(await refs("Crash b"));
  expect(await blockers("Crash b")).toEqual([]);
	await kata(["edit", (await refs("Crash a"))[0]!, "--remove-blocked-by", (await refs("Crash b"))[0]!, "--json"]);
	await ok(a, "init", reordered);
	expect(await blockers("Crash a")).toEqual([]);
});

test("a link a person removes right after the rebuild that added it stays removed, also once the session resumes", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Undone a"]], ["B", ["Undone b"]]));
	await ok(a, "append", { phase: "A", items: ["Undone a2"] });
	const [added] = await refs("Undone a2");
	await kata(["edit", (await refs("Undone b"))[0]!, "--remove-blocked-by", added!, "--json"]);
	const b = await resume(a);
	await ok(b, "append", { phase: "B", items: ["Undone b2"] });
	expect(await blockers("Undone b")).toEqual(await refs("Undone a"));
});

test("a mirrored pass whose read fails after the create links the new item on the next pass", async () => {
	const { core, ctx } = native();
	const lists = (middle: Record<string, "pending">) => list(["A", { "Unread a": "pending" }], ["B", middle], ["C", { "Unread c": "pending" }]);
	await core.todo.mirror(ctx, lists({ "Unread b": "pending" }));
	let made = false;
	fault.unreachable = args => (made ||= args[0] === "create") && args[0] === "show";
	await core.todo.mirror(ctx, lists({ "Unread b": "pending", "Unread b2": "pending" }));
	fault.unreachable = undefined;
	await core.todo.mirror(ctx, lists({ "Unread b": "pending", "Unread b2": "pending" }));
	expect(await blockers("Unread c")).toEqual(await refs("Unread b", "Unread b2"));
});

test("a mirrored pass cut off after its create is finished by the next process", async () => {
	const first = native();
	const lists = (items: Record<string, "pending">) => list(["A", items], ["B", { "Killed b": "pending" }]);
	await first.core.todo.mirror(first.ctx, lists({ "Killed a": "pending" }));
	const saved = first.entries.length;
	let made = false;
	fault.unreachable = args => { const cut = made; made ||= args[0] === "create"; return cut; };
	await first.core.todo.mirror(first.ctx, lists({ "Killed a": "pending", "Killed a2": "pending" }));
	fault.unreachable = undefined;
	first.entries.length = saved;
	const next = native(first.entries, first.id);
	await next.core.todo.mirror(next.ctx, lists({ "Killed a": "pending", "Killed a2": "pending" }));
	expect(await blockers("Killed b")).toEqual(await refs("Killed a", "Killed a2"));
});

test("another session's mirrored list on the same parent leaves this one's tasks in the plan", async () => {
	process.env.KATA_REF = await ticketRef("Shared plan parent");
	const a = lead();
	await ok(a, "init", phases(["A", ["Shared a"]], ["B", ["Shared b"]]));
	const b = native();
	await b.core.todo.mirror(b.ctx, list(["A", { "Shared other": "pending" }]));
	await ok(a, "append", { phase: "A", items: ["Shared a2"] });
	expect(await blockers("Shared b")).toEqual(await refs("Shared a", "Shared a2"));
});

test("a left-out mark that cannot be written is not reported as a failed phase order", async () => {
	const a = lead();
	await ok(a, "init", phases(["Old", ["Unmarked x"]]));
	await ok(a, "block", { task: "Unmarked x", evidence: ["pr:https://github.com/o/r/pull/3"] });
	fault.failing = args => args[0] === "meta" && args.includes("todo.left_out");
	const result = await ok(a, "init", phases(["New", ["Unmarked y"]]));
	expect(result.text).not.toContain("phase order was not saved");
});

test("a link Kata refuses is told once and not retried, and does not stop the others", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Deny a"]], ["B", ["Deny b1", "Deny b2"]]));
	const [denied] = await refs("Deny b1");
	fault.failing = args => args[0] === "edit" && args.includes(denied!);
	const calls = recordCalls();
	const first = await ok(a, "append", { phase: "A", items: ["Deny a2"] });
	expect(first.text).toContain("was refused");
	expect(await blockers("Deny b2")).toEqual(await refs("Deny a", "Deny a2"));
	expect(await blockers("Deny b1")).toEqual(await refs("Deny a"));
	calls.length = 0;
	const next = await ok(a, "start", { task: "Deny a2" });
	expect(next.text).not.toContain("was refused");
	expect(linkWrites(calls)).toEqual([]);
});

const refusal = (code: string) => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: code, code, message: `${code} refused`, exit_code: 1 } }) });

test("a link refused for a passing reason is tried again by the next rebuild", async () => {
	for (const code of ["internal", "federation_offline", "claim_required"]) {
		const a = lead();
		await ok(a, "init", phases(["A", [`${code} a`]], ["B", [`${code} b`]]));
		fault.refuse = args => args[0] === "edit" ? refusal(code) : undefined;
		const first = await ok(a, "append", { phase: "A", items: [`${code} a2`] });
		expect(first.text).not.toContain("was refused");
		fault.refuse = undefined;
		await ok(a, "start", { task: `${code} a2` });
		expect(await blockers(`${code} b`)).toEqual(await refs(`${code} a`, `${code} a2`));
	}
});

test("several refused links are one line to the lead", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Lines a"]], ["B", ["Lines b1", "Lines b2", "Lines b3"]]));
	fault.failing = args => args[0] === "edit";
	const result = await ok(a, "append", { phase: "A", items: ["Lines a2"] });
	expect(result.text.match(/was refused/g)).toHaveLength(1);
});

test("an inserted phase is not linked backwards when the order cannot be saved", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Back a"]], ["C", ["Back c"]]));
	fault.failing = args => args[0] === "meta" && args.includes("todo.phases");
	await ok(a, "init", phases(["A", ["Back a"]], ["B", ["Back b"]], ["C", ["Back c"]]));
	expect(await blockers("Back b")).toEqual(await refs("Back a"));
	await ok(a, "start", { task: "Back a" });
	expect(await blockers("Back b")).toEqual(await refs("Back a"));
	fault.failing = undefined;
	await ok(a, "start", { task: "Back a" });
	expect(await blockers("Back b")).toEqual(await refs("Back a"));
	expect(await blockers("Back c")).toEqual(await refs("Back b"));
});

test("a link refused for a missing claim is told once a session", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Claimless a"]], ["B", ["Claimless b"]]));
	fault.refuse = args => args[0] === "edit" ? refusal("claim_required") : undefined;
	const first = await ok(a, "append", { phase: "A", items: ["Claimless a2"] });
	expect(first.text).toContain("is tried again");
	const next = await ok(a, "start", { task: "Claimless a2" });
	expect(next.text).not.toContain("is tried again");
});

test("a local plan is not sorted by the saved order of an earlier session's plan", async () => {
	const { core, ctx } = native();
	const apply = async (op: string, params: Record<string, unknown>) => await core.todo.apply(ctx, op, params);
	await apply("init", phases(["Stale A", ["Stale a"]], ["Stale B", ["Stale b"]]));
	await apply("init", phases(["Stale B", ["Stale b"]], ["Stale A", ["Stale a"]]));
	await apply("init", phases(["Stale A", ["Stale a"]], ["Stale B", ["Stale b"]]));
	const next = `phase-links-${unique()}`;
	ctx.sessionManager.getSessionId = () => next;
	fault.unreachable = () => true;
	await core.session.start(ctx, { resumed: false });
	await apply("init", phases(["Stale B", ["Fresh b"]], ["Stale A", ["Fresh a"]]));
	await apply("append", { phase: "Stale A", items: ["Fresh a2"] });
	fault.unreachable = undefined;
	await apply("append", { phase: "Stale A", items: ["Fresh a3"] });
	expect(await blockers("Fresh b")).toEqual([]);
	expect(await blockers("Fresh a")).toEqual(await refs("Fresh b"));
});

test("unblocking a left-out task links it in the same call, and restarting a closed one drops its mark", async () => {
	const a = lead();
	await ok(a, "init", phases(["A", ["Again a"]], ["B", ["Again x", "Again y"]]));
	for (const task of ["Again x", "Again y"]) await ok(a, "block", { task, evidence: ["pr:https://github.com/o/r/pull/4"] });
	await ok(a, "init", { ...phases(["A", ["Again a2"]], ["B", ["Again z"]]), replace: true });
	await ok(a, "unblock", { task: "Again x" });
	expect(await blockers("Again x")).toContain((await refs("Again a2"))[0]);
	const y = (await refs("Again y"))[0]!;
	await kata(["close", y, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
	await ok(a, "start", { task: "Again y" });
	expect((await show(y)).issue.metadata["todo.left_out"]).toBeUndefined();
});

test("phases reordered while the plan is local keep that order once it replays into a parent with tasks", async () => {
	const parent = await ticketRef("Replayed order parent");
	process.env.KATA_REF = parent;
	const a = lead();
	await ok(a, "init", phases(["Y", ["Replayed ry"]], ["X", ["Replayed rx"]]));
	await ok(a, "init", phases(["X", ["Replayed rx"]], ["Y", ["Replayed ry"]]));
	delete process.env.KATA_REF;
	const b = lead();
	fault.unreachable = () => true;
	await call(b, "init", phases(["Y", ["Replayed ly"]], ["X", ["Replayed lx"]]));
	fault.unreachable = undefined;
	process.env.KATA_REF = parent;
	await ok(b, "append", { phase: "X", items: ["Replayed lx2"] });
	expect(await blockers("Replayed lx")).toEqual(await refs("Replayed ly"));
	expect(await blockers("Replayed ly")).toEqual([]);
});

test("a task whose removal is only delayed is not marked left out", async () => {
	const a = lead();
	await ok(a, "init", { items: ["Delayed x", "Delayed y"] });
	fault.throttled = args => args[0] === "close";
	const calls = recordCalls();
	await call(a, "init", { items: ["Delayed y"], replace: true });
	expect(calls.filter(c => c[0] === "meta" && c.includes("todo.left_out"))).toEqual([]);
});

test("a mirrored pass over a one-phase list reads the plan no more than its steps do", async () => {
	const { core, ctx } = native();
	await core.todo.mirror(ctx, list(["A", { "Lean a": "pending", "Lean b": "pending" }]));
	const calls = recordCalls();
	await core.todo.mirror(ctx, list(["A", { "Lean a": "in_progress", "Lean b": "pending" }]));
	expect(calls.filter(c => c[0] === "show")).toHaveLength(1);
});

test("a removal still owed after a restart blocks nothing a rebuild links", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Owed rm a"]], ["B", ["Owed rm b"]]));
  fault.throttled = args => args[0] === "close";
  await ok(a, "rm", { task: "Owed rm a" });
  const b = await resume(a);
  await ok(b, "append", { phase: "B", items: ["Owed rm b2"] });
  expect(await blockers("Owed rm b")).toEqual([]);
  expect(await blockers("Owed rm b2")).toEqual([]);
});

test("a drop relinks the next phase to the open one before the dropped phase", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Skip a"]], ["B", ["Skip b"]], ["C", ["Skip c"]]));
  await ok(a, "drop", { task: "Skip b" });
  expect(await blockers("Skip c")).toEqual(await refs("Skip a", "Skip b"));
});

test("sixty tasks come to wait on an appended one with a single link edit", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Fan a"]], ["B", Array.from({ length: 60 }, (_, n) => `Fan b${n}`)]));
  const calls = recordCalls();
  await ok(a, "append", { phase: "A", items: ["Fan a2"] });
  expect(calls.filter(c => c[0] === "edit")).toHaveLength(1);
  expect(await blockers("Fan b59")).toEqual(await refs("Fan a", "Fan a2"));
}, 120_000);

test("an init whose phase order cannot be saved says so and leaves the links", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Unsaved a"]], ["B", ["Unsaved b"]]));
  fault.failing = args => args[0] === "meta" && args.includes("todo.phases");
  const result = await ok(a, "init", phases(["B", ["Unsaved b"]], ["A", ["Unsaved a"]]));
  expect(result.text).toContain("phase order was not saved");
  expect(await blockers("Unsaved b")).toEqual(await refs("Unsaved a"));
});

test("a done that closes a ticket does not leave the next task waiting on it", async () => {
  const ticket = await ticketRef("Gate ticket");
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: gate step`] });
  await ok(a, "append", { items: ["After the ticket"] });
  await kata(["edit", (await refs("After the ticket"))[0]!, "--blocked-by", ticket, "--json"]);
  await done(a, ticket);
  expect(await statusKey("After the ticket")).toBe("in_progress");
});

test("a start of a delegated step is refused before the task in progress goes back to pending", async () => {
  const a = lead();
  await ok(a, "init", { items: ["Mine now", "Handed out"] });
  await a.core.delegates.apply(a.started("phase-scout", 'Work "Handed out"'));
  expect((await call(a, "start", { task: "Handed out" })).failed).toBeTruthy();
  expect(await statusKey("Mine now")).toBe("in_progress");
});

test("a delegate's marker item has a link record", async () => {
  const a = lead();
  await ok(a, "init", { items: ["Marker base"] });
  await a.core.delegates.apply(a.started("marker-scout", "Kata task: Marker made item"));
  expect(await recordOf("Marker made item")).toBe("none");
});

test("a rebuild cut off between two link edits is finished, though the first one moved every revision", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Cutoff a"]], ["B", ["Cutoff b"]], ["C", ["Cutoff c"]]));
  const reordered = phases(["B", ["Cutoff b"]], ["A", ["Cutoff a"]], ["C", ["Cutoff c"]]);
  let edits = 0;
	fault.unreachable = args => args[0] === "edit" && ++edits === 2;
	await ok(a, "init", reordered);
	fault.unreachable = undefined;
  await ok(a, "init", reordered);
  expect(await blockers("Cutoff a")).toEqual(await refs("Cutoff b"));
  expect(await blockers("Cutoff b")).toEqual([]);
  expect(await blockers("Cutoff c")).toEqual(await refs("Cutoff a"));
});

test("a task left waiting on a PR stays out of later rebuilds, though the new plan repeats its phase", async () => {
  const a = lead();
  await ok(a, "init", phases(["Build", ["Left x"]]));
  await ok(a, "block", { task: "Left x", evidence: ["pr:https://github.com/o/r/pull/2"] });
  await ok(a, "init", phases(["Design", ["Left y"]], ["Build", ["Left z"]]));
  await ok(a, "append", { phase: "Build", items: ["Left z2"] });
  expect(await blockers("Left x")).toEqual([]);
  expect(await blockers("Left z2")).toEqual(await refs("Left y"));
});

test("a removed link stays noted while its blocker's close is only owed", async () => {
  const a = lead();
  await ok(a, "init", phases(["A", ["Noted a"]], ["B", ["Noted b"]]));
  await kata(["edit", (await refs("Noted b"))[0]!, "--remove-blocked-by", (await refs("Noted a"))[0]!, "--json"]);
  await ok(a, "append", { phase: "B", items: ["Noted b2"] });
  fault.throttled = args => args[0] === "close";
  await call(a, "drop", { task: "Noted a" });
  await ok(a, "append", { phase: "B", items: ["Noted b3"] });
  expect(await recordOf("Noted b")).toContain(`-${await uidOf("Noted a")}`);
});

test("a ticket the plugin closed and somebody reopened holds the task that waits on it", async () => {
  const ticket = await ticketRef("Reopened gate");
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: reopened step`] });
  await ok(a, "append", { items: ["Gate before", "Gate after"] });
  await kata(["edit", (await refs("Gate after"))[0]!, "--blocked-by", ticket, "--json"]);
  await done(a, ticket);
  await ok(a, "rm", { task: ticket });
  await kata(["reopen", ticket, "--json"]);
  await done(a, "Gate before");
  expect(await statusKey("Gate after")).toBe("pending");
});

test("a mirrored list whose new order could not be saved is rebuilt when it is sent again", async () => {
  const { core, ctx } = native();
  await core.todo.mirror(ctx, list(["A", { "Resent a": "pending" }], ["B", { "Resent b": "pending" }]));
  const swapped = list(["B", { "Resent b": "pending" }], ["A", { "Resent a": "pending" }]);
  fault.failing = args => args[0] === "meta" && args.includes("todo.phases");
  await core.todo.mirror(ctx, swapped);
  fault.failing = undefined;
  await core.todo.mirror(ctx, swapped);
  expect(await blockers("Resent a")).toEqual(await refs("Resent b"));
});

test("several items of one mirrored pass rebuild the links once", async () => {
  const { core, ctx } = native();
  await core.todo.mirror(ctx, list(["A", { "Once a": "pending" }], ["B", { "Once b1": "pending", "Once b2": "pending" }]));
  const calls = recordCalls();
  await core.todo.mirror(ctx, list(["A", { "Once a": "pending", "Once a2": "pending", "Once a3": "pending" }], ["B", { "Once b1": "pending", "Once b2": "pending" }]));
  expect(calls.filter(c => c[0] === "meta" && c.includes("todo.blocked_by"))).toHaveLength(2);
  expect(await blockers("Once b2")).toEqual(await refs("Once a", "Once a2", "Once a3"));
});

test("a listed step renamed in Kata is not marked as left out, and later phases wait on it", async () => {
  const a = lead();
  const [first, second] = [`Parse ${unique()}`, `Report ${unique()}`];
  await a.core.todo.mirror(a.ctx, [pending("One", first)]);
  const ref = refOf((await taskOf(first)).short_id);
  const renamed = `Parse input ${unique()}`;
  await kata(["edit", ref, "--title", renamed, "--json"]);
  await a.core.todo.mirror(a.ctx, [pending("One", first), pending("Two", second)]);
  expect((await show(ref)).issue.metadata["todo.left_out"]).toBeUndefined();
  expect(await blockers(second)).toEqual([ref]);
});

