import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { KataCore } from "../core/core-api";
import { LIMITS } from "../core/limits";
import { dataRoot as dataRootOf, fileCore, fileStore, LockTimeout, namesKata, safeId, versionCache, type FileState, type FileStore, type Lock } from "../core/file-session";
import type { HostContext, SavedEntry } from "../core/host-types";
import type { NativePhase } from "../core/native-mirror";
import { LEAD_RECIPIENT, type Ledger } from "../core/session-ledger";
import { ID_CHAR } from "../core/refs";
import { hostSettings, settingByName, varsOf } from "../core/settings";
import type { Supplier } from "../core/agent-hook";
import { wordingFor } from "./host-wording";
import { mcpVerb, MCP_WRITES } from "../core/mcp";
import { kataShell, READ_VERBS } from "../core/shell";
import { dropFinishedRuns, hostRun, hostRunGone, loseHostRuns, recordRun, sameRun, type HostRun } from "../core/node-host";
import { SPAWN_PHASE } from "../core/model";

export type CodexState = FileState & {
  plans: NativePhase[];
  // When the hook that recorded `plans` from an accepted update_plan started: the newest list wins, and one is taken in once.
  planAt?: number;
  // The MCP servers (tool-name prefixes) whose `kata_create` and `kata_comment` answered like Kata's, and those that answered like another server's.
  mcp?: { kata: string[]; foreign: string[]; noExtended?: Record<string, number>; version?: string };
  notices?: { updatePlan?: boolean };
  // With KATA_CODEX_CONTRACT on: who supplies the contract and the session attention of `KATA_REF`, as the lead's last SessionStart decided from Kata's hook status.
  supply?: { contract: Supplier; attention: Supplier };
  // Each subagent's turns the hook took: `start` is the latest turn started, `starts` and `stops` the last few turn_ids of its SubagentStart and SubagentStop, so a replay of a turn changes nothing and an older turn is never taken for a new one.
  turns?: Record<string, { start?: string; starts?: string[]; stops?: string[] }>;
  // The spilled stops this session already took in (file names), kept until their files are gone: a hook cut off between the save and the file's removal must not post one twice.
  spilled?: string[];
  // The Codex process each subagent runs in, for a later process of the session to tell that it is gone.
  runs?: Record<string, HostRun>;
};

export type CodexEvent = Record<string, any> & { session_id?: string; cwd?: string; hook_event_name?: string; tool_name?: string; tool_input?: any; tool_response?: any };

// Codex's `task_name` takes lowercase letters, digits and underscores only, so the lead writes a plan item's ref
// `<project>#<short_id>` as `<project>_<short_id>` with every other character as `_`.
const ITEM_SHAPED = new RegExp(`_${ID_CHAR}{4,26}$`);
// Whether a task_name could name a plan item (it ends in a Kata short id), which is all a spawn can reserve when untracked spawns are off.
export const mayNameItem = (taskName: string): boolean => ITEM_SHAPED.test(taskName);
// The text of a spawn whose task_name encodes these refs: each marked as the task, with its project, so no item of another project with the same short id answers for it.
export const codexSpawnText = (refs: readonly string[]): string => refs.map(ref => `task: ${ref}`).join("\n");

// Codex's settings are variables only, read live.
export const settings = hostSettings("codex", { variable: name => process.env[name] });

// How long a hook may run: Codex's own timeout is 10 s (3 s for SessionEnd), so a hook plans for less and saves its state before that.
export const STARTED = Date.now() - performance.now();
// `KATA_CODEX_HOOK_BUDGET_MS` shortens it (never lengthens it), for a run that needs to see a hook reach its deadline without waiting out Codex's real one.
const budgetCap = (): number => { const cap = Number(process.env.KATA_CODEX_HOOK_BUDGET_MS); return Number.isFinite(cap) && cap > 0 ? cap : Infinity; };
const hookBudgetMs = (name: string) => Math.min(budgetCap(), name === "SessionEnd" ? LIMITS.fileHookCodexEndMs : LIMITS.fileHookCodexMs);
export const elapsedMs = (): number => Math.round(Date.now() - STARTED);
// The step the hook is in, named for the deny a guarded tool gets when the hook cannot finish: the answer names where it stopped, never what it was working on.
export const progress: { stage: string; lockFrom: number; waited?: number; reserved: boolean } = { stage: "lock", lockFrom: STARTED, reserved: false };
export const inStage = (stage: string): void => { progress.stage = stage; };
export const hookLeft = (name: string, reserve = 0): number => Math.max(0, STARTED + hookBudgetMs(name) - reserve - Date.now());
// Aborts a little before the hook's budget ends, for the core's waits that take a signal.
export const hookSignal = (name: string): AbortSignal => AbortSignal.timeout(hookLeft(name, 1_200));
// What the hook has to say on stderr (Codex shows it); the hook prints it with its answer and exits.
export const notes: string[] = [];
// What the one deadline timer of the hook may do before it prints: save the state and give up the lock, each in a moment, whatever the work is stuck on.
export const atDeadline: { stop?: () => void; save?: () => Promise<unknown>; release?: () => Promise<void>; freeze?: () => void } = {};
// How long a spawn's reservation waits for its child's start before it counts as a spawn Codex rejected. Codex starts a child right after its spawn's result, before the lead's turn ends,
// so a call still waiting after a minute was rejected and would hold its item; a younger one belongs to a child whose SubagentStart is waiting for the state lock.
const CALL_KEEP_MS = 60_000;
// How long a lead's read-only tool call tries for the lock before it is judged from the saved state.
const LEAD_TRY_MS = 500;
// The same reading of a command as the core's, for what is decided before a core exists or beside it.
const parser = () => kataShell({ basename: file => path.basename(file), executable: settings.executable, vars: varsOf(settingByName("executable")!, "codex") });

