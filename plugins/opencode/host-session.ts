// Generated from core/host-session.ts; edit there.
import { holdsWork, savedSnapshot, withEntry } from "./kata-core";
import type { HostContext, SavedEntry } from "./host-types";

// The two things a host that keeps its sessions itself (OpenCode, Claude Code) builds around the core: the entries the core
// saved for a session, and the context the core reads a session through.

interface EntryLog {
	// The core's latest entry of each type (its snapshot, its parent binding, one per finished delegate), oldest first.
	readonly entries: SavedEntry[];
	// Replaces the latest entry of `customType` and saves them all. A failed save goes to `debug`; the next save writes the
	// entries again, whole, so what it missed is not lost while the session goes on. Appends made before a queued save starts
	// (the several entries of one core save) share it.
	append(customType: string, data: unknown): void;
	flush(): Promise<unknown>;
	settled(): Promise<unknown>;
	// Later appends still change `entries` and save nothing: the session ended and its saved state is no longer this log's.
	freeze(): void;
}

// `save` gets a copy of the entries at the time it runs, one save at a time and in order. Appends made before a queued save starts
// (the several entries of one core save) share it.
export function entryLog(init: { entries?: readonly SavedEntry[]; save(entries: SavedEntry[]): Promise<unknown>; debug(error: unknown): void }): EntryLog {
	let writes: Promise<unknown> = Promise.resolve(), queued: Promise<unknown> | undefined, frozen = false;
	const log: EntryLog = {
		entries: structuredClone([...init.entries ?? []]),
		append(customType, data) {
			log.entries.splice(0, log.entries.length, ...withEntry(log.entries, customType, data));
			void log.flush();
		},
		flush() {
			if (queued) return queued;
			const run = () => { queued = undefined; return frozen ? undefined : init.save(structuredClone(log.entries)); };
			queued = writes = writes.then(run, run).catch(init.debug);
			return queued;
		},
		settled: () => writes,
		freeze() { frozen = true; },
	};
	return log;
}

// The core's view of one session: its folder, id, saved entries and, for a delegate, the agent. `entries` and `header` are read
// at each call, as the session changes under them.
// `ui` is the host's own notify (and widget) channel, for a host whose core warnings reach the user.
export function hostContext(init: { cwd: string; id: string; entries: () => readonly SavedEntry[]; header?: () => { parentSession: string } | undefined; delegate?: string; ui?: HostContext["ui"] }): HostContext {
	return {
		cwd: init.cwd,
		...(init.ui ? { ui: init.ui } : {}),
		...(init.delegate ? { agent: { kind: "sub", id: init.delegate } } : {}),
		sessionManager: { getSessionId: () => init.id, getBranch: init.entries, getHeader: init.header ?? (() => undefined) },
	};
}

// Whether a host keeps the saved session of one that ended: the core's rule (see `holdsWork`) over the entries it saved.
export const keepsSaved = (entries: readonly SavedEntry[], namespace: string, owing: boolean): boolean => holdsWork(savedSnapshot(entries, namespace), owing);
