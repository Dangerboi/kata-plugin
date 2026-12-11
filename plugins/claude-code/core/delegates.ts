// Generated from core/delegates.ts; edit there.
import type { HeldMark } from "./settlement";
import { taskMarker, untrackedMarker, namesHandle, asksLeaveOpen, refusesLeaveOpen, ATTENTION_VALUES, closedTaskStatus, delegateKeys, digest, doneCloseArgs, handBackAttention, handBackNotice, hasLabel, heldBySession, heldMessage, isHandBackAttention, isHandBackNotice, itemTicket, META, NEEDS_REVIEW, OPEN, REPORT_HEADING, exitNoteBody, reviewLabelArgs, sessionParentKeys, swept, tasksOf, teammateOf, ownWriteLanded, TITLE_MAX, type Binding, type KataIssue, type KataShow, type OwnedOptions, type Plan, type Task } from "./model";
import { closeHeldAgentLine, closeHeldLine, autoCloseHeldLine, autoCloseStuckLine, runCapLine, markerClosedLine, markerWaitingLine, markerLocalLine, markerNoPlanLine, markerRemovedLine, markerTakenLine, todoNoticeLine, unresolvedRefLine, type ToolWording } from "./wording";
import { escapeRegExp, FULL_ID_REF, citesIssue, hasRef, issuePattern, projectOf, qualifiedRefs, sameRef, shortIdOf, wholeRef } from "./refs";
import { isKataCode, isUnusable, KataError, type Job, type Kata } from "./kata-cli";
import { namesPlanParent } from "./plan-parent";
import { slotAddress, toSlot } from "./inbox";
import { kataWait, LIMITS } from "./limits";
import { messageOf } from "./platform";

// The delegate lifecycle, shared by every host: an omp or OpenCode lead and the pi child (see GLOSSARY.md: Delegate,
// Assignment, Untracked delegate, Hand back, Report). Adapters translate host events into DelegateEvents;
// everything Kata-side that follows (what a spawn works, the assignment's writes, settling, rollback, hand back, untracked runs)
// lives here.

// ------------------------------------------------------------------ what a spawn works

// The plan item's own words: a ticket item's action without its ticket prefix, else its text.
const itemTitle = (t: Pick<Task, "content">): string => itemTicket(t.content)?.action ?? t.content;
// Whether the text quotes the title whole.
const quotesTitle = (text: string, title: string): boolean =>
	new RegExp(`["'\`\u201c\u2018]\\s*${escapeRegExp(title.trim())}\\s*["'\`\u201d\u2019]`, "i").test(text);
// Whether the text marks what `pattern` matches as the work: right after `task` or `plan item` with a required `:` or `=`; markdown emphasis or code marks may wrap the marker and the ref.
const marks = (text: string, pattern: string): boolean => new RegExp(`(?<![a-z0-9])(?:task|plan item)(?![a-z0-9])[*_\`]*\\s*[:=][*_\`\\s]*${pattern}`, "iu").test(text);
// Whether the text marks exactly this ref as the work.
const marksRef = (text: string, ref: string): boolean => marks(text, wholeRef(ref).source);
// Whether the text marks the ref as the work, written as itself or as the full id of the same issue.
const marksIssue = (text: string, ref: string): boolean => marks(text, issuePattern(ref));
// Whether the text puts `ref` in the task's position: marked as the task, or the ticket prefix of the first line.
export function taskPosition(text: string, ref: string): boolean {
	if (marksIssue(text, ref)) return true;
	const first = text.split("\n").find(line => line.trim());
	const lead = first === undefined ? undefined : itemTicket(first);
	return !!lead && sameRef(lead.ref, ref);
}
// Whether `ref` and `key` are one issue written two ways: one with the full 26-character id, the other with its short id, the tail of it.
const namesIssue = (ref: string, key: string): boolean => {
	if (projectOf(ref) !== projectOf(key)) return false;
	const [full, short] = FULL_ID_REF.test(ref) ? [ref, key] : [key, ref];
	return FULL_ID_REF.test(full) && shortIdOf(full).toLowerCase().endsWith(shortIdOf(short).toLowerCase());
};
// Whether `ref` is `key` itself or the same issue written with its full id.
const isIssue = (ref: string, key: string): boolean => ref === key || namesIssue(ref, key);
// Whether `ref` is the plan parent, short or written with its full id.
const isParent = (ref: string | undefined, parent: string | undefined): boolean => !!ref && !!parent && isIssue(ref, parent);
// Whether the text names the task by its short id after a marker (or `#`).
const namesShortId = (text: string, t: Task): boolean =>
	new RegExp(`(?:\\b(?:issue|kata|ref|task)\\b\\s*[:=]?\\s*|(?<![\\w.-])#)${escapeRegExp(shortIdOf(t.ref))}(?![\\w-])`, "i").test(text);

// Whether the text names the title: it is the whole text, or quoted in it, or (three or more words) stands in it whole.
export function namesTitle(text: string, title: string): boolean {
	const phrase = escapeRegExp(title.trim());
	if (text.trim().toLowerCase() === title.trim().toLowerCase()) return true;
	if (quotesTitle(text, title)) return true;
	return title.trim().split(/\s+/).length >= 3 && new RegExp(`(?<![\\w])${phrase}(?![\\w])`, "i").test(text);
}

// The open tasks a text names: title (case-insensitive, whole words; a one- or
// two-word title only quoted or as the whole text), qualified ref, short id
// after a marker, since a bare id can be an ordinary word ("test"), or for a
// ticket item its ticket's qualified ref, unless that ticket is the plan
// `parent`, which is no work target. A title inside a longer title the text
// names yields to the longer one; a task named only by a ref shadows nothing.
export function namedTasks(tasks: Task[], text: string, parent?: string, former?: ReadonlySet<string>): Task[] {
	const titled = (title: string) => namesTitle(text, title);
	const cited = (ref: string) => citesIssue(text, ref);
	const named = tasks.filter(t => OPEN.has(t.status) && !isParent(t.ticket, parent) && !(t.ticket && former?.has(t.ticket)) && (titled(t.content) || (!!t.ticket && quotesTitle(text, itemTitle(t))) || cited(t.ref) || (!!t.ticket && cited(t.ticket)) ||
		namesShortId(text, t)));
	const byTitle = named.filter(t => titled(t.content));
	return named.filter(t => !byTitle.some(other => other !== t && other.content.length > t.content.length && other.content.toLowerCase().includes(t.content.toLowerCase())));
}

// Everything a delegation prompt names: plan tasks, and qualified refs that are
// no plan item (the plan parent itself is no work target). Only refs of the
// registered `projects` are tickets; any other look-alike is text.
export function namedTargets(tasks: Task[], text: string, projects: ReadonlySet<string>, parent?: string, former?: ReadonlySet<string>): { tasks: Task[]; tickets: string[] } {
	return { tasks: namedTasks(tasks, text, parent, former), tickets: qualifiedRefs(text, projects).filter(ref => !isParent(ref, parent) && !former?.has(ref) && !tasks.some(t => isIssue(ref, t.ref) || (OPEN.has(t.status) && !!t.ticket && isIssue(ref, t.ticket)))) };
}

// Why a spawn cannot be delegated as it is. `targets`: the tickets and plan items it named, when it named more than one.
export class Refusal extends Error {
	constructor(message: string, readonly targets?: string[], readonly missing?: string) { super(message); }
}

// What a spawn works. No `ref`: nothing, so its delegate is untracked. `blocked`: the spawn named a blocked item, which is not claimed, started or moved,
// so its delegate is untracked and reports on that item's issue (its ticket for a ticket item); `workspace` is where that issue lives, set by whoever
// read the plan. `ticket`: `ref` is a ticket (one outside the plan, or
// a ticket item's), which its delegate closes whole. `title` names that work: the plan item's text without a ticket prefix,
// or the title of a ticket outside the plan.
// `context`: tickets the spawn's text cites without working them; its delegate is told to read them only.
// `childOf`: the spawn names an item another agent of its own Workflow run holds, so it gets a child issue of its own under that item (made when its delegate is decided); `title` is the item's.
// `run`: the Workflow run of the spawn that reserved `ref`, so a later spawn of that run can tell the holder is one of its own.
export type Reservation = { ref?: string; ticket?: boolean; title?: string; context?: string[]; blocked?: { ref: string; workspace?: string }; childOf?: string; run?: string };
// What is held: each ref a delegate or a reservation works, with the Workflow run of its holder (none for an agent that is not one).
export type Held = ReadonlyMap<string, string | undefined>;
const ALREADY = (what: string, ref: string, wording: ToolWording) => `${what} ${ref} is already delegated. Wait for the agent that holds it, ${wording.ownItem ? `name another open item, or ${wording.ownItem}` : "or name another open item"}.`;
// `wait`: the spawn names a task of a local plan, which has no issue until the plan is replayed.
type Resolved = Reservation & { wait?: true };

const THE_TASK = "The task";

// The one decision of what a spawn's text works in a plan, for check() and for a delegate that starts with nothing reserved.
// `spawn` is how a refusal calls the spawn; its advice is in the words of the host's todo tool.
export function resolveSpawn(text: string, plan: Pick<Plan, "tasks" | "parent" | "local"> & { former?: ReadonlySet<string> }, taken: Held, projects: ReadonlySet<string>, spawn: string, wording: ToolWording, ignore: ReadonlySet<string> = new Set(), run?: string): Resolved {
	let { tasks: named, tickets: others } = namedTargets(plan.tasks, text, projects, plan.parent, plan.former);
	if (ignore.size) others = others.filter(ref => !ignore.has(ref));
	// An explicit target is an item quoted by its title or a ref marked as the work. With exactly one, a ref that is only cited is context.
	const explicit = new Set([
		...named.filter(t => quotesTitle(text, t.content) || quotesTitle(text, itemTitle(t)) || marksIssue(text, t.ref) || (!!t.ticket && marksIssue(text, t.ticket))).map(t => t.ticket ?? t.ref),
		...others.filter(ref => marksRef(text, ref)),
	]);
	if (explicit.size === 1) {
		const [key] = explicit;
		named = named.filter(t => (t.ticket ?? t.ref) === key || namesTitle(text, t.content) || namesShortId(text, t));
		others = others.filter(ref => ref === key);
	}
	const targets = [...new Set([...named.map(t => t.ticket ?? t.ref), ...others])];
	if (targets.length > 1) throw new Refusal(`${spawn} names more than one ticket or plan item (${targets.join(", ")}). Name one ticket per task and split the work across tasks. To work one and cite the others for reading, quote the one item's exact title or write "task: <ref>"; the other refs are then context only.`, targets);
	const contextOf = (key: string): { context?: string[] } => {
		const context = qualifiedRefs(text, projects).filter(ref => !isIssue(ref, key) && !ignore.has(ref));
		return context.length ? { context } : {};
	};
	const ticket = others[0] ?? named[0]?.ticket;
	if (!ticket) {
		// At most one plain task is named here (two would be two targets).
		const task = named[0];
		if (!task) return {};
		// An agent of the holder's own Workflow run works a child issue of the item instead.
		// A blocked item takes no one: its agent runs untracked and reports on it.
		if (!task.holder && run !== undefined && taken.get(task.ref) === run) return task.status === "blocked" ? (plan.local ? {} : { blocked: { ref: task.ref } }) : { childOf: task.ref, title: task.content, ...contextOf(task.ref) };
		if (taken.has(task.ref) || task.delegated) throw new Refusal(ALREADY("Plan task", task.ref, wording));
		if (task.holder) throw new Refusal(`${heldMessage(task.ref, task.holder)}; take it over first (${wording.takeOverFirst}).`);
		if (task.status === "blocked") return plan.local ? {} : { blocked: { ref: task.ref } };
		return plan.local ? { wait: true, ...contextOf(task.ref) } : { ref: task.ref, title: task.content, ...contextOf(task.ref) };
	}
	// Items naming one ticket share its ref, so the delegated one is the item whose text the prompt quotes,
	// or the one item named (by title or by the ticket's ref).
	const item = named.find(t => text.toLowerCase().includes(t.content.toLowerCase())) ?? (named.length === 1 ? named[0] : undefined);
	// A ticket item's second agent of the holder's own Workflow run works a child issue of the ticket, which closes only itself; a ticket outside the plan is not shared.
	if (taken.has(ticket) && !others[0] && item && run !== undefined && taken.get(ticket) === run) return item.status === "blocked" ? { blocked: { ref: ticket } } : { childOf: ticket, title: itemTicket(item.content)?.action ?? item.content, ...contextOf(ticket) };
	if (taken.has(ticket)) throw new Refusal(ALREADY("Ticket", ticket, wording));
	// The delegate closes the whole ticket, which would strand the lead's other open items on it.
	const siblings = plan.tasks.filter(t => t !== item && t.ticket === ticket && OPEN.has(t.status));
	if (siblings.length) throw new Refusal(`${spawn} would delegate ${ticket}, but other open plan items name it (${siblings.map(t => `"${t.content}"`).join(", ")}). A delegate closes its whole ticket. Delegate the ticket only when no other open item names it, or plan the work as child issues (${wording.planUnder(ticket)}) and delegate one of those.`);
	if (item?.status === "blocked") return { blocked: { ref: ticket } };
	return { ref: ticket, ticket: true, title: item && (itemTicket(item.content)?.action ?? item.content), ...contextOf(ticket) };
}

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

// The plan item a spawn's text most resembles, for the lead's advice when the text named none: each eligible open item scores the words (lowercase letters and digits,
// three or more) of its title that the text has. The best wins only with at least two such words, at least two thirds of its title's (a long prompt shares a couple of words with
// any short title by chance, and a wrong item is worse than none), and a score strictly above every other item's.
// `ref` is the ticket for a ticket item, else the task's own; none for a local plan, whose items have no issue yet. Advice only: nothing is bound to it.
export type Resemblance = { title: string; ref?: string };
export function resemblingItem(tasks: readonly Task[], text: string, { skip, local }: { skip?: (t: Task) => boolean; local?: boolean } = {}): Resemblance | undefined {
	const have = wordsOf(text);
	let best: { task: Task; score: number; size: number } | undefined, runnerUp = 0;
	for (const task of tasks) {
		if (!OPEN.has(task.status) || skip?.(task)) continue;
		const title = wordsOf(itemTitle(task));
		const score = [...title].filter(word => have.has(word)).length;
		if (!best || score > best.score) { if (best) runnerUp = best.score; best = { task, score, size: title.size }; }
		else if (score > runnerUp) runnerUp = score;
	}
	if (!best || best.score < 2 || best.score * 3 < best.size * 2 || best.score <= runnerUp) return undefined;
	return { title: itemTitle(best.task), ...(local ? {} : { ref: best.task.ticket ?? best.task.ref }) };
}
// Whether the item `match` named is still open in `tasks`.
export const resemblanceOpen = (tasks: readonly Task[], match: Resemblance): boolean =>
	tasks.some(t => OPEN.has(t.status) && (match.ref ? (t.ticket ?? t.ref) === match.ref : itemTitle(t) === match.title));

// ------------------------------------------------------------------ interface

