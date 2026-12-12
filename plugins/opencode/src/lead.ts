import { NO_JOB } from "../core/kata-cli";
import { executableSettingOf, waitAtMost } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { createKataCore, todoText, type Job, type KataCore, type PlanView } from "../core/kata-core";
import { sessionIdOf, type HostContext, type SavedEntry } from "../core/host-types";
import { entryLog, hostContext } from "../core/host-session";
import { archiveId } from "../core/model";
import { recordStore, teammateFor, type DelegateAssignment, type DelegateRecord } from "../core/delegates";
import type { SessionStorage } from "./saved";
import { EXECUTABLE_VARS, NAMESPACE, type Settings } from "./settings";
import type { KataExec } from "./spawn";
import { WORDING } from "./host-wording";

// How long a hook waits for a session's first binding to its plan before it carries on without the plan.
const READY_MS = 10_000;
// How long an end attempt waits for OpenCode to say what became of the lead's session; a later answer counts as unknown.
const FATE_MS = 10_000;

// What OpenCode says of a session: "gone" (it no longer holds it), "archived", "alive", or "unknown" when the read failed otherwise.
export type Fate = "alive" | "archived" | "gone" | "unknown";

export type TodoResult = { text: string; kata: Partial<PlanView> & { notice?: string }; isError: boolean };

// A session's own plan, as todowrite uses it: the core holds one session's plan, so a delegate has a core of its own and
// never shares the lead's.
export interface Planner {
	readonly id: string;
	// Runs `fn` as one job of the core (its `todo.batch`): the read, diff and writes of one tool call share their Kata reads, and
	// no other call, delegate event or timer of this core runs between them. `fn` passes the job it is given to every `todo` it makes.
	batch<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	// One todo op through the core (`view` binds and reloads the plan first). Never throws: the result says `isError`.
	// `job`: the batch the op runs in; without one it queues as a job of its own.
	todo(op: string, params: Record<string, unknown>, job: Job, quiet?: boolean): Promise<TodoResult>;
	// The `Kata:` line a refused done of the item named `content` carries: what the lead's shell ran that it could cite, or undefined.
	seen(content: string): string | undefined;
}

// What a lead knows of one of its child sessions. `record`: the lead tracks it as a delegate. `assignment` (ref, workspace,
// teammate, binding): it holds its Kata issue; an untracked delegate has a record and no assignment. `teammate`: the
// record's, and for a child the lead does not track the one a record would give it.
export interface Child {
	readonly teammate: string;
	readonly record?: DelegateRecord;
	readonly assignment?: DelegateAssignment;
}

// One lead session's core and everything the adapter keeps for it. OpenCode runs many sessions in one server process, so
// each lead has its own core and its own saved state. Modules call `core` directly with the context of the session a call is
// for; the lead keeps only what outlives a call: the session's lifecycle, its delegate records and its spawn reservations.
export interface Lead extends Planner {
	readonly core: KataCore;
	contextOf(sessionID: string): HostContext;
	// Settles once the core bound the session to its plan parent, or after READY_MS; never rejects.
	ready(): Promise<void>;

	child(sessionID: string): Child;
	// The plan of a delegate's session under its issue. The core refuses a todo for a delegate with no assigned issue.
	delegatePlan(sessionID: string): Planner;
	// Reads a `subagent` call against the plan before it runs, after any todowrite call still running, and keeps what it names
	// reserved under the call's id until `release`, the lead's turn ends or the session ends. Returns the text of the refusal
	// when the plan refuses the spawn; any other failure (Kata unusable) rejects, and the spawn runs unreserved: its delegate
	// is decided when it starts.
	reserve(call: string, text: string): Promise<string | undefined>;
	release(call: string): void;
	// A run of a child session began: its first, for the call `call` of the lead, makes its record and takes what the call
	// reserved; a later one goes on with the record (see DelegateEvent `started`). `untracked`: it is never matched to an issue.
	began(sessionID: string, spawn: { text: string; name?: string; description?: string; agent?: string; call: string; untracked: boolean }): Promise<void>;

