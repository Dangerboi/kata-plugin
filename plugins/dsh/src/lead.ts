import { NO_JOB } from "../core/kata-cli";
import { executableSettingOf, waitAtMost } from "../core/platform";
import { nodePlatform, spawnDetached, spawnEvents } from "../core/node-host";
import { createKataCore, todoText, type Job, type KataCore, type PlanView } from "../core/kata-core";
import { sessionIdOf, type HostContext, type SavedEntry } from "../core/host-types";
import { entryLog, hostContext } from "../core/host-session";
import { archiveId } from "../core/model";
import { recordStore, teammateFor, type DelegateAssignment, type DelegateRecord } from "../core/delegates";
import { ATTENTION_HARNESS, EXECUTABLE_VARS, NAMESPACE, type Settings } from "./settings";
import type { KataExec, LeadStore, SavedLead } from "./host";
import { WORDING } from "./dsh-wording";
import type { Reporter } from "./report";

// How long a hook waits for a session's first binding to its plan before it carries on without the plan.
const READY_MS = 10_000;

export type TodoResult = { text: string; kata: Partial<PlanView> & { notice?: string; outage?: true }; isError: boolean };

// A session's own plan, as the todo gate uses it: the core holds one session's plan, so a delegate has a core of its own.
export interface Planner {
	readonly id: string;
	// Runs `fn` as one job of the core: the read, diff and writes of one todo call share their Kata reads, and nothing else of this core runs between them.
	batch<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	// One todo op through the core (`view` binds and reloads the plan first). Never throws: the result says `isError`.
	todo(op: string, params: Record<string, unknown>, job: Job, quiet?: boolean): Promise<TodoResult>;
	// The contents of the last list Kata accepted from this session.
	accepted(): string[];
	accept(contents: string[]): Promise<void>;
}

// What a lead knows of one of its child sessions. `record`: the lead tracks it as a delegate. `assignment`: it holds its Kata
// issue. `teammate`: the record's, and for a child the lead does not track the one a record would give it.
interface ChildState {
	readonly teammate: string;
	readonly record?: DelegateRecord;
	readonly assignment?: DelegateAssignment;
}

// One dsh lead session's core and what the adapter keeps for it. dsh runs a lead and its subagents in one process, so each lead
// has its own core and its own saved record (see host.ts SavedLead).
export interface Lead extends Planner {
	readonly core: KataCore;
	readonly directory: string;
	contextOf(sessionID: string): HostContext;
	// Settles once the core bound the session to its plan, or after READY_MS; never rejects.
	ready(): Promise<void>;
	child(sessionID: string): ChildState;
	delegatePlan(sessionID: string): Planner;
	// Reads a `subagent` call against the plan before it runs and keeps what it names reserved under the call's id until
	// `release` or the lead's turn ends. Returns the text of the refusal; rejects when Kata could not be asked.
	reserve(call: string, text: string): Promise<string | undefined>;
	release(call: string): void;
	// A child session the call `call` spawned began: it makes the child's record and takes what the call reserved.
	began(childID: string, spawn: { text: string; name?: string; description?: string; call: string }): Promise<void>;
	// The lead's turn ended: frees every reservation, drains pending closes and hands back exited delegates.
	settle(): Promise<void>;
	// The session went away (`agent/disposed`): it ends as a session that may be resumed. What the core must keep stays saved,
	// flagged as ended; with nothing left to keep its record is removed.
	end(): Promise<void>;
	// The plugin is going away while dsh keeps the session running (it loads again after a config edit or a reload): the session is
	// not ended, so its delegates and its plan carry on in the next instance, which takes it up as a resume. It is marked as ending, so
	// a start that finds no taker (dsh exited too) ends it.
	suspend(): Promise<void>;
	// The session came back (`agent/created` with `source: resume`): it is no ended session any more.
	revive(): Promise<void>;
}

interface LeadDeps {
	id: string;
	directory: string;
	settings: Settings;
	exec: KataExec;
	store: LeadStore;
	report: Reporter;
	// false: a saved session that ended is only being finished; it binds its plan without starting the session again.
	start: boolean;
	deliver(text: string): void;
	forget(): void;
	// The ids of the agents dsh runs now: a resumed lead takes back as running the delegates among them.
	live(): ReadonlySet<string>;
}

// A delegate that finished and will not run again keeps no accepted list in the lead's saved record. One that idles (a teammate, or one waiting for a follow-up) may run again and keeps it.
function pruneAccepted(saved: SavedLead, record: DelegateRecord) {
	if (record.exited && !record.isTeammate && !record.waiting) delete saved.accepted[record.id];
}

