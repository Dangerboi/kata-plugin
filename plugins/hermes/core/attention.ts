// Generated from core/attention.ts; edit there.
import type { AgentHook } from "./agent-hook";
import { OwnershipRefused } from "./issue-guard";
import { locateDaemon, outageOf, type Job, type Kata } from "./kata-cli";
import { kataWait, LIMITS } from "./limits";
import { ownedBy, META, SESSION_ENDED, sweepMarked, teammateOf, type KataIssue, type OwnedOptions } from "./model";
import type { OwnerGuard, Platform } from "./platform";

// Session attention: Kata owns its semantics; the harness name only selects payload parsing and the session token. A main
// session's attention starts when it begins, follows the plan's explicit parent, and ends when the session switches or ends.

type AttentionStart = { id: string; cwd: string; ref?: string; hostCwd: string; hostRef?: string; parent?: string };
export type ParentStart = "started" | "skipped" | "failed";
// Who writes a session's attention when the host decides it at the session's start: `harness` is the one Kata's hook is told (undefined: the host writes none), `read` what Kata's status said.
export type AttentionDecision = { harness?: string; hookOwnsRef?: boolean; read?: AgentHook };

interface AttentionDeps {
	// The harness name Kata's `agent-hook attention-native` is told; absent: no attention at all.
	harness?: string;
	// Names the launcher this process attends under (`<namespace>-<pid>-<start time>`), the same for every session it serves.
	namespace: string;
	executable: string;
	platform: Pick<Platform, "pid" | "env">;
	// Kata's own `KATA_HTTP_TIMEOUT`, when set: the one reading every Kata call of the core waits by.
	httpTimeout(): string | undefined;
	kata: Kata;
	// Spawns a command that outlives the host's shutdown; absent: the ends run inside the shutdown's bounded work.
	detached?(file: string, args: string[], options: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }): void;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	// The teammates of a lead session's delegates, which a ticket the lead claimed may carry when its session ends and still be the lead's to end.
	delegateTeammates(leadSession: string): string[];
	log(error: unknown): void;
}

// Refs attended after the session began (a ticket the lead claimed or marked `work.attention ok`, a restored parent), with the attention sessions to end them under.
// Kata's end flags a ticket still on `ok` and does nothing to a closed one. The end runs only while the ticket still has the `guard`'s owner and teammate
// (or a delegate's, see `claimedGuard`), so a ticket taken over or left unowned is left as it is.
type Owned = Pick<OwnerGuard, "show" | "owner"> & { teammate: string; lead: string };
type Entry = { cwd: string; sessions: Set<string>; guard: Owned; harness: string };
type Attended = Map<string, Entry>;
// Refs whose start failed on an outage or a timeout, with the retries Kata answered but did not take.
type Owed = Map<string, { cwd: string; tries: number }>;
// `entering`: its own starts are not known to be all made; an instance that is handed it like that makes them. `sent`: the start calls of each ref, which its ends wait for.
// `closed`: its host shut it down without a hand-over, so it publishes no host marker any more.
type Session = { id: string; harness?: string; hookOwnsRef: boolean; cwd: string; ref?: string; hostCwd: string; hostRef?: string; marker?: string; guard?: OwnerGuard; attended: Attended; owed: Owed; sent: Map<string, Promise<unknown>>; starting: Map<string, number>; kept?: boolean; entering?: boolean; closed?: boolean };
// A session's attention as one instance of the plugin hands it to the next in the same process.
export type KeptAttention = Session;

