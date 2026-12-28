// Generated from core/issue-guard.ts; edit there.
// Who may write to an issue: Kata's effective actor, the ownership check every plan write starts with, and the guarded metadata writes
// that keep a claim.
import { kataWait, LIMITS } from "./limits";
import { isKataCode, type Job, type Kata } from "./kata-cli";
import { isHandBackAttention, isPluginAttention } from "./delegate-text";
import { CLAIM_EXPIRED, digest, forAnyTeammate, hasLabel, heldBySession, META, NEEDS_REVIEW, revisionOf, nextRevision, ownWriteLanded, reviewLabelArgs, SESSION_KEY, sweepMarked, teammateOf, waitRecord, type KataIssue, type OwnedOptions } from "./model";
import type { ClaimLedger, ClaimTtl, SeenClaim, TimedClaim } from "./claim-ledger";
import { switchValue } from "./platform";
import type { CoreEnvName, Exec } from "./platform";
import { isQualifiedRef, projectOf, sameRef } from "./refs";
import { claimClosedRefusal, claimLapsedRefusal, handBackQuestionComment, ownership } from "./wording";

export class OwnershipRefused extends Error {
	constructor(readonly why: string, readonly advice = "") { super(`${why}; no work metadata was written.${advice ? ` ${advice}` : ""}`); }
}

// A refusal because the issue is held by one of this actor's other sessions or by a delegate: the claim is the actor's, and there is nothing for this session to keep.
export class HoldRefused extends OwnershipRefused {}

// The claim of the issue was timed and this session no longer holds it: nothing is written there, and only a new claim of the worker's brings it back.
export class LapsedRefused extends OwnershipRefused {
	// `closed`: somebody else closed the issue since, so there is nothing to claim.
	constructor(ref: string, closed = false) { super(closed ? claimClosedRefusal(ref) : claimLapsedRefusal(ref)); }
}

// The states of the mark a session keeps in its claim ledger (see `./claim-ledger`) of a timed claim it takes on. A mark is in one of four
// states; no mark is the fourth.
// - held (`held`): it has a deadline, the last one seen in `expires`; a proven claim not read yet has none.
// - lapsed (`lapsed`, `held`): it expired or changed hands, and that was acted on.
// - retaken (`stale`): held again after a lapse, and what the dead claim left on the issue is still to come off. `held` while it has a deadline.
//
// A read (`observe`) by state and by what it shows. "ours": this actor, no deadline or one ahead; "past": this actor, deadline past;
// "not ours": another owner or none.
//   state    ours                            past / not ours                 closed, by anyone
//   none     held if it has a deadline       past: lapsed. not ours: none    none
//   held     held (none without deadline)    lapsed                          none (lapsed line if another closed it)
//   lapsed   retaken                         lapsed                          none
//   retaken  retaken                         lapsed; not ours without a      none
//                                            deadline: none
// A held claim that "ours" shows with another deadline than the one saved was renewed, or lapsed and claimed again. The last claim seen
// since says when it was made (the new deadline less its TTL, both by Kata's clock):
// - lapsed (retaken, and what was owed under it is dropped): that claim was made at or after the saved deadline; without one, Kata's sweep
//   flagged the issue. Either way also when the issue names another actor's timed claim.
// - renewed: that claim was made before the saved deadline.
// - unknown: neither says. Once the saved deadline is past, what was owed is dropped, and nothing else.
// Other events: a claim seen (`claimed`) makes a held mark when proven; a release or a close of the worker's or the plugin's own, and a
// deleted issue, remove the mark; the marks coming off a retaken claim make it held or none (`claimMarks`); a rename rekeys it.
// Whether an issue is out of `me`'s hands by what a claim with a deadline says: another owner, none, or a deadline that is past.
export const claimLost = (issue: Pick<KataIssue, "owner" | "assignment_expires_on">, me: string, now: number): boolean =>
	issue.owner !== me || (!!issue.assignment_expires_on && !(Date.parse(issue.assignment_expires_on) > now));