// Whether this PostToolUse is the lead's Kata claim or close, whose adoption the core finishes in the background: such a hook waits for it before it saves.
export function bindsOrCloses(event: CodexEvent): boolean {
  if (event.hook_event_name !== "PostToolUse" || (typeof event.agent_id === "string" && event.agent_id)) return false;
  const tool = String(event.tool_name || ""), verb = mcpVerb(tool);
  if (verb) return verb === "claim" || verb === "close";
  const command = event.tool_input?.command;
  return tool === "Bash" && typeof command === "string" && parser().call(command, event.cwd || process.cwd()).calls.some(call => call.kind === "claim" || call.kind === "close");
}

// Whether a tool call can write nothing to Kata: a patch, a command that does not name Kata or surely only reads it, a Kata MCP read.
function readOnlyUse(event: CodexEvent): boolean {
  const tool = String(event.tool_name || ""), verb = mcpVerb(tool), command = event.tool_input?.command;
  if (tool === "apply_patch" || (verb && READ_VERBS.has(verb))) return true;
  return tool === "Bash" && typeof command === "string" && (!namesKata(command, settings.executable) || parser().readsOnly(command));
}

// An MCP result as the core reads it. A reply that is not an object is an error as plain text: it carries no structure, so it never shows a server's shape, but a refusal that names `teammate` still teaches.
export function mcpSource(reply: unknown): { content: unknown; structuredContent: unknown; isError: boolean } {
  const response: Record<string, unknown> = reply && typeof reply === "object" ? reply as Record<string, unknown> : {};
  return typeof reply === "string"
    ? { content: [{ type: "text", text: reply }], structuredContent: undefined, isError: true }
    : { content: response.content, structuredContent: response.structuredContent, isError: response.isError === true };
}

// The servers the session has learned are the state's (each hook is a process of its own), and the Kata version the probe last reported goes with them: a hook that never ran Kata still knows whether the release takes a teammate on every write.
function restoreMcp(root: KataCore, state: CodexState): void {
  for (const prefix of state.mcp?.kata ?? []) root.mcp.known.kata.add(prefix);
  for (const prefix of state.mcp?.foreign ?? []) root.mcp.known.foreign.add(prefix);
  for (const [prefix, at] of Object.entries(state.mcp?.noExtended ?? {})) root.mcp.known.noExtended.set(prefix, at);
  root.mcp.remember(state.mcp?.version);
}

// Whether a command sets a flag the shell route notes on a subagent's record.
export const notesFlag = (command: string, cwd: string): boolean => parser().call(command, cwd).calls.some(call => call.flagged && call.proven);

// The tools whose PreToolUse the hook refuses when it cannot run. run.sh's Bun-missing fallback spells them out in shell: change both.
export const GUARDED_TOOLS = ["Bash", "apply_patch", "update_plan"] as const;
// What Codex 0.174.0 answers an accepted update_plan with; the mirror runs only on it.
export const PLAN_UPDATED = "Plan updated";

// Whether a spawn whose task_name names no plan item gets an item of its own (`KATA_CODEX_DELEGATES=off`, `0`, `false` or `no` leaves it untracked).
export const trackFreeSpawns = (): boolean => settings.on("delegates");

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

