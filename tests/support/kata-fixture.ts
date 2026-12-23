import { afterAll, beforeAll, beforeEach, expect, setSystemTime } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { assertIsolated, TEST_DEFAULTS, throwawayHome } from "./isolation";
import { SCRUBBED_ENV } from "../../scripts/scrubbed-env";
import { recordStore, type DelegateStore } from "../../core/delegates";
import { type DelegateRecord } from "../../core/delegate-record";
import { CLAIM_EXPIRED, sessionParentKeys } from "../../core/model";
import { parseAssignment } from "../../core/delegate-text";
import { LIMITS } from "../../core/limits";
import { stopMcpServers } from "./mcp-fixture";
import { followerArgv } from "../../core/session-inbox";
import { HOSTS, SETTINGS, varsOf } from "../../core/settings";
import type { PlanView, TodoResult } from "../../core/core-api";

export function memoryDelegateStore(): DelegateStore & { drop(id: string): void } {
  const records = new Map<string, DelegateRecord>();
  return { ...recordStore(() => records, ctx => [...records.values()].find(record => record.sessionId === ctx.sessionManager.getSessionId())),
    // Forgets a record, as a process whose memory never held it.
    drop: id => { records.delete(id); } };
}

// One Kata call may take this long; the runner's per-test timeout is longer.
export const EXEC_TIMEOUT = 5000;
// A fresh home's daemon starts once per file, before any test's clock runs; under host load that takes far longer than a call in a running store.
const DAEMON_START_TIMEOUT = 60_000;
type KataResult = { stdout: string; stderr: string; code: any; killed: boolean; signal?: string };

/** Short ids no issue can have: the longest short id is the whole ULID, which starts with 0-7, and Kata matches a short id exactly. */
export const MISSING_ID = "z".repeat(26), OTHER_MISSING_ID = "y".repeat(26);

// Why a call failed: a call Node killed (over its time or output limit) can end with empty stderr, so the signal and the kill are named too.
const failure = (args: string[], out: KataResult) =>
  new Error(`kata ${args.join(" ")}: ${out.signal ? `signal ${out.signal}` : `exit ${out.code}`}${out.killed ? " (killed over its time or output limit)" : ""}: ${out.stderr}`);
/**
 * Runs `kata` calls against one store. `end()` finishes the store: it stops the store's daemon once no call made through
 * the returned `run` is running (a host's fire-and-forget call included, which would start a daemon again if it ran after
 * the stop), and every call made through `run` after it is refused without starting a process, because a `kata` run
 * against a home with no daemon starts one nothing stops. It covers only calls through `run`: a host adopted into the
 * process that spawns `kata` from PATH itself is not tracked. `launch` replaces the process start: for tests of this wrapper, and for `fakeKata`.
 */
export type KataLaunch = (args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeout: number; input?: string }) => Promise<KataResult>;
export function isolatedKata(binary: string, env: NodeJS.ProcessEnv, cwd: string, launch: KataLaunch = launchKata(binary)) {
  const running = new Set<Promise<KataResult>>();
  let closed = false, started = 0;
  const exec = (args: string[], workspace: string, timeout: number, extraEnv: NodeJS.ProcessEnv, input?: string) => {
    assertIsolated(env);
    started++;
    const call = launch(args, { env: { ...env, ...extraEnv }, cwd: workspace, timeout, input });
    running.add(call);
    void call.finally(() => running.delete(call));
    return call;
  };
  const run = (args: string[], workspace = cwd, timeout = EXEC_TIMEOUT, extraEnv: NodeJS.ProcessEnv = {}, input?: string): Promise<KataResult> =>
    closed ? Promise.resolve({ stdout: "", stderr: `the test file ended; this store runs no more Kata calls (refused: kata ${args.join(" ")})`, code: 1, killed: false }) : exec(args, workspace, timeout, extraEnv, input);
  /**
   * Waits for the running calls, stops the daemon, and repeats while a call began during the stop; then refuses new calls.
   * `stop: false` only drains: for a store whose daemon another owner stops (a worker thread sharing its lead's home).
   */
  const end = async ({ stop = true }: { stop?: boolean } = {}) => {
    for (let again = true; again;) {
      while (running.size) await Promise.all(running);
      if (!stop) break;
      const before = started;
      await exec(["daemon", "stop"], cwd, EXEC_TIMEOUT, {});
      // A call that began and ended during the stop is gone from `running`, and may have started a daemon again.
      again = started > before + 1;
    }
    closed = true;
  };
  return Object.assign(run, { end });
}

