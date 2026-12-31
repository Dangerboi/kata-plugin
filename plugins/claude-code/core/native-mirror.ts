// Generated from core/native-mirror.ts; edit there.
// A host's own todo list (omp's, Codex's, Antigravity's, Hermes's) against the Kata plan: the pure diffs, and the engine's half that mirrors the list into Kata and refuses what Kata's rules forbid (`listRefusal`).
import { createAppliedLists, listDigest } from "./applied-lists";
import type { ClaimNote, Memory, SessionState } from "./engine-state";
import { ClosePending, newCall, toldKey, type Call } from "./engine-state";
import { sessionIdOf, type HostContext } from "./host-types";
import { OwnershipRefused, type IssueGuard } from "./issue-guard";
import { itemKey, needsParent, TICKET, type PlanOps } from "./plan-ops";
import { isHubOutage, isKataCode, KataFrozen, kataErrorOf, NO_JOB, outageOf, reasonOf, type Job, type Kata } from "./kata-cli";
import { LIMITS } from "./limits";
import { digest, META, sessionParentKeys, waitingOnMerge, waitsOnPr, type KataIssue, type Task, waitPrs } from "./model";
import { messageOf, type Timers } from "./platform";
import { OPEN, WORKING } from "./status";
import { groupsOf, representative } from "./plan-copies";
import { decidePlanParent, namesPlanParent } from "./plan-parent";
import { hasRef, projectOf, qualify, sameRef, itemTicket, type Reading, isQualifiedRef, shortIdOf } from "./refs";
import { branchSnapshot, finishedWritten, onBranch, snapshotEntry, type Snapshot } from "./saved-state";
import { autoParentCloses } from "./settlement";
import type { Delegates } from "./delegates";
import { planGapLine, completedUnclosedFlag, droppedInListMessage, mirrorLabelFailedLine, mirrorOutageLine, mirrorRefusedLine, mirrorStartFailedLine, mirrorStatusFailedLine, mirrorStaysLine, parkedComment, removedFromListMessage, ticketItemDoneEarlierNote, ticketItemDoneNote, stayedOpenLine, leftHeldLine, closeFirstLine, closeTicketFirstLine, delegatedDoneLine, delegatedTicketLine, heldRefusalLine, heldLeftOutLine, somebodyElseLine, OWN_TITLE_ADVICE, listedTwiceLine, listLeavesOutLine, listLeavesOutUnlistedLine, newItemDoneLine, leftItemDoneLine, ticketNotWritableLine, REFS_PENDING, todoNoticeLine, type ClaimWhy, type ToolAdvice, type ToolWording, type TodoNotice, noIssueDoneLine, completedWhileDownLine, LIST_NOT_RECORDED, retitledDoneLine, deletedItemLine, delegatedKeepLine, reservedLine, movedDoneLine, renamedInKataLine, sameIssueLine } from "./wording";

export type NativeStatus = "pending" | "in_progress" | "completed" | "abandoned";
type AssignedTicket = { ref: string; leaveOpen?: boolean };
// `unnamed`: the host's list names no phase for these items, so `name` is only a placeholder and says nothing of the phase Kata holds.
export type NativePhase = { name: string; unnamed?: true; tasks: { content: string; status: NativeStatus }[] };
export type NativeItem = { phase: string; unnamed?: true; content: string; status: NativeStatus };
// A host whose items have ids of their own (Hermes's todo_list) reports an item whose title changed under the same id: the mirror renames
// its issue instead of closing it and opening another. No `to`: the id went to another item, and `from` is forgotten, its issue never closed for it.
export type NativeRename = { from: string; to?: string };
// What the Kata plan must do to follow omp's list, in the order to do it: removals and settlements first (so two tasks are never
// started at once), then new tasks, then starts.
export type NativeStep =
	// `unpark`: a task parked on its PR's merge that omp's list sets back to pending: Kata's status and attention go back with it.
	// `cleared`: Kata already has the task closed (the agent closed it before marking it done): drops a stale `needs-review` label.
	| { step: "rm" | "drop" | "pause" | "start" | "cleared" | "unpark"; task: Task }
	// `lastOfTicket`: the task is an item naming a ticket, and no other item of that ticket is still open (omp lists it open, never listed it, or is not led).
	// `superseded`: a later item of the same ticket completes in the same list and is the one that marks the ticket.
	| { step: "flag"; task: Task; lastOfTicket: boolean; superseded?: boolean }
	// A task omp's list has and the plan lacks, or a closed one omp's list wants open again (named by the plan's phase).
	// `start`: omp's list has it in progress, so it is started once appended.
	// `reopen`: the finished or dropped task the list moved back to open: its own issue is reopened.
	| { step: "append"; phase: string; content: string; start?: boolean; reopen?: Task };

const nativeOpen = (status: NativeStatus | undefined) => status === "pending" || status === "in_progress";

// Whether `task`, an item naming a ticket, is that ticket's last open item once `listed` is omp's list: another item of it counts as closed once the list has it
// completed, abandoned or just removed; one omp never listed, or this session does not lead, is still open. A ticket that is also the plan parent (`isParent`) is kept open by every open plain task too.
export function lastOfTicket(tasks: readonly Task[], prev: ReadonlyMap<string, NativeStatus>, listed: ReadonlyMap<string, NativeStatus>, led: (task: Task) => boolean, task: Task, isParent: (ticket: string) => boolean = () => false): boolean {
	const ticket = task.ticket;
	if (!ticket) return false;
	const keeps = (other: Task) => OPEN.has(other.status) && other.content !== task.content
		&& (nativeOpen(listed.get(other.content)) || (!listed.has(other.content) && (!prev.has(other.content) || !led(other))));
	return !tasks.some(other => (other.ticket === ticket || (!other.ticket && isParent(ticket))) && keeps(other));
}

// The plan follows what CHANGED in omp's list, not every difference from Kata: a Kata-side change (an agent's `kata close`, a hand-back) stands while omp's status for that task is the one at the last mirror.
// `prev`: content -> status of the last mirrored list. `led`: the task is this session's to change. omp keeps one task per content across phases, so the diff ignores a phase change of a known task (see `movePhases`).
// `owed`: contents whose issue was never created; one since completed is still created.
// `tried`: contents an interrupted pass was creating when it stopped, whose issue may exist without the pass having recorded it: for a task Kata holds, they stand as mirrored in that status.
// `fresh`: steps of a new plan that have no issue of their own yet, so a closed one of the same title is an earlier plan's (see `NativeMemory`).
export function diffNativeList(tasks: readonly Task[], prev: ReadonlyMap<string, NativeStatus>, next: readonly NativeItem[], led: (task: Task) => boolean, isParent?: (ticket: string) => boolean, tried: ReadonlyMap<string, NativeStatus> = new Map(), fresh: ReadonlySet<string> = new Set(), owed: ReadonlyMap<string, Owed> = new Map(), readingOf: (content: string) => Reading | undefined = itemTicket): NativeStep[] {
	const listed = new Map<string, NativeItem>();
	for (const item of next) if (!listed.has(item.content)) listed.set(item.content, item);
	const copies = groupsOf(tasks);
	const statuses = new Map([...listed].map(([content, item]) => [content, item.status] as const));
	const removals: NativeStep[] = [], settles: NativeStep[] = [], adds: NativeStep[] = [], starts: NativeStep[] = [];
	// The flag step that is the last one of its ticket: one ticket gets one such step per mirror, the later item of a call that completes several.
	const lastFlag = new Map<string, Extract<NativeStep, { step: "flag" }>>();
	for (const task of tasks) if (OPEN.has(task.status) && !waitsOnPr(task) && !listed.has(task.content) && prev.has(task.content) && led(task)) removals.push({ step: "rm", task });
	for (const [content, item] of listed) {
		const wanted = item.status;
		const group = copies.get(content);
		const task = group && representative(group);
		// A content the plan lacks is appended when omp's list just added it or changed its status, or while its create has not succeeded (it is
		// then not in prev); one prev already had in this status was removed from the plan, and is not asked again on every unrelated change.
		// A step of a new plan is added also when the list says of it what it said before: what it said then was of another plan's issue.
		if (!task) { if (nativeOpen(wanted) ? prev.get(content) !== wanted || (fresh.has(content) && !readingOf(content)) : wanted === "completed" && owed.has(content)) adds.push({ step: "append", phase: item.phase, content, start: wanted === "in_progress" }); continue; }
		const before = prev.get(content) ?? tried.get(content);
		// A step repeated after its finished twin, whose own issue was never created: the twin is not it.
		if (owed.has(content) && !OPEN.has(task.status) && wanted === "completed") { adds.push({ step: "append", phase: item.phase, content }); continue; }
		// Kata's state decides for a step of a new plan, not what the list last said: the append makes its new issue, and a dropped one is restored.
		if (fresh.has(content) && !task.ticket && !OPEN.has(task.status) && nativeOpen(wanted)) {
			// An earlier plan's step is this one only under the same phase; a list that names none cannot tell them apart by it.
			const last = group!.filter(t => item.unnamed || t.phase === item.phase).at(-1);
			if (last?.status !== "abandoned") adds.push({ step: "append", phase: item.phase, content, start: wanted === "in_progress" });
			else if (wanted === "in_progress") starts.push({ step: "start", task: last });
			else adds.push({ step: "append", phase: item.phase, content, reopen: last });
			continue;
		}
		// Of an item somebody else holds only a new start is tried, so that Kata's refusal is shown; nothing else the list says of it is written.
		if (task.owner && OPEN.has(task.status)) {
			if (wanted === "in_progress" && before !== wanted && task.status === "pending") starts.push({ step: "start", task });
			continue;
		}
		// Steps on an open task reach every open copy of the content (one title in several phases) that this session leads.
		const mine = (group ?? []).filter(c => OPEN.has(c.status) && led(c));
		if (before === wanted || (!mine.length && !led(task))) continue;
		const open = OPEN.has(task.status);
		if (wanted === "abandoned") { for (const c of mine) settles.push({ step: "drop", task: c }); }
		else if (wanted === "completed") {
			// Already closed in Kata (the agent closed it before marking it done): only the completed bookkeeping is left, e.g. a stale needs-review.
			if (open) for (const c of mine) {
				const step: Extract<NativeStep, { step: "flag" }> = { step: "flag", task: c, lastOfTicket: lastOfTicket(tasks, prev, statuses, led, c, isParent) };
				if (step.lastOfTicket) { const earlier = lastFlag.get(c.ticket!); if (earlier) { earlier.lastOfTicket = false; earlier.superseded = true; } lastFlag.set(c.ticket!, step); }
				settles.push(step);
			}
			else if (!task.ticket) settles.push({ step: "cleared", task });
		}
		// A task closed in Kata that omp's list wants open: reopened only when omp had it finished (or never listed it). One omp had open
		// was closed in Kata on purpose.
		else if (!open) {
			// A ticket item still starts, so that the plugin says the ticket is closed and never reopened.
			if (before !== undefined && nativeOpen(before) && !(task.ticket && wanted === "in_progress")) continue;
			// A repeated step leaves closed issues behind it: the newest is the one the list last had.
			const last = task.ticket ? task : group!.at(-1)!;
			// A finished or dropped task is reopened by its issue; a ticket item is appended again.
			if (wanted === "pending") adds.push({ step: "append", phase: task.phase, content, ...(!task.ticket ? { reopen: last } : {}) });
			else starts.push({ step: "start", task: last });
		}
		// A task Kata has in progress that omp's list just started: its session released it (or never held it), so the start marks it for this one.
		else if (wanted === "in_progress") { for (const c of mine) if (c.status === "pending" || c.released) starts.push({ step: "start", task: c }); }
		else if (before === "in_progress") { for (const c of mine) if (c.status === "in_progress") settles.push({ step: "pause", task: c }); }
		else if (wanted === "pending" && before === "completed") { for (const c of mine) if (c.waiting) settles.push({ step: "unpark", task: c }); }
	}
	return [...removals, ...settles, ...adds, ...starts];
}

const mapOf = <T>(value: unknown) => new Map<string, T>(Object.entries(typeof value === "object" && value ? value as Record<string, T> : {}));
// Why an item has no open issue: Kata refused its create or the restore of its dropped one, or refused what had to come first, or was out of reach, or (`outage` too) the hook was cut off before the create landed.
export type Owed = "create" | "restore" | "setup" | "outage";
// A list change the pass wrote nothing of, as a spawn had reserved `ref`: the list said `status` and Kata last took `from` (undefined: nothing of it). Owed until a pass
// finds that a subagent took the item since, or finds it free and writes it. `takes` and `handedBack`: what the delegate records and the item showed when the change was
// skipped (see `Delegates.takes`), so that an earlier subagent's run is not read as a new one.
export type Skipped = { ref: string; status: NativeStatus; from?: NativeStatus; takes: string[]; handedBack?: string };
export type NativeMemory = {
	prev: Map<string, NativeStatus>;
	skipped: Map<string, Skipped>;
	// The list the running or last pass got, whether or not its steps landed. Saved where it differs from `prev` (a step failed), so the next process judges by it too.
	submitted?: Map<string, NativeStatus>;
	// The host's phase per content at the same mirror: a `{phase}` target of a todo call names the host's phases, which Kata's `todo.phase` may no longer match.
	phase: Map<string, string>;
	// The host's order of the list at the same mirror: the plan shows the listed tasks in it (`ordered`).
	order: string[];
	// Whether the host's list had phases (an emptied list still has them), as omp's own check of `todo` calls without an op reads it.
	listed: boolean;
	// Contents whose issue was never created, and why.
	owed: Map<string, Owed>;
	// What the plan held when it moved to another parent: the list may still show these, and they stay the old parent's. `true`: left open there (somebody else's).
	past: Map<string, boolean>;
	// Open contents of a new plan (omp's `todo init`; elsewhere a list sent after one with nothing left) until an open issue holds them.
	fresh: Set<string>;
	// Contents completed while Kata was out of reach, to name to the lead once it answers.
	offline: Set<string>;
	// The plan task each listed content stands for, by ref, and the plan parent those refs were read under: a title changed in Kata is still that issue.
	refs: Map<string, string>;
	refParent?: string;
	// The parent's uid, which finds the map again after a `kata move` renamed the parent's ref.
	refUid?: string;
	leaf?: string;
};
export type SavedNative = { prev: Record<string, NativeStatus>; submitted?: Record<string, NativeStatus>; phase: Record<string, string>; order?: string[]; listed?: true; owed?: Record<string, Owed>; past?: Record<string, boolean>; fresh?: string[]; offline?: string[]; refs?: Record<string, string>; refParent?: string; refUid?: string; leaf?: string; skipped?: Record<string, Skipped> };
const sameStatuses = (a: ReadonlyMap<string, NativeStatus>, b: ReadonlyMap<string, NativeStatus>) => a.size === b.size && [...a].every(([content, status]) => b.get(content) === status);
// The saved form of the memory; `leaf` goes in only when asked, as the comparison of snapshots leaves it out.
export const savedNative = (memory: NativeMemory, withLeaf = false): SavedNative | undefined => {
	const leaf = withLeaf ? memory.leaf : undefined;
	const submitted = memory.submitted && !sameStatuses(memory.submitted, memory.prev) ? memory.submitted : undefined;
	return submitted || memory.prev.size || memory.phase.size || memory.listed || memory.owed.size || memory.past.size || memory.fresh.size || memory.offline.size || memory.refs.size || memory.skipped.size || leaf
		? { prev: Object.fromEntries(memory.prev), ...(submitted ? { submitted: Object.fromEntries(submitted) } : {}), phase: Object.fromEntries(memory.phase), order: [...memory.order], ...(memory.listed ? { listed: true as const } : {}), ...(memory.owed.size ? { owed: Object.fromEntries(memory.owed) } : {}), ...(memory.past.size ? { past: Object.fromEntries(memory.past) } : {}), ...(memory.fresh.size ? { fresh: [...memory.fresh] } : {}), ...(memory.offline.size ? { offline: [...memory.offline] } : {}), ...(memory.refs.size ? { refs: Object.fromEntries(memory.refs), refParent: memory.refParent, refUid: memory.refUid } : {}), ...(memory.skipped.size ? { skipped: Object.fromEntries(memory.skipped) } : {}), ...(leaf ? { leaf } : {}) } : undefined;
};
export const nativeMemory = (saved: SavedNative | undefined, leaf?: string): NativeMemory => {
	const prev = mapOf<NativeStatus>(saved?.prev);
	// A snapshot from before the order was saved has the list's own order only as far as an object key keeps it.
	return { prev, skipped: mapOf<Skipped>(saved?.skipped), ...(saved?.submitted ? { submitted: mapOf<NativeStatus>(saved.submitted) } : {}), phase: mapOf<string>(saved?.phase), order: Array.isArray(saved?.order) ? saved.order.filter(content => typeof content === "string") : [...prev.keys()], listed: saved?.listed === true, owed: mapOf<Owed>(saved?.owed), past: mapOf<boolean>(saved?.past), fresh: new Set(Array.isArray(saved?.fresh) ? saved.fresh : []), offline: new Set(Array.isArray(saved?.offline) ? saved.offline : []), refs: mapOf<string>(saved?.refs), refParent: saved?.refParent, refUid: saved?.refUid, leaf };
};