// One `attention-native` call for a host that writes the configured ref's attention from its own events, as Kata's hook would, rather than through `createAttention`. Kata keys the attention
// owner on the harness, a launch generation and `session`: `hostPid` names the host process for a plugin that runs inside it (Kata then reads its start time, as its in-process adapters do);
// `launcher` is the generation of a host whose hooks are processes of their own, so a start and an end in two processes agree. An inherited `KATA_SESSION_ID` (a Kata launcher's) wins over both.
// `ref`: the issue, for a host whose configured ref may differ from the `KATA_REF` Kata's hook and launcher read (OpenCode's `ref` option); absent: the configured ref.
// `generation`: the generation to run under, which wins over an inherited `KATA_SESSION_ID` and over `launcher`: a host that saved the generation of a start calls its end with it, whatever the environment says by then.
// `timeoutMs`: the most the call may wait, when that is less than its usual wait (a host cut off by its own deadline).
// `cwd`: the folder the call runs in (a short `ref` resolves there); absent: the event's.
export type NativeAttention = { harness: string; session: string; hostPid?: number; launcher?: string; ref?: string; generation?: string; cwd?: string; timeoutMs?: number };

const HOST_MARKER = "KATA_ATTENTION_HOST";
const RETRIES = 3;

// Kata's start clears its own claim-expiry flag, so that state is no flag to leave alone.
const flagged = (issue: KataIssue) => issue.metadata?.[META.attention] === "stuck" || (issue.metadata?.[META.attention] === "needs-human" && !sweepMarked(issue));
// A retry also restarts what an ended session flagged: that flag may be newer than the start it owes.
const flaggedForRetry = (issue: KataIssue) => flagged(issue) && !(issue.metadata?.[META.attention] === "needs-human" && issue.metadata[META.attentionMsg] === SESSION_ENDED);

