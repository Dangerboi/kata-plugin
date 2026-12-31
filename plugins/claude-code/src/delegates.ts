import type { AgentInfo, AgentSpawnResult, EngineInterface, Hook, Next, ToolCallResult } from "claude-code";
import { delegateCommand } from "../core/delegate-context";
import { spawnText } from "../core/delegates";
import { describe, type DelegateOutcome, type StoredDelegate } from "../core/delegate-record";
import { LIMITS } from "../core/limits";
import { mcpVerb } from "../core/mcp";
import { quote } from "../core/shell-lex";
import { PLUGIN_SETS, PROMPT_SECTIONS, tagged } from "../core/wording";
import { contextOf, TODO_TOOL_NAME, waitFor, type Deferred, type Entered, type Runtime } from "./context";
import type { RunContext, Session } from "./host";
import { enter, homeRecord, homeSession, runtime } from "./lead";
import { runChanged, runRewritten } from "./shell";

// A record is made before the agent exists, because its assignment goes in the prompt; its `sessionId` becomes the engine's agent id once the spawn returns it.

// The engine gives a spawn hook 10 s in all, so the waits of one spawn draw from that budget (`Spend`); past ASSIGN_MS the agent starts
// without its assignment and learns of its issue from its next todo call.
const SPAWN_HOOK_MS = 10_000;
const ENGINE_MS = 3000;
const RETURN_MS = 500;
const ASSIGN_MS = SPAWN_HOOK_MS - ENGINE_MS;
const within = async (spend: Spend, keep: number) => Math.min(ASSIGN_MS, await spend(keep));
const EVENT_MS = 8000;
const SPAWN_MS = 3000;

type Spend = (keep: number) => Promise<number>;

async function budgetOf($: EngineInterface, next: Next<"agent.spawn">): Promise<Spend> {
	const total = next.budget.remainingMs;
	const begun = await $.clock.now();
	return async keep => Math.max(0, total - keep - ((await $.clock.now()) - begun));
}

function recordOf(session: Session, agentId: string): StoredDelegate | undefined {
	for (const record of session.records.values()) if (describe(record).sessionId === agentId) return record;
}

interface Found {
	rt: Runtime;
	session: Session;
	record?: StoredDelegate;
}

// The agent's record and the session that holds it: the live one, or one left while the agent ran.
function lookup(rt: Runtime, live: Session, agentId: string): Found {
	for (const session of [live, ...rt.left.values()]) {
		const record = recordOf(session, agentId);
		if (record) return { rt, session, record };
	}
	return { rt, session: live };
}

async function find($: EngineInterface, agentId: string): Promise<Found | undefined> {
	const rt = runtime();
	const session = rt?.bound;
	if (!rt || !session) return undefined;
	const found = lookup(rt, session, agentId);
	if (found.record || !rt.spawning.size) return found;
	await waitFor($, rt, Promise.allSettled([...rt.spawning]), SPAWN_MS);
	return lookup(rt, session, agentId);
}

// The context the core knows a subagent by: its record's id (the engine's when no record holds it) and the session that holds the record.
// Notes and refs written under the engine's id would be read by nobody.
export async function subagentContext($: EngineInterface, rt: Runtime, live: Session, agentId: string): Promise<RunContext> {
	const found = await find($, agentId);
	return contextOf($, rt, found?.session ?? live, found?.record?.id ?? agentId);
}

// Kata's hook gives a subagent no contract. A delegate's own inbox opens its prompt and then arrives on its tool results.
const DELEGATE_SECTIONS = ["assignment", "inbox"] as const satisfies readonly (typeof PROMPT_SECTIONS)[number][];

async function assignmentNote($: EngineInterface, rt: Runtime, session: Session, id: string, ms: number): Promise<string | undefined> {
	const asked = await waitFor($, rt, rt.core.delegate(id).session.beforePrompt(contextOf($, rt, session, id), { contract: false }), ms);
	if (!asked) return undefined;
	const { sections } = asked;
	return DELEGATE_SECTIONS.flatMap(name => {
		const text = sections[name];
		return text ? [tagged(name, text)] : [];
	}).join("\n\n") || undefined;
}

