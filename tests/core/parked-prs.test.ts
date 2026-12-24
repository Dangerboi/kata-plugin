import { expect, test } from "bun:test";
import { NO_JOB } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import type { Task } from "../../core/model";
import { sweepParked, type ParkedSweepDeps } from "../../core/parked-prs";
import { delegateKeys } from "../../core/model";
import { attachmentIdOf, docbankLink, EVIDENCE, finishes, MESSAGE } from "../support/kata-fixture";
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
  const other = "https://git.example.com/o/r/pull/6";
  const s = sweep([task("a", PR(1)), task("b", PR(2)), task("c", PR(3)), task("d", PR(4)), task("e", PR(5)), task("f", other)], { [PR(1)]: "MERGED", [PR(2)]: "OPEN", [PR(3)]: "CLOSED", [PR(4)]: new Error("spawn gh ENOENT"), [PR(5)]: { code: 1 }, [other]: "MERGED" });
  await s.run();
  expect(s.closed).toEqual([`a@${PR(1)}`, `f@${other}`]);
  expect(s.asked).toEqual([PR(1), PR(2), PR(3), PR(4), PR(5), other]);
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

const { lead, resume, show, run, cwd, closesOf, fault, childRef, heldByAnotherDelegate, LEAD, ticketRef, agentsview, kata } = delegatesFixture();
const IDLE_MS = 5000;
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
  const blocked = await a.core.todo.apply(a.ctx, "block", { task: title, reason: "review", evidence: [`pr:${PR(9)}`] });
  expect(blocked.failed, blocked.text).toBeFalsy();
  return { a, parent, ref: await childRef(parent, title) };
};
const DELEGATE = delegateKeys("omp");
const prEvidence = expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR(9) })]);

