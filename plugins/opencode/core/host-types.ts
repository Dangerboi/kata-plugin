// Generated from core/host-types.ts; edit there.
// What the core and the hosts that keep their own sessions share: the context of a host event and the entries saved for a session.

// The context of a host event, as the core reads it. omp and pi pass their extension context; a host with none builds this.
export interface HostContext {
	cwd: string;
	// The agent the event belongs to: a todo call from another agent than the one the plan is bound for is refused.
	agent?: { kind?: string; id?: string };
	sessionManager?: {
		getSessionId?(): string | undefined;
		// The current branch of the session, oldest first: the core reads back the ones the host's `appendEntry` added (`type: "custom"`).
		getBranch?(): readonly unknown[];
		// Every entry of the session, on any branch, in the order they were added; the last one is the newest. Read to tell which entries are new.
		getEntries?(): readonly unknown[];
		// omp: `parentSession` names the session this one was forked from.
		getHeader?(): { parentSession?: unknown } | null | undefined;
	};
	ui?: { setWidget?(key: string, content: unknown): void; notify?(message: string, level?: string): void };
}

// An entry a host saves for the core (`appendEntry`) and gives back at the next bind (`getBranch`).
export type SavedEntry = { type: "custom"; customType: string; data: unknown };

// The id of the session a context belongs to, when the host gives one.
export const sessionIdOf = (ctx: HostContext | undefined): string | undefined => ctx?.sessionManager?.getSessionId?.();

// omp records the fork source in the session header's `parentSession`: its id, or its session file `<timestamp>_<id>.jsonl`.
export function forkSourceOf(parentSession: unknown): string | undefined {
	if (typeof parentSession !== "string" || !parentSession) return undefined;
	const name = parentSession.split(/[\\/]/).pop()!;
	return name.endsWith(".jsonl") ? name.slice(name.indexOf("_") + 1, -".jsonl".length) || undefined : parentSession;
}
