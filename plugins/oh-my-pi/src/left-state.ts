// The delegate records of a lead session omp has left (`/new`, a switch) while its subagents still run. omp keeps appending to the live session only, so what those
// delegates do after the switch (tool use, exit, report) would live in memory alone: a quit before the old session is resumed would lose it. They are kept in a file of their
// own, `<data>/left/<session>.json`, written from the main thread, and merged into the session's records when it is resumed (in this process or another).
import { rmSync } from "node:fs";
import path from "node:path";
import { dataRoot, fileStore } from "../core/file-session";
import { describe, savedForm, type DelegateRecord, type SavedDelegate, type StoredDelegate } from "../core/delegate-record";
import { isCoreEntry, type LeftBehind } from "../core/saved-state";
import { NAMESPACE } from "./settings";
import * as bus from "./worker-bus";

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

// omp loads this module once per process and an instance of the plugin runs per session (a subagent's too), so the state is the module's: a delegate's instance writes
// what the lead's instance noted. The lead's instance says which session is live.
const bases = new Map<string, string | null>();
// The ids a session's file holds and the ids it says ended, while it exists: its next snapshot has to hold them before the file is deleted.
const held = new Map<string, { ids: Set<string>; done: Set<string> }>();
const chains = new Map<string, Promise<void>>();
let live: () => string | undefined = () => undefined;
let debug: (error: unknown) => void = () => undefined;

const queue = (session: string, job: () => void | Promise<void>) => {
	const next = (chains.get(session) ?? Promise.resolve()).then(job).catch(error => debug(error));
	chains.set(session, next);
	void next.then(() => { if (chains.get(session) === next) chains.delete(session); });
};

async function write(session: string) {
	// Written as the job runs: a session resumed meanwhile writes nothing, and a later change replaces an earlier one.
	const base = bases.get(session);
	if (base === undefined || live() === session) return;
	const records: SavedDelegate[] = [], done: string[] = [];
	for (const [id, record] of bus.records.of(session)) {
		const saved = savedForm(record as DelegateRecord);
		if (saved.length) records.push(...saved); else done.push(id);
	}
	const files = store();
	held.set(session, { ids: new Set(records.map(r => r.id)), done: new Set(done) });
	await files.write(path.basename(files.fileOf(session)), JSON.stringify({ version: 1, sessionId: session, base, records, done } satisfies File & { version: number }));
}

export const left = {
	/** The lead's instance of the plugin: `isLive` names the live lead session, `onError` takes a failed write. */
	attach(isLive: () => string | undefined, onError: (error: unknown) => void) { live = isLive; debug = onError; },
	/** The lead is leaving `session`: the point its sidecar will be checked against. Called while the session is live, after its own writes. */
	leave(session: string | undefined, branch: readonly unknown[] | undefined) {
		if (session) bases.set(session, baseOf(branch));
	},
	/** A record changed (main thread only). It is kept when its lead session is one the lead has left. */
	put(record: StoredDelegate) {
		const session = describe(record).leadSessionId;
		if (session && bases.has(session) && live() !== session) queue(session, () => write(session));
	},
	/** The lead is now another session: what changed in a session left a moment ago, while the switch was still running, is written too. */
	switched() {
		for (const session of bases.keys()) if (live() !== session && bus.records.of(session).size) queue(session, () => write(session));
	},
	/** A resumed session's records from its file, when the file was written against the session as it is now; otherwise the file is deleted. */
	recall(session: string, branch: readonly unknown[]): LeftBehind | undefined {
		bases.delete(session);
		const files = store();
		let loaded: File | undefined;
		try { loaded = files.loadSync<File>(session).value; } catch (error) { debug(error); return undefined; }
		if (!loaded) return undefined;
		if (loaded.sessionId !== session || loaded.base !== baseOf(branch) || !Array.isArray(loaded.records)) {
			queue(session, () => rmSync(files.fileOf(session), { force: true }));
			return undefined;
		}
		const done = Array.isArray(loaded.done) ? loaded.done.filter(id => typeof id === "string") : [];
		held.set(session, { ids: new Set(loaded.records.map(r => r.id)), done: new Set(done) });
		return { records: loaded.records, done };
	},
	/** The session saved its snapshot: its file goes once the snapshot holds what the file held. */
	saved(session: string | undefined, data: unknown) {
		const pending = session ? held.get(session) : undefined;
		if (!session || !pending) return;
		const list = (data as { delegates?: { id?: unknown }[] } | undefined)?.delegates;
		const ids = new Set(Array.isArray(list) ? list.map(r => r.id) : []);
		if ([...pending.ids].some(id => !ids.has(id)) || [...pending.done].some(id => ids.has(id))) return;
		held.delete(session);
		const files = store();
		queue(session, () => rmSync(files.fileOf(session), { force: true }));
	},
	/** Removes the files nothing has touched for the retention period. */
	prune(current: string | undefined) {
		void store().pruneSessions(current ?? "").catch(error => debug(error));
	},
};
