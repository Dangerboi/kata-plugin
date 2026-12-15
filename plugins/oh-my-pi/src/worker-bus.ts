// The delegate records and lead Delegates of one omp process: instances on a thread share this module's state (omp rebinds extension factories in one module graph), keyed by a delegate's session file since agent names can collide.
// omp loads a separate copy on worker threads, so the records stay on the main thread; a worker's copy asks it over the channel (omp's event bus does not cross threads) and keeps the answer in its own map.

import { BroadcastChannel, isMainThread, threadId } from "node:worker_threads";
import { describe, type DelegateOutcome, type StoredDelegate } from "../core/delegate-record";
import { LIMITS } from "../core/limits";
import type { Known } from "../core/ref-learning";
import type { HostDelegates } from "../core/core-api";

// What a lead's Delegates takes from another instance: a delegate's next use runs in the lead's queue.
export type DelegateEvents = Pick<HostDelegates, "apply" | "start" | "used" | "retryAssignment" | "noteLeftTicket">;

export const onWorker = !isMainThread;

const recordsBySession = new Map<string, StoredDelegate>();
const leads = new Map<string, DelegateEvents>();
/** The async-job fields `ends` reads. */
export type EndingJob = { id?: unknown; startTime?: unknown; endTime?: unknown; status?: unknown };

/**
 * Whether an async-job snapshot row ends a record: the one rule `syncJobs` applies on every path.
 * `live` is the lead session omp has live (`liveLead()`; the lead's main instance publishes it, so a subagent instance on the thread passes the same value).
 * A job ends the record only when all hold:
 * - the record is the live lead's own, or the job has ended (a numeric `endTime`, not `cancelled`). For the live lead's records a job no longer running ends them by status (cancelled included, no end time needed).
 *   Another lead session's record needs the stricter test, as omp cancels the old session's jobs at `/new` and a cancelled wake job settles, with an end time, at the cancel while the turn goes on;
 * - it was not cancelled before the record's lead session became live (again): omp cancels a session's jobs at `/new` and keeps cancelled jobs listed, so after a resume the old cancel is not the end of a subagent still running.
 *   A cancelled snapshot row has no end time until the job settles (`AsyncJobManager.cancel` sets only `status`), so the cancel is dated by the earlier of its end time and the first time `ends` saw it cancelled;
 * - it is of the record's current run. omp's lifecycle frames carry no job id, so timestamps (ms, main thread) are the evidence: the job was registered at or after the record's last lifecycle exit
 *   (omp registers a first run's job and a restored revival's before the run starts, a wake revival's after; a job registered before the exit is of the run that exited, unless it was still running when the record's latest start arrived: a follow-up's re-sent start after the wake that beat it), and, when it has an `endTime`,
 *   it ended at or after the record's latest lifecycle start (one that ended before it is of an earlier run). The stamps are read from the bus by the record's id and session key, and judge only a record in the lifecycle set; any other record passes this test.
 * The caller still checks that no running job holds the id.
 */
