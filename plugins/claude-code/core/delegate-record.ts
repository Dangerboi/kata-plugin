// Generated from core/delegate-record.ts; edit there.
import type { SeenClaim } from "./claim-ledger";
import type { Binding } from "./model";
import type { RemoteJob } from "./remote-job";

// What the lead keeps of one delegate: the record every lifecycle module reads and writes. Hosts never read its fields (see `Delegates` in delegates.ts for the questions it answers); they store the records opaquely.

// What a host holds of a delegate: the record, opaque. It stores and moves records and asks the core about them (`Delegates.agent`, `describe`); it reads no field.
export interface StoredDelegate { readonly id: string }

export type DelegateOutcome = "completed" | "failed" | "aborted" | "ended";
// untracked: no assignment (it named nothing, or the rules refused it), the lead tracks its work. recorded: a delegate that
// exited with no issue (untracked, or never decided) and was settled: its report went on the plan parent or its targets, or it
// had none to record (see settleUntracked).
export type DelegateState = "started" | "assigned" | "failed" | "untracked" | "handed-back" | "settled" | "recorded";
export const FINAL: ReadonlySet<DelegateState> = new Set(["handed-back", "settled", "recorded"]);
export const isUntracked = (r: DelegateRecord | undefined): r is DelegateRecord & { state: "untracked" | "recorded" } => r?.state === "untracked" || r?.state === "recorded";

// `taken`: the one target is an item another agent already had, so the report goes on it as a comment.
export type Refused = { targets?: string[]; taken?: true };

// How a run ended, saved by a host before the core recorded it (dsh), for a later instance to record. `id`: the delegate; `end`: this end's own
// identity, so it is never applied twice; `done`: called once the record holds it.
// `recorded`: the run's end is recorded already, and only the answers `record` holds are news.
export type RawEnd = { id: string; end: string; outcome: DelegateOutcome; report?: string; reason?: string; record?: SavedDelegate; recorded?: true; done?(): void };
// An issue a delegate left open for the lead to close. `job`, else `run`, says which it is of; `where`: where that work is, for a job on another host.
export type LeftOpen = { ref: string; run: number; job?: string; ticket: boolean; where?: string };

// What a report was first posted with. Kata keeps a comment's idempotency key for 7 days and answers a repeat of the same key and body
// with the comment it has, so sending it again exactly so never posts it twice, whatever became of the first try. `after`: the finding
// the key counts from; `reply`: the comment also replies to it; `of`: a digest of the text it was made for, as an older plugin replaces a
// record's report and keeps what it does not know.
export type Sent = { ref: string; workspace: string; note?: string; after?: string; reply?: true; key: string; of: string };
// An earlier turn's answer still to be posted, as a comment of its own. `refused`: why Kata refused it for good, while its lead is still
// to be told.
// `end`: the raw end a host saved with this answer (see `RawEnd`), where there is one.
export type Entry = { text: string; sent?: Sent; refused?: string; end?: string };

// An issue a host's run plug-in made for an agent of its own. `child`: the agent shares the plan item `shares` with the agent that holds it and works `ref`, a child issue made under it
// when the agent is decided. `item`: the agent named no item, so a plan item was made from its label. `key`: the idempotency key of the create; `asked`: the create went out and its answer
// is not known yet, so the settle replays it under its key and drops what it finds.
type PluginIssue = { kind: "child" | "item"; title: string; key: string; shares?: string; phase?: string; asked?: true; marked?: true; ref?: string; closed?: true; told?: true };

// `expires` is the lead's claim deadline, which the assignment drops. Absent in a restore point saved by an earlier version.
// `children`: the open sub-items an earlier agent on the item made, which the assignment moved to this one, with the teammate each had.
export type Restore = { claimed: boolean; /** The hand back's review label was on the issue. */ review?: true; meta: Record<string, unknown>; expires?: string; children?: { ref: string; teammate: string }[] };

