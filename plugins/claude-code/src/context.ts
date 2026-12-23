import type { EngineInterface } from "claude-code";
import { messageOf, waitAtMost, type Platform } from "../core/platform";
import type { KataCore } from "../core/core-api";
import { hostContext } from "../core/host-session";
import { savedSnapshot } from "../core/saved-state";
import type { HostSettings } from "../core/settings";
import type { WorkflowRuns } from "../core/workflow-runs";
import { timersOf, type RunContext, type Session } from "./host";
import { planUi, type CardQueue } from "./plan";
import { NAMESPACE } from "./settings";
import type { TodoGone } from "./todo-gone";

export interface Runtime {
	/** The session a hook bound without knowing whether it was a resume (see `attach`). */
	unsaid?: string;
	core: KataCore;
	// The Workflow runs layered on the core's delegates (see core/workflow-runs.ts).
	workflow: WorkflowRuns;
	settings: HostSettings;
	platform: Platform;
	debug: (error: unknown) => void;
	state: { cwd: string };
	// The context of the latest event. Its session changes at /clear, /resume and /branch, which fire no `session.start`.
	latest?: RunContext;
	// The session the core is bound to, set only when the core switches to it (the host's `switched`); the core's own binding lags `latest` until its switch job has run.
	bound?: Session;
	// Sessions /clear, /resume or /branch left while agents of theirs ran, by id: those agents' reports and exits go to them.
	left: Map<string, Session>;
	// The sessions whose writer is still in use, by id: a return to one takes that writer, so no second one writes the same record. One goes once it was left and its writes have landed.
	open: Map<string, Session>;
	// The session a /branch's `session.load` is leaving: the next other id a hook finds binds as its fork. Set only while that
	// load runs.
	branching?: string;
	// Spawn hooks still running: a subagent's first call can arrive before its spawn hook has recorded its agent id.
	spawning: Set<Promise<unknown>>;
	// A subagent's turn end, by agent id, whose exit waits for the engine to finalize the task (see `decideLater`).
	deciding: Map<string, Deferred>;
	// Subagents, with the ids of the background `Bash` commands they started in their current run and did not stop (every background command that doesn't end with the final response): the engine finishes such an agent's turn
	// with no row left in `$.agent.list()`, so this is the only sign that the turn end is a wait. A command the Bash result marks as ending with the final response (`backgroundEndsWithFinalResponse`, a synchronous
	// subagent's) is not kept: nothing is left to wait for, so it does not hold the turn end (see `endsWithFinalResponse`).
	backgrounded: Map<string, Set<string>>;
	// Subagents, with why the API refused their latest turn (`classic.StopFailure`): the text of the failure, read by the turn end that follows it (see `delegateTurn`).
	failures: Map<string, string>;
	busy: boolean;
	todoGone: TodoGone;
	// Whether the plugin adds the contract section to prompts: the `contract` option, unless Kata's own contract hook supplies it for the session (see `standDown`).
	carriesContract: boolean;
	rewrites: Map<string, string>;
	cards: CardQueue;
	planWrites: CardQueue;
}

export const TODO_TOOL_NAME = "todo";

export const todoFailed = (error: unknown) => `Kata todo could not run: ${messageOf(error)}`;

export type Deferred = { cancel(): void; fire(): Promise<void> };

export type Entered = { rt: Runtime; ctx: RunContext };

export function waitFor<T>($: EngineInterface, rt: Runtime, promise: Promise<T>, ms: number): Promise<T | undefined> {
	return waitAtMost(promise, ms, rt.debug, timersOf($));
}

export function contextOf($: EngineInterface, rt: Runtime, session: Session, delegate?: string): RunContext {
	return {
		// A fork names its source only until it has a snapshot of its own: after that a return to it is no new fork.
		...hostContext({ cwd: rt.state.cwd, id: session.id, entries: () => session.writer.entries, header: () => savedSnapshot(session.writer.entries, NAMESPACE, session.id) ? undefined : session.header, delegate }),
		held: session,
		run: (argv, init) => $.process.run(argv, init),
		ui: planUi($, rt.debug, rt.planWrites),
		timers: timersOf($)
	};
}
