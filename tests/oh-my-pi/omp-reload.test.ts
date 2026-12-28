import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { eventually, withBound } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { records, resetBus } from "../../plugins/oh-my-pi/src/worker-bus";
import { sessionKey } from "../../plugins/oh-my-pi/src/session-file";
import { jobBoard, settleJob, text, v2Tickets } from "./v2-tickets-host";

// omp's /reload replaces the plugin's instance while the session and its subagents go on: the old one gets `session_shutdown` with
// `reason: "reload"` (the same for `/reload keep`), the new one a plain `session_start` over the same session.
const { scratch, cwd, kata, show, issue, host, launched } = v2Tickets();

type App = ReturnType<typeof host>;
type Rows = ReturnType<typeof jobBoard>;

// A lead whose plan parent is a ticket it claimed, so the session attends it: a session that ends flags it `needs-human`.
const lead = async (rows: Rows, items: string[]) => {
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const parent = await issue("Claimed ticket");
  await kata(["claim", parent, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${parent}` }, isError: false, details: { exitCode: 0 } });
  await app.call({ op: "init", items });
  await eventually(() => attention(parent), "ok");
  return Object.assign(app, { parent });
};

// A subagent the lead's task call started as a background job, working ticket `ref` and past its first tool.
async function spawn(app: App, rows: Rows, name: string, ref: string) {
  const sessionFile = `${scratch}/${app.sid}-${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name, task: `Work v2test#${ref} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: name, status: "started", sessionFile, parentToolCallId: name, index: 0 });
  await launched(app, rows, name, name, name);
  await host({ sessionFile, agent: { kind: "sub", id: name, parentId: app.ctx.agent.id } }).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  return { name, ref, sessionFile, record: () => records.at(sessionKey(sessionFile, cwd)) as any };
}
type Spawned = Awaited<ReturnType<typeof spawn>>;

/** The instance omp starts after it shut `app`'s down for a reload; `meanwhile` happens while neither listens. */
async function reload(app: App, rows: Rows, { meanwhile, jobs = true }: { meanwhile?: () => void; jobs?: boolean } = {}) {
  await app.event("session_shutdown", { type: "session_shutdown", reason: "reload" });
  meanwhile?.();
  const next = host({ sid: app.sid, entries: app.entries, snapshot: () => rows });
  if (!jobs) next.ctx.getAsyncJobSnapshot = undefined;
  await withBound(LIMITS, 10_000, () => next.event("session_start"));
  return next;
}

const attention = async (ref: string) => (await show(ref)).issue.metadata?.["work.attention"];
const reports = async (ref: string, report: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.body.includes(report)).length;

// Still the subagent's: not exited, its task in progress under its teammate, nothing flagged.
async function running(agent: Spawned) {
  expect(agent.record().exited).toBeUndefined();
  const { issue: task, labels } = await show(agent.ref);
  expect(task.metadata["todo.status"]).toBe("in_progress");
  expect(task.metadata.teammate).toBe(agent.record().teammate);
  expect(task.metadata["work.attention"]).not.toBe("needs-human");
  expect((labels ?? []).map((l: any) => l.label)).not.toContain("needs-review");
}

async function finish(app: App, rows: Rows, agent: Spawned, report: string) {
  await app.emit("task:subagent:event", { id: agent.name, sessionFile: agent.sessionFile, event: text(report) });
  settleJob(rows, agent.name, agent.name);
  await app.emit("task:subagent:lifecycle", { id: agent.name, status: "completed", sessionFile: agent.sessionFile });
  await eventually(() => reports(agent.ref, report), 1);
}

test("a /reload keeps two running subagents, their tasks and the plan parent's attention, and each report is posted once", async () => {
  const rows = jobBoard(), [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  const app = await lead(rows, [`v2test#${a}: write the parser`, `v2test#${b}: write the printer`, "Wire them up"]);
  const parser = await spawn(app, rows, "Parser", a), printer = await spawn(app, rows, "Printer", b);
  const next = await reload(app, rows);
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
  await running(printer);
  await finish(next, rows, parser, "the parser is written");
  await running(printer);
  await finish(next, rows, printer, "the printer is written");
  expect(await reports(a, "the parser is written")).toBe(1);
}, 60_000);

test("a subagent that ends while no instance listens is settled once, with the report its session file ends on", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  await app.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("still reading the grammar") });
  const assistant = (content: unknown[]) => JSON.stringify({ type: "message", message: { role: "assistant", content } });
  const next = await reload(app, rows, { meanwhile: () => {
    writeFileSync(parser.sessionFile, [JSON.stringify({ type: "session", id: "parser-session" }), assistant([{ type: "text", text: "still reading the grammar" }]),
      assistant([{ type: "toolCall", id: "y", name: "yield", arguments: { data: "the parser is written" } }]), ""].join("\n"));
    settleJob(rows, "Parser", "Parser");
  } });
  await eventually(() => reports(a, "the parser is written"), 1);
  expect(parser.record().exited).toBe("completed");
  expect(await reports(a, "still reading the grammar")).toBe(0);
  // A later sync and the lost exit arriving late add nothing.
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: parser.sessionFile });
  await next.call({ op: "append", items: ["Another step"] });
  expect(await reports(a, "the parser is written")).toBe(1);
}, 60_000);

