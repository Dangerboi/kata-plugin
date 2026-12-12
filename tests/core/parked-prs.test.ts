import { expect, test } from "bun:test";
import { NO_JOB } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import type { Task } from "../../core/model";
import { sweepParked, type ParkedSweepDeps } from "../../core/parked-prs";
import { eventually, finishes } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// A task parked on its PR (`block` with `pr:<url>` evidence) closes done, citing the PR, when `gh` says it merged: at a session's start, never at /tree.
// The sweep's rules are tested over fakes; the real Kata path (what a block writes, what a close carries) over a lead.

const task = (ref: string, pr: string, extra: Partial<Task> = {}): Task => ({ ref, content: `Task ${ref}`, phase: "P", status: "blocked", pr, ...extra });
const PR = (n: number | string) => `https://github.com/o/r/pull/${n}`;

function sweep(tasks: Task[], states: Record<string, string | Error | { code: number }> = {}, over: Partial<{ plan: { local: boolean; down: boolean; id: string }; sweepable: (t: Task) => boolean; now: () => number }> = {}) {
  const asked: string[] = [], closed: string[] = [], debugged: unknown[] = [];
  let reloads = 0;
  const deps: ParkedSweepDeps = {
    run: async (_file, args) => {
      asked.push(args[2]);
      const state = states[args[2]] ?? "OPEN";
      if (state instanceof Error) throw state;
      if (typeof state === "object") return { code: state.code, stdout: "", stderr: "not logged in", killed: false };
      return { code: 0, stdout: JSON.stringify({ state }), stderr: "", killed: false };
    },
    now: over.now ?? (() => 0),
    debug: error => debugged.push(error),
    plan: () => ({ id: over.plan?.id ?? "s", local: over.plan?.local ?? false, down: over.plan?.down ?? false, workspace: "/w", tasks }),
    sweepable: over.sweepable ?? (t => t.status === "blocked" && !!t.pr),
    serial: fn => fn(NO_JOB),
    reload: async () => { reloads++; },
    close: async (_job, t, url) => { closed.push(`${t.ref}@${url}`); },
    drain: async () => {},
  };
  return { run: () => sweepParked(deps, "s"), asked, closed, debugged, reloads: () => reloads };
}

test("a merged PR closes its parked task once; an open, closed, unreadable or missing-gh answer leaves the task parked and the sweep quiet", async () => {
  const s = sweep([task("a", PR(1)), task("b", PR(2)), task("c", PR(3)), task("d", PR(4)), task("e", PR(5))], { [PR(1)]: "MERGED", [PR(2)]: "OPEN", [PR(3)]: "CLOSED", [PR(4)]: new Error("spawn gh ENOENT"), [PR(5)]: { code: 1 } });
  await s.run();
  expect(s.closed).toEqual([`a@${PR(1)}`]);
  expect(s.asked).toEqual([PR(1), PR(2), PR(3), PR(4), PR(5)]);
  expect(s.reloads()).toBe(1);
});

test("a PR several tasks wait on is asked once and closes each of them", async () => {
  const s = sweep([task("a", PR(1)), task("b", PR(1)), task("c", PR(2))], { [PR(1)]: "MERGED" });
  await s.run();
  expect(s.asked).toEqual([PR(1), PR(2)]);
  expect(s.closed).toEqual([`a@${PR(1)}`, `b@${PR(1)}`]);
});

test("no more than the limit of PRs are asked, in the plan's order", async () => {
  const tasks = Array.from({ length: LIMITS.parkedPrMax + 3 }, (_, i) => task(`t${i}`, PR(i)));
  const s = sweep(tasks);
  await s.run();
  expect(s.asked).toEqual(tasks.slice(0, LIMITS.parkedPrMax).map(t => t.pr!));
});

test("a task a delegate or another session holds is not asked about, and a task that is not parked is not either", async () => {
  const s = sweep([task("held", PR(1), { holder: "another" }), task("open", PR(2), { status: "pending" }), task("mine", PR(3))], { [PR(1)]: "MERGED", [PR(2)]: "MERGED", [PR(3)]: "MERGED" },
    { sweepable: t => t.status === "blocked" && !!t.pr && !t.holder });
  await s.run();
  expect(s.asked).toEqual([PR(3)]);
  expect(s.closed).toEqual([`mine@${PR(3)}`]);
});

test("a local plan, a plan Kata cannot serve and a session that moved on ask no one and close nothing", async () => {
  for (const plan of [{ local: true, down: false, id: "s" }, { local: false, down: true, id: "s" }, { local: false, down: false, id: "another session" }]) {
    const s = sweep([task("a", PR(1))], { [PR(1)]: "MERGED" }, { plan });
    await s.run();
    expect(s.asked, JSON.stringify(plan)).toEqual([]);
    expect(s.closed).toEqual([]);
  }
});

test("the sweep stops asking once its time is spent", async () => {
  const times = [0, LIMITS.parkedPrSweepMs + 1];
  const s = sweep([task("a", PR(1)), task("b", PR(2))], { [PR(1)]: "MERGED", [PR(2)]: "MERGED" }, { now: () => times.shift() ?? LIMITS.parkedPrSweepMs + 1 });
  await s.run();
  expect(s.asked).toEqual([]);
});

