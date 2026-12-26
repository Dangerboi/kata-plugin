// Generated from core/issue-guard.ts; edit there.
// Who may write to an issue: Kata's effective actor, the ownership check every plan write starts with, and the guarded metadata writes
// that keep a claim.
import { kataWait, LIMITS } from "./limits";
import { isKataCode, type Job, type Kata } from "./kata-cli";
import { isHandBackAttention, isPluginAttention } from "./delegate-text";
import { CLAIM_EXPIRED, digest, forAnyTeammate, hasLabel, heldBySession, META, NEEDS_REVIEW, revisionOf, nextRevision, ownWriteLanded, reviewLabelArgs, SESSION_KEY, sweepMarked, teammateOf, type KataIssue, type OwnedOptions } from "./model";
import type { CoreEnvName, Exec } from "./platform";
import { releaseTakesTeammate } from "./mcp";
import { isQualifiedRef, projectOf, sameRef } from "./refs";
import { handBackQuestionComment, ownership } from "./wording";

export class OwnershipRefused extends Error {
	constructor(readonly why: string, readonly advice = "") { super(`${why}; no work metadata was written.${advice ? ` ${advice}` : ""}`); }
}

// A refusal because the issue is held by one of this actor's other sessions or by a delegate: the claim is the actor's, and there is nothing for this session to keep.
export class HoldRefused extends OwnershipRefused {}

interface GuardSession {
	id: string | undefined;
	down: boolean;
	parent: string | undefined;
	ownSessions: readonly string[];
	teammate: string;
	// The teammate is the host's default, not one the user set: a claim of the same actor with no teammate still counts as this session's own.
	implicitTeammate?: boolean;
	// Whether a teammate is a name the host defaults a lead to (its host name, or that followed by `-<folder>-<session>`).
	defaultName?(name: string): boolean;
}

interface IssueGuardDeps {
	namespace: string;
	kata: Kata;
	exec: Exec;
	path: { resolve(...segments: string[]): string };
	debug(error: unknown): void;
	now(): number;
	setting(name: CoreEnvName): string | undefined;
	session(): GuardSession;
	isLead(job: Job): boolean;
	// A claim hint was given for this ticket (its qualified id).
	hinted(ref: string): void;
	// The plugin removed `ref`'s claim expiry.
	dropped(ref: string): void;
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
	// Ends the review a hand-back asked for: the question kept, then the label, the hand back's own flag and sentence, and its mark gone.
	// An issue with no hand-back is returned as it was. `ask`: false when the message is the lead's own block.
	endReview(job: Job, ref: string, issue: KataIssue, cwd: string, ask?: boolean): Promise<KataIssue>;
	localActor(): string | undefined;
	confirmed(session: string | undefined): string | undefined;
	// Who else holds an open issue, as `owned` reads it: another actor, or a teammate of this actor this session may not take over from. Nothing until Kata named the actor.
	elsewhere(issue: KataIssue, ref: string, ticket?: boolean): string | undefined;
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

	// The plan parent, explicit or automatic, is claimed and checked without a teammate, so several sessions can share one; only the plan's own items and tickets carry the session's.
	const parentRef = (ref: string, parent: string | undefined) => {
		const configured = setting("KATA_REF");
		return (!!parent && sameRef(parent, ref)) || (!!configured && sameRef(configured, ref));
	};
	// A lead whose teammate is the host's default, not one the user set, may take an item of another session of its actor whose hold is gone: the session marker (checked above) says who holds an item live, and a delegate's
	// keys say a delegate does. A default-shaped teammate of another session is accepted only on a plan item (it carries `todo.phase`) with no live `todo.session` (or one an explicit takeover takes), never on a ticket. Another session's default teammate on a released item, or none, is no bar; a teammate a user chose still is.
	const releasedItem = (i: KataIssue, takeover: boolean) => typeof i.metadata?.[META.phase] === "string" && (!i.metadata?.[SESSION_KEY] || takeover);
	// `ticket`: a ticket item skips the session marker check, so a plan task another session holds is not open to it here either.
	const sameTeammate = (i: KataIssue, o: { parental: boolean; teammate: string; implicit: boolean; takeover: boolean; ticket: boolean }) => o.parental || teammateOf(i) === o.teammate
		|| (((forAnyTeammate(i) && !(o.ticket && heldBySession(i, deps.session().ownSessions))) || (o.implicit && (!teammateOf(i) || (releasedItem(i, o.takeover) && !!deps.session().defaultName?.(teammateOf(i)))))) && !deps.delegates().heldBy(i.metadata));

