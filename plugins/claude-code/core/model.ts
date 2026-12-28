// Generated from core/model.ts; edit there.
import { handedBackBy, isHandBackAttention, isPluginAttention } from "./delegate-text";
import { isStructuredRef, qualifiedRef, qualifiedRefs, SHORT_ID_ONLY } from "./refs";
import { LIMITS } from "./limits";
import { isRecord, type Status } from "./status";
import { sha256Hex } from "./sha256";

// The plan vocabulary every core module shares: tasks, plan parents, Kata's issue shape, metadata keys and evidence.

const openTaskStatus = (value: unknown): Status => value === "in_progress" || value === "blocked" ? value : "pending";
// The close reasons that claim no work was done: a task closed under one was abandoned, not completed, and proves no change.
export const NO_PROOF_REASONS: ReadonlySet<string> = new Set(["wontfix", "duplicate", "superseded"]);
export const closedTaskStatus = (closedReason?: string): "completed" | "abandoned" => NO_PROOF_REASONS.has(closedReason ?? "") ? "abandoned" : "completed";
// `released`: started in Kata but marked by no session (its session released it).
// `marked`: the loaded issue carries a session mark (`todo.session`), whichever session's.
// `holder`: another lead session that started this plan task and has not released it (see heldBySession). `owner`: who else holds the open item, another actor or a teammate this session may not take over from (see IssueGuard.elsewhere); it has no `holder` then, as no takeover gets past them.
// `uid`: a ticket item's issue, which a renamed project keeps. `steps`: the issue's checklist, a ticket item's from its ticket.
export type Step = { id: string; text: string; done: boolean };
export type Task = { steps?: Step[]; /** A plan task the submitted plan does not hold: no phase link is made to or from it. */ leftOut?: true; uid?: string; ref: string; content: string; phase: string; status: Status; /** The issue asks for a person (see `asksPerson`). */ asks?: true; ticket?: string; url?: string; at?: number; blocker?: string; delegated?: boolean; holder?: string; owner?: string; marked?: boolean; released?: boolean; review?: boolean; handedBack?: string; revision?: number; proof?: { message?: string; evidence?: string[] }; pr?: string; /** Every PR it waits on, set only when there are several; the first is `pr` (or `prUrl`). */ prs?: string[]; /** A ticket item's: the PR URLs and wait messages the plugin has written on its ticket for any of its items. */ wrote?: string[]; /** The issue's `work.pr_state` while the task waits on a PR: what some tool recorded, read for notices only. */ prState?: "merged" | "closed"; /** An open task that had been finished: somebody reopened it. */ reopened?: "completed" | "abandoned"; /** The issue's `content_revision` a close of it was asked on: a delayed close is dropped once it moves. */ contentRevision?: number; /** A ticket item done when its ticket was closed: it opens again with the ticket. */ shut?: true; /** When that last happened. */ again?: number; /** The issue's own `verify.required` as written, when set: what a refused confirmation close is keyed on. */ verify?: string; /** The https `work.pr_url` of an open task: the PR its work waits on. */ prUrl?: string; /** Parked on the merge of its `prUrl`: marked done in the list, its issue open. */ waiting?: true };
// A plan parent and the workspace its plan lives in; `sessionId`: the session an automatic parent was made for, `auto`: the plugin made it.
export type Binding = { parent: string; workspace: string; sessionId?: string; auto?: boolean; label?: string };
// `body`: an init's, kept by a local plan for the parent its replay makes.
// `uid`: the parent issue's, as last read: a ref names an issue only within its project, the uid names it everywhere.
export type Plan = Partial<Binding> & { workspace: string; tasks: Task[]; local?: boolean; error?: string; body?: string; uid?: string };
// `linked`: the Docbank selector each `attachment:<id>` in `evidence` came from (a `docbank:` value the plugin linked before the close), kept so the record can show both.
export type Change = { message?: string; evidence?: string[]; reason?: string; remove?: boolean; linked?: Record<string, string>; prs?: string[] };
// What Kata's close as done needs: evidence, and a message of PROOF_MIN characters (whitespace runs count as one).
export const PROOF_MIN = 40;
// What Kata's close as wontfix needs: a message of WONTFIX_MIN characters.
export const WONTFIX_MIN = 60;
export const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
// The small steps inside an issue, Kata's own `metadata.checklist`: each text on one line, entries of another shape skipped, undefined when none is left.
export function stepsOf(metadata: Record<string, unknown> | undefined): Step[] | undefined {
	const list = metadata?.checklist;
	if (!Array.isArray(list)) return undefined;
	const steps = list.flatMap((entry: unknown) => {
		if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.text !== "string" || typeof entry.done !== "boolean") return [];
		const text = squeeze(entry.text);
		return text ? [{ id: entry.id, text, done: entry.done }] : [];
	});
	return steps.length ? steps : undefined;
}
export function proofMessage(change: { message?: string; evidence?: string[] }): string {
	const said = squeeze(change.message || "");
	if (said.length >= PROOF_MIN) return change.message!;
	const cited = (change.evidence ?? []).filter(e => e.trim()).map(squeeze);
	return cited.length ? `${said}; verified by ${cited.join(", ")}` : said;
}
// Kata counts bytes, this counts UTF-16 units, so the plugin is never looser.
export function proofProblem(change: { message?: string; evidence?: string[] }, tail?: string): string | undefined {
	const blank = !squeeze(change.message || "");
	const evidence = !change.evidence?.some(e => e.trim());
	if (blank && evidence) return `a message (saying what changed and how it was verified) and evidence`;
	if (blank) return "a message saying what changed and how it was verified";
	if (evidence) return "evidence";
	if (tail !== undefined && squeeze(`${proofMessage(change)} ${tail}`).length < PROOF_MIN) return `a message that, with the evidence and task the plugin adds, reaches ${PROOF_MIN} characters`;
}
// The message Kata's claim-expiry sweep writes to `work.attention_msg` beside `work.attention: needs-human`.
export const CLAIM_EXPIRED = "claim expired without hand-off";
// What Kata's attention end writes there when a session ends on an issue still `ok`.
export const SESSION_ENDED = "session ended without hand-off";
// An issue carrying the sweep's mark, owned or not; claimed again, it is still marked until recovered.
export const sweepMarked = (issue: KataIssue) => issue.metadata?.[META.attention] === "needs-human" && issue.metadata?.[META.attentionMsg] === CLAIM_EXPIRED;
export const swept = (issue: KataIssue) => !issue.owner && sweepMarked(issue);
// Whether the issue waits on a person's question. A flag the plugin or Kata wrote (a hand back, a PR wait, a session's end, an expired claim) leaves the work the session's.
export const asksPerson = (meta: Record<string, unknown>): boolean => meta[META.attention] === "needs-human" && !oursToChange(meta);
export const TITLE_MAX = 120;
// `text` cut to at most `max` UTF-16 units, never inside a surrogate pair; a cut also drops a joiner or variation selector it would end on.
const DANGLING = /[\ud800-\udbff]|\u200d|[\ufe00-\ufe0f]/;
export function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	let end = max;
	while (end > 0 && DANGLING.test(text[end - 1])) end--;
	return text.slice(0, end);
}
// The title older plugin versions gave an automatic parent no message, name or task could title (any case of `tasks`).
export const OLD_FALLBACK_TITLE = /^Todo plan: tasks$/i;
// The label every automatic parent carries whatever the host, so `--no-label kata-session-parent` sets them aside.
export const SESSION_PARENT_LABEL = "kata-session-parent";
// An issue as `kata show --json` prints it, and each of its children; only the fields the plugin reads.
// `qualified_id` is printed on children, not on the shown issue itself. Labels are strings (Kata 0.21); the object form is older output.
export type KataIssue = {
	uid: string; short_id: string; qualified_id?: string; project_id: number; title: string;
	status: "open" | "closed"; closed_reason?: string; closed_at?: string; created_at: string;
	body?: string; web_url?: string; revision: number; content_revision?: number; child_counts?: { open: number; total: number }; author?: string; owner?: string; assignment_expires_on?: string | null; blocked_by?: { uid?: string; qualified_id?: string; short_id?: string; status?: string }[] | null; labels?: (string | { label: string })[]; metadata?: Record<string, unknown>;
	// Kata names the issue a duplicate or superseded close points to; it is left out without one, for an issue-scoped token and on an older daemon.
	successor?: { uid: string; short_id: string; qualified_id: string; title: string; status: string };
};
// The issue that replaced a ticket closed as a duplicate or as superseded, when Kata names it; any other close, or none named, has no successor.
export type Successor = { ref: string; reason: "duplicate" | "superseded"; open: boolean };
export function successorOf(issue: KataIssue): Successor | undefined {
	const reason = issue.closed_reason;
	const ref = issue.successor?.qualified_id;
	return issue.status === "closed" && ref && (reason === "duplicate" || reason === "superseded") ? { ref, reason, open: issue.successor?.status === "open" } : undefined;
}
// Kata prints `web_url` only when its web UI is served. Self-contained checks only: the value reaches a terminal's hyperlink.
export function webUrl(value: unknown): string | undefined {
	return typeof value === "string" && /^https?:\/\/[^\s\u0000-\u001f\u007f-\u009f]+$/i.test(value) ? value : undefined;
}
// Self-contained: a detached end's script embeds its source.
export function teammateOf(issue: { metadata?: Record<string, unknown> }): string {
	const teammate = issue.metadata?.teammate;
	return typeof teammate === "string" ? teammate : "";
}
// A plan task that names no teammate and is not in progress: it has its owner from its create, and a start adds the teammate, so any session or delegate of that actor may take it (`todo.session` still says who holds it).
// A session without a teammate adds none, so a task it started and then paused, blocked or closed is one of these too.
// `ticket`: a ticket item of another plan works it, and nothing asks who holds it: not one that is blocked, or finished and waiting on a person or a merge (whatever its flag or message says by now), or a running session would lose it.
export const forAnyTeammate = (issue: KataIssue, ticket = false): boolean => {
	const meta = issue.metadata ?? {}, status = meta[META.status];
	return typeof meta[META.phase] === "string" && !teammateOf(issue) && status !== "in_progress" && !(ticket && (status === "blocked" || (status === "completed" && (meta[META.attention] === "needs-human" || mergeWaiting(meta)))));
};
// One rule for the awaited end and the detached script, which embeds its source and `teammateOf`'s: it uses nothing else.
export function ownedBy(issue: { owner?: string; assignment_expires_on?: string | null; metadata?: Record<string, unknown> }, guard: { owner: string; teammates: readonly string[]; deadline?: true }): boolean {
	return (issue.owner ?? "") === guard.owner && guard.teammates.includes(teammateOf(issue)) && !(guard.deadline && issue.assignment_expires_on && Date.parse(issue.assignment_expires_on) <= Date.now());
}
// Who an ownership check runs for. `teammate` absent: the session's own. `takeover`: the caller takes a plan task over from the
// session holding it. `parent`: the issue is the plan parent, claimed and checked without a teammate. `implicit`: `teammate` is the lead's host default, not one the user set, so a claim of the same actor with no teammate is the lead's own too. `ticket`: the issue is a ticket item's ticket, which keeps the actor and teammate rule alone.
export type Who = { parent?: boolean; teammate?: string; delegate?: boolean; takeover?: boolean; ticket?: boolean; implicit?: boolean };