const reported = (rt: Runtime, record: StoredDelegate, report: string) => rt.core.delegates.apply({ type: "reported", id: record.id, record, text: report, turn: true });

// `unstarted`: the engine never ran the agent, so no item is made for it.
async function abandon($: EngineInterface, rt: Runtime, id: string, ms = EVENT_MS, unstarted = false) {
	rt.core.delegates.release(id);
	await waitFor($, rt, rt.core.delegates.exit(homeRecord(rt, id) ?? id, { outcome: "failed", unstarted }), ms);
}

// The delegate ran a tool: the core records its first, and a use after the run ended (or while its assignment failed) retries the assignment, which only this host does.
function used($: EngineInterface, rt: Runtime, record: StoredDelegate) {
	return waitFor($, rt, rt.core.delegates.retryAssignment(record), EVENT_MS);
}

// What an Agent call carries to its result, by call id: the spawn event lacks the call's `isolation`, and the untracked-spawn line is made after the engine accepted the spawn.
// `waiting`: the calls whose result will carry that line (a Workflow's agents share their call's id but are no Agent call).
const isolations = new Map<string, unknown>();
const waiting = new Set<string>();
const untrackedLines = new Map<string, { id: string; line: string }>();
// The spawn hook of an `Agent` call, by call id: the engine may answer the call (a background agent's) before it is done.
const callSpawns = new Map<string, Promise<unknown>>();
export const onAgentCall: Hook<"tool.call"> = async ($, e, next) => {
	if (e.agentId !== undefined) return next(e);
	if (e.isolation) isolations.set(e.tool_use_id, e.isolation);
	waiting.add(e.tool_use_id);
	try {
		const done = await next(e);
		const rt = runtime();
		const spawning = callSpawns.get(e.tool_use_id);
		// The spawn hook may use all of its own budget; this wait leaves this hook room for `toldAtSpawn`.
		if (rt && spawning) await waitFor($, rt, spawning, SPAWN_HOOK_MS - ENGINE_MS - RETURN_MS);
		const told = untrackedLines.get(e.tool_use_id);
		if (!told || !done || done.deny !== undefined || done.isError) return done;
		const out = { ...done, context: [...(done.context ?? []), told.line] };
		if (rt) await waitFor($, rt, rt.core.delegates.toldAtSpawn(told.id), ENGINE_MS);
		return out;
	} finally {
		isolations.delete(e.tool_use_id);
		waiting.delete(e.tool_use_id);
		untrackedLines.delete(e.tool_use_id);
		callSpawns.delete(e.tool_use_id);
	}
};

// The engine's list of agent loops. A build without the list, a failing read or a wait that runs out answers nothing.
async function agentRows($: EngineInterface, rt: Runtime, ms: number): Promise<AgentInfo[] | undefined> {
	try {
		return await waitFor($, rt, $.agent.list(), ms);
	} catch (error) {
		rt.debug(error);
		return undefined;
	}
}

async function listed($: EngineInterface, rt: Runtime, agentId: string, ms: number) {
	return (await agentRows($, rt, ms))?.find(agent => agent.id === agentId);
}

export const onSpawn: Hook<"agent.spawn"> = async ($, e, next) => {
	if (e.fork && !e.tool_use_id) return next(e);
	const hook = spawnHook($, e, next);
	// Registered before the first wait, so the call's result cannot overtake it.
	if (e.tool_use_id && waiting.has(e.tool_use_id)) callSpawns.set(e.tool_use_id, hook);
	return hook;
};

async function spawnHook($: EngineInterface, e: Spawn, next: Next<"agent.spawn">) {
	const spend = await budgetOf($, next);
	let entered: Entered;
	try {
		entered = await enter($);
	} catch (error) {
		runtime()?.debug(error);
		return next(e);
	}
	const run = e.resume ? resumed($, entered, e, e.resume.agentId, next, spend) : spawned($, entered, e, next, spend);
	entered.rt.spawning.add(run);
	try {
		return await run;
	} finally {
		entered.rt.spawning.delete(run);
	}
}

