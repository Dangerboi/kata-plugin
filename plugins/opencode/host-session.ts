// Generated from core/host-session.ts; edit there.
import { holdsWork, savedSnapshot, withEntry, type HostContext, type SavedEntry } from "./kata-core";

// The two things a host that keeps its sessions itself (OpenCode, Claude Code) builds around the core: the entries the core
// saved for a session, and the context the core reads a session through.

export interface EntryLog {
	// The core's latest entry of each type (its snapshot and its parent binding), oldest first.
	readonly entries: SavedEntry[];
	// Replaces the latest entry of `customType` and saves them all. A failed save goes to `debug`; the next save writes the
	// entries again, whole, so what it missed is not lost while the session goes on.
	append(customType: string, data: unknown): void;
	// Saves the entries as they are now; settles when that save has run.
	flush(): Promise<unknown>;
	// Settles once every save started so far has run.
	settled(): Promise<unknown>;
	// Later appends still change `entries` and save nothing: the session ended and its saved state is no longer this log's.
	freeze(): void;
}

// `save` gets a copy of the entries at the time it runs, one save at a time and in order.
export function entryLog(init: { entries?: readonly SavedEntry[]; save(entries: SavedEntry[]): Promise<unknown>; debug(error: unknown): void }): EntryLog {
	let writes: Promise<unknown> = Promise.resolve(), frozen = false;
	const log: EntryLog = {
		entries: structuredClone([...init.entries ?? []]),
		append(customType, data) {
			log.entries.splice(0, log.entries.length, ...withEntry(log.entries, customType, data));
			void log.flush();
		},
		flush() {
			if (!frozen) writes = writes.then(() => init.save(structuredClone(log.entries))).catch(init.debug);
			return writes;
		},
		settled: () => writes,
		freeze() { frozen = true; },
	};
	return log;
}

// The core's view of one session: its folder, id, saved entries and, for a delegate, the agent. `entries` and `header` are read
// at each call, as the session changes under them.
export function hostContext(init: { cwd: string; id: string; entries: () => readonly SavedEntry[]; header?: () => { parentSession: string } | undefined; delegate?: string }): HostContext {
	return {
		cwd: init.cwd,
		...(init.delegate ? { agent: { kind: "sub", id: init.delegate } } : {}),
		sessionManager: { getSessionId: () => init.id, getBranch: init.entries, getHeader: init.header ?? (() => undefined) },
	};
}

// The id of the session a context was built for.
export const sessionIdOf = (ctx: HostContext | undefined): string | undefined => ctx?.sessionManager?.getSessionId?.();

// Whether a host keeps the saved session of one that ended: the core's rule (see `holdsWork`) over the entries it saved.
export const keepsSaved = (entries: readonly SavedEntry[], namespace: string, owing: boolean): boolean => holdsWork(savedSnapshot(entries, namespace), owing);
