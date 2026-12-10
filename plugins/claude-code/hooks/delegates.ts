import { workflowDenial } from "../core/wording";
import type { AgentInfo, AgentSpawnResult, EngineInterface, Hook, Next, ToolCallResult } from "claude-code";
import { NO_JOB } from "../core/kata-cli";
import { isUntracked, spawnText, teammateFor, type DelegateOutcome, type DelegateRecord } from "../core/delegates";
import { delegateWhere, expandHome } from "../core/kata-toml";
import { LIMITS } from "../core/limits";
import { archiveId, type Binding } from "../core/model";
import { PROMPT_SECTIONS, tagged } from "../core/kata-core";
import { contextOf, todoAnswer, TODO_TOOL_NAME, waitFor, type Deferred, type Entered, type Runtime } from "./context";
import type { Session } from "./host";
import { enter, runtime } from "./lead";
import { runChanged, runRewritten } from "./shell";
import { workflowNames } from "./workflow";
import { mcpCarriesTeammate, mcpDoneClose } from "../core/mcp";
import { NAMESPACE } from "./settings";

// A record is made before the agent exists, because its assignment goes in the prompt: it is keyed by the spawn (its call id,
// which a Workflow's agents share, plus the agent's index and a stamp), and its `sessionId` becomes the engine's agent id
// as soon as the spawn returns it. Everything that arrives with an agent id finds the record by that.

// Every wait of a spawn is bounded: the core's decision on what an agent works takes at most ASSIGN_MS before the agent starts
// without its assignment (it still gets its issue, and learns of it from its next todo call). The engine gives a spawn hook 10 s
// in all, so the waits of one spawn draw from that budget (`Spend`) and never run past it.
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

function recordOf(session: Session, agentId: string): DelegateRecord | undefined {
	for (const record of session.records.values()) if (record.sessionId === agentId) return record;
}

interface Found {
	rt: Runtime;
	session: Session;
	record?: DelegateRecord;
}

