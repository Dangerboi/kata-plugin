// Generated from core/file-session.ts; edit there.
// The saved state of a host that keeps a session in a file of its own: Codex and Antigravity run each hook as a process, and the Hermes
// sidecar serves every session of a profile. Node only. A host keeps only its own fields in the file and its events.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createKataCore } from "./kata-core";
import type { KataCore } from "./core-api";
import { recordStore, type PendingSpawn } from "./delegates";
import type { StoredDelegate } from "./delegate-record";
import { entryLog, hostContext, type EntryLog } from "./host-session";
import type { HostContext, SavedEntry } from "./host-types";
import { execKata, nodePlatform, processAlive } from "./node-host";
import { LIMITS, SESSION_KEEP_DAYS } from "./limits";
import { debugTo, type Platform } from "./platform";
import type { HostSettings } from "./settings";
import type { SavedLedger } from "./session-ledger";
import type { InterruptedUpdate } from "./native-mirror";
import type { VersionCache } from "./kata-cli";

// Installed plugin hooks receive PLUGIN_DATA; otherwise the user's state folder holds `folder`.
export const dataRoot = (folder: string, env: Record<string, string | undefined> = process.env): string =>
	env.PLUGIN_DATA || path.join(env.XDG_STATE_HOME || path.join(env.HOME || ".", ".local", "state"), folder);
export const safeId = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown";

const CONTENDED = new Set(["ENOTEMPTY", "EEXIST", ...(process.platform === "win32" ? ["EPERM", "EACCES"] : [])]);
const unique = () => `${process.pid}-${Math.random().toString(36).slice(2)}`;
const sleep = (ms: number) => { const { promise, resolve } = Promise.withResolvers<void>(); setTimeout(resolve, Math.max(1, ms)); return promise; };

export class LockTimeout extends Error {
	constructor(readonly id: string) { super(`Timed out acquiring the state lock for ${safeId(id)}`); this.name = "LockTimeout"; }
}

// What a lock's owner file says, when the lock is gone: its owner is dead, or it is older than any hook runs. Undefined when it is still held.
async function judge(lock: string): Promise<string | undefined> {
	const info = await stat(lock).catch(() => undefined);
	if (!info) return undefined;
	const owner = await readFile(path.join(lock, "owner"), "utf8").catch(() => "");
	const [pidText, startedText] = owner.split(":");
	const started = Number(startedText), age = Date.now() - (Number.isFinite(started) && started > 0 ? started : info.mtimeMs);
	// A lock made by this code always holds its owner; one without vanished while it was read or was torn: only its age says.
	if (!owner) return age > LIMITS.fileLockMaxAgeMs ? owner : undefined;
	return !processAlive(Number(pidText)) || age > LIMITS.fileLockMaxAgeMs ? owner : undefined;
}

// Removes a lock judged gone by renaming it away first, so a second reaper finds nothing to delete. A lock another holder took meanwhile is put back, and one whose place
// was retaken is left alone; two holders may then overlap once.
async function evict(lock: string, judged: string): Promise<void> {
	const away = `${lock}.reaped-${unique()}`;
	try { await rename(lock, away); } catch { return; }
	const moved = await readFile(path.join(away, "owner"), "utf8").catch(() => "");
	if (moved === judged) { await rm(away, { recursive: true, force: true }); return; }
	await rename(away, lock).catch(() => undefined);
}

async function reap(lock: string): Promise<void> {
	const gone = await judge(lock);
	if (gone !== undefined) await evict(lock, gone);
}

// A waiter that found the lock held announces itself with a marker beside it holding the time of its last poll; a polite acquire steps aside while one is that fresh.
const WAITER_FRESH_MS = 250;
const markerPrefix = (lock: string) => `${path.basename(lock)}.waiter-`;