export function createLead(deps: LeadDeps): Lead {
	const { id, directory, store, report } = deps;
	const debug = report.debug;
	const saved: SavedLead = structuredClone(store.get(id) ?? { directory, entries: [], accepted: {} });
	const persist = () => store.put(id, structuredClone(saved));
	let gone = false;
	const log = entryLog({
		entries: saved.entries,
		save: async (entries: SavedEntry[]) => { if (gone) return; saved.entries = entries; await persist(); },
		debug: report.step("store"),
	});

	const records = new Map<string, DelegateRecord>();
	const delegates = recordStore(() => records, ctx => records.get(sessionIdOf(ctx) ?? ""), record => { records.set(record.id, record); pruneAccepted(saved, record); });
	const contextOf = (sessionID: string): HostContext =>
		hostContext({ cwd: directory, id: sessionID, entries: () => log.entries, delegate: sessionID === id ? undefined : sessionID });
	const plannerOf = (core: KataCore, sessionID: string): Planner => {
		const ctx = contextOf(sessionID);
		return {
			id: sessionID,
			batch: fn => core.todo.batch(ctx, fn),
			async todo(op, params, job, quiet) {
				const result = await core.todo.apply(ctx, op, params, job, quiet);
				return { text: todoText(result), kata: result.details.kata, isError: result.isError === true };
			},
			accepted: () => [...saved.accepted[sessionID] ?? []],
			// A save that fails costs a resume, never the todo call that already changed Kata.
			async accept(contents) { saved.accepted[sessionID] = contents; if (!gone) await persist().catch(report.step("store")); },
		};
	};
	const core = createKataCore({
		platform: nodePlatform,
		liveInbox: deps.start && deps.settings.liveInbox ? { spawn: spawnEvents, deliver: (text, done) => { deps.deliver(text); done(true); } } : undefined,
		// Attention ends at the session's end must survive dsh exiting, which does not wait for `agent/disposed`.
		detached: (file, args, options) => spawnDetached(file, args, options, error => report.step("attention start")(new Error(`Kata attention skipped: ${String(error)}`))),
		exec: (file, args, { ctx: _ctx, ...options }) => deps.exec(file, args, options),
		appendEntry: (type, data) => log.append(type, data),
		isMain: ctx => sessionIdOf(ctx) === id,
		delegateStore: delegates,
	}, {
		namespace: NAMESPACE,
		executable: deps.settings.executable,
		executableVars: EXECUTABLE_VARS,
		executableSetting: executableSettingOf("dsh"),
		debugFile: deps.settings.debugFile,
		env: deps.settings.env,
		settingsReport: () => ({ sources: deps.settings.sources, warnings: deps.settings.warnings }),
		attentionHarness: ATTENTION_HARNESS,
		sessionInbox: () => "dsh",
		autoStart: false,
		closeParent: "shutdown",
		wording: WORDING,
	});
	const ctx = contextOf(id);
	const planner = plannerOf(core, id);
	// The session's start binds the plan, reads the contract and the inbox ahead of the first prompt, and starts attention.
	const bound = (deps.start ? core.session.start(ctx, { live: deps.live() }) : planner.todo("view", {}, NO_JOB, true)).then(() => undefined, report.step("session start"));
	const ready = () => waitAtMost(bound, READY_MS, debug, nodePlatform).then(() => undefined);

	const reserved = new Set<string>();
	function release(call: string) {
		reserved.delete(call);
		core.delegates.release(call);
	}
	const releaseAll = () => { for (const call of [...reserved]) release(call); };

	return {
		...planner,
		core,
		directory,
		contextOf,
		ready,
		child(sessionID) {
			const record = records.get(sessionID);
			return { teammate: record?.teammate ?? teammateFor(sessionID, id), record, assignment: core.delegates.assignment(contextOf(sessionID)) };
		},
		delegatePlan: sessionID => plannerOf(core.delegate(sessionID), sessionID),
		reserve(call, text) {
			reserved.add(call);
			return core.todo.batch(ctx, job => core.delegates.reserve([text], call, job));
		},
		release,
		began: (childID, spawn) => core.delegates.start({ id: childID, sessionId: childID, archiveId: archiveId(NAMESPACE, childID), leadSessionId: id, ...spawn, untracked: false }, NO_JOB),
		async settle() {
			releaseAll();
			await bound;
			await core.session.settle(ctx);
			await log.settled();
		},
		async end() {
			releaseAll();
			await bound;
			try {
				// Marked as ending before the end runs: dsh exiting (or Kata going away) in the middle, the audit of a plan with every item
				// closed included, leaves a record the next start's sweep finishes.
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				const keep = await core.session.end(ctx, { resumable: true });
				await log.settled();
				if (keep) { saved.ended = true; delete saved.ending; await persist(); }
				else await store.delete(id);
			} finally {
				// Kept or not, this lead is done, even when a save failed: a resume, like the next start's sweep, builds a fresh one that starts its session.
				gone = true;
				log.freeze();
				deps.forget();
			}
		},
		async suspend() {
			releaseAll();
			await bound;
			try {
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				await core.session.shutdown(ctx, { kind: "reload", quiet: true });
				await log.settled();
			} finally {
				gone = true;
				log.freeze();
				deps.forget();
			}
		},
		async revive() {
			if (!saved.ended && !saved.ending) return;
			delete saved.ended;
			delete saved.ending;
			await persist();
		},
	};
}
