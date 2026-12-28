import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker, BroadcastChannel } from "node:worker_threads";
import { eventually, holdKata, withBound } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import { setPluginSettings } from "./omp-host";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import * as bus from "../../plugins/oh-my-pi/src/worker-bus";
import { records, resetBus } from "../../plugins/oh-my-pi/src/worker-bus";
import { sessionKey } from "../../plugins/oh-my-pi/src/session-file";
import { jobBoard, nextStart, settleJob, text, v2Tickets } from "./v2-tickets-host";

// omp's /reload replaces the plugin's instance while the session and its subagents go on: the old one gets `session_shutdown` with
// `reason: "reload"` (the same for `/reload keep`), the new one a plain `session_start` over the same session, from modules evaluated again.
const { scratch, cwd, kata, show, issue, host, launched, sweptClaim } = v2Tickets();

type App = ReturnType<typeof host> & { parent: string };
type Rows = ReturnType<typeof jobBoard>;
type Options = NonNullable<Parameters<typeof host>[0]>;

let generation = 0;
// The plugin's modules once more, as omp evaluates them for a reload: a folder of their own, so none is shared with an earlier copy.
async function copy(): Promise<Options["adapter"]> {
  const to = path.join(scratch, `generation-${++generation}`), from = path.join(import.meta.dir, "../../plugins/oh-my-pi");
  for (const folder of ["src", "core"]) cpSync(path.join(from, folder), path.join(to, folder), { recursive: true });
  cpSync(path.join(from, "package.json"), path.join(to, "package.json"));
  return (await import(path.join(to, "src/kata.ts"))).default;
}

// A lead whose plan parent is a ticket it claimed, so the session attends it: a session that ends flags it `needs-human`.
const lead = async (rows: Rows, items: string[], options: Options = {}): Promise<App> => {
  const app = host({ snapshot: () => rows, ...options });
  await app.event("session_start");
  const parent = await issue("Claimed ticket");
  await kata(["claim", parent, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${parent}` }, isError: false, details: { exitCode: 0 } });
  await app.call({ op: "init", items });
  await eventually(() => attention(parent), "ok");
  return Object.assign(app, { parent });
};

// Where omp writes a subagent's session file: beside the lead's, in a folder of its name.
const fileOf = (app: ReturnType<typeof host>, name: string) => {
  const folder = app.ctx.sessionManager.getSessionFile().slice(0, -".jsonl".length);
  mkdirSync(folder, { recursive: true });
  return path.join(folder, `${name}.jsonl`);
};
const at = () => new Date(nextStart()).toISOString();
const entry = (role: string, content: unknown[], stopReason = "stop") => ({ type: "message", timestamp: at(), message: { role, content, stopReason } });
const said = (value: string) => entry("assistant", [{ type: "text", text: value }]);
const yielded = (value: string) => entry("assistant", [{ type: "toolCall", id: "y", name: "yield", arguments: { data: value } }], "toolUse");
const calling = () => entry("assistant", [{ type: "toolCall", id: "r", name: "read", arguments: { path: "README.md" } }], "toolUse");
const write = (file: string, ...entries: object[]) => writeFileSync(file, [{ type: "session", id: path.basename(file) }, ...entries].map(line => JSON.stringify(line)).join("\n") + "\n");

const call = (app: ReturnType<typeof host>, id: string, tasks: { name: string; ref: string }[]) =>
  app.event("tool_call", { toolName: "task", toolCallId: id, input: { tasks: tasks.map(t => ({ name: t.name, task: `Work v2test#${t.ref} and report back.` })) } });
const started = (app: ReturnType<typeof host>, name: string, sessionFile: string, parentToolCallId = name, index = 0) =>
  app.emit("task:subagent:lifecycle", { id: name, status: "started", sessionFile, parentToolCallId, index });
const firstTool = (app: ReturnType<typeof host>, name: string, sessionFile: string) =>
  host({ sessionFile, agent: { kind: "sub", id: name, parentId: app.ctx.agent.id } }).event("tool_call", { toolName: "read", input: { path: "README.md" } });

// A subagent the lead's task call started as a background job, working ticket `ref` and past its first tool.
async function spawn(app: ReturnType<typeof host>, rows: Rows, name: string, ref: string, { tool = true } = {}) {
  const sessionFile = fileOf(app, name);
  await call(app, name, [{ name, ref }]);
  await started(app, name, sessionFile);
  await launched(app, rows, name, name, name);
  if (tool) await firstTool(app, name, sessionFile);
  return { name, ref, sessionFile, record: () => records.at(sessionKey(sessionFile, cwd)) as any };
}
type Spawned = Awaited<ReturnType<typeof spawn>>;

const shutDown = (app: ReturnType<typeof host>, reason = "reload") => app.event("session_shutdown", { type: "session_shutdown", reason });
const successor = async (app: ReturnType<typeof host>, rows: Rows, options: Options = {}) =>
  host({ sid: app.sid, entries: app.entries, snapshot: () => rows, adapter: await copy(), ...options });
const start = (app: ReturnType<typeof host>) => withBound(LIMITS, 10_000, () => app.event("session_start"));

/** The instance omp starts after it shut `app`'s down for a reload; `meanwhile` happens while neither listens. */
async function reload(app: App, rows: Rows, { meanwhile, jobs = true }: { meanwhile?: () => unknown; jobs?: boolean } = {}): Promise<App> {
  await shutDown(app);
  await meanwhile?.();
  const next = await successor(app, rows);
  if (!jobs) next.ctx.getAsyncJobSnapshot = undefined;
  await start(next);
  return Object.assign(next, { parent: app.parent });
}

const attention = async (ref: string) => (await show(ref)).issue.metadata?.["work.attention"];
const reports = async (ref: string, report: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.body.includes(report)).length;

// Kata answers nothing, for the hosts built with `before`, between `hold` and `release`.
function gate() {
  let held: Promise<void> | undefined, open = () => {};
  return {
    before: async (args: string[]) => { if (args[0] !== "agent-hook") await held; return undefined; },
    hold() { held = new Promise<void>(resolve => { open = () => { held = undefined; resolve(); }; }); },
    release: () => open(),
  };
}

// Still the subagent's: not exited, its task in progress under its teammate, nothing flagged.
async function running(agent: Spawned) {
  expect(agent.record().exited).toBeUndefined();
  const { issue: task, labels } = await show(agent.ref);
  expect(task.metadata["todo.status"]).toBe("in_progress");
  expect(task.metadata.teammate).toBe(agent.record().teammate);
  expect(task.metadata["work.attention"]).not.toBe("needs-human");
  expect((labels ?? []).map((l: any) => l.label)).not.toContain("needs-review");
}

const complete = async (app: ReturnType<typeof host>, rows: Rows, agent: { name: string; sessionFile: string }, status = "completed") => {
  settleJob(rows, agent.name, agent.name, status);
  await app.emit("task:subagent:lifecycle", { id: agent.name, status, sessionFile: agent.sessionFile });
};
async function finish(app: ReturnType<typeof host>, rows: Rows, agent: Spawned, report: string) {
  await app.emit("task:subagent:event", { id: agent.name, sessionFile: agent.sessionFile, event: text(report) });
  await complete(app, rows, agent);
  await eventually(() => reports(agent.ref, report), 1);
}

async function planned(...titles: string[]) {
  const rows = jobBoard(), tickets: string[] = [];
  for (const title of titles) tickets.push(await issue(title));
  const app = await lead(rows, [...tickets.map((ref, i) => `v2test#${ref}: ${titles[i]}`), "Wire it up"]);
  return { rows, app, tickets };
}

test("a /reload keeps two running subagents, their tasks and the plan parent's attention, and each report is posted once", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!), printer = await spawn(app, rows, "Printer", b!);
  const next = await reload(app, rows);
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
  await running(printer);
  await finish(next, rows, parser, "the parser is written");
  await running(printer);
  await finish(next, rows, printer, "the printer is written");
  expect(await reports(a!, "the parser is written")).toBe(1);
}, 60_000);

test("a report that falls in the gap is read from the session file when the run's end comes after it", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!), printer = await spawn(app, rows, "Printer", b!);
  const next = await reload(app, rows, { meanwhile: async () => {
    // omp disposes the replaced instance's listeners only once its shutdown returns: it can still hear an earlier turn.
    await app.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("still reading the grammar") });
    write(parser.sessionFile, said("still reading the grammar"), yielded("the parser is written"));
    write(printer.sessionFile, yielded("the printer is written"));
  } });
  // The parser's end arrives as its event, the printer's only as a job the next sync reads.
  await complete(next, rows, parser);
  settleJob(rows, "Printer", "Printer");
  await next.event("agent_end");
  await eventually(() => reports(a!, "the parser is written"), 1);
  await eventually(() => reports(b!, "the printer is written"), 1);
}, 60_000);