export function createAttention(deps: AttentionDeps) {
	const { kata, platform } = deps;
	let harness = deps.harness;
	// Kata's own hook writes attention for the host's ref (`KATA_REF`); this plugin writes it for every other ref it starts attention on.
	let hookOwnsRef = false;
	let current: Session | undefined;
	let departing: Session | undefined;
	// `handOver` was called: the next instance ends what this one attends, and the jobs still queued here end nothing.
	let leaving = false;
	// The last `handOver` was: the next instance goes on without what is still queued here, which starts nothing more, as nothing would be sure to end it.
	let stopped = false;
	// The host is shutting down without a hand-over and `release` has not run yet: a session a queued bind makes meanwhile is closed from the start.
	let closing = false;
	const launcher = `${deps.namespace}-${platform.pid}-${performance.timeOrigin}`;
	const env = () => ({ KATA_SESSION_ID: launcher });
	// Kata's CLI waits `KATA_HTTP_TIMEOUT` for a slow daemon; the fixed waits follow it.
	const wait = (limit: number) => kataWait(limit, deps.httpTimeout());
	// A host without a process of its own (pid 0) names no host pid: Kata refuses a pid that is not positive.
	const args = (mode: "start" | "end", id: string, ref: string, named: string) =>
		["agent-hook", "attention-native", named, mode, "--session", id, ...platform.pid > 0 ? ["--host-pid", String(platform.pid)] : [], "--ref", ref];
	const ownerOf = (ref: string, cwd: string, issue: KataIssue) => ({ show: kata.argv(["show", ref], cwd), owner: issue.owner ?? "", teammate: teammateOf(issue) });
	const ownedOf = (ref: string, cwd: string, issue: KataIssue, lead: string): Owned => ({ ...ownerOf(ref, cwd, issue), lead });
	const ownGuard = (ref: string, cwd: string, issue: KataIssue): OwnerGuard => { const { show, owner, teammate } = ownerOf(ref, cwd, issue); return { show, owner, teammates: [teammate] }; };
	const claimedGuard = (session: Session, { guard: { show, owner, teammate, lead }, sessions }: Entry): OwnerGuard =>
		({ show, owner, teammates: [...new Set([teammate, ...[lead, session.id, ...sessions].flatMap(id => deps.delegateTeammates(id))])] });
	const stillOwned = async (job: Job, ref: string, cwd: string, guard: OwnerGuard) => {
		try { return ownedBy((await kata.show(kata.fresh(job), ref, cwd, { timeout: wait(LIMITS.attentionEndHookMs) })).issue, guard); } catch (err) { deps.log(err); return false; }
	};
	// The next instance's end must not overtake a start this one still has in flight; the start's own timeout bounds the wait.
	const hook = async (job: Job, { sent }: Session, mode: "start" | "end", sessionId: string, ref: string, cwd: string, named: string) => {
		if (mode === "end") await sent.get(ref);
		const call = kata.run(job, args(mode, sessionId, ref, named), cwd, { timeout: wait(mode === "start" ? LIMITS.attentionStartHookMs : LIMITS.attentionEndHookMs), env: env() });
		if (mode === "start") sent.set(ref, Promise.allSettled([sent.get(ref), call]));
		return call;
	};
	const owe = ({ owed }: Session, ref: string, cwd: string) => { if (!owed.has(ref)) owed.set(ref, { cwd, tries: 0 }); };
	// `read`: Kata answered the ownership read, so what failed is the start.
	const failedStart = (session: Session, ref: string, cwd: string, err: unknown, read: boolean) => {
		deps.log(err);
		if (err instanceof OwnershipRefused) return void session.owed.delete(ref);
		const debt = session.owed.get(ref);
		if (!debt) { if (outageOf(err)) owe(session, ref, cwd); return; }
		// An outage met by the read says nothing of the start: the debt lasts as long as the outage.
		if ((!read && outageOf(err)) || ++debt.tries < RETRIES) return;
		session.owed.delete(ref);
		deps.log(new Error(`the start of ${ref} is given up after ${RETRIES} retries`));
	};
	const starting = (session: Session, ref: string, by: 1 | -1) => {
		const count = (session.starting.get(ref) ?? 0) + by;
		if (count > 0) session.starting.set(ref, count); else session.starting.delete(ref);
	};
	const withdrawMarker = (session: Session) => {
		if (session.marker && platform.env.get(HOST_MARKER) === session.marker) platform.env.set(HOST_MARKER, undefined);
		session.marker = undefined;
	};

	// A start with a host ref publishes the marker omp's bash tool passes on.
	async function run(job: Job, mode: "start" | "end", session: Session, leaves?: (issue: KataIssue) => boolean, known?: KataIssue) {
		const ref = session.ref;
		if (!ref || !session.harness || session.hookOwnsRef) {
			// It may carry the marker of the session it took over.
			if (mode === "end") withdrawMarker(session);
			return;
		}
		let read = false;
		try {
			// The native hook guards revisions, not the actor or teammate.
			const issue = await deps.owned(job, ref, session.cwd, known && { known });
			read = true;
			session.guard = ownGuard(ref, session.cwd, issue);
			if (leaves?.(issue)) { session.owed.delete(ref); return; }
			if (mode === "start" && stopped) return;
			await hook(job, session, mode, session.id, ref, session.cwd, session.harness);
			if (mode === "start" && session.hostRef && platform.pid > 0) {
				const daemon = await locateDaemon(kata.run, job, session.hostCwd, deps.httpTimeout());
				if (daemon && !stopped && !session.closed) {
					const identity = JSON.stringify({ ref: session.hostRef.trim(), daemon, cwd: session.hostCwd });
					platform.env.set(HOST_MARKER, session.marker = JSON.stringify({ pid: platform.pid, identity }));
				}
			}
			if (mode === "start") session.owed.delete(ref);
		} catch (err) {
			if (mode === "start") failedStart(session, ref, session.cwd, err, read); else deps.log(err);
		} finally {
			if (mode === "end") withdrawMarker(session);
		}
	}

	// Kata's end compares only the attention session stored on the issue, so a ticket handed to another owner or teammate is checked first.
	async function endAttended(job: Job, session: Session) {
		await Promise.all([...session.attended].map(async ([ref, entry]) => {
			const { cwd, sessions } = entry;
			if (!(await stillOwned(job, ref, cwd, claimedGuard(session, entry)))) return;
			await Promise.all([...sessions].map(id => hook(job, session, "end", id, ref, cwd, entry.harness).catch(deps.log)));
		}));
		session.attended.clear();
	}

	function detach(session: Session) {
		const end = (id: string, ref: string, cwd: string, guard: OwnerGuard, named: string) => deps.detached!(deps.executable, kata.argv(args("end", id, ref, named), cwd), { cwd, env: env(), guard });
		const ownStarting = !!session.ref && session.starting.has(session.ref);
		if (session.ref && session.guard && session.harness && !ownStarting) { end(session.id, session.ref, session.cwd, session.guard, session.harness); session.guard = undefined; }
		for (const [ref, held] of session.attended) {
			if (session.starting.has(ref)) continue;
			const guard = claimedGuard(session, held);
			for (const id of held.sessions) end(id, ref, held.cwd, guard, held.harness);
			session.attended.delete(ref);
		}
		if (!ownStarting) withdrawMarker(session);
	}

	async function attend(job: Job, session: Session, parent: string, cwd: string, leaves: (issue: KataIssue) => boolean, known?: KataIssue): Promise<ParentStart> {
		starting(session, parent, 1);
		let read = false;
		try {
			const issue = await deps.owned(job, parent, cwd, known && { known });
			read = true;
			if (leaves(issue)) { session.owed.delete(parent); return "skipped"; }
			// Owed to the instance that goes on with the session.
			if (stopped) { owe(session, parent, cwd); return "skipped"; }
			// Recorded first: a start that times out after Kata wrote ok must still be ended.
			const guard = ownedOf(parent, cwd, issue, session.id);
			const held = session.attended.get(parent) ?? { cwd, sessions: new Set<string>(), guard, harness: session.harness! };
			held.guard = guard;
			held.sessions.add(session.id); session.attended.set(parent, held);
			await hook(job, session, "start", session.id, parent, cwd, session.harness!);
			session.owed.delete(parent);
			return "started";
		} catch (err) {
			failedStart(session, parent, cwd, err, read);
			return "failed";
		} finally { starting(session, parent, -1); }
	}

	return {
		get enabled() { return !!harness; },
		get hookOwnsRef() { return hookOwnsRef; },

		use(next: string | undefined, ownsRef = false) { harness = next; hookOwnsRef = ownsRef; },

		async enter(job: Job, next: AttentionStart, startParent: () => Promise<ParentStart>): Promise<void> {
			let previous = current;
			const same = previous?.id === next.id ? previous : undefined;
			// The same session after a reload: it goes on as it is, unless the hand-over cut off its own starts: it then takes over what it attends as a fork does, and makes them.
			if (same && !(same.entering && harness)) { if (!leaving) same.kept = false; return; }
			// A fork ends nothing: it takes what the source attends, and ends it with its own.
			const source = previous?.kept ? previous : undefined, kept = source?.attended;
			// The source's own start on its ref is ended too, by the fork: nothing else is left that would.
			if (kept && previous?.ref && previous.guard && previous.harness) {
				const { ref, cwd, guard: { show, owner, teammates }, id } = previous;
				const held = kept.get(ref) ?? { cwd, sessions: new Set<string>(), guard: { show, owner, teammate: teammates[0]!, lead: id }, harness: previous.harness };
				held.sessions.add(id);
				kept.set(ref, held);
			}
			if (kept) previous = undefined;
			if (previous) { departing = previous; await run(job, "end", previous); previous.guard = undefined; }
			if (!harness) {
				const forked = current;
				current = undefined;
				if (kept && forked && !leaving) { withdrawMarker(forked); await endAttended(job, forked); }
				if (previous) { await endAttended(job, previous); departing = undefined; }
				return;
			}
			const session: Session = current = { id: next.id, harness, hookOwnsRef, cwd: next.cwd, ref: next.ref, hostCwd: next.hostCwd, hostRef: next.hostRef, marker: kept && current?.marker, attended: kept ?? new Map(), owed: source?.owed ?? new Map(), sent: source?.sent ?? new Map(), starting: new Map(), entering: true, closed: closing };
			const marked = [session.ref, next.parent].filter((ref): ref is string => !!ref);
			for (const ref of marked) starting(session, ref, 1);
			await run(job, "start", session);
			if (previous) for (const [ref, held] of previous.attended) {
				if (!held.sessions.delete(next.id)) continue;
				session.attended.set(ref, { cwd: held.cwd, sessions: new Set([next.id]), guard: held.guard, harness: held.harness });
				if (!held.sessions.size) previous.attended.delete(ref);
			}
			// A restored parent starts under the new attention session before the previous end runs: Kata keeps the newest attention session, so that end then does nothing to it.
			// When the start may not have applied, the parent is carried with every attention session that may hold it.
			const failed = (await startParent()) === "failed";
			if (previous && failed && next.parent && previous.attended.has(next.parent)) {
				const carried = previous.attended.get(next.parent)!;
				const held = session.attended.get(next.parent);
				if (held) for (const carriedId of carried.sessions) held.sessions.add(carriedId); else session.attended.set(next.parent, carried);
				previous.attended.delete(next.parent);
			}
			for (const ref of marked) starting(session, ref, -1);
			if (!stopped) session.entering = false;
			if (previous) { await endAttended(job, previous); departing = undefined; }
		},

		// "failed" includes a timeout after Kata wrote ok. Kata's start would reset any `stuck` or `needs-human` to ok, Kata's own session-ended flag included, so those issues
		// are skipped; `kata meta set <ref> work.attention ok` clears the flag and starts attention. A repeat start with the same attention session changes nothing.
		async startParent(job: Job, parent: string, cwd: string): Promise<ParentStart> {
			const session = current;
			return session?.harness ? attend(job, session, parent, cwd, flagged) : "skipped";
		},

		// Whether a `retry` has anything to do.
		get owed() { return !stopped && !!current?.owed.size; },

		// Tries the starts that an outage lost again; the configured ref's goes with its host marker. Each begins with a short read, and the first that meets an outage ends the pass.
		async retry(job: Job): Promise<void> {
			const session = current;
			if (!session?.harness) return;
			for (const [ref, { cwd }] of [...session.owed]) {
				if (stopped) return;
				let issue: KataIssue;
				try {
					issue = (await kata.show(kata.fresh(job), ref, cwd, { timeout: wait(LIMITS.attentionEndHookMs) })).issue;
				} catch (err) {
					failedStart(session, ref, cwd, err, false);
					if (outageOf(err)) return;
					continue;
				}
				if (ref === session.ref && !session.hookOwnsRef) await run(job, "start", session, flaggedForRetry, issue);
				else await attend(job, session, ref, cwd, flaggedForRetry, issue);
			}
		},

		// Every host calls this as a shutdown begins. Without a hand-over the marker goes now: the end that comes later must not remove the same text, published by the next session.
		// Detached ends go at once too, so a slow queued job cannot delay them past the host's shutdown cap. A ref whose start is still running keeps its place.
		detachStarted() {
			if (!leaving) {
				closing = true;
				for (const session of [departing, current]) if (session) { session.closed = true; withdrawMarker(session); }
			}
			if (!deps.detached) return;
			if (departing) { detach(departing); departing = undefined; }
			const held = leaving ? undefined : current;
			if (held) { detach(held); if (!held.starting.size) current = undefined; }
		},

		// Nothing ends: the next instance takes the session as it is (`takeOver`). It stays `current` here, so a claim's step still queued starts its attention on the shared session,
		// until the `last` call, right before the next instance starts.
		handOver(last = false): KeptAttention | undefined {
			leaving = true;
			stopped ||= last;
			if (current) current.kept = true;
			return current;
		},

		takeOver(session: KeptAttention) { current = session; },

		release(): (job: Job) => Promise<void> {
			closing = false;
			if (leaving) return async () => {};
			const session = current;
			current = undefined;
			if (!session) return async () => {};
			if (deps.detached) { detach(session); return async () => {}; }
			return async job => { await run(job, "end", session); await endAttended(job, session); };
		},
	};
}
