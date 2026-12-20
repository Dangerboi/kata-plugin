import { testKataMeets } from "../support/kata-version";
import { expect, test } from "bun:test";
import type { TodoResult } from "../../core/core-api";
import { LIMITS } from "../../core/limits";
import { sessionParentKeys } from "../../core/model";
import { TAKEOVER_NEEDS_TASK } from "../../core/wording";
import { parentEntry } from "../../core/saved-state";
import { siblingThrottle } from "../support/kata-errors";
import { EVIDENCE, later, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { toolResultOf } from "../../core/pi-host";

// Who holds a plan task when several lead sessions of one actor share a plan parent: a started task is its session's, another session's call on it is refused, and only a takeover moves it.
// A graceful end, a switch and a fork's end release or hand on the tasks; a crash releases nothing.
const { lead, show, kata, run, cwd, env, fault, childRef, closesOf, resume, PROJECT, ticketRef, latestSnapshot } = delegatesFixture();
const SESSION = "todo.session";
const PARENT_SESSION = sessionParentKeys("omp").session;

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const meta = async (ref: string) => (await show(ref)).issue.metadata ?? {};
const closeOutside = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
const heldBy = (result: TodoResult, session: string) => {
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain(`another session (${session})`);
  expect(result.text).toContain("takeover");
};
const takeoverComments = async (ref: string) => ((await show(ref)).comments ?? []).map((c: { body: string }) => c.body).filter((body: string) => body.startsWith("Taken over by session"));

// A lead that started `title`, and a second lead of the same actor on the same plan parent.
async function twoLeads(title: string, ...others: string[]) {
  const a = lead();
  const parent = await a.plan([title, ...others]);
  await ok(a, "start", { task: title });
  const b = lead();
  await ok(b, "init", { ref: parent, items: [title, ...others] });
  return { a, b, parent, ref: await childRef(parent, title) };
}
// The context of another session of the same process, as a host's switch or fork gives it.
const sessionCtx = (a: Lead, id: string, header: { parentSession?: string } = {}, branch: unknown[] = a.entries) =>
  ({ ...a.ctx, sessionManager: { getSessionId: () => id, getBranch: () => branch, getHeader: () => header } });

test("start, done, drop, rm and block of a task another lead started are refused, and change nothing; the holder goes on", async () => {
  const { a, b, ref } = await twoLeads("Held task");
  for (const [op, params] of [["start", {}], ["done", { message: MESSAGE, evidence: EVIDENCE }], ["drop", { message: "not needed" }], ["rm", {}], ["block", { reason: "waiting" }]] as const) heldBy(await call(b, op, { task: "Held task", ...params }), a.id);
  const after = await show(ref);
  expect(after.issue.status).toBe("open");
  expect(after.issue.metadata["todo.status"]).toBe("in_progress");
  expect(after.issue.metadata[SESSION]).toBe(a.id);
  await ok(a, "done", { task: "Held task", message: MESSAGE, evidence: EVIDENCE });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a takeover moves the task to the new session and comments both sessions; the old holder is refused from then on, and the taker closes it", async () => {
  const { a, b, ref } = await twoLeads("Taken task");
  await ok(b, "start", { task: "Taken task", takeover: true });
  const taken = await show(ref);
  expect(taken.issue.metadata[SESSION]).toBe(b.id);
  expect(taken.issue.metadata["todo.status"]).toBe("in_progress");
  expect(await takeoverComments(ref)).toEqual([`Taken over by session ${b.id} from session ${a.id}, which started it.`]);
  heldBy(await call(a, "done", { task: "Taken task", message: MESSAGE, evidence: EVIDENCE }), b.id);
  await ok(b, "done", { task: "Taken task", message: MESSAGE, evidence: EVIDENCE });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("every takeover leaves its own comment, also back and forth between two sessions", async () => {
  const { a, b, ref } = await twoLeads("Passed task");
  for (const [who, session] of [[b, b.id], [a, a.id], [b, b.id]] as const) {
    await ok(who, "start", { task: "Passed task", takeover: true });
    expect((await meta(ref))[SESSION]).toBe(session);
  }
  expect(await takeoverComments(ref)).toHaveLength(3);
});

test("a takeover of a blocked task takes it as it is", async () => {
  const { a, b, ref } = await twoLeads("Blocked task");
  await ok(a, "block", { task: "Blocked task", reason: "waiting on review" });
  await ok(b, "start", { task: "Blocked task", takeover: true });
  const taken = await show(ref);
  expect(taken.issue.metadata[SESSION]).toBe(b.id);
  expect(taken.issue.metadata["todo.status"]).toBe("blocked");
  expect(await takeoverComments(ref)).toHaveLength(1);
});

test("a takeover with no task, or a phase with no task, takes nothing", async () => {
  const { a, b, ref } = await twoLeads("Unnamed takeover");
  for (const params of [{ takeover: true }, { phase: "Tasks", takeover: true }]) {
    const refused = await call(b, "start", params);
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain(TAKEOVER_NEEDS_TASK);
  }
  expect((await meta(ref))[SESSION]).toBe(a.id);
  expect(await takeoverComments(ref)).toEqual([]);
});

test("init that leaves out a task another lead started is refused naming the holder and the takeover, and changes nothing; init never takes tasks over", async () => {
  const { a, b, parent, ref } = await twoLeads("Kept task");
  const refused = await call(b, "init", { replace: true, items: ["A different plan"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("leaves out tasks another session started");
  expect(refused.text).toContain(`Kept task (session ${a.id})`);
  expect(refused.text).toContain("takeover: true");
  expect((await show(parent)).children.map((c: { title: string }) => c.title)).not.toContain("A different plan");
  expect((await show(ref)).issue.status).toBe("open");
  const takeover = await call(a, "init", { ref: parent, takeover: true, items: ["A takeover plan"] });
  expect(takeover.failed).toBeTruthy();
  expect(takeover.text).toContain("init does not take tasks over");
  expect((await show(parent)).children.map((c: { title: string }) => c.title)).not.toContain("A takeover plan");
});

test("a bare done never picks this lead's task while another lead's task is in progress, and the view says who started the other", async () => {
  const { a, b, parent, ref } = await twoLeads("First task", "Second task");
  expect((await ok(b, "view")).text).toContain(`(${ref}) — started by session ${a.id}`);
  const second = await childRef(parent, "Second task");
  await ok(b, "start", { task: "Second task" });
  const refused = await call(b, "done", { message: MESSAGE, evidence: EVIDENCE });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("Several tasks are in progress");
  expect((await show(second)).issue.status).toBe("open");
});

test("a phase drop that includes a task another lead started changes none of the phase's tasks", async () => {
  const a = lead();
  const parent = await a.plan(["Free first", "Held second"]);
  await ok(a, "start", { task: "Held second" });
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Free first", "Held second"] });
  await ok(b, "start", { task: "Free first", takeover: true });
  heldBy(await call(b, "drop", { phase: "Tasks", message: "Dropping the phase for now." }), a.id);
  for (const title of ["Free first", "Held second"]) expect((await show(await childRef(parent, title))).issue.status).toBe("open");
});

test("tasks of one title in two phases are dropped with close messages of their own", async () => {
  const a = lead();
  const result = await ok(a, "init", { list: [{ phase: "Build", items: ["Same title"] }, { phase: "Verify", items: ["Same title"] }] });
  const parent = result.text.match(/[\w-]+#\w+/)![0];
  const children = (await show(parent)).children as { qualified_id: string }[];
  expect(children).toHaveLength(2);
  for (const child of children) await ok(a, "drop", { task: child.qualified_id, message: "covered elsewhere" });
  const messages = (await Promise.all(children.map(c => closesOf(c.qualified_id)))).flat().map(event => event.payload.message);
  expect(messages).toHaveLength(2);
  // Kata's close throttle refuses a close whose message repeats a sibling's, so each drop must carry its own.
  expect(new Set(messages).size).toBe(2);
});

test("a fork works on what its source started, and its source does not get the fork's", async () => {
  const a = lead();
  const parent = await a.plan(["First", "Second"]);
  await ok(a, "start", { task: "First" });
  const fork = await resume(a, { fork: true });
  await ok(fork, "done", { task: "First", message: MESSAGE, evidence: EVIDENCE });
  await ok(fork, "start", { task: "Second" });
  expect((await meta(await childRef(parent, "Second")))[SESSION]).toBe(fork.id);
  heldBy(await call(a, "done", { task: "Second", message: MESSAGE, evidence: EVIDENCE }), fork.id);
});

test("a resumed fork keeps its lineage from the snapshot, with no fork header", async () => {
  const a = lead();
  const parent = await a.plan(["Lineage task"]);
  await ok(a, "start", { task: "Lineage task" });
  const fork = await resume(a, { fork: true });
  const again = lead({ entries: fork.entries, id: fork.id });
  await again.core.session.start(again.ctx);
  await ok(again, "done", { task: "Lineage task", message: MESSAGE, evidence: EVIDENCE });
  expect((await show(await childRef(parent, "Lineage task"))).issue.status).toBe("closed");
});

test("pending tasks and tasks without the marker keep the actor and teammate rule: they are no other session's", async () => {
  const a = lead();
  const parent = await a.plan(["Unmarked", "Pending marked"]);
  const [unmarked, pending] = [await childRef(parent, "Unmarked"), await childRef(parent, "Pending marked")];
  await run(["meta", "unset", unmarked, SESSION], cwd);
  await kata(["meta", "set", pending, SESSION, "someone-else", "--json"]);
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Unmarked", "Pending marked"] });
  await ok(b, "done", { task: "Unmarked", message: MESSAGE, evidence: EVIDENCE });
  await ok(b, "start", { task: "Pending marked" });
  expect((await meta(pending))[SESSION]).toBe(b.id);
});

test("items a lead creates, and the task it starts, carry its session", async () => {
  const a = lead();
  const parent = await a.plan(["First item"]);
  await ok(a, "append", { items: ["A marked item"] });
  const marked = await childRef(parent, "A marked item");
  expect((await meta(marked))[SESSION]).toBe(a.id);
  await ok(a, "start", { task: "A marked item" });
  expect((await meta(marked))[SESSION]).toBe(a.id);
});

test("a lead's graceful end releases its started tasks, so the next session continues them without a takeover; a task whose close Kata deferred stays held", async () => {
  const a = lead();
  const parent = await a.plan(["Released task", "Deferred task"]);
  await ok(a, "start", { task: "Released task" });
  await a.core.session.shutdown(a.ctx);
  const ref = await childRef(parent, "Released task");
  const released = await meta(ref);
  expect(released[SESSION]).toBeUndefined();
  expect(released["todo.status"]).toBe("in_progress");
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Released task", "Deferred task"] });
  await ok(b, "done", { task: "Released task", message: MESSAGE, evidence: EVIDENCE });
  expect((await show(ref)).issue.status).toBe("closed");
  let throttled = true;
  fault.refuse = args => args[0] === "close" && throttled ? siblingThrottle() : undefined;
  await ok(b, "start", { task: "Deferred task" });
  await ok(b, "done", { task: "Deferred task", message: MESSAGE, evidence: EVIDENCE });
  const deferred = await childRef(parent, "Deferred task"), open = await show(deferred);
  expect(open.issue.status).toBe("open");
  await b.core.session.shutdown(b.ctx);
  const kept = (await show(deferred)).issue;
  expect(kept.status).toBe("open");
  expect(kept.metadata[SESSION]).toBe(b.id);
  expect(kept.revision).toBe(open.issue.revision);
  throttled = false;
  const resumed = await resume(b);
  await later(async () => { await call(resumed, "view"); await resumed.core.tools.idle(5000); });
  expect((await show(deferred)).issue.status).toBe("closed");
});

test("starting a task its session released holds it for the session that continues it, against a third", async () => {
  const a = lead();
  const parent = await a.plan(["Continued task"]);
  await ok(a, "start", { task: "Continued task" });
  await a.core.session.shutdown(a.ctx);
  const [b, c] = [lead(), lead()];
  for (const who of [b, c]) await ok(who, "init", { ref: parent, items: ["Continued task"] });
  await ok(b, "start", { task: "Continued task" });
  const ref = await childRef(parent, "Continued task");
  expect((await meta(ref))[SESSION]).toBe(b.id);
  heldBy(await call(c, "done", { task: "Continued task", message: MESSAGE, evidence: EVIDENCE }), b.id);
  expect((await show(ref)).issue.status).toBe("open");
});

test("a switch to another session releases the tasks the previous one started", async () => {
  const a = lead();
  const parent = await a.plan(["Switched task"]);
  await ok(a, "start", { task: "Switched task" });
  const ref = await childRef(parent, "Switched task");
  expect((await meta(ref))[SESSION]).toBe(a.id);
  await a.core.session.start(sessionCtx(a, "other-session"));
  expect((await meta(ref))[SESSION]).toBeUndefined();
});

test("a switch to a fork of the session hands it the tasks the source held, and the fork's end releases them", async () => {
  const a = lead();
  const parent = await a.plan(["Forked task"]);
  await ok(a, "start", { task: "Forked task" });
  const ref = await childRef(parent, "Forked task");
  const fork = sessionCtx(a, `${a.id}-fork`, { parentSession: a.id });
  await a.core.session.start(fork);
  expect((await meta(ref))[SESSION]).toBe(`${a.id}-fork`);
  await a.core.session.shutdown(fork);
  expect((await meta(ref))[SESSION]).toBeUndefined();
});

test("a switch to a fork whose history predates the plan, or to a session whose plan parent no longer resolves, releases the previous session's tasks", async () => {
  for (const [header, branch] of [[{ parentSession: "source" }, []], [{}, [{ type: "custom", customType: parentEntry("omp"), data: { parent: `${PROJECT}#zzzz` } }]]] as const) {
    const a = lead();
    const parent = await a.plan(["Early fork task"]);
    await ok(a, "start", { task: "Early fork task" });
    const ref = await childRef(parent, "Early fork task");
    expect((await meta(ref))[SESSION]).toBe(a.id);
    await a.core.session.start(sessionCtx(a, "early", { ...header, ...("parentSession" in header ? { parentSession: a.id } : {}) }, [...branch]));
    expect((await meta(ref))[SESSION]).toBeUndefined();
  }
});

test("a fork's own end leaves its source's started tasks held", async () => {
  const a = lead();
  const parent = await a.plan(["Source task"]);
  await ok(a, "start", { task: "Source task" });
  const fork = await resume(a, { fork: true });
  await fork.core.session.shutdown(fork.ctx);
  expect((await meta(await childRef(parent, "Source task")))[SESSION]).toBe(a.id);
});

test("restarting a task closed outside the plan takes it, whoever's marker it still carries", async () => {
  const a = lead();
  const parent = await a.plan(["Closed outside"]);
  await ok(a, "start", { task: "Closed outside" });
  const ref = await childRef(parent, "Closed outside");
  await closeOutside(ref);
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Closed outside"] });
  await ok(b, "start", { task: "Closed outside" });
  const after = await show(ref);
  expect(after.issue.status).toBe("open");
  expect(after.issue.metadata[SESSION]).toBe(b.id);
});

test("a ticket item may name another plan's task that session holds; tickets keep the actor and teammate rule", async () => {
  const a = lead();
  const parent = await a.plan(["Held elsewhere"]);
  await ok(a, "start", { task: "Held elsewhere" });
  const held = await childRef(parent, "Held elsewhere");
  const b = lead();
  await b.plan(["Own step"]);
  const item = `${held}: review the change`;
  await ok(b, "append", { items: [item] });
  expect((await ok(b, "view")).text).toContain(item);
  expect((await meta(held))[SESSION]).toBe(a.id);
});

test("a takeover of a crashed session's task takes its automatic parent, which closes with its last task, and the takeover is on the issue", async () => {
  const crashed = lead();
  const parent = await crashed.plan(["Left by the crash"]);
  const next = lead();
  await ok(next, "init", { items: ["Left by the crash"], ref: parent });
  expect((await meta(parent))[PARENT_SESSION]).toBe(crashed.id);
  await ok(next, "start", { task: "Left by the crash", takeover: true });
  const shown = await show(parent);
  expect(shown.issue.metadata[PARENT_SESSION]).toBe(next.id);
  expect(JSON.stringify(shown.comments)).toContain(`Taken over by session ${next.id} from session ${crashed.id}`);
  expect(JSON.stringify(shown.comments)).toContain("as its automatic parent");
  const done = await ok(next, "done", { task: "Left by the crash", message: MESSAGE, evidence: EVIDENCE });
  expect(done.text).not.toContain("is not the plugin's");
  await next.core.tools.idle(5000);
  expect((await show(parent)).issue.status).toBe("closed");
});

test("a plain init that names another session's automatic parent does not take it: it stays that session's and the plan leaves it open", async () => {
  const live = lead();
  const parent = await live.plan(["Still running here"]);
  await run(["meta", "unset", await childRef(parent, "Still running here"), SESSION], cwd);
  const next = lead();
  await ok(next, "init", { items: ["Still running here"], ref: parent });
  expect((await meta(parent))[PARENT_SESSION]).toBe(live.id);
  await ok(next, "drop", { task: "Still running here", message: "Not needed any more" });
  expect((await show(parent)).issue.status).toBe("open");
});

test("a takeover whose parent step fails leaves the tasks with their holder, and the retry takes the task and the parent", async () => {
  const crashed = lead();
  const parent = await crashed.plan(["Left by the crash"]);
  const next = lead();
  await ok(next, "init", { items: ["Left by the crash"], ref: parent });
  let failing = true;
  fault.refuse = args => failing && args[0] === "comment" && args.join(" ").includes("automatic parent")
    ? { code: 1, stdout: "", stderr: '{"error":{"kind":"internal","code":"internal_error","message":"boom","exit_code":1}}\n' } : undefined;
  expect((await call(next, "start", { task: "Left by the crash", takeover: true })).failed).toBeTruthy();
  const ref = await childRef(parent, "Left by the crash");
  expect((await meta(ref))[SESSION]).toBe(crashed.id);
  failing = false;
  await ok(next, "start", { task: "Left by the crash", takeover: true });
  expect((await meta(ref))[SESSION]).toBe(next.id);
  expect((await meta(parent))[PARENT_SESSION]).toBe(next.id);
});

// A ticket item whose ticket another name then owns, as when it was assigned on Kata's page.
async function pageAssigned(a: Lead, title: string, teammate?: string) {
  const ref = await ticketRef(title);
  await ok(a, "append", { items: [`${ref}: ${title} step`] });
  await kata(["claim", ref, "--as", "someone-else", "--json"]);
  if (teammate) await kata(["meta", "set", ref, "teammate", teammate, "--json"]);
  return { ref, task: `${title} step` };
}
const needsClaim = testKataMeets("0.27.0");

test("a ticket item whose ticket another name owns tells a lead with a teammate to claim it and set its teammate in one command; following it lets the item start", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  const { ref, task } = await pageAssigned(a, "Assigned on its page");
  const refused = await call(a, "start", { task });
  expect(refused.failed).toBeTruthy();
  if (!needsClaim) return expect(refused.text).not.toContain("kata claim");
  expect(refused.text).toContain(`It is owned by someone-else. If it was assigned to you on its Kata page (a local Kata only), run \`kata claim ${ref} && kata meta set ${ref} teammate lead-mate\` first.`);
  // --force stands in for the handover Kata's page makes.
  await kata(["claim", ref, "--force", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  await ok(a, "start", { task });
});

test("the one hinted command, read through the shell hook as one result, leaves no ownership refusal, drops the claim's expiry and lets the item start", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  const { ref, task } = await pageAssigned(a, "Hooked claim");
  // The page's claim carries an expiry; the session's own claim must lose it.
  await kata(["claim", ref, "--as", "someone-else", "--ttl", "1h", "--force", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref} --force && kata meta set ${ref} teammate lead-mate` }, details: { exitCode: 0 } });
  await a.core.tools.idle?.(5000);
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
  await ok(a, "start", { task });
  // The claim alone leaves the ticket without this session's teammate, and its item refused.
  const half = await pageAssigned(a, "Claim alone");
  await kata(["claim", half.ref, "--force", "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${half.ref} --force` }, details: { exitCode: 0 } });
  await a.core.tools.idle?.(5000);
  expect((await call(a, "start", { task: half.task })).failed).toBeTruthy();
});

test("a ticket item whose ticket another name owns tells a lead without a teammate to claim it, and following that starts the item", async () => {
  const saved = process.env.KATA_TEAMMATE;
  delete process.env.KATA_TEAMMATE; delete env.KATA_TEAMMATE;
  try {
    const a = lead();
    await a.plan(["Own step"]);
    const { ref, task } = await pageAssigned(a, "Assigned to a lead without a teammate");
    const refused = await call(a, "start", { task });
    expect(refused.failed).toBeTruthy();
    if (!needsClaim) return expect(refused.text).not.toContain("kata claim");
    expect(refused.text).toContain(`run \`kata claim ${ref}\` first.`);
    expect(refused.text).not.toContain("kata meta set");
    await kata(["claim", ref, "--force", "--json"]);
    await ok(a, "start", { task });
  } finally { process.env.KATA_TEAMMATE = saved; env.KATA_TEAMMATE = saved; }
});

test("the claim hint also covers a ticket carrying this session's teammate under another owner; another teammate's ticket and an older Kata get none", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  const mine = await pageAssigned(a, "Reassigned on its page", "lead-mate");
  const theirs = await pageAssigned(a, "Another teammate's", "other-mate");
  const refusedMine = await call(a, "start", { task: mine.task }), refusedTheirs = await call(a, "start", { task: theirs.task });
  expect(refusedMine.failed).toBeTruthy();
  expect(refusedTheirs.failed).toBeTruthy();
  expect(refusedMine.text.includes("kata claim")).toBe(needsClaim);
  if (needsClaim) { expect(refusedMine.text).toContain(`run \`kata claim ${mine.ref}\` first.`); expect(refusedMine.text).not.toContain("kata meta set"); expect(refusedMine.text).not.toContain("do not work around it"); }
  expect(refusedTheirs.text).not.toContain("kata claim");
  fault.rewrite = (args, out) => args[0] === "version" ? { ...out, stdout: out.stdout.replace(/"version":\s*"[^"]*"/, '"version":"0.26.0"') } : out;
  try {
    const old = lead();
    await old.plan(["Old step"]);
    const held = await pageAssigned(old, "Seen by an older Kata");
    const refusedOld = await call(old, "start", { task: held.task });
    expect(refusedOld.failed).toBeTruthy();
    expect(refusedOld.text).not.toContain("kata claim");
  } finally { delete fault.rewrite; }
});

// A claim the lead makes after the page-assignment hint is its own work, whatever the plan holds: never the plan parent, never told as unbound.
const shellClaim = (a: Lead, command: string, exit = 0, content = "") => a.core.tools.result(a.ctx, { shell: { command }, content, isError: exit !== 0, details: { exitCode: exit } });
const refusedInit = (a: Lead, ref: string) => expect(a.delegates.check([`Work ${ref}: do the work`], `call-${ref}`, undefined)).rejects.toThrow(/kata claim/);

test("a claim after the hint, with no plan yet, is not adopted as the plan parent: its expiry is dropped and the next delegate gets its own parent", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await ticketRef("Hinted with no plan");
  await kata(["claim", ref, "--as", "someone-else", "--ttl", "1h", "--json"]);
  await refusedInit(a, ref);
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  await shellClaim(a, `kata claim ${ref} --force && kata meta set ${ref} teammate lead-mate`);
  await a.core.tools.idle?.(5000);
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  await a.scout("hinted-scout", "Flat layout.");
  expect(((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Report from subagent"))).toEqual([]);
});

test("a hinted claim that failed after Kata applied it is kept, not adopted; one Kata refused leaves the ticket adoptable by a later claim", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const applied = await ticketRef("Hinted then timed out"), refused = await ticketRef("Hinted but refused");
  for (const ref of [applied, refused]) { await kata(["claim", ref, "--as", "someone-else", "--ttl", "1h", "--json"]); await refusedInit(a, ref); }
  await kata(["claim", applied, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", applied, "teammate", "lead-mate", "--json"]);
  await shellClaim(a, `kata claim ${applied} --force`, 7);
  await a.core.tools.idle?.(5000);
  expect((await show(applied)).issue.assignment_expires_on ?? null).toBeNull();
  await shellClaim(a, `kata claim ${refused}`, 5, "ERR claim already_claimed");
  await a.core.tools.idle?.(5000);
  await kata(["claim", refused, "--force", "--json"]);
  await kata(["meta", "set", refused, "teammate", "lead-mate", "--json"]);
  await shellClaim(a, `kata claim ${refused} --force`);
  await a.scout("later-scout", "Two folders.");
  const reports = async (ref: string) => ((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Report from subagent"));
  expect(await reports(applied)).toEqual([]);
  expect(await reports(refused)).toHaveLength(1);
});

test("a claim after the hint, with items in the plan, tells no kept-claim or unbound line", async () => {
  if (!needsClaim) return;
  const a = lead();
  await a.plan(["Own step"]);
  const ref = await ticketRef("Hinted with a plan");
  await kata(["claim", ref, "--as", "someone-else", "--json"]);
  await refusedInit(a, ref);
  await kata(["claim", ref, "--force", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  await shellClaim(a, `kata claim ${ref} --force && kata meta set ${ref} teammate lead-mate`);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

const reportsOn = async (ref: string) => ((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Report from subagent"));
// The ticket another name owns until the lead takes it, then taken by the lead as the hint says.
const hintedTicket = async (a: Lead, title: string) => {
  const ref = await ticketRef(title);
  await kata(["claim", ref, "--as", "someone-else", "--ttl", "1h", "--json"]);
  await refusedInit(a, ref);
  return ref;
};
const takeAsLead = async (ref: string) => { await kata(["claim", ref, "--force", "--json"]); await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]); };

test("the hint is saved with the session's state: a lead process that starts later (one per hook) still keeps the claim and does not adopt it as the plan parent", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted across processes");
  const b = await resume(a);
  await takeAsLead(ref);
  await shellClaim(b, `kata claim ${ref} --force`);
  await b.core.tools.idle?.(5000);
  await b.scout("process-scout", "Flat layout.");
  expect(await reportsOn(ref)).toEqual([]);
});

test("a claim that timed out and found another owner leaves the ticket hinted; only a refusal takes it out", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted then timed out held");
  await shellClaim(a, `kata claim ${ref}`, 7);
  await a.core.tools.idle?.(5000);
  await takeAsLead(ref);
  await shellClaim(a, `kata claim ${ref} --force`);
  await a.core.tools.idle?.(5000);
  await a.scout("timeout-scout", "Two folders.");
  expect(await reportsOn(ref)).toEqual([]);
});

test("a hint the lead never saw (a swallowed refusal of an unread claim) does not make a later claim of the ticket the lead's own work", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await ticketRef("Hint swallowed");
  await kata(["claim", ref, "--as", "someone-else", "--ttl", "1h", "--json"]);
  await shellClaim(a, `kata claim ${ref} --if-unowned | tail -1`);
  await a.scout("first-scout", "Nothing yet.");
  await takeAsLead(ref);
  await shellClaim(a, `kata claim ${ref} --force`);
  await a.core.tools.idle?.(5000);
  await a.scout("second-scout", "Now it binds.");
  expect(await reportsOn(ref)).toHaveLength(1);
});

test("a failed MCP claim of a hinted ticket that another name still holds takes it out of the hinted set", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted MCP refused");
  await a.core.tools.result(a.ctx, { mcp: "mcp__kata__kata_claim", input: { ref }, isError: true, content: "ERR claim conflict: issue is already claimed (already_claimed)" });
  await a.core.tools.idle?.(5000);
  await takeAsLead(ref);
  await shellClaim(a, `kata claim ${ref} --force`);
  await a.core.tools.idle?.(5000);
  await a.scout("mcp-scout", "Binds.");
  expect(await reportsOn(ref)).toHaveLength(1);
});

test("omp and pi report a failed MCP claim with its input, so a refused claim of a hinted ticket takes it out of the hinted set", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted host MCP refused");
  await a.core.tools.result(a.ctx, toolResultOf({ toolName: "mcp__kata__kata_claim", input: { ref }, isError: true, content: "ERR claim conflict: issue is already claimed (already_claimed)" }));
  await a.core.tools.idle?.(5000);
  await takeAsLead(ref);
  await shellClaim(a, `kata claim ${ref} --force`);
  await a.core.tools.idle?.(5000);
  await a.scout("host-mcp-scout", "Binds.");
  expect(await reportsOn(ref)).toHaveLength(1);
});

// A claim by bare id whose pin never answers before the process ends: the next process (a resumed lead) must find it and keep it.
async function strandedBareClaim(a: Lead, ref: string, ttl: boolean) {
  await kata(["claim", ref, "--force", ...ttl ? ["--ttl", "1h"] : [], "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const short = ref.split("#")[1]!;
  fault.holding = async args => { if (args[0] === "show" && args.includes(short)) await new Promise(() => undefined); };
  await shellClaim(a, `kata claim ${short} --force`);
  fault.holding = undefined;
  return short;
}

test("a hinted bare-id claim whose pin outlasts the hook is saved at once, and the next process keeps it (expiry dropped), tells nothing and does not adopt it", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted bare stranded");
  const short = await strandedBareClaim(a, ref, true);
  expect(latestSnapshot(a.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true }]);
  const b = await resume(a);
  expect(await b.core.tools.keptClaim(b.ctx)).toBeUndefined();
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
  await b.scout("bare-hinted-scout", "Flat.");
  expect(await reportsOn(ref)).toEqual([]);
});

test("a bare-id re-claim of the plan's own parent whose pin outlasts the hook is saved, then kept with attention by a later hook (expiry dropped), with nothing told", async () => {
  if (!needsClaim) return;
  const a = lead();
  const parent = await a.plan(["Own step"]);
  const short = await strandedBareClaim(a, parent, true);
  expect(await a.core.tools.keptClaim(a.ctx, Date.now() + 3000)).toBeUndefined();
  expect(latestSnapshot(a.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd }]);
  expect((await show(parent)).issue.assignment_expires_on).toBeTruthy();
  const b = await resume(a);
  expect(await b.core.tools.keptClaim(b.ctx)).toBeUndefined();
  expect((await show(parent)).issue.assignment_expires_on ?? null).toBeNull();
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
});

// What the claim's own step does with a hinted bare-id claim whose pin answers at once, by the table's verdict: the saved record's fate and what the step wrote on the ticket.
const attentionStarts = (): string[][] => {
  const starts: string[][] = [];
  fault.refuse = args => { if (args[0] === "agent-hook" && args[1] === "attention-native" && args[3] === "start") starts.push(args); return undefined; };
  return starts;
};

test("step verdict finish+adopt: a hinted bare-id claim of the plan parent is adopted by its step, which ends the saved record, so no hook keeps it again", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const parent = await hintedTicket(a, "Hinted plan parent");
  await takeAsLead(parent);
  await ok(a, "init", { ref: parent, items: ["Own step"] });
  const starts = attentionStarts();
  await shellClaim(a, `kata claim ${parent.split("#")[1]} --force`);
  expect(latestSnapshot(a.entries)?.unqualified).toBeUndefined();
  const b = await resume(a);
  await b.core.tools.keptClaim(b.ctx);
  expect(starts).toHaveLength(1);
});

test("step verdict keep: a hinted bare-id claim of a ticket outside the plan is kept by its step (expiry dropped), which ends the saved record", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted step keep");
  await takeAsLead(ref);
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await shellClaim(a, `kata claim ${ref.split("#")[1]} --force`);
  expect(latestSnapshot(a.entries)?.unqualified).toBeUndefined();
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
});

test("step verdict finish: under a configured parent a hinted bare-id claim of another ticket ends its saved record and the step writes nothing on the ticket", async () => {
  if (!needsClaim) return;
  const explicit = await ticketRef("Configured parent");
  process.env.KATA_REF = explicit;
  try {
    const a = lead();
    await a.plan(["Own step"]);
    const ref = await hintedTicket(a, "Hinted under configured");
    await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
    await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
    await shellClaim(a, `kata claim ${ref.split("#")[1]} --force --ttl 1h`);
    expect(latestSnapshot(a.entries)?.unqualified).toBeUndefined();
    expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
  } finally { delete process.env.KATA_REF; }
});

test("an init that binds a new parent drops the saved claims of the old plan but keeps the hinted ones", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted across init");
  const short = await strandedBareClaim(a, ref, true);
  const b = await resume(a);
  expect(latestSnapshot(b.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true }]);
  await ok(b, "init", { ref: await ticketRef("Another parent"), items: ["Other step"] });
  expect(latestSnapshot(b.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true }]);
});

test("a saved claim is not spent by hooks with no time to ask Kata: only a pin that asked counts as a try", async () => {
  if (!needsClaim) return;
  const a = lead();
  await a.plan(["Own step"]);
  const ref = await ticketRef("Bare claim tries");
  const short = await strandedBareClaim(a, ref, false);
  // The claim hook waited for its pin, saved the claim and ended.
  expect(await a.core.tools.keptClaim(a.ctx, Date.now() + 3000)).toBeUndefined();
  const b = await resume(a);
  for (let hook = 0; hook < 4; hook++) expect(await b.core.tools.keptClaim(b.ctx, Date.now() + 100)).toBeUndefined();
  expect(await b.core.tools.keptClaim(b.ctx)).toContain(ref);
  void short;
});

test("a hinted bare-id claim of a ticket that is also a plan item finishes its saved record with its step: the next process starts no attention", async () => {
  if (!needsClaim) return;
  const a = lead();
  await a.plan(["Own step"]);
  const { ref, task } = await pageAssigned(a, "Hinted plan item");
  expect((await call(a, "start", { task })).failed).toBeTruthy();
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const short = ref.split("#")[1]!;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "show" && args.includes(short)) await gate; };
  await shellClaim(a, `kata claim ${short} --force`);
  expect(latestSnapshot(a.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true }]);
  fault.holding = undefined;
  release();
  await a.core.tools.idle?.(5000);
  expect(latestSnapshot(a.entries)?.unqualified).toBeUndefined();
  const b = await resume(a);
  await b.core.tools.keptClaim(b.ctx);
  expect((await meta(ref))["work.attention"]).toBeUndefined();
});

