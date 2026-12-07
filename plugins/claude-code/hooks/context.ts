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
	// The newest message row whose refusal was already handled, so a refusal still within the last rows is not found twice.
	todoGoneRow?: string;
	rewrites: Map<string, string>;
	cards: CardQueue;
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
		ui: planUi($, rt.debug),
		timers: timersOf($)
	};
}

export const TODO_GONE_BAND = "Kata: todo is unavailable in this session; use the kata CLI";
export const TODO_GONE_HINT = "The todo tool is unavailable in this session (Claude Code refused it). Finish the plan with the kata CLI instead: kata create, kata comment, kata close.";

// Claude Code's refusal of a tool its list still names; the group is the tool's name.
const REFUSED = /No such tool available: ([\w-]+)\. \1 is still listed/;

// Whether the last messages hold Claude Code's refusal of `todo` that was not handled yet and no `todo` call has worked since; `row` is its message's id.
export async function findTodoRefusal($: EngineInterface, seen: string | undefined): Promise<{ row?: string } | undefined> {
	const rows = await $.session.messages({ last: 6 });
	if (!Array.isArray(rows)) return undefined;
	const todoCalls = new Set(rows.flatMap(row => row.toolUses.filter(use => use.tool === TODO_TOOL_NAME).map(use => use.tool_use_id)));
	for (const row of rows.toReversed()) {
		if (row.uuid !== undefined && row.uuid === seen) return undefined;
		// A `todo` call that worked after the refusal: the tool is there, so older refusals are stale.
		if (row.toolUses.some(use => use.tool === TODO_TOOL_NAME && use.text !== undefined && use.isError !== true)) return undefined;
		for (const result of row.toolResults ?? []) {
			if (todoCalls.has(result.tool_use_id) && result.isError !== true) return undefined;
			if (REFUSED.exec(result.text ?? "")?.[1] === TODO_TOOL_NAME) return { row: row.uuid };
		}
	}
	return undefined;
}

// The band is drawn from `rt.todoGone`, which no `$.state` write announces: ask for a redraw.
function redraw($: EngineInterface, rt: Runtime) {
	try {
		$.ui.invalidate("ui.render");
	} catch (error) {
		rt.debug(error);
	}
}

export function markTodoGone($: EngineInterface, rt: Runtime, row: string | undefined) {
	rt.todoGoneRow = row;
	if (rt.todoGone) return;
	rt.todoGone = true;
	rt.todoGoneUntold = true;
	planUi($, rt.debug).notify(TODO_GONE_BAND);
	try {
		$.ui.invalidate("tool.list");
	} catch (error) {
		rt.debug(error);
	}
	redraw($, rt);
}

export function clearTodoGone($: EngineInterface, rt: Runtime) {
	if (!rt.todoGone) return;
	rt.todoGone = false;
	rt.todoGoneUntold = false;
	redraw($, rt);
}