test("block with pr: writes the PR and a review wait on the task, a malformed pr: is refused whole, and a block without one is the stuck block it was", async () => {
  const a = lead();
  const parent = await a.plan(["Park it", "Plain wait", "Refused"]);
  const block = (task: string, params: Record<string, unknown>) => a.core.todo.apply(a.ctx, "block", { task, reason: "review", ...params });
  expect((await block("Park it", { evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  expect((await block("Plain wait", { reason: "waiting" })).failed).toBeFalsy();
  for (const bad of [["pr:not-a-url"], [`pr:${PR(9)}`, `pr:${PR(90)}`]]) expect((await block("Refused", { evidence: bad })).failed).toBeTruthy();
  const meta = async (title: string) => (await show(await childRef(parent, title))).issue.metadata;
  expect(await meta("Park it")).toMatchObject({ "work.pr_url": PR(9), "work.attention": "needs-human", "work.attention_msg": `Waiting on review of ${PR(9)}: review`, "todo.status": "blocked" });
  expect(await meta("Plain wait")).toMatchObject({ "work.attention": "stuck", "todo.status": "blocked" });
  expect((await meta("Plain wait"))["work.pr_url"]).toBeUndefined();
  expect((await meta("Refused"))["todo.status"]).not.toBe("blocked");
});

test("an unblocked PR task keeps its PR, and a later plain block is the stuck block it was", async () => {
  const a = lead();
  const parent = await a.plan(["Park it"]);
  const meta = async () => (await show(await childRef(parent, "Park it"))).issue.metadata;
  await a.core.todo.apply(a.ctx, "block", { task: "Park it", reason: "review", evidence: [`pr:${PR(9)}`] });
  await a.core.todo.apply(a.ctx, "unblock", { task: "Park it" });
  expect(await meta()).toMatchObject({ "work.attention": "ok", "work.pr_url": PR(9) });
  await a.core.todo.apply(a.ctx, "block", { task: "Park it", reason: "waiting on a person" });
  expect(await meta()).toMatchObject({ "work.attention": "stuck", "work.attention_msg": "waiting on a person" });
  const { asked } = gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(asked).toEqual([]);
  expect((await show(await childRef(parent, "Park it"))).issue.status).toBe("open");
});

test("a model's own done on a parked task goes the normal path, keeps work.pr_url and ends the wait", async () => {
  const a = lead();
  const parent = await a.plan(["Merged by me"]);
  await a.core.todo.apply(a.ctx, "block", { task: "Merged by me", reason: "review", evidence: [`pr:${PR(9)}`] });
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Merged by me", message: "Merged the change by hand and ran its fixture.", evidence: [`pr:${PR(9)}`] });
  expect(done.failed, done.text).toBeFalsy();
  const ref = await childRef(parent, "Merged by me");
  expect((await show(ref)).issue.status).toBe("closed");
  expect((await show(ref)).issue.metadata).toMatchObject({ "work.pr_url": PR(9), "work.attention": "ok" });
});

test("the sweep closes a ticket item's ticket without labelling the lead with it; a ticket item that is not the last one only marks done and the notice says the ticket is open", async () => {
  const a = lead();
  const whole = await ticketRef("Sweep whole ticket"), shared = await ticketRef("Sweep shared ticket");
  const items = [`${whole}: ship the whole`, `${shared}: ship part one`, `${shared}: ship part two`];
  expect((await a.core.todo.apply(a.ctx, "init", { items })).failed).toBeFalsy();
  for (const item of items.slice(0, 2)) expect((await a.core.todo.apply(a.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(whole)).issue.status).toBe("closed");
  expect((await show(shared)).issue.status).toBe("open");
  const lines = ((await b.core.todo.apply(b.ctx, "append", { items: ["Something after"] })).text as string).split("\n").filter(l => l.startsWith("Kata: PR "));
  expect(lines.some(l => l.includes(`${whole} ("${whole}: ship the whole")`) && l.includes("closed"))).toBe(true);
  expect(lines.some(l => l.includes(`${shared} ("${shared}: ship part one")`) && l.includes("still open"))).toBe(true);
  await b.core.tools.idle(IDLE_MS);
  expect(agentsview.labels.filter(l => l.includes(whole) || l.includes(shared))).toEqual([]);
});

test("a resumed session closes the parked task once gh says the PR merged, citing it, and tells the lead; /tree asks gh nothing", async () => {
  const { a, ref } = await parked();
  const { asked, states } = gh();
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(asked).toHaveLength(1);
  expect((await show(ref)).issue.status).toBe("open");
  states[PR(9)] = "MERGED";
  await b.core.session.tree(b.ctx);
  expect(asked).toHaveLength(1);
  expect((await show(ref)).issue.status).toBe("open");
  const again = await resume(a);
  await again.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
  const close = (await closesOf(ref))[0];
  expect(close.payload.evidence).toEqual(prEvidence);
  expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("completed");
  expect((await again.core.todo.apply(again.ctx, "append", { items: ["Next"] })).text).toContain(`PR ${PR(9)} is merged`);
});

test("the sweep that closes the automatic parent's last parked task lets the audit close the parent with the PR as evidence", async () => {
  const { a, parent } = await parked("Only task");
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(parent)).issue.status).toBe("closed");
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
  const forked = await resume(a, { fork: true });
  await forked.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
  expect(asked).toEqual([PR(9)]);
});

test("a parked task a delegate holds is not asked about; once the delegate lets go, the next start closes it", async () => {
  const { a, ref } = await parked("Held by a delegate");
  await heldByAnotherDelegate(ref, "held");
  const { asked } = gh({ [PR(9)]: "MERGED" });
  const held = await resume(a);
  await held.core.tools.idle(IDLE_MS);
  expect(asked).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
  for (const key of [DELEGATE.subagent, DELEGATE.status]) await run(["meta", "unset", ref, key], cwd);
  await run(["meta", "set", ref, "teammate", LEAD], cwd);
  const freed = await resume(a);
  await freed.core.tools.idle(IDLE_MS);
  expect(asked).toEqual([PR(9)]);
  expect((await show(ref)).issue.status).toBe("closed");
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
  // The deferred close lands once the limit lifts: the refused attempt did not move the revision it waits on.
  fault.throttled = undefined;
  fault.skew = 10 * 60_000;
  await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
});

test("the sweep's gh call runs outside the job queue: a view is answered while gh is still thinking", async () => {
  const { a, ref } = await parked("Slow gh");
  const gate = Promise.withResolvers<void>(), asking = Promise.withResolvers<void>();
  fault.refuse = async args => {
    if (args[0] !== "pr") return undefined;
    asking.resolve();
    await gate.promise;
    return { code: 0, stdout: '{"state":"MERGED"}', stderr: "" };
  };
  const b = await resume(a);
  await asking.promise;
  expect(await finishes(b.view())).toBe(true);
  expect((await show(ref)).issue.status).toBe("open");
  gate.resolve();
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
});

const confirmationRefused = { code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "conflict", code: "confirmation_required", message: "verify.required=true requires confirmed evidence", exit_code: 5 } })}\n` };
// A `gh` that says merged and a Kata that refuses every close for lack of confirmation; `calls` counts what each was asked.
const mergedButUnconfirmed = () => {
  const calls = { gh: 0, close: 0, refusing: true };
  fault.refuse = args => {
    if (args[0] === "pr") { calls.gh++; return { code: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "" }; }
    if (args[0] === "close" && calls.refusing) { calls.close++; return confirmationRefused; }
    return undefined;
  };
  return calls;
};

const attentionOf = async (ref: string) => { const m = (await show(ref)).issue.metadata; return { attention: m["work.attention"], message: m["work.attention_msg"] }; };

test("a sweep close Kata refuses for lack of confirmation tells the lead once, how to close it, and is not retried until the task changes; the refused close leaves the park's attention", async () => {
  const { a, ref } = await parked("Needs a confirmed claim");
  const parkedAttention = await attentionOf(ref);
  expect(parkedAttention.attention).toBe("needs-human");
  const calls = mergedButUnconfirmed();
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  expect(await attentionOf(ref)).toEqual(parkedAttention);
  const told = (await b.core.todo.apply(b.ctx, "append", { items: ["After the sweep"] })).text as string;
  expect(told).toContain(`PR ${PR(9)} is merged. Kata will not close ${ref} without confirmation`);
  expect(told).toContain(`keeping pr:${PR(9)} and adding confirmed:c:<claim>`);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  const c = await resume(b);
  await c.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  expect((await c.core.todo.apply(c.ctx, "append", { items: ["After the second sweep"] })).text as string).not.toContain("is merged. Kata will not close");
  // The plugin's own writes (the session mark a graceful end moves) do not re-arm it.
  await run(["meta", "set", ref, "todo.session", JSON.stringify("another"), "--json-value"], cwd);
  await run(["meta", "unset", ref, "todo.session"], cwd);
  const same = await resume(c);
  await same.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  // A change to the task re-arms it: here its PR.
  calls.refusing = false;
  await run(["meta", "set", ref, "work.pr_url", PR(10)], cwd);
  await run(["meta", "set", ref, "work.attention_msg", `Waiting on review of ${PR(10)}: review`], cwd);
  const d = await resume(same);
  await d.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 2, close: 1 });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a line queued but not yet shown keeps the next start from retrying; a fork keeps the told keys it restores", async () => {
  const { a, ref } = await parked("Queued then restarted");
  const calls = mergedButUnconfirmed();
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  const c = await resume(b);
  await c.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  expect(((await c.core.todo.apply(c.ctx, "append", { items: ["Shown once"] })).text as string).split("Kata will not close").length).toBe(2);
  const fork = await resume(c, { fork: true });
  await fork.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  expect((await show(ref)).issue.status).toBe("open");
});

test("a ticket item whose last-item close is refused for lack of confirmation is told once, is not asked about again, and keeps its attention", async () => {
  const a = lead();
  const ticket = await ticketRef("Unconfirmed ticket");
  const item = `${ticket}: ship it`;
  expect((await a.core.todo.apply(a.ctx, "init", { items: [item] })).failed).toBeFalsy();
  expect((await a.core.todo.apply(a.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  const parkedAttention = await attentionOf(ticket);
  const calls = mergedButUnconfirmed();
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("open");
  expect(await attentionOf(ticket)).toEqual(parkedAttention);
  const told = (await b.core.todo.apply(b.ctx, "append", { items: ["After the sweep"] })).text as string;
  expect(told).toContain(`PR ${PR(9)} is merged. Kata will not close ${ticket} without confirmation`);
  // A ticket item is named by its content (`<ticket>: <text>`): its bare ref is not a name `todo` resolves.
  expect(told).toContain(`done on "${ticket}: ship it"`);
  const c = await resume(b);
  await c.core.tools.idle(IDLE_MS);
  expect(calls.gh).toBe(1);
});

test("a refused sweep close puts the park's attention back only while nobody changed it: another writer's stuck stays", async () => {
  const { a, ref } = await parked("Changed meanwhile");
  fault.refuse = async args => {
    if (args[0] === "pr") return { code: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "" };
    if (args[0] !== "close") return undefined;
    await run(["meta", "set", ref, "work.attention", "stuck"], cwd);
    await run(["meta", "set", ref, "work.attention_msg", "someone else"], cwd);
    return confirmationRefused;
  };
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(await attentionOf(ref)).toEqual({ attention: "stuck", message: "someone else" });
});

test("turning verify.required off brings the sweep back to a task it was refused for", async () => {
  const { a, ref } = await parked("Verify then not");
  await run(["meta", "set", ref, "verify.required", "true"], cwd);
  const calls = mergedButUnconfirmed();
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  const c = await resume(b);
  await c.core.tools.idle(IDLE_MS);
  expect(calls).toMatchObject({ gh: 1, close: 1 });
  calls.refusing = false;
  await run(["meta", "set", ref, "verify.required", "false"], cwd);
  const d = await resume(c);
  await d.core.tools.idle(IDLE_MS);
  expect(calls.gh).toBe(2);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a deferred close keeps the park visible while it waits, and lands with attention ok once the limit lifts", async () => {
  const { a, ref } = await parked("Throttled park");
  const parkedAttention = await attentionOf(ref);
  gh({ [PR(9)]: "MERGED" });
  fault.throttled = args => args[0] === "close";
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  expect(await attentionOf(ref)).toEqual(parkedAttention);
  fault.throttled = undefined;
  fault.skew = 10 * 60_000;
  await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
  expect(await attentionOf(ref)).toEqual({ attention: "ok", message: undefined });
});

test("a deferred close dropped because someone else took the item writes nothing onto their work", async () => {
  const { a, ref } = await parked("Throttled then taken");
  gh({ [PR(9)]: "MERGED" });
  fault.throttled = args => args[0] === "close";
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  await run(["meta", "set", ref, "work.attention", "ok"], cwd);
  await run(["meta", "unset", ref, "work.attention_msg"], cwd);
  fault.throttled = undefined;
  fault.skew = 10 * 60_000;
  const c = await resume(b);
  await c.core.todo.apply(c.ctx, "view", {});
  await c.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  expect(await attentionOf(ref)).toEqual({ attention: "ok", message: undefined });
});

test("a ticket item restarted while its ticket's close waits on children leaves the ticket's attention as the start made it", async () => {
  const a = lead();
  const ticket = await ticketRef("Umbrella with a sub-ticket");
  const sub = await ticketRef("Sub ticket", { parent: ticket });
  const item = `${ticket}: ship it`;
  expect((await a.core.todo.apply(a.ctx, "init", { items: [item, `${sub}: part`] })).failed).toBeFalsy();
  expect((await a.core.todo.apply(a.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  const parkedAttention = await attentionOf(ticket);
  expect((await a.core.todo.apply(a.ctx, "done", { task: item, message: MESSAGE, evidence: EVIDENCE })).failed).toBeFalsy();
  expect((await show(ticket)).issue.status).toBe("open");
  expect(await attentionOf(ticket)).toEqual(parkedAttention);
  expect((await a.core.todo.apply(a.ctx, "start", { task: item })).failed).toBeFalsy();
  const started = await attentionOf(ticket);
  expect(started.attention).toBe("ok");
  await a.core.todo.apply(a.ctx, "view", {});
  await a.core.tools.idle(IDLE_MS);
  expect(await attentionOf(ticket)).toEqual(started);
});

// A ticket item parked on a PR and then done, whose ticket still has an open sub-ticket of the plan: the done is pended, the park shows again, and `b` is the session that owes the close.
const pendedTicket = async () => {
  const b = lead();
  const ticket = await ticketRef("Umbrella owing a close");
  const sub = await ticketRef("Sub ticket owed", { parent: ticket });
  const item = `${ticket}: ship it`;
  expect((await b.core.todo.apply(b.ctx, "init", { items: [item, `${sub}: part`] })).failed).toBeFalsy();
  expect((await b.core.todo.apply(b.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  expect((await b.core.todo.apply(b.ctx, "done", { task: item, message: MESSAGE, evidence: EVIDENCE })).failed).toBeFalsy();
  expect((await show(ticket)).issue.status).toBe("open");
  await run(["close", sub, "--done", "--message", "Finished the sub ticket and checked it end to end.", "--evidence", "test:bun test"], cwd);
  return { b, ticket, parkedAttention: await attentionOf(ticket) };
};

test("a throttled ticket close is not attempted again inside its backoff: the park is not cleared and restored at every drain", async () => {
  const { b, ticket, parkedAttention } = await pendedTicket();
  fault.throttled = args => args[0] === "close";
  await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("open");
  const revision = (await show(ticket)).issue.revision;
  for (let i = 0; i < 3; i++) await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.revision).toBe(revision);
  expect(await attentionOf(ticket)).toEqual(parkedAttention);
});

test("a ticket's later close clears only the park: another writer's stuck stays and the close still lands", async () => {
  const { b, ticket } = await pendedTicket();
  await run(["meta", "set", ticket, "work.attention", "stuck"], cwd);
  await run(["meta", "set", ticket, "work.attention_msg", "someone else"], cwd);
  // The close's tidy resets a closed ticket's attention, so what matters is what the issue held when the close was sent.
  let atClose: unknown;
  fault.refuse = async args => { if (args[0] === "close" && atClose === undefined) atClose = await attentionOf(ticket); return undefined; };
  await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(atClose).toEqual({ attention: "stuck", message: "someone else" });
});

test("a clear that fails after writing the attention puts the park back and makes no close attempt", async () => {
  const { a, ref } = await parked("Half cleared");
  const parkedAttention = await attentionOf(ref);
  const calls = { close: 0 };
  gh({ [PR(9)]: "MERGED" });
  fault.failing = args => { if (args[0] === "close") calls.close++; return args[0] === "meta" && args[1] === "unset" && args.includes("work.attention_msg"); };
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  expect(await attentionOf(ref)).toEqual(parkedAttention);
  expect(calls.close).toBe(0);
});

// What the ticket held at the moment each close was sent: the tidy after a close resets the attention, so only the send shows what a reader could see beside the closed issue.
const watchCloses = (ref: string) => {
  const atClose: { attention: unknown; message: unknown }[] = [];
  fault.refuse = async args => { if (args[0] === "close" && args[1] === ref) atClose.push(await attentionOf(ref)); return undefined; };
  return atClose;
};
// A plain block (no PR) on a ticket item whose done the ticket's open sub-ticket pends.
const stuckPendedTicket = async () => {
  const a = lead();
  const ticket = await ticketRef("Umbrella with a stuck item");
  const sub = await ticketRef("Sub ticket of the stuck item", { parent: ticket });
  const item = `${ticket}: ship it`;
  expect((await a.core.todo.apply(a.ctx, "init", { items: [item, `${sub}: part`] })).failed).toBeFalsy();
  expect((await a.core.todo.apply(a.ctx, "block", { task: item, reason: "waiting on a decision" })).failed).toBeFalsy();
  const stuck = await attentionOf(ticket);
  expect(stuck.attention).toBe("stuck");
  expect((await a.core.todo.apply(a.ctx, "done", { task: item, message: MESSAGE, evidence: EVIDENCE })).failed).toBeFalsy();
  expect((await show(ticket)).issue.status).toBe("open");
  expect(await attentionOf(ticket)).toEqual(stuck);
  await run(["close", sub, "--done", "--message", "Finished the sub ticket and checked it end to end.", "--evidence", "test:bun test"], cwd);
  return { a, ticket, stuck };
};

test("a pended ticket close clears the plugin's own stuck block just before the retry's close, not only a review park", async () => {
  const { a, ticket } = await stuckPendedTicket();
  const atClose = watchCloses(ticket);
  await a.core.todo.apply(a.ctx, "view", {});
  await a.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(atClose).toEqual([{ attention: "ok", message: undefined }]);
});

test("a retry clears a park whose clear was half done (ok, the waiting message still set) and leaves another writer's attention alone", async () => {
  const { b, ticket } = await pendedTicket();
  const parkedAttention = await attentionOf(ticket);
  await run(["meta", "set", ticket, "work.attention", "ok"], cwd);
  const atClose = watchCloses(ticket);
  await b.core.todo.apply(b.ctx, "view", {});
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(parkedAttention.message).toBeDefined();
  expect(atClose).toEqual([{ attention: "ok", message: undefined }]);
});

test("a retry leaves a stuck block another writer put over the plugin's, whatever message it carries", async () => {
  const { a, ticket } = await stuckPendedTicket();
  await run(["meta", "set", ticket, "work.attention_msg", "someone else"], cwd);
  const atClose = watchCloses(ticket);
  await a.core.todo.apply(a.ctx, "view", {});
  await a.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(atClose).toEqual([{ attention: "stuck", message: "someone else" }]);
});

test("a done whose attention clear throws keeps the kept-attachments note in its error", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const a = lead();
  await a.plan(["Linked while blocked"]);
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Linked while blocked", reason: "waiting on a decision" })).failed).toBeFalsy();
  fault.failing = args => args[0] === "meta" && args[1] === "unset" && args.includes("work.attention_msg");
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Linked while blocked", message: MESSAGE, evidence: ["docbank:/reports/r.pdf"] });
  expect(done.failed).toBeTruthy();
  expect(done.text).toContain(`attachment:${attachmentIdOf("/reports/r.pdf")}`);
});

// A resumed session over a merged PR, what it told the lead, and a second one that must say nothing of it again.
const mergedResume = async (a: ReturnType<typeof lead>) => {
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  const told = (await b.core.todo.apply(b.ctx, "append", { items: ["After the sweep"] })).text as string;
  return { b, lines: told.split("\n").filter(line => line.startsWith(`Kata: PR ${PR(9)}`)) };
};
const heldOnce = async (a: ReturnType<typeof lead>, ref: string) => {
  const before = (await show(ref)).issue.metadata;
  const first = await mergedResume(a);
  expect(first.lines).toHaveLength(1);
  const again = await resume(first.b);
  await again.core.tools.idle(IDLE_MS);
  expect((await again.core.todo.apply(again.ctx, "append", { items: ["After another"] })).text as string).not.toContain(`Kata: PR ${PR(9)}`);
  expect((await show(ref)).issue.status).toBe("open");
  expect((await show(ref)).issue.metadata).toEqual(before);
  return first.lines[0]!;
};

test("a merged PR does not close a task with an open blocker or an open child: the lead is told which, once, and it closes after they do", async () => {
  const { a, ref } = await parked("Blocked and parented");
  const blocker = await ticketRef("Approval still open");
  const child = await ticketRef("Follow-up still open", { parent: ref });
  await run(["edit", ref, "--blocked-by", blocker], cwd);
  const line = await heldOnce(a, ref);
  expect(line).toContain(blocker.split("#")[1]!);
  expect(line).toContain(child.split("#")[1]!);
  expect(line).toContain("checks it again");
  for (const done of [blocker, child]) await run(["close", done, "--done", "--message", "Finished this one and checked it end to end.", "--evidence", "test:bun test"], cwd);
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a person's note written over the review wait keeps the task open and the note as written", async () => {
  const { a, ref } = await parked("Another condition");
  await run(["meta", "set", ref, "work.attention_msg", "Ship only after the security sign-off."], cwd);
  const line = await heldOnce(a, ref);
  expect(line).toContain("security sign-off");
  expect(line).toContain("does not close it");
});

test("a ticket item does not close on a PR that Kata no longer names for its ticket", async () => {
  const a = lead();
  const ticket = await ticketRef("Review replaced");
  const item = `${ticket}: ship it`;
  expect((await a.core.todo.apply(a.ctx, "init", { items: [item] })).failed).toBeFalsy();
  expect((await a.core.todo.apply(a.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(9)}`] })).failed).toBeFalsy();
  await run(["meta", "set", ticket, "work.pr_url", PR(10)], cwd);
  await run(["meta", "set", ticket, "work.attention_msg", `Waiting on review of ${PR(10)}`], cwd);
  expect(await heldOnce(a, ticket)).toContain(PR(10));
});

