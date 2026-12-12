import type { EngineInterface } from "claude-code";
import { messageOf, waitAtMost, type Platform } from "../core/platform";
import { todoText, type KataCore } from "../core/kata-core";
import { hostContext } from "../core/host-session";
import { timersOf, type RunContext, type Session } from "./host";
import { planUi, type CardQueue } from "./plan";
import type { Settings } from "./settings";

export interface Runtime {
	core: KataCore;
	settings: Settings;
	platform: Platform;
	debug: (error: unknown) => void;
	state: { cwd: string };
	// The context of the latest event. Its session changes at /clear, /resume and /branch, which fire no `session.start`.
	latest?: RunContext;
	// The session the core is bound to, set only when the core switches to it (the host's `switched`); the core's own binding
	// lags `latest` until its switch job has run. Its writer and its delegates' records are the ones the core works with.
	bound?: Session;
	// The session a /branch's `session.load` is leaving: the next other id a hook finds binds as its fork. Set only while that
	// load runs.
	branching?: string;
	// Spawn hooks still running: a subagent's first call can arrive before its spawn hook has recorded its agent id.
	spawning: Set<Promise<unknown>>;
	// A subagent's turn end, by agent id, whose exit waits for the engine to finalize the task (see `decideLater`).
	deciding: Map<string, Deferred>;
	// Subagents, with the ids of the background `Bash` commands they started in their current run and did not stop: the engine finishes such an agent's turn
	// with no row left in `$.agent.list()`, and wakes it with a new turn when the command ends, so this is the only sign that the turn end is a wait.
	backgrounded: Map<string, Set<string>>;
	// Subagents, with why the API refused their latest turn (`classic.StopFailure`): the text of the failure, read by the turn end that follows it (see `delegateTurn`).
	failures: Map<string, string>;
	busy: boolean;
	// Claude Code refused a `todo` call as "No such tool available": the plan runs through the kata CLI until a `todo` call works again.
	todoGone: boolean;
	// The model has not yet been told of `todoGone`: the next prompt carries the line.
	todoGoneUntold: boolean;
	// The newest message row a turn end scanned for the refusal: the next scan reads what follows it, so a refusal is found once however many rows its turn wrote.
	todoGoneRow?: string;
	// The ids of the newest rows the scans and the attach read: when the cursor row is gone (a compaction), the rows that survive it and carry one of these are not new.
	todoGoneIds: Set<string>;
	// How many times a `todo` call cleared the mark: a turn end that read the rows before such a call must not mark from what it read.
	todoClears: number;
	rewrites: Map<string, string>;
	cards: CardQueue;
	planWrites: CardQueue;
}

// The tool the Kata plan runs through, replacing Claude Code's task tools.
export const TODO_TOOL_NAME = "todo";

// What a `todo` call answers: the core's result as text and whether it failed.
export const todoAnswer = (out: Parameters<typeof todoText>[0] & { isError?: boolean }) => ({ text: todoText(out), isError: out.isError === true });
export const todoFailed = (error: unknown) => `Kata todo could not run: ${messageOf(error)}`;

export type Deferred = { cancel(): void; fire(): Promise<void> };

export type Entered = { rt: Runtime; ctx: RunContext };

export function waitFor<T>($: EngineInterface, rt: Runtime, promise: Promise<T>, ms: number): Promise<T | undefined> {
	return waitAtMost(promise, ms, rt.debug, timersOf($));
}

export function contextOf($: EngineInterface, rt: Runtime, session: Session, delegate?: string): RunContext {
	return {
		...hostContext({ cwd: rt.state.cwd, id: session.id, entries: () => session.writer.entries, header: () => session.header, delegate }),
		held: session,
		run: (argv, init) => $.process.run(argv, init),
		ui: planUi($, rt.debug, rt.planWrites),
		timers: timersOf($)
	};
}

export const TODO_GONE_BAND = "Kata: todo is unavailable in this session; use the kata CLI";
export const TODO_GONE_HINT = "The todo tool is unavailable in this session (Claude Code refused it). Finish the plan with the kata CLI instead: kata create, kata comment, kata close.";

// Claude Code's refusal of a tool its list still names; the group is the tool's name.
const REFUSED = /No such tool available: ([\w-]+)\. \1 is still listed/;

