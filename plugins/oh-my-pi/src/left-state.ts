// The delegate records of a lead session omp has left (`/new`, a switch) while its subagents still run. omp keeps appending to the live session only, so what those
// delegates do after the switch (tool use, exit, report) would live in memory alone: a quit before the old session is resumed would lose it. They are kept in a file of their
// own, `<data>/left/<session>.json`, written from the main thread (synchronously, so a change made while omp shuts down is not lost), and merged into the session's records when it is resumed (in this process or another).
import { rmSync } from "node:fs";
import path from "node:path";
import { dataRoot, fileStore, NewerStateError } from "../core/file-session";
import { describe, savedForm, type DelegateRecord, type SavedDelegate, type StoredDelegate } from "../core/delegate-record";
import { isCoreEntry, type LeftBehind } from "../core/saved-state";
import { NAMESPACE } from "./settings";
import * as bus from "./worker-bus";
import { shared } from "./shared";

type Entry = { id?: unknown; type?: unknown; customType?: unknown; data?: unknown };
type File = { sessionId: string; base: string | null; records: SavedDelegate[]; done: string[] };

// The folder is read at each use: the data root follows the environment.
const store = () => fileStore(path.join(dataRoot("kata-omp"), "left"));

/** The id of the latest entry of the core's among `branch`, or null when it has none: the point of the session a sidecar was written against. */
export const baseOf = (branch: readonly unknown[] | undefined): string | null => {
	for (let at = (branch?.length ?? 0) - 1; at >= 0; at--) {
		const entry = branch![at] as Entry | undefined;
		if (entry?.type === "custom" && typeof entry.customType === "string" && isCoreEntry(NAMESPACE, entry.customType) && typeof entry.id === "string") return entry.id;
	}
	return null;
};

// An instance of the plugin runs per session (a subagent's too), so the state is the thread's (see shared.ts): a delegate's instance writes
// what the lead's instance noted. The lead's instance says which session is live.
const state = shared("left", () => ({
	bases: new Map<string, string | null>(), lastCore: new Map<string, string | null>(), leaving: new Set<string>(), held: new Set<string>(),
	live: (() => undefined) as () => string | undefined, debug: (() => undefined) as (error: unknown) => void,
}));
// The point of each session a sidecar is good against, once the lead has left it.
const { bases, lastCore, leaving, held } = state;
// The id of the latest core entry written for each session: omp aborts a leaving session's subagents after `session_before_switch`, and what they settle still writes
// core entries into its file until the lead is on the other session, so the point is only known then.
// The sessions the lead is leaving, from `session_before_switch` until `switched` (a switch that left the session live, a resume of the session itself, drops it there); one slot would let a second switch drop the first's.
// The sessions whose file exists (written, or merged at a resume): the next core entry of the session removes it.

const isRecord = (value: unknown): value is SavedDelegate => !!value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";

// A file a newer plugin wrote is not this one's to overwrite or delete (the same rule as the other file hosts'): reading it throws that plugin's version error.
// Any other failure to read it is not an answer: it is thrown to the caller, which logs it.
const newer = (files: ReturnType<typeof store>, session: string): boolean => {
	try { files.loadSync(session, { aside: false }); return false; } catch (error) {
		if (error instanceof NewerStateError) return true;
		throw error;
	}
};
const remove = (session: string) => {
	const files = store();
	try { if (!newer(files, session)) rmSync(files.fileOf(session), { force: true }); } catch (error) { state.debug(error); }
};

function write(session: string) {
	const base = bases.get(session);
	if (base === undefined || state.live() === session) return;
	const records: SavedDelegate[] = [], done: string[] = [];
	for (const [id, record] of bus.records.of(session)) {
		const saved = savedForm(record as DelegateRecord);
		if (saved.length) records.push(...saved); else done.push(id);
	}
	const files = store();
	try {
		if (newer(files, session)) { state.debug(new Error(`left-behind file of ${session} was written by a newer plugin: kept`)); return; }
		files.saveSync(session, { sessionId: session, base, records, done } satisfies File);
		held.add(session);
	} catch (error) { state.debug(error); }
}

export const left = {
	/** The lead's instance of the plugin: `isLive` names the live lead session, `onError` takes a failed write. */
	attach(isLive: () => string | undefined, onError: (error: unknown) => void) { state.live = isLive; state.debug = onError; },
	/** The lead is about to leave `session` (omp's `session_before_switch`, after the plugin's own writes). Its sidecar's point is fixed at `switched`. */
	leave(session: string | undefined, branch: readonly unknown[] | undefined) {
		if (!session) return;
		lastCore.set(session, baseOf(branch));
		leaving.add(session);
	},
	/** The lead starts a turn in `session`: omp emits nothing for a switch that was cancelled (`session_before_switch` returned `cancel`) or rejected after it (cwd or model checks), and it runs no turn while a switch is in flight, so a session still live here was not left. */
	stayed(session: string | undefined) {
		if (!session || state.live() !== session || !leaving.delete(session)) return;
		lastCore.delete(session);
	},
	/** A core entry was appended to `session`; `branch` reads its branch (copied, so only asked for a session being left). */
	wrote(session: string | undefined, branch: () => readonly unknown[] | undefined) {
		if (session && leaving.has(session)) lastCore.set(session, baseOf(branch()));
	},
	/** A record changed (main thread only). It is kept when its lead session is one the lead has left. */
	put(record: StoredDelegate) {
		const session = describe(record).leadSessionId;
		if (session && bases.has(session) && state.live() !== session) write(session);
	},
	/** The lead is now another session: the one it left cannot get another core entry, so its point is fixed, and what changed while the switch was running is written. */
	switched() {
		for (const session of [...leaving]) {
			leaving.delete(session);
			if (state.live() === session) continue;
			if (lastCore.has(session)) bases.set(session, lastCore.get(session)!);
		}
		for (const other of bases.keys()) if (state.live() !== other && bus.records.of(other).size) write(other);
	},
	/** A resumed session's records from its file, when the file was written against the session as it is now; otherwise the file is deleted. */
	recall(session: string, branch: readonly unknown[]): LeftBehind | undefined {
		bases.delete(session);
		lastCore.delete(session);
		try {
			const loaded = store().loadSync<File>(session).value;
			if (!loaded) return undefined;
			if (loaded.sessionId !== session || loaded.base !== baseOf(branch) || !Array.isArray(loaded.records)) { remove(session); return undefined; }
			held.add(session);
			return { records: loaded.records.filter(isRecord), done: Array.isArray(loaded.done) ? loaded.done.filter(id => typeof id === "string") : [] };
		} catch (error) { state.debug(error); return undefined; }
	},
	/** The session wrote a core entry: what its file held is in the session's own state now, and the file goes. */
	saved(session: string | undefined) {
		if (session && held.delete(session)) remove(session);
	},
	/** Removes the files nothing has touched for the retention period. */
	prune(current: string | undefined) {
		void store().pruneSessions(current ?? "").catch(error => state.debug(error));
	},
	/** A process that starts with nothing noted. */
	reset() { bases.clear(); lastCore.clear(); held.clear(); leaving.clear(); state.live = () => undefined; state.debug = () => undefined; },
};
bus.onReset("left", left.reset);
