import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createKataCore, type KataCore } from "../core/kata-core";
import { recordStore, type DelegateRecord } from "../core/delegates";
import { entryLog, hostContext } from "../core/host-session";
import type { SavedEntry } from "../core/host-types";
import { execKata, nodePlatform } from "../core/node-host";
import { ID_CHAR } from "../core/refs";
import { WORDING } from "./codex-wording";
import { LIMITS } from "../core/limits";
import { mcpServers, mcpVerb, type McpServers } from "../core/mcp";

export type CodexPlan = { name: string; tasks: { content: string; status: "pending" | "in_progress" | "completed" }[] }[];
// A lead spawn waiting for its child. `agentPath` is the child's exact Codex agent path, its one binding key; `ref` the plan item it reserved.
export type CodexCall = { agentPath: string; text: string; ref?: string; at?: number };
export type CodexState = {
  entries: SavedEntry[]; plans: CodexPlan; delegates: DelegateRecord[]; calls: CodexCall[]; stopAttempts?: number; stopProgressed?: boolean;
  // The Stop reminders given since the user's last prompt: the count a reminder shows (progress between them does not reset it).
  reminders?: number;
  inboxes?: Record<string, { polledAt: number; delivered?: string }>;
  // What each recipient (`lead`, or a delegate's agent_id) already holds in its context, as hashes of the sections last sent.
  told?: Record<string, { rules?: string; plan?: string; assignment?: string }>;
  // The MCP servers (tool-name prefixes) whose `kata_create` and `kata_comment` answered like Kata's, and those that answered like another server's.
  mcp?: { kata: string[]; foreign: string[] };
  // Notices the lead was told once in this session.
  notices?: { updatePlan?: boolean };
  // The core's warnings for the user, newest last (at most 10, one per message); `delivered` ones have gone out in a hook's systemMessage.
  warnings?: { message: string; level?: string; at: number; delivered?: boolean }[];
};
export type CodexEvent = Record<string, any> & { session_id?: string; cwd?: string; hook_event_name?: string; tool_name?: string; tool_input?: any; tool_response?: any };

// Codex's `task_name` takes lowercase letters, digits and underscores only, so the lead writes a plan item's ref
// `<project>#<short_id>` as `<project>_<short_id>` with every other character as `_`. Its last segment, when it is a
// Kata short id, is added as `#<short_id>` for shared matching after the hook verifies the complete encoded ref.
export function codexSpawnText(taskName: string): string {
  const id = new RegExp(`_(${ID_CHAR}{4,26})$`).exec(taskName)?.[1];
  return id ? `${taskName} #${id}` : taskName;
}

// How long a hook may run: Codex's own timeout is 10 s (3 s for SessionEnd), so a hook plans for less and saves its state before that.
const STARTED = Date.now() - performance.now();
export const hookBudgetMs = (name: string) => name === "SessionEnd" ? 2_500 : 8_000;
// Milliseconds of the hook's budget left, less `reserve` kept for what must follow (saving, printing).
export const hookLeft = (name: string, reserve = 0): number => Math.max(0, STARTED + hookBudgetMs(name) - reserve - Date.now());
// Aborts a little before the hook's budget ends, for the core's waits that take a signal.
export const hookSignal = (name: string): AbortSignal => AbortSignal.timeout(hookLeft(name, 1_200));
// What the hook has to say on stderr (Codex shows it); the hook prints it with its answer and exits.
export const notes: string[] = [];
// What the one deadline timer of the hook may do before it prints: save the state and give up the lock, each in a moment, whatever the work is stuck on.
export const atDeadline: { save?: () => Promise<void>; release?: () => Promise<void>; freeze?: () => void } = {};
// How long a spawn's reservation waits for its child's start before it counts as a spawn Codex rejected.
export const CALL_KEEP_MS = 60_000;

