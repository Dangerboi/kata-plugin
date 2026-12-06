import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createKataCore, type KataCore } from "../core/kata-core";
import { recordStore, type DelegateRecord } from "../core/delegates";
import { entryLog, hostContext } from "../core/host-session";
import type { SavedEntry } from "../core/host-types";
import { execKata, nodePlatform } from "../core/node-host";
import { NO_JOB } from "../core/kata-cli";
import { NATIVE_WORDING } from "../core/wording";

export type CodexPlan = { name: string; tasks: { content: string; status: "pending" | "in_progress" | "completed" }[] }[];
export type CodexReservation = { ref?: string; ticket?: boolean; title?: string; blocked?: { ref: string; workspace?: string } };
export type CodexCall = { id: string; text: string; name?: string; agent?: string; taskName?: string; agentPath?: string; nickname?: string; agentId?: string; childId?: string; started?: boolean; reserved?: CodexReservation[] };
// A v2 spawn result can identify a task but not the child that will emit
// SubagentStart. Keep a tombstone for that unbindable start so it cannot make
// a later same-type spawn consume another call's reservation.
export type CodexStart = { agentType?: string; taskName?: string; nickname?: string; agentPath?: string };
export type CodexUnboundStart = { id: string; agentType?: string; taskName?: string; nickname?: string; agentPath?: string };
export type CodexState = { entries: SavedEntry[]; plans: CodexPlan; delegates: DelegateRecord[]; calls: CodexCall[]; pendingStarts?: CodexStart[]; unboundStarts?: CodexUnboundStart[]; stopAttempts?: number; stopProgressed?: boolean };
export type CodexEvent = Record<string, any> & { session_id?: string; cwd?: string; hook_event_name?: string; tool_name?: string; tool_input?: any; tool_output?: any };

export function selectDelegateCall(calls: readonly CodexCall[], agentId?: string, taskName?: string, childId?: string): CodexCall | undefined {
  if (agentId || childId) {
    const matches = calls.filter(call => (agentId && (call.agentId === agentId || call.nickname === agentId)) || (childId && call.childId === childId));
    return matches.length === 1 ? matches[0] : undefined;
  }
  if (taskName) {
    const matches = calls.filter(call => !call.started && (call.taskName === taskName || call.nickname === taskName));
    return matches.length === 1 ? matches[0] : undefined;
  }
  return undefined;
}

/** Parse the fields Codex may return for a Bash hook result. */
export function codexBashDetails(response: Record<string, any>, event: Record<string, any> = {}): { exitCode: number | null; isError: boolean } {
  // `status` can be ordinary JSON in Bash stdout. Only trust the structured
  // exit fields supplied by the hook protocol.
  const rawExit = response.exit_code ?? response.exitCode;
  const exitCode = typeof rawExit === "number" ? rawExit : null;
  const isError = event.is_error === true || event.isError === true || event.error !== undefined ||
    response.is_error === true || response.isError === true || response.error !== undefined ||
    (exitCode !== null && exitCode !== 0);
  return { exitCode, isError };
}

/** Decode Codex's task_name spelling without changing shared target matching. */
export function decodeCodexTaskName(text: string, projects: ReadonlySet<string>): string {
  const lines = text.split(/\r?\n/);
  const last = lines.at(-1) ?? "";
  if (!/^[A-Za-z0-9_.-]+_[0-9a-hjkmnp-tv-z]{4,26}$/i.test(last.trim())) return text;
  const decoded = last.replace(/^([A-Za-z0-9_.-]+)_([0-9a-hjkmnp-tv-z]{4,26})$/i, (whole, encodedProject: string, shortId: string) => {
    if (projects.has(encodedProject)) return `${encodedProject}#${shortId}`;
    const normalized = encodedProject.replaceAll("-", "_");
    const candidates = [...projects].filter(project => project.replaceAll("-", "_") === normalized);
    return candidates.length === 1 ? `${candidates[0]}#${shortId}` : whole;
  });
  lines[lines.length - 1] = decoded;
  return lines.join("\n");
}

