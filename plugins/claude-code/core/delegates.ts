// Generated from core/delegates.ts; edit there.
import type { ClaimTtl, SeenClaim } from "./claim-ledger";
import { claimLost, LapsedRefused } from "./issue-guard";
import { describe, FINAL, idles, isUntracked, kept, leavesToLead, nameOf, onTicket, refOf, resumable, savedForm, owesWork, type StoredDelegate, type Entry, type DelegateOutcome, type DelegateRecord, type DelegateState, type LeftOpen, type RawEnd, type Refused, type Restore, type SavedDelegate } from "./delegate-record";
import { hasWork, jobDone, sameEnd, workLine, type RemoteEnd, type RemoteJob } from "./remote-job";
import type { HeldCloses, HeldMark } from "./held-close";
import { CLAIM_EXPIRED, clip, closedTaskStatus, delegateKeys, digest, doneCloseArgs, forAnyTeammate, hasLabel, heldBySession, META, NEEDS_REVIEW, opensAsPrWait, ownPrWait, reviewLabelArgs, revisionOf, sessionParentKeys, sweepMarked, swept, tasksOf, teammateOf, ownWriteLanded, type Binding, type KataIssue, type KataShow, type OwnedOptions, type Plan, type Task, handedBackOf, SESSION_ENDED, mergeWaiting, oursToChange, standingQuestion, wroteMarks, renameRefs } from "./model";
import { isReport, REPORT_HEADING, taskMarker, untrackedMarker, namesHandle, asksLeaveOpen, refusesLeaveOpen, ATTENTION_VALUES, handBackAttention, handBackNotice, leftOpenNotice, isHandBackNotice, isPluginAttention, exitNoteBody } from "./delegate-text";
import { OPEN } from "./status";
import { refusedReportLine, markerParentClosedLine, markerRefusedLine, markerClosedLine, markerWaitingLine, spawnMarker, markerLocalLine, markerNoPlanLine, markerRemovedLine, markerTakenLine, todoNoticeLine, unresolvedRefLine, type TodoNotice, type ToolWording, replacedNoteBody } from "./wording";
import { escapeRegExp, citesIssue, hasRef, sameRef, shortIdOf, projectOf, qualifiedRef, qualifiedRefs } from "./refs";
import { isKataCode, isUnusable, KataError, lastingRefusal, NO_JOB, reasonOf, sendable, type Job, type Kata } from "./kata-cli";
import { archiveId } from "./settings";
import { delegateContext, untrackedDelegateContext, waitingDelegateContext } from "./delegate-context";
import { Refusal, refusedOf, resemblanceOpen, resemblingItem, resolveSpawn, spawnTargets, taskPosition, isIssue, isParent, itemTitle, marks, namesTitle, pickMarkerItem, CONTEXT_PART, PART, THE_TASK, type Held, type Reservation, type Resolved } from "./spawn-match";
import { namesPlanParent } from "./plan-parent";
import { slotAddress, slotOf } from "./inbox";
import { claimWait, kataWait, LIMITS } from "./limits";
import { messageOf } from "./platform";
import type { KataCall, KataShell } from "./shell";

// The delegate lifecycle, shared by every host: an omp or OpenCode lead and the pi child (see GLOSSARY.md: Delegate,
// Assignment, Untracked delegate, Hand back, Report). Adapters translate host events into DelegateEvents; everything Kata-side that follows lives here.

// What a host adds to the lifecycle's metadata. `observes`: the host sees its delegates run, so their run state (running at assignment, the
// exit outcome at settle and return) and parent agent id are written under the host's own keys (see `delegateKeys`).
// `alsoHeldBy`: other hosts' subagent-id keys this host holds an issue through too (pi's children are omp's), released with its own when a close returns the issue.
// `endsUntold`: the host reports every run's end as `ended`, whether it finished, failed or was stopped.
export type DelegateHost = { observes?: boolean; endsUntold?: true; alsoHeldBy?: readonly string[]; childrenUnlisted?: true };

// A delegate's teammate. The salt (a session id) keeps reused agent names distinct across sessions.
// A teammate is lowercase letters, digits and `._-`, starting with a letter or digit, at most TEAMMATE_LENGTH characters.
const TEAMMATE_LENGTH = 64, SALT_LENGTH = 6;
export const TEAMMATE = new RegExp(`^[a-z0-9][a-z0-9._-]{0,${TEAMMATE_LENGTH - 1}}$`);
export function teammateFor(id: string, salt?: string, name?: string): string {
	const base = (name || id).toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "") || "agent";
	return `${base.slice(0, TEAMMATE_LENGTH - 1 - SALT_LENGTH)}-${digest(salt ? `${salt}:${id}` : id).slice(0, SALT_LENGTH)}`;
}

type Posted = { uid: string | undefined; key: string; after: string | undefined };




// Who found the issue closed: the lead (with its teammate and the sessions it counts as its own), or a delegate, as when it closes its ticket.
type TidyBy = { by: "lead"; teammate: string; sessions: readonly string[] } | { by: "delegate" };

// Whether a spawn's text, or the context a batch of spawns shares, asks the delegate to leave its issue open.
// Refusing wins: a spawn's own text that negates the phrase overrides a batch context that asks, and the reverse.
const refusesOpen = ({ text, context }: { text: string; context?: string }) => refusesLeaveOpen(text) || refusesLeaveOpen(context ?? "");
const leavesOpen = (spawn: { text: string; context?: string }) => !refusesOpen(spawn) && (asksLeaveOpen(spawn.text) || asksLeaveOpen(spawn.context ?? ""));



export type DelegateEvent =
	// A run of the delegate began. Its first makes its record; `call` and `index` say which spawn of which checked call it is
	// (see Delegates.check), and what that spawn reserved is the record's. `untracked`: it is never matched and works no issue.
	// A later one (a follow-up, a revival, a resumed child) goes on with the record there is: its issue when that is still open
	// (a closed one is never reopened and only takes the run's report as a comment), or the plan parent its report went on.
	| { type: "started"; id: string; sessionId: string; archiveId?: string; leadSessionId: string; leadTeammate: string; leadImplicit?: true; leadInbox?: string; teammate: string; text: string; context?: string;
		name?: string; description?: string; parentAgentId?: string; isTeammate?: boolean; dir?: string; parent?: string; workspace?: string; parentLabel?: string; call?: string; index?: number; run?: string; runAgent?: number; workflowName?: string; itemPhase?: string; untracked?: boolean; refused?: Refused; record?: StoredDelegate }
	// Every event may carry the delegate's `record`, which a host that holds it passes so the event lands on that record
	// whichever lead session is current; without it the record is the live lead session's, found by `id`. A held record is written
	// through the host's `put` (see `recordStore`), so a host whose `put` keys by id passes only its live session's records.
	// The id AgentsView lists the delegate's own session under became known, or changed.
	| { type: "archived"; id: string; archiveId: string; record?: StoredDelegate }
	// The delegate ran a tool: blocks rollback at exit.
	| { type: "ranTool"; id: string; record?: StoredDelegate }
	// `turn`: the report of one turn of a delegate that may go on (a subagent's turn end is decided a moment later): an earlier turn's report that was
	// not posted yet is kept in `held`, ahead of this one, instead of being overwritten.
	// `end`: the raw end a host saved with this very text.
	| { type: "reported"; id: string; text: string; turn?: boolean; synthetic?: boolean; end?: string; record?: StoredDelegate }
	// `reason`: why a run that ended `failed` with no answer did (the host's own words, else its code).
	// `end`: the identity of a raw end the host saved (see `RawEnd`), kept on the record.
	// `runNo`: the run that ended, for a host that reports the end later than it learned of it (see `HostDelegates.ends`); without it, the current one.
	| { type: "exited"; id: string; outcome: DelegateOutcome; waiting?: boolean; reason?: string; end?: string; unstarted?: boolean; runNo?: number; record?: StoredDelegate };
type Numbered<E> = E & { runNo?: number };
type DelegateStart = Omit<Extract<DelegateEvent, { type: "started" }>, "type" | "leadTeammate" | "leadImplicit" | "teammate">;

export type DelegateAssignment = { ref: string; workspace: string; teammate: string; binding: Binding; leaveOpen?: boolean };

export interface DelegateStore {
	// The records of the live lead session; with `lead`, those of that lead session, which a host that keeps records per session
	// needs once the live session has moved on. A store may return more than `lead`'s: the caller filters by `leadSessionId`.
	records(lead?: string): DelegateRecord[];
	get(id: string): DelegateRecord | undefined;
	put(record: DelegateRecord): void;
	// A flag the record's own run set was just noted on it and put (see `noteFlagSet`), or `claim` it made (see `noteClaimed`): for a host
	// whose lead reads another copy.
	flagSet?(record: DelegateRecord, claim?: SeenClaim): void;
	of(ctx: any): DelegateRecord | undefined;
	// The records of lead sessions the process left while their delegates ran, for a host that keeps them: their exits settle too.
	left?(): DelegateRecord[];
}
// A store over records a host keeps in memory, by id; `of` finds the record of the delegate running in a context. `put` is the
// host's own way to keep a record (to persist it, or to wake what waits for it); by default the record goes into `records()`.
// Hosts hold the records opaquely (`StoredDelegate`) and ask the core about them (see `Delegates`). A record a host passes back to the
// core (`used`, `retryAssignment`, `woken`, an event's `record`) is written through `put` like any other, whichever lead session is live.
export const recordStore = (records: (lead?: string) => Map<string, StoredDelegate>, of: (ctx: any) => StoredDelegate | undefined, put: (record: StoredDelegate) => void = record => { records().set(record.id, record); }, left?: () => StoredDelegate[]): DelegateStore => ({
	records: lead => [...records(lead).values()] as DelegateRecord[],
	get: id => records().get(id) as DelegateRecord | undefined,
	put,
	of: of as DelegateStore["of"],
	...(left ? { left: left as () => DelegateRecord[] } : {}),
});

type Meta = readonly (readonly [string, string | undefined])[];

interface PlanPort {
	current(): Plan;
	// The refs the plan parent had before `kata move`.
	parentAliases(): ReadonlySet<string>;
	patchItem(ref: string, issue?: KataIssue): void;
	load(job: Job, cwd: string): Promise<unknown>;
	// `own`: the one record whose exit this drain is for, else every record but those still waiting for their own job (see `Delegates.settle`).
	drain(job: Job, own?: StoredDelegate): Promise<void>;
	// Whether `task` is one the lead leads: not delegated, not held by another session.
	leads(task: Task): boolean;
	// Makes a plan item of the lead's plan (under its parent) and returns its ref. The same `key` and title make the same item again (`fresh` false); `gone`: the item is closed or was removed, and is not brought back, so a retry or a second spawn of one run makes no second child.
	// `distinct`: the item is this key's alone, whatever closed or removed item shares its title.
	// `refused`: why the title makes no item. A `distinct` title is an agent's label, never read as a ticket.
	// `meta`, `owner`: written with the create itself.
	append(job: Job, item: { title: string; phase?: string; key: string; distinct?: boolean; meta?: Meta; owner?: string }): Promise<{ ref: string; fresh: boolean; gone?: "closed" | "removed"; parentClosed?: string; refused?: string }>;
	// Makes an issue under `parent` for an agent that shares the item: the same `key` makes the same issue again.
	appendChild(job: Job, child: { parent: string; workspace: string; title: string; key: string; body: string; meta?: Meta; withoutParent?: true }): Promise<{ ref: string } | { deleted: unknown }>;
	// The plan parent an untracked delegate's report goes on, for a lead's delegate: the plan's own, else the automatic parent
	// made for it (never one beside an explicit parent). Undefined while there is none to have: Kata is unreachable, or a local
	// plan waits for its replay.
	recordParent(job: Job): Promise<Pick<Binding, "parent" | "workspace"> | undefined>;
	// Lists an untracked delegate in `where`, an automatic parent made for delegates alone: its line in the body and, for the first two, the title (see describeRun).
	describeParent(job: Job, where: Pick<Binding, "parent" | "workspace">, delegate: { name?: string; description?: string }): Promise<void>;
}

// What the delegates tell the lead, each line once (see lead-notices.ts).
interface NoticePort {
	// Queues a one-time line for the lead's next todo result. `lead`: the spawn's lead session, when known; a core that is not that session's (a pi
	// child's own) tells nothing, since its lead never reads the line. `keep`: queued even while the plan is local.
	tell(key: string, line: string, lead?: string, keep?: boolean): void;
	// Takes a key that belongs to no record (a run's): true the first time. A line about a record is told by the flag on it.
	once(key: string): boolean;
}