// Whether this PostToolUse is the lead's Kata claim or close, whose adoption the core finishes in the background: such a hook waits for it before it saves.
export function bindsOrCloses(event: CodexEvent): boolean {
  if (event.hook_event_name !== "PostToolUse" || (typeof event.agent_id === "string" && event.agent_id)) return false;
  const tool = String(event.tool_name || ""), verb = mcpVerb(tool);
  if (verb) return verb === "claim" || verb === "close";
  const command = event.tool_input?.command;
  return tool === "Bash" && typeof command === "string" && /\bkata\b/.test(command) && /\b(claim|close)\b/.test(command);
}

// What Codex 0.174.0 answers an accepted update_plan with; the mirror runs only on it.
export const PLAN_UPDATED = "Plan updated";

// A section the recipient already holds is not sent again: only the text that differs from what was last sent goes out.
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const toldOf = (state: CodexState, recipient: string) => (state.told ??= {})[recipient] ??= {};
// What `changed` and `planChange` would send, with the mark that it was sent left to the caller: a hook marks in the step that sets its answer, after every wait, so one cut off before
// that leaves the text unsent and still due. `fresh`: the recipient's context was reset, so nothing counts as told.
export type Pending = { text: string; mark: () => void };
export function pendingChange(state: CodexState, recipient: string, key: "rules" | "plan" | "assignment", text: string, fresh = false): Pending {
  if (!text || (!fresh && toldOf(state, recipient)[key] === digest(text))) return { text: "", mark: () => undefined };
  return { text, mark: () => { toldOf(state, recipient)[key] = digest(text); } };
}
// The plan section, known only when the core has read the plan: a known empty plan clears what the model holds.
export function pendingPlan(state: CodexState, recipient: string, plan: string | undefined, fresh = false): Pending {
  if (plan === undefined) return { text: "", mark: () => undefined };
  if (plan) return pendingChange(state, recipient, "plan", plan, fresh);
  const told = fresh ? {} as { plan?: string } : toldOf(state, recipient);
  const cleared = !(told.plan === undefined || told.plan === digest(""));
  return { text: cleared ? "The current Kata plan has been cleared; earlier plan messages no longer apply." : "", mark: () => { toldOf(state, recipient).plan = digest(""); } };
}
export function changed(state: CodexState, recipient: string, key: "rules" | "plan" | "assignment", text: string): string {
  const pending = pendingChange(state, recipient, key, text);
  pending.mark();
  return pending.text;
}
export function planChange(state: CodexState, recipient: string, plan: string | undefined): string {
  const pending = pendingPlan(state, recipient, plan);
  pending.mark();
  return pending.text;
}
// The recipient's context was reset or never existed: it holds nothing.
export const forget = (state: CodexState, recipient: string) => { delete (state.told ??= {})[recipient]; };

// Whether a spawn whose task_name names no plan item gets an item of its own (`KATA_CODEX_DELEGATES=off` leaves it untracked).
export const trackFreeSpawns = (): boolean => process.env.KATA_CODEX_DELEGATES?.trim().toLowerCase() !== "off";

// The plan phase a free-form spawn's item lands in.
export const SPAWN_PHASE = "Codex subagents";

// The servers the session has learned (each hook is a process of its own), and their saving back into the state.
export const learnedServers = (state: CodexState): McpServers => { const servers = mcpServers(); for (const prefix of state.mcp?.kata ?? []) servers.kata.add(prefix); for (const prefix of state.mcp?.foreign ?? []) servers.foreign.add(prefix); return servers; };
export const keepServers = (state: CodexState, servers: McpServers) => { state.mcp = { kata: [...servers.kata], foreign: [...servers.foreign] }; };

export const assistantMessage = (text: string): { role: "assistant"; content: string }[] => text.trim() ? [{ role: "assistant", content: text }] : [];

const namespace = "codex";
const MAX_WARNINGS = 10;

// A warning the core raises for the user: kept once per message until a lead hook says it.
function warn(state: CodexState, message: string, level?: string) {
  const list = state.warnings ??= [];
  if (list.some(item => item.message === message)) return;
  list.push({ message, ...(level ? { level } : {}), at: Date.now() });
  if (list.length > MAX_WARNINGS) list.splice(0, list.length - MAX_WARNINGS);
}