// What a lapse found: the claim is held again already (`held`), a PR wait went with it (`waited`), the issue is closed (`closed`). `unknown`:
// nothing shows whether it was renewed or lapsed, so only what was owed goes.
export type Lapse = { held: boolean; waited: boolean; closed: boolean; unknown?: true };
// What the user's own claim of a lapsed issue came to: claimed, or `owner` holds it.
export type Reclaimed = { claimed?: true; owner?: string };
export type LapseEnd = "claimed" | "released" | "closed";

const LINK_FLAGS: ReadonlySet<string | undefined> = new Set(["--parent", "--blocked-by", "--blocks", "--remove-blocked-by", "--remove-blocks", "--related"]);
const after = (args: readonly string[], flags: ReadonlySet<string | undefined>) => args.filter((_, i) => flags.has(args[i - 1]));
// The issues a Kata call writes to; none for a read.
function writtenRefs(args: readonly string[]): (string | undefined)[] {
	const [verb, sub] = args;
	switch (verb) {
		case "comment": case "claim": case "unassign": case "assign": case "close": case "reopen": case "notify": return [sub];
		case "label": case "meta": return sub === "add" || sub === "rm" || sub === "set" || sub === "unset" ? [args[2]] : [];
		case "checklist": return sub === "show" ? [] : [args[2]];
		case "edit": return [sub, ...after(args, LINK_FLAGS)];
		case "create": return after(args, LINK_FLAGS);
		case "docbank": return args[2] === "link" ? [args[3]] : [];
		case "agent-hook": return sub === "attention-native" ? after(args, new Set(["--ref"])) : [];
		default: return [];
	}
}
const prWait = (wait: string | undefined) => { const record = wait === undefined ? undefined : waitRecord({ [META.wait]: wait }); return !!record && record.kind !== "block"; };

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
	claims: ClaimLedger;
	// A timed claim of `ref` lapsed: what was owed under it goes.
	lapsed(ref: string, lapse: Lapse): void;
	// A lapse of `ref` is over: it is claimed again, the worker released it, or it is closed.
	over(ref: string, how: LapseEnd): void;
	// Ends the wait a lapse dropped, once the issue is held again.
	resumed(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue>;
	delegates(): {
		heldBy(metadata: KataIssue["metadata"]): boolean;
		holds(ref: string): boolean;
		returnClosed(job: Job, ref: string, cwd: string, issue: KataIssue, teammate: string): Promise<unknown>;
		renewed(job: Job, ref: string, expiresOn: string): void;
		// Whether a delegate the session still runs, or left running, has its marks on this issue. `ownLapse`: this session's own claim of it
		// lapsed or was released, so a host that lists no running child counts its marks as one's until that child's end shows it gone.
		liveOn(issue: KataIssue, ownGap: boolean): boolean;
		// The claims of `ref` the delegates made since this was last asked.
		takeClaims(ref: string): SeenClaim[];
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
	// Whether `KATA_KEEP_CLAIM_EXPIRY` is on. Everything below does nothing while it is off.
	keepsExpiry(): boolean;
	// The worker ran a claim of `ref`. `proven`: the command shows it succeeded. `ttl`: the claim asked for a deadline.
	claimed(ref: string, proven: boolean, ttl?: ClaimTtl): void;
	// The worker released or assigned `ref`, or closed it (`closed`): the claim is over, and nothing of it is kept.
	released(ref: string, closed?: boolean): void;
	// The user's own `/todo ref` or takeover claims a lapsed issue again: an unowned one, or this actor's past its deadline. A claim that fails
	// rejects and leaves the lapse. `bare`: a plan parent, claimed without a teammate. Undefined: no claim of `ref` lapsed.
	reclaim(job: Job, ref: string, cwd: string, bare: boolean): Promise<Reclaimed | undefined>;
	// Whether the timed claim of `ref` lapsed, by `issue` or a read of this operation. A read that fails rejects: it is no lapse.
	gone(job: Job, ref: string, cwd: string, issue?: KataIssue, timeout?: number): Promise<boolean>;
	// `gone` as a refusal, for a change that may not be made once it did.
	refuseGone(job: Job, ref: string, cwd: string, timeout?: number): Promise<void>;
	// Whether the timed claim of `ref` is marked lapsed, by the reads so far. No read, no change.
	lapsed(ref: string): boolean;
	// Whether the PR wait on `ref` was left by a claim that has since lapsed, so no merge may close on it.
	waitDropped(job: Job, ref: string, cwd: string): Promise<boolean>;
	// Refuses a Kata write to an issue whose timed claim lapsed (see `KataEnv.guard`), its read within the write's own `timeout`.
	// Answers what to take in once the write landed.
	guardWrite(job: Job, args: readonly string[], cwd: string, timeout?: number): Promise<(() => void) | undefined>;
}

export function createIssueGuard(deps: IssueGuardDeps): IssueGuard {
	const { kata, setting, claims } = deps;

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

	const keepsExpiry = () => switchValue(setting("KATA_KEEP_CLAIM_EXPIRY")) === true;
	// Only once this session has claimed an issue again after its release are its marks left over: without that, another session's of the same
	// actor may be what holds it. So an owner seen before such a claim ends what was seen freed.
	function noteOwner(ref: string, issue: KataIssue, me: string): void {
		if (issue.owner) claims.noteOwned(ref);
		else if (issue.metadata?.[META.timedBy] === me) claims.noteFreed(ref);
	}
	const past = (at: string | null | undefined) => !!at && !(Date.parse(at) > deps.now());
	const find = (ref: string) => claims.find(ref);
	function keep(key: string, mark: TimedClaim, old: [string, TimedClaim] | undefined): void {
		const kept = mark.held || mark.stale || !!mark.dropped;
		if (old && (!kept || old[0] !== key)) claims.set(old[0], undefined);
		if (kept) claims.set(key, mark);
	}
	function released(ref: string, closed = false): void {
		const key = !keepsExpiry() ? undefined : closed ? claims.release(ref) : claims.letGo(ref, deps.now());
		if (key) deps.over(key, closed ? "closed" : "released");
	}

	// Takes in what a successful read shows of a timed claim by the table of `TimedClaim`, and answers the refusal of writes: it lapsed.
	// `asked`: when the read of `issue` began, if the caller knows.
	function observe(ref: string, issue: KataIssue, me: string, asked?: number): LapsedRefused | undefined {
		if (!keepsExpiry()) return;
		for (const claim of deps.delegates().takeClaims(ref)) claims.saw(claim);
		const claim = claims.seenOf(ref), ttl = claim?.ttl;
		const mine = issue.owner === me, expires = mine ? issue.assignment_expires_on ?? undefined : undefined;
		const found = find(ref), key = isQualifiedRef(ref) ? ref : found?.[0] ?? ref;
		const mark: TimedClaim = { ...found?.[1] };
		// A read already under way when the claim was made does not show it: the claim is kept for the read that does.
		if (claim && ((!!expires && !!mark.expires && mark.expires !== expires) || (asked !== undefined && claim.at <= asked))) claims.forgetSeen(ref);
		if (issue.status === "closed") {
			if (!found) return;
			// Closed by somebody else while the claim was held: what is owed under it may not go on their issue.
			const lost = !mine && !!mark.held && !mark.lapsed;
			claims.release(found[0]);
			deps.over(found[0], "closed");
			if (!lost) return;
			deps.lapsed(key, { held: false, waited: prWait(mark.wait), closed: true });
			return new LapsedRefused(ref, true);
		}
		if (!found && !expires) return;
		const wait = typeof issue.metadata?.[META.wait] === "string" ? issue.metadata[META.wait] as string : undefined;
		if (mine && !past(expires)) {
			let relapsed = false, unknown = false;
			if (!mark.lapsed && mark.held && mark.expires && mark.expires !== expires) {
				const madeAt = typeof ttl === "number" && expires ? Date.parse(expires) - ttl * 1000 : undefined;
				const renewed = madeAt !== undefined && madeAt < Date.parse(mark.expires);
				const by = issue.metadata?.[META.timedBy];
				relapsed = (typeof by === "string" && by !== me) || (madeAt === undefined ? sweepMarked(issue) : !renewed);
				unknown = !relapsed && !renewed && past(mark.expires);
			}
			const again = !!mark.lapsed;
			if (again || relapsed) { delete mark.lapsed; delete mark.told; mark.stale = true; }
			if (expires) { mark.held = true; mark.expires = expires; }
			else { delete mark.held; delete mark.expires; }
			const dropping = relapsed || unknown;
			if (dropping && prWait(mark.wait)) mark.dropped = mark.wait;
			if (wait === undefined || wait === mark.dropped) delete mark.wait; else mark.wait = wait;
			keep(key, mark, found);
			if (again) deps.over(key, "claimed");
			if (dropping) deps.lapsed(key, { held: true, waited: prWait(mark.dropped), closed: false, ...(unknown ? { unknown: true } : {}) });
			return;
		}
		if (mark.lapsed) {
			keep(key, { ...mark, held: true }, found);
			return new LapsedRefused(ref);
		}
		// A claim taken again with no deadline and handed on since was not timed: nothing lapses.
		if (found && !mark.held && !expires) {
			keep(found[0], {}, found);
			return;
		}
		const waited = mine ? mark.wait ?? wait : mark.wait;
		if (prWait(waited)) mark.dropped = waited;
		delete mark.wait;
		delete mark.stale;
		keep(key, { ...mark, lapsed: true, held: true }, found);
		deps.lapsed(key, { held: false, waited: prWait(waited), closed: false });
		return new LapsedRefused(ref);
	}

	async function lapsedBy(job: Job, ref: string, cwd: string, issue?: KataIssue, timeout?: number): Promise<LapsedRefused | undefined> {
		if (!keepsExpiry() || (!find(ref) && !issue?.assignment_expires_on && !issue?.metadata?.[META.timedBy])) return;
		let read = issue, asked: number | undefined;
		if (!read) {
			asked = deps.now();
			try { read = (await kata.show(job, ref, cwd, timeout === undefined ? undefined : { timeout })).issue; }
			catch (error) {
				// A deleted issue holds no claim: the call that named it is answered by Kata as for any deleted one.
				if (!isKataCode(error, "issue_not_found")) throw error;
				released(ref);
				return;
			}
		}
		const me = await actor(job, cwd, ref);
		noteOwner(ref, read, me);
		return observe(ref, read, me, asked);
	}
	const gone: IssueGuard["gone"] = async (job, ref, cwd, issue, timeout) => !!await lapsedBy(job, ref, cwd, issue, timeout);
	async function refuseGone(job: Job, ref: string, cwd: string, timeout?: number): Promise<void> {
		const refused = await lapsedBy(job, ref, cwd, undefined, timeout);
		if (refused) throw refused;
	}

	function claimed(ref: string, proven: boolean, ttl?: ClaimTtl): void {
		if (!keepsExpiry()) return;
		if (proven) claims.claimedHere(ref);
		if (!ttl) return;
		claims.saw({ ref, ttl, at: deps.now() });
		if (proven && !find(ref)) keep(ref, { held: true }, undefined);
	}

	async function reclaim(job: Job, ref: string, cwd: string, bare: boolean): Promise<Reclaimed | undefined> {
		if (!keepsExpiry()) return;
		const asked = deps.now(), { issue } = await kata.show(job, ref, cwd);
		if (issue.status !== "open") return;
		const me = await actor(job, cwd, ref);
		if (!observe(ref, issue, me, asked)) return;
		if (issue.owner && issue.owner !== me) return { owner: issue.owner };
		await kata.run(job, ["claim", ref, ...(issue.owner ? [] : ["--if-unowned"])], cwd, { unguarded: true, ...(bare ? { bare: true } : {}) });
		claims.claimedHere(ref);
		const again = deps.now(), now = (await kata.show(job, ref, cwd)).issue;
		if (observe(ref, now, me, again)) return now.owner && now.owner !== me ? { owner: now.owner } : undefined;
		await recoverClaim(job, ref, cwd, now);
		return { claimed: true };
	}

	const lapsed = (ref: string) => keepsExpiry() && !!find(ref)?.[1].lapsed;

	async function waitDropped(job: Job, ref: string, cwd: string): Promise<boolean> {
		if (!keepsExpiry() || !find(ref)) return false;
		const { issue } = await kata.show(job, ref, cwd);
		if (await gone(job, ref, cwd, issue)) return true;
		const dropped = find(ref)?.[1].dropped;
		return !!dropped && issue.metadata?.[META.wait] === dropped;
	}

	async function guardWrite(job: Job, args: readonly string[], cwd: string, timeout?: number): Promise<(() => void) | undefined> {
		if (!keepsExpiry() || !claims.size) return;
		const written = writtenRefs(args).filter((ref): ref is string => !!ref && !!find(ref));
		if (!written.length) return;
		for (const ref of written) await refuseGone(job, ref, cwd, timeout);
		const [verb, sub, ref] = args;
		// The plugin's own release or close ends the claim.
		if (verb === "close" || verb === "unassign" || verb === "assign") return () => released(sub!, verb === "close");
		// The wait this session writes itself is one a lapse drops.
		if (verb === "meta" && args[3] === META.wait) return () => {
			const found = find(ref!);
			if (!found) return;
			const { wait: _wait, ...rest } = found[1];
			keep(found[0], sub === "set" ? { ...rest, wait: JSON.parse(args[4]!) as string } : rest, found);
		};
	}

	// What a dead claim left on an issue this actor holds or may claim: a claim this session lost and took again, one another actor marked
	// timed, or one of this actor's own that Kata's sweep flagged or a read showed released. Without either, another live session under the
	// same name cannot be told from a dead one. The marks of a delegate still running are not left over, whatever the claim went through.
	function leftOver(ref: string, issue: KataIssue, me: string): boolean {
		if (!keepsExpiry() || (issue.owner && issue.owner !== me)) return false;
		const by = issue.metadata?.[META.timedBy], stale = !!find(ref)?.[1].stale, reclaimed = claims.reclaimed(ref);
		return (stale || (typeof by === "string" && (by !== me || sweepMarked(issue) || !!reclaimed))) && !deps.delegates().liveOn(issue, (stale || !!reclaimed?.own) && (by === undefined || by === me));
	}

	// Takes the left over marks off, ends a wait that was dropped, and marks a timed claim with its actor so that the next holder can tell
	// its marks are left over.
	async function claimMarks(job: Job, ref: string, cwd: string, issue: KataIssue, me: string, teammate: string, stamp: boolean): Promise<KataIssue> {
		if (!keepsExpiry() || issue.status !== "open" || issue.owner !== me) return issue;
		const left = leftOver(ref, issue, me);
		if (left) {
			if (teammateOf(issue) && teammateOf(issue) !== teammate) issue = await work(job, ref, META.teammate, teammate || undefined, cwd, issue);
			for (const key of Object.keys(issue.metadata ?? {})) if (key.endsWith(".subagent_id")) issue = await work(job, ref, key, undefined, cwd, issue);
			const marker = issue.metadata?.[SESSION_KEY];
			if (typeof marker === "string" && !deps.session().ownSessions.includes(marker)) issue = await work(job, ref, SESSION_KEY, undefined, cwd, issue);
		}
		const found = find(ref);
		if (found && (found[1].dropped || (left && found[1].stale))) {
			const { dropped } = found[1];
			if (dropped && issue.metadata?.[META.wait] === dropped) issue = await deps.resumed(job, ref, cwd, issue);
			const now = find(ref);
			if (now) {
				const { dropped: _dropped, stale, ...rest } = now[1];
				keep(now[0], !left && stale ? { ...rest, stale } : rest, now);
			}
		}
		if (left) claims.unfree(ref);
		const timed = !!issue.assignment_expires_on;
		if (timed ? left || stamp : left) issue = await work(job, ref, META.timedBy, timed ? me : undefined, cwd, issue);
		return issue;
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
	const sameTeammate = (i: KataIssue, o: { parental: boolean; teammate: string; implicit: boolean; takeover: boolean; ticket: boolean }) => o.parental || teammateOf(i) === o.teammate
		|| ((forAnyTeammate(i, o.ticket) || (o.implicit && (!teammateOf(i) || (releasedItem(i, o.takeover) && !!deps.session().defaultName?.(teammateOf(i)))))) && !deps.delegates().heldBy(i.metadata));

	function elsewhere(issue: KataIssue, ref: string, ticket = false): string | undefined {
		const session = deps.session(), me = confirmed.get(session.id);
		if (!me || issue.status !== "open" || !issue.owner || deps.delegates().heldBy(issue.metadata)) return;
		if (issue.owner !== me) return issue.owner;
		if (leftOver(ref, issue, me)) return;
		if (!ticket && heldBySession(issue, session.ownSessions)) return;
		const parental = parentRef(ref, session.parent);
		if (sameTeammate(issue, { parental, teammate: parental ? "" : session.teammate, implicit: !!session.implicitTeammate, takeover: false, ticket })) return;
		return teammateOf(issue) ? `${issue.owner}/${teammateOf(issue)}` : issue.owner;
	}

	// Delegates share an actor, so an owned task requires both the actor and the teammate.
	async function owned(job: Job, ref: string, cwd: string, { mayClaim = false, allowClosed = false, revision, who, known, silent = false }: OwnedOptions = {}): Promise<KataIssue> {
		const delegates = deps.delegates(), session = deps.session(), lead = deps.isLead(job), asked = deps.now();
		const [shown, currentActor] = await Promise.all([known ?? kata.show(job, ref, cwd).then(out => out.issue), actor(job, cwd, ref)]);
		let issue: KataIssue = shown;
		if (keepsExpiry()) {
			// A row carries no deadline set since it was read: a timed claim is judged on a read of this operation.
			const reread = known && find(ref) ? deps.now() : undefined;
			if (reread !== undefined) issue = (await kata.show(job, ref, cwd)).issue;
			noteOwner(ref, issue, currentActor);
			const refused = find(ref) || issue.assignment_expires_on ? observe(ref, issue, currentActor, reread ?? (known ? undefined : asked)) : undefined;
			if (refused) throw refused;
		}
		const left = () => leftOver(ref, issue, currentActor);
		if (revision !== undefined && issue.revision !== revision) throw new OwnershipRefused(ownership.changed(ref));
		if (!who?.delegate && lead && delegates.heldBy(issue.metadata) && !left()) {
			if (!(allowClosed && issue.status === "closed" && !delegates.holds(ref) && issue.owner === currentActor)) throw new HoldRefused(ownership.delegated(ref));
			await delegates.returnClosed(job, ref, cwd, issue, session.teammate);
			issue = (await kata.show(job, ref, cwd)).issue;
		}
		// An issue another actor owns is theirs whatever session mark it still carries: no takeover of that session gets past them.
		const holder = !who?.delegate && !who?.takeover && !who?.ticket && lead && !(issue.owner && issue.owner !== currentActor) && !left() ? heldBySession(issue, session.ownSessions) : undefined;
		if (holder) throw new HoldRefused(...ownership.held(ref, holder, deps.retryTakeover));
		const parental = lead && !who?.delegate && (!!who?.parent || parentRef(ref, session.parent));
		const teammate = parental ? "" : who?.teammate ?? session.teammate;
		if (issue.status !== "open" && !(allowClosed && issue.status === "closed")) throw new OwnershipRefused(ownership.closed(ref));
		const assignedTeammate = teammateOf(issue);
		// Another owner's name on an open ticket that has no teammate, or this session's, can be a page assignment the lead never claimed.
		const pageAssigned = (i: KataIssue) => i.status === "open" && !!i.owner && i.owner !== currentActor && (!teammateOf(i) || teammateOf(i) === teammate) && lead && !who?.delegate;
		const implicitLead = !who?.delegate && (!!who?.implicit || (!!session.implicitTeammate && lead && (!who?.teammate || who.teammate === session.teammate)));
		const fits = (i: KataIssue) => leftOver(ref, i, currentActor) || sameTeammate(i, { parental, teammate, implicit: implicitLead, takeover: !!who?.takeover, ticket: !!who?.ticket });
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
		// The next worker may take a lapsed parent's unowned steps: none is started, finished or dropped under it.
		if (!issue.owner && mayClaim && !parental && !who?.ticket && session.parent && typeof issue.metadata?.[META.phase] === "string") await refuseGone(job, session.parent, cwd);
		if (claimedNow) {
			await kata.run(job, ["claim", ref, "--if-unowned"], cwd, parental ? { bare: true } : undefined);
			claims.claimedHere(ref);
			issue = (await kata.show(job, ref, cwd)).issue;
			if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || issue.owner !== currentActor) throw new OwnershipRefused(ownership.lost(ref, currentActor));
			if (teammate && !teammateOf(issue)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		}
		const unclaimed = mayClaim === "check" && !issue.owner;
		const heldNow = !who?.delegate && lead && delegates.heldBy(issue.metadata) && !left();
		if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || (!unclaimed && (issue.owner !== currentActor || !fits(issue))) || heldNow) {
			const advice = pageAssigned(issue) && !heldNow ? await hint(issue) : "";
			throw new (heldNow ? HoldRefused : OwnershipRefused)(ownership.notOwned(ref, currentActor, teammate, otherOwner(issue, advice)), advice);
		}
		if (!Number.isInteger(issue.revision) || issue.revision < 0) throw new OwnershipRefused(ownership.noRevision(ref));
		if (lead && !who?.delegate) issue = await claimMarks(job, ref, cwd, issue, currentActor, teammate, mayClaim === true);
		if (mayClaim === true && !parental && teammate && forAnyTeammate(issue, !!who?.ticket)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		// An item another session of the actor left (its marks released, so no live hold) is this session's from now on: it takes the teammate over. Only a teammate the host defaulted is taken over; a user's stays.
		if (mayClaim === true && !parental && teammate && implicitLead && releasedItem(issue, !!who?.takeover) && teammateOf(issue) && teammateOf(issue) !== teammate) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		if (mayClaim === true) issue = await keepClaim(job, ref, cwd, issue, claimedNow);
		return issue;
	}

	// The plugin drops a claim's expiry so Kata's sweep never takes the claim back. `assign` has no `--if-match` and no owner guard,
	// so it writes first and a change since the read is only caught after its own write. A parent left to lapse is recovered by the
	// agent's own `kata claim` of it, through the hook, on hosts that feed it; a ticket, by its next claim.
	async function dropExpiry(job: Job, ref: string, cwd: string, shown?: KataIssue): Promise<KataIssue> {
		const asked = shown ? undefined : deps.now();
		let issue = shown ?? (await kata.show(job, ref, cwd)).issue;
		// The deadline stays: the claim is only taken in, and marked.
		if (keepsExpiry()) {
			if (!find(ref) && !issue.assignment_expires_on) return issue;
			const me = await actor(job, cwd, ref), session = deps.session();
			const refused = observe(ref, issue, me, asked);
			if (refused) throw refused;
			return claimMarks(job, ref, cwd, issue, me, parentRef(ref, session.parent) ? "" : session.teammate, true);
		}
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
		confirmed: id => confirmed.get(id), elsewhere, keepsExpiry, claimed, released, reclaim, gone, refuseGone, lapsed, waitDropped, guardWrite,
	};
}