// By agent id: the turn a subagent started last, the one started before it and whether the last has ended. Kept past that end, as another plugin's
// slow `turn.complete` hook can hold an earlier turn's end back past the whole of it.
type Turns = { id: string; previous?: string; ended?: true };
const turns = new WeakMap<Runtime, Map<string, Turns>>();
type TurnEnd = Parameters<Hook<"turn.complete">>[1];
type Spawn = Parameters<Hook<"agent.spawn">>[1];

// The engine accepts no rewrite of a resumed run's prompt, so nothing is added to it.
async function resumed($: EngineInterface, { rt, ctx }: Entered, e: Spawn, agentId: string, next: Next<"agent.spawn">, spend: Spend) {
	const known = rt.bound && recordOf(rt.bound, agentId);
	const view = known && rt.core.delegates.agent(known.id);
	if (!known || !view) return next(e);
	rt.deciding.get(agentId)?.cancel();
	await waitFor(
		$,
		rt,
		rt.core.delegates.start({ id: known.id, sessionId: agentId, leadSessionId: ctx.held.id, text: e.prompt, untracked: true, name: view.name, ...e.isTeammate ? { archiveId: undefined } : {} }),
		await within(spend, ENGINE_MS)
	);
	let result: AgentSpawnResult;
	try {
		result = await next(e);
	} catch (error) {
		await abandon($, rt, known.id, await spend(RETURN_MS));
		throw error;
	}
	if ("deny" in result) await abandon($, rt, known.id, await spend(RETURN_MS));
	return result;
}

