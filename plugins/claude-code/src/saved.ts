import type { EngineInterface } from "claude-code";
import { entryLog } from "../core/host-session";
import { holdsWork, resumesWork, savedSnapshot } from "../core/saved-state";
import type { SavedEntry } from "../core/host-types";
import { NAMESPACE } from "./settings";

// Whether a host keeps the saved session of one that ended: the core's rules (see `holdsWork` and `resumesWork`) over the entries it saved.
const keepsSaved = (entries: readonly SavedEntry[], namespace: string, owing: boolean): boolean => {
	const snapshot = savedSnapshot(entries, namespace);
	return holdsWork(snapshot, owing) || resumesWork(snapshot);
};

// `$.store` is one JSON file for every Claude session on the machine, 4 MiB in all, and reading then writing a key is not
// atomic. So each session keeps everything it saves under one key of its own, `session/<id>`, which only that session
// writes, and ended sessions are pruned at the next start.

type SavedSession = {
	entries: SavedEntry[];
	updatedAt: number;
	// Set when the process ended the session: nothing more runs in it unless it is resumed.
	endedAt?: number;
};

const PREFIX = "session/";
const keyOf = (id: string) => `${PREFIX}${id}`;
const ENDED_KEEP_MS = 7 * 86_400_000;
const STALE_MS = 30 * 86_400_000;
// Pruning also keeps the saved sessions under this many bytes of JSON (UTF-8), well inside the store's 4 MiB.
const STORE_BUDGET = 2 * 1024 * 1024;
const encoder = new TextEncoder();

export async function loadSession($: EngineInterface, id: string): Promise<SavedSession | undefined> {
	const value = (await $.store.get(keyOf(id))) as Partial<SavedSession> | undefined;
	return value && Array.isArray(value.entries) ? (value as SavedSession) : undefined;
}

// `debug` gets the errors of a write: a record that was not saved must not fail the call that changed it.
export function sessionWriter($: EngineInterface, id: string, now: () => Promise<number>, debug: (error: unknown) => void, saved: SavedSession | undefined, seed?: readonly SavedEntry[]) {
	// Set by `end`: a write that lands later (a job of the session still queued) leaves the record ended.
	let endedAt: number | undefined, deleted = false, reopened = 0;
	const log = entryLog({
		entries: saved?.entries ?? seed,
		// The delete goes through the log's queue like every save, so a later save lands after it.
		save: async entries => deleted && !keepsSaved(entries, NAMESPACE, false) ? $.store.delete(keyOf(id)) : $.store.set(keyOf(id), { entries, updatedAt: await now(), ...(endedAt === undefined ? {} : { endedAt }) } satisfies SavedSession),
		debug,
	});
	return {
		...log,
		// The session is live again after `end`.
		reopen() {
			reopened++;
			if (endedAt === undefined && !deleted) return;
			endedAt = undefined;
			deleted = false;
			void log.flush();
		},
		async end(owed: boolean) {
			const seen = reopened, at = await now();
			if (reopened !== seen) return;
			endedAt = at;
			// Once deleted, a save of entries that hold nothing must not bring the record back; one that does (a close pended after the end) is still saved.
			deleted = !keepsSaved(log.entries, NAMESPACE, owed);
			await log.flush();
		},
	};
}

// Drops what no later start can use: records past their keep time, then, oldest first while over budget, ended sessions that owe nothing, then ended ones that owe work:
// a store over its limit fails the current session's saves, which costs more than an old session's debts.
export async function pruneSessions($: EngineInterface, now: number, inUse: (id: string) => boolean = () => false): Promise<number> {
	const rows: { key: string; at: number; ended: boolean; owing: boolean; size: number }[] = [];
	for (const key of (await $.store.keys()).filter(key => key.startsWith(PREFIX) && !inUse(key.slice(PREFIX.length)))) {
		const record = (await $.store.get(key)) as Partial<SavedSession> | undefined;
		if (!record || !Array.isArray(record.entries)) {
			rows.push({ key, at: 0, ended: true, owing: false, size: 0 });
			continue;
		}
		const owing = holdsWork(savedSnapshot((record as SavedSession).entries, NAMESPACE));
		const at = record.endedAt ?? record.updatedAt ?? 0;
		const expired = record.endedAt !== undefined ? now - at > (owing ? STALE_MS : ENDED_KEEP_MS) : now - at > STALE_MS;
		rows.push({ key, at: expired ? 0 : at, ended: record.endedAt !== undefined, owing, size: encoder.encode(JSON.stringify(record)).length });
	}
	const dropped = new Set(rows.filter(row => row.at === 0).map(row => row.key));
	let total = rows.filter(row => !dropped.has(row.key)).reduce((sum, row) => sum + row.size, 0);
	const evictable = rows.filter(row => row.ended && !dropped.has(row.key)).sort((a, b) => Number(a.owing) - Number(b.owing) || a.at - b.at);
	for (const row of evictable) {
		if (total <= STORE_BUDGET) break;
		dropped.add(row.key);
		total -= row.size;
	}
	// Asked again: a session can come back while the records are read.
	for (const key of dropped) if (!inUse(key.slice(PREFIX.length))) await $.store.delete(key);
	return dropped.size;
}