test("a block without a pr: ends the earlier PR wait, so that PR's merge closes nothing even once attention asks for a person again", async () => {
  const { a, ref } = await parked("Review replaced by a decision");
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Review replaced by a decision", reason: "which database?" })).failed).toBeFalsy();
  expect((await show(ref)).issue.metadata["work.pr_url"]).toBeUndefined();
  await run(["meta", "set", ref, "work.attention", "needs-human"], cwd);
  const { asked } = gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect(asked).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
});

test("a read that fails before the automatic close closes nothing, and the next start closes it", async () => {
  const { a, ref } = await parked("Unreadable at first");
  const short = ref.split("#")[1]!;
  let asked = false, failing = true;
  fault.refuse = args => {
    if (args[0] === "pr") { asked = true; return { code: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "" }; }
    return failing && asked && args[0] === "show" && args[1]?.endsWith(short) ? { code: 1, stdout: "", stderr: "read failed" } : undefined;
  };
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  failing = false;
  const c = await resume(b);
  await c.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a deferred close of a merged PR checks again: a blocker reopened meanwhile, which moves no revision, keeps the task open", async () => {
  const { a, ref } = await parked("Throttled then blocked");
  const blocker = await ticketRef("Approval reopened later");
  await run(["edit", ref, "--blocked-by", blocker], cwd);
  await run(["close", blocker, "--done", "--message", "Approved the change and checked it end to end.", "--evidence", "test:bun test"], cwd);
  gh({ [PR(9)]: "MERGED" });
  fault.throttled = args => args[0] === "close";
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  await run(["reopen", blocker], cwd);
  fault.throttled = undefined;
  fault.skew = 10 * 60_000;
  // The view that drains the retry may be the result that carries its line.
  const viewed = (await b.core.todo.apply(b.ctx, "view", {})).text as string;
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ref)).issue.status).toBe("open");
  const later = (await b.core.todo.apply(b.ctx, "append", { items: ["Told by now"] })).text as string;
  expect([viewed, later].join("\n").split("\n").filter(line => line.startsWith(`Kata: PR ${PR(9)}`) && line.includes(blocker.split("#")[1]!))).toHaveLength(1);
});

