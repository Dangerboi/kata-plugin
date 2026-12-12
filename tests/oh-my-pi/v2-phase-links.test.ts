import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { kataViews } from "./omp-host";
import { eventually, later } from "../support/kata-fixture";
import { siblingThrottle } from "../support/kata-errors";

// A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, so `kata ready` lists only the first phase.
const { kata, show, issue, host, hostTimers, throttledClose, down } = v2Fixture();
const { refOf } = kataViews(show);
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
const unlinked = (calls: string[][]) => calls.filter(a => a[0] === "edit" && a.some(x => x === "--remove-blocked-by" || x === "--blocked-by"));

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

test("three phases chain: each is blocked by the phase before it only", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["P1", ["Chain a"]], ["P2", ["Chain b1", "Chain b2"]], ["P3", ["Chain c"]]));
  expect(await blockers("Chain b1")).toEqual(await refs("Chain a"));
  expect(await blockers("Chain b2")).toEqual(await refs("Chain a"));
  expect(await blockers("Chain c")).toEqual(await refs("Chain b1", "Chain b2"));
});

test("a one-phase plan writes no links", async () => {
  const app = host(); await app.event("session_start");
  await app.init(["Flat one", "Flat two"]);
  expect(app.calls.filter(a => a[0] === "create").every(a => !a.includes("--blocked-by"))).toBe(true);
  expect(await blockers("Flat two")).toEqual([]);
});

test("a task appended to the first phase is unblocked and the later phase is left alone", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Early a"]], ["B", ["Early b"]]));
  const before = await blockers("Early b");
  expect((await app.call({ op: "append", phase: "A", items: ["Early a2"] })).isError).toBeUndefined();
  expect(await blockers("Early a2")).toEqual([]);
  expect(await blockers("Early b")).toEqual(before);
});

test("a task appended to a phase whose earlier phase is all closed has no links", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Done a"]], ["B", ["Done b"]]));
  await app.close("Done a");
  expect((await app.call({ op: "done", task: "Done a" })).isError).toBeUndefined();
  expect((await app.call({ op: "append", phase: "B", items: ["Done b2"] })).isError).toBeUndefined();
  expect(await blockers("Done b2")).toEqual([]);
});

test("closing the whole first phase frees the next with no write from the plugin", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Free a1", "Free a2"]], ["B", ["Free b"]]));
  const mark = app.calls.length;
  await app.close("Free a1"); await app.close("Free a2");
  expect(await ready()).toContain("Free b");
  expect(unlinked(app.calls.slice(mark))).toEqual([]);
});

test("a ticket item is neither blocked nor a blocker, and a phase of only ticket items is skipped", async () => {
  const ticket = await issue("Linked ticket"), later = await issue("Later ticket");
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Mixed a"]], ["T", [`v2test#${ticket}: ticket step`]], ["C", ["Mixed c", `v2test#${later}: later ticket step`]]));
  expect(await blockers("Mixed c")).toEqual(await refs("Mixed a"));
  for (const id of [ticket, later]) expect(((await show(`v2test#${id}`)).issue.blocked_by ?? [])).toEqual([]);
  expect(await ready()).toContain((await show(`v2test#${ticket}`)).issue.title);
});

test("rm of a task whose close lands writes no link edit, and its dependants are free", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Rm a"]], ["B", ["Rm b"]], ["C", ["Rm c"]]));
  const mark = app.calls.length;
  expect((await app.call({ op: "rm", task: "Rm b" })).isError).toBeUndefined();
  expect(unlinked(app.calls.slice(mark))).toEqual([]);
  expect((await show(refOf((await taskOf("Rm b")).short_id))).issue.status).toBe("closed");
  // Kata frees a dependant when its blocker closes: nothing open blocks Rm c.
  const open = (await blockers("Rm c")).length ? (await show((await blockers("Rm c"))[0]!)).issue.status : "closed";
  expect(open).toBe("closed");
});