async function spawned($: EngineInterface, { rt, ctx }: Entered, e: Spawn, next: Next<"agent.spawn">, spend: Spend) {
	// The session the spawn belongs to, taken before the waits below: a /resume during them must not name another.
	const lead = ctx.held.id;
	const workflowName = e.workflow ? ctx.held.workflowNames.get(e.tool_use_id ?? "") : undefined;
	// A nested spawn, and an agent the call made remote (it has no local loop and never ends: nothing would settle its task), are untracked.
	const remote = isolations.get(e.tool_use_id ?? "") === "remote";
	const nested = e.parentAgentId !== undefined;
	const untracked = nested || remote;
	const base = e.workflow ? `${e.tool_use_id || e.workflow.runId}.${e.workflow.agentIndex}` : e.tool_use_id || "spawn";
	const id = `${base}-${(await $.clock.now()).toString(36)}`;
	// A Workflow agent's label and name never claim an item: only its prompt does.
	const text = spawnText(e.workflow ? { prompt: e.prompt } : { prompt: e.prompt, description: e.description, name: e.name });
	if (!untracked) {
		const ready = rt.core.tools.call(ctx, { startsChild: true });
		// A run's agents start together: both checks are queued before the first is waited for, so no item of another agent is made between them.
		// Any other spawn's second check goes behind a session switch that came meanwhile, so the record starts in the session that is live then.
		if (!e.workflow) await waitFor($, rt, ready, await within(spend, ENGINE_MS));
		const reserved = rt.core.delegates.reserve([text], id, e.workflow ? (e.workflow.runId || e.tool_use_id) : undefined);
		await waitFor($, rt, ready, await within(spend, ENGINE_MS));
		const refusal = await waitFor($, rt, reserved, await within(spend, ENGINE_MS));
		if (refusal && e.workflow) {
			return { deny: rt.workflow.refuse(ctx, { run: e.workflow.runId || e.tool_use_id || "", name: e.name || e.description || `agent ${e.workflow.agentIndex}`, reason: refusal }) };
		}
		if (refusal) return { deny: refusal };
	}
	const host = {
		id,
		sessionId: id,
		leadSessionId: lead,
		text,
		name: e.name || e.description || undefined,
		description: e.description || undefined,
		parentAgentId: e.parentAgentId,
		isTeammate: e.isTeammate,
		call: id,
		run: e.workflow ? (e.workflow.runId || e.tool_use_id) : undefined,
		runAgent: e.workflow?.agentIndex,
		workflowName,
		itemPhase: e.workflow ? rt.workflow.phase(workflowName ?? (e.workflow.runId || "run")) : undefined,
		dir: e.cwd,
		untracked
	};
	// `id` is the call's, not the agent's session: the archive id comes with the second start, which has the agent's own session id.
	const started = rt.core.delegates.start({ ...host, archiveId: undefined });
	// An agent the plugin makes an item for is told nothing of it: it starts while the item is made.
	const due = rt.core.delegates.itemDue(id);
	if (!due) await waitFor($, rt, started, await within(spend, ENGINE_MS));
	if (e.permissionMode === "auto") (homeSession(rt, id) ?? ctx.held).autoMode.add(id);
	let note: string | undefined;
	try {
		if (!due) note = await assignmentNote($, rt, ctx.held, id, await within(spend, ENGINE_MS));
	} catch (error) {
		rt.debug(error);
	}
	let result: AgentSpawnResult;
	try {
		result = await next(note ? { ...e, prompt: `${e.prompt}\n\n${note}` } : e);
	} catch (error) {
		await abandon($, rt, id, await spend(RETURN_MS), true);
		throw error;
	}
	const agentId = "deny" in result ? undefined : (result.agentId ?? result.teammateId);
	if (!agentId) {
		await abandon($, rt, id, await spend(RETURN_MS), true);
		return result;
	}
	// From here the engine's own id finds the record. A second `started` for a record that goes on moves its session and brings the id
	// AgentsView lists a subagent under (a teammate's archive id form is not confirmed, so it gets none).
	// A worktree agent works in a folder of its own, which only the engine's list says.
	const rows = await agentRows($, rt, await within(spend, RETURN_MS));
	const row = rows?.find(agent => agent.id === agentId);
	// The engine lists an agent's cwd as the session's own when it was given none: only a folder other than the lead's is the delegate's own.
	const { resolve } = rt.platform.path, listed = row?.cwd ?? e.cwd;
	const dir = listed && resolve(rt.platform.cwd(), listed) === resolve(rt.platform.cwd()) ? undefined : listed;
	// A switch since the first start leaves the record with the session it began in.
	// Not waited for: the record holds the session at once, and the write is queued behind every item still being made. `start` never rejects.
	void rt.core.delegates.start({ ...host, record: homeRecord(rt, id), sessionId: agentId, ...e.isTeammate ? { archiveId: undefined } : {}, dir });
	// A remote agent has no loop here, so nothing ends it or settles its task: the call said so (`isolation`), or the engine's list, which
	// answered, has no row for the agent just spawned (an agent type that sets `isolation: remote` itself; the list never shows a Workflow's agents, so those are left to the call's `isolation`).
	if (remote || (rows && !row && result.agentId && !e.isTeammate && !e.workflow)) await abandon($, rt, id, await spend(RETURN_MS), true);
	else if (!untracked && e.tool_use_id && waiting.has(e.tool_use_id)) {
		// The lead can fix a forgotten name only now, so a spawn that named nothing is told in the Agent call's result, not after the delegate exits.
		const line = await waitFor($, rt, rt.core.delegates.untrackedAtSpawn(id), await within(spend, RETURN_MS));
		if (line) untrackedLines.set(e.tool_use_id, { id, line });
	}
	return result;
}

