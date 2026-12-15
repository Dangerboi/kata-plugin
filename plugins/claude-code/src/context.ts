import type { EngineInterface } from "claude-code";
import { messageOf, waitAtMost, type Platform } from "../core/platform";
import type { KataCore } from "../core/core-api";
import { hostContext } from "../core/host-session";
import type { HostSettings } from "../core/settings";
import type { WorkflowRuns } from "../core/workflow-runs";
import { timersOf, type RunContext, type Session } from "./host";
import { planUi, type CardQueue } from "./plan";
import type { TodoGone } from "./todo-gone";

export interface Runtime {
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
	// The session a /branch's `session.load` is leaving: the next other id a hook finds binds as its fork. Set only while that
	// load runs.
	branching?: string;
	// Spawn hooks still running: a subagent's first call can arrive before its spawn hook has recorded its agent id.
	spawning: Set<Promise<unknown>>;
	// A subagent's turn end, by agent id, whose exit waits for the engine to finalize the task (see `decideLater`).
	deciding: Map<string, Deferred>;
	// Subagents, with the ids of the background `Bash` commands they started in their current run and did not stop (each with whether only a message from the lead wakes the agent when it ends): the engine finishes such an agent's turn
	// with no row left in `$.agent.list()`, and wakes it when the command ends only where the Bash result sets `backgroundWakesOwner` (with `backgroundEndsWithFinalResponse` the command ends with the agent's turn; otherwise only a message from the lead gives it another turn), so this is the only sign that the turn end is a wait.
	backgrounded: Map<string, Map<string, boolean>>;
	// Subagents that ended their turn on a background command, by agent id: `owed` until the lead's Stop carried the hint to message the agent, `given` after (see `waitingHint`).
	// Cleared when the agent's next turn begins, so a later wait is told again and a repeated turn end of one wait is not.
	messageHint: Map<string, "owed" | "given">;
	// What `SendMessage` takes to reach a subagent the lead spawned itself, by agent id: the name given in the spawn call, else the agent id. Nested and Workflow agents have none.
	addressOf: Map<string, string>;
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
		...hostContext({ cwd: rt.state.cwd, id: session.id, entries: () => session.writer.entries, header: () => session.header, delegate }),
		held: session,
		run: (argv, init) => $.process.run(argv, init),
		ui: planUi($, rt.debug, rt.planWrites),
		timers: timersOf($)
	};
}