	// The lead's turn ended: frees every reservation, drains pending closes and hands back exited delegates. Never closes the automatic parent.
	settle(): Promise<void>;
	// The session ended (deleted or archived): frees every reservation, drains, releases the tasks it holds (one whose close still waits keeps its hold), closes the automatic parent when its work is done.
	// With nothing left to keep it forgets its saved state and returns true. While the core says the session must be kept (see
	// `session.end`) it stays saved as an ended session and returns false; it ends again when its core saves a change and
	// OpenCode still says the session ended, and at the next setup.
	// `resumable`: false for a deleted session, which can never come back and so keeps only what it owes; an archived one also keeps open plan tasks.
	end(resumable?: boolean): Promise<boolean>;
	// What OpenCode says of the session now decides whether it ended. One it no longer holds ended, whether or not an instance saw
	// that, and is finished like `end()`. An archived one ended only when it is saved as an ended session: a session can run after
	// its archive, and then it is alive. An alive one is no ended session any more (unarchived, or its own hook ran), so nothing
	// finishes it. An unknown fate changes nothing.
	revive(fate: Fate): Promise<void>;
	// The plugin instance is going away but the session may resume: waits for an end in flight, drains what fits, keeps the rest saved; closes and releases nothing. Past the cleanup's deadline (`deps.abandoned`) no Kata call starts (one already running may still land), so what is left stays saved.
	suspend(): Promise<void>;
}

interface LeadDeps {
	id: string;
	directory: string;
	settings: Settings;
	exec: KataExec;
	// True once the host's cleanup deadline has passed: the lead's core starts no Kata call after that.
	abandoned(): boolean;
	storage: SessionStorage;
	entries?: SavedEntry[];
	debug(error: unknown): void;
	fate(): Promise<Fate>;
	forget(): void;
}

// Where the lead is in its life. `live`: `flagged` says whether storage records it as an ended session (unknown until read
// once). `owing`: it ended and the core says to keep it, so storage records it as ended; `changed`: its core saved a change
// since its last end's look at the core returned, so what it kept may be finished now. `ended`: forgotten, and nothing more is saved. `suspended`: the instance is going away.
type State = { kind: "live"; flagged?: boolean } | { kind: "owing"; changed: boolean } | { kind: "ended" } | { kind: "suspended" };