// A turn end with a background `Bash` command outstanding is a wait at once (`Runtime.backgrounded`), except a command that ends with the final response, which is never kept (`endsWithFinalResponse`). Any other is decided after the engine finalized the task:
// `turn.complete` is raised while the agent still reads `running`, and `waiting` (held on background work of its own) shows only a moment later.
function decideLater($: EngineInterface, rt: Runtime, agentId: string, id: string): void {
	rt.deciding.get(agentId)?.cancel();
	let timer: { cancel(): void } | undefined, cancelled = false, run: Promise<void> | undefined;
	const leave = () => { if (rt.deciding.get(agentId) === entry) rt.deciding.delete(agentId); };
	const entry: Deferred = {
		// The turn that ended was no exit after all (a turn or call of the agent began). A decision whose list read is in flight checks this after it.
		cancel() {
			cancelled = true;
			timer?.cancel();
			if (!run) leave();
		},
		fire() {
			if (cancelled) return Promise.resolve();
			return run ??= (async () => {
				timer?.cancel();
				try {
					// Only `waiting` holds the delegate: `idle` is every ended agent that can be resumed, which is no hold on its issue.
					const status = (await listed($, rt, agentId, EVENT_MS))?.status;
					if (!cancelled) await waitFor($, rt, rt.core.delegates.exit(homeRecord(rt, id) ?? id, { outcome: "completed", waiting: status === "waiting" }), EVENT_MS);
				} catch (error) {
					rt.debug(error);
				} finally {
					leave();
				}
			})();
		}
	};
	rt.deciding.set(agentId, entry);
	timer = $.clock.after(LIMITS.agentSettleMs, () => void entry.fire());
}

export async function decideNow(): Promise<void> {
	await Promise.allSettled([...(runtime()?.deciding.values() ?? [])].map(entry => entry.fire()));
}

export async function delegateTurn($: EngineInterface, e: TurnEnd) {
	if (e.agentId === undefined) return;
	try {
		const found = await find($, e.agentId);
		// Read after the last wait before the exit: a turn can start while the records are looked up.
		const live = runtime(), seen = live && turns.get(live), latest = seen?.get(e.agentId);
		const late = !!latest && latest.id !== e.turnId;
		if (latest && !late) latest.ended = true;
		// The failure text of this turn is read once, whether or not the lead tracks the agent. It names no turn, and a start drops it, so under
		// a late end it is the newer turn's.
		const why = late ? undefined : live?.failures.get(e.agentId);
		if (!late) live?.failures.delete(e.agentId);
		if (!found?.record) {
			if (!late) seen?.delete(e.agentId);
			return;
		}
		const { rt, record } = found;
		const outcome: DelegateOutcome = e.isAborted || e.reason === "aborted" ? "aborted" : e.reason === "answer" ? "completed" : "failed";
		const answer = e.answer.trim();
		const view = rt.core.delegates.agent(record), teammate = view?.isTeammate;
		// Nothing is handed back for a late end. Only a teammate's completed turn, right before a running one, hands nothing back by itself and goes on below.
		if (late && !(teammate && outcome === "completed" && !latest.ended && (latest.previous ?? e.turnId) === e.turnId)) {
			// The answer is kept apart from the current report, so it does not stand in for the reason of a failed turn, which has no answer of its
			// own. The core holds it for the next report, or posts it at once when the record has finished; a post that cannot be made now is held too.
			if (!answer) return;
			const keep = () => rt.core.delegates.holdReport(record, answer);
			await waitFor($, rt, rt.core.delegates.lateReport(record, answer).then(posted => { if (!posted) keep(); }, error => { rt.debug(error); keep(); }), EVENT_MS);
			return;
		}
		// A failed turn with no answer has no report of its own: the core words one from its reason when the delegate ran a tool, and tells the lead instead when it ran none.
		const reason = outcome === "failed" && !answer ? why ?? e.reason : undefined;
		const report = answer || (outcome === "completed" || outcome === "failed" ? "" : `Failed: ${e.reason}`);
		// A subagent whose loop holds it for background work is no exit (a teammate's rule, which always idles): its next turn takes the issue up again, so the report is posted and the issue kept.
		// Whether it is held is read after the engine finalized the turn.
		if (outcome !== "completed" || teammate) await waitFor($, rt, rt.core.delegates.exit(record, { outcome, report, turn: true, reason, synthetic: !answer && !!report }), EVENT_MS);
		else if (rt.backgrounded.get(e.agentId)?.size) await waitFor($, rt, rt.core.delegates.exit(record, { outcome, report, turn: true, waiting: true }), EVENT_MS);
		else {
			const told = report ? reported(rt, record, report) : undefined;
			// Before the report's wait, during which the agent's next turn can start and cancel it.
			decideLater($, rt, e.agentId, record.id);
			if (told) await waitFor($, rt, told, EVENT_MS);
		}
	} catch (error) {
		runtime()?.debug(error);
	}
}