// A SubagentStop that could not get the lock writes its report here, lock-free, so a later hook of the session can post it: `<session>.missed/<agent>-<turn or digest>.json`.
// Only a hook that guards nothing takes it in (see `takesSpill`). The same stop twice is one file.
// `at`, `attempts`: when it was first kept and how many times taking it in failed (see `MISSED_TRIES`).
export type MissedStop = { agent: string; rollout?: string; turn?: string; text: string; at?: number; attempts?: number };
const MISSED_TRIES = 5, MISSED_MS = 24 * 3_600_000;
const missedDir = (session: string) => path.join(sessionStore().dir, `${safeId(session)}.missed`);
// The one counting rule: a try that failed adds one, a wait for the plan parent adds none, and the first-kept time never moves.
export const tried = (prior: Pick<MissedStop, "at" | "attempts">, outcome?: "waiting" | "failed"): { at: number; attempts: number } => ({ at: prior.at ?? Date.now(), attempts: (prior.attempts ?? 0) + (outcome === "failed" ? 1 : 0) });
// A stop kept again keeps what its file already holds (when it was first kept, its tries) and adds `outcome`'s.
export async function spillStop(session: string, stop: MissedStop, outcome?: "waiting" | "failed"): Promise<void> {
  const key = stop.turn ? safeId(stop.turn) : createHash("sha1").update(stop.text).digest("hex").slice(0, 12);
  const name = path.join(`${safeId(session)}.missed`, `${safeId(stop.agent)}-${key}.json`);
  let prior: MissedStop = stop;
  try { const kept = JSON.parse(await readFile(path.join(sessionStore().dir, name), "utf8")); if (kept && typeof kept === "object") prior = { ...stop, ...Number.isFinite(kept.at) ? { at: kept.at } : {}, ...Number.isInteger(kept.attempts) ? { attempts: kept.attempts } : {} }; } catch { /* no file yet */ }
  await sessionStore().write(name, JSON.stringify({ ...stop, ...tried(prior, outcome) }));
}
// The spilled stops, oldest name first, and the names of their files. Only finished `.json` files count: a `.tmp` is a write in progress.
// A file goes only when what it holds is no stop: one that cannot be read now keeps its name, for a later hook. Undefined when the folder cannot be read.
async function missedStops(session: string): Promise<{ names: string[]; stops: { stop: MissedStop; file: string }[] } | undefined> {
  const dir = missedDir(session), stops: { stop: MissedStop; file: string }[] = [];
  let names: string[];
  try { names = (await readdir(dir)).filter(name => name.endsWith(".json")).sort(); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? { names: [], stops } : undefined; }
  for (const name of names) {
    const file = path.join(dir, name);
    let text: string;
    try { text = await readFile(file, "utf8"); }
    catch { continue; }
    let stop: any;
    try { stop = JSON.parse(text); } catch { /* not JSON */ }
    if (typeof stop?.agent === "string" && stop.agent && typeof stop.text === "string") stops.push({ stop: { agent: stop.agent, text: stop.text, ...typeof stop.rollout === "string" ? { rollout: stop.rollout } : {}, ...typeof stop.turn === "string" && stop.turn ? { turn: stop.turn } : {}, ...Number.isFinite(stop.at) ? { at: stop.at } : {}, ...Number.isInteger(stop.attempts) ? { attempts: stop.attempts } : {} }, file });
    else await rm(file, { force: true }).catch(() => undefined);
  }
  return { names, stops };
}

// Whether a kept stop is still to apply: not one this session took in already.
const unapplied = (state: CodexState) => ({ stop, file }: { stop: MissedStop; file: string }): boolean =>
  !state.spilled?.includes(path.basename(file)) && !(stop.turn && state.turns?.[stop.agent]?.stops?.includes(stop.turn));
// The subagents with a kept stop still to apply, read without applying it: their runs ended by that stop, so none is judged lost.
export async function keptStopAgents(session: string, state: CodexState): Promise<Set<string>> {
  return new Set((await missedStops(session))?.stops.filter(unapplied(state)).map(({ stop }) => stop.agent));
}

// An accepted update_plan whose hook never got the lock, or was cut off, is written beside the session with the time its hook started: `<session>.plan/<time>-<pid>.json`.
const plansDir = (session: string) => `${safeId(session)}.plan`;
export async function keepPlan(session: string, list: NativePhase[]): Promise<void> {
  await sessionStore().write(path.join(plansDir(session), `${Math.round(STARTED)}-${process.pid}.json`), JSON.stringify({ at: STARTED, list }));
}
// Every finished file of a folder beside a session, parsed. One that cannot be read or parsed is left for a later hook.
async function sideFiles(folder: string): Promise<{ file: string; kept: any }[]> {
  const dir = path.join(sessionStore().dir, folder), found: { file: string; kept: any }[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try { found.push({ file, kept: JSON.parse(await readFile(file, "utf8")) }); } catch { /* read by a later hook */ }
  }
  return found;
}
// The newest kept list, and every finished file, each removed once the hook has saved.
async function keptPlans(session: string): Promise<{ files: string[]; newest?: { at: number; list: NativePhase[] } }> {
  const found = await sideFiles(plansDir(session));
  let newest: { at: number; list: NativePhase[] } | undefined;
  for (const { kept } of found) if (Number.isFinite(kept?.at) && Array.isArray(kept.list) && !(newest && newest.at >= kept.at)) newest = { at: kept.at, list: kept.list };
  return { files: found.map(({ file }) => file), ...newest ? { newest } : {} };
}
// A reset of what a recipient holds (a resume, clear or compaction, a subagent's thread starting) is written beside the session without the lock, before its hook does anything slow: `<session>.reset/<time>-<pid>.json`.
const resetsDir = (session: string) => `${safeId(session)}.reset`;
// False when it cannot be written: the hook then has to forget the recipient itself, under the lock.
export async function keepReset(session: string, recipient: string): Promise<boolean> {
  const at = Math.round(STARTED);
  return sessionStore().write(path.join(resetsDir(session), `${at}-${process.pid}.json`), JSON.stringify({ at, recipient })).then(() => true, () => false);
}
// The resets this hook may apply. One kept by a hook that started later is left to it or a later one: an older hook, whose answer may reach nobody, must not use it up. A time later than now comes from a clock that has since been set back.
async function keptResets(session: string): Promise<{ file: string; recipient: string }[]> {
  return (await sideFiles(resetsDir(session))).flatMap(({ file, kept }) => typeof kept?.recipient === "string" && !(kept.at > Math.round(STARTED) && kept.at <= Date.now()) ? [{ file, recipient: kept.recipient }] : []);
}
// When the recorded list was accepted; a time later than now comes from a clock that has since been set back, and counts for nothing.
export const planAt = (state: CodexState): number => state.planAt !== undefined && state.planAt <= Date.now() ? state.planAt : 0;

