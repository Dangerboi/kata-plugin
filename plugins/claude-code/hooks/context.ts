import type { EngineInterface } from "claude-code";
import type { KataShell } from "../core/shell";
import { waitAtMost, type Platform } from "../core/platform";
import type { KataCore } from "../core/kata-core";
import { timersOf, type RunContext, type Session } from "./host";
import { planUi, type CardQueue } from "./plan";
import type { Settings } from "./settings";

export interface Runtime {
	core: KataCore;
	settings: Settings;
	platform: Platform;
	debug: (error: unknown) => void;
	shell: KataShell;
	state: { cwd: string };
	// The context of the latest event. Its session changes at /clear, /resume and /branch, which fire no `session.start`.
	latest?: RunContext;
	// The session the core is bound to, set only when the core switches to it (the host's `switched`); the core's own binding
	// lags `latest` until its switch job has run. Its writer and its delegates' records are the ones the core works with.
	bound?: Session;
	// Spawn hooks still running: a subagent's first call can arrive before its spawn hook has recorded its agent id.
	spawning: Set<Promise<unknown>>;
	// Whether the lead's loop is working (turn.ts sets and clears it): a live inbox request joins the turn then.
	busy: boolean;
	// The command each rewritten Bash call started from, by the rewritten text (shell.ts).
	rewrites: Map<string, string>;
	// Serializes the todo cards' writes (plan.ts).
	cards: CardQueue;
}

export type Entered = { rt: Runtime; ctx: RunContext };

// Waits for `promise` at most `ms`: undefined when the time runs out or the promise rejects (the error goes to the debug sink).
export function waitFor<T>($: EngineInterface, rt: Runtime, promise: Promise<T>, ms: number): Promise<T | undefined> {
	return waitAtMost(promise, ms, rt.debug, timersOf($));
}

// The context for a call made on behalf of `session`: an event's own, or the delegate `delegate`'s.
export function contextOf($: EngineInterface, rt: Runtime, session: Session, delegate?: string): RunContext {
	return {
		cwd: rt.state.cwd,
		held: session,
		...(delegate ? { agent: { kind: "sub", id: delegate } } : {}),
		sessionManager: { getSessionId: () => session.id, getBranch: () => session.writer.entries, getHeader: () => session.header },
		run: (argv, init) => $.process.run(argv, init),
		ui: planUi($, rt.debug),
		timers: timersOf($)
	};
}