// A teammate woken by a message takes its handed-back issue up again.
export async function delegateWoken($: EngineInterface, agentId: string, turnId: string | undefined) {
	const rt = runtime();
	if (rt) {
		const seen = turns.get(rt) ?? new Map<string, Turns>();
		turns.set(rt, seen);
		// A start that names no turn leaves none to compare with: the earlier turn's end is decided.
		if (turnId) seen.set(agentId, { id: turnId, previous: seen.get(agentId)?.id });
		else seen.delete(agentId);
	}
	try {
		// The turn that ended was no exit after all: a wait the engine had not shown yet.
		runtime()?.deciding.get(agentId)?.cancel();
		runtime()?.failures.delete(agentId);
		// The run it waited for goes on: a new background command starts the wait again.
		runtime()?.backgrounded.delete(agentId);
		const found = await find($, agentId);
		if (found?.record) await waitFor($, found.rt, found.rt.core.delegates.woken(found.record), EVENT_MS);
	} catch (error) {
		runtime()?.debug(error);
	}
}

// A subagent's tool calls: the first tells the core the delegate did something, and its kata commands carry its teammate (see `runRewritten` for auto mode).
// Its `todo` calls are answered by `delegateTodo`, which does the same bookkeeping, so this hook leaves them alone.
export const onDelegateCall: Hook<"tool.call"> = async ($, e, next) => {
	if (e.agentId === undefined || e.tool === TODO_TOOL_NAME) return next(e);
	const live = runtime();
	live?.deciding.get(e.agentId)?.cancel();
	const held = live && await heldClose($, live, e);
	if (held !== undefined) return { deny: held };
	const result = await delegateCall($, e, next);
	if (live) noteBackground(live, e, result);
	return live ? withInbox($, live, e.agentId, result) : result;
};

// A subagent's own done close of its item (`kata close <its item> --done`, alone in its command, or Kata's MCP `close`), checked before it runs: when the records show open child issues of the agents that share the item, the
// call is denied and the core holds the close as written and runs it once Kata reports the children closed.
// Only a Workflow run's agents share an item, so only this host can have children to wait for.
async function heldClose($: EngineInterface, rt: Runtime, e: Parameters<Hook<"tool.call">>[1]): Promise<string | undefined> {
	if (e.agentId === undefined) return undefined;
	try {
		const found = await find($, e.agentId);
		const id = found?.record?.id;
		// A left session's Workflow is not this process's run any more: nothing here holds a close for it.
		const binding = id === undefined || found?.session !== found?.rt.bound ? undefined : found?.rt.core.delegates.agent(id)?.binding;
		if (!found || id === undefined || !binding) return undefined;
		const call = e.tool === "Bash" ? typeof e.command === "string" ? { shell: { command: e.command } } : undefined : { mcp: { tool: e.tool, input: e } };
		const line = call && found.rt.workflow.holdOwnClose(id, call);
		// The denied close is the agent's use of a tool: its exit is no idle one that rolls the item back.
		if (line) { void found.rt.core.delegates.used(id); return line; }
	} catch (error) {
		rt.debug(error);
	}
}

// A delegate's own Kata inbox, after any of its tool results but `todo` (see `tools.inbox`).
function withInbox($: EngineInterface, rt: Runtime, agentId: string, result: ToolCallResult): ToolCallResult {
	if (result.deny !== undefined || !rt.bound) return result;
	const { session, record } = lookup(rt, rt.bound, agentId);
	if (!record) return result;
	const notice = rt.core.delegate(record.id).tools.inbox(contextOf($, rt, session, record.id));
	return notice ? { ...result, context: [...(result.context ?? []), notice] } : result;
}