// What an ownership check may do. `mayClaim`: claim an unowned issue (`true`), or only accept it unowned (`"check"`). `allowClosed`: a closed
// issue passes. `revision`: the issue must still be at it. `known`: the issue as the caller already read it (a row of the parent's children, or the answer of the create that made it), checked in place of a `kata show`; the first guarded write after it catches a change since. `who`: see Who.
export type OwnedOptions = { mayClaim?: boolean | "check"; allowClosed?: boolean; revision?: number; who?: Who; known?: KataIssue; silent?: boolean };

// Every write bumps an issue's revision by one.
export const nextRevision = (read: Pick<KataIssue, "revision">) => read.revision + 1;
export const ownWriteLanded = (after: KataIssue, owner: string, read: KataIssue) => after.owner === owner && after.revision === nextRevision(read);

// `uid` and `handle` (`c:<suffix>`, valid only on the comment's own issue) are what Kata answers for a comment read back with `show`.
type KataComment = { body: string; teammate?: string; uid?: string; handle?: string };
// `web_url` sits at the top level: the shown issue itself carries none (its children each do).
export type KataLink = { type: string; from: { uid: string; short_id: string; qualified_id?: string; status?: string }; to: { uid: string } };
export type KataShow = { issue: KataIssue; parent?: { qualified_id?: string }; links?: KataLink[]; web_url?: string; labels?: { label: string }[]; children?: KataIssue[]; comments?: KataComment[]; comments_truncated?: boolean };