const { lead, resume, show, run, cwd, closesOf, fault, childRef } = delegatesFixture();
// A `gh` that answers per URL (open by default); `asked` lists the URLs it was asked about.
const gh = (states: Record<string, string> = {}) => {
  const asked: string[] = [];
  fault.refuse = args => {
    if (args[0] !== "pr") return undefined;
    asked.push(args[2]);
    return { code: 0, stdout: JSON.stringify({ state: states[args[2]] ?? "OPEN" }), stderr: "" };
  };
  return { asked, states };
};
const parked = async (title = "Waiting on review") => {
  const a = lead();
  const parent = await a.plan([title]);
  const blocked = await a.core.todo.apply(a.ctx, "block", { task: title, reason: "review", evidence: [`pr:${PR(9)}`] }, NO_JOB);
  expect(blocked.failed, blocked.text).toBeFalsy();
  return { a, parent, ref: await childRef(parent, title) };
};
const prEvidence = expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR(9) })]);

test("block with pr: writes the PR and a review wait on the task, a malformed pr: is refused whole, and a block without one is the stuck block it was", async () => {
  const a = lead();
  const parent = await a.plan(["Park it", "Plain wait", "Refused"]);
  const block = (task: string, params: Record<string, unknown>) => a.core.todo.apply(a.ctx, "block", { task, reason: "review", ...params }, NO_JOB);
  expect((await block("Park it", { evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  expect((await block("Plain wait", { reason: "waiting" })).failed).toBeFalsy();
  for (const bad of [["pr:not-a-url"], [`pr:${PR(9)}`, `pr:${PR(90)}`]]) expect((await block("Refused", { evidence: bad })).failed).toBeTruthy();
  const meta = async (title: string) => (await show(await childRef(parent, title))).issue.metadata;
  expect(await meta("Park it")).toMatchObject({ "work.pr_url": PR(9), "work.attention": "needs-human", "work.attention_msg": `Waiting on review of ${PR(9)}: review`, "todo.status": "blocked" });
  expect(await meta("Plain wait")).toMatchObject({ "work.attention": "stuck", "todo.status": "blocked" });
  expect((await meta("Plain wait"))["work.pr_url"]).toBeUndefined();
  expect((await meta("Refused"))["todo.status"]).not.toBe("blocked");
});

test("a resumed session closes the parked task once gh says the PR merged, citing it, and tells the lead; /tree asks gh nothing", async () => {
  const { a, ref } = await parked();
  const { asked, states } = gh();
  const b = await resume(a);
  await eventually(async () => asked.length, 1);
  expect((await show(ref)).issue.status).toBe("open");
  states[PR(9)] = "MERGED";
  await b.core.session.tree(b.ctx);
  expect(asked).toHaveLength(1);
  expect((await show(ref)).issue.status).toBe("open");
  const again = await resume(a);
  await eventually(async () => (await show(ref)).issue.status, "closed");
  const close = (await closesOf(ref))[0];
  expect(close.payload.evidence).toEqual(prEvidence);
  expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("completed");
  expect((await again.core.todo.apply(again.ctx, "append", { items: ["Next"] }, NO_JOB)).text).toContain(`PR ${PR(9)} is merged`);
});

test("the sweep that closes the automatic parent's last parked task lets the audit close the parent with the PR as evidence", async () => {
  const { a, parent } = await parked("Only task");
  gh({ [PR(9)]: "MERGED" });
  await resume(a);
  await eventually(async () => (await show(parent)).issue.status, "closed");
  expect((await closesOf(parent.split("#")[1]))[0].payload.evidence).toEqual(prEvidence);
});

test("a task another session holds is not asked about; once released, a fork of the session closes it; a plan Kata cannot serve asks no one", async () => {
  const { a, ref } = await parked("Held after a crash");
  await run(["meta", "set", ref, "todo.session", JSON.stringify("crashed-session"), "--json-value"], cwd);
  const { asked } = gh({ [PR(9)]: "MERGED" });
  await resume(a);
  expect(asked).toEqual([]);
  await run(["meta", "unset", ref, "todo.session"], cwd);
  fault.unreachable = args => args[0] !== "pr";
  await resume(a);
  expect(asked).toEqual([]);
  fault.unreachable = undefined;
  await resume(a, { fork: true });
  await eventually(async () => (await show(ref)).issue.status, "closed");
  expect(asked).toEqual([PR(9)]);
});

test("a close the sweep makes that hits Kata's close limit is deferred like a done, and the lead is told it is delayed", async () => {
  const { a, ref } = await parked("Throttled close");
  fault.throttled = args => args[0] === "close";
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(5000);
  expect((await show(ref)).issue.status).toBe("open");
  const told = (await b.view()).text as string;
  expect(told).toContain(`PR ${PR(9)} is merged`);
  expect(told).toContain("delayed by Kata's close limit");
});

test("the sweep's gh call runs outside the job queue: a view is answered while gh is still thinking", async () => {
  const { a, ref } = await parked("Slow gh");
  const gate = Promise.withResolvers<void>(), asked: string[] = [];
  fault.refuse = async args => {
    if (args[0] !== "pr") return undefined;
    asked.push(args[2]);
    await gate.promise;
    return { code: 0, stdout: '{"state":"MERGED"}', stderr: "" };
  };
  const b = await resume(a);
  await eventually(async () => asked.length, 1);
  expect(await finishes(b.view())).toBe(true);
  expect((await show(ref)).issue.status).toBe("open");
  gate.resolve();
  await eventually(async () => (await show(ref)).issue.status, "closed");
});