// What a subagent's tool use judged without the lock (or whose save was lost) leaves for the next hook that holds it, beside the session in `<session>.ran/`: that the child ran a tool, and, in a file of
// its own, the Codex process it now runs in (`null`: none was found).
const ranDir = (session: string) => `${safeId(session)}.ran`;
export async function noteRan(session: string, agent: string, run?: HostRun | null): Promise<void> {
  await sessionStore().write(path.join(ranDir(session), `${safeId(agent)}${run === undefined ? "" : ".run"}.json`), JSON.stringify({ agent, run }));
}
async function ranChildren(session: string): Promise<{ file: string; agent: string; run?: HostRun | null }[]> {
  return (await sideFiles(ranDir(session))).flatMap(({ file, kept }) => typeof kept?.agent === "string" ? [{ file, agent: kept.agent, run: kept.run }] : []);
}

// Whether this hook may take spilled stops in: one that guards nothing, so the other child's settlement never costs a guarded tool its answer. The lead's prompt, stop and session start, and a child's
// start, stop or unguarded event; never a guarded tool's PreToolUse, a fast PostToolUse or SessionEnd.
function takesSpill(name: string, tool: string, agent: string | undefined, fast: boolean): boolean {
  if (fast || name === "SessionEnd") return false;
  if (!agent) return ["UserPromptSubmit", "Stop", "SessionStart"].includes(name);
  return !(name === "PreToolUse" && ((GUARDED_TOOLS as readonly string[]).includes(tool) || MCP_WRITES.includes(mcpVerb(tool) ?? "")));
}

// What the hook does for a child it holds no record of, because its SubagentStart never ran (the lock wait ran out): hook.ts sets it. `rollout` is the child's own rollout file.
export type RecoverChild = (root: KataCore, lead: () => HostContext, agentId: string, rollout: string | undefined) => Promise<void>;
// The text a child's spawn would have given it, from its rollout; undefined when the rollout does not prove the binding.
export type RecoverText = (root: KataCore, lead: () => HostContext, agentId: string, rollout: string | undefined) => Promise<string | undefined>;
export const recovery: { child?: RecoverChild; text?: RecoverText } = {};

const fresh = (): CodexState => ({ entries: [], plans: [], delegates: [] });

// update_plan names no phase, and a list an earlier version saved does not say so.
const unnamed = (list: NativePhase[] = []): NativePhase[] => {
  for (const phase of list) phase.unnamed = true;
  return list;
};

// A session's rollout exists when its hooks run; its first line (`session_meta`) names its own id, the spawn that made a child and its parent, and the session a fork was made from. Unreadable: nothing.
type RolloutMeta = { id?: string; parent?: string; path?: string; forkOf?: string; sessionMeta: boolean };
export async function rolloutMeta(file: unknown): Promise<RolloutMeta | undefined> {
  if (typeof file !== "string" || !file) return undefined;
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const first = JSON.parse(line), payload = first?.payload;
      const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
      return { sessionMeta: first?.type === "session_meta", id: text(payload?.id), parent: text(payload?.parent_thread_id), path: text(payload?.source?.subagent?.thread_spawn?.agent_path), forkOf: text(payload?.forked_from_id) };
    }
  } catch { /* unreadable */ } finally { lines.close(); }
  return undefined;
}
// A lead's fork with no state of its own starts from what its source saved: the core's entries and the list `update_plan` last sent. The source's records, queued lines and pending spawns stay its own.
// A subagent's rollout names a source too, so only a lead reads it.
async function forkedState(store: FileStore, rollout: unknown): Promise<Partial<CodexState>> {
  const forkOf = (await rolloutMeta(rollout))?.forkOf;
  if (!forkOf) return {};
  const { value } = await store.load<CodexState>(forkOf, { aside: false }).catch(() => ({ value: undefined }));
  return value ? { forkOf, entries: value.entries, plans: value.plans, ...value.planAt === undefined ? {} : { planAt: value.planAt } } : {};
}

// The one place a child's stop is applied, for the stop's own hook and for a spilled one: `turn` is the stop's `turn_id`, `rollout` the child's own rollout.
// A stop whose turn was taken in already changes nothing. One for a record that finished starts that record over as its next turn's start would (that start was missed); one for a run that is going on
// under a different turn is the earlier turn's report, kept to be posted ahead of that run's own, and the run is not ended by it; any other ends the run.
// Far more turns than an agent has in flight at once: a turn evicted from the list could be taken for a new one.
const TURNS_KEPT = 32;
// Notes a turn of an agent as started or stopped. A turn seen before moves nothing; `start` only ever moves to a turn not seen before.
export function noteTurn(state: CodexState, who: string, kind: "start" | "stop", at: string | undefined): void {
  if (!at) return;
  const turns = (state.turns ??= {})[who] ??= {}, list = kind === "start" ? (turns.starts ??= []) : (turns.stops ??= []);
  if (list.includes(at)) return;
  list.push(at);
  if (list.length > TURNS_KEPT) list.shift();
  if (kind === "start") turns.start = at;
}
// `waiting`: the report has no plan parent to go on yet; `failed`: its post failed. Either leaves the turn unapplied, for the stop to be kept and tried again.
export type StopResult = "applied" | "waiting" | "failed";
export type ApplyStop = (agent: string, turn: string | undefined, report: string, rollout: string | undefined) => Promise<StopResult>;

