// The delegate records and lead Delegates of one omp process, keyed by a delegate's session file since agent names can collide. The state is the thread's (see shared.ts): instances on it may come from different copies of this module.
// omp loads a separate copy on worker threads, so the records stay on the main thread; a worker's copy asks it over the channel (omp's event bus does not cross threads) and keeps the answer in its own map.

import { BroadcastChannel, isMainThread, threadId } from "node:worker_threads";
import type { SeenClaim } from "../core/claim-ledger";
import { describe, type DelegateOutcome, type StoredDelegate } from "../core/delegate-record";
import { LIMITS } from "../core/limits";
import type { Known } from "../core/ref-learning";
import type { HostDelegates } from "../core/core-api";
import { shared, STATE_VERSION } from "./shared";

// What a lead's Delegates takes from another instance: a delegate's next use runs in the lead's queue.
export type DelegateEvents = Pick<HostDelegates, "apply" | "start" | "remoteStarted" | "remoteEnded" | "used" | "retryAssignment" | "noteLeftTicket" | "noteFlagSet" | "noteClaimed">;

export const onWorker = !isMainThread;
// One channel per state version: a copy of another version neither hears a question nor answers it.
export const CHANNEL = `kata-plugin:omp-delegates:state-${STATE_VERSION}`;

const state = shared("bus", () => {
	const channel = new BroadcastChannel(CHANNEL);
	channel.unref();
	return {
		channel,
		recordsBySession: new Map<string, StoredDelegate>(),
		leads: new Map<string, DelegateEvents>(),
		startedJobs: new Map<string, Set<string>>(),
		rowExits: new Map<string, Set<string>>(),
		liveSession: undefined as string | undefined,
		lastLive: undefined as string | undefined,
		// When each lead session last became live.
		liveSince: new Map<string, number>(),
		// Per delegate id, the session keys of the records between a lifecycle `started` and the lifecycle exit, each with the time of its latest start.
		inLifecycleKeys: new Map<string, Map<string, number>>(),
		// Per delegate id, the time each record first had a lifecycle start; kept across exits.
		firstStartKeys: new Map<string, Map<string, number>>(),
		// Per delegate id, the outcomes of lifecycle exits that came without a session file while several records with the id were between their start and exit: each belongs to one of those records, none can be told which.
		unplacedExits: new Map<string, DelegateOutcome[]>(),
		// Per delegate id, the time each record last had a lifecycle exit. omp registers a run's async job before the run's lifecycle exit, so a job that started before this time is of an earlier run.
		exitedKeys: new Map<string, Map<string, number>>(),
		// The refs and learned projects each lead session works, read by the ref guard of a delegate on a worker thread (see askRefs).
		leadRefs: new Map<string, () => Known | undefined>(),
		/** Leads whose session shut down while a delegate was still unfinished. */
		shutDown: new Set<string>(),
		/** Where each lead session stands between the instances of the plugin (`SessionState`, kata.ts). */
		sessions: new Map<string, unknown>(),
		/** The hook of the main thread's plugin instance: it hears every record put there, to keep the ones of a lead session that was left (see left-state.ts). */
		onPut: undefined as ((record: StoredDelegate) => void) | undefined,
		/** State kept beside the bus that a fresh process starts without, by owner. */
		resets: new Map<string, () => void>(),
		arrivals: new Map<string, (() => void)[]>(),
		/** Which instance registered each lead. */
		leadOwners: new Map<string, symbol>(),
		/** Records, by session key, whose run was going when an instance handed over: its report may have gone unheard. */
		owed: new Set<string>(),
		/** By session key of an agent on another host: that host's time of the last message a report was taken from. */
		takenUpTo: new Map<string, number>(),
		// A worker's questions by request id, until the main thread answers; a wait that gave up keeps its entry, so a late answer still lands.
		requestCount: 0,
		awaitingAnswer: new Map<string, (record: StoredDelegate | undefined) => void>(),
		awaitingRefs: new Map<string, (known?: Known) => void>(),
		latestQuestion: new Map<string, Promise<void>>(),
	};
});
const { channel, recordsBySession, leads, startedJobs, rowExits, liveSince, inLifecycleKeys, firstStartKeys, unplacedExits, exitedKeys, leadRefs, shutDown, sessions, resets, arrivals, leadOwners, owed, awaitingAnswer, awaitingRefs, latestQuestion, takenUpTo } = state;
/** The async-job fields `ends` and `jobOwners` read. */
export type EndingJob = { id?: unknown; agentId?: unknown; startTime?: unknown; endTime?: unknown; status?: unknown };