export function createLead(deps: LeadDeps): Lead {
	const { id, directory, storage, debug } = deps;
	let state: State = { kind: "live" };
	// A `kind` check the compiler does not narrow on, for code that awaits between checks.
	const is = (kind: State["kind"]) => state.kind === kind;
	const log = entryLog({ entries: deps.entries, save: entries => storage.saveEntries(id, entries), debug });
	function appendEntry(customType: string, data: unknown) {
		log.append(customType, data);
		if (state.kind === "owing") { state.changed = true; kick(); }
	}
	// One end attempt at a time; `again` covers it to the end. A change saved while its fate read is out is that read's to handle:
	// the end it leads to looks at the core then, and an unknown answer, which leads to none, runs the attempt once more. A change
	// saved after the read answered makes it run once more too.
	type Attempt = { looked: boolean; waiting: boolean; rerun: boolean };
	let again: Promise<void> = Promise.resolve(), attempt: Attempt | undefined;
	function kick() {
		if (attempt) { if (attempt.looked) attempt.rerun = true; else attempt.waiting = true; return; }
		const run: Attempt = attempt = { looked: false, waiting: false, rerun: true };
		again = (async () => {
			while (run.rerun) {
				run.looked = run.waiting = run.rerun = false;
				const fate = await endAgain(() => { run.looked = true; }).catch((error: unknown) => { debug(error); return undefined; });
				if (fate === "unknown" && run.waiting) run.rerun = true;
			}
			// Cleared in the step that found no rerun: a kick after it starts a new attempt.
			attempt = undefined;
		})();
	}

	const records = new Map<string, DelegateRecord>();
	const delegates = recordStore(() => records, ctx => records.get(sessionIdOf(ctx) ?? ""));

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
			seen: content => core.todo.seen(content),
		};
	};
	const core = createKataCore({
		platform: nodePlatform,
		exec: (file, args, { ctx, ...options }) => deps.exec(sessionIdOf(ctx) ?? id, file, args, options),
		appendEntry,
		delegateStore: delegates,
	}, {
		namespace: NAMESPACE,
		executable: deps.settings.executable,
		executableVars: EXECUTABLE_VARS,
		executableSetting: executableSettingOf("opencode"),
		debugFile: deps.settings.debugFile,
		env: deps.settings.env,
		settingsReport: () => ({ sources: deps.settings.sources, warnings: deps.settings.warnings }),
		autoStart: false,
		closeParent: "shutdown",
		abandoned: deps.abandoned,
		wording: WORDING,
	});
	const ctx = contextOf(id);
	const planner = plannerOf(core, id);

	const bound = planner.todo("view", {}, NO_JOB, true).then(() => undefined, debug);
	const ready = () => waitAtMost(bound, READY_MS, debug, nodePlatform).then(() => undefined);

	const reserved = new Set<string>();
	function release(call: string) {
		reserved.delete(call);
		core.delegates.release(call);
	}
	const releaseAll = () => { for (const call of Array.from(reserved)) release(call); };

	// One end at a time. A change saved after its look at the core returned may be one it did not see, so it ends once more.
	// What the core saves while it ends is taken as seen: the end's own state, and the jobs queued ahead of it.
	let ending: Promise<boolean> | undefined;
	let endingResumable = true;
	function end(resumable = true): Promise<boolean> {
		// A delete that arrives during a resumable end (an archived session that was ending again) must not keep the open plan tasks: it ends once more, non-resumable, unless that end forgot the session.
		if (ending && endingResumable && !resumable) return ending.then(forgotten => forgotten || end(false));
		return ending ??= (async () => {
			endingResumable = resumable;
			releaseAll();
			await bound;
			const keep = await core.session.end(ctx, { resumable });
			if (state.kind === "owing") state.changed = false;
			// Owing from here: a change saved during the awaits below ends the session again.
			if (keep && state.kind === "live") state = { kind: "owing", changed: false };
			await log.settled();
			if (keep) {
				await storage.setEnded(id, true);
				return false;
			}
			state = { kind: "ended" };
			log.freeze();
			for (const sessionID of records.keys()) await storage.clear(sessionID);
			await storage.clear(id);
			deps.forget();
			return true;
		})().finally(() => {
			ending = undefined;
			if (state.kind === "owing" && state.changed) kick();
		});
	}
	// What an ended lead kept may be finished now: it ends again, once OpenCode confirms its session is still ended. A
	// session that is back is no ended session any more. Not while the instance goes away: the next setup looks again.
	// `looked` runs once what decides the attempt is known: the fate read answered, or no read is needed (an end in flight
	// kicks again when it is done). Returns the fate read, if any; a read OpenCode does not answer within FATE_MS is unknown.
	async function endAgain(looked: () => void): Promise<Fate | undefined> {
		if (state.kind !== "owing" || !state.changed || ending) { looked(); return undefined; }
		const fate = await waitAtMost(deps.fate(), FATE_MS, debug, nodePlatform) ?? "unknown";
		looked();
		if (fate === "alive" || !is("suspended")) await revive(fate);
		return fate;
	}
	async function flagged(): Promise<boolean> {
		if (state.kind === "owing") return true;
		if (state.kind !== "live") return false;
		return state.flagged ??= await storage.ended(id);
	}
	async function revive(fate: Fate) {
		if (fate === "alive") await clearEnded();
		else if (fate === "gone") await end(false);
		else if (fate === "archived" && await flagged()) await end();
	}
	async function clearEnded() {
		if (state.kind === "ended" || (state.kind === "live" && state.flagged === false)) return;
		if (state.kind === "owing") state = { kind: "live" };
		if (await storage.ended(id)) await storage.setEnded(id, false);
		if (state.kind === "live") state.flagged = false;
	}

	return {
		...planner,
		core,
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
		began: (sessionID, spawn) => core.delegates.start({ id: sessionID, sessionId: sessionID, archiveId: archiveId(NAMESPACE, sessionID), leadSessionId: id, ...spawn }, NO_JOB),
		async settle() {
			releaseAll();
			await bound;
			await core.session.settle(ctx);
			await log.settled();
		},
		end,
		revive,
		async suspend() {
			state = { kind: "suspended" };
			core.session.halt();
			await ending?.catch(debug);
			await again;
			await bound;
			await core.session.shutdown(ctx, { kind: "reload", quiet: deps.abandoned() });
			await log.settled();
		},
	};
}