export const assistantMessage = (text: string): { role: "assistant"; content: string }[] => text.trim() ? [{ role: "assistant", content: text }] : [];

const namespace = "codex";
const dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.XDG_STATE_HOME || path.join(process.env.HOME || ".", ".local", "state"), "kata-codex");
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

async function load(id: string): Promise<CodexState> {
  try {
    const value = JSON.parse(await readFile(fileOf(id), "utf8"));
    const oldPlans = Array.isArray(value.plans) ? value.plans : [];
    const plans = oldPlans.length && typeof oldPlans[0] === "string"
      ? [{ name: "Tasks", tasks: oldPlans.map((content: string) => ({ content, status: "pending" as const })) }]
      : oldPlans;
    return { entries: [], delegates: [], ...value, plans, calls: Array.isArray(value.calls) ? value.calls : [] };
  } catch { return { entries: [], plans: [], delegates: [], calls: [] }; }
}

async function save(id: string, state: CodexState) {
  await mkdir(path.dirname(fileOf(id)), { recursive: true });
  const target = fileOf(id), temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, JSON.stringify(state));
  await rename(temporary, target);
}

// Codex invokes command hooks in separate processes, but one process can still receive several matching hooks at once.
const locks = new Map<string, Promise<void>>();

export async function withCore<T>(event: CodexEvent, fn: (core: KataCore, ctx: ReturnType<typeof hostContext>, state: CodexState, save: () => Promise<void>, root: KataCore) => Promise<T>): Promise<T> {
  const id = String(event.session_id || event.thread_id || "unknown");
  const previous = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const chain = previous.then(() => current);
  locks.set(id, chain);
  await previous;
  // Leave enough of Codex's hook budget for the operation itself. A lock held
  // by another hook is an availability issue, so hook.ts denies guarded tools
  // when this bounded wait expires and asks Codex to retry.
  let token: string;
  try {
    token = await acquire(id, event.hook_event_name === "SessionEnd" ? 500 : 5_000);
  } catch (error) {
    release();
    if (locks.get(id) === chain) locks.delete(id);
    throw error;
  }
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
      executable: process.env.KATA_EXECUTABLE || "kata",
      executableVars: ["KATA_EXECUTABLE"],
      env: name => process.env[name],
      closeParent: "shutdown",
      native: true,
      wording: {
        ...NATIVE_WORDING,
        tool: "update_plan",
        plan: "Use update_plan.",
        planFirst: "Call update_plan first.",
        list: "Codex's update_plan list",
        refresh: "Send the whole update_plan list again to refresh.",
        leftOut: "Resend the complete update_plan list with omitted work restored.",
        retryTakeover: "ask the user to take over the issue, then resend the update_plan list",
        takeOverFirst: "ask the user to take over the issue before delegating it",
        planUnder: ticket => `create each one with kata create --parent ${ticket}`,
        bind: ref => `the bare kata claim ${ref}`,
        planIn: folder => `start the next session in ${folder}`,
      },
      delegateHost: { status: "codex.status", parentAgent: "codex.parent_agent", normalizeSpawnText: decodeCodexTaskName },
    });
    const ctx = hostContext({ cwd, id: eventId, entries: () => log.entries, ...(agent ? { delegate: agent } : {}) });
    const core = agent ? root.delegate(agent) : root;
    const fast = event.hook_event_name === "PostToolUse" && ["Bash", "apply_patch"].includes(String(event.tool_name || ""));
    await core.session.start(ctx, { wait: event.hook_event_name === "SessionEnd" || fast ? 0 : 1500 }).catch(() => undefined);
    const persist = async () => { state.entries = log.entries; state.delegates = [...records.values()]; await save(id, state); };
    const result = await fn(core, ctx, state, persist, root);
    await persist();
    await log.settled();
    log.freeze();
    return result;
  } finally {
    release();
    if (locks.get(id) === chain) locks.delete(id);
    await releaseFile(id, token);
  }
}

export { NO_JOB };