test("a subagent that ends while no instance listens is settled once, with the report its session file ends on", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await app.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("still reading the grammar") });
  const next = await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, said("still reading the grammar"), yielded("the parser is written"));
    settleJob(rows, "Parser", "Parser");
  } });
  await eventually(() => reports(a!, "the parser is written"), 1);
  expect(parser.record().exited).toBe("completed");
  expect(await reports(a!, "still reading the grammar")).toBe(0);
  // A later sync and the lost exit arriving late add nothing.
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: parser.sessionFile });
  await next.call({ op: "append", items: ["Another step"] });
  expect(await reports(a!, "the parser is written")).toBe(1);
}, 60_000);

test("a woken run that ends in the gap before it says anything does not post the run before it again", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  const first = yielded("the parser is written");
  await finish(app, rows, parser, "the parser is written");
  rows.recent.length = 0;
  rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() });
  await started(app, "Parser", parser.sessionFile);
  const next = await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, first, { type: "custom_message", timestamp: at(), customType: "irc:incoming", content: "one more thing" });
    settleJob(rows, "Parser", "Parser", "failed");
  } });
  await eventually(async () => parser.record().exited, "failed");
  // A todo call runs behind the exit's settle in the lead's queue.
  await next.call({ op: "append", items: ["Another step"] });
  expect(await reports(a!, "the parser is written")).toBe(1);
}, 60_000);

test("a queued spawn that starts in the gap is assigned and reported like any other", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  await call(app, "queued", [{ name: "Parser", ref: a! }]);
  await launched(app, rows, "queued", "Parser", "Parser");
  const sessionFile = fileOf(app, "Parser");
  const next = await reload(app, rows, { meanwhile: () => write(sessionFile) });
  const record = () => records.at(sessionKey(sessionFile, cwd)) as any;
  expect(record()?.exited).toBeUndefined();
  await eventually(async () => (await show(a!)).issue.metadata?.teammate, record().teammate);
  await finish(next, rows, { name: "Parser", ref: a!, sessionFile, record }, "the parser is written");
}, 60_000);

test("an idle subagent woken in the gap runs again, and its next report is posted once", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  const teammate = parser.record().teammate;
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => { rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() }); } });
  await eventually(async () => parser.record().exited, undefined);
  expect(parser.record().teammate).toBe(teammate);
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the errors are handled too") });
  await complete(next, rows, parser);
  await eventually(() => reports(a!, "the errors are handled too"), 1);
  expect(await reports(a!, "the parser is written")).toBe(1);
}, 60_000);

