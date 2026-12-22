import { expect, test } from "bun:test";
import { eventually, holdKata, shortened } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import * as bus from "../../plugins/oh-my-pi/src/worker-bus";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";
import { describe as describeRecord } from "../../plugins/oh-my-pi/core/delegate-record";
import { v2Tickets, jobBoard, settleJob, text } from "./v2-tickets-host";

// Delegate records through revivals, cancelled jobs and session switches that happen, fail or are vetoed.
const { host, launched, spawnAs } = v2Tickets();

const startLess = (app: ReturnType<typeof host>, id: string) => app.emit("task:subagent:lifecycle", { id, status: "started", index: 0 });

test("a revived file-less subagent's exit does not end the other one still running with its id", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await startLess(app, "Parser-revive");
  const one = records.inLifecycle("Parser-revive")[0]!;
  await app.switchSession(`${app.sid}-revive`);
  await app.init(["Implement another gizmo"]);
  await startLess(app, "Parser-revive");
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
  const two = records.inLifecycle("Parser-revive").find(r => r !== one)!;
  await app.emit("task:subagent:lifecycle", { id: "Parser-revive", status: "completed" });
  // A follow-up or wake of one of them: its start has no file, so it is the record already in the set.
  await startLess(app, "Parser-revive");
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-revive", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one).ended).toBe(false);
  expect(describeRecord(two).ended).toBe(false);
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
}, 30_000);

test("a held file-less exit is dropped when its record ends another way, so it does not end a third still running", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const found: any[] = [];
  for (const n of [1, 2, 3]) {
    if (n > 1) { await app.switchSession(`${app.sid}-held${n}`); await app.init([`Implement gizmo ${n}`]); }
    await startLess(app, "Parser-held");
    found.push(records.inLifecycle("Parser-held").find(r => !found.includes(r))!);
  }
  await app.emit("task:subagent:lifecycle", { id: "Parser-held", status: "completed" });
  // The first record ends by another path (a job end): the held exit may have been its own.
  bus.exited("Parser-held", describeRecord(found[0]).sessionId);
  await app.emit("task:subagent:lifecycle", { id: "Parser-held", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(found[1]).ended).toBe(false);
  expect(describeRecord(found[2]).ended).toBe(false);
  expect(records.inLifecycle("Parser-held")).toHaveLength(2);
}, 30_000);

