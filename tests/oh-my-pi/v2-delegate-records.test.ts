import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eventually, holdKata } from "../support/kata-fixture";
import * as bus from "../../plugins/oh-my-pi/src/worker-bus";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";
import { sessionKey } from "../../plugins/oh-my-pi/src/session-file";
import { describe as describeRecord } from "../../plugins/oh-my-pi/core/delegate-record";
import { withDelegateWorker } from "./omp-worker-stop";
import { v2Tickets, resultText, nextStart, jobBoard, settleJob, text } from "./v2-tickets-host";

// Which delegate record an event or an async-job row lands on, across the lead's sessions and reused ids.
const { binary, env, scratch, cwd, show, labelsOf, issue, host, begin, launched, spawnAs } = v2Tickets();

test("a delegate on a worker thread that marks a foreign ticket done has the lead told about it", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "worker-done", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/worker-done.jsonl`, other = `v2test#${b}: parse the extras`;
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "worker-done", index: 0 });
  await withDelegateWorker({ binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id, doneItem: other }, async worker => {
    const message = await worker.message;
    expect(message.done).toContain("Leave closing it to the lead");
    expect(message.again).not.toContain("stays open");
  });
  await eventually(async () => resultText(await app.call({ op: "start", task: `v2test#${a}: write the widget parser` })).includes(`subagent Parser marked ticket v2test#${b}`), true);
  expect((await show(b)).issue.status).toBe("open");
}, 30_000);

test("a ticket a worker-thread delegate left lands on its own record after the lead moved to another session", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/moved-lead.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "moved-lead", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "moved-lead", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  expect(record).toBeDefined();
  await app.switchSession(`${app.sid}-moved`);
  await withDelegateWorker({ binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id, doneItem: `v2test#${b}: parse the extras` }, worker => worker.message);
  await eventually(async () => describeRecord(record).left.map(left => left.ref), [`v2test#${b}`]);
}, 30_000);

// The lead's own session is left for another and the delegate keeps running on its worker thread: what it does lands on its own record.
async function leftBehind(name: string, id = "Parser") {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: name, index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  expect(record).toBeDefined();
  const first = app.sid!;
  await app.switchSession(`${first}-${name}`);
  return { app, a, sessionFile, record, first, id };
}