// The plan task metadata key naming the lead session that created the task, then the one that last started or blocked it.
export const SESSION_KEY = "todo.session";
// `teammateOf` spells the key `teammate` itself: a detached end embeds its source, with `ownedBy`'s.
// `wait`: the plugin's record of the block or PR wait on an issue (see `Wait`). `prWait`: what an earlier release kept of a PR block; only read.
// `links`, on a plan task: the phase blockers the plugin linked, by issue uid, which a project rename or a move does not change (see `settledLinks`). `leftOut`, there too: `true` while the submitted plan does not hold it. `phases`, on the plan parent: the phase order last submitted.
export const META = { links: "todo.blocked_by", phases: "todo.phases", leftOut: "todo.left_out", phase: "todo.phase", status: "todo.status", removed: "todo.removed", handedBack: "todo.handed_back", attention: "work.attention", attentionMsg: "work.attention_msg", prUrl: "work.pr_url", prState: "work.pr_state", prWait: "todo.pr_wait", wait: "todo.wait", timedBy: "todo.timed_by", teammate: "teammate" } as const;
// The label every plan task carries, so a ready queue read with `--no-label kata-plan` leaves a lead's plan tasks out.
export const PLAN_LABEL = "kata-plan";
// `<actor>/<teammate>` with both parts non-empty is a session inbox; anything else is a person's.
export const isSessionAddress = (address: string) => /^[^/]+\/[^/]/.test(address);
export const NEEDS_REVIEW = "needs-review";
// The subagent whose end left this item for review: the label with the hand back's own mark, or its sentence (a hand back written without the mark), whatever message stands on the issue otherwise.
export const handedBackOf = (issue: Pick<KataIssue, "labels" | "metadata">): string | undefined => {
	if (!hasLabel(issue, NEEDS_REVIEW)) return;
	const marked = issue.metadata?.[META.handedBack];
	return typeof marked === "string" && marked ? marked : handedBackBy(issue.metadata?.[META.attentionMsg]);
};
// The revision a write's output shows: a label write bumps it, and a guarded write that follows needs it.
export const revisionOf = (out: string, fallback: number): number => {
	try { const revision = JSON.parse(out)?.issue?.revision; if (typeof revision === "number") return revision; } catch { /* an output without the issue */ }
	return fallback;
};
export const reviewLabelArgs = (ref: string, on = true) => ["label", on ? "add" : "rm", ref, NEEDS_REVIEW];
export function heldBySession(issue: Pick<KataIssue, "status" | "metadata">, own: readonly string[]): string | undefined {
	const meta = issue.metadata, session = meta?.[SESSION_KEY];
	if (!own.length || issue.status !== "open" || typeof meta?.[META.phase] !== "string" || typeof session !== "string" || !session) return undefined;
	return !own.includes(session) ? session : undefined;
}
export const heldMessage = (ref: string, holder: string) => `Plan task ${ref} is held by another session (${holder}), which has not released it`;

// Kata lists labels as strings or as `{ label }` objects.
export const hasLabel = (issue: Pick<KataIssue, "labels">, label: string) => (issue.labels ?? []).some(l => (typeof l === "string" ? l : l?.label) === label);

// What a PR park writes to `work.attention_msg`: a done's merge wait, or a block's review wait with its reason after it, which `todo.pr_wait` keeps as written beside the URL.
export const waitingOnMerge = (pr: string) => `Waiting on merge of ${pr}`;
export const waitingOnReviewReason = (pr: string, reason?: string) => `Waiting on review of ${pr}${reason ? `: ${reason}` : ""}`;
const isReviewWait = (message: unknown, pr: string): boolean => typeof message === "string" && (message === waitingOnReviewReason(pr) || message.startsWith(`${waitingOnReviewReason(pr)}: `));
// Whether an earlier release's review wait names `pr` first, alone or before others.
export const wroteReviewWait = (meta: Record<string, unknown>, pr: string): boolean => isReviewWait(meta[META.prWait], pr) || String(meta[META.prWait]).startsWith(`${waitingOnReviewReason(pr)}, `);

