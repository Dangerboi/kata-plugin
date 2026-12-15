import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { eventually } from "../support/kata-fixture";
import { v2Fixture } from "./v2-fixture";
import { resetBus } from "../../plugins/oh-my-pi/src/worker-bus";
import { entrySession } from "../../core/saved-state";

// The delegates of a lead session omp has left keep running; what they do is kept in a file of its own until that session is resumed.
const { binary, env, scratch, cwd, labelsOf, issue, host } = v2Fixture();
let data: string;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  data = mkdtempSync(path.join(tmpdir(), "omp-left-"));
  for (const key of ["PLUGIN_DATA", "KATA_OMP_DEBUG"]) saved[key] = process.env[key];
  process.env.PLUGIN_DATA = data;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  rmSync(data, { recursive: true, force: true });
});
/** `eventually` for a read that is not async. */
const until = <T>(read: () => T, expected: Awaited<T>) => eventually(async () => read(), expected);
const folder = () => path.join(data, "left");
const fileOf = (session: string) => path.join(folder(), `${session}.json`);
const read = (session: string) => JSON.parse(readFileSync(fileOf(session), "utf8"));
const child = (app: ReturnType<typeof host>, sessionFile: string) => host({ sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });

/** A lead whose delegate "Parser" is running when the lead moves to another session (a new one, or a fork of the first). */
async function leftBehind(name: string, fork = false) {
  const app = host();
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: name, index: 0 });
  const first = app.sid!;
  await app.switchSession(`${first}-${name}`, { fork });
  return { app, a, sessionFile, first };
}
/** The entries session `id` saved, as omp reads them when it resumes it in a new process. */
const entriesOf = (app: { entries: any[] }, id: string) => structuredClone(app.entries.filter(entry => entrySession(entry.data) === id));
/** A new process: no record or lead in memory, the first session resumed from its own entries. */
async function resumeAnew(app: { entries: any[] }, first: string) {
  resetBus();
  const resumed = host({ sid: first, entries: entriesOf(app, first) });
  await resumed.event("session_start");
  return resumed;
}

test("a delegate that ran a tool and failed after the lead moved to another session is handed back when the first session is resumed in a new process, and the file goes with the next save", async () => {
  const { app, a, sessionFile, first } = await leftBehind("failed");
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(() => existsSync(fileOf(first)) && read(first).records.some((r: any) => r.ranTool), true);
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await eventually(() => read(first).records[0]?.exited, "failed");
  expect(read(first)).toMatchObject({ version: 1, sessionId: first });
  await app.event("session_shutdown");

  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
  await until(() => existsSync(fileOf(first)), false);
}, 60_000);

test("a delegate's tool use after the lead moved to another session is in the file, before any exit", async () => {
  const { app, sessionFile, first } = await leftBehind("tool-only");
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.ranTool, true);
  expect(read(first).records[0].exited).toBeUndefined();
}, 60_000);

test("the same process resumes the first session: its records stay as they are in memory, and the file goes with the next save", async () => {
  const { app, sessionFile, first } = await leftBehind("same-process");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.exited, "completed");
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Another step"] });
  await until(() => existsSync(fileOf(first)), false);
}, 60_000);

test("a file written against a session that has since changed is ignored and deleted", async () => {
  const { app, a, sessionFile, first } = await leftBehind("stale");
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.exited, "failed");
  writeFileSync(fileOf(first), JSON.stringify({ ...read(first), base: "another-entry" }));
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await until(() => existsSync(fileOf(first)), false);
  expect(await labelsOf(a)).not.toContain("needs-review");
}, 60_000);

test("a file that is not JSON is moved aside and the session restores from its entries", async () => {
  const { app, a, first } = await leftBehind("corrupt");
  mkdirSync(folder(), { recursive: true });
  writeFileSync(fileOf(first), "{ not json");
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  expect(existsSync(fileOf(first))).toBe(false);
  expect(readdirSync(folder()).some(name => name.startsWith(`${first}.json.corrupt-`))).toBe(true);
  expect(await labelsOf(a)).not.toContain("needs-review");
}, 60_000);

test("a folder that cannot be written is logged, and the delegate's record still changes in memory", async () => {
  const log = path.join(data, "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  // A file where the folder's parent should be.
  process.env.PLUGIN_DATA = path.join(data, "blocked");
  writeFileSync(path.join(data, "blocked"), "");
  const { app, sessionFile, first } = await leftBehind("unwritable");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await until(() => existsSync(log) && /ENOTDIR|EEXIST|not a directory/i.test(readFileSync(log, "utf8")), true);
  expect(existsSync(path.join(data, "blocked", "left", `${first}.json`))).toBe(false);
}, 60_000);

test("two sessions the lead left each have a file of their own", async () => {
  const app = host();
  await app.event("session_start");
  const files: string[] = [], firsts: string[] = [];
  for (const name of ["one", "two"]) {
    const a = await issue(`Ticket ${name}`);
    await app.call({ op: "init", items: [`v2test#${a}: write the ${name} parser`] });
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: `Parser-${name}`, task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: `Parser-${name}`, status: "started", sessionFile, parentToolCallId: name, index: 0 });
    firsts.push(app.sid!);
    files.push(sessionFile);
    await app.switchSession(`${app.sid}-after-${name}`);
  }
  await app.emit("task:subagent:lifecycle", { id: "Parser-one", status: "completed", sessionFile: files[0] });
  await app.emit("task:subagent:lifecycle", { id: "Parser-two", status: "failed", sessionFile: files[1] });
  await until(() => firsts.every(id => existsSync(fileOf(id))), true);
  await until(() => [read(firsts[0]!).records[0]?.exited, read(firsts[1]!).records[0]?.exited].join(), "completed,failed");
  expect(read(firsts[0]!).records.map((r: any) => r.id)).toEqual(["Parser-one"]);
  expect(read(firsts[1]!).records.map((r: any) => r.id)).toEqual(["Parser-two"]);
}, 60_000);

test("a lead that forked the session keeps the file under the session it left, and resuming that session merges it", async () => {
  const { app, a, sessionFile, first } = await leftBehind("fork", true);
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.exited, "failed");
  expect(existsSync(fileOf(`${first}-fork`))).toBe(false);
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 60_000);

test("a worker-thread delegate's tool use after the lead moved is written by the main thread", async () => {
  const { app, sessionFile, first } = await leftBehind("worker");
  const worker = new Worker(new URL("./omp-worker-delegate.ts", import.meta.url), { workerData: { binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id } } as any);
  try { await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.ranTool, true); } finally { void worker.terminate(); }
}, 60_000);