test("a subagent idle after its run when /reload comes is not reported again, and a message wakes the same record", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  await finish(app, rows, parser, "the parser is written");
  const next = await reload(app, rows);
  expect(await attention(app.parent)).toBe("ok");
  const record = parser.record(), teammate = record.teammate;
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile: parser.sessionFile, parentToolCallId: "Parser", index: 0 });
  await eventually(async () => parser.record().exited, undefined);
  expect(parser.record().teammate).toBe(teammate);
  expect(await reports(a, "the parser is written")).toBe(1);
}, 60_000);

test("a spawn whose subagent starts only after the /reload still binds by its task call's text", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "queued", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const next = await reload(app, rows);
  const sessionFile = `${scratch}/${app.sid}-queued.jsonl`;
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "queued", index: 0 });
  await eventually(async () => (await show(a)).issue.metadata?.teammate, (records.at(sessionKey(sessionFile, cwd)) as any).teammate);
  expect((await show(a)).issue.metadata["todo.status"]).toBe("in_progress");
}, 60_000);

test("after a /reload, another session's ended job of the same agent name does not end this lead's running subagent", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  const other = host({ snapshot: () => rows });
  await other.event("session_start");
  await launched(other, rows, "other-call", "Parser-2", "Parser");
  const next = await reload(app, rows, { meanwhile: () => settleJob(rows, "Parser-2", "Parser") });
  await next.event("agent_end");
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
}, 60_000);

test("a /reload on an omp whose context lists no async jobs keeps the running subagent", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  const next = await reload(app, rows, { jobs: false });
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the parser is written") });
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: parser.sessionFile });
  await eventually(() => reports(a, "the parser is written"), 1);
}, 60_000);

test("the modules omp evaluates again for a /reload see the records the running subagents' instances hold", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  const again = "../../plugins/oh-my-pi/src/worker-bus.ts?reloaded";
  const copy: typeof import("../../plugins/oh-my-pi/src/worker-bus") = await import(again);
  expect(copy.records).not.toBe(records);
  expect(copy.records.at(sessionKey(parser.sessionFile, cwd))).toBe(parser.record());
}, 60_000);

test("a subagent still running when the process is killed is aborted at the resume, as before", async () => {
  const rows = jobBoard(), a = await issue("Ticket A");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", a);
  resetBus();
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await withBound(LIMITS, 10_000, () => resumed.event("session_start"));
  await eventually(async () => parser.record().exited, "aborted");
}, 60_000);

test("a shutdown that is not a reload, with a reason or without one, still ends the session", async () => {
  for (const reason of ["shutdown", undefined]) {
    const rows = jobBoard(), a = await issue("Ticket A");
    const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"]);
    await spawn(app, rows, "Parser", a);
    await app.event("session_shutdown", { type: "session_shutdown", reason });
    await eventually(() => attention(app.parent), "needs-human");
  }
}, 60_000);