// The record of one wait, kept in `todo.wait` from before it is written until whatever ends it. `message`: the `work.attention_msg`
// it writes; `was`: the flag, message and `work.pr_url` it replaces, present until the issue shows the wait. `old`: the `work.pr_state`
// found when the PR changed, which therefore speaks of the earlier one.
export type Wait = { kind: "block" | "review" | "merge"; prs: string[]; reason?: string; message: string; was?: [string, string | null, string?]; old?: string };
export const waitFlag = (kind: Wait["kind"]) => kind === "block" ? "stuck" : "needs-human";
export function waitRecord(meta: Record<string, unknown>): Wait | undefined {
	const value = meta[META.wait];
	if (typeof value !== "string") return undefined;
	try {
		const wait: unknown = JSON.parse(value);
		return !!wait && typeof wait === "object" && "kind" in wait && "message" in wait && "prs" in wait && Array.isArray(wait.prs) ? wait as Wait : undefined;
	} catch { return undefined; }
}
// The wait the issue shows or records: the record, else the PR wait an earlier release wrote.
export function waitOf(meta: Record<string, unknown>): Wait | undefined {
	const record = waitRecord(meta), message = meta[META.attentionMsg];
	if (meta[META.attention] !== "needs-human" || typeof message !== "string" || record?.message === message || record?.was) return record;
	const kind = message.startsWith(waitingOnMerge("")) ? "merge" : message === meta[META.prWait] && message.startsWith(waitingOnReviewReason("")) ? "review" : undefined;
	if (!kind) return record;
	const rest = message.slice((kind === "merge" ? waitingOnMerge("") : waitingOnReviewReason("")).length);
	const at = kind === "merge" ? -1 : rest.indexOf(": ");
	const prs = (at < 0 ? rest : rest.slice(0, at)).split(", ");
	return prs.every(httpsUrl) ? { kind, prs, message, ...(at < 0 ? {} : { reason: rest.slice(at + 2) }) } : record;
}
// Whether the attention message is still the wait the plugin wrote for `pr`, with nothing added. A wait on several PRs names them all, `a, b`, and `pr` is that
// whole list: a wait that names more or fewer is another one. A wait an earlier release saved without `todo.pr_wait` is told by its opening.
export function isPrWaitMessage(meta: Record<string, unknown>, pr: string): boolean {
	const message = meta[META.attentionMsg];
	if (message === waitingOnMerge(pr)) return true;
	const record = waitRecord(meta);
	// The record before the earlier release's key, which a write cut short may leave beside a newer wait.
	if (record && message === record.message) return record.kind !== "block" && record.prs.join(", ") === pr;
	if (isReviewWait(meta[META.prWait], pr)) return message === meta[META.prWait];
	return !record && isReviewWait(message, pr);
}
// Every PR the issue waits on: `work.pr_url`, then the rest of the recorded ones.
export function waitPrs(meta: Record<string, unknown>): string[] {
	const url = httpsUrl(meta[META.prUrl]);
	if (!url) return [];
	const prs = waitRecord(meta)?.prs;
	// A record an earlier release blocked over: its own wait names `url` alone.
	if (prs?.[0] !== url || isReviewWait(meta[META.attentionMsg], url)) return [url];
	return [url, ...prs.slice(1).filter(other => other !== url && !!httpsUrl(other))];
}
// The plugin's wait on `meta` whose first PR is no longer `work.pr_url`: that was changed or removed.
export function staleWait(meta: Record<string, unknown>): Wait | undefined {
	const wait = waitOf(meta);
	if (!wait || wait.kind === "block" || meta[META.attention] !== "needs-human" || meta[META.attentionMsg] !== wait.message) return undefined;
	return wait.prs[0] === httpsUrl(meta[META.prUrl]) ? undefined : wait;
}
// Whether the message still begins with the wait the plugin wrote, whatever was added after it.
export function opensAsPrWait(meta: Record<string, unknown>): boolean {
	const message = meta[META.attentionMsg], pr = httpsUrl(meta[META.prUrl]);
	return pr !== undefined && typeof message === "string" && (message.startsWith(waitingOnMerge(pr)) || message.startsWith(waitingOnReviewReason(pr)));
}
export function ownPrWait(meta: Record<string, unknown>): boolean {
	const url = httpsUrl(meta[META.prUrl]);
	if (meta[META.attention] !== "needs-human" || url === undefined) return false;
	// A ticket keeps its items' lists in the session record, so an earlier item's wait on several is told by the record's own message.
	return isPrWaitMessage(meta, waitPrs(meta).join(", ")) || (meta[META.attentionMsg] === meta[META.prWait] && wroteReviewWait(meta, url));
}
// A done task still waiting on its PR's merge: the park's own wait, one recorded behind somebody's question, or one whose
// `work.pr_url` was set to no https URL, which stays a wait until it is set right.
export function mergeWaiting(meta: Record<string, unknown>): boolean {
	const record = waitRecord(meta), url = httpsUrl(meta[META.prUrl]);
	return ownPrWait(meta) || (!!url && !!record?.was && record.kind === "merge" && record.prs[0] === url) || (!!meta[META.prUrl] && !url && staleWait(meta)?.kind === "merge");
}
// What `work.pr_state` says of the PR the issue waits on now: not what was recorded before that PR changed.
export function recordedPrState(meta: Record<string, unknown>): "merged" | "closed" | undefined {
	const state = meta[META.prState];
	return (state === "merged" || state === "closed") && state !== waitRecord(meta)?.old && !staleWait(meta) ? state : undefined;
}
// `work.attention_msg` of an automatic parent the session ended on with open tasks.
export const endedParentAttention = "session ended with tasks still open";