test("replacing the plan leaves a task waiting on its PR open and tells the lead which", async () => {
  const { a, ref } = await parked("Waits through a new plan");
  const before = (await show(ref)).issue.metadata;
  const replaced = await a.core.todo.apply(a.ctx, "init", { items: ["The new plan"], replace: true });
  expect(replaced.failed, replaced.text).toBeFalsy();
  expect((await show(ref)).issue.status).toBe("open");
  expect((await show(ref)).issue.metadata).toEqual({ ...before, "todo.left_out": "true" });
  expect(replaced.text).toContain(`${ref} ("Waits through a new plan")`);
});

test("a phase-wide done that covers a task waiting on a PR changes nothing and names it; naming the task closes it", async () => {
  const a = lead();
  const parent = await a.plan(["Plain work", "Under review"]);
  await a.core.todo.apply(a.ctx, "block", { task: "Under review", reason: "review", evidence: [`pr:${PR(9)}`] });
  const all = await a.core.todo.apply(a.ctx, "done", { phase: "Tasks", message: MESSAGE, evidence: EVIDENCE });
  expect(all.failed).toBeTruthy();
  expect(all.text).toContain(`"Under review" (${PR(9)})`);
  for (const title of ["Plain work", "Under review"]) expect((await show(await childRef(parent, title))).issue.status).toBe("open");
  const named = await a.core.todo.apply(a.ctx, "done", { task: "Under review", message: MESSAGE, evidence: EVIDENCE });
  expect(named.failed, named.text).toBeFalsy();
  expect((await show(await childRef(parent, "Under review"))).issue.status).toBe("closed");
});

