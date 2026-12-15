import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eventually, fakeAgentsview, realKata, unique } from "../support/kata-fixture";
import { OMP_KEYS } from "../support/host-keys";
import { ompHost } from "./omp-host";
import { stopWorker } from "./omp-worker-stop";

// An omp delegate's issue carries the id its session has in AgentsView: the id in its session file's header, once that is readable.
const store = realKata({ prefix: "omp-delegate-archive", author: "v2-builder", project: "omparchive", adopt: true });
const { scratch, cwd, run, show, binary, env } = store;
const kataRun = (args: string[], opts: Parameters<NonNullable<Parameters<typeof ompHost>[0]["run"]>>[1]) => run(args, opts.cwd, opts.timeout, opts.env, opts.input);
const apps: ReturnType<typeof ompHost>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

const header = (file: string, id: string) => writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id })}\n`);

async function leadWithDelegate(sessionFile: string, title: string) {
  const app = ompHost({ cwd, sid: `archive-${unique()}`, snapshot: () => ({ running: [], recent: [] }), run: kataRun });
  apps.push(app);
  await app.event("session_start");
  const parent = await app.init([title, "Lead step"]);
  const id = `child-${unique()}`;
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile, description: title });
  const child = ompHost({ cwd, sid: `sub-${unique()}`, sessionFile, agent: { kind: "sub", id, parentId: app.ctx.agent.id }, run: kataRun });
  apps.push(child);
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  const task = async () => (await show(parent)).children.find((c: any) => c.title === title);
  return { app, id, task, ref: async () => `omparchive#${(await task()).short_id}` };
}

test("a delegate whose session header is readable at its start has its archive id on its issue, beside the lead's session id", async () => {
  const file = `${scratch}/header-ready-${unique()}.jsonl`;
  header(file, "delegate-header-1");
  const { app, task } = await leadWithDelegate(file, "Implement the ready widget");
  await eventually(async () => (await task()).metadata[OMP_KEYS.archive], "omp:delegate-header-1");
  const meta = (await task()).metadata;
  expect(meta[OMP_KEYS.session]).toBe(app.sid);
  expect((await store.kata(["list", "--meta", `${OMP_KEYS.archive}=omp:delegate-header-1`, "--json"])).issues.map((i: any) => i.short_id)).toEqual([(await task()).short_id]);
});

test("a delegate whose session header is not readable at its start has the key written once its events show the header", async () => {
  const file = `${scratch}/header-late-${unique()}.jsonl`;
  const { app, id, task } = await leadWithDelegate(file, "Implement the late widget");
  expect((await task()).metadata[OMP_KEYS.archive]).toBeUndefined();
  header(file, "delegate-header-2");
  await app.emit("task:subagent:event", { id, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  await eventually(async () => (await task()).metadata[OMP_KEYS.archive], "omp:delegate-header-2");
  expect((await task()).metadata[OMP_KEYS.session]).toBe(app.sid);
});

test("a later session of the same lead plugin that reuses a delegate id has its archive id written", async () => {
  const id = `reused-${unique()}`;
  const first = `${scratch}/header-reuse-a-${unique()}.jsonl`, second = `${scratch}/header-reuse-b-${unique()}.jsonl`;
  header(first, "delegate-header-reuse-a");
  const app = ompHost({ cwd, sid: `archive-${unique()}`, snapshot: () => ({ running: [], recent: [] }), run: kataRun });
  apps.push(app);
  await app.event("session_start");
  const spawn = async (title: string, file: string) => {
    const parent = await app.init([title, "Lead step"]);
    await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile: file, description: title });
    const child = ompHost({ cwd, sid: `sub-${unique()}`, sessionFile: file, agent: { kind: "sub", id, parentId: app.ctx.agent.id }, run: kataRun });
    apps.push(child);
    await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    return async () => (await show(parent)).children.find((c: any) => c.title === title);
  };
  const one = await spawn("Implement the first reuse widget", first);
  await eventually(async () => (await one()).metadata[OMP_KEYS.archive], "omp:delegate-header-reuse-a");
  // An event of the first session's delegate settles it: its archive id is known.
  await app.emit("task:subagent:event", { id, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  await app.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile: first });
  await app.switchSession(`archive-${unique()}`);
  const two = await spawn("Implement the second reuse widget", second);
  expect((await two()).metadata[OMP_KEYS.archive]).toBeUndefined();
  header(second, "delegate-header-reuse-b");
  await app.emit("task:subagent:event", { id, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  await eventually(async () => (await two()).metadata[OMP_KEYS.archive], "omp:delegate-header-reuse-b");
});

test("an omp lead's session carries its plan parent and a delegate's session its issue, both as omp:<id>, the delegate's from its first tool use", async () => {
  const av = fakeAgentsview();
  process.env.KATA_AGENTSVIEW_LABELS = "on";
  const file = `${scratch}/header-label-${unique()}.jsonl`;
  header(file, "delegate-header-3");
  const app = ompHost({ cwd, sid: `label-${unique()}`, snapshot: () => ({ running: [], recent: [] }), run: kataRun, agentsview: av });
  apps.push(app);
  await app.event("session_start");
  const parent = await app.init(["Implement the label widget", "Lead step"]);
  await eventually(async () => av.labels, [`omp:${app.sid} kata=${parent}`]);
  const id = `child-${unique()}`;
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile: file, description: "Implement the label widget" });
  const task = (await show(parent)).children.find((c: any) => c.title === "Implement the label widget");
  await app.bound();
  expect(av.labels).toHaveLength(1);
  const child = ompHost({ cwd, sid: `sub-${unique()}`, sessionFile: file, agent: { kind: "sub", id, parentId: app.ctx.agent.id }, run: kataRun, agentsview: av });
  apps.push(child);
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => av.labels.slice(1), [`omp:delegate-header-3 kata=omparchive#${task.short_id}`]);
});