function launchKata(binary: string): KataLaunch {
  return (args, { env, cwd, timeout, input }) => new Promise<KataResult>(resolve => {
    const child = execFile(binary, args, { env, cwd, timeout }, (error: any, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr, code: 0, killed: false });
      resolve({ stdout: error.stdout || stdout || "", stderr: error.stderr || stderr || error.message, code: error.code || 1, killed: !!error.killed, signal: error.signal ?? undefined });
    });
    // Kata reads a body from stdin: close it, or the call waits for the timeout.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** Whether this Kata's `notify --help` names `flag`; `--if-from` and `--no-replace` arrived after 0.24.0, as did the MCP `kata_notify` tool. */
export async function notifyHas(store: { run: ReturnType<typeof isolatedKata>; cwd: string }, flag: string): Promise<boolean> {
  const out = await store.run(["notify", "--help"], store.cwd);
  return `${out.stdout}${out.stderr}`.includes(flag);
}

/**
 * A real Kata, or what `launch` answers in its place, with a store of its own: a scratch directory under the test root holding a workspace and the Kata home,
 * and Kata's environment for `author` with every scrubbed variable removed, then `extra` set. `kata` returns a call's
 * JSON, `text` its output, `show` an issue's whole view; all three throw when Kata fails. `project` is the one the
 * ref helpers (`qref`, `refOf`, `childRef`, `ticketRef`) name. Registers no hooks: test files call `realKata`.
 */
export function kataStore(prefix: string, author: string, extra: Record<string, string> = {}, project?: string, launch?: KataLaunch) {
  assertIsolated();
  const binary = process.env.KATA_TEST_EXECUTABLE;
  if (!binary || !path.isAbsolute(binary)) throw new Error("Set KATA_TEST_EXECUTABLE to the absolute Kata binary.");
  const scratch = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, `${prefix}-`));
  const cwd = path.join(scratch, "workspace"), home = path.join(scratch, "home");
  mkdirSync(cwd);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_ENV) delete env[key];
  Object.assign(env, { KATA_HOME: home, KATA_AUTHOR: author }, extra);
  const run = isolatedKata(binary, env, cwd, launch);
  async function text(args: string[], workspace = cwd, extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
    const out = await run(args, workspace, undefined, extraEnv);
    if (out.code) throw failure(args, out);
    return out.stdout;
  }
  const kata = async (args: string[], workspace?: string, extraEnv?: NodeJS.ProcessEnv): Promise<any> => JSON.parse(await text(args, workspace, extraEnv));
  const show = (ref: string) => kata(["show", ref, "--json"]);
  // Every event of the workspace's project, oldest first. The store holds every earlier test's events, so one page is not all of them.
  async function events(): Promise<any[]> {
    const all: any[] = [];
    for (let after = 0;;) {
      const page = await kata(["events", "--after", String(after), "--limit", "500", "--json"]);
      all.push(...page.events);
      if (page.events.length < 500) return all;
      after = page.next_after_id;
    }
  }
  async function issue(title: string, options: { parent?: string; meta?: string[]; owner?: string; project?: string; body?: string; workspace?: string } = {}): Promise<string> {
    const args = ["create", title, "--force-new", "--json"];
    if (options.parent) args.push("--parent", options.parent);
    if (options.owner) args.push("--owner", options.owner);
    if (options.body) args.push("--body", options.body);
    if (options.project) args.push("--project", options.project);
    for (const value of options.meta ?? []) args.push("--meta", value);
    return (await kata(args, options.workspace)).issue.short_id;
  }
  /** The state Kata's claim-expiry sweep leaves on an expired claim, written by hand so a test does not wait for the sweep: no owner, flagged for a person with the fixed message. */
  const sweptClaim = async (ref: string) => {
    await kata(["unassign", ref, "--json"]);
    await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
    await kata(["meta", "set", ref, "work.attention_msg", CLAIM_EXPIRED, "--json"]);
  };
  const expiry = async (ref: string) => (await show(ref)).issue.assignment_expires_on ?? null;
  const deleteIssue = (ref: string) => kata(["delete", ref, "--force", "--confirm", `DELETE ${ref}`, "--json"]);
  const commentsOf = async (ref: string): Promise<string[]> => ((await show(ref)).comments ?? []).map((comment: any) => comment.body);
  /** The issues an adapter recorded for a session (`sessionParentKeys(namespace).session`); `label`: only its automatic parents, which carry the namespace's session label. */
  async function sessionParents(namespace: string, sid: string, label = false): Promise<any[]> {
    const keys = sessionParentKeys(namespace);
    return (await kata(["list", "--status", "all", "--meta", `${keys.session}=${sid}`, ...(label ? ["--label", keys.label] : []), "--json"])).issues;
  }
  async function closesOf(ref: string): Promise<any[]> {
    const shortId = ref.split("#").pop();
    return (await events()).filter(event => event.type === "issue.closed" && event.issue_short_id === shortId);
  }
  const reopenings = async (ref: string) => (await events()).filter(event => event.type === "issue.reopened" && event.issue_short_id === ref.split("#").pop()).length;
  const projectName = () => { if (!project) throw new Error("This store was made without a project: pass `project` to name refs by short id."); return project; };
  /** The qualified ref of an issue as Kata lists it (`qualified_id`), or of one given by its short id in the store's project. */
  const qref = (issue: { short_id: string; qualified_id?: string }): string => issue.qualified_id ?? `${projectName()}#${issue.short_id}`;
  const refOf = (short: string) => `${projectName()}#${short}`;
  const issueOf = async (ref: string) => (await show(ref)).issue;
  const labelsOf = async (ref: string): Promise<string[]> => labelNames(await show(ref));
  /** The issue's children as `show` lists them. */
  const children = async (ref: string): Promise<any[]> => (await show(ref)).children ?? [];
  const taskOf = async (parent: string, title: string): Promise<any | undefined> => (await children(parent)).find(child => child.title === title);
  /** The qualified ref of `parent`'s child titled `title`; throws when it has none. */
  const childRef = async (parent: string, title: string): Promise<string> => {
    const child = await taskOf(parent, title);
    if (!child) throw new Error(`${parent} has no child "${title}"`);
    return qref(child);
  };
  const titles = async (parent: string): Promise<string[]> => (await children(parent)).map(child => child.title).sort();
  /** A new issue in the store's project (`options.project` overrides); returns its qualified ref. */
  const ticketRef = async (title: string, options: Parameters<typeof issue>[1] = {}): Promise<string> => `${options.project ?? projectName()}#${await issue(title, options)}`;
  /** Runs a shell command as a delegate's shell would, against this store: the `kata` on PATH is the adopted binary. `without` names variables the command's environment must not hold. */
  async function sh(command: string, without: string[] = []) {
    const commandEnv: NodeJS.ProcessEnv = { ...env, PATH: process.env.PATH };
    for (const key of without) delete commandEnv[key];
    const proc = Bun.spawn(["bash", "-c", command], { cwd, env: commandEnv, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, stdout, stderr };
  }
  /** The variables of a user home of its own under the store's scratch directory (see `throwawayHome`), for a Kata call or a host that reads user-scope files. */
  const userHome = (name: string) => throwawayHome(path.join(scratch, name));
  return { binary, scratch, cwd, home, env, run, text, kata, show, events, reopenings, issue, sweptClaim, expiry, deleteIssue, commentsOf, sessionParents, closesOf,
    project, qref, refOf, issueOf, labelsOf, children, taskOf, childRef, titles, ticketRef, sh, userHome };
}