export function ends(job: EndingJob, record: StoredDelegate, live: string | undefined): boolean {
	const { id, sessionId, leadSessionId } = describe(record);
	if (job.status === "cancelled") {
		const cancelledAt = Math.min(sight(job).at, typeof job.endTime === "number" ? job.endTime : Infinity), liveAt = liveSince.get(leadSessionId ?? "");
		if (leadSessionId === live && liveAt !== undefined && cancelledAt < liveAt) return false;
	}
	if (leadSessionId !== live && !(typeof job.endTime === "number" && job.status !== "cancelled")) return false;
	// A record outside the lifecycle set (restored on resume, or exited with the exit's end missed) is of the run that exited: its job was registered before the exit stamp, so the stamps judge only a record between its start and exit.
	const startedAt = inLifecycleKeys.get(id)?.get(sessionId), exitedAt = startedAt === undefined ? undefined : exitedKeys.get(id)?.get(sessionId);
	// A follow-up that lost the race to an IRC wake has its `started` re-sent after the wake's exit, so its restored job was registered before that exit; a job already running at the start (registered by then, ending at or after it) is of the run that start opened.
	// A job registered before the record's first start is the first run's (omp registers a first run's job before its start), so only a later-registered one can be the follow-up's.
	const firstAt = firstStartKeys.get(id)?.get(sessionId);
	const runningAtStart = startedAt !== undefined && typeof job.startTime === "number" && job.startTime <= startedAt && typeof job.endTime === "number" && job.endTime >= startedAt && (firstAt === undefined || job.startTime > firstAt);
	if (exitedAt !== undefined && typeof job.startTime === "number" && job.startTime < exitedAt && !runningAtStart) return false;
	if (startedAt !== undefined && typeof job.endTime === "number" && job.endTime < startedAt) return false;
	return true;
}
/** The lead session omp has live, published by the lead's main instance (`publishLive`) so subagent instances on the thread decide a job's end as the lead does. */
let liveSession: string | undefined;
export const liveLead = (): string | undefined => liveSession;
/** `undefined` while a switch is under way (omp has cancelled the old session's jobs, the new session is not yet published): the stricter rule for every lead's records applies. Publishing the session cleared again does not date it afresh. */
export const publishLive = (id: string | undefined) => { if (id !== undefined && id !== lastLive) { liveSince.set(id, Date.now()); lastLive = id; } liveSession = id; };
let lastLive: string | undefined;
const cancelKey = (job: EndingJob) => `${String(job.id)}@${String(job.startTime)}`;
/**
 * Records a cancelled job's sighting and returns its entry. The cancel date is the first sighting and never changes; the expiry is refreshed on every sighting to `(endTime ?? now) + CANCEL_KEPT_MS`, because omp's retention starts when the job settles, not when it is cancelled.
 */
function sight(job: EndingJob, now = Date.now()) {
	const key = cancelKey(job);
	const entry = cancelSeen.get(key) ?? { at: now, expires: 0 };
	entry.expires = (typeof job.endTime === "number" ? job.endTime : now) + CANCEL_KEPT_MS;
	cancelSeen.set(key, entry);
	return entry;
}
/** Dates the cancelled jobs of a snapshot as first seen now: the lead's switch calls it when omp has just cancelled the leaving session's jobs, so a cancel is never first seen after the session returns. */
export function noteCancelled(rows: readonly EndingJob[] | undefined) {
	for (const job of rows ?? []) if (job.status === "cancelled") sight(job);
}
/** How long after a job settles omp may still list it: its retention (DEFAULT_RETENTION_MS, 5 minutes, from the settle, in async/job-manager.ts), up to the 30 second grace a consumed result re-arms the eviction with, and a margin for a snapshot read just after. */
const CANCEL_KEPT_MS = 5 * 60 * 1000 + 60 * 1000;
/** Forgets the cancel dates whose expiry has passed, and the live-since time of a session that is neither live, nor the last one published (a switch may be about to republish it), nor has a record. The snapshot lists only the newest finished jobs, so a job can drop out of it and come back: its date must outlive that. Called after a pass over the snapshot, which has refreshed the expiry of every job still listed. */
export function pruneSeen(now = Date.now()) {
	for (const [key, entry] of cancelSeen) if (now > entry.expires) cancelSeen.delete(key);
	const held = new Set([...recordsBySession.values()].map(record => describe(record).leadSessionId));
	for (const session of liveSince.keys()) if (session !== liveSession && session !== lastLive && !held.has(session)) liveSince.delete(session);
}
// When each lead session last became live, and when `ends` first saw each job (by id and start time) cancelled.
const liveSince = new Map<string, number>();
const cancelSeen = new Map<string, { at: number; expires: number }>();
// Per delegate id, the session keys of the records between a lifecycle `started` and the lifecycle exit, each with the time of its latest start.
const inLifecycleKeys = new Map<string, Map<string, number>>();
// Per delegate id, the time each record first had a lifecycle start; kept across exits.
const firstStartKeys = new Map<string, Map<string, number>>();
export function started(id: string, key: string) {
	const firsts = firstStartKeys.get(id) ?? new Map<string, number>();
	// Held exits were counted against the runs known before this start. A revival of a record already known changes that count, so none is kept: a lost hold leaves records unended for the job path, a kept one could end a running record.
	// A first start under a new key cannot be the record whose exit was held, so the hold stays.
	if (firsts.has(key)) unplacedExits.delete(id); else firsts.set(key, Date.now());
	firstStartKeys.set(id, firsts);
	const keys = inLifecycleKeys.get(id) ?? new Map<string, number>(); keys.set(key, Date.now()); inLifecycleKeys.set(id, keys);
}
// Per delegate id, the outcomes of lifecycle exits that came without a session file while several records with the id were between their start and exit: each belongs to one of those records, none can be told which.
const unplacedExits = new Map<string, DelegateOutcome[]>();
export const noteUnplacedExit = (id: string, outcome: DelegateOutcome) => { unplacedExits.set(id, [...(unplacedExits.get(id) ?? []), outcome]); };
/**
 * The records whose lifecycle exit has come though no exit could be placed on one of them: once as many exits without a session file were seen as records with the id are still between start and exit
 * (each run has exactly one exit, and an exit with a file removes its own record from the set), every one of them has exited, and nothing is guessed about whose exit was whose.
 * With fewer exits than records the still-running ones cannot be told from the finished, so none is returned. The outcome is the exits' shared one, else `ended`. The exits are forgotten once returned.
 */