export interface DelegateRecord {
	id: string;
	// What messages call it, when that is not its id: a pi child's name (see childName in pi-child.ts).
	name?: string;
	// The Workflow run the agent belongs to and its place in it, when the host says (Claude Code's Workflow tool).
	run?: string;
	runAgent?: number;
	// Under `KATA_KEEP_CLAIM_EXPIRY`: the claims its commands made, on their way to the lead's claim ledger, which takes them at its next read of
	// the issue. `timed`: the lead held its issue by a timed claim when it left the session, whose ledger no longer judges this record.
	claimed?: SeenClaim[];
	timed?: true;
	// The name of the Workflow script the run belongs to, when the host knows it (Claude Code reads it from the script's `meta`).
	workflowName?: string;
	// The plan phase a `Kata task:` line of this agent's prompt makes its item under, when the host says (a Workflow's, for Claude Code).
	itemPhase?: string;
	// The plan item its `Kata task:` line made, with the phase it went under.
	madeItem?: { title: string; phase: string; ref?: string; told?: true };
	// The issue the host's run plug-in (core/workflow-runs.ts) made for this agent, read and written by that plug-in alone.
	pluginIssue?: PluginIssue;
	// The item the run plug-in is to make for it, while it may already run; cleared once it is decided, also when Kata refuses it for good. Saved, so a restart or an early exit still makes it.
	itemDue?: true;
	// The engine never ran it (its spawn was denied or failed): no item is made for it.
	neverRan?: true;
	// The record was restored with no exit of its own: its `aborted` exit is the session's end, not the agent being stopped.
	lostExit?: true;
	// Its `report` is the host's wording of how a turn ended (a stop with no answer), not the agent's own text: it is no work.
	reportSynthetic?: true;
	// Its `Kata task:` line was answered (told to the lead, or the item bound, blocked or taken), so the exit does not advise a marker line again.
	markerTold?: true;
	sessionId: string;
	// The id AgentsView lists the delegate's own session under, once the host knows it; `archived` is where it last went: the issue and the id.
	archiveId?: string;
	archived?: { ref: string; id: string };
	leadSessionId: string;
	leadTeammate: string;
	// The lead's teammate is its host default: a claim of the lead's actor with no teammate is the lead's own.
	leadImplicit?: true;
	// The lead's session inbox (`<actor>/<name>`, what it reads), when it has one: a hand-back's notice goes there, else to the lead's teammate.
	leadInbox?: string;
	teammate: string;
	// Everything the lead gave the spawn (its task, description and name), read for what it names.
	text: string;
	// The lead's text for the spawn (or the context a batch of spawns shares) asks it to leave its issue open (see asksLeaveOpen), unless one of them refuses it.
	// Set when the record is made, and by a later run whose text says the phrase (set) or negates it (cleared); `text` is not saved.
	leaveOpen?: boolean;
	// The lead's text refuses that phrase, so a delegate bound to a ticket closes it itself (see `leavesToLead`). Set and cleared with `leaveOpen`.
	mayClose?: true;
	// The jobs on another host its runs are, oldest first, when the host says. Each keeps its end until something acted on it, so a job that starts never takes the place of one still to be settled.
	jobs?: RemoteJob[];
	// What the lead has still to hear of issues left open for it to close, at most one entry for each job (else each run). An entry goes once told.
	left?: LeftOpen[];
	// Its last hand back was flagged: what is still to be told of earlier work claims no finish.
	flaggedLast?: true;
	// The run whose finished turn a teammate's session end found it idle after (see `endTeammates`).
	idleEnd?: number;
	// The lead's text for the spawn, or the context its batch shares, names a comment handle (see namesHandle), so its brief tells it to answer with a typed reply.
	// Set when the record is made, and by a later run whose text names one; a text that names none leaves it, and `text` is not saved.
	citesHandle?: true;
	// What the lead asked of it in a few words, when the host says (Claude Code's `description`, omp's, OpenCode's).
	description?: string;
	// Its line is in its automatic parent's body.
	listed?: boolean;
	parentAgentId?: string;
	// A named agent of the session's team: it goes idle between turns and wakes on a message, so a turn that ends is not an exit
	// (see settleOne).
	isTeammate?: boolean;
	// Its latest exit is a turn end while its loop holds it for something of its own (a subagent's background work): that exit is a teammate's idle,
	// so its report is posted and it keeps its issue. Set by each exit and cleared by the idle settle.
	waiting?: boolean;
	// An idle settle ran for it (a teammate's turn end, a subagent held on background work): from then on it reports like a teammate, whatever its
	// latest exit says (see `kept`).
	idled?: boolean;
	// Its `report` is a turn's (see the `reported` event): a later turn's report does not overwrite it unposted.
	keep?: boolean;
	// An exit that arrived while the idle settle of an earlier one was still posting (kept only for a delegate that idles): it takes the exit's place once that settle is done.
	queuedExit?: { outcome: DelegateOutcome; waiting?: boolean; reason?: string };
	// Why the run that exited `failed` ended, when the host knew and the run left no answer of its own: a delegate that ran a tool has it posted as its report
	// (`Failed: <reason>`); one that ran none leaves no comment, and the lead is told this once (`told`, set by the todo result that did).
	failure?: { reason: string; told?: true };
	// The folder it runs in when that is not the lead's (a spawn's own directory, a worktree): the one its kata commands are read in.
	dir?: string;
	// Where the lead's plan lives when the delegate cannot read it from the lead's session (a pi child).
	parent?: string;
	workspace?: string;
	parentLabel?: string;
	state: DelegateState;
	planRef?: string;
	ticket?: boolean;
	// Tickets its spawn cited without working them (see Reservation.context); saved, so a resumed delegate is told again.
	contextRefs?: string[];
	ref?: string;
	// How often it has been assigned an issue (see `Delegates.takes`).
	takes?: number;
	binding?: Binding;
	error?: string;
	restore?: Restore;
	// The flag its own shell commands set on its issue: a later run of this agent takes it off, as it does the hand back's.
	// `runNo`: the run that set it, so a clear of what an earlier run left does not take one of the current run.
	leftFlag?: { attention?: string; message?: string; runNo?: number };
	// Which run of it is the current one (its first is 0, or none), and the latest one whose end the host reported (see `HostDelegates.begins`).
	runNo?: number;
	endedRun?: number;
	// What a follow-up's clear took off a question the run had asked again, until it is written back: the flag it lowered, and whether it removed the message.
	owedFlag?: { attention?: string; message?: true };
	ranTool?: boolean;
	// The latest run that used a tool, and the latest that began after an end (not after an idle turn, which the same work goes on from): `ranTool` is an earlier run's while `toolRun` is below it.
	toolRun?: number;
	followRun?: number;
	exited?: DelegateOutcome;
	// Its latest report (its last assistant text, or what it yielded), posted for a delegate that left no comment of its own.
	report?: string;
	// The raw end a host saved with `report`, where there is one; `end` below can be an earlier run's.
	reportEnd?: string;
	// What the post of `report` was sent with, once one began.
	sent?: Sent;
	// Earlier turns' answers still to be posted, oldest first; each goes ahead of the run's own report.
	earlier?: Entry[];
	// This run answered in a turn whose report has since given way: it did work, though its current report may be none.
	answered?: true;
	// The ends (see `reportEnd`) of a pi child whose answers Kata took: their files may still be there for the lead. At most one id
	// for each of the child's runs, which its transcript outgrows by far, so none is dropped.
	landed?: string[];
	// Only read from a saved state: an earlier release kept the answers still to be posted as one text.
	held?: string;
	// The settle of its exit posted `report`: a run that goes on does not post it again.
	posted?: true;
	// The last saved raw end (see `RawEnd`) that was recorded on it.
	end?: string;
	// The comment that holds its latest finding (see `findingHandle`), named to the lead once (`told`). `ref`: the issue it is on,
	// `outcome`: how the run that left it ended. A later report replaces it, and so is told again.
	// `key` and `after`: the idempotency key of the report that posted it and the handle that report replied to, so a retry of that post replies to the same one.
	finding?: { uid: string; handle: string; ref: string; outcome: DelegateOutcome; closed?: true; told?: true; key?: string; after?: string };
	// Tickets it marked done in its todo list that it was not assigned, so they stay open for the lead to close; `delegateTold` and `leadTold`: each side is told once.
	doneTickets?: { ref: string; content: string; delegateTold?: true; leadTold?: true }[];
	// It ran again after an earlier run ended: its report is posted even when it commented before, and a closed issue is no error.
	followUp?: boolean;
	// The marks a follow-up's first tool takes off are still to be taken off.
	unmarkDue?: boolean;
	// The plan parent its report went on, from the first post on (an untracked delegate only); a later run's report goes on it too.
	reportedOn?: { ref: string; workspace: string };
	// The issue of the blocked item its task named, which it did not take: its first report goes there, not on the plan parent, and becomes `reportedOn`.
	blockedOn?: { ref: string; workspace: string };
	// A follow-up to an item that waits (blocked, or done but for its PR's merge) writes nothing on it: that run is untracked and its report is a comment there.
	waitsOn?: { ref: string; workspace: string };
	// A pi child whose spawn the rules refused: untracked, and its run is not recorded on the plan parent. Its report goes on the targets it named,
	// or nowhere for a conflict.
	refused?: Refused;
	// Set when the spawn's text was read against a plan with items and named none of them or a ticket (not for a refusal, a blank text, or an event that made it untracked):
	// `match` is the open item the text most resembles, found while the text was at hand; the lead is told once (`told`).
	// `parent`: the text marked the session's plan parent as its task (see `parentNamed`); it is no match and the lead's line says so.
	unnamed?: { match?: Resemblance; told?: true; parent?: true };
	// The spawn's text marked the plan parent as its task, which cannot be delegated: its brief names the parent as read-only. `ref` and `auto` are read when it was marked;
	// `namedParent` reads the parent as it is now and drops the mark once the plan moved to another parent.
	parentNamed?: { ref: string; auto: boolean };
}