/** The names of the labels in an issue's view. */
export const labelNames = (view: { labels?: { label: string }[] }): string[] => (view.labels ?? []).map(label => label.label);

// Run before each test of every `realKata` file and after its last: the module-level state a fake host keeps (omp's plugin settings, say) goes back to its start there, so no file resets it by hand.
const resetters = new Set<() => void>();
/** Registers `reset` to run before each test and after the last one of every file that uses `realKata`. */
export const resetPerTest = (reset: () => void) => { resetters.add(reset); };
const resetAll = () => { for (const reset of resetters) reset(); };
// The session inbox's variable of every host that has one, from the settings registry.
export const SESSION_INBOX_VARS = SETTINGS.filter(setting => setting.name === "sessionInbox").flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : []));

interface RealKataOptions {
  /** Names the scratch directory. */
  prefix: string;
  author: string;
  /** Initialised in the workspace before the first test; omitted: the file registers its own projects. */
  project?: string;
  /** Set in Kata's environment besides `KATA_AUTHOR`. */
  env?: Record<string, string>;
  /** Also point this process's own `kata` at the store, for the closes the omp adapter spawns itself (`adoptIsolatedKata`). */
  adopt?: boolean;
  /** What each test starts with in `process.env` besides `KATA_AUTHOR`. */
  process?: Record<string, string>;
  /** Answers the store's Kata calls instead of the binary (see `fake-kata.ts`). */
  launch?: KataLaunch;
}