test("an async job end that predates a record's latest lifecycle start does not exit the revived record", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const beforeSpawn = Date.now();
  const { sessionFile, record } = await spawnAs(app, "Parser-revived", "revived-job");
  await app.emit("task:subagent:lifecycle", { id: "Parser-revived", status: "completed", sessionFile });
  await app.emit("task:subagent:lifecycle", { id: "Parser-revived", status: "started", sessionFile, index: 0 });
  const job = { id: "Parser-revived", agentId: "Parser-revived", type: "task", status: "completed" };
  recent = [{ ...job, startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([record]);
  // A stale run's end is set after the revival started, but its job was registered before the lifecycle exit, and before the record's first start.
  recent = [{ ...job, startTime: beforeSpawn, endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([record]);
  // The revival's own job registers after its start.
  recent = [{ ...job, startTime: Date.now(), endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([]);
}, 30_000);

test("a follow-up that lost the race to an IRC wake is ended by its job when its own exit is missed", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-wake-race", "wake-race-a");
  await new Promise(resolve => setTimeout(resolve, 5));
  const registeredAt = Date.now();
  // The wake settles the id, then omp re-sends the follow-up's start; the follow-up's job was registered before the wake's exit.
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-race", status: "completed", sessionFile });
  await new Promise(resolve => setTimeout(resolve, 10));
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-race", status: "started", sessionFile, index: 0 });
  expect(records.inLifecycle("Parser-wake-race")).toEqual([record]);
  recent = [{ id: "Parser-wake-race", agentId: "Parser-wake-race", type: "task", status: "completed", startTime: registeredAt, endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-wake-race")).toEqual([]);
}, 30_000);

test("the wake's own job, ended before the follow-up's re-sent start, does not end the follow-up's run", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-wake-own", "wake-own-a");
  await new Promise(resolve => setTimeout(resolve, 5));
  const registeredAt = Date.now();
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-own", status: "completed", sessionFile });
  const endTime = Date.now();
  await new Promise(resolve => setTimeout(resolve, 10));
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-own", status: "started", sessionFile, index: 0 });
  recent = [{ id: "Parser-wake-own", agentId: "Parser-wake-own", type: "task", status: "completed", startTime: registeredAt, endTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-wake-own")).toEqual([record]);
}, 30_000);

test("a job omp cancelled at the lead's switch, with no end time yet, leaves the old session's record in the lifecycle set", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { record } = await spawnAs(app, "Parser-cancelled-switch", "cancelled-switch");
  await app.switchSession(`${app.sid}-cancelled-switch`);
  recent = [{ id: "Parser-cancelled-switch", agentId: "Parser-cancelled-switch", type: "task", status: "cancelled", startTime: Date.now() - 1000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancelled-switch")).toEqual([record]);
  await app.emit("task:subagent:event", { id: "Parser-cancelled-switch", event: text("Parsed before the cancel landed.") });
  await eventually(async () => (record as any).report, "Parsed before the cancel landed.");
}, 30_000);

test("a cancelled job with an end time does not end an old session's record in the lifecycle set; its lifecycle exit does", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-cancel-ended", "cancel-ended");
  await app.switchSession(`${app.sid}-cancel-ended`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-cancel-ended", status: "started", sessionFile, index: 0 });
  recent = [{ id: "Parser-cancel-ended", agentId: "Parser-cancel-ended", type: "task", status: "cancelled", startTime: Date.now(), endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-ended")).toEqual([record]);
  await app.emit("task:subagent:lifecycle", { id: "Parser-cancel-ended", status: "cancelled", sessionFile });
  await eventually(async () => records.inLifecycle("Parser-cancel-ended").length, 0);
}, 30_000);

test("a revival whose first run's exit was missed stays in the lifecycle set when only an older run's job is in recent", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-missed-exit", "missed-exit");
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-missed-exit", status: "started", sessionFile, index: 0 });
  expect(records.exitedAt("Parser-missed-exit", describeRecord(record).sessionId)).toBeUndefined();
  recent = [{ id: "Parser-missed-exit", agentId: "Parser-missed-exit", type: "task", status: "completed", startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-missed-exit")).toEqual([record]);
}, 30_000);

test("after the exit stamp is dropped with its record and the session resumed, an older run's job still does not exit the revival", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-dropped-stamp", "dropped-stamp");
  const key = describeRecord(record).sessionId;
  await app.emit("task:subagent:lifecycle", { id: "Parser-dropped-stamp", status: "completed", sessionFile });
  expect(records.exitedAt("Parser-dropped-stamp", key)).toBeDefined();
  bus.releaseLead(describeRecord(record).leadSessionId);
  expect(records.at(key)).toBeUndefined();
  expect(records.exitedAt("Parser-dropped-stamp", key)).toBeUndefined();
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-dropped-stamp", status: "started", sessionFile, index: 0 });
  const revived = records.at(key)!;
  expect(records.inLifecycle("Parser-dropped-stamp")).toEqual([revived]);
  recent = [{ id: "Parser-dropped-stamp", agentId: "Parser-dropped-stamp", type: "task", status: "completed", startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-dropped-stamp")).toEqual([revived]);
}, 30_000);

test("an exit without a record under its key stamps nothing", async () => {
  const app = host();
  await app.event("session_start");
  bus.exited("Nobody-stamped", "no-such-key");
  expect(records.exitedAt("Nobody-stamped", "no-such-key")).toBeUndefined();
});

test("a job no longer running ends the live lead's record by its status, cancelled or without an end time included; an old session's record needs an end time and not cancelled", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const job = (id: string, extra: object = {}) => ({ id, agentId: id, type: "task", status: "cancelled", startTime: Date.now(), ...extra });
  // The live lead's record in the lifecycle set: a cancelled job without an end time ends it.
  const live = await spawnAs(app, "Parser-cancel-live", "cancel-live");
  recent = [job("Parser-cancel-live")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-live").length, 0);
  expect(live.record).toBeDefined();
  // A record the lead's own fallback finds (no lifecycle start): the same rule.
  const restored = await spawnAs(app, "Parser-cancel-restored", "cancel-restored");
  bus.exited("Parser-cancel-restored", describeRecord(restored.record).sessionId);
  recent = [job("Parser-cancel-restored")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(restored.record).ended, true);
  // An old session's record: no end time, or a cancelled job, ends nothing.
  const old = await spawnAs(app, "Parser-cancel-old", "cancel-old");
  await app.switchSession(`${app.sid}-cancel-old`);
  recent = [job("Parser-cancel-old")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  recent = [job("Parser-cancel-old", { endTime: Date.now() })];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-old")).toEqual([old.record]);
  recent = [job("Parser-cancel-old", { status: "completed", endTime: Date.now() })];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-old").length, 0);
}, 30_000);

test("a job started before the resume and cancelled by the switch never ends its still-running record, though the plugin first lists it after the resume and it settles later; the record's own completed job does", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  const one = await spawnAs(app, "Parser-cancel-resume", "cancel-resume");
  const startTime = Date.now();
  await sleep();
  await app.switchSession(`${first}-cancel-resume`);
  await sleep();
  await app.switchSession(first, { resume: true });
  recent = [{ id: "Parser-cancel-resume", agentId: "Parser-cancel-resume", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-resume")).toEqual([one.record]);
  recent = [{ ...recent[0], endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-resume")).toEqual([one.record]);
  expect(describeRecord(one.record).ended).toBeFalsy();
  recent = [{ id: "Parser-cancel-resume", agentId: "Parser-cancel-resume", type: "task", status: "completed", startTime, endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-resume").length, 0);
}, 30_000);

test("a job registered while a resume waits for the leaving session's audit, then cancelled once the session is live, ends its record as aborted", shortened(LIMITS, "shutdownMs", 200, async () => {
  let recent: any[] = [], stalled = false;
  const hold = holdKata(() => stalled);
  const app = host({ snapshot: () => ({ running: [], recent }), before: hold.before });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const one = await spawnAs(app, "Parser-audit-wait", "audit-wait");
  await app.switchSession(`${first}-audit-wait`);
  await app.init(["Implement widget"]);
  await app.settled();
  stalled = true;
  const back = app.switchSession(first, { resume: true });
  await sleep(600);
  const startTime = Date.now();
  await sleep(20);
  stalled = false; hold.release();
  await back;
  recent = [{ id: "Parser-audit-wait", agentId: "Parser-audit-wait", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-audit-wait").length, 0);
  expect(one.record).toBeDefined();
}), 30_000);

test("a job started after the resume and cancelled ends its record as aborted", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  await app.switchSession(`${first}-cancel-after`);
  await sleep();
  await app.switchSession(first, { resume: true });
  await sleep();
  const one = await spawnAs(app, "Parser-cancel-after", "cancel-after");
  recent = [{ id: "Parser-cancel-after", agentId: "Parser-cancel-after", type: "task", status: "cancelled", startTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-after").length, 0);
  expect(one.record).toBeDefined();
}, 30_000);

const attempts: [string, object][] = [
  ["a /new", { type: "session_before_switch", reason: "new" }],
  ["a resume of another session file", { type: "session_before_switch", reason: "resume", targetSessionFile: "/tmp/kata-other-session.jsonl" }],
  ["an entry fork", { type: "session_before_branch", reason: "fork", entryId: "e1" }],
  ["an entry branch", { type: "session_before_branch", reason: "branch", entryId: "e1" }],
  ["a /btw", { type: "session_before_branch", reason: "btw", entryId: "e1" }],
];

for (const [label, attempt] of attempts) {
  test(`${label} that fails after omp cancelled the jobs does not end a record by a job that started before the attempt; a job started after it still does`, async () => {
    let recent: any[] = [];
    const app = host({ snapshot: () => ({ running: [], recent }) });
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const sleep = () => new Promise(resolve => setTimeout(resolve, 5));
    const before = await spawnAs(app, "Parser-failed-switch", "failed-switch");
    const startedBefore = Date.now();
    await sleep();
    await app.event((attempt as any).type, attempt);
    await sleep();
    await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
    recent = [{ id: "Parser-failed-switch", agentId: "Parser-failed-switch", type: "task", status: "cancelled", startTime: startedBefore }];
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    expect(records.inLifecycle("Parser-failed-switch")).toEqual([before.record]);
    recent = [{ ...recent[0], startTime: Date.now() }];
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    await eventually(async () => records.inLifecycle("Parser-failed-switch").length, 0);
  }, 30_000);
}

for (const [label, attempt] of attempts) {
  test(`the lifecycle exit of a delegate still ends it after ${label} that failed`, async () => {
    const app = host();
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const one = await spawnAs(app, "Parser-exit-after-failed", "exit-after-failed");
    await app.event((attempt as any).type, attempt);
    await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
    await app.emit("task:subagent:lifecycle", { id: "Parser-exit-after-failed", status: "completed", sessionFile: one.sessionFile });
    await eventually(async () => describeRecord(one.record).ended, true);
    expect(records.inLifecycle("Parser-exit-after-failed")).toEqual([]);
  }, 30_000);
}

test("a resume of the session's own file stamps nothing: a job cancelled after the session was live still ends its record", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-same-file", "same-file");
  const startTime = Date.now();
  await tick();
  await app.switchSession(app.sid!, { resume: true });
  await tick();
  recent = [{ id: "Parser-same-file", agentId: "Parser-same-file", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("a second /new after a vetoed one ends the leaving session's delegate by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-vetoed-twice", "vetoed-twice");
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-vetoed-twice", agentId: "Parser-vetoed-twice", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("quitting after a vetoed /new ends the leaving session's delegate by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-vetoed-quit", "vetoed-quit");
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-vetoed-quit", agentId: "Parser-vetoed-quit", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("session_shutdown");
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("after a plain fork, the old session's delegate that missed its exit is ended by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-forked-old", "forked-old");
  await app.switchSession(`${app.sid}-forked-old`, { fork: true });
  recent = [{ id: "Parser-forked-old", agentId: "Parser-forked-old", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("after a plain fork, a completed job row of the fork's own delegate ends the fork's record and leaves the old session's record with the same id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-forked-twin", "forked-twin-a");
  await launched(app, rows, "forked-twin-a", "Parser-forked-twin", "Parser-forked-twin");
  await app.switchSession(`${app.sid}-forked-twin`, { fork: true });
  const two = await spawnAs(app, "Parser-forked-twin", "forked-twin-b");
  await launched(app, rows, "forked-twin-b", "Parser-forked-twin-2", "Parser-forked-twin");
  settleJob(rows, "Parser-forked-twin-2", "Parser-forked-twin");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two.record).ended, true);
  expect(describeRecord(one.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-forked-twin")).toEqual([one.record]);
}, 30_000);

test("a subagent instance ends the live lead's record by a cancelled job without an end time, as the lead's own instance does", async () => {
  let recent: any[] = [];
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-sub-instance", "sub-instance");
  const sub = host({ sessionFile, agent: { kind: "sub", id: "Parser-sub-instance", parentId: app.ctx.agent.id }, snapshot: () => ({ running: [], recent }) });
  recent = [{ id: "Parser-sub-instance", agentId: "Parser-sub-instance", type: "task", status: "cancelled", startTime: Date.now() }];
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-sub-instance").length, 0);
  expect(record).toBeDefined();
}, 30_000);

test("a subagent instance does not end the leaving session's record by the job omp cancelled at the switch while the lead's audit is awaited; a switch that does not happen publishes the session again", async () => {
  let recent: any[] = [];
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-switch-window", "switch-window");
  const sub = host({ sessionFile, agent: { kind: "sub", id: "Parser-switch-window", parentId: app.ctx.agent.id }, snapshot: () => ({ running: [], recent }) });
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-switch-window", agentId: "Parser-switch-window", type: "task", status: "cancelled", startTime: Date.now() }];
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-switch-window")).toEqual([record]);
  await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-switch-window").length, 0);
}, 30_000);

const tick = () => new Promise(resolve => setTimeout(resolve, 4));

const bareRecord: any = { id: "J", sessionId: "k", leadSessionId: "lead" };

test("a session's live-since time survives a prune while it is the last one published or leads a record, and goes once another session is live; resetBus forgets it", async () => {
  const job = { id: "J", startTime: Date.now(), status: "cancelled" };
  bus.resetBus();
  await tick();
  bus.publishLive("lead");
  expect(bus.ends(job, bareRecord, "lead")).toBe(false);
  // A cancelled switch leaves it unpublished; republishing it does not move its time.
  bus.publishLive(undefined);
  bus.pruneLive();
  bus.publishLive("lead");
  expect(bus.ends(job, bareRecord, "lead")).toBe(false);
  bus.publishLive("other");
  bus.publishLive(undefined);
  bus.pruneLive();
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
  bus.resetBus();
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
});

test("a settled job that is not cancelled ends a record of another lead session too; a cancelled one ends only the live lead's", () => {
  const job = { id: "J", startTime: Date.now() - 10, endTime: Date.now(), status: "completed" };
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
  expect(bus.ends(job, bareRecord, "other")).toBe(true);
  expect(bus.ends({ ...job, status: "failed" }, bareRecord, undefined)).toBe(true);
  expect(bus.ends({ ...job, status: "completed", endTime: undefined }, bareRecord, "other")).toBe(false);
  expect(bus.ends({ ...job, status: "cancelled" }, bareRecord, "other")).toBe(false);
  expect(bus.ends({ ...job, status: "cancelled" }, bareRecord, "lead")).toBe(true);
});

test("quitting during a /new that has not finished does not end the leaving session's delegates by the jobs omp cancelled at the switch", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-quit-during-new", "quit-during-new");
  const startTime = Date.now();
  await tick();
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-quit-during-new", agentId: "Parser-quit-during-new", type: "task", status: "cancelled", startTime }];
  await app.event("session_shutdown");
  expect(records.inLifecycle("Parser-quit-during-new")).toEqual([one.record]);
  expect(describeRecord(one.record).ended).toBeFalsy();
}, 30_000);

test("a first start under a new key keeps the held file-less exits, so the exits of all three records settle them", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const found: any[] = [];
  const next = async (n: number) => {
    if (n > 1) { await app.switchSession(`${app.sid}-newkey${n}`); await app.init([`Implement gizmo ${n}`]); }
    await startLess(app, "Parser-newkey");
    found.push(records.inLifecycle("Parser-newkey").find(r => !found.includes(r))!);
  };
  await next(1);
  await next(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await next(3);
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await eventually(async () => found.every(r => describeRecord(r).ended), true);
  expect(records.inLifecycle("Parser-newkey")).toEqual([]);
}, 30_000);

test("a lead event while a switch is under way does not publish the leaving session; a cancelled switch's next turn does", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!;
  expect(bus.liveLead()).toBe(first);
  await app.switchSession(`${first}-switching`, { afterLeave: async () => {
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    expect(bus.liveLead()).toBeUndefined();
  } });
  expect(bus.liveLead()).toBe(app.sid);
  const second = app.sid!;
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(bus.liveLead()).toBeUndefined();
  await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
  expect(bus.liveLead()).toBe(second);
}, 30_000);

test("a job omp cancelled at the lead's switch does not end a record outside the lifecycle set when the lead resumes that session", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  const one = await spawnAs(app, "Parser-cancel-outside", "cancel-outside");
  bus.exited("Parser-cancel-outside", describeRecord(one.record).sessionId);
  await app.switchSession(`${first}-cancel-outside`, { afterLeave: () => { recent = [{ id: "Parser-cancel-outside", agentId: "Parser-cancel-outside", type: "task", status: "cancelled", startTime: Date.now() - 1000 }]; } });
  await sleep();
  await app.switchSession(first, { resume: true });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(describeRecord(one.record).ended).toBeFalsy();
}, 30_000);

test("a revival's own job, registered after the exit, ends it even when its end time is the run's", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-own-job", "own-job");
  await app.emit("task:subagent:lifecycle", { id: "Parser-own-job", status: "completed", sessionFile });
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-own-job", status: "started", sessionFile, index: 0 });
  await new Promise(resolve => setTimeout(resolve, 5));
  recent = [{ id: "Parser-own-job", agentId: "Parser-own-job", type: "task", status: "completed", startTime: Date.now(), endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-own-job")).toEqual([]);
  expect(record).toBeDefined();
}, 30_000);
