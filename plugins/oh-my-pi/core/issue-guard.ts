// Generated from core/issue-guard.ts; edit there.
// Who may write to an issue: Kata's effective actor, the ownership check every plan write starts with, and the guarded metadata writes
// that keep a claim.
import { kataWait, LIMITS } from "./limits";
import { KataError, type Job, type Kata } from "./kata-cli";
import { CLAIM_EXPIRED, heldBySession, META, nextRevision, ownWriteLanded, reviewLabelArgs, sweepMarked, teammateOf, type KataIssue, type OwnedOptions } from "./model";
import type { CoreEnvName, Exec } from "./platform";
import { projectOf } from "./refs";
import { claimPendingLine, ownership } from "./wording";

// The outcome of a pending claim is unknown: the message says so, and the cause keeps the exit-7 outage detection.
const pendingClaim = (ref: string, actor: string, cause: KataError) => new Error(claimPendingLine(ref, actor), { cause });

export class OwnershipRefused extends Error {
	constructor(readonly why: string, advice = "") { super(`${why}; no work metadata was written.${advice ? ` ${advice}` : ""}`); }
}

interface GuardSession {
	id: string | undefined;
	down: boolean;
	parent: string | undefined;
	ownSessions: readonly string[];
	teammate: string;
}

interface IssueGuardDeps {
	kata: Kata;
	exec: Exec;
	path: { resolve(...segments: string[]): string };
	debug(error: unknown): void;
	now(): number;
	setting(name: CoreEnvName): string | undefined;
	session(): GuardSession;
	isLead(job: Job): boolean;
	retryTakeover: string;
	delegates(): {
		heldBy(metadata: KataIssue["metadata"]): boolean;
		holds(ref: string): boolean;
		returnClosed(job: Job, ref: string, cwd: string, issue: KataIssue, teammate: string): Promise<unknown>;
		renewed(job: Job, ref: string, expiresOn: string): void;
	};
}

export type Reviewed = { ref: string; review?: boolean };