// Start the daemon on its own, with a budget of its own: a first call that starts it implicitly shares the 5 s call budget (and its 15 s hook budget) with the
// daemon's startup, which under host load fails the minimum Kata's `init` with "Command failed" or "local Unix-socket daemon request canceled".
// Each attempt is bounded by Kata's own start wait (about 35 s on the minimum Kata) or DAEMON_START_TIMEOUT, whichever ends first; the detached
// daemon keeps starting after a failed attempt, and `daemon start` is a no-op for a running daemon, so the second attempt adopts it.
export async function startDaemon(store: Pick<ReturnType<typeof kataStore>, "run" | "cwd">): Promise<void> {
  let started = await store.run(["daemon", "start"], store.cwd, DAEMON_START_TIMEOUT);
  if (started.code) started = await store.run(["daemon", "start"], store.cwd, DAEMON_START_TIMEOUT);
  if (started.code) throw failure(["daemon", "start"], started);
}
/** The hook budget for `startDaemon` and the `init` after it. */
export const START_BUDGET = 2 * DAEMON_START_TIMEOUT + 10_000;

// What the fixtures of the running test file did to `process.env`, in order; undone from the last back, so a file with two of them gets its own environment back.
const applied: { by: object; undo: () => void }[] = [];
function undoEnv(by: object) {
  const at = applied.findIndex(entry => entry.by === by);
  if (at >= 0) for (const { undo } of applied.splice(at).reverse()) undo();
}

/**
 * `kataStore` for a test file; call it at the top, once unless the file compares two stores. Every test starts with the same `process.env`: the scrubbed
 * variables gone, then the runner's `TEST_DEFAULTS` (labels off: no test reaches an `agentsview`, real or recorded, unless it turns them on with its own stand-in), `KATA_AUTHOR` and `options.process` set, every registered `resetPerTest` state back at its start, so a variable one test sets never reaches the next.
 * After the last test the daemon is stopped and `process.env` is what it was before the file.
 */
export function realKata(options: RealKataOptions) {
  const store = kataStore(options.prefix, options.author, options.env, options.project, options.launch);
  // The previous test's environment is undone when the next one starts, not in an afterEach: a file's own afterEach
  // (a session shutdown, say) runs after this fixture's and still needs the adopted store.
  const restore = () => undoEnv(store);
  beforeAll(async () => {
    await startDaemon(store);
    if (options.project) await store.text(["init", "--project", options.project]);
  }, START_BUDGET);
  beforeEach(() => {
    restore();
    resetAll();
    const saved = SCRUBBED_ENV.map(key => [key, process.env[key]] as const);
    const unadopt = options.adopt ? adoptIsolatedKata(store.binary, store.home) : undefined;
    for (const key of SCRUBBED_ENV) delete process.env[key];
    // A session's derived inbox address changes what most tests see; only the tests of that feature turn it on.
    for (const key of SESSION_INBOX_VARS) process.env[key] = "0";
    Object.assign(process.env, TEST_DEFAULTS, { KATA_AUTHOR: options.author, ...options.process });
    applied.push({ by: store, undo: () => {
      unadopt?.();
      for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value;
    } });
  });
  // A call through `store.run` that a host still runs when the file ends (its background work) starts a daemon again when
  // it lands after the stop; `end` stops the daemon only once no such call is running. Adopted hosts that spawn kata from PATH are not tracked.
  afterAll(async () => { stopMcpServers(); await store.run.end(); restore(); resetAll(); });
  return store;
}