// The accepted list of an update the host's hook may not have finished mirroring, kept beside the saved snapshot (a hook cut off at its deadline puts the snapshot's entries back as they were):
// `landed`: what each step the passes have done left in Kata, by content; `refs`: the issue of each step a pass created; `tried`: the issues a pass was creating (one may exist that no pass recorded); `sent`: the
// creates sent and not known to have failed (an outage leaves one that may exist), each with the issues of that title the plan held then: with its `refs` entry, or else only with another such issue, the create landed, pays the title's debt and stands as made, and with neither the step is owed one; `done`: the last pass over `list` took every
// step (the host clears the record once that pass is saved); `told`: the missing steps the lead was last told of.
export type InterruptedUpdate = { parent?: string; parentUid?: string; list: NativePhase[]; landed: Record<string, NativeStatus>; tried: Record<string, NativeStatus>; refs?: Record<string, string>; sent?: Record<string, string[]>; told?: string };

// The ops Kata's rules check on a list change; any other op the host names (an append) is not refused.
const CHECKED_OPS: ReadonlySet<string> = new Set(["init", "rm", "start", "done", "drop"]);
// The ops that set a task's status, and the status each sets.
const STATUS_OPS: ReadonlyMap<string, NativeStatus> = new Map([["start", "in_progress"], ["done", "completed"], ["drop", "abandoned"]]);
// The notices a todo result puts first: what the call's own drop or removal did.
const OWN_LINES: ReadonlySet<TodoNotice["kind"]> = new Set(["closed", "ticket-open", "closing", "waiting", "delayed", "failed"]);
// A ticket item Kata cannot track, so the mirror leaves it out: the error carries what the call's result tells the model.
export type Unresolved = Omit<Extract<TodoNotice, { kind: "unresolved" }>, "kind">;
export class UnresolvedItem extends Error {
	constructor(message: string, readonly items: Unresolved[], cause?: unknown) { super(message, { cause }); }
}
// A failure of a mirror pass: `outage` is Kata being out of reach (the next change tries again), anything else a refusal.
// `task` is the task whose step Kata refused (none: a refused setup, init or parent mark); `removed` marks a refused removal (of a plain
// task, or of a ticket item), whose item has left omp's list, so it is worded apart from the other steps.
type MirrorFailure = { error: unknown; outage: boolean; task?: { content: string; ref?: string }; removed?: "task" | "ticket"; status?: true; landed?: "start" | "label"; again?: true; unmade?: true; reopen?: true };

// A step's change landed in Kata and only a later write of the same step failed (`status`: the ticket's todo.status; `start`: starting an item just
// added; `label`: the review label after the flag comment): the warning names that write, not the whole change. An outage is retried by the next mirror.
class AfterLanded extends Error {
	constructor(readonly step: "status" | "start" | "label", cause: unknown) { super(messageOf(cause), { cause }); }
}
export const afterLanded = (step: "status" | "start" | "label") => (error: unknown): never => { throw new AfterLanded(step, error); };

// What the mirror takes from the engine: the session's state and the plan operations a mirror pass and a refusal are made of.
interface NativeMirrorEngine {
	state: SessionState;
	memory(): Memory;
	currentId(): string | undefined;
	currentCtx(): HostContext | undefined;
	namespace: string;
	// Whether the host's own todo list is mirrored at all (see `CoreOptions.mirror`).
	native: boolean;
	// Each event of the host is a process of its own (see `CoreOptions.perEventProcess`).
	perEventProcess: boolean;
	// The uids of the plan's issues titled `content`, finished ones included, as last read.
	issuesTitled(content: string): string[];
	wording: ToolWording;
	listName: string;
	advice: ToolAdvice;
	timers: Timers;
	kata: Kata;
	debug(error: unknown): void;
	main(ctx: HostContext | undefined): boolean;
	serial<T>(fn: (job: Job) => Promise<T>, within?: Job): Promise<T>;
	bounded<T>(promise: Promise<T>, ms?: number): Promise<T | undefined>;
	now(): number;
	persist(job: Job): boolean;
	uiOf(ctx: HostContext | undefined): HostContext["ui"] | undefined;
	wentDown(error: unknown): void;
	probe(job: Job, cwd: string): Promise<boolean>;
	isLeadCall(job: Job): boolean;
	// Whether the files this session wrote are all docs or data, so the close it is asked for names evidence a test is not.
	noTest(job: Job): boolean;
	delegates: Pick<Delegates, "tookRef" | "holds" | "reserves" | "takes" | "liveHolder" | "assignment" | "agentOf" | "recordOf" | "noteLeftTicket" | "leftTickets" | "tellLeft" | "leadToldLeft" | "markLeadToldLeft">;
	leads(task: Task): boolean;
	delegatedTask(task: Task): boolean;
	// A plan item's reading (the saved one of an item the plan holds, else what the operation read), its ticket, and the project names this core knows.
	readingOf(job: Job, content: string): Reading | undefined;
	ticketOf(job: Job, content: string): string | undefined;
	readItems(job: Job, contents: readonly string[], cwd: string): Promise<unknown>;
	// Whether the plugin still owes the task's close (delayed by Kata's throttle, or held for its children): it is not left out, and not refused.
	closing(ref: string): boolean;
	// Holds each op's phase-link rebuild until the returned call; `followList` then does it once, after the list's phase order and left-out tasks.
	holdLinks(): () => void;
	// The plan's last phase, where an item with no phase goes; undefined for a plan with none yet.
	lastPhase(): string | undefined;
	// Puts the list's items whose phase it no longer has (`names`: its phases) under the one `listedAs` answers.
	movePhases(job: Job, cwd: string, names: ReadonlySet<string>, listedAs: (task: Task) => string | undefined): Promise<void>;
	followList(job: Job, listed: readonly string[] | undefined, held: () => ReadonlySet<string>, stale: boolean): Promise<void>;
	// The reads and writes of an issue that Kata's ownership rules guard.
	issues: Pick<IssueGuard, "owned" | "work" | "markReview" | "flagForReview">;
	plan: PlanOps;
	unassigned(ctx: HostContext): boolean;
	entryRefusal(ctx: HostContext): "identity" | "unassigned" | undefined;
	forkSource(ctx: HostContext): string | undefined;
	owedNotices(ctx: HostContext, budget?: number, acks?: Array<() => void>, sent?: ReadonlyMap<string, NativeStatus>): Promise<{ delegate: TodoNotice[]; lead: string[] }>;
	nativePlanSection(ctx: HostContext): string | undefined;
	namedParentDue(ctx: HostContext, open: boolean, on?: Memory): unknown;
	namedParentNotices(job: Job, ctx: HostContext, on?: Memory): Promise<TodoNotice[]>;
	// The host sends its whole list without naming the change (see `CoreOptions`).
	wholeList: boolean;
	claimWhy(note: ClaimNote): ClaimWhy;
	claimNotice(note: ClaimNote, why: ClaimWhy): Extract<TodoNotice, { kind: "claim" }>;
	hintedRef(ref: string): boolean;
	saveSoon(): void;
}

const tipOf = (branch: readonly any[]): string | undefined => branch[branch.length - 1]?.id;

// What became of listed titles' issues since the list was mirrored: `renamed` in Kata, moved `away` from the plan (`ref` their ref now), or `unread`.
type Followed = { renamed: Map<string, { title: string; ref: string }>; away: Map<string, { ref: string; open: boolean }>; unread: Set<string> };
const nothingFollowed = (): Followed => ({ renamed: new Map(), away: new Map(), unread: new Set() });