// Per lead session, the identities of the jobs its own task calls returned (`details.async.jobId` and `jobIds`), oldest first. A job is its id plus its start time: omp hands an id out again once no registered job holds it,
// so the id alone does not say whose row it is. Only job ids, never progress ids (agent names). Each identity is read from omp's job snapshot when the call's result arrives, so an id the call returned but omp never registered is not kept.
// Kept here, beside the records, because every instance on the thread (the lead's and its subagents') reads it when it syncs the job rows, and a row has no session of its own.
/** A job's identity: its id and start time. */
export const jobKey = (job: EndingJob) => `${String(job.id)}@${String(job.startTime)}`;
/**
 * At most this many job identities are kept per lead session, the oldest dropped first. omp lists only running jobs and the five newest settled ones, so the snapshot cannot say which settled rows still exist;
 * a plain bound stands in. 256 is far more task jobs than one session has in flight or has settled rows still to judge (a hidden settled row is judged when it is listed, and is listed only while among the newest);
 * a dropped job is an unknown row again and keeps the allowance of one nobody started.
 */
export const MAX_JOB_IDS = 256;
export function noteJobs(lead: string | undefined, keys: ReadonlySet<string>) {
	if (lead === undefined || !keys.size) return;
	const held = startedJobs.get(lead) ?? new Set<string>();
	for (const key of keys) { held.delete(key); held.add(key); }
	for (const key of held) { if (held.size <= MAX_JOB_IDS) break; held.delete(key); }
	startedJobs.set(lead, held);
}
/**
 * The lead sessions whose own task calls returned this row's job (same id and start time), or `undefined` when none did (a job from before the plugin loaded or a process restart, one of a kind the adapter never saw such as a wake, an agent run or a workpool job that reuses an id, or a job dropped by the bound): the row is then judged by `ends` alone.
 * The row's own id only, never its agent id: another session's agent of the same name is a different job.
 */
export function jobOwners(job: EndingJob): Set<string> | undefined {
	if (typeof job.id !== "string") return undefined;
	const key = jobKey(job), found = new Set<string>();
	for (const [lead, keys] of startedJobs) if (keys.has(key)) found.add(lead);
	return found.size ? found : undefined;
}
// Per record (its session key), the job rows (job id and start time: omp reuses an id for a later job) that already took an exit from it through the fallback lookup, so a row that stays listed exits a record at most once. Cleared with the record.
/** At most this many row ids are held per record, the oldest dropped first: a record meets as many distinct rows as it has runs, and omp lists few settled rows. */
const MAX_ROW_EXITS = 16;
export const rowExited = (key: string, row: string) => rowExits.get(key)?.has(row) === true;
export function noteRowExit(key: string, row: string) {
	const held = rowExits.get(key) ?? new Set<string>();
	held.add(row);
	for (const id of held) { if (held.size <= MAX_ROW_EXITS) break; held.delete(id); }
	rowExits.set(key, held);
}

