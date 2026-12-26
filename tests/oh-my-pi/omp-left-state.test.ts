import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eventually, withBound } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { v2Fixture } from "./v2-fixture";
import { records as busRecords, resetBus } from "../../plugins/oh-my-pi/src/worker-bus";
import { entrySession } from "../../core/saved-state";
import { left } from "../../plugins/oh-my-pi/src/left-state";
import type { StoredDelegate } from "../../core/delegate-record";
import { withDelegateWorker } from "./omp-worker-stop";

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
async function leftBehind(name: string, fork = false, afterLeave?: (app: ReturnType<typeof host>) => unknown) {
  const app = host();
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: name, index: 0 });
  const first = app.sid!;
  await app.switchSession(`${first}-${name}`, { fork, afterLeave: afterLeave && (() => afterLeave(app)) });
  return { app, a, sessionFile, first };
}
/** The entries session `id` saved, as omp reads them when it resumes it in a new process. */
const entriesOf = (app: { entries: any[] }, id: string) => structuredClone(app.entries.filter(entry => entrySession(entry.data) === id));
/** A new process: no record or lead in memory, the first session resumed from its own entries. */
async function resumeAnew(app: { entries: any[] }, first: string) {
  resetBus();
  const resumed = host({ sid: first, entries: entriesOf(app, first) });
  // The start restores the records in a bind it waits for only `boundMs`, and the tests read them right after it.
  await withBound(LIMITS, 10_000, () => resumed.event("session_start"));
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
  // Only what is logged after the delegate's event counts: the switch itself may have logged the same failure.
  const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await until(() => existsSync(log) && /ENOTDIR|EEXIST|not a directory/i.test(readFileSync(log, "utf8").slice(before)), true);
  expect(existsSync(path.join(data, "blocked", "left", `${first}.json`))).toBe(false);
  expect([...busRecords.of(first).values()].map((r: any) => r.exited)).toEqual(["completed"]);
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
  await withDelegateWorker({ binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id }, () =>
    eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.ranTool, true));
}, 60_000);

test("a subagent that ran a tool and never exited is handed back when the first session is resumed in a new process", async () => {
  const { app, a, sessionFile, first } = await leftBehind("ran-only");
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.ranTool, true);
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 60_000);

test("a subagent that settles after session_before_switch, before the switch is done, still writes its session's entries: the file is good against the last of them", async () => {
  const { app, a, sessionFile, first } = await leftBehind("late-entry", false, app => app.call({ op: "append", items: ["Late step"] }));
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await eventually(() => existsSync(fileOf(first)) && read(first).records[0]?.exited, "failed");
  const own = entriesOf(app, first);
  expect(own.some(entry => JSON.stringify(entry.data).includes("Late step"))).toBe(true);
  expect(read(first).base).toBe(own.filter(entry => entry.type === "custom").at(-1).id);
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 60_000);

test("a file left from before the session saved again is ignored when the session is resumed in a new process", async () => {
  const { app, a, sessionFile, first } = await leftBehind("saved-since");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile });
  const copy = path.join(data, "copy.json");
  await until(() => existsSync(fileOf(first)), true);
  copyFileSync(fileOf(first), copy);
  // The lead returns to the session and it saves: the file goes with that save.
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Saved since"] });
  await until(() => existsSync(fileOf(first)), false);
  const old = JSON.parse(readFileSync(copy, "utf8"));
  writeFileSync(fileOf(first), JSON.stringify({ ...old, records: old.records.map((r: any) => ({ ...r, ranTool: true })) }));
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await until(() => existsSync(fileOf(first)), false);
  expect(await labelsOf(a)).not.toContain("needs-review");
}, 60_000);

test("a change made to a record in the middle of the switch is written when the session switch has run", async () => {
  const sessionFile = `${scratch}/flush.jsonl`;
  const { first } = await leftBehind("flush", false, app => app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile }));
  expect(read(first).records.length + read(first).done.length).toBeGreaterThan(0);
}, 60_000);