test("a task reopened after the sweep closed it, or after a kata close of a merge wait, is open work again", async () => {
  const { a, parent, ref } = await parked("Reopened after the sweep");
  const { b } = await mergedResume(a);
  expect((await show(ref)).issue.status).toBe("closed");
  await run(["reopen", ref], cwd);
  await b.core.todo.apply(b.ctx, "append", { items: ["Reopened after a shell close"] });
  const merge = await childRef(parent, "Reopened after a shell close");
  for (const [key, value] of [["work.pr_url", PR(9)], ["work.attention", "needs-human"], ["work.attention_msg", `Waiting on merge of ${PR(9)}`], ["todo.status", "completed"]]) await run(["meta", "set", merge, key, value], cwd);
  expect((await b.view()).text).toContain(`waiting on merge of ${PR(9)}`);
  await run(["close", merge, "--done", "--message", "Merged the pull request and checked it end to end.", "--evidence", `pr:${PR(9)}`], cwd);
  await b.view();
  await run(["reopen", merge], cwd);
  const shown = (await b.view()).text as string;
  expect(shown).not.toContain("waiting on merge");
  for (const title of ["Reopened after the sweep", "Reopened after a shell close"]) expect(shown).toMatch(new RegExp(`\\[[ /]\\] [^\\n]*${title}`));
});

