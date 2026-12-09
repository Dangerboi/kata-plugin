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
export type CodexCall = { agentPath: string; text: string; ref?: string };
export type CodexState = {
  entries: SavedEntry[]; plans: CodexPlan; delegates: DelegateRecord[]; calls: CodexCall[]; stopAttempts?: number; stopProgressed?: boolean;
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

// What Codex 0.174.0 answers an accepted update_plan with; the mirror runs only on it.
export const PLAN_UPDATED = "Plan updated";

// A section the recipient already holds is not sent again: only the text that differs from what was last sent goes out.
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const toldOf = (state: CodexState, recipient: string) => (state.told ??= {})[recipient] ??= {};
export function changed(state: CodexState, recipient: string, key: "rules" | "plan" | "assignment", text: string): string {
  const told = toldOf(state, recipient);
  if (!text || told[key] === digest(text)) return "";
  told[key] = digest(text);
  return text;
}
// The plan section, known only when the core has read the plan: a known empty plan clears what the model holds.
export function planChange(state: CodexState, recipient: string, plan: string | undefined): string {
  if (plan === undefined) return "";
  if (plan) return changed(state, recipient, "plan", plan);
  const told = toldOf(state, recipient);
  if (told.plan === undefined || told.plan === digest("")) { told.plan = digest(""); return ""; }
  told.plan = digest("");
  return "The current Kata plan has been cleared; earlier plan messages no longer apply.";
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
const fileOf = (id: string) => path.join(dataRoot(), "session", `${safeId(id)}.json`);
const lockOf = (id: string) => `${fileOf(id)}.lock`;

async function acquire(id: string, waitMs: number): Promise<string> {
  await mkdir(path.dirname(fileOf(id)), { recursive: true });
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  // Keep lock contention short enough to leave the hook time for its core call.
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    try {
      await mkdir(lockOf(id));
      await writeFile(path.join(lockOf(id), "owner"), token);
      return token;
    } catch {
      try {
        const info = await stat(lockOf(id));
        const age = Date.now() - info.mtimeMs;
        const owner = await readFile(path.join(lockOf(id), "owner"), "utf8").catch(() => "");
        // A process can die while its lock is young. Reap a lock whose owner
        // is definitely gone instead of waiting for an arbitrary age threshold.
        // During mkdir/writeFile there is briefly no owner file, so only reap
        // that state after it has also aged past the write race.
        if (owner || age > 1_000) {
          const ownerPid = Number(owner.split(":", 1)[0]);
          let alive = false;
          if (Number.isInteger(ownerPid) && ownerPid > 0) {
            try { process.kill(ownerPid, 0); alive = true; } catch (error) { alive = (error as NodeJS.ErrnoException).code === "EPERM"; }
          }
          if (!alive) {
            const currentOwner = await readFile(path.join(lockOf(id), "owner"), "utf8").catch(() => "");
            if (currentOwner === owner) await rm(lockOf(id), { recursive: true, force: true });
          }
        }
      } catch { /* owner may have released it between stat and rm */ }
      await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now()))));
    }
  }
  throw new Error(`Timed out acquiring Codex state lock for ${safeId(id)}`);
}

async function releaseFile(id: string, token: string): Promise<void> {
  const owner = await readFile(path.join(lockOf(id), "owner"), "utf8").catch(() => "");
  if (owner === token) await rm(lockOf(id), { recursive: true, force: true }).catch(() => undefined);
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

async function load(id: string): Promise<CodexState> {
  try {
    const value = JSON.parse(await readFile(fileOf(id), "utf8"));
    return { entries: [], plans: [], delegates: [], ...value, calls: Array.isArray(value.calls) ? value.calls : [] };
  } catch { return { entries: [], plans: [], delegates: [], calls: [] }; }
}

async function save(id: string, state: CodexState) {
  await mkdir(path.dirname(fileOf(id)), { recursive: true });
  const target = fileOf(id), temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, JSON.stringify(state));
  await rename(temporary, target);
}

export async function withCore<T>(event: CodexEvent, fn: (core: KataCore, ctx: ReturnType<typeof hostContext>, state: CodexState, save: () => Promise<void>, root: KataCore) => Promise<T>): Promise<T> {
  const id = String(event.session_id || "unknown");
  const token = await acquire(id, event.hook_event_name === "SessionEnd" ? 500 : 5_000);
  try {
    const state = await load(id);
    const records = new Map(state.delegates.map(record => [record.id, record]));
    const log = entryLog({ entries: state.entries, save: async entries => { state.entries = entries; await save(id, state); }, debug: () => {} });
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
    const fast = event.hook_event_name === "PostToolUse" && ["Bash", "apply_patch"].includes(String(event.tool_name || ""));
    // A Kata MCP result may bind the plan parent, which waits behind the session's start in the core's queue: it is not a fast call.
    // A child's start is decided against the lead's plan, so its SubagentStart enters the lead's session first.
    if (agent && event.hook_event_name === "SubagentStart") await root.session.start(hostContext({ cwd, id, entries: () => log.entries, ui }), { wait: 1500 }).catch(() => undefined);
    await core.session.start(ctx, { wait: event.hook_event_name === "SessionEnd" || fast ? 0 : 1500 }).catch(() => undefined);
    if (!fast && event.hook_event_name !== "SessionEnd") await root.session.inboxReady();
    const persist = async () => { state.entries = log.entries; state.delegates = [...records.values()]; await save(id, state); };
    const result = await fn(core, ctx, state, persist, root);
    if (!agent && event.hook_event_name !== "SessionEnd") outgoing.warnings.push(...drainWarnings(state));
    await persist();
    await log.settled();
    log.freeze();
    return result;
  } finally {
    await releaseFile(id, token);
  }
}
