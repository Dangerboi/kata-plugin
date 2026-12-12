import path from "node:path";
import type { KataCore } from "../core/core-api";
import { dataRoot as dataRootOf, fileCore, fileStore, type FileState, type FileStore, type Lock } from "../core/file-session";
import type { HostContext, SavedEntry } from "../core/host-types";
import type { NativePhase } from "../core/native-mirror";
import type { Ledger } from "../core/session-ledger";
import { ID_CHAR } from "../core/refs";
import { HOST_FACTS, hostSettings } from "../core/settings";
import { WORDING } from "./host-wording";
import { mcpServers, mcpVerb, type McpServers } from "../core/mcp";

export type CodexState = FileState & {
  plans: NativePhase[];
  // The MCP servers (tool-name prefixes) whose `kata_create` and `kata_comment` answered like Kata's, and those that answered like another server's.
  mcp?: { kata: string[]; foreign: string[] };
  // Notices the lead was told once in this session.
  notices?: { updatePlan?: boolean };
};
export type CodexEvent = Record<string, any> & { session_id?: string; cwd?: string; hook_event_name?: string; tool_name?: string; tool_input?: any; tool_response?: any };

// Codex's `task_name` takes lowercase letters, digits and underscores only, so the lead writes a plan item's ref
// `<project>#<short_id>` as `<project>_<short_id>` with every other character as `_`. Its last segment, when it is a
// Kata short id, is added as `#<short_id>` for shared matching after the hook verifies the complete encoded ref.
export function codexSpawnText(taskName: string): string {
  const id = new RegExp(`_(${ID_CHAR}{4,26})$`).exec(taskName)?.[1];
  return id ? `${taskName} #${id}` : taskName;
}

// Codex's settings are variables only, read live. The core reads the same registry object.
export const settings = hostSettings("codex", { variable: name => process.env[name] });

// How long a hook may run (`HOST_FACTS`): Codex's own timeout is 10 s (3 s for SessionEnd), so a hook plans for less and saves its state before that.
const STARTED = Date.now() - performance.now();
export const hookBudgetMs = (name: string) => HOST_FACTS.codex.budgetsMs[name === "SessionEnd" ? "hookEnd" : "hook"];
// Milliseconds of the hook's budget left, less `reserve` kept for what must follow (saving, printing).
export const hookLeft = (name: string, reserve = 0): number => Math.max(0, STARTED + hookBudgetMs(name) - reserve - Date.now());
// Aborts a little before the hook's budget ends, for the core's waits that take a signal.
export const hookSignal = (name: string): AbortSignal => AbortSignal.timeout(hookLeft(name, 1_200));
// What the hook has to say on stderr (Codex shows it); the hook prints it with its answer and exits.
export const notes: string[] = [];
// What the one deadline timer of the hook may do before it prints: save the state and give up the lock, each in a moment, whatever the work is stuck on.
export const atDeadline: { save?: () => Promise<void>; release?: () => Promise<void>; freeze?: () => void } = {};
// How long a spawn's reservation waits for its child's start before it counts as a spawn Codex rejected. Codex starts a child right after its spawn's result, before the lead's turn ends,
// so a call still waiting after a minute was rejected and would hold its item; a younger one belongs to a child whose SubagentStart is waiting for the state lock.
const CALL_KEEP_MS = 60_000;

// Whether this PostToolUse is the lead's Kata claim or close, whose adoption the core finishes in the background: such a hook waits for it before it saves.
export function bindsOrCloses(event: CodexEvent): boolean {
  if (event.hook_event_name !== "PostToolUse" || (typeof event.agent_id === "string" && event.agent_id)) return false;
  const tool = String(event.tool_name || ""), verb = mcpVerb(tool);
  if (verb) return verb === "claim" || verb === "close";
  const command = event.tool_input?.command;
  return tool === "Bash" && typeof command === "string" && /\bkata\b/.test(command) && /\b(claim|close)\b/.test(command);
}

// The tools whose PreToolUse the hook refuses when it cannot run, and (for a delegate) the Kata MCP writes it must put under the delegate's teammate. run.sh's Bun-missing fallback
// spells both out in shell; a test holds the two together.
export const GUARDED_TOOLS = ["Bash", "apply_patch", "update_plan"] as const;
export const MCP_WRITES = ["create", "comment", "notify", "close", "claim"] as const;
// What Codex 0.174.0 answers an accepted update_plan with; the mirror runs only on it.
export const PLAN_UPDATED = "Plan updated";

// Whether a spawn whose task_name names no plan item gets an item of its own (`KATA_CODEX_DELEGATES=off`, `0`, `false` or `no` leaves it untracked).
export const trackFreeSpawns = (): boolean => settings.on("delegates");

// The plan phase a free-form spawn's item lands in.
export const SPAWN_PHASE = "Codex subagents";

// The servers the session has learned (each hook is a process of its own), and their saving back into the state.
export const learnedServers = (state: CodexState): McpServers => { const servers = mcpServers(); for (const prefix of state.mcp?.kata ?? []) servers.kata.add(prefix); for (const prefix of state.mcp?.foreign ?? []) servers.foreign.add(prefix); return servers; };
export const keepServers = (state: CodexState, servers: McpServers) => { state.mcp = { kata: [...servers.kata], foreign: [...servers.foreign] }; };