test("a run that starts or wakes in the gap and reports there keeps that report when its end comes later", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const printer = await spawn(app, rows, "Printer", b!);
  await finish(app, rows, printer, "the printer is written");
  await call(app, "queued", [{ name: "Parser", ref: a! }]);
  await launched(app, rows, "queued", "Parser", "Parser");
  const sessionFile = fileOf(app, "Parser");
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => {
    write(sessionFile, yielded("the parser is written"));
    rows.running.push({ id: "Printer", agentId: "Printer", type: "task", status: "running", startTime: nextStart() });
    write(printer.sessionFile, yielded("the printer is written"), entry("user", [{ type: "text", text: "and the errors" }]), yielded("the errors are handled too"));
  } });
  await complete(next, rows, { name: "Parser", sessionFile });
  await complete(next, rows, printer);
  await eventually(() => reports(a!, "the parser is written"), 1);
  await eventually(() => reports(b!, "the errors are handled too"), 1);
}, 60_000);

test("a turn omp made no job for is caught up from the session file: posted once it ended, running while it has not", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!), printer = await spawn(app, rows, "Printer", b!);
  await finish(app, rows, parser, "the parser is written");
  await finish(app, rows, printer, "the printer is written");
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, said("the errors are handled too"));
    write(printer.sessionFile, calling());
  } });
  await eventually(() => reports(a!, "the errors are handled too"), 1);
  await eventually(async () => printer.record().exited, undefined);
  await next.emit("task:subagent:event", { id: "Printer", sessionFile: printer.sessionFile, event: text("the printer handles tabs") });
  await next.emit("task:subagent:lifecycle", { id: "Printer", status: "completed", sessionFile: printer.sessionFile });
  await eventually(() => reports(b!, "the printer handles tabs"), 1);
}, 60_000);

test("a delegate restored by a resume and woken in the gap runs again", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  resetBus();
  rows.recent.length = 0;
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries), snapshot: () => rows });
  await start(resumed);
  await resumed.call({ op: "append", items: ["Another step"] });
  expect(parser.record().exited).toBe("completed");
  const next = await reload(Object.assign(resumed, { parent: app.parent }), rows, { meanwhile: () => { rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() }); } });
  await eventually(async () => parser.record().exited, undefined);
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the errors are handled too") });
  await complete(next, rows, parser);
  await eventually(() => reports(a!, "the errors are handled too"), 1);
}, 60_000);

test("a run whose settle never ran and that is woken in the gap is not handed back while it works", async () => {
  let down = false;
  const rows = jobBoard(), a = await issue("write the parser"), before = () => down ? daemonUnavailable() : undefined;
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before });
  const parser = await spawn(app, rows, "Parser", a);
  await app.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the parser is written") });
  down = true;
  await complete(app, rows, parser);
  rows.recent.length = 0;
  await shutDown(app);
  rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() });
  const next = await successor(app, rows, { before });
  await start(next);
  down = false;
  // A todo call runs behind whatever the take-over queued.
  await next.call({ op: "append", items: ["Another step"] });
  expect(parser.record().exited).toBeUndefined();
  expect((await show(a)).issue.metadata["todo.status"]).toBe("in_progress");
}, 60_000);

test("a follow-up's marks still to be taken off when the next instance takes over are taken off by it", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  const parser = await spawn(app, rows, "Parser", a!);
  const marked = async () => ((await show(a!)).labels ?? []).some((l: any) => l.label === "needs-review");
  await complete(app, rows, parser, "failed");
  await eventually(marked, true);
  await started(app, "Parser", parser.sessionFile);
  await app.call({ op: "append", items: ["Another step"] });
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  const tool = firstTool(app, "Parser", parser.sessionFile);
  const late = shutDown(app);
  await start(await successor(app, rows, { entries: structuredClone(app.entries) }));
  held.release();
  await Promise.all([busy, late, tool]);
  await eventually(marked, false);
}, 60_000);

test("a claim whose step was still queued when the next instance took over is made by it", async () => {
  const held = gate(), rows = jobBoard();
  const app = host({ snapshot: () => rows, before: held.before });
  await app.event("session_start");
  await app.bound();
  const ticket = await issue("Claimed ticket");
  await kata(["claim", ticket, "--json"]);
  held.hold();
  const busy = app.commands.get("kata").handler("refresh", app.ctx);
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: structuredClone(app.entries) });
  await start(next);
  held.release();
  await Promise.all([busy, late]);
  await next.call({ op: "init", items: ["write the parser"] });
  await eventually(async () => (await show(ticket)).children?.length ?? 0, 1);
}, 60_000);

test("a /reload keeps the reservation of a queued spawn, also one of a call whose other spawn started, and it binds when it starts", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  await call(app, "batch", [{ name: "Parser", ref: a! }, { name: "Printer", ref: b! }]);
  await started(app, "Parser", fileOf(app, "Parser"), "batch");
  await launched(app, rows, "batch", "Parser", "Parser");
  rows.running.push({ id: "Printer", agentId: "Printer", type: "task", status: "running", startTime: nextStart() });
  await app.event("tool_result", { toolName: "task", toolCallId: "batch", isError: false, input: {}, content: [], details: { async: { state: "running", jobId: "Parser", jobIds: ["Parser", "Printer"], type: "task" }, progress: [{ index: 0, id: "Parser" }, { index: 1, id: "Printer" }] } });
  const next = await reload(app, rows);
  expect((await call(next, "again", [{ name: "Second", ref: b! }]))?.block).toBe(true);
  const sessionFile = fileOf(next, "Printer");
  await started(next, "Printer", sessionFile, "batch", 1);
  await eventually(async () => (await show(b!)).issue.metadata?.teammate, (records.at(sessionKey(sessionFile, cwd)) as any).teammate);
}, 60_000);