// The issue guard (see issue-guard.ts) and the settlement's close: every write a delegate makes to an issue goes through them.
interface GuardPort {
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	gone?(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<boolean>;
	keepsExpiry?(): boolean;
	// A delegate is assigned `ref`: a step a lapse held back is being worked again.
	started?(ref: string): void;
	work(job: Job, ref: string, key: string, value: string | boolean | undefined, cwd: string, expected: KataIssue): Promise<KataIssue>;
	clearExpiryFlag(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue>;
	endReview(job: Job, ref: string, issue: KataIssue, cwd: string, ask?: boolean): Promise<KataIssue>;
	// Runs a `kata close` argv through the settlement: a ref its throttle refused is probed with `--dry` first and backs off.
	close(job: Job, args: string[], cwd: string): Promise<string>;
}

// The lead's session inbox address, which a delegate hands its report back to.
interface InboxPort {
	address(): string | undefined;
	// The address the plugin derived for the lead's session, once it has one: a delegate started before it landed hands back to it.
	derived(): string | undefined;
	// The address a record kept for its lead, or none once it was a derived one and the host's switch has since been turned off.
	kept(kept: string | undefined): string | undefined;
}

interface DelegatesEnv {
	namespace: string;
	host: DelegateHost;
	clock(): number;
	wording: ToolWording;
	store: DelegateStore;
	// Saves the lead's snapshot: called after every change to a record, so a cleanup the process never finished survives it.
	persist(job: Job): void;
	// Arms the settlement timer: a settle Kata throttled runs again on the next drain, turn end or not.
	retryLater(): void;
	kata: Pick<Kata, "run" | "show" | "projectNames">;
	// What reads a command: a Workflow agent's own close is recognised in one.
	shell: Pick<KataShell, "commands">;
	// Kata's own `KATA_HTTP_TIMEOUT`, when set.
	httpTimeout(): string | undefined;
	// Queues `fn` as one job of the core. Called with the job of the code that queues it, a job queued inside a batch joins it.
	// `background`: it starts only when no other job waits (see the core's `serial`).
	serial<T>(fn: (job: Job) => Promise<T>, within: Job, background?: boolean): Promise<T>;
	plan: PlanPort;
	notices: NoticePort;
	guard: GuardPort;
	inbox: InboxPort;
	sessionId(): string | undefined;
	cwd(): string;
	teammate(): string;
	// The lead's teammate is its host default, not one the user set.
	teammateImplicit(): boolean;
	// Whether this core is a child's own process, of a host whose lead lists no running child.
	unlistedChild?(): boolean;
	// The holds of done closes that wait for open children (see held-close.ts).
	held: HeldCloses;
	// A delegate began (its first run, a resume or a restored record): what must watch from then on starts.
	began(): void;
	// A tracked delegate with an issue runs in `dir`, a folder that is not the lead's: the lead core says whether it is in another project than the issue's.
	inFolder(delegate: { name: string; ref: string; dir: string; parent?: string; leadSessionId: string }): Promise<void>;
	// The host's run plug-in (core/workflow-runs.ts), when it has one: only that host's core is given it, so no other host's vendored core holds its code.
	workflow?: RunPlugin;
	// Whether this is the lead's core, which is the one the plug-in is attached to: a delegate's core reads the plug-in's per-agent answers and shares its ports.
	leadCore: boolean;
	// Whether `ctx` is the lead's own main session, which the lines and waits of a run belong to.
	isLead(ctx: unknown): boolean;
	debug(error: unknown): void;
	// Waits for `promise` at most `ms`; it runs on.
	bounded(promise: Promise<unknown>, ms: number): Promise<unknown>;
	// Asks that AgentsView session `archiveId` be labelled with issue `ref`, in the background (see core/agentsview.ts).
	label(archiveId: string, ref: string): void;
}

// What a plan reads as for a spawn: the tasks it may name and where they live.
type Source = Pick<Plan, "tasks" | "parent" | "workspace" | "label" | "auto"> & { local: boolean; former?: ReadonlySet<string> };

// What the lifecycle hands a run plug-in: the core's ports and the lifecycle's own steps, which the plug-in calls instead of rebuilding them.
export interface RunPorts extends DelegatesEnv {
	save(job: Job, r: DelegateRecord): void;
	// The keys that say who `r` is, its name among them, for the create of an issue made for it.
	identity(r: DelegateRecord): readonly (readonly [string, string | undefined])[];
	// All an assignment writes on a new issue of `r`'s, for its create.
	marks(r: DelegateRecord): readonly (readonly [string, string | undefined])[];
	// The refs held by unfinished delegates and reservations, with the group of each holder; `r`'s own is left out.
	holders(r?: DelegateRecord): Map<string, string | undefined>;
	source(job: Job, r: DelegateRecord): Promise<Source>;
	// The item as `r`'s assignment left it, which a held close of it stands on.
	assignedMark(r: DelegateRecord): HeldMark;
	namedParent(r: DelegateRecord): { ref: string; auto: boolean } | undefined;
	// Flags the issue an agent's settle leaves with `value` and `message` (cut at LIMITS.attentionMessage), once the settle has claimed it. False when the claim is not the settle's to make.
	flag(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue, value: string, message: string): Promise<boolean>;
	handBack(job: Job, r: DelegateRecord, ref: string, cwd: string, quiet: boolean, rebase: boolean, status?: string): Promise<void>;
	postReport(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, outcome: DelegateOutcome): Promise<void>;
	returnAfterClose(job: Job, r: DelegateRecord, ref: string, cwd: string): Promise<void>;
}

// What a host layers on the lifecycle for agents that run in groups (Claude Code's Workflow runs, core/workflow-runs.ts): agents of one group share the plan items they name,
// the plugin makes issues for them, and the lead is told of the group as a whole. The lifecycle calls each hook at one point; a host without the plug-in (`env.workflow` unset) runs unchanged.
// What only the engine asks of the plug-in is `RunEngine` (core/core-api.ts).
export interface RunPlugin {
	attach(ports: RunPorts): void;
	// Whether the agent is one the plug-in makes an item for from its label (`make`) or leaves out (`skip`); undefined when it is in no group.
	claims(r: DelegateRecord): "make" | "skip" | undefined;
	// Whether an item will be made for it: one it claims to `make`, in a plan that takes it, under the group's cap.
	makes(r: DelegateRecord): boolean;
	// The metadata keys beside the agent's name that its assignment writes on its issue, with each value (a key with none is unset).
	identity(r: DelegateRecord): readonly (readonly [string, string | undefined])[];
	// The agent shares `item` with the agent of its group that holds it: it works an issue of its own under it.
	share(r: DelegateRecord, item: string, title: string): void;
	// The plan item of an agent that named none, or undefined when it runs untracked. `parentMarked`: its text marked the plan parent as its task.
	autoItem(job: Job, r: DelegateRecord, src: Source, parentMarked?: { ref: string; auto: boolean }): Promise<string | undefined>;
	// Whether the group has made its limit of issues for its agents (the lead is told once): the agent runs untracked.
	capped(r: DelegateRecord): boolean;
	// Makes the issue of an agent that shares an item, or sends the decision back (`again`) or ends it with the agent untracked (`stop`).
	bind(job: Job, r: DelegateRecord, src: Source): Promise<"again" | "stop" | undefined>;
	// A create the plug-in sent and never saw answered is replayed under its key and dropped.
	replay(job: Job, r: DelegateRecord): Promise<void>;
	// The agent's issue closed.
	closed(r: DelegateRecord): void;
	// Settles an exit the plug-in owns; false when it is not one.
	settle(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, exited: DelegateOutcome): Promise<boolean>;
	// An agent that ran no tool leaves an issue of the plug-in's: dropped, true when it was.
	drop(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue): Promise<boolean>;
	// The reason the agent has no todo list, when its work is tracked by the plug-in.
	noTodo(r: DelegateRecord): string | undefined;
}

// `leadSession`: the lead's session id; a plan task another session started is not the lead's to delegate.
// `run`: the group the spawn belongs to, when it does.
type Scope = { parent?: string; workspace?: string; label?: string; leadTeammate?: string; leadImplicit?: boolean; teammate?: string; leadSession?: string; run?: string };

// A call whose spawns reserved plan items and whose delegates have not all begun: its texts are what `check` read, `at` when it was made.
export type PendingSpawn = { call: string; texts: string[]; run?: string; at: number };

export interface Delegates {
	// The one write entry. Runs in the core's serial queue and never throws to the host. `within`: the job of the code that
	// reports the event, when it runs in one (a batch it queues into).
	apply(event: DelegateEvent, within?: Job): Promise<void>;
	// A delegate began (see DelegateEvent `started`): the event with the lead's teammate and the delegate's own, which a host
	// would otherwise spell for itself, and the id AgentsView lists its session under (`archiveId` is the host's to give when that differs, or undefined for none). The delegate's teammate is salted by the lead's session (see teammateFor).
	start(host: DelegateStart, within?: Job): Promise<void>;
	// Says what each spawn of a call works (see resolve), or throws the Refusal of the first that cannot be delegated; a ticket
	// must also be the lead's to delegate. Any other rejection (Kata unusable) is not a refusal: the spawn runs and its delegate
	// is decided at its start. `call`: the host's id of the call. What its spawns were matched to stays reserved under it,
	// against every other spawn, until each spawn's `started` takes its own or the host releases the call.
	check(texts: string[], call: string | undefined, scope: Scope | undefined, within?: Job): Promise<Reservation[]>;
	// The call is over: what its spawns reserved and no delegate took is free again, and a check of it still running reserves nothing.
	release(call: string): void;
	// What each spawn of a call reserved and no delegate has taken yet (undefined: nothing, or already taken), for a host that tells the lead what each spawn works.
	reservedFor(call: string): readonly (Reservation | undefined)[] | undefined;
	// Forgets the untold line of an issue left open for the lead that Kata shows closed by now.
	dropClosedLeft(): Promise<void>;
	// The delegate stands for a job on another host: it cannot reach this Kata, so its lead's side closes its issue (see `leavesToLead`). A later job of the same agent replaces the earlier one.
	remoteStarted(delegate: string | StoredDelegate, job: { jobId: string; machine?: string }): void;
	// How that job ended and where its work is; the first end told of a job stands. It comes before the agent's own exit, or, after a cancel, up to minutes later.
	remoteEnded(delegate: string | StoredDelegate, jobId: string, end: RemoteEnd, within?: Job): Promise<void>;
	// Whether a spawn whose text has a `Kata task:` line (and is not marked untracked) will get a plan item of its own or an open free one, by the one decision `makeItem` also uses (`pickMarkerItem`), from the plan as the lead holds it now (a parked item is done) and every reservation: false while the plan is local or has no parent, when the title is a closed, blocked, delegated or held item's, or when a spawn of this or another call holds it.
	markerBinds(text: string): boolean;
	// A delegate that began and named no plan item or ticket (see DelegateRecord `unnamed`) is told to the lead at once: the line, or undefined when it is or may be
	// tracked. The host puts it in the spawn's result and then says it reached the lead (`toldAtSpawn`).
	untrackedAtSpawn(id: string, within?: Job): Promise<string | undefined>;
	// The line `untrackedAtSpawn` made reached the lead: the exit tells nothing more.
	toldAtSpawn(id: string, within?: Job): Promise<void>;
	// Reads what the texts of a call's spawns work (see check) against the lead's plan: the text of the refusal that makes the
	// call refuse its spawns, or undefined. A check that fails otherwise (Kata unusable) is logged and the spawns run unreserved.
	// `run`: the group of the spawn, which may share an item another agent of that group holds.
	reserve(texts: string[], call: string | undefined, run?: string, within?: Job): Promise<string | undefined>;
	// The delegate ran a tool: its first blocks the rollback at exit. Later uses change nothing. A record is the delegate's own, found
	// whichever lead session is current; an id is looked up in the live lead session.
	used(delegate: string | StoredDelegate, within?: Job): Promise<void>;
	// The delegate's next prompt or todo call retries an assignment that failed, and resolves once that settled. By default it is also a use (see `used`) and
	// goes on with the record after the run ended; `wake: false` is the retry alone, for a host that wakes and marks uses by its own events.
	// A record is the delegate's own, as in `used`.
	retryAssignment(delegate: string | StoredDelegate, options?: { wake?: boolean }, within?: Job): Promise<void>;
	// A turn of the delegate began: one that settled (or handed its issue back) meanwhile is taken up again as a resume does, and an exit not yet settled is taken back.
	// A record is the delegate's own, as in `used`.
	// `run`: the number `begins` gave it.
	woken(delegate: string | StoredDelegate, within?: Job, run?: number): Promise<void>;
	assignment(ctx: any): DelegateAssignment | undefined;
	offersTodo(ctx: any): boolean;
	unassigned(ctx: any): string;
	holds(ref: string): boolean;
	// Whether a spawn whose delegate has not started has `ref` reserved (see `check`), which `holds` does not count.
	reserves(ref: string): boolean;
	// One token for each record of a delegate that was assigned `ref`, finished ones included; a later assignment of the same delegate gives a new one.
	takes(ref: string): string[];
	// The name of this session's delegate that started and did not fail and holds `ref`: a failed assignment holds nothing.
	liveHolder(ref: string): string | undefined;
	// This session's delegate was assigned `ref` and exited normally, or still runs: it did not fail, abort, hand the issue back or roll back, so a closed `ref` is its close.
	tookRef(ref: string): boolean;
	heldBy(metadata: Record<string, unknown> | undefined): boolean;
	// The lead renewed its claim on `ref` (named as the agent named it, a bare short id included) and the plugin dropped the TTL: an
	// unfinished delegate's saved deadline for it becomes `expires`, so a rollback never shortens the renewal.
	renewed(job: Job, ref: string, expires: string): void;
	// Returns a closed issue no unfinished delegate holds to the lead: its teammate, the item's final status, then the delegate
	// keys last. Each write is skipped when already in place and guarded by the chained revision. Resolves to the issue's revision after the writes.
	returnClosed(job: Job, ref: string, cwd: string, issue: KataIssue, lead: string): Promise<number>;
	// Tidies an issue found closed (see Tidy in GLOSSARY.md): the final status, its stuck or hand-back flag and message, a hand-back's
	// notify. No Kata call when the issue shows nothing to clear. The lead also returns a closed issue that a delegate no live record
	// of this session holds still marks, unless the delegate's lead session is none of `sessions`; a delegate's own close never touches its keys.
	// Resolves to the issue's revision after the writes.
	tidyClosed(job: Job, ref: string, cwd: string, issue: KataIssue, by: TidyBy): Promise<number>;
	// Started and not exited, tracked or not.
	running(): boolean;
	// An unfinished one, exited or not, whose item is still to be made.
	itemsOwed(): boolean;
	cleanupPending(): boolean;
	// The ids of those delegates: a turn end that waits for them stops once a pass leaves the same ones.
	pendingIds(): string[];
	owes(): boolean;
	// Whether the report this exit brings (`report`, or the one the record holds; `failed`: the exit about to be set is a failure, whose report is its reason) is an untracked run's that still needs the lead's plan parent to be posted: no record of where it goes (a parent it reported on, a blocked item, a bound parent) and nothing refusing it.
	reportsOnParent(id: string, report?: string, failed?: boolean): boolean;
	// The records the lead saves: the unfinished ones with something written to Kata (in its snapshot), and the finished ones a later
	// run can resume (each in its own entry; see resumable). Either kind is also kept while the lead is still owed its line.
	saved(): SavedDelegate[];
	// Takes back the records a past run of this lead saved, those not already in memory. A finished one is back at once, for a
	// later run to resume. An unfinished one comes back as exited and settles in the background, on the lead's queue, so the
	// caller does not wait for Kata.
	// `live`: ids of delegates whose runs are still going (a host that loads the plugin again under running children): their records come
	// back without an exit of this run, so nothing is settled for it; an exit saved with one is an earlier run's, settled before the record is woken.
	// `ends`: raw ends an earlier instance saved (see `RawEnd`); each the record does not hold yet is recorded before a missing run is marked aborted.
	restore(records: SavedDelegate[], within: Job, live?: ReadonlySet<string>, ends?: readonly RawEnd[]): void;
	// The session is ending: every teammate still idle exits as ended, so the settle that follows hands back what it holds.
	endTeammates(job: Job): void;
	// Settles the exited delegates. A record whose item still waits in the background lane belongs to its own job: it is left out unless `which`
	// is that record (its exit's job, which then settles no other) or "all" (the turn's or the session's end).
	// `ending`: the live lead session is ending, so a use that waited behind this for its delegate's exit takes nothing up again.
	settle(job: Job, which?: "all" | StoredDelegate, ending?: boolean): Promise<void>;
	// The plan is about to be left while delegates run, for a host that keeps their records (`DelegateStore.left`): each run that has no
	// item of its own keeps this plan's parent for its report.
	leave(job: Job): void;

	// What a host asks about an agent instead of reading its record.
	agent(delegate: string | StoredDelegate): AgentView | undefined;
	// The agent running in a host context (the lead has none).
	agentOf(ctx: any): AgentView | undefined;
	// The agent's teammate: its record's, else the one `start` gives it (salted by `lead`, default this session), so a call routed before its record exists goes under the same teammate. An agent that will start under a name gets that name's teammate only once its record exists.
	teammateOf(id: string, lead?: string): string;
	// Every reservation is free again: the lead's turn is over.
	releaseAll(): void;
	// A project was renamed in Kata: the records follow their refs.
	renamePlan(moved: (ref: string) => string): void;
	// The calls whose reservations stand, for a host that saves them (each of its processes starts with none): what `restorePending` takes back.
	pending(): PendingSpawn[];
	// The calls a past process left, no older than `keepMs`. They hold nothing until `replay` puts them back in force.
	restorePending(saved: readonly PendingSpawn[], keepMs: number): void;
	// Reserves again, against the plan as it is now, what the restored calls reserved; a call refused now is dropped. For the process that is about to reserve or start a spawn.
	replay(within?: Job): Promise<void>;
	// The text of spawn `index` of a call that is pending (in force or restored), for the delegate that begins as it.
	spawnText(call: string, index?: number): string | undefined;
	// The agent ended its run: its report (when it has text) and then its exit, in the order that saves the report.
	// `turn`, `synthetic`: see the `reported` event; `waiting`, `reason`, `end`: see `exited`.
	exit(delegate: string | StoredDelegate, exit: { outcome: DelegateOutcome; report?: string; turn?: boolean; synthetic?: boolean; waiting?: boolean; reason?: string; end?: string; unstarted?: boolean; runNo?: number }, within?: Job): Promise<void>;
	// For a host that waits before it calls `woken` or `exit`: a run of the delegate began, or ended, just now. `ends` returns the run's number, which
	// that `exit` passes on. Every other call that reports a start or an end notes it itself.
	begins(delegate: string | StoredDelegate): number | undefined;
	ends(delegate: string | StoredDelegate): number | undefined;
	// Whether the delegate `start` just began gets an item made for it while it runs: it is told nothing of the item, so the host waits for neither.
	itemDue(id: string): boolean;
	// The process that ran these unfinished runs is gone: each is exited as aborted, for the next drain to settle.
	loseRuns(gone: (id: string) => boolean): void;
	// A report of an earlier run of the agent that reaches the host while a later run goes on: kept with the record as an entry, posted as a comment of its own ahead of the next report, with no exit for the run that goes on.
	holdReport(delegate: string | StoredDelegate, text: string, within?: Job): void;
	// A report of an earlier run of an agent. Which of holding and posting it gets is decided behind the settle of the record's exit: a record still unfinished holds it (see `holdReport`), a finished one posts it
	// where that record's reports go (its issue, the parent its reports went on, or else the lead's plan parent, which an untracked record then keeps as where its reports go), once; one Kata refuses for good is not sent again, and the lead is told. Resolves false when there is no such place yet (the plan has no parent), true once held or posted; rejects when the post fails, and the host keeps it and tries again (a run judged lost also keeps it on the record).
	// `own`: the report is the finished run's own; on a run judged lost it is posted as that run's end would post it, and the record ends with it.
	lateReport(delegate: string | StoredDelegate, text: string, within?: Job, own?: boolean): Promise<boolean>;
	// The answers Kata refused for good in a process that cannot tell their lead: given to `hand`, and taken off the record only once it
	// says it has stored them for the lead.
	takeRefused(delegate: string | StoredDelegate, hand: (refused: Entry[]) => boolean): void;
	// A known agent runs again as the delegate its record saved: on what that holds, or anew when it holds nothing.
	resume(id: string, text: string, within?: Job): Promise<void>;
	// This lead's agents, by teammate, with the name a message calls each.
	roster(lead?: string): { teammate: string; name: string }[];
	// Refs the delegates touch. `known`: every ref a record names (and the context's agent's), for the ref guard; `verdict`: the issues this lead's agents work or comment on.
	refs(purpose: "known" | "verdict", ctx?: unknown): string[];
	// The agent of this lead whose finding is the comment `uid`, with the handle Kata gave it.
	finding(uid: string): { teammate: string; handle?: string } | undefined;
	// Tickets this lead's agents marked done without being assigned them: they stay for the lead to close.
	leftTickets(): { agent: { id: string; name: string }; ref: string; content: string; entry: object }[];
	// The tickets the delegate running in `ctx` left open that it was not yet told, marked told on its own record (the one `ctx` resolves, which a worker thread's store reaches by context only).
	tellLeft(ctx: unknown): { ref: string; content: string }[];
	// Whether a ticket's line was told to the lead, and the flag of it, kept on the delegate's record.
	leadToldLeft(id: string, ref: string): boolean;
	// `entry`: the object `leftTickets` gave; a deferred mark passes it so a record or ticket replaced since is left alone.
	markLeadToldLeft(id: string, ref: string, told?: boolean, entry?: object): void;
	// Whether a delegate still running, here or in a session left, has its marks on this issue. `ownGap`: this session's own claim of it
	// lapsed or was released; a host whose lead lists no running child then counts a subagent's marks as a running one's until that child's
	// end is listed.
	liveOn(issue: KataIssue, ownGap: boolean): boolean;
	// The claims of `ref` the delegates made since this was last asked.
	takeClaims(ref: string): SeenClaim[];
	// The delegate running in `ctx` claimed `ref` in its own shell with a TTL.
	sawClaim(ctx: unknown, ref: string, ttl: ClaimTtl): void;
	// Keeps on `record` the claim its delegate made, for the lead's ledger to take: the later one of an issue.
	noteClaimed(record: StoredDelegate, claim: SeenClaim): void;
	// The lead's session is left: each unfinished record on an issue of `refs`, those it held by a timed claim, keeps that it did.
	carry(refs: readonly string[]): void;
	// The record of the delegate running in `ctx`, to hand back to the core (`noteLeftTicket`); a host that holds records by something other than id keeps the one it means.
	recordOf(ctx: unknown): StoredDelegate | undefined;
	// A delegate's own command set `work.attention` or its message on its issue.
	noteFlagSet(ctx: unknown, id: string | StoredDelegate, flagged: NonNullable<KataCall["flagged"]>): void;
	// Notes on `record` that its delegate marked `ticket` done without being assigned it; `told`: that delegate was already told.
	noteLeftTicket(record: StoredDelegate, ticket: string, content: string, told?: boolean): void;
	// The lines this lead is owed about its delegates, each told once (a finding, a failure before any tool ran, a run that named nothing, an item a `Kata task:` line made); `tasks`: the plan as it is now.
	// `acks`: a caller that answers only later passes a list and gets the told marks in it, to run once the answer is set; a line is told by the mark, so until it runs the next call owes the line again. Without it the lines are marked as they are read.
	owed(tasks: readonly Task[], acks?: Array<() => void>): TodoNotice[];
	// What a delegate is told when its turn starts: its assignment or why it has none; undefined for the lead or an agent with no record.
	briefing(ctx: any, options: { executable: string; inbox?: string }): string | undefined;
}

// What a host (or the engine) may know of an agent: no field of its record.
// `ended`: it exited and does not idle (a teammate, a subagent held on background work), so it runs again only when woken.
export interface AgentView {
	readonly id: string;
	readonly name: string;
	readonly teammate: string;
	// The issue it works, or its plan parent's task.
	readonly ref?: string;
	readonly binding?: Binding;
	readonly dir?: string;
	readonly leadInbox?: string;
	// The issue it works is its lead's to close, so its own close of it is refused.
	readonly leavesOpen: boolean;
	readonly offersTodo: boolean;
	// Its assignment has not been made, so its next event asks Kata (see `retryAssignment`).
	readonly unassigned: boolean;
	// A tool use of this run is already recorded, so the next one changes nothing (see `used`).
	readonly ran: boolean;
	// Its issue was settled or handed back before, so the first tool use of a run takes marks off (see `used`).
	readonly followUp: boolean;
	readonly ended: boolean;
	// Its exit was judged by the plugin, not reported by the host: its own end may still arrive (see `lateReport`).
	readonly lost: boolean;
	// It finished and has something in Kata to go on with: a later run of it resumes the record.
	readonly resumable: boolean;
	// It finished (its issue settled or handed back, or its report recorded): a later run of it resumes the record or starts it over.
	readonly finished: boolean;
	// Its reports already go on a parent or a blocked item (an untracked run that posted, or named a blocked item).
	readonly reported: boolean;
	readonly isTeammate: boolean;
	readonly left: readonly { ref: string; content: string }[];
}

export const spawnText = ({ prompt, description, name, context }: { prompt?: string; description?: string; name?: string; context?: string }) => {
	const own = [prompt, description, name].filter(Boolean).join(PART);
	// A context, even an empty one, marks the rest as a goal (see `spawnTargets`).
	return context === undefined || !(own || context) ? own : `${own}${CONTEXT_PART}${context}`;
};

const REPORT_LIMIT = LIMITS.reportChars;
// A report up to this length goes on the command line, which Windows caps at 32,767 characters: a kata the host leaves behind when it
// exits still posts it whole. A longer one goes on stdin, where a host that exits before Kata has read it all leaves it cut short.
const ARGV_REPORT_MAX = 8_000;
// A failure reason is the host's text on one line, at most FAILURE_MAX characters.
const FAILURE_MAX = 300;
const oneLine = (text: string) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > FAILURE_MAX ? `${clip(line, FAILURE_MAX - 1)}…` : line; };
const CUT_NOTE = `\n\n(cut at ${REPORT_LIMIT} characters)`;
// Where a report enters a record, so every later comparison is between texts without the NUL bytes Kata takes none of.
const cut = (report: string) => { const text = sendable(report); return text.length > REPORT_LIMIT ? `${clip(text, REPORT_LIMIT)}${CUT_NOTE}` : text; };
// The handle of a comment as the lead can use it from any issue: Kata's `c:<suffix>` reads only on the comment's own issue, so it is put behind `ref`,
// qualified or not as the delegate's ref is. Not `commentHandle`: that keeps what follows the last colon, this strips only a leading `c:`.
const findingHandle = (ref: string, handle: string) => `${ref}:${handle.replace(/^c:/, "")}`;
// A delegate's own comment is the better record; its report only stands in for a delegate that left none. A report the
// plugin posted for it earlier carries its teammate too, but is not its own.
export const ownComment = (c: { teammate?: string; body?: string }, teammate: string) => !!teammate && c.teammate === teammate && !isReport(c.body);

export function createDelegates(env: DelegatesEnv): Delegates {
	const ns = env.namespace;
	const keys = delegateKeys(ns), keySubagent = keys.subagent, keyArchive = keys.archive, keySession = sessionParentKeys(ns).session;
	const statusKey = env.host.observes ? keys.status : undefined, parentAgentKey = env.host.observes ? keys.parentAgent : undefined;
	// What the run plug-in is given: the env now, the lifecycle's own steps once they are defined (below, before `return`).
	const ports = { ...env } as RunPorts;
	if (env.leadCore) env.workflow?.attach(ports);
	// The metadata an assignment writes on its issue, in write order, with each value. `capture` and `rollback` read the same list.
	const MARKS: (readonly [string, (r: DelegateRecord) => string])[] = [
		[keySubagent, r => r.id], [keySession, r => r.leadSessionId],
		...(parentAgentKey ? [[parentAgentKey, (r: DelegateRecord) => r.parentAgentId || "main"] as const] : []),
		...(statusKey ? [[statusKey, () => "running"] as const] : []),
		[META.status, () => "in_progress"],
	];
	// The agent's identity on its issue: its name, then what the host's run plug-in adds. A key the agent has no value for is unset.
	const IDENTITY_KEYS = env.held.identityKeys;
	const identityOf = (r: DelegateRecord): (readonly [string, string | undefined])[] => [[keys.name, r.name ? nameOf(r) : undefined], ...env.workflow?.identity(r) ?? []];
	// What a rollback unsets or restores beside the status and teammate. The subagent id goes last: a partial rollback leaves the
	// task marked delegated, and its absence marks a finished one.
	const RELEASED = [...MARKS.map(([key]) => key).filter(key => key !== keySubagent && key !== META.status), ...IDENTITY_KEYS, keyArchive, keySubagent];
	// An issue any host's subagent holds is held: hosts can run side by side, so the rule does not depend on who asks.
	const heldKeys = (metadata: Record<string, unknown> | undefined) => Object.keys(metadata ?? {}).filter(key => key.endsWith(".subagent_id") && !!metadata![key]);
	const heldBy = (metadata: Record<string, unknown> | undefined) => heldKeys(metadata).length > 0;
	const holdsRef = (ref: string) => unfinished().some(r => { const held = refOf(r); return !r.waitsOn && !!held && sameRef(held, ref); });
	const LIVE: ReadonlySet<DelegateState> = new Set(["started", "assigned"]);
	const liveHolder = (ref: string) => { const r = env.store.records().find(r => { const held = refOf(r); return LIVE.has(r.state) && !!held && sameRef(held, ref); }); return r && nameOf(r); };
	const tookRef = (ref: string) => env.store.records().some(r => !r.waitsOn && !!r.ref && sameRef(r.ref, ref) && r.state !== "failed" && r.state !== "handed-back" && r.exited !== "failed" && r.exited !== "aborted" && !(r.state === "settled" && !r.ranTool && !r.followUp));
	// A run's `stuck` sentences (see `isPluginAttention`) are written for Workflow agents alone: any other agent's words stay its own.
	const runName = (r: DelegateRecord) => r.run === undefined ? undefined : nameOf(r);
	const save = (job: Job, r: DelegateRecord) => { env.store.put(r); env.persist(job); };
	const unfinished = () => env.store.records().filter(r => !FINAL.has(r.state));
	function noteClaimed(r: DelegateRecord, claim: SeenClaim): void {
		r.claimed = [...r.claimed?.filter(other => !sameRef(other.ref, claim.ref)) ?? [], claim];
		env.store.put(r);
	}
	const undecided = (r: DelegateRecord) => !r.exited && (r.state === "started" || r.state === "failed");
	// Whether the issue is this record's: its subagent id, under its lead's session. A fork's delegate can reuse a source
	// delegate's name, so the id alone is not enough; a session key not yet written (or already rolled back) does not disown it.
	const holding = (r: DelegateRecord, issue: KataIssue) => issue.metadata?.[keySubagent] === r.id && (issue.metadata?.[keySession] ?? r.leadSessionId) === r.leadSessionId;

	const reservations = new Map<string, (Reservation | undefined)[]>();
	// The calls behind those reservations, and the ones a past process left that `replay` has not put back in force yet.
	const pendingCalls = new Map<string, PendingSpawn>();
	const unreplayed = new Set<string>();
	const reservesRef = (ref: string) => [...reservations.values()].some(spawns => spawns.some(spawn => !!spawn?.ref && sameRef(spawn.ref, ref)));
	// The check of each call whose result still counts: a release, or a newer check of the same call, ends it.
	const checks = new Map<string, symbol>();
	// The spawns of a call whose children started or were answered while it held no reservation (its check had not finished or Kata was out): the call's entry goes with the last of them.
	const answered = new Map<string, Set<number>>();
	function take(call: string, index: number): Reservation | undefined {
		const spawns = reservations.get(call), reserved = spawns?.[index];
		if (spawns) spawns[index] = undefined;
		if (spawns?.every(spawn => !spawn)) { reservations.delete(call); pendingCalls.delete(call); answered.delete(call); }
		else if (!spawns) {
			const pending = pendingCalls.get(call), done = answered.get(call) ?? new Set<number>();
			if (pending) {
				done.add(index);
				if (done.size >= pending.texts.length) { pendingCalls.delete(call); answered.delete(call); } else answered.set(call, done);
			}
		}
		return reserved;
	}
	// The spawn a record began as: a check that finishes after the delegate started leaves its reservation to be taken at decide.
	const spawnOf = new WeakMap<DelegateRecord, { call: string; index: number }>();
	const taken = (r?: DelegateRecord, call?: string): Map<string, string | undefined> => {
		const held = new Map<string, string | undefined>();
		for (const other of unfinished()) { const ref = refOf(other); if (other !== r && !other.waitsOn && ref) held.set(ref, other.run); }
		for (const [id, spawns] of reservations) if (id !== call) for (const reserved of spawns) if (reserved?.ref) held.set(reserved.ref, reserved.run);
		return held;
	};

	// A task parked on its PR's merge is done as far as a delegate's prompt goes: it is never assigned.
	const unparked = (tasks: Task[]) => tasks.some(t => t.waiting) ? tasks.map(t => t.waiting ? { ...t, status: "completed" as const } : t) : tasks;
	async function source(job: Job, scope: Scope): Promise<Source> {
		if (scope.parent) {
			const workspace = scope.workspace!;
			const shown = await env.kata.show(job, scope.parent, workspace);
			const actor = await env.guard.actor(job, workspace, scope.parent);
			// A lead whose teammate is its host default also owns the children it made with none.
			const own = [scope.leadTeammate ?? "", scope.teammate ?? "", ...scope.leadImplicit ? [""] : []];
			const foreign = (c: KataIssue) => heldBy(c.metadata) || (!!c.owner && (c.owner !== actor || !(forAnyTeammate(c) || own.includes(teammateOf(c)))));
			// Every open child of the parent can be named; the lead's lineage is the one session it names.
			const tasks = tasksOf((shown.children ?? []).filter(c => c.status === "open"), scope.parent, { delegated: foreign, holder: c => heldBySession(c, scope.leadSession ? [scope.leadSession] : []) });
			return { tasks: unparked(tasks), parent: scope.parent, workspace, label: scope.label, auto: false, local: false };
		}
		const first = env.plan.current();
		await env.plan.load(job, first.workspace);
		const plan = env.plan.current();
		return { tasks: unparked(plan.tasks), parent: plan.parent, workspace: plan.workspace, label: plan.label, auto: plan.auto, local: !!plan.local, former: env.plan.parentAliases() };
	}

	// Whether a delegate, or a session other than the lead's, holds the open issue.
	const heldElsewhere = (job: Job, ref: string, workspace: string, leadSession: string | undefined) => env.kata.show(job, ref, workspace)
		.then(({ issue }) => issue.status === "open" && (heldBy(issue.metadata) || !!heldBySession(issue, leadSession ? [leadSession] : [])), () => false);

	// Throws the Refusal that makes the spawn untracked. A ticket keeps the actor and teammate rule alone, and must be the lead's to delegate.
	async function reserve(job: Job, found: Reservation, which: string, workspace: string, leadTeammate: string | undefined, leadImplicit: boolean | undefined, leadSession: string | undefined, text: string): Promise<void> {
		if (!found.ticket) return;
		let ticket: KataIssue;
		try { ticket = await env.guard.owned(job, found.ref!, workspace, { mayClaim: "check", who: { ...(leadTeammate === undefined ? undefined : { teammate: leadTeammate }), ...(leadImplicit ? { implicit: true } : {}), ticket: true } }); }
		catch (error) {
			// An unusable Kata says nothing about the ticket: it is not a refusal, so the delegate is retried on its next use.
			if (isUnusable(error)) throw error;
			if (isKataCode(error, "issue_not_found")) {
				throw new Refusal(taskPosition(text, found.ref!)
					? `${which} marks ${found.ref} as its task, but Kata has no such issue (${messageOf(error)}). Fix the ref; if ${found.ref} is only cited (a GitHub ref, say), do not mark it as the task.`
					: `${which} names ${found.ref}, which cannot be delegated: ${messageOf(error).replace(/\.+$/, "")}. If ${found.ref} is only cited, mark the work with "task: <ref>" or quote a plan item's title; the other refs are then context.`, undefined, found.ref);
			}
			throw new Refusal(`${which} names ${found.ref}, which cannot be delegated: ${messageOf(error).replace(/\.+$/, "")}. If ${found.ref} is only cited, mark the work with "task: <ref>" or quote a plan item's title; the other refs are then context.`, undefined, undefined, await heldElsewhere(job, found.ref!, workspace, leadSession) ? found.ref : undefined); }
		found.title ??= ticket.title;
	}

	// Refs a spawn's text cited that Kata answered it has no issue for: `unnamedBy` reads them as text, so such a spawn still gets its untracked line.
	const missing = new Set<string>();
	// A ref Kata has no issue for, that the text does not mark as its task, is read as text and added to `unresolved` for the caller to tell the lead once the spawn is accepted.
	// Context refs are not read: a delegate told to read one Kata lacks hears so from Kata, and reading each would cost every spawn a Kata call per ref.
	async function resolveChecked(job: Job, text: string, src: Source, held: Held, projects: ReadonlySet<string>, which: string, leadTeammate: string | undefined, leadImplicit: boolean | undefined, leadSession: string | undefined, unresolved: Set<string>, run?: string, sameCall?: ReadonlySet<string>): Promise<Resolved> {
		const ignore = new Set<string>(), present = new Set<string>();
		for (;;) {
			let found: Resolved;
			try {
				found = resolveSpawn(text, src, held, projects, which, env.wording, ignore, env.workflow && run !== undefined ? ref => held.get(ref) === run : undefined, sameCall);
				if (found.ticket && found.ref) await reserve(job, found, which, src.workspace, leadTeammate, leadImplicit, leadSession, text);
			} catch (error) {
				if (!(error instanceof Refusal)) throw error;
				// The item a `Kata task:` line names, already delegated or held: not a refusal, the agent runs untracked with it as context (see makeItem).
				const marked = taskMarker(text);
				const own = marked === undefined ? undefined : src.tasks.find(t => !t.ticket && OPEN.has(t.status) && itemTitle(t).trim().toLowerCase() === marked.trim().toLowerCase());
				if (own && error.missing === undefined && !error.targets && citesIssue(error.message, own.ref)) {
					for (const ref of ignore) { unresolved.add(ref); missing.add(ref); }
					return {};
				}
				const before = ignore.size;
				// An open plan item's own ticket that Kata lost is not a cited ref: its refusal stands. A closed item's is only text now.
				if (error.missing !== undefined && !taskPosition(text, error.missing) && !src.tasks.some(task => OPEN.has(task.status) && !!task.ticket && isIssue(error.missing!, task.ticket))) ignore.add(error.missing);
				else if (error.targets) {
					for (const t of error.targets) {
						if (present.has(t) || src.tasks.some(task => task.ref === t || (OPEN.has(task.status) && !!task.ticket && isIssue(t, task.ticket))) || taskPosition(text, t)) continue;
						try { await env.kata.show(job, t, src.workspace); present.add(t); }
						catch (shown) {
							if (isKataCode(shown, "issue_not_found")) ignore.add(t);
							// An unusable Kata cannot tell a missing ref from a real one: the refusal stands as it was.
							else if (isUnusable(shown)) throw error;
						}
					}
				}
				if (ignore.size > before) continue;
				throw error;
			}
			for (const ref of ignore) { unresolved.add(ref); missing.add(ref); }
			return found;
		}
	}
	const tellUnresolved = (refs: Iterable<string>, lead: string | undefined) => { for (const ref of refs) env.notices.tell(`unresolved-ref:${ref}`, unresolvedRefLine(ref), lead); };

	async function check(texts: string[], call: string | undefined, scope: Scope = {}, within = NO_JOB, at?: number): Promise<Reservation[]> {
		const token = Symbol(call);
		if (call !== undefined) {
			checks.set(call, token);
			// The spawn's text is kept from the start: a check that fails on Kata does not refuse the spawn, and its delegate is decided at its start.
			pendingCalls.set(call, { call, texts: [...texts], ...(scope.run === undefined ? {} : { run: scope.run }), at: at ?? env.clock() });
		}
		try {
			return await env.serial(async job => {
				const src = await source(job, scope);
				const held = taken(undefined, call);
				const projects = await env.kata.projectNames(job, src.workspace);
				const reserved: Reservation[] = [];
				const sameCall = new Set<string>();
				const unresolved = new Set<string>();
				for (const [index, text] of texts.entries()) {
					const which = `Task ${index + 1}`;
					// A local plan's own tasks have no issue to reserve: a spawn naming one is decided when its delegate starts.
					const { wait, ...found }: Resolved = await resolveChecked(job, text, src, held, projects, which, scope.leadTeammate, scope.leadImplicit, scope.leadSession, unresolved, scope.run, sameCall);
					if (wait) { reserved.push({ wait: true }); continue; }
					if (found.blocked) found.blocked.workspace = src.workspace;
					if (found.ref) { held.set(found.ref, scope.run); sameCall.add(found.ref); if (scope.run !== undefined) found.run = scope.run; }
					reserved.push(found);
				}
				// Told only once every text passed: a refused call ran nothing to tell about.
				tellUnresolved(unresolved, scope.leadSession);
				if (call !== undefined && checks.get(call) === token) {
					reservations.set(call, [...reserved]);
				}
				return reserved;
			}, within);
		} catch (error) {
			if (error instanceof Refusal && call !== undefined && checks.get(call) === token) pendingCalls.delete(call);
			throw error;
		} finally {
			if (call !== undefined && checks.get(call) === token) checks.delete(call);
		}
	}

	function capture(issue: KataIssue, labels = issue.labels): Restore {
		const meta: Record<string, unknown> = Object.fromEntries([META.teammate, META.attention, META.attentionMsg, META.handedBack, keyArchive, ...MARKS.map(([key]) => key), ...IDENTITY_KEYS].map(key => [key, issue.metadata?.[key]]));
		return { claimed: !issue.owner, meta, ...(hasLabel({ labels }, NEEDS_REVIEW) && handedBackOf({ labels, metadata: issue.metadata }) ? { review: true as const } : {}), ...(issue.owner && issue.assignment_expires_on ? { expires: issue.assignment_expires_on } : {}) };
	}

	async function stayUnassigned(job: Job, r: DelegateRecord, ref: string, workspace: string | undefined, scope: Scope) {
		r.blockedOn = { ref, workspace: workspace ?? (await source(job, scope)).workspace };
		r.state = "untracked";
	}

	// What a text that named no plan item or ticket is told as: undefined when it did name one, or the plan parent (a ref or its quoted title; its report goes there anyway),
	// or the plan has no items; else the open item it resembles, if any.
	async function unnamedBy(job: Job, r: DelegateRecord, src: Source, projects: ReadonlySet<string>): Promise<DelegateRecord["unnamed"]> {
		const named = spawnTargets(r.text, src, projects, missing);
		if (named.tasks.length || named.tickets.length) return undefined;
		// An agent the run plug-in makes an item for gets one of its own; decide tells the lead for it.
		if (src.parent && marksParent(r.text, src.parent) && env.workflow?.claims(r) !== "make") {
			r.parentNamed = { ref: src.parent, auto: !!src.auto };
			return { parent: true };
		}
		if (!src.tasks.length) return undefined;
		if (src.parent && (citesIssue(r.text, src.parent) || await namesParentTitle(job, src, r.text))) return undefined;
		const held = taken(r), match = resemblingItem(src.tasks, r.text, { skip: t => isParent(t.ticket, src.parent) || held.has(t.ref) || held.has(t.ticket ?? t.ref) || !!t.delegated || !!t.holder, local: src.local });
		return match ? { match } : {};
	}
	// Whether the text quotes the plan parent's title. Only read when the text names nothing else, so Kata is asked rarely; an unreadable parent is not named.
	async function namesParentTitle(job: Job, src: Source, text: string): Promise<boolean> {
		try { return namesTitle(text, (await env.kata.show(job, src.parent!, src.workspace)).issue.title); }
		catch (error) { env.debug(error); return false; }
	}
	// Whether the text marks the plan parent (or a ref it had before a move) as its task, in any form a plan item is marked with: `task: <ref>`, `task: #<short id>`, or a ref that starts the first line.
	const marksParent = (text: string, parent: string): boolean => [parent, ...env.plan.parentAliases()].some(ref => taskPosition(text, ref)) || marks(text, `#?${escapeRegExp(shortIdOf(parent))}(?![\\w-])`);
	// The plan parent a spawn marked as its task, as it is now: undefined once the plan has another parent.
	const namedParent = (r: DelegateRecord): { ref: string; auto: boolean } | undefined => {
		const named = r.parentNamed;
		if (!named) return undefined;
		// Only the lead's own core knows its plan; a delegate's brief is built at its start, from the mark as it was made.
		if (r.parent || r.leadSessionId !== env.sessionId()) return named;
		const { parent, auto } = env.plan.current();
		return parent && namesPlanParent(parent, env.plan.parentAliases(), named.ref) ? { ref: parent, auto: !!auto } : undefined;
	};
	const scopeOf = (r: DelegateRecord): Scope => ({ parent: r.parent, workspace: r.workspace, label: r.parentLabel, leadTeammate: r.leadTeammate, leadImplicit: r.leadImplicit, teammate: r.teammate, leadSession: r.leadSessionId });

	// The line that tells a spawn that named nothing at once, or undefined when the delegate is (or may be) tracked. It marks nothing told: the host calls
	// `toldAtSpawn` once the line reached the lead, and until then the exit still tells it.
	async function untrackedAtSpawn(id: string, within = NO_JOB): Promise<string | undefined> {
		try {
			return await env.serial(async job => {
				const r = env.store.get(id);
				if (!r || r.exited || r.planRef || !r.text.trim() || (r.state !== "started" && r.state !== "untracked") || r.refused) return undefined;
				const own = spawnOf.get(r);
				if (own && reservations.get(own.call)?.[own.index]?.ref) return undefined;
				if (!r.unnamed && !r.markerTold) {
					const src = await source(job, scopeOf(r));
					r.unnamed = await unnamedBy(job, r, src, await env.kata.projectNames(job, src.workspace));
				}
				if (!r.unnamed || r.unnamed.told) return undefined;
				const parent = r.unnamed.parent ? namedParent(r) : undefined;
				if (r.unnamed.parent && !parent) return undefined;
				save(job, r);
				const { match } = r.unnamed;
				if (parent) return todoNoticeLine({ kind: "untracked", name: nameOf(r), now: true, parent });
				return todoNoticeLine({ kind: "untracked", name: nameOf(r), now: true, ...(match ? { title: match.title, ...(match.ref ? { ref: match.ref } : {}) } : {}) }, env.wording.advice);
			}, within);
		} catch (error) { env.debug(error); }
	}

	function toldAtSpawn(id: string, within = NO_JOB): Promise<void> {
		return env.serial(async job => {
			const r = env.store.get(id);
			if (r?.unnamed) { r.unnamed.told = true; save(job, r); }
		}, within).catch(env.debug);
	}

	// The plan item a `Kata task: <title>` line asks for: the ref of the item made (or found by its key), or undefined when the delegate runs untracked instead (the lead is told why, once).
	async function makeItem(job: Job, r: DelegateRecord, title: string, src: Source): Promise<string | undefined> {
		// A pi child's own core would make the item under its own plan, not the lead's it reads.
		if (r.parent) return undefined;
		const name = nameOf(r), lead = r.leadSessionId, marker = spawnMarker(title, env.wording.advice.spawnName);
		// Whatever the line gets, the exit does not advise the line again.
		r.markerTold = true;
		if (src.local || !src.parent) {
			env.notices.tell(`marker-noplan:${r.run ?? r.id}`, src.parent ? markerLocalLine(name, marker) : markerNoPlanLine(name, marker, env.wording.planFirst), lead, src.local);
			return undefined;
		}
		const wanted = title.trim().toLowerCase();
		const closedOf = (ref: string) => { r.contextRefs = [ref]; env.notices.tell(`marker-closed:${ref}:${r.id}`, markerClosedLine(name, marker, ref), lead); return undefined; };
		const takenOf = (ref: string) => { r.contextRefs = [ref]; env.notices.tell(`marker-taken:${ref}`, markerTakenLine(name, marker, ref), lead); return undefined; };
		// An item an agent of this agent's own group holds is shared: this agent works an issue under it (made by decide).
		const sharedOf = (ref: string) => { env.workflow!.share(r, ref, title); r.markerTold = undefined; return ref; };
		const sameRun = (ref: string) => !!env.workflow && r.run !== undefined && taken(r).get(ref) === r.run;
		const pick = pickMarkerItem(title, src.tasks, taken(r));
		if (pick.kind === "blocked") { r.blockedOn = { ref: pick.task.ref, workspace: src.workspace }; return undefined; }
		if (pick.kind === "held") return !pick.task.holder && sameRun(pick.task.ref) ? sharedOf(pick.task.ref) : takenOf(pick.task.ref);
		if (pick.kind === "waiting") { env.notices.tell(`marker-waiting:${pick.task.ref}`, markerWaitingLine(name, marker, pick.task.ref, pick.task.prUrl), lead); r.contextRefs = [pick.task.ref]; return undefined; }
		if (pick.kind === "closed") return closedOf(pick.task.ref);
		const open = pick.task;
		if (!open && env.workflow?.capped(r)) return undefined;
		const phase = r.itemPhase;
		const made: { ref: string; fresh: boolean; gone?: "closed" | "removed"; parentClosed?: string; refused?: string } = open ? { ref: open.ref, fresh: false } : await env.plan.append(job, { title, phase, key: r.run ?? r.id });
		if (made.refused) { env.notices.tell(`marker-refused:${wanted}`, markerRefusedLine(name, marker, made.refused), lead); return undefined; }
		// The plan's explicit parent is closed: the delegate runs untracked and is not bound to it; the lead gets the parent's recovery, once per title.
		if (made.parentClosed) { env.notices.tell(`marker-parent-closed:${made.ref}:${wanted}`, markerParentClosedLine(name, marker, made.ref, made.parentClosed), lead); return undefined; }
		if (made.gone === "removed") { r.contextRefs = [made.ref]; env.notices.tell(`marker-removed:${made.ref}`, markerRemovedLine(name, marker, made.ref), lead); return undefined; }
		if (made.gone) return closedOf(made.ref);
		if (taken(r).has(made.ref)) return sameRun(made.ref) ? sharedOf(made.ref) : takenOf(made.ref);
		// An item this run made counts once: a retry after a failure past the create replays the key (not fresh), and no record of the run holds it yet.
		const claimed = env.store.records(lead).some(o => o !== r && o.madeItem?.ref === made.ref);
		if (!open && (made.fresh || !claimed)) r.madeItem = { title, phase: phase ?? "", ref: made.ref };
		r.markerTold = undefined;
		return made.ref;
	}

	// Decides what the delegate works and writes the assignment. A delegate that names nothing, or something the rules
	// refuse, is untracked; one that cannot be decided yet (no plan, or a local plan) stays started for a later use.
	async function decide(job: Job, r: DelegateRecord) {
		const scope = scopeOf(r);
		let src: Source | undefined;
		if (!r.planRef) {
			const own = spawnOf.get(r), reserved = own && take(own.call, own.index);
			if (reserved?.ref) { r.planRef = reserved.ref; r.ticket = !!reserved.ticket; r.contextRefs = reserved.context; }
			else if (reserved?.shares) { env.workflow!.share(r, reserved.shares, reserved.title ?? ""); r.contextRefs = reserved.context; }
			else if (reserved?.blocked) { await stayUnassigned(job, r, reserved.blocked.ref, reserved.blocked.workspace, scope); return; }
		}
		if (!r.planRef && r.pluginIssue?.kind !== "child") {
			// A restored record holds no text; one whose item is still to be made was already read.
			if (!r.text.trim() && !r.itemDue) { r.state = "untracked"; return; }
			// Nothing was reserved: no check() saw the spawn, or the plan it saw named nothing (todo init and task often share
			// one batch, and a background spawn can start after its call was released).
			src = await source(job, scope);
			let found: Resolved;
			const projects = await env.kata.projectNames(job, src.workspace);
			const unresolved = new Set<string>();
			try { found = await resolveChecked(job, r.text, src, taken(r), projects, THE_TASK, r.leadTeammate, r.leadImplicit, r.leadSessionId, unresolved, r.run); }
			catch (error) {
				if (!(error instanceof Refusal)) throw error;
				env.debug(error);
				// A pi child refused here (its first check never ran) is refused as join would have refused it.
				r.state = "untracked";
				if (r.parent) r.refused = refusedOf(error);
				return;
			}
			tellUnresolved(unresolved, r.leadSessionId);
			// A local plan cannot bind yet: stay undecided so a later use binds the replayed item.
			if (found.wait) return;
			if (found.blocked) { r.blockedOn = { ref: found.blocked.ref, workspace: src.workspace }; r.state = "untracked"; return; }
			if (found.shares) { env.workflow!.share(r, found.shares, found.title ?? ""); r.contextRefs = found.context; }
			let planRef = found.ref;
			if (!planRef && !sharesItem(r)) {
				const title = taskMarker(r.text);
				const claim = title === undefined ? env.workflow?.claims(r) : undefined;
				// An agent the run plug-in tracks that names nothing gets an item of its own from its label, unless it or the host opts out.
				if (claim === "skip") { r.state = "untracked"; r.unnamed = await unnamedBy(job, r, src, projects) ?? {}; return; }
				if (claim === "make" && r.neverRan) return;
				if (claim === "make") planRef = await env.workflow!.autoItem(job, r, src, src.parent && marksParent(r.text, src.parent) ? { ref: src.parent, auto: !!src.auto } : undefined);
				else planRef = title === undefined ? undefined : await makeItem(job, r, title, src);
				if (planRef === undefined) {
					r.state = "untracked";
					if (!r.markerTold) r.unnamed ??= await unnamedBy(job, r, src, projects);
					return;
				}
				found = { ...found, ticket: false };
			}
			if (planRef !== undefined) {
				r.planRef = planRef;
				r.ticket = !!found.ticket;
				r.contextRefs = found.context;
			}
		}
		src ??= await source(job, scope);
		const bound = await env.workflow?.bind(job, r, src);
		if (bound === "again") return decide(job, r);
		if (bound === "stop") return;
		// A child's own process holds no plan: a run that goes on stays on the item its record was bound to.
		const noPlan = !r.ticket && (!src.parent || src.local);
		if (noPlan && !(r.followUp && r.binding)) return;
		const planned = r.planRef!;
		const binding: Binding = noPlan ? r.binding! : r.ticket
			? { parent: planned, workspace: src.workspace, sessionId: r.leadSessionId, label: src.label }
			: { parent: src.parent!, workspace: src.workspace, sessionId: r.leadSessionId, auto: src.auto, label: src.label };
		r.binding = binding;
		const ref = planned, cwd = binding.workspace;
		const shown: KataShow = await env.kata.show(job, ref, cwd);
		let issue: KataIssue = shown.issue;
		if (issue.status !== "open" && r.followUp) { r.ref = ref; r.state = "assigned"; return; }
		if (r.followUp && waits(issue, r)) { r.ref = ref; r.waitsOn = { ref, workspace: cwd }; r.state = "untracked"; return; }
		// An item made for this agent carried its assignment from the create: a rollback leaves it pending, with its owner and no teammate, as any item is made.
		// A later run reads the item: what an earlier one left there is not the create's to restore.
		const born = !r.followUp && r.pluginIssue?.marked && r.pluginIssue.ref && sameRef(r.pluginIssue.ref, ref);
		const before: Restore = r.restore ?? (born ? { claimed: false, meta: { [META.status]: "pending" } } : capture(issue, shown.labels));
		if (born && r.archiveId && issue.metadata?.[keyArchive] === r.archiveId) r.archived = { ref, id: r.archiveId };
		// A child's own process holds no mark of its lead's claim: a ticket that claim left unowned is not the child's to claim.
		if (env.unlistedChild?.() && env.guard.keepsExpiry?.() && !issue.owner && issue.metadata?.[META.timedBy] === await env.guard.actor(job, cwd)) throw new LapsedRefused(ref);
		const retake = issue.metadata?.[META.teammate] !== r.teammate || issue.owner !== await env.guard.actor(job, cwd);
		// A ticket keeps the actor and teammate rule alone, as check() decided; a plan task another session holds is refused.
		// The check drops the lead's claim TTL and reports it through `renewed`, which keeps the deadline a rollback gives back in the
		// restore point: set here before the check, and `renewed` may save it, so that a renewal that landed after the read above is kept.
		const restoreBefore = r.restore;
		r.restore = before;
		if (retake) {
			try { issue = await env.guard.owned(job, ref, cwd, { mayClaim: true, who: { teammate: r.leadTeammate, ...(r.leadImplicit ? { implicit: true } : {}), ticket: r.ticket } }); }
			catch (error) { r.restore = restoreBefore; throw error; }
		}
		// The open sub-items an earlier agent on this item made are this one's to finish: nobody else's plan closes them.
		// Their teammates come from the item (see `handBack`), as the earlier agent may have run in another process.
		const earlier = new Set(String(issue.metadata?.[keys.teammates] ?? "").split(",").filter(Boolean));
		const inherited = (shown.children ?? []).filter(c => c.status !== "closed" && teammateOf(c) !== r.teammate && earlier.has(teammateOf(c)) && !heldBy(c.metadata))
			.map(c => ({ child: c, ref: qualifiedRef(c, ref) }));
		if (inherited.length) r.restore = { ...before, children: [...(before.children ?? []).filter(old => !inherited.some(c => c.ref === old.ref)), ...inherited.map(c => ({ ref: c.ref, teammate: teammateOf(c.child) }))] };
		// The restore point is saved before the delegate's own first write, so an assignment cut off by a crash is rolled back
		// on resume. An assignment the ownership check refused has none: nothing of the delegate's is on the issue.
		save(job, r);
		// Any other agent's work on the item is no longer the finished one a held close stands on: that close goes now, before this agent's first write.
		const holder = env.held.heldBy(ref);
		if (holder && holder !== r.id) env.held.drop(ref, "another agent took the item up");
		if (retake) await env.kata.run(job, ["meta", "set", ref, META.teammate, r.teammate, "--if-match", String(issue.revision)], cwd);
		if (issue.status !== "open") throw new Error(`Delegated task ${ref} is already closed.`);
		for (const [key, value] of MARKS) if (issue.metadata?.[key] !== value(r)) await env.kata.run(job, ["meta", "set", ref, key, "--", value(r)], cwd);
		for (const [key, v] of identityOf(r)) {
			if (v !== undefined) { if (issue.metadata?.[key] !== v) await env.kata.run(job, ["meta", "set", ref, key, "--", v], cwd); }
			else if (issue.metadata?.[key] !== undefined) await env.kata.run(job, ["meta", "unset", ref, key], cwd);
		}
		// Best effort: a sub-item somebody else wrote since the read stays as it is.
		for (const { child, ref: sub } of inherited) await env.kata.run(job, ["meta", "set", sub, META.teammate, r.teammate, "--if-match", String(child.revision)], cwd).catch(env.debug);
		issue = await env.guard.owned(job, ref, cwd, { who: { teammate: r.teammate, delegate: true } });
		// A later run leaves the flag it finds: an unanswered question stays, and the hand back's own comes off at the first tool use (`unmark`).
		// A new subagent's run is not the one an earlier hand-back asked the lead to review.
		if (!r.followUp) issue = await env.guard.endReview(job, ref, issue, cwd);
		if (!r.followUp || sweepMarked(issue)) issue = await env.guard.clearExpiryFlag(job, ref, cwd, issue);
		r.ref = ref;
		r.state = "assigned";
		env.guard.started?.(ref);
		r.takes = (r.takes ?? 0) + 1;
		// A switch away while the agent had no item yet noted a parent for its report (`leave`): it has its item now.
		r.reportedOn = undefined;
		await unmark(job, r);
	}

	async function tellFolder(r: DelegateRecord) {
		if (!r.dir || !r.ref || r.state !== "assigned") return;
		try { await env.inFolder({ name: nameOf(r), ref: r.ref, dir: r.dir, parent: r.parent, leadSessionId: r.leadSessionId }); } catch (error) { env.debug(error); }
	}
	async function assign(job: Job, r: DelegateRecord) {
		// Only the lead's own core knows its plan: a record of another lead session with no plan parent of its own stays undecided, and
		// is assigned by the next use once that session is live again. A lead's core that this process never bound to a session
		// (antigravity's in a child's process, a hermes root rebuilt before its first start) is no other session's, and decides as it always did.
		const live = env.sessionId();
		if (!r.parent && live !== undefined && r.leadSessionId !== live) return;
		r.error = undefined;
		try { await decide(job, r); r.itemDue = undefined; }
		catch (error) { r.state = "failed"; r.error = messageOf(error); env.debug(error); }
		save(job, r);
		await tellFolder(r);
		if (r.state === "untracked") await describeRun(job, r);
		await writeArchive(job, r);
		labelSession(r);
	}

	// An untracked delegate is listed once on the automatic parent its report goes on, as it spawns when that parent exists, else when its report is posted.
	// Best effort: a failed write leaves it unlisted for the next try.
	async function describeRun(job: Job, r: DelegateRecord, at?: Pick<Binding, "parent" | "workspace">) {
		if (r.listed || r.refused || r.waitsOn) return;
		const plan = env.plan.current();
		const where = at ?? (r.parent && r.workspace ? { parent: r.parent, workspace: r.workspace } : plan.parent && plan.auto && !plan.local ? { parent: plan.parent, workspace: plan.workspace } : undefined);
		if (!where) return;
		try { await env.plan.describeParent(job, where, { name: r.name, description: r.description }); r.listed = true; save(job, r); }
		catch (error) { env.debug(error); }
	}

	// Labels the delegate's own AgentsView session with the issue it holds, at its first tool use: a delegate that never ran a tool
	// (a rolled-back assignment, an untracked one) is never labelled. Called whenever the id, the first tool use or the assignment
	// arrives, whichever is last; the core's label queue ignores a repeat.
	function labelSession(r: DelegateRecord) {
		const ref = refOf(r);
		if (r.ranTool && r.archiveId && ref && r.binding && r.state === "assigned") env.label(r.archiveId, ref);
	}

	// Writes the id the delegate's own session has in AgentsView on the issue it holds, once it is known and not already there. It
	// never fails the assignment or the settle that asks: a write that failed stays unwritten for the next settle or event.
	async function writeArchive(job: Job, r: DelegateRecord) {
		const ref = refOf(r), id = r.archiveId;
		if (!id || !ref || !r.binding || r.state !== "assigned" || (r.archived?.ref === ref && r.archived.id === id)) return;
		try {
			await env.kata.run(job, ["meta", "set", ref, keyArchive, id], r.binding.workspace);
			r.archived = { ref, id };
			save(job, r);
		} catch (error) { env.debug(error); }
	}

	// The issue a settle may write the delegate's attention to: the actor's own, or one the claim-expiry sweep took back (unowned, with
	// its mark), which is claimed again. An issue a person unassigned, one Kata 0.23's sweep freed without a mark, or one another actor
	// holds is left alone: its attention is not the delegate's to write, and the settle goes on to clear the delegate keys. The claim
	// is made only while the issue is still unowned when `owned` reads it; the sweep mark itself is checked on the earlier read, so a
	// stale snapshot may claim an issue that has since lost its mark, and a claim that finds an owner refuses until the next settle.
	async function claimForSettle(job: Job, ref: string, cwd: string, issue: KataIssue, teammate: string): Promise<KataIssue | undefined> {
		if (issue.metadata?.[META.teammate] !== teammate) return undefined;
		const isSwept = swept(issue);
		if (issue.owner !== await env.guard.actor(job, cwd, ref) && !isSwept) return undefined;
		return env.guard.owned(job, ref, cwd, { mayClaim: isSwept, who: { teammate, delegate: true } });
	}

	// A delegate that exited having run no tool did nothing: put the issue back as it was (a hand back keeps the lead's claim untimed).
	// `issue` is the current state: each step runs only while it is still undone, so a rollback that failed partway finishes on the next settle.
	// The delegate's keys are the second to last step: the issue stops showing a delegate that is gone before the lead's claim gets its deadline back.
	async function rollback(job: Job, r: DelegateRecord, issue: KataIssue, restore: Restore) {
		const ref = refOf(r)!, cwd = r.binding!.workspace;
		const set = (key: string) => restore.meta[key] === undefined ? ["meta", "unset", ref, key] : ["meta", "set", ref, key, "--", String(restore.meta[key])];
		const mine = await claimForSettle(job, ref, cwd, issue, r.teammate);
		let current = mine ?? issue;
		if (mine && !standingQuestion(mine.metadata ?? {})) {
			// A value Kata refuses to write (one an older Kata stored) restores as unset, so the rollback goes on.
			const saved = restore.meta[META.attention];
			current = await env.guard.work(job, ref, META.attention, typeof saved === "string" && ATTENTION_VALUES.includes(saved) ? saved : undefined, cwd, mine);
			current = await env.guard.work(job, ref, META.attentionMsg, restore.meta[META.attentionMsg] as string | undefined, cwd, current);
		}
		if (mine && restore.meta[META.handedBack] !== undefined) await env.kata.run(job, set(META.handedBack), cwd);
		if (mine && restore.review) await env.kata.run(job, reviewLabelArgs(ref), cwd);
		// The status and the teammate go back while the teammate is still the delegate's, claim or not: left behind, they would refuse the lead.
		current = (await env.kata.show(job, ref, cwd)).issue;
		const { [META.teammate]: teammate, [META.status]: status } = restore.meta;
		await releaseTeammate(job, ref, cwd, current, { from: r.teammate, to: typeof teammate === "string" ? teammate : undefined, status: typeof status === "string" ? status : null });
		// Each sub-item on its own: one deleted or changed meanwhile never keeps the item held.
		for (const child of restore.children ?? []) {
			try {
				const moved: KataIssue = (await env.kata.show(job, child.ref, cwd)).issue;
				if (moved.status === "open") await releaseTeammate(job, child.ref, cwd, moved, { from: r.teammate, to: child.teammate });
			} catch (error) { env.debug(error); }
		}
		// Only the actor's own claim is dropped, and only while it is still the actor's.
		const actor = await env.guard.actor(job, cwd, ref);
		if (restore.claimed && current.owner === actor) await env.kata.run(job, ["unassign", ref, "--expect-owner", actor], cwd);
		// The issue stops showing the delegate as soon as these local writes land: the re-time below may wait on a slow hub.
		for (const key of RELEASED) await env.kata.run(job, set(key), cwd);
		r.archived = undefined;
		await retimeClaim(job, ref, cwd, actor, restore);
	}

	// The lead's claim lost its TTL when the delegate was assigned: give it the time left to the saved deadline. `claim --ttl` has no
	// owner guard and takes an unowned issue, so it runs only after a read taken right before it shows the actor still owns the issue
	// and the claim still untimed (a renewal the lead made since keeps its own deadline). Its output must show the owner and the
	// revision of that read + 1, as `dropExpiry` checks, or it throws; what remains is the single call between that read and the claim.
	// A restore point saved by an earlier version has no deadline and leaves the claim untimed. The read waits at most `retimeMs`
	// (longer on a slow daemon, see `kataWait`), the claim past Kata's own claim budget (see `claimWait`), a bound so a slow hub does not hold the lead's settle queue longer, though Kata may still be answering when it ends; a failure or a
	// cut-off throws, and the next settle re-reads first and tries again, finding the claim timed (and doing nothing) once a claim landed.
	// With claims keeping their expiry nothing took a deadline off, so none is put back, least of all on a claim made since.
	async function retimeClaim(job: Job, ref: string, cwd: string, actor: string, restore: Restore) {
		if (env.guard.keepsExpiry?.() || restore.claimed || !restore.expires) return;
		const timeout = kataWait(LIMITS.retimeMs, env.httpTimeout());
		const last = (await env.kata.show(job, ref, cwd, { timeout })).issue;
		if (last.status !== "open" || last.owner !== actor || last.assignment_expires_on) return;
		const left = Math.ceil((Date.parse(restore.expires) - env.clock()) / 1000);
		const ttl = Number.isFinite(left) ? Math.min(LIMITS.retimeMaxS, Math.max(LIMITS.retimeMinS, left)) : LIMITS.retimeMinS;
		const out: { issue: KataIssue } = JSON.parse(await env.kata.run(job, ["claim", ref, "--ttl", `${ttl}s`], cwd, { timeout: claimWait(env.httpTimeout()) }));
		if (!ownWriteLanded(out.issue, actor, last)) throw new Error(`Kata issue ${ref} changed while its claim was re-timed; the next settle retries.`);
	}

	async function setTeammate(job: Job, ref: string, cwd: string, to: string | undefined, revision: number) {
		await env.kata.run(job, [...(to === undefined ? ["meta", "unset", ref, META.teammate] : ["meta", "set", ref, META.teammate, to]), "--if-match", String(revision)], cwd);
	}

	// The lead takes back a closed item's teammate, whatever it is. `issue` is a fresh read. Returns the revision after the write.
	async function recoverTeammate(job: Job, ref: string, cwd: string, issue: KataIssue, to: string | undefined): Promise<number> {
		if (teammateOf(issue) === (to ?? "")) return issue.revision;
		await setTeammate(job, ref, cwd, to, issue.revision);
		return issue.revision + 1;
	}

	// A delegate gives its plan task's teammate back, from itself to `to` (the lead, or the one a rollback saved), but only while it
	// is still the delegate's. `issue` is a fresh read. With a `status` (`null` unsets it), that goes first and the teammate last,
	// after a fresh read checks the teammate is still the one being replaced, and is written under that read's revision: a failure
	// partway leaves the delegate's teammate in place, which is what a retry looks for. Returns the revision after the writes and what they wrote
	// (`status`, `teammate`: the value each now has; one it did not write is absent).
	async function releaseTeammate(job: Job, ref: string, cwd: string, issue: KataIssue, { from, to, status }: { from: string; to: string | undefined; status?: string | null }): Promise<{ revision: number; wrote: { status?: string; teammate?: string } }> {
		const current = teammateOf(issue);
		if (current === (to ?? "") || current !== from) return { revision: issue.revision, wrote: {} };
		let read = issue;
		const wrote: { status?: string; teammate?: string } = {};
		if (status !== undefined) {
			await env.kata.run(job, [...(status === null ? ["meta", "unset", ref, META.status] : ["meta", "set", ref, META.status, status]), "--if-match", String(issue.revision)], cwd);
			wrote.status = status ?? "";
			read = (await env.kata.show(job, ref, cwd)).issue;
			if (teammateOf(read) !== current) return { revision: read.revision, wrote };
		}
		await setTeammate(job, ref, cwd, to, read.revision);
		wrote.teammate = to ?? "";
		return { revision: read.revision + 1, wrote };
	}

	// Clears the slot `to` the plugin checked, but only while its sender is still `from`: Kata leaves a slot another sender replaced since (exit 0, changed=false), and that is done, not an error.
	// `--if-from` compares the sender's actor alone, so another delegate of the same lead, or the lead's own plain request, is still cleared. Kata refuses a blank `--if-from`, so a slot with no sender gets the plain clear.
	// `--if-from` needs no fallback for an older daemon, unlike `--no-replace` in `handBack`: the CLI reads the slot and guards the write itself.
	async function clearSlot(job: Job, ref: string, cwd: string, to: string, from: string) {
		await env.kata.run(job, ["notify", ref, "--to", to, "--clear", ...(from ? ["--if-from", from] : [])], cwd);
	}

	// `rebase`: the delegate's own held close stands on this item, and what the hand back wrote is what it now stands on.
	// `notice`: what the lead's inbox gets, unless the hand back is quiet.
	async function handBack(job: Job, r: DelegateRecord, ref: string, cwd: string, quiet: boolean, rebase: boolean, status = "pending", notice = handBackNotice) {
		const lead = r.leadTeammate;
		const shown: KataShow = await env.kata.show(job, ref, cwd), issue = shown.issue;
		// The lead closed it meanwhile: nothing to hand back, and what the delegate marks is returned.
		if (issue.status === "closed") { env.plan.patchItem(ref, issue); if (holding(r, issue)) await returnExited(job, r, ref, cwd, issue); return; }
		const { wrote } = await releaseTeammate(job, ref, cwd, issue, { from: r.teammate, to: lead || undefined, status });
		// The sub-items this agent leaves open: whoever takes the item up next takes them over (see `decide`).
		const teammates = String(issue.metadata?.[keys.teammates] ?? "").split(",").filter(Boolean);
		if (!teammates.includes(r.teammate) && (shown.children ?? []).some(c => c.status !== "closed" && teammateOf(c) === r.teammate))
			await env.kata.run(job, ["meta", "set", ref, keys.teammates, "--", [...teammates, r.teammate].join(",")], cwd);
		if (wrote.status === "pending") env.plan.patchItem(ref);
		else if (wrote.status) env.plan.patchItem(ref, (await env.kata.show(job, ref, cwd)).issue);
		if (rebase) { env.held.rebase(ref, wrote); env.persist(job); }
		if (!quiet) {
			// Before the label, so a cut between the two leaves no labelled item that reads as anyone else's flag.
			await env.kata.run(job, ["meta", "set", ref, META.handedBack, "--", nameOf(r)], cwd);
			await env.kata.run(job, reviewLabelArgs(ref), cwd);
			// The derived address is the live session's, which a left session's delegate is not to write to.
			const to = env.inbox.kept(r.leadInbox) ?? (env.store.left?.().includes(r) ? undefined : env.inbox.derived()) ?? `${await env.guard.actor(job, cwd, ref)}${lead ? `/${lead}` : ""}`;
			const notify = ["notify", ref, "--to", to, "--message", notice(nameOf(r), r.exited!, ref)];
			// Kata keeps one request per issue and recipient and a plain notify replaces it. With `--no-replace`, a request already on the lead's slot that is not a hand-back notice stays,
			// and the review label (and the attention flag, where the plugin writes it) carry the hand back. The plugin's own earlier hand-back notice is no one else's request, so the new one replaces it.
			// The decision is the conflict's own answer, not an earlier read. An older daemon refuses the flag (`daemon_api_too_old`): the plain notify then replaces the held request.
			try { await env.kata.run(job, [...notify, "--no-replace"], cwd); }
			catch (error) {
				if (isKataCode(error, "daemon_api_too_old")) await env.kata.run(job, notify, cwd);
				else if (isKataCode(error, "notification_held")) { if (isHandBackNotice((error as KataError).info.data?.message)) await env.kata.run(job, notify, cwd); }
				else throw error;
			}
		}
		if (holding(r, issue)) await env.kata.run(job, ["meta", "unset", ref, keySubagent], cwd);
	}

	// The `kata notify` slots a hand back filled, with the sender each holds.
	function handBackNotices(meta: Record<string, unknown>): { to: string; from: string }[] {
		return Object.entries(meta).flatMap(([key, value]): { to: string; from: string }[] => {
			const to = slotAddress(key), held = slotOf(value);
			return to && isHandBackNotice(held?.message) ? [{ to, from: held!.from }] : [];
		});
	}

	// A later run that works takes off what was there when it began: the review label, the flag this agent or its hand back left, with its
	// message, and the lead's notify slot of a hand back. A person's flag stays, and so does one the run has set itself since `left` was read.
	async function clearHandBack(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue, left: DelegateRecord["leftFlag"]) {
		const meta = issue.metadata ?? {}, before = r.restore?.meta;
		const flag = meta[META.attention], message = meta[META.attentionMsg];
		const earlier = !before || (before[META.attention] === flag && before[META.attentionMsg] === message);
		// A message the run removed is noted as "", which Kata then shows as none.
		const own = isPluginAttention(message, runName(r)) || (!!r.leftFlag && r.leftFlag.attention === flag && (r.leftFlag.message ?? "") === (message ?? ""));
		const flagged = earlier && own && (flag === "needs-human" || flag === "stuck");
		const marked = earlier && isPluginAttention(message, runName(r)), notices = handBackNotices(meta);
		if (!flagged && !marked && !notices.length && !hasLabel(issue, NEEDS_REVIEW)) return;
		// A label write bumps the revision, so the flag writes below are guarded by the revision the label write shows.
		let current = issue;
		if (hasLabel(issue, NEEDS_REVIEW)) current = { ...issue, revision: revisionOf(await env.kata.run(job, reviewLabelArgs(ref, false), cwd), issue.revision) };
		current = await env.guard.work(job, ref, META.handedBack, undefined, cwd, current);
		// The run may ask again with the text already there, which Kata records nowhere: only a new `leftFlag` tells.
		let lowered = false, unsaid = false;
		try {
			if (flagged && r.leftFlag === left) { lowered = true; current = await env.guard.work(job, ref, META.attention, "ok", cwd, current); }
			if ((flagged || marked) && r.leftFlag === left) { unsaid = true; current = await env.guard.work(job, ref, META.attentionMsg, undefined, cwd, current); }
		} catch (error) {
			// Its own new write can refuse one of these: what was taken off still goes back.
			if (r.leftFlag === left) throw error;
			env.debug(error);
		}
		if (r.leftFlag === left) r.leftFlag = undefined;
		else if (lowered || unsaid) {
			// It asked while a write above was on its way.
			r.owedFlag = { ...(lowered ? { attention: String(flag) } : {}), ...(unsaid ? { message: true as const } : {}) };
			save(job, r);
			await giveBack(job, r).catch(env.debug);
		}
		for (const { to, from } of notices) await clearSlot(job, ref, cwd, to, from);
	}

	// The question a write-back still owes: what the run has asked again, unless it has removed it since.
	const owedQuestion = ({ owedFlag, leftFlag }: DelegateRecord) => owedFlag && leftFlag && leftFlag.attention !== "ok" && leftFlag.attention !== "" ? leftFlag : undefined;
	// What the run asked for may be a value Kata refuses to write: `fallback` goes back then.
	const writable = (asked: string | undefined, fallback: string | undefined) => asked && ATTENTION_VALUES.includes(asked) ? asked : fallback;

	// What a clear took off a question the run had asked again goes back, on a fresh read: never over a value written since, nor one the run
	// has cleared itself. Owed until it lands, so a later settle finishes it.
	async function giveBack(job: Job, r: DelegateRecord) {
		const owed = r.owedFlag, ref = r.ref, cwd = r.binding?.workspace;
		if (!owed || !ref || !cwd) return;
		for (let tries = 3; ; tries--) {
			try {
				let { issue } = await env.kata.show(job, ref, cwd);
				const meta = issue.metadata ?? {}, asked = owedQuestion(r);
				if (issue.status === "open" && holding(r, issue) && asked) {
					const value = writable(asked.attention, owed.attention);
					if (owed.attention && meta[META.attention] === "ok") {
						issue = await env.guard.work(job, ref, META.attention, value, cwd, issue);
						// What was written back is the run's own flag, which a later follow-up takes off. A newer ask stays as it is.
						if (r.leftFlag === asked) r.leftFlag = { ...asked, attention: value };
					}
					if (owed.message && asked.message && meta[META.attentionMsg] === undefined) await env.guard.work(job, ref, META.attentionMsg, asked.message, cwd, issue);
				}
				break;
			} catch (error) {
				if (isKataCode(error, "issue_not_found")) break;
				const moved = isKataCode(error, "revision_conflict");
				if (moved && tries > 1) continue;
				// Owed until another try could not land either.
				if (!lastingRefusal(error)) throw error;
				env.debug(error);
				break;
			}
		}
		r.owedFlag = undefined; save(job, r);
	}

	// A follow-up takes the marks off once it has done new work (run a tool): one that runs nothing leaves them as they are.
	async function unmark(job: Job, r: DelegateRecord, run = r.toolRun ?? r.runNo ?? 0) {
		r.unmarkDue = undefined;
		if (!r.followUp || !r.ranTool || r.state !== "assigned" || !r.binding || !r.ref) return;
		try {
			// Only a flag left before the run that used the tool is taken off: one set since that run began stays.
			const left = (r.leftFlag?.runNo ?? -1) >= run ? undefined : r.leftFlag;
			const { issue } = await env.kata.show(job, r.ref, r.binding.workspace);
			if (issue.status === "open" && holding(r, issue)) await clearHandBack(job, r, r.ref, r.binding.workspace, issue, left);
		} catch (error) { env.debug(error); }
	}

	// An item that waits: blocked, or done but for the merge of its PR. A follow-up writes nothing on it. A block the plugin left on a run that failed or stopped is no wait: that agent takes its item up again.
	function waits({ metadata }: KataIssue, r: DelegateRecord): boolean {
		const status = metadata?.[META.status];
		if (status === "blocked") return !isPluginAttention(metadata?.[META.attentionMsg], runName(r));
		// A condition someone added after the wait's message keeps it a wait; a task reopened after its merge, whatever its flag then says, is open work.
		return status === "completed" && !!metadata && (mergeWaiting(metadata) || (metadata[META.attention] === "needs-human" && opensAsPrWait(metadata)));
	}

	// A flag someone asked for a person with: not one the plugin wrote, the wait for a PR or the claim-expiry sweep's mark.
	function ownFlag({ metadata }: KataIssue, r: DelegateRecord): boolean {
		const flag = metadata?.[META.attention], message = metadata?.[META.attentionMsg];
		return (flag === "needs-human" || flag === "stuck") && !isPluginAttention(message, runName(r)) && message !== CLAIM_EXPIRED && !ownPrWait(metadata ?? {});
	}

	// What an issue's close makes untrue of what the plugin wrote while it was open, cleared in one pass, in an order a retry can finish
	// from any point: the plugin's flag and message (one a person or Kata set stays) before the item's final status, which
	// is what shows an older version's block (`blocked` with `stuck`); then the final status (from the close reason alone); the delegate's
	// `running` that becomes `ended` (the delegate's outcome, `outcome`, replaces it; the outcome itself stays as the record of the run);
	// the `kata notify` a hand-back sent; and with `release` the delegate's subagent keys last, so a partial failure leaves the issue marked
	// and a retry finishes it. Every write but the notify clears is skipped when in place and guarded by the revision its predecessor's
	// output shows. Nothing to clear: no Kata call.
	async function clearMarks(job: Job, ref: string, cwd: string, issue: KataIssue, { revision = issue.revision, outcome, release = false }: { revision?: number; outcome?: DelegateOutcome; release?: boolean } = {}): Promise<number> {
		if (issue.status !== "closed") return revision;
		issue = await env.guard.endReview(job, ref, { ...issue, revision }, cwd);
		revision = issue.revision;
		const meta = issue.metadata ?? {};
		const writes: string[][] = [], set = (key: string, value: string) => { if (meta[key] !== value) writes.push(["meta", "set", ref, key, value]); };
		const unset = (key: string) => { if (meta[key] !== undefined) writes.push(["meta", "unset", ref, key]); };
		const flagged = meta[META.attention] === "needs-human" || meta[META.attention] === "stuck";
		// A PR wait is among these: left on after the agent's own `kata close`, a reopened issue would still read as waiting on the merge.
		// Kata's own flags stay on a closed issue.
		const said = meta[META.attentionMsg];
		if (oursToChange(meta) && said !== CLAIM_EXPIRED && said !== SESSION_ENDED && (flagged || said !== undefined)) {
			// A blocked task's `stuck` text the plugin did not write is kept before it goes.
			if (typeof said === "string" && !wroteMarks(meta)) {
				await env.kata.run(job, ["comment", ref, "--idempotency-key", `${ns}-note:${digest(ref, said)}`, "--body", replacedNoteBody(said)], cwd);
				const fresh = (await env.kata.show(job, ref, cwd)).issue;
				// Edited while the comment was made: that text is kept in turn.
				if (fresh.metadata?.[META.attentionMsg] !== said) return clearMarks(job, ref, cwd, fresh, { outcome, release });
				revision = fresh.revision;
			}
			if (flagged) set(META.attention, "ok");
			unset(META.attentionMsg);
		}
		unset(META.wait);
		if (typeof meta[META.phase] === "string" || meta[META.status] !== undefined || heldBy(meta)) set(META.status, closedTaskStatus(issue.closed_reason));
		if (statusKey) {
			if (outcome) set(statusKey, outcome);
			else if (meta[statusKey] === "running") set(statusKey, "ended");
		}
		const notices = handBackNotices(meta);
		const held = release ? [keySubagent, ...(env.host.alsoHeldBy ?? [])].filter(key => meta[key]) : [];
		let at = revision;
		const guarded = async (args: string[]) => { at = revisionOf(await env.kata.run(job, [...args, "--if-match", String(at)], cwd), at + 1); };
		for (const args of writes) await guarded(args);
		for (const { to, from } of notices) await clearSlot(job, ref, cwd, to, from);
		if (notices.length) at = (await env.kata.show(job, ref, cwd)).issue.revision;
		for (const key of held) await guarded(["meta", "unset", ref, key]);
		return at;
	}

	async function returnClosed(job: Job, ref: string, cwd: string, issue: KataIssue, lead: string): Promise<number> {
		return clearMarks(job, ref, cwd, issue, { revision: await recoverTeammate(job, ref, cwd, issue, lead || undefined), release: true });
	}

	async function tidyClosed(job: Job, ref: string, cwd: string, issue: KataIssue, by: TidyBy): Promise<number> {
		if (issue.status !== "closed") return issue.revision;
		if (by.by === "delegate") return clearMarks(job, ref, cwd, issue);
		if (holdsRef(ref)) return issue.revision;
		if (heldBy(issue.metadata)) {
			const session = issue.metadata?.[keySession];
			return typeof session === "string" && !by.sessions.includes(session) ? issue.revision : returnClosed(job, ref, cwd, issue, by.teammate);
		}
		return clearMarks(job, ref, cwd, issue);
	}

	// An exiting delegate returns the closed issue it holds; it moves the teammate only while it is still its own, as hand back does.
	async function returnExited(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue) {
		await clearMarks(job, ref, cwd, issue, { revision: (await releaseTeammate(job, ref, cwd, issue, { from: r.teammate, to: r.leadTeammate || undefined })).revision, outcome: r.exited, release: true });
	}

	// A comment as a reply to `target` when there is one. Kata refusing the reply (the comment is gone, a reply of this kind is already
	// there, the issue is closed) leaves the key unused, so the same comment goes again plain; an outage is not a refusal and is thrown
	// for the settle's retry. `replied` is the target a reply landed on.
	const REPLY_REFUSED = ["comment_not_found", "duplicate_reply", "issue_closed"];
	async function commentOrReply(job: Job, ref: string, cwd: string, args: string[], target: string | undefined, input?: string, evenClosed = false, report = false): Promise<{ out: string; replied?: string; closed?: true }> {
		if (target) {
			try { return { out: await env.kata.run(job, ["comment", ref, ...args, "--reply", target], cwd, { input, unguarded: report }), replied: target }; }
			catch (error) {
				// An issue closed since it was read takes nothing more: no plain comment stands in for the reply.
				if (!evenClosed && isKataCode(error, "issue_closed")) return { out: "{}", closed: true };
				if (!REPLY_REFUSED.some(code => isKataCode(error, code))) throw error;
			}
		}
		return { out: await env.kata.run(job, ["comment", ref, ...args], cwd, { input, unguarded: report }) };
	}
	const replyTarget = (r: DelegateRecord, ref: string) => r.finding && sameRef(r.finding.ref, ref) ? r.finding.handle : undefined;

	// Posts the delegate's report on `ref` under its teammate; `note` says why it stands in for the delegate's own comment. Kata
	// fingerprints the whole comment, reply target included, so the key covers the note and the target (a follow-up may repeat an
	// earlier report word for word, and then replies to a newer finding). A retry of a report that landed keeps the key and the
	// target the landed one used, not the comment it made. What the first try was sent with stays with the text (see `Sent`), on the
	// record or on `entry`, an earlier turn's answer, and is saved before the call: a later try sends the same comment again.
	async function commentReport(job: Job, r: DelegateRecord, ref: string, cwd: string, note?: string, replying = false, repeats = false, text = r.report!, entry?: Entry): Promise<Posted> {
		const holder = entry ?? (text === r.report ? r : undefined);
		let sent = holder?.sent && sameRef(holder.sent.ref, ref) && holder.sent.of === digest(text) ? holder.sent : undefined;
		if (!sent) {
			const keyPrefix = `${ns}-report:${r.leadSessionId}:${r.id}:${digest(ref, note ?? "", text)}:`;
			// `repeats`: not a reply, but keyed by the finding before it like one, so the same words said again after another answer are a comment of their own.
			const keyed = replying || repeats;
			// A failure's reason with no `sent` is a new run's, not a retry: two runs that fail in the same words are two comments.
			const landed = keyed && !(holder === r && saysFailure(r)) && r.finding?.key?.startsWith(keyPrefix);
			const after = !keyed ? undefined : landed ? r.finding!.after : replyTarget(r, ref);
			sent = { ref, workspace: cwd, note, after, reply: replying || undefined, key: landed ? r.finding!.key! : `${keyPrefix}${after ?? ""}`, of: digest(text) };
			if (holder) { holder.sent = sent; save(job, r); }
		}
		const { key, after, reply } = sent;
		// Read before the post, during which a later run's report can take this one's place.
		const end = entry ? entry.end : holder && r.reportEnd;
		const body = `${REPORT_HEADING} ${nameOf(r)}${sent.note ? ` (${sent.note})` : ""}:\n\n${text}`;
		const long = body.length > ARGV_REPORT_MAX;
		let posted: { out: string; replied?: string; closed?: true } | undefined;
		try {
			posted = await commentOrReply(job, ref, cwd, ["--teammate", r.teammate, "--idempotency-key", key, ...(long ? ["--body-stdin"] : ["--body", body])], reply ? after : undefined,
				long ? body : undefined, !!entry, true);
		// Kata already holds a comment under this key with another body: a first post cut short by a host that exited mid-write. It
		// stays what was posted; refusing every retry would leave the record owed for good.
		} catch (error) { if (!isKataCode(error, "idempotency_mismatch")) throw error; }
		// A closed issue that refused the reply took nothing: an entry the report became meanwhile stays, to go plain.
		if (!posted?.closed) {
			// The report gave way while this post was out: its entry has nothing left to do.
			let changed = dropEntries(r, e => e.sent?.key === key);
			if (r.parent && end && !r.landed?.includes(end)) { (r.landed ??= []).push(end); changed = true; }
			if (changed) save(job, r);
		}
		if (!posted) return { uid: undefined, key, after: undefined };
		const answered = reply ? posted.replied : after;
		try { return { uid: JSON.parse(posted.out).comment?.uid, key, after: answered }; } catch { return { uid: undefined, key, after: answered }; }
	}

	// Keeps the comment that now holds the delegate's finding. A handle needs a read of the issue; one that fails, is cut short or lacks the comment
	// leaves no finding (and no line), and the settle goes on.
	// `shown`: the issue as Kata last showed it; only a closed one is told as finished.
	function noteFinding(job: Job, r: DelegateRecord, ref: string, outcome: DelegateOutcome, shown: KataShow, comment: { uid?: string; handle?: string } | undefined, posted?: Posted) {
		if (!comment?.uid || !comment.handle) return;
		if (r.finding?.uid !== comment.uid) r.finding = { uid: comment.uid, handle: findingHandle(ref, comment.handle), ref, outcome, ...(posted ? { key: posted.key, after: posted.after } : {}) };
		r.finding.closed = shown.issue.status === "closed" || undefined;
		save(job, r);
	}
	async function readFinding(job: Job, r: DelegateRecord, ref: string, cwd: string, outcome: DelegateOutcome, posted: Posted | undefined) {
		if (!posted?.uid) return;
		try {
			const shown = await env.kata.show(job, ref, cwd);
			if (!shown.comments_truncated) noteFinding(job, r, ref, outcome, shown, (shown.comments ?? []).find(c => c.uid === posted.uid), posted);
		} catch (error) { env.debug(error); }
	}

	const failedReport = (reason: string) => `Failed: ${reason}`;
	// Whether the record's report is the plugin's wording of why the run failed.
	const saysFailure = (r: DelegateRecord) => !!r.failure && r.report === failedReport(r.failure.reason);

	// The delegate's newest word on its issue: a comment of its own, or the finding already kept. An earlier turn's answer the plugin
	// posted later is not newer news.
	const lastWord = (r: DelegateRecord, mine: NonNullable<KataShow["comments"]>) => mine.filter(c => ownComment(c, r.teammate) || c.uid === r.finding?.uid).at(-1);

	// `post` off: the record's report is a later turn's, so this one only settles whether a comment of its own stands as its record.
	async function postReport(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, outcome: DelegateOutcome, post = true) {
		const comments = shown.comments ?? [];
		const mine = comments.filter(c => c.teammate === r.teammate && !!r.teammate);
		// A teammate's turn ends many times: only one that left no comment of its own since its last report is reported. With no
		// report known to measure from, an older comment of its own says nothing about this turn.
		const later = kept(r) && r.followUp;
		const reported = later && r.finding ? comments.findIndex(c => c.uid === r.finding!.uid) : -1;
		const commented = later && reported >= 0 && comments.slice(reported + 1).some(c => ownComment(c, r.teammate));
		const own = mine.some(c => ownComment(c, r.teammate));
		// A failed run's reason is posted also beside its own comment, which was written before it failed.
		if (post && r.report && (saysFailure(r) || !commented && (r.followUp || !own))) return readFinding(job, r, ref, cwd, outcome, await commentReport(job, r, ref, cwd, r.followUp ? "after a follow-up" : own ? "it failed" : "it left no comment of its own", r.followUp));
		// Its own comment stands as its record: the newest of its comments, read from what is in hand.
		if ((!r.followUp || commented) && !shown.comments_truncated) noteFinding(job, r, ref, outcome, shown, lastWord(r, mine));
	}

	async function reportOn(job: Job, r: DelegateRecord, ref: string, cwd: string, note: string | undefined, finding?: DelegateOutcome, replying = false, repeats = false) {
		// It gave way during the settle's earlier waits (see `giveWay`): it is posted as an earlier turn's.
		if (!r.report) return;
		let posted: Posted | undefined;
		try { posted = await commentReport(job, r, ref, cwd, note, replying, repeats); }
		catch (error) { if (!isKataCode(error, "issue_not_found")) throw error; }
		if (finding) await readFinding(job, r, ref, cwd, finding, posted);
	}

	// Where an untracked run's report goes: the parent it went on before, the blocked item its task named, the spawn's parent, else the lead's plan parent (none while that is not settled).
	async function reportPlace(job: Job, r: DelegateRecord): Promise<Pick<Binding, "parent" | "workspace"> | undefined> {
		return r.reportedOn ? { parent: r.reportedOn.ref, workspace: r.reportedOn.workspace } : r.blockedOn ? { parent: r.blockedOn.ref, workspace: r.blockedOn.workspace } : r.parent && r.workspace ? { parent: r.parent, workspace: r.workspace }
			// A delegate of a session that was left has no parent in the live one: its report waits for that session.
			: env.store.left?.().includes(r) ? undefined : await env.plan.recordParent(job);
	}

	// An untracked delegate's run is recorded as its report, a comment on the plan parent (or on the issue of the blocked item its task named) under its teammate: a run the plugin cannot
	// vouch for makes no issue and no close. The record keeps where it went from the first post on, so a later run's report goes on the
	// same parent, also after a restart. A retry after a failed post sends the same comment, which Kata takes once.
	async function recordRun(job: Job, r: DelegateRecord, exited: DelegateOutcome) {
		if (r.waitsOn) return reportOn(job, r, r.waitsOn.ref, r.waitsOn.workspace, "after a follow-up", exited, false, true); // no reply: the item may have closed meanwhile, which refuses one
		if (r.reportedOn && r.followUp) return reportOn(job, r, r.reportedOn.ref, r.reportedOn.workspace, "after a follow-up", exited, true);
		const where = await reportPlace(job, r);
		if (!where) throw new Error(`Subagent ${nameOf(r)}'s report waits for the lead's plan parent.`);
		r.reportedOn = { ref: where.parent, workspace: where.workspace };
		save(job, r);
		await describeRun(job, r, where);
		// Given way during these waits: it is posted as an earlier turn's.
		if (!r.report) return;
		await readFinding(job, r, where.parent, where.workspace, exited, await commentReport(job, r, where.parent, where.workspace));
	}

	// A delegate that exited with no issue (untracked, or never decided) and a report leaves its run on record: a comment on the plan parent, or for
	// a refused pi child its report on each item its refusal names. One with no report leaves nothing.
	async function settleUntracked(job: Job, r: DelegateRecord, exited: DelegateOutcome) {
		// An agent that ended before its spawn's check finished was never decided: nothing else takes what that check reserved.
		const own = spawnOf.get(r);
		if (own) take(own.call, own.index);
		const targets = r.refused?.targets ?? [];
		if (r.report && !r.refused) await recordRun(job, r, exited);
		else if (r.report) for (const ref of targets) await reportOn(job, r, ref, r.workspace ?? env.cwd(), r.refused!.taken ? "its item was already taken" : `its task named ${targets.join(" and ")}, so it worked none of them as its own`);
		r.state = "recorded"; save(job, r);
	}

	// A report that arrived while the post was out is not the one that was posted.
	async function postOnce(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, exited: DelegateOutcome) {
		const text = r.report;
		await postReport(job, r, ref, cwd, shown, exited);
		if (r.report === text) r.posted = true;
	}

	// Records whose idle settle went on to the exit of a later run.
	const endedSince = new WeakSet<DelegateRecord>();
	// One exited delegate settles; every step can run again after a failure.
	// True when an exit that arrived during the idle settle is now the record's exit and settles next.
	async function settleOne(job: Job, r: DelegateRecord): Promise<boolean | void> {
		// An agent that ended before its item was made gets it first, for its report and close. One a restart lost before it did anything gets none.
		if (r.itemDue) {
			if (!(r.lostExit && !r.ranTool && !r.report && !r.earlier)) {
				await assign(job, r);
				// No item yet (Kata failed): the record stays owed and the next drain tries again, neither final nor an orphan to drop.
				if (r.itemDue && !r.binding) throw new Error(`Subagent ${nameOf(r)}'s item is still to be made.`);
			}
			r.itemDue = undefined;
		}
		await env.workflow?.replay(job, r);
		const ref = refOf(r);
		// A failed run with no answer of its own reports its reason when it did work; one that ran no tool leaves no comment (the lead is told instead).
		if (r.failure && r.ranTool && !r.report) r.report = failedReport(r.failure.reason);
		// The report this exit is about: a turn that reports while the settle waits on Kata has an exit of its own to come.
		const own = r.report;
		// What exit this settle is for: a real end that arrives while it waits on Kata takes the place of a judged one on the record (see `note`).
		const exited = r.exited ?? "ended";
		// A run never bound to the item it reserved (its assignment failed, or a switch overtook it): its report is kept as an untracked run's.
		if (r.state === "untracked" || !ref || (!r.binding && !!(r.report || r.earlier))) { await postEntries(job, r); return settleUntracked(job, r, exited); }
		const settled = () => { r.state = "settled"; save(job, r); };
		if (!r.binding) return settled();
		const cwd = r.binding.workspace;
		// Whatever the issue shows next, a delegate that worked it leaves its archive id there.
		if (r.ranTool) await writeArchive(job, r);
		let shown: KataShow;
		try { shown = await env.kata.show(job, ref, cwd); }
		catch (error) {
			if (isKataCode(error, "issue_not_found")) return settled();
			throw error;
		}
		const issue = shown.issue;
		const mine = (shown.comments ?? []).filter(c => c.teammate === r.teammate && !!r.teammate);
		// Closed while this later run held it, with no comment of the delegate's own in it: what was posted before (a question, say) is
		// not the answer it closed on, so this run's report is added.
		// Its own comment since the last finding is its word on the close; an older one (a question it posted itself) is not.
		const found = r.finding ? mine.findIndex(c => c.uid === r.finding!.uid) : -1;
		const unanswered = issue.status === "closed" && !kept(r) && r.followUp && r.state === "assigned" && !!r.report && !r.reportSynthetic && !r.lostExit && holding(r, issue) && !shown.comments_truncated && !mine.slice(found + 1).some(c => ownComment(c, r.teammate));
		// Earlier turns' answers go first, each by itself, whatever becomes of this run's report.
		await postEntries(job, r);
		// The lead's timed claim lapsed: the report goes on the issue as a comment, and nothing else does, a rollback included. A teammate
		// whose turn ended stays on: the idle branch below posts its report and writes nothing else.
		// A record of a session left is judged by the mark it kept.
		// So is one another actor closed with that claim's mark on it, also after a plan read took the lead's own mark.
		const closed = issue.status === "closed";
		let left = false;
		if (env.guard.keepsExpiry?.() && (r.timed || (closed && issue.metadata?.[META.timedBy] !== undefined))) {
			const actor = await env.guard.actor(job, cwd, ref);
			left = closed ? issue.owner !== actor : claimLost(issue, actor, env.clock());
		}
		if (!(idles(r) && r.state === "assigned" && exited === "completed" && issue.status === "open" && holding(r, issue)) && (left || await env.guard.gone?.(job, ref, cwd, issue))) {
			if (r.ranTool || r.followUp || answer(r)) await postOnce(job, r, ref, cwd, shown, exited);
			return settled();
		}
		// Closed: the delegate holding the issue returns it to the lead. A failed or cut-off assignment leaves its report as a comment.
		if (issue.status === "closed") {
			r.left = undefined;
			env.plan.patchItem(ref, issue);
			env.workflow?.closed(r);
			// A failure after the close is posted as well: no comment of the delegate's can hold it.
			const tell = unanswered || (saysFailure(r) && answer(r) && r.state === "assigned" && (kept(r) || !!r.followUp));
			if (tell) await reportOn(job, r, ref, cwd, "after a follow-up", exited, false, true); // the same words after another answer are a comment of their own
			if (holding(r, issue)) await returnExited(job, r, ref, cwd, issue);
			// A delegate posts nothing more on a closed issue once it went on after an earlier run (a follow-up), or went idle, its first turn that closes it
			// included: its own comment stands as its finding.
			if (r.state !== "assigned") { if (answer(r)) await reportOn(job, r, ref, cwd, "its assignment failed", exited); }
			else if (kept(r) || r.followUp) { if (!tell && !shown.comments_truncated) noteFinding(job, r, ref, exited, shown, lastWord(r, mine)); }
			else await postReport(job, r, ref, cwd, shown, exited);
			return settled();
		}
		// A delegate whose assignment was written ends by dropping its subagent id (a hand back writes it last; a rollback, before the lead's
		// claim is re-timed), so an id that is no longer its own means the cleanup already ran, maybe in another session.
		if (r.state === "assigned" && !holding(r, issue)) {
			// A report the cleanup did not post (a later run's, or one the issue was taken from under) still goes on the issue.
			if (answer(r)) await postReport(job, r, ref, cwd, shown, exited);
			// An idle delegate's rollback that cleared its keys and then failed to re-time the claim finishes that step here.
			// Only while no delegate holds the issue now: a later one works under the claim as it is.
			if (!r.ranTool && r.restore && !heldBy(issue.metadata)) await retimeClaim(job, ref, cwd, await env.guard.actor(job, cwd, ref), r.restore);
			return settled();
		}
		// A failed or cut-off assignment the issue's holder refused (another delegate holds it) has nothing to hand back.
		if ((r.state === "failed" || r.state === "started") && heldBy(issue.metadata) && !holding(r, issue)) {
			if (answer(r)) await reportOn(job, r, ref, cwd, "its assignment failed", exited);
			return settled();
		}
		// A teammate's turn end leaves it idle, waiting for a message (a subagent's, waiting on its own background work): its report is posted and it keeps the issue; nothing is raised.
		// Its stop or the session's end exits it as aborted or ended, and settles the usual way. A report that changed while this one
		// was posting belongs to a turn that already ended: its exit stays set for the settle queued behind this one.
		if (idles(r) && r.state === "assigned" && exited === "completed") {
			const posted = r.report, newer = !!r.keep && posted !== own;
			await postReport(job, r, ref, cwd, shown, exited, !newer);
			r.followUp = true;
			r.idled = true;
			const next = r.queuedExit, unchanged = !newer && r.report === posted;
			r.queuedExit = undefined;
			if (unchanged) clearReport(r);
			if (next) {
				endedSince.add(r);
				// The exit that arrived meanwhile settles next; the report it brings, if any, is that turn's.
				r.exited = next.outcome;
				r.waiting = next.waiting || undefined;
				r.failure = next.reason ? { reason: next.reason } : undefined;
			} else if (unchanged) clearExit(r);
			save(job, r);
			return !!next;
		}
		if (await env.workflow?.settle(job, r, ref, cwd, shown, exited)) return;
		// A job whose agent never ran did nothing, whatever was counted when it was sent.
		if (jobOf(r)?.end?.work?.state === "unstarted") r.ranTool = undefined;
		const idle = (r.state === "assigned" || r.state === "started") && !r.ranTool;
		// A failed or cut-off assignment without a restore point never got to its first write: the issue was not this delegate's
		// (another teammate owns it, say), so nothing is handed back.
		const untouched = r.state !== "assigned" && !r.restore;
		if (idle || untouched) {
			// An assignment that never got to a tool did nothing: roll back what it wrote. Nothing of this delegate's is left once
			// the issue carries neither its teammate nor its subagent id (someone else claimed it since). A cut right after the
			// claim looks the same, so that claim stays, held by the lead's actor and teammate.
			const ours = r.state === "assigned" || issue.metadata?.[META.teammate] === r.teammate || holding(r, issue);
			if (await env.workflow?.drop(job, r, ref, cwd, issue)) return settled();
			// An answer is the only copy of its report, so it is posted before the rollback drops the claim: a follow-up's, one of a failed assignment, and an assigned
			// delegate's first one that a host's tool list never saw it work toward (an image read, say). The host's own wording of a stop is no answer, nor is the text of a delegate restored as aborted, which never ended.
			if (r.followUp || answer(r)) await postOnce(job, r, ref, cwd, shown, exited);
			if (idle && r.restore && ours) await rollback(job, r, issue, r.restore);
			return settled();
		}
		// Only observation metadata belongs to the parent; delegate work.* stays untouched.
		if (statusKey && issue.metadata?.[statusKey] !== r.exited) await env.kata.run(job, ["meta", "set", ref, statusKey, r.exited!, "--if-match", String(issue.revision)], cwd);
		await postOnce(job, r, ref, cwd, shown, exited);
		// A close the delegate made that is held for open children is its own done: a delegate that failed did not finish, so its held close is dropped and the issue is handed back as any other.
		// One cut off (a restart, an abort) did say it was done, so its hold stays for the drain.
		const failedExit = r.exited === "failed" || r.exited === "aborted";
		const holds = env.held.heldBy(ref) === r.id;
		if (r.exited === "failed" && holds) env.held.cancel(ref);
		// A lead that told the delegate to leave the issue open asked for this state, and a held close is the delegate's own done: the report stays, nothing else is raised.
		// Another agent's exit on an item that carries someone else's held close is an exit like any other.
		// A job on another host is judged by its own end, read once here: one told while this settle runs is noted afterwards (see `noteEnds`).
		const away = jobOf(r), end = away?.end, run = exitNo(r);
		const settledAs = (state: DelegateState) => { if (end) jobDone(r, away!, "settled"); r.state = state; save(job, r); };
		// The same end of the same job, told again by a session that took the job up once more, raises nothing a second time.
		const repeated = !!end && env.store.records().some(o => o !== r && o.ref !== undefined && sameRef(o.ref, ref) && !!o.jobs?.some(other => other.jobId === away!.jobId && other.done === "settled" && sameEnd(other.end, end)));
		const finished = away ? end?.status === "done" : !failedExit;
		// An `ended` of a host that says how a run ended is no word that this one finished: a turn cut off, or runs that ended differently.
		const ticketDone = onTicket(r) && leavesToLead(r) && (exited === "completed" || (exited === "ended" && (!!env.host.endsUntold || r.idleEnd === run)));
		const where = end && workLine(end);
		if (!holds && !repeated && (away ? finished : ticketDone)) {
			if (away && where) await noteRemote(job, r, away, ref, cwd, where);
			let refused: string | undefined;
			if (away && !onTicket(r) && !r.leaveOpen && end?.work?.state === "landed" && end.work.commit) {
				refused = await closeLanded(job, r, away, ref, cwd, end.work.commit);
				if (refused === undefined) return settledAs("settled");
			}
			// Owed to the lead from a save before the hand back, whose last write ends what a retry can still tell of it. The job is done in the same save,
			// so no late note writes the entry again once it was told.
			const told: LeftOpen = { ref, run, ...(away ? { job: away.jobId } : {}), ticket: onTicket(r), ...(where ? { where: `${where}${refused ? ` The plugin could not close the issue: ${refused}` : ""}` } : {}) };
			if (!r.left?.some(e => leftKey(e) === leftKey(told))) addLeft(r, told);
			// An earlier run's entry that names no work elsewhere says nothing this one does not.
			r.left = r.left!.filter(e => e.where || leftKey(e) === leftKey(told));
			r.flaggedLast = undefined;
			if (away) away.done = "settled";
			save(job, r);
			if (owedQuestion(r)) await flagForSettle(job, r, ref, cwd, issue, "needs-human", handBackAttention(nameOf(r), r.exited!));
			await handBack(job, r, ref, cwd, false, false, undefined, leftOpenNotice);
			return settledAs("handed-back");
		}
		// Where the work of a job that failed or was stopped went is part of what the lead reviews.
		if (away && where && !repeated) await noteRemote(job, r, away, ref, cwd, where);
		const quiet = repeated || (!!r.leaveOpen && !onTicket(r) && finished) || (holds && r.exited !== "failed");
		// The note's key repeats for an exit of the same kind after a follow-up: Kata has that note, which answered the report before, so it stays the one.
		if (!quiet) await exitNote(job, r, ref, cwd);
		// A question still owed goes up even where nothing else is raised.
		if (!quiet || owedQuestion(r)) await flagForSettle(job, r, ref, cwd, issue, "needs-human", handBackAttention(nameOf(r), r.exited!));
		await handBack(job, r, ref, cwd, quiet, quiet && holds);
		if (!quiet) { r.left = r.left?.filter(e => e.where); r.flaggedLast = true; }
		settledAs("handed-back");
	}

	const noteRemote = async (job: Job, r: DelegateRecord, away: RemoteJob, ref: string, cwd: string, where: string) => {
		await env.kata.run(job, ["comment", ref, "--idempotency-key", `${ns}-remote:${r.leadSessionId}:${away.jobId}:${digest(where)}`, "--body", `Remote job ${away.jobId}${away.machine ? ` on ${away.machine}` : ""}: ${where}`], cwd);
	};

	// Closes a plan task whose job on another host landed its work. Undefined once that is settled, else why it stays open.
	async function closeLanded(job: Job, r: DelegateRecord, away: RemoteJob, ref: string, cwd: string, commit: string): Promise<string | undefined> {
		const { issue } = await env.kata.show(job, ref, cwd);
		if (issue.status === "open") {
			// Somebody took it over during the settle: it is theirs, and the commit is in a comment on it.
			if (!holding(r, issue)) return undefined;
			if (issue.metadata?.[META.prUrl] && issue.metadata[META.prState] !== "merged") return "it names a PR that is not merged";
			const message = `Subagent ${nameOf(r)} finished on ${away.machine ?? "another host"}${r.report || r.finding ? "; its report is on this issue" : " and left no report"}. Its work landed as commit ${commit}. The plugin closed it for the subagent.`;
			try { await env.guard.close(job, [...doneCloseArgs(ref, issue.revision, message, [`commit:${commit}`], { key: `${ns}-remote-close:${r.leadSessionId}:${away.jobId}` }), "--teammate", r.teammate], cwd); }
			catch (error) {
				// An outage and Kata's throttle are no answer: the settle runs again.
				if (!lastingRefusal(error) && !isKataCode(error, "parent_has_open_children")) throw error;
				return oneLine(reasonOf(error));
			}
		}
		await returnAfterClose(job, r, ref, cwd);
		r.left = undefined;
		return undefined;
	}

	// An entry is the job's, else the run's: a later word on the same takes its place.
	const leftKey = (e: LeftOpen) => e.job ?? e.run;
	const addLeft = (r: DelegateRecord, entry: LeftOpen) => { r.left = [...(r.left ?? []).filter(e => leftKey(e) !== leftKey(entry)), entry]; };
	// The one line for all a record has still to tell, by its newest entry and with where the work of each is, in run order.
	function leftNotice(r: DelegateRecord): { notice: Extract<TodoNotice, { kind: "left-open" }>; entries: LeftOpen[] } {
		const entries = [...r.left!].sort((a, b) => a.run - b.run), { ref, ticket } = entries.at(-1)!;
		const where = entries.flatMap(e => e.where ?? []).join(" ");
		return { entries, notice: { kind: "left-open", name: nameOf(r), ref, ticket, ...(where ? { where } : {}), ...(r.flaggedLast ? { unfinished: true } : {}) } };
	}

	// The run whose exit a record holds, and that run's job on another host (the newest, of two). An exit restored from a saved state is the last run's that ended.
	const exitNo = (r: DelegateRecord) => exitRun.get(r) ?? r.endedRun ?? r.runNo ?? 0;
	const jobOf = (r: DelegateRecord) => { const run = exitNo(r); return r.jobs?.filter(job => job.run === run).at(-1); };
	// Notes on the issue the ends of jobs no settle went by: told after the agent's own end (a cancel that was too late), while a settle was past reading it, or of a run
	// whose exit a later one took back. The lead is told where work is that landed or waits; the issue itself stays as it is.
	async function noteEnds(job: Job, r: DelegateRecord) {
		const settling = !!r.exited && !FINAL.has(r.state) ? jobOf(r) : undefined;
		for (const away of r.jobs ?? []) {
			// One of a run that goes on, or whose exit is still to settle, is its settle's.
			if (!away.end || away.done || away === settling || (!FINAL.has(r.state) && away.run >= (r.runNo ?? 0))) continue;
			const ref = refOf(r), cwd = r.binding?.workspace;
			// Another agent that stands for the same job: one still unfinished settles by it, so this one waits; one that dealt with it told what there was.
			const others = env.store.records().flatMap(o => o !== r && o.binding ? (o.jobs ?? []).filter(other => other.jobId === away.jobId).map(other => ({ o, other })) : []);
			if (others.some(({ o, other }) => !other.done && !FINAL.has(o.state))) continue;
			if (ref && cwd && hasWork(away.end) && !others.some(({ other }) => other.done)) try {
				const { issue } = await env.kata.show(job, ref, cwd);
				if (issue.status === "open") {
					const where = workLine(away.end);
					await noteRemote(job, r, away, ref, cwd, where);
					if (await leadsIssue(job, r, ref, cwd, issue)) addLeft(r, { ref, run: away.run, job: away.jobId, ticket: onTicket(r), where });
				}
			} catch (error) { if (!lastingRefusal(error)) throw error; }
			jobDone(r, away, "noted");
			save(job, r);
		}
	}
	// Whether an issue is the lead's to close: no other subagent holds it, and no other actor or teammate has it. The record's own hold, of a run that goes on, is no bar.
	async function leadsIssue(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue): Promise<boolean> {
		const own = heldBy(issue.metadata);
		if (own && !(holding(r, issue) && heldKeys(issue.metadata).length === 1)) return false;
		if (!["", r.leadTeammate, ...(own ? [r.teammate] : [])].includes(teammateOf(issue))) return false;
		return !issue.owner || issue.owner === await env.guard.actor(job, cwd, ref);
	}
	const noteLate = (job: Job, r: DelegateRecord) => noteEnds(job, r).catch(error => { env.debug(error); if (isKataCode(error, "sibling_throttle")) env.retryLater(); });

	async function returnAfterClose(job: Job, r: DelegateRecord, ref: string, cwd: string) {
		const closed = (await env.kata.show(job, ref, cwd)).issue;
		if (closed.status === "closed") env.plan.patchItem(ref, closed);
		if (closed.status === "closed" && holding(r, closed)) await returnExited(job, r, ref, cwd, closed);
	}

	// Flags the issue a settle leaves behind: claimed first (see claimForSettle). A flag the delegate or a person set, with its message, stays.
	// A question still owed to the run (see giveBack) is what is written, in place of the plugin's words.
	async function flagForSettle(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue, value: string, message: string): Promise<boolean> {
		const decision = await claimForSettle(job, ref, cwd, issue, r.teammate);
		if (!decision) return false;
		const asked = owedQuestion(r), stands = ownFlag(decision, r);
		// A write-back cut short can leave the run's flag up with its message still owed.
		if (stands && !(asked?.message && decision.metadata?.[META.attentionMsg] === undefined)) return true;
		const said = asked ? asked.message : clip(message, LIMITS.attentionMessage);
		// The message first: a flag without it, left by a write cut short, would read as the delegate's own.
		const written = said ? await env.guard.work(job, ref, META.attentionMsg, said, cwd, decision) : decision;
		const flag = asked ? writable(asked.attention, r.owedFlag!.attention ?? value) : value;
		if (!stands) await env.guard.work(job, ref, META.attention, flag, cwd, written);
		if (asked) {
			if (!stands && r.leftFlag === asked) r.leftFlag = { ...asked, attention: flag };
			r.owedFlag = undefined;
		}
		return true;
	}

	// The item as the agent's assignment left it, which a held close of it stands on.
	const assignedMark = (r: DelegateRecord): HeldMark => ({ status: "in_progress", teammate: r.teammate, agent: env.held.identityMark(identityOf(r)) });

	// The "exited without closing" note, a reply to the delegate's report. Kata tells the author of a reply's target, here the delegate
	// that just exited, and the note is no news to it: the slot that tells it of this note is cleared.
	async function exitNote(job: Job, r: DelegateRecord, ref: string, cwd: string) {
		let posted: { out: string; replied?: string };
		try {
			posted = await commentOrReply(job, ref, cwd, ["--idempotency-key", `${ns}-settle:${r.leadSessionId}:${r.id}:${r.exited}`,
				"--body", exitNoteBody(nameOf(r), r.exited!)], replyTarget(r, ref));
		} catch (error) { if (isKataCode(error, "idempotency_mismatch")) return; throw error; }
		if (!posted.replied) return;
		let out: any;
		try { out = JSON.parse(posted.out); } catch { return; }
		for (const [key, value] of Object.entries<unknown>(out?.issue?.metadata ?? {})) {
			const to = slotAddress(key), slot = slotOf(value);
			if (to && slot?.kind === "reply" && slot.re === out.comment?.uid) await clearSlot(job, ref, cwd, to, slot.from);
		}
	}

	async function settle(job: Job, which?: "all" | StoredDelegate, ending = false) {
		// A Workflow agent of a session that was left settles when that session is resumed: its run's held closes are there.
		for (const r of [...unfinished(), ...(env.store.left?.().filter(r => r.run === undefined && !FINAL.has(r.state)) ?? [])]) {
			if (!r.exited && !r.owedFlag) continue;
			// Making its item here would add it to whatever this job is already doing, ahead of every spawn queued behind.
			if (which !== "all" && (which ? which !== r : !!r.itemDue && assigning.has(r))) continue;
			// A write-back that fails here never stops the exit's settle: what is still owed is then the settle's own flag write.
			try {
				await giveBack(job, r).catch(env.debug);
				while (r.exited && await settleOne(job, r));
			}
			catch (error) { env.debug(error); if (isKataCode(error, "sibling_throttle")) env.retryLater(); }
		}
		for (const r of [...env.store.records(), ...env.store.left?.() ?? []]) if (r.jobs) await noteLate(job, r);
		// Answers a finished record still has to post: the post failed, or had no plan parent to go on.
		for (const r of [...env.store.records(), ...env.store.left?.() ?? []]) {
			if (r.earlier && FINAL.has(r.state) && (!which || which === "all" || which === r)) await postEntries(job, r);
		}
		const session = env.sessionId();
		if (ending) ends.set(session, endsOf(session) + 1);
	}

	function dropEntries(r: DelegateRecord, gone: (entry: Entry) => boolean): boolean {
		const left = r.earlier?.filter(entry => !gone(entry));
		if (left?.length === r.earlier?.length) return false;
		r.earlier = left?.length ? left : undefined;
		return true;
	}

	// Posts the answers of earlier turns, oldest first. Nothing here stops a settle: what cannot be posted now waits for the next one.
	async function postEntries(job: Job, r: DelegateRecord) {
		// A copy: a post that lands takes entries off the list, and a report can give way meanwhile.
		for (const entry of r.earlier?.slice() ?? []) {
			try { if (!r.earlier?.includes(entry) || await postEntry(job, r, entry)) continue; }
			catch (error) { env.debug(error); if (isKataCode(error, "sibling_throttle")) env.retryLater(); }
			return;
		}
	}

	// Where an answer never sent goes: the items a refused pi child named (none for a conflict), else the record's issue, else where an
	// untracked run's report goes. Undefined while there is no plan parent to put it on.
	async function placesOf(job: Job, r: DelegateRecord): Promise<{ ref: string; workspace: string }[] | undefined> {
		if (r.refused) return (r.refused.targets ?? []).map(ref => ({ ref, workspace: r.workspace ?? env.cwd() }));
		const known = r.reportedOn ?? (r.ref && r.binding ? { ref: r.ref, workspace: r.binding.workspace } : undefined);
		if (known) return [known];
		const where = await reportPlace(job, r);
		if (!where) return undefined;
		const at = { ref: where.parent, workspace: where.workspace };
		if (r.state === "recorded") { r.reportedOn = at; save(job, r); }
		return [at];
	}

	// One entry's post: true once it needs no other try now, false with nowhere to put it yet. An outage, or a refusal that may pass, is
	// thrown. One Kata refuses for good is not sent again: it is dropped once the lead is told, which only its own session can be, so the
	// entry of a session that was left waits for that session.
	async function postEntry(job: Job, r: DelegateRecord, entry: Entry): Promise<boolean> {
		if (!entry.refused) {
			const places = entry.sent ? [entry.sent] : await placesOf(job, r);
			if (!places) return false;
			try {
				// One comment has one `sent`: an answer that goes on several items is keyed anew for each.
				for (const { ref, workspace } of places) await commentReport(job, r, ref, workspace, "an earlier turn", false, false, entry.text, places.length === 1 ? entry : { ...entry });
			} catch (error) {
				if (!lastingRefusal(error)) throw error;
				env.debug(error);
				// An issue that is gone takes no comment, as for any report.
				if (!isKataCode(error, "issue_not_found")) { entry.refused = oneLine(reasonOf(error)); save(job, r); }
			}
		}
		if (entry.refused) {
			if (r.leadSessionId !== env.sessionId()) {
				if (!r.earlier?.includes(entry)) { (r.earlier ??= []).push(entry); save(job, r); }
				return true;
			}
			env.notices.tell(`report-refused:${r.id}:${env.clock()}:${digest(entry.text)}`, refusedReportLine(nameOf(r), entry.sent?.ref ?? r.reportedOn?.ref ?? r.ref, entry.refused, oneLine(entry.text)), r.leadSessionId, true);
		}
		if (dropEntries(r, e => e === entry)) save(job, r);
		return true;
	}

	// The report of a run judged lost, on its finished record, posted as that run's end would post it. False with nowhere to put it yet.
	async function postLost(job: Job, r: DelegateRecord, report: string): Promise<boolean> {
		// An earlier try that failed left it as an entry, which goes on from there.
		let entry = r.earlier?.find(e => e.text === report);
		if (!entry) {
			const at = (await placesOf(job, r))?.[0];
			if (!at) return false;
			const before = r.report;
			r.report = report; r.sent = undefined;
			try { await postReport(job, r, at.ref, at.workspace, await env.kata.show(job, at.ref, at.workspace), "ended"); }
			catch (error) {
				// An issue that is gone takes no comment, as for any report. A post that was tried is kept as it was sent.
				if (isKataCode(error, "issue_not_found")) env.debug(error);
				else {
					if (!r.sent) throw error;
					(r.earlier ??= []).push(entry = { text: report, sent: r.sent, ...(lastingRefusal(error) ? { refused: oneLine(reasonOf(error)) } : {}) });
					save(job, r);
					if (!entry.refused) throw error;
				}
			} finally { r.report = before; r.sent = undefined; }
		}
		if (entry) await postEntry(job, r, entry);
		clearExit(r); judgeExit(r, "ended"); save(job, r);
		return true;
	}

	type Started = Extract<DelegateEvent, { type: "started" }>;
	type NextUse = { type: "nextUse"; id: string; record?: StoredDelegate };
	// The record of a run's start. With `into`, that record is reset to it: no field of its earlier run stays, and the references held to it follow the new run.
	function fresh(event: Numbered<Started>, into?: DelegateRecord): DelegateRecord {
		const { type: _type, call, index, untracked, context, runNo: _run, ...fields } = event;
		const reserved = call === undefined ? undefined : take(call, index ?? 0);
		let r: DelegateRecord = { ...fields, ...(leavesOpen({ text: fields.text, context }) ? { leaveOpen: true } : refusesOpen({ text: fields.text, context }) ? { mayClose: true as const } : {}), ...(namesHandle(fields.text) || namesHandle(context) ? { citesHandle: true as const } : {}), state: untracked || fields.refused || reserved?.blocked ? "untracked" : "started", planRef: reserved?.ref, ticket: !!reserved?.ticket, ...(reserved?.context ? { contextRefs: reserved.context } : {}) };
		if (into) {
			keepLines(into);
			const { end, runNo, endedRun, earlier, landed, jobs } = into;
			for (const key of Object.keys(into)) delete (into as unknown as Record<string, unknown>)[key];
			r = Object.assign(into, r, end ? { end } : {}, earlier ? { earlier } : {}, landed ? { landed } : {}, jobs ? { jobs } : {}, { runNo, endedRun });
			spawnOf.delete(r);
		}
		if (reserved?.shares) env.workflow!.share(r, reserved.shares, reserved.title ?? "");
		if (reserved?.blocked && !fields.refused) r.blockedOn = { ref: reserved.blocked.ref, workspace: reserved.blocked.workspace ?? fields.workspace ?? env.plan.current().workspace };
		if (call !== undefined) spawnOf.set(r, { call, index: index ?? 0 });
		if (getsItem(r, reserved)) r.itemDue = true;
		return r;
	}

	// Whether an item is made for the agent from its label and nothing says it works another: no reservation that names one or says wait,
	// no `Kata task:` line, and, when its check did not answer, no plan item or ticket named.
	function getsItem(r: DelegateRecord, reserved: Reservation | undefined): boolean {
		if (r.state !== "started" || r.planRef || r.pluginIssue || taskMarker(r.text) !== undefined || !env.workflow?.makes(r)) return false;
		// A prompt that marks the plan parent is told to read it only, so it waits for that note.
		const plan = env.plan.current();
		if (plan.parent && marksParent(r.text, plan.parent)) return false;
		if (reserved) return !reserved.wait;
		// No check answered, so no project list either: a ref of any project counts as naming a ticket.
		const named = spawnTargets(r.text, plan, new Set(qualifiedRefs(r.text).map(projectOf)));
		return !named.tasks.length && !named.tickets.length;
	}

	// A record that starts over forgets its run: what the lead was not told of it yet is queued now.
	function keepLines(r: DelegateRecord) {
		if (r.left?.length) env.notices.tell(`left-open:${r.id}:${env.clock()}`, todoNoticeLine(leftNotice(r).notice), r.leadSessionId);
		if (r.failure && !r.failure.told && r.exited === "failed" && !r.ranTool) env.notices.tell(`delegate-failed:${r.id}:${env.clock()}`, todoNoticeLine({ kind: "delegate-failed", name: nameOf(r), reason: r.failure.reason }), r.leadSessionId);
		if (!r.unnamed || r.unnamed.told || !r.exited || r.run !== undefined) return;
		const parent = r.unnamed.parent ? namedParent(r) : undefined;
		if (r.unnamed.parent && !parent) return;
		const { match } = r.unnamed;
		env.notices.tell(`untracked:${r.id}:${env.clock()}`, todoNoticeLine({ kind: "untracked", name: nameOf(r), ...(parent ? { parent } : match ? { title: match.title, ...(match.ref ? { ref: match.ref } : {}) } : {}) }, env.wording.advice), r.leadSessionId);
	}
	const sharesItem = (r: DelegateRecord) => r.pluginIssue?.kind === "child";
	// Whether the run's report goes on an item of its own: a failed assignment that never bound has none.
	const hasItem = (r: DelegateRecord) => r.state === "failed" ? !!r.binding : r.state !== "untracked" && !!refOf(r);
	const clearExit = (r: DelegateRecord) => { r.exited = undefined; r.waiting = undefined; r.failure = undefined; r.queuedExit = undefined; r.lostExit = undefined; };
	const clearReport = (r: DelegateRecord) => { r.report = undefined; r.reportEnd = undefined; r.sent = undefined; r.posted = undefined; r.reportSynthetic = undefined; };
	// A report that is the agent's own words and no settle has posted.
	const answer = (r: DelegateRecord) => !!r.report?.trim() && !r.reportSynthetic && !r.lostExit && !r.posted;
	// A run that goes on takes back an exit not yet settled. A report the settle did not post becomes an entry of the record (`earlier`), so the run that goes on neither posts it early nor overwrites it.
	// An assigned record is from then on a follow-up's: its next report is posted beside a comment the earlier run left.
	const keepReport = (r: DelegateRecord) => {
		if (r.state === "untracked" || r.sent || answer(r)) giveWay(r);
		else clearReport(r);
		if (r.state === "assigned") r.followUp = true;
	};
	// An exit that is a turn's end and no real one: the same work goes on from it, whether or not the assignment got through.
	const idleTurn = (r: Pick<DelegateRecord, "isTeammate" | "waiting" | "exited">) => idles(r) && r.exited === "completed";
	const idleTeammate = (r: DelegateRecord) => idleTurn(r) && r.state === "assigned";
	// An idle turn's exit with no later end queued behind it: the settle that takes it leaves the delegate its issue.
	const onlyIdled = (r: DelegateRecord) => idleTeammate(r) && !r.queuedExit;
	// Drops an unsettled exit for a run that goes on. The last end noted decides (one queued behind an idle turn's, else the record's own):
	// after a real one that run is a follow-up's. True when the run used a tool before this, so none of its later ones is a first one that takes the marks off.
	function dropExit(job: Job, r: DelegateRecord, run: number): boolean {
		const queued = r.queuedExit;
		const ended = !idleTurn(queued ? { isTeammate: r.isTeammate, waiting: queued.waiting, exited: queued.outcome } : r);
		clearExit(r);
		if (ended) {
			r.followRun = run;
			if (r.state === "assigned") r.followUp = true;
		}
		save(job, r);
		return ended && (r.toolRun ?? -1) >= run;
	}
	// An exit not yet settled is taken back. A teammate's idle first posts its report: no wake drops a turn's.
	// `run`: the run that goes on. An exit of its own, noted meanwhile, stands.
	async function takeBackExit(job: Job, r: DelegateRecord, run: number) {
		if (!r.exited || exitIsOf(r, run)) return;
		if (idleTeammate(r)) {
			try {
				while (r.exited && idleTeammate(r) && await settleOne(job, r));
				// What is left is the exit of a turn the run that starts now follows: it is taken back.
				if (r.exited && !exitIsOf(r, run) && dropExit(job, r, run)) await unmark(job, r, run);
			} catch (error) {
				// The report stays queued for the exit of the run that starts now, and the exit is cleared so that exit is noted.
				env.debug(error);
				if (exitIsOf(r, run)) return;
				giveWay(r);
				if (dropExit(job, r, run)) await unmark(job, r, run);
			}
			return;
		}
		keepReport(r);
		if (dropExit(job, r, run)) await unmark(job, r, run);
	}

	// A run began for a delegate whose record goes on. It runs in the serial queue, after the settle of the earlier exit, so a
	// settle running or queued is not undone half way. An exit that never settled is taken back and the delegate keeps what it
	// holds; an ended record starts again on its issue, or as untracked again with the parent its report went on. One the settle left with
	// nothing to resume starts over.
	async function wake(job: Job, event: Numbered<Started>, r: DelegateRecord, run = event.runNo ?? r.runNo ?? 0) {
		if (!FINAL.has(r.state)) await takeBackExit(job, r, run);
		// Also after a take-back that settled an idle turn's exit (the issue was no longer the delegate's): the run that goes on starts from the finished record.
		if (FINAL.has(r.state)) {
			if (resumable(r)) {
				clearExit(r);
				Object.assign(r, { idled: undefined, report: undefined, reportEnd: undefined, posted: undefined, followUp: true, ranTool: (r.toolRun ?? -1) >= run, followRun: run, lostExit: undefined, sent: undefined, answered: undefined, reportSynthetic: undefined, waitsOn: undefined, owedFlag: undefined }, r.reportedOn || r.blockedOn ? { state: "untracked" }
					// Nothing assigns a record of a session that was left: its later run writes nothing on the item, and its report is a comment there.
					: r.ref && r.binding && env.store.left?.().includes(r) ? { state: "untracked", waitsOn: { ref: r.ref, workspace: r.binding.workspace } }
					: { state: "started", restore: undefined, error: undefined });
			// An assignment that failed is retried on the text it had: a use or a turn that wakes the record brings none.
			} else fresh(r.error && !event.text.trim() ? { ...event, text: r.text } : event, r);
			save(job, r);
		}
		// A run that says the phrase sets the flag, and one that negates it clears it; a text without the phrase (a follow-up that only asks for more) leaves the flag as it was.
		const refuses = refusesOpen(event), asks = leavesOpen(event);
		if (asks ? !r.leaveOpen || r.mayClose : refuses && (r.leaveOpen || !r.mayClose)) { r.leaveOpen = asks || undefined; r.mayClose = refuses || undefined; save(job, r); }
		if (!r.citesHandle && (namesHandle(event.text) || namesHandle(event.context))) { r.citesHandle = true; save(job, r); }
		// A record restored from a saved state holds no prompt: a start that brings the spawn's text for a delegate still undecided gives it that text to be decided on.
		if (undecided(r) && !r.text.trim() && event.text.trim()) r.text = event.text;
		if (undecided(r)) await assign(job, r);
		else { await writeArchive(job, r); labelSession(r); }
	}

	// A record's queued work, dropped once done: each record's assignment (its start or a retry), so its next use waits for that
	// and not for the lead's whole queue; and each record's wake, which every later event of the record waits for, so none is
	// lost to the wake's reset or taken for the earlier run's.
	// Keyed by the record, not its id: two lead sessions' delegates may share an id.
	// `idleWaking`: the wake of one whose exit is an idle turn's (see `ahead`).
	const assigning = new Map<DelegateRecord, Promise<void>>(), waking = new Map<DelegateRecord, Promise<void>>(), idleWaking = new Map<DelegateRecord, Promise<void>>();
	// What every report on a record waits for, so they are handled in the order they came: its queued wake. While an idle turn's exit stands, the next end
	// is noted beside it (`queuedExit`); once that exit is settled, the wake queued behind the settle comes first, or it would take the next end back.
	const ahead = (r: DelegateRecord) => waking.get(r) ?? (r.exited && idleTeammate(r) ? undefined : idleWaking.get(r));
	function track(queued: Map<DelegateRecord, Promise<void>>, r: DelegateRecord, work: Promise<void>): Promise<void> {
		queued.set(r, work);
		void work.then(() => { if (queued.get(r) === work) queued.delete(r); });
		return work;
	}
	// How often each lead session's end has settled its records. A turn's stop settles them too, and is no end.
	const ends = new Map<string | undefined, number>();
	const endsOf = (lead: string | undefined) => ends.get(lead) ?? 0;
	// The record of a delegate a host named by a record or an id: the record itself, else the live lead session's.
	const resolve = (delegate: string | StoredDelegate): DelegateRecord | undefined => typeof delegate === "string" ? env.store.get(delegate) : delegate as DelegateRecord;

	// Runs are numbered when the host reports their start or end, before anything is waited for: what is read after a wait can already be a later run's.
	// A start only counts after an end, so a run reported twice stays one. A record an earlier version saved has no numbers: its exit tells.
	function beginRun(r: DelegateRecord): number {
		const run = r.runNo ?? 0;
		const ended = r.endedRun === undefined ? r.runNo === undefined && (!!r.exited || FINAL.has(r.state)) : r.endedRun >= run;
		return ended ? r.runNo = Math.max(run, r.endedRun ?? 0) + 1 : run;
	}
	function endRun(r: DelegateRecord, run = r.runNo ?? 0): number {
		r.endedRun = Math.max(run, r.endedRun ?? 0);
		return run;
	}
	// The run whose exit a record holds: only a later run takes that exit back. An exit restored from a saved state has none, and is an earlier run's.
	const exitRun = new WeakMap<DelegateRecord, number>();
	const exitIsOf = (r: DelegateRecord, run: number) => !!r.exited && (exitRun.get(r) ?? -1) >= run;
	// An exit the plugin judges by itself, not one the host reported.
	function judgeExit(r: DelegateRecord, outcome: DelegateOutcome) { r.exited = outcome; exitRun.set(r, endRun(r)); }
	const isFirstTool = (r: DelegateRecord, run: number) => !r.ranTool || (r.toolRun ?? run) < (r.followRun ?? 0);
	function open(job: Job, event: Numbered<Started>, held?: DelegateRecord): Promise<void> {
		env.began();
		const known = held ?? env.store.get(event.id);
		if (known && (!FINAL.has(known.state) || resumable(known))) {
			// At once, so the delegate is found by its session before the queued wake runs.
			if (known.sessionId !== event.sessionId) { known.sessionId = event.sessionId; save(job, known); }
			if (event.dir && known.dir !== event.dir) { known.dir = event.dir; save(job, known); void tellFolder(known); }
			if (event.archiveId && known.archiveId !== event.archiveId) { known.archiveId = event.archiveId; save(job, known); labelSession(known); }
			// A first run whose item is still to be made has nothing for a wake to reset, so its events are noted as they come.
			if (known.itemDue && !known.exited) return assigning.get(known) ?? makeDue(known, job);
			// Behind the assignment still waiting, which its exit's settle waits behind too.
			return track(waking, known, env.serial(queued => wake(queued, event, known), job, !!known.itemDue && assigning.has(known)).catch(env.debug));
		}
		// A record whose settle already ran and that has nothing to resume starts over in the same object, so a held reference follows the new run.
		const r = fresh(event, known);
		save(job, r);
		return makeDue(r, job);
	}
	// A record's first assignment. One whose item is to be made waits for every other job, and is made even when the exit was noted first;
	// while it waits, only this job, or a drain at the turn's or the session's end, makes and settles the record (see `settle`).
	function makeDue(r: DelegateRecord, job: Job): Promise<void> {
		return track(assigning, r, env.serial(async queued => { if (undecided(r) || r.itemDue) await assign(queued, r); }, job, !!r.itemDue).catch(env.debug));
	}

	// The report gives way to what follows it: unless the record says it was posted, it is an entry from now on, with what its post was
	// sent with if one began.
	function giveWay(r: DelegateRecord) {
		if (r.report && !r.posted) {
			(r.earlier ??= []).push({ text: r.report, sent: r.sent, end: r.reportEnd });
			if (!r.reportSynthetic && !r.lostExit) r.answered = true;
		}
		clearReport(r);
	}

	function note(job: Job, event: Numbered<Exclude<DelegateEvent | NextUse, Started>>, r: DelegateRecord | undefined): DelegateRecord | undefined {
		switch (event.type) {
			case "archived":
				if (r && r.archiveId !== event.archiveId) { r.archiveId = event.archiveId; save(job, r); labelSession(r); }
				return r;
			case "ranTool":
				// What an earlier clear still owed is this run's to clear.
				if (r && isFirstTool(r, event.runNo ?? 0)) { r.ranTool = true; r.owedFlag = undefined; r.toolRun = event.runNo ?? 0; save(job, r); labelSession(r); }
				return r;
			case "exited":
				if (!r) return r;
				// An exit that lands while the idle settle of an earlier one posts is queued behind it, not dropped.
				const waiting = event.waiting && event.outcome === "completed" ? true : undefined;
				// A real end takes the place of one the plugin only judged (see `loseRuns`), until that one has settled.
				if (r.lostExit && !FINAL.has(r.state)) clearExit(r);
				// An end is noted as recorded only when its exit is taken: a record that had exited already holds an earlier run's.
				const taken = !r.exited || idleTeammate(r);
				// A reason says this turn left no answer: a turn's report on the record is an earlier one's, which would stand in for it.
				if (taken && event.reason && r.keep) giveWay(r);
				if (r.exited) { if (idleTeammate(r)) r.queuedExit = { outcome: event.outcome, waiting, reason: event.reason && oneLine(event.reason) }; }
				else { r.exited = event.outcome; r.waiting = waiting; r.failure = event.reason ? { reason: oneLine(event.reason) } : undefined; }
				if (event.end && taken) r.end = event.end;
				if (taken || r.queuedExit) exitRun.set(r, event.runNo ?? 0);
				if (event.unstarted && !r.ranTool && !r.report && !r.earlier) { r.neverRan = true; r.itemDue = undefined; }
				save(job, r);
				return r;
			case "reported": {
				const report = cut(event.text.trim());
				// Not saved here: omp reports every assistant turn, and each save writes the lead's whole snapshot. The exit
				// saves the final report; a lead that crashes before it resumes with the one its last snapshot holds.
				if (r && report) {
					if (r.report !== report) {
						if (event.turn && r.keep) giveWay(r);
						r.sent = undefined;
					}
					r.report = report;
					r.reportEnd = event.end;
					r.posted = undefined;
					r.reportSynthetic = event.synthetic || undefined;
					r.keep = event.turn || undefined;
					// With no item yet, the record is all that holds it: a process killed now still posts it at the resume.
					if (r.itemDue) save(job, r);
				}
				return r;
			}
			case "nextUse":
				return r;
		}
	}

	function apply(event: DelegateEvent | NextUse, job = NO_JOB): Promise<void> {
		const r = resolve(event.record ?? event.id);
		return deliver(r ? { ...event, runNo: event.type === "exited" ? endRun(r, event.runNo) : event.type === "started" || event.type === "nextUse" ? beginRun(r) : r.runNo ?? 0 } : event, job);
	}
	// An event with the number of the run it is of.
	function deliver(event: Numbered<DelegateEvent | NextUse>, job: Job): Promise<void> {
		const held = event.record as DelegateRecord | undefined;
		const known = held ?? env.store.get(event.id);
		const pending = known && ahead(known);
		if (pending) return pending.then(() => deliver(event, job));
		if (event.type === "started") { const { record: _held, ...start } = event; return open(job, start, held); }
		// A use that finds an earlier run's exit unsettled goes on with the record in the queue, behind that exit's settle. An idle turn's exit
		// stays for its own settle, queued with it, which posts that turn's report.
		if (event.type === "nextUse" && known?.exited && !exitIsOf(known, event.runNo ?? 0) && !FINAL.has(known.state) && !onlyIdled(known)) return goOn(event.record ?? event.id, event.runNo ?? 0, job);
		const firstTool = event.type === "ranTool" && !!known && isFirstTool(known, event.runNo ?? 0);
		// Read before the event is noted, which can clear `itemDue`.
		const behind = !!known?.itemDue && assigning.has(known);
		const r = note(job, event, known);
		// `unmarkDue` stays on the record while the write is only queued: a host that replaces its instance has it redone (`retryAssignment`).
		if (r && firstTool && r.followUp) { r.unmarkDue = true; return env.serial(queued => unmark(queued, r, event.runNo), job).catch(env.debug); }
		if (!r || event.type === "ranTool" || event.type === "reported") return Promise.resolve();
		if (event.type === "archived") return env.serial(queued => writeArchive(queued, r), job).catch(env.debug);
		if (event.type === "nextUse") {
			// A queued attempt that leaves a running delegate unassigned gets one retry before this use goes on.
			const queued = assigning.get(r);
			if (queued) return queued.then(() => undecided(r) ? deliver(event, job) : undefined);
			if (r.state !== "started" && r.state !== "failed") return Promise.resolve();
		}
		const work = env.serial(async queued => {
			// An exit whose item still waited drains for its own record alone (see `settle`).
			if (event.type === "exited") await env.plan.drain(queued, behind ? r : undefined);
			else if (undecided(r)) await assign(queued, r);
		}, job, event.type === "exited" ? behind : !!r.itemDue).catch(env.debug);
		return event.type === "exited" ? work : track(assigning, r, work);
	}

	// A run of the delegate, already numbered, goes on with its record. It waits for an earlier wake as every event does, in the order they came.
	// A delegate that acts after its issue was handed back or settled, with no spawn between (a teammate woken by a message), goes on
	// as a resume does. A closed issue is not taken again and nothing more is posted on it: that run's report is not recorded (an untracked delegate's goes on the parent it went on before).
	// `asked`: the lead's ends counted when the use came in, kept while it waits.
	function goOn(delegate: string | StoredDelegate, run: number, within: Job, asked?: number): Promise<void> {
		const r = resolve(delegate);
		if (!r) return Promise.resolve();
		const since = asked ?? endsOf(r.leadSessionId), pending = ahead(r);
		if (pending) return pending.then(() => goOn(delegate, run, within, since));
		// The end of the delegate's lead session, run while this use waited, has handed the item back or left it: this use does not take it up again.
		if (since !== endsOf(r.leadSessionId) || exitIsOf(r, run)) return Promise.resolve();
		if (FINAL.has(r.state)) return open(within, { ...startedOf(r, ""), runNo: run }, r);
		if (!r.exited) return Promise.resolve();
		// In the queue, behind the settle of the exit it takes back. The settle of an idle turn's exit leaves the delegate its issue, and an end that comes after this is queued on it (`queuedExit`); any other settle
		// can finish the record, so the run that goes on starts it again, and its end waits for that as for every wake.
		const idle = onlyIdled(r);
		endedSince.delete(r);
		const work = env.serial(async queued => {
			if (since !== endsOf(r.leadSessionId)) return;
			// An id is looked up again in the queue, as the settle it waited for may have moved the live session on.
			const now = typeof delegate === "string" ? env.store.get(delegate) : r;
			if (!now) return;
			// An idle settle that already recorded the end of the run that goes on leaves nothing to wake.
			if (FINAL.has(now.state)) { if (idle ? !endedSince.has(now) && !now.queuedExit : now.exited) await wake(queued, startedOf(now, ""), now, run); return; }
			await takeBackExit(queued, now, run);
			// The idle settle finished the record: the run that goes on wakes it.
			if (FINAL.has(now.state)) await wake(queued, startedOf(now, ""), now, run);
			else if (undecided(now)) await assign(queued, now);
		}, within).catch(env.debug);
		return idle ? track(idleWaking, r, track(assigning, r, work)) : track(waking, r, work);
	}

	function used(delegate: string | StoredDelegate, within = NO_JOB, run?: number): Promise<void> {
		const r = resolve(delegate);
		// While a wake is queued, `ranTool` is still the earlier run's: the event waits for the wake and counts for the new run.
		const queued = !!r && waking.has(r), of = run ?? r?.runNo ?? 0;
		if (!r) return Promise.resolve();
		if (!isFirstTool(r, of) && !queued) { r.toolRun = Math.max(of, r.toolRun ?? 0); return Promise.resolve(); }
		const done = deliver({ type: "ranTool", id: r.id, ...(typeof delegate === "string" ? {} : { record: r }), runNo: of }, within);
		// A follow-up's first tool use waits for the marks to come off, so they are off before that tool writes. A slow Kata holds the tool
		// only so long, and then, as for a second call beside the first, the clear runs alongside it: it leaves a flag whose value or message
		// differs from what the run began with, and gives back one a shell command asks again with the same words (see `leftFlag.runNo`). An MCP
		// call that asks again with the same words is noted only from its result, so the clear can take that one off.
		return r.followUp || queued ? env.bounded(done, LIMITS.unmarkWaitMs).then(() => undefined) : Promise.resolve();
	}

	const marksOf = (r: DelegateRecord) => [[META.teammate, r.teammate], ...MARKS.map(([key, value]) => [key, value(r)] as const), ...identityOf(r), [META.attention, "ok"], [keyArchive, r.archiveId]] as const;
	Object.assign(ports, { save, identity: identityOf, marks: marksOf, holders: taken, source: (job: Job, r: DelegateRecord) => source(job, scopeOf(r)), assignedMark, namedParent, flag: flagForSettle, handBack, postReport, returnAfterClose });

	function assignment(ctx: any): DelegateAssignment | undefined {
		const r = env.store.of(ctx);
		// An agent whose item the plugin made from its label is told nothing of it and has no todo list under it.
		if (r?.state === "assigned" && r.ref && r.binding && !env.workflow?.noTodo(r)) return { ref: r.ref, workspace: r.binding.workspace, teammate: r.teammate, binding: r.binding, leaveOpen: leavesToLead(r) };
	}
	const own = (lead: string | undefined) => lead === undefined ? [] : env.store.records(lead).filter(r => r.leadSessionId === lead);
	const offers = (r: DelegateRecord | undefined) => !isUntracked(r) && !(r && env.workflow?.noTodo(r));
	const viewOf = (r: DelegateRecord): AgentView => ({
		id: r.id, name: nameOf(r), teammate: r.teammate, ref: refOf(r), binding: r.binding, dir: r.dir, leadInbox: r.leadInbox,
		leavesOpen: r.state === "assigned" && leavesToLead(r), offersTodo: offers(r), unassigned: undecided(r), lost: !!r.lostExit, ran: !!r.ranTool, followUp: !!r.followUp, ended: describe(r).ended, resumable: FINAL.has(r.state) && resumable(r), finished: FINAL.has(r.state), reported: !!(r.reportedOn || r.blockedOn), isTeammate: !!r.isTeammate, left: describe(r).left,
	});
	const startedOf = (r: DelegateRecord, text: string): Started => ({ type: "started", id: r.id, sessionId: r.sessionId, leadSessionId: r.leadSessionId, leadTeammate: r.leadTeammate, ...(r.leadImplicit ? { leadImplicit: true as const } : {}), leadInbox: r.leadInbox, teammate: r.teammate, text,
		name: r.name, parent: r.parent, workspace: r.workspace, parentLabel: r.parentLabel, refused: r.refused });

	// Keeps an earlier run's answer with the record as an entry. A host may bring the same one again (a stop replayed, a post to retry).
	function hold(delegate: string | StoredDelegate, text: string, within: Job = NO_JOB) {
		const r = resolve(delegate), report = cut(text.trim());
		if (!r || !report || r.earlier?.some(e => e.text === report)) return;
		(r.earlier ??= []).push({ text: report });
		r.answered = true;
		save(within, r);
	}

	return {
		apply,
		start: (host, within = NO_JOB) => apply({ type: "started", leadTeammate: env.teammate(), ...(env.teammateImplicit() ? { leadImplicit: true as const } : {}), leadInbox: env.inbox.address(), teammate: ((host.record ?? env.store.get(host.id)) as DelegateRecord | undefined)?.teammate ?? teammateFor(host.id, host.leadSessionId, nameOf(host)), archiveId: archiveId(env.namespace, host.sessionId), ...host }, within),
		check,
		reservedFor: call => reservations.get(call)?.slice(),
		remoteStarted(delegate, { jobId, machine }) {
			const r = resolve(delegate);
			if (!r) return;
			// Its host reports none of its tool calls: a job that runs counts as one that worked, until its end says the agent never did.
			void used(r);
			// The host numbered this run when it reported its start.
			const run = r.runNo ?? 0, known = r.jobs?.find(job => job.jobId === jobId);
			if (!known) (r.jobs ??= []).push({ jobId, ...(machine ? { machine } : {}), run });
			// A session that takes a job up again says it started once more: one not settled is the run's that goes now.
			else if (known.done !== "settled" && known.run !== run) known.run = run;
			else return;
			save(NO_JOB, r);
		},
		async remoteEnded(delegate, jobId, end, within = NO_JOB) {
			// A session that takes a job up again has a new agent for it, while the one before may still hold the issue: the end is both's.
			const known = resolve(delegate), told: DelegateRecord[] = [];
			for (const r of new Set([...known ? [known] : [], ...env.store.records()])) {
				const away = r.jobs?.find(job => job.jobId === jobId);
				// A later word on a job nothing settled by wins: a `lost` or `unknown` told first is not how it ended. One that names no work never takes back where work is.
				if (!away || away.end && (away.done === "settled" || sameEnd(away.end, end) || (hasWork(away.end) && !hasWork(end)))) continue;
				away.end = end;
				away.done = undefined;
				told.push(r);
				save(within, r);
			}
			// Behind a settle that runs now and may be past reading the end. One still to come, or a drain after a failure here, finds what is left.
			for (const r of told) if (r.exited) await env.serial(job => noteLate(job, r), within).catch(env.debug);
		},
		markerBinds(text) {
			const title = taskMarker(text);
			if (title === undefined || untrackedMarker(text)) return false;
			const plan = env.plan.current();
			if (plan.local || !plan.parent) return false;
			// Every reservation counts, this call's own earlier spawns' included: the check holds what each spawn named.
			return pickMarkerItem(title, unparked(plan.tasks), taken(undefined)).kind === "bind";
		},
		release: call => { reservations.delete(call); checks.delete(call); pendingCalls.delete(call); unreplayed.delete(call); answered.delete(call); },
		pending: () => structuredClone([...pendingCalls.values()]),
		restorePending(saved, keepMs) {
			for (const call of saved) {
				if (env.clock() - call.at >= keepMs || pendingCalls.has(call.call)) continue;
				pendingCalls.set(call.call, structuredClone(call));
				unreplayed.add(call.call);
			}
		},
		// Every check is queued before the first is waited for, so a job queued right after this call sees all the reservations.
		async replay(within = NO_JOB) {
			await Promise.all([...unreplayed].map(async call => {
				unreplayed.delete(call);
				const saved = pendingCalls.get(call);
				if (!saved) return;
				try { await check(saved.texts, call, saved.run === undefined ? undefined : { run: saved.run }, within, saved.at); }
				catch (error) { if (error instanceof Refusal) pendingCalls.delete(call); else env.debug(error); }
			}));
		},
		spawnText: (call, index = 0) => pendingCalls.get(call)?.texts[index],
		untrackedAtSpawn,
		toldAtSpawn,
		async reserve(texts, call, run, within = NO_JOB) {
			try { await check(texts, call, run === undefined ? undefined : { run }, within); }
			catch (error) {
				if (error instanceof Refusal) return error.message;
				env.debug(error);
			}
		},
		used: (delegate, within) => used(delegate, within),
		begins(delegate) { const r = resolve(delegate); return r && beginRun(r); },
		ends(delegate) { const r = resolve(delegate); return r && endRun(r); },
		agent: delegate => { const r = resolve(delegate); return r && viewOf(r); },
		agentOf: ctx => { const r = env.store.of(ctx); return r && viewOf(r); },
		teammateOf: (id, lead = env.sessionId()) => env.store.get(id)?.teammate ?? teammateFor(id, lead),
		renamePlan(moved) { for (const r of env.store.records()) env.store.put(renameRefs(r, moved)); },
		releaseAll() { reservations.clear(); checks.clear(); pendingCalls.clear(); unreplayed.clear(); answered.clear(); },
		async exit(delegate, { outcome, report, turn, synthetic, waiting, reason, end, unstarted, runNo }, within = NO_JOB) {
			const target = typeof delegate === "string" ? { id: delegate } : { id: delegate.id, record: delegate };
			// Both at once: an end sent only after the report's wait could land behind the start of the next run.
			const told = report?.trim() ? apply({ type: "reported", ...target, text: report, ...(turn ? { turn } : {}), ...(synthetic ? { synthetic } : {}), ...(end ? { end } : {}) }, within) : undefined;
			await Promise.all([told, apply({ type: "exited", ...target, outcome, ...(waiting ? { waiting } : {}), ...(reason ? { reason } : {}), ...(end ? { end } : {}), ...(unstarted ? { unstarted } : {}), ...(runNo === undefined ? {} : { runNo }) }, within)]);
		},
		itemDue: id => !!env.store.get(id)?.itemDue,
		loseRuns(gone) {
			// Put without a save: this runs before a bind has restored the saved snapshot, which a save now would not carry.
			for (const r of unfinished()) if (!r.exited && gone(r.id)) { judgeExit(r, "aborted"); r.lostExit = true; env.store.put(r); }
		},
		// A finished record has no exit left to post its entries, so an earlier turn's answer is posted at once (an untracked record keeps the plan parent it goes on; a tracked one that never bound keeps its kind).
		async lateReport(delegate, text, within = NO_JOB, own = false) {
			const r = resolve(delegate), report = cut(text.trim());
			if (!r || !report) return true;
			return env.serial(async job => {
				// Still unfinished once the settles queued ahead have run: its next settle takes this one along.
				if (!FINAL.has(r.state)) { hold(r, report, job); return true; }
				// The run's own stop, after it was judged lost and settled: this is its report, posted as a settle would.
				if (own && r.lostExit) return postLost(job, r, report);
				// A post that fails, or has no place yet, leaves the answer with the host, whose next try is keyed the same.
				return postEntry(job, r, r.earlier?.find(e => e.text === report) ?? { text: report });
			}, within);
		},
		holdReport: hold,
		takeRefused(delegate, hand) {
			const r = resolve(delegate), refused = r?.earlier?.filter(e => e.refused) ?? [];
			if (hand(refused) && r && dropEntries(r, e => refused.includes(e))) save(NO_JOB, r);
		},
		resume(id, text, within = NO_JOB) {
			const r = env.store.get(id);
			if (!r) return Promise.resolve();
			beginRun(r);
			return open(within, startedOf(r, text));
		},
		roster: (lead = env.sessionId()) => own(lead).map(r => ({ teammate: r.teammate, name: nameOf(r) })),
		refs(purpose, ctx) {
			const named = (r: DelegateRecord | undefined) => purpose === "verdict" ? [r?.ref, r?.planRef, r?.finding?.ref, r?.reportedOn?.ref] : [r?.ref, r?.planRef, r?.reportedOn?.ref, r?.binding?.parent, r?.parent];
			const records = purpose === "verdict" ? own(env.sessionId()) : [...env.store.records(), env.store.of(ctx)];
			return records.flatMap(r => named(r).filter((ref): ref is string => !!ref));
		},
		finding(uid) {
			const r = own(env.sessionId()).find(r => r.finding?.uid === uid);
			return r && { teammate: r.teammate, handle: r.finding?.handle };
		},
		leftTickets: () => own(env.sessionId()).flatMap(r => (r.doneTickets ?? []).map(d => ({ agent: { id: r.id, name: nameOf(r) }, ref: d.ref, content: d.content, entry: d }))),
		tellLeft(ctx) {
			const r = env.store.of(ctx), due = r?.doneTickets?.filter(d => !d.delegateTold) ?? [];
			if (!r || !due.length) return [];
			for (const d of due) d.delegateTold = true;
			env.store.put(r);
			return due.map(d => ({ ref: d.ref, content: d.content }));
		},
		leadToldLeft(id, ref) { return !!env.store.get(id)?.doneTickets?.find(t => sameRef(t.ref, ref))?.leadTold; },
		markLeadToldLeft(id, ref, told = true, entry) {
			const r = env.store.get(id), d = r?.doneTickets?.find(t => sameRef(t.ref, ref));
			if (!r || !d || (entry && d !== entry)) return;
			if (told) d.leadTold = true; else delete d.leadTold;
			env.store.put(r);
		},
		recordOf: ctx => env.store.of(ctx),
		liveOn(issue, ownGap) {
			const holders = [...env.store.records(), ...env.store.left?.() ?? []].filter(r => holding(r, issue));
			if (holders.some(r => !FINAL.has(r.state))) return true;
			return ownGap && !!env.host.childrenUnlisted && !holders.length && [keySubagent, ...(env.host.alsoHeldBy ?? [])].some(key => !!issue.metadata?.[key]);
		},
		takeClaims(ref) {
			const taken: SeenClaim[] = [];
			for (const r of [...env.store.records(), ...env.store.left?.() ?? []]) {
				const claims = r.claimed?.filter(claim => sameRef(claim.ref, ref));
				if (!claims?.length) continue;
				r.claimed = r.claimed!.filter(claim => !claims.includes(claim));
				env.store.put(r);
				taken.push(...claims);
			}
			return taken;
		},
		sawClaim(ctx, ref, ttl) {
			const r = env.store.of(ctx);
			if (!r) return;
			const claim = { ref, ttl, at: env.clock() };
			noteClaimed(r, claim);
			env.store.flagSet?.(r, claim);
		},
		noteClaimed: (record, claim) => noteClaimed(record as DelegateRecord, claim),
		carry(refs) {
			for (const r of unfinished()) {
				const ref = refOf(r);
				if (ref === undefined || !refs.some(marked => sameRef(marked, ref))) continue;
				r.timed = true;
				env.store.put(r);
			}
		},
		noteFlagSet(ctx, id, { ref, key, value }) {
			const own = ctx ? env.store.of(ctx) : undefined, r = own?.id === id ? own : resolve(id);
			if (!r?.ref || !sameRef(r.ref, ref)) return;
			r.leftFlag = { ...r.leftFlag, [key]: value, runNo: r.runNo ?? 0 };
			env.store.put(r);
			env.store.flagSet?.(r);
		},
		noteLeftTicket(record, ticket, content, told) {
			const r = record as DelegateRecord;
			if (r.ref && sameRef(r.ref, ticket)) return;
			const known = r.doneTickets?.find(d => sameRef(d.ref, ticket));
			if (known) {
				if (told && !known.delegateTold) { known.delegateTold = true; env.store.put(r); }
				return;
			}
			r.doneTickets = [...r.doneTickets ?? [], { ref: ticket, content, ...(told ? { delegateTold: true as const } : {}) }];
			env.store.put(r);
		},
		owed(tasks, acks) {
			const mine = own(env.sessionId()), out: TodoNotice[] = [], marks: Array<() => void> = [];
			// A notice is told by the flag of the object it is about, so a later finding or failure, or a record that took an id over, is told again.
			// A deferred mark runs later: it reads the record as the store holds it then and sets the flag only on the same object it told, so a record or finding replaced meanwhile is never written back or marked.
			const once = (r: DelegateRecord, about: { told?: true }) => {
				if (about.told) return false;
				marks.push(() => {
					const now = acks ? env.store.get(r.id) : r;
					if (!now || about.told || ![now.finding, now.failure, now.unnamed, now.madeItem].includes(about as never)) return;
					about.told = true; env.store.put(now);
				});
				return true;
			};
			for (const r of mine) if (r.finding && once(r, r.finding)) out.push({ kind: "finding", name: nameOf(r), ref: r.finding.ref, handle: r.finding.handle, outcome: r.finding.outcome, ...(!r.finding.closed || [r.reportedOn, r.waitsOn].some(at => at && sameRef(at.ref, r.finding!.ref)) ? { report: true as const } : {}) });
			for (const r of mine) {
				// Only once no agent works it: a run queued to go on or numbered past the last end, or another subagent on the issue, leaves it untold.
				if (!r.left?.length || !FINAL.has(r.state) || waking.has(r) || (r.runNo ?? 0) > (r.endedRun ?? 0)) continue;
				const { notice, entries } = leftNotice(r);
				if (liveHolder(notice.ref)) continue;
				out.push(notice);
				// Told entries go, each one the line used.
				marks.push(() => {
					const now = acks ? env.store.get(r.id) : r;
					if (!now?.left?.some(e => entries.includes(e))) return;
					now.left = now.left.filter(e => !entries.includes(e));
					env.store.put(now);
				});
			}
			for (const r of mine) if (r.exited === "failed" && !r.ranTool && r.failure && once(r, r.failure)) out.push({ kind: "delegate-failed", name: nameOf(r), reason: r.failure.reason });
			// The agents of a run are told by the host's run plug-in.
			for (const r of mine) {
				if (!r.exited || !isUntracked(r) || r.run !== undefined || !r.unnamed || !once(r, r.unnamed)) continue;
				const parent = r.unnamed.parent ? namedParent(r) : undefined;
				// A mark of the plan parent that the plan has since moved off is no news.
				if (r.unnamed.parent && !parent) { marks.pop()!(); continue; }
				const match = r.unnamed.match && resemblanceOpen(tasks, r.unnamed.match) ? r.unnamed.match : undefined;
				out.push({ kind: "untracked", name: nameOf(r), ...(parent ? { parent } : match ? { title: match.title, ...(match.ref ? { ref: match.ref } : {}) } : {}) });
			}
			for (const r of mine) if (r.madeItem && r.run === undefined && once(r, r.madeItem)) out.push({ kind: "item-made", name: nameOf(r), title: r.madeItem.title, ref: r.ref ?? r.planRef ?? "" });
			if (acks) acks.push(...marks); else for (const mark of marks) mark();
			return out;
		},
		async dropClosedLeft() {
			for (const r of own(env.sessionId())) {
				if (!r.binding) continue;
				for (const ref of new Set(r.left?.map(e => e.ref))) {
					const shown = await env.kata.show(NO_JOB, ref, r.binding.workspace).catch(env.debug);
					if (shown && shown.issue.status !== "open") { r.left = r.left?.filter(e => e.ref !== ref); env.store.put(r); }
				}
			}
		},
		briefing(ctx, { executable, inbox }) {
			const r = env.store.of(ctx);
			if (!r) return undefined;
			const assigned = assignment(ctx);
			if (assigned) return delegateContext(executable, nameOf(r), assigned.ref, assigned.teammate, assigned.binding, { inbox, citesHandle: r.citesHandle, context: r.contextRefs, leaveOpen: assigned.leaveOpen });
			if (r.waitsOn) return waitingDelegateContext(nameOf(r), r.waitsOn.ref, executable, r.teammate, inbox);
			const parent = env.workflow?.noTodo(r) || isUntracked(r) ? namedParent(r) : undefined;
			return isUntracked(r) || parent ? untrackedDelegateContext(nameOf(r), executable, r.teammate, { inbox, parent: parent?.ref }) : undefined;
		},
		async retryAssignment(delegate, { wake = true } = {}, within = NO_JOB) {
			let r = resolve(delegate);
			// Numbered before the wait below: a run that ends meanwhile stays ended.
			const owing = r, run = r && beginRun(r);
			if (!wake && owing?.unmarkDue) await env.bounded(env.serial(job => unmark(job, owing), within).catch(env.debug), LIMITS.unmarkWaitMs);
			// A tool use of an agent whose item is still to be made is only noted: it is told nothing of the item, so nothing holds its tool, also
			// not the retry of a create that failed.
			const pending = !!r && (assigning.has(r) || waking.has(r));
			if (wake && r?.itemDue && (!r.exited || pending)) {
				void used(delegate, within);
				if (!pending) void apply(typeof delegate === "string" ? { type: "nextUse", id: r.id } : { type: "nextUse", id: r.id, record: r }, within);
				return;
			}
			if (wake) {
				// The wake is queued before the tool is counted, so the count waits behind it and is the new run's: a settle of the earlier run never reads it.
				const woke = r && !onlyIdled(r) ? goOn(delegate, run!, within) : undefined;
				await Promise.all([woke, r && used(delegate, within, run)]);
				// An id is looked up again after the wait, as the wake may have replaced what it named; a record stays the one held.
				r = resolve(delegate);
			}
			// An id stays an id in the event, so `apply` looks it up again wherever it waits; only a record the host passed is held.
			if (r && (!wake || r.exited || r.state === "started" || r.state === "failed")) await deliver({ type: "nextUse", id: r.id, ...(typeof delegate === "string" ? {} : { record: r }), runNo: run ?? 0 }, within);
		},
		woken(delegate, within = NO_JOB, run) {
			const r = resolve(delegate);
			return r ? goOn(delegate, run ?? beginRun(r), within) : Promise.resolve();
		},
		heldBy,
		assignment,
		// Whether the model is shown `todo`: not once the delegate is known to be untracked, which only ever refuses it. The lead, an assigned
		// delegate and one not yet decided (no record, or a slow Kata) keep it.
		offersTodo: ctx => offers(env.store.of(ctx)),
		unassigned(ctx) {
			const r = env.store.of(ctx);
			if (!r) return `Kata assignment unavailable; the lead must assign this delegate an issue before it uses ${env.wording.tool}.`;
			if (r.waitsOn) return `This follow-up changes nothing on Kata issue ${r.waitsOn.ref} (it is blocked or waits on a PR, or the session that assigned it was left), so it has no todo list.`;
			if (isUntracked(r)) return `Subagent ${nameOf(r)} matched no plan item or ticket, so it has no Kata issue and no todo list.`;
			const tracked = env.workflow?.noTodo(r);
			if (tracked) return tracked;
			return `Kata assignment failed: ${r.error || (r.state === "handed-back" || r.state === "settled" ? "its issue was handed back" : "no issue was assigned")}`;
		},
		holds: holdsRef,
		reserves: reservesRef,
		takes: ref => env.store.records().flatMap(r => r.takes && r.ref && sameRef(r.ref, ref) ? [`${r.id}:${r.takes}`] : []),
		liveHolder,
		tookRef,
		renewed(job, ref, expires) {
			for (const r of unfinished()) {
				const held = refOf(r);
				if (!r.restore?.expires || !held || !hasRef(held, ref)) continue;
				r.restore.expires = expires;
				save(job, r);
			}
		},
		returnClosed,
		tidyClosed,
		running: () => env.store.records().some(r => !r.exited),
		itemsOwed: () => unfinished().some(r => !!r.itemDue),
		cleanupPending: () => unfinished().some(r => !!r.exited),
		pendingIds: () => unfinished().filter(r => !!r.exited).map(r => r.id),
		owes: () => env.store.records().some(owesWork),
		reportsOnParent(id, report, failed) {
			const r = env.store.get(id);
			if (!r || FINAL.has(r.state) || r.refused || hasItem(r)) return false;
			if (r.reportedOn || r.blockedOn || r.waitsOn || (r.parent && r.workspace)) return false;
			return !!(report?.trim() || r.report || r.earlier || ((failed || r.failure) && r.ranTool));
		},
		saved: () => env.store.records().flatMap(savedForm),
		restore(records, within, live, ends = []) {
			// An earlier release saved the answers still to be posted as one text.
			const upgraded = ({ held, ...r }: SavedDelegate): SavedDelegate => held ? { ...r, earlier: [{ text: cut(held) }, ...r.earlier ?? []] } : r;
			const back = (r: SavedDelegate): DelegateRecord => ({ ...r, text: "", exited: live?.has(r.id) ? r.exited : r.exited ?? "aborted", ...(!live?.has(r.id) && r.exited === undefined ? { lostExit: true as const, endedRun: r.runNo ?? 0 } : {}) });
			const known = new Set(records.map(r => r.id));
			const extra = new Map(ends.flatMap(end => end.record && !known.has(end.id) ? [[end.id, end.record] as const] : []));
			// A child's notice of answers refused in its process, for a record the lead already holds.
			if (ends.some(end => end.recorded)) for (const r of records) {
				const held = env.store.get(r.id), more = r.earlier?.filter(e => e.refused && !held?.earlier?.some(h => h.text === e.text && h.end === e.end));
				if (held && more?.length) held.earlier = [...held.earlier ?? [], ...more];
			}
			const lost = [...records, ...extra.values()].filter(r => !env.store.get(r.id)).map(upgraded);
			if (lost.length) env.began();
			// Put back without a save of their own: the lead's next save writes what its entries do not already hold.
			for (const r of lost) if (FINAL.has(r.state)) env.store.put(back(r));
			const notices = ends.filter(end => end.recorded);
			const replays = ends.filter(end => {
				if (end.recorded) return false;
				// A record the lead already holds is an earlier run's, when its end differs.
				const r = env.store.get(end.id) ?? lost.find(r => r.id === end.id);
				const unrecorded = !!r && r.end !== end.end;
				if (!unrecorded) end.done?.();
				return unrecorded;
			});
			// Saved before its file goes, then drained, so the lead is told now.
			if (notices.length) void env.serial(async job => {
				for (const end of notices) {
					const r = env.store.get(end.id);
					if (r) save(job, r);
					end.done?.();
				}
				await env.plan.drain(job);
			}, within).catch(env.debug);
			const replayed = new Set(replays.map(end => end.id));
			for (const r of lost) if (replayed.has(r.id) && !FINAL.has(r.state)) env.store.put({ ...r, text: "" });
			for (const end of replays) {
				const r = env.store.get(end.id)!, ended = endRun(r, end.record?.endedRun);
				if (live?.has(r.id)) beginRun(r);
				void track(waking, r, env.serial(async job => {
					// An exit the record holds is an earlier run's: it is taken back, or a finished record woken, as for the run that ended.
					exitRun.delete(r);
					if (FINAL.has(r.state) || r.exited) await wake(job, startedOf(r, ""), r, ended);
					if (end.report) note(job, { type: "reported", id: r.id, text: end.report, end: end.end }, r);
					note(job, { type: "exited", id: r.id, outcome: end.outcome, reason: end.reason, end: end.end, runNo: ended }, r);
					end.done?.();
					if (!live?.has(r.id)) return;
					await env.plan.drain(job);
					await wake(job, startedOf(r, ""), r);
				}, within).catch(env.debug));
			}
			// A run that is still going is put back with no settle: its own end comes later. An exit saved with it is an earlier run's, which the lead continued: that exit is settled first
			// (a settle cut off half way finishes under the same keys), then the record is woken. The end of the run that goes on waits for that.
			for (const saved of lost) if (live?.has(saved.id) && !replayed.has(saved.id)) {
				const r = FINAL.has(saved.state) ? env.store.get(saved.id) as DelegateRecord : back(saved);
				if (!FINAL.has(r.state)) env.store.put(r);
				if (!r.exited || idleTeammate(r)) continue;
				beginRun(r);
				void track(waking, r, env.serial(async job => {
					if (!FINAL.has(r.state)) await env.plan.drain(job);
					await wake(job, startedOf(r, ""), r);
				}, within).catch(env.debug));
			}
			const unsettled = lost.filter(r => !FINAL.has(r.state) && !live?.has(r.id) && !replayed.has(r.id));
			if (unsettled.length || replays.length) void env.serial(async job => {
				for (const r of unsettled) if (!env.store.get(r.id)) save(job, back(r));
				await env.plan.drain(job);
			}, within).catch(env.debug);
		},
		endTeammates(job) {
			// A turn's exit still waiting to settle becomes the end too: the ended settle posts that report and returns the issue.
			for (const r of unfinished()) if ((idles(r) || kept(r)) && (!r.exited || (r.exited === "completed" && idles(r)))) {
				// An idle teammate whose turn had ended finished it, unlike one cut off mid-turn or waiting on its own background work.
				if (r.isTeammate && (r.endedRun ?? -1) >= (r.runNo ?? 0)) r.idleEnd = r.runNo ?? 0;
				judgeExit(r, "ended"); r.waiting = undefined; r.queuedExit = undefined; save(job, r);
			}
		},
		settle,
		leave(job) {
			const plan = env.plan.current();
			if (!env.store.left || !plan.parent || plan.local) return;
			for (const r of unfinished()) {
				if (r.reportedOn || r.blockedOn || r.waitsOn || (r.parent && r.workspace) || hasItem(r)) continue;
				r.reportedOn = { ref: plan.parent, workspace: plan.workspace };
				save(job, r);
			}
		},
	};
}