test("rm whose close Kata defers removes the dependants' links to the removed task", async () => {
  const { app } = throttledClose(); await app.event("session_start");
  await app.call(phases(["A", ["Held a"]], ["B", ["Held b"]], ["C", ["Held c"]]));
  const held = (await refs("Held b"))[0]!;
  expect(await blockers("Held c")).toEqual([held]);
  await app.call({ op: "rm", task: "Held b" });
  expect(await blockers("Held c")).toEqual([]);
  expect(await ready()).toContain("Held c");
});

// Kata after 0.24 bumps both ends of a link write. On a Kata that does not, the host bumps the target of each link the plugin writes,
// as that Kata does; either way it throttles every close until `lift`: a close pended before the plugin's own link write still lands
// once the throttle clears.
let bumpsLinks: Promise<boolean> | undefined;
const kataBumpsLinks = () => bumpsLinks ??= (async () => {
  const [target, source] = [await issue("Link bump probe target"), await issue("Link bump probe source")];
  const before = (await show(target)).issue.revision;
  await kata(["edit", source, "--blocked-by", target, "--json"]);
  const bumped = (await show(target)).issue.revision !== before;
  for (const ref of [source, target].map(refOf)) await kata(["delete", ref, "--force", "--confirm", `DELETE ${ref}`, "--json"]);
  return bumped;
})();
function linkBumping() {
  let throttled = true;
  const bump = async (ref: string) => { if (!await kataBumpsLinks()) await kata(["meta", "set", ref, "test.bump", String(Date.now()), "--json"]); };
  const app = host({ before: async (a: string[]) => {
    if (a[0] === "close" && throttled) return siblingThrottle();
    if (a[0] === "edit") { const at = a.indexOf("--remove-blocked-by"); if (at >= 0) await bump(a[at + 1]!); }
    if (a[0] === "create") for (let at = a.indexOf("--blocked-by"); at >= 0; at = a.indexOf("--blocked-by", at + 1)) await bump(a[at + 1]!);
    return undefined;
  } });
  return { app, timers: hostTimers(app), lift: () => { throttled = false; } };
}

test("rm whose close Kata defers still closes the task once the throttle clears, though its dependants' link edits moved its revision", async () => {
  const { app, timers, lift } = linkBumping(); await app.event("session_start");
  await app.call(phases(["A", ["Bumped a"]], ["B", ["Bumped b"]], ["C", ["Bumped c"]]));
  const held = (await refs("Bumped b"))[0]!;
  await app.call({ op: "rm", task: "Bumped b" });
  expect(await blockers("Bumped c")).toEqual([]);
  expect((await show(held)).issue.status).toBe("open");
  lift();
  await later(async () => { for (const timer of [...timers]) timer.run(); await eventually(async () => (await show(held)).issue.status, "closed"); });
});

test("a drop whose close Kata defers still closes the task once the throttle clears, though a task appended behind it moved its revision", async () => {
  const { app, timers, lift } = linkBumping(); await app.event("session_start");
  await app.call(phases(["A", ["Survey the storage layer"]], ["B", ["Draft the migration guide"]]));
  const held = (await refs("Survey the storage layer"))[0]!;
  await app.call({ op: "drop", task: "Survey the storage layer" });
  // A title Kata finds alike another is refused once before it is created: the host would bump the blocker twice for one link.
  expect((await app.call({ op: "append", phase: "B", items: ["Benchmark cold start"] })).isError).toBeUndefined();
  expect(await blockers("Benchmark cold start")).toEqual([held]);
  lift();
  await later(async () => { for (const timer of [...timers]) timer.run(); await eventually(async () => (await show(held)).issue.status, "closed"); });
});

test("a replay after the earlier phase closed adopts the task and leaves its stored links as they are", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Replay a"]], ["B", ["Replay b"]]));
  const stored = await blockers("Replay b");
  expect(stored).toEqual(await refs("Replay a"));
  await app.close("Replay a");
  expect((await app.call({ op: "done", task: "Replay a" })).isError).toBeUndefined();
  expect((await app.call({ op: "drop", task: "Replay b" })).isError).toBeUndefined();
  expect((await app.call(phases(["B", ["Replay sibling"]]))).isError).toBeUndefined();
  const mark = app.calls.length;
  const again = await app.call({ op: "append", phase: "B", items: ["Replay b"] });
  expect(again.isError, again.content?.[0]?.text).toBeUndefined();
  // This create had no open blocker, so Kata refused its key as another create's: the earlier task is adopted, links untouched.
  expect(app.calls.slice(mark).filter(a => a[0] === "create").every(a => !a.includes("--blocked-by"))).toBe(true);
  expect(unlinked(app.calls.slice(mark))).toEqual([]);
  expect(await blockers("Replay b")).toEqual(stored);
  expect((await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === "Replay b")).toHaveLength(1);
});