// The uuid of the newest message row, or undefined when there is none or the read fails.
export async function newestRow($: EngineInterface): Promise<string | undefined> {
	const rows = await $.session.messages({ last: 1 });
	return Array.isArray(rows) ? rows.findLast(row => row.uuid !== undefined)?.uuid : undefined;
}

// The uuids of the newest rows, oldest first (what the attach seeds the scans with), or none when the read fails.
export async function recentRows($: EngineInterface): Promise<string[]> {
	const rows = await $.session.messages({ last: 200 });
	return Array.isArray(rows) ? rows.flatMap(row => (row.uuid === undefined ? [] : [row.uuid])) : [];
}

// What a turn end finds of `todo` refusals in the rows written since the last scan (a session's scan starts at its newest row when it attaches;
// without a cursor the newest 200): whether Claude Code's refusal of `todo` is among them with no `todo` call that reached the tool after it, and
// the newest row, where the next scan resumes. Any `todo` result that is not the refusal, an error included, shows the tool is there.
// A cursor row that is gone (a compaction) is read as the newest 200 rows: every clear leaves a `todo` result row after the refusal it clears, so the
// reverse walk meets that row first and an old refusal is not brought back.
// Rows whose uuid is in `known` were read by an earlier scan or the attach: after the cursor row is gone they are not looked at again.
export async function findTodoRefusal($: EngineInterface, seen: string | undefined, known: ReadonlySet<string> = new Set()): Promise<{ newest?: string; refused: boolean; ids: string[] }> {
	let rows = await $.session.messages(seen === undefined ? { last: 200 } : { after: seen });
	if (!Array.isArray(rows) && seen !== undefined) {
		rows = await $.session.messages({ last: 200 });
		if (Array.isArray(rows)) rows = rows.filter(row => row.uuid === undefined || !known.has(row.uuid));
	}
	if (!Array.isArray(rows)) return { newest: seen === undefined ? undefined : await newestRow($).catch(() => undefined), refused: false, ids: [] };
	const ids = rows.flatMap(row => (row.uuid === undefined ? [] : [row.uuid]));
	const newest = rows.findLast(row => row.uuid !== undefined)?.uuid ?? seen;
	const refusal = (text: string | undefined) => REFUSED.exec(text ?? "")?.[1] === TODO_TOOL_NAME;
	const todoCalls = new Set(rows.flatMap(row => row.toolUses.filter(use => use.tool === TODO_TOOL_NAME).map(use => use.tool_use_id)));
	for (const row of rows.toReversed()) {
		for (const result of (row.toolResults ?? []).toReversed()) {
			if (refusal(result.text)) return { newest, refused: true, ids };
			if (todoCalls.has(result.tool_use_id)) return { newest, refused: false, ids };
		}
		for (const use of row.toolUses.toReversed()) {
			if (use.tool !== TODO_TOOL_NAME || use.text === undefined) continue;
			return { newest, refused: refusal(use.text), ids };
		}
	}
	return { newest, refused: false, ids };
}

// The band is drawn from `rt.todoGone`, which no `$.state` write announces: ask for a redraw.
function redraw($: EngineInterface, rt: Runtime) {
	try {
		$.ui.invalidate("ui.render");
	} catch (error) {
		rt.debug(error);
	}
}

export function markTodoGone($: EngineInterface, rt: Runtime) {
	if (rt.todoGone) return;
	rt.todoGone = true;
	rt.todoGoneUntold = true;
	planUi($, rt.debug, rt.planWrites).notify(TODO_GONE_BAND);
	try {
		$.ui.invalidate("tool.list");
	} catch (error) {
		rt.debug(error);
	}
	redraw($, rt);
}

export function clearTodoGone($: EngineInterface, rt: Runtime) {
	rt.todoClears++;
	if (!rt.todoGone) return;
	rt.todoGone = false;
	rt.todoGoneUntold = false;
	redraw($, rt);
}

// A session of another transcript (/clear, /resume, /branch) starts with `todo` provided and its own rows unscanned.
export function resetTodoGone($: EngineInterface, rt: Runtime) {
	rt.todoGoneRow = undefined;
	rt.todoGoneIds = new Set();
	clearTodoGone($, rt);
}