test("a put is in the file as soon as the event that made it returns, so a shutdown right after loses nothing", async () => {
  const { app, sessionFile, first } = await leftBehind("shutdown");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  expect(read(first).records[0]?.exited).toBe("completed");
  await app.event("session_shutdown");
  expect(read(first).records[0]?.exited).toBe("completed");
}, 60_000);

test("a file with elements that are not records still restores the session's own delegates", async () => {
  const { app, a, first } = await leftBehind("junk");
  await app.event("session_shutdown");
  const base = entriesOf(app, first).filter(entry => entry.type === "custom").at(-1).id;
  mkdirSync(folder(), { recursive: true });
  writeFileSync(fileOf(first), JSON.stringify({ version: 1, sessionId: first, base, records: [null, 3, { noId: true }], done: [null, 7] }));
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  expect(await labelsOf(a)).not.toContain("needs-review");
  await until(() => existsSync(fileOf(first)), false);
}, 60_000);

test("a file a newer plugin wrote is neither overwritten nor deleted", async () => {
  const { app, sessionFile, first } = await leftBehind("newer");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await until(() => existsSync(fileOf(first)), true);
  const future = JSON.stringify({ version: 99, sessionId: first, base: null, records: [], done: [], future: true });
  writeFileSync(fileOf(first), future);
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.event("session_shutdown");
  expect(readFileSync(fileOf(first), "utf8")).toBe(future);
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  expect(readFileSync(fileOf(first), "utf8")).toBe(future);
}, 60_000);

test("a file untouched for more than 30 days is removed at a session start, a recent one is kept", async () => {
  mkdirSync(folder(), { recursive: true });
  const old = fileOf("old-session"), recent = fileOf("recent-session");
  writeFileSync(old, "{}"); writeFileSync(recent, "{}");
  const then = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(old, then, then);
  await host().event("session_start");
  await until(() => existsSync(old), false);
  expect(existsSync(recent)).toBe(true);
}, 60_000);

test("an id the file says ended while the lead was away is not restored from the session's snapshot", async () => {
  const { app, first } = await leftBehind("tombstone");
  await app.event("session_shutdown");
  const base = entriesOf(app, first).filter(entry => entry.type === "custom").at(-1).id;
  // Without the file the snapshot's running subagent is restored.
  await resumeAnew(app, first);
  expect([...busRecords.of(first).keys()]).toEqual(["Parser"]);
  mkdirSync(folder(), { recursive: true });
  writeFileSync(fileOf(first), JSON.stringify({ version: 1, sessionId: first, base, records: [], done: ["Parser"] }));
  await resumeAnew(app, first);
  expect([...busRecords.of(first).keys()]).toEqual([]);
}, 60_000);