// One counter for every fixture in the process. The adapters keep lead and delegate records per session id in module
// state, so when several files run in one `bun test` process (KATA_TEST_JOBS=1) their session ids must not repeat.
let sequence = 0;
export const unique = () => ++sequence;

type Callback = (...args: any[]) => any;
/** Asserts a promise rejects with an error whose message matches. `expect(...).rejects.toThrow` is typed as returning nothing, so awaiting it trips the linter. */
export async function expectRejection(promise: Promise<unknown>, message: RegExp): Promise<void> {
  try { await promise; } catch (error) { expect(error instanceof Error ? error.message : String(error)).toMatch(message); return; }
  throw new Error(`expected a rejection matching ${message}`);
}

/** Callbacks by name, as a host keeps them: `fire` runs every one registered for the name, in order, and returns the last result that is not undefined. */
export function registry() {
  const callbacks = new Map<string, Callback[]>();
  return {
    callbacks,
    on: (name: string, callback: Callback) => { callbacks.set(name, [...(callbacks.get(name) || []), callback]); },
    async fire(name: string, ...args: any[]) {
      let result;
      for (const callback of callbacks.get(name) || []) { const next = await callback(...args); if (next !== undefined) result = next; }
      return result;
    },
  };
}

export interface FakeHostOptions {
  /** Runs Kata for every exec the adapter issues and `before` does not answer. */
  run: (args: string[], opts: any) => Promise<any>;
  cwd: string;
  sid?: string;
  header?: any;
  /** The session branch; `appendEntry` adds to it. */
  entries?: any[];
  /** Answers an exec instead of Kata; undefined falls through to `run`. */
  before?: (args: string[], opts: any) => Promise<any> | any;
  /** Replaces the exec: neither `before` nor `run` is consulted. */
  exec?: (file: string, args: string[], opts: any) => Promise<any>;
  /** Answers the exec of `agentsview` instead of `exec`, `before` and `run`. */
  agentsview?: ReturnType<typeof fakeAgentsview>;
}

/**
 * What the fake omp and pi hosts share. `api` is the part of the extension API both adapters use (tool, session entries,
 * event handlers, a recording exec) and `ctx` the part of the context (session manager, UI); each host adds its own
 * members to both before it loads its adapter. `answered(verb)` settles once an exec of that verb ended, whichever way it was answered.
 */
export function fakeHost(options: FakeHostOptions) {
  let tool: any, todoBackend: any;
  const handlers = registry();
  const entries: any[] = options.entries || [], calls: string[][] = [], notices: any[] = [], widgets: any[] = [];
  const answers = new Map<string, PromiseWithResolvers<void>>();
  const answer = (verb: string) => answers.get(verb) ?? answers.set(verb, Promise.withResolvers<void>()).get(verb)!;
  const ctx: any = {
    cwd: options.cwd,
    sessionManager: { getSessionId: () => options.sid, getBranch: () => entries, getEntries: () => entries, getHeader: () => options.header },
    ui: { notify: (...args: any[]) => notices.push(args), setWidget: (...args: any[]) => widgets.push(args) },
  };
  const api: any = {
    registerTool: (value: any) => tool = value,
    registerTodoBackend: (value: any) => { todoBackend = value; },
    appendEntry: (customType: string, data: any) => entries.push({ id: `entry-${entries.length + 1}`, type: "custom", customType, data }),
    on: handlers.on,
    // pi.exec takes no stdin; `execKata` is the runtime route that does.
    exec: (file: string, args: string[], { input: _input, ...opts }: any) => execKata(file, args, opts),
  };
  async function execKata(file: string, args: string[], opts: any) {
    if (options.agentsview?.claims(file)) return options.agentsview.run(args, opts);
    calls.push(args);
    try {
      if (options.exec) return await options.exec(file, args, opts);
      return await options.before?.(args, opts) ?? await options.run(args, opts);
    } finally { answer(args[0]).resolve(); }
  }
  const call = (params: any, context: any = ctx, callId = "fixture") => tool.execute(callId, params, undefined, undefined, context);
  return { api, execKata, ctx, sid: options.sid, entries, calls, notices, widgets, handlers: handlers.callbacks,
    get tool() { return tool; },
    /** The todo backend the adapter registered, if any. */
    get todoBackend() { return todoBackend; },
    answered: (verb: string) => answer(verb).promise,
    event: (name: string, data: any = {}, context: any = ctx) => handlers.fire(name, data, context),
    call,
    /** Plans `items`; returns the plan parent. */
    async init(items: string[]) { const result = await call({ op: "init", items }); expect(result.isError).toBeUndefined(); return result.details.kata.parent; },
  };
}