export const assistantMessage = (text: string): { role: "assistant"; content: string }[] => text.trim() ? [{ role: "assistant", content: text }] : [];

// What the lead's hooks said to the user in this process: the core's warnings not yet delivered.
export const outgoing: { warnings: string[] } = { warnings: [] };

// Where the state lives: sessions in a folder of their own, the last hook beside it. Read live: PLUGIN_DATA is Codex's.
export const dataRoot = (): string => dataRootOf("kata-codex");
export const sessionStore = (root = dataRoot()): FileStore => fileStore(path.join(root, "session"));

// Every hook leaves its event and time here, so status can tell hooks that never ran from hooks that did.
export async function recordHook(event: string): Promise<void> {
  try { await fileStore(dataRoot()).write("last-hook.json", JSON.stringify({ event, at: Date.now() })); }
  catch { /* status only: a hook never fails for it */ }
}

export async function lastHook(root = dataRoot()): Promise<{ event: string; at: number } | undefined> {
  try {
    const value = JSON.parse(await fileStore(root).read("last-hook.json") ?? "");
    return typeof value?.event === "string" && typeof value?.at === "number" ? value : undefined;
  } catch { return undefined; }
}

// How long a session's file is kept after its last hook: older ones (and their stale lock folders) are removed when a lead session starts.
export const SESSION_KEEP_DAYS = 30;

export async function pruneSessions(currentId: string, now = Date.now()): Promise<void> {
  const store = sessionStore(), current = path.basename(store.fileOf(currentId));
  await store.prune({ now, keep: name => name === current || name === `${current}.lock`, expired: (_name, age) => age > SESSION_KEEP_DAYS * 86_400_000 });
}

const fresh = (): CodexState => ({ entries: [], plans: [], delegates: [] });

export async function withCore<T>(event: CodexEvent, fn: (core: KataCore, ctx: HostContext, state: CodexState, save: (entries?: SavedEntry[]) => Promise<void>, root: KataCore) => Promise<T>, before?: (state: CodexState, ledger: Ledger) => void): Promise<T> {
  const name = String(event.hook_event_name || "");
  const id = String(event.session_id || "unknown");
  const store = sessionStore();
  // Wait for the lock as long as the hook can spare: a fan-out of spawns queues behind one another, each holding it for a core call or two.
  const lock: Lock = await store.acquire(id, hookLeft(name, name === "SessionEnd" ? 1_000 : 1_500));
  // From here the deadline timer can give the lock up, whatever the hook is stuck on.
  atDeadline.release = () => lock.abandon();
  atDeadline.freeze = () => lock.freeze();
  try {
    const loaded = await store.load<CodexState>(id);
    if (loaded.moved) notes.push(`kata-codex: the saved state of session ${id} could not be read; it was moved to ${loaded.moved} and the session starts again.\n`);
    const state: CodexState = { ...fresh(), ...loaded.value };
    const cwd = event.cwd || process.cwd();
    const agent = typeof event.agent_id === "string" ? event.agent_id : undefined;
    const file = fileCore({
      state,
      save: async entries => { state.entries = entries; await lock.save(() => file.capture()); },
      settings,
      options: { closeParent: "shutdown", mirror: true, autoStart: false, widget: false, parkedSweep: false, blockedStatus: false, recordRuns: false, entersEarly: true, wording: WORDING, delegateHost: { observes: true } },
      pendingKeepMs: CALL_KEEP_MS,
    });
    const { root } = file;
    // What the hook decides without Kata is set before anything slow, so a hook that runs out of time still saves it.
    before?.(state, root.session.ledger);
    const ctx = file.contextOf({ cwd, id: agent ?? id, ...(agent ? { delegate: agent } : {}) });
    const core = agent ? root.delegate(agent) : root;
    // A result that needs no session start answers at once; the lead's claim or close does not: the core adopts it in the background, and the hook waits for that.
    const tool = String(event.tool_name || "");
    const fast = name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch" || !!mcpVerb(tool)) && !bindsOrCloses(event);
    const persist = (entries?: SavedEntry[]) => lock.save(() => file.capture(entries));
    atDeadline.save = persist;
    // A child's start is decided against the lead's plan, so its SubagentStart enters the lead's session first.
    if (agent && name === "SubagentStart") await root.session.start(file.contextOf({ cwd, id }), { wait: 1500 }).catch(file.debug);
    await core.session.start(ctx, { wait: name === "SessionEnd" || fast ? 0 : 1500 }).catch(file.debug);
    if (!fast && name !== "SessionEnd") await root.session.inboxReady();
    const result = await fn(core, ctx, state, persist, root);
    if (!agent && name !== "SessionEnd") {
      const owed = file.owed.due();
      owed.mark();
      outgoing.warnings.push(...owed.messages);
    }
    await persist();
    await file.log.settled();
    file.log.freeze();
    return result;
  } finally {
    // The lock is given up through the write queue, after every write that is waiting in it.
    await lock.release();
  }
}