test("a saved hinted claim whose keep is refused by a teammate mismatch is retried, not dropped; one another name holds is dropped", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted mismatch");
  const short = await strandedBareClaim(a, ref, true);
  await kata(["meta", "set", ref, "teammate", "other-mate", "--json"]);
  const b = await resume(a);
  await b.core.tools.keptClaim(b.ctx);
  expect(latestSnapshot(b.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true, tries: 1 }]);
  await kata(["claim", ref, "--as", "someone-else", "--force", "--json"]);
  await b.core.tools.keptClaim(b.ctx);
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
});

test("a hinted bare-id claim of a plan item whose step dies with the process: the next process finishes its record and starts no attention", async () => {
  if (!needsClaim) return;
  const a = lead();
  await a.plan(["Own step"]);
  const { ref, task } = await pageAssigned(a, "Hinted plan item stranded");
  expect((await call(a, "start", { task })).failed).toBeTruthy();
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const short = ref.split("#")[1]!;
  fault.holding = async args => { if (args[0] === "show" && args.includes(short)) await new Promise(() => undefined); };
  await shellClaim(a, `kata claim ${short} --force`);
  fault.holding = undefined;
  expect(latestSnapshot(a.entries)?.unqualified).toEqual([{ ref: short, workspace: cwd, hinted: true }]);
  const b = await resume(a);
  await b.core.tools.keptClaim(b.ctx);
  expect((await meta(ref))["work.attention"]).toBeUndefined();
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
});