// A record as the lead saves it (in its snapshot while unfinished, in its own finished entry once finished). A prompt is only read to
// decide an assignment, which a restored record never does, so it is left out; a finished record also leaves out what its next run starts without.
export type SavedDelegate = Omit<DelegateRecord, "text">;

// What a later run of a finished delegate goes on with: the issue it was assigned, or the issue its report went on (the plan parent, or the blocked item it named). A
// finished record without either has nothing in Kata to resume, so it is not saved, unless the lead is still owed its line (see `saved`), and a later run starts a new record.
export const resumable = (r: SavedDelegate): boolean => !!((r.ref && r.binding) || r.reportedOn || r.blockedOn);

// A record with no assignment that exited with a report not posted yet (no `reportedOn`: Kata, or the lead's plan parent, was not available when it stopped): the report waits in the record, which a later bind posts.
const unposted = (r: Pick<DelegateRecord, "state" | "exited" | "report" | "earlier" | "reportedOn" | "refused">): boolean => (r.state === "untracked" || r.state === "failed" || r.state === "started") && !!r.exited && !r.reportedOn && (!r.refused || !!r.refused.targets?.length) && !!(r.report || owesPost(r));

// An answer still to be sent. A refused one only waits for its lead to be told, which keeps no session for itself: it is told when that
// session comes back while something else holds it, and goes with it when it is pruned.
const owesPost = (r: Pick<DelegateRecord, "earlier">) => !!r.earlier?.some(e => !e.refused);
// Ended jobs no settle went by, still to be noted on the issue, of a finished record.
const owesEnd = (r: Pick<DelegateRecord, "state" | "jobs">) => FINAL.has(r.state) && !!r.jobs?.some(job => job.end && !job.done);
// Whether a record still has something to write to Kata, finished or not.
export const owesWork = (r: Pick<DelegateRecord, "state" | "exited" | "binding" | "report" | "earlier" | "reportedOn" | "refused" | "jobs">): boolean =>
	owesPost(r) || owesEnd(r) || !FINAL.has(r.state) && !!(r.binding || r.reportedOn || unposted(r));

