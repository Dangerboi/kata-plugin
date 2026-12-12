// The delegate records and lead Delegates of one omp process, shared by every plugin instance on a thread and, over a
// channel, with the copies omp loads on worker threads.
//
// omp rebinds extension factories in the same module graph, so every instance on a thread shares this module's state.
// A delegate's session file is the correlation key: agent names alone can collide across simultaneous sessions.
//
// omp runs a subagent on a worker thread once enough run at once, and loads a separate copy of this module there, so
// the records and lead Delegates stay on the main thread. A worker's copy asks the main thread's copy over the channel
// (omp's event bus does not cross threads) and keeps the answer in its own map, which its store then reads.

import { BroadcastChannel, isMainThread, threadId } from "node:worker_threads";
import { NO_JOB } from "../core/kata-cli";
import { FINAL } from "../core/delegates";
import { LIMITS } from "../core/limits";
import type { Known } from "../core/kata-core";
import type { DelegateRecord, Delegates } from "../core/delegates";

// What a lead's Delegates takes from another instance: a delegate's next use runs in the lead's queue.
export type DelegateEvents = Pick<Delegates, "apply" | "start" | "used">;

export const onWorker = !isMainThread;

const recordsBySession = new Map<string, DelegateRecord>();
const leads = new Map<string, DelegateEvents>();
// The refs and learned projects each lead session works, read by the ref guard of a delegate on a worker thread (see askRefs).
const leadRefs = new Map<string, () => Known | undefined>();

type Wire =
	| { kind: "nextUse"; req: string; key: string; id: string }
	| { kind: "record"; req: string; record?: DelegateRecord }
	| { kind: "refsAsk"; req: string; key: string }
	| { kind: "refsAnswer"; req: string; known?: Known }
	| { kind: "ranTool"; key: string; id: string }
	| { kind: "doneTickets"; key: string; id: string; doneTickets: NonNullable<DelegateRecord["doneTickets"]> };
const channel = new BroadcastChannel("kata-plugin:omp-delegates:1");
channel.unref();

// Three unrelated give-ups, none retried; each falls back to "no record" or "no refs".
// The main thread waits this long for a lead's started event that has not arrived yet (events and the channel are separate).
const RECORD_WAIT_MS = 3000;
const ANSWER_WAIT_MS = 30_000;
// A worker's ref guard gives up on the lead's refs after this: inside the core's own ref guard bound, which asks only for a call that adds text.
const REFS_WAIT_MS = LIMITS.refGuardMs / 2;

export const records = {
	of: (leadSession: string | undefined) => new Map([...recordsBySession.values()].filter(record => record.leadSessionId === leadSession).map(record => [record.id, record])),
	at: (key: string) => recordsBySession.get(key),
	put(record: DelegateRecord) {
		recordsBySession.set(record.sessionId, record);
		for (const arrived of arrivals.get(record.sessionId) ?? []) arrived();
		arrivals.delete(record.sessionId);
		// The lead's copy of the record is the one it reads: a worker sends the tickets its delegate marked done there.
		if (!isMainThread && record.doneTickets?.length) channel.postMessage({ kind: "doneTickets", key: record.sessionId, id: record.id, doneTickets: record.doneTickets } satisfies Wire);
	},
};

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
		if (record.leadSessionId !== id) continue;
		if (record.exited && FINAL.has(record.state)) recordsBySession.delete(key); else kept = true;
	}
	if (!kept) { leads.delete(id); leadRefs.delete(id); shutDown.delete(id); } else shutDown.add(id);
}

/** Drops the finished records of every lead but `current`, and a lead that has shut down and is left with none; a live lead stays registered. */
export function releaseOthers(current: string) {
	const held = new Set<string>(), purged = new Set<string>();
	for (const [key, record] of recordsBySession) {
		if (record.leadSessionId === current) continue;
		if (record.exited && FINAL.has(record.state)) { recordsBySession.delete(key); purged.add(record.leadSessionId); } else held.add(record.leadSessionId);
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
		}, RECORD_WAIT_MS);
		timer.unref?.();
		arrivals.set(key, [...(arrivals.get(key) ?? []), arrived]);
	});
}

async function answerWorker(message: Wire) {
	if (message.kind === "record" || message.kind === "refsAnswer") return;
	if (!recordsBySession.has(message.key)) await recordArrival(message.key);
	const record = recordsBySession.get(message.key);
	if (message.kind === "refsAsk") return channel.postMessage({ kind: "refsAnswer", req: message.req, known: record ? leadRefs.get(record.leadSessionId)?.() : undefined } satisfies Wire);
	if (record?.id !== message.id) return message.kind === "nextUse" ? channel.postMessage({ kind: "record", req: message.req } satisfies Wire) : undefined;
	const lead = leads.get(record.leadSessionId);
	if (message.kind === "doneTickets") {
		for (const entry of message.doneTickets) {
			const held = record.doneTickets?.find(d => d.ref === entry.ref);
			if (!held) record.doneTickets = [...(record.doneTickets ?? []), { ...entry, leadTold: undefined }];
			else if (entry.delegateTold) held.delegateTold = true;
		}
		return;
	}
	if (message.kind === "ranTool") await lead?.used(message.id, NO_JOB);
	else await lead?.apply({ type: "nextUse", id: message.id }, NO_JOB);
	if (message.kind === "nextUse") channel.postMessage({ kind: "record", req: message.req, record: recordsBySession.get(message.key) } satisfies Wire);
}

let requestCount = 0;
// A worker's questions by request id, until the main thread answers; a wait that gave up keeps its entry, so a late answer still lands.
const awaitingAnswer = new Map<string, (record: DelegateRecord | undefined) => void>();
const awaitingRefs = new Map<string, (known?: Known) => void>();
const latestQuestion = new Map<string, Promise<void>>();

/**
 * Starts answering on this thread. The main thread's copy answers workers' questions, a failure reported through `debug`
 * (the worker's wait ends on its own); a worker's copy receives the answers.
 */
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
		return record?.id === id ? leads.get(record.leadSessionId)?.apply({ type: "nextUse", id }, NO_JOB) : undefined;
	}
	const req = `${threadId}:${++requestCount}`;
	const answered = new Promise<void>(resolve => {
		const timer = setTimeout(resolve, ANSWER_WAIT_MS);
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

export function ranTool(record: DelegateRecord) {
	if (isMainThread) void leads.get(record.leadSessionId)?.used(record.id, NO_JOB);
	else channel.postMessage({ kind: "ranTool", key: record.sessionId, id: record.id } satisfies Wire);
}

/** A worker's copy knows only its delegate's own issue; the lead's refs and learned projects come from the main thread. Nothing when it does not answer in time. */
export function askRefs(key: string): Promise<Known | undefined> {
	const req = `${threadId}:${++requestCount}`;
	return new Promise(resolve => {
		const timer = setTimeout(() => { awaitingRefs.delete(req); resolve(undefined); }, REFS_WAIT_MS);
		timer.unref?.();
		awaitingRefs.set(req, known => { clearTimeout(timer); resolve(known); });
		channel.postMessage({ kind: "refsAsk", req, key } satisfies Wire);
	});
}