test("a run omp no longer lists after the /reload is ended by the yield its session file ends on, and is kept without one", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!), printer = await spawn(app, rows, "Printer", b!);
  await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, yielded("the parser is written"));
    write(printer.sessionFile, said("still printing"));
    rows.running.length = 0;
  } });
  await eventually(() => reports(a!, "the parser is written"), 1);
  expect(parser.record().exited).toBe("completed");
  expect(printer.record().exited).toBeUndefined();
}, 60_000);

test("a shutdown still running when the next instance starts hands nothing over, saves nothing and starts no queued work", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  held.hold();
  // A todo call whose mirror is at Kata, one queued behind it, and the shutdown omp stops waiting for after 2 s.
  const first = app.call({ op: "append", items: ["In flight"] }), second = app.call({ op: "append", items: ["Still queued"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: structuredClone(app.entries) });
  await start(next);
  // The plugin's own entries: the fake omp adds its tool results to the branch too.
  const saved = () => app.entries.filter((e: any) => e.type === "custom").length, before = saved();
  held.release();
  await Promise.all([first, second, late]);
  expect(saved()).toBe(before);
  const titles = (await kata(["list", "--all", "--status", "all", "--limit", "0", "--json"])).issues.map((i: any) => i.title);
  expect(titles).not.toContain("Still queued");
  await next.switchSession(`${app.sid}-next`);
  await eventually(() => attention(app.parent), "needs-human");
}, 60_000);

test("a quit that reaches the replaced instance while its reload shutdown still runs ends the session", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  await call(app, "queued", [{ name: "Parser", ref: a }]);
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  const reloading = shutDown(app), quit = shutDown(app, "shutdown");
  // Ended without an answer from Kata, so within the little time omp gives a quit.
  await eventually(() => attention(app.parent), "needs-human");
  held.release();
  await Promise.all([busy, reloading, quit]);
  expect(await attention(app.parent)).toBe("needs-human");
}, 60_000);

test("a quit that reaches the next instance before its session_start ends the session", async () => {
  const { rows, app } = await planned("write the parser");
  await shutDown(app);
  const next = await successor(app, rows);
  await shutDown(next, "shutdown");
  await eventually(() => attention(app.parent), "needs-human");
}, 60_000);

test("a quit of the next instance ends the attention before Kata answers it", async () => {
  const held = gate(), { rows, app, tickets: [a] } = await planned("write the parser");
  await call(app, "queued", [{ name: "Parser", ref: a! }]);
  await shutDown(app);
  const next = await successor(app, rows, { before: held.before });
  held.hold();
  const quit = shutDown(next, "shutdown");
  await eventually(() => attention(app.parent), "needs-human");
  held.release();
  await quit;
}, 60_000);

test("a quit while the next instance's session_start still reads its settings ends the session", async () => {
  const { rows, app } = await planned("write the parser");
  await shutDown(app);
  const next = await successor(app, rows);
  const read = Promise.withResolvers<Record<string, unknown>>();
  let asked = false;
  setPluginSettings(() => { asked = true; return read.promise; });
  try {
    const starting = next.event("session_start");
    await eventually(async () => asked, true);
    setPluginSettings(() => ({}));
    await shutDown(next, "shutdown");
    await eventually(() => attention(app.parent), "needs-human");
    read.resolve({});
    await starting;
    expect(await attention(app.parent)).toBe("needs-human");
  } finally { read.resolve({}); setPluginSettings(() => ({})); }
}, 60_000);

test("two /reloads in a row and a quit leave what one instance would", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!);
  await call(app, "queued", [{ name: "Printer", ref: b! }]);
  const third = await reload(await reload(app, rows), rows);
  await running(parser);
  expect(await attention(app.parent)).toBe("ok");
  expect((await call(third, "again", [{ name: "Second", ref: b! }]))?.block).toBe(true);
  await shutDown(third, "shutdown");
  await eventually(() => attention(app.parent), "needs-human");
}, 60_000);

test("a hand-over no instance took in time is not used by a later start of the plugin", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await shutDown(app);
  (bus.sessionState(app.sid) as { handOver: { at: number } }).handOver.at -= 3_600_000;
  await start(await successor(app, rows));
  // An ordinary start over the saved session: its delegates are the saved ones, and none of them is taken as running.
  await eventually(async () => parser.record()?.exited, "aborted");
}, 60_000);

test("a ticket the session attended is ended with it also after a hand-over left too long", async () => {
  const { rows, app } = await planned("write the parser");
  const other = await issue("Second claimed ticket");
  await kata(["claim", other, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${other}` }, isError: false, details: { exitCode: 0 } });
  await eventually(() => attention(other), "ok");
  await shutDown(app);
  (bus.sessionState(app.sid) as { handOver: { at: number } }).handOver.at -= 3_600_000;
  const next = await successor(app, rows);
  await start(next);
  await shutDown(next, "shutdown");
  await eventually(() => attention(other), "needs-human");
}, 60_000);

test("exits without a session file that are placed together still read each report", async () => {
  // Records of earlier tests with the same id would count among those still to exit.
  resetBus();
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  // Two records with one id: the lead's before a /new, and one of the session after it.
  const spawned = async (callId: string, ref: string) => {
    const sessionFile = `${scratch}/${app.sid}-${callId}.jsonl`;
    await call(app, callId, [{ name: "Parser", ref }]);
    await started(app, "Parser", sessionFile, callId);
    await firstTool(app, "Parser", sessionFile);
    return sessionFile;
  };
  const first = app.sid!, one = await spawned("one", a!);
  await app.switchSession(`${first}-next`);
  await app.call({ op: "init", items: [`v2test#${b}: write the printer`] });
  const two = await spawned("two", b!);
  const next = await reload(app, rows, { meanwhile: () => { write(one, yielded("the parser is written")); write(two, yielded("the printer is written")); } });
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed" });
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed" });
  await eventually(() => reports(b!, "the printer is written"), 1);
  await next.switchSession(first, { resume: true });
  await next.call({ op: "append", items: ["Another step"] });
  await eventually(() => reports(a!, "the parser is written"), 1);
}, 60_000);

test("a released lead is not registered again by a later take-over", () => {
  resetBus();
  const was = Symbol(), now = Symbol();
  bus.registerLead("released", {} as bus.DelegateEvents, () => undefined, was);
  bus.releaseLead("released");
  bus.moveLeads(was, {} as bus.DelegateEvents, () => undefined, now);
  expect(bus.leadDelegates("released")).toBeUndefined();
});

test("what a subagent of a session left by /new does after a /reload is still kept in that session's file", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "omp-reload-left-")), saved = process.env.PLUGIN_DATA;
  process.env.PLUGIN_DATA = data;
  try {
    const { rows, app, tickets: [a] } = await planned("write the parser");
    const parser = await spawn(app, rows, "Parser", a!, { tool: false });
    const first = app.sid!, file = path.join(data, "left", `${first}.json`);
    await app.switchSession(`${first}-next`);
    // The subagent's instance is from before the reload, as in omp: it evaluates the plugin's modules again only for the main session.
    const sub = host({ sessionFile: parser.sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });
    await reload(app, rows);
    await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    await eventually(async () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")).records.some((r: any) => r.ranTool), true);
  } finally {
    if (saved === undefined) delete process.env.PLUGIN_DATA; else process.env.PLUGIN_DATA = saved;
    rmSync(data, { recursive: true, force: true });
  }
}, 60_000);

