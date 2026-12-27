// Generated from core/plan-lead.ts; edit there.
import { NO_JOB, type Job } from "./kata-cli";
import { LIMITS } from "./limits";
import { waitAtMost, type ExecResult, type Platform } from "./platform";
import type { KataCore, TodoResult } from "./core-api";
import { createKataCore } from "./kata-core";
import { recordStore } from "./delegates";
import { entryName } from "./saved-state";
import type { StoredDelegate } from "./delegate-record";
import type { HostSettings } from "./settings";
import type { ToolWording } from "./wording";
import { hostContext } from "./host-session";
import { sessionIdOf, type HostContext, type SavedEntry } from "./host-types";
import type { DelegateAssignment } from "./delegates";
import type { NativePhase } from "./native-mirror";

// How a host with one core per lead runs a Kata call: the core's `exec` without the context of the call.
export type KataExec = (file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string>; input?: string }) => Promise<ExecResult>;

// A session's own plan, as a host whose todo tool sends the whole list uses it: the core holds one session's plan, so a delegate has a core of its own and
// never shares the lead's.
// `held`: a resent in_progress starts nothing. `released`: the list sent a handed-back item pending, so its next in_progress starts it.
export type ListHold = "held" | "released";

export interface Planner {
	readonly id: string;
	// Runs `fn` as one job of the core (its `todo.batch`): the read, diff and writes of one tool call share their Kata reads, and
	// no other call, delegate event or timer of this core runs between them. `fn` passes the job it is given to every `todo` it makes.
	batch<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	// One todo op through the core (`view` binds and reloads the plan first). Never throws: the result says `failed`.
	// `job`: the batch the op runs in; without one it queues as a job of its own.
	todo(op: string, params: Record<string, unknown>, job: Job, quiet?: boolean): Promise<TodoResult>;
	// The `Kata:` line a refused done of the item named `content` carries: what the lead's shell ran that it could cite, or undefined.
	seen(content: string): string | undefined;
	// See `TodoApi.once`.
	once(key: string): boolean;
	// See `TodoApi.past`.
	past(): ReadonlyMap<string, boolean>;
	// The core's refusal of a change of this session's list (`todo.listRefusal`), run in the batch `job`.
	refusal(previous: NativePhase[], next: NativePhase[], job: Job): Promise<string | undefined>;
	// The list items whose start is held, by issue ref (see `applyList`); saved with the lead's entries, so a restart keeps them.
	readonly holds: ReadonlyMap<string, ListHold>;
	hold(ref: string, state: ListHold | undefined): void;
}

// What a lead knows of one of its child sessions. `tracked`: the lead has a record of it as a delegate. `assignment` (ref, workspace,
// teammate, binding): it holds its Kata issue; an untracked delegate has a record and no assignment.
export interface PlanChild {
	readonly tracked: boolean;
	readonly assignment?: DelegateAssignment;
}

// What a host with one core per lead session keeps of it besides its lifecycle: the planner of each of its sessions, the children it knows and
// the delegate spawns it reserves. `P`: what the host adds to a planner.
export interface PlanLead<P extends object = {}> extends Planner {
	readonly core: KataCore;
	// The delegate records of this lead's core, by session id.
	readonly records: ReadonlyMap<string, StoredDelegate>;
	readonly ctx: HostContext;
	contextOf(sessionID: string): HostContext;
	// Settles once the core bound the session to its plan parent, or after LIMITS.planReadyMs; never rejects.
	readonly bound: Promise<void>;
	ready(): Promise<void>;
	child(sessionID: string): PlanChild;
	// The plan of a delegate's session under its issue. The core refuses a todo for a delegate with no assigned issue.
	delegatePlan(sessionID: string): Planner & P;
	// Reads a `subagent` call against the plan before it runs, after any list call still running, and keeps what it names reserved under the call's id until
	// `release`, the lead's turn ends or the session ends. Returns the text of the refusal when the plan refuses the spawn; any other failure (Kata unusable)
	// rejects, and the spawn runs unreserved: its delegate is decided when it starts.
	reserve(call: string, text: string): Promise<string | undefined>;
	release(call: string): void;
	// A run of a child session began: its first, for the call `call` of the lead (none when the host cannot say which), makes its record and takes what the call reserved; a later one goes on with the
	// record (see DelegateEvent `started`). `untracked`: it is never matched to an issue.
	began(sessionID: string, spawn: { text: string; name?: string; description?: string; call?: string; untracked?: boolean }): Promise<void>;
	// A child that has a record began a turn no call of the lead started (see `Delegates.woken`).
	woken(sessionID: string): Promise<void>;
	// The lead's turn ended: frees every reservation, drains pending closes and hands back exited delegates.
	settle(): Promise<void>;
}

type CoreHost = Parameters<typeof createKataCore>[0];