// What a host adds to the lifecycle's metadata. `status`: the key its delegates' observed run state is written under (running at
// assignment, the exit outcome at settle and return). `parentAgent`: the key their parent agent id is written under at assignment.
// `alsoHeldBy`: other hosts' subagent-id keys that also mark an issue as held, since both can run side by side.
export type DelegateHost = { status?: string; parentAgent?: string; alsoHeldBy?: readonly string[] };

// A delegate's teammate. The salt (a session id) keeps reused agent names distinct across sessions.
// A teammate is lowercase letters, digits and `._-`, starting with a letter or digit, at most TEAMMATE_LENGTH characters.
const TEAMMATE_LENGTH = 64, SALT_LENGTH = 6;
export const TEAMMATE = new RegExp(`^[a-z0-9][a-z0-9._-]{0,${TEAMMATE_LENGTH - 1}}$`);
export function teammateFor(id: string, salt?: string, name?: string): string {
	const base = (name || id).toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "") || "agent";
	return `${base.slice(0, TEAMMATE_LENGTH - 1 - SALT_LENGTH)}-${digest(salt ? `${salt}:${id}` : id).slice(0, SALT_LENGTH)}`;
}

type Posted = { uid: string | undefined; key: string; after: string | undefined };
export type DelegateOutcome = "completed" | "failed" | "aborted" | "ended";
// untracked: no assignment (it named nothing, or the rules refused it), the lead tracks its work. recorded: a delegate that
// exited with no issue (untracked, or never decided) and was settled: its report went on the plan parent or its targets, or it
// had none to record (see settleUntracked).
type DelegateState = "started" | "assigned" | "failed" | "untracked" | "handed-back" | "settled" | "recorded";
export const FINAL: ReadonlySet<DelegateState> = new Set(["handed-back", "settled", "recorded"]);
export const isUntracked = (r: DelegateRecord | undefined): r is DelegateRecord & { state: "untracked" | "recorded" } => r?.state === "untracked" || r?.state === "recorded";

export type Refused = Pick<Refusal, "targets">;

// The issue's state before the assignment wrote anything; rollback puts back the claim, the metadata and the lead's claim deadline.
// `expires` is the lead's claim deadline: the assignment drops it, so a rollback re-times the claim from it. Absent in a restore point saved by an earlier version.
type Restore = { claimed: boolean; meta: Record<string, unknown>; expires?: string };

export interface DelegateRecord {
	id: string;
	// What messages call it, when that is not its id: a pi child's name (see childName in pi-child.ts).
	name?: string;
	// The Workflow run the agent belongs to and its place in it, when the host says (Claude Code's Workflow tool).
	run?: string;
	runAgent?: number;
	// The name of the Workflow script the run belongs to, when the host knows it (Claude Code reads it from the script's `meta`).
	workflowName?: string;
	// The item this Workflow agent shares with the agent of its run that holds it: it works `ref`, a child issue made under `item` (named `title`) when it is decided;
	// `told` is set by the todo result that told the lead.
	childOf?: { item: string; title: string; ref?: string; told?: boolean; closed?: boolean; asked?: true };
	// The plan phase a `Kata task:` line of this agent's prompt makes its item under, when the host says (a Workflow's, for Claude Code).
	itemPhase?: string;
	// The plan item its `Kata task:` line made, with the phase it went under; `told` is set by the todo result that told the lead.
	madeItem?: { title: string; phase: string; ref?: string; told?: boolean };
	// `madeItem` was made from the agent's own label, not a `Kata task:` line: the plugin settles it at the agent's exit (its report, then a close as done or a hand back as blocked),
	// and the agent is not told of the issue.
	autoItem?: true;
	// The create of that item went out and its answer is not known yet: the settle replays it under its key and drops what it finds.
	autoAsked?: { title: string; phase?: string; key: string };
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
	// The lead's session inbox (`<actor>/<name>`, what it reads), when it has one: a hand-back's notice goes there, else to the lead's teammate.
	leadInbox?: string;
	teammate: string;
	// Everything the lead gave the spawn (its task, description and name), read for what it names.
	text: string;
	// The lead's text for the spawn (or the context a batch of spawns shares) asks it to leave its issue open (see asksLeaveOpen), unless one of them refuses it.
	// Set when the record is made, and by a later run whose text says the phrase (set) or negates it (cleared); `text` is not saved.
	leaveOpen?: boolean;
	// The lead's text for the spawn, or the context its batch shares, names a comment handle (see namesHandle), so its brief tells it to answer with a typed reply.
	// Set when the record is made, and by a later run whose text names one; a text that names none leaves it, and `text` is not saved.
	citesHandle?: true;
	// What the lead asked of it in a few words, when the host says (Claude Code's `description`, omp's, OpenCode's).
	description?: string;
	// Its line is in its automatic parent's body.
	listed?: boolean;
	// The kind of agent the host started it as (omp's agent name, OpenCode's subagent `agent`), when the host says.
	agent?: string;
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
	failure?: { reason: string; told?: boolean };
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
	binding?: Binding;
	error?: string;
	restore?: Restore;
	ranTool?: boolean;
	exited?: DelegateOutcome;
	// Its latest report (its last assistant text, or what it yielded), posted for a delegate that left no comment of its own.
	report?: string;
	// The report of an earlier turn whose post failed; it goes ahead of the next exit's report.
	held?: string;
	// The comment that holds its latest finding (see `findingHandle`), named to the lead once: `told` is set by the todo result that did. `ref`: the issue it is on,
	// `outcome`: how the run that left it ended. A later report replaces it, and so is told again.
	// `key` and `after`: the idempotency key of the report that posted it and the handle that report replied to, so a retry of that post replies to the same one.
	finding?: { uid: string; handle: string; ref: string; outcome: DelegateOutcome; told?: boolean; key?: string; after?: string };
	// Tickets it marked done in its todo list that it was not assigned, so they stay open for the lead to close; `delegateTold` and `leadTold`: the todo result that told each side.
	doneTickets?: { ref: string; content: string; delegateTold?: boolean; leadTold?: boolean }[];
	// It ran again after an earlier run ended: its report is posted even when it commented before, and a closed issue is no error.
	followUp?: boolean;
	// The plan parent its report went on, from the first post on (an untracked delegate only); a later run's report goes on it too.
	reportedOn?: { ref: string; workspace: string };
	// The issue of the blocked item its task named, which it did not take: its first report goes there, not on the plan parent, and becomes `reportedOn`.
	blockedOn?: { ref: string; workspace: string };
	// A pi child whose spawn the rules refused: untracked, and its run is not recorded on the plan parent. Its report goes on the targets it named,
	// or nowhere for a conflict.
	refused?: Refused;
	// Set when the spawn's text was read against a plan with items and named none of them or a ticket (not for a refusal, a blank text, or an event that made it untracked):
	// `match` is the open item the text most resembles, found while the text was at hand; `told` is set by the todo result that told the lead, or by the host at the spawn (see `untrackedAtSpawn`).
	// `parent`: the text marked the session's plan parent as its task (see `parentNamed`); it is no match and the lead's line says so.
	unnamed?: { match?: Resemblance; told?: boolean; parent?: true };
	// The spawn's text marked the plan parent as its task, which cannot be delegated: its brief names the parent as read-only. `ref` and `auto` are read when it was marked;
	// `namedParent` reads the parent as it is now and drops the mark once the plan moved to another parent.
	parentNamed?: { ref: string; auto: boolean };
}

// A record as the lead saves it (in its snapshot while unfinished, in its own finished entry once finished). A prompt is only read to
// decide an assignment, which a restored record never does, so it is left out; a finished record also leaves out what its next run starts without.
export type SavedDelegate = Omit<DelegateRecord, "text">;

// What a later run of a finished delegate goes on with: the issue it was assigned, or the issue its report went on (the plan parent, or the blocked item it named). A
// finished record without either has nothing in Kata to resume, so it is not saved, unless the lead is still owed its line (see `saved`), and a later run starts a new record.
const resumable = (r: SavedDelegate): boolean => !!((r.ref && r.binding) || r.reportedOn || r.blockedOn);

// Who found the issue closed: the lead (with its teammate and the sessions it counts as its own), or a delegate, as when it closes its ticket.
export type TidyBy = { by: "lead"; teammate: string; sessions: readonly string[] } | { by: "delegate" };

// Whether a spawn's text, or the context a batch of spawns shares, asks the delegate to leave its issue open.
// Refusing wins: a spawn's own text that negates the phrase overrides a batch context that asks, and the reverse.
const refusesOpen = ({ text, context }: { text: string; context?: string }) => refusesLeaveOpen(text) || refusesLeaveOpen(context ?? "");
const leavesOpen = (spawn: { text: string; context?: string }) => !refusesOpen(spawn) && (asksLeaveOpen(spawn.text) || asksLeaveOpen(spawn.context ?? ""));

// The teammates of a lead session's delegates, started and not yet forgotten.
export const delegateTeammates = (store: Pick<DelegateStore, "records">, lead: string): string[] => store.records(lead).filter(r => r.leadSessionId === lead).map(r => r.teammate);

export const nameOf = (r: Pick<DelegateRecord, "id" | "name">) => r.name || r.id;
// A delegate whose latest turn end is no exit: a teammate idles between messages, a subagent waits on its own background work.
const idles = (r: Pick<DelegateRecord, "isTeammate" | "waiting">) => !!r.isTeammate || !!r.waiting;
// A delegate that reports like a teammate: it has gone idle, so its issue may close while it goes on, and a later turn's report is no news
// once that turn left a comment of its own or the issue is closed.
const kept = (r: Pick<DelegateRecord, "isTeammate" | "idled">) => !!r.isTeammate || !!r.idled;

export type DelegateEvent =
	// A run of the delegate began. Its first makes its record; `call` and `index` say which spawn of which checked call it is
	// (see Delegates.check), and what that spawn reserved is the record's. `untracked`: it is never matched and works no issue.
	// A later one (a follow-up, a revival, a resumed child) goes on with the record there is: its issue when that is still open
	// (a closed one is never reopened and only takes the run's report as a comment), or the plan parent its report went on.
	| { type: "started"; id: string; sessionId: string; archiveId?: string; leadSessionId: string; leadTeammate: string; leadInbox?: string; teammate: string; text: string; context?: string; agent?: string;
		name?: string; description?: string; parentAgentId?: string; isTeammate?: boolean; dir?: string; parent?: string; workspace?: string; parentLabel?: string; call?: string; index?: number; run?: string; runAgent?: number; workflowName?: string; itemPhase?: string; untracked?: boolean; refused?: Refused }
	// The id AgentsView lists the delegate's own session under became known, or changed.
	| { type: "archived"; id: string; archiveId: string }
	// The delegate ran a tool: blocks rollback at exit.
	| { type: "ranTool"; id: string }
	// Its next prompt or todo call: retries a failed assignment.
	| { type: "nextUse"; id: string }
	// What it reported last, superseding an earlier report.
	// `turn`: the report of one turn of a delegate that may go on (a subagent's turn end is decided a moment later): an earlier turn's report that was
	// not posted yet is kept in `held`, ahead of this one, instead of being overwritten.
	| { type: "reported"; id: string; text: string; turn?: boolean; synthetic?: boolean }
	// `reason`: why a run that ended `failed` with no answer did (the host's own words, else its code).
	| { type: "exited"; id: string; outcome: DelegateOutcome; waiting?: boolean; reason?: string };
type DelegateStart = Omit<Extract<DelegateEvent, { type: "started" }>, "type" | "leadTeammate" | "teammate">;

export type DelegateAssignment = { ref: string; workspace: string; teammate: string; binding: Binding; leaveOpen?: boolean };

export interface DelegateStore {
	// The records of the live lead session; with `lead`, those of that lead session, which a host that keeps records per session
	// needs once the live session has moved on. A store may return more than `lead`'s: the caller filters by `leadSessionId`.
	records(lead?: string): DelegateRecord[];
	get(id: string): DelegateRecord | undefined;
	put(record: DelegateRecord): void;
	of(ctx: any): DelegateRecord | undefined;
}
// A store over records a host keeps in memory, by id; `of` finds the record of the delegate running in a context. `put` is the
// host's own way to keep a record (to persist it, or to wake what waits for it); by default the record goes into `records()`.
export const recordStore = (records: (lead?: string) => Map<string, DelegateRecord>, of: (ctx: any) => DelegateRecord | undefined, put: (record: DelegateRecord) => void = record => { records().set(record.id, record); }): DelegateStore => ({
	records: lead => [...records(lead).values()],
	get: id => records().get(id),
	put,
	of,
});