// Whether the plugin (or Kata, at a claim's expiry or a session's end) wrote `work.attention` and its message as they read, or nothing is there.
export function wroteMarks(meta: Record<string, unknown>): boolean {
	const flag = meta[META.attention], message = meta[META.attentionMsg];
	const cleared = flag === undefined || flag === "ok";
	if (message === undefined) return cleared;
	if (typeof message !== "string") return false;
	const record = waitRecord(meta);
	if (record) {
		const recorded = message === record.message, replaced = !!record.was && message === record.was[1];
		if (cleared ? recorded || replaced : (flag === waitFlag(record.kind) && recorded) || (flag === record.was?.[0] && (recorded || replaced))) return true;
	}
	if (isPluginAttention(message) && !isHandBackAttention(message)) return cleared || flag === "stuck";
	if (!cleared && flag !== "needs-human") return false;
	const url = httpsUrl(meta[META.prUrl]), merge = waitingOnMerge("");
	return message === meta[META.prWait] || message === endedParentAttention || message === CLAIM_EXPIRED || message === SESSION_ENDED || isHandBackAttention(message)
		|| (message.startsWith(merge) && HTTPS_URL.test(message.slice(merge.length)))
		|| (url !== undefined && isPrWaitMessage(meta, url));
}
// Whether `work.attention` and its message are the plugin's to overwrite or clear: it wrote them and nobody changed them since, or
// they are the `stuck` of a blocked task, whose text is kept in a comment when the plugin did not write it. Anything else is a person's or another tool's.
export const oursToChange = (meta: Record<string, unknown>): boolean => (meta[META.attention] === "stuck" && meta[META.status] === "blocked") || wroteMarks(meta);
// A `needs-human` or `stuck` somebody else put there: the plugin never overwrites or clears it.
export const standingQuestion = (meta: Record<string, unknown>): boolean => (meta[META.attention] === "needs-human" || meta[META.attention] === "stuck") && !oursToChange(meta);
// The recorded wait to write once nothing of anybody else's is in the way: one the issue has not shown yet (a write cut short, or a
// question stood over it), or one whose flag was answered or half cleared to `ok` with words left beside it. A flag and message both
// cleared by hand withdraw a shown wait.
export function pendingWait(meta: Record<string, unknown>): Wait | undefined {
	const wait = waitRecord(meta), flag = meta[META.attention], message = meta[META.attentionMsg];
	if (!wait || standingQuestion(meta)) return undefined;
	const cleared = flag === undefined || flag === "ok";
	if (wait.was) return cleared || message === wait.was[1] || message === wait.message ? wait : undefined;
	return cleared && typeof message === "string" ? wait : undefined;
}
// The PR a blocked task waits on. A `work.pr_url` alone, which the agent's own `kata meta set` may have written, parks nothing.
const parkedOn = (meta: Record<string, unknown>): string | undefined => {
	const url = httpsUrl(meta[META.prUrl]), wait = waitRecord(meta);
	if (!url) return undefined;
	if (wait && meta[META.attentionMsg] === wait.message) return wait.kind === "block" ? undefined : url;
	// A wait recorded behind somebody's question is followed all the same.
	return (!!wait?.was && wait.kind !== "block" && wait.prs[0] === url) || meta[META.attention] === "needs-human" ? url : undefined;
};
// What a block's `evidence` names as the PRs the task waits on: each `pr:<https URL>` entry (a space after `pr:` is dropped), none when there is no such entry; other kinds are ignored.
const HTTPS_URL = /^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/;
const httpsUrl = (value: unknown): string | undefined => typeof value === "string" && HTTPS_URL.test(value) ? value : undefined;
export function parkedPrs(evidence?: readonly string[]): string[] {
	const cited = [...new Set((evidence ?? []).map(e => e.trim()).filter(e => e.startsWith("pr:")).map(e => e.slice("pr:".length).trim()))];
	// One session start must be able to ask about every PR of a task.
	if (cited.length > LIMITS.parkedPrMax || !cited.every(c => HTTPS_URL.test(c))) throw new Error(`block takes at most ${LIMITS.parkedPrMax} pr:<https URL> entries in evidence (got ${cited.map(c => `pr:${c}`).join(", ")}); nothing changed.`);
	return cited;
}
// The PRs a task waits on, whether blocked on their review or done and waiting on their merge.
export const waitedPrs = (t: Pick<Task, "pr" | "prs" | "prUrl">): string[] => t.prs ?? [t.pr ?? t.prUrl].filter((url): url is string => !!url);

// A task whose PR is not merged yet, as the plan last read it: marked done and waiting on the merge, or blocked on the review.
export const waitsOnPr = (t: Pick<Task, "waiting" | "status" | "pr">): boolean => !!t.waiting || (t.status === "blocked" && !!t.pr);