// What a host gives its lead: how to run Kata and the host's own pieces of the core, which `createPlanLead` completes with the options every plan-list host shares
// (no auto start, the parent closing at shutdown) and the log of entries the core's contexts read.
interface PlanLeadInit<P> {
	id: string;
	directory: string;
	settings: HostSettings;
	// The plugin's version (the generated `version.ts` of its core folder).
	pluginVersion: string;
	// The oldest Kata the host works with, when newer than the shared minimum.
	minimumKata?: string;
	wording: ToolWording;
	exec: KataExec;
	// The host's own parts of the core: where entries are appended, the transcript of a context, detached processes and the live inbox.
	host: Pick<CoreHost, "appendEntry" | "transcript" | "detached" | "liveInbox" | "ends" | "leftBehind">;
	// true once the host's cleanup deadline has passed.
	abandoned?(): boolean;
	// Whether the lead's session had a life before this process (a resume): false only for a session the host knows starts empty. Absent: resumed.
	resumed?: boolean;
	// The session the lead's was forked from, on a host that names it.
	forkOf?: string;
	// A delegate record was stored or updated.
	recorded?(record: StoredDelegate): void;
	platform: Platform;
	// The saved entries of the lead's session, read at each call.
	entries(): readonly SavedEntry[];
	// Resolves once the lead's saved entries are written.
	settled(): Promise<unknown>;
	debug(error: unknown): void;
	// What starts the session: it binds the plan before the first prompt. Default: a quiet `view` of the plan.
	start?(ctx: HostContext, planner: Planner, core: KataCore): Promise<unknown>;
	// What the host adds to the planner of session `sessionID`.
	planner?(sessionID: string): P;
}

export function createPlanLead<P extends object = {}>(init: PlanLeadInit<P>): PlanLead<P> & P {
	const { id, directory, entries, settled, debug } = init;
	const records = new Map<string, StoredDelegate>();
	const core = createKataCore({
		...init.host,
		platform: init.platform,
		exec: (file, args, { ctx: _ctx, ...options }) => init.exec(file, args, options),
		delegateStore: recordStore(() => records, ctx => records.get(sessionIdOf(ctx) ?? ""), record => { records.set(record.id, record); init.recorded?.(record); }),
	}, {
		settings: init.settings,
		pluginVersion: init.pluginVersion,
		minimumKata: init.minimumKata,
		autoStart: false,
		resumed: init.resumed,
		closeParent: "shutdown",
		abandoned: init.abandoned,
		wording: init.wording,
	});
	const contextOf = (sessionID: string): HostContext => hostContext({ cwd: directory, id: sessionID, entries, delegate: sessionID === id ? undefined : sessionID, header: () => init.forkOf && sessionID === id ? { parentSession: init.forkOf } : undefined });
	const holdsEntry = entryName(init.settings.host, "list-holds");
	const savedHolds = [...entries()].reverse().find(entry => entry.customType === holdsEntry)?.data as Record<string, Record<string, ListHold>> | undefined;
	const holds = new Map(Object.entries(savedHolds ?? {}).map(([session, items]) => [session, new Map(Object.entries(items))]));
	const saveHolds = () => init.host.appendEntry(holdsEntry, Object.fromEntries([...holds].filter(([, items]) => items.size).map(([session, items]) => [session, Object.fromEntries(items)])));
	const plannerOf = (of: KataCore, sessionID: string): Planner & P => {
		const ctx = contextOf(sessionID);
		let mine = holds.get(sessionID);
		if (!mine) holds.set(sessionID, mine = new Map());
		return {
			id: sessionID,
			holds: mine,
			hold(ref, state) {
				if (mine.get(ref) === state) return;
				if (state) mine.set(ref, state); else mine.delete(ref);
				saveHolds();
			},
			batch: fn => of.todo.batch(ctx, fn),
			todo: (op, params, job, quiet) => op === "park" ? of.todo.park(ctx, params.task as string, { within: job }) : of.todo.apply(ctx, op, params, { within: job, quiet }),
			seen: content => of.todo.seen(content),
			past: () => of.todo.past(),
			once: key => of.todo.once(key),
			refusal: (previous, next, job) => of.todo.listRefusal(ctx, previous, next, { within: job }),
			...init.planner?.(sessionID) as P,
		};
	};
	const ctx = contextOf(id);
	const planner = plannerOf(core, id);
	const bound = (init.start?.(ctx, planner, core) ?? planner.todo("view", {}, NO_JOB, true)).then(() => undefined, debug);
	// A run that began may hand its item back again, which is then for the lead to review again: an earlier release of that item ends.
	function reviewAgain(sessionID: string) {
		const ref = core.delegates.agent(sessionID)?.ref;
		let ended = false;
		if (ref) for (const items of holds.values()) ended = items.delete(ref) || ended;
		if (ended) saveHolds();
	}
	return {
		...planner,
		core,
		records,
		ctx,
		bound,
		contextOf,
		ready: () => waitAtMost(bound, LIMITS.planReadyMs, debug, init.platform).then(() => undefined),
		child: sessionID => ({ tracked: core.delegates.agent(sessionID) !== undefined, assignment: core.delegates.assignment(contextOf(sessionID)) }),
		delegatePlan: sessionID => plannerOf(core.delegate(sessionID), sessionID),
		reserve: (call, text) => core.todo.batch(ctx, job => core.delegates.reserve([text], call, undefined, job)),
		release: call => core.delegates.release(call),
		async began(sessionID, spawn) {
			await core.delegates.start({ id: sessionID, sessionId: sessionID, leadSessionId: id, ...spawn, untracked: spawn.untracked ?? false });
			reviewAgain(sessionID);
		},
		async woken(sessionID) {
			await core.delegates.woken(sessionID);
			reviewAgain(sessionID);
		},
		async settle() {
			core.delegates.releaseAll();
			await bound;
			await core.session.settle(ctx);
			await settled();
		},
	};
}