test("a worker-thread delegate's tool use after the lead moved to another session is its own, so its later failure hands the ticket back instead of rolling it back", async () => {
  const { app, a, sessionFile, first } = await leftBehind("moved-tool");
  const channel = new BroadcastChannel("kata-plugin:omp-delegates:1");
  const { promise: reported, resolve: heard } = Promise.withResolvers<void>();
  channel.onmessage = event => { if (event.data?.kind === "ranTool" && event.data.id === "Parser") heard(); };
  try {
    await withDelegateWorker({ binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id }, async worker => { await reported; await worker.message; });
  } finally { channel.close(); }
  // The main thread answers the worker's message on its own turn.
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.switchSession(first, { resume: true });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  // A delegate that ran a tool did work: its failed exit hands the ticket back for review, where one that ran none is rolled back quietly.
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 30_000);

test("a main-thread subagent's tool use after the lead moved to another session is its own, so its later failure hands the ticket back for review", async () => {
  const { app, a, sessionFile, first } = await leftBehind("moved-main-tool");
  const child = host({ sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });
  await child.event("session_start");
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.switchSession(first, { resume: true });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 30_000);

test("a lifecycle exit after the lead moved to another session settles the delegate's own record", async () => {
  const { app, sessionFile, record, first } = await leftBehind("moved-exit");
  expect(describeRecord(record).ended).toBe(false);
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  expect(describeRecord(record).ended).toBe(true);
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => describeRecord(record).settled, true);
}, 30_000);

test("a report event after the lead moved to another session is the delegate's own record's", async () => {
  const { app, record, id } = await leftBehind("moved-report", "Parser-moved-report");
  await app.emit("task:subagent:event", { id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Parsed the widgets." }] } } });
  expect((record as any).report).toBe("Parsed the widgets.");
}, 30_000);

test("a lifecycle start for a session file another lead session's record holds goes on that record", async () => {
  const { app, record, sessionFile, first, id } = await leftBehind("moved-start", "Parser-moved-start");
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, index: 0 });
  expect(records.at(sessionKey(sessionFile, cwd))).toBe(record);
  expect(describeRecord(record).leadSessionId).toBe(first);
  expect(records.inLifecycle(id).length).toBe(1);
}, 30_000);

test("an async job that finished while the lead was in another session exits that session's delegate", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/moved-job.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "moved-job", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-moved-job", status: "started", sessionFile, parentToolCallId: "moved-job", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  await app.switchSession(`${app.sid}-moved-job`);
  recent = [{ id: "Parser-moved-job", agentId: "Parser-moved-job", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(record).ended, true);
}, 30_000);

test("the lookup of a running record prefers the one the event's session file holds, and skips exited ones, and a restored record the lifecycle never started", async () => {
  const { record, sessionFile, id } = await leftBehind("moved-lookup", "Parser-moved-lookup");
  const key = sessionKey(sessionFile, cwd);
  expect(records.inLifecycle(id, key)).toEqual([record]);
  expect(records.inLifecycle("Nobody", key)).toEqual([]);
  expect(records.inLifecycle(id)).toEqual([record]);
});

test("a report between a revival's start and its wake reaches the live session's own record", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "wake-gap", input: { tasks: [{ name: "Scout", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const lifecycle = { id: "Scout", agent: "scout", sessionFile: `${scratch}/wake-gap.jsonl`, parentToolCallId: "wake-gap", index: 0 };
  const report = (text: string) => ({ id: "Scout", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } } });
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  await app.emit("task:subagent:event", report("Top level: core, docs, plugins."));
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  void app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  await app.emit("task:subagent:event", report("Also scripts and tests."));
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  await eventually(async () => (await show(ref)).comments?.filter((c: any) => c.body.includes("Also scripts and tests.")).length ?? 0, 1);
}, 30_000);

test("a start for a finished record of an earlier session is the live lead's to start", async () => {
  const { app, record, sessionFile, first, id } = await leftBehind("moved-finished-start", "Parser-moved-finished-start");
  const key = sessionKey(sessionFile, cwd);
  await app.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile });
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => describeRecord(record).settled, true);
  await app.switchSession(`${first}-again`);
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, index: 0 });
  expect(describeRecord(records.at(key)!).leadSessionId).not.toBe(first);
}, 30_000);

test("a completed job of the live session does not end another session's still-running record that shares its id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-twin-job", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    // The second job of the agent gets the suffixed id while the first is registered.
    await launched(app, rows, name, name.endsWith("-a") ? "Parser-twin-job" : "Parser-twin-job-2", "Parser-twin-job");
    return records.at(sessionKey(sessionFile, cwd))!;
  };
  const one = await spawn("twin-job-a");
  await app.switchSession(`${app.sid}-twin-job`);
  const two = await spawn("twin-job-b");
  settleJob(rows, "Parser-twin-job-2", "Parser-twin-job");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two).ended, true);
  expect(describeRecord(one).ended).toBe(false);
  expect(records.inLifecycle("Parser-twin-job")).toEqual([one]);
}, 30_000);