// A read-only tool call judged from the saved state without the session's lock (saves replace the file whole): nothing is saved, and nothing owed is consumed.
// Undefined: take the lock, as there is no saved state or what it holds needs the full hook. A running subagent's first use, and a Kata read under another Codex process than the recorded one, are noted
// beside the state; a subagent that is owed something (an assignment, a wake, a follow-up's marks, its inbox) needs the lock, as does a lead whose
// saved state needs Kata (a claim to qualify, a moved plan).
type SavedUse = { root: KataCore; core: KataCore; state: CodexState; ctx: HostContext };
async function savedUse(event: CodexEvent, store: FileStore, id: string, agent: string | undefined): Promise<SavedUse | undefined> {
  inStage("load");
  const { value } = await store.load<CodexState>(id, { aside: false });
  if (!value) return undefined;
  const state: CodexState = { ...fresh(), ...value };
  const file = fileCore({ state, save: async () => undefined, settings, options: coreOptions(), pendingKeepMs: CALL_KEEP_MS, host: { versions: versionCache(fileStore(dataRoot())) } });
  const { root } = file, cwd = event.cwd || process.cwd();
  restoreMcp(root, state);
  if (!agent) {
    const ctx = file.contextOf({ cwd, id });
    return await root.session.restore(ctx).catch(error => { file.debug(error); return false; }) ? { root, state, core: root, ctx } : undefined;
  }
  const view = root.delegates.agent(agent);
  if (!view || view.ended || view.finished || view.unassigned || (!view.ran && view.followUp) || (event.hook_event_name === "PostToolUse" && root.session.inboxOwed(agent))) return undefined;
  const tool = String(event.tool_name || ""), verb = mcpVerb(tool), command = event.tool_input?.command;
  if (!view.ran) await noteRan(id, agent);
  // As with the lock, only a call that names Kata says which process the child runs in.
  if (verb || (tool === "Bash" && typeof command === "string" && namesKata(command, settings.executable))) {
    const run = hostRun("codex"), recorded = state.runs?.[agent];
    if (run ? !sameRun(recorded, run) : recorded) await noteRan(id, agent, run ?? null);
  }
  return { root, state, core: root.delegate(agent), ctx: file.contextOf({ cwd, id: agent, delegate: agent }) };
}

const coreOptions = () => ({ closeParent: "shutdown" as const, perEventProcess: true as const, mirror: true as const, wholeList: true as const, wording: wordingFor(trackFreeSpawns), delegateHost: { observes: true as const } });