/**
 * Points this process at one fixture's throwaway store and puts its Kata binary first on PATH as `kata`.
 * The omp adapter spawns its own transcript closes itself, outside the fake host's exec, using the
 * process environment and the default executable name. Returns the restore function.
 */
function adoptIsolatedKata(binary: string, home: string): () => void {
  assertIsolated({ ...process.env, KATA_HOME: home });
  const bin = path.join(path.dirname(home), "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(path.join(bin, "kata"))) symlinkSync(binary, path.join(bin, "kata"));
  const saved = { PATH: process.env.PATH, KATA_HOME: process.env.KATA_HOME };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.KATA_HOME = home;
  return () => {
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  };
}

/**
 * A stand-in for the `agentsview` executable: a host fixture's exec hands it every call whose file is `agentsview` (`claims`),
 * and it records the label commands. `behavior` picks what the next calls do: succeed, exit 1, reject as a missing executable,
 * or hang until `release()`.
 */
export function fakeAgentsview() {
  const runs: { args: string[]; cwd: string; timeout: number }[] = [];
  const gate = Promise.withResolvers<void>();
  const fake = {
    behavior: "ok" as "ok" | "exit1" | "missing" | "hang",
    runs,
    claims: (file: string) => file === "agentsview",
    /** The labels asked for, as `<session id> <label>`. */
    get labels() { return runs.map(run => `${run.args[2]} ${run.args[3]}`); },
    release: () => gate.resolve(),
    async run(args: string[], opts: { cwd: string; timeout: number }) {
      runs.push({ args, cwd: opts.cwd, timeout: opts.timeout });
      if (fake.behavior === "missing") throw Object.assign(new Error("spawn agentsview ENOENT"), { code: "ENOENT" });
      if (fake.behavior === "hang") { await gate.promise; return { code: 1, stdout: "", stderr: "", killed: true }; }
      return fake.behavior === "exit1" ? { code: 1, stdout: "", stderr: "fatal: invalid session labels" } : { code: 0, stdout: "", stderr: "" };
    },
  };
  return fake;
}

/**
 * omp's context timer on `ctx` (`setTimeout`, `clearTimer`): the host owns the retry timers the core arms. Returns the timers armed and not
 * cleared; a test fires one by calling its `run`.
 */
export function hostTimers(ctx: object): Set<{ run: () => void }> {
  const timers = new Set<{ run: () => void }>();
  Object.assign(ctx, {
    setTimeout: (callback: () => void) => { const timer = { run: callback }; timers.add(timer); return timer; },
    clearTimer: (timer: { run: () => void }) => { timers.delete(timer); },
  });
  return timers;
}

/** What a deferred close tells the model about its retry, as the core words it. */
export const retryNote = "the plugin retries until the throttle window clears";

/** A retry deadline passes while `fn` runs, without sleeping: a throttled close is due again. */
export async function later<T>(fn: () => Promise<T>): Promise<T> {
	setSystemTime(new Date(Date.now() + 2 * LIMITS.retryMs));
	try { return await fn(); } finally { setSystemTime(); }
}

/**
 * Runs `fn` with `limits.boundMs` (what a prompt waits for the reads it needs) raised to `ms`: a loaded machine must not turn a read that answers
 * into one that ran out. `limits` is the LIMITS of the host under test (`plugins/<host>/limits`), not core's: each host loads its own vendored copy.
 */
export async function withBound<T>(limits: { readonly boundMs: number }, ms: number, fn: () => Promise<T>): Promise<T> {
	const writable = limits as { boundMs: number }, saved = writable.boundMs;
	writable.boundMs = ms;
	try { return await fn(); } finally { writable.boundMs = saved; }
}

/**
 * Wraps a test body so it runs with `limits[key]` shortened to `ms` and restored after. For waits a test must run out (a held replace, an
 * unanswering Kata): the shipped bound is seconds long. `limits` is the LIMITS of the host under test, as for `withBound`.
 */
export function shortened<L extends object>(limits: L, key: keyof L & string, ms: number, body: () => Promise<void>): () => Promise<void> {
	return async () => {
		const writable = limits as Record<string, number>, saved = writable[key]!;
		writable[key] = ms;
		try { await body(); } finally { writable[key] = saved; }
	};
}

// Reads until `done` accepts the value or `ms` pass; returns the last value read. The deadline uses `clock`, `performance.now()`
// by default: tests that pin the clock with `setSystemTime` freeze `Date.now()`, and a test that pins `performance.now` itself passes `Date.now`.
export async function poll<T>(read: () => T | Promise<T>, done: (value: T) => boolean, ms: number, clock: () => number = () => performance.now()): Promise<T> {
  const end = clock() + ms;
  let value = await read();
  while (!done(value) && clock() < end) {
    await new Promise(resolve => setTimeout(resolve, 25));
    value = await read();
  }
  return value;
}
/** Polls `condition` until it holds or `ms` pass; returns its final value. */
export const until = (condition: () => boolean, ms = 8000, clock?: () => number): Promise<boolean> => poll(condition, Boolean, ms, clock);
/** The pids of the live-inbox event streams a host started for `cwd`: matched on the argv the core builds (`followerArgv`), so a change of that argv cannot make this return `[]` for a follower that runs. */
export const inboxChildren = (cwd: string): string[] => Bun.spawnSync(["pgrep", "-f", followerArgv("", cwd, { args: [], workspace: true }).slice(1).join(" ")]).stdout.toString().split("\n").filter(Boolean);
/**
 * Reads `read()` until it equals `expected` or `ms` pass, then asserts on the last value, so a wrong
 * value still fails and shows what was seen. For state a plugin settles in the background after the
 * event handler returned (the core bounds how long a handler waits for it).
 */
export async function eventually<T>(read: () => Promise<T>, expected: Awaited<T>, ms = 8000, clock?: () => number): Promise<void> {
  expect(await poll(read, value => Bun.deepEquals(value, expected), ms, clock)).toEqual(expected);
}
/** The plan a todo result reports. A call from another identity reports a notice and no plan. */
export function planOf(result: TodoResult): PlanView {
  if (!result.view) throw new Error(`The todo result holds no plan: ${result.notice}`);
  return result.view;
}
/** The Kata parent a todo result names. A local plan, an empty one or one whose items all name tickets has none. */
export function planParent(result: TodoResult): string {
  const parent = planOf(result).parent;
  if (!parent) throw new Error(`The todo result names no Kata parent: ${JSON.stringify(result.view ?? result.notice)}`);
  return parent;
}
/**
 * Whether `work` finishes within `ms`, for a test that holds what `work` may or may not wait for (Kata's answer, say).
 * Expecting true shows `work` does not wait for it: the default `ms` only turns a hang into a failure and is far longer
 * than a pass takes, so a loaded machine never fails on it. Expecting false, with a short `ms`, shows `work` does
 * wait: a correct `work` cannot finish while the thing is held, so load never fails that either.
 */
export async function finishes(work: Promise<unknown>, ms = 5000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms); })]); }
  finally { clearTimeout(timer); }
}