test("a completed row of the live session's subagent whose own exit came first does not end another session's running twin", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-exit-first", "exit-first-a");
  await launched(app, rows, "exit-first-a", "Parser-exit-first", "Parser-exit-first");
  await app.switchSession(`${app.sid}-exit-first`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-exit-first", "exit-first-b");
  await launched(app, rows, "exit-first-b", "Parser-exit-first-2", "Parser-exit-first");
  // omp delivers B's exit before B's completed row: no record of the live lead is running when the row arrives.
  await app.emit("task:subagent:lifecycle", { id: "Parser-exit-first", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  settleJob(rows, "Parser-exit-first-2", "Parser-exit-first");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-exit-first")).toEqual([one.record]);
}, 30_000);

test("a revived old session's subagent is ended by its own job row although the live session's running twin has the same agent name", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-own-row", "own-row-a");
  // omp: a job id is the agent id, with `-N` when the earlier job is still registered; every progress id is the agent's name.
  await launched(app, rows, "own-row-a", "Parser-own-row", "Parser-own-row");
  await app.switchSession(`${app.sid}-own-row`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-own-row", "own-row-b");
  await launched(app, rows, "own-row-b", "Parser-own-row-2", "Parser-own-row");
  settleJob(rows, "Parser-own-row", "Parser-own-row");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-own-row")).toEqual([two.record]);
}, 30_000);

test("a row whose id no task call of this process returned ends an old session's record, as it did before the ids were tracked", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-unknown", "unknown-a");
  await app.switchSession(`${app.sid}-unknown`);
  await app.init(["Implement another gizmo"]);
  // The live session's own job is known; the row of the old session's subagent is from before the plugin loaded.
  const two = await spawnAs(app, "Parser-unknown-b", "unknown-b");
  await launched(app, rows, "unknown-b", "Parser-unknown-b", "Parser-unknown-b");
  settleJob(rows, "Parser-unknown", "Parser-unknown");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(false);
}, 30_000);

test("two rows naming one restored teammate record of the live session apply its exit once", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-fallback", "fallback-a");
  // The record left the lifecycle set without an exit (restored on resume): only the fallback lookup finds it.
  bus.exited("Parser-fallback", describeRecord(one.record).sessionId);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  // A second apply to an exited idle teammate is queued behind the first: count what is queued.
  const queued: unknown[] = [];
  let held: unknown;
  Object.defineProperty(one.record, "queuedExit", { configurable: true, get: () => held, set: value => { if (value) queued.push(value); held = value; } });
  settleJob(rows, "Parser-fallback", "Parser-fallback");
  settleJob(rows, "Parser-fallback-2", "Parser-fallback");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => (one.record as any).exited !== undefined || (one.record as any).idled === true, true);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(queued).toEqual([]);
}, 30_000);

test("a row that already exited an idle teammate record exits it no more on a later sync", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/resync-a.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "resync-a", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-resync", status: "started", sessionFile, parentToolCallId: "resync-a", index: 0 });
  const one = { record: records.at(sessionKey(sessionFile, cwd))! };
  bus.exited("Parser-resync", describeRecord(one.record).sessionId);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  const exits: unknown[] = [];
  let held: unknown;
  Object.defineProperty(one.record, "exited", { configurable: true, get: () => held, set: value => { if (value) exits.push(value); held = value; } });
  settleJob(rows, "Parser-resync", "Parser-resync");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => exits.length, 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  // The row stays listed: later syncs see it again.
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(exits.length).toBe(1);
}, 30_000);

test("a job id omp reuses for a later job exits an idle teammate record again, once", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/reused-row.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "reused-row", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-reused-row", status: "started", sessionFile, parentToolCallId: "reused-row", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  bus.exited("Parser-reused-row", describeRecord(record).sessionId);
  (record as any).isTeammate = true; (record as any).state = "assigned";
  const exits: unknown[] = [];
  let held: unknown;
  Object.defineProperty(record, "exited", { configurable: true, get: () => held, set: value => { if (value) exits.push(value); held = value; } });
  const sync = async () => { await app.event("tool_call", { toolName: "read", input: { path: "README.md" } }); await new Promise(resolve => setTimeout(resolve, 300)); };
  rows.recent = [{ id: "Parser-reused-row", agentId: "Parser-reused-row", type: "task", status: "completed", startTime: Date.now(), endTime: Date.now() }];
  await sync();
  await eventually(async () => exits.length, 1);
  await sync();
  expect(exits.length).toBe(1);
  // The id is reused by a later job: its row is a new job.
  rows.recent = [{ id: "Parser-reused-row", agentId: "Parser-reused-row", type: "task", status: "completed", startTime: Date.now() + 5, endTime: Date.now() + 5 }];
  await sync();
  await sync();
  expect(exits.length).toBe(2);
}, 30_000);