// A ticket worked as two items, each in turn: `steps` runs before the resume that finds `PR(9)` merged.
const twoItems = async (name: string, steps: (call: (op: "start" | "done" | "block", params: Record<string, unknown>) => Promise<void>, one: string, two: string, ticket: string) => Promise<void>) => {
  const a = lead();
  const ticket = await ticketRef(name);
  const one = `${ticket}: part one`, two = `${ticket}: part two`;
  expect((await a.core.todo.apply(a.ctx, "init", { items: [one, two] })).failed).toBeFalsy();
  await steps(async (op, params) => { const result = await a.core.todo.apply(a.ctx, op, params); expect(result.failed, result.text).toBeFalsy(); }, one, two, ticket);
  return { a, ticket, one, two };
};

test("finishing or plainly blocking another item of the ticket withdraws nothing: the parked item is done on its PR's merge", async () => {
  const finished = await twoItems("Sibling finished", async (call, one, two) => {
    await call("block", { task: one, reason: "review", evidence: [`pr:${PR(9)}`] });
    await call("start", { task: two });
    await call("done", { task: two, message: MESSAGE, evidence: EVIDENCE });
  });
  const blocked = await twoItems("Sibling blocked", async (call, one, two) => {
    await call("block", { task: one, reason: "review", evidence: [`pr:${PR(9)}`] });
    await call("block", { task: two, reason: "waiting on a person" });
  });
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(finished.a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(finished.ticket)).issue.status).toBe("closed");
  const c = await resume(blocked.a);
  await c.core.tools.idle(IDLE_MS);
  expect((await show(blocked.ticket)).issue.status).toBe("open");
  expect((await c.core.todo.apply(c.ctx, "view", {})).text).toContain(`[x] ${blocked.one}`);
});

