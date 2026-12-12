// Generated from core/attention.ts; edit there.
import type { AgentHook } from "./agent-hook";
import { locateDaemon, type Job, type Kata } from "./kata-cli";
import { kataWait, LIMITS } from "./limits";
import { ownedBy, META, sweepMarked, teammateOf, type KataIssue } from "./model";
import type { OwnerGuard, Platform } from "./platform";

// Session attention: Kata owns its semantics; the harness name only selects payload parsing and the session token. A main
// session's attention starts when it begins, follows the plan's explicit parent, and ends when the session switches or ends.

// What the core hands the attention of a session that starts: its id, the folder and ref its own start is for (`ref`, set only
// with an explicit KATA_REF), the host's folder and explicit ref (published to the shell as the host marker), and the plan's parent.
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
	kata: Kata;
	// Spawns a command that outlives the host's shutdown; absent: the ends run inside the shutdown's bounded work.
	detached?(file: string, args: string[], options: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }): void;
	owned(job: Job, ref: string, cwd: string): Promise<KataIssue>;
	// The teammates of a lead session's delegates, which a ticket the lead claimed may carry when its session ends and still be the lead's to end.
	delegateTeammates(leadSession: string): string[];
	log(error: unknown): void;
}

// Refs this session started attention for after it began (a ticket the lead claimed, named with `/todo ref` or marked with
// `kata meta set ... work.attention ok`, and the explicit parent a fork or resume restored), with the workspace and the attention
// sessions to end them under: this session's, and every earlier one that may still hold the ref because a start for a restored
// parent may not have applied. Each stays until the session ends or switches: Kata's end flags a ticket still on `ok`, and does
// nothing to a closed one. The `guard` is the owner and teammate the ticket had at its latest start, and the session that made that start; the end runs
// only while the ticket still has that owner and that teammate or a teammate of the delegates of a session holding the entry (see `claimedGuard`), so a ticket taken
// over or left unowned is left as it is.
type Owned = Pick<OwnerGuard, "show" | "owner"> & { teammate: string; lead: string };
// `harness`: the one the ref's start was made under, which its end is told.
type Entry = { cwd: string; sessions: Set<string>; guard: Owned; harness: string };
type Attended = Map<string, Entry>;
type Session = { id: string; harness?: string; hookOwnsRef: boolean; cwd: string; ref?: string; hostCwd: string; hostRef?: string; marker?: string; guard?: OwnerGuard; attended: Attended; starting: Map<string, number> };

const HOST_MARKER = "KATA_ATTENTION_HOST";