test("a session left by /new answers to the instance a /reload starts", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!, { tool: false });
  const first = app.sid!;
  await app.switchSession(`${first}-next`);
  const before = bus.leadDelegates(first);
  expect(before).toBeDefined();
  await reload(app, rows);
  expect(bus.leadDelegates(first)).not.toBe(before);
  await firstTool(app, "Parser", parser.sessionFile);
  await eventually(async () => parser.record().ranTool, true);
}, 60_000);

// A worker thread with two copies of the bus, as two isolated subagents on it have; it asks through the first one: the lead's refs, or the record its delegate's next use answers with.
async function askFromWorker(key: string, question = `await first.askRefs(${JSON.stringify(key)})`): Promise<unknown> {
  const script = path.join(scratch, `worker-${++generation}.ts`), module = path.join(import.meta.dir, "../../plugins/oh-my-pi/src/worker-bus.ts");
  writeFileSync(script, `
    import { parentPort } from "node:worker_threads";
    const first = await import(${JSON.stringify(module)}), second = await import(${JSON.stringify(`${module}?second`)});
    setInterval(() => {}, 1000);
    first.joinBus(console.error);
    second.joinBus(console.error);
    parentPort!.postMessage({ known: ${question} });
  `);
  const worker = new Worker(script);
  try { return await new Promise((resolve, reject) => { worker.once("message", message => resolve(message.known)); worker.once("error", reject); }); }
  finally { await worker.terminate(); }
}

function leadOnBus(key: string) {
  const known = { refs: [key] };
  bus.joinBus(() => undefined);
  bus.registerLead(key, {} as bus.DelegateEvents, () => known as any, Symbol());
  records.put({ id: "Parser", sessionId: key, leadSessionId: key, state: "started" } as any);
  return known;
}

test("two copies of the plugin on one worker thread both hear the answers", async () => {
  const known = leadOnBus("two-copies");
  expect(await askFromWorker("two-copies")).toEqual(known);
}, 30_000);

test("two copies of the plugin on one worker thread both hear the answer to a delegate's next use", async () => {
  bus.joinBus(() => undefined);
  const record = { id: "Parser", sessionId: "next-use", leadSessionId: "next-use", state: "started" };
  bus.registerLead("next-use", { retryAssignment: async () => {} } as any, () => undefined, Symbol());
  records.put(record as any);
  const key = JSON.stringify("next-use");
  expect(await askFromWorker("next-use", `await first.nextUse(${key}, "Parser").then(() => first.records.at(${key}))`)).toEqual(record);
}, 30_000);

test("a copy from before the reload hand-over neither hears a question of this version's nor answers it", async () => {
  const known = leadOnBus("two-versions"), heard: unknown[] = [];
  // The channel kata-omp 6.6.0 and earlier talk on; theirs answers a question about a record it lacks with nothing.
  const old = new BroadcastChannel("kata-plugin:omp-delegates:1");
  old.onmessage = event => { const data = (event as { data: { req: string } }).data; heard.push(data); old.postMessage({ kind: "refsAnswer", req: data.req }); };
  try {
    expect(await askFromWorker("two-versions")).toEqual(known);
    expect(heard).toEqual([]);
  } finally { old.close(); }
}, 30_000);

test("after a /reload, another session's ended job of the same agent name does not end this lead's running subagent", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  const other = host({ snapshot: () => rows });
  await other.event("session_start");
  await launched(other, rows, "other-call", "Parser-2", "Parser");
  const next = await reload(app, rows, { meanwhile: () => settleJob(rows, "Parser-2", "Parser") });
  await next.event("agent_end");
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
}, 60_000);

test("a /reload on an omp whose context lists no async jobs keeps the running subagent", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  const next = await reload(app, rows, { jobs: false });
  expect(await attention(app.parent)).toBe("ok");
  await running(parser);
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the parser is written") });
  await next.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: parser.sessionFile });
  await eventually(() => reports(a!, "the parser is written"), 1);
}, 60_000);

test("a subagent still running when the process is killed is aborted at the resume, as before", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  resetBus();
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await start(resumed);
  await eventually(async () => parser.record().exited, "aborted");
}, 60_000);