interface DelegatesEnv {
	namespace: string;
	host: DelegateHost;
	clock(): number;
	wording: ToolWording;
	// Queues a one-time line for the lead's next todo result. `lead`: the spawn's lead session, when known; a core that is not that session's (a pi
	// child's own) tells nothing, since its lead never reads the line. `keep`: queued even while the plan is local.
	tell(key: string, line: string, lead?: string, keep?: boolean): void;
	store: DelegateStore;
	// Saves the lead's snapshot: called after every change to a record, so a cleanup the process never finished survives it.
	persist(job: Job): void;
	kata: Pick<Kata, "run" | "show" | "projectNames">;
	// Kata's own `KATA_HTTP_TIMEOUT`, when set.
	httpTimeout(): string | undefined;
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	work(job: Job, ref: string, key: string, value: string | boolean | undefined, cwd: string, expected: KataIssue): Promise<KataIssue>;
	clearExpiryFlag(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue>;
	// Queues `fn` as one job of the core. Called with the job of the code that queues it, a job queued inside a batch joins it.
	serial<T>(fn: (job: Job) => Promise<T>, within: Job): Promise<T>;
	plan(): Plan;
	// The refs the plan parent had before `kata move`.
	parentAliases(): ReadonlySet<string>;
	// The session this core serves.
	sessionId(): string | undefined;
	patchItem(ref: string, issue?: KataIssue): void;
	load(job: Job, cwd: string): Promise<unknown>;
	drain(job: Job): Promise<void>;
	cwd(): string;
	teammate(): string;
	// The lead's session inbox address, when it has one.
	inbox(): string | undefined;
	// The address the plugin derived for the lead's session, once it has one: a delegate started before it landed hands back to it.
	derivedInbox(): string | undefined;
	// The address a record kept for its lead, or none once it was a derived one and the host's switch has since been turned off.
	keptInbox(kept: string | undefined): string | undefined;
	// Makes a plan item of the lead's plan (under its parent) and returns its ref. The same `key` and title make the same item again (`fresh` false); `gone`: the item is closed or was removed, and is not brought back, so a retry or a second spawn of one run makes no second child.
	// `distinct`: the item is this key's alone, whatever closed or removed item shares its title.
	append(job: Job, item: { title: string; phase?: string; key: string; distinct?: boolean }): Promise<{ ref: string; fresh: boolean; gone?: "closed" | "removed" }>;
	// Makes an issue under `parent` for a Workflow agent that shares the item: the same `key` makes the same issue again.
	appendChild(job: Job, child: { parent: string; workspace: string; title: string; key: string; body: string; run?: string; withoutParent?: true }): Promise<{ ref: string } | { deleted: unknown }>;
	// The plan parent an untracked delegate's report goes on, for a lead's delegate: the plan's own, else the automatic parent
	// made for it (never one beside an explicit parent). Undefined while there is none to have: Kata is unreachable, or a local
	// plan waits for its replay.
	recordParent(job: Job): Promise<Pick<Binding, "parent" | "workspace"> | undefined>;
	// Lists an untracked delegate in `where`, an automatic parent made for delegates alone: its line in the body and, for the first two, the title (see describeRun).
	describeParent(job: Job, where: Pick<Binding, "parent" | "workspace">, delegate: { name?: string; description?: string }): Promise<void>;
	// Holds the done close of `ref` (as the agent wrote it: `close <ref> --done …`) until its open children close.
	// `holder`: the delegate record whose close it is. `mark`: the item as the plugin's assignment left it, which the close lands on only while Kata still shows it so.
	holdClose(job: Job, ref: string, cwd: string, args: string[], holder: string, run: string | undefined, mark: HeldMark): Promise<void>;
	// Whose held close `ref` carries: a delegate record's id, or the lead's own; undefined when none.
	heldBy(ref: string): string | undefined;
	// Drops the held close of `ref` its holder's failed or cut-off run leaves. Silent: the lead hears of the exit as of any other.
	cancelHeldClose(ref: string): void;
	// Drops the held close of `ref` because another agent took the item up, and tells the lead once.
	dropHeldClose(ref: string, reason: string): void;
	// The holder handed the held item back itself: the hold now stands on the status and teammate that hand back wrote.
	rebaseHeldClose(job: Job, ref: string, written: { status?: string; teammate?: string }): void;
	// Arms the settlement timer: a settle Kata throttled runs again on the next drain, turn end or not.
	retryLater(): void;
	// A tracked delegate with an issue runs in `dir`, a folder that is not the lead's: the lead core says whether it is in another project than the issue's.
	inFolder(delegate: { name: string; ref: string; dir: string; parent?: string; leadSessionId: string }): Promise<void>;
	// Runs a `kata close` argv through the settlement: a ref its throttle refused is probed with `--dry` first and backs off.
	close(job: Job, args: string[], cwd: string): Promise<string>;
	// Whether a Workflow agent that names no item gets one from its label: undefined for a host that never does that.
	trackDelegates?(): boolean;
	debug(error: unknown): void;
	// Asks that AgentsView session `archiveId` be labelled with issue `ref`, in the background (see core/agentsview.ts).
	label(archiveId: string, ref: string): void;
}

// `leadSession`: the lead's session id; a plan task another session started is not the lead's to delegate.
// `run`: the Workflow run the spawn belongs to, when it does.
type Scope = { parent?: string; workspace?: string; label?: string; leadTeammate?: string; teammate?: string; leadSession?: string; run?: string };

export interface Delegates {
	// The one write entry. Runs in the core's serial queue and never throws to the host. `within`: the job of the code that
	// reports the event, when it runs in one (a batch it queues into).
	apply(event: DelegateEvent, within: Job): Promise<void>;
	// A delegate began (see DelegateEvent `started`): the event with the lead's teammate and the delegate's own, which a host
	// would otherwise spell for itself. The delegate's teammate is salted by the lead's session (see teammateFor).
	start(host: DelegateStart, within: Job): Promise<void>;
	// Says what each spawn of a call works (see resolve), or throws the Refusal of the first that cannot be delegated; a ticket
	// must also be the lead's to delegate. Any other rejection (Kata unusable) is not a refusal: the spawn runs and its delegate
	// is decided at its start. `call`: the host's id of the call. What its spawns were matched to stays reserved under it,
	// against every other spawn, until each spawn's `started` takes its own or the host releases the call.
	check(texts: string[], call: string | undefined, scope: Scope | undefined, within: Job): Promise<Reservation[]>;
	// The call is over: what its spawns reserved and no delegate took is free again, and a check of it still running reserves nothing.
	release(call: string): void;
	// A delegate that began and named no plan item or ticket (see DelegateRecord `unnamed`) is told to the lead at once: the line, or undefined when it is or may be
	// tracked. The host puts it in the spawn's result and then says it reached the lead (`toldAtSpawn`).
	untrackedAtSpawn(id: string, within: Job): Promise<string | undefined>;
	// The plan parent the delegate's spawn marked as its task, as the plan has it now; undefined when it marked none or the plan moved on.
	namedParent(r: DelegateRecord): { ref: string; auto: boolean } | undefined;
	// The line `untrackedAtSpawn` made reached the lead: the exit tells nothing more.
	toldAtSpawn(id: string, within: Job): Promise<void>;
	// Reads what the texts of a call's spawns work (see check) against the lead's plan: the text of the refusal that makes the
	// call refuse its spawns, or undefined. A check that fails otherwise (Kata unusable) is logged and the spawns run unreserved.
	// `run`: the Workflow run of the spawn, which may share an item another agent of that run holds.
	reserve(texts: string[], call: string | undefined, within: Job, run?: string): Promise<string | undefined>;
	// Whether `ref` is a child issue made for a Workflow agent that shares an item.
	isChild(ref: string): boolean;
	// The delegate is about to run its own done close of its issue (`ref`, `args`: see `doneCloses`). When the records show open child issues of Workflow agents that shared the item, the close is held, not run: the plugin runs it as written once Kata reports the children closed.
	// The line to tell the agent in place of running the close, or undefined when nothing is held. No Kata call decides it.
	holdOwnClose(id: string, close: { ref: string; args: string[] }, within: Job): string | undefined;
	// The delegate ran a tool: its first blocks the rollback at exit. Later uses change nothing.
	used(id: string, within: Job): Promise<void>;
	// `used`, then a use after the run ended (or while its assignment failed) goes on with the record. Resolves once that retry settled.
	retryAssignment(id: string, within: Job): Promise<void>;
	// A turn of the delegate began: one that settled (or handed its issue back) meanwhile is taken up again as a resume does, and an exit not yet settled is taken back.
	woken(id: string, within: Job): Promise<void>;
	assignment(ctx: any): DelegateAssignment | undefined;
	offersTodo(ctx: any): boolean;
	unassigned(ctx: any): string;
	holds(ref: string): boolean;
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
	cleanupPending(): boolean;
	// The ids of those delegates: a turn end that waits for them stops once a pass leaves the same ones.
	pendingIds(): string[];
	owes(): boolean;
	// The records the lead saves: the unfinished ones with something written to Kata (in its snapshot), and the finished ones a later
	// run can resume (each in its own entry; see resumable). Either kind is also kept while the lead is still owed its line.
	saved(): SavedDelegate[];
	// Takes back the records a past run of this lead saved, those not already in memory. A finished one is back at once, for a
	// later run to resume. An unfinished one comes back as exited and settles in the background, on the lead's queue, so the
	// caller does not wait for Kata.
	// `live`: ids of delegates whose runs are still going (a host that loads the plugin again under running children): their records stay
	// as they were, not exited, so nothing is settled for them.
	restore(records: SavedDelegate[], within: Job, live?: ReadonlySet<string>): void;
	// The session is ending: every teammate still idle exits as ended, so the settle that follows hands back what it holds.
	endTeammates(job: Job): void;
	settle(job: Job): Promise<void>;
}

export const spawnText = ({ prompt, description, name }: { prompt?: string; description?: string; name?: string }) => [prompt, description, name].filter(Boolean).join("\n");

// Kata takes a comment of up to 1 MiB per request (its HTTP default), and JSON spends at most 6 bytes on one UTF-16 unit, so 160,000 characters always fit; a longer report is cut rather than refused and lost.
const REPORT_LIMIT = 160_000;
// A report up to this length goes on the command line, which Windows caps at 32,767 characters: a kata the host leaves behind when it
// exits still posts it whole. A longer one goes on stdin, where a host that exits before Kata has read it all leaves it cut short.
const ARGV_REPORT_MAX = 8_000;
// A failure reason is the host's text on one line, at most FAILURE_MAX characters.
const FAILURE_MAX = 300;
const oneLine = (text: string) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > FAILURE_MAX ? `${line.slice(0, FAILURE_MAX - 1)}…` : line; };
const cut = (text: string) => text.length > REPORT_LIMIT ? `${text.slice(0, REPORT_LIMIT)}\n\n(cut at ${REPORT_LIMIT} characters)` : text;
// The handle of a comment as the lead can use it from any issue: Kata's `c:<suffix>` reads only on the comment's own issue, so it is put behind `ref`,
// qualified or not as the delegate's ref is. Not `commentHandle`: that keeps what follows the last colon, this strips only a leading `c:`.
export const findingHandle = (ref: string, handle: string) => `${ref}:${handle.replace(/^c:/, "")}`;
// A delegate's own comment is the better record; its report only stands in for a delegate that left none. A report the
// plugin posted for it earlier carries its teammate too, but is not its own.
export const ownComment = (c: { teammate?: string; body?: string }, teammate: string) => !!teammate && c.teammate === teammate && !(c.body ?? "").startsWith(REPORT_HEADING);