test("a file that cannot be read for a reason other than its version is neither taken for a newer plugin's nor silently skipped", async () => {
  const log = path.join(data, "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  const { app, sessionFile, first } = await leftBehind("unreadable");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await until(() => existsSync(fileOf(first)), true);
  // A directory where the file was: reading it fails with EISDIR, which says nothing about its version.
  rmSync(fileOf(first));
  mkdirSync(fileOf(first));
  const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await until(() => existsSync(log) && /EISDIR/i.test(readFileSync(log, "utf8").slice(before)), true);
  expect(readFileSync(log, "utf8").slice(before)).not.toMatch(/newer plugin/);
}, 60_000);

test("a record that ends with nothing to resume while the lead is away is in the file as done, and the resumed session does not get it back from its snapshot", async () => {
  // The session's snapshot holds the delegate as running; while the lead is away it ends with nothing to resume (no issue to go on with), so its saved form is empty.
  const { app, first } = await leftBehind("nothing-left");
  const record = busRecords.of(first).get("Parser")!;
  Object.assign(record, { state: "settled", exited: "completed", ref: undefined, planRef: undefined, binding: undefined });
  busRecords.put(record);
  expect(read(first)).toMatchObject({ records: [], done: ["Parser"] });
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  expect([...busRecords.of(first).keys()]).toEqual([]);
  await resumed.call({ op: "append", items: ["Another step"] });
  await until(() => existsSync(fileOf(first)), false);
}, 60_000);

test("a record restored on resume in a new process, which saw no lifecycle start, takes the live lead's report by id", async () => {
  const { app, first } = await leftBehind("restored-report");
  await app.event("session_shutdown");
  const resumed = await resumeAnew(app, first);
  const record = busRecords.of(first).get("Parser")!;
  expect(record).toBeDefined();
  await resumed.emit("task:subagent:event", { id: "Parser", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Restored report." }] } } });
  await eventually(async () => (record as any).report, "Restored report.");
}, 60_000);

test("two sessions left before either switch has finished each keep their point", async () => {
  left.reset();
  try {
    left.attach(() => "C", () => undefined);
    left.leave("A", undefined);
    left.leave("B", undefined);
    left.switched();
    // Only the lead session is read from a record here.
    left.put({ id: "x", leadSessionId: "A" } as unknown as StoredDelegate);
    left.put({ id: "y", leadSessionId: "B" } as unknown as StoredDelegate);
    expect(existsSync(fileOf("A"))).toBe(true);
    expect(existsSync(fileOf("B"))).toBe(true);
  } finally { left.reset(); }
}, 60_000);

test("a session that is still live after its switch (a resume of the session itself) is not copied at each core entry, and is left again by the next switch", () => {
  left.reset();
  try {
    let live = "A";
    left.attach(() => live, () => undefined);
    let reads = 0;
    const branch = () => { reads++; return []; };
    left.leave("A", []);
    left.switched();
    left.wrote("A", branch);
    left.wrote("A", branch);
    expect(reads).toBe(0);
    // A later real switch away from A still fixes its point.
    left.leave("A", []);
    live = "B";
    left.wrote("A", branch);
    expect(reads).toBe(1);
    left.switched();
    left.wrote("A", branch);
    expect(reads).toBe(1);
    left.put({ id: "x", leadSessionId: "A" } as unknown as StoredDelegate);
    expect(existsSync(fileOf("A"))).toBe(true);
  } finally { left.reset(); }
}, 60_000);

test("a switch cancelled in session_before_switch leaves nothing leaving: the next turn of the session ends it, and core entries stop copying the branch", () => {
  left.reset();
  try {
    left.attach(() => "A", () => undefined);
    let reads = 0;
    const branch = () => { reads++; return []; };
    left.leave("A", []);
    left.stayed("A");
    left.wrote("A", branch);
    expect(reads).toBe(0);
    // A switch that goes through after it is still fixed.
    left.leave("A", []);
    left.wrote("A", branch);
    expect(reads).toBe(1);
  } finally { left.reset(); }
}, 60_000);

test("a data folder whose path says 'newer plugin' is not taken for a file a newer plugin wrote", async () => {
  const log = path.join(data, "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  const odd = path.join(data, "newer plugin data");
  process.env.PLUGIN_DATA = odd;
  const dir = path.join(odd, "left");
  const { app, sessionFile, first } = await leftBehind("oddpath");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  await until(() => existsSync(path.join(dir, `${first}.json`)), true);
  rmSync(path.join(dir, `${first}.json`));
  // A link to itself: reading it fails with ELOOP, whose message names the path.
  symlinkSync(`${first}.json`, path.join(dir, `${first}.json`));
  const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
  await child(app, sessionFile).event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await until(() => existsSync(log) && /ELOOP/i.test(readFileSync(log, "utf8").slice(before)), true);
  expect(readFileSync(log, "utf8").slice(before)).not.toMatch(/was written by a newer plugin: kept/);
}, 60_000);

test("the file goes with the session's first save even when the snapshot lacks an id the file held", async () => {
  const { app, first } = await leftBehind("ghost");
  await app.event("session_shutdown");
  const base = entriesOf(app, first).filter(entry => entry.type === "custom").at(-1).id;
  mkdirSync(folder(), { recursive: true });
  const ghost = { id: "Ghost", sessionId: `${scratch}/ghost.jsonl`, leadSessionId: first, state: "completed", exited: "completed" };
  writeFileSync(fileOf(first), JSON.stringify({ version: 1, sessionId: first, base, records: [ghost], done: [] }));
  const resumed = await resumeAnew(app, first);
  await resumed.call({ op: "append", items: ["Another step"] });
  await until(() => existsSync(fileOf(first)), false);
}, 60_000);