// Whether a waiter polled within `WAITER_FRESH_MS`. The time is read from the marker's content, not its mtime (a file system may round that to seconds). A marker is only ever replaced whole
// (see `announce`), so a read never sees it empty or half-written. A marker of a dead process, or one of a live process older than any hook runs, is deleted; one that cannot be read is skipped (neither fresh nor deleted). A stamp in the future (the clock stepped back) is not fresh.
// Writes the marker whole: a temporary file the marker scan does not match, renamed over the marker, so the marker path never holds a partial stamp.
async function announce(lock: string, marker: string): Promise<void> {
	const temporary = path.join(path.dirname(lock), `.${path.basename(lock)}.w-${unique()}.tmp`);
	try {
		await writeFile(temporary, String(Date.now()));
		await rename(temporary, marker);
	} catch { await rm(temporary, { force: true }).catch(() => undefined); }
}

async function waiterFresh(lock: string): Promise<boolean> {
	const names = (await readdir(path.dirname(lock)).catch(() => [] as string[])).filter(name => name.startsWith(markerPrefix(lock)));
	let fresh = false;
	for (const name of names) {
		const file = path.join(path.dirname(lock), name);
		const pid = Number(name.slice(markerPrefix(lock).length).split("-")[0]);
		const text = await readFile(file, "utf8").catch(() => undefined);
		if (text === undefined) continue;
		const age = Date.now() - Number(text);
		if (!processAlive(pid) || age > LIMITS.fileLockMaxAgeMs) { await rm(file, { force: true }).catch(() => undefined); continue; }
		if (age >= 0 && age <= WAITER_FRESH_MS) fresh = true;
	}
	return fresh;
}