export interface IssueGuard {
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	whoami(job: Job, cwd: string): Promise<{ answered: boolean; actor?: string; source?: string }>;
	work(job: Job, ref: string, key: string, value: string | boolean | undefined, cwd: string, expected: KataIssue): Promise<KataIssue>;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	dropExpiry(job: Job, ref: string, cwd: string, shown?: KataIssue): Promise<KataIssue>;
	recoverClaim(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue>;
	clearExpiryFlag(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue>;
	markReview(job: Job, task: Reviewed, on: boolean, cwd: string, revision?: number): Promise<void>;
	flagForReview(job: Job, task: Reviewed, key: string, body: string, cwd: string, labelFailure?: (error: unknown) => never): Promise<void>;
	localActor(): string | undefined;
	confirmed(session: string | undefined): string | undefined;
}

export function createIssueGuard(deps: IssueGuardDeps): IssueGuard {
	const { kata, setting } = deps;

	// Kata's own order of the actor it falls back on.
	const localActor = () => setting("KATA_AUTHOR") || setting("USER");

	// Kata's effective actor for a ref comes from the author setting or the user, not from the issue. With no ref it is the actor
	// `kata whoami` names when the daemon does (token identity mode: the daemon ignores the client's actor); otherwise the author
	// setting or the user, else git's user name.
	const actors = new Map<string, Promise<string>>();
	const confirmed = new Map<string | undefined, string>();
	async function whoami(job: Job, cwd: string): Promise<{ answered: boolean; actor?: string; source?: string }> {
		if (deps.session().down) return { answered: false };
		try {
			const who = JSON.parse(await kata.run(job, ["whoami", "--json"], cwd, { timeout: kataWait(LIMITS.whoamiMs, setting("KATA_HTTP_TIMEOUT")) }));
			return { answered: true, source: typeof who?.source === "string" ? who.source : "", actor: who?.source === "daemon" && typeof who.actor === "string" && who.actor.trim() ? who.actor : undefined };
		} catch (error) { deps.debug(error); return { answered: false }; }
	}
	async function actor(job: Job, cwd: string, ref = deps.session().parent): Promise<string> {
		const id = deps.session().id;
		const key = [id, deps.path.resolve(cwd), ref ? projectOf(ref) : "", setting("KATA_AUTHOR")].join("\0");
		let known = actors.get(key);
		if (known) return known;
		if (!ref) {
			const named = (await whoami(job, cwd)).actor;
			if (named) {
				confirmed.set(id, named);
				actors.set(key, Promise.resolve(named));
				return named;
			}
			const author = localActor();
			if (author) return author;
		}
		const localKey = `${key}\0local`;
		known = actors.get(localKey);
		if (!known) {
			known = ref
				? kata.run(job, ["status", ref], cwd).then(out => {
					const status = JSON.parse(out);
					if (typeof status.actor !== "string" || !status.actor.trim()) throw new Error("Kata status returned no effective actor.");
					confirmed.set(id, status.actor);
					return status.actor as string;
				})
				: deps.exec("git", ["config", "user.name"], { cwd, timeout: LIMITS.gitUserMs }).then(result => result.code === 0 && result.stdout.trim() ? result.stdout.trim() : "anonymous");
			actors.set(localKey, known);
			known.catch(() => { if (actors.get(localKey) === known) actors.delete(localKey); });
		}
		return known;
	}

	// Any intervening assignment or metadata change invalidates the revision, including after close.
	async function work(job: Job, ref: string, key: string, value: string | boolean | undefined, cwd: string, expected: KataIssue): Promise<KataIssue> {
		const meta = expected.metadata ?? {};
		const exists = Object.hasOwn(meta, key);
		if ((!exists && value === undefined) || meta[key] === value) return expected;
		const args = value === undefined ? ["meta", "unset", ref, key] : ["meta", "set", ref, key, JSON.stringify(value)];
		args.push("--if-match", String(expected.revision));
		if (exists) args.push("--if-value", JSON.stringify(meta[key]), "--json-value");
		else args.push("--if-absent", "--json-value");
		await kata.run(job, args, cwd);
		const changed = { ...meta };
		if (value === undefined) delete changed[key];
		else changed[key] = value;
		return { ...expected, revision: nextRevision(expected), metadata: changed };
	}

	// Delegates share an actor, so an owned task requires both the actor and the teammate.
	async function owned(job: Job, ref: string, cwd: string, { mayClaim = false, allowClosed = false, revision, who, known }: OwnedOptions = {}): Promise<KataIssue> {
		const delegates = deps.delegates(), session = deps.session(), lead = deps.isLead(job);
		let issue: KataIssue = known ?? (await kata.show(job, ref, cwd)).issue;
		if (revision !== undefined && issue.revision !== revision) throw new OwnershipRefused(ownership.changed(ref));
		const currentActor = await actor(job, cwd, ref);
		if (!who?.delegate && lead && delegates.heldBy(issue.metadata)) {
			if (!(allowClosed && issue.status === "closed" && !delegates.holds(ref) && issue.owner === currentActor)) throw new OwnershipRefused(ownership.delegated(ref));
			await delegates.returnClosed(job, ref, cwd, issue, session.teammate);
			issue = (await kata.show(job, ref, cwd)).issue;
		}
		const holder = !who?.delegate && !who?.takeover && !who?.ticket && lead ? heldBySession(issue, session.ownSessions) : undefined;
		if (holder) throw new OwnershipRefused(...ownership.held(ref, holder, deps.retryTakeover));
		const teammate = who?.teammate ?? session.teammate;
		if (issue.status !== "open" && !(allowClosed && issue.status === "closed")) throw new OwnershipRefused(ownership.closed(ref));
		const assignedTeammate = teammateOf(issue);
		if (assignedTeammate !== teammate && (issue.owner || assignedTeammate)) throw new OwnershipRefused(ownership.teammate(ref, assignedTeammate, teammate));
		const claimedNow = !issue.owner && mayClaim === true;
		if (claimedNow) {
			let pending: KataError | undefined;
			try { await kata.run(job, ["claim", ref, "--if-unowned"], cwd); }
			catch (error) { if (!(error instanceof KataError && error.pending)) throw error; pending = error; }
			// A claim the hub may have taken is confirmed by a read: the actor owning the issue means it landed.
			if (pending) {
				try { issue = (await kata.show(job, ref, cwd)).issue; } catch { throw pendingClaim(ref, currentActor, pending); }
				if (issue.owner !== currentActor) throw pendingClaim(ref, currentActor, pending);
			} else issue = (await kata.show(job, ref, cwd)).issue;
			if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || issue.owner !== currentActor) throw new OwnershipRefused(ownership.lost(ref, currentActor));
			if (teammate && !teammateOf(issue)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		}
		const unclaimed = mayClaim === "check" && !issue.owner;
		if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || (!unclaimed && (issue.owner !== currentActor || teammateOf(issue) !== teammate)) ||
			(!who?.delegate && lead && delegates.heldBy(issue.metadata))) {
			throw new OwnershipRefused(ownership.notOwned(ref, currentActor, teammate));
		}
		if (!Number.isInteger(issue.revision) || issue.revision < 0) throw new OwnershipRefused(ownership.noRevision(ref));
		if (mayClaim === true) issue = await keepClaim(job, ref, cwd, issue, claimedNow);
		return issue;
	}

	// The plugin drops a claim's expiry so Kata's sweep never takes the claim back. `assign` has no `--if-match` and no owner guard,
	// so it writes first and a change since the read is only caught after its own write. A parent left to lapse is recovered by the
	// agent's own `kata claim` of it, through the hook, on hosts that feed it; a ticket, by its next claim.
	async function dropExpiry(job: Job, ref: string, cwd: string, shown?: KataIssue): Promise<KataIssue> {
		let issue = shown ?? (await kata.show(job, ref, cwd)).issue;
		if (issue.status !== "open" || !issue.owner || !issue.assignment_expires_on) return issue;
		const insideMargin = () => !(Date.parse(issue.assignment_expires_on!) - deps.now() >= LIMITS.claimDropMarginMs);
		if (insideMargin()) return issue;
		const me = await actor(job, cwd, ref);
		if (shown) {
			if (issue.owner !== me) return issue;
			issue = (await kata.show(kata.fresh(job), ref, cwd)).issue;
			const heldState = (i: KataIssue) => JSON.stringify([i.status, i.owner, Object.entries(i.metadata ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
			if (heldState(issue) !== heldState(shown)) throw new OwnershipRefused(ownership.expiryChanged(ref));
		}
		if (issue.status !== "open" || issue.owner !== me || !issue.assignment_expires_on || insideMargin()) return issue;
		const out: { issue: KataIssue } = JSON.parse(await kata.run(job, ["assign", ref, me], cwd));
		if (out.issue.status !== "open" || !ownWriteLanded(out.issue, me, issue)) throw new OwnershipRefused(ownership.claimChanged(ref));
		deps.delegates().renewed(job, ref, issue.assignment_expires_on);
		return out.issue;
	}

	// A claim the sweep took back flags its issue `needs-human` with a fixed message; claimed again, the issue is under
	// way again, as in Kata's own attention start.
	async function keepClaim(job: Job, ref: string, cwd: string, issue: KataIssue, recover: boolean): Promise<KataIssue> {
		issue = await dropExpiry(job, ref, cwd, issue);
		return recover ? recoverClaim(job, ref, cwd, issue) : issue;
	}

	const recoverClaim = (job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue> =>
		issue.status === "open" && sweepMarked(issue) ? clearExpiryFlag(job, ref, cwd, issue) : Promise.resolve(issue);

	async function clearExpiryFlag(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue> {
		issue = await work(job, ref, META.attention, "ok", cwd, issue);
		return issue.metadata?.[META.attentionMsg] === CLAIM_EXPIRED ? work(job, ref, META.attentionMsg, undefined, cwd, issue) : issue;
	}

	async function markReview(job: Job, task: Reviewed, on: boolean, cwd: string, revision?: number): Promise<void> {
		if (!on) await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision });
		await kata.run(job, reviewLabelArgs(task.ref, on), cwd);
		task.review = on;
	}

	async function flagForReview(job: Job, task: Reviewed, key: string, body: string, cwd: string, labelFailure?: (error: unknown) => never): Promise<void> {
		await kata.run(job, ["comment", task.ref, "--idempotency-key", key, "--body", body], cwd);
		const labelled = markReview(job, task, true, cwd);
		await (labelFailure ? labelled.catch(labelFailure) : labelled);
	}

	return {
		actor, whoami, work, markReview, flagForReview, owned, dropExpiry, recoverClaim, clearExpiryFlag, localActor,
		confirmed: id => confirmed.get(id),
	};
}