/**
 * Whether an async-job snapshot row ends a record: the one rule `syncJobs` applies on every path.
 * `live` is the lead session omp has live (`liveLead()`; the lead's main instance publishes it, so a subagent instance on the thread passes the same value).
 * A job ends the record only when all hold:
 * - the record is the live lead's own, or the job has ended (a numeric `endTime`, not `cancelled`). For the live lead's records a job no longer running ends them by status (cancelled included, no end time needed).
 *   Another lead session's record needs the stricter test, as omp cancels the old session's jobs at `/new`, resume, an entry fork or branch and `/btw` and a cancelled wake job settles, with an end time, at the cancel while the turn goes on.
 *   `syncJobs` applies the evidence rule before this one: a completed or failed row whose job id a lead session's own task call returned (`jobOwners`) is that session's, and ends no other lead's record. A row whose id no session recorded is judged by this rule alone;
 * - it is not a cancelled job that started before the record's lead session became live (again): omp cancels every job a session owns when it switches to another session (`/new` or resume) and keeps them listed, so such a cancel is the switch's, not the end of a subagent still running after a resume.
 *   A job that started after the session became live and was cancelled ends the record as aborted. No date is stored: the job's own `startTime` against `liveSince` decides;
 * - it is of the record's current run. omp's lifecycle frames carry no job id, so timestamps (ms, main thread) are the evidence: the job was registered at or after the record's last lifecycle exit
 *   (omp registers a first run's job and a restored revival's before the run starts, a wake revival's after; a job registered before the exit is of the run that exited, unless it was still running when the record's latest start arrived: a follow-up's re-sent start after the wake that beat it), and, when it has an `endTime`,
 *   it ended at or after the record's latest lifecycle start (one that ended before it is of an earlier run). The stamps are read from the bus by the record's id and session key, and judge only a record in the lifecycle set; any other record passes this test.
 * The caller still checks that no running job holds the id.
 */