// The lock is a folder that holds its owner from the moment it exists: it is made aside, with the owner inside, and renamed into place, which
// fails while another holder's folder is there. Any other failure (a full disk, a folder this user cannot write) is the real error, at once.
// A waiter that was refused once writes a marker beside the lock each poll and removes it when it stops waiting. A polite acquire (a background holder) clears a dead owner's lock and takes the lock
// only while no waiter's marker is fresh, so it never takes it from a waiter that is polling.
async function takeLock(lock: string, id: string, waitMs: number, polite: boolean): Promise<string> {
	await mkdir(path.dirname(lock), { recursive: true });
	const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
	const deadline = Date.now() + waitMs;
	const marker = polite ? undefined : `${lock}.waiter-${unique()}`;
	let announced = false;
	try {
		for (;;) {
			if (polite) {
				await reap(lock);
				if (await waiterFresh(lock)) {
					if (Date.now() >= deadline) throw new LockTimeout(id);
					await sleep(Math.min(25, deadline - Date.now()));
					continue;
				}
			}
			const staging = `${lock}.${unique()}.new`;
			await mkdir(staging);
			try {
				await writeFile(path.join(staging, "owner"), token);
				await rename(staging, lock);
				return token;
			} catch (error) {
				await rm(staging, { recursive: true, force: true }).catch(() => undefined);
				if (!CONTENDED.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
			}
			if (marker) { announced = true; await announce(lock, marker); }
			if (!polite) await reap(lock);
			if (Date.now() >= deadline) throw new LockTimeout(id);
			await sleep(Math.min(25, deadline - Date.now()));
		}
	} finally {
		if (announced) await rm(marker!, { force: true }).catch(() => undefined);
	}
}

// One holder of a session's lock. Writes go through one queue, so an older snapshot never lands after a newer one, and land only while this holder's token is
// still the lock's owner: a write that finds another holder's lock is dropped, since that holder read the state as it was.
export interface Lock {
	readonly token: string;
	// Writes `snapshot()` (taken when the write runs) to the session's file. False: dropped, the lock being given up.
	save(snapshot: () => unknown): Promise<boolean>;
	// Gives the lock up after the writes waiting in the queue.
	release(): Promise<void>;
	// A deadline: nothing is written from now on, and the lock is given up at once.
	abandon(): Promise<void>;
	// A deadline whose save is still running: nothing is written from now on, and the lock is left to the next holder to reap (this process's id is gone by then).
	freeze(): void;
}

export interface AcquireOptions { polite?: boolean }

export interface FileStore {
	readonly dir: string;
	fileOf(id: string): string;
	lockOf(id: string): string;
	// `polite`: for a background holder; the lock is taken only while no other waiter has polled for it in the last 250 ms.
	acquire(id: string, waitMs: number, options?: AcquireOptions): Promise<Lock>;
	// Runs `run` holding the lock, and gives it up after. A lock that cannot be removed must not fail an answer the work already gave: the next holder reaps it.
	locked<T>(id: string, waitMs: number, run: (lock: Lock) => Promise<T>, options?: AcquireOptions): Promise<T>;
	// The saved state: undefined when there is none. A file that cannot be read is an error, never a new session (the next save would overwrite it); one that is not a
	// JSON object is moved aside (`moved` names it) and the session starts again, unless `aside` is false: a read that must change nothing finds none.
	load<T extends object>(id: string, options?: { aside?: boolean }): Promise<{ value?: T; moved?: string }>;
	// Replaces a small file of the folder whole (never a half-written one).
	write(name: string, text: string): Promise<void>;
	read(name: string): Promise<string | undefined>;
	// The same, for a host that serves one process and reads and writes in the middle of a synchronous step.
	readSync(name: string): string | undefined;
	writeSync(name: string, text: string): void;
	loadSync<T extends object>(id: string, options?: { aside?: boolean }): { value?: T; moved?: string };
	saveSync(id: string, value: unknown): void;
	// Ids of the sessions with a file.
	sessions(): Promise<string[]>;
	// Removes what `expired` says has gone: each entry of the folder (a session file, its lock folder, a file put aside) whose age it is asked about, except `keep`.
	// Just before a removal `held` and the age are checked again, with no wait between, so a session loaded or written meanwhile keeps its file. Returns the names removed.
	prune(rule: { now?: number; keep?: (name: string) => boolean; held?: (name: string) => boolean; expired: (name: string, ageMs: number) => boolean | Promise<boolean>; minAgeMs?: number }): Promise<string[]>;
	// The retention every file host shares: what `SESSION_KEEP_DAYS` has outdated goes, except the session `current` and what hangs off its file (its lock, a copy put aside).
	pruneSessions(current: string, now?: number): Promise<string[]>;
}

// How long a proved Kata release stands for its executable.
const VERSION_KEPT_MS = 10 * 60_000;
// The file an executable names, as the spawn will find it; none for a relative path, which each call resolves in its own folder.
async function executableFile(executable: string, env: Record<string, string | undefined>): Promise<{ path: string; size: number; mtime: number } | undefined> {
	const bare = !/[\\/]/.test(executable);
	if (!bare && !path.isAbsolute(executable)) return undefined;
	const extensions = process.platform === "win32" ? ["", ...(env.PATHEXT || ".EXE;.CMD;.BAT").split(";")] : [""];
	const folders = bare ? (env.PATH ?? "").split(path.delimiter).filter(Boolean) : [""];
	for (const folder of folders) for (const extension of extensions) {
		const file = (bare ? path.join(folder, executable) : executable) + extension;
		const info = await stat(file).catch(() => undefined);
		if (info?.isFile()) return { path: file, size: info.size, mtime: info.mtimeMs };
	}
}
/** The Kata release kept across hook processes, for the executable as it stands: another path, size or modification time asks again. */
export function versionCache(store: FileStore, env: Record<string, string | undefined> = process.env, now: () => number = Date.now): VersionCache {
	const name = "kata-version.json";
	return {
		async read(executable) {
			try {
				const [file, kept] = [await executableFile(executable, env), JSON.parse(await store.read(name) ?? "null")];
				const age = now() - kept?.at;
				return file && typeof kept?.version === "string" && age >= 0 && age < VERSION_KEPT_MS && kept.path === file.path && kept.size === file.size && kept.mtime === file.mtime ? kept.version : undefined;
			} catch { return undefined; }
		},
		async write(executable, version) {
			const file = await executableFile(executable, env);
			if (file) await store.write(name, JSON.stringify({ ...file, version, at: now() })).catch(() => undefined);
		},
	};
}

/** Whether a shell command may run Kata: it spells `kata` or the configured executable's name anywhere. Deliberately too wide: a false match only costs the full hook. */
export const namesKata = (command: string, executable: string): boolean => /kata/i.test(command) || command.includes(path.basename(executable));

// A file a newer plugin wrote is not this one's to overwrite: reading it fails, and the host's event goes unanswered rather than start the session again over it.
const STATE_VERSION = 1;
/** Thrown when a saved file carries a version this plugin does not know. */
export class NewerStateError extends Error {
	constructor() { super("The saved state was written by a newer plugin."); this.name = "NewerStateError"; }
}
const parseState = <T extends object>(text: string): T | undefined => {
	let value: unknown;
	try { value = JSON.parse(text); } catch { return undefined; }
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	if (typeof (value as { version?: unknown }).version === "number" && (value as { version: number }).version > STATE_VERSION) throw new NewerStateError();
	return value as T;
};
const encoded = (value: unknown) => JSON.stringify({ ...(value as object), version: STATE_VERSION });
const asideName = (file: string) => `${file}.corrupt-${Date.now()}`;
function writeSync(target: string, text: string): void {
	mkdirSync(path.dirname(target), { recursive: true });
	const temporary = `${target}.${unique()}.tmp`;
	writeFileSync(temporary, text);
	try { renameSync(temporary, target); } catch (error) { rmSync(temporary, { force: true }); throw error; }
}

export function fileStore(dir: string): FileStore {
	const fileOf = (id: string) => path.join(dir, `${safeId(id)}.json`), lockOf = (id: string) => `${fileOf(id)}.lock`;
	const atomic = async (target: string, text: string) => {
		await mkdir(path.dirname(target), { recursive: true });
		const temporary = `${target}.${unique()}.tmp`;
		await writeFile(temporary, text);
		await rename(temporary, target).catch(async error => { await rm(temporary, { force: true }).catch(() => undefined); throw error; });
	};
	async function acquire(id: string, waitMs: number, options: AcquireOptions = {}): Promise<Lock> {
		const lock = lockOf(id), token = await takeLock(lock, id, waitMs, !!options.polite);
		let released = false, writes: Promise<unknown> = Promise.resolve();
		const queued = <T>(job: () => Promise<T>): Promise<T> => { const run = writes.then(job, job); writes = run.catch(() => undefined); return run; };
		const give = async () => {
			const owner = await readFile(path.join(lock, "owner"), "utf8").catch(() => "");
			if (owner !== token) return;
			const away = `${lock}.released-${unique()}`;
			await rename(lock, away).then(() => rm(away, { recursive: true, force: true })).catch(() => undefined);
		};
		return {
			token,
			save: snapshot => queued(async () => {
				if (released) return false;
				const target = fileOf(id), temporary = `${target}.${unique()}.tmp`;
				await mkdir(dir, { recursive: true });
				await writeFile(temporary, encoded(snapshot()));
				const owner = await readFile(path.join(lock, "owner"), "utf8").catch(() => "");
				if (released || owner !== token) { await rm(temporary, { force: true }).catch(() => undefined); return false; }
				// Windows can refuse a rename onto a file a reader has open: it is tried once more.
				await rename(temporary, target).catch(() => rename(temporary, target));
				return true;
			}),
			release: () => queued(async () => { released = true; await give(); }).catch(() => undefined),
			abandon() { released = true; return give(); },
			freeze() { released = true; },
		};
	}
	return {
		dir, fileOf, lockOf, acquire,
		async locked(id, waitMs, run, options) {
			const lock = await acquire(id, waitMs, options);
			try { return await run(lock); } finally { await lock.release(); }
		},
		async load<T extends object>(id: string, options: { aside?: boolean } = {}) {
			const file = fileOf(id);
			let text: string;
			try { text = await readFile(file, "utf8"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
			const value = parseState<T>(text);
			if (value) return { value };
			if (options.aside === false) return {};
			const moved = asideName(file);
			// A state that cannot be moved aside is not started over: the next save would overwrite it.
			await rename(file, moved);
			return { moved };
		},
		loadSync<T extends object>(id: string, options: { aside?: boolean } = {}) {
			const file = fileOf(id);
			let text: string;
			try { text = readFileSync(file, "utf8"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
			const value = parseState<T>(text);
			if (value) return { value };
			if (options.aside === false) return {};
			const moved = asideName(file);
			renameSync(file, moved);
			return { moved };
		},
		saveSync: (id, value) => writeSync(fileOf(id), encoded(value)),
		writeSync: (name, text) => writeSync(path.join(dir, name), text),
		write: (name, text) => atomic(path.join(dir, name), text),
		read: name => readFile(path.join(dir, name), "utf8").catch(() => undefined),
		readSync(name) { try { return readFileSync(path.join(dir, name), "utf8"); } catch { return undefined; } },
		sessions: async () => (await readdir(dir).catch(() => [] as string[])).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)),
		pruneSessions(current, now = Date.now()) {
			const own = path.basename(fileOf(current));
			const keepMs = SESSION_KEEP_DAYS * 86_400_000;
			// `minAgeMs`: a session resumed and saved after its age was read keeps its file.
			return this.prune({ now, keep: name => name === own || name.startsWith(`${own}.`), expired: (_name, age) => age > keepMs, minAgeMs: keepMs });
		},
		async prune({ now = Date.now(), keep, held, expired, minAgeMs = 0 }) {
			const removed: string[] = [];
			for (const name of await readdir(dir).catch(() => [] as string[])) {
				if (keep?.(name)) continue;
				const target = path.join(dir, name);
				try {
					const info = await stat(target);
					if (!await expired(name, now - info.mtimeMs)) continue;
					if (keep?.(name) || held?.(name) || Date.now() - statSync(target).mtimeMs < minAgeMs) continue;
					rmSync(target, { recursive: true, force: true });
					removed.push(name);
				} catch { /* removed by another process first */ }
			}
			return removed;
		},
	};
}

// The notices owed to the lead's next answer, newest last, at most `MAX_OWED`. A warning is kept once, so one the core raises at every event is not told again;
// a `repeat` notice (a reminder) is news each time, so only one still waiting counts as the same.
const MAX_OWED = 10;
export type Owed = { message: string; level?: string; at: number; delivered?: boolean };
interface OwedQueue {
	owe(message: string, level?: string, repeat?: boolean): void;
	// The undelivered messages, and the mark that they went with the answer; `lines` marks each on its own, for an answer that may leave some out.
	due(): { messages: string[]; mark: () => void; lines: { text: string; mark: () => void }[] };
	saved(): Owed[] | undefined;
}
export function createOwed(saved: readonly Owed[] | undefined, now: () => number = Date.now): OwedQueue {
	const list: Owed[] = Array.isArray(saved) ? saved.filter(item => typeof item?.message === "string").map(item => ({ ...item })) : [];
	return {
		owe(message, level, repeat = false) {
			if (list.some(item => item.message === message && (!repeat || !item.delivered))) return;
			list.push({ message, ...(level ? { level } : {}), at: now() });
			if (list.length > MAX_OWED) list.splice(0, list.length - MAX_OWED);
		},
		due() {
			const fresh = list.filter(item => !item.delivered);
			return { messages: fresh.map(item => item.message), mark: () => { for (const item of fresh) item.delivered = true; }, lines: fresh.map(item => ({ text: item.message, mark: () => { item.delivered = true; } })) };
		},
		saved: () => list.length ? structuredClone(list) : undefined,
	};
}

// How long a spawn's saved reservation waits for its child's start before it counts as a spawn the host rejected, on hosts that run each hook in its own process.
// A call still waiting after a minute would hold its item for a spawn that never ran. Codex starts a child right after its spawn's result, before the lead's turn ends, so a younger one there belongs to a child whose SubagentStart is waiting for the state lock. Antigravity reports a spawn that ran or failed at its PostToolUse, so there the minute only bounds one that never reports.
export const CALL_KEEP_MS = 60_000;

// What every file-backed host saves for a session; the host adds fields of its own.
export type FileState = { entries: SavedEntry[]; delegates: StoredDelegate[]; ledger?: SavedLedger; owed?: Owed[]; pending?: PendingSpawn[]; interrupted?: InterruptedUpdate; forkOf?: string };

type CoreArgs = Parameters<typeof createKataCore>;
type FileCoreInit = {
	state: FileState;
	// Writes the log's entries (the core's snapshot among them) when the core appends one.
	save(entries: SavedEntry[]): Promise<unknown>;
	settings: HostSettings;
	platform?: Platform;
	host?: Partial<CoreArgs[0]>;
	options: Omit<CoreArgs[1], "settings">;
	// How long a lead's spawn keeps its reservation for the delegate that begins as it: a call a process leaves is no older than this at the next one, and a spawn the host rejected holds nothing after it.
	pendingKeepMs?: number;
};

export interface FileCore {
	root: KataCore;
	log: EntryLog;
	records: Map<string, StoredDelegate>;
	owed: OwedQueue;
	debug(error: unknown): void;
	contextOf(at: { cwd: string; id: string; delegate?: string }): HostContext;
	// What the file holds of this session now: the entries the log has, the records, the ledger, the owed notices and the spawns still waiting for their delegates.
	// `entries`: written instead of the log's, for a deadline that restores the entries as they were.
	capture(entries?: SavedEntry[]): FileState;
}

// The core over a file-backed session's saved entries and delegate records (copies: a halted core still finishing its end must not write into the records of the
// core that resumes the session), and the context it reads a session through. Only the lead's context carries the owed queue's `owe` as its `ui`.
export function fileCore(init: FileCoreInit): FileCore {
	const { state, settings } = init;
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	const records = new Map(structuredClone(state.delegates).map(record => [record.id, record]));
	const log = entryLog({ entries: state.entries, save: init.save, debug });
	const owed = createOwed(state.owed);
	const root: KataCore = createKataCore({
		platform: init.platform ?? nodePlatform,
		exec: execKata,
		appendEntry: (type, data) => log.append(type, data),
		delegateStore: recordStore(() => records, ctx => ctx?.agent?.id ? records.get(ctx.agent.id) : undefined),
		isMain: ctx => !ctx?.agent,
		...init.host,
	}, { settings, ...init.options });
	root.session.ledger.load(state.ledger);
	root.todo.recovery.load(state.interrupted);
	if (state.pending && init.pendingKeepMs !== undefined) root.delegates.restorePending(state.pending, init.pendingKeepMs);
	return {
		root, log, records, owed, debug,
		contextOf(at) {
			return hostContext({ cwd: at.cwd, id: at.id, entries: () => log.entries, header: () => state.forkOf && !at.delegate ? { parentSession: state.forkOf } : undefined, ...(at.delegate ? { delegate: at.delegate } : { ui: { notify: (message: string, level?: string) => owed.owe(message, level) } }) });
		},
		capture(entries) {
			state.entries = entries ?? log.entries;
			state.delegates = [...records.values()];
			const ledger = root.session.ledger.saved();
			if (ledger) state.ledger = ledger; else delete state.ledger;
			const calls = root.delegates.pending();
			if (calls.length) state.pending = calls; else delete state.pending;
			const interrupted = root.todo.recovery.saved();
			if (interrupted) state.interrupted = interrupted; else delete state.interrupted;
			const queue = owed.saved();
			if (queue) state.owed = queue; else delete state.owed;
			return state;
		},
	};
}