test("a reopened task keeps its link in Kata and the plugin writes none", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Reopen a"]], ["B", ["Reopen b"]]));
  const stored = await blockers("Reopen b");
  await app.close("Reopen b");
  expect((await app.call({ op: "done", task: "Reopen b" })).isError).toBeUndefined();
  expect((await show((await refs("Reopen b"))[0]!)).issue.status).toBe("closed");
  const mark = app.calls.length;
  const list = app.list();
  list[1]!.tasks[0]!.status = "pending";
  await app.edit(list);
  await eventually(async () => (await show((await refs("Reopen b"))[0]!)).issue.status, "open");
  expect(unlinked(app.calls.slice(mark))).toEqual([]);
  expect(await blockers("Reopen b")).toEqual(stored);
});

test("a phase order the omp list changed does not change which phase blocks a new task: Kata's first-seen order wins", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["First", ["Order first"]], ["Second", ["Order second"]]));
  const list = app.list();
  await app.edit([list[1]!, list[0]!]);
  expect((await app.call({ op: "append", phase: "Third", items: ["Order third"] })).isError).toBeUndefined();
  expect(await blockers("Order third")).toEqual(await refs("Order second"));
});

test("with sixty open tasks in the first phase, the next phase's task is blocked by all of them", async () => {
  const items = Array.from({ length: 60 }, (_, n) => `Wide first ${n}`);
  const app = host(); await app.event("session_start");
  const made = await app.call(phases(["Many", items], ["After", ["Wide after"]]));
  expect(made.isError, made.content?.[0]?.text).toBeUndefined();
  expect(await blockers("Wide after")).toHaveLength(60);
  expect(await ready()).not.toContain("Wide after");
}, 120_000);

test("kata next after init never answers a later phase's task while an earlier plain task is open", async () => {
  const app = host(); await app.event("session_start");
  await app.call(phases(["A", ["Next a"]], ["B", ["Next b1", "Next b2"]]));
  const next = async () => (await kata(["next", "--unowned", "--no-label", "omp-session", "--json"])).issue?.title;
  // The store holds other tests' tasks too: whichever Kata picks, it is never the blocked ones.
  expect(["Next b1", "Next b2"]).not.toContain(await next());
});

test("while the plan is local, a task done locally is not an open blocker once the plan replays into Kata", async () => {
  let outage = true;
  const app = host({ before: (a: string[]) => outage && (a[0] === "create" || a[0] === "show") ? down() : undefined }); await app.event("session_start");
  await app.call(phases(["A", ["Local a1", "Local a2"]], ["B", ["Local b"]]));
  expect((await app.call({ op: "done", task: "Local a1" })).isError).toBeUndefined();
  outage = false;
  expect((await app.call({ op: "append", phase: "B", items: ["Local b2"] })).isError).toBeUndefined();
  expect(await blockers("Local b")).toEqual(await refs("Local a2"));
});

test("a create that failed mid-init is retried by the next change with its blockers read from the tasks Kata already holds", async () => {
  let outage = true;
  const app = host({ before: (a: string[]) => outage && a[0] === "create" && a.includes("Midway b") ? down() : undefined }); await app.event("session_start");
  await app.call(phases(["A", ["Midway a"]], ["B", ["Midway b"]]));
  expect((await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title === "Midway b")).toEqual([]);
  outage = false;
  expect((await app.call({ op: "append", phase: "B", items: ["Midway c"] })).isError).toBeUndefined();
  expect(await blockers("Midway b")).toEqual(await refs("Midway a"));
  expect(await blockers("Midway c")).toEqual(await refs("Midway a"));
});