// What the lead saves of one record: nothing when it has nothing to resume. An untracked line not told yet outlives a record with nothing to resume.
export const savedForm = ({ text: _text, ...r }: DelegateRecord): SavedDelegate[] => {
	const owesLine = (!!r.unnamed && !r.unnamed.told) || (!!r.failure && !r.failure.told && !r.ranTool) || !!r.left?.length;
	// `earlier`: answers still to be posted, on a record whose exit was taken back or whose post failed.
	if (!FINAL.has(r.state)) return owesWork(r) || r.earlier || r.itemDue || owesLine ? [r] : [];
	const { report: _report, reportEnd: _reportEnd, sent: _sent, restore: _restore, error: _error, ...ended } = r;
	return resumable(r) || owesLine || r.earlier ? [ended] : [];
};

// A record as a host carries it beside a saved end, so the end is recorded also where the lead saved nothing of it.
export const carried = (stored: StoredDelegate): SavedDelegate => { const { text: _text, ...r } = stored as DelegateRecord; return r; };
// An unfinished record the lead saves nothing of, for a host whose runs outlive the instance that holds them.
export const unsavedRun = (stored: StoredDelegate): SavedDelegate | undefined =>
	!FINAL.has((stored as DelegateRecord).state) && !savedForm(stored as DelegateRecord).length ? carried(stored) : undefined;