test("a shutdown that is not a reload, with a reason or without one, still ends the session", async () => {
  for (const reason of ["shutdown", undefined]) {
    const { rows, app, tickets: [a] } = await planned("write the parser");
    await spawn(app, rows, "Parser", a!);
    await app.event("session_shutdown", { type: "session_shutdown", reason });
    await eventually(() => attention(app.parent), "needs-human");
  }
}, 60_000);

const startCall = (args: string[]) => args[0] === "agent-hook" && args.includes("start");
// The shutdown's bound, lowered for as long as `run` takes: for a shutdown that has to give up on its queued work.
async function quickShutdown<T>(run: () => Promise<T>): Promise<T> {
  const usual = LIMITS.shutdownMs;
  (LIMITS as { shutdownMs: number }).shutdownMs = 200;
  try { return await run(); } finally { (LIMITS as { shutdownMs: number }).shutdownMs = usual; }
}

test("a subagent that finishes while the next instance still takes its follow-up's marks off stays finished", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  const parser = await spawn(app, rows, "Parser", a);
  const marked = async () => ((await show(a)).labels ?? []).some((l: any) => l.label === "needs-review");
  await complete(app, rows, parser, "failed");
  await eventually(marked, true);
  await started(app, "Parser", parser.sessionFile);
  await app.call({ op: "append", items: ["Another step"] });
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  const tool = firstTool(app, "Parser", parser.sessionFile);
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: structuredClone(app.entries) });
  await start(next);
  const ended = complete(next, rows, parser);
  held.release();
  await Promise.all([busy, late, tool, ended]);
  await next.call({ op: "append", items: ["After"] });
  expect(parser.record().exited).toBe("completed");
  expect((await show(a)).issue.metadata["todo.status"]).not.toBe("in_progress");
}, 60_000);

test("a claim made in the session /new left is not made again in the session a /reload hands over", async () => {
  const held = gate(), rows = jobBoard();
  const app = host({ snapshot: () => rows, before: held.before });
  await app.event("session_start");
  await app.bound();
  const ticket = await issue("Claimed ticket");
  await kata(["claim", ticket, "--json"]);
  held.hold();
  const busy = app.commands.get("kata").handler("refresh", app.ctx);
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  // The new session's bind waits behind the todo call that is at Kata.
  await app.switchSession(`${app.sid}-next`);
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: [] });
  await start(next);
  held.release();
  await Promise.all([busy, late]);
  await next.call({ op: "init", items: ["write the parser"] });
  expect((await show(ticket)).children ?? []).toHaveLength(0);
}, 60_000);

test("the attention of a session /new left is ended by a /reload before the new session's bind, not handed to it", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.switchSession(`${app.sid}-next`);
  await quickShutdown(() => shutDown(app));
  await eventually(() => attention(app.parent), "needs-human");
  const next = await successor(app, rows, { entries: [] });
  held.release();
  await busy;
  await start(next);
  expect(await attention(app.parent)).toBe("needs-human");
}, 60_000);

test("a wake turn without a job that failed or was interrupted in the gap ends as that, not as completed", async () => {
  const { rows, app, tickets: [a, b] } = await planned("write the parser", "write the printer");
  const parser = await spawn(app, rows, "Parser", a!), printer = await spawn(app, rows, "Printer", b!);
  await finish(app, rows, parser, "the parser is written");
  await finish(app, rows, printer, "the printer is written");
  rows.recent.length = 0;
  await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, entry("assistant", [], "error"));
    write(printer.sessionFile, entry("assistant", [{ type: "text", text: "the printer handles" }], "aborted"));
  } });
  await eventually(async () => parser.record().exited, "failed");
  await eventually(async () => printer.record().exited, "aborted");
}, 60_000);

test("a wake turn whose last message is an error omp may be retrying is not ended", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => write(parser.sessionFile, entry("assistant", [{ type: "text", text: "the errors are" }], "error")) });
  await next.call({ op: "append", items: ["Another step"] });
  expect(parser.record().exited).toBeUndefined();
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("the errors are handled too") });
  await complete(next, rows, parser);
  await eventually(() => reports(a!, "the errors are handled too"), 1);
}, 60_000);

test("a report yielded just before omp registers the wake's job is read from the session file", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => {
    write(parser.sessionFile, yielded("the errors are handled too"));
    rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() });
  } });
  await complete(next, rows, parser);
  await eventually(() => reports(a!, "the errors are handled too"), 1);
}, 60_000);

test("a quit after the next instance's start took the attention ends what that start attends, not what was handed over", async () => {
  const ref = await issue("Configured ticket");
  await kata(["claim", ref, "--json"]);
  const before = process.env.KATA_REF;
  process.env.KATA_REF = ref;
  // The replaced instance's start never gets its answer, so its bind is handed over unfinished and the next one makes the starts anew.
  const old = holdKata(startCall);
  try {
    const app = host({ before: old.before });
    const first = app.event("session_start");
    await old.entered;
    await quickShutdown(() => shutDown(app));
    // Its start lands; the daemon read that follows it keeps the session start from returning.
    const second = holdKata(args => args[0] === "daemon" && args[1] === "locate");
    const next = await successor(app, jobBoard(), { before: second.before });
    const starting = next.event("session_start");
    await second.entered;
    const quit = shutDown(next, "shutdown");
    second.release();
    await Promise.all([quit, starting]);
    await eventually(() => attention(ref), "needs-human");
    old.release();
    await first;
  } finally {
    old.release();
    if (before === undefined) delete process.env.KATA_REF; else process.env.KATA_REF = before;
  }
}, 60_000);