export function createNativeMirror(e: NativeMirrorEngine) {
	const { state, memory, currentId, currentCtx, namespace, wording, listName, advice, kata, debug, main, serial, bounded, now, persist, uiOf, wentDown, probe, isLeadCall, delegates,
		leads, delegatedTask, closing, holdLinks, movePhases, followList, lastPhase, unassigned, entryRefusal, forkSource, owedNotices, nativePlanSection, namedParentDue, namedParentNotices, claimWhy, claimNotice, hintedRef, saveSoon, issues, plan, readingOf, ticketOf, readItems } = e;
	const { owned, work, markReview, flagForReview } = issues;
	const { settleTicket, note, noteKey, flagKey, unflag, inPlan, apply, transition, load, enterPlan, replayLocal, reopenParent, markAutomaticParent, ensureParent, parentSources, localTask } = plan;
	const parentKeys = sessionParentKeys(namespace);
	const noticeLine = (n: TodoNotice) => todoNoticeLine(n, advice);
	const sid = sessionIdOf;
	const SNAPSHOT_ENTRY = snapshotEntry(namespace);
	const lists = createAppliedLists(e.timers);
	const mirrorStamps = new Map<string, number>();
	// Renames a host reported with a list, by session, until a mirror pass of that session runs.
	const pendingRenames = new Map<string, NativeRename[]>();
	// The ids of the entries this core has read: the branch at a bind, a reload or a mirror pass, and every `getEntries` id at a bind or a reload.
	const seenIds = new Set<unknown>();
	// Set by a host that saves it (see `InterruptedUpdate`); none for any other host.
	let interrupted: InterruptedUpdate | undefined;
	// The record's last pass in THIS process took every step. Never saved: a save may be one a deadline made with the entries put back, so a record read from the file is always replayed.
	let finished: InterruptedUpdate | undefined;
	// A mirror pass is running: what it has changed in the memory is not saved yet.
	let passing = false;
	// Saves the host's state, the record with it (see `recovery.writer`).
	let write: (() => Promise<unknown>) | undefined;

	const nativeItems = (phases: NativePhase[]): NativeItem[] => phases.flatMap(p => p.tasks.map(t => ({ phase: p.name || "Tasks", ...(p.unnamed ? { unnamed: p.unnamed } : {}), content: t.content, status: t.status })));
	// Content → status of a list: the first copy of a text wins, as in omp's findTaskByContent and diffNativeList; blank contents are skipped.
	const statusMap = (items: readonly NativeItem[]) => {
		const map = new Map<string, NativeStatus>();
		for (const item of items) if (item.content.trim() && !map.has(item.content)) map.set(item.content, item.status);
		return map;
	};

	// omp's list stays the truth when Kata cannot take a change, and the next change repeats it all. An outage is shown once, until a pass has none. A refused parent setup, init or parent mark is
	// retried on the next change; a refused create with the next list, any other refused task step only when that task changes in the list, a refused removal never. Each distinct refusal is shown once, until a pass has no failure.
	const OUTAGE = "outage";
	const kindOf = (f: Pick<MirrorFailure, "task" | "removed">) => f.task === undefined ? "setup" : f.removed ? `rm-${f.removed}` : "step";
	const setupKey = (message: string) => JSON.stringify([message, "setup"]);
	const shownKey = (f: Pick<MirrorFailure, "error" | "task" | "removed">) => f.task === undefined ? setupKey(messageOf(f.error)) : JSON.stringify([messageOf(f.error), kindOf(f), f.task.content]);

	// A failure of a step's later write that Kata did not answer, and that the next change sends again, is an outage like any other: it takes Kata down and is shown once,
	// until a pass has none. A write nothing sends again always warns. Its line and the line of a plain outage have their own keys, so a pass with both shows both; a
	// pass that meets an outage an earlier pass showed, of either kind, shows neither again.
	const LANDED_OUTAGE = "outage-landed";
	const downAfterLanded = (f: MirrorFailure) => f.again && (f.status || f.landed) && outageOf(f.error);
	const landedKey = (f: MirrorFailure) => JSON.stringify([messageOf(f.error), f.status ? "status" : f.landed, f.task?.content]);

	function report(ctx: HostContext, all: MirrorFailure[]) {
		if (!all.length) { memory().notices.clear(); return; }
		const wasDown = memory().notices.has(OUTAGE) || memory().notices.has(LANDED_OUTAGE);
		const plainDown = all.find(f => f.outage), landedDown = all.find(downAfterLanded);
		if (!plainDown) memory().notices.delete(OUTAGE);
		if (!landedDown) memory().notices.delete(LANDED_OUTAGE);
		const down = [plainDown, landedDown].find(f => f && outageOf(f.error));
		if (down) wentDown(down.error);
		if (wasDown) { if (plainDown) memory().notices.add(OUTAGE); if (landedDown) memory().notices.add(LANDED_OUTAGE); }
		for (const f of all) {
			if (!f.status && !f.landed) continue;
			const outage = downAfterLanded(f);
			const key = outage ? LANDED_OUTAGE : landedKey(f);
			if (outage ? wasDown : memory().notices.has(key)) continue;
			memory().notices.add(key);
			debug(f.error);
			const why = messageOf(f.error), again = !!f.again, hub = isHubOutage(f.error);
			uiOf(ctx)?.notify?.(f.status ? mirrorStatusFailedLine(why, again, hub)
				: f.landed === "start" ? mirrorStartFailedLine(f.task!.content, why, again, hub)
				: mirrorLabelFailedLine(f.task!.content, why, again, hub), "warning");
		}
		const failures = all.filter(f => !f.status && !f.landed);
		const groups = new Map<string, MirrorFailure[]>();
		for (const f of failures) {
			if (f.outage ? wasDown : memory().notices.has(shownKey(f)) || (f.task !== undefined && memory().notices.has(setupKey(messageOf(f.error))))) continue;
			const group = f.outage ? OUTAGE : JSON.stringify([messageOf(f.error), kindOf(f), !!f.task?.ref]);
			groups.set(group, [...(groups.get(group) ?? []), f]);
		}
		for (const [group, members] of groups) {
			const { error, removed } = members[0], message = messageOf(error);
			debug(error);
			if (group === OUTAGE) {
				memory().notices.add(OUTAGE);
				uiOf(ctx)?.notify?.(mirrorOutageLine(message, listName, isHubOutage(error)), "warning");
				continue;
			}
			for (const f of members) memory().notices.add(shownKey(f));
			const tasks = [...new Map(members.flatMap(f => f.task ? [[f.task.content, f.task] as const] : [])).values()];
			const line = mirrorRefusedLine(message, mirrorStaysLine(listName, tasks, removed));
			uiOf(ctx)?.notify?.(line, "warning");
			// A step that got no issue would look tracked to the agent: it is told on its todo result, not only the user.
			if (!removed && members.some(f => !f.task?.ref || f.reopen) && !(error instanceof UnresolvedItem)) pushNotice(ctx, { kind: "lead", line });
		}
	}

	const statusFailure = (error: unknown): MirrorFailure => ({ error, outage: false, status: true });

	function failureOf(error: unknown, task?: MirrorFailure["task"], removed?: MirrorFailure["removed"]): MirrorFailure {
		if (error instanceof AfterLanded) {
			const again = outageOf(error) || state.plan.local;
			return { error: error.cause, outage: false, task, removed, ...error.step === "status" ? { status: true as const } : { landed: error.step }, ...(again ? { again: true as const } : {}) };
		}
		return outageOf(error) || state.plan.local ? { error, outage: true } : { error, outage: false, task, removed };
	}

	// A plan task marked completed while its issue names an open PR (`work.pr_url`): its work is done here and waits on the merge. The issue stays open
	// with `todo.status=completed` and attention asking for the merge; the close, with the merged PR as evidence, stays the agent's. The comment's key makes it once-only.
	async function parkOnPr(job: Job, task: Task, cwd: string): Promise<void> {
		let decision = await owned(kata.fresh(job), task.ref, cwd, { mayClaim: "check", revision: task.revision });
		// A task blocked on several PRs waits on all of them.
		const saved = waitPrs(decision.metadata ?? {}), prs = saved[0] === task.prUrl ? saved : [task.prUrl!], waited = prs.join(", ");
		// The comment's key holds the PR: a task parked again on another PR gets its own comment, and the same PR after a restart none.
		await kata.run(job, ["comment", task.ref, "--idempotency-key", `${namespace}-native-parked:${digest(task.ref, waited)}`, "--body", parkedComment(task.content, listName, waited)], cwd);
		try {
			// Over somebody else's question the wait is recorded and shown once that is gone; the comment above names its PR.
			decision = await plan.writeWait(job, task.ref, cwd, decision, { kind: "merge", prs, message: waitingOnMerge(waited) }, true);
			await work(job, task.ref, META.status, "completed", cwd, decision);
			if (task.review) await markReview(job, task, false, cwd);
			task.waiting = true;
			task.prs = prs.length > 1 ? prs : undefined;
		} catch (error) { throw new AfterLanded("status", error); }
	}

	// A ticket's last open item is done. The ticket is read and checked as the actor's own before anything is written, so a ticket another actor or
	// teammate claimed, or a delegate holds, gets no comment. An open ticket gets the comment and then `todo.status=completed`, and stays open, with
	// its attention and claim as they were. A ticket closed since (the agent's own close) is no error: the item is simply completed. A write that
	// conflicts with another change reads the ticket once more. `delegates.holds` is true here only when a delegate started for the ticket after the
	// item was planned as led (a led item is never one a delegate holds): the item is commented on without the close advice, since its delegate closes it.
	async function doneTicket(job: Job, task: Task, cwd: string): Promise<void> {
		const ticket = task.ticket!, delegated = delegates.holds(ticket);
		let decision: KataIssue | undefined;
		if (!delegated) {
			const shown: KataIssue = (await kata.show(kata.fresh(job), ticket, cwd)).issue;
			memory().ticketClosed.set(ticket, shown.status !== "open");
			if (shown.status === "open") decision = await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET });
		}
		await note(job, task, "native-done", ticketItemDoneNote(task.content, listName, delegated), cwd);
		if (!decision) return;
		plan.sayStands(ticket, decision);
		// A delegate's done on a ticket it was not assigned leaves that ticket for the lead to close: the record carries it to both todo results.
		if (!isLeadCall(job)) { const record = delegates.recordOf(job.ctx ?? currentCtx()); if (record) delegates.noteLeftTicket(record, ticket, task.content); }
		await writeTicketStatus(job, ticket, cwd, "completed", decision).catch(afterLanded("status"));
	}

	// `superseded`: a later item of the same ticket completes in the same pass and writes the ticket's status, so this one writes none.
	async function flagCompleted(job: Job, task: Task, lastOfTicket: boolean, cwd: string, superseded = false): Promise<void> {
		// An item whose close is only owed is not completed without one: a flag written now would also move it off what that close stands on.
		if (closing(task.ref)) return;
		const key = task.ticket ? flagKey(task) : `${namespace}-native-done:${digest(task.ref)}`;
		const flag = `${key}:${lastOfTicket}`;
		// A plain task that names a PR and is not yet parked on it is done afresh whatever an earlier flag said.
		if ((memory().flagged.has(flag) && !(!task.ticket && task.prUrl && !task.waiting)) || (!task.ticket && task.review && !task.prUrl)) return;
		if (!task.ticket) {
			if (task.prUrl) await parkOnPr(job, task, cwd);
			else await flagForReview(job, task, key, completedUnclosedFlag(task.content, listName), cwd, afterLanded("label"));
		} else {
			if (lastOfTicket) await doneTicket(job, task, cwd);
			else {
				// An earlier item of a ticket that still has open items: a plain done comment, and the plan has it done, so the last one is seen as last.
				await note(job, task, "native-done", ticketItemDoneEarlierNote(task.content, listName), cwd);
				if (WORKING.has(task.status) && !superseded) await settleTicket(job, task, cwd, true);
			}
			task.status = "completed";
			task.blocker = undefined; task.pr = undefined; task.prs = undefined; task.prState = undefined;
		}
		delete task.reopened;
		memory().flagged.add(flag);
	}

	// Writes a ticket's `todo.status` under the revision `decision` was read at. A write that conflicts with another change (Kata's revision_conflict)
	// reads the ticket once more and tries again, unless it was closed meanwhile or its status is no longer the one read; any other failure throws.
	async function writeTicketStatus(job: Job, ticket: string, cwd: string, value: "completed" | "pending" | "in_progress", decision: KataIssue): Promise<void> {
		try { await work(job, ticket, META.status, value, cwd, decision); }
		catch (error) {
			if (!isKataCode(error, "revision_conflict")) throw error;
			debug(error);
			const again: KataIssue = (await kata.show(kata.fresh(job), ticket, cwd)).issue;
			memory().ticketClosed.set(ticket, again.status !== "open");
			// Someone else wrote the status since it was read: theirs stands.
			if (again.status !== "open" || again.metadata?.[META.status] !== decision.metadata?.[META.status]) return;
			await work(job, ticket, META.status, value, cwd, await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET }));
		}
	}

	// Sets an open ticket's `todo.status` to `completed`, or back from completed to `value`: read fresh and checked as the actor's own first (a refusal
	// throws). A ticket closed meanwhile is left, so is one already as wanted, and one that does not read completed when it is set back.
	async function setTicketStatus(job: Job, ticket: string, cwd: string, value: "completed" | "pending" | "in_progress"): Promise<void> {
		const shown: KataIssue = (await kata.show(kata.fresh(job), ticket, cwd)).issue;
		const completed = shown.metadata?.[META.status] === "completed";
		memory().ticketClosed.set(ticket, shown.status !== "open");
		if (shown.status !== "open" || completed === (value === "completed")) return;
		await writeTicketStatus(job, ticket, cwd, value, await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET }));
	}

	// The plan-parent ticket, once no plain task under it is open and every item naming it is done in the plan (a dropped item does not count, as for any ticket, but
	// one must be completed): its `todo.status` is set completed, as the done of a lone item sets it. `assigned`: the ticket a delegate was assigned, which its delegate
	// closes and is never marked here. `reopened`: a plain task is open again, so a parent that reads completed is set back to pending.
	async function settleParentTicket(job: Job, cwd: string, assigned: string | undefined, reopened: boolean): Promise<void> {
		const parent = state.plan.parent;
		if (!parent || (assigned && sameRef(parent, assigned))) return;
		const items = state.plan.tasks.filter(t => t.ticket && sameRef(t.ticket, parent));
		if (!items.some(t => t.status === "completed") || items.some(t => OPEN.has(t.status))) return;
		const plainOpen = state.plan.tasks.some(t => !t.ticket && OPEN.has(t.status));
		if (!plainOpen) await setTicketStatus(job, items[0].ticket!, cwd, "completed");
		else if (reopened) await setTicketStatus(job, items[0].ticket!, cwd, "pending");
	}

	// A ticket item this session completed that the plan has open again with no step to say so (a /tree or a fork back to a branch that had it open) is done afresh,
	// and its ticket, which reads completed, goes back to the item's status.
	async function reopenResumedItems(job: Job, failures: MirrorFailure[]): Promise<void> {
		for (const task of state.plan.tasks) {
			if (!task.ticket || !OPEN.has(task.status) || (!memory().flagged.has(`${flagKey(task)}:true`) && !memory().flagged.has(`${flagKey(task)}:false`))) continue;
			unflag(task);
			await setTicketStatus(job, task.ticket, state.plan.workspace, task.status === "in_progress" ? "in_progress" : "pending").catch(error => { debug(error); failures.push(statusFailure(error)); });
		}
	}

	// The Kata lines of a todo result (see TodoNotice): what a mirror pass did for a dropped or removed task, kept until a result takes them.
	// A ticket item is only commented on; a plan task's issue is closed as wontfix. A local plan has no issue to close, so it says nothing.
	// A pass for a session the core has left behind tells nothing: its lines would reach another session's result.
	function pushNotice(ctx: HostContext, notice: TodoNotice): void {
		if (sid(ctx) === currentId() && !state.plan.local) memory().todoNotices.push(notice);
	}

	// Each ticket item the mirror left out is told once: a list the mirror refuses is tried again at the next change, and would tell it again.
	function tellUnresolved(ctx: HostContext, error: UnresolvedItem): void {
		for (const item of error.items) {
			const key = `${item.ref}\0${item.content}`;
			if (memory().toldUnresolved.has(key)) continue;
			memory().toldUnresolved.add(key);
			pushNotice(ctx, { kind: "unresolved", ...item });
		}
	}
	function noteDropped(ctx: HostContext, task: Task, wasOpen: boolean, { settled }: Call): void {
		if (sid(ctx) === currentId()) memory().toldWaiting.delete(task.ticket ?? task.ref);
		if (wasOpen) pushNotice(ctx, task.ticket ? { kind: "ticket-open", ref: task.ticket, content: task.content, ...settled ? { written: settled.owner ? "claimed" as const : "pending" as const } : {} } : { kind: "closed", ref: task.ref, content: task.content });
	}
	async function noteDropFailure(job: Job, ctx: HostContext, task: Task, error: unknown, outage: boolean): Promise<void> {
		const ref = task.ticket ?? task.ref, base = { ref, content: task.content };
		if (error instanceof ClosePending) return pushNotice(ctx, { kind: "delayed", ...base });
		// An outage is retried by the next mirror: told once, not on every later call.
		if (outage) {
			if (sid(ctx) !== currentId() || memory().toldWaiting.has(ref)) return;
			memory().toldWaiting.add(ref);
			return pushNotice(ctx, { kind: "waiting", ...base, ticket: !!task.ticket });
		}
		// The close may have landed before a later write of the step failed: the issue is closed then.
		const landed = !task.ticket && await kata.show(kata.fresh(job), ref, state.plan.workspace).then(shown => shown.issue.status === "closed", () => false);
		pushNotice(ctx, landed ? { kind: "closed", ...base } : { kind: "failed", ...base, ticket: !!task.ticket, reason: reasonOf(error) });
	}

	// The tasks the plan has open that a list leaves dropped or removed, which the last mirrored list had open and whose unfinished close was not told yet.
	function droppedBy(phases: NativePhase[]) {
		const now = statusMap(nativeItems(phases));
		return listedTasks().filter(t => OPEN.has(t.status) && !waitsOnPr(t) && !memory().toldWaiting.has(t.ticket ?? t.ref) && nativeOpen(state.native.prev.get(t.content)) && !nativeOpen(now.get(t.content)) && now.get(t.content) !== "completed" && leads(t));
	}

	// The ticket items this model call's `todo done` completes (`callDone`, set by `listRefusal` before the call commits) that are the last open item of an
	// open ticket, from the call's list and the plan as last read. `open`: the mirror has not marked them yet. A ticket the plugin read as closed, and an item whose
	// plan status is completed without a done of ours (the ticket was closed outside the mirror), give none. A /todo completion is never in `callDone`.
	function doneTicketItems(ctx: HostContext, phases: NativePhase[], open: boolean): Task[] {
		if (!main(ctx) || sid(ctx) !== currentId() || state.plan.local || !memory().callDone.size) return [];
		const listed = statusMap(nativeItems(phases));
		const parent = state.plan.parent, isParent = (ticket: string) => parent !== undefined && sameRef(ticket, parent);
		return state.plan.tasks.filter(t => {
			if (!t.ticket || !memory().callDone.has(t.content) || listed.get(t.content) !== "completed" || memory().ticketClosed.get(t.ticket) === true || !leads(t)) return false;
			const key = noteKey(t, "native-done");
			if (open ? !OPEN.has(t.status) : memory().toldDone.has(key) || !(OPEN.has(t.status) || memory().flagged.has(`${flagKey(t)}:true`))) return false;
			return lastOfTicket(state.plan.tasks, state.native.prev, listed, leads, t, isParent);
		});
	}

	// The `ticket-done` lines of a todo result, one per ticket, built from the list and what the plugin last read, so a result never waits on Kata for them:
	// when Kata is too slow for the call's own read, the line is told from that (a ticket the plugin has not seen closed is told as open), and the mirror's own
	// ownership check then runs when it catches up. The lead's result only: a delegate closes its ticket before its last item is done, or leaves it to the lead.
	function ticketDoneNotices(ctx: HostContext, phases: NativePhase[]): TodoNotice[] {
		const told = new Map<string, TodoNotice>();
		for (const task of doneTicketItems(ctx, phases, false)) {
			memory().toldDone.add(noteKey(task, "native-done"));
			told.set(task.ticket!, { kind: "ticket-done", ref: task.ticket!, content: task.content });
		}
		if (main(ctx) && sid(ctx) === currentId()) memory().callDone = new Set();
		return [...told.values()];
	}

	// The `ticket-leave` line of a delegate's todo result and the `ticket-done` lines of its lead's, one per ticket a delegate marked done without being assigned
	// it (see `doneTicket`), each told once. The lead's line does not wait for the delegate's: a delegate may never make another todo call. A ticket the lead's
	// read finds closed is not told. A line the lead's closed-ticket read has no time left for (or that did not finish in time) is held for its next todo result,
	// with no read queued; the third result sends it unchecked, with no read, so it may name a ticket closed moments earlier. The tries are counted in memory only.
	// The told keys go into the lead's snapshot, so a resumed lead does not tell it again.
	const heldTries = new Map<string, number>();
	// `acks`: the told mark of each ticket is left for the caller to run once its answer is set (see `delegates.owed`); until then the next result checks and tells the ticket again.
	// A session bound while a ticket was read has its own tickets to tell: the loop stops.
	async function handoffNotices(ctx: HostContext, left: () => number, acks?: Array<() => void>): Promise<TodoNotice[]> {
		if (!main(ctx)) {
			return delegates.tellLeft(ctx).map((d): TodoNotice => ({ kind: "ticket-leave", ref: d.ref, content: d.content }));
		}
		if (sid(ctx) !== currentId() || state.plan.local) return [];
		const out: TodoNotice[] = [];
		const started = currentId();
		for (const d of delegates.leftTickets()) {
			if (started !== currentId()) break;
			const key = `${d.agent.id}:${d.ref}`;
			if (delegates.leadToldLeft(d.agent.id, d.ref)) continue;
			const held = heldTries.get(key) ?? 0, unchecked = held >= 2;
			if (!unchecked && left() <= 0) { heldTries.set(key, held + 1); continue; }
			if (!acks) delegates.markLeadToldLeft(d.agent.id, d.ref);
			// A read queued for this session finds the plan of the one bound when it runs: it asks nothing then, and the ticket is not told.
			const bound = currentId(), workspace = state.plan.workspace;
			const closed = unchecked ? false : await bounded(serial(async job => bound !== currentId() || (await kata.show(kata.fresh(job), d.ref, workspace)).issue.status !== "open"), left()).catch(() => false);
			if (closed === undefined) { if (!acks) delegates.markLeadToldLeft(d.agent.id, d.ref, false); heldTries.set(key, held + 1); continue; }
			if (closed !== true) out.push({ kind: "ticket-done", ref: d.ref, content: d.content, by: d.agent.name });
			if (acks) acks.push(() => { delegates.markLeadToldLeft(d.agent.id, d.ref, true, d.entry); saveSoon(); }); else saveSoon();
		}
		return out;
	}

	// When `listRefusal` last gave up waiting on Kata: the result that follows has used omp's time, so its notice does not wait again.
	let applyStalledAt = -Infinity;
	// The Kata lines for the result of a todo call whose list is `phases`, or undefined when Kata did nothing worth telling. A call that drops or removes tasks, one made while a claim
	// waits to be told and the plan has no parent yet, one for a list nothing else mirrors (`applies`: a delegate's), and one that completes the last open item of an open ticket wait
	// (at most `LIMITS.todoApplyMs`) for the mirror, since omp's own mirror does not hold the result; a task whose Kata step has not finished by then is reported as still running.
	// The `ticket-done` line comes from the list and the plan as last read (see `ticketDoneNotices`), so it is told whether or not the wait ran out.
	// Whether a claim line may still depend on the mirror, while the plan has no parent: a note whose adoption is not settled, or a call that holds an open
	// item the mirror turns into what the line needs (a plain item makes the parent; while the plan has no tasks, a ticket item makes the first one).
	function claimWait(phases: NativePhase[]): boolean {
		if (state.plan.parent || state.plan.local || !memory().claimNotes.size) return false;
		return [...memory().claimNotes.values()].some(n => !n.hadPlan && !n.outcome && n.proven && n.workspace && !hintedRef(n.ref)) || nativeItems(phases).some(item => nativeOpen(item.status) && (!state.plan.tasks.length || !ticketOf(NO_JOB, item.content)));
	}
	// `plan` (a lead's omp list, whose own mirror omp queues without holding the result) also asks for the plan section: it is `plan` of the answer
	// when a mirror pass covering this list (the same list, or a newer one) took the whole of it, so a host that records it as sent need not send it again.
	// The result waits for that pass in the same wait and never starts one: it returns at once when a pass has covered the list already (omp sends no
	// replace for an unchanged list). `read` is the plan the model last read, from a result or a prompt: the section is left out when it is the same text.
	// A wait that ran out leaves the plan out, and the stall rule above applies to the results that follow; a result that did not wait never sets it.
	async function todoResult(ctx: HostContext, phases: NativePhase[], { applies = false, plan: wantsPlan = false, read, deferTold = false }: { applies?: boolean; plan?: boolean; read?: string; deferTold?: boolean } = {}): Promise<{ notice?: string; plan?: string; ack?: () => void }> {
		let deadline = now() - applyStalledAt < LIMITS.todoApplyMs ? 0 : now() + LIMITS.todoApplyMs;
		const left = () => Math.max(0, deadline - now());
		const session = sid(ctx) ?? "", listKey = listDigest(phases), since = lists.mark(), boundAtStart = currentId();
		// A session bound while this result waited has the plan and the notices now: none of them belong in it.
		const switched = () => boundAtStart !== undefined && boundAtStart !== currentId();
		// A Kata known to be down is asked once whether it is back; one that still is answers no plan, and the result does not wait for it.
		if (wantsPlan && state.scope === "down" && left()) {
			let answered = false;
			await bounded(serial(job => probe(job, ctx.cwd)).catch(debug).finally(() => { answered = true; }), Math.min(left(), LIMITS.downProbeMs));
			// A Kata that hangs: neither this result nor the ones that follow wait for it again.
			if (!answered) { applyStalledAt = now(); deadline = 0; }
		}
		let arrived = wantsPlan && state.scope !== "down" ? lists.wait(session, listKey, since, left()) : undefined;
		const open = nativeItems(phases).some(item => nativeOpen(item.status));
		if (open) memory().autoParentTold = false;
		const dropped = droppedBy(phases).map(t => ({ ref: t.ticket ?? t.ref, content: t.content, ticket: !!t.ticket }));
		let applied = true;
		// The pass for `phases` ran, or a newer list's, and every job queued before it is done.
		if ((applies || dropped.length || doneTicketItems(ctx, phases, true).length || claimWait(phases)) && !(wantsPlan && lists.outcome(session, listKey, since))) {
			// The wait above may have resolved from an earlier pass that failed: only this retry's pass, or a later one, answers for the result.
			const stale = arrived && !arrived.ran, retried = lists.mark();
			if (stale) lists.take(session, listKey);
			applied = await bounded(mirror(ctx, phases).then(() => serial(async () => true)), left()) === true;
			if (stale) arrived = lists.wait(session, listKey, retried, left(), true);
			if (switched()) { if (arrived) lists.take(session, listKey); return {}; }
		}
		if (switched()) return {};
		// The pass is waited for before any line is taken or marked told, so none is marked long before the result is known to be kept.
		const took = arrived && await arrived.done;
		if (arrived) {
			lists.take(session, listKey);
			if (switched()) return {};
		}
		const notices = memory().todoNotices.splice(0);
		if ((state.plan.parent || state.plan.tasks.length) && !state.plan.local) for (const [key, note] of memory().claimNotes) {
			// A bare claim the queue has not yet qualified stays until it has: its told mark is keyed by the qualified ref.
			if (note.qualifying) continue;
			const why = claimWhy(note);
			// A `next --claim` whose issue Kata has not shown as this actor's stays, for `adoptClaimed` to check.
			if (note.unchecked && why !== "outage" && why !== "folder") continue;
			memory().claimNotes.delete(key);
			if (note.failed || hintedRef(note.ref)) continue;
			// An item this call's list names is the claim worked as an item: nothing to advise, even before the mirror has appended it.
			const listed = nativeItems(phases).some(item => { const ticket = ticketOf(NO_JOB, item.content); return ticket !== undefined && hasRef(ticket, note.ref); });
			if (namesPlanParent(state.plan.parent, state.aliases, note.ref) || inPlan(note.ref) || listed || memory().toldClaims.has(toldKey(note.ref, why))) continue;
			memory().toldClaims.add(toldKey(note.ref, why));
			notices.push(claimNotice(note, why));
		}
		for (const d of dropped) {
			if (notices.some(n => "ref" in n && n.ref === d.ref)) continue;
			if (!applied) notices.push({ kind: "closing", ...d });
			// A pass that failed before any step ran left the task unmirrored, with nothing said.
			else if (!state.plan.local && nativeOpen(state.native.prev.get(d.content))) { memory().toldWaiting.add(d.ref); notices.push({ kind: "waiting", ...d }); }
		}
		// Only when the settlement audit will close the parent: one whose children are all wontfix is left open for review.
		if (!open && !memory().autoParentTold && state.plan.auto && state.plan.parent && !state.plan.local) {
			const parent = state.plan.parent, binding = { sessionId: state.plan.sessionId, auto: state.plan.auto }, workspace = state.plan.workspace, bound = currentId(), session = memory();
			const closes = await bounded(serial(async job => bound !== currentId() ? undefined : autoParentCloses(namespace, await kata.show(kata.fresh(job), parent, workspace), binding)), left());
			if (closes) { session.autoParentTold = true; notices.push({ kind: "auto-parent", ref: parent, closed: closes === "closed" }); }
			if (switched()) return {};
		}
		// Only a result that owes a line waits for the read; one that outlasts the wait leaves its lines owed to the next result.
		if (namedParentDue(ctx, open)) {
			const session = memory(), bound = currentId();
			await bounded(serial(async job => { if (bound === currentId()) session.todoNotices.push(...await namedParentNotices(job, ctx, session)); }), left());
			if (switched()) return {};
			notices.push(...session.todoNotices.splice(0));
		}
		// Last, so that it ends the result.
		const marks: Array<() => void> = [];
		// Judged by this result's own list: its pass may not have started.
		const owed = await owedNotices(ctx, left(), deferTold ? marks : undefined, statusMap(nativeItems(phases)));
		if (switched()) return {};
		const ack = deferTold ? () => { for (const mark of marks) mark(); } : undefined;
		// A result a session switch discards tells no ticket: each is marked told only once the result is kept.
		const handoff: Array<() => void> = [];
		const handed = await handoffNotices(ctx, left, handoff);
		if (switched()) return {};
		notices.push(...owed.lead.map((line): TodoNotice => ({ kind: "lead", line })), ...ticketDoneNotices(ctx, phases), ...handed);
		if (deferTold) marks.push(...handoff); else for (const mark of handoff) mark();
		// A delegate's finding and untracked line lead the result, as in the todo call.
		notices.unshift(...owed.delegate);
		// What the call's own drop or removal did comes before every other line.
		notices.sort((a, b) => +!OWN_LINES.has(a.kind) - +!OWN_LINES.has(b.kind));
		const lines = [...new Set(notices.map(noticeLine))];
		const joined = (all: string[]) => all.length ? all.join("\n") : undefined;
		// Read once the waits are over: the pass above may be the one that met the outage.
		const unrecorded = () => phases.some(p => p.tasks.length) && (state.plan.local || (state.scope === "down" || memory().notices.has(OUTAGE) || memory().notices.has(LANDED_OUTAGE)) && !sameStatuses(statusMap(nativeItems(phases)), state.native.prev)) ? [LIST_NOT_RECORDED] : [];
		if (!arrived) return { notice: joined([...lines, ...unrecorded()]), ...ack && { ack } };
		if (took === undefined && arrived.ran) applyStalledAt = now();
		// A list that adds a plain task the plan does not hold yet, answered by no pass in time, leaves its ref for the next prompt: said, so the model does not go looking.
		const unassigned = took === undefined && nativeItems(phases).some(item => nativeOpen(item.status) && !ticketOf(NO_JOB, item.content) && !state.native.prev.has(item.content) && !listedTasks().some(t => t.content === item.content));
		const notice = joined([...lines, ...unrecorded(), ...unassigned ? [REFS_PENDING] : []]);
		const section = took ? nativePlanSection(ctx) || undefined : undefined;
		return { notice, ...section !== undefined && section !== read && { plan: section }, ...ack && { ack } };
	}
	// Whether the map of listed titles to issues is the plan's: of its parent, also one a `kata move` renamed.
	function mapped(): boolean {
		const { refParent, refUid } = state.native, parent = state.plan.parent;
		return !state.plan.local && !!parent && !!refParent && (sameRef(refParent, parent) || namesPlanParent(parent, state.aliases, refParent) || (!!refUid && refUid === state.plan.uid));
	}

	// The plan's tasks under the titles the list knows them by: `refs` says which issue each title stands for, and a title says it only for an issue
	// no entry names. A task keeps Kata's title while the list holds that one for it. A task whose title stands for another issue is left out: nothing
	// the list says of the title is about it.
	function listedTasks(refs: ReadonlyMap<string, string> = state.native.refs): readonly Task[] {
		if (!refs.size || !mapped()) return state.plan.tasks;
		const plain = state.plan.tasks.filter(t => !t.ticket), named = new Set(refs.values());
		const titles = new Map<Task, string[]>(), claimed = new Set<string>(), own = new Set<string>();
		for (const [title, ref] of refs) {
			const task = plain.find(t => sameRef(t.ref, ref));
			// An entry whose issue is finished gives way to an open issue of the title no entry names, and in a new plan to the step's repeat.
			if (task && !OPEN.has(task.status) && (state.native.fresh.has(title) || plain.some(t => t.content === title && OPEN.has(t.status) && !named.has(t.ref)))) continue;
			claimed.add(title);
			if (task) titles.set(task, [...titles.get(task) ?? [], title]);
			if (task?.content === title) own.add(title);
		}
		return state.plan.tasks.flatMap(task => {
			const listed = titles.get(task);
			if (listed) return listed.includes(task.content) ? [task] : [{ ...task, content: listed[0]! }];
			// Another open issue beside one that has the title itself is a copy of the step.
			return !task.ticket && claimed.has(task.content) && !(OPEN.has(task.status) && own.has(task.content)) ? [] : [task];
		});
	}

	// Reads what became of each title's issue where the plan no longer holds it. A deleted issue is told and forgotten. An outage throws: the pass
	// cannot tell a moved step from a new one without the read. Any other failed read leaves the title `unread`.
	async function followRefs(job: Job, contents: Iterable<string>): Promise<Followed> {
		const followed = nothingFollowed();
		if (!mapped()) return followed;
		const { refs, fresh } = state.native, parent = state.plan.parent!, cwd = state.plan.workspace;
		for (const content of new Set(contents)) {
			const ref = refs.get(content);
			if (!ref) continue;
			let task = state.plan.tasks.find(t => !t.ticket && sameRef(t.ref, ref));
			if (!task) {
				try {
					const shown = await kata.show(job, ref, cwd);
					const now = await kata.qualify(job, shown.issue, cwd, ref);
					task = state.plan.tasks.find(t => !t.ticket && t.ref === now);
					if (task) {
						refs.set(content, task.ref);
						const mark = state.native.skipped.get(content);
						if (mark && sameRef(mark.ref, ref)) state.native.skipped.set(content, { ...mark, ref: task.ref });
					}
					else {
						const under = shown.parent?.qualified_id, open = shown.issue.status === "open";
						// A new plan's repeat of a finished step is a step of its own.
						if (fresh.has(content) && !open) refs.delete(content);
						else if (!under || !namesPlanParent(parent, state.aliases, under)) { followed.away.set(content, { ref: now, open }); fresh.delete(content); }
						continue;
					}
				} catch (error) {
					if (outageOf(error)) throw error;
					debug(error);
					if (!isKataCode(error, "issue_not_found")) { followed.unread.add(content); continue; }
					refs.delete(content);
					const line = deletedItemLine(content, ref);
					// A delegate's lead queue is never read for it.
					if (isLeadCall(job)) memory().lead.push({ key: `deleted:${ref}`, line });
					else memory().todoNotices.push({ kind: "lead", line });
					continue;
				}
			}
			const open = OPEN.has(task.status);
			if (task.content !== content && !(fresh.has(content) && !open)) followed.renamed.set(content, { title: task.content, ref: task.ref });
			if (open) fresh.delete(content);
		}
		return followed;
	}

	// Of the renamed steps, the ones whose new title `listed` holds: `adopted` where the earlier one is gone from it, else `twins`, one issue listed
	// under both. A title that stands for another issue is that issue's.
	function takenUp(followed: Followed, listed: ReadonlySet<string>) {
		const adopted: [string, string, string][] = [], twins: [string, string, string][] = [];
		for (const [from, { title, ref }] of followed.renamed) {
			const held = state.native.refs.get(title);
			if (!listed.has(title) || (held && !sameRef(held, ref))) continue;
			(listed.has(from) ? twins : adopted).push([from, title, ref]);
		}
		return { adopted, twins };
	}

	// The list's entry `from` is `to` from here on: it keeps its issue, and what `to` already holds of the rest stands.
	function rekey(from: string, to: string): void {
		const { prev, phase, refs, owed, past, offline, order } = state.native;
		const ref = refs.get(from);
		if (offline.delete(from)) offline.add(to);
		for (const map of [prev, phase, refs, owed, past, state.native.skipped] as Map<string, unknown>[]) {
			if (!map.has(from)) continue;
			if (!map.has(to)) map.set(to, map.get(from));
			map.delete(from);
		}
		if (ref) refs.set(to, ref);
		state.native.order = order.includes(to) ? order.filter(content => content !== from) : order.map(content => content === from ? to : content);
	}

	const moveRefs = (memory: NativeMemory, moved: (ref: string) => string): void => {
		for (const [title, mark] of memory.skipped) memory.skipped.set(title, { ...mark, ref: moved(mark.ref) });
		for (const [title, ref] of memory.refs) memory.refs.set(title, moved(ref));
		if (memory.refParent) memory.refParent = moved(memory.refParent);
	};

	// A project renamed in Kata: `moved` rewrites a ref of it, in the map and in the record of a cut-off pass.
	function renameRefs(moved: (ref: string) => string): void {
		moveRefs(state.native, moved);
		for (const [title, ref] of Object.entries(interrupted?.refs ?? {})) interrupted!.refs![title] = moved(ref);
	}

	// A step this core made: its issue is the title's from now on, also in the record of a pass that may be cut off before the list is remembered.
	function made(title: string, ref: string): void {
		const parent = state.plan.parent;
		if (!e.native || !parent || state.plan.local) return;
		if (!mapped()) state.native.refs = new Map();
		const held = state.native.refs.get(title);
		// A title that stands for an open issue of the plan keeps it.
		if (held && state.plan.tasks.some(t => sameRef(t.ref, held) && OPEN.has(t.status))) return;
		state.native.refs.set(title, ref);
		state.native.refParent = parent;
		state.native.refUid = state.plan.uid;
		if (interrupted) (interrupted.refs ??= {})[title] = ref;
	}

	// The refusal of a list change, with each step read as the issue its title stands for: a title the list takes up from Kata is that step, one
	// listed beside the earlier title is refused, and a moved step still open is not ticked.
	async function followedRefusal(job: Job, ops: readonly string[], previous: NativePhase[], next: NativePhase[], assigned?: AssignedTicket): Promise<string | undefined> {
		const followed = await followRefs(job, [...nativeItems(previous), ...nativeItems(next)].map(item => item.content)).catch(error => { debug(error); return nothingFollowed(); });
		const listed = new Set(nativeItems(next).map(item => item.content));
		const { adopted, twins } = takenUp(followed, listed);
		const refs = new Map(state.native.refs), renames = new Map<string, string>();
		for (const [from, title, ref] of adopted) { refs.delete(from); refs.set(title, ref); renames.set(from, title); }
		const before = previous.map(phase => ({ ...phase, tasks: phase.tasks.map(task => renames.has(task.content) ? { ...task, content: renames.get(task.content)! } : task) }));
		// The new-item rule, asked again of the list under the titles it took up.
		const problem = ops.includes("init") ? listProblem(before, next) : undefined;
		if (problem) return problem;
		const refusal = await refusalOf(job, ops, before, next, listedTasks(refs), assigned);
		const moved = !ops.includes("done") ? [] : targetsOf("done", previous, next).flatMap(content => {
			const away = followed.away.get(content);
			return away?.open ? [movedDoneLine(content, away.ref, e.noTest(job))] : [];
		});
		const renamed = !refusal ? [] : [...followed.renamed].flatMap(([from, { title, ref }]) => refusal.includes(`"${from}"`) ? [renamedInKataLine(from, title, ref, !sameRef(state.native.refs.get(title) ?? ref, ref))] : []);
		return [refusal, ...renamed, ...twins.map(([from, title, ref]) => sameIssueLine(from, title, ref)), ...moved].filter(Boolean).join("\n") || undefined;
	}

	// The listed items a spawn has reserved and no subagent holds yet, by content, with what a skipped change of each one notes.
	const reservedItems = () => new Map(listedTasks().flatMap(t => {
		const ref = t.ticket ?? t.ref;
		return OPEN.has(t.status) && !delegatedTask(t) && delegates.reserves(ref) ? [[t.content, { ref, takes: delegates.takes(ref), handedBack: t.handedBack }] as const] : [];
	}));
	// A subagent took the marked item since its change was skipped: it holds it now, or a record or the item's hand-back says so that did not then.
	const takenSince = (mark: Skipped, task: Task) => delegatedTask(task) || delegates.takes(mark.ref).some(take => !mark.takes.includes(take)) || (!!task.handedBack && task.handedBack !== mark.handedBack);

	// One mirror pass: starts the plan from omp's list when there is none, then brings each plan task in line with it (see diffNativeList). One
	// task's failure does not stop the others; each distinct failure is returned.
	// `renames`: each one this pass settles (renamed, or skipped for good) leaves the array; what is left when the pass ends waits for the next.
	async function mirrorList(job: Job, ctx: HostContext, phases: NativePhase[], renames: NativeRename[]): Promise<MirrorFailure[]> {
		const refusedAtStart = kata.refused();
		const plainOpenRefs = () => new Set(state.plan.tasks.filter(t => !t.ticket && OPEN.has(t.status)).map(t => t.ref));
		// Items a spawn had reserved when the steps were worked out: the pass writes nothing of them.
		let waiting: ReturnType<typeof reservedItems> = new Map();
		// The list just mirrored becomes `prev`, with each task's phase; a task whose step failed keeps its old entries, so the next mirror sees the change again.
		const remember = (items: NativeItem[], failed: ReadonlySet<string> = new Set()) => {
			const next = new Map<string, NativeStatus>(), phaseOf = new Map<string, string>();
			for (const item of items) if (!next.has(item.content)) { next.set(item.content, item.status); phaseOf.set(item.content, item.phase); }
			// A completion or drop of an item somebody else holds is not written, so it is not remembered: handed back, the item gets it.
			const theirs = [...groupsOf(listedTasks())].flatMap(([content, group]) => representative(group).owner && (next.get(content) === "completed" || next.get(content) === "abandoned") ? [content] : []);
			// A start, pause or completion skipped for a spawn's reservation is remembered as sent, and marked as still to be written. A mark stays while its write fails.
			const reserved = reservedItems(), skipped = new Map<string, Skipped>();
			for (const [content, status] of next) {
				const old = state.native.skipped.get(content), was = state.native.prev.get(content);
				// What the pass noted as it began stands: a subagent may have taken the item and left it since.
				const before = waiting.get(content), held = reserved.has(content) || (before && !delegates.holds(before.ref)) ? before ?? reserved.get(content) : undefined;
				const from = old && old.status === was ? old.from : was;
				if (held && status !== "abandoned" && from !== status) skipped.set(content, { ...held, status, from });
				else if (old && old.status === status && failed.has(content)) skipped.set(content, old);
			}
			for (const content of [...failed, ...theirs]) {
				const old = state.native.prev.get(content), oldPhase = state.native.phase.get(content);
				if (old === undefined) next.delete(content); else next.set(content, old);
				if (oldPhase === undefined) phaseOf.delete(content); else phaseOf.set(content, oldPhase);
			}
			const own: readonly any[] = main(ctx) ? ctx.sessionManager?.getBranch?.() ?? [] : [];
			const listed = new Map(items.map(item => [item.content, item.status] as const));
			const owed = new Map([...state.native.owed].filter(([content]) => listed.has(content) && listed.get(content) !== "abandoned" && !hasIssue(content)));
			const past = new Map([...state.native.past].filter(([content]) => listed.has(content)));
			const fresh = new Set([...state.native.fresh].filter(content => listed.has(content) && listed.get(content) !== "abandoned" && !hasIssue(content)));
			let { refs, refParent, refUid } = state.native;
			const parent = state.plan.parent;
			if (parent && !state.plan.local) {
				const kept = mapped() ? refs : new Map<string, string>();
				const held = groupsOf(listedTasks(kept).filter(t => !t.ticket && !t.ref.startsWith("local-")));
				refs = new Map();
				for (const content of next.keys()) {
					const group = held.get(content);
					// Of several finished runs of a title the list last had the newest.
					const task = group && (group.some(t => OPEN.has(t.status)) ? representative(group) : group.at(-1));
					const ref = task ? task.ref : fresh.has(content) ? undefined : kept.get(content);
					if (ref) refs.set(content, ref);
				}
				refParent = parent;
				refUid = state.plan.uid;
			}
			state.native = { prev: next, skipped, submitted: state.native.submitted, phase: phaseOf, order: [...next.keys()], listed: phases.length > 0, owed, past, fresh, offline: state.native.offline, refs, refParent, refUid, leaf: tipOf(own) };
			markSeen(own);
		};
		if (entryRefusal(ctx)) return [];
		// Set on both sides of the entry, which may reload the memory and may throw.
		const submitted = state.native.submitted = statusMap(nativeItems(phases));
		await enterPlan(job, ctx, { replay: false, first: true });
		state.native.submitted = submitted;
		passing = true;
		if (state.plan.local) await replayLocal(job, ctx).catch(debug);
		const items = nativeItems(phases).filter(item => item.content.trim());
		await readItems(job, items.map(item => item.content), ctx.cwd);
		// Forgotten before Kata is read, so a pass an outage stops has forgotten it too.
		for (const { from, to } of renames) {
			if (to !== undefined || items.some(item => item.content === from)) continue;
			state.native.prev.delete(from);
			state.native.phase.delete(from);
			state.native.order = state.native.order.filter(content => content !== from);
		}
		// An item that left the list is forgotten, so adding it again is told again.
		for (const key of memory().toldUnresolved) if (!items.some(item => item.content === key.split("\0")[1])) memory().toldUnresolved.delete(key);
		await load(job, state.plan.workspace);
		bindRecord();
		// A new item with no phase goes beside the others that have none, under the placeholder. A list that names no phase at all puts it in the
		// plan's last one where nothing open or listed stands under the placeholder: the phases are another host's.
		const last = lastPhase(), named = items.some(item => !item.unnamed), listTitles = new Set(items.map(item => item.content));
		const inPlan = new Set(listedTasks().filter(t => OPEN.has(t.status) || listTitles.has(t.content)).map(t => t.phase));
		if (!named && last !== undefined) for (const item of items) if (!inPlan.has(item.phase)) item.phase = last;
		// A local plan with no task yet (Kata was down when the session bound) starts from omp's list the same way: init builds it locally.
		if (!state.plan.parent && !state.named.length && (!state.plan.local || !state.plan.tasks.length)) {
			const open = items.filter(item => nativeOpen(item.status) || (item.status === "completed" && state.native.owed.has(item.content)));
			// A session that started on a closed automatic parent makes the new one only for what the list adds: an item omp kept from before
			// stays with the old parent until its status changes, when the diff appends it again.
			const added = memory().endedParent ? new Set(diffNativeList(listedTasks(), state.native.prev, items, leads, undefined, undefined, state.native.fresh, state.native.owed, content => readingOf(job, content)).flatMap(step => step.step === "append" ? [step.content] : [])) : undefined;
			let wanted = added ? open.filter(item => added.has(item.content)) : open;
			if (!wanted.length) { remember(items); finishRecord(phases, new Set()); return []; }
			// A parent this plan lands in (adopted, KATA_REF, a restored session's) may hold open tasks omp's list never had: they stay open.
			// So the parent is established first and the diff below appends what it lacks; an init would refuse to leave them out.
			// A ticket item Kata cannot track is told, and the plan starts without it: it does not hold back the items that can be tracked.
			for (let started = false; !started;) {
				const list: { phase: string; items: string[] }[] = [];
				for (const item of wanted) {
					const phase = list.find(p => p.phase === item.phase) ?? list[list.push({ phase: item.phase, items: [] }) - 1];
					phase.items.push(item.content);
				}
				try {
					const creates = needsParent(wanted.map(item => item.content), content => readingOf(job, content));
					if (creates || (await decidePlanParent(parentSources(ctx))).parent) {
						await ensureParent(job, { list }, ctx);
						// Kata is unreachable: the plan is local, so it takes omp's open items itself, as init does, for the replay to create later. A ticket item
						// waits: Kata alone can resolve it, so the next mirror once Kata is back appends it (a plain local task would lose its ticket).
						// One completed before it had an issue stays completed, for the replay to ask for its proof.
						if (state.plan.local) for (const { phase, content, status } of wanted) { if (!ticketOf(job, content) && !state.plan.tasks.some(t => itemKey(t) === itemKey({ phase, content }))) state.plan.tasks.push(status === "completed" ? { ...localTask(phase, content), status } : localTask(phase, content)); }
						else await load(job, state.plan.workspace);
					} else await apply(job, { op: "init", list }, ctx);
					started = true;
				} catch (error) {
					// A refusal (not an outage) leaves no parent: the list is not remembered, so the next mirror after a parent exists appends every open item.
					const refused = failureOf(error);
					if (refused.outage) throw error;
					if (!(error instanceof UnresolvedItem)) { oweNew(items, "setup"); return [refused]; }
					tellUnresolved(ctx, error);
					const left = wanted.filter(item => !error.items.some(u => u.content === item.content));
					if (!left.length || left.length === wanted.length) return [refused];
					wanted = left;
				}
			}
		}

		const failures: MirrorFailure[] = [];
		// An automatic parent a restored session found (its claim never marked it) is marked now, as ensureParent does for a new one.
		if (state.plan.parent && state.plan.auto && !state.plan.local && items.some(item => nativeOpen(item.status))) {
			try {
				const shown: KataIssue = (await kata.show(job, state.plan.parent, state.plan.workspace)).issue;
				if (shown.metadata?.[parentKeys.auto] === undefined) {
					const decision = await reopenParent(job);
					if (decision) await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
				}
			} catch (error) { debug(error); failures.push(failureOf(error)); }
		}
		const failed = new Set<string>();
		await reopenResumedItems(job, failures);
		// Another parent's record says nothing of this plan's steps.
		bindRecord();
		// A step a cut-off pass made keeps its issue, which the put-back snapshot does not name.
		for (const [content, ref] of Object.entries(interrupted?.refs ?? {})) if (!state.native.refs.has(content)) made(content, ref);
		// A host that names no op says so by its list: a new plan is one sent after the last had nothing left to do. A step still waiting for
		// its issue is unfinished work of the last one. Read before any title is followed, so a new plan's repeat is not taken for the finished step.
		planAfresh(items);
		// A step a cut-off pass was making or made may have its issue: it is no new plan's to make again. One still owed its issue has none: a pass that ended
		// saw its create fail. A create sent since (by a pass that was cut off, or one an outage answered) landed when the record holds its issue (`refs`), or else when the plan holds
		// an issue of the title that was not there as it went out. The debt is then paid, though the saved entries still hold it, and the step stands as made, closed since or not; a `prev`
		// that has it open says so already, and its status stands. With no issue nothing was made: the step is not `tried`, and is owed one, so it gets it also when the list has it completed by now.
		// A `tried` with no `sent` (a reopen, or a record an earlier version saved) stands as made.
		if (state.plan.parent && !state.plan.local) for (const [content, before] of Object.entries(interrupted?.sent ?? {})) {
			if (interrupted!.refs?.[content] || e.issuesTitled(content).some(uid => !before.includes(uid))) {
				state.native.owed.delete(content);
				if (!nativeOpen(state.native.prev.get(content))) interrupted!.landed[content] ??= "pending";
			} else { delete interrupted!.tried[content]; if (!state.native.owed.has(content)) state.native.owed.set(content, "outage"); }
		}
		for (const content of [...Object.keys(interrupted?.landed ?? {}), ...Object.keys(interrupted?.tried ?? {})]) if (!state.native.owed.has(content)) state.native.fresh.delete(content);
		// Only a named phase, and the placeholder of items that are under it or new, has a place in the plan's order.
		const placed = new Map(listedTasks().filter(t => OPEN.has(t.status) || !state.native.fresh.has(t.content)).map(t => [t.content, t.phase]));
		const listPhases = memory().listPhases = named ? [...new Set(items.filter(item => !item.unnamed || (placed.get(item.content) ?? item.phase) === item.phase).map(item => item.phase))] : undefined;
		// An item the host renamed under its own id renames its issue, so the diff below sees one task, not a removal and an addition.
		// Only an open plain task no other session or owner holds (a subagent's included), or a ticket item; a rename Kata refuses leaves the diff to drop and append.
		// The issue is the one the title stands for. A title Kata already holds is no rename, and a ticket item keeps its ticket's title: nothing is written for either.
		// Kata out of reach ends the pass before the diff: the rename and the list are tried again together.
		for (; renames.length; renames.shift()) {
			const { from, to } = renames[0];
			if (to === undefined || state.plan.local) continue;
			const open = state.plan.tasks.filter(t => OPEN.has(t.status) && !t.ticket), ref = mapped() ? state.native.refs.get(from) : undefined;
			const item = state.plan.tasks.find(t => t.content === from && !!t.ticket);
			// Its issue is not the plan's (moved or deleted): the new title stands for it too, and nothing is made.
			if (!item && ref && !state.plan.tasks.some(t => sameRef(t.ref, ref))) { rekey(from, to); continue; }
			const task = item ?? open.find(t => ref ? sameRef(t.ref, ref) : t.content === from);
			if (state.plan.tasks.some(t => t.content === to)) { if (!item && (!task || task.content === to)) rekey(from, to); continue; }
			if (!task || (!task.ticket && (task.owner || task.holder))) continue;
			if (!task.ticket) {
				try { await kata.run(job, ["edit", task.ref, "--title", to], state.plan.workspace); }
				catch (error) { if (outageOf(error)) throw error; debug(error); continue; }
			}
			task.content = to;
			rekey(from, to);
		}
		const followed = await followRefs(job, [...items.map(item => item.content), ...state.native.prev.keys()]);
		const { adopted, twins } = takenUp(followed, listTitles);
		for (const [from, title] of adopted) rekey(from, title);
		for (const [from, title, ref] of twins) {
			state.native.refs.set(title, ref);
			const line = sameIssueLine(from, title, ref);
			if (isLeadCall(job)) memory().lead.push({ key: `twin:${ref}:${from}`, line });
		}
		const phaseNow = new Map<string, string | undefined>();
		for (const item of items) if (!phaseNow.has(item.content)) phaseNow.set(item.content, item.unnamed ? undefined : item.phase);
		const held = listedTasks(), copies = groupsOf(held), titles = new Map(held.map(t => [t.ref, t.content]));
		await movePhases(job, state.plan.workspace, new Set(phases.flatMap(phase => phase.unnamed ? [] : [phase.name || "Tasks"])), task => {
			const title = titles.get(task.ref) ?? task.content, runs = copies.get(title);
			// A closed issue is the list's item only as the newest run of its title, with none open and no new plan listing the title anew.
			if (!OPEN.has(task.status) && (state.native.fresh.has(title) || runs?.some(t => OPEN.has(t.status)) || runs?.at(-1)?.ref !== task.ref)) return undefined;
			return phaseNow.get(title);
		});
		// What the list says of a moved or unread issue, or of an earlier title beside Kata's, is written nowhere, so it is not remembered either.
		const unwritten = new Set([...followed.away.keys(), ...followed.unread, ...twins.map(([from]) => from)]);
		const written = items.filter(item => !unwritten.has(item.content));
		// What an interrupted pass landed counts as mirrored, whatever the snapshot kept.
		const known = new Map([...state.native.prev, ...Object.entries(interrupted?.landed ?? {})].filter(([content]) => !unwritten.has(content)));
		const asked = new Map<string, NativeStatus>();
		for (const item of written) if (!asked.has(item.content)) asked.set(item.content, item.status);
		// A change skipped for a reservation that no subagent took is still to be written: this pass judges it from what Kata last took.
		for (const [content, mark] of state.native.skipped) {
			const task = asked.get(content) === mark.status && known.get(content) === mark.status ? listedTasks().find(t => t.content === content && sameRef(t.ticket ?? t.ref, mark.ref)) : undefined;
			if (!task) continue;
			if (takenSince(mark, task)) state.native.skipped.delete(content);
			else if (mark.from === undefined) known.delete(content); else known.set(content, mark.from);
		}
		// What the list still shows from before the plan moved is neither recreated nor removed here: the list repeating an item gives it no issue of this plan.
		// It is this plan's once the plan holds an open issue of the title, or once it is opened again: named by a new plan, or, when it was finished (not left
		// open at the old parent), moved from finished to open in the list (a status the host's own start moved is no such reopening).
		for (const [content, left] of state.native.past) {
			const open = nativeOpen(asked.get(content));
			// A step still owed its issue (an outage) is this plan's already, however the list marks it by now.
			if (hasIssue(content) ? left || open : state.native.owed.has(content) || (open && (state.native.fresh.has(content) || (!left && !nativeOpen(state.native.prev.get(content)))))) state.native.past.delete(content);
			else known.delete(content);
		}
		const isParent = (ticket: string) => !!state.plan.parent && sameRef(ticket, state.plan.parent);
		waiting = reservedItems();
		const steps = diffNativeList(listedTasks(), known, written.filter(item => !state.native.past.has(item.content)), leads, isParent, new Map(Object.entries(interrupted?.tried ?? {})), state.native.fresh, state.native.owed, content => readingOf(job, content));
		// Creates Kata refused: left out of what was mirrored, so the next list asks again.
		const unmade = new Set<string>();
		// A task waiting on a PR that the new list leaves out is not removed (see `diffNativeList`): the lead is told it stays open.
		const stayed = isLeadCall(job) && !state.plan.local ? listedTasks().filter(t => OPEN.has(t.status) && waitsOnPr(t) && known.has(t.content) && !asked.has(t.content) && leads(t)) : [];
		if (stayed.length) memory().lead.push({ key: `left-waiting:${digest(...stayed.map(t => t.ref))}`, line: stayedOpenLine(stayed.map(t => `${t.ref} ("${t.content}")`)) });
		// Nor is an open item somebody else works or holds closed when the list deletes or drops it: the lead is told it stays open, once until the list shows it again.
		for (const t of isLeadCall(job) && !state.plan.local ? listedTasks() : []) {
			const ref = t.ticket ?? t.ref, key = `stays:${ref}:${t.content}`, dropped = asked.get(t.content) === "abandoned";
			if (asked.has(t.content) && !dropped) { memory().lead.untell(key); continue; }
			// The list may show an item waiting on a PR as done, so any earlier status but dropped counts for it.
			const waiting = waitsOnPr(t), was = known.get(t.content);
			if (!OPEN.has(t.status) || leads(t) || !(waiting ? was && was !== "abandoned" : nativeOpen(was))) continue;
			const by = delegatedTask(t) || (!t.owner && !t.holder && delegates.reserves(ref)) ? { delegate: delegates.liveHolder(ref) } : { owner: t.owner };
			memory().lead.push({ key, line: waiting ? stayedOpenLine([`${ref} ("${t.content}")`]) : leftHeldLine(t.content, ref, by, dropped) });
		}
		const releaseLinks = holdLinks();
		try { for (const step of steps) {
			const startedBefore = kata.started(), refusedBefore = kata.refused(), triedBefore = step.step === "append" ? interrupted?.tried[step.content] : undefined;
			const restarts = step.step === "start" && !step.task.ticket && step.task.status === "abandoned";
			try {
				if (interrupted && step.step === "append") {
					interrupted.tried[step.content] = "pending";
					// `sent` goes in with it, so that no save made before the create goes out reads as a create that may have landed.
					if (!step.reopen && !ticketOf(job, step.content)) goingOut(step.content);
				}
				const cwd = state.plan.workspace;
				// `apply` reloads the plan, so a step names its task by ref; the task object may be stale.
				const current = () => state.plan.tasks.find(t => "task" in step && t.ref === step.task.ref);
				const wasOpen = "task" in step && OPEN.has(step.task.status);
				switch (step.step) {
					case "rm": { const call = newCall(); await apply(job, { op: "rm", task: step.task.ref, message: removedFromListMessage(listName) }, ctx, call); noteDropped(ctx, step.task, wasOpen, call); break; }
					case "drop": { const call = newCall(); await apply(job, { op: "drop", task: step.task.ref, message: droppedInListMessage(listName) }, ctx, call); noteDropped(ctx, step.task, wasOpen, call); break; }
					// A ticket this session's delegate closed completes its item: omp listing it in progress is no reopening to refuse.
					case "start": if (!OPEN.has(step.task.status) && step.task.ticket && delegates.tookRef(step.task.ticket)) break; await apply(job, { op: "start", task: step.task.ref }, ctx); break;
					case "append": {
						if (step.reopen) {
							const task = state.plan.tasks.find(t => t.ref === step.reopen!.ref);
							if (task && !state.plan.local) {
								// Somebody else's step is refused before its parent is reopened for it.
								await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision: task.revision });
								await reopenParent(job);
								await transition(job, task, "pending", {}, cwd);
							}
							break;
						}
						// A ticket item the plan had done and omp's list wants open again: its ticket's status, which the done marked completed, goes back with it.
						const closedItem = !step.start && state.plan.tasks.some(t => t.ticket && t.content === step.content && !OPEN.has(t.status));
						await apply(job, { op: "append", items: [step.content], phase: step.phase }, ctx);
						const added = step.start && state.plan.tasks.find(t => t.content === step.content && OPEN.has(t.status));
						if (added && added.status === "pending" && leads(added)) await apply(job, { op: "start", task: added.ref }, ctx).catch(afterLanded("start"));
						// Completed before it had an issue: the issue stays open and is flagged for its proof, as any completed task left unclosed is.
						const done = asked.get(step.content) === "completed" && state.plan.tasks.find(t => t.content === step.content && OPEN.has(t.status));
						// A local plan has no issue to flag: it keeps the completion for the replay.
						if (done && state.plan.local) await transition(job, done, "completed", {}, cwd);
						else if (done) await flagCompleted(job, done, lastOfTicket(state.plan.tasks, known, asked, leads, done, isParent), cwd);
						const reopened = closedItem && state.plan.tasks.find(t => t.ticket && t.content === step.content && OPEN.has(t.status));
						if (reopened) await setTicketStatus(job, reopened.ticket!, cwd, "pending").catch(error => { debug(error); failures.push(statusFailure(error)); });
						break;
					}
					case "cleared": {
						// Closed in Kata before omp's list said completed: the completed transition's bookkeeping, without closing again.
						const task = current();
						if (task?.review && !state.plan.local) await markReview(job, task, false, cwd);
						break;
					}
					case "unpark": {
						const task = current();
						if (!task) break;
						try {
							let decision = await owned(kata.fresh(job), task.ref, cwd, { mayClaim: "check", revision: task.revision });
							plan.sayStands(task.ref, decision);
							decision = await plan.endWait(job, task.ref, cwd, decision);
							await work(job, task.ref, META.status, "pending", cwd, decision);
							task.waiting = undefined;
						} catch (error) { throw new AfterLanded("status", error); }
						break;
					}
					case "pause": { const task = current(); if (task) await transition(job, task, "pending", {}, cwd); break; }
					case "flag": {
						const task = current();
						if (!task) break;
						// A local plan has no issue to label: it keeps the completion, and the replay flags the task for want of evidence.
						if (state.plan.local) await transition(job, task, "completed", {}, cwd);
						else await flagCompleted(job, task, step.lastOfTicket, cwd, step.superseded);
						break;
					}
				}
				const landed = asked.get("task" in step ? step.task.content : step.content);
				if (interrupted && landed) interrupted.landed["task" in step ? step.task.content : step.content] = landed;
			} catch (error) {
				debug(error);
				// A ticket item left out of Kata would look tracked: the model is told once, on the result of the call that added it.
				if (error instanceof UnresolvedItem && step.step === "append") tellUnresolved(ctx, error);
				// An append that failed for a step whose finished issue the plan holds was to reopen it, not to create one.
				const reopen = step.step === "append" ? closedIssueOf(step.content) : undefined;
				const task = step.step === "append" ? { content: step.content, ...(reopen ? { ref: reopen.ref } : {}) } : { content: step.task.content, ref: step.task.ref };
				const next = failureOf(error, task, step.step === "rm" ? (step.task.ticket ? "ticket" : "task") : undefined);
				if ((step.step === "rm" || step.step === "drop") && OPEN.has(step.task.status)) await noteDropFailure(job, ctx, step.task, error, next.outage);
				// An outage is what the next mirror repeats, so the step stays unmirrored, and so is a create Kata refused. Any other refusal fails the same way next time: it counts as applied
				// (the list is remembered with it, and the diff asks for it again only when its status changes).
				if (next.outage || next.again) failed.add(task.content);
				if (reopen) next.reopen = true;
				else if (step.step === "append" && !(error instanceof UnresolvedItem) && !next.status && !next.landed) {
					if (!next.outage) { unmade.add(step.content); next.unmade = true; }
					state.native.owed.set(step.content, next.outage ? "outage" : step.reopen ? "restore" : "create");
					// A refused create made no issue: a later pass must not take one to exist.
					if (!next.outage && interrupted) { if (triedBefore === undefined) delete interrupted.tried[step.content]; else interrupted.tried[step.content] = triedBefore; }
				} else if (restarts && !next.status && !next.landed) {
					// The dropped issue stays closed, so the step has none open: it is told and asked for again as a failed restore is.
					if (!next.outage) { unmade.add(task.content); next.unmade = true; next.task = { content: task.content }; }
					state.native.owed.set(task.content, next.outage ? "outage" : "restore");
				}
				// A close Kata delayed did not fail: the plugin makes it, and the result says so.
				if (!(error instanceof ClosePending)) failures.push(next);
			}
			// A step the freeze refused before it started any write made no issue: its `tried` mark goes back to what it was.
			if (interrupted && step.step === "append" && kata.refused() > refusedBefore && kata.started() === startedBefore) { if (triedBefore === undefined) delete interrupted.tried[step.content]; else interrupted.tried[step.content] = triedBefore; }
		} } finally { releaseLinks(); }
		// Read by ref: a step Kata renamed is still listed.
		await followList(job, listPhases, () => new Set(listedTasks().filter(t => listTitles.has(t.content)).map(t => t.ref)), steps.length > 0).catch(debug);
		// A pass that changed which plain tasks are open (one closed in Kata, completed, dropped, appended or set back to pending) may finish or reopen the plan parent's ticket.
		// What changed is measured against the end of this session's previous pass: other reads of the plan (a refusal check) see a close first.
		// A pass the freeze cut (a write refused) leaves the earlier set as it was, so a later pass in this process measures the change and settles it. `plainOpen` is not saved:
		// a later hook (a new process, as on Codex) has no earlier set, so that change is never settled; the parent ticket's status waits for the next change that reaches it.
		const plainNow = plainOpenRefs(), plainBefore = memory().plainOpen;
		if (kata.refused() === refusedAtStart) memory().plainOpen = plainNow;
		if (!state.plan.local && plainBefore && (plainNow.size !== plainBefore.size || [...plainNow].some(ref => !plainBefore.has(ref)))) {
			await settleParentTicket(job, state.plan.workspace, delegates.assignment(ctx)?.ref, [...plainNow].some(ref => !plainBefore.has(ref))).catch(error => { debug(error); failures.push(statusFailure(error)); });
		}
		// A ticket item that is no longer open, that omp's list no longer holds and whose ticket was read closed has left the plan: a finished plan stops showing in later ones.
		// An item whose ticket is still open stays, so its follow-up reads (and the plan parent's settle) still see it. A failed step keeps its task, and an item a delegate holds is not the lead's to drop.
		const gone = state.named.filter(t => !OPEN.has(t.status) && !listTitles.has(t.content) && !failed.has(t.content) && leads(t) && memory().ticketClosed.get(t.ticket!) === true);
		if (gone.length) {
			state.named = state.named.filter(t => !gone.includes(t));
			state.plan.tasks = state.plan.tasks.filter(t => !gone.includes(t));
		}
		remember(items, new Set([...failed, ...unmade, ...followed.unread, ...[...unwritten].filter(content => listTitles.has(content))]));
		finishRecord(phases, failed);
		return failures;
	}

	// The record belongs to one plan parent: another parent's landed steps say nothing of this one's issues.
	// The record's parent is the plan's: the same ref, a ref from before a `kata move` (the plan's alias set has it), or the same issue uid. A ref names an issue only within its project, and a
	// move can change the short id, so the short ids alone say nothing. The plan's alias set is empty when it was bound after the move; the uid, read with the plan, survives that.
	// A record with no uid, or a plan whose uid is not read yet, is compared by ref and aliases only.
	const sameParent = (record: InterruptedUpdate, parent: string) => sameRef(record.parent!, parent) || namesPlanParent(parent, state.aliases, record.parent!) || (!!record.parentUid && record.parentUid === state.plan.uid);
	function bindRecord() {
		if (!interrupted || !state.plan.parent) return;
		if (interrupted.parent && !sameParent(interrupted, state.plan.parent)) interrupted = { ...interrupted, landed: {}, tried: {}, refs: undefined, sent: undefined, told: undefined };
		interrupted.parent = state.plan.parent;
		if (state.plan.uid) interrupted.parentUid = state.plan.uid;
	}
	// A pass over the recorded list that left no step to retry has done the whole update.
	function finishRecord(phases: NativePhase[], failed: ReadonlySet<string>) {
		if (!interrupted) return;
		// Each step a pass handled stands as that pass left it, and a step that left the list has nothing to guard.
		const listed = new Map(nativeItems(phases).map(item => [item.content, item.status] as const).reverse());
		for (const content of Object.keys(interrupted.sent ?? {})) if (!failed.has(content)) delete interrupted.sent![content];
		for (const record of [interrupted.landed, interrupted.tried]) for (const content of Object.keys(record)) {
			if (failed.has(content)) continue;
			const status = listed.get(content);
			if (status === undefined) delete record[content]; else if (record === interrupted.landed) record[content] = status;
		}
		finished = !failed.size && listDigest(phases) === listDigest(interrupted.list) ? interrupted : undefined;
	}

	function markSeen(entries: readonly any[]) {
		for (const entry of entries) seenIds.add(entry?.id);
	}
	const markAllSeen = (ctx: HostContext) => { markSeen(ctx.sessionManager?.getBranch?.() ?? []); markSeen(ctx.sessionManager?.getEntries?.() ?? []); };

	function loadNative(ctx: HostContext, snapshot: Snapshot | undefined, branch: readonly any[]): NativeMemory {
		markAllSeen(ctx);
		return nativeMemory(snapshot?.native, tipOf(branch));
	}

	// The mirror's memory belongs to the branch whose last entry is `native.leaf`; only a mirror pass, a reload or a bind moves `leaf` and `seenIds`. It is kept while that entry is on the ctx's
	// branch and no entry after it was read before. Otherwise the branch moved (a `/tree` to a sibling, back, forward): the memory is reloaded from the branch's latest snapshot of this
	// session or of its direct fork source that is on the branch, or starts from none.
	function nativeFromBranch(ctx: HostContext) {
		if (!e.native || !main(ctx)) return;
		const branch: readonly any[] = ctx.sessionManager?.getBranch?.() ?? [];
		// Entries with no ids have no branches to move between, and a plan op of the running pass enters here: reloading would undo what the pass did so far.
		if (passing && !branch.some(entry => entry?.id !== undefined)) return;
		const at = state.native.leaf === undefined ? -1 : branch.findIndex(entry => entry?.id === state.native.leaf);
		if (at >= 0 && !branch.slice(at + 1).some(entry => seenIds.has(entry?.id))) return;
		// Every entry of the session as it is now was read: a later `/tree` forward to one of them reloads.
		const saved = loadNative(ctx, branchSnapshot(branch, namespace, sid(ctx), { lead: true, source: () => forkSource(ctx) }, onBranch(branch)).snapshot, branch);
		// The finished entries the next save compares with are this branch's.
		state.finished = finishedWritten(branch, namespace, sid(ctx));
		// The branch moved: the next snapshot is written even when it equals the last one this core wrote on the other branch.
		if (JSON.stringify(savedNative(saved)) !== JSON.stringify(savedNative(state.native))) state.lastSnapshot = undefined;
		// The saved list may predate a rename of the parent's project that the plan has followed.
		const parent = state.plan.parent, former = parent && [...state.aliases].find(ref => projectOf(ref) !== projectOf(parent) && shortIdOf(ref) === shortIdOf(parent));
		if (former) {
			moveRefs(saved, ref => isQualifiedRef(ref) && projectOf(ref) === projectOf(former) ? qualify(shortIdOf(ref), projectOf(parent)) : ref);
		}
		state.native = saved;
	}

	// The snapshot a mirror pass just saved is the last entry of the branch its memory belongs to when it was appended under that branch's tip: the host's newest
	// entry is that snapshot, with the tip as its parent. One that landed under another branch's tip (a pass held across a `/tree`) leaves `native.leaf` alone.
	function ownSnapshotLanded(ctx: HostContext) {
		if (!e.native || !main(ctx)) return;
		const branch: readonly any[] = ctx.sessionManager?.getBranch?.() ?? [];
		const entries: readonly any[] = ctx.sessionManager?.getEntries?.() ?? [];
		const last = entries[entries.length - 1];
		if (last?.type !== "custom" || last.customType !== SNAPSHOT_ENTRY || (last.parentId ?? undefined) !== branch[branch.length - 1]?.id) return;
		state.native.leaf = last.id;
		seenIds.add(last.id);
	}

	// A host that names no op says so by its list: a new plan is one sent after the last had nothing left to do (an item left open at a parent the plan moved
	// from is not left to do here). A step still waiting for its issue is unfinished work of the last one.
	// Such an item stays the old parent's while the list repeats it; newly sent in progress it is this session's own step.
	function planAfresh(items: readonly NativeItem[]): void {
		if (!e.wholeList) return;
		const listed = statusMap(items);
		const nothingLeft = ![...state.native.prev].some(([content, status]) => nativeOpen(status) && !state.native.past.get(content)) && ![...state.native.fresh].some(content => nativeOpen(listed.get(content)));
		const left = (item: NativeItem) => !!state.native.past.get(item.content);
		// The list repeating it in progress starts nothing: the last one showed it so.
		startPlan(items.filter(item => left(item) ? item.status === "in_progress" && state.native.prev.get(item.content) !== "in_progress" : nothingLeft));
	}

	function startPlan(items: readonly NativeItem[]): void {
		for (const item of items) if (nativeOpen(item.status) && item.content.trim()) state.native.fresh.add(item.content);
	}

	// Items new since the last mirrored list, a new plan's repeats and dropped steps put back, whose issue a pass never got to make or restore.
	function oweNew(items: NativeItem[], why: Owed): void {
		for (const item of items) {
			const { content } = item;
			// A cut-off pass may have made the issue of a step it recorded.
			if (!nativeOpen(item.status) || !content.trim() || hasIssue(content) || closedIssueOf(content) || interrupted?.landed[content] || interrupted?.tried[content]) continue;
			const left = state.native.past.get(content), before = state.native.prev.get(content);
			// New to the list, a dropped step put back, or one finished before the plan moved and open again.
			if (state.native.fresh.has(content) || (!left && (!state.native.prev.has(content) || lastClosed(content)?.status === "abandoned" || (left === false && !nativeOpen(before))))) state.native.owed.set(content, why);
		}
	}
	// Kata refused what would have given the step an open issue.
	const refused = (content: string) => { const why = state.native.owed.get(content); return why === "create" || why === "restore"; };
	const lastClosed = (content: string): Task | undefined => listedTasks().filter(t => t.content === content && !t.ticket && !OPEN.has(t.status)).at(-1);
	// The finished issue a step goes back to: none for a new plan's repeat or a step whose issue was never made, which need one of their own, nor for a dropped one.
	function closedIssueOf(content: string): Task | undefined {
		const last = state.native.fresh.has(content) || state.native.owed.has(content) ? undefined : lastClosed(content);
		return last?.status === "completed" ? last : undefined;
	}
	// A step has an issue while the plan holds an open one of its title: the finished twin of a repeated step is not its issue.
	function hasIssue(content: string): boolean { return listedTasks().some(t => t.content === content && OPEN.has(t.status)); }

	// An item completed while Kata was out of reach is named to the lead once Kata has answered for it: its issue stays open for its proof.
	// A local plan's completions are named by its replay.
	function nameCompletedAway(ctx: HostContext, items: NativeItem[], failures: MirrorFailure[]): void {
		if (!main(ctx) || sid(ctx) !== currentId() || state.plan.local) return;
		const { offline, prev } = state.native, listed = statusMap(items);
		for (const content of offline) if (listed.get(content) !== "completed") offline.delete(content);
		if (failures.some(f => f.outage || f.again && outageOf(f.error))) {
			for (const [content, status] of listed) if (status === "completed" && prev.get(content) !== "completed") offline.add(content);
			return;
		}
		for (const content of offline) {
			const task = listedTasks().find(t => t.content === content && (t.ticket ? memory().ticketClosed.get(t.ticket) !== true : OPEN.has(t.status)));
			const ref = task && (task.ticket ?? task.ref);
			if (ref) memory().lead.push({ key: `replay-proof:${ref}`, line: completedWhileDownLine(content, ref) });
			offline.delete(content);
		}
	}

	// The state a mirror pass leaves behind: persisted, then what Kata refused reported. Never rejects on a mirror failure.
	// Every pass takes the renames waiting for the session (see `mirror`), and puts back the ones it did not settle.
	async function mirrorPass(job: Job, ctx: HostContext, phases: NativePhase[]): Promise<{ clean: boolean; shows: boolean }> {
		const session = sid(ctx) ?? "", renames = pendingRenames.get(session) ?? [];
		pendingRenames.delete(session);
		let failures: MirrorFailure[];
		const refusedAtStart = kata.refused();
		try { failures = await mirrorList(job, ctx, phases, renames); }
		catch (error) {
			failures = [failureOf(error)];
			planAfresh(nativeItems(phases));
			oweNew(nativeItems(phases), failures[0].outage ? "outage" : "setup");
		}
		finally {
			nameCompletedAway(ctx, nativeItems(phases), failures!);
			passing = false;
			if (renames.length) pendingRenames.set(session, [...renames, ...pendingRenames.get(session) ?? []]);
			if (persist(job)) ownSnapshotLanded(ctx);
		}
		// A write the freeze refused is no failure to show (the hook is ending, and the next one repeats it); what Kata itself refused still is. The pass is not one that took the list.
		const cut = kata.refused() !== refusedAtStart;
		const real = failures.filter(failure => !(kataErrorOf(failure.error) instanceof KataFrozen));
		report(ctx, real);
		// `clean`: Kata took every step. `shows`: the plan as read now is what there is to show of the list, since a create Kata refused is told by its own line.
		return { clean: !real.length && !cut, shows: real.every(failure => failure.unmade) && !cut };
	}

	const listApplied = (ctx: HostContext, phases: NativePhase[], ok: boolean, seq = lists.arrive()) => lists.applied(sid(ctx) ?? "", listDigest(phases), ok, seq);
	// omp calls this after it saved its list, with the whole list. Newest wins: a mirror still queued when a newer one of the SAME session
	// arrives does nothing, since the newer one carries everything; a list of a session left behind still lands. Never rejects. Resolves true
	// only when this list's own pass ran and Kata took every step of it: a pass that never ran (a newer list took its place) or left a failure is false.
	// `renames`: titles the host changed under its own item ids (see NativeRename); they wait for the next pass of the session that runs, so a newer list keeps them.
	function mirror(ctx: HostContext, phases: NativePhase[], { renames = [] }: { renames?: readonly NativeRename[] } = {}): Promise<boolean> {
		const session = sid(ctx) ?? "", mine = (mirrorStamps.get(session) ?? 0) + 1, digest = listDigest(phases), seq = lists.arrive();
		mirrorStamps.set(session, mine);
		if (renames.length) pendingRenames.set(session, [...pendingRenames.get(session) ?? [], ...renames]);
		return serial(async job => {
			if (mine !== mirrorStamps.get(session)) { lists.skipped(session, digest); return false; }
			const { clean, shows } = await mirrorPass(job, ctx, phases);
			if (mirrorStamps.get(session) === mine) mirrorStamps.delete(session);
			listApplied(ctx, phases, shows, seq);
			return clean;
		}, { ctx }).catch(error => { debug(error); listApplied(ctx, phases, false, seq); return false; });
	}

	// A list omp sent that no pass could start for (the host failed before `mirror`): its result must not wait for one.
	const mirrorFailed = (ctx: HostContext, phases: NativePhase[]) => listApplied(ctx, phases, false);

	// The tasks an op changes, found by comparing the host's list before and after it: the ones that went to the status the op sets, or left the list.
	function targetsOf(op: string, previous: NativePhase[], next: NativePhase[]): string[] {
		const before = statusMap(nativeItems(previous)), after = statusMap(nativeItems(next));
		if (op === "rm") return [...before.keys()].filter(content => !after.has(content));
		const status = STATUS_OPS.get(op);
		return status ? [...after].filter(([content, now]) => now === status && before.get(content) !== status).map(([content]) => content) : [];
	}

	// What a todo call aims at, as the shared refusal reads it: an init names the tasks its new list keeps and those the list held before it;
	// any other op names the tasks it changes.
	type Aim = { init: { kept: ReadonlySet<string>; was: ReadonlySet<string> } } | { contents: string[] };

	// Loads Kata's plan fresh (what the agent closed in its shell counts: every read here reaches Kata) into the plan the caller entered with
	// `enterPlan`; false when there is nothing to check a call against.
	async function loadFresh(job: Job): Promise<boolean> {
		if (state.plan.local) return false;
		// A process of one event read the plan moments ago, at its bind: that read stands.
		await load(e.perEventProcess ? job : kata.fresh(job), state.plan.workspace);
		return !!state.plan.parent || state.named.length > 0;
	}

	// The text that refuses a todo call Kata's rules forbid, or undefined, read from the plan `loadFresh` loaded. `listRefusal` asks it for
	// the lead and for a delegate, so the wording cannot drift.
	// `assigned`: the ticket a delegate was assigned (the caller is a delegate), whose last item needs the ticket closed first,
	// unless `leaveOpen` says that ticket is the lead's to close.
	async function todoRefusal(job: Job, op: string, aim: Aim, tasks: readonly Task[], assigned?: AssignedTicket): Promise<string | undefined> {
		const cwd = state.plan.workspace;
		const held = (t: Task) => heldRefusalLine(t, wording);
		const open = tasks.filter(t => OPEN.has(t.status));
		// A subagent works it: only the subagent's end takes it out of the list.
		const worked = (t: Task) => delegatedKeepLine(t.content, t.ticket ?? t.ref, delegates.liveHolder(t.ticket ?? t.ref));
		// A spawn's reservation refuses what a delegate's hold does, in words that say to try again. Somebody else's item keeps its own refusal.
		const reserved = (t: Task) => !delegatedTask(t) && !t.holder && !t.owner && delegates.reserves(t.ticket ?? t.ref);
		const starting = (t: Task) => reservedLine(`"${t.content}" (${t.ticket ?? t.ref})`);
		const spokenFor = (t: Task) => delegatedTask(t) || reserved(t);
		const keeps = (t: Task) => reserved(t) ? starting(t) : worked(t);
		if ("init" in aim) {
			const { kept, was } = aim.init;
			// Somebody else's item may be left out: nothing is written to it.
			const left = open.filter(t => !t.ticket && !t.owner && !waitsOnPr(t) && !kept.has(t.content) && !spokenFor(t) && !closing(t.ref));
			const lines = left.filter(t => t.holder).map(t => heldLeftOutLine(t, wording));
			const free = left.filter(t => !t.holder);
			// A task omp's list held can be dropped there; one it never held (it came from Kata) must be appended first, or omp's drop finds nothing.
			const listed = (tasks: Task[]) => tasks.map(t => `- "${t.content}" (${t.ref})`).join("\n");
			const inList = free.filter(t => was.has(t.content)), notInList = free.filter(t => !was.has(t.content));
			if (inList.length) lines.push(listLeavesOutLine(listed(inList), advice.dropFirst));
			if (notInList.length) lines.push(listLeavesOutUnlistedLine(listed(notInList), advice.appendFirst));
			if (isLeadCall(job)) lines.push(...open.filter(t => was.has(t.content) && !kept.has(t.content) && !t.owner && !waitsOnPr(t) && spokenFor(t)).map(keeps));
			return lines.join("\n") || undefined;
		}
		// A start names exactly one task; omp reports any other as an error itself.
		if (op === "start" && aim.contents.length !== 1) return undefined;
		const targets = open.filter(t => aim.contents.includes(t.content));
		const lines = targets.filter(t => t.holder).map(held);
		if ((op === "rm" || op === "drop") && isLeadCall(job)) lines.push(...targets.filter(spokenFor).map(keeps));
		// An rm only takes the item out of the host's list. A done of a ticket item is refused by the check on the ticket below, whose words may carry the way to claim it.
		if (op !== "rm") lines.push(...targets.filter(t => t.owner && (op !== "done" || !t.ticket)).map(t => `${somebodyElseLine(t.content, t.ticket ?? t.ref, t.owner!)}${op === "start" && !t.ticket ? ` ${OWN_TITLE_ADVICE}` : ""}`));
		if (op === "done") {
			for (const t of targets) if (t.owner && t.ticket) await ticketRefused(job, t, lines);
			const own = targets.filter(t => !t.holder && !t.owner);
			const closes: string[] = [];
			for (const t of own.filter(t => !t.ticket)) {
				if (reserved(t)) lines.push(starting(t));
				else if (delegatedTask(t)) lines.push(delegatedDoneLine(t.content, t.ref));
				else if (!t.prUrl && !closing(t.ref)) closes.push(closeFirstLine(t.content, t.ref, advice.prException?.(t.ref), e.noTest(job)));
			}
			for (const ticket of new Set(own.filter(t => t.ticket).map(t => t.ticket!))) {
				const item = own.find(t => t.ticket === ticket)!;
				if (spokenFor(item)) { lines.push(reserved(item) ? starting(item) : delegatedTicketLine(item.content, ticket)); continue; }
				// Only the ticket's last open item is checked against Kata (a plan-parent ticket is also kept open by its plain children); an earlier one just comments.
				// A delegate's assigned ticket is kept open by its other ticket items only: the plain tasks under it are the delegate's own work.
				const isAssigned = !!assigned && sameRef(ticket, assigned.ref);
				const parentTicket = !isAssigned && !!state.plan.parent && sameRef(ticket, state.plan.parent);
				if (open.some(t => !own.includes(t) && (t.ticket === ticket || (!t.ticket && parentTicket)))) continue;
				let shown: KataIssue;
				try { shown = (await kata.show(kata.fresh(job), ticket, cwd)).issue; } catch (error) { debug(error); continue; }
				if (shown.status !== "open") continue;
				if (isAssigned) {
					if (assigned.leaveOpen) continue;
					// A delegate closes the ticket it was assigned: its last open item needs the ticket closed first.
					closes.push(closeTicketFirstLine(item.content, ticket));
					continue;
				}
				// The item is done with its ticket left open, but only on a ticket it may write to: one another actor or teammate claimed, or a delegate holds, is refused.
				await ticketRefused(job, item, lines);
			}
			if (closes.length) lines.push(...closes, advice.doneAgain);
		}
		return lines.join("\n") || undefined;
	}

	// The line that refuses a done of a ticket item whose ticket this session may not write to; an outage says nothing of the owner.
	async function ticketRefused(job: Job, item: Task, lines: string[]): Promise<void> {
		try { await owned(kata.fresh(job), item.ticket!, state.plan.workspace, { mayClaim: "check", who: TICKET }); }
		catch (error) {
			if (outageOf(error)) { debug(error); return; }
			lines.push(ticketNotWritableLine(item.content, error instanceof OwnershipRefused ? `${error.why}${error.advice ? `. ${error.advice.replace(/\.+$/, "")}` : ""}` : messageOf(error), error instanceof OwnershipRefused && !!error.advice));
		}
	}

	// What a whole list's change is, in the ops Kata's rules know: every write of a whole list is an `init` (it leaves out whatever Kata holds open that it does
	// not list, whether or not the host's earlier list held it), then each of start, done and drop that moves some task to its status.
	function opsOf(previous: NativePhase[], next: NativePhase[]): string[] {
		const before = statusMap(nativeItems(previous)), after = statusMap(nativeItems(next));
		const moved = (to: NativeStatus) => [...after].some(([content, now]) => now === to && before.get(content) !== to);
		return [
			"init",
			...moved("in_progress") ? ["start"] : [],
			...moved("completed") ? ["done"] : [],
			...moved("abandoned") ? ["drop"] : [],
		];
	}

	// What a whole list may not be whatever the plan holds: one title twice, and a new item sent finished, which has no issue to close first.
	function listProblem(previous: NativePhase[], next: NativePhase[]): string | undefined {
		const items = nativeItems(next).filter(item => item.content.trim());
		const twice = items.find((item, at) => items.findIndex(other => other.content === item.content) !== at);
		if (twice) return listedTwiceLine(twice.content, listName);
		const known = statusMap(nativeItems(previous));
		const fresh = items.find(item => item.status === "completed" && !known.has(item.content) && !state.native.past.has(item.content));
		if (!fresh) return;
		// The steps this list no longer holds under their titles: one inside the title sent (an annotation), or holding it, is the one meant, open or
		// finished; with none like that, the finished ones are named.
		const listed = new Set(items.map(item => item.content));
		const gone = [...new Set([...known].filter(([, status]) => status === "completed").map(([content]) => content).concat([...state.native.past].filter(([, open]) => !open).map(([content]) => content)))].filter(content => !listed.has(content));
		const sent = fresh.content.toLowerCase();
		const close = [...new Set([...gone, ...known.keys()])].filter(title => !listed.has(title) && (sent.includes(title.toLowerCase()) || title.toLowerCase().includes(sent)));
		const titles = close.length ? close : gone;
		return titles.length ? retitledDoneLine(fresh.content, titles.slice(0, 3), listName) : newItemDoneLine(fresh.content, listName);
	}

	async function refusalOf(job: Job, ops: readonly string[], previous: NativePhase[], next: NativePhase[], tasks: readonly Task[], assigned?: AssignedTicket): Promise<string | undefined> {
		const contents = (phases: NativePhase[]) => new Set(nativeItems(phases).map(item => item.content));
		for (const op of ops) {
			const refusal = await todoRefusal(job, op, op === "init" ? { init: { kept: contents(next), was: contents(previous) } } : { contents: targetsOf(op, previous, next) }, tasks, assigned);
			if (refusal) return refusal;
		}
	}

	// The one entry for a list change the host's tool cannot carry out in Kata's terms: the text that refuses it, or undefined to let it run. `previous` and `next`
	// are the host's list before and after the change. The list is checked against Kata read fresh; Kata not answering, a plan Kata has no parent for, and a
	// delegate with no assignment let it through, except what the two lists alone refuse (without `op`: a title twice, a new item sent finished). Never rejects.
	// `op`: the one op the change is, when the host's tool names it (omp's `todo`): that op alone is checked, and the title and new-item rules are left to the tool.
	// Without it the ops are the ones the two lists differ by (`opsOf`). A lead's change is checked as `LIMITS.todoApplyMs` allows, after the host's earlier list is mirrored
	// (the host asks before it commits, and Kata may still lack it; that pass is not stamped, so a newer list wins). A delegate's, as `LIMITS.todoGuardMs` allows, after `after`
	// (the delegate's queued work on the plan); the ticket it was assigned must be closed before its last item is done, unless the lead closes it.
	// `within`: the job of a batch the caller runs in (`todo.batch`).
	function listRefusal(ctx: HostContext, previous: NativePhase[], next: NativePhase[], { op, after, within }: { op?: string; after?: Promise<unknown>; within?: Job } = {}): Promise<string | undefined> {
		const problem = op === undefined ? listProblem(previous, next) : undefined;
		// With listed issues known, a "new" finished item may be a step's title as Kata has it now: asked again once that is read (`followedRefusal`),
		// and answered as it stands when that is not done (no plan read, an unassigned delegate, a wait that ran out).
		const later = problem !== undefined && state.native.refs.size > 0;
		if (problem && !later) return Promise.resolve(problem);
		const ops = (op === undefined ? opsOf(previous, next) : [op]).filter(name => CHECKED_OPS.has(name));
		if (!ops.length && !(op !== undefined && main(ctx))) return Promise.resolve(undefined);
		let asked = false;
		const followedAsk = async (job: Job, assigned?: AssignedTicket) => {
			const refusal = await followedRefusal(job, ops, previous, next, assigned);
			asked = true;
			return refusal;
		};
		const answer = (text: string | undefined) => asked ? text : problem ?? text;
		if (!main(ctx)) {
			return bounded((async () => {
				await after?.catch(debug);
				if (unassigned(ctx)) return undefined;
				return serial(async job => {
					await enterPlan(job, ctx, { replay: false });
					await readItems(job, nativeItems(next).map(item => item.content), ctx.cwd);
					const refusal = await loadFresh(job) ? await followedAsk(job, delegates.assignment(ctx)) : undefined;
					if (op === "init" && !refusal) startPlan(nativeItems(next));
					return refusal;
				}, within ?? { ctx });
			})(), LIMITS.todoGuardMs).then(answer);
		}
		memory().callDone = ops.includes("done") ? new Set(targetsOf("done", previous, next)) : new Set();
		let answered = false;
		return bounded(serial(async job => {
			// Every op, append too, enters the plan here, while the host still waits: otherwise a fork's handoff runs in the `replace` the host does not
			// wait for, and Kata lags the call's result. The memory compared below is the bound branch's only after this.
			await enterPlan(job, ctx, { replay: false });
			await readItems(job, nativeItems(next).map(item => item.content), ctx.cwd);
			if (e.native) {
				// A create Kata refused is left out of the comparison: the pass for the new list retries it, and a catch-up here would ask twice for one call.
				// What somebody else holds is left out too: its completion or drop is not remembered (see `remember`), and would differ at every call.
				const theirs = new Set(listedTasks().filter(t => t.owner).map(t => t.content));
				// So is a title whose issue no task of the plan stands for (moved, unread, or listed beside Kata's): its status is not remembered either.
				const held = new Set(listedTasks().map(t => t.content));
				const unwritten = (content: string) => mapped() && state.native.refs.has(content) && !held.has(content);
				const made = (content: string) => !refused(content) && !theirs.has(content) && !unwritten(content);
				const listed = new Map([...statusMap(nativeItems(previous))].filter(([content]) => made(content)));
				const order = state.native.order.filter(made);
				if (listed.size !== [...state.native.prev.keys()].filter(made).length || [...listed].some(([content, status]) => state.native.prev.get(content) !== status) || [...listed.keys()].some((content, at) => order[at] !== content)) { const seq = lists.arrive(); listApplied(ctx, previous, (await mirrorPass(job, ctx, previous)).shows, seq); }
			}
			// Items without an issue are refused also when the plan cannot be read.
			const refusal = ops.length && await loadFresh(job).catch(error => { debug(error); return false; }) ? await followedAsk(job) : undefined;
			const missing = !ops.includes("done") ? [] : targetsOf("done", previous, next).flatMap(content => {
				// A title left open at the parent the plan moved from has no issue here either, unless this session made it its own (a new plan that names it,
				// also when the pass for it failed). A whole-list host's diff refuses it itself (see `diffTodoList`).
				if (e.native && state.native.past.get(content) && !hasIssue(content) && !state.native.fresh.has(content) && !state.native.owed.has(content)) return [leftItemDoneLine(content)];
				const why = state.native.owed.get(content);
				return why && why !== "outage" && !hasIssue(content) ? [noIssueDoneLine(content, why)] : [];
			});
			const said = [refusal, ...missing].filter(Boolean).join("\n") || undefined;
			// An `init` the host is let to commit starts a new plan: the mirror of its list reads it so, also after a restart.
			if (op === "init" && !said) {
				startPlan(nativeItems(next));
				if (persist(job)) ownSnapshotLanded(ctx);
			}
			return said;
		}, within ?? { ctx }).finally(() => { answered = true; }), LIMITS.todoApplyMs).then(text => { if (!answered) applyStalledAt = now(); return answer(text); });
	}

	// The list the session's host last held, as this core mirrors it, and the open tasks of its Kata plan: for a host whose tool call names the change
	// without the list (omp's `todo` of a delegate), the lists `listRefusal` takes are made from them. Waits for `after`, within `LIMITS.todoGuardMs`;
	// undefined when it timed out or the context is a delegate with no assignment.
	function listed(ctx: HostContext, after?: Promise<unknown>): Promise<{ list: NativePhase[]; plan: string[] } | undefined> {
		return bounded((async () => {
			await after?.catch(debug);
			if (unassigned(ctx)) return undefined;
			return serial(async job => {
				await enterPlan(job, ctx, { replay: false });
				const phases = new Map<string, NativePhase>();
				for (const content of state.native.order) {
					const status = state.native.prev.get(content);
					if (!status) continue;
					const name = state.native.phase.get(content) ?? "Tasks";
					const phase = phases.get(name) ?? phases.set(name, { name, tasks: [] }).get(name)!;
					phase.tasks.push({ content, status });
				}
				const list = phases.size || !state.native.listed ? [...phases.values()] : [{ name: "Tasks", tasks: [] }];
				return { list, plan: listedTasks().filter(task => OPEN.has(task.status)).map(task => task.content) };
			}, { ctx });
		})(), LIMITS.todoGuardMs);
	}

	// A create of `content` is about to go out: what the record holds of an earlier one of the title is not its answer.
	function goingOut(content: string): void {
		if (!interrupted) return;
		(interrupted.sent ??= {})[content] ??= e.issuesTitled(content);
		delete interrupted.refs?.[content];
	}
	// Called as the create of a listed step goes out. What it returns, the create waits for: the save of the record by the host's writer. A save that fails is logged and the create goes out.
	const sending = (content: string): Promise<unknown> | undefined => {
		if (!interrupted) return;
		goingOut(content);
		return write?.().catch(debug);
	};

	// The host's record of an update its hook may not have finished (see `InterruptedUpdate`). `begin` is for the hook that accepted `list`, before it mirrors it: what an earlier record
	// landed stays. `recover` replays the record's list, as the next change would, and returns the line for steps that still have no issue: none while Kata is out of reach, when the replay
	// took every step, or for a set of steps already told. `settle` clears a record whose last pass took every step: the host calls it once what that pass did is saved.
	const recovery = {
		begin(list: NativePhase[]) {
			interrupted = { list: structuredClone(list), landed: { ...interrupted?.landed }, tried: { ...interrupted?.tried }, ...(interrupted?.refs ? { refs: { ...interrupted.refs } } : {}), ...(interrupted?.sent ? { sent: { ...interrupted.sent } } : {}), ...(interrupted?.parent ? { parent: interrupted.parent } : {}), ...(interrupted?.parentUid ? { parentUid: interrupted.parentUid } : {}), ...(interrupted?.told ? { told: interrupted.told } : {}) };
		},
		// For a host that saves and then ends: from here the Kata client starts no write (reads still run), so none lands in Kata without being in `tried`. A write already running is in it.
		freeze() { kata.freeze(); },
		writer(save: () => Promise<unknown>) { write = save; },
		load(saved: InterruptedUpdate | undefined) { interrupted = saved ? structuredClone(saved) : undefined; },
		saved: (): InterruptedUpdate | undefined => interrupted ? structuredClone(interrupted) : undefined,
		settle(): boolean {
			if (!interrupted || finished !== interrupted) return false;
			interrupted = finished = undefined;
			return true;
		},
		async recover(ctx: HostContext, wait: number): Promise<{ line?: string; mark(): void; hold(): void }> {
			const none = { mark: () => undefined, hold: () => undefined };
			// One deadline for the whole recovery: the plan's read and the replay share `wait`.
			const deadline = now() + wait, left = () => Math.max(0, deadline - now());
			const out = () => state.scope === "down" || state.plan.local;
			if (!interrupted || !main(ctx) || out()) return none;
			// A bind that nothing waited for (a session's end) may still be queued: the parent is its to set.
			if (interrupted.parent && !state.plan.parent) await bounded(serial(async () => undefined), left()).catch(debug);
			const parent = state.plan.parent;
			if (!interrupted || out() || (interrupted.parent && !parent)) return none;
			if (interrupted.parent && parent && !sameParent(interrupted, parent)) {
				// The plan's issue may not be read yet (its uid, or a move's new ref): read it before deciding the record is another plan's.
				if (!state.plan.uid) await bounded(serial(job => load(job, state.plan.workspace)), left()).catch(debug);
				if (!interrupted || !state.plan.parent || !sameParent(interrupted, state.plan.parent)) { if (state.plan.uid) interrupted = undefined; return none; }
			}
			// No time left after the read: no replay is started, so none runs on after the hook gave up on it.
			if (!left()) return none;
			// A replay still running when the wait ends has not made every step: nothing is said of the steps it is making.
			if (await bounded(mirror(ctx, interrupted.list), left()) === undefined) return none;
			const record = interrupted;
			if (!record || out()) return none;
			const titles = [...new Set(nativeItems(record.list).filter(item => nativeOpen(item.status)).map(item => item.content).filter(content => {
				const ref = state.native.refs.get(content);
				// A step whose issue left the plan (moved) has it still; a finished one of the plan is not the open step's.
				return !!content.trim() && !hasIssue(content) && !(ref && !state.plan.tasks.some(t => sameRef(t.ref, ref)));
			}))];
			// A pass that left no step to retry still owes the line for a create Kata refused: this process ends with its notice unread.
			if (finished === record && !titles.some(refused)) return none;
			if (!titles.length) return none;
			const key = JSON.stringify(titles);
			return record.told === key ? none : { line: planGapLine(titles, listName), mark: () => { if (interrupted === record) record.told = key; }, hold: () => { if (finished === record) finished = undefined; } };
		},
	};

	// The plan moved to another parent: what the list holds so far, and what the old parent's plan held (`left`), was the old parent's. A ticket item goes on with the session.
	const moved = (left: readonly Task[]) => {
		for (const content of state.native.prev.keys()) state.native.past.set(content, false);
		for (const task of left) if (!task.ticket) state.native.past.set([...state.native.refs].find(([, ref]) => sameRef(ref, task.ref))?.[0] ?? task.content, OPEN.has(task.status));
		for (const task of state.named) state.native.past.delete(task.content);
	};

	return {
		// What a snapshot keeps for a host that mirrors no list.
		pastOf: (snapshot: Snapshot | undefined) => ({ ...nativeMemory(undefined), past: nativeMemory(snapshot?.native).past }),
		moved, made, renameRefs, recovery, sending, mirror, mirrorFailed, todoResult, listRefusal, listed, listedTasks, flagCompleted, parkOnPr, nativeFromBranch,
		// The session's mirror memory as a bind finds it: read again from the branch's snapshot, with every entry of the session counted as read.
		resume(ctx: HostContext, snapshot: Snapshot | undefined, branch: readonly any[]) { seenIds.clear(); state.native = loadNative(ctx, snapshot, branch); },
		forget: (session: string) => lists.forget(session),
	};
}