export function settleUnplacedExits(id: string): { records: StoredDelegate[]; outcome: DelegateOutcome } | undefined {
	const outcomes = unplacedExits.get(id), records = recordsInLifecycle(id);
	if (!outcomes) return undefined;
	if (!records.length) { unplacedExits.delete(id); return undefined; }
	if (outcomes.length < records.length) return undefined;
	unplacedExits.delete(id);
	return { records, outcome: outcomes.every(o => o === outcomes[0]) ? outcomes[0]! : "ended" };
}
// Per delegate id, the time each record last had a lifecycle exit. omp registers a run's async job before the run's lifecycle exit, so a job that started before this time is of an earlier run.
const exitedKeys = new Map<string, Map<string, number>>();
/** `keepHeld` is for the lifecycle exit itself, whose held file-less siblings still count; any other end of a record (job paths, records dropped) drops the held exits, one of which may have been that record's. */
export function exited(id: string, key: string, { keepHeld = false }: { keepHeld?: boolean } = {}) {
	if (!keepHeld) unplacedExits.delete(id);
	// Only a key with a record is stamped: `dropRecord` cleans the stamps of real records, so another key's would stay.
	if (recordsBySession.has(key)) {
		const stamps = exitedKeys.get(id) ?? new Map<string, number>();
		stamps.set(key, Date.now());
		exitedKeys.set(id, stamps);
	}
	const keys = inLifecycleKeys.get(id);
	if (!keys) return;
	keys.delete(key);
	if (!keys.size) inLifecycleKeys.delete(id);
}
const dropRecord = (key: string, record: StoredDelegate) => {
	recordsBySession.delete(key);
	exited(record.id, key);
	const stamps = exitedKeys.get(record.id);
	stamps?.delete(key);
	if (!stamps?.size) exitedKeys.delete(record.id);
	const firsts = firstStartKeys.get(record.id);
	firsts?.delete(key);
	if (!firsts?.size) firstStartKeys.delete(record.id);
};
// The refs and learned projects each lead session works, read by the ref guard of a delegate on a worker thread (see askRefs).
const leadRefs = new Map<string, () => Known | undefined>();

type Wire =
	| { kind: "nextUse"; req: string; key: string; id: string }
	| { kind: "record"; req: string; record?: StoredDelegate }
	| { kind: "refsAsk"; req: string; key: string }
	| { kind: "refsAnswer"; req: string; known?: Known }
	| { kind: "ranTool"; key: string; id: string }
	| { kind: "doneTickets"; key: string; id: string; doneTickets: readonly { ref: string; content: string; delegateTold?: true }[] };
const channel = new BroadcastChannel("kata-plugin:omp-delegates:1");
channel.unref();

/** The hook of the main thread's plugin instance: it hears every record put there, to keep the ones of a lead session that was left (see left-state.ts). */
let onPut: ((record: StoredDelegate) => void) | undefined;
export const observePuts = (hook: ((record: StoredDelegate) => void) | undefined) => { onPut = hook; };

const recordsInLifecycle = (id: string): StoredDelegate[] => [...(inLifecycleKeys.get(id)?.keys() ?? [])].flatMap(held => { const record = recordsBySession.get(held); return record ? [record] : []; });