export async function withCore<T>(event: CodexEvent, fn: (core: KataCore, ctx: HostContext, state: CodexState, save: (entries?: SavedEntry[]) => Promise<unknown>, root: KataCore, stopped: ApplyStop, end: (entries?: SavedEntry[]) => Promise<unknown>) => Promise<T>, before?: (state: CodexState, ledger: Ledger, root: KataCore) => void): Promise<T | undefined> {
  const name = String(event.hook_event_name || "");
  const id = String(event.session_id || "unknown");
  const store = sessionStore();
  const unlocked = (use: SavedUse) => fn(use.core, use.ctx, use.state, async () => undefined, use.root, async () => "failed", async () => undefined);
  const caller = typeof event.agent_id === "string" && event.agent_id ? event.agent_id : undefined;
  // A lead's Kata MCP result shows what its server answers with, which is worth the whole wait.
  const readOnly = (name === "PreToolUse" || (name === "PostToolUse" && (!!caller || !mcpVerb(String(event.tool_name || ""))))) && readOnlyUse(event);
  // A fan-out's read-only tool calls must not queue behind the hook that holds the session's lock.
  if (readOnly && caller) {
    const free = await savedUse(event, store, id, caller);
    if (free) return unlocked(free);
  }
  // Wait for the lock as long as the hook can spare: a fan-out of spawns queues behind one another, each holding it for a core call or two.
  progress.lockFrom = Date.now();
  const waitFor = () => hookLeft(name, name === "SessionEnd" ? 1_000 : 1_500);
  let held: Lock | undefined;
  // The lead's read-only call tries only briefly: a busy lock does not hold it up. The guards then work from what was last saved, at most one hook behind.
  if (readOnly && !caller) {
    held = await store.acquire(id, Math.min(LEAD_TRY_MS, waitFor())).catch(error => { if (error instanceof LockTimeout) return undefined; throw error; });
    if (!held) {
      // What a lead's PostToolUse would record of a read-only call is not worth a longer wait (see docs/reference/codex.md), and nothing is said.
      if (name === "PostToolUse") return undefined;
      progress.waited = Date.now() - progress.lockFrom;
      const free = await savedUse(event, store, id, undefined);
      if (free) return unlocked(free);
      delete progress.waited;
    }
  }
  // A call the saved state could not answer is back at waiting for the lock.
  inStage("lock");
  const lock: Lock = held ?? await store.acquire(id, waitFor());
  progress.waited = Date.now() - progress.lockFrom;
  // From here the deadline timer can give the lock up, whatever the hook is stuck on.
  atDeadline.release = () => lock.abandon();
  atDeadline.freeze = () => lock.freeze();
  try {
    inStage("load");
    const loaded = await store.load<CodexState>(id);
    if (loaded.moved) notes.push(`kata-codex: the saved state of session ${id} could not be read; it was moved to ${loaded.moved} and the session starts again.\n`);
    const agent = typeof event.agent_id === "string" ? event.agent_id : undefined;
    const state: CodexState = { ...fresh(), ...loaded.value ?? (agent ? {} : await forkedState(store, event.transcript_path)) };
    unnamed(state.plans);
    unnamed(state.interrupted?.list);
    const cwd = event.cwd || process.cwd();
    const file = fileCore({
      state,
      save: async entries => { state.entries = entries; await lock.save(() => captured()); },
      settings,
      options: coreOptions(),
      pendingKeepMs: CALL_KEEP_MS,
      host: { versions: versionCache(fileStore(dataRoot())) },
    });
    const { root } = file;
    atDeadline.stop = () => root.todo.recovery.freeze();
    // What the core learns of them is saved with the rest.
    restoreMcp(root, state);
    const captured = (entries?: SavedEntry[]) => { const version = root.mcp.version(); state.mcp = { kata: [...root.mcp.known.kata], foreign: [...root.mcp.known.foreign], noExtended: Object.fromEntries(root.mcp.known.noExtended), ...(version === undefined ? {} : { version }) }; return file.capture(entries); };
    // A list an earlier hook could not record is the one Codex holds: it is taken in before anything compares against the older one.
    const plans = await keptPlans(id);
    // A fork starting now takes what its source kept too; the source's files stay its own.
    const source = !loaded.value && state.forkOf ? (await keptPlans(state.forkOf)).newest : undefined;
    const newest = source && !(plans.newest && plans.newest.at >= source.at) ? source : plans.newest;
    if (newest && newest.at > planAt(state)) {
      state.plans = unnamed(newest.list);
      state.planAt = newest.at;
      root.todo.recovery.begin(newest.list);
    }
    // Before anything judges a subagent's run by whether it used a tool.
    const ran = await ranChildren(id);
    for (const { agent: child, run } of ran) {
      if (run === undefined) await root.delegates.used(child).catch(file.debug);
      else if (run) (state.runs ??= {})[child] = run;
      else delete state.runs?.[child];
    }
    // The saves the hook's work makes midway (its `save`) leave the Kata client running: the bind and drain after the work still write. The saves that end the hook go through `end`, which freezes the Kata client and then saves.
    const persist = (entries?: SavedEntry[]) => lock.save(() => captured(entries));
    const end = (entries?: SavedEntry[]) => { root.todo.recovery.freeze(); return persist(entries); };
    atDeadline.save = persist;
    // Kept resets are saved, and the files read here removed, before anything is sent, so a hook cut off later neither loses one nor has it applied again over what it sent.
    // A save that fails, or a file that cannot be removed, leaves the file for later hooks to apply again: a repeat, never a loss.
    const resets = await keptResets(id);
    for (const { recipient } of resets) root.session.ledger.forget(recipient);
    if (resets.length && await persist().catch(error => { file.debug(error); return false; })) for (const { file: taken } of resets) await rm(taken, { force: true }).catch(() => undefined);
    // What the hook decides without Kata is set before anything slow, so a hook that runs out of time still saves it.
    before?.(state, root.session.ledger, root);
    const ctx = file.contextOf({ cwd, id: agent ?? id, ...(agent ? { delegate: agent } : {}) });
    const core = agent ? root.delegate(agent) : root;
    // A result that needs no session start answers at once; the lead's claim or close does not: the core adopts it in the background, and the hook waits for that.
    const tool = String(event.tool_name || "");
    const fast = name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch" || !!mcpVerb(tool)) && !bindsOrCloses(event);
    // A child's start is decided against the lead's plan, so its SubagentStart enters the lead's session first. So does the recovery of a child whose start was missed (a child event with no record, or one
    // that starts a turn its record has not seen), and the posting of stops that could not get the lock.
    const leadCtx = () => file.contextOf({ cwd, id });
    const quiet = name === "SessionEnd";
    const turn = typeof event.turn_id === "string" && event.turn_id ? event.turn_id : undefined;
    const known = agent ? root.delegates.agent(agent) : undefined;
    const unknown = !!agent && name !== "SubagentStart" && !quiet && !known;
    // A stop is applied by `stopped`, which decides its turn; every other child event is decided here.
    const seen = agent ? state.turns?.[agent] : undefined;
    // A finished child's next turn whose start was missed: its record is resumed before the event is handled, as its SubagentStart would. A replay of a stop already taken in is not a new turn.
    const again = !!agent && !!known?.finished && name !== "SubagentStart" && !quiet && !!turn && !!seen?.starts?.length && !seen.starts.includes(turn) && !(name === "SubagentStop" && seen.stops?.includes(turn));
    const taking = takesSpill(name, tool, agent, fast);
    const found = taking ? await missedStops(id) : undefined, spilled = found?.stops ?? [];
    // A name whose file is gone is forgotten; one whose file is still there was taken in by a hook that did not get to remove it, and is only removed.
    if (found && state.spilled) { state.spilled = state.spilled.filter(file => found.names.includes(file)); if (!state.spilled.length) delete state.spilled; }
    const pending = spilled.filter(unapplied(state));
    // A tool call that neither touches the plan nor names Kata works from the saved state and asks Kata nothing, unless that state says otherwise. Deferred closes and parent checks wait for the next event that does ask.
    const command = event.tool_input?.command;
    // A result that adopts nothing (`fast`) needs no bind either: nothing it could start would outlive the hook.
    let plain = (fast || (name === "PreToolUse" || name === "PostToolUse") && (tool === "apply_patch" || (tool === "Bash" && typeof command === "string" && !namesKata(command, settings.executable))))
      && !unknown && !again && !known?.unassigned && !pending.length && !(name === "PostToolUse" && root.session.inboxOwed(agent ?? LEAD_RECIPIENT));
    inStage("session start");
    if (plain && !agent) plain = await root.session.restore(ctx).catch(error => { file.debug(error); return false; });
    // A child's own events say which Codex process runs it. A plain command looks nothing up.
    if (agent && !plain && !quiet && name !== "SubagentStop") recordRun(state, agent, "codex");
    // On a session start, a prompt or a spawn of the lead, the runs of a Codex process that is gone ended with it. A child whose kept stop is still to apply ends by that.
    const spawning = name === "PreToolUse" && tool === "collaborationspawn_agent";
    const judges = !agent && (spawning || name === "SessionStart" || name === "UserPromptSubmit");
    const handBackLost = async () => {
      const kept = await keptStopAgents(id, state);
      if (loseHostRuns(root.delegates, state, (run, who) => !kept.has(who) && hostRunGone(run)))
        await core.session.settle(ctx, AbortSignal.timeout(Math.min(LIMITS.lostSettleMs, hookLeft(name, 1_200)))).catch(file.debug);
    };
    if (agent && (name === "SubagentStart" || unknown || again || pending.length)) await root.session.start(leadCtx(), { wait: LIMITS.fileStartWaitCodexMs }).catch(file.debug);
    const markStart = (who: string, at: string | undefined) => noteTurn(state, who, "start", at);
    // A finished record that can resume goes on with what it holds; one with nothing to resume starts over, on the text its spawn gave, read again from its rollout.
    const resume = async (who: string, rollout: string | undefined) => {
      const text = root.delegates.agent(who)?.resumable ? "" : await recovery.text?.(root, leadCtx, who, rollout) ?? "";
      await root.delegates.start({ id: who, sessionId: who, leadSessionId: id, text, itemPhase: SPAWN_PHASE, untracked: false });
    };
    const rolloutOf = (): string | undefined => String(name === "SubagentStop" ? event.agent_transcript_path ?? "" : event.transcript_path ?? "") || undefined;
    // A child whose start ran out of time before its item was decided: the text its spawn gave is read again from its rollout, and the item is decided now.
    const decideAgain = async (who: string, rollout: string | undefined) => {
      const view = root.delegates.agent(who);
      if (!view || view.binding || view.ref || !view.offersTodo || view.ended) return;
      inStage("bind");
      const text = await recovery.text?.(root, leadCtx, who, rollout);
      if (text) await root.delegates.start({ id: who, sessionId: who, leadSessionId: id, text, itemPhase: SPAWN_PHASE, untracked: false });
    };
    const stopped: ApplyStop = async (who, at, text, rollout) => {
      if (at && state.turns?.[who]?.stops?.includes(at)) return "applied";
      if (!root.delegates.agent(who)) { await recovery.child?.(root, leadCtx, who, rollout); markStart(who, at); }
      const turns = state.turns?.[who];
      const view = root.delegates.agent(who), began = turns?.start;
      // A turn whose start was taken, other than the latest: it ended after a later turn began. A turn whose start was never seen, other than the latest, is a later one whose start was missed.
      const older = !!at && !!turns?.starts?.includes(at) && at !== began;
      const next = !!at && !!began && at !== began && !older;
      // The run's own stop, after the run was judged lost and handed back: its report is posted on the finished record.
      const late = !!view?.finished && view.lost && !older && !next;
      if (older || late) {
        // Its report is that run's own: posted at once if the record finished (a failed post leaves the stop unapplied, for its spill to retry), else kept to go ahead of the run that is going on. Nothing resumes or ends.
        if (view?.finished) {
          // A record with no item posts on the lead's plan parent, which the lead's bind finds.
          if (!view.binding && !view.reported) { inStage("session start"); await root.session.start(leadCtx(), { wait: LIMITS.fileStartWaitCodexMs }).catch(file.debug); inStage("bind"); }
          let posted = false;
          try { posted = await root.delegates.lateReport(who, text, undefined, late); }
          catch (error) { file.debug(error); return "failed"; }
          if (!posted) return "waiting";
        }
        else root.delegates.holdReport(who, text);
      } else {
        if (view?.finished && next) { await resume(who, rollout); markStart(who, at); }
        else await decideAgain(who, rollout);
        if (next && view && !view.finished) root.delegates.holdReport(who, text);
        else {
          bindsAfter ||= root.delegates.reportsOnParent(who, text);
          await root.delegates.exit(who, { outcome: "ended", report: text });
        }
      }
      noteTurn(state, who, "stop", at);
      return "applied";
    };
    if (name === "SubagentStop") { /* applied below, by `stopped` */ }
    else if (unknown) { inStage("bind"); await recovery.child?.(root, leadCtx, agent!, rolloutOf()); markStart(agent!, turn); }
    else if (again) { inStage("bind"); await resume(agent!, rolloutOf()); markStart(agent!, turn); }
    else if (agent && name !== "SubagentStart" && !quiet) await decideAgain(agent, rolloutOf());
    // The stop of an untracked child whose report needs the lead's plan parent records its exit first, as a stop that finds no parent does (the report waits), and then starts the lead's bind: the bind's drain posts the report once the plan is read. A bind that fails or runs out of the wait leaves the report waiting for the lead's next event.
    let bindsAfter = false;
    if (!plain) {
      inStage("session start");
      // The PR check's `gh` calls end early enough for a close and the save after them; with no time left the start makes none.
      // A compaction or a clear opens no session, so it checks nothing.
      const opens = name === "SessionStart" && !agent && event.source !== "compact" && event.source !== "clear";
      await core.session.start(ctx, { wait: name === "SessionEnd" || fast ? 0 : LIMITS.fileStartWaitCodexMs, ...opens ? { parkedPrMs: () => Math.min(LIMITS.parkedPrHookMs, hookLeft(name, 4_500)) } : {} }).catch(file.debug);
      inStage("inbox");
      if (!fast && name !== "SessionEnd") await root.session.inboxReady();
    }
    // A child that ran a tool after a start that stopped at its deadline is assigned now, as the other hosts do at a child's next event.
    if (agent && !quiet && name !== "SubagentStart" && name !== "SubagentStop" && root.delegates.agent(agent)) await root.delegates.retryAssignment(agent, { wake: false }).catch(file.debug);
    // The reports of stops that could not get the lock are applied now, each by `stopped`; its name is marked taken in the saved state once it was applied, and its file goes once this hook has saved.
    inStage("bind");
    // A stop that cannot be applied yet (its report has nowhere to go, or its post failed) keeps its file and is tried again by the next hook that takes spills; it never fails this hook.
    // A try that failed counts; one that only waits for the plan parent does not. A stop kept for 5 failed tries or 24 hours is dropped, by a hook of the lead, which says so.
    const retry = new Set<string>();
    for (const { stop, file: spill } of pending) {
      const outcome = await stopped(stop.agent, stop.turn, stop.text, stop.rollout).catch((error): StopResult => { file.debug(error); return "failed"; });
      if (outcome !== "applied") {
        const { at: first, attempts: tries } = tried(stop, outcome);
        if (!agent && (tries >= MISSED_TRIES || Date.now() - first >= MISSED_MS)) {
          const who = root.delegates.agent(stop.agent)?.name ?? stop.agent;
          const message = `kata-codex: dropped the kept report of subagent ${who} after ${tries >= MISSED_TRIES ? `${tries} failed tries` : "24 hours"}; it was never posted.`;
          notes.push(`${message}\n`);
          outgoing.warnings.push(message);
        } else {
          retry.add(spill);
          if (outcome === "failed" || stop.at === undefined) await spillStop(id, stop, outcome).catch(file.debug);
        }
        continue;
      }
      // Marked taken in only once the stop was applied: a hook cut off while it waits leaves the file to be read again.
      (state.spilled ??= []).push(path.basename(spill));
    }
    // A spawn may ask for a lost run's item, so it is handed back first. Elsewhere the hook's own work and answer come first: a hung hand back would hold the queue they wait in.
    if (judges && spawning) await handBackLost();
    inStage("hook");
    const result = await fn(core, ctx, state, persist, root, stopped, end);
    if (judges && !spawning) await handBackLost();
    if (bindsAfter) {
      inStage("bind");
      await root.session.start(leadCtx(), { wait: LIMITS.fileStartWaitCodexMs }).catch(file.debug);
      // The bind usually needs longer than that wait: the hook waits for it, and the drain it ends with, within its own deadline.
      await root.tools.idle(hookLeft(name, 2_500)).catch(file.debug);
    }
    if (!agent && name !== "SessionEnd") {
      const owed = file.owed.due();
      owed.mark();
      outgoing.warnings.push(...owed.messages);
    }
    dropFinishedRuns(root.delegates, state);
    inStage("save");
    // The hook ends with this save: the Kata client starts no write from here (a plan step, a post, a status), so none lands in Kata without being in what is saved.
    let landed = await end();
    // An update whose last pass took every step is saved now with the entries it landed in: the record of it has nothing left to guard.
    if (!agent && root.todo.recovery.settle()) landed = await persist();
    // What was taken in from a file stays in that file until a save holds it.
    if (landed) for (const taken of [...spilled.filter(({ file }) => !retry.has(file)).map(({ file }) => file), ...plans.files, ...ran.map(({ file }) => file)]) await rm(taken, { force: true }).catch(() => undefined);
    await file.log.settled();
    file.log.freeze();
    return result;
  } finally {
    // However the hook's work ended (an error included), a replay it left running starts no further plan step once the lock is given up.
    atDeadline.stop?.();
    // The lock is given up through the write queue, after every write that is waiting in it.
    await lock.release();
  }
}