// A background command is one the engine accepted and started: the call's result is `{ result: { backgroundTaskId, … }, text: "Command running in background with ID: <id>. …" }`.
// The agent stops one with `TaskStop` (`task_id`, or its deprecated `shell_id`) or the older `KillShell`; a stop of any other id changes nothing.
const BACKGROUND_ID = /Command running in background with ID: ([^\s.]+)/;
// The structured `backgroundTaskId` is trusted on any Bash call; the text is a foreground command's own output on an unflagged one, so it is read only on a call that asked for the background.
function backgroundId(result: { result?: unknown; text?: unknown }, flagged: boolean): string | undefined {
	const out = result.result;
	if (out && typeof out === "object" && typeof (out as { backgroundTaskId?: unknown }).backgroundTaskId === "string") return (out as { backgroundTaskId: string }).backgroundTaskId;
	if (flagged) for (const text of [result.text, out]) if (typeof text === "string") return BACKGROUND_ID.exec(text)?.[1];
}
// Whether a background command of a subagent is killed at the agent's final response (Claude Code 2.1.337: a synchronous subagent's): the Bash result sets `backgroundEndsWithFinalResponse: true`,
// or says "terminated when you give your final response" (the probe saw the text, a reviewer read the field in the binary; either counts). Any other command holds, so a result that says neither does too.
// The text is read only on a call that asked for the background (`flagged`), as `backgroundId` does: on an unflagged call it is the command's own output.
export function endsWithFinalResponse(result: { result?: unknown; text?: unknown }, flagged: boolean): boolean {
	const out = result.result;
	if (out && typeof out === "object" && (out as { backgroundEndsWithFinalResponse?: unknown }).backgroundEndsWithFinalResponse === true) return true;
	return flagged && [result.text, out].some(t => typeof t === "string" && /terminated when you give your final response/i.test(t));
}
function noteBackground(rt: Runtime, e: Parameters<Hook<"tool.call">>[1], result: { deny?: string; isError?: boolean; result?: unknown; text?: unknown }) {
	const agentId = e.agentId;
	if (agentId === undefined || result.deny !== undefined || result.isError) return;
	// The engine's answer says whether the command runs in the background: the input's flag is a model's loose boolean (`"true"` works), and a foreground call
	// can be moved to the background (timeout, Ctrl+B, a queued message) with no flag at all.
	const flagged = e.run_in_background === true || e.run_in_background === "true";
	const started = e.tool === "Bash" ? backgroundId(result, flagged) : undefined;
	if (e.tool === "Bash" && (flagged || started !== undefined)) {
		// A command that ends with the agent's final response holds nothing: the turn end is decided as if it had not run.
		if (endsWithFinalResponse(result, flagged)) return;
		const commands = rt.backgrounded.get(agentId) ?? new Set<string>();
		commands.add(started ?? e.tool_use_id);
		rt.backgrounded.set(agentId, commands);
	} else if (e.tool === "TaskStop" || e.tool === "KillShell") {
		const stopped = e.task_id ?? e.shell_id;
		const commands = rt.backgrounded.get(agentId);
		if (typeof stopped === "string" && commands?.delete(stopped) && !commands.size) rt.backgrounded.delete(agentId);
	}
}

// A subagent's flag set through Kata's MCP tools is its own once the call's result shows it was set.
async function noteFlag<T extends ToolCallResult>($: EngineInterface, { rt, record, session }: Found, e: Parameters<Hook<"tool.call">>[1], call: T | Promise<T>): Promise<T> {
	const done = await call, delegate = record?.id ?? e.agentId!;
	if (mcpVerb(String(e.tool)) !== "set_metadata") return done;
	rt.core.mcp.learn(String(e.tool), { input: e, result: done?.result, content: done?.text, isError: done?.isError === true || done?.deny !== undefined }, { ctx: contextOf($, rt, session, delegate), delegate });
	return done;
}