/** A close message and evidence that Kata accepts, for the tests whose subject is not the proof itself. */
export const MESSAGE = "Implemented this isolated fixture and verified its behavior with the regression suite.";
export const EVIDENCE = ["test:bun test fixture"];

/**
 * Holds the Kata calls `applies` accepts until `release()`: `before` goes in a host's `before` option or an exec wrapper.
 * `entered` settles when the first held call arrives, `held` counts them. A released call goes to Kata, or to `then`
 * when given, which answers in Kata's place so a test can fail the call after the wait.
 */
export function holdKata(applies: (args: string[], opts: any) => boolean = () => true, then?: (args: string[], opts: any) => Promise<any> | any) {
  const gate = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  let held = 0;
  return {
    before: async (args: string[], opts: any) => {
      if (!applies(args, opts)) return undefined;
      held++; reached.resolve();
      await gate.promise;
      return then?.(args, opts);
    },
    entered: reached.promise,
    release: () => gate.resolve(),
    get held() { return held; },
  };
}

/** `holdKata` for the one call `applies` accepts after `arm()`: calls before the arming and after that call pass at once. */
export function holdNext(applies: (args: string[], opts: any) => boolean = () => true) {
  let armed = false;
  const hold = holdKata((args, opts) => {
    if (!armed || !applies(args, opts)) return false;
    armed = false;
    return true;
  });
  return {
    before: hold.before,
    entered: hold.entered,
    release: hold.release,
    arm: () => { armed = true; },
  };
}