export function createDelegates(env: DelegatesEnv): Delegates {
	const ns = env.namespace;
	const keys = delegateKeys(ns), keySubagent = keys.subagent, keyArchive = keys.archive, keySession = sessionParentKeys(ns).session;
	const host = env.host;
	// The metadata an assignment writes on its issue, in write order, with each value. `capture` and `rollback` read the same list.
	const MARKS: (readonly [string, (r: DelegateRecord) => string])[] = [
		[keySubagent, r => r.id], [keySession, r => r.leadSessionId],
		...(host.parentAgent ? [[host.parentAgent, (r: DelegateRecord) => r.parentAgentId || "main"] as const] : []),
		...(host.status ? [[host.status, () => "running"] as const] : []),
		[META.status, () => "in_progress"],
	];
	// The agent's identity on its issue: its name and, for a Workflow agent, the run and its place in it. A key the agent has no value for is unset.
	const IDENTITY: (readonly [string, (r: DelegateRecord) => string | undefined])[] = [
		[keys.name, r => r.name ? nameOf(r) : undefined], [keys.run, r => r.run], [keys.runAgent, r => r.runAgent === undefined ? undefined : String(r.runAgent)], [keys.workflowName, r => r.workflowName],
	];
	// What a rollback unsets or restores beside the status and teammate. The subagent id goes last: a partial rollback leaves the
	// task marked delegated, and its absence marks a finished one.
	const RELEASED = [...MARKS.map(([key]) => key).filter(key => key !== keySubagent && key !== META.status), ...IDENTITY.map(([key]) => key), keyArchive, keySubagent];
	const HELD = [keySubagent, ...(host.alsoHeldBy ?? [])];
	const heldBy = (metadata: Record<string, unknown> | undefined) => HELD.some(key => !!metadata?.[key]);
	const refOf = (r: DelegateRecord) => r.ref ?? r.planRef;
	const holdsRef = (ref: string) => unfinished().some(r => { const held = refOf(r); return !!held && sameRef(held, ref); });
	const LIVE: ReadonlySet<DelegateState> = new Set(["started", "assigned"]);
	const liveHolder = (ref: string) => { const r = env.store.records().find(r => { const held = refOf(r); return LIVE.has(r.state) && !!held && sameRef(held, ref); }); return r && nameOf(r); };
	const tookRef = (ref: string) => env.store.records().some(r => !!r.ref && sameRef(r.ref, ref) && r.state !== "failed" && r.state !== "handed-back" && r.exited !== "failed" && r.exited !== "aborted" && !(r.state === "settled" && !r.ranTool && !r.followUp));
	const save = (job: Job, r: DelegateRecord) => { env.store.put(r); env.persist(job); };
	const unfinished = () => env.store.records().filter(r => !FINAL.has(r.state));
	const undecided = (r: DelegateRecord) => !r.exited && (r.state === "started" || r.state === "failed");
	// Whether the issue is this record's: its subagent id, under its lead's session. A fork's delegate can reuse a source
	// delegate's name, so the id alone is not enough; a session key not yet written (or already rolled back) does not disown it.
	const holding = (r: DelegateRecord, issue: KataIssue) => issue.metadata?.[keySubagent] === r.id && (issue.metadata?.[keySession] ?? r.leadSessionId) === r.leadSessionId;

	// What check() matched each spawn of a call to, by the host's call id, until the spawn's delegate starts or the host
	// releases the call.
	const reservations = new Map<string, (Reservation | undefined)[]>();
	// The check of each call whose result still counts: a release, or a newer check of the same call, ends it.
	const checks = new Map<string, symbol>();
	function take(call: string, index: number): Reservation | undefined {
		const spawns = reservations.get(call), reserved = spawns?.[index];
		if (spawns) spawns[index] = undefined;
		if (spawns?.every(spawn => !spawn)) reservations.delete(call);
		return reserved;
	}
	// The spawn a record began as: a check that finishes after the delegate started leaves its reservation to be taken at decide.
	const spawnOf = new WeakMap<DelegateRecord, { call: string; index: number }>();
	const taken = (r?: DelegateRecord, call?: string): Map<string, string | undefined> => {
		const held = new Map<string, string | undefined>();
		for (const other of unfinished()) { const ref = refOf(other); if (other !== r && ref) held.set(ref, other.run); }
		for (const [id, spawns] of reservations) if (id !== call) for (const reserved of spawns) if (reserved?.ref) held.set(reserved.ref, reserved.run);
		return held;
	};

	// A task parked on its PR's merge is done as far as a delegate's prompt goes: it is never assigned.
	const unparked = (tasks: Task[]) => tasks.some(t => t.waiting) ? tasks.map(t => t.waiting ? { ...t, status: "completed" as const } : t) : tasks;
	type Source = Pick<Plan, "tasks" | "parent" | "workspace" | "label" | "auto"> & { local: boolean; former?: ReadonlySet<string> };
	async function source(job: Job, scope: Scope): Promise<Source> {
		if (scope.parent) {
			const workspace = scope.workspace!;
			const shown = await env.kata.show(job, scope.parent, workspace);
			const actor = await env.actor(job, workspace, scope.parent);
			const lead = scope.leadTeammate ?? "", mate = scope.teammate ?? "";
			const foreign = (c: KataIssue) => heldBy(c.metadata) || (!!c.owner && (c.owner !== actor || ![lead, mate].includes(teammateOf(c))));
			// Every open child of the parent can be named; the lead's lineage is the one session it names.
			const tasks = tasksOf((shown.children ?? []).filter(c => c.status === "open"), scope.parent, { delegated: foreign, holder: c => heldBySession(c, scope.leadSession ? [scope.leadSession] : []) });
			return { tasks: unparked(tasks), parent: scope.parent, workspace, label: scope.label, auto: false, local: false };
		}
		const first = env.plan();
		await env.load(job, first.workspace);
		const plan = env.plan();
		return { tasks: unparked(plan.tasks), parent: plan.parent, workspace: plan.workspace, label: plan.label, auto: plan.auto, local: !!plan.local, former: env.parentAliases() };
	}

	// Makes what a spawn named certain: a ticket must be the lead's to delegate (a ticket keeps the actor and teammate rule
	// alone), and gives its title when the text did not. Throws the Refusal that makes the spawn untracked.
	async function reserve(job: Job, found: Reservation, which: string, workspace: string, leadTeammate: string | undefined, text: string): Promise<void> {
		if (!found.ticket) return;
		let ticket: KataIssue;
		try { ticket = await env.owned(job, found.ref!, workspace, { mayClaim: "check", who: { ...(leadTeammate === undefined ? undefined : { teammate: leadTeammate }), ticket: true } }); }
		catch (error) {
			// An unusable Kata says nothing about the ticket: it is not a refusal, so the delegate is retried on its next use.
			if (isUnusable(error)) throw error;
			if (isKataCode(error, "issue_not_found")) {
				throw new Refusal(taskPosition(text, found.ref!)
					? `${which} marks ${found.ref} as its task, but Kata has no such issue (${messageOf(error)}). Fix the ref; if ${found.ref} is only cited (a GitHub ref, say), do not mark it as the task.`
					: `${which} names ${found.ref}, which cannot be delegated: ${messageOf(error)}. If ${found.ref} is only cited, mark the work with "task: <ref>" or quote a plan item's title; the other refs are then context.`, undefined, found.ref);
			}
			throw new Refusal(`${which} names ${found.ref}, which cannot be delegated: ${messageOf(error)}. If ${found.ref} is only cited, mark the work with "task: <ref>" or quote a plan item's title; the other refs are then context.`); }
		found.title ??= ticket.title;
	}

	// Refs a spawn's text cited that Kata answered it has no issue for: `unnamedBy` reads them as text, so such a spawn still gets its untracked line.
	const missing = new Set<string>();
	// resolveSpawn and reserve together: a ref Kata has no issue for, that the text does not mark as its task, is read as text and left out of the
	// targets, and added to `unresolved` for the caller to tell the lead once the spawn is accepted. Context refs are not read: a delegate told to
	// read one Kata lacks hears so from Kata, and reading each would cost every spawn a Kata call per ref.
	async function resolveChecked(job: Job, text: string, src: Source, held: Held, projects: ReadonlySet<string>, which: string, leadTeammate: string | undefined, unresolved: Set<string>, run?: string): Promise<Resolved> {
		// `present`: refs Kata showed in an earlier pass, so a later pass does not ask again.
		const ignore = new Set<string>(), present = new Set<string>();
		for (;;) {
			let found: Resolved;
			try {
				found = resolveSpawn(text, src, held, projects, which, env.wording, ignore, run);
				if (found.ticket && found.ref) await reserve(job, found, which, src.workspace, leadTeammate, text);
			} catch (error) {
				if (!(error instanceof Refusal)) throw error;
				// The item a `Kata task:` line names, already delegated or held: not a refusal, the agent runs untracked with it as context (see makeItem).
				const marked = taskMarker(text);
				// Only a refusal that names that item's own ref: any other (a ticket the text marks, a ref in `ignore`) stands.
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
	const tellUnresolved = (refs: Iterable<string>, lead: string | undefined) => { for (const ref of refs) env.tell(`unresolved-ref:${ref}`, unresolvedRefLine(ref), lead); };

	async function check(texts: string[], call: string | undefined, scope: Scope = {}, within: Job): Promise<Reservation[]> {
		const token = Symbol(call);
		if (call !== undefined) checks.set(call, token);
		try {
			return await env.serial(async job => {
				const src = await source(job, scope);
				const held = taken(undefined, call);
				const projects = await env.kata.projectNames(job, src.workspace);
				const reserved: Reservation[] = [];
				const unresolved = new Set<string>();
				for (const [index, text] of texts.entries()) {
					const which = `Task ${index + 1}`;
					// A local plan's own tasks have no issue to reserve: a spawn naming one is decided when its delegate starts.
					const { wait, ...found }: Resolved = await resolveChecked(job, text, src, held, projects, which, scope.leadTeammate, unresolved, scope.run);
					if (wait) { reserved.push({}); continue; }
					if (found.blocked) found.blocked.workspace = src.workspace;
					if (found.ref) { held.set(found.ref, scope.run); if (scope.run !== undefined) found.run = scope.run; }
					reserved.push(found);
				}
				// Told only once every text passed: a refused call ran nothing to tell about.
				tellUnresolved(unresolved, scope.leadSession);
				if (call !== undefined && checks.get(call) === token) reservations.set(call, [...reserved]);
				return reserved;
			}, within);
		} finally {
			if (call !== undefined && checks.get(call) === token) checks.delete(call);
		}
	}

	function capture(issue: KataIssue): Restore {
		const meta: Record<string, unknown> = Object.fromEntries([META.teammate, META.attention, keyArchive, ...MARKS.map(([key]) => key), ...IDENTITY.map(([key]) => key)].map(key => [key, issue.metadata?.[key]]));
		// The sweep's message is saved only when there is one: `decide` may clear it, and a rollback must bring it back.
		if (Object.hasOwn(issue.metadata ?? {}, META.attentionMsg)) meta[META.attentionMsg] = issue.metadata![META.attentionMsg];
		return { claimed: !issue.owner, meta, ...(issue.owner && issue.assignment_expires_on ? { expires: issue.assignment_expires_on } : {}) };
	}

	// A delegate that named a blocked item takes nothing and reports on that item's issue.
	async function stayUnassigned(job: Job, r: DelegateRecord, ref: string, workspace: string | undefined, scope: Scope) {
		r.blockedOn = { ref, workspace: workspace ?? (await source(job, scope)).workspace };
		r.state = "untracked";
	}

	// What a text that named no plan item or ticket is told as: undefined when it did name one, or the plan parent (a ref or its quoted title; its report goes there anyway),
	// or the plan has no items; else the open item it resembles, if any.
	async function unnamedBy(job: Job, r: DelegateRecord, src: Source, projects: ReadonlySet<string>): Promise<DelegateRecord["unnamed"]> {
		const named = namedTargets(src.tasks, r.text, projects, src.parent, src.former);
		// A ref Kata has no issue for names nothing (see `missing`).
		if (named.tasks.length || named.tickets.some(ref => !missing.has(ref))) return undefined;
		// A Workflow agent that is tracked gets an item of its own; decide tells the lead for it.
		if (src.parent && marksParent(r.text, src.parent) && !(r.run !== undefined && env.trackDelegates?.() && !untrackedMarker(r.text))) {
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
	const marksParent = (text: string, parent: string): boolean => [parent, ...env.parentAliases()].some(ref => taskPosition(text, ref)) || marks(text, `#?${escapeRegExp(shortIdOf(parent))}(?![\\w-])`);
	// The plan parent a spawn marked as its task, as it is now: undefined once the plan has another parent.
	const namedParent = (r: DelegateRecord): { ref: string; auto: boolean } | undefined => {
		const named = r.parentNamed;
		if (!named) return undefined;
		// Only the lead's own core knows its plan; a delegate's brief is built at its start, from the mark as it was made.
		if (r.parent || r.leadSessionId !== env.sessionId()) return named;
		const { parent, auto } = env.plan();
		return parent && namesPlanParent(parent, env.parentAliases(), named.ref) ? { ref: parent, auto: !!auto } : undefined;
	};
	const scopeOf = (r: DelegateRecord): Scope => ({ parent: r.parent, workspace: r.workspace, label: r.parentLabel, leadTeammate: r.leadTeammate, teammate: r.teammate, leadSession: r.leadSessionId });

	// The line that tells a spawn that named nothing at once, or undefined when the delegate is (or may be) tracked. It marks nothing told: the host calls
	// `toldAtSpawn` once the line reached the lead, and until then the exit still tells it.
	async function untrackedAtSpawn(id: string, within: Job): Promise<string | undefined> {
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
				if (parent) return todoNoticeLine({ kind: "untracked", name: nameOf(r), now: true, parent, ...(r.run ? { run: r.run } : {}) });
				return todoNoticeLine({ kind: "untracked", name: nameOf(r), now: true, ...(match ? { title: match.title, ...(match.ref ? { ref: match.ref } : {}) } : {}) });
			}, within);
		} catch (error) { env.debug(error); }
	}

	function toldAtSpawn(id: string, within: Job): Promise<void> {
		return env.serial(async job => {
			const r = env.store.get(id);
			if (r?.unnamed) { r.unnamed.told = true; save(job, r); }
		}, within).catch(env.debug);
	}

	// The plan item a `Kata task: <title>` line asks for: the ref of the item made (or found by its key), or undefined when the delegate runs untracked instead (the lead is told why, once).
	// On success the record carries `madeItem`.
	async function makeItem(job: Job, r: DelegateRecord, title: string, src: Source): Promise<string | undefined> {
		// A pi child's own core would make the item under its own plan, not the lead's it reads.
		if (r.parent) return undefined;
		const name = nameOf(r), lead = r.leadSessionId;
		// Whatever the line gets, the exit does not advise the line again.
		r.markerTold = true;
		if (src.local || !src.parent) {
			env.tell(`marker-noplan:${r.run ?? r.id}`, src.parent ? markerLocalLine(name, title) : markerNoPlanLine(name, title, env.wording.planFirst), lead, src.local);
			return undefined;
		}
		const wanted = title.trim().toLowerCase();
		const same = (t: Task) => !t.ticket && itemTitle(t).trim().toLowerCase() === wanted;
		const closedOf = (ref: string) => { r.contextRefs = [ref]; env.tell(`marker-closed:${ref}`, markerClosedLine(name, title, ref), lead); return undefined; };
		const takenOf = (ref: string) => { r.contextRefs = [ref]; env.tell(`marker-taken:${ref}`, markerTakenLine(name, title, ref), lead); return undefined; };
		// An item an agent of this agent's own Workflow run holds is shared: this agent works a child issue under it (made by decide).
		const sharedOf = (ref: string) => { r.childOf = { item: ref, title }; r.markerTold = undefined; return ref; };
		const sameRun = (ref: string) => r.run !== undefined && taken(r).get(ref) === r.run;
		// An open plan item of that title the text did not name (a short title is not matched unquoted) is the item, if it is free to take: no second one is made. A blocked one stays blocked (the report goes on it), a delegated or held one is context.
		// An open item is preferred to a closed one of the same title.
		const open = src.tasks.find(t => OPEN.has(t.status) && same(t));
		if (open?.status === "blocked") { r.blockedOn = { ref: open.ref, workspace: src.workspace }; return undefined; }
		if (open && (open.delegated || open.holder)) return !open.holder && sameRun(open.ref) ? sharedOf(open.ref) : takenOf(open.ref);
		if (!open) {
			const closed = src.tasks.find(t => !OPEN.has(t.status) && same(t));
			if (closed?.waiting) { env.tell(`marker-waiting:${closed.ref}`, markerWaitingLine(name, title, closed.ref, closed.prUrl), lead); r.contextRefs = [closed.ref]; return undefined; }
			if (closed) return closedOf(closed.ref);
		}
		const cap = LIMITS.spawnItemsPerRun;
		if (!open && r.run && itemsOfRun(lead, r.run) >= cap) { env.tell(`marker-cap:${r.run}`, runCapLine(r.run, cap), lead); return undefined; }
		const phase = r.itemPhase;
		const made: { ref: string; fresh: boolean; gone?: "closed" | "removed" } = open ? { ref: open.ref, fresh: false } : await env.append(job, { title, phase, key: r.run ?? r.id });
		if (made.gone === "removed") { r.contextRefs = [made.ref]; env.tell(`marker-removed:${made.ref}`, markerRemovedLine(name, title, made.ref), lead); return undefined; }
		if (made.gone) return closedOf(made.ref);
		if (taken(r).has(made.ref)) return sameRun(made.ref) ? sharedOf(made.ref) : takenOf(made.ref);
		// An item this run made counts once: a retry after a failure past the create replays the key (not fresh), and no record of the run holds it yet.
		const claimed = env.store.records(lead).some(o => o !== r && o.madeItem?.ref === made.ref);
		if (!open && (made.fresh || !claimed)) r.madeItem = { title, phase: phase ?? "", ref: made.ref, told: false };
		r.markerTold = undefined;
		return made.ref;
	}

	// The plan item of a Workflow agent that named none, made from its label under the run's phase: one per agent (a key of this spawn, never matched by title), or undefined when the agent runs untracked.
	async function makeAgentItem(job: Job, r: DelegateRecord, src: Source): Promise<string | undefined> {
		if (r.parent) return undefined;
		const lead = r.leadSessionId;
		// A local plan or none: the per-run line tells the lead the agent ran untracked.
		if (src.local || !src.parent) { r.unnamed = {}; return undefined; }
		const cap = LIMITS.spawnItemsPerRun;
		if (r.run && itemsOfRun(lead, r.run) >= cap) { env.tell(`marker-cap:${r.run}`, runCapLine(r.run, cap), lead); return undefined; }
		const title = (r.name?.replace(/\s+/g, " ").trim() || `Workflow agent ${r.runAgent ?? r.id}`).slice(0, TITLE_MAX);
		const key = `${r.run}:${r.id}`;
		// Set before the create goes out: Kata may take it while the answer is lost, and the settle then replays it under the same key.
		r.autoAsked = { title, phase: r.itemPhase, key }; save(job, r);
		const made = await env.append(job, { title, phase: r.itemPhase, key, distinct: true });
		r.autoAsked = undefined;
		if (made.gone) return undefined;
		r.madeItem = { title, phase: r.itemPhase ?? "", ref: made.ref, told: false };
		r.autoItem = true;
		return made.ref;
	}

	// The plan items and child issues a Workflow run's agents made (a child still waiting to be made is none): what LIMITS.spawnItemsPerRun counts.
	const itemsOfRun = (lead: string, run: string) => env.store.records(lead).filter(o => o.run === run && (o.madeItem || o.childOf?.ref)).length;

	// Decides what the delegate works and writes the assignment. A delegate that names nothing, or something the rules
	// refuse, is untracked; one that cannot be decided yet (no plan, or a local plan) stays started for a later use.
	async function decide(job: Job, r: DelegateRecord) {
		const scope = scopeOf(r);
		let src: Source | undefined;
		if (!r.planRef) {
			const own = spawnOf.get(r), reserved = own && take(own.call, own.index);
			if (reserved?.ref) { r.planRef = reserved.ref; r.ticket = !!reserved.ticket; r.contextRefs = reserved.context; }
			else if (reserved?.childOf) { r.childOf = { item: reserved.childOf, title: reserved.title ?? "" }; r.contextRefs = reserved.context; }
			else if (reserved?.blocked) { await stayUnassigned(job, r, reserved.blocked.ref, reserved.blocked.workspace, scope); return; }
		}
		if (!r.planRef && !r.childOf) {
			if (!r.text.trim()) { r.state = "untracked"; return; }
			// Nothing was reserved: no check() saw the spawn, or the plan it saw named nothing (todo init and task often share
			// one batch, and a background spawn can start after its call was released).
			src = await source(job, scope);
			let found: Resolved;
			const projects = await env.kata.projectNames(job, src.workspace);
			const unresolved = new Set<string>();
			try { found = await resolveChecked(job, r.text, src, taken(r), projects, THE_TASK, r.leadTeammate, unresolved, r.run); }
			catch (error) {
				if (!(error instanceof Refusal)) throw error;
				env.debug(error);
				// A pi child refused here (its first check never ran) is refused as join would have refused it.
				r.state = "untracked";
				if (r.parent) r.refused = { targets: error.targets };
				return;
			}
			tellUnresolved(unresolved, r.leadSessionId);
			// A local plan cannot bind yet: stay undecided so a later use binds the replayed item.
			if (found.wait) return;
			if (found.blocked) { r.blockedOn = { ref: found.blocked.ref, workspace: src.workspace }; r.state = "untracked"; return; }
			if (found.childOf) { r.childOf = { item: found.childOf, title: found.title ?? "" }; r.contextRefs = found.context; }
			let planRef = found.ref;
			const parentMarked = !planRef && !r.childOf && src.parent && taskMarker(r.text) === undefined && marksParent(r.text, src.parent) ? { ref: src.parent, auto: !!src.auto } : undefined;
			if (!planRef && !r.childOf) {
				const title = taskMarker(r.text);
				if (title === undefined && env.trackDelegates && r.run !== undefined) {
					// A Workflow agent that names nothing: its own item from its label, unless it or the host opts out.
					if (!env.trackDelegates() || untrackedMarker(r.text)) { r.state = "untracked"; r.unnamed = await unnamedBy(job, r, src, projects) ?? {}; return; }
					planRef = await makeAgentItem(job, r, src);
					if (planRef !== undefined && parentMarked) {
						r.parentNamed = parentMarked;
						env.tell(`parent-named:${r.run}`, todoNoticeLine({ kind: "untracked", name: nameOf(r), run: r.run, parent: { ...parentMarked, item: true } }), r.leadSessionId);
					}
				} else planRef = title === undefined ? undefined : await makeItem(job, r, title, src);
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
		// The agent that held the item when this spawn was checked may have been denied, or handed the item back, since: with no holder of its run left the spawn resolves again, as one that reserved nothing.
		if (r.childOf && !r.childOf.ref && (r.run === undefined || taken(r).get(r.childOf.item) !== r.run)) {
			if (r.childOf.asked) await dropOrphan(job, r, src.workspace);
			r.childOf = undefined; r.planRef = undefined; r.contextRefs = undefined;
			return decide(job, r);
		}
		if (r.childOf && !r.childOf.ref) {
			// The agent works a child issue of the item another agent of its run holds. Made only now, in the delegate's own start before the engine accepts the spawn, under a key of this spawn, so a retry makes no second one;
			// an agent that is then denied or ends before a tool closes it as wontfix.
			const cap = LIMITS.spawnItemsPerRun;
			if (r.run && itemsOfRun(r.leadSessionId, r.run) >= cap) {
				env.tell(`marker-cap:${r.run}`, runCapLine(r.run, cap), r.leadSessionId);
				r.childOf = undefined; r.planRef = undefined; r.state = "untracked";
				return;
			}
			const { item } = r.childOf;
			r.planRef = undefined;
			// Set before the create goes out: Kata may take it while the answer is lost, and the settle then replays it under the same key.
			r.childOf.asked = true; save(job, r);
			const made = await env.appendChild(job, childArgs(r, src.workspace));
			if ("deleted" in made) throw made.deleted;
			r.childOf.ref = made.ref;
			r.planRef = made.ref;
			r.ticket = true;
			r.contextRefs = [...new Set([item, ...(r.contextRefs ?? [])])];
			save(job, r);
		}
		if (!r.ticket && (!src.parent || src.local)) return;
		const planned = r.planRef!;
		const binding: Binding = r.ticket
			? { parent: planned, workspace: src.workspace, sessionId: r.leadSessionId }
			: { parent: src.parent!, workspace: src.workspace, sessionId: r.leadSessionId, auto: src.auto, label: src.label };
		r.binding = binding;
		const ref = planned, cwd = binding.workspace;
		let issue: KataIssue = (await env.kata.show(job, ref, cwd)).issue;
		if (issue.status !== "open" && r.followUp) { r.ref = ref; r.state = "assigned"; return; }
		const before = r.restore ?? capture(issue);
		const retake = issue.metadata?.[META.teammate] !== r.teammate || issue.owner !== await env.actor(job, cwd);
		// A ticket keeps the actor and teammate rule alone, as check() decided; a plan task another session holds is refused.
		// The check drops the lead's claim TTL and reports it through `renewed`, which keeps the deadline a rollback gives back in the
		// restore point: set here before the check, and `renewed` may save it, so that a renewal that landed after the read above is kept.
		const restoreBefore = r.restore;
		r.restore = before;
		if (retake) {
			try { issue = await env.owned(job, ref, cwd, { mayClaim: true, who: { teammate: r.leadTeammate, ticket: r.ticket } }); }
			catch (error) { r.restore = restoreBefore; throw error; }
		}
		// The restore point is saved before the delegate's own first write, so an assignment cut off by a crash is rolled back
		// on resume. An assignment the ownership check refused has none: nothing of the delegate's is on the issue.
		save(job, r);
		// Any other agent's work on the item is no longer the finished one a held close stands on: that close goes now, before this agent's first write.
		const heldBy = env.heldBy(ref);
		if (heldBy && heldBy !== r.id) env.dropHeldClose(ref, "another agent took the item up");
		if (retake) await env.kata.run(job, ["meta", "set", ref, META.teammate, r.teammate, "--if-match", String(issue.revision)], cwd);
		if (issue.status !== "open") throw new Error(`Delegated task ${ref} is already closed.`);
		for (const [key, value] of MARKS) await env.kata.run(job, ["meta", "set", ref, key, "--", value(r)], cwd);
		for (const [key, value] of IDENTITY) {
			const v = value(r);
			if (v !== undefined) await env.kata.run(job, ["meta", "set", ref, key, "--", v], cwd);
			else if (issue.metadata?.[key] !== undefined) await env.kata.run(job, ["meta", "unset", ref, key], cwd);
		}
		issue = await env.owned(job, ref, cwd, { who: { teammate: r.teammate, delegate: true } });
		issue = await env.clearExpiryFlag(job, ref, cwd, issue);
		if (r.followUp) await clearHandBack(job, ref, cwd, issue).catch(env.debug);
		r.ref = ref;
		r.state = "assigned";
	}

	async function tellFolder(r: DelegateRecord) {
		if (!r.dir || !r.ref || r.state !== "assigned") return;
		try { await env.inFolder({ name: nameOf(r), ref: r.ref, dir: r.dir, parent: r.parent, leadSessionId: r.leadSessionId }); } catch (error) { env.debug(error); }
	}
	async function assign(job: Job, r: DelegateRecord) {
		r.error = undefined;
		try { await decide(job, r); }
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
		if (r.listed || r.refused) return;
		const plan = env.plan();
		const where = at ?? (r.parent && r.workspace ? { parent: r.parent, workspace: r.workspace } : plan.parent && plan.auto && !plan.local ? { parent: plan.parent, workspace: plan.workspace } : undefined);
		if (!where) return;
		try { await env.describeParent(job, where, { name: r.name, description: r.description }); r.listed = true; save(job, r); }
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
		if (issue.owner !== await env.actor(job, cwd, ref) && !isSwept) return undefined;
		return env.owned(job, ref, cwd, { mayClaim: isSwept, who: { teammate, delegate: true } });
	}

	// A delegate that exited having run no tool did nothing: put the issue back as it was (a hand back keeps the lead's claim untimed).
	// `issue` is the current state: each step runs only while it is still undone, so a rollback that failed partway finishes on the next settle.
	// The delegate's keys are the second to last step: the issue stops showing a delegate that is gone before the lead's claim gets its deadline back.
	async function rollback(job: Job, r: DelegateRecord, issue: KataIssue, restore: Restore) {
		const ref = refOf(r)!, cwd = r.binding!.workspace;
		const set = (key: string) => restore.meta[key] === undefined ? ["meta", "unset", ref, key] : ["meta", "set", ref, key, "--", String(restore.meta[key])];
		const mine = await claimForSettle(job, ref, cwd, issue, r.teammate);
		let current = mine ?? issue;
		if (mine) {
			// A value Kata 0.24 refuses to write (one an older Kata stored) restores as unset, so the rollback goes on.
			const saved = restore.meta[META.attention];
			current = await env.work(job, ref, META.attention, typeof saved === "string" && ATTENTION_VALUES.includes(saved) ? saved : undefined, cwd, mine);
			// A restore point saved before the message was captured has no such key: the message stays as it is.
			if (Object.hasOwn(restore.meta, META.attentionMsg)) current = await env.work(job, ref, META.attentionMsg, restore.meta[META.attentionMsg] as string | undefined, cwd, current);
		}
		// The status and the teammate go back while the teammate is still the delegate's, claim or not: left behind, they would refuse the lead.
		current = (await env.kata.show(job, ref, cwd)).issue;
		const { [META.teammate]: teammate, [META.status]: status } = restore.meta;
		await releaseTeammate(job, ref, cwd, current, { from: r.teammate, to: typeof teammate === "string" ? teammate : undefined, status: typeof status === "string" ? status : null });
		// Only the actor's own claim is dropped, and only while it is still the actor's.
		const actor = await env.actor(job, cwd, ref);
		if (restore.claimed && current.owner === actor) await env.kata.run(job, ["unassign", ref, "--expect-owner", actor], cwd);
		// The issue stops showing the delegate as soon as these local writes land: the re-time below may wait on a slow hub.
		for (const key of RELEASED) await env.kata.run(job, set(key), cwd);
		r.archived = undefined;
		await retimeClaim(job, ref, cwd, actor, restore);
	}

	// The create of a Workflow agent's child issue: one key per spawn, so a replay answers with the first issue.
	function childArgs(r: DelegateRecord, workspace: string) {
		const { item, title } = r.childOf!;
		return { parent: item, workspace, title: `${nameOf(r)}: ${title}`.slice(0, TITLE_MAX), key: `${ns}-child:${r.leadSessionId}:${r.id}:${item}`, run: r.run,
			body: `Work of ${nameOf(r)}, an agent of the Workflow run ${r.run} that shares ${item} with the agent that holds it. ${item} closes only after its children.` };
	}

	// A child create the plugin sent but never saw answered: Kata may hold the child. Replaying the keyed create names it; the child is then closed as dropped.
	// A child Kata no longer holds (its key answered as deleted, or the issue gone) leaves nothing to drop.
	async function dropOrphan(job: Job, r: DelegateRecord, cwd: string) {
		let ref = r.childOf!.ref;
		// The ref is kept only once the drop is done: a failed show or close replays the create again, and a record with a ref and no drop would skip this.
		if (!ref) {
			// A replay naming a parent Kata no longer has (`issue_not_found`) fails before Kata looks up the key, and a deleted item leaves its child open:
			// the same keyed create without the parent is answered with the original issue (adopted), or finds none when the child is gone too.
			// A key Kata never saw makes a parentless issue here, which is closed as dropped like any other.
			const made = await env.appendChild(job, childArgs(r, cwd)).catch(error => {
				if (!isKataCode(error, "issue_not_found")) throw error;
				return env.appendChild(job, { ...childArgs(r, cwd), withoutParent: true });
			});
			if (made && "ref" in made) ref = made.ref;
		}
		if (ref) {
			const shown = await env.kata.show(job, ref, cwd).then(v => v.issue, e => { if (isKataCode(e, "issue_not_found")) return undefined; throw e; });
			if (shown) await dropChild(job, r, ref, cwd, shown);
		}
		r.childOf = undefined; save(job, r);
	}

	// Closes the child issue of an agent that did no work as wontfix. The issue is the agent's own (its teammate), or no one's after a failed assignment.
	// An agent whose item the plugin made from its label (`autoItem`) is dropped the same way, its item being the one it never worked.
	const dropMessage = (r: DelegateRecord, ref: string) => {
		const why = r.ranTool ? "ran without this issue, its assignment having failed" : "ended before it ran a tool";
		const what = r.childOf ? `this issue, made under ${r.childOf.item} for its work,` : `its item ${ref}`;
		return `${nameOf(r)}, an agent of the Workflow run ${r.run}, ${why}, so ${what} was dropped with no work done under it. Nothing was changed.`;
	};
	async function dropChild(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue) {
		if (issue.status !== "open") return;
		await env.kata.run(job, ["close", ref, "--wontfix", "--if-match", String(issue.revision), "--message", dropMessage(r, ref)], cwd);
	}

	// The lead's claim lost its TTL when the delegate was assigned: give it the time left to the saved deadline. `claim --ttl` has no
	// owner guard and takes an unowned issue, so it runs only after a read taken right before it shows the actor still owns the issue
	// and the claim still untimed (a renewal the lead made since keeps its own deadline). Its output must show the owner and the
	// revision of that read + 1, as `dropExpiry` checks, or it throws; what remains is the single call between that read and the claim.
	// A restore point saved by an earlier version has no deadline and leaves the claim untimed. Each call waits at most `retimeMs`
	// (longer on a slow daemon, see `kataWait`), so a slow hub does not hold the lead's queue; a failure throws, and the next settle
	// tries again, finding the claim timed (and doing nothing) once a claim landed.
	async function retimeClaim(job: Job, ref: string, cwd: string, actor: string, restore: Restore) {
		if (restore.claimed || !restore.expires) return;
		const timeout = kataWait(LIMITS.retimeMs, env.httpTimeout());
		const last = (await env.kata.show(job, ref, cwd, { timeout })).issue;
		if (last.status !== "open" || last.owner !== actor || last.assignment_expires_on) return;
		const left = Math.ceil((Date.parse(restore.expires) - env.clock()) / 1000);
		const ttl = Number.isFinite(left) ? Math.min(LIMITS.retimeMaxS, Math.max(LIMITS.retimeMinS, left)) : LIMITS.retimeMinS;
		const out: { issue: KataIssue } = JSON.parse(await env.kata.run(job, ["claim", ref, "--ttl", `${ttl}s`], cwd, { timeout }));
		if (!ownWriteLanded(out.issue, actor, last)) throw new Error(`Kata issue ${ref} changed while its claim was re-timed; the next settle retries.`);
	}

	// Writes the teammate under the revision of the read it was checked against.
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

	// A Kata CLI before `kata notify --no-replace` answers the unknown flag with its usage exit (2) and no code; a newer CLI with an older daemon answers `daemon_api_too_old`.
	const cliRefusedFlag = (error: unknown) => error instanceof KataError && error.code === undefined && error.info.exit === 2;
	const daemonLacksNoReplace = (error: unknown) => isKataCode(error, "daemon_api_too_old");
	// Whether hand backs still try `--no-replace`. The CLI's refusal is remembered by this Delegates (one per core: on omp, pi and Claude Code it lives with the process, on OpenCode
	// with the lead session), so a Kata CLI without the flag pays one failing call; a CLI upgraded meanwhile is picked up by the next core.
	// A daemon's is not remembered: a restarted or other daemon may have the flag, so each hand back asks again.
	let noReplace = true;
	// The same latch for `kata notify --clear --if-from`, which arrived with `--no-replace`: a CLI that refuses it gets the plain clear. The flag needs no daemon version (the CLI reads the slot
	// and guards the write itself), so there is no daemon fallback.
	let ifFrom = true;

	// Clears the slot `to` the plugin checked, but only while its sender is still `from`: Kata leaves a slot another sender replaced since (exit 0, changed=false), and that is done, not an error.
	// `--if-from` compares the sender's actor alone, so another delegate of the same lead, or the lead's own plain request, is still cleared. Kata refuses a blank `--if-from`, so a slot with no sender gets the plain clear.
	async function clearSlot(job: Job, ref: string, cwd: string, to: string, from: string) {
		const clear = ["notify", ref, "--to", to, "--clear"];
		if (!ifFrom || !from) { await env.kata.run(job, clear, cwd); return; }
		try { await env.kata.run(job, [...clear, "--if-from", from], cwd); }
		catch (error) {
			if (!cliRefusedFlag(error)) throw error;
			// Latched once the plain clear lands: a usage error that is not the flag fails it the same way and leaves the flag on.
			await env.kata.run(job, clear, cwd);
			ifFrom = false;
		}
	}

	// `rebase`: the delegate's own held close stands on this item, and what the hand back wrote is what it now stands on.
	async function handBack(job: Job, r: DelegateRecord, ref: string, cwd: string, quiet: boolean, rebase: boolean, status = "pending") {
		const lead = r.leadTeammate;
		const issue: KataIssue = (await env.kata.show(job, ref, cwd)).issue;
		// The lead closed it meanwhile: nothing to hand back, and what the delegate marks is returned.
		if (issue.status === "closed") { env.patchItem(ref, issue); if (holding(r, issue)) await returnExited(job, r, ref, cwd, issue); return; }
		const { wrote } = await releaseTeammate(job, ref, cwd, issue, { from: r.teammate, to: lead || undefined, status });
		if (wrote.status === "pending") env.patchItem(ref);
		else if (wrote.status) env.patchItem(ref, (await env.kata.show(job, ref, cwd)).issue);
		if (rebase) env.rebaseHeldClose(job, ref, wrote);
		if (!quiet) {
			await env.kata.run(job, reviewLabelArgs(ref), cwd);
			const to = env.keptInbox(r.leadInbox) ?? env.derivedInbox() ?? `${await env.actor(job, cwd, ref)}${lead ? `/${lead}` : ""}`;
			const notify = ["notify", ref, "--to", to, "--message", handBackNotice(nameOf(r), r.exited!, ref)];
			// Kata keeps one request per issue and recipient and a plain notify replaces it. Where Kata has `--no-replace`, a request already on the lead's slot that is not a hand-back notice stays,
			// and the review label (and the attention flag, where the plugin writes it) carry the hand back. The plugin's own earlier hand-back notice is no one else's request, so the new one replaces it.
			// The decision is the conflict's own answer, not an earlier read. A Kata or daemon from before `--no-replace` refuses the flag: the plain notify then replaces the held request, as those releases always did.
			if (!noReplace) await env.kata.run(job, notify, cwd);
			else {
				try { await env.kata.run(job, [...notify, "--no-replace"], cwd); }
				catch (error) {
					// Latched once the plain notify lands: a usage error that is not the flag fails it the same way and leaves the flag on.
					if (cliRefusedFlag(error)) { await env.kata.run(job, notify, cwd); noReplace = false; }
					else if (daemonLacksNoReplace(error)) await env.kata.run(job, notify, cwd);
					else if (isKataCode(error, "notification_held")) { if (isHandBackNotice((error as KataError).info.data?.message)) await env.kata.run(job, notify, cwd); }
					else throw error;
				}
			}
		}
		if (holding(r, issue)) await env.kata.run(job, ["meta", "unset", ref, keySubagent], cwd);
	}

	// The revision a metadata write's output shows, or `fallback` when it shows none.
	const revisionOf = (out: string, fallback: number): number => {
		try { const revision = JSON.parse(out)?.issue?.revision; if (typeof revision === "number") return revision; } catch { /* an output without the issue */ }
		return fallback;
	};

	// The `kata notify` slots a hand back filled, with the sender each holds.
	function handBackNotices(meta: Record<string, unknown>): { to: string; from: string }[] {
		return Object.entries(meta).flatMap(([key, value]): { to: string; from: string }[] => {
			const to = slotAddress(key);
			if (!to) return [];
			let slot: unknown = value;
			if (typeof slot === "string") { try { slot = JSON.parse(slot); } catch { return []; } }
			const held = toSlot(slot);
			return isHandBackNotice(held?.message) ? [{ to, from: held!.from }] : [];
		});
	}

	// A delegate that takes its issue back from a hand back clears what the hand back marked: the review label, the flag and its
	// message (a flag a person or Kata set stays), and the lead's notify slot.
	async function clearHandBack(job: Job, ref: string, cwd: string, issue: KataIssue) {
		const meta = issue.metadata ?? {};
		const marked = isHandBackAttention(meta[META.attentionMsg]), notices = handBackNotices(meta);
		if (!marked && !notices.length) return;
		// Kata after 0.24 bumps the revision on a label write, so the flag writes below are guarded by the revision the label write shows.
		let current = issue;
		if (hasLabel(issue, NEEDS_REVIEW)) current = { ...issue, revision: revisionOf(await env.kata.run(job, reviewLabelArgs(ref, false), cwd), issue.revision) };
		if (marked) {
			if (meta[META.attention] === "needs-human" || meta[META.attention] === "stuck") current = await env.work(job, ref, META.attention, "ok", cwd, current);
			await env.work(job, ref, META.attentionMsg, undefined, cwd, current);
		}
		for (const { to, from } of notices) await clearSlot(job, ref, cwd, to, from);
	}

	// What an issue's close makes untrue of what the plugin wrote while it was open, cleared in one pass, in an order a retry can finish
	// from any point: a stuck or hand-back flag and its message (a flag a person or Kata set stays) before the item's final status, which
	// is what shows an older version's block (`blocked` with `stuck`); then the final status (from the close reason alone); the delegate's
	// `running` that becomes `ended` (the delegate's outcome, `outcome`, replaces it; the outcome itself stays as the record of the run);
	// the `kata notify` a hand-back sent; and with `release` the delegate's subagent keys last, so a partial failure leaves the issue marked
	// and a retry finishes it. Every write but the notify clears is skipped when in place and guarded by the revision its predecessor's
	// output shows. Nothing to clear: no Kata call.
	async function clearMarks(job: Job, ref: string, cwd: string, issue: KataIssue, { revision = issue.revision, outcome, release = false }: { revision?: number; outcome?: DelegateOutcome; release?: boolean } = {}): Promise<number> {
		if (issue.status !== "closed") return revision;
		const meta = issue.metadata ?? {};
		const writes: string[][] = [], set = (key: string, value: string) => { if (meta[key] !== value) writes.push(["meta", "set", ref, key, value]); };
		const unset = (key: string) => { if (meta[key] !== undefined) writes.push(["meta", "unset", ref, key]); };
		const flagged = meta[META.attention] === "needs-human" || meta[META.attention] === "stuck";
		if (isHandBackAttention(meta[META.attentionMsg])) {
			if (flagged) set(META.attention, "ok");
			unset(META.attentionMsg);
		} else if (meta[META.status] === "blocked" && meta[META.attention] === "stuck") {
			unset(META.attentionMsg);
			set(META.attention, "ok");
		}
		if (typeof meta[META.phase] === "string" || meta[META.status] !== undefined || heldBy(meta)) set(META.status, closedTaskStatus(issue.closed_reason));
		if (host.status) {
			if (outcome) set(host.status, outcome);
			else if (meta[host.status] === "running") set(host.status, "ended");
		}
		const notices = handBackNotices(meta);
		const held = release ? HELD.filter(key => meta[key]) : [];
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
	async function commentOrReply(job: Job, ref: string, cwd: string, args: string[], target: string | undefined, input?: string): Promise<{ out: string; replied?: string }> {
		if (target) {
			try { return { out: await env.kata.run(job, ["comment", ref, ...args, "--reply", target], cwd, { input }), replied: target }; }
			catch (error) {
				// An issue closed since it was read takes nothing more: no plain comment stands in for the reply.
				if (isKataCode(error, "issue_closed")) return { out: "{}" };
				if (!REPLY_REFUSED.some(code => isKataCode(error, code))) throw error;
			}
		}
		return { out: await env.kata.run(job, ["comment", ref, ...args], cwd, { input }) };
	}
	// The comment a new one on `ref` answers: the delegate's finding there.
	const replyTarget = (r: DelegateRecord, ref: string) => r.finding && sameRef(r.finding.ref, ref) ? r.finding.handle : undefined;

	// Posts the delegate's report on `ref` under its teammate; `note` says why it stands in for the delegate's own comment. Kata
	// fingerprints the whole comment, reply target included, so the key covers the note and the target (a follow-up may repeat an
	// earlier report word for word, and then replies to a newer finding). A retry of a report that landed keeps the key and the
	// target the landed one used, not the comment it made.
	async function commentReport(job: Job, r: DelegateRecord, ref: string, cwd: string, note?: string, replying = false): Promise<Posted> {
		const keyPrefix = `${ns}-report:${r.leadSessionId}:${r.id}:${digest(ref, note ?? "", r.report!)}:`;
		const landed = replying && r.finding?.key?.startsWith(keyPrefix);
		const target = !replying ? undefined : landed ? r.finding!.after : replyTarget(r, ref);
		const key = landed ? r.finding!.key! : `${keyPrefix}${target ?? ""}`;
		const body = `${REPORT_HEADING} ${nameOf(r)}${note ? ` (${note})` : ""}:\n\n${r.report}`;
		const long = body.length > ARGV_REPORT_MAX;
		let posted: { out: string; replied?: string };
		try {
			posted = await commentOrReply(job, ref, cwd, ["--teammate", r.teammate, "--idempotency-key", key, ...(long ? ["--body-stdin"] : ["--body", body])], target,
				long ? body : undefined);
		// Kata already holds a comment under this key with another body: a first post cut short by a host that exited mid-write. It
		// stays what was posted; refusing every retry would leave the record owed for good.
		} catch (error) { if (isKataCode(error, "idempotency_mismatch")) return { uid: undefined, key, after: undefined }; throw error; }
		const { out, replied } = posted;
		try { return { uid: JSON.parse(out).comment?.uid, key, after: replied }; } catch { return { uid: undefined, key, after: replied }; }
	}

	// Keeps the comment that now holds the delegate's finding. A handle needs a read of the issue; one that fails, is cut short or lacks the comment
	// leaves no finding (and no line), and the settle goes on.
	function noteFinding(job: Job, r: DelegateRecord, ref: string, outcome: DelegateOutcome, comment: { uid?: string; handle?: string } | undefined, posted?: Posted) {
		if (!comment?.uid || !comment.handle) return;
		if (r.finding?.uid !== comment.uid) r.finding = { uid: comment.uid, handle: findingHandle(ref, comment.handle), ref, outcome, ...(posted ? { key: posted.key, after: posted.after } : {}) };
		save(job, r);
	}
	async function readFinding(job: Job, r: DelegateRecord, ref: string, cwd: string, outcome: DelegateOutcome, posted: Posted | undefined) {
		if (!posted?.uid) return;
		try {
			const shown = await env.kata.show(job, ref, cwd);
			if (!shown.comments_truncated) noteFinding(job, r, ref, outcome, (shown.comments ?? []).find(c => c.uid === posted.uid), posted);
		} catch (error) { env.debug(error); }
	}

	async function postReport(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, outcome: DelegateOutcome) {
		const comments = shown.comments ?? [];
		const mine = comments.filter(c => c.teammate === r.teammate && !!r.teammate);
		// A teammate's turn ends many times: only one that left no comment of its own since its last report is reported. With no
		// report known to measure from, an older comment of its own says nothing about this turn.
		const later = kept(r) && r.followUp;
		const reported = later && r.finding ? comments.findIndex(c => c.uid === r.finding!.uid) : -1;
		const commented = later && reported >= 0 && comments.slice(reported + 1).some(c => ownComment(c, r.teammate));
		if (r.report && !commented && (r.followUp || !mine.some(c => ownComment(c, r.teammate)))) return readFinding(job, r, ref, cwd, outcome, await commentReport(job, r, ref, cwd, r.followUp ? "after a follow-up" : "it left no comment of its own", r.followUp));
		// Its own comment stands as its record: the newest of its comments, read from what is in hand.
		if ((!r.followUp || commented) && !shown.comments_truncated) noteFinding(job, r, ref, outcome, mine.at(-1));
	}

	async function reportOn(job: Job, r: DelegateRecord, ref: string, cwd: string, note: string | undefined, finding?: DelegateOutcome, replying = false) {
		let posted: Posted | undefined;
		try { posted = await commentReport(job, r, ref, cwd, note, replying); }
		catch (error) { if (!isKataCode(error, "issue_not_found")) throw error; }
		if (finding) await readFinding(job, r, ref, cwd, finding, posted);
	}

	// An untracked delegate's run is recorded as its report, a comment on the plan parent (or on the issue of the blocked item its task named) under its teammate: a run the plugin cannot
	// vouch for makes no issue and no close. The record keeps where it went from the first post on, so a later run's report goes on the
	// same parent, also after a restart. A retry after a failed post sends the same comment, which Kata takes once.
	async function recordRun(job: Job, r: DelegateRecord, exited: DelegateOutcome) {
		if (r.reportedOn && r.followUp) return reportOn(job, r, r.reportedOn.ref, r.reportedOn.workspace, "after a follow-up", exited, true);
		const where = r.reportedOn ? { parent: r.reportedOn.ref, workspace: r.reportedOn.workspace } : r.blockedOn ? { parent: r.blockedOn.ref, workspace: r.blockedOn.workspace } : r.parent && r.workspace ? { parent: r.parent, workspace: r.workspace } : await env.recordParent(job);
		if (!where) throw new Error(`Subagent ${nameOf(r)} has no plan parent for its report yet.`);
		r.reportedOn = { ref: where.parent, workspace: where.workspace };
		save(job, r);
		await describeRun(job, r, where);
		await readFinding(job, r, where.parent, where.workspace, exited, await commentReport(job, r, where.parent, where.workspace));
	}

	// A delegate that exited with no issue (untracked, or never decided) and a report leaves its run on record: a comment on the plan parent, or for
	// a refused pi child its report on each target it named. One with no report, or refused for a conflict, leaves nothing.
	async function settleUntracked(job: Job, r: DelegateRecord, exited: DelegateOutcome) {
		const targets = r.refused?.targets ?? [];
		if (r.report && !r.refused) await recordRun(job, r, exited);
		else if (r.report) for (const ref of targets) await reportOn(job, r, ref, r.workspace ?? env.cwd(), `its task named ${targets.join(" and ")}, so it worked none of them as its own`);
		r.state = "recorded"; save(job, r);
	}

	// One exited delegate settles; every step can run again after a failure.
	// True when an exit that arrived during the idle settle is now the record's exit and settles next.
	async function settleOne(job: Job, r: DelegateRecord): Promise<boolean | void> {
		// A child create the plugin sent but never saw answered: Kata may hold the child. Replaying the keyed create names it, and an agent that never got it is dropped from it.
		const orphan = !!r.childOf && !r.ref && !r.planRef && r.state !== "untracked";
		const workspace = orphan && (r.childOf!.asked || r.childOf!.ref) ? (await source(job, scopeOf(r))).workspace : undefined;
		if (workspace !== undefined) await dropOrphan(job, r, workspace);
		// An item made from the agent's label whose create the plugin never saw answered is replayed the same way, and dropped.
		if (r.autoAsked && !r.planRef && !r.ref && r.state !== "untracked") await dropAutoOrphan(job, r, (await source(job, scopeOf(r))).workspace);
		const ref = refOf(r);
		// The report of an earlier turn whose post failed (or that a later turn followed before it was posted) goes ahead of this exit's, whoever
		// set the exit; the newer one is kept whole. Folded again after the issue is read: a turn can end while that read waits.
		const foldHeld = () => {
			if (!r.held) return;
			const newer = r.report ?? "", marker = `\n\n(cut at ${REPORT_LIMIT} characters)`, room = Math.max(0, REPORT_LIMIT - newer.length - 2 - marker.length);
			r.report = newer ? `${r.held.length > room ? `${r.held.slice(0, room)}${marker}` : r.held}\n\n${newer}` : cut(r.held);
			r.held = undefined;
		};
		// A failed run with no answer of its own reports its reason when it did work; one that ran no tool leaves no comment (the lead is told instead).
		if (r.failure && r.ranTool && !r.report) r.report = `Failed: ${r.failure.reason}`;
		foldHeld();
		// What exit this settle is for: a wake that lands while it waits on Kata clears the record's, which is the next run's.
		const exited = r.exited ?? "ended";
		if (r.state === "untracked" || !ref) return settleUntracked(job, r, exited);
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
		foldHeld();
		const issue = shown.issue;
		// Closed: the delegate holding the issue returns it to the lead; only an assigned delegate reports on it (a failed or
		// cut-off assignment never did).
		if (issue.status === "closed") {
			env.patchItem(ref, issue);
			if (r.childOf?.ref) r.childOf.closed = true;
			if (holding(r, issue)) await returnExited(job, r, ref, cwd, issue);
			// A delegate posts nothing more on a closed issue once it went on after an earlier run (a follow-up), or went idle, its first turn that closes it
			// included: its own comment stands as its finding.
			if (kept(r) || r.followUp) { if (r.state === "assigned" && !shown.comments_truncated) noteFinding(job, r, ref, exited, (shown.comments ?? []).filter(c => c.teammate === r.teammate && !!r.teammate).at(-1)); }
			else if (r.state === "assigned") await postReport(job, r, ref, cwd, shown, exited);
			return settled();
		}
		// A delegate whose assignment was written ends by dropping its subagent id (a hand back writes it last; a rollback, before the lead's
		// claim is re-timed), so an id that is no longer its own means the cleanup already ran, maybe in another session.
		if (r.state === "assigned" && !holding(r, issue)) {
			// An idle delegate's rollback that cleared its keys and then failed to re-time the claim finishes that step here.
			// Only while no delegate holds the issue now: a later one works under the claim as it is.
			if (!r.ranTool && r.restore && !heldBy(issue.metadata)) await retimeClaim(job, ref, cwd, await env.actor(job, cwd, ref), r.restore);
			return settled();
		}
		// A failed or cut-off assignment the issue's holder refused (another delegate holds it) has nothing to hand back.
		if ((r.state === "failed" || r.state === "started") && heldBy(issue.metadata) && !holding(r, issue)) return settled();
		// A teammate's turn end leaves it idle, waiting for a message (a subagent's, waiting on its own background work): its report is posted and it keeps the issue; nothing is raised.
		// Its stop or the session's end exits it as aborted or ended, and settles the usual way. A report that changed while this one
		// was posting belongs to a turn that already ended: its exit stays set for the settle queued behind this one.
		if (idles(r) && r.state === "assigned" && exited === "completed") {
			const posted = r.report;
			await postReport(job, r, ref, cwd, shown, exited);
			r.followUp = true;
			r.idled = true;
			const next = r.queuedExit, unchanged = r.report === posted;
			r.queuedExit = undefined;
			if (unchanged) r.report = undefined;
			if (next) {
				// The exit that arrived meanwhile settles next; the report it brings, if any, is that turn's.
				r.exited = next.outcome;
				r.waiting = next.waiting || undefined;
				r.failure = next.reason ? { reason: next.reason } : undefined;
			} else if (unchanged) { r.exited = undefined; r.waiting = undefined; }
			save(job, r);
			return !!next;
		}
		// An agent whose item the plugin made from its label is settled by the plugin, unless its prompt asked to leave the issue open; one that did nothing falls to the drop below.
		// Work is a tool it ran or a report it wrote itself: the host's wording of a stop is none.
		const autoWorked = r.ranTool || (!!r.report && !r.reportSynthetic);
		if (r.autoItem && !r.leaveOpen && (r.state === "assigned" || r.state === "failed" || r.state === "started") && autoWorked) return settleAuto(job, r, ref, cwd, shown, exited);
		const idle = (r.state === "assigned" || r.state === "started") && !r.ranTool;
		// A failed or cut-off assignment without a restore point never got to its first write: the issue was not this delegate's
		// (another teammate owns it, say), so nothing is handed back.
		const untouched = r.state !== "assigned" && !r.restore;
		if (idle || untouched) {
			// An assignment that never got to a tool did nothing: roll back what it wrote. Nothing of this delegate's is left once
			// the issue carries neither its teammate nor its subagent id (someone else claimed it since). A cut right after the
			// claim looks the same, so that claim stays, held by the lead's actor and teammate.
			const ours = r.state === "assigned" || issue.metadata?.[META.teammate] === r.teammate || holding(r, issue);
			// A child issue made for a spawn that never ran a tool holds nothing and would block its item's close: it is dropped, not rolled back.
			// A resume of the agent then finds no child to bind: it goes on untracked, since the engine takes no new prompt for it.
			if (r.childOf?.ref && !r.followUp) { await dropChild(job, r, ref, cwd, issue); r.childOf = r.ref = r.planRef = r.binding = undefined; r.ticket = false; return settled(); }
			// The item the plugin made from the agent's label holds no work either: closed as wontfix, so it does not become the lead's next task.
			if (r.autoItem && !r.followUp) { await dropAuto(job, r, ref, cwd, issue); return settled(); }
			// A follow-up's answer is the only copy of its report, so it is posted before the rollback drops the claim.
			if (r.followUp) await postReport(job, r, ref, cwd, shown, exited);
			if (idle && r.restore && ours) await rollback(job, r, issue, r.restore);
			return settled();
		}
		// Only observation metadata belongs to the parent; delegate work.* stays untouched.
		if (host.status && issue.metadata?.[host.status] !== r.exited) await env.kata.run(job, ["meta", "set", ref, host.status, r.exited!, "--if-match", String(issue.revision)], cwd);
		await postReport(job, r, ref, cwd, shown, exited);
		// A close the delegate made that is held for open children is its own done: a delegate that failed did not finish, so its held close is dropped and the issue is handed back as any other.
		// One cut off (a restart, an abort) did say it was done, so its hold stays for the drain.
		const failedExit = r.exited === "failed" || r.exited === "aborted";
		const holds = env.heldBy(ref) === r.id;
		if (r.exited === "failed" && holds) env.cancelHeldClose(ref);
		// A lead that told the delegate to leave the issue open asked for this state, and a held close is the delegate's own done: the report stays, nothing else is raised.
		// Another agent's exit on an item that carries someone else's held close is an exit like any other.
		const quiet = (!!r.leaveOpen && !failedExit) || (holds && r.exited !== "failed");
		// The note's key repeats for an exit of the same kind after a follow-up: Kata has that note, which answered the report before, so it stays the one.
		if (!quiet) await exitNote(job, r, ref, cwd);
		const decision = quiet ? undefined : await claimForSettle(job, ref, cwd, issue, r.teammate);
		if (decision) {
			const flagged = await env.work(job, ref, META.attention, "needs-human", cwd, decision);
			await env.work(job, ref, META.attentionMsg, handBackAttention(nameOf(r), r.exited!), cwd, flagged);
		}
		await handBack(job, r, ref, cwd, quiet, quiet && holds);
		r.state = "handed-back"; save(job, r);
	}

	// What a closed item's delegate leaves: its marks and teammate go back to the lead.
	async function returnAfterClose(job: Job, r: DelegateRecord, ref: string, cwd: string) {
		const closed = (await env.kata.show(job, ref, cwd)).issue;
		if (closed.status === "closed") env.patchItem(ref, closed);
		if (closed.status === "closed" && holding(r, closed)) await returnExited(job, r, ref, cwd, closed);
	}

	// The item as the agent's assignment left it, which a held close of it stands on.
	const assignedMark = (r: DelegateRecord): HeldMark => ({ status: "in_progress", teammate: r.teammate, agent: IDENTITY.map(([, value]) => value(r) ?? "").join("\u0000") });
	const unguarded = (args: string[]) => args.filter((arg, i) => !["--if-match", "--idempotency-key"].includes(arg) && !["--if-match", "--idempotency-key"].includes(args[i - 1]));

	// The plugin's close of an agent's item. Kata closes an item only after its children, and its sibling throttle may refuse a close: either way the close is held as an agent's own held close is,
	// and lands through the drain (which probes a throttled ref with `--dry` and backs off), while the item is handed back so it does not stay marked as the agent's.
	// True when the close ran now.
	async function closeOrHold(job: Job, r: DelegateRecord, ref: string, cwd: string, args: string[]): Promise<boolean> {
		const open = ((await env.kata.show(job, ref, cwd)).children ?? []).filter(c => c.status !== "closed");
		const refOfChild = (c: KataIssue) => c.qualified_id ?? `${projectOf(ref)}#${c.short_id}`;
		if (!open.length) {
			// The close goes through the settlement's own path, which keeps a refused ref's backoff and probes it with `--dry` the next time.
			try { await env.close(job, args, cwd); return true; }
			catch (error) { if (!isKataCode(error, "parent_has_open_children") && !isKataCode(error, "sibling_throttle")) throw error; }
		} else if (!open.every(c => c.metadata?.[keys.run] === r.run && r.run !== undefined || env.store.records().some(o => !!o.childOf?.ref && sameRef(o.childOf.ref, refOfChild(c))))) {
			// A child no agent of the run closes would hold the close for good: the item is left open, flagged and handed back, and the lead is told once.
			const names = open.map(refOfChild);
			const issue = (await env.kata.show(job, ref, cwd)).issue;
			const decision = await claimForSettle(job, ref, cwd, issue, r.teammate);
			if (decision) {
				const flagged = await env.work(job, ref, META.attention, "stuck", cwd, decision);
				await env.work(job, ref, META.attentionMsg, `${nameOf(r)}'s item has open child issues no agent of its run closes (${names.join(", ")}), so the plugin did not close it.`.slice(0, 400), cwd, flagged);
			}
			env.tell(`close-stuck:${ref}:${r.id}`, autoCloseStuckLine(nameOf(r), ref, names, !!decision), r.leadSessionId);
			await handBack(job, r, ref, cwd, true, false);
			return false;
		}
		await env.holdClose(job, ref, cwd, unguarded(args), r.id, r.run, assignedMark(r));
		if (open.length) env.tell(`close-held:${ref}:${r.id}`, autoCloseHeldLine(nameOf(r), ref, open.length), r.leadSessionId);
		await handBack(job, r, ref, cwd, true, true);
		return false;
	}

	// The item of an agent that did no work: closed as wontfix, so it does not become the lead's next task, and the record forgets it, so a resumed agent goes on untracked.
	async function dropAuto(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue) {
		if (issue.status === "open" && await closeOrHold(job, r, ref, cwd, ["close", ref, "--wontfix", "--if-match", String(issue.revision), "--message", dropMessage(r, ref)])) await returnAfterClose(job, r, ref, cwd);
		r.madeItem = r.autoItem = r.ref = r.planRef = r.binding = undefined; r.ticket = false;
	}

	// The create of an item the plugin never saw answered: Kata may hold the item. Replaying the keyed create names it, and it is dropped.
	async function dropAutoOrphan(job: Job, r: DelegateRecord, cwd: string) {
		const asked = r.autoAsked!;
		const made = await env.append(job, { title: asked.title, phase: asked.phase, key: asked.key, distinct: true });
		const shown = await env.kata.show(job, made.ref, cwd).then(v => v.issue, e => { if (isKataCode(e, "issue_not_found")) return undefined; throw e; });
		if (shown) await dropChild(job, r, made.ref, cwd, shown);
		r.autoAsked = undefined; save(job, r);
	}

	// The exit of an agent whose item the plugin made from its label, which the agent knows nothing of: a finished agent's report is posted and the item closed as done
	// (the plugin cannot verify the work, so the evidence says where it was done); one that failed or was stopped after working has its report posted and the item
	// handed back blocked and flagged stuck, the reason in the flag's message. Every step can run again after a failure: Kata takes a repeated post and close once.
	async function settleAuto(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, exited: DelegateOutcome) {
		const name = nameOf(r);
		await postReport(job, r, ref, cwd, shown, exited);
		// The finding is this item's close, which the lead sees in the plan: no line per agent.
		if (r.finding) r.finding.told = true;
		const issue = (await env.kata.show(job, ref, cwd)).issue;
		if (exited === "completed") {
			const run = r.run ?? "", where = `Workflow agent ${name}, run ${run}`;
			if (issue.status === "open") {
				const closed = await closeOrHold(job, r, ref, cwd, doneCloseArgs(ref, issue.revision, `${name}, agent ${r.runAgent ?? "?"} of the Workflow run ${run}, finished; its report is on this issue. The plugin closed it for the agent.`, [`external:${where}`], { key: `${ns}-autoclose:${r.leadSessionId}:${r.id}` }));
				if (closed) await returnAfterClose(job, r, ref, cwd);
			} else await returnAfterClose(job, r, ref, cwd);
			r.state = "settled"; save(job, r);
			return;
		}
		const reason = r.failure?.reason;
		const decision = await claimForSettle(job, ref, cwd, issue, r.teammate);
		if (decision) {
			const flagged = await env.work(job, ref, META.attention, "stuck", cwd, decision);
			const said = exited === "failed" ? `${name} failed: ${reason ?? "no reason given"}` : r.lostExit || exited === "ended" ? `${name} ended with the session` : `${name} was stopped${reason ? `: ${reason}` : ""}`;
			await env.work(job, ref, META.attentionMsg, said.slice(0, 400), cwd, flagged);
		}
		await handBack(job, r, ref, cwd, true, false, "blocked");
		// An assignment that never landed leaves no delegate marks for the hand back to write over: the status is written directly.
		const now = (await env.kata.show(job, ref, cwd)).issue;
		if (now.status === "open" && now.metadata?.[META.status] !== "blocked") await env.kata.run(job, ["meta", "set", ref, META.status, "blocked", "--if-match", String(now.revision)], cwd);
		r.state = "handed-back"; save(job, r);
	}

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
			const to = slotAddress(key), slot = toSlot(typeof value === "string" ? (() => { try { return JSON.parse(value); } catch { return undefined; } })() : value);
			if (to && slot?.kind === "reply" && slot.re === out.comment?.uid) await clearSlot(job, ref, cwd, to, slot.from);
		}
	}

	async function settle(job: Job) {
		for (const r of unfinished()) {
			if (!r.exited) continue;
			try { while (r.exited && await settleOne(job, r)); }
			catch (error) { env.debug(error); if (isKataCode(error, "sibling_throttle")) env.retryLater(); }
		}
	}

	type Started = Extract<DelegateEvent, { type: "started" }>;
	function fresh(event: Started): DelegateRecord {
		const { type: _type, call, index, untracked, context, ...fields } = event;
		const reserved = call === undefined ? undefined : take(call, index ?? 0);
		const r: DelegateRecord = { ...fields, ...(leavesOpen({ text: fields.text, context }) ? { leaveOpen: true } : {}), ...(namesHandle(fields.text) || namesHandle(context) ? { citesHandle: true as const } : {}), state: untracked || fields.refused || reserved?.blocked ? "untracked" : "started", planRef: reserved?.ref, ticket: !!reserved?.ticket, ...(reserved?.context ? { contextRefs: reserved.context } : {}), ...(reserved?.childOf ? { childOf: { item: reserved.childOf, title: reserved.title ?? "" } } : {}) };
		if (reserved?.blocked && !fields.refused) r.blockedOn = { ref: reserved.blocked.ref, workspace: reserved.blocked.workspace ?? fields.workspace ?? env.plan().workspace };
		if (call !== undefined) spawnOf.set(r, { call, index: index ?? 0 });
		return r;
	}

	const idleTeammate = (r: DelegateRecord) => idles(r) && r.state === "assigned" && r.exited === "completed";
	// An exit not yet settled is taken back. A teammate's idle first posts its report: no wake drops a turn's.
	async function takeBackExit(job: Job, r: DelegateRecord) {
		if (!r.exited) return;
		if (idleTeammate(r)) {
			try {
				while (r.exited && idleTeammate(r) && await settleOne(job, r));
				// What is left is the exit of a turn the run that starts now follows: it is taken back.
				if (r.exited) { r.exited = undefined; r.waiting = undefined; r.failure = undefined; save(job, r); }
			} catch (error) {
				// The report stays queued for the exit of the run that starts now, and the exit is cleared so that exit is noted.
				env.debug(error);
				r.held = [r.held, r.report].filter(Boolean).join("\n\n") || undefined; r.report = undefined; r.exited = undefined; r.waiting = undefined; r.failure = undefined; r.queuedExit = undefined; save(job, r);
			}
			return;
		}
		r.exited = undefined; r.waiting = undefined; r.failure = undefined; r.queuedExit = undefined; save(job, r);
	}

	// A run began for a delegate whose record goes on. It runs in the serial queue, after the settle of the earlier exit, so a
	// settle running or queued is not undone half way. An exit that never settled is taken back and the delegate keeps what it
	// holds; an ended record starts again on its issue, or as untracked again with the parent its report went on. One the settle left with
	// nothing to resume starts over.
	async function wake(job: Job, event: Started) {
		let r = env.store.get(event.id);
		if (r && !FINAL.has(r.state)) await takeBackExit(job, r);
		else {
			if (r && resumable(r)) {
				Object.assign(r, { exited: undefined, waiting: undefined, failure: undefined, idled: undefined, queuedExit: undefined, report: undefined, held: undefined, followUp: true, ranTool: false, lostExit: undefined, reportSynthetic: undefined }, r.reportedOn || r.blockedOn ? { state: "untracked" } : { state: "started", restore: undefined, error: undefined });
			} else r = fresh(event);
			save(job, r);
		}
		// A run that says the phrase sets the flag, and one that negates it clears it; a text without the phrase (a follow-up that only asks for more) leaves the flag as it was.
		const told = leavesOpen(event) ? true : refusesOpen(event) ? undefined : r.leaveOpen;
		if (told !== r.leaveOpen) { r.leaveOpen = told; save(job, r); }
		if (!r.citesHandle && (namesHandle(event.text) || namesHandle(event.context))) { r.citesHandle = true; save(job, r); }
		if (undecided(r)) await assign(job, r);
		else { await writeArchive(job, r); labelSession(r); }
	}

	// A record's queued work, dropped once done: each record's assignment (its start or a retry), so its next use waits for that
	// and not for the lead's whole queue; and each record's wake, which every later event of the record waits for, so none is
	// lost to the wake's reset or taken for the earlier run's.
	const assigning = new Map<string, Promise<void>>(), waking = new Map<string, Promise<void>>();
	function track(queued: Map<string, Promise<void>>, id: string, work: Promise<void>): Promise<void> {
		queued.set(id, work);
		void work.then(() => { if (queued.get(id) === work) queued.delete(id); });
		return work;
	}

	function open(job: Job, event: Started): Promise<void> {
		const known = env.store.get(event.id);
		if (known && (!FINAL.has(known.state) || resumable(known))) {
			// At once, so the delegate is found by its session before the queued wake runs.
			if (known.sessionId !== event.sessionId) { known.sessionId = event.sessionId; save(job, known); }
			if (event.dir && known.dir !== event.dir) { known.dir = event.dir; save(job, known); void tellFolder(known); }
			if (event.archiveId && known.archiveId !== event.archiveId) { known.archiveId = event.archiveId; save(job, known); labelSession(known); }
			return track(waking, event.id, env.serial(queued => wake(queued, event), job).catch(env.debug));
		}
		const r = fresh(event);
		save(job, r);
		return track(assigning, r.id, env.serial(async queued => { if (undecided(r)) await assign(queued, r); }, job).catch(env.debug));
	}

	function note(job: Job, event: Exclude<DelegateEvent, Started>): DelegateRecord | undefined {
		const r = env.store.get(event.id);
		switch (event.type) {
			case "archived":
				if (r && r.archiveId !== event.archiveId) { r.archiveId = event.archiveId; save(job, r); labelSession(r); }
				return r;
			case "ranTool":
				if (r && !r.ranTool) { r.ranTool = true; save(job, r); labelSession(r); }
				return r;
			case "exited":
				if (!r) return r;
				// An exit that lands while the idle settle of an earlier one posts is queued behind it, not dropped.
				const waiting = event.waiting && event.outcome === "completed" ? true : undefined;
				if (r.exited) { if (idleTeammate(r)) r.queuedExit = { outcome: event.outcome, waiting, reason: event.reason && oneLine(event.reason) }; }
				else { r.exited = event.outcome; r.waiting = waiting; r.failure = event.reason ? { reason: oneLine(event.reason) } : undefined; }
				save(job, r);
				return r;
			case "reported": {
				const report = cut(event.text.trim());
				// Not saved here: omp reports every assistant turn, and each save writes the lead's whole snapshot. The exit
				// saves the final report; a lead that crashes before it resumes with the one its last snapshot holds.
				if (r && report) {
					if (event.turn && r.keep && r.report && r.report !== report) r.held = [r.held, r.report].filter(Boolean).join("\n\n");
					r.report = report;
					r.reportSynthetic = event.synthetic || undefined;
					r.keep = event.turn || undefined;
				}
				return r;
			}
			case "nextUse":
				// An idle teammate's exit stays for the settle queued behind it, which posts that turn's report.
				if (r?.exited && !FINAL.has(r.state) && !idleTeammate(r)) { r.exited = undefined; r.waiting = undefined; r.failure = undefined; r.queuedExit = undefined; save(job, r); }
				return r;
		}
	}

	function apply(event: DelegateEvent, job: Job): Promise<void> {
		const woken = waking.get(event.id);
		if (woken) return woken.then(() => apply(event, job));
		if (event.type === "started") return open(job, event);
		const r = note(job, event);
		if (!r || event.type === "ranTool" || event.type === "reported") return Promise.resolve();
		if (event.type === "archived") return env.serial(queued => writeArchive(queued, r), job).catch(env.debug);
		if (event.type === "nextUse") {
			// A queued attempt that leaves a running delegate unassigned gets one retry before this use goes on.
			const queued = assigning.get(r.id);
			if (queued) return queued.then(() => undecided(r) ? apply(event, job) : undefined);
			if (r.state !== "started" && r.state !== "failed") return Promise.resolve();
		}
		const work = env.serial(async queued => {
			if (event.type === "exited") await env.drain(queued);
			else if (undecided(r)) await assign(queued, r);
		}, job).catch(env.debug);
		return event.type === "exited" ? work : track(assigning, r.id, work);
	}

	// A delegate that acts after its issue was handed back or settled, with no spawn between (a teammate woken by a message), goes on
	// as a resume does. A closed issue is not taken again and nothing more is posted on it: that run's report is not recorded (an untracked delegate's goes on the parent it went on before).
	function wakeSettled(id: string, within: Job): Promise<void> {
		const pending = waking.get(id);
		if (pending) return pending.then(() => wakeSettled(id, within));
		const r = env.store.get(id);
		if (!r || !FINAL.has(r.state) || !resumable(r)) return Promise.resolve();
		return open(within, { type: "started", id, sessionId: r.sessionId, leadSessionId: r.leadSessionId, leadTeammate: r.leadTeammate, teammate: r.teammate, text: "" });
	}

	function used(id: string, within: Job): Promise<void> {
		const r = env.store.get(id);
		if (r && !r.ranTool) void apply({ type: "ranTool", id }, within);
		return Promise.resolve();
	}

	return {
		apply,
		start: (host, within) => apply({ type: "started", leadTeammate: env.teammate(), leadInbox: env.inbox(), teammate: teammateFor(host.id, host.leadSessionId, host.name), ...host }, within),
		check,
		release: call => { reservations.delete(call); checks.delete(call); },
		untrackedAtSpawn,
		namedParent,
		toldAtSpawn,
		async reserve(texts, call, within, run) {
			try { await check(texts, call, run === undefined ? undefined : { run }, within); }
			catch (error) {
				if (error instanceof Refusal) return error.message;
				env.debug(error);
			}
		},
		used,
		async retryAssignment(id, within) {
			await wakeSettled(id, within);
			void used(id, within);
			const r = env.store.get(id);
			if (r && (r.exited || r.state === "started" || r.state === "failed")) await apply({ type: "nextUse", id }, within);
		},
		async woken(id, within) {
			await wakeSettled(id, within);
			if (!env.store.get(id)?.exited) return;
			// In the queue, behind the settle of the exit it takes back.
			await track(assigning, id, env.serial(async queued => {
				const r = env.store.get(id);
				if (!r || FINAL.has(r.state)) return;
				await takeBackExit(queued, r);
				if (undecided(r)) await assign(queued, r);
			}, within).catch(env.debug));
		},
		heldBy,
		assignment(ctx) {
			const r = env.store.of(ctx);
			// An agent whose item the plugin made from its label is told nothing of it and has no todo list under it.
			if (r?.state === "assigned" && r.ref && r.binding && !r.autoItem) return { ref: r.ref, workspace: r.binding.workspace, teammate: r.teammate, binding: r.binding, leaveOpen: r.leaveOpen };
		},
		// Whether the model is shown `todo`: not once the delegate is known to be untracked, which only ever refuses it. The lead, an assigned
		// delegate and one not yet decided (no record, or a slow Kata) keep it.
		offersTodo: ctx => { const r = env.store.of(ctx); return !isUntracked(r) && !r?.autoItem; },
		unassigned(ctx) {
			const r = env.store.of(ctx);
			if (!r) return `Kata assignment unavailable; the lead must assign this delegate an issue before it uses ${env.wording.tool}.`;
			if (isUntracked(r)) return `Subagent ${nameOf(r)} matched no plan item or ticket, so it has no Kata issue and no todo list.`;
			if (r.autoItem) return `Subagent ${nameOf(r)}'s work is tracked by the plugin on an item of its own, so it has no todo list; report in your reply.`;
			return `Kata assignment failed: ${r.error || (r.state === "handed-back" || r.state === "settled" ? "its issue was handed back" : "no issue was assigned")}`;
		},
		holds: holdsRef,
		isChild: ref => env.store.records().some(r => !!r.childOf?.ref && sameRef(r.childOf.ref, ref)),
		holdOwnClose(id, close, within) {
			// Decided here, from the records alone and without the queue: only an item some agent of the run shares has children to wait for, and any other close is not looked at.
			// Only the recording of the hold waits its turn in the queue, so a busy queue never lets the close run while a hold is owed.
			// A child still being made (its record names the item, no issue yet) is open too, until its agent is done.
			const openOf = (item: string) => env.store.records().filter(o => !!o.childOf && !o.childOf.closed && (!!o.childOf.ref || (!o.exited && !FINAL.has(o.state) && o.state !== "untracked")) && sameRef(o.childOf.item, item)).map(o => o.childOf!.ref ?? `${nameOf(o)}'s, being made`);
			const r = env.store.get(id), ref = r && refOf(r);
			if (!r || !ref || !r.binding || r.state !== "assigned" || r.childOf || !sameRef(ref, close.ref)) return undefined;
			const open = openOf(ref);
			if (!open.length) return undefined;
			const workspace = r.binding.workspace;
			// The item as this agent's assignment wrote it: any change made to it since the assignment (before or after this deny) moves the item off it, and the close is dropped.
			const mark = assignedMark(r);
			void env.serial(async job => {
				await env.holdClose(job, ref, workspace, close.args, r.id, r.run, mark);
				env.tell(`close-held:${ref}:${r.id}`, closeHeldLine(nameOf(r), ref, open.length), r.leadSessionId);
			}, within).catch(env.debug);
			return closeHeldAgentLine(ref, open);
		},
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
		cleanupPending: () => unfinished().some(r => !!r.exited),
		pendingIds: () => unfinished().filter(r => !!r.exited).map(r => r.id),
		owes: () => unfinished().some(r => r.binding || r.reportedOn),
		saved: () => env.store.records().flatMap(({ text: _text, ...r }): SavedDelegate[] => {
			// An untracked line not told yet outlives a record with nothing to resume.
			const owesLine = (!!r.unnamed && !r.unnamed.told) || (!!r.failure && !r.failure.told && !r.ranTool);
			if (!FINAL.has(r.state)) return r.binding || r.reportedOn || owesLine ? [r] : [];
			const { report: _report, restore: _restore, error: _error, ...ended } = r;
			return resumable(r) || owesLine ? [ended] : [];
		}),
		restore(records, within, live) {
			const back = (r: SavedDelegate): DelegateRecord => ({ ...r, text: "", exited: live?.has(r.id) ? r.exited : r.exited ?? "aborted", ...(!live?.has(r.id) && r.exited === undefined ? { lostExit: true as const } : {}) });
			// A record an earlier version saved with a `mission` already recorded its run: it is not posted again.
			const legacy = (r: SavedDelegate): SavedDelegate => {
				const { mission, ...rest } = r as SavedDelegate & { mission?: { ref: string; workspace: string } };
				return mission ? { ...rest, reportedOn: rest.reportedOn ?? mission, state: "recorded" } : r;
			};
			const lost = records.map(legacy).filter(r => !env.store.get(r.id));
			// Put back without a save of their own: the lead's next save writes what its entries do not already hold.
			for (const r of lost) if (FINAL.has(r.state)) env.store.put(back(r));
			// A run that is still going is put back as it is, with no settle: its own end comes later.
			for (const r of lost) if (!FINAL.has(r.state) && live?.has(r.id)) env.store.put(back(r));
			const unsettled = lost.filter(r => !FINAL.has(r.state) && !live?.has(r.id));
			if (unsettled.length) void env.serial(async job => {
				for (const r of unsettled) if (!env.store.get(r.id)) save(job, back(r));
				await env.drain(job);
			}, within).catch(env.debug);
		},
		endTeammates(job) {
			// A turn's exit still waiting to settle becomes the end too: the ended settle posts that report and returns the issue.
			for (const r of unfinished()) if ((idles(r) || kept(r)) && (!r.exited || (r.exited === "completed" && idles(r)))) { r.exited = "ended"; r.waiting = undefined; r.queuedExit = undefined; save(job, r); }
		},
		settle,
	};
}