test("two items of a ticket waiting on different PRs are each done on their own merge", async () => {
  const { a, one, ticket } = await twoItems("Two reviews", async (call, first, second) => {
    await call("block", { task: first, reason: "review", evidence: [`pr:${PR(9)}`] });
    await call("block", { task: second, reason: "review", evidence: [`pr:${PR(10)}`] });
  });
  gh({ [PR(9)]: "MERGED" });
  const b = await resume(a);
  await b.core.tools.idle(IDLE_MS);
  expect((await show(ticket)).issue.status).toBe("open");
  expect((await b.core.todo.apply(b.ctx, "view", {})).text).toContain(`[x] ${one}`);
});

test("words added to the plugin's own review wait are a person's condition: the task stays open", async () => {
  const { a, ref } = await parked("Condition appended");
  await run(["meta", "set", ref, "work.attention_msg", `Waiting on review of ${PR(9)}: review, and only after the security sign-off`], cwd);
  expect(await heldOnce(a, ref)).toContain("security sign-off");
});

test("a task a person reopened and flagged with their own words is open work, not waiting on a merge", async () => {
  const a = lead();
  const parent = await a.plan(["Still broken"]);
  const ref = await childRef(parent, "Still broken");
  for (const [key, value] of [["work.pr_url", PR(9)], ["work.attention", "needs-human"], ["work.attention_msg", "still broken"], ["todo.status", "completed"]]) await run(["meta", "set", ref, key, value], cwd);
  const shown = (await a.view()).text as string;
  expect(shown).not.toContain("waiting on merge");
  expect(shown).toMatch(/\[[ /]\] Still broken/);
});