/**
 * What the delegate's prompt holds for it: its issue, its teammate and the close command it is told to run, with the two
 * placeholders (the message and the evidence) still to fill. `close` is undefined when the prompt has no such command.
 */
export function assignmentOf(system: string) {
	const assignment = parseAssignment(system);
	if (!assignment) throw new Error(`The prompt holds no Kata assignment: ${system.slice(0, 200)}`);
	const prefix = /Run Kata as: (.+?) <command>/.exec(system)?.[1];
	const close = prefix && /close it: (close '[^']*' --done) --message '<[^']*>' --evidence '<[^']*>'/.exec(system)?.[1];
	return { ...assignment, close: close ? `${prefix} ${close}` : undefined };
}

export const attachmentDescriptor = { name: "report.pdf", media_type: "application/pdf", size: 1234, docbank_version: "01234567-89ab-cdef-0123-456789abcdef" };
export const attachmentIdOf = (selector: string) => createHash("sha256").update(selector).digest("hex").slice(0, 32);
// The result shape of pi's and omp's exec (`code`) and of Claude Code's (`exitCode`).
const answer = (code: number, stdout: string, stderr: string) => ({ code, exitCode: code, stdout, stderr, killed: false, isStdoutTruncated: false, isStderrTruncated: false });
/**
 * A `before` hook for `docbank attachments link`, which the isolated store cannot run (no Docbank): it answers the link with an
 * attachment id derived from the selector and records the reference on the issue as Kata would (`attachment.<id>` metadata, one
 * revision), so a close citing `attachment:<id>` is checked by the real Kata. `fail` answers a selector with Kata's error envelope.
 * `before` goes in a host's `before` option; `links` holds the argv of every link call.
 */
export function docbankLink(store: { kata(args: string[]): Promise<any> }, options: { fail?: (selector: string) => { code: string; message: string; exit?: number } | undefined; moves?: boolean } = {}) {
  const links: string[][] = [];
  return {
    links,
    before: async (argv: string[]) => {
      // The host's argv starts at the verb (pi, omp) or at the executable (Claude Code).
      const at = argv.indexOf("docbank"), args = argv.slice(at);
      if (at < 0 || at > 1 || args[1] !== "attachments" || args[2] !== "link") return undefined;
      links.push(args);
      const [issue, selector] = [args[3], args[4]];
      const failure = options.fail?.(selector);
      if (failure) return answer(failure.exit ?? 1, "", JSON.stringify({ error: { kind: "internal", code: failure.code, message: failure.message, exit_code: failure.exit ?? 1 } }) + "\n");
      const id = attachmentIdOf(selector);
      if (options.moves !== false) await store.kata(["meta", "set", issue, `attachment.${id}`, JSON.stringify(attachmentDescriptor), "--json-value", "--json"]);
      return answer(0, JSON.stringify({ attachment_id: id, attachment: attachmentDescriptor }) + "\n", "");
    },
  };
}

/** What `kata whoami --json` answers when the daemon names the actor (token identity): the one source a derived session inbox address trusts. A real Kata in a test names its actor from KATA_AUTHOR, which is `source: "env"` and so unconfirmed. */
export const daemonWhoami = (actor: string) => JSON.stringify({ kata_api_version: 1, actor, source: "daemon" });