test("a delegate on a worker thread has its archive id written by the lead's core: the worker reads nothing of Kata", async () => {
  const sessionFile = `${scratch}/header-worker-${unique()}.jsonl`, id = `worker-${unique()}`;
  header(sessionFile, "delegate-header-worker");
  const app = ompHost({ cwd, sid: `archive-${unique()}`, snapshot: () => ({ running: [], recent: [] }), run: kataRun });
  apps.push(app);
  await app.event("session_start");
  const parent = await app.init(["Implement the worker widget", "Lead step"]);
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile, description: "Implement the worker widget" });
  const worker = new Worker(new URL("./omp-worker-delegate.ts", import.meta.url), { workerData: { binary, env, cwd, sessionFile, id, parentId: app.ctx.agent.id } } as any);
  try {
    await new Promise<unknown>((resolve, reject) => { worker.addEventListener("message", resolve, { once: true }); worker.addEventListener("error", reject, { once: true }); });
    const task = async () => (await show(parent)).children.find((c: any) => c.title === "Implement the worker widget");
    await eventually(async () => (await task())?.metadata?.[OMP_KEYS.archive], "omp:delegate-header-worker");
    expect((await task()).metadata[OMP_KEYS.session]).toBe(app.sid);
  } finally { await stopWorker(worker); }
}, 20_000);

test("an archive id for a delegate left running by the lead's /new is written on that delegate's issue", async () => {
  const file = `${scratch}/header-moved-${unique()}.jsonl`;
  const { app, id, task } = await leadWithDelegate(file, "Implement the moved widget");
  expect((await task()).metadata[OMP_KEYS.archive]).toBeUndefined();
  await app.switchSession(`archive-${unique()}`);
  header(file, "delegate-header-moved");
  await app.emit("task:subagent:event", { id, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  await eventually(async () => (await task()).metadata[OMP_KEYS.archive], "omp:delegate-header-moved");
});

test("an event for an id that two running delegates hold is applied to neither", async () => {
  const id = `twin-${unique()}`;
  const log = path.join(mkdtempSync(path.join(os.tmpdir(), "omp-debug-")), "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  const first = `${scratch}/header-twin-a-${unique()}.jsonl`, second = `${scratch}/header-twin-b-${unique()}.jsonl`;
  const app = ompHost({ cwd, sid: `archive-${unique()}`, snapshot: () => ({ running: [], recent: [] }), run: kataRun });
  apps.push(app);
  await app.event("session_start");
  const spawn = async (title: string, file: string) => {
    const parent = await app.init([title, "Lead step"]);
    await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile: file, description: title });
    const child = ompHost({ cwd, sid: `sub-${unique()}`, sessionFile: file, agent: { kind: "sub", id, parentId: app.ctx.agent.id }, run: kataRun });
    apps.push(child);
    await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    return async () => (await show(parent)).children.find((c: any) => c.title === title);
  };
  const one = await spawn("Implement the first twin widget", first);
  await app.switchSession(`archive-${unique()}`);
  const two = await spawn("Implement the second twin widget", second);
  header(first, "delegate-header-twin-a");
  header(second, "delegate-header-twin-b");
  await app.emit("task:subagent:event", { id, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  try { await eventually(async () => readFileSync(log, "utf8").includes(`subagent event for ${id} dropped: 2 records between lifecycle start and exit`), true); }
  finally { delete process.env.KATA_OMP_DEBUG; }
  expect((await one()).metadata[OMP_KEYS.archive]).toBeUndefined();
  expect((await two()).metadata[OMP_KEYS.archive]).toBeUndefined();
  // The event names its session: that record is the one.
  await app.emit("task:subagent:event", { id, sessionFile: second, event: { type: "tool_execution_start", toolName: "read", args: {} } });
  await eventually(async () => (await two()).metadata[OMP_KEYS.archive], "omp:delegate-header-twin-b");
  expect((await one()).metadata[OMP_KEYS.archive]).toBeUndefined();
});