// A Workflow agent with no label goes by its place in the run, which is also the title of an item made for it.
export const nameOf = (r: Pick<DelegateRecord, "id" | "name" | "runAgent">) => r.name || (r.runAgent === undefined ? r.id : `Workflow agent ${r.runAgent}`);
export const idles = (r: Pick<DelegateRecord, "isTeammate" | "waiting">) => !!r.isTeammate || !!r.waiting;
// A delegate that reports like a teammate: it has gone idle, so its issue may close while it goes on, and a later turn's report is no news
// once that turn left a comment of its own or the issue is closed.
export const kept = (r: Pick<DelegateRecord, "isTeammate" | "idled">) => !!r.isTeammate || !!r.idled;
export const refOf = (r: Pick<DelegateRecord, "ref" | "planRef">) => r.ref ?? r.planRef;
// Whether it works a real ticket. A child issue the plugin made for a Workflow agent is part of the plan, though its record says `ticket`.
export const onTicket = (r: Pick<DelegateRecord, "ticket" | "pluginIssue">) => !!r.ticket && !r.pluginIssue;
// Whether the delegate leaves its issue open and its lead's side closes it: its lead said so, it works a ticket (whose review and merge are still to come), or
// it runs on another host, whose Kata is not this one.
export const leavesToLead = (r: Pick<DelegateRecord, "leaveOpen" | "mayClose" | "jobs" | "ticket" | "pluginIssue">) => !!r.jobs?.length || !!r.leaveOpen || (onTicket(r) && !r.mayClose);

export type Resemblance = { title: string; ref?: string };

// What a host that moves records between threads or processes needs of one: where it belongs and how far it got.
// `ended`: it exited and does not idle, so it runs again only when woken; `settled`: its exit is settled and nothing more is written to it;
// `left`: the tickets its agent marked done without being assigned them (see `Delegates.noteLeftTicket`).
// `remote`: it runs on another host.
export function describe(stored: StoredDelegate): { id: string; sessionId: string; leadSessionId: string; ended: boolean; settled: boolean; remote: boolean; left: readonly { ref: string; content: string; delegateTold?: true }[]; flag?: { ref: string; attention?: string; message?: string } } {
	const r = stored as DelegateRecord;
	return { id: r.id, sessionId: r.sessionId, leadSessionId: r.leadSessionId, ended: !!r.exited && !idles(r), settled: !!r.exited && FINAL.has(r.state), remote: !!r.jobs?.length, left: r.doneTickets ?? [], ...(r.leftFlag && r.ref ? { flag: { ref: r.ref, ...r.leftFlag } } : {}) };
}