test("the job identities kept per lead session are bounded: the oldest are dropped and fall back to the unknown-row rule", () => {
  const rows = Array.from({ length: bus.MAX_JOB_IDS + 10 }, (_, n) => ({ id: `bound-${n}`, startTime: n }));
  for (const row of rows) bus.noteJobs("bound-lead", new Set([bus.jobKey(row)]));
  expect(bus.jobOwners(rows[0]!)).toBeUndefined();
  expect(bus.jobOwners(rows[9]!)).toBeUndefined();
  expect(bus.jobOwners(rows[10]!)).toEqual(new Set(["bound-lead"]));
  expect(bus.jobOwners(rows.at(-1)!)).toEqual(new Set(["bound-lead"]));
});

test("a row belongs to a session only when its id and start time both match the recorded job", () => {
  bus.noteJobs("name-lead", new Set([bus.jobKey({ id: "Named-2", startTime: 5 })]));
  expect(bus.jobOwners({ id: "Named", agentId: "Named", startTime: 5 })).toBeUndefined();
  expect(bus.jobOwners({ id: "Named-2", agentId: "Named", startTime: 6 })).toBeUndefined();
  expect(bus.jobOwners({ id: "Named-2", agentId: "Named", startTime: 5 })).toEqual(new Set(["name-lead"]));
});

test("a record omp aborted at the lead's session switch takes no part in matching a later delegate with the same id", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-aborted-twin", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
  };
  const one = await spawn("aborted-twin-a");
  await app.switchSession(`${app.sid}-aborted-twin`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-aborted-twin", status: "aborted", sessionFile: one.sessionFile });
  expect(describeRecord(one.record)).toMatchObject({ ended: true, settled: false });
  const two = await spawn("aborted-twin-b");
  expect(records.inLifecycle("Parser-aborted-twin")).toEqual([two.record]);
  recent = [{ id: "Parser-aborted-twin", agentId: "Parser-aborted-twin", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two.record).ended, true);
}, 30_000);