async function find($: EngineInterface, agentId: string): Promise<Found | undefined> {
	const rt = runtime();
	const session = rt?.bound;
	if (!rt || !session) return undefined;
	let record = recordOf(session, agentId);
	if (!record && rt.spawning.size) {
		await waitFor($, rt, Promise.allSettled([...rt.spawning]), SPAWN_MS);
		record = recordOf(session, agentId);
	}
	return { rt, session, record };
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

// What a turn end tells the core: how the turn ended and its answer, which is the report. `waiting`: the turn ended while the engine holds
// the agent for background work of its own, so it is no exit (see `delegateTurn`).
type Turn = { outcome: DelegateOutcome; report: string; waiting?: boolean; reason?: string; synthetic?: boolean };

const reported = (rt: Runtime, id: string, report: string, synthetic?: boolean) => rt.core.delegates.apply({ type: "reported", id, text: report, turn: true, ...(synthetic ? { synthetic } : {}) }, NO_JOB);
const exited = (rt: Runtime, id: string, { outcome, waiting, reason }: Pick<Turn, "outcome" | "waiting" | "reason">) =>
	rt.core.delegates.apply({ type: "exited", id, outcome, ...(waiting ? { waiting } : {}), ...(reason ? { reason } : {}) }, NO_JOB);

// The exit saves the report, so it goes first.
async function finish(rt: Runtime, id: string, turn: Turn) {
	if (turn.report) await reported(rt, id, turn.report, turn.synthetic);
	await exited(rt, id, turn);
}

async function abandon($: EngineInterface, rt: Runtime, id: string, ms = EVENT_MS) {
	rt.core.delegates.release(id);
	await waitFor($, rt, finish(rt, id, { outcome: "failed", report: "" }), ms);
}

// The delegate ran a tool: the core records its first, and a use after the run ended (or while its assignment failed) retries
// the assignment, which only this host does; the wait is bounded.
function used($: EngineInterface, rt: Runtime, id: string) {
	return waitFor($, rt, rt.core.delegates.retryAssignment(id, NO_JOB), EVENT_MS);
}

// What an Agent call carries to its result, by its call id: the spawn event carries the call's id but not its `isolation`, and the line that tells the lead
// the spawn is untracked is made inside the spawn, after the engine accepted it. `waiting`: the calls whose result will carry that line (a Workflow's agents
// share their call's id but are no Agent call, so they are not asked for it). Held only while the call runs.
const isolations = new Map<string, unknown>();
const waiting = new Set<string>();
const untrackedLines = new Map<string, { id: string; line: string }>();
export const onAgentCall: Hook<"tool.call"> = async ($, e, next) => {
	if (e.agentId !== undefined) return next(e);
	if (e.isolation) isolations.set(e.tool_use_id, e.isolation);
	waiting.add(e.tool_use_id);
	try {
		const done = await next(e);
		const told = untrackedLines.get(e.tool_use_id);
		if (!told || !done || done.deny !== undefined || done.isError) return done;
		const rt = runtime();
		const out = { ...done, context: [...(done.context ?? []), told.line] };
		if (rt) await waitFor($, rt, rt.core.delegates.toldAtSpawn(told.id, NO_JOB), ENGINE_MS);
		return out;
	} finally {
		isolations.delete(e.tool_use_id);
		waiting.delete(e.tool_use_id);
		untrackedLines.delete(e.tool_use_id);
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

// The agent's row: where it works and what its loop is doing.
async function listed($: EngineInterface, rt: Runtime, agentId: string, ms: number) {
	return (await agentRows($, rt, ms))?.find(agent => agent.id === agentId);
}

export const onSpawn: Hook<"agent.spawn"> = async ($, e, next) => {
	if (e.fork && !e.tool_use_id) return next(e);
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
};

type TurnEnd = Parameters<Hook<"turn.complete">>[1];
type Spawn = Parameters<Hook<"agent.spawn">>[1];

// The engine accepts no rewrite of a resumed run's prompt, so nothing is added to it.
async function resumed($: EngineInterface, { rt, ctx }: Entered, e: Spawn, agentId: string, next: Next<"agent.spawn">, spend: Spend) {
	const known = rt.bound && recordOf(rt.bound, agentId);
	if (!known) return next(e);
	rt.deciding.get(agentId)?.cancel();
	await waitFor(
		$,
		rt,
		rt.core.delegates.start({ id: known.id, sessionId: agentId, leadSessionId: ctx.held.id, text: e.prompt, untracked: true, name: known.name, agent: known.agent, archiveId: e.isTeammate ? undefined : archiveId(NAMESPACE, agentId) }, NO_JOB),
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
	// A nested spawn, and an agent the call made remote (it has no local loop and never ends: nothing would settle its task), are untracked.
	const remote = isolations.get(e.tool_use_id ?? "") === "remote";
	const nested = e.parentAgentId !== undefined;
	const untracked = nested || remote;
	const base = e.workflow ? `${e.tool_use_id || e.workflow.runId}.${e.workflow.agentIndex}` : e.tool_use_id || "spawn";
	const id = `${base}-${(await $.clock.now()).toString(36)}`;
	const text = spawnText({ prompt: e.prompt, description: e.description, name: e.name });
	if (!untracked) {
		await waitFor($, rt, rt.core.tools.call(ctx, { startsChild: true }), await within(spend, ENGINE_MS));
		const refusal = await waitFor($, rt, rt.core.delegates.reserve([text], id, NO_JOB, e.workflow ? (e.workflow.runId || e.tool_use_id) : undefined), await within(spend, ENGINE_MS));
		if (refusal && e.workflow) {
			rt.core.todo.refused(ctx, { run: e.workflow.runId || e.tool_use_id || "", name: e.name || e.description || `agent ${e.workflow.agentIndex}`, reason: refusal });
			return { deny: workflowDenial(refusal) };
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
		agent: e.subagentType || undefined,
		parentAgentId: e.parentAgentId,
		isTeammate: e.isTeammate,
		call: id,
		run: e.workflow ? (e.workflow.runId || e.tool_use_id) : undefined,
		runAgent: e.workflow?.agentIndex,
		workflowName: e.workflow ? workflowNames.get(e.tool_use_id ?? "") : undefined,
		itemPhase: e.workflow ? `Workflow: ${workflowNames.get(e.tool_use_id ?? "") ?? (e.workflow.runId || "run")}` : undefined,
		dir: e.cwd,
		untracked
	};
	await waitFor($, rt, rt.core.delegates.start(host, NO_JOB), await within(spend, ENGINE_MS));
	if (e.permissionMode === "auto") rt.bound?.autoMode.add(id);
	let note: string | undefined;
	try {
		note = await assignmentNote($, rt, ctx.held, id, await within(spend, ENGINE_MS));
	} catch (error) {
		rt.debug(error);
	}
	let result: AgentSpawnResult;
	try {
		result = await next(note ? { ...e, prompt: `${e.prompt}\n\n${note}` } : e);
	} catch (error) {
		await abandon($, rt, id, await spend(RETURN_MS));
		throw error;
	}
	const agentId = "deny" in result ? undefined : (result.agentId ?? result.teammateId);
	if (!agentId) {
		await abandon($, rt, id, await spend(RETURN_MS));
		return result;
	}
	// From here the engine's own id finds the record. A second `started` for a record that goes on moves its session and brings the id
	// AgentsView lists a subagent under (a teammate's archive id form is not confirmed, so it gets none).
	const archive = e.isTeammate ? undefined : archiveId(NAMESPACE, agentId);
	// A worktree agent works in a folder of its own, which only the engine's list says.
	const rows = await agentRows($, rt, await within(spend, RETURN_MS));
	const row = rows?.find(agent => agent.id === agentId);
	// The engine lists an agent's cwd as the session's own when it was given none: only a folder other than the lead's is the delegate's own.
	const { resolve } = rt.platform.path, listed = row?.cwd ?? e.cwd;
	const dir = listed && resolve(rt.platform.cwd(), listed) === resolve(rt.platform.cwd()) ? undefined : listed;
	await waitFor($, rt, rt.core.delegates.start({ ...host, sessionId: agentId, archiveId: archive, dir }, NO_JOB), await within(spend, RETURN_MS));
	// A remote agent has no loop here, so nothing ends it or settles its task: the call said so (`isolation`), or the engine's list, which
	// answered, has no row for the agent just spawned (an agent type that sets `isolation: remote` itself; the list never shows a Workflow's agents, so those are left to the call's `isolation`).
	if (remote || (rows && !row && result.agentId && !e.isTeammate && !e.workflow)) await abandon($, rt, id, await spend(RETURN_MS));
	else if (!untracked && e.tool_use_id && waiting.has(e.tool_use_id)) {
		// The lead can fix a forgotten name only now, so a spawn that named nothing is told in the Agent call's result, not after the delegate exits.
		const line = await waitFor($, rt, rt.core.delegates.untrackedAtSpawn(id, NO_JOB), await within(spend, RETURN_MS));
		if (line) untrackedLines.set(e.tool_use_id, { id, line });
	}
	return result;
}

// A turn end of a subagent with a background `Bash` command outstanding is a wait at once (`Runtime.backgrounded`). Any other that may be a wait is decided after the engine finalized the task: `turn.complete` is raised while the agent still reads
// `running`, and `waiting` (held on background work of its own) shows only a moment later. Each pending decision, by agent id, can be fired
// early (the session ends, or a /clear or /resume leaves the session the turn belongs to) or dropped (the agent's next turn, tool call or resume spawn shows it never ended).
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
		// Resolves once the exit is noted; a decision already in flight is the same one.
		fire() {
			if (cancelled) return Promise.resolve();
			return run ??= (async () => {
				timer?.cancel();
				try {
					// Only `waiting` holds the delegate: `idle` is every ended agent that can be resumed, which is no hold on its issue.
					const status = (await listed($, rt, agentId, EVENT_MS))?.status;
					if (!cancelled) await waitFor($, rt, exited(rt, id, { outcome: "completed", waiting: status === "waiting" }), EVENT_MS);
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

// Every turn end still waiting for its decision is decided now: the session is ending, or a test settles it.
export async function decideNow(): Promise<void> {
	await Promise.allSettled([...(runtime()?.deciding.values() ?? [])].map(entry => entry.fire()));
}

export async function delegateTurn($: EngineInterface, e: TurnEnd) {
	if (e.agentId === undefined) return;
	try {
		const found = await find($, e.agentId);
		// The failure text of this turn is read once, whether or not the lead tracks the agent.
		const why = runtime()?.failures.get(e.agentId);
		runtime()?.failures.delete(e.agentId);
		if (!found?.record) return;
		const { rt, record } = found;
		const outcome: DelegateOutcome = e.isAborted || e.reason === "aborted" ? "aborted" : e.reason === "answer" ? "completed" : "failed";
		const answer = e.answer.trim();
		// A failed turn with no answer has no report of its own: the core words one from its reason when the delegate ran a tool, and tells the lead instead when it ran none.
		const reason = outcome === "failed" && !answer ? why ?? e.reason : undefined;
		const report = answer || (outcome === "completed" || outcome === "failed" ? "" : `Failed: ${e.reason}`);
		// A subagent whose loop holds it for work of its own (a background command) is no exit: a teammate's rule, which always idles. Its
		// next turn takes the issue up again, so the report is posted and the issue is kept. Whether it is held is read after the engine
		// finalized the turn, so the exit waits for that.
		if (outcome !== "completed" || record.isTeammate) await waitFor($, rt, finish(rt, record.id, { outcome, report, reason, synthetic: !answer && !!report }), EVENT_MS);
		else if (rt.backgrounded.get(e.agentId)?.size) await waitFor($, rt, finish(rt, record.id, { outcome, report, waiting: true }), EVENT_MS);
		else {
			if (report) await waitFor($, rt, reported(rt, record.id, report), EVENT_MS);
			decideLater($, rt, e.agentId, record.id);
		}
	} catch (error) {
		runtime()?.debug(error);
	}
}

// A turn of a delegate began. One whose issue was handed back while it idled (a teammate woken by a message) is taken up again.
export async function delegateWoken($: EngineInterface, agentId: string) {
	try {
		// The turn that ended was no exit after all: a wait the engine had not shown yet.
		runtime()?.deciding.get(agentId)?.cancel();
		runtime()?.failures.delete(agentId);
		// The run it waited for goes on: a new background command starts the wait again.
		runtime()?.backgrounded.delete(agentId);
		const found = await find($, agentId);
		if (found?.record) await waitFor($, found.rt, found.rt.core.delegates.woken(found.record.id, NO_JOB), EVENT_MS);
	} catch (error) {
		runtime()?.debug(error);
	}
}

// A close records the lead's session: a delegate has none of its own (its transcript is inside the lead's). Changes nothing,
// so a refusal can name the exact command to run. The actor pin goes only on a command that may move the actor (`USER=`, `env -u`):
// Claude Code keeps no variable between Bash calls, and auto mode refuses a changed call, so the assignment's own command runs as written.
async function shellRoute(rt: Runtime, session: Session, command: string, teammate: string, binding?: Binding, dir?: string): Promise<string> {
	const cwd = binding?.workspace ?? rt.platform.cwd();
	const where = binding ? await delegateWhere(rt.platform, rt.core.shell, command, dir ? rt.platform.path.resolve(rt.platform.cwd(), expandHome(rt.platform, dir)) : rt.platform.cwd(), binding.workspace) : undefined;
	const pinned = await rt.core.delegates.pinnedEnv(command, cwd, binding?.parent, { onlyWhenMoved: true });
	return rt.core.shell.delegate(command, teammate, binding, { env: rt.platform.env, agent: NAMESPACE, id: session.id }, pinned, where);
}

// A subagent's tool calls: the first one tells the core the delegate did something, and its kata commands carry its teammate
// (see `runRewritten` for auto mode). Its `todo` calls are answered by `delegateTodo`, which does the same bookkeeping: this
// hook leaves them alone, so the order the two are registered in does not matter.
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
// call is denied and the core holds the close as written and runs it once Kata reports the children closed. A `--dry` close and a command with more in it than the close are not looked at.
// Only a Workflow run's agents share an item, so only this host can have children to wait for.
async function heldClose($: EngineInterface, rt: Runtime, e: Parameters<Hook<"tool.call">>[1]): Promise<string | undefined> {
	if (e.agentId === undefined) return undefined;
	try {
		const found = await find($, e.agentId);
		if (!found?.record?.binding || found.record.state !== "assigned") return undefined;
		const closes = e.tool === "Bash" ? typeof e.command === "string" ? found.rt.core.shell.doneCloses(e.command, found.record.binding.workspace) : [] : [mcpDoneClose(e.tool, e)].flatMap(close => close ? [close] : []);
		for (const close of closes) {
			const line = found.rt.core.delegates.holdOwnClose(found.record.id, close, NO_JOB);
			// The denied close is the agent's use of a tool: its exit is no idle one that rolls the item back.
			if (line) { void found.rt.core.delegates.used(found.record.id, NO_JOB); return line; }
		}
	} catch (error) {
		rt.debug(error);
	}
}

// A delegate's own Kata inbox, after any of its tool results but `todo`: what changed since it last saw it (see `tools.inbox`).
function withInbox($: EngineInterface, rt: Runtime, agentId: string, result: ToolCallResult): ToolCallResult {
	const session = rt.bound;
	if (result.deny !== undefined || !session) return result;
	const record = recordOf(session, agentId);
	if (!record) return result;
	const notice = rt.core.delegate(record.id).tools.inbox(contextOf($, rt, session, record.id));
	return notice ? { ...result, context: [...(result.context ?? []), notice] } : result;
}

// A background command is one the engine accepted and started. The result of the call the hook gets back is the engine's: `{ result: { backgroundTaskId, … }, text: "Command
// running in background with ID: <id>. …" }` (Claude Code 2.1.334). The agent stops one with `TaskStop` (`task_id`, or its deprecated `shell_id`) or the older
// `KillShell`; a stop of any other id (a task that is no command) changes nothing.
const BACKGROUND_ID = /Command running in background with ID: ([^\s.]+)/;
// The structured `backgroundTaskId` is trusted on any Bash call; the text is a foreground command's own output on an unflagged one, so it is read only on a call that asked for the background.
function backgroundId(result: { result?: unknown; text?: unknown }, flagged: boolean): string | undefined {
	const out = result.result;
	if (out && typeof out === "object" && typeof (out as { backgroundTaskId?: unknown }).backgroundTaskId === "string") return (out as { backgroundTaskId: string }).backgroundTaskId;
	if (flagged) for (const text of [result.text, out]) if (typeof text === "string") return BACKGROUND_ID.exec(text)?.[1];
}
function noteBackground(rt: Runtime, e: Parameters<Hook<"tool.call">>[1], result: { deny?: string; isError?: boolean; result?: unknown; text?: unknown }) {
	const agentId = e.agentId;
	if (agentId === undefined || result.deny !== undefined || result.isError) return;
	// The engine's answer says whether the command runs in the background: the input's flag is a model's loose boolean (`"true"` works), and a foreground call
	// can be moved to the background (timeout, Ctrl+B, a queued message) with no flag at all.
	const flagged = e.run_in_background === true || e.run_in_background === "true";
	const started = e.tool === "Bash" ? backgroundId(result, flagged) : undefined;
	if (e.tool === "Bash" && (flagged || started !== undefined)) {
		const commands = rt.backgrounded.get(agentId) ?? new Set<string>();
		commands.add(started ?? e.tool_use_id);
		rt.backgrounded.set(agentId, commands);
	} else if (e.tool === "TaskStop" || e.tool === "KillShell") {
		const stopped = e.task_id ?? e.shell_id;
		const commands = rt.backgrounded.get(agentId);
		if (typeof stopped === "string" && commands?.delete(stopped) && !commands.size) rt.backgrounded.delete(agentId);
	}
}

async function delegateCall($: EngineInterface, e: Parameters<Hook<"tool.call">>[1], next: Parameters<Hook<"tool.call">>[2]) {
	if (e.agentId === undefined) return next(e);
	let found: Found | undefined;
	try {
		found = await find($, e.agentId);
		if (found?.record) await used($, found.rt, found.record.id);
	} catch (error) {
		runtime()?.debug(error);
	}
	const mcp = !!found && mcpCarriesTeammate(e.tool, e, { servers: found.session.kataServers });
	if (!found || (!mcp && (e.tool !== "Bash" || !("command" in e) || typeof e.command !== "string"))) return next(e);
	const { rt, record, session } = found;
	// An agent the lead does not track (an engine fork, a Workflow Code Review agent) keeps the teammate a record would give it.
	const teammate = record?.teammate ?? teammateFor(e.agentId, session.id);
	if (mcp) {
		if (e.teammate === teammate) return next(e);
		// Only `teammate` is added: `tool`, `tool_use_id` and `agentId` are the engine's, and a rewrite of any is refused.
		const { tool, tool_use_id, agentId, ...input } = { ...e, teammate };
		const exact = `Kata subagents create, comment and notify under their own teammate. Call ${tool} again exactly like this: ${JSON.stringify(input)}`;
		return runChanged(next, { ...e, teammate }, exact, record !== undefined && session.autoMode.has(record.id));
	}
	const indirect = rt.core.shell.variableCommand(e.command);
	if (indirect) return { deny: `Write each kata call out in full, starting with kata: a variable that holds the command ($${indirect}) is not a kata call the plugin or a \`Bash(kata *)\` allow rule can recognise. Run Kata as: ${record?.binding ? "the command your Kata assignment gives" : "kata"} <command>.` };
	let routed: string;
	try {
		routed = await shellRoute(rt, session, e.command, teammate, record?.binding, record?.dir);
	} catch (error) {
		return { deny: error instanceof Error ? error.message : String(error) };
	}
	if (routed === e.command) return next(e);
	const why = "Kata subagents run every kata command under their own teammate, and a close records the session.";
	return runRewritten(rt, e, next, routed, why, record !== undefined && session.autoMode.has(record.id));
};

// Whether a subagent's loop is shown `todo`: not when the lead does not track it (or Kata is not bound, or no record is known).
// A delegate whose assignment is still undecided keeps it, since it learns of its issue from its first `todo` call.
// `find` waits at most SPAWN_MS for the spawns in flight, inside the engine's 10 s for a hook; a record still being made when it
// gives up is undecided too, so the tool stays.
export async function delegateOffered($: EngineInterface, agentId: string): Promise<boolean> {
	const found = await find($, agentId);
	if (!found) return false;
	return found.record ? !isUntracked(found.record) : found.rt.spawning.size > 0;
}

export async function delegateTodo($: EngineInterface, agentId: string, op: string, params: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
	const found = await find($, agentId);
	if (!found) return { text: "Kata is not ready for this session.", isError: true };
	const { rt, session, record } = found;
	if (!record) return { text: "This subagent has no Kata assignment: it is not one the lead tracks, so report your work in your reply.", isError: true };
	try {
		await used($, rt, record.id);
		const out = await rt.core.delegate(record.id).todo.apply(contextOf($, rt, session, record.id), op, params, NO_JOB);
		return todoAnswer(out);
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), isError: true };
	}
}