export const records = {
	of: (leadSession: string | undefined) => new Map([...recordsBySession.values()].filter(record => describe(record).leadSessionId === leadSession).map(record => [record.id, record])),
	at: (key: string) => recordsBySession.get(key),
	/** The records with this id between a lifecycle `started` and its lifecycle exit, across all lead sessions. Updated synchronously by `started` and `exited`, so a revival counts before the lead's queue has run its wake; a record's own `exited` flag lags that and is not read. The record held under `key` (an event's session file) is the one when it has the id. */
	inLifecycle(id: string, key?: string): StoredDelegate[] {
		const named = key ? recordsBySession.get(key) : undefined;
		if (named && describe(named).id === id) return [named];
		return recordsInLifecycle(id);
	},
	/** When the record under `key` last had a lifecycle start, while it is between a start and its exit. */
	startedAt: (id: string, key: string) => inLifecycleKeys.get(id)?.get(key),
	/** When the record under `key` last had a lifecycle exit, if it has had one. */
	exitedAt: (id: string, key: string) => exitedKeys.get(id)?.get(key),
	/** Every record of every lead session between a lifecycle `started` and its exit. */
	allInLifecycle: () => [...inLifecycleKeys.values()].flatMap(keys => [...keys.keys()].flatMap(held => { const record = recordsBySession.get(held); return record ? [record] : []; })),
	put(record: StoredDelegate) {
		const { sessionId } = describe(record);
		recordsBySession.set(sessionId, record);
		if (isMainThread) onPut?.(record);
		for (const arrived of arrivals.get(sessionId) ?? []) arrived();
		arrivals.delete(sessionId);
		// The lead's copy of the record is the one it reads: a worker sends the tickets its delegate marked done there.
		const { left } = describe(record);
		if (!isMainThread && left.length) channel.postMessage({ kind: "doneTickets", key: sessionId, id: record.id, doneTickets: left } satisfies Wire);
	},
};

/** Forgets every record and lead: a process that starts with none. */
export function resetBus() { liveSession = undefined; lastLive = undefined; liveSince.clear(); cancelSeen.clear(); recordsBySession.clear(); inLifecycleKeys.clear(); firstStartKeys.clear(); unplacedExits.clear(); exitedKeys.clear(); leads.clear(); leadRefs.clear(); shutDown.clear(); for (const reset of resets) reset(); }
const resets = new Set<() => void>();
/** Registers state kept beside the bus that a fresh process starts without. */
export const onReset = (reset: () => void) => { resets.add(reset); };

export function registerLead(id: string, delegates: DelegateEvents, refs: () => Known | undefined) {
	leads.set(id, delegates);
	leadRefs.set(id, refs);
	shutDown.delete(id);
}
/** Leads whose session shut down while a delegate was still unfinished. */
const shutDown = new Set<string>();
/** Whether the lead's session shut down and it stays registered only for a delegate still unfinished. */
export const hasShutDown = (id: string): boolean => shutDown.has(id);
export const leadDelegates = (id: string): DelegateEvents | undefined => leads.get(id);

/** Drops a lead's finished records once its session shuts down, and the lead itself when no record of it is left. */
export function releaseLead(id: string) {
	let kept = false;
	for (const [key, record] of recordsBySession) {
		const { leadSessionId, settled } = describe(record);
		if (leadSessionId !== id) continue;
		if (settled) dropRecord(key, record); else kept = true;
	}
	if (!kept) { leads.delete(id); leadRefs.delete(id); shutDown.delete(id); } else shutDown.add(id);
}

/** Drops the finished records of every lead but `current`, and a lead that has shut down and is left with none; a live lead stays registered. */
export function releaseOthers(current: string) {
	const held = new Set<string>(), purged = new Set<string>();
	for (const [key, record] of recordsBySession) {
		const { leadSessionId, settled } = describe(record);
		if (leadSessionId === current) continue;
		if (settled) { dropRecord(key, record); purged.add(leadSessionId); } else held.add(leadSessionId);
	}
	for (const id of purged) if (!held.has(id) && shutDown.has(id)) { leads.delete(id); leadRefs.delete(id); shutDown.delete(id); }
}

const arrivals = new Map<string, (() => void)[]>();
function recordArrival(key: string): Promise<void> {
	return new Promise(resolve => {
		const arrived = () => { clearTimeout(timer); resolve(); };
		// A wait that times out drops only itself; later waits for the same session keep theirs.
		const timer = setTimeout(() => {
			const rest = (arrivals.get(key) ?? []).filter(wait => wait !== arrived);
			if (rest.length) arrivals.set(key, rest); else arrivals.delete(key);
			resolve();
		}, LIMITS.workerRecordMs);
		timer.unref?.();
		arrivals.set(key, [...(arrivals.get(key) ?? []), arrived]);
	});
}