async function delegateCall($: EngineInterface, e: Parameters<Hook<"tool.call">>[1], next: Parameters<Hook<"tool.call">>[2]) {
	if (e.agentId === undefined) return next(e);
	let found: Found | undefined;
	try {
		found = await find($, e.agentId);
		if (found?.record) await used($, found.rt, found.record);
	} catch (error) {
		runtime()?.debug(error);
	}
	if (!found) return next(e);
	const { rt, record, session } = found;
	// An agent the lead does not track (an engine fork, a Workflow Code Review agent) keeps the teammate a record would give it.
	const mcpCall = rt.core.mcp.route(contextOf($, rt, session, record?.id ?? e.agentId), e.tool, e, { delegate: record?.id ?? e.agentId, lead: session.id });
	if (mcpCall && "refused" in mcpCall) return { deny: mcpCall.refused };
	if (mcpCall) {
		// Only `teammate` is added: `tool`, `tool_use_id` and `agentId` are the engine's, and a rewrite of any is refused.
		const { tool, tool_use_id, agentId, ...input } = mcpCall.input;
		const exact = `Kata subagents write their issues (create, comment, notify, claim, close and the other issue writes) under their own teammate. Call ${tool} again exactly like this: ${JSON.stringify(input)}`;
		return noteFlag($, found, e, runChanged(next, mcpCall.input as typeof e, exact, record !== undefined && session.autoMode.has(record.id)));
	}
	if (e.tool !== "Bash" || !("command" in e) || typeof e.command !== "string") return noteFlag($, found, e, next(e));
	const view = record && rt.core.delegates.agent(record);
	const indirect = rt.core.shell.variableCommand(e.command);
	if (indirect) {
		const run = view?.binding ? delegateCommand(rt.settings.executable, view.teammate, view.binding) : `kata --teammate ${quote(view?.teammate ?? rt.core.delegates.teammateOf(e.agentId, session.id))}`;
		return { deny: `Write each kata call out in full, starting with kata: a variable that holds the command ($${indirect}) is not a kata call the plugin or a \`Bash(kata *)\` allow rule can recognise. Run Kata as: ${run} <command>` };
	}
	let routed: string;
	try {
		// A close records the lead's session: a delegate has none of its own (its transcript is inside the lead's). The actor pin goes only on a command that may move the actor
		// (`USER=`, `env -u`): Claude Code keeps no variable between Bash calls, and auto mode refuses a changed call, so the assignment's own command runs as written.
		routed = await rt.core.shell.route(contextOf($, rt, session, record?.id ?? e.agentId), e.command, { delegate: record?.id ?? e.agentId, lead: session.id, onlyWhenMoved: true });
	} catch (error) {
		return { deny: error instanceof Error ? error.message : String(error) };
	}
	if (routed === e.command) return next(e);
	const why = `Kata subagents run every kata command under their own teammate, and a close records the session. ${PLUGIN_SETS}`;
	return runRewritten(rt, e, next, routed, why, record !== undefined && session.autoMode.has(record.id));
};

// Whether a subagent's loop is shown `todo`: not when the lead does not track it (or Kata is not bound, or no record is known).
// A delegate whose assignment is still undecided keeps it, since it learns of its issue from its first `todo` call; `find` waits at most SPAWN_MS for spawns in flight (the engine gives a hook 10 s).
export async function delegateOffered($: EngineInterface, agentId: string): Promise<boolean> {
	const found = await find($, agentId);
	if (!found) return false;
	return found.record ? found.rt.core.delegates.offersTodo(contextOf($, found.rt, found.session, found.record.id)) : found.rt.spawning.size > 0;
}

export async function delegateTodo($: EngineInterface, agentId: string, op: string, params: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
	const found = await find($, agentId);
	if (!found) return { text: "Kata is not ready for this session.", isError: true };
	const { rt, session, record } = found;
	const none = { text: "This subagent has no plan item of its own: the lead updates the plan. Report your work in your reply.", isError: true };
	if (!record) return none;
	try {
		await used($, rt, record);
		if (!rt.core.delegates.offersTodo(contextOf($, rt, session, record.id))) return none;
		const out = await rt.core.delegate(record.id).todo.apply(contextOf($, rt, session, record.id), op, params);
		return { text: out.text, isError: out.failed !== undefined };
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), isError: true };
	}
}