// The plugin's record of the phase links of an issue, read against the blockers Kata shows; a link outside it is someone else's.
// Comma-separated, `none` for none: `<uid>` is linked; `+<uid>` is to be added and `~<uid>` to be removed by the write that follows the record;
// `-<uid>` is a link a person removed, which only a `<uid>` gone missing shows. A pending entry `noted` as done reads as what it asked for.
// Undefined: the issue was made without a record.
export function settledLinks(issue: Pick<KataIssue, "uid" | "metadata" | "blocked_by"> | undefined, noted: ReadonlySet<string>): { ours: string[]; removed: string[]; stored: string[] } | undefined {
	const value = issue?.metadata?.[META.links];
	if (typeof value !== "string") return undefined;
	const present = new Set(issue!.blocked_by?.map(b => b.uid));
	const ours: string[] = [], removed: string[] = [], stored = value.split(",").filter(entry => entry && entry !== "none")
		.flatMap(entry => !noted.has(`${issue!.uid} ${entry}`) ? [entry] : entry.startsWith("+") ? [entry.slice(1)] : []);
	for (const entry of stored) {
		const [, mark, uid] = /^([+~-]?)(.+)$/.exec(entry)!;
		if (present.has(uid!)) { if (mark !== "-") ours.push(uid!); }
		else if (mark === "" || mark === "-") removed.push(uid!);
	}
	return { ours, removed, stored };
}
// The pending entries of a record that this read shows done, or an earlier one did, as `<issue uid> <entry>`.
export function doneEntries(issue: Pick<KataIssue, "uid" | "metadata" | "blocked_by">, noted: ReadonlySet<string>): string[] {
	const value = issue.metadata?.[META.links];
	if (typeof value !== "string") return [];
	const present = new Set(issue.blocked_by?.map(b => b.uid));
	return value.split(",").filter(entry => /^[+~]/.test(entry) && (noted.has(`${issue.uid} ${entry}`) || entry.startsWith("+") === present.has(entry.slice(1)))).map(entry => `${issue.uid} ${entry}`);
}
export function savedPhases(value: unknown): string[] {
	try {
		const names: unknown = typeof value === "string" ? JSON.parse(value) : value;
		return Array.isArray(names) ? names.filter(name => typeof name === "string") : [];
	} catch { return []; }
}
// The phases made for the items of subagents: Codex's spawns, and each Claude Code Workflow run's. Any host can take over a plan that has them.
export const SPAWN_PHASE = "Codex subagents", RUN_PHASE_PREFIX = "Workflow: ";
export const isSubagentPhase = (phase: string) => phase === SPAWN_PHASE || phase.startsWith(RUN_PHASE_PREFIX);
// The phase order after `submitted` was sent: it wins, and a known phase it leaves out stays behind the one it followed.
export function submittedPhases(known: readonly string[], submitted: readonly string[]): string[] {
	const order = [...new Set(submitted)];
	let previous: string | undefined;
	for (const phase of known) {
		if (!order.includes(phase)) order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, phase);
		previous = phase;
	}
	return order;
}
// Stable: phases `order` does not name follow it, and tasks of one phase keep their places.
export function byPhase(tasks: Task[], order: readonly string[]): Task[] {
	if (!order.length) return tasks;
	const rank = (task: Task) => { const at = order.indexOf(task.phase); return at < 0 ? order.length : at; };
	return [...tasks].sort((a, b) => rank(a) - rank(b));
}
// Kata's `scheduled_on` while it is still ahead: a date, a local time or an instant, with an optional `[Zone]`; a date or local time is read in this machine's zone.
export function scheduledAhead(issue: Pick<KataIssue, "metadata"> | undefined, now: number): string | undefined {
	const on = issue?.metadata?.scheduled_on;
	if (typeof on !== "string") return undefined;
	const text = on.replace(/\[.*$/, "");
	return Date.parse(text.length === 10 ? `${text}T00:00` : text) > now ? on : undefined;
}

// Which children are plan tasks is the caller's choice (a lead's plan holds those with a phase; a pi child may also name any other
// open child). What only the asker knows is its own: whether a delegate of another teammate holds a task, and which session started it.
export function tasksOf(children: readonly KataIssue[], parent: string, rule: { delegated(issue: KataIssue): boolean; holder(issue: KataIssue): string | undefined; owner?(issue: KataIssue, ref: string): string | undefined }): Task[] {
	return [...children]
		.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
		.map(c => {
			const meta = c.metadata ?? {}, phase = meta[META.phase];
			let status: Status;
			if (c.status === "closed") status = closedTaskStatus(c.closed_reason);
			else status = openTaskStatus(meta[META.status]);
			// The park's own wait too: a task reopened after its PR merged keeps `todo.status` and `work.pr_url`, and is open work.
			const waiting = c.status !== "closed" && meta[META.status] === "completed" && mergeWaiting(meta) ? true as const : undefined;
			const ref = qualifiedRef(c, parent), owner = rule.owner?.(c, ref);
			const pr = status === "blocked" ? parkedOn(meta) : undefined, prs = pr || waiting ? waitPrs(meta) : [];
			return {
				ref,
				uid: c.uid,
				url: webUrl(c.web_url),
				content: c.title,
				steps: stepsOf(c.metadata),
				phase: typeof phase === "string" ? phase : "",
				revision: c.revision,
				at: Date.parse(c.created_at),
				delegated: rule.delegated(c),
				holder: owner ? undefined : rule.holder(c),
				owner,
				marked: typeof meta[SESSION_KEY] === "string" && meta[SESSION_KEY] !== "",
				// Read on a closed task too: a start that reopens it clears the mark.
				leftOut: meta[META.leftOut] ? true as const : undefined,
				released: status === "in_progress" && !meta[SESSION_KEY] ? true : undefined,
				review: hasLabel(c, NEEDS_REVIEW),
				handedBack: status === "pending" ? handedBackOf(c) : undefined,
				asks: c.status !== "closed" && asksPerson(meta) || undefined,
				status,
				blocker: status === "blocked" ? meta[META.attentionMsg] as string | undefined : undefined,
				pr,
				prs: prs.length > 1 ? prs : undefined,
				prState: pr || waiting ? recordedPrState(meta) : undefined,
				verify: meta["verify.required"] === undefined ? undefined : String(meta["verify.required"]),
				prUrl: c.status === "closed" ? undefined : httpsUrl(meta[META.prUrl]),
				waiting,
				// The status a close leaves on its issue, still there once it is open: not the same mark of a parked task or of one flagged for review.
				reopened: c.status !== "closed" && (meta[META.status] === "completed" || meta[META.status] === "abandoned") && !waiting && !hasLabel(c, NEEDS_REVIEW) ? meta[META.status] as "completed" | "abandoned" : undefined,
			};
		});
}

// What marks a session's automatic parent, the issue the plugin makes for a plan that serves no existing one: its metadata
// keys (the flag, the session that owns it, the sessions it was taken over from, which may still close it, the workspace it was made from, the parent a plan moved to from it) and its label.
export const sessionParentKeys = (namespace: string) => ({ auto: `${namespace}.auto_parent`, session: `${namespace}.session_id`, shared: `${namespace}.shared_sessions`, title: `${namespace}.parent_title`, titled: `${namespace}.parent_title_from_delegates`, workspace: `${namespace}.workspace`, moved: `${namespace}.moved_to`, label: `${namespace}-session`, ended: `${namespace}.ended_by`, endedMarks: `${namespace}.ended_marks` });
// Rewrites, in place, each string of `value` that is a ref `moved` renames. `moved` leaves any other string as it is.
export function renameRefs<T>(value: T, moved: (ref: string) => string): T {
	if (typeof value === "string") return moved(value) as T;
	if (value && typeof value === "object") for (const key of Object.keys(value)) (value as Record<string, unknown>)[key] = renameRefs((value as Record<string, unknown>)[key], moved);
	return value;
}
// The metadata a delegate's issue carries under the host's namespace: the subagent that holds it, the id its own session has in AgentsView and, for a host that observes its delegates, their run state and parent agent. Hosts name keys of another namespace through it too.
export const delegateKeys = (namespace: string) => ({
	subagent: `${namespace}.subagent_id`, archive: `${namespace}.delegate_session_id`,
	teammates: `${namespace}.delegate_teammates`, status: `${namespace}.status`, parentAgent: `${namespace}.parent_agent_id`,
	name: `${namespace}.subagent_name`, run: `${namespace}.workflow_run`, runAgent: `${namespace}.workflow_agent`, workflowName: `${namespace}.workflow_name`,
});
// Every evidence type Kata's `close` takes. `field`: where the type's value sits on a recorded evidence item (a list for paths).
// `flag`, `hint`, `note`: the types the model is told to supply, by close flag, by `<kind>:<value>` form and by what limits them.
type EvidenceSpec = { kind: string; field: string; flag?: string; hint?: string; note?: string };
export const EVIDENCE: readonly EvidenceSpec[] = [
	{ kind: "commit", field: "sha", flag: "--commit", hint: "<sha>" },
	{ kind: "test", field: "command", flag: "--test", hint: "<cmd>" },
	{ kind: "pr", field: "url", flag: "--pr", hint: "<url>", note: "a merged PR only" },
	{ kind: "reviewed-paths", field: "paths", flag: "--reviewed", hint: "<path>" },
	{ kind: "external", field: "account", hint: "<where the work was done>" },
	{ kind: "confirmed", field: "comment", hint: "c:<claim>", note: "for verify.required" },
	{ kind: "no-change-audit", field: "rationale" },
	{ kind: "duplicate-of", field: "issue_ref" },
	{ kind: "superseded-by", field: "issue_ref" },
];
// The evidence types Kata accepts with each reason the plugin holds a close for (close_validation.go `onlyAllow`), and the type a `kata close` evidence flag cites.
export const CLOSE_EVIDENCE: Record<string, ReadonlySet<string>> = {
	"done": new Set(["commit", "pr", "test", "reviewed-paths", "external", "confirmed", "attachment", "file"]),
	"audit-no-change": new Set(["no-change-audit", "reviewed-paths", "file"]),
};
// The evidence flags of a `kata close` that are not among the model's `EVIDENCE` flags, with the type each cites.
const OTHER_FLAG_EVIDENCE: Record<string, string> = { "--confirmed": "confirmed", "--refuted": "refuted", "--file": "file", "--docbank": "attachment", "--duplicate-of": "duplicate-of", "--superseded-by": "superseded-by" };
export const EVIDENCE_BY_FLAG: Record<string, string> = { ...Object.fromEntries(EVIDENCE.flatMap(spec => spec.flag ? [[spec.flag, spec.kind]] : [])), ...OTHER_FLAG_EVIDENCE };
export const evidenceValue = (kind: string, value: string) => `${kind}:${value}`;
// Each value once: two selectors naming one file link to one attachment, which a close cites once.
export const evidenceArgs = (values: Iterable<string>) => [...new Set(values)].flatMap(value => ["--evidence", value]);
// A `docbank:<node id | absolute path>` evidence value: the plugin links the file to the issue the close targets and cites it as an attachment.
const DOCBANK = "docbank:";
export const docbankSelector = (value: string): string | undefined => { const text = value.trim(); return text.startsWith(DOCBANK) ? text.slice(DOCBANK.length).trim() : undefined; };
// What a done citing a `docbank:` file holds that would refuse its close once the file is linked: "" for a `docbank:` value that names nothing, else the first evidence type beside it that the close's reason does not take (`CLOSE_EVIDENCE`).
export function docbankClash(evidence: readonly string[] = []): string | undefined {
	const selectors = evidence.map(docbankSelector);
	if (selectors.every(selector => selector === undefined)) return;
	if (selectors.includes("")) return "";
	if (evidence.some(e => e.startsWith("no-change-audit:"))) return "no-change-audit";
	const other = evidence.find((e, at) => selectors[at] === undefined && e.trim() && !CLOSE_EVIDENCE.done.has(e.split(":", 1)[0]));
	return other === undefined ? undefined : other.split(":", 1)[0] || other;
}
export const attachmentEvidence = (id: string) => `attachment:${id}`;
export const shownEvidence = (change: Pick<Change, "evidence" | "linked">): string[] =>
	(change.evidence ?? []).map(value => { const id = value.startsWith("attachment:") ? value.slice("attachment:".length) : undefined, selector = id ? change.linked?.[id] : undefined; return selector ? `${DOCBANK}${selector} (${value})` : value; });
const CITED_CLOSES: Record<string, { flag: string; reason: string }> = {
	"superseded-by": { flag: "--superseded-by", reason: "superseded" },
	"duplicate-of": { flag: "--duplicate-of", reason: "duplicate" },
};
export function citedClose(evidence?: readonly string[]): { flag: string; ref: string; reason: string } | undefined {
	const found = (evidence ?? []).flatMap(e => { const at = e.indexOf(":"), spec = at > 0 ? CITED_CLOSES[e.slice(0, at).trim()] : undefined, ref = e.slice(at + 1).trim(); return spec && ref ? [{ ...spec, ref }] : []; });
	if (found.length > 1) throw new Error("A drop or rm cites one of superseded-by:<ref> or duplicate-of:<ref>, not several; nothing changed.");
	return found[0];
}
// A `no-change-audit:<rationale>` evidence makes it an audit that found nothing to change, which Kata takes under its own reason.
const AUDIT_NO_CHANGE = "--audit-no-change";
// The reason a close's arguments give Kata, as `closed_reason` reads back: what `doneCloseArgs` and a drop's cited close wrote.
export const closeReasonOf = (args: readonly string[]): string =>
	args.includes("--wontfix") ? "wontfix" : Object.values(CITED_CLOSES).find(c => args.includes(c.flag))?.reason ?? (args.includes(AUDIT_NO_CHANGE) ? "audit-no-change" : "done");
export const doneCloseArgs = (ref: string, revision: number, message: string, evidence: readonly string[], extra: { key?: string; comment?: string } = {}) =>
	["close", ref, evidence.some(e => e.startsWith("no-change-audit:")) ? AUDIT_NO_CHANGE : "--done", "--if-match", String(revision), ...(extra.key ? ["--idempotency-key", extra.key] : []), "--message", message, ...(extra.comment ? ["--comment", extra.comment] : []), ...evidenceArgs(evidence)];


// Whether the issue's title or body changed since `was`. A Kata without `content_revision` says nothing.
export const editedSince = (issue: Pick<KataIssue, "content_revision">, was: number | undefined): boolean => was !== undefined && issue.content_revision !== undefined && issue.content_revision !== was;

export const hasAutoParentMark = (issue: Pick<KataIssue, "metadata">): boolean => Object.keys(issue.metadata ?? {}).some(key => key.endsWith(".auto_parent"));

export function isAutomaticParent(namespace: string, issue: Pick<KataIssue, "metadata">, owner: string | undefined, saved?: boolean): boolean {
	const keys = sessionParentKeys(namespace), marker = issue.metadata?.[keys.auto];
	const shared = issue.metadata?.[keys.shared];
	return saved !== false && (marker === true || (marker === undefined && saved === true)) && (issue.metadata?.[keys.session] === owner || (!!owner && typeof shared === "string" && shared.split(",").includes(owner)));
}

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n") : "";
}
// A failed or cut-off turn can end on a message without text.
export const lastText = (contents: readonly unknown[]): string | undefined => contents.map(content => textOf(content).trim()).filter(Boolean).at(-1);