test("a saved hinted claim held by this actor's other session is finished, not retried", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted held elsewhere");
  await strandedBareClaim(a, ref, true);
  await kata(["meta", "set", ref, "todo.phase", "Work", "--json"]);
  await kata(["meta", "set", ref, "todo.status", "in_progress", "--json"]);
  await kata(["meta", "set", ref, "todo.session", "another-session-id", "--json"]);
  const b = await resume(a);
  await b.core.tools.keptClaim(b.ctx);
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
});

// A hinted bare-id claim whose pin hangs for a while in its own step; `hook` runs keptClaim meanwhile. Counts the reads of the qualified ref (the keep's, not the pin's).
async function hangingStepReads(title: string, hook: boolean) {
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, title);
  await kata(["claim", ref, "--force", "--ttl", "1h", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const short = ref.split("#")[1]!;
  let reads = 0, hung = false;
  fault.holding = async args => {
    if (args[0] !== "show") return;
    if (args.includes(ref)) reads++;
    if (args.includes(short) && !hung) { hung = true; await new Promise(resolve => setTimeout(resolve, LIMITS.boundMs + LIMITS.pinWaitMs + 1500)); }
  };
  await shellClaim(a, `kata claim ${short} --force`);
  if (hook) await a.core.tools.keptClaim(a.ctx);
  await a.core.tools.idle?.(8000);
  fault.holding = undefined;
  expect(latestSnapshot(a.entries)?.unqualified).toBeUndefined();
  return reads;
}

test("a saved hinted claim whose step is still running is left to it: the keep runs once", async () => {
  if (!needsClaim) return;
  const alone = await hangingStepReads("Hinted live step alone", false);
  expect(alone).toBeGreaterThan(0);
  expect(await hangingStepReads("Hinted live step hooked", true)).toBe(alone);
});

test("a saved hinted claim whose keep always fails is dropped after a few tries", async () => {
  if (!needsClaim) return;
  const a = lead(); await a.view();
  const ref = await hintedTicket(a, "Hinted keep fails");
  await strandedBareClaim(a, ref, true);
  const b = await resume(a);
  fault.refuse = args => args[0] === "assign" ? { code: 1, stdout: "", stderr: "boom" } : undefined;
  for (let hook = 0; hook < 3; hook++) await b.core.tools.keptClaim(b.ctx);
  fault.refuse = undefined;
  expect(latestSnapshot(b.entries)?.unqualified).toBeUndefined();
  await b.core.tools.keptClaim(b.ctx);
  expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
});