test("a phase-wide drop or rm passes over a task waiting on a PR and names it; naming it drops it", async () => {
  for (const op of ["drop", "rm"] as const) {
    const a = lead();
    const parent = await a.plan([`Plain ${op}`, `Reviewed ${op}`]);
    await a.core.todo.apply(a.ctx, "block", { task: `Reviewed ${op}`, reason: "review", evidence: [`pr:${PR(9)}`] });
    const ref = await childRef(parent, `Reviewed ${op}`);
    const all = await a.core.todo.apply(a.ctx, op, { phase: "Tasks" });
    expect(all.failed, all.text).toBeFalsy();
    expect(all.text).toContain(`${ref} ("Reviewed ${op}")`);
    expect((await show(ref)).issue.status).toBe("open");
    expect((await show(await childRef(parent, `Plain ${op}`))).issue.status).toBe("closed");
    expect((await a.core.todo.apply(a.ctx, op, { task: `Reviewed ${op}` })).failed).toBeFalsy();
    expect((await show(ref)).issue.status).toBe("closed");
  }
});

test("a new plan under another parent names the waiting task it leaves; a waiting ticket item is the agent's to close", async () => {
  const a = lead();
  await a.plan(["Waits under the old parent"]);
  await a.core.todo.apply(a.ctx, "block", { task: "Waits under the old parent", reason: "review", evidence: [`pr:${PR(9)}`] });
  const item = `${await ticketRef("Waiting ticket left out")}: ship it`;
  await a.core.todo.apply(a.ctx, "append", { items: [item] });
  await a.core.todo.apply(a.ctx, "block", { task: item, reason: "review", evidence: [`pr:${PR(10)}`] });
  const moved = await a.core.todo.apply(a.ctx, "init", { items: ["Elsewhere now"], ref: await ticketRef("Another parent"), replace: true });
  expect(moved.failed, moved.text).toBeFalsy();
  expect(moved.text).toContain(`("Waits under the old parent")`);
  expect(moved.text).toContain(`no longer watches ${item.split(":")[0]}`);
});