export function outputRefs(text: string): { lines: string[]; refs: string[] } {
	const lines: string[] = [];
	for (const row of text.split("\n")) {
		try { const issue = JSON.parse(row)?.issue; const ref = issue?.qualified_id || issue?.short_id; if (typeof ref === "string" && (isStructuredRef(ref) || SHORT_ID_ONLY.test(ref))) lines.push(ref); } catch { /* not JSON */ }
		// Kata quotes a value that holds a space: `OK next issue="My Project#ab12"`.
		const match = /^OK (?:show|create|next|claim) (?:issue=)?(?:"([^"\\]*)"|(\S+))/.exec(row.trim()), printed = match?.[1] ?? match?.[2];
		if (printed && (isStructuredRef(printed) || SHORT_ID_ONLY.test(printed))) lines.push(printed);
	}
	// Kata's own JSON carries a name the ref grammar cannot read whole, where free text shows only its last word.
	const whole = [...lines, ...[...text.matchAll(/"qualified_id"\s*:\s*"([^"\\]+)"/g)].map(m => m[1]!)].filter(isStructuredRef);
	return { lines, refs: [...new Set([...whole, ...qualifiedRefs(text).filter(ref => !whole.some(full => full !== ref && full.endsWith(ref)))])] };
}

// A question mark of any script, with whatever closes a quote, bracket or Markdown mark around it. Greek writes `;`, taken only after a Greek letter.
const CLOSERS = /[\s\p{Pe}\p{Pf}\p{Pi}"'`*_~\uff02]+$/u;
const QUESTION = /(?:[?\u061f\u037e\u1367\u2047\u2048\u2049\u2e2e\ufe16\ufe56\uff1f\u203d]|\p{Script=Greek};)$/u;
export const endsInQuestion = (text: string): boolean => QUESTION.test(text.replace(CLOSERS, ""));

// Valid for Kata labels and safe inside a project#id ref.
export function slug(text: string | undefined, keepCase = false): string | undefined {
	const value = (keepCase ? text ?? "" : (text ?? "").toLowerCase()).replace(keepCase ? /[^A-Za-z0-9._-]+/g : /[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 64).replace(/[-._]+$/, "");
	return value || undefined;
}

// Kata's labels are ASCII, so two names that would lose letters get a digest and stay two labels.
export function repoLabel(name: string): string {
	const written = name.normalize("NFC"), label = slug(written);
	if (label && !/(?![A-Za-z0-9])[\p{L}\p{M}\p{N}]/u.test(written)) return label;
	return `${slug(label?.slice(0, 55)) ?? "workspace"}-${digest(written).slice(0, 8)}`;
}

export function digest(...parts: string[]): string {
	return sha256Hex(parts.join("\u0000")).slice(0, 24);
}