	function elsewhere(issue: KataIssue, ref: string, ticket = false): string | undefined {
		const session = deps.session(), me = confirmed.get(session.id);
		if (!me || issue.status !== "open" || !issue.owner || deps.delegates().heldBy(issue.metadata)) return;
		if (issue.owner !== me) return issue.owner;
		if (!ticket && heldBySession(issue, session.ownSessions)) return;
		const parental = parentRef(ref, session.parent);
		if (sameTeammate(issue, { parental, teammate: parental ? "" : session.teammate, implicit: !!session.implicitTeammate, takeover: false, ticket })) return;
		return teammateOf(issue) ? `${issue.owner}/${teammateOf(issue)}` : issue.owner;
	}

	// Delegates share an actor, so an owned task requires both the actor and the teammate.
	async function owned(job: Job, ref: string, cwd: string, { mayClaim = false, allowClosed = false, revision, who, known, silent = false }: OwnedOptions = {}): Promise<KataIssue> {
		const delegates = deps.delegates(), session = deps.session(), lead = deps.isLead(job);
		const [shown, currentActor] = await Promise.all([known ?? kata.show(job, ref, cwd).then(out => out.issue), actor(job, cwd, ref)]);
		let issue: KataIssue = shown;
		if (revision !== undefined && issue.revision !== revision) throw new OwnershipRefused(ownership.changed(ref));
		if (!who?.delegate && lead && delegates.heldBy(issue.metadata)) {
			if (!(allowClosed && issue.status === "closed" && !delegates.holds(ref) && issue.owner === currentActor)) throw new HoldRefused(ownership.delegated(ref));
			await delegates.returnClosed(job, ref, cwd, issue, session.teammate);
			issue = (await kata.show(job, ref, cwd)).issue;
		}
		// An issue another actor owns is theirs whatever session mark it still carries: no takeover of that session gets past them.
		const holder = !who?.delegate && !who?.takeover && !who?.ticket && lead && !(issue.owner && issue.owner !== currentActor) ? heldBySession(issue, session.ownSessions) : undefined;
		if (holder) throw new HoldRefused(...ownership.held(ref, holder, deps.retryTakeover));
		const parental = lead && !who?.delegate && (!!who?.parent || parentRef(ref, session.parent));
		const teammate = parental ? "" : who?.teammate ?? session.teammate;
		if (issue.status !== "open" && !(allowClosed && issue.status === "closed")) throw new OwnershipRefused(ownership.closed(ref));
		const assignedTeammate = teammateOf(issue);
		// Another owner's name on an open ticket that has no teammate, or this session's, can be a page assignment the lead never claimed. Kata claims it from 0.27.0.
		const pageAssigned = (i: KataIssue) => i.status === "open" && !!i.owner && i.owner !== currentActor && (!teammateOf(i) || teammateOf(i) === teammate) && lead && !who?.delegate && releaseTakesTeammate(kata.release()?.version);
		const implicitLead = !who?.delegate && (!!who?.implicit || (!!session.implicitTeammate && lead && (!who?.teammate || who.teammate === session.teammate)));
		const fits = (i: KataIssue) => sameTeammate(i, { parental, teammate, implicit: implicitLead, takeover: !!who?.takeover, ticket: !!who?.ticket });
		// The hint is remembered (by the ticket's qualified ref) only when its text can reach the lead: a caller that swallows the refusal says `silent`.
		const hint = async (i: KataIssue) => {
			// A ticket Kata cannot qualify is not recorded (a bare entry could not be removed by its qualified ref), so the hint is then given without the claim being protected from adoption.
			const qualified = silent ? undefined : i.qualified_id || await kata.qualify(job, i, cwd, ref).catch(() => undefined);
			if (qualified && isQualifiedRef(qualified)) deps.hinted(qualified);
			return ownership.claimHint(ref, i.owner!, teammate && teammateOf(i) !== teammate ? { key: META.teammate, value: teammate } : undefined);
		};
		// Who else owns it, for a refusal whose claim hint does not already say so.
		const otherOwner = (i: KataIssue, advice: string) => !advice && i.owner !== currentActor ? i.owner : undefined;
		if (!fits(issue) && (issue.owner || assignedTeammate)) {
			const advice = pageAssigned(issue) ? await hint(issue) : "";
			throw new OwnershipRefused(ownership.teammate(ref, assignedTeammate, teammate, otherOwner(issue, advice)), advice);
		}
		const claimedNow = !issue.owner && mayClaim === true;
		if (claimedNow) {
			await kata.run(job, ["claim", ref, "--if-unowned"], cwd, parental ? { bare: true } : undefined);
			issue = (await kata.show(job, ref, cwd)).issue;
			if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || issue.owner !== currentActor) throw new OwnershipRefused(ownership.lost(ref, currentActor));
			if (teammate && !teammateOf(issue)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		}
		const unclaimed = mayClaim === "check" && !issue.owner;
		const heldNow = !who?.delegate && lead && delegates.heldBy(issue.metadata);
		if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || (!unclaimed && (issue.owner !== currentActor || !fits(issue))) || heldNow) {
			const advice = pageAssigned(issue) && !heldNow ? await hint(issue) : "";
			throw new (heldNow ? HoldRefused : OwnershipRefused)(ownership.notOwned(ref, currentActor, teammate, otherOwner(issue, advice)), advice);
		}
		if (!Number.isInteger(issue.revision) || issue.revision < 0) throw new OwnershipRefused(ownership.noRevision(ref));
		if (mayClaim === true && !parental && teammate && forAnyTeammate(issue)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		// An item another session of the actor left (its marks released, so no live hold) is this session's from now on: it takes the teammate over. Only a teammate the host defaulted is taken over; a user's stays.
		if (mayClaim === true && !parental && teammate && implicitLead && releasedItem(issue, !!who?.takeover) && teammateOf(issue) && teammateOf(issue) !== teammate) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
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
		deps.dropped(ref);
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
		if (!on) {
			const issue = await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision });
			// The hand-back's mark goes wherever its label does.
			if (issue.metadata?.[META.handedBack] !== undefined) await kata.run(job, ["meta", "unset", task.ref, META.handedBack], cwd);
		}
		await kata.run(job, reviewLabelArgs(task.ref, on), cwd);
		task.review = on;
	}

	async function flagForReview(job: Job, task: Reviewed, key: string, body: string, cwd: string, labelFailure?: (error: unknown) => never): Promise<void> {
		await kata.run(job, ["comment", task.ref, "--idempotency-key", key, "--body", body], cwd);
		const labelled = markReview(job, task, true, cwd);
		await (labelFailure ? labelled.catch(labelFailure) : labelled);
	}

	// Keeps in a comment the question on a handed-back item, whose review ends.
	async function keepQuestion(job: Job, ref: string, issue: KataIssue, cwd: string): Promise<void> {
		const asked = issue.metadata?.[META.attentionMsg];
		if (issue.metadata?.[META.handedBack] === undefined || typeof asked !== "string" || !asked || isPluginAttention(asked)) return;
		try { await kata.run(job, ["comment", ref, "--idempotency-key", `${deps.namespace}-handback-question:${digest(ref, asked)}`, "--body", handBackQuestionComment(asked)], cwd); }
		// The key is the question's: a mismatch is another teammate's copy of it, already kept.
		catch (error) { if (!isKataCode(error, "idempotency_mismatch")) throw error; }
	}

	async function endReview(job: Job, ref: string, issue: KataIssue, cwd: string, ask = true): Promise<KataIssue> {
		const sentence = isHandBackAttention(issue.metadata?.[META.attentionMsg]);
		if (issue.metadata?.[META.handedBack] === undefined && !sentence) return issue;
		if (ask) await keepQuestion(job, ref, issue, cwd);
		let current = issue;
		// A read of one issue may list its labels beside it, not on it.
		const labels = issue.labels ?? (await kata.show(job, ref, cwd)).labels;
		if (hasLabel({ labels }, NEEDS_REVIEW)) current = { ...issue, revision: revisionOf(await kata.run(job, reviewLabelArgs(ref, false), cwd), issue.revision) };
		if (sentence) {
			const flag = current.metadata?.[META.attention];
			if (flag === "needs-human" || flag === "stuck") current = await work(job, ref, META.attention, "ok", cwd, current);
			current = await work(job, ref, META.attentionMsg, undefined, cwd, current);
		}
		return work(job, ref, META.handedBack, undefined, cwd, current);
	}

	return {
		actor, whoami, work, markReview, flagForReview, endReview, owned, dropExpiry, recoverClaim, clearExpiryFlag, localActor,
		confirmed: id => confirmed.get(id), elsewhere,
	};
}