test("a quit while a start is held is not undone by the reload shutdown giving up on it", async () => {
  const held = holdKata(startCall), rows = jobBoard(), a = await issue("write the parser");
  let holding = false;
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: async (args, opts) => holding ? held.before(args, opts) : undefined });
  const other = await issue("Second claimed ticket");
  await kata(["claim", other, "--json"]);
  holding = true;
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${other}` }, isError: false, details: { exitCode: 0 } });
  await held.entered;
  await quickShutdown(() => Promise.all([shutDown(app), shutDown(app, "shutdown")]));
  held.release();
  await eventually(() => attention(other), "needs-human");
}, 60_000);

test("the instance a /reload starts after a quit starts nothing", async () => {
  const { rows, app } = await planned("write the parser");
  await shutDown(app);
  await shutDown(app, "shutdown");
  await eventually(() => attention(app.parent), "needs-human");
  const calls: string[][] = [];
  const next = await successor(app, rows, { before: async args => { calls.push(args); return undefined; } });
  await start(next);
  expect(calls).toEqual([]);
  expect(bus.leadDelegates(app.sid!)).toBeUndefined();
}, 60_000);

test("a quit while the next instance makes a handed-over claim step catches nothing up afterwards", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  const ticket = await issue("Second claimed ticket");
  await kata(["claim", ticket, "--json"]);
  await call(app, "queued", [{ name: "Parser", ref: a }]);
  await launched(app, rows, "queued", "Parser", "Parser");
  const sessionFile = fileOf(app, "Parser");
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const late = shutDown(app);
  write(sessionFile);
  const step = holdKata(args => args[0] === "show" && args.some(arg => arg.endsWith(ticket)));
  const next = await successor(app, rows, { entries: structuredClone(app.entries), before: step.before });
  const starting = next.event("session_start");
  await step.entered;
  const quit = shutDown(next, "shutdown");
  step.release();
  held.release();
  await Promise.all([busy, late, starting, quit]);
  expect(records.at(sessionKey(sessionFile, cwd))).toBeUndefined();
}, 60_000);

test("a quit while the next instance takes the reservations up again catches nothing up afterwards", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  await call(app, "queued", [{ name: "Parser", ref: a! }]);
  await launched(app, rows, "queued", "Parser", "Parser");
  const sessionFile = fileOf(app, "Parser");
  await shutDown(app);
  write(sessionFile);
  // The bind reads the item first; taking the reservation up again reads it once more.
  let reads = 0;
  const check = holdKata(args => args[0] === "show" && args.some(arg => arg.endsWith(a!)) && ++reads === 2);
  const next = await successor(app, rows, { entries: structuredClone(app.entries), before: check.before });
  const starting = next.event("session_start");
  await check.entered;
  const quit = shutDown(next, "shutdown");
  check.release();
  await Promise.all([starting, quit]);
  expect(records.at(sessionKey(sessionFile, cwd))).toBeUndefined();
}, 60_000);

// `KATA_KEEP_CLAIM_EXPIRY`: what the plugin knows of a timed claim goes to the next instance as it stands, saved or not.
async function keepingExpiry(body: () => Promise<void>) {
  process.env.KATA_KEEP_CLAIM_EXPIRY = "1";
  try { await body(); } finally { delete process.env.KATA_KEEP_CLAIM_EXPIRY; }
}
const lapsed = /claim of .* expired or was taken/;
const viewed = async (app: ReturnType<typeof host>) => (await app.call({ op: "view" })).content.map((c: any) => c.text).join("\n") as string;
const claimResult = (app: ReturnType<typeof host>, command: string) => app.event("tool_result", { toolName: "bash", input: { command }, isError: false, details: { exitCode: 0 } });

// A lead with a ticket claimed with a TTL in its plan, and an instance busy with a Kata call, so that nothing queued behind it runs or saves.
async function busyOverTimed(held: ReturnType<typeof gate>) {
  const rows = jobBoard(), ticket = await issue("Timed ticket");
  const app = await lead(rows, [`v2test#${ticket}: write the parser`, "Wire it up"], { before: held.before });
  await kata(["claim", ticket, "--ttl", "1h", "--json"]);
  await claimResult(app, `kata claim v2test#${ticket} --ttl 1h`);
  await viewed(app);
  held.hold();
  const busy = app.commands.get("kata").handler("refresh", app.ctx);
  await new Promise(resolve => setTimeout(resolve, 100));
  return { rows, ticket, app, busy };
}
async function reloadBusy(app: ReturnType<typeof host>, rows: Rows, held: ReturnType<typeof gate>, busy: unknown) {
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: structuredClone(app.entries), before: held.before });
  const starting = start(next);
  held.release();
  await Promise.all([busy, late, starting]);
  return next;
}

test("a release not yet saved when the next instance takes over is no lapse there", () => keepingExpiry(async () => {
  const held = gate(), { rows, ticket, app, busy } = await busyOverTimed(held);
  await kata(["unassign", ticket, "--json"]);
  await claimResult(app, `kata unassign v2test#${ticket}`);
  const next = await reloadBusy(app, rows, held, busy);
  expect(await viewed(next)).not.toMatch(lapsed);
}), 60_000);

test("a claim replayed after its release by the next instance stays released", () => keepingExpiry(async () => {
  const held = gate(), { rows, ticket, app, busy } = await busyOverTimed(held);
  await kata(["claim", ticket, "--ttl", "2h", "--json"]);
  await claimResult(app, `kata claim v2test#${ticket} --ttl 2h`);
  await kata(["unassign", ticket, "--json"]);
  await claimResult(app, `kata unassign v2test#${ticket}`);
  const next = await reloadBusy(app, rows, held, busy);
  expect(await viewed(next)).not.toMatch(lapsed);
}), 60_000);

