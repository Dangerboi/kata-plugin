// Generated from core/plan-lead.ts; edit there.
import { NO_JOB, type Job } from "./kata-cli";
import { LIMITS } from "./limits";
import { waitAtMost, type ExecResult, type Platform } from "./platform";
import type { KataCore, TodoResult } from "./core-api";
import { hostContext } from "./host-session";
import type { HostContext, SavedEntry } from "./host-types";
import { archiveId } from "./settings";
import type { DelegateAssignment } from "./delegates";
import type { NativePhase } from "./native-mirror";

// How a host with one core per lead runs a Kata call: the core's `exec` without the context of the call.
export type KataExec = (file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string>; input?: string }) => Promise<ExecResult>;

// A session's own plan, as a host whose todo tool sends the whole list uses it: the core holds one session's plan, so a delegate has a core of its own and
// never shares the lead's.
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
	// The core's refusal of a change of this session's list (`todo.listRefusal`), run in the batch `job`.
	refusal(previous: NativePhase[], next: NativePhase[], job: Job): Promise<string | undefined>;
	// The items a list's start was held back for (see `applyList`); kept for the life of the lead, whichever call of the session asks.
	readonly unstarted: Set<string>;
}

// What a lead knows of one of its child sessions. `tracked`: the lead has a record of it as a delegate. `assignment` (ref, workspace,
// teammate, binding): it holds its Kata issue; an untracked delegate has a record and no assignment. `teammate`: the record's, and for a
// child the lead does not track the one a record would give it.
export interface PlanChild {
	readonly teammate: string;
	readonly tracked: boolean;
	readonly assignment?: DelegateAssignment;
}

// What a host with one core per lead session keeps of it besides its lifecycle: the planner of each of its sessions, the children it knows and
// the delegate spawns it reserves. `P`: what the host adds to a planner.
export interface PlanLead<P extends object = {}> extends Planner {
	readonly core: KataCore;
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
	// A run of a child session began: its first, for the call `call` of the lead, makes its record and takes what the call reserved; a later one goes on with the
	// record (see DelegateEvent `started`). `untracked`: it is never matched to an issue.
	began(sessionID: string, spawn: { text: string; name?: string; description?: string; call: string; untracked?: boolean }): Promise<void>;
	// The lead's turn ended: frees every reservation, drains pending closes and hands back exited delegates.
	settle(): Promise<void>;
}

// What a host gives the shared half of its lead: the core it built, and the log of entries the core's contexts read.
interface PlanLeadInit<P> {
	core: KataCore;
	id: string;
	directory: string;
	// The host's own session namespace, for the archive id of a child.
	namespace: string;
	platform: Platform;
	// The saved entries of the lead's session, read at each call.
	entries(): readonly SavedEntry[];
	// Resolves once the lead's saved entries are written.
	settled(): Promise<unknown>;
	debug(error: unknown): void;
	// What starts the session: it binds the plan before the first prompt. Default: a quiet `view` of the plan.
	start?(ctx: HostContext, planner: Planner): Promise<unknown>;
	// What the host adds to the planner of session `sessionID`.
	planner?(sessionID: string): P;
}

export function createPlanLead<P extends object = {}>(init: PlanLeadInit<P>): PlanLead<P> & P {
	const { core, id, directory, entries, settled, debug } = init;
	const contextOf = (sessionID: string): HostContext => hostContext({ cwd: directory, id: sessionID, entries, delegate: sessionID === id ? undefined : sessionID });
	const unstarted = new Map<string, Set<string>>();
	const plannerOf = (of: KataCore, sessionID: string): Planner & P => {
		const ctx = contextOf(sessionID);
		if (!unstarted.has(sessionID)) unstarted.set(sessionID, new Set());
		return {
			id: sessionID,
			unstarted: unstarted.get(sessionID)!,
			batch: fn => of.todo.batch(ctx, fn),
			todo: (op, params, job, quiet) => of.todo.apply(ctx, op, params, job, quiet),
			seen: content => of.todo.seen(content),
			refusal: (previous, next, job) => of.todo.listRefusal(ctx, previous, next, { within: job }),
			...init.planner?.(sessionID) as P,
		};
	};
	const ctx = contextOf(id);
	const planner = plannerOf(core, id);
	const bound = (init.start?.(ctx, planner) ?? planner.todo("view", {}, NO_JOB, true)).then(() => undefined, debug);
	return {
		...planner,
		core,
		ctx,
		bound,
		contextOf,
		ready: () => waitAtMost(bound, LIMITS.planReadyMs, debug, init.platform).then(() => undefined),
		child: sessionID => ({ teammate: core.delegates.teammateOf(sessionID, id), tracked: core.delegates.agent(sessionID) !== undefined, assignment: core.delegates.assignment(contextOf(sessionID)) }),
		delegatePlan: sessionID => plannerOf(core.delegate(sessionID), sessionID),
		reserve: (call, text) => core.todo.batch(ctx, job => core.delegates.reserve([text], call, job)),
		release: call => core.delegates.release(call),
		began: (sessionID, spawn) => core.delegates.start({ id: sessionID, sessionId: sessionID, archiveId: archiveId(init.namespace, sessionID), leadSessionId: id, ...spawn, untracked: spawn.untracked ?? false }, NO_JOB),
		async settle() {
			core.delegates.releaseAll();
			await bound;
			await core.session.settle(ctx);
			await settled();
		},
	};
}