test("a report without a session file, while the lead's queue still holds an old session's subagent's wake, reaches that subagent's record", async () => {
  let armed = false;
  const held = holdKata(() => armed);
  const app = host({ before: held.before });
  try {
    await app.event("session_start");
    const a = await issue("Ticket A");
    await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
    const sessionFile = `${scratch}/revival-gap.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: "revival-gap", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "started", sessionFile, parentToolCallId: "revival-gap", index: 0 });
    const record = records.at(sessionKey(sessionFile, cwd))!;
    await app.switchSession(`${app.sid}-revival-gap`);
    await app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "completed", sessionFile });
    armed = true;
    void app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "started", sessionFile, index: 0 });
    await app.emit("task:subagent:event", { id: "Parser-revival-gap", event: text("Parsed after the revival.") });
    held.release();
    await eventually(async () => (record as any).report, "Parsed after the revival.");
  } finally { held.release(); }
}, 30_000);

test("the aborted twin of a running delegate with the same id takes none of its events", async () => {
  const app = host({ snapshot: () => ({ running: [], recent: [] }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-twin-report", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
  };
  const one = await spawn("twin-report-a");
  await app.switchSession(`${app.sid}-twin-report`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-twin-report", status: "aborted", sessionFile: one.sessionFile });
  const two = await spawn("twin-report-b");
  await app.emit("task:subagent:event", { id: "Parser-twin-report", event: text("Twin B's report.") });
  expect((two.record as any).report).toBe("Twin B's report.");
  expect((one.record as any).report).toBeUndefined();
}, 30_000);

test("a record restored on resume, which saw no lifecycle start, gets the exit its async job's end reports", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "restored-job", input: { tasks: [{ name: "Scout", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  await app.emit("task:subagent:lifecycle", { id: "Scout", agent: "scout", sessionFile: `${scratch}/restored-job.jsonl`, parentToolCallId: "restored-job", index: 0, status: "started" });
  const record = records.at(sessionKey(`${scratch}/restored-job.jsonl`, cwd))!;
  bus.exited("Scout", describeRecord(record).sessionId);
  expect(records.inLifecycle("Scout")).toEqual([]);
  recent = [{ id: "Scout", agentId: "Scout", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(record).ended, true);
}, 30_000);

test("an exit without a session file lands on the one record in the lifecycle set, not on the live lead's record with the id", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-nofile", "nofile-a");
  await app.switchSession(`${app.sid}-nofile`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-nofile", "nofile-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-nofile", status: "completed", sessionFile: two.sessionFile });
  expect(records.inLifecycle("Parser-nofile")).toEqual([one.record]);
  const ended = describeRecord(two.record).ended;
  await app.emit("task:subagent:lifecycle", { id: "Parser-nofile", status: "failed" });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(ended);
  expect(records.inLifecycle("Parser-nofile")).toEqual([]);
}, 30_000);

test("an exit without a session file, with several records in the lifecycle set, is applied to none and removes none while the others may still run", async () => {
  const log = path.join(mkdtempSync(path.join(os.tmpdir(), "omp-debug-")), "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  const app = host();
  try {
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const one = await spawnAs(app, "Parser-several", "several-a");
    await app.switchSession(`${app.sid}-several`);
    await app.init(["Implement another gizmo"]);
    const two = await spawnAs(app, "Parser-several", "several-b");
    await app.emit("task:subagent:lifecycle", { id: "Parser-several", status: "completed" });
    await eventually(async () => /lifecycle exit for Parser-several without a session file held: 2 records/.test(existsSync(log) ? readFileSync(log, "utf8") : ""), true);
    expect(describeRecord(one.record).ended).toBe(false);
    expect(describeRecord(two.record).ended).toBe(false);
    expect(records.inLifecycle("Parser-several")).toHaveLength(2);
  } finally { delete process.env.KATA_OMP_DEBUG; }
}, 30_000);

test("two subagents without a session file that share an id both leave the lifecycle set once both have exited", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-pair", "pair-a");
  await app.switchSession(`${app.sid}-pair`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-pair", "pair-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-pair", status: "completed" });
  expect(records.inLifecycle("Parser-pair")).toHaveLength(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-pair", status: "completed" });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-pair")).toEqual([]);
}, 30_000);

test("a file-less exit never ends the still-running one of two subagents sharing an id, even after the other has an exit with its file", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-pending", "pending-a");
  await app.switchSession(`${app.sid}-pending`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-pending", "pending-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-pending", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(describeRecord(two.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-pending")).toHaveLength(2);
  // One record's own exit, with its file: the earlier file-less exit can only have been the other's.
  await app.emit("task:subagent:lifecycle", { id: "Parser-pending", status: "completed", sessionFile: one.sessionFile });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-pending")).toEqual([]);
}, 30_000);

test("a completed job ends neither of two old sessions' records sharing its id until both jobs ended, then both, though the live session has a finished record with the id", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-jobs", "jobs-a");
  await app.switchSession(`${app.sid}-jobs`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-jobs", "jobs-b");
  await app.switchSession(`${app.sid}-jobs-third`);
  await app.init(["Implement a third gizmo"]);
  // The live session's twin has finished: no live-lead record with the id is running, so the old records are the row's.
  const live = await spawnAs(app, "Parser-jobs", "jobs-c");
  await app.emit("task:subagent:lifecycle", { id: "Parser-jobs", status: "completed", sessionFile: live.sessionFile });
  await eventually(async () => describeRecord(live.record).ended, true);
  // omp gives a second job of one agent a suffixed id.
  const job = { id: "Parser-jobs", agentId: "Parser-jobs", type: "task", status: "completed" }, second = { ...job, id: "Parser-jobs-2" };
  recent = [{ ...job, endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(describeRecord(two.record).ended).toBe(false);
  recent = [{ ...job, endTime: Date.now() }, { ...second, status: "failed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-jobs")).toEqual([]);
}, 30_000);

test("a completed row of the live lead's finished twin does not end a revived old session's record with its id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Reviewer-owned", "owned-a");
  await launched(app, rows, "owned-a", "Reviewer-owned", "Reviewer-owned");
  // A's Reviewer left the lifecycle set without a settled exit, so the switch keeps its record.
  bus.exited("Reviewer-owned", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-owned`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Reviewer-owned", "owned-b");
  await launched(app, rows, "owned-b", "Reviewer-owned-2", "Reviewer-owned");
  await app.emit("task:subagent:lifecycle", { id: "Reviewer-owned", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // A's Reviewer is revived; its lifecycle exit is missed.
  bus.started("Reviewer-owned", describeRecord(one.record).sessionId);
  expect(records.inLifecycle("Reviewer-owned", describeRecord(one.record).sessionId)[0]).toBe(one.record);
  // Only the live twin's job settled: its row is the live session's, whatever record is running.
  settleJob(rows, "Reviewer-owned-2", "Reviewer-owned");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(records.inLifecycle("Reviewer-owned")).toEqual([one.record]);
  // The revived record's own job settles: that row ends it.
  settleJob(rows, "Reviewer-owned", "Reviewer-owned");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Reviewer-owned").length, 0);
}, 30_000);

test("a job id omp reuses for another session's job is that session's alone: the earlier session's revived record is not ended by it", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser", "reuse-a");
  await launched(app, rows, "reuse-a", "Parser", "Parser");
  // A's job settles and is evicted by the switch; A's record left the lifecycle set without a settled exit.
  rows.running = [];
  bus.exited("Parser", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-reuse`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser", "reuse-b");
  // omp hands the freed id to B's job.
  await launched(app, rows, "reuse-b", "Parser", "Parser");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // A's record is revived with no job row.
  bus.started("Parser", describeRecord(one.record).sessionId);
  expect(records.inLifecycle("Parser", describeRecord(one.record).sessionId)[0]).toBe(one.record);
  settleJob(rows, "Parser", "Parser");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
}, 30_000);

test("a mixed call's returned id that omp never registered is not recorded and does not take another session's row", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-nr", "never-a");
  await launched(app, rows, "never-a", "Parser-nr", "Parser-nr");
  bus.exited("Parser-nr", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-never`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-nr", "never-b");
  // Every async spawn of B's call failed to register; the result still names the agent id, which A's running job holds.
  await app.event("tool_result", { toolName: "task", toolCallId: "never-b", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-nr", type: "task" }, progress: [{ id: "Parser-nr" }] } });
  // A's record is revived with its job still running; the job settles.
  bus.started("Parser-nr", describeRecord(one.record).sessionId);
  settleJob(rows, "Parser-nr", "Parser-nr");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-nr").filter(r => r !== two.record).length, 0);
  expect(records.inLifecycle("Parser-nr")).toEqual([two.record]);
}, 30_000);

test("a wake job that reuses an evicted id is unknown and ends the live session's revived record, whichever session held the id before", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-wr", "wake-reuse-a");
  await launched(app, rows, "wake-reuse-a", "Parser-wr", "Parser-wr");
  // A's job settles and is evicted by the switch.
  rows.running = [];
  bus.exited("Parser-wr", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-wake-reuse`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-wr", "wake-reuse-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-wr", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // B's record is revived by a wake, which registers a job under the freed id; no task call of any session returned it.
  bus.started("Parser-wr", describeRecord(two.record).sessionId);
  expect(records.inLifecycle("Parser-wr", describeRecord(two.record).sessionId)[0]).toBe(two.record);
  rows.recent.push({ id: "Parser-wr", agentId: "Parser-wr", type: "task", status: "completed", startTime: nextStart(), endTime: Date.now() + 60_000 });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-wr").length, 0);
}, 30_000);

test("a mixed task call, one spawn failed inline, records the job ids of the jobs it started", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-mixed", "mixed-a");
  rows.running.push({ id: "Parser-mixed", agentId: "Parser-mixed", type: "task", status: "running", startTime: nextStart() });
  // A mixed call: one spawn failed inline (isError) beside the async job it started.
  await app.event("tool_result", { toolName: "task", toolCallId: "mixed-a", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-mixed", type: "task" }, progress: [{ id: "Parser-mixed" }] } });
  expect([...bus.jobOwners(rows.running[0])!]).toHaveLength(1);
  await app.switchSession(`${app.sid}-mixed`);
  settleJob(rows, "Parser-mixed", "Parser-mixed");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("a mixed task call whose job settled while its spawn ran does not end another session's revived record with the id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-mset", "mset-a");
  await launched(app, rows, "mset-a", "Parser-mset", "Parser-mset");
  // A's job settles and is evicted by the switch; A's record left the lifecycle set without a settled exit.
  rows.running = [];
  bus.exited("Parser-mset", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-mset`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-mset", "mset-b");
  // A's record is revived; B's call registered a job under the freed id and it settled before the result arrived.
  await app.emit("task:subagent:lifecycle", { id: "Parser-mset", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  bus.started("Parser-mset", describeRecord(one.record).sessionId);
  rows.recent.push({ id: "Parser-mset", agentId: "Parser-mset", type: "task", status: "completed", startTime: nextStart(), endTime: Date.now() + 60_000 });
  await app.event("tool_result", { toolName: "task", toolCallId: "mset-b", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-mset", type: "task" }, progress: [{ id: "Parser-mset" }] } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
}, 30_000);

test("a task call that started several jobs records every id of jobIds", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await spawnAs(app, "Parser-multi", "multi-a");
  for (const id of ["Parser-multi", "Parser-multi-2", "Reviewer-multi"]) rows.running.push({ id, agentId: id, type: "task", status: "running", startTime: nextStart() });
  await app.event("tool_result", { toolName: "task", toolCallId: "multi-a", isError: false, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-multi", jobIds: ["Parser-multi", "Parser-multi-2", "Reviewer-multi"], type: "task" }, progress: [{ id: "Parser-multi" }, { id: "Reviewer-multi" }] } });
  for (const row of rows.running) expect(bus.jobOwners(row)?.size).toBe(1);
  expect(bus.jobOwners({ id: "Parser-multi-3", startTime: nextStart() })).toBeUndefined();
}, 30_000);

test("two settled rows naming one old session's record end it once; the second row does not queue an exit", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-rows", "rows-a");
  await app.switchSession(`${app.sid}-rows`);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  const job = { id: "Parser-rows", agentId: "Parser-rows", type: "task", status: "completed" };
  recent = [{ ...job, endTime: Date.now() }, { ...job, id: "Parser-rows-2", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-rows").length === 0, true);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect((one.record as any).queuedExit).toBeUndefined();
}, 30_000);

test("the job ends of several old sessions' subagents sharing an id end each record once, not again for the id's second job row", async () => {
  const app = host({ snapshot: () => ({ running: [], recent }) });
  let recent: any[] = [];
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-twice", "twice-a");
  await app.switchSession(`${app.sid}-twice`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-twice", "twice-b");
  await app.switchSession(`${app.sid}-twice-third`);
  // Teammates idle after a completed exit, and an exit applied to one already exited is queued behind it.
  for (const r of [one.record, two.record] as any[]) { r.isTeammate = true; r.state = "assigned"; }
  const job = { id: "Parser-twice", agentId: "Parser-twice", type: "task", status: "completed" };
  recent = [{ ...job, endTime: Date.now() }, { ...job, id: "Parser-twice-2", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-twice").length === 0, true);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect((one.record as any).queuedExit).toBeUndefined();
  expect((two.record as any).queuedExit).toBeUndefined();
}, 30_000);