async function answerWorker(message: Wire) {
	if (message.kind === "record" || message.kind === "refsAnswer") return;
	if (!recordsBySession.has(message.key)) await recordArrival(message.key);
	const record = recordsBySession.get(message.key);
	if (message.kind === "refsAsk") return channel.postMessage({ kind: "refsAnswer", req: message.req, known: record ? leadRefs.get(describe(record).leadSessionId)?.() : undefined } satisfies Wire);
	if (record?.id !== message.id) return message.kind === "nextUse" ? channel.postMessage({ kind: "record", req: message.req } satisfies Wire) : undefined;
	const lead = leads.get(describe(record).leadSessionId);
	if (message.kind === "doneTickets") {
		for (const ticket of message.doneTickets) lead?.noteLeftTicket(record, ticket.ref, ticket.content, ticket.delegateTold);
		return;
	}
	if (message.kind === "ranTool") await lead?.used(record);
	else await lead?.retryAssignment(record, { wake: false });
	if (message.kind === "nextUse") channel.postMessage({ kind: "record", req: message.req, record: recordsBySession.get(message.key) } satisfies Wire);
}

let requestCount = 0;
// A worker's questions by request id, until the main thread answers; a wait that gave up keeps its entry, so a late answer still lands.
const awaitingAnswer = new Map<string, (record: StoredDelegate | undefined) => void>();
const awaitingRefs = new Map<string, (known?: Known) => void>();
const latestQuestion = new Map<string, Promise<void>>();

/** Starts answering on this thread: the main thread's copy answers workers' questions (a failure goes to `debug`; the worker's wait ends on its own), a worker's copy receives the answers. */
export function joinBus(debug: (error: unknown) => void) {
	channel.onmessage = (event: { data: unknown }) => {
		// Only this module's copies post on this channel.
		const message = event.data as Wire;
		if (isMainThread) void answerWorker(message).catch(debug);
		else if (message.kind === "record") { awaitingAnswer.get(message.req)?.(message.record); awaitingAnswer.delete(message.req); }
		else if (message.kind === "refsAnswer") { awaitingRefs.get(message.req)?.(message.known); awaitingRefs.delete(message.req); }
	};
}

/** The lead's queue runs the delegate's next use; on a worker the record it answers with replaces this thread's copy. */
export function nextUse(key: string, id: string): Promise<void> | undefined {
	if (isMainThread) {
		const record = recordsBySession.get(key);
		return record?.id === id ? leads.get(describe(record).leadSessionId)?.retryAssignment(record, { wake: false }) : undefined;
	}
	const req = `${threadId}:${++requestCount}`;
	const answered = new Promise<void>(resolve => {
		const timer = setTimeout(resolve, LIMITS.workerAnswerMs);
		timer.unref?.();
		awaitingAnswer.set(req, record => {
			clearTimeout(timer);
			if (record) recordsBySession.set(key, record); else recordsBySession.delete(key);
			resolve();
		});
		channel.postMessage({ kind: "nextUse", req, key, id } satisfies Wire);
	});
	latestQuestion.set(key, answered);
	void answered.then(() => { if (latestQuestion.get(key) === answered) latestQuestion.delete(key); });
	return answered;
}

/** Resolves once the answer to the delegate's latest question is in: a record read before it misses the lead's state. */
export const awaitAnswer = async (key: string): Promise<void> => { await latestQuestion.get(key); };

export function ranTool(record: StoredDelegate) {
	const { leadSessionId, sessionId } = describe(record);
	if (isMainThread) void leads.get(leadSessionId)?.used(record);
	else channel.postMessage({ kind: "ranTool", key: sessionId, id: record.id } satisfies Wire);
}

/** A worker's copy knows only its delegate's own issue; the lead's refs and learned projects come from the main thread. Nothing when it does not answer in time. */
export function askRefs(key: string): Promise<Known | undefined> {
	const req = `${threadId}:${++requestCount}`;
	return new Promise(resolve => {
		const timer = setTimeout(() => { awaitingRefs.delete(req); resolve(undefined); }, LIMITS.workerRefsMs);
		timer.unref?.();
		awaitingRefs.set(req, known => { clearTimeout(timer); resolve(known); });
		channel.postMessage({ kind: "refsAsk", req, key } satisfies Wire);
	});
}