export function createAttention(deps: AttentionDeps) {
	const { kata, platform } = deps;
	// Fixed at creation for a host that knows its harness; a host that learns it after its start (`use`) begins without.
	let harness = deps.harness;
	// Kata's own hook writes attention for the host's ref (`KATA_REF`); this plugin writes it for every other ref it starts attention on.
	let hookOwnsRef = false;
	let current: Session | undefined;
	// The session a switch is replacing while the new one starts: its refs' ends wait behind that start, so a quit in the meantime ends them from here.
	let departing: Session | undefined;
	const launcher = `${deps.namespace}-${platform.pid}-${performance.timeOrigin}`;
	const env = () => ({ KATA_SESSION_ID: launcher });
	// Kata's CLI waits `KATA_HTTP_TIMEOUT` for a slow daemon; the fixed waits follow it.
	const wait = (limit: number) => kataWait(limit, platform.env.get("KATA_HTTP_TIMEOUT"));
	// A host without a process of its own (pid 0) names no host pid: Kata refuses a pid that is not positive. The session id and the launcher id (`KATA_SESSION_ID` in the child's environment) identify the attention.
	const args = (mode: "start" | "end", id: string, ref: string, named: string) =>
		["agent-hook", "attention-native", named, mode, "--session", id, ...platform.pid > 0 ? ["--host-pid", String(platform.pid)] : [], "--ref", ref];
	const ownerOf = (ref: string, cwd: string, issue: KataIssue) => ({ show: kata.argv(["show", ref], cwd), owner: issue.owner ?? "", teammate: teammateOf(issue) });
	const ownedOf = (ref: string, cwd: string, issue: KataIssue, lead: string): Owned => ({ ...ownerOf(ref, cwd, issue), lead });
	// The session's own ref keeps only the teammate it began with.
	const ownGuard = (ref: string, cwd: string, issue: KataIssue): OwnerGuard => { const { show, owner, teammate } = ownerOf(ref, cwd, issue); return { show, owner, teammates: [teammate] }; };
	// A claimed ticket may also carry a delegate's teammate, since the lead handing it to its own delegate still ends it. The delegates of every session the entry
	// belongs to count: the one that began attention, the ending one and each attention session a carry-over added.
	const claimedGuard = (session: Session, { guard: { show, owner, teammate, lead }, sessions }: Entry): OwnerGuard =>
		({ show, owner, teammates: [...new Set([teammate, ...[lead, session.id, ...sessions].flatMap(id => deps.delegateTeammates(id))])] });
	// The awaited counterpart of the detached script's check, through the same rule (`ownedBy`): a failed read ends nothing.
	const stillOwned = async (job: Job, ref: string, cwd: string, guard: OwnerGuard) => {
		try { return ownedBy((await kata.show(kata.fresh(job), ref, cwd, { timeout: wait(LIMITS.attentionEndHookMs) })).issue, guard); } catch (err) { deps.log(err); return false; }
	};
	const hook = (job: Job, mode: "start" | "end", sessionId: string, ref: string, cwd: string, named: string) =>
		kata.run(job, args(mode, sessionId, ref, named), cwd, { timeout: wait(mode === "start" ? LIMITS.attentionStartHookMs : LIMITS.attentionEndHookMs), env: env() });
	// A ref's attention start that has not finished: a shutdown leaves its end to the queue, behind that start, and ends every other ref at once.
	const starting = (session: Session, ref: string, by: 1 | -1) => {
		const count = (session.starting.get(ref) ?? 0) + by;
		if (count > 0) session.starting.set(ref, count); else session.starting.delete(ref);
	};
	const withdrawMarker = (session: Session) => {
		if (session.marker && platform.env.get(HOST_MARKER) === session.marker) platform.env.set(HOST_MARKER, undefined);
	};

	// Starts or ends the session's own ref, and for a start with a host ref publishes the marker omp's bash tool passes on.
	async function run(job: Job, mode: "start" | "end", session: Session) {
		const ref = session.ref;
		if (!ref || !session.harness || session.hookOwnsRef) return;
		try {
			// The native hook guards revisions, not the actor or teammate.
			session.guard = ownGuard(ref, session.cwd, await deps.owned(job, ref, session.cwd));
			await hook(job, mode, session.id, ref, session.cwd, session.harness);
			if (mode === "start" && session.hostRef && platform.pid > 0) {
				const daemon = await locateDaemon(kata.run, job, session.hostCwd, platform.env.get("KATA_HTTP_TIMEOUT"));
				if (daemon) {
					const identity = JSON.stringify({ ref: session.hostRef.trim(), daemon, cwd: session.hostCwd });
					platform.env.set(HOST_MARKER, session.marker = JSON.stringify({ pid: platform.pid, identity }));
				}
			}
		} catch (err) {
			deps.log(err);
		} finally {
			if (mode === "end") withdrawMarker(session);
		}
	}

	// Kata's end compares only the attention session stored on the issue, so a ticket handed to another owner or teammate is checked first (the read and the end are two calls). The refs are read in parallel, so a switch waits about one read, not one after another (it still makes one read per ref).
	async function endAttended(job: Job, session: Session) {
		await Promise.all([...session.attended].map(async ([ref, entry]) => {
			const { cwd, sessions } = entry;
			if (!(await stillOwned(job, ref, cwd, claimedGuard(session, entry)))) return;
			await Promise.all([...sessions].map(id => hook(job, "end", id, ref, cwd, entry.harness).catch(deps.log)));
		}));
		session.attended.clear();
	}

	// Spawns the end of every ref whose start has finished, this session's own ref included, and forgets it; a ref still starting is left for the end the queue runs.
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

	return {
		get enabled() { return !!harness; },
		get hookOwnsRef() { return hookOwnsRef; },

		// Turns attention on for `next`, or off (undefined). Takes effect for the next start, end or parent start; a session already attended keeps what it holds.
		use(next: string | undefined, ownsRef = false) { harness = next; hookOwnsRef = ownsRef; },

		// A main session starts: the session it replaces ends, then this one's attention starts. A session already attended does nothing.
		// `startParent` starts attention for the plan's explicit parent a restored session already has (see `startParent`).
		async enter(job: Job, next: AttentionStart, startParent: () => Promise<ParentStart>): Promise<void> {
			const previous = current;
			if (previous?.id === next.id) return;
			if (previous) { departing = previous; await run(job, "end", previous); previous.guard = undefined; }
			// Attention is off for this session (a status read that failed, or Kata's own hook): the session it replaces still ends under the harness it started with.
			if (!harness) {
				current = undefined;
				if (previous) { await endAttended(job, previous); departing = undefined; }
				return;
			}
			const session: Session = current = { id: next.id, harness, hookOwnsRef, cwd: next.cwd, ref: next.ref, hostCwd: next.hostCwd, hostRef: next.hostRef, attended: new Map(), starting: new Map() };
			// Both refs this step may start stay marked until its carry-over below is done.
			const marked = [session.ref, next.parent].filter((ref): ref is string => !!ref);
			for (const ref of marked) starting(session, ref, 1);
			await run(job, "start", session);
			// Refs the previous session holds under this session's own attention session (a switch back after a failed fork start) are this session's again.
			if (previous) for (const [ref, held] of previous.attended) {
				if (!held.sessions.delete(next.id)) continue;
				session.attended.set(ref, { cwd: held.cwd, sessions: new Set([next.id]), guard: held.guard, harness: held.harness });
				if (!held.sessions.size) previous.attended.delete(ref);
			}
			// A parent this session restored (a fork, or a resume of a ticket still `ok`) starts under the new attention session before the previous session's end runs: Kata keeps
			// the newest attention session, so that end then does nothing to it. When the start may not have applied, an earlier session may still hold the parent:
			// it is not ended here but carried with every attention session that may hold it, and the next start or the end of this session takes it over.
			const failed = (await startParent()) === "failed";
			if (previous && failed && next.parent && previous.attended.has(next.parent)) {
				const carried = previous.attended.get(next.parent)!;
				const held = session.attended.get(next.parent);
				if (held) for (const carriedId of carried.sessions) held.sessions.add(carriedId); else session.attended.set(next.parent, carried);
				previous.attended.delete(next.parent);
			}
			for (const ref of marked) starting(session, ref, -1);
			if (previous) { await endAttended(job, previous); departing = undefined; }
		},

		// Starts attention for the plan's explicit parent: "started" once the hook ran; "failed" when the start may not have applied (a failure, including a timeout after Kata wrote ok);
		// "skipped" when none was wanted or the issue's flag is left alone. Kata's start would reset any `stuck` or `needs-human` to ok, Kata's own session-ended flag included, so those issues
		// are skipped; `kata meta set <ref> work.attention ok` clears the flag and starts attention. A repeat start with the same attention session changes nothing.
		async startParent(job: Job, parent: string, cwd: string): Promise<ParentStart> {
			const session = current;
			if (!session?.harness) return "skipped";
			// Counted while it runs: a shutdown leaves this ref's end behind the start.
			starting(session, parent, 1);
			try {
				const issue = await deps.owned(job, parent, cwd);
				const flag = issue.metadata?.[META.attention];
				// Kata's start clears its own claim-expiry flag, so that state is no flag to leave alone.
				if (flag === "stuck" || (flag === "needs-human" && !sweepMarked(issue))) return "skipped";
				// Recorded first: a start that times out after Kata wrote ok must still be ended.
				const guard = ownedOf(parent, cwd, issue, session.id);
				const held = session.attended.get(parent) ?? { cwd, sessions: new Set<string>(), guard, harness: session.harness };
				held.guard = guard;
				held.sessions.add(session.id); session.attended.set(parent, held);
				await hook(job, "start", session.id, parent, cwd, session.harness);
				return "started";
			} catch (err) {
				deps.log(err);
				return "failed";
			} finally { starting(session, parent, -1); }
		},

		// A shutdown's first step, before it enters the queue: the detached ends of every ref whose start finished go at once, so a slow job
		// queued ahead (a turn end's drain) cannot delay them past the host's shutdown cap. A ref whose start is still running keeps its place:
		// its end waits behind it, so the marker it publishes is the one that is withdrawn.
		detachStarted() {
			if (!deps.detached) return;
			if (departing) { detach(departing); departing = undefined; }
			const held = current;
			if (held) { detach(held); if (!held.starting.size) current = undefined; }
		},

		// A shutdown's step inside the queue: takes the session (a bind queued ahead may have started attention since) and returns what is
		// left of its end to run once the plan's work is done. A host that detaches has spawned every end already.
		release(): (job: Job) => Promise<void> {
			const session = current;
			current = undefined;
			if (!session) return async () => {};
			if (deps.detached) { detach(session); return async () => {}; }
			return async job => { await run(job, "end", session); await endAttended(job, session); };
		},
	};
}