// What the lead's hooks said to the user in this process: the core's warnings not yet delivered.
export const outgoing: { warnings: string[] } = { warnings: [] };

function drainWarnings(state: CodexState): string[] {
  const fresh = (state.warnings ?? []).filter(item => !item.delivered);
  for (const item of fresh) item.delivered = true;
  return fresh.map(item => item.message);
}
export const dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.XDG_STATE_HOME || path.join(process.env.HOME || ".", ".local", "state"), "kata-codex");
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown";
export const fileOf = (id: string) => path.join(dataRoot(), "session", `${safeId(id)}.json`);
export const lockOf = (id: string) => `${fileOf(id)}.lock`;

// A hook plus its settling never runs longer than this, so a lock older than it belongs to a hook that is gone (a reused process id, or one this user may not signal).
export const LOCK_MAX_AGE_MS = 30_000;
const CONTENDED = new Set(["ENOTEMPTY", "EEXIST", ...(process.platform === "win32" ? ["EPERM", "EACCES"] : [])]);
const unique = () => `${process.pid}-${Math.random().toString(36).slice(2)}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.max(1, ms)));

// What a lock's owner file says, and whether the lock is gone: its owner is dead, or it is older than any hook runs. Undefined when it is still held.
async function judge(lock: string): Promise<string | undefined> {
  const info = await stat(lock).catch(() => undefined);
  if (!info) return undefined;
  const owner = await readFile(path.join(lock, "owner"), "utf8").catch(() => "");
  const [pidText, startedText] = owner.split(":");
  const started = Number(startedText), age = Date.now() - (Number.isFinite(started) && started > 0 ? started : info.mtimeMs);
  // A lock made by this code always holds its owner; one without is from an older version, or vanished while it was read: only its age says.
  if (!owner) return age > LOCK_MAX_AGE_MS ? owner : undefined;
  const pid = Number(pidText);
  let alive = false;
  if (Number.isInteger(pid) && pid > 0) {
    try { process.kill(pid, 0); alive = true; } catch (error) { alive = (error as NodeJS.ErrnoException).code === "EPERM"; }
  }
  return !alive || age > LOCK_MAX_AGE_MS ? owner : undefined;
}

// Removes a lock judged gone by renaming it away first, so a second reaper that judged the same lock finds nothing to delete. What the rename moved is
// checked against what was judged: when it is another holder's lock (it was taken between the judgement and the rename), it is put back, and when the
// lock's place has been taken again meanwhile it is left where it is, never deleted. The residual window is that one: two holders may then overlap once.
export async function evict(lock: string, judged: string): Promise<void> {
  const away = `${lock}.reaped-${unique()}`;
  try { await rename(lock, away); } catch { return; }
  const moved = await readFile(path.join(away, "owner"), "utf8").catch(() => "");
  if (moved === judged) { await rm(away, { recursive: true, force: true }); return; }
  await rename(away, lock).catch(() => undefined);
}

export async function reap(lock: string): Promise<void> {
  const gone = await judge(lock);
  if (gone !== undefined) await evict(lock, gone);
}

// The lock is a folder that holds its owner from the moment it exists: it is made aside, with the owner inside, and renamed into place, which
// fails while another holder's folder is there. Any other failure (a full disk, a folder this user cannot write) is the real error, at once.
export async function acquire(id: string, waitMs: number): Promise<string> {
  const lock = lockOf(id);
  await mkdir(path.dirname(lock), { recursive: true });
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const staging = `${lock}.${unique()}.new`;
    await mkdir(staging);
    try {
      await writeFile(path.join(staging, "owner"), token);
      await rename(staging, lock);
      return token;
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      if (!CONTENDED.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    await reap(lock);
    if (Date.now() >= deadline) throw new Error(`Timed out acquiring Codex state lock for ${safeId(id)}`);
    await sleep(Math.min(25, deadline - Date.now()));
  }
}

export async function releaseFile(id: string, token: string): Promise<void> {
  const lock = lockOf(id);
  const owner = await readFile(path.join(lock, "owner"), "utf8").catch(() => "");
  if (owner !== token) return;
  const away = `${lock}.released-${unique()}`;
  await rename(lock, away).then(() => rm(away, { recursive: true, force: true })).catch(() => undefined);
}

export function inboxIntervalMs(): number {
  const raw = process.env.KATA_INBOX_POLL_SECONDS;
  const seconds = raw?.trim() ? Number(raw) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : LIMITS.inboxPollMs;
}

// Every hook leaves its event and time here, so status can tell hooks that never ran from hooks that did.
export async function recordHook(event: string): Promise<void> {
  try {
    await mkdir(dataRoot(), { recursive: true });
    const target = path.join(dataRoot(), "last-hook.json"), temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ event, at: Date.now() }));
    await rename(temporary, target);
  } catch { /* status only: a hook never fails for it */ }
}

export async function lastHook(root = dataRoot()): Promise<{ event: string; at: number } | undefined> {
  try {
    const value = JSON.parse(await readFile(path.join(root, "last-hook.json"), "utf8"));
    return typeof value?.event === "string" && typeof value?.at === "number" ? value : undefined;
  } catch { return undefined; }
}

// How long a session's file is kept after its last hook: older ones (and their stale lock folders) are removed when a lead session starts.
export const SESSION_KEEP_DAYS = 30;

export async function pruneSessions(currentId: string, now = Date.now()): Promise<void> {
  const folder = path.join(dataRoot(), "session"), keep = [path.basename(fileOf(currentId)), path.basename(lockOf(currentId))];
  try {
    for (const name of await readdir(folder)) {
      if (keep.includes(name)) continue;
      const target = path.join(folder, name);
      const info = await stat(target).catch(() => undefined);
      if (info && now - info.mtimeMs > SESSION_KEEP_DAYS * 86_400_000) await rm(target, { recursive: true, force: true });
    }
  } catch { /* nothing saved yet, or another hook removed it first */ }
}

export async function sessionFileCount(root = dataRoot()): Promise<number> {
  try { return (await readdir(path.join(root, "session"))).filter(file => file.endsWith(".json")).length; } catch { return 0; }
}

const fresh = (): CodexState => ({ entries: [], plans: [], delegates: [], calls: [] });

// A missing file is a new session. One that cannot be read is an error, never a new session: the next save would overwrite it. One that is not a
// state object is moved aside, for whoever wants to look at it, and the session starts again.
async function load(id: string): Promise<CodexState> {
  const file = fileOf(id);
  let text: string;
  try { text = await readFile(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fresh(); throw error; }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError("not a state object");
    return { ...fresh(), ...value, calls: Array.isArray(value.calls) ? value.calls : [] };
  } catch {
    const aside = `${file}.corrupt-${Date.now()}`;
    // A state that cannot be moved aside is not started over: the next save would overwrite it.
    await rename(file, aside);
    notes.push(`kata-codex: the saved state of session ${safeId(id)} could not be read; it was moved to ${aside} and the session starts again.\n`);
    return fresh();
  }
}

// Set once the hook has given up its lock: nothing is written after it.
let released = false;
// Every write of the session file goes through this one queue, so an older snapshot never lands after a newer one.
let writes: Promise<unknown> = Promise.resolve();
const queued = <T>(job: () => Promise<T>): Promise<T> => { const run = writes.then(job, job); writes = run.catch(() => undefined); return run; };

// Writes the state to a temporary file and renames it into place only while this hook still holds the lock (its token is the lock's owner) and has not given it up:
// a write that finds another hook's lock is dropped, since that hook read the state as it was.
export async function saveState(id: string, state: CodexState, token: string, snapshot: () => CodexState = () => state): Promise<void> {
  return queued(async () => {
    if (released) return;
    await mkdir(path.dirname(fileOf(id)), { recursive: true });
    const target = fileOf(id), temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temporary, JSON.stringify(snapshot()));
    const owner = await readFile(path.join(lockOf(id), "owner"), "utf8").catch(() => "");
    if (released || owner !== token) { await rm(temporary, { force: true }).catch(() => undefined); return; }
    await rename(temporary, target);
  });
}

export async function withCore<T>(event: CodexEvent, fn: (core: KataCore, ctx: ReturnType<typeof hostContext>, state: CodexState, save: (entries?: SavedEntry[]) => Promise<void>, root: KataCore) => Promise<T>, before?: (state: CodexState) => void): Promise<T> {
  const name = String(event.hook_event_name || "");
  const id = String(event.session_id || "unknown");
  // Wait for the lock as long as the hook can spare: a fan-out of spawns queues behind one another, each holding it for a core call or two.
  const token = await acquire(id, hookLeft(name, name === "SessionEnd" ? 1_000 : 1_500));
  // From here the deadline timer can give the lock up, whatever the hook is stuck on.
  atDeadline.release = () => { released = true; return releaseFile(id, token); };
  atDeadline.freeze = () => { released = true; };
  try {
    const state = await load(id);
    // What the hook decides without Kata is set before anything slow, so a hook that runs out of time still saves it.
    before?.(state);
    const records = new Map(state.delegates.map(record => [record.id, record]));
    const saved = () => { state.delegates = [...records.values()]; return state; };
    const log = entryLog({ entries: state.entries, save: async entries => { state.entries = entries; await saveState(id, state, token, saved); }, debug: () => {} });
    const cwd = event.cwd || process.cwd();
    const agent = typeof event.agent_id === "string" ? event.agent_id : undefined;
    const eventId = agent ?? id;
    const store = recordStore(() => records, ctx => ctx?.agent?.id ? records.get(ctx.agent.id) : undefined, record => records.set(record.id, record));
    const root = createKataCore({
      platform: nodePlatform,
      exec: (file, args, options) => execKata(file, args, { cwd: options.cwd, timeout: options.timeout, env: options.env }),
      appendEntry: (type, data) => log.append(type, data),
      delegateStore: store,
      isMain: ctx => !ctx?.agent,
    }, {
      namespace,
      executable: process.env.KATA_CODEX_EXECUTABLE || "kata",
      executableVars: ["KATA_CODEX_EXECUTABLE"],
      env: name => process.env[name],
      closeParent: "shutdown",
      native: true,
      sessionInbox: () => "codex",
      wording: WORDING,
      delegateHost: { status: "codex.status", parentAgent: "codex.parent_agent" },
    });
    // Only the lead's context can notify: a delegate's hooks never carry the lead's warnings.
    const ui = { notify: (message: string, level?: string) => warn(state, message, level) };
    const ctx = hostContext({ cwd, id: eventId, entries: () => log.entries, ...(agent ? { delegate: agent } : { ui }) });
    const core = agent ? root.delegate(agent) : root;
    // A result that needs no session start answers at once; the lead's claim or close does not: the core adopts it in the background, and the hook waits for that.
    const tool = String(event.tool_name || "");
    const fast = name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch" || !!mcpVerb(tool)) && !bindsOrCloses(event);
    const persist = (entries?: SavedEntry[]) => { state.entries = entries ?? log.entries; return saveState(id, state, token, saved); };
    atDeadline.save = persist;
    // A child's start is decided against the lead's plan, so its SubagentStart enters the lead's session first.
    if (agent && name === "SubagentStart") await root.session.start(hostContext({ cwd, id, entries: () => log.entries, ui }), { wait: 1500 }).catch(() => undefined);
    await core.session.start(ctx, { wait: name === "SessionEnd" || fast ? 0 : 1500 }).catch(() => undefined);
    if (!fast && name !== "SessionEnd") await root.session.inboxReady();
    const result = await fn(core, ctx, state, persist, root);
    if (!agent && name !== "SessionEnd") outgoing.warnings.push(...drainWarnings(state));
    await persist();
    await log.settled();
    log.freeze();
    return result;
  } finally {
    // The lock is given up through the write queue, after every write that is waiting in it.
    await queued(async () => { released = true; await releaseFile(id, token); }).catch(() => undefined);
  }
}