test("a subagent that ends before the next instance has bound writes only its report on a lapsed ticket", () => keepingExpiry(async () => {
  const rows = jobBoard(), ticket = await issue("Timed ticket");
  await kata(["claim", ticket, "--ttl", "1h", "--json"]);
  const app = await lead(rows, [`v2test#${ticket}: write the parser`, "Wire it up"]);
  const parser = await spawn(app, rows, "Parser", ticket);
  await shutDown(app);
  await sweptClaim(ticket);
  const before = (await show(ticket)).issue.metadata;
  const next = await successor(app, rows);
  // The settings are read between the take-over and the bind: the subagent ends while they are awaited.
  const settings = Promise.withResolvers<object>();
  setPluginSettings(() => settings.promise);
  const starting = start(next);
  await finish(next, rows, parser, "Half of the parser is written.");
  settings.resolve({});
  await starting;
  // Behind the subagent's exit in the queue, and the first result the lead gets: it is told of the lapse the exit found before the bind.
  expect(await viewed(next)).toMatch(lapsed);
  expect((await show(ticket)).issue.metadata).toEqual(before);
}), 60_000);

test("a quit that gets in ahead of the reload's shutdown ends the session, and the next instance starts nothing", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  await app.call({ op: "start", task: "Wire it up" });
  // The session that holds the item it started; a graceful end gives it up.
  const holder = async () => (await show(app.parent)).children.find((c: any) => c.title === "Wire it up").metadata["todo.session"];
  expect(await holder()).toBe(app.sid);
  held.hold();
  // The quit's own end waits behind a todo call that is at Kata; omp shuts the instance down for the reload after it.
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  const quit = shutDown(app, "shutdown"), reloading = shutDown(app);
  const calls: string[][] = [];
  const next = await successor(app, rows, { entries: structuredClone(app.entries), before: async args => { calls.push(args); return undefined; } });
  await start(next);
  held.release();
  await Promise.all([busy, quit, reloading]);
  expect(calls).toEqual([]);
  expect(await holder()).toBeUndefined();
}, 60_000);

test("a wake whose job failed in the gap without any text is recorded as failed", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  rows.recent.length = 0;
  await reload(app, rows, { meanwhile: () => {
    rows.running.push({ id: "Parser", agentId: "Parser", type: "task", status: "running", startTime: nextStart() });
    write(parser.sessionFile, entry("assistant", [], "error"));
    settleJob(rows, "Parser", "Parser", "failed");
  } });
  await eventually(async () => parser.record().exited, "failed");
}, 60_000);

test("a /fork on slow Kata and then a /reload hand the plan parent's attention to the fork", async () => {
  const held = gate(), rows = jobBoard(), a = await issue("write the parser");
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: held.before });
  const source = app.sid!;
  held.hold();
  const busy = app.call({ op: "append", items: ["In flight"] });
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.switchSession(`${source}-fork`, { fork: true });
  await quickShutdown(() => shutDown(app));
  const next = await successor(app, rows, { entries: structuredClone(app.entries), header: { parentSession: source } });
  held.release();
  await busy;
  await start(next);
  await next.call({ op: "append", items: ["After the fork"] });
  expect(await attention(app.parent)).toBe("ok");
}, 60_000);

test("a claim's attention start still on its way when /new and /reload leave its session is ended once it lands", async () => {
  const held = holdKata(startCall), rows = jobBoard(), a = await issue("write the parser");
  let holding = false;
  const app = await lead(rows, [`v2test#${a}: write the parser`, "Wire it up"], { before: async (args, opts) => holding ? held.before(args, opts) : undefined });
  const other = await issue("Second claimed ticket");
  await kata(["claim", other, "--json"]);
  holding = true;
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${other}` }, isError: false, details: { exitCode: 0 } });
  await held.entered;
  await app.switchSession(`${app.sid}-next`);
  await quickShutdown(() => shutDown(app));
  await start(await successor(app, rows, { entries: [] }));
  held.release();
  await eventually(() => attention(other), "needs-human");
}, 60_000);

test("a turn without a job that answered in the gap is not ended when a newer message waits for its answer", async () => {
  const { rows, app, tickets: [a] } = await planned("write the parser");
  const parser = await spawn(app, rows, "Parser", a!);
  await finish(app, rows, parser, "the parser is written");
  rows.recent.length = 0;
  const next = await reload(app, rows, { meanwhile: () => write(parser.sessionFile, said("the errors are handled too"), entry("user", [{ type: "text", text: "and tabs" }])) });
  await next.call({ op: "append", items: ["Another step"] });
  expect(parser.record().exited).toBeUndefined();
  await next.emit("task:subagent:event", { id: "Parser", sessionFile: parser.sessionFile, event: text("tabs are handled") });
  await complete(next, rows, parser);
  await eventually(() => reports(a!, "tabs are handled"), 1);
}, 60_000);

test("a claim whose result was still being read at a /new keeps the session it was made in", async () => {
  const rows = jobBoard();
  const held = gate(), names = gate();
  // The contract hook is read beside the queue: it is not held.
  const app = host({ snapshot: () => rows, before: async args => args[0] === "agent-contract-hook" ? undefined : args[0] === "projects" ? names.before(args) : held.before(args) });
  await app.event("session_start");
  await app.bound();
  const ticket = await issue("Claimed ticket");
  await kata(["claim", ticket, "--json"]);
  held.hold();
  names.hold();
  const busy = app.commands.get("kata").handler("refresh", app.ctx);
  await new Promise(resolve => setTimeout(resolve, 100));
  // `pr#abcd` is a ref only if a project is called `pr`: the list is read before the command's claim is.
  const result = app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket} && kata claim pr#abcd` }, isError: false, details: { exitCode: 0 } });
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.switchSession(`${app.sid}-next`);
  names.release();
  await result;
  const late = shutDown(app);
  const next = await successor(app, rows, { entries: [] });
  await start(next);
  held.release();
  await Promise.all([busy, late]);
  await next.call({ op: "init", items: ["write the parser"] });
  expect((await show(ticket)).children ?? []).toHaveLength(0);
}, 60_000);