export function ends(job: EndingJob, record: StoredDelegate, live: string | undefined): boolean {
	const { id, sessionId, leadSessionId } = describe(record);
	if (job.status === "cancelled" && typeof job.startTime === "number") {
		const liveAt = liveSince.get(leadSessionId ?? "");
		if (liveAt !== undefined && job.startTime < liveAt) return false;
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
export const liveLead = (): string | undefined => state.liveSession;
/** `undefined` while a switch is under way (omp has cancelled the old session's jobs, the new session is not yet published): no record is the live lead's, so a cancelled job ends none. Publishing the session again after it was cleared does not move its live-since time. */
export const publishLive = (id: string | undefined) => { if (id !== undefined && id !== state.lastLive) { liveSince.set(id, Date.now()); state.lastLive = id; } state.liveSession = id; };
/** A switch, entry fork or branch, or `/btw` that cancels the session's jobs begins: the jobs omp cancels next, whether or not the switch completes, are the attempt's, so a cancelled job that started before now is skipped by `ends`. Only a session omp has live is stamped. */
export const markLeaving = (id: string | undefined) => { if (id !== undefined) liveSince.set(id, Date.now()); };
/** Forgets the live-since time of a session that is neither live, nor the last one published (a switch may be about to republish it), nor the lead of a record. */
export function pruneLive() {
	const held = new Set([...recordsBySession.values()].map(record => describe(record).leadSessionId));
	for (const session of liveSince.keys()) if (session !== state.liveSession && session !== state.lastLive && !held.has(session)) liveSince.delete(session);
}
/** `at`: when the run began, for one caught up after the fact. */
export function started(id: string, key: string, at = Date.now()) {
	const firsts = firstStartKeys.get(id) ?? new Map<string, number>();
	// Held exits were counted against the runs known before this start. A revival of a record already known changes that count, so none is kept: a lost hold leaves records unended for the job path, a kept one could end a running record.
	// A first start under a new key cannot be the record whose exit was held, so the hold stays.
	if (firsts.has(key)) unplacedExits.delete(id); else firsts.set(key, at);
	firstStartKeys.set(id, firsts);
	const keys = inLifecycleKeys.get(id) ?? new Map<string, number>(); keys.set(key, at); inLifecycleKeys.set(id, keys);
}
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
	owed.delete(key);
	rowExits.delete(key);
	exited(record.id, key);
	const stamps = exitedKeys.get(record.id);
	stamps?.delete(key);
	if (!stamps?.size) exitedKeys.delete(record.id);
	const firsts = firstStartKeys.get(record.id);
	firsts?.delete(key);
	if (!firsts?.size) firstStartKeys.delete(record.id);
};
type Wire =
	| { kind: "nextUse"; req: string; key: string; id: string }
	| { kind: "record"; req: string; record?: StoredDelegate }
	| { kind: "refsAsk"; req: string; key: string }
	| { kind: "refsAnswer"; req: string; known?: Known }
	| { kind: "ranTool"; key: string; id: string }
	| { kind: "doneTickets"; key: string; id: string; doneTickets: readonly { ref: string; content: string; delegateTold?: true }[] }
	| { kind: "leftFlag"; key: string; id: string; flag: { ref: string; attention?: string; message?: string } }
	| { kind: "claimed"; key: string; id: string; claim: SeenClaim };

export const observePuts = (hook: ((record: StoredDelegate) => void) | undefined) => { state.onPut = hook; };

const recordsInLifecycle = (id: string): StoredDelegate[] => [...(inLifecycleKeys.get(id)?.keys() ?? [])].flatMap(held => { const record = recordsBySession.get(held); return record ? [record] : []; });

export const records = {
	/** The lead's records in a list: unlike `of`, two records with one id both stay. */
	allOf: (leadSession: string | undefined) => [...recordsBySession.values()].filter(record => describe(record).leadSessionId === leadSession),
	/** The lead's records by id; the last put of an id wins, so no decision about a single record may rest on it. */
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
	takenUpTo: (key: string) => takenUpTo.get(key),
	took: (key: string, at: number) => { takenUpTo.set(key, at); },
	/** Every record of every lead session between a lifecycle `started` and its exit. */
	allInLifecycle: () => [...inLifecycleKeys.values()].flatMap(keys => [...keys.keys()].flatMap(held => { const record = recordsBySession.get(held); return record ? [record] : []; })),
	put(record: StoredDelegate) {
		const { sessionId } = describe(record);
		recordsBySession.set(sessionId, record);
		if (isMainThread) state.onPut?.(record);
		for (const arrived of arrivals.get(sessionId) ?? []) arrived();
		arrivals.delete(sessionId);
		// The lead's copy of the record is the one it reads: a worker sends the tickets its delegate marked done there.
		const { left } = describe(record);
		if (!isMainThread && left.length) channel.postMessage({ kind: "doneTickets", key: sessionId, id: record.id, doneTickets: left } satisfies Wire);
	},
	/** A worker sends the lead the flag its delegate just set, or the `claim` it made. A flag only then: the lead takes an arriving flag as the question asked again. */
	flagSet(record: StoredDelegate, claim?: SeenClaim) {
		const { sessionId, flag } = describe(record);
		if (claim) { if (!isMainThread) channel.postMessage({ kind: "claimed", key: sessionId, id: record.id, claim } satisfies Wire); return; }
		if (!isMainThread && flag) channel.postMessage({ kind: "leftFlag", key: sessionId, id: record.id, flag } satisfies Wire);
	},
};

/** Forgets every record and lead: a process that starts with none. */
export function resetBus() { state.liveSession = undefined; state.lastLive = undefined; sessions.clear(); leadOwners.clear(); owed.clear(); takenUpTo.clear(); liveSince.clear(); startedJobs.clear(); rowExits.clear(); recordsBySession.clear(); inLifecycleKeys.clear(); firstStartKeys.clear(); unplacedExits.clear(); exitedKeys.clear(); leads.clear(); leadRefs.clear(); shutDown.clear(); for (const reset of resets.values()) reset(); }
/** Registers state kept beside the bus that a fresh process starts without. */
export const onReset = (owner: string, reset: () => void) => { resets.set(owner, reset); };
export const sessionState = (lead: string | undefined): unknown => lead === undefined ? undefined : sessions.get(lead);
export function setSessionState(lead: string | undefined, state: unknown) {
	if (lead === undefined) return;
	if (state === undefined) sessions.delete(lead); else sessions.set(lead, state);
}

export function registerLead(id: string, delegates: DelegateEvents, refs: () => Known | undefined, owner: symbol) {
	leads.set(id, delegates);
	leadOwners.set(id, owner);
	leadRefs.set(id, refs);
	shutDown.delete(id);
}
/** The leads the replaced instance `from` registered, a session it had left included, answer to the one that took over. */
export function moveLeads(from: symbol, delegates: DelegateEvents, refs: () => Known | undefined, to: symbol) {
	for (const [id, owner] of leadOwners) if (owner === from) { leads.set(id, delegates); leadRefs.set(id, refs); leadOwners.set(id, to); }
}
/** Every record between its lifecycle start and exit may end its run unheard. */
export function oweReports() { for (const record of records.allInLifecycle()) owed.add(describe(record).sessionId); }
/** The run under `key` began while no instance listened. */
export const owe = (key: string) => { owed.add(key); };
/** Whether the report of the record under `key` is still to be read from its session file; asking, or hearing a report, settles it. */
export const takeOwed = (key: string): boolean => owed.delete(key);
export const isOwed = (key: string): boolean => owed.has(key);
/** Forgets a lead's records, for a hand-over nobody took in time: the session's saved state is then all there is. */
export function forgetLead(id: string) {
	for (const [key, record] of recordsBySession) if (describe(record).leadSessionId === id) dropRecord(key, record);
}
/** Whether the lead's session shut down and it stays registered only for a delegate still unfinished. */
export const hasShutDown = (id: string): boolean => shutDown.has(id);
export const leadDelegates = (id: string): DelegateEvents | undefined => leads.get(id);

const dropLead = (id: string) => { leads.delete(id); leadRefs.delete(id); leadOwners.delete(id); shutDown.delete(id); };

/** Drops a lead's finished records once its session shuts down, and the lead itself when no record of it is left. */
export function releaseLead(id: string) {
	let kept = false;
	for (const [key, record] of recordsBySession) {
		const { leadSessionId, settled } = describe(record);
		if (leadSessionId !== id) continue;
		if (settled) dropRecord(key, record); else kept = true;
	}
	if (!kept) dropLead(id); else shutDown.add(id);
}

/** Drops the finished records of every lead but `current`, and a lead that has shut down and is left with none; a live lead stays registered. */
export function releaseOthers(current: string) {
	const held = new Set<string>(), purged = new Set<string>();
	for (const [key, record] of recordsBySession) {
		const { leadSessionId, settled } = describe(record);
		if (leadSessionId === current) continue;
		if (settled) { dropRecord(key, record); purged.add(leadSessionId); } else held.add(leadSessionId);
	}
	for (const id of purged) if (!held.has(id) && shutDown.has(id)) dropLead(id);
}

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
	if (message.kind === "claimed") {
		lead?.noteClaimed(record, message.claim);
		return;
	}
	if (message.kind === "leftFlag") {
		const { ref, ...flag } = message.flag;
		for (const key of ["attention", "message"] as const) if (flag[key] !== undefined) lead?.noteFlagSet(undefined, record, { ref, key, value: flag[key] });
		return;
	}
	if (message.kind === "ranTool") await lead?.used(record);
	else await lead?.retryAssignment(record, { wake: false });
	if (message.kind === "nextUse") channel.postMessage({ kind: "record", req: message.req, record: recordsBySession.get(message.key) } satisfies Wire);
}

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
	const req = `${threadId}:${++state.requestCount}`;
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

// On the main thread the tool waits for the lead's core (see `Delegates.used`); a worker only posts, so there a follow-up's marks
// come off while its first tool runs.
export async function ranTool(record: StoredDelegate): Promise<void> {
	const { leadSessionId, sessionId } = describe(record);
	if (isMainThread) await leads.get(leadSessionId)?.used(record);
	else channel.postMessage({ kind: "ranTool", key: sessionId, id: record.id } satisfies Wire);
}

/** A worker's copy knows only its delegate's own issue; the lead's refs and learned projects come from the main thread. Nothing when it does not answer in time. */
export function askRefs(key: string): Promise<Known | undefined> {
	const req = `${threadId}:${++state.requestCount}`;
	return new Promise(resolve => {
		const timer = setTimeout(() => { awaitingRefs.delete(req); resolve(undefined); }, LIMITS.workerRefsMs);
		timer.unref?.();
		awaitingRefs.set(req, known => { clearTimeout(timer); resolve(known); });
		channel.postMessage({ kind: "refsAsk", req, key } satisfies Wire);
	});
}
