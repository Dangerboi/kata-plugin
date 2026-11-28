import type { EngineInterface } from "claude-code";
import type { KataShell } from "../core/shell";
import { waitAtMost, type Platform } from "../core/platform";
import type { KataCore } from "../core/kata-core";
import { hostContext } from "../core/host-session";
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
	busy: boolean;
	rewrites: Map<string, string>;
	cards: CardQueue;
}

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
