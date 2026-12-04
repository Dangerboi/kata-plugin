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
export type CodexCall = { id: string; text: string; name?: string; agent?: string; taskName?: string; agentId?: string; started?: boolean };
export type CodexState = { entries: SavedEntry[]; plans: CodexPlan; delegates: DelegateRecord[]; calls: CodexCall[]; compacted?: boolean; stopAttempts?: number };
export type CodexEvent = Record<string, any> & { session_id?: string; cwd?: string; hook_event_name?: string; tool_name?: string; tool_input?: any; tool_output?: any };

const namespace = "codex";
const dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.XDG_STATE_HOME || path.join(process.env.HOME || ".", ".local", "state"), "kata-codex");
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown";
const fileOf = (id: string) => path.join(dataRoot(), "session", `${safeId(id)}.json`);
const lockOf = (id: string) => `${fileOf(id)}.lock`;

async function acquire(id: string): Promise<void> {
  await mkdir(path.dirname(fileOf(id)), { recursive: true });
  for (let attempt = 0; attempt < 240; attempt++) {
    try {
      await mkdir(lockOf(id));
      await writeFile(path.join(lockOf(id), "owner"), `${process.pid}:${Date.now()}`);
      return;
    } catch {
      try {
        const age = Date.now() - (await stat(lockOf(id))).mtimeMs;
        if (age > 15_000) await rm(lockOf(id), { recursive: true, force: true });
      } catch { /* owner may have released it between stat and rm */ }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  throw new Error(`Timed out acquiring Codex state lock for ${safeId(id)}`);
}

async function releaseFile(id: string): Promise<void> { await rm(lockOf(id), { recursive: true, force: true }).catch(() => undefined); }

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
  locks.set(id, previous.then(() => current));
  await previous;
  await acquire(id);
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
      wording: { ...NATIVE_WORDING, tool: "update_plan", list: "Codex's update_plan list", refresh: "Send the whole update_plan list again to refresh." },
      delegateHost: { status: "codex.status", parentAgent: "codex.parent_agent" },
    });
    const ctx = hostContext({ cwd, id: eventId, entries: () => log.entries, ...(agent ? { delegate: agent } : {}) });
    const core = agent ? root.delegate(agent) : root;
    await core.session.start(ctx, { wait: event.hook_event_name === "SessionEnd" ? 0 : 5000 }).catch(() => undefined);
    const persist = async () => { state.entries = log.entries; state.delegates = [...records.values()]; await save(id, state); };
    const result = await fn(core, ctx, state, persist, root);
    await persist();
    return result;
  } finally {
    release();
    locks.delete(id);
    await releaseFile(id);
  }
}

export { NO_JOB };
