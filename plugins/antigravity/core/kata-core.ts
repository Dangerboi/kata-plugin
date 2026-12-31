// Generated from core/kata-core.ts; edit there.
import { decidePlanParent, explicitParent, isExplicitParent, namesPlanParent } from "./plan-parent";
import { createRefLearning, type ToolResult } from "./ref-learning";
import { type ChildLead, type KataCore, type Lead, type Leaving, type PlanView, type PromptSections, type ShutdownReason, type StartOptions, type StopOptions, type TodoResult, type RunEngine } from "./core-api";
import { createSessionView } from "./session-view";
import { createLeadVerdicts } from "./lead-verdicts";
import { createSessionInbox, sessionName } from "./session-inbox";
import { createLedger, LEAD_RECIPIENT, type Ledger } from "./session-ledger";
import { createInboxSignals, type InboxSignals, type LiveInbox } from "./inbox";
import { createDelegates, type Delegates, type DelegateAssignment, type DelegateHost, type DelegateStore, type RunPlugin } from "./delegates";
import { FINAL, type RawEnd, type StoredDelegate, owesWork } from "./delegate-record";
import { createHeldCloses, LEAD, type Cleared, type HeldClose, openChildren } from "./held-close";
import { createSettlement, heldId, MAX_FAILURES, type PendingClose, type TaskClose } from "./settlement";
import { createKata, isHubOutage, isKataCode, isUnusable, KataError, kataErrorOf, meetsMinimum, NO_JOB, outageKindOf, outageOf, lastingRefusal, passingRefusal, reasonOf, sendable, type Job, type VersionCache } from "./kata-cli";
import { addSteps, CHECKLIST_FROM, tickSteps, type StepsAdded, type StepsTicked } from "./checklist";
import { closeEnv, debugTo, messageOf, switchValue, waitAtMost, type CoreEnvName, type Exec, type OwnerGuard, type PathOps, type Platform, type Timers } from "./platform";
import { executableSettingOf, HOST_FACTS, settingByName, varsOf, type HostFacts, type HostSettings, leadArchiveId } from "./settings";
import { canonicalPath } from "./canonical-path";
import { citedEvidence } from "./cited-tests";
import { localProjects, type LocalFolder, refName } from "./local-project";
import { ChildrenHeld, ClosePending, ConfirmationRequired, type Kept, toldKey, newCall, newMemory, newShell, newState, type Asked, type Call, type ClaimNote, type Memory, type PendingKata, type SavedClaim } from "./engine-state";
import { savedClaimNext, settleSaved } from "./saved-claims";
import { createClaimLedger } from "./claim-ledger";
import { createIssueGuard, HoldRefused, LapsedRefused, OwnershipRefused, type Lapse, type LapseEnd } from "./issue-guard";
import { sweepParked, type ParkedSweepDeps } from "./parked-prs";
import { branchSnapshot, decodeSnapshot, onBranch, encodeFinished, encodeSnapshot, finishedEntry, finishedWritten, holdsWork, parentEntry, savedDelegates, savedParent, snapshotEntry, withLeftBehind, type LeftBehind, type ParentEntry, type Snapshot } from "./saved-state";
import { PLAN_COMMANDS, TODO_COMMANDS, TODO_SCHEMA, todoInputProblem } from "./todo-tool";
import { createTicketCompletion } from "./autocomplete";
import { createMcpRoute, mcpVerb, type McpRoute } from "./mcp";
import { createActorRecord, LEAD_ACTOR, type ActorRecord } from "./actor-record";
import { delegateCommand } from "./delegate-context";
import { kataShell, type KataCall } from "./shell";
import { createShellRoute } from "./shell-route";
import { quote, quoteIfNeeded } from "./shell-lex";
import { itemTitle } from "./spawn-match";
import { attachmentEvidence, citedClose, closedTaskStatus, successorOf, type Successor, digest, docbankSelector, endsInQuestion, closeReasonOf, doneCloseArgs, evidenceValue, forAnyTeammate, hasLabel, heldBySession, hasAutoParentMark, isAutomaticParent, META, NEEDS_REVIEW, nextRevision, PLAN_LABEL, waitsOnPr, waitingOnReviewReason, isPrWaitMessage, wroteReviewWait, proofMessage, proofProblem, SESSION_KEY, sessionParentKeys, shownEvidence, slug, stepsOf, tasksOf, teammateOf, textOf, TITLE_MAX, clip, webUrl, type Binding, type Change, type KataIssue, type KataShow, type OwnedOptions, type Plan, type Task, repoLabel, byPhase, savedPhases, scheduledAhead, submittedPhases, settledLinks, handedBackOf, doneEntries, waitFlag, recordedPrState, CLAIM_EXPIRED, oursToChange, standingQuestion, asksPerson, SESSION_ENDED, parkedPrs, staleWait, waitOf, waitRecord, pendingWait, type Wait, waitedPrs, waitingOnMerge, waitPrs, isSubagentPhase } from "./model";
import { OPEN, WORKING, type Status } from "./status";
import { FULL_ID_REF, hasRef, isQualifiedRef, isRefValue, projectOf, qualify, qualifiedRef, qualifiedRefs, SHORT_ID_ONLY, sameRef, shortIdOf, readItem, asksList, itemPrefix, ticketAction, type Names, type Reading } from "./refs";
import { afterLanded, createNativeMirror, savedNative, UnresolvedItem, type Unresolved } from "./native-mirror";
import { createAttention, type ParentStart } from "./attention";
import { createLabels } from "./agentsview";
import { kataWait, LIMITS } from "./limits";
import { expandHome, findKataToml, projectOfToml } from "./kata-toml";
import { claimLapsedLine, closeLapsedLine, closedLapsedLine, releasedLapsedLine, claimedAgainLine, claimTakenLine, goneRestoredLine, closedWithStepsLine, stepItemsLine, stepsLines, stepsLocalLine, stepsRetryTakeover, stepsStoppedLine, STEPS_IN_SHELL, stepsTakeoverLine, stepsVersionLine, tickRefusedLine, stalledHoldMark, mergedUnconfirmedLine, closedParentLine, spawnParentClosedAdvice, delegatedMark, delegatedMessage, leftPlan, listedName, nativePlanText, ownership, OWN_TITLE_ADVICE, phasesOf, reminderText, render, todoSectionText, withRef, RULES, TODO_WORDING, TOOL_GONE_WORDING, lookalikeLine, LOOKALIKES_NAMED, todoNoticeLine, unboundClaimLine, keptClaimLine, movedClaimLine, unmovedClaimLine, fixedClaimLine, itemRow, reminderRefs, citedLine, WONTFIX_DEFERRED_OPTION, WONTFIX_OPTION, parentDeletedLine, changedBeforeRestartLine, reservedLine, reservedStartLine, DOCBANK_PATH_HINT, docbankProblem, docbankRaceLine, ticketClosedLine, closedAs, notOpenLine, notBlockedLine, itemNotCreatedLine, reopenedLine, unresolvableRefLine, noProjectLine, spawnTicketLine, ticketBlockedByChildrenLine, confirmationRequiredLine, confirmationRequiredUserLine, ticketRetriesLine, severalActiveLine, NAME_THE_TASK, otherPhaseLine, misnamedTaskLine, planChildTicketLine, initDelegatedLine, leavesOutHeldLine, leavesOutOpenLine, BODY_NO_AUTO_PARENT, BODY_WITH_REF, BODY_SEVERAL_ITEMS, BODY_TICKET_ITEM, replayFailedLine, initTakeoverLine, BLANK_NAMES, WORKSPACE_TICKETS_ONLY, workspaceLeavesOpenLine, refConflictLine, noPlanYetLine, ambiguousLocalLine, IDENTITY_CHANGED, mergedHeldLine, mergedDelayedLine, mergedTicketOpenLine, mergedClosedLine, ticketDropCitedLine, assignedIssueLine, gaveUpLine, dropRefusedLine, doneHeldLine, type ClaimWhy, type ToolWording, type TodoNotice, INBOX_EMPTY, COMPLETED_WHILE_DOWN, linkedKeptNote, replacedByPlanMessage, mergedCloseMessage, retireFailedMessage, ticketItemDoneComment, adoptedParentClose, APPEND_NEEDS_ITEMS, blockedFirstLine, bodyNotForOpLine, commandDoneMessage, commandDropMessage, commandFailedLine, commandRmMessage, commandUnavailableLine, goLocalNotice, INIT_NEEDS_LIST, lineNotKeptLine, noPhaseLine, noTaskLine, PIN_REF_MAIN_ONLY, PIN_REF_NEEDS_REF, PIN_WORKSPACE_MAIN_ONLY, PIN_WORKSPACE_NEEDS_FOLDER, pinRefAlreadyLine, pinRefDoneLine, pinRefExplicitLine, pinRefFixedLine, pinRefKeptLine, pinWorkspaceAlreadyLine, pinWorkspaceDoneLine, pinWorkspaceStaysLine, requireProofLine, sentBackLine, TAKEOVER_NEEDS_SESSION, TAKEOVER_NEEDS_TASK, takeoverComment, ticketOutsidePlanLine, wontfixMessage, inboxAgain, notStartedLine, nothingStartedLine, closeDroppedLine, doneRefusedLine, NOTHING_CHANGED, closeReport, closeRefusedLine, ticketDelayedLine, ticketStaysOpenLine, keptQualifiedParentLine, BLOCKED_IN_LOCAL_PLAN, HUB_UNREACHABLE, blockedInPlanReason, replayFailedReason, replayFlagComment, taskDoneComment, taskTail as taskTailText, mergeHold, mergedNotClosedLine, stayedOpenLine, bulkWaitingLine, phaseOrderUnsavedLine, closeFailedLine, notTriedLine, PLAN_NOT_MADE, ticketDroppedLine, linkRefusedLine, linkWaitingLine, expiryDroppedLine, badPrUrlLine, closedPrLine, mergedWaitingLine, recordedClosedPrLine, recordedMergedPrLine, unwaitedComment, mergedCloseUrls, refAndRow, completedWhileDownLine, BODY_NOT_KEPT, unreachableViewLine, refLeavesOpenLine, unreadClaimLine, openSubissuesLine, type Lookalike, deletedItemLine, deletedTicketLine, goneTicketLine, remadeItemLine, movedLeftFailedLine, oldProjectMoveLine, phaseStaysLine } from "./wording";
import { isHandBackAttention, isStrandedAttention } from "./delegate-text";
import { createPlanOps, givenBody, itemKey, needsParent, sessionTitle, TICKET, type Candidate, type Created, type PlanOps, type PlanParams, type LookalikeFilter } from "./plan-ops";
import { forkSourceOf, sessionIdOf as sid, type HostContext } from "./host-types";
import { type AgentHook } from "./agent-hook";
import { startupProblemText, startupText, type StartupProblem } from "./session-status";

// Canonical shared source. scripts/vendor-core.ts copies it, and the core modules it imports, into each self-contained
// plugin; host adapters own their event/schema/identity APIs.

// The host's callbacks get the context back as the host passed it, so they see their own type.
interface CoreHost {
	platform: Platform;
	detached?(file: string, args: string[], options: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }): void;
	// Timers the event's context owns, preferred over the platform's: omp's are contained in the session and cleared at its shutdown.
	contextTimers?(ctx: any): Timers | undefined;
	// Where a host whose every event is a process of its own keeps the Kata release it probed.
	versions?: VersionCache;
	// `ctx` is the context of the event the call serves. A close carries the transcript pair of the session `transcript` names, already in `env`.
	exec: Exec;
	// The session a close made in `ctx` records, for a host whose agents do not each have a session of their own in the context (omp's delegates run in the lead's process). Default: the context's own session id.
	transcript?(ctx: any): string | undefined;
	// Runs work that must outlive the event that started it (the AgentsView labels, the parked-PR `gh` check), when `exec` is bound to the event it serves and would cancel them when the event ends (Claude Code).
	background?: Exec;
	appendEntry(type: string, data: unknown): void;
	// Called inside the core's queue when a bind makes a different main session the core's own, after the jobs queued for the
	// session before it: the host moves what it keeps per session (its saved record, its delegate records) at that point, not
	// before. A bind of the session the core already holds (/tree, a branch switch) does not call it.
	switched?(ctx: any): void;
	// A resumed main session's delegate records the host kept outside the session's entries while another session was live (omp's delegates keep running after `/new`).
	// Called by a bind that resumes `sessionId`, with its `branch`; they replace the entries' records by id.
	leftBehind?(sessionId: string, branch: readonly unknown[]): LeftBehind | undefined;
	// Raw ends of this session's delegates that an earlier instance saved and may not have recorded (see `RawEnd`).
	ends?(sessionId: string): readonly RawEnd[];
	getSessionName?(): string | undefined;
	// Whether the context is the main session's. Default: a context with an `agent` is a delegate's (the convention of `hostContext`).
	isMain?(ctx: any): boolean;
	// Another instance of the host has taken this one's session over: queued work is left to it, and nothing is handed over any more.
	superseded?(): boolean;
	allowUI?(ctx: any): boolean;
	delegateStore: DelegateStore;
	// Present: the main session follows its session inbox live (the host spawns the event stream and delivers each request as an aside).
	// Absent: the inbox is read once per turn.
	liveInbox?: LiveInbox;
}
type Batch = { open: boolean; tail: Promise<unknown> };
type QueuedJob = Job & { readonly batch?: Batch };

interface CoreOptions {
	// The host's settings: its id is the namespace of everything the core saves and writes to Kata, and the registry derives the rest from it.
	settings: HostSettings;
	// Start the contract and inbox reads at session start, not at the first prompt (a host whose context another extension may supply waits).
	prefetch?: boolean;
	// The progress widget's content for the plan, also when it could not be read (`PlanView.error`). Absent: a summary line, or the error's text. (A host that mirrors its own list has none: its list shows the plan.)
	widget?: (view: PlanView) => unknown;
	// false: the core never starts a pending task on its own after a change, because the host's own list says what is in progress (OpenCode and dsh pass it; `mirror` implies it).
	autoStart?: boolean;
	// Whether the sessions this core binds are resumptions of earlier ones, for a start or entry that does not say (see `StartOptions.resumed`). A host that runs one core per session passes it once. Default: resumed.
	resumed?: boolean;
	// "shutdown": the automatic parent closes only when the lead's session ends (a shutdown of kind `end`), never in a turn's settle or a drain. Default "drain".
	closeParent?: "drain" | "shutdown";
	// true once the host's cleanup deadline has passed: no Kata call starts after that (one already running may still land), so every caller sees a Kata that is not reachable and keeps its work saved.
	abandoned?(): boolean;
	// How the host's todo tool is named and used, for the advice in the core's messages. Default: the `todo` tool's (TODO_WORDING).
	wording?: ToolWording;
	// true while the host has lost its todo tool: the stop reminder and the plan section then name the kata CLI (TOOL_GONE_WORDING).
	toolGone?(): boolean;
	// true: the host's own todo list is mirrored into Kata (`todo.mirror`) and the plan follows it. That means no widget, no blocked status,
	// no run evidence for a refused done, and any entry may find a new main session first, so each starts the switch `session.start` otherwise starts.
	mirror?: true;
	// The host runs one process per event, so no bind is told apart as a session's start: the parked-PR check runs only on a start that says so (`StartOptions.parkedPrMs`).
	perEventProcess?: true;
	// A mirrored host whose list comes without the op that changed it (every one but omp's `todo`).
	wholeList?: true;
	// The core's clock, in milliseconds since the epoch. Default: the system clock.
	clock?: () => number;
	// The host's own metadata on its delegates' issues: observed run state and parent agent. Default: none.
	delegateHost?: DelegateHost;
	// The host's run plug-in (Claude Code's Workflow runs, `core/workflow-runs.ts`). Absent: no agent belongs to a run, as on every other host.
	workflow?: RunPlugin & RunEngine;
	// Whether this session may derive an inbox address, besides the host's `sessionInbox` setting being on (pi: only a main session that is not shared). Absent: it may.
	sessionInbox?(): boolean;
	// The plugin's version, for the versions row of `/kata status`.
	pluginVersion?: string;
}

function resolved(given: CoreOptions) {
	const { settings } = given, host = settings.host, facts: HostFacts = HOST_FACTS[host];
	const switched = !!settingByName("sessionInbox")!.hosts[host];
	const mirror = given.mirror === true;
	return {
		...given,
		widget: mirror ? false as const : given.widget,
		autoStart: !mirror && given.autoStart !== false,
		blockedStatus: !mirror,
		recordRuns: !mirror,
		entersEarly: mirror,
		namespace: host,
		executable: settings.executable,
		executableVars: varsOf(settingByName("executable")!, host),
		executableSetting: executableSettingOf(host),
		debugFile: settings.debugFile,
		env: (name: CoreEnvName) => settings.env(name),
		settingsReport: () => settings.report(),
		attentionHarness: facts.attentionHarness,
		noTranscript: !!facts.noTranscript,
		hostTeammate: facts.defaultTeammate ? facts.inboxPrefix : undefined,
		sessionInbox: (): string | undefined => facts.inboxPrefix && (!switched || settings.on("sessionInbox")) && (given.sessionInbox?.() ?? true) ? facts.inboxPrefix : undefined,
	};
}

// Kata's project_not_initialized error carries the project or alias it would infer the workspace name from.
function repoName(path: PathOps, data: Record<string, unknown>, cwd: string): string {
	const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
	const alias = text(data.alias)?.replace(/^local:\/\//, "").replace(/\/+$/, "").split("/").pop();
	return (text(data.project) ?? alias ?? path.basename(path.resolve(cwd))).replace(/\.git$/, "");
}
// `named`: the project already marked for the folder. Without a remote's alias, the project Kata names is the user's own word (`.kata.toml`), used exactly as written;
// only one that starts with a dash is not, as Kata would read its refs as options.
const usedAsWritten = (name: string) => !!name && !name.startsWith("-");
// Such a name is made readable as a local folder's name is.
function inferredName(path: PathOps, data: Record<string, unknown>, cwd: string): string {
	if (typeof data.named === "string") return data.named;
	if (typeof data.project === "string" && data.project && (typeof data.alias !== "string" || data.alias.startsWith("local://"))) {
		return usedAsWritten(data.project) ? data.project : refName(data.project);
	}
	return slug(repoName(path, data, cwd), true) ?? slug(path.basename(path.resolve(cwd)), true) ?? "workspace";
}



// The open plain tasks of the nearest earlier phase of `order` that has any; with no order, the tasks' own. A phase the order lacks blocks nothing, and follows it.
// A task parked on a PR is open. A ticket item is never a blocker: it is no plain task of this plan.
function blockersFor(phase: string, tasks: Task[], order: readonly string[]): Task[] {
	const names = order.length ? order : [...new Set(tasks.map(t => t.phase))];
	const at = names.indexOf(phase);
	for (let i = (at < 0 ? names.length : at) - 1; i >= 0; i--) {
		const open = tasks.filter(t => t.phase === names[i] && !t.ticket && OPEN.has(t.status));
		if (open.length) return open;
	}
	return [];
}


const oneLine = (text: string | undefined, max: number) => clip((text ?? "").replace(/\s+/g, " ").trim(), max);
// The `todo` arguments that can name a task: any of them in a call without `task` names the wrong way.
const NAMING_PARAMS: ReadonlySet<string> = new Set(["task", "ref", "items", "list"]);
const delegateLabel = (d: { name?: string; description?: string }) => oneLine(d.description, TITLE_MAX) || oneLine(d.name, TITLE_MAX);
function delegateEntry(d: { name?: string; description?: string }): string | undefined {
	const name = oneLine(d.name, 80), description = oneLine(d.description, 200);
	const text = name && description && name !== description ? `${name}: ${description}` : name || description;
	return text ? `- ${text}` : undefined;
}
function delegatesTitle(first: string, second: string, count: number): string {
	const a = first.split(" "), b = second.split(" ");
	let shared = 0;
	while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
	const prefix = a.slice(0, shared).join(" ").replace(/[\s:,;.\u2014-]+$/, "");
	return shared >= 2 && prefix ? prefix : `${clip(first, TITLE_MAX - 20)} (${count} delegates)`;
}

// What Kata's output says of a claim it refused.
const DENIED_CLAIM = /already_claimed|not_found/;
// Any `ERR claim <kind>` line is Kata refusing the claim, whatever the exit code a host could not report.
const CLAIM_ERROR = /^\s*ERR claim\b/m;
// Kata's own answer to a claim that took, by issue: the agent form (`OK claim <id> ...`), the plain form (`<id> assigned to <actor>`, or `<id> already assigned to <actor> (no-op)` for an actor that already holds it) and `--json` (the issue's ids).
// `ERR claim` lines name no issue, so each ref is judged by its own success line.
// Kata prints a bare short id even for a qualified claim, so one command's claims are judged together: a bare line proves a claim only when no other claim in the command has its short id, a qualified line (`--json`) proves its own claim unless a bare twin could be the same line's, or a qualified twin is the issue the line names. A twin is another claim with the same short id; the same ref run twice from one folder is the same issue, not a twin.
type ResultCall = { ref: string; folder: string | undefined };
type ResultRow = { issue?: { qualified_id?: unknown; short_id?: unknown; uid?: unknown }; event?: { type?: unknown }; changed?: unknown; held?: unknown };
const jsonRow = (line: string): ResultRow | undefined => { if (!line.startsWith("{")) return undefined; try { return JSON.parse(line) ?? undefined; } catch { return undefined; } };
const jsonRef = (issue: ResultRow["issue"]): string | undefined => typeof issue?.qualified_id === "string" ? issue.qualified_id : typeof issue?.short_id === "string" ? issue.short_id : undefined;
// Whether a row of `text`, read by `named` as the issue it reports success for, is `call`'s own and no twin's (`others`: the command's other calls of the same verb).
const landed = (text: string, call: ResultCall, others: readonly ResultCall[], named: (line: string, next: string) => string | undefined): boolean => {
	const twins = others.filter(other => shortIdOf(other.ref) === shortIdOf(call.ref) && !(other.ref === call.ref && other.folder === call.folder));
	return text.split("\n").some((row, at, rows) => {
		const name = named(row.trim(), rows[at + 1]?.trim() ?? "");
		if (!name || !sameRef(name, call.ref)) return false;
		if (isQualifiedRef(name)) return isQualifiedRef(call.ref) || !twins.some(other => !isQualifiedRef(other.ref) || other.ref === name);
		return twins.length === 0;
	});
};
const printedClaim = (line: string): string | undefined => /^OK claim (?:issue=)?(\S+)/.exec(line)?.[1] ?? /^(\S+) (?:already )?assigned to \S/.exec(line)?.[1];
// A JSON line a claim printed: it says `changed`, with an assignment event if any.
const claimRow = (row: ResultRow) => row.changed !== undefined && row.held === undefined && String(row.event?.type ?? "issue.assigned").startsWith("issue.assign");
// Kata's answers to `next --claim` in `text`: the issue it holds for this actor, or none (`ref` undefined). A plain `next` prints neither `changed` nor `held`, and Kata quotes a title with a space, so no title reads as an answer.
// `quoted`: the command also printed comments or bodies, so only the JSON form counts (see `answeredClaims`).
const nextAnswers = (text: string, quoted: boolean): { ref: string | undefined }[] => text.split("\n").flatMap(row => {
	const line = row.trim(), printed = quoted ? null : /^OK next (?:issue=(\S+) (?:.* )?|found=false )changed=(?:true|false) held=(true|false)(?: assignment_expires_on=\S+)?$/.exec(line);
	if (printed) return [{ ref: printed[2] === "true" ? printed[1] : undefined }];
	const json = jsonRow(line);
	return typeof json?.held === "boolean" ? [{ ref: json.held ? jsonRef(json.issue) : undefined }] : [];
});
// Once Kata refused a claim of the same output, only a claim's own JSON line names an issue: a later `kata show --json` prints the issue too.
const claimLanded = (text: string, claim: ResultCall, others: readonly ResultCall[] = []): boolean => {
	const strict = CLAIM_ERROR.test(text);
	return landed(text, claim, others, line => {
		const json = jsonRow(line);
		return printedClaim(line) ?? (json && (!strict || claimRow(json)) ? jsonRef(json.issue) : undefined);
	});
};
// A close that changed the issue: the agent form `OK close <ref>` (a repeat carries `changed=false`), the plain form `<ref> <title> [closed]` with the close reminder
// under it (an edit of a closed issue prints the first line alone), or `--json` with `changed: true` and the close event.
const closeLanded = (text: string, close: ResultCall, others: readonly ResultCall[]): boolean =>
	landed(text, close, others, (line, next) => {
		const printed = /^OK close (\S+)$/.exec(line)?.[1] ?? (next.startsWith("Reminder: closing asserts ") ? /^(\S+) .*\[closed\]$/.exec(line)?.[1] : undefined);
		if (printed) return printed;
		const row = jsonRow(line);
		return row?.changed === true && row.event?.type === "issue.closed" ? jsonRef(row.issue) : undefined;
	});
// The issues a claim's own answer names, for a claim the command does not spell: `ref` finds the issue in any project where the line says enough (the qualified id, or a JSON line's uid).
// `quoted`: the command also printed comments or bodies, which can quote a success line, so no text line names one.
const answeredClaims = (text: string, quoted: boolean): { ref: string; short: string }[] => text.split("\n").flatMap(row => {
	const line = row.trim(), printed = quoted ? undefined : printedClaim(line);
	if (printed) return [{ ref: printed, short: shortIdOf(printed) }];
	const json = jsonRow(line), issue = json && claimRow(json) ? json.issue : undefined, named = jsonRef(issue);
	if (!named) return [];
	return [{ ref: typeof issue!.qualified_id !== "string" && typeof issue!.uid === "string" ? issue!.uid : named, short: shortIdOf(named) }];
});

// A call that names an item which left the plan with its deleted ticket.
class ItemGone extends Error {}

// A delegate's store lists no records: its lead's core owes, saves and settles them, and the delegate writes its own record through the lead's.
function delegateHost(host: CoreHost, id: string): CoreHost {
	const lead = host.delegateStore;
	return { ...host, isMain: () => false, appendEntry: () => {},
		delegateStore: { records: () => [], get: key => key === id ? lead.get(key) : undefined, put: record => lead.put(record), flagSet: record => lead.flagSet?.(record), of: ctx => { const own = lead.of(ctx); return own?.id === id ? own : lead.get(id); } } };
}

export function createKataCore(host: CoreHost, options: CoreOptions): KataCore {
	return assemble(host, options, createInboxSignals(), createLedger(() => (options.clock ?? Date.now)()), createActorRecord(!(HOST_FACTS[options.settings.host] as HostFacts).perHook));
}

function assemble(host: CoreHost, options: CoreOptions, signals: InboxSignals, ledger: Ledger, ran: ActorRecord, leadCore = true): KataCore {
	const delegateCores = new Map<string, KataCore>();
	return {
		...buildCore(host, options, () => delegateCores.clear(), signals, ledger, ran, leadCore),
		delegate(id) {
			let known = delegateCores.get(id);
			if (!known) delegateCores.set(id, known = assemble(delegateHost(host, id), options, signals, ledger, ran, false));
			return known;
		},
	};
}

// `newSession` runs after the host's `switched`, when a bind makes a different session the core's.
function buildCore(host: CoreHost, given: CoreOptions, newSession: () => void, signals: InboxSignals, ledger: Ledger, ran: ActorRecord, leadCore: boolean): Omit<KataCore, "delegate"> {
	const options = resolved(given);
	const namespace = options.namespace;
	const wording = options.wording ?? TODO_WORDING;
	const listName = wording.list;
	const advice = wording.advice;
	const noticeLine = (n: TodoNotice) => todoNoticeLine(n, advice);
	const platform = host.platform, path = platform.path;
	const home = (dir: string) => expandHome(platform, dir);
	const debug = debugTo(options.debugFile, platform.appendFile);
	const logFailure = (prefix: string) => (error: unknown) => debug(`${prefix}: ${messageOf(error)}`);
	const bounded = <T>(promise: Promise<T>, ms: number = LIMITS.boundMs) => waitAtMost(promise, ms, debug, platform);
	// A wait's own bound, cut to what the host's deadline (epoch ms) leaves; a host with no deadline keeps the bound.
	const untilDeadline = (cap: number, deadline?: number) => deadline === undefined ? cap : Math.min(cap, Math.max(0, deadline - now()));
	const saveParent = (entry: ParentEntry) => host.appendEntry(parentEntry(namespace), entry);
	const SNAPSHOT_ENTRY = snapshotEntry(namespace);
	const keys = sessionParentKeys(namespace);
	const WIDGET = `${namespace}-kata`;
	const main = (ctx: HostContext | undefined) => host.isMain?.(ctx) ?? !ctx?.agent;
	const setting = (name: CoreEnvName) => options.env?.(name) ?? platform.env.get(name);
	const agentsviewOn = () => switchValue(setting("KATA_AGENTSVIEW_LABELS")) !== false;
	const refGuardOn = () => switchValue(setting("KATA_REF_GUARD")) !== false;
	const now = options.clock ?? (() => Date.now());
	const uiOf = (ctx: HostContext | undefined) => main(ctx) && host.allowUI?.(ctx) !== false ? ctx?.ui : undefined;
	const state = newState(path.resolve(platform.cwd()));
	let mem = newMemory(), touched = newShell();
	// Beside `mem`, not in it: a ledger taken over from the instance before a /reload is here before the first bind.
	// One save waits at a time: a read changes several entries.
	let claimsSaving = false;
	const claims = createClaimLedger(() => {
		if (claimsSaving) return;
		claimsSaving = true;
		void serial(async job => { claimsSaving = false; persist(job); }).catch(error => { claimsSaving = false; debug(error); });
	});
	let queue: Promise<unknown> = Promise.resolve(), queuedJobs = 0;
	const claimSteps = new Set<{ event: ToolResult; session: string | undefined }>();
	const waitingBackground: { ctx: HostContext | undefined; run: (job: Job) => Promise<void>; reject(error: unknown): void }[] = [];
	let warnedFor: string | undefined;
	let startupChecked = false;
	let currentId: string | undefined;
	// The session a bind took as resumed for want of an answer from the host (see `ran.reset`): a later start that says it is fresh corrects it.
	let unsaid: string | undefined;
	// Queues a one-time line for the current lead's next todo result, none while its plan is local. `keep`: queue it whatever the plan is, for an event whose cursor
	// has moved on (a verdict). `repeat`: each event is news, so tell it again whatever its key told before.
	let repeats = 0;
	const tellLead = (key: string, line: string, ctx?: HostContext, { keep = false, repeat = false, on = mem }: { keep?: boolean; repeat?: boolean; on?: Memory } = {}): void => {
		if ((!ctx || main(ctx) && sid(ctx) === currentId) && (keep || !state.plan.local)) on.lead.push({ key: repeat ? `${key}:${now()}:${++repeats}` : key, line });
	};
	// The automatic parents this core created or bound since it started: the only closed ones a rebind may bind again. Forks in this core share it.
	const boundHere = new Set<string>();
	// A delegate never marks: its issue is held through the delegate keys.
	const isCurrentLead = (ctx: HostContext) => main(ctx) && sid(ctx) === currentId;
	const markingSession = (job: Job) => isLeadCall(job) && currentId ? currentId : undefined;
	const configuredRef = () => setting("KATA_REF");

	const autoStart = options.autoStart !== false;
	// A main session with no `KATA_TEAMMATE` writes as the teammate its host defaults it to (see `HostFacts.defaultTeammate`, fixed at the bind); a delegate's is its assigned one.
	const implicitTeammate = () => state.sessionTeammate === undefined && !setting("KATA_TEAMMATE") ? state.leadTeammate : undefined;
	const isDefaultName = (name: string) => !!options.hostTeammate && (name === options.hostTeammate || new RegExp(`^${options.hostTeammate}-.+-[0-9a-f]{6}$`).test(name));
	const ownTeammate = () => state.sessionTeammate ?? (setting("KATA_TEAMMATE") || implicitTeammate()) ?? "";
	const agentKey = (ctx: HostContext) => JSON.stringify([ctx?.agent?.kind, ctx?.agent?.id]);
	let currentCtx: HostContext | undefined;
	// Another identity's event can move currentCtx while a call awaits, so the context of the todo call the job serves decides.
	const isLeadCall = (job: Job) => main(job.ctx ?? currentCtx);
	const labels = createLabels({ run: (...args) => (host.background ?? host.exec)(...args), enabled: agentsviewOn, debug, cwd: () => platform.cwd() });
	// Labels the lead's session with the plan parent it adopts or binds and the tickets it closes itself; never a plan task or a close the plugin makes on its own.
	const labelLead = (ref: string | undefined, ctx: HostContext | undefined = currentCtx) => { const id = sid(ctx); if (id && main(ctx)) labels.request(leadArchiveId(namespace, id), ref); };
	const isPlanTask = (ref: string) => state.plan.tasks.some(t => !t.ticket && t.ref === ref);
	// Every Kata close the plugin runs records the session that made it, on every host.
	const transcriptOf = (ctx: HostContext | undefined) => host.transcript ? host.transcript(ctx) : sid(ctx);
	const exec: Exec = (file, args, run) => {
		const pair = closeEnv(platform.env, args, namespace, options.noTranscript ? undefined : transcriptOf(run.ctx));
		return host.exec(file, args, pair ? { ...run, env: { ...pair, ...run.env } } : run);
	};
	const kata = createKata({ path, exec, executable: options.executable, teammate: () => state.sessionTeammate ?? implicitTeammate(), ctx: () => currentCtx, session: () => currentId, debug, abandoned: options.abandoned, lasting: options.perEventProcess, versions: host.versions, guard: (job, args, cwd, timeout) => issues.guardWrite(job, args, cwd, timeout),
		configured: () => {
			const { sources = {} } = options.settingsReport?.() ?? {};
			const set = (option: string, variable: CoreEnvName) => { const value = setting(variable); return value?.trim() ? { name: sources[option] === "option" ? `the ${option} option` : variable, value } : undefined; };
			const project = set("defaultProject", "KATA_DEFAULT_PROJECT");
			return { ref: set("ref", "KATA_REF"), teammate: set("teammate", "KATA_TEAMMATE"), project: project && { ...project, value: project.value.trim() } };
		} });
	const folders = localProjects({ kata, platform });
	// What the engine's helper modules ask of the delegates before they exist.
	const late: Pick<Delegates, "assignment" | "agentOf" | "refs" | "roster" | "finding"> = {
		assignment: ctx => delegates.assignment(ctx), agentOf: ctx => delegates.agentOf(ctx), refs: (purpose, ctx) => delegates.refs(purpose, ctx),
		roster: lead => delegates.roster(lead), finding: uid => delegates.finding(uid),
	};
	const issues = createIssueGuard({ namespace, kata, exec, path, debug, now, setting, retryTakeover: wording.retryTakeover,
		session: () => ({ id: currentId, down: state.scope === "down", parent: state.plan.parent, ownSessions: state.ownSessions, teammate: ownTeammate(), implicitTeammate: implicitTeammate() !== undefined, defaultName: isDefaultName }),
		isLead: isLeadCall, delegates: () => delegates, hinted: ref => noteHint(ref),
		claims, lapsed: (ref, lapse) => claimLapsed(ref, lapse), over: (ref, how) => lapseOver(ref, how), resumed: (job, ref, cwd, issue) => endLapsedWait(job, ref, cwd, issue),
		dropped: ref => { for (const claimed of mem.ttlClaims) if (sameRef(claimed, ref)) { mem.ttlClaims.delete(claimed); mem.unexpired.add(ref); } } });
	const { actor, whoami, work, owned, dropExpiry, recoverClaim, clearExpiryFlag, markReview, flagForReview, endReview } = issues;
	// The project names this core knows: what its own reads of Kata listed, and the projects its plan holds.
	const names = (): Names => {
		const { listed, earlier } = kata.names();
		const planned = [state.plan.parent, ...state.named.map(t => t.ticket)].flatMap(ref => ref ? [projectOf(ref)] : []);
		return { listed, earlier: new Set([...mem.names, ...earlier, ...planned]) };
	};
	const shell = kataShell({ basename: file => path.basename(file), executable: options.executable, vars: options.executableVars, names: () => names().earlier });
	const learning = createRefLearning({ state, touched: () => touched, currentId: () => currentId, platform, shell, records: options.recordRuns, ran, wording, delegates: late,
		configuredRef, refGuardOn, home, main, bounded, debug, tellLead: (key, line) => tellLead(key, line) });
	const { knownRefs, workspaceProject, tomlProject, callFolder, shellInvocation, failedResult, replyOutcomes, mcpCalls, learn, refGuard, adviseCall, takeAdvice, actorOf } = learning;
	// Whether the actor of the call (the one its writes were recorded under) wrote only docs or data, so a test is not the evidence that fits its work, and whether it is a delegate.
	const actorOfJob = (job: Job): string => actorOf(job.ctx ?? currentCtx) ?? LEAD_ACTOR;
	const docsOnly = (job: Job) => ran.docsOnly(actorOfJob(job));
	const isDelegate = (job: Job) => !leadCore || actorOfJob(job) !== LEAD_ACTOR || !!state.assignedRef;
	const box = createSessionInbox({ state, currentId: () => currentId, currentCtx: () => currentCtx, platform, kata, debug, setting, main, serial, bounded, uiOf, probe, actor, whoami, wentDown, tellLead,
		assignment: ctx => delegates.assignment(ctx), delegateAgent: ctx => delegates.agentOf(ctx), sessionInbox: () => options.sessionInbox?.(), get liveInbox() { return host.liveInbox; }, home, executable: options.executable, perEventProcess: options.perEventProcess,
		signals, ledger, now, askKata, pollVerdicts: poll => verdicts.poll(poll),
		derivedName: () => mem.inboxName, keepDerivedName: (job, name) => { if (mem.inboxName !== name) { mem.inboxName = name; persist(job); } } });
	const verdicts = createLeadVerdicts({ now, intervalMs: () => box.inboxIntervalMs(), kata, debug, currentId: () => currentId, memory: () => mem, workingDir: () => workingDir(), actor, delegates: late, leadTeammate: ownTeammate,
		tell: (key, line, on) => tellLead(key, line, undefined, { keep: true, on }), setTimer: (fire, ms) => platform.setTimer(fire, ms), clearTimer: handle => platform.clearTimer(handle),
		deliverLive: (text, report) => box.deliver(text, report) });
	const kickVerdicts = (ctx: HostContext) => { if (isCurrentLead(ctx)) void verdicts.poll(); };
	const held = createHeldCloses({
		namespace,
		...(options.workflow ? { workflow: options.workflow } : {}),
		agentHolds: ref => delegates.holds(ref),
		flag: (job, ref, cwd, key, body) => flagForReview(job, { ref }, key, body, cwd),
		tell: (key, line) => tellLead(key, line, undefined, { keep: true, repeat: true }),
		// Asked for again, a close a lapse dropped is a new one.
		asked: (ref, close) => claims.undrop(heldId(ref, close)),
	});
	const settlement = createSettlement({
		namespace, kata, owned, work, held,
		gone: issues.gone,
		droppedCloses: claims,
		releaseToClose: (...args) => plan.releaseToClose(...args),
		clock: now,
		session: () => currentId,
		// The timer is omp's ctx timer (contained, cleared on session_shutdown) when the host has one; pi has none.
		timer(fire, ms) {
			const timers = host.contextTimers?.(currentCtx) ?? platform;
			const handle = timers.setTimer(fire, ms);
			return () => timers.clearTimer(handle);
		},
		due: () => { void serial(drain).catch(debug); },
		// The work of an ended delegate whose item is still to be made is not settled either.
		delegatesRunning: () => delegates.running() || delegates.itemsOwed(),
		itemsOpen: ticket => state.named.some(t => t.ticket === ticket && OPEN.has(t.status)),
		performTask, performTicket, ticketDropped,
		performHeld: (job, ref, hold) => closeHeld(job, ref, hold),
		flag: flagDropped, debug,
		reserved: task => delegates.reserves(task.ticket ?? task.ref),
		dropped: (ref, reason) => tellLead(`close-dropped:${ref}`, closeDroppedLine(ref, reason), undefined, { keep: true, repeat: true }),
	});
	const workingDir = () => path.resolve(currentCtx?.cwd ?? platform.cwd());
	const nextStamp = () => (state.stamp = Math.max(now(), state.stamp + 1));
	const withNamed = (base: Task[]) => state.named.length ? [...base.filter(t => !t.ticket), ...state.named].sort((a, b) => (a.at || 0) - (b.at || 0)) : base;
	const delegates = createDelegates({
		namespace, host: options.delegateHost ?? {}, wording, store: host.delegateStore, persist, retryLater: () => settlement.schedule(), kata, shell, serial, sessionId: () => currentId, cwd: workingDir, teammate: ownTeammate, teammateImplicit: () => implicitTeammate() !== undefined,
		unlistedChild: () => !!options.delegateHost?.childrenUnlisted && host.isMain?.(undefined) === false,
		...(options.workflow ? { workflow: options.workflow } : {}), leadCore,
		isLead: ctx => main(ctx as HostContext) && sid(ctx as HostContext) === currentId,
		guard: { actor, owned, gone: issues.gone, keepsExpiry: issues.keepsExpiry, started: ref => claims.started(ref), work, clearExpiryFlag, endReview, close: (job, args, cwd) => settlement.close(job, args, cwd) },
		notices: {
			tell: (key, line, lead, keep = false) => { if (!lead || lead === currentId) tellLead(key, line, undefined, { keep }); },
			once: key => mem.lead.once(key),
		},
		inbox: {
			address: () => box.sessionAddress(), derived: () => box.derivedFor(),
			kept: kept => kept && (options.sessionInbox?.() || setting("KATA_INBOX_USER")) ? kept : undefined,
		},
		plan: {
			current: () => state.plan, parentAliases: () => state.aliases, load, drain, patchItem, leads: task => leads(task),
			// A spawn's `Kata task:` line makes its plan item; the key makes a second spawn of the same title in the run reuse it.
			async append(job, item) {
				const cwd = state.plan.workspace, phase = item.phase ?? defaultPhase();
				// A closed child of that title, removed or not, is never brought back: the caller runs its agent untracked with it as context.
				const wanted = item.title.trim().toLowerCase();
				const gone = item.distinct ? undefined : loaded.find(c => typeof c.metadata?.[META.phase] === "string" && c.title.trim().toLowerCase() === wanted && c.status === "closed");
				if (gone) return { ref: qualifiedRef(gone, state.plan.parent!), fresh: false, gone: gone.metadata?.[META.removed] === true ? "removed" : "closed" };
				const closedParent = await closedExplicitParent(job);
				if (closedParent) return { ref: closedParent, fresh: false, parentClosed: spawnParentClosedAdvice(closedParent, wording, !!configuredRef()) };
				let out: { ref: string; fresh: boolean; gone?: "closed" | "removed" } | undefined;
				const madeFrom = (ref: string, fresh: boolean, issue: Pick<KataIssue, "status" | "metadata">): typeof out => ({ ref, fresh, gone: issue.status !== "closed" ? undefined : issue.metadata?.[META.removed] === true ? "removed" : "closed" });
				// No blockers: the agent works the item now, not after an earlier phase.
				// A step after the create that fails (a lookalike read, the plan reload) must not lose the item the create made: its ref is returned,
				// so the spawn counts it as made, and the next plan read shows it.
				// An agent's label is plain whatever it looks like. A `Kata task:` title is refused when the list could not tell, names a project
				// Kata no longer lists, or is a ticket of one it lists; any other look-alike is a title.
				if (item.distinct) itemReadsOf(job).set(item.title, {});
				else {
					const { reading, failure } = (await readItems(job, [item.title], cwd)).get(item.title)!;
					if (reading) {
						const { ref } = reading, project = projectOf(ref);
						const why = reading.unread ? unresolvableRefLine(ref, messageOf(failure ?? state.outage))
							: reading.refused ? unresolvableRefLine(ref, noProjectLine(project))
							: names().listed.has(project) ? spawnTicketLine(ref)
							// The held list may predate the project: only a fresh read may call the look-alike a title.
							: await kata.projects(job, cwd, true).then(list => list.some(p => p.name === project) ? spawnTicketLine(ref) : undefined, error => unresolvableRefLine(ref, messageOf(error)));
						if (why) return { ref: "", fresh: false, refused: why };
					}
				}
				try {
					await create(job, { phase, content: item.title, cwd, pool: [], meta: item.meta, owner: item.owner, keyed: `${namespace}-kata:${digest(state.plan.parent!, "spawn", item.key, item.title)}`, made: (ref, fresh, issue) => { out = madeFrom(ref, fresh, issue); } });
					await load(job, cwd);
				} catch (error) {
					// An earlier try whose answer was lost may have made the agent's item: the read before this one has it. The agent's own issues have its
					// teammate too, but only the plugin writes the subagent id.
					const id = item.distinct && lastingRefusal(error) ? item.meta?.find(([key]) => key.endsWith(".subagent_id")) : undefined;
					const landed = !out && id ? loaded.find(c => c.metadata?.[id[0]] === id[1]) : undefined;
					if (landed) out = madeFrom(qualifiedRef(landed, state.plan.parent!), false, landed);
					if (!out) throw error;
					debug(error);
				}
				return out!;
			},
			// A Workflow agent that shares an item another agent of its run holds works an issue of its own under it: a plain child, no plan item, so the plan never lists it.
			async appendChild(job, child) {
				const args = [...(child.withoutParent ? [] : ["--parent", child.parent]), "--project", projectOf(child.parent), "--body", child.body, ...metaArgs(child.meta), "--", child.title];
				const created = await keyedCreate(job, child.key, args, child.workspace);
				if ("deleted" in created) return { deleted: created.error };
				return { ref: created.ref };
			},
			async recordParent(job) {
				// A local plan replays into its own parent first; a parent made now would orphan its tasks.
				if (state.plan.local || !currentCtx || !main(currentCtx)) return undefined;
				// The lead's plan parent is known once its bind has asked Kata: until then, or while Kata refuses that, the report waits and no second parent is made.
				// The one exception is the session's own open automatic parent, which the report posts on as it did before the bind.
				await parentReady(job, currentCtx);
				if (!state.settled) return unsettledParent(job, currentCtx);
				if (!state.plan.parent) await ensureParent(job, { delegated: true, claimed: true }, currentCtx);
				return state.plan.parent && !state.plan.local ? { parent: state.plan.parent, workspace: state.plan.workspace } : undefined;
			},
			describeParent: (job, where, delegate) => describeParent(job, where, delegate),
		},
		held,
		// A delegate that begins arms the verdict cursor (see `./verdicts`), so a verdict on its comments is never missed.
		began: () => verdicts.arm(),
		inFolder: delegate => learning.noteDelegateFolder(delegate),
		debug, label: labels.request, bounded,
		clock: now,
		httpTimeout: () => setting("KATA_HTTP_TIMEOUT"),
	});
	const snapshotNow = (records = delegates.saved()): Snapshot => encodeSnapshot({ sessionId: currentId ?? "", ownSessions: state.ownSessions, plan: state.held && !state.settled && !state.plan.local ? state.held : state.plan, named: state.named, deletedParent: state.deletedParent, planned: mem.planned, teammate: state.leadTeammate,
		settlement: settlement.snapshot(), delegates: records.filter(r => !FINAL.has(r.state) || owesWork(r)), lead: mem.lead.saved(), swept: mem.swept, verdicts: mem.verdictCursor, unqualified: [...mem.unqualified.values()], hinted: [...mem.hinted], linkNotes: [...mem.linkNotes], native: savedNative(state.native), inboxName: mem.inboxName, moved: mem.moved,
		names: [...new Set([...mem.names, ...kata.names().earlier])].filter(asksList), listed: kata.names().listed, claims: claims.saved() });
	function persist(job: Job): boolean {
		mem.planned ||= state.plan.tasks.some(t => !runMade(t));
		// A task gained ends the stretch the parent's "stays open" line was said for, whoever gained it (a /todo command included).
		if (planOpen()) mem.namedParentTold = false;
		if (!currentId || !isLeadCall(job)) return false;
		const records = delegates.saved();
		// A finished record that changed goes in its own entry ahead of the snapshot, so the snapshot stays the last entry a mirror pass lands.
		// A record that runs again keeps its entry while it is saved: the snapshot after it holds the newer record.
		const kept = new Set<string>();
		for (const r of records) {
			kept.add(r.id);
			if (!FINAL.has(r.state)) continue;
			const encoded = JSON.stringify(r);
			if (state.finished.get(r.id) === encoded) continue;
			host.appendEntry(finishedEntry(namespace, r.id), encodeFinished(currentId, r.id, r));
			state.finished.set(r.id, encoded);
		}
		// A record no longer saved: its entry says so, or a resume would take the older one back.
		for (const id of state.finished.keys()) {
			if (kept.has(id)) continue;
			host.appendEntry(finishedEntry(namespace, id), encodeFinished(currentId, id));
			state.finished.delete(id);
		}
		// Until a bind has restored the saved snapshot, what the state holds is not the session's: the last good snapshot stays.
		if (!state.restored) return false;
		const data = snapshotNow(records);
		const encoded = JSON.stringify(data);
		if (encoded === state.lastSnapshot) return false;
		// `leaf` is the entry whose branch the mirror memory describes; a reload takes only snapshots whose leaf is on its branch. It moves
		// without the plan, so it is left out of the comparison above.
		const stamped = savedNative(state.native, true);
		host.appendEntry(SNAPSHOT_ENTRY, { ...data, ...(stamped ? { native: stamped } : {}) });
		state.lastSnapshot = encoded;
		return true;
	}

	// Serializes every plan mutation: tool calls, /todo, session reloads and delegate events. `within`: the job of the code that queues this one;
	// when it is a still-open batch's job, this one joins the batch, and one queued after the batch ended (a timer, a callback) queues as usual.
	// `background`: the job starts only when no other job of the queue waits, one at a time, unless `runBackground` runs it first.
	function serial<T>(fn: (job: Job) => Promise<T>, within: QueuedJob = NO_JOB, background = false): Promise<T> {
		const joined = within.batch?.open ? within.batch : undefined;
		if (background && !joined) return new Promise<T>((resolve, reject) => {
			waitingBackground.push({ ctx: within.ctx, run: job => fn(job).then(resolve, reject), reject });
			startBackground();
		});
		const run = joined ? joined.tail.then(() => fn(within)) : queue.then(() => {
			if (host.superseded?.()) throw new Error("another instance took this session over");
			return kata.operation({ ctx: within.ctx }, fn);
		});
		const settled = run.catch(() => undefined);
		if (joined) joined.tail = settled;
		else {
			queuedJobs++;
			queue = settled.then(() => { queuedJobs--; startBackground(); });
		}
		return run;
	}
	function startBackground(): void {
		const next = queuedJobs ? undefined : waitingBackground.shift();
		if (next) void serial(next.run, { ...NO_JOB, ctx: next.ctx }).catch(next.reject);
	}
	// Run by what must not overtake the background jobs (a session switch, the session's end, `idle`), inside its own job.
	async function runBackground(job: Job): Promise<void> {
		for (let next; (next = waitingBackground.shift());) await next.run(job);
	}
	// One job that keeps its place in the queue while `fn` queues further jobs (see todo.batch); it ends only when they all have, even one nothing waited for.
	function batch<T>(ctx: HostContext, fn: (job: QueuedJob) => Promise<T>): Promise<T> {
		return serial(async job => {
			const own: Batch = { open: true, tail: Promise.resolve() };
			try { return await fn({ ...job, batch: own }); }
			finally {
				for (let seen: unknown; seen !== own.tail;) { seen = own.tail; await seen; }
				own.open = false;
			}
		}, { ctx });
	}

	// Lets the ownership check skip `kata show`; the first `--if-match` write after it fails with `revision_conflict` if the task changed since the parent was read.
	function loadedRow(task: Task): KataIssue | undefined {
		if (!state.plan.parent || task.ticket) return undefined;
		const row = loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref);
		return row?.status === "open" && row.revision === task.revision ? row : undefined;
	}

	async function showParent(job: Job, parent: string, cwd: string): Promise<KataShow> {
		const shown = await kata.show(job, parent, cwd);
		const children = shown.children ?? [];
		if (!shown.issue || !Array.isArray(children) || children.some(c => !c || typeof c.title !== "string" || typeof c.short_id !== "string")) {
			throw new Error("kata show returned an invalid issue or children response");
		}
		return shown;
	}

	// `kata move` keeps old refs resolving but moves the issue and its open children to another project; follow the parent's.
	async function rehome(job: Job, shown: KataShow, old: string, cwd: string): Promise<void> {
		let current: string;
		try { current = await kata.qualify(job, shown.issue, cwd); }
		catch (error) { debug(error); return; }
		if (current === old || state.plan.parent !== old) return;
		settlement.renamePlan(ref => ref === old ? current : ref);
		moveTimed(ref => ref === old ? current : ref);
		state.plan.parent = current;
		state.aliases.add(old);
		if (mem.ownerChecked === old) mem.ownerChecked = current;
		saveParent({ parent: current, workspace: state.plan.workspace, sessionId: state.plan.sessionId, auto: state.plan.auto, label: state.plan.label });
	}

	// A project renamed in Kata leaves its old refs unknown; the issue's uid still finds it, under the new name. Undefined when that is not what failed.
	async function renamedRef(job: Job, error: unknown, ref: string, uid: string | undefined, cwd: string): Promise<string | undefined> {
		if (!uid || !isKataCode(error, "project_not_initialized")) return;
		try {
			const now = await kata.qualify(job, (await kata.show(job, uid, cwd)).issue, cwd);
			return now !== ref && shortIdOf(now) === shortIdOf(ref) ? now : undefined;
		} catch (failed) { debug(failed); }
	}
	// Rewrites every ref the session holds in the renamed project, given one issue's old and new ref.
	function renameProject(old: string, now: string): void {
		const from = projectOf(old);
		// A whole ref and nothing else: a title or a message that starts with one stays.
		const moved = (ref: string) => ref.startsWith(`${from}#`) && /^[0-9a-z]+$/.test(ref.slice(from.length + 1)) ? `${projectOf(now)}#${shortIdOf(ref)}` : ref;
		settlement.renamePlan(moved);
		delegates.renamePlan(moved);
		for (const task of new Set([...state.named, ...state.plan.tasks])) {
			if (task.ticket) task.ticket = moved(task.ticket);
			else task.ref = moved(task.ref);
		}
		nativeMirror.renameRefs(moved);
		moveTimed(moved);
		const parent = state.plan.parent ?? old;
		if (projectOf(parent) !== from) return;
		if (state.plan.parent !== parent) return;
		state.plan.parent = moved(parent);
		state.aliases.add(parent);
		if (mem.ownerChecked === parent) mem.ownerChecked = state.plan.parent;
		saveParent({ parent: state.plan.parent, workspace: state.plan.workspace, sessionId: state.plan.sessionId, auto: state.plan.auto, label: state.plan.label });
	}

	// The phase an item with none goes in: the plan's last, leaving out the phases made for subagents' items.
	const runMade = (t: Pick<Task, "phase">) => !!options.workflow?.owns(t.phase);
	const lastPhase = () => [...state.plan.tasks].reverse().find(t => t.phase && !isSubagentPhase(t.phase))?.phase;
	const defaultPhase = () => lastPhase() ?? "Tasks";
	// The parent's children that are the plan's: with a phase. A removed one is left out only while closed: reopened, it is open work again.
	const planHolds = (c: KataIssue) => typeof c?.metadata?.[META.phase] === "string" && (c.status !== "closed" || c.metadata[META.removed] !== true);
	const planTasks = (children: KataIssue[], parent: string) => tasksOf(children.filter(planHolds), parent, {
		delegated: c => delegates.heldBy(c.metadata) && teammateOf(c) !== ownTeammate(),
		holder: c => heldBySession(c, state.ownSessions),
		owner: (c, ref) => delegates.holds(ref) ? undefined : issues.elsewhere(c, ref),
	});

	// Who Kata says we are, asked once a session and only when an open item's owner may be somebody else: until it answers, no item counts as somebody else's.
	// An item under this session's own name that any teammate may take (`forAnyTeammate`) is no such item, so a plan nobody has started asks nothing.
	async function learnActor(job: Job, cwd: string, ref: string, read: readonly KataIssue[]): Promise<void> {
		if (!issues.confirmed(currentId) && read.some(i => i.status === "open" && i.owner && !(i.owner === issues.localActor() && forAnyTeammate(i, true)))) await actor(job, cwd, ref).catch(debug);
	}

	// `paired`: the ticket is also a plan task here (a pair an earlier release let in), so its close leaves a blocked item as it is.
	function closeNamed(ticket: string, shown: KataIssue, paired = state.plan.tasks.some(t => !t.ticket && sameRef(t.ref, ticket))) {
		for (const task of state.named) {
			if (task.ticket !== ticket || (paired && task.status === "blocked")) continue;
			if (OPEN.has(task.status)) { task.status = closedTaskStatus(shown.closed_reason); task.blocker = undefined; task.pr = undefined; task.prs = undefined; task.prState = undefined; }
			else if (task.status !== "completed") continue;
			delete task.reopened;
			task.shut = true;
		}
	}

	// An item done with its ticket's close is open again once the ticket is: under a new stamp, as its done comment and close are new ones.
	function reopenNamed(ticket: string): void {
		for (const task of state.named) {
			if (task.ticket !== ticket || !task.shut) continue;
			delete task.shut;
			if (!OPEN.has(task.status)) { task.reopened = task.status === "abandoned" ? "abandoned" : "completed"; task.status = "pending"; task.again = nextStamp(); }
		}
	}

	// A finished item's ticket is not read again on its own, so the open issues of its project are listed once per read, newest change
	// first: a ticket reopened after its close is in them, and one closed after its item was ticked is missing from a list that was not cut short.
	// A ticked item a mirrored host's list no longer holds is not watched for that close: it stays until something else reads its ticket.
	async function findReopened(job: Job, cwd: string): Promise<void> {
		const watched = (t: Task) => !!t.shut || !options.mirror || state.native.prev.has(t.content);
		const done = state.named.filter(t => t.status === "completed" && state.tidied.has(t.ticket!) && watched(t));
		await Promise.all([...new Set(done.map(t => projectOf(t.ticket!)))].map(async project => {
			try {
				const page: { issues?: KataIssue[]; truncated?: boolean } = JSON.parse(await kata.run(job, ["list", "--status", "open", "--project", project], cwd));
				for (const t of done) {
					if (projectOf(t.ticket!) !== project) continue;
					const listed = (page.issues ?? []).some(i => i.qualified_id === t.ticket);
					if (t.shut ? listed : !listed && !page.truncated) state.tidied.delete(t.ticket!);
				}
			} catch (error) { debug(error); }
		}));
	}

	// Runs in the settle's serial job, so it needs no queue slot.
	function patchItem(ref: string, issue?: KataIssue) {
		const parent = state.plan.parent;
		const task = parent && !state.plan.local && state.plan.tasks.find(t => !t.ticket && sameRef(t.ref, ref));
		if (issue) {
			const mapped = parent && planTasks([issue], parent)[0];
			if (task && mapped) { const { ref, url, at } = task; Object.assign(task, mapped, { ref, url, at }); }
			if (issue.status === "closed") closeNamed(ref, issue);
		} else if (task) { task.status = "pending"; task.released = undefined; }
		redraw();
	}

	// `heldOk`: a teammate that a delegate's keys explain (the lead's return) passes.
	async function ours(job: Job, ref: string, cwd: string, issue: KataIssue, heldOk = false): Promise<boolean> {
		const teammate = teammateOf(issue);
		if (issue.owner && issue.owner !== await actor(job, cwd, ref)) return false;
		return !teammate || teammate === ownTeammate() || (heldOk && delegates.heldBy(issue.metadata));
	}
	// The lead tidies only what is its own; a delegate tidies its assigned issue, its own plan's tasks and the tickets of its own ticket items, never the lead's plan (see Delegates.tidyClosed).
	async function tidy(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<number> {
		if (!isLeadCall(job)) {
			const assigned = delegates.agentOf(job.ctx ?? currentCtx)?.ref;
			if (!assigned) return issue.revision;
			if (!sameRef(assigned, ref)) {
				const ticketItem = state.named.some(t => t.ticket && sameRef(t.ticket, ref));
				const taskOfOwnPlan = !ticketItem && !!state.plan.parent && sameRef(assigned, state.plan.parent);
				if (!taskOfOwnPlan && !(ticketItem && await ours(job, ref, cwd, issue) && !delegates.heldBy(issue.metadata))) return issue.revision;
			}
			return delegates.tidyClosed(job, ref, cwd, issue, { by: "delegate" });
		}
		if (issue.status === "closed" && !await ours(job, ref, cwd, issue, true)) return issue.revision;
		return delegates.tidyClosed(job, ref, cwd, issue, { by: "lead", teammate: ownTeammate(), sessions: state.ownSessions });
	}

	// An item follows its ticket: completed when the ticket is closed, abandoned when closed as wontfix. Returns false when Kata answered nothing (it is down).
	// A ticket the mirror left open has nothing stale until a person closes it, so it is read once after its last item leaves open, then settled (`state.tidied`) until an item opens again.
	// Ticket reads that failed, for any reason: a stop reminder's read is good only when this stays put. `refused`: the tickets the last read Kata would not show.
	let failedReads = 0, unanswered = 0, refused: string[] = [];
	// The items that left this process's plan because their ticket was deleted, by ticket: a later op naming one says so.
	const goneItems = new WeakMap<Memory, Map<string, Task[]>>();
	const goneList = () => [...goneItems.get(mem)?.values() ?? []].flat();
	const goneNamed = async (job: Job, name: string): Promise<Task | undefined> => {
		const list = goneList();
		return list.length ? list.find(t => !!t.uid && name.includes(t.uid)) ?? (await namedBy(job, name, list))[0] : undefined;
	};
	// A ticket Kata has again was restored: its item left the plan with the deletion and has to be added again. Held in memory, so a restarted
	// session answers for a deleted ticket's item as for any name it does not have.
	async function goneItem(job: Job, gone: Task): Promise<ItemGone> {
		const back = await kata.show(job, gone.ticket!, state.plan.workspace).then(() => true, () => false);
		return new ItemGone(back ? goneRestoredLine(gone.content, gone.ticket!) : goneTicketLine(gone.content, gone.ticket!));
	}
	async function followTickets(job: Job, cwd: string, children: KataIssue[] = [], done = new Set<string>()): Promise<boolean> {
		let answered = true;
		refused = [];
		await findReopened(job, cwd);
		const follow = async (ticket: string): Promise<void> => {
			try {
				const read = await kata.show(job, ticket, cwd);
				const shown: KataIssue = read.issue;
				await issues.gone(job, ticket, cwd, shown);
				mem.ticketClosed.set(ticket, shown.status === "closed");
				goneItems.get(mem)?.delete(ticket);
				const url = webUrl(read.web_url);
				await learnActor(job, cwd, ticket, [shown]);
				const owner = delegates.holds(ticket) ? undefined : issues.elsewhere(shown, ticket, true);
				const steps = stepsOf(shown.metadata);
				for (const task of state.named) if (task.ticket === ticket) { task.url = url; task.owner = owner; task.uid = shown.uid; task.steps = steps; }
				if (shown.status !== "closed") {
					reopenNamed(ticket);
					if (!owner) await rewaitTicket(job, ticket, shown, cwd);
					const by = handedBackOf({ labels: read.labels ?? shown.labels, metadata: shown.metadata });
					const asks = asksPerson(shown.metadata ?? {}) || undefined;
					for (const task of state.named) if (task.ticket === ticket) { task.handedBack = task.status === "pending" ? by : undefined; task.asks = asks; }
					if (!state.named.some(t => t.ticket === ticket && OPEN.has(t.status))) state.tidied.add(ticket);
					return;
				}
				const child = state.plan.parent ? children.find(c => qualifiedRef(c, state.plan.parent!) === ticket) : undefined;
				let tidied = true;
				try {
					const revision = await tidy(job, ticket, cwd, shown);
					if (child) child.revision = revision;
					done.add(ticket);
				} catch (error) { debug(error); tidied = false; }
				closeNamed(ticket, shown, typeof child?.metadata?.[META.phase] === "string" || undefined);
				if (tidied) state.tidied.add(ticket);
			} catch (error) {
				debug(error);
				const held = state.named.filter(t => t.ticket === ticket);
				const now = await renamedRef(job, error, ticket, held.find(t => t.uid)?.uid, cwd);
				if (now) { renameProject(ticket, now); return follow(now); }
				if (isKataCode(error, "issue_not_found")) {
					state.named = state.named.filter(t => !held.includes(t));
					state.plan.tasks = state.plan.tasks.filter(t => !held.includes(t));
					if (held.length) goneItems.set(mem, (goneItems.get(mem) ?? new Map<string, Task[]>()).set(ticket, held));
					const open = held.find(t => OPEN.has(t.status));
					if (open) tellLead(`deleted:${ticket}`, deletedTicketLine(open.content, ticket));
				} else {
					failedReads++;
					if (isUnusable(error)) { unanswered++; answered = false; }
					else refused.push(ticket);
				}
			}
		};
		await Promise.all([...new Set(state.named.filter(t => OPEN.has(t.status) || !state.tidied.has(t.ticket!)).map(t => t.ticket!))].map(follow));
		return answered;
	}

	// A plain task the last read held and the parent no longer lists: one Kata has no issue for was deleted, and is told once.
	async function tellDeleted(job: Job, before: readonly Task[], children: readonly KataIssue[], parent: string, cwd: string): Promise<void> {
		const listed = new Set(children.map(child => qualifiedRef(child, parent)));
		// One restored is told again if it is deleted again.
		for (const ref of listed) mem.lead.untell(`deleted:${ref}`);
		await Promise.all(before.filter(t => !listed.has(t.ref)).map(t => kata.show(job, t.ref, cwd).then(() => undefined, error => {
			debug(error);
			if (isKataCode(error, "issue_not_found")) tellLead(`deleted:${t.ref}`, deletedItemLine(t.content, t.ref));
		})));
	}

	// A child closed outside the mirror (by the lead's shell, a person, a delegate) keeps what the plugin wrote while it was open; a failed write is tried again by the next read.
	async function tidyChildren(job: Job, children: KataIssue[], parent: string, cwd: string, done: ReadonlySet<string>): Promise<void> {
		for (const child of children) {
			if (child?.status !== "closed") continue;
			const ref = qualifiedRef(child, parent);
			if (done.has(ref)) continue;
			try { child.revision = await tidy(job, ref, cwd, child); }
			catch (error) { debug(error); }
		}
	}

	// The plugin's wait whose PR was changed or removed on the issue (`work.pr_url`) is written again for the PRs it has now, or ended when it has none.
	async function rewait(job: Job, ref: string, decision: KataIssue, prs: string[], { kind, reason }: Wait, cwd: string): Promise<KataIssue> {
		const state = decision.metadata?.[META.prState], old = typeof state === "string" ? state : undefined;
		if (prs.length) {
			const message = kind === "merge" ? waitingOnMerge(prs.join(", ")) : waitingOnReviewReason(prs.join(", "), reason);
			return plan.writeWait(job, ref, cwd, decision, { kind, prs, reason, message, old });
		}
		if (kind === "review") {
			const said = reason || blockedInPlanReason(wording.tool);
			return plan.writeWait(job, ref, cwd, decision, { kind: "block", prs, reason: said, message: said });
		}
		// Flagged before the wait goes, so a failure between the two is tried again.
		await flagForReview(job, { ref, review: hasLabel(decision, NEEDS_REVIEW) }, `${namespace}-native-unwaited:${digest(ref, String(decision.metadata?.[META.attentionMsg]))}`, unwaitedComment(decision.title), cwd);
		return plan.endWait(job, ref, cwd, (await kata.show(kata.fresh(job), ref, cwd)).issue);
	}
	// A question somebody put over a shown wait: marked unshown, so the wait comes back once it is answered, however it is cleared.
	const questionedWait = (meta: Record<string, unknown>): Wait | undefined => {
		const record = waitRecord(meta);
		return record && !record.was && standingQuestion(meta) ? { ...record, was: ["ok", null, record.prs[0]] } : undefined;
	};
	async function rewaitChildren(job: Job, children: KataIssue[], parent: string, cwd: string): Promise<void> {
		if (!isLeadCall(job)) return;
		for (const child of children) {
			const meta = child.metadata ?? {}, status = meta[META.status];
			if (child.status === "closed" || typeof meta[META.phase] !== "string" || (status !== "blocked" && status !== "completed" && !waitRecord(meta)?.was)) continue;
			const stale = oursToChange(meta) ? staleWait(meta) : undefined, due = stale ? undefined : pendingWait(meta), questioned = questionedWait(meta);
			const ref = (stale || due || questioned) && qualifiedRef(child, parent);
			if (!ref || delegates.holds(ref) || delegates.heldBy(meta) || heldBySession(child, state.ownSessions)) continue;
			if (stale && tellBadUrl(ref, meta)) continue;
			try {
				const read = await owned(job, ref, cwd, { mayClaim: "check", revision: child.revision });
				const after = questioned ? await work(job, ref, META.wait, JSON.stringify(questioned), cwd, read)
					: stale ? await rewait(job, ref, read, waitPrs(meta), stale, cwd)
					: await plan.writeWait(job, ref, cwd, read, due!, true, due!.kind === "merge" ? "completed" : "blocked");
				child.metadata = after.metadata;
				child.revision = after.revision;
			} catch (error) { debug(error); }
		}
	}
	// A reopen leaves `todo.removed`, which would hide the task again at its next close: the lead takes it off its own open ones.
	async function unmarkReopened(job: Job, children: KataIssue[], parent: string, cwd: string): Promise<void> {
		if (!isLeadCall(job)) return;
		for (const child of children) {
			if (child.status === "closed" || child.metadata?.[META.removed] !== true) continue;
			const ref = qualifiedRef(child, parent);
			if (delegates.holds(ref) || heldBySession(child, state.ownSessions)) continue;
			try {
				if (!await ours(job, ref, cwd, child)) continue;
				const after = await work(job, ref, META.removed, undefined, cwd, child);
				child.metadata = after.metadata;
				child.revision = after.revision;
			} catch (error) { debug(error); }
		}
	}
	// What the plugin writes on a ticket is kept with every item of it: it outlives the item's wait, and the item.
	function noteWrote(ticket: string, values: readonly string[]): void {
		for (const item of state.named) if (item.ticket === ticket) item.wrote = [...new Set([...item.wrote ?? [], ...values])];
	}
	// One wait fits on a ticket, and the session's items say which: while none of them is in progress the ticket shows the wait of one
	// still blocked, written here when it shows none or another of the plugin's.
	async function rewaitTicket(job: Job, ticket: string, shown: KataIssue, cwd: string): Promise<void> {
		const meta = shown.metadata ?? {}, record = waitRecord(meta), flag = meta[META.attention], message = meta[META.attentionMsg];
		const items = state.named.filter(t => t.ticket === ticket), blocked = items.filter(t => t.status === "blocked" && !!t.blocker);
		for (const item of blocked) if (item.pr) item.prState = item.pr === meta[META.prUrl] ? recordedPrState(meta) : undefined;
		if (!isLeadCall(job) || delegates.holds(ticket)) return;
		// A PR changed or removed on the ticket is the waiting item's from here on.
		const stale = oursToChange(meta) ? staleWait(meta) : undefined, moved = stale && blocked.find(t => t.blocker === stale.message);
		if (moved) {
			if (tellBadUrl(ticket, meta)) return;
			const url = waitPrs(meta)[0], prs = url ? [url, ...waitedPrs(moved).slice(1).filter(other => other !== url)] : [];
			moved.blocker = prs.length ? waitingOnReviewReason(prs.join(", "), stale.reason) : stale.reason || blockedInPlanReason(wording.tool);
			moved.pr = prs[0];
			moved.prs = prs.length > 1 ? prs : undefined;
			noteWrote(ticket, [moved.blocker, ...prs]);
		}
		try {
			const questioned = questionedWait(meta);
			if (questioned) { await work(job, ticket, META.wait, JSON.stringify(questioned), cwd, await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET })); return; }
			// Somebody working on the ticket keeps its flag clear; a question, a hand back, an open-children mark and an expired claim stay as they are.
			if (items.some(t => t.status === "in_progress") || standingQuestion(meta) || isHandBackAttention(message) || isStrandedAttention(message) || message === CLAIM_EXPIRED) return;
			const url = meta[META.prUrl], next = blocked.find(t => t.pr && t.pr === url) ?? [...blocked].reverse().find(t => t.pr) ?? blocked.at(-1);
			if (!next) {
				// The wait of an item that went while another was working; a close still owed keeps its park.
				if (record && items.some(t => t.status === "pending" && t.wrote?.includes(record.message))) await plan.endWait(job, ticket, cwd, await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }));
				return;
			}
			// Cleared by hand with no question: the wait is withdrawn.
			const cleared = (flag === undefined || flag === "ok") && message === undefined;
			if (cleared && record && !record.was && blocked.some(t => t.blocker === record.message)) return;
			if (!record?.was && blocked.some(t => t.blocker === message && flag === waitFlag(t.pr ? "review" : "block"))) return;
			// `work.pr_url` changes only from a PR the plugin wrote; over the agent's own, a PR wait stays with its item.
			const ours = typeof url === "string" && (items.some(t => t.wrote?.includes(url) || waitedPrs(t).includes(url)) || wroteReviewWait(meta, url));
			if (next.pr && url !== undefined && !ours) return;
			let decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET });
			const prs = next.pr ? waitedPrs(next) : [], opening = `${waitingOnReviewReason(prs.join(", "))}: `, said = next.blocker!;
			const recorded = meta[META.prState], old = (moved || url !== next.pr) && typeof recorded === "string" ? recorded : record?.old;
			await plan.writeWait(job, ticket, cwd, decision, { kind: next.pr ? "review" : "block", prs, reason: !next.pr ? said : said.startsWith(opening) ? said.slice(opening.length) : undefined, message: said, old }, true);
			next.prState = undefined;
		} catch (error) { debug(error); }
	}
	// `work.pr_state` is what some tool recorded: it is told, and closes nothing.
	function tellRecordedStates(job: Job): void {
		if (!isLeadCall(job)) return;
		for (const task of state.plan.tasks) {
			if (!waitsOnPr(task) || task.holder || task.owner || delegatedTask(task)) continue;
			const urls = waitedPrs(task), url = urls[0];
			if (!url) continue;
			const closed = prNoticeKey("pr-recorded-closed", task, url);
			if (task.prState === "closed") tellLead(closed, recordedClosedPrLine(url, refAndRow(task)));
			else {
				// Recorded as closed again later, it is news again.
				mem.lead.untell(closed);
				if (task.prState === "merged") tellLead(prNoticeKey("pr-recorded-merged", task, url), recordedMergedPrLine(url, refAndRow(task), urls.length));
			}
		}
	}
	// A `work.pr_url` changed to something no PR can be asked about: the wait on the earlier PR stays, and the lead is told what it needs.
	function tellBadUrl(ref: string, meta: Record<string, unknown>): boolean {
		const url = meta[META.prUrl];
		if (url === undefined || url === "" || waitPrs(meta).length) return false;
		tellLead(`pr-bad-url:${digest(ref, String(url))}`, badPrUrlLine(String(url), ref));
		return true;
	}
	const prNoticeKey = (kind: string, task: Task, url: string) => `${kind}:${digest(windowKey(task), url)}`;

	let loaded: KataIssue[] = [];
	let loadedParent: string | undefined;
	// The phase order the parent of `loaded` saves.
	let loadedPhases: string[] = [];
	// A submitted order the parent refused to save: the next rebuild saves it before it works out any link.
	let unsavedOrder: { parent: string; order: string[] } | undefined;
	// Tickets the plugin closed after the plan's rows were last read, which may still show them open.
	const closedSinceLoad = new Set<string>();
	// Set while a mirrored pass runs: it rebuilds the phase links once, at its end.
	let linksHeld = false;
	const windowKey = (task: Task) => task.ticket ? `${task.ticket}\n${task.content}` : task.ref || task.content;
	const noteAppeared = () => touched.seen.appear(state.plan.tasks.map(windowKey));
	const markPlanRead = () => { if (state.bound) state.planRead = true; };
	// A redraw that throws (a host context gone stale) never fails the read.
	function redraw() {
		try { if (currentCtx && main(currentCtx)) refresh(currentCtx); }
		catch (error) { debug(error); }
	}
	// An item no longer reopened is forgotten, so its next reopening is told too.
	function forgetReopened(): void {
		for (const task of state.plan.tasks) if (!task.reopened) mem.lead.untell(`reopened:${windowKey(task)}`);
	}
	// A host's list is compared with its own last send, so an item it still shows closed after its issue was reopened is told, once a reopening.
	// Judged as the lines are taken, on the plan as last read, under the titles the list has, and on the list: a result's own (`sent`), else (a view) the one
	// last submitted, whether or not its steps landed.
	function tellReopened(sent: ReadonlyMap<string, Status> = state.native.submitted ?? state.native.prev): void {
		if (!options.mirror) return;
		forgetReopened();
		for (const task of nativeMirror.listedTasks()) {
			if (task.reopened && OPEN.has(task.status) && leads(task) && task.reopened === sent.get(task.content)) tellLead(`reopened:${windowKey(task)}`, reopenedLine(task.content, task.ticket ?? task.ref, wording.list, task.reopened === "abandoned", wording.advice.dropAgain));
		}
	}
	async function load(job: Job, cwd: string): Promise<KataIssue[]> {
		const issues = await readPlan(job, cwd);
		forgetReopened();
		redraw();
		return issues;
	}
	async function readPlan(job: Job, cwd: string): Promise<KataIssue[]> {
		if (state.plan.local) { delete state.plan.error; state.plan.tasks = withNamed(state.plan.tasks); noteAppeared(); return []; }
		if (!state.plan.parent) { if (state.named.length) { if (await followTickets(job, cwd)) { delete state.plan.error; markPlanRead(); } } state.plan.tasks = withNamed([]); noteAppeared(); tellRecordedStates(job); return []; }
		const ref = state.plan.parent;
		try {
			const before = state.plan.tasks.filter(t => !t.ticket && !t.ref.startsWith("local-"));
			const shown = await showParent(job, ref, cwd);
			// A lapse is told by the read that shows it, whether or not a write follows.
			await issues.gone(job, ref, cwd, shown.issue);
			await rehome(job, shown, ref, cwd);
			state.plan.uid = shown.issue.uid;
			const children = shown.children ?? [];
			await tellDeleted(job, before, children, state.plan.parent!, cwd);
			loaded = children;
			loadedParent = state.plan.parent;
			loadedPhases = savedPhases(shown.issue.metadata?.[META.phases]);
			closedSinceLoad.clear();
			await learnActor(job, cwd, state.plan.parent!, children);
			const done = new Set<string>();
			const followed = await followTickets(job, cwd, children, done);
			await unmarkReopened(job, children, state.plan.parent, cwd);
			await tidyChildren(job, children, state.plan.parent, cwd, done);
			await rewaitChildren(job, children, state.plan.parent, cwd);
			state.plan.tasks = byPhase(withNamed(planTasks(children, state.plan.parent)), loadedPhases);
			// Kata still says in progress of a step nothing may be written to any more: it is not being worked on.
			// Nor once claimed again, until it is started.
			for (const task of state.plan.tasks) if (!task.ticket && claims.heldBack(task.ref, task.status === "in_progress", issues.lapsed(task.ref))) task.status = "pending";
			noteAppeared();
			tellRecordedStates(job);
			delete state.plan.error;
			if (followed) markPlanRead();
			return children;
		} catch (error) {
			const now = await renamedRef(job, error, ref, state.plan.uid, cwd);
			if (now && state.plan.parent === ref) { renameProject(ref, now); return readPlan(job, cwd); }
			state.plan.error = messageOf(error);
			orForgotten(error, ref);
			return readPlan(job, cwd);
		}
	}

	// A person can delete the automatic parent (Kata 0.22's TUI does it with X): the plan and its pending closes go with it, its tasks stay in Kata.
	// An explicit parent must exist, so `error` is rethrown.
	function orForgotten(error: unknown, ref: string, automatic = state.plan.auto === true && state.plan.parent === ref): void {
		if (!automatic || !isKataCode(error, "issue_not_found")) throw error;
		forget(ref);
	}
	function forget(parent: string) {
		settlement.dropPlan(parent);
		state.aliases.clear();
		// A saved binding without a parent: a resumed or forked session does not look for the deleted one again.
		saveParent({ parent: null, ...(state.plan.sessionId ? { sessionId: state.plan.sessionId } : {}) });
		restartPlan(withNamed([]));
		mem.planned = false;
		state.deletedParent = parent;
	}
	function restartPlan(tasks: Task[] = [], local = false, body?: string) {
		if (state.held && !state.settled) releaseStep();
		state.plan = { tasks, ...(local ? { local: true as const } : {}), ...(body ? { body } : {}), workspace: state.plan.workspace };
	}

	// Shown with every todo result until a new plan starts; a restored parent bound again ends it silently.
	function deletionNotice(started = false): string {
		const deleted = state.deletedParent;
		if (!deleted) return "";
		if (state.plan.parent || started) state.deletedParent = undefined;
		return state.plan.parent === deleted ? "" : parentDeletedLine(deleted);
	}

	function refresh(ctx: HostContext) {
		if (options.widget === false) return;
		const ui = uiOf(ctx);
		if (!ui?.setWidget) return;
		if (state.plan.error) { ui.setWidget(WIDGET, options.widget ? options.widget(view()) : [render(state.plan, wording, delegation, isDelegated)]); return; }
		if ((!state.plan.parent && !state.named.length) || state.plan.tasks.length === 0) {
			ui.setWidget(WIDGET, undefined);
			return;
		}
		const done = state.plan.tasks.filter(t => t.status === "completed" || t.waiting).length;
		const active = state.plan.tasks.find(t => t.status === "in_progress" && !t.owner);
		const blocked = state.plan.tasks.filter(t => t.status === "blocked").length;
		const delegated = state.plan.tasks.filter(isDelegated).length;
		const line = `Kata ${state.plan.parent ?? "tickets"} · ${done}/${state.plan.tasks.length} done${delegated ? `, ${delegated} delegated` : ""}${blocked ? ` · ${blocked} blocked` : ""}${active ? ` · ▶ ${active.content}` : ""}`;
		ui.setWidget(WIDGET, options.widget ? options.widget(view()) : [line]);
	}

	// An unregistered cwd is not an outage: Kata resolves it to the default or inferred project. Only an unusable Kata (missing executable, unreachable daemon) is down, and it is probed again next time.
	let probing: { cwd: string; aliases: Set<string>; done: Promise<boolean> } | undefined;
	async function askKata(job: Job, cwd: string): Promise<Asked> {
		// Always asked: an answer kept from before an outage would say Kata is back.
		try { await kata.run(kata.fresh(job), ["list", "--limit", "1"], cwd, { timeout: LIMITS.probeMs }); return { kind: "ok" }; }
		catch (error) {
			if (isKataCode(error, "project_not_initialized")) return { kind: "unbound", refusal: (error as KataError).info.data ?? {} };
			return isUnusable(error) ? { kind: "down", error } : { kind: "other", error };
		}
	}
	// Kata gives a second repository whose remote ends in a taken name a project of its own, and its refusal may carry no name for it: the plugin walks the same candidates, so its plan lands where `kata init` would link the folder.
	async function withInitName(job: Job, cwd: string, refusal: Record<string, unknown>): Promise<Record<string, unknown>> {
		const alias = typeof refusal.alias === "string" ? refusal.alias : undefined;
		if (alias !== undefined && !alias.startsWith("local://")) {
			if (refusal.project) return refusal;
			const project = await kata.initName(job, cwd, alias.replace(/\/+$/, "").replace(/\.git$/, ""));
			return project ? { ...refusal, project } : refusal;
		}
		// A `.kata.toml` or a configured default project names this folder's plans itself.
		if (refusal.project || setting("KATA_DEFAULT_PROJECT")?.trim()) return refusal;
		const local = await folders.locate(alias, cwd);
		return { ...refusal, local, named: await folders.marked(job, local, cwd) };
	}
	function probe(job: Job, cwd: string): Promise<boolean> {
		if (state.scope !== "unknown" && state.scope !== "down") return Promise.resolve(true);
		// A bind renews `aliases` with the rest of the state: what was asked before it is not the new state's.
		const { aliases } = state, session = currentId;
		if (probing?.cwd === cwd && probing.aliases === aliases) return probing.done;
		const done: Promise<boolean> = (async () => {
			const asked = await askKata(job, cwd);
			// A missing project or a refused login is an error, never a local plan.
			if (asked.kind === "other") throw asked.error;
			if (asked.kind === "down") { wentDown(asked.error); return false; }
			let refusal: Record<string, unknown> | undefined;
			try { refusal = asked.kind === "unbound" ? await withInitName(job, cwd, asked.refusal) : undefined; }
			catch (error) {
				if (!isUnusable(error)) throw error;
				wentDown(error);
				return false;
			}
			if (state.aliases !== aliases || currentId !== session) return true;
			// A parent set meanwhile has bound the scope already.
			if (state.scope !== "bound") state.scope = asked.kind === "unbound" ? "unbound" : "workspace";
			state.refusal = refusal;
			return true;
		})().finally(() => { if (probing?.done === done) probing = undefined; });
		probing = { cwd, aliases, done };
		return done;
	}
	// Kata answered a folder it had refused: the refusal no longer holds.
	function linked() {
		if (state.scope === "unbound") state.scope = "workspace";
		state.refusal = undefined;
	}
	function wentDown(error: unknown) {
		// A hub that does not answer leaves the scope as it is: the local daemon answers, so nothing turns session-local.
		if (!isHubOutage(error)) { state.scope = "down"; state.outage = messageOf(error); state.outageKind = outageKindOf(error); }
		debug(error);
	}

	// `unchosen`: the folder's project is chosen at the first plan, and may not be `project`.
	function candidate(cwd: string): { project?: string; label?: string; register?: boolean; unchosen?: boolean } {
		if (!state.refusal) return {};
		const configured = setting("KATA_DEFAULT_PROJECT")?.trim();
		if (configured) return { project: configured, label: repoLabel(repoName(path, state.refusal, cwd)) };
		return { project: inferredName(path, state.refusal, cwd), register: true, unchosen: !!state.refusal.local && !state.refusal.named };
	}

	// Earlier versions planned a `.kata.toml` name no ref can carry in a readable stand-in. Where this folder's open work is still there, the lead is told how to bring
	// it over, once a session for each stand-in. The plans are moved, never the project renamed: others may plan in it too.
	// `planned`: the project the plan's new parent went to; absent before the first plan.
	async function tellOldProject(job: Job, ctx: HostContext, cwd: string, planned?: string): Promise<void> {
		if (!isCurrentLead(ctx)) return;
		try {
			const found = await findKataToml(platform, path.resolve(cwd));
			const name = found && projectOfToml(found.text);
			// A name a ref can carry was always used as written.
			if (!name || !usedAsWritten(name) || refName(name) === name) return;
			// Told keys last the session: with nothing left behind, later calls read no project or issue again.
			const nothing = `old-project-none:${found.folder}:${name}`;
			if (mem.lead.known(nothing)) return;
			if (planned === undefined ? state.refusal && setting("KATA_DEFAULT_PROJECT")?.trim() : planned !== name) return;
			// The stand-ins: a Kata with folder projects got the readable name, an older one the slug.
			const former = new Set([refName(name), slug(name.replace(/\.git$/, ""), true) ?? slug(path.basename(path.resolve(cwd)), true) ?? "workspace"]);
			former.delete(name);
			const held = await kata.projects(job, cwd, true);
			// `create`: the written name has no project, and no line of this call has given the command for it.
			let create = !held.some(p => p.name === name), left = false;
			for (const old of former) {
				if (!held.some(p => p.name === old)) continue;
				const key = `old-project:${name}:${old}`;
				if (!mem.lead.known(key)) {
					const refs = await folders.openWork(job, old, found.folder, cwd);
					if (!refs.length) continue;
					tellLead(key, oldProjectMoveLine(old, name, refs, create), ctx);
					create = false;
				}
				left = true;
			}
			if (!left) mem.lead.once(nothing);
		} catch (error) { debug(error); }
	}

	// Registers the project new work goes to. A folder without a git remote chooses and marks its own here, at its first plan.
	async function destination(job: Job, cwd: string) {
		if (!state.refusal) return candidate(cwd);
		// The folder may have been linked or fixed since the refusal was read: Kata is asked again before a project is made for it.
		const asked = await askKata(job, cwd);
		if (asked.kind === "down" || asked.kind === "other") throw asked.error;
		if (asked.kind === "ok") { linked(); return candidate(cwd); }
		state.refusal = await withInitName(job, cwd, asked.refusal);
		const target = candidate(cwd), { refusal } = state;
		if (!target.register) return target;
		const local = refusal?.local as LocalFolder | undefined;
		if (!local) { await kata.createProject(job, target.project!, cwd); return target; }
		const project = await folders.take(job, local, target.project!, cwd);
		if (state.refusal === refusal) state.refusal = { ...refusal, named: project };
		return { ...target, project };
	}

	// `body`: an init's, kept for the parent the replay makes.
	function goLocal(ctx: HostContext, body?: string) {
		state.plan.local = true; delete state.plan.error;
		if (body) state.plan.body = body;
		settlement.schedule();
		if (warnedFor === (currentId ?? "")) return;
		warnedFor = currentId ?? "";
		uiOf(ctx)?.notify?.(goLocalNotice(state.outage, wording.tool), "warning");
	}

	async function replayLocal(job: Job, ctx: HostContext) {
		if (!state.plan.local || !await probe(job, ctx.cwd)) return;
		const local = state.plan.tasks.filter(t => !t.ticket);
		if (!local.length) { delete state.plan.local; markPlanRead(); return; }
		// A local step was not read yet: it is read now, before anything is created for it.
		let judged = local;
		const read = () => resolveNamed(job, judged, state.plan.workspace, () => true, true);
		const tickets = await read().catch(error => {
			if (!(error instanceof UnresolvedItem)) throw error;
			// A step whose ticket cannot be worked leaves the plan and the lead is told: kept, it would fail every replay.
			tellLead(`replay-ticket:${digest(error.message)}`, error.message, ctx, { keep: true });
			judged = judged.filter(t => !error.items.some(u => u.content === t.content));
			return read();
		});
		const plain = judged.filter(t => !tickets.has(itemKey(t)));
		const added: Task[] = [];
		const body = state.plan.body;
		restartPlan();
		try {
			if (plain.length) {
				const phases = [...new Set(plain.map(t => t.phase))].map(phase => ({ phase, items: plain.filter(t => t.phase === phase).map(t => t.content) }));
				await ensureParent(job, { list: phases, body, replayed: true }, ctx);
				if (state.plan.local) { restartPlan(withNamed(local), true, body); return; }
			}
			const cwd = state.plan.workspace;
			// A parent the session already had took no body at its creation: it goes on it as a comment.
			// With every step a ticket item no parent was made: the body has nowhere to go.
			if (body && !state.plan.parent) tellLead(`replay-body:${digest(body)}`, BODY_NOT_KEPT, ctx);
			else if (body && !(await kata.show(job, state.plan.parent!, cwd)).issue.body?.includes(sendable(body).trim())) await kata.run(job, ["comment", state.plan.parent!, "--idempotency-key", `${namespace}-plan-body:${digest(state.plan.parent!, body)}`, "--body", body], cwd);
			// Only what the local plan holds blocks: a task completed with its proof, or dropped, while Kata was down is no open blocker.
			const pool: Task[] = [];
			// The issue made or found for each step: a finished one of the same title may sit beside it.
			const refs = new Map<Task, string>();
			const order = [...new Set(local.map(t => t.phase))];
			for (const t of plain) {
				await create(job, { phase: t.phase, content: t.content, cwd, pool, order, status: t.status, since: t.at, made: ref => refs.set(t, ref) });
				// Completed without the proof its close needs, it is open again below, so it blocks the next phase like any open task.
				const made = pool.at(-1)!;
				if (t.status === "completed" && proofProblem(t.proof ?? {}, taskTail(made))) made.status = "pending";
			}
			for (const t of judged) {
				const ticket = tickets.get(itemKey(t));
				if (!ticket) continue;
				if (!state.named.some(n => itemKey(n) === itemKey(t))) { addNamed(t.phase, t.content, ticket); added.push(state.named.at(-1)!); }
				refs.set(t, state.named.find(n => itemKey(n) === itemKey(t))!.ref);
			}
			await load(job, cwd);
			const unsaved = await keepShape(job, cwd, submittedPhases(lastOrder(), order));
			if (unsaved) tellLead("phase-order", `Kata: ${unsaved}`);
			const replayed = (t: Task) => { const ref = refs.get(t); return ref === undefined ? undefined : state.plan.tasks.find(x => sameRef(x.ref, ref)); };
			for (const t of local) {
				const task = replayed(t);
				if (!task || t.status === "pending") continue;
				if (t.status === "completed" && proofProblem(t.proof ?? {})) tellLead(`replay-proof:${task.ticket ?? task.ref}`, completedWhileDownLine(task.content, task.ticket ?? task.ref), ctx);
				try {
					if (t.status === "completed" && proofProblem(t.proof ?? {})) {
						// omp's list marked it completed with no Kata close and has no blocked status: flag it for review, as the mirror does.
						if (!options.blockedStatus) await nativeMirror.flagCompleted(job, task, false, cwd);
						else await transition(job, task, "blocked", { reason: COMPLETED_WHILE_DOWN }, cwd);
					} else await transition(job, task, t.status, { ...t.proof, reason: t.blocker, prs: t.pr ? waitedPrs(t) : undefined }, cwd);
				} catch (error) {
					debug(error);
					const reason = replayFailedReason(t.status, messageOf(error));
					// omp's list has no blocked status and nothing unblocks a task there: the task is flagged for review with one comment instead.
					if (!options.blockedStatus) await flagForReview(job, task, `${namespace}-native-replay:${digest(task.ref)}`, replayFlagComment(reason, listName), cwd, afterLanded("label")).catch(debug);
					else await transition(job, task, "blocked", { reason }, cwd).catch(debug);
				}
			}
			// Each task keeps the window it had in the local plan, whatever the replay did to it: what the shell ran while Kata was down still counts for it.
			for (const t of local) {
				const task = replayed(t);
				if (task) touched.seen.carry(windowKey(t), windowKey(task));
			}
		} catch (error) {
			// Whatever Kata took stays; the unreplayed plan is retried (creates are idempotent).
			state.named = state.named.filter(t => !added.includes(t));
			restartPlan(withNamed(local), true, body);
			settlement.schedule();
			throw error;
		}
	}

	async function sessionParents(job: Job, sessionId: string, project: string | undefined, cwd: string, status: "open" | "closed"): Promise<any[]> {
		try { return JSON.parse(await kata.run(job, ["list", "--status", status, "--sort", "created", ...(project ? ["--project", project] : []), "--meta", `${keys.session}=${sessionId}`, "--label", keys.label, "--limit", status === "open" ? "2" : "20"], cwd)).issues ?? []; }
		catch (error) { if (project && isKataCode(error, "project_not_initialized")) return []; throw error; }
	}

	// Creation records session identity before the guarded claim can finish.
	async function sessionParentsAt(job: Job, id: string, cwd: string, status: "open" | "closed"): Promise<any[]> {
		const list = await sessionParents(job, id, candidate(cwd).project, cwd, status);
		const here = await canonicalPath(platform, cwd, cwd), found = [];
		for (const issue of list) {
			if (isAutomaticParent(namespace, issue, id, true) && await canonicalPath(platform, issue.metadata?.[keys.workspace] || ".", cwd) === here) found.push(issue);
		}
		return found;
	}

	// Only one this core created or bound counts: the session made it after it started on a closed one.
	async function closedParentOf(job: Job, id: string, cwd: string, since: number): Promise<Binding | undefined> {
		const found = (await sessionParentsAt(job, id, cwd, "closed")).find(issue => Date.parse(issue.created_at) > since && boundHere.has(issue.qualified_id));
		if (found) return { parent: found.qualified_id, workspace: found.metadata[keys.workspace], sessionId: id, auto: true, label: candidate(cwd).label };
	}

	// Whether the close an automatic parent now has is the plugin's own: the settlement audit closes under its own idempotency key, which Kata keeps on the close event.
	// An event that cannot be read counts as a person's close; after a purge that hides it, the close's message says whose it was. An outage is thrown: it is no answer.
	async function closedByPlugin(job: Job, ref: string, saved: string, cwd: string, issue: KataIssue): Promise<boolean> {
		const closedAt = issue.closed_at;
		if (!closedAt) return false;
		const window = ["--since", closedAt, "--until", new Date(Date.parse(closedAt) + 60_000).toISOString()];
		// `undefined`: that project holds no close of this issue.
		const inProject = async (project: string): Promise<boolean | undefined> => {
			const rows: any[] = JSON.parse(await kata.run(job, ["audit", "closes", "--project", project, ...window], cwd)).rows ?? [];
			const last = rows.filter(row => row.issue === issue.short_id).sort((a, b) => b.event_id - a.event_id)[0];
			if (!last?.event_id) return undefined;
			const page = JSON.parse(await kata.run(job, ["events", "--project", project, "--after", String(last.event_id - 1), "--limit", "1"], cwd));
			if (page.reset_required === true) return String(last.message ?? "").startsWith(`${namespace.toUpperCase()} session `);
			const event = page.events?.[0];
			if (event?.issue_uid !== issue.uid) return undefined;
			return event.type === "issue.closed" && Date.parse(event.payload?.closed_at) === Date.parse(closedAt) && String(event.payload.idempotency_key ?? "").startsWith(`${namespace}-parent-close:`);
		};
		// A project that answers with an error says nothing of the others.
		const ask = (project: string) => inProject(project).catch(error => {
			if (isUnusable(error)) throw error;
			debug(error);
			return undefined;
		});
		// `kata move` leaves an issue's earlier events in the project it left, which the saved ref may still name.
		const first = [...new Set([...saved.includes("#") ? [projectOf(saved)] : [], projectOf(ref)])];
		for (const project of first) {
			const found = await ask(project);
			if (found !== undefined) return found;
		}
		const others = await kata.projects(job, cwd).catch(error => {
			if (isUnusable(error)) throw error;
			debug(error);
			return [];
		});
		for (const { name } of others) {
			const found = first.includes(name) ? undefined : await ask(name);
			if (found !== undefined) return found;
		}
		return false;
	}

	// A closed one is never the session's parent for new work.
	async function automaticParentOf(job: Job, id: string, cwd: string): Promise<Binding | undefined> {
		const open = await sessionParentsAt(job, id, cwd, "open");
		if (open.length === 1) return { parent: open[0].qualified_id, workspace: open[0].metadata[keys.workspace], sessionId: id, auto: true, label: candidate(cwd).label };
	}
	// A restored local plan (`local`) replays into its parent itself, so none is found for it. `first`: a first plan is being made, so a
	// search Kata cannot answer leaves it local; any other caller gets the failure, so that no plan is shown as empty for it.
	async function probedSession(job: Job, ctx: HostContext, local = false, first = false): Promise<Binding | "down" | undefined> {
		if (!await probe(job, ctx.cwd)) return "down";
		const id = sid(ctx);
		if (!id || local) return;
		try { return await automaticParentOf(job, id, ctx.cwd); }
		catch (error) {
			if (!first || !isUnusable(error)) throw error;
			wentDown(error);
			return "down";
		}
	}

	const forkSource = (ctx: HostContext): string | undefined => forkSourceOf(ctx.sessionManager?.getHeader?.()?.parentSession);

	// Runs the Kata step a failed bind left (see `bind`) once Kata answers again, without the restore. Every caller runs in the serial queue; `retrying` keeps one that the step itself reaches from starting it again.
	// A Kata that is unreachable again keeps the step pending. Any other failure is the step's final answer: the bind starts over (`restored` false, so no save until it restored) and the next bind uses its caller's own ref.
	let retrying = false;
	// A hub outage backs the step's retry off (see `holdAgainst`); `force` (the model's own todo view, the user's /todo and /kata status) retries at once.
	async function retryKata(job: Job, ctx: HostContext, force = false): Promise<boolean> {
		const pending = state.pending;
		if (!pending || retrying || currentId !== sid(ctx)) return false;
		const inWindow = !!state.hubOutage && now() < state.hubOutage.retryAfter;
		if (!force && inWindow) return false;
		retrying = true;
		// A retry forced inside the backoff window that fails again keeps the wait it found.
		const found = force && inWindow ? state.hubOutage : undefined;
		try {
			if (!await probe(job, ctx.cwd) || state.pending !== pending) return false;
			await pending.run(job);
			if (state.pending !== pending) state.hubOutage = undefined;
			else if (found && state.hubOutage) state.hubOutage = found;
		} catch (error) {
			debug(error);
			if (state.pending !== pending) state.hubOutage = undefined;
			if (isUnusable(error)) {
				wentDown(error);
				if (state.pending === pending) {
					holdAgainst(error);
					if (found && isHubOutage(error)) state.hubOutage = found;
				}
				if (state.held) state.plan = { ...state.held, tasks: withNamed(state.held.tasks) };
			} else { state.pending = undefined; state.hubOutage = undefined; state.bound = false; state.restored = false; return true; }
		} finally { retrying = false; }
		return false;
	}
	// The held step failed with `error`: a hub outage waits 15 s before the next unforced retry, then twice as long each time it fails again, to 5 min; any other failure keeps no wait.
	function holdAgainst(error: unknown) {
		if (!isHubOutage(error)) { state.hubOutage = undefined; return; }
		const delay = state.hubOutage ? Math.min(state.hubOutage.delay * 2, LIMITS.hubRetryMaxMs) : LIMITS.hubRetryMs;
		state.hubOutage = { retryAfter: now() + delay, delay };
	}

	// Every consumer of the plan parent that is not a todo call (a report, a child start, a shutdown) passes here first: the step a refused bind left runs again, and a bind it ended starts over.
	async function parentReady(job: Job, ctx: HostContext, force = false): Promise<void> {
		if (await retryKata(job, ctx, force) && main(ctx)) await enter(job, ctx, { replay: false }).catch(debug);
	}

	// While the lead's bind has not settled, a report may still post on the session's own open automatic parent, which the bind would find as well; an explicit or stored parent waits for the bind.
	async function unsettledParent(job: Job, ctx: HostContext): Promise<Pick<Binding, "parent" | "workspace"> | undefined> {
		// Before the restore the stored parent is unknown (`held` is empty because the snapshot was not read, not because there is none), so an explicit one may exist.
		if (!state.restored) return undefined;
		if (explicitParent(parentSources(ctx, state.requestedRef)) || (state.held && !state.held.auto)) return undefined;
		const found = await probedSession(job, ctx).catch(error => { debug(error); return undefined; });
		return found && found !== "down" && (!state.held || state.held.parent === found.parent) ? { parent: found.parent, workspace: found.workspace } : undefined;
	}

	let restoredOnly = false;
	type BindOptions = { replay?: boolean; initRef?: string; live?: ReadonlySet<string>; resumed?: boolean; parkedPrMs?: () => number; first?: boolean; restoreOnly?: boolean };
	async function bind(job: Job, ctx: HostContext, { replay = true, initRef, live, resumed, parkedPrMs, first, restoreOnly }: BindOptions = {}) {
		let assigned: DelegateAssignment | undefined;
		if (!main(ctx)) { assigned = delegates.assignment(ctx); if (!assigned) return; }
		const priorEnded = mem.endedParent, priorTeammate = state.leadTeammate;
		// Read before the state is reset: a reader outside the queue must never see the empty plan across an await.
		const short = configuredRef();
		const cwdProject = short && !isQualifiedRef(short) ? await tomlProject(ctx.cwd).catch(() => undefined) : undefined;
		Object.assign(state, newState(path.resolve(ctx.cwd)));
		state.cwdProject = cwdProject;
		// A rebind of the same session keeps its teammate through the reset: no call runs without it.
		if (priorTeammate !== undefined && currentId === sid(ctx)) state.leadTeammate = priorTeammate;
		state.boundAgent = agentKey(ctx);
		state.sessionTeammate = assigned?.teammate;
		state.assignedRef = assigned?.ref;
		state.assignedBinding = assigned?.binding;
		const sources = parentSources(ctx, initRef, assigned);
		const requested = explicitParent(sources)?.parent;
		state.requestedRef = requested;
		const id = sid(ctx);
		// Only a bind that starts a session this core did not already hold restores delegates: /tree and a branch switch keep the same one.
		// A restore that asked Kata nothing entered no session: the bind after it is the session's first.
		const previous = restoredOnly ? undefined : currentId, isNew = previous !== id;
		restoredOnly = false;
		currentId = id;
		const forkedFlags = mem.flagged;
		if (isNew && main(ctx)) { if (previous !== undefined) delegates.carry(claims.marks().map(([ref]) => ref)); host.switched?.(ctx); newSession(); mem = newMemory(); signals.derived = undefined; if (previous !== undefined) ledger.reset(); }
		currentCtx = ctx;
		const branch: readonly any[] = main(ctx) ? ctx.sessionManager?.getBranch?.() ?? [] : [];
		state.finished = finishedWritten(branch, namespace, id);
		// A fork copies the source's entries and adopts its parent and ticket items, but not its retries (the source still owns those closes) nor its local plan (a second automatic parent).
		const { snapshot, source } = branchSnapshot(branch, namespace, id, { lead: main(ctx), source: () => forkSource(ctx) }, onBranch(branch));
		// A fork shares the tickets its source completed: a task the fork has open again is reopened afresh, which needs the source's flags.
		if (isNew && main(ctx) && source && source === previous) mem.flagged = forkedFlags;
		// The shell claims belong to the session: /tree and a branch switch keep it, a fork of it shares them, any other new session starts with none.
		if (!isNew || (source && source === previous)) touched.seen.rebind(); else touched = newShell();
		// What the actors ran belongs to the session too. The host says whether this start continues a session that had a life before this process (its runs are then unknown to this core); a start that says nothing counts as one, so the record stays silent.
		if (isNew && main(ctx) && !(source && source === previous)) { const known = resumed ?? options.resumed; ran.reset(known ?? true); unsaid = known === undefined ? id : undefined; }
		// A host that bound this session without knowing whether it was a resume (a mirrored list, a hook before its start) now says it started fresh: the lead's record is complete again.
		else if (!isNew && main(ctx) && resumed === false && unsaid === id) { unsaid = undefined; ran.fresh(); }
		// A forked session keeps the source id as the parent's owner: the parent's session_id metadata names it.
		const parentOwner = source ?? id;
		const saved = decodeSnapshot(snapshot);
		// A main session with no `KATA_TEAMMATE` is fixed here, before anything of the new session calls Kata, to the teammate it keeps for good: the saved one (a resume, in whatever folder; a fork inherits its
		// source's, since it counts as its source), else the name its address will have, computed from the folder and the session id without waiting for Kata's daemon to name the actor, else the host name when no
		// address is derived. The name Kata's daemon later derives for the address can differ only for a session resumed in another folder; the teammate stays as it was first fixed.
		if (main(ctx) && id && options.hostTeammate && !setting("KATA_TEAMMATE")) {
			const prefix = options.sessionInbox?.();
			state.leadTeammate = (isNew ? undefined : priorTeammate) ?? saved.teammate ?? (prefix && !setting("KATA_INBOX_USER") ? sessionName(prefix, platform.path, ctx.cwd, id) : options.hostTeammate);
		}
		mem.planned ||= saved.planned;
		// A fork takes the timed claims too: it works on what its source held.
		// With claims not keeping their expiry, what an earlier run saved of them is dropped here.
		if (!issues.keepsExpiry()) claims.clear();
		else if (isNew && main(ctx)) claims.restore(saved.claims, id);
		for (const name of saved.names) mem.names.add(name);
		// A fork derives an address of its own.
		if (isNew && !source && main(ctx)) mem.inboxName = saved.inboxName;
		// A resumed lead takes its queue and told keys back; a fork takes the told keys only: the queued lines are its source's to show.
		if (isNew && main(ctx)) { mem.lead.restore(saved.lead, { toldOnly: !!source }); mem.swept = saved.swept; }
		// A fork has no delegates of its own, so it reads no verdicts; a resumed lead goes on from the saved cursor.
		if (isNew && !source && main(ctx)) { mem.verdictCursor = saved.verdicts; mem.moved = saved.moved; for (const u of saved.unqualified) mem.unqualified.set(`${u.workspace}\0${u.ref}`, u); for (const h of saved.hinted) mem.hinted.add(h); mem.linkNotes = new Set(saved.linkNotes); }
		// A resumed lead keeps its saved sessions; a fork adds itself to its source's, so it works on what its source started.
		// A delegate has none: its own issue is held through the delegate keys, and the lead's tasks are not its to judge.
		state.ownSessions = id && main(ctx) ? [...new Set([id, ...(source ? [source] : []), ...saved.lineage])] : [];
		const stayDropped = settlement.restore(snapshot && !source ? snapshot : undefined, { arm: !restoreOnly });
		// Delegate records are in memory only: a resumed lead takes back the ones it saved (its snapshot and its finished entries). A fork leaves them to the source.
		if (isNew && !source && id && main(ctx)) { const restored = withLeftBehind(savedDelegates(branch, namespace, id, snapshot), host.leftBehind?.(id, branch)); if (!issues.keepsExpiry()) for (const record of restored) { delete record.timed; delete record.claimed; } delegates.restore(restored, job, live, host.ends?.(id)); if (restored.length) verdicts.arm(); }
		if (!source && saved.localPlan && !requested) state.plan = { ...saved.localPlan, workspace: state.plan.workspace };
		state.named = saved.named;
		state.stamp = Math.max(0, ...state.named.map(t => t.at || 0));
		// An earlier list shows the item done whose close a lapse has dropped since.
		for (const { done } of stayDropped) { const item = state.named.find(t => t.ref === done?.item); if (item?.status === "completed") reopenItem(item); }
		for (const item of state.named) if (item.pr && claims.wasDropped(droppedWaitId(item))) reopenItem(item);
		// A subagent's event may have found a lapse before this bind read what was owed (after a /reload): that is dropped now.
		if (isNew && main(ctx)) for (const [ref, mark] of claims.marks()) if (mark.lapsed) claimLapsed(ref, { held: false, waited: !!mark.dropped, closed: false }, !!mark.told);
		state.plan.tasks = withNamed(state.plan.tasks);
		// A deletion noticed without a todo result (shutdown, a drain, a pi launch) is still reported after a resume.
		state.deletedParent = saved.deletedParent;
		// The mirror continues from the list this branch's snapshot last mirrored, or from none: a tree move or a branch switch must not carry the old branch's.
		if (main(ctx) && options.mirror) nativeMirror.resume(ctx, snapshot, branch);
		// A whole-list host keeps no mirrored list, but it does keep what the plan held before it moved.
		else if (main(ctx)) state.native = nativeMirror.pastOf(snapshot);
		let stored = savedParent(branch, namespace, parentOwner, saved.parent);
		if (source && !snapshot) stored = stored && { ...stored, sessionId: parentOwner };
		if (state.plan.local && !requested) stored = undefined;
		// The saved snapshot and parent are back: from here a save keeps them, whatever the Kata step below does.
		state.held = stored && !state.plan.local ? { ...stored, tasks: saved.parent?.parent === stored.parent ? saved.parent.tasks : [] } as Plan : undefined;
		state.restored = true;
		// The saved plan stands for the one Kata would give; `held` keeps a save writing what was restored.
		if (restoreOnly) {
			if (state.held) state.plan = { ...state.held, tasks: withNamed(state.held.tasks) };
			restoredOnly = true;
			return;
		}
		// The step that asks Kata. A Kata that cannot be reached for the pin or the read of the plan parent counts as down (an answer such as not found is handled as `orForgotten` does): the lead runs on the restored parent and tasks, and
		// this step alone is run again (`retryKata`), never the restore above.
		const kataStep: PendingKata = { run: step };
		async function step(job: Job): Promise<void> {
			stepping = true;
			try { await stepBody(job); } finally { stepping = false; }
		}
		async function stepBody(job: Job): Promise<void> {
			const retrying = state.pending === kataStep;
			if (retrying) state.plan = { tasks: withNamed([]), workspace: state.plan.workspace };
			const choice = await decidePlanParent({ ...sources, stored, session: () => probedSession(job, ctx, state.plan.local, first) });
			if (choice.provenance === "down") { state.held = undefined; state.settled = true; await drain(job); state.bound = true; refresh(ctx); return; }
			const savedChoice = choice.saved;
			if (choice.parent && choice.keptShort) tellLead(`kept-short-ref:${choice.parent}`, keptQualifiedParentLine(choice.parent, choice.workspace), ctx);
			if (choice.parent) {
				const workspace = choice.workspace;
				let refused: { error: unknown } | undefined;
				const read = (ref: string) => (options.perEventProcess && void kata.projects(job, workspace).catch(debug), kata.pin(job, ref, workspace)).then(async qualified => {
						const { issue } = await kata.show(job, qualified, workspace);
						// Asked here, so that an outage holds the parent for a retry as one during the read of the parent does.
						const reopens = issue.status === "closed" && !isExplicitParent(choice) && (isNew || priorEnded === qualified) && await closedByPlugin(job, qualified, choice.parent!, workspace, issue);
						return { qualified, issue, reopens };
					});
				// KATA_REF keeps the old project name after a rename: the saved parent of that short id is the same issue (`renamedRef` checks the name is gone).
				const uid = saved.parent?.parent === choice.parent || choice.parent === configuredRef() && saved.parent?.parent && shortIdOf(saved.parent.parent) === shortIdOf(choice.parent) ? saved.parent.uid : undefined;
				let former: string | undefined;
				const shown = await read(choice.parent)
					.catch(async error => {
						const now = await renamedRef(job, error, choice.parent!, uid, workspace);
						if (!now) throw error;
						renameProject(choice.parent!, now);
						former = choice.parent;
						return read(now);
					})
					.catch(error => { try { orForgotten(error, choice.parent!, !isExplicitParent(choice) && savedChoice?.auto === true); } catch (thrown) { if (!isUnusable(thrown)) throw thrown; refused = { error: thrown }; } });
				if (refused) {
					const kept = state.held?.parent === choice.parent ? state.held.tasks : [];
					const held: Plan = { parent: choice.parent, workspace, sessionId: savedChoice?.auto && typeof savedChoice.sessionId === "string" ? savedChoice.sessionId : id, auto: !isExplicitParent(choice) && savedChoice?.auto === true, label: savedChoice?.label ?? assigned?.binding.label, tasks: kept };
					state.held = held;
					state.plan = { ...held, tasks: withNamed(kept) };
					wentDown(refused.error);
					holdAgainst(refused.error);
					// The bind's own drain runs before the step is pending, so no report it settles can start a retry inside it.
					if (replay && !retrying) await drain(job);
					state.pending = kataStep;
					state.bound = true;
					refresh(ctx);
					return;
				}
				if (shown) {
					const { qualified, issue } = shown;
					const owner = savedChoice?.auto && typeof savedChoice.sessionId === "string" && savedChoice.sessionId !== id ? savedChoice.sessionId : id;
					const auto = !isExplicitParent(choice) && isAutomaticParent(namespace, issue, owner, savedChoice?.auto);
					// A session that starts on an automatic parent somebody else closed leaves it closed, and a rebind (`/tree`) does wherever it moves to; one the session made since and closed is its own to reopen.
					// One the plugin closed (see `closedByPlugin`) is bound by a resume and a fork too, as by a running session: its next plan task reopens it.
					// A new fork never binds a parent somebody else closed, its source's included: it starts its own.
					const leftClosed = priorEnded === qualified, inProcessFork = !!source && previous !== undefined;
					if (auto && issue.status === "closed" && (isNew || leftClosed) && !shown.reopens) {
						mem.endedParent = qualified;
						// A whole-list host's list may repeat the items finished there: they are neither made again nor refused.
						if (isNew && !options.mirror) for (const task of saved.parent?.tasks ?? []) if (!OPEN.has(task.status)) state.native.past.set(task.content, false);
						// A new start begins again as a deleted parent's plan does: its next plan is its first, unless a parent bound below or a ticket item says otherwise.
						if (isNew && !inProcessFork) mem.planned = false;
						settlement.dropAutoParent(qualified);
						if (parentOwner && await probe(job, ctx.cwd)) {
							// The session's own open parent made since is bound; a fork looks under its own id, then its source's. A rebind or an in-process fork also binds
							// a closed one made since, which its next plan task reopens as in a running session; a new start or fork never binds a closed parent made since.
							const owners = [...new Set([id, parentOwner].filter((x): x is string => !!x))];
							let own: Binding | undefined;
							for (const who of owners) {
								own ??= await automaticParentOf(job, who, ctx.cwd);
								if (!isNew) own ??= await closedParentOf(job, who, ctx.cwd, Date.parse(issue.created_at));
							}
							if (own) { setParent(own); await load(job, own.workspace); }
						}
						markPlanRead();
					} else {
						// A delegate has no saved parent: its own items take the label its assignment carries.
						setParent({ parent: qualified, workspace, sessionId: owner, auto, label: savedChoice?.label ?? assigned?.binding.label });
						// The tasks the session saved are what the first read is compared with: a step deleted while it was away is told.
						if (saved.parent?.parent === choice.parent && !state.plan.tasks.some(t => !t.ticket)) state.plan.tasks = withNamed(structuredClone(saved.parent.tasks));
						// Later calls may still name the parent as it was.
						if (former) state.aliases.add(former);
						// A parent that carries this session's end marks is read again at its next prompt, which takes them back.
						if (auto && issue.status === "open" && issue.metadata?.[keys.ended] === id) carriesEnd = id;
						// An explicit parent loses its claim expiry for the session. A failed drop leaves the claim to Kata's sweep: bind logs that and goes on.
						if (isExplicitParent(choice)) await dropExpiry(job, qualified, workspace, issue).catch(logFailure("Kata claim expiry not dropped"));
						await load(job, workspace);
					}
				}
			}
			if (isNew && main(ctx)) await takeBackTicketEnds(job);
			state.held = undefined; state.pending = undefined; state.settled = true;
			// A retry started inside a drain (a report settling) leaves the rest to that drain.
			if (replay && !draining) await drain(job);
			state.bound = true; state.planRead = true;
			refresh(ctx);
			// Only a bind that starts a session looks at parked PRs (a resume, a fork or a new session); /tree and a branch switch do not.
			const sweepMs = options.perEventProcess ? parkedPrMs?.() : isNew ? LIMITS.parkedPrSweepMs : undefined;
			if (sweepMs !== undefined && sweepMs > 0 && main(ctx) && id) {
				const sweep: Promise<void> = sweepParked(parkedDeps, id, sweepMs).catch(debug).finally(() => { sweeping.delete(sweep); });
				sweeping.add(sweep);
			}
		}
		await step(job);
	}

	// Kata flags a claimed ticket when its session ends and only a claim or an attention start takes that back, so a resumed session does it for the tickets it still holds and plans.
	async function takeBackTicketEnds(job: Job): Promise<void> {
		const cwd = state.plan.workspace;
		for (const ticket of new Set(state.named.filter(t => OPEN.has(t.status) && !delegates.holds(t.ticket!)).map(t => t.ticket!))) {
			try {
				const shown: KataIssue = (await kata.show(job, ticket, cwd)).issue;
				if (shown.status !== "open" || !shown.owner || shown.metadata?.[META.attention] !== "needs-human" || shown.metadata[META.attentionMsg] !== SESSION_ENDED) continue;
				await clearAttention(job, ticket, cwd, await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET, silent: true }));
			} catch (error) { debug(error); }
		}
	}

	// The session starts' sweeps still running, for `tools.idle`.
	const sweeping = new Set<Promise<void>>();
	const parkedDeps: ParkedSweepDeps = {
		run: (...args) => (host.background ?? host.exec)(...args), now, debug, serial,
		plan: () => ({ id: currentId, local: !!state.plan.local, down: state.scope === "down", workspace: state.plan.workspace, tasks: state.plan.tasks }),
		sweepable: t => ((t.status === "blocked" && !!t.pr && !mem.lead.known(mergedConfirmKey(t))) || (!!t.waiting && !!t.prUrl)) && !delegatedTask(t) && !t.holder && !t.owner,
		key: task => windowKey(task),
		asked: () => mem.swept ?? [],
		saveAsked: (job, keys) => { mem.swept = keys.length ? keys : undefined; persist(job); },
		reload: async job => { await load(job, state.plan.workspace); },
		close: (job, task, urls) => closeParked(job, task, urls, state.plan.workspace),
		closedUnmerged: (task, url) => tellLead(prNoticeKey("pr-closed", task, url), closedPrLine(url, refAndRow(task))),
		toldClosed: (task, url) => mem.lead.known(prNoticeKey("pr-closed", task, url)),
		reopened: (task, url) => mem.lead.untell(prNoticeKey("pr-closed", task, url)),
		mergedWaiting: (task, urls) => tellLead(`pr-merged-waiting:${digest(task.ref, ...urls)}`, mergedWaitingLine(urls, refAndRow(task))),
		drain: async job => { await drain(job); persist(job); },
	};
	// A close Kata refuses for lack of confirmation is told once per state of the task as the lead sees it (title, status, PR, block reason, its own `verify.required`); the plugin's own writes (a session mark moved, a refused attempt's claim) never re-arm it.
	const mergedConfirmKey = (task: Task) => `pr-merged-confirm:${windowKey(task)}:${digest(task.content, task.status, task.prs?.join(" ") ?? task.pr ?? "", task.blocker ?? "", task.verify ?? "")}`;
	// Every close the plugin makes on finding a PR merged, deferred ones included, reads the issue first and goes only while it still waits on that PR:
	// open, `work.pr_url` that URL, the attention the park wrote, no open blocker, no open child. Otherwise nothing is written and the lead is told once per reason.
	// `cleared`: the park a deferred ticket or held close took off before its first attempt and may have left half cleared.
	// `others`: the ticket's other items. They write to the ticket too, which withdraws nothing: `work.pr_url` may be any PR written for them, a start or finish clears the attention, a plain block writes its reason.
	// `plainTask`: its close is held for the children of Workflow agents (see `holdForChildren`), so those do not stop it here. `recheck`: the next session start asks again.
	async function mergeHeldBack(job: Job, ref: string, urls: readonly string[], cwd: string, named: string, subject: string, { cleared, others = [], plainTask = false, recheck = true }: { cleared?: Cleared; others?: readonly Task[]; plainTask?: boolean; recheck?: boolean } = {}): Promise<boolean> {
		const url = urls[0]!, waited = urls.join(", ");
		const shown: KataShow = await kata.show(kata.fresh(job), ref, cwd);
		const { issue } = shown, why: string[] = [];
		if (issue.status !== "open") { why.push(mergeHold.closed); recheck = false; }
		else {
			const meta = issue.metadata ?? {}, prUrl = meta[META.prUrl], attention = meta[META.attention], message = meta[META.attentionMsg], wait = clearedBy(issue, cleared) ?? { attention, message };
			const record = waitRecord(meta), prWait = record && record.kind !== "block" ? record : undefined;
			const named = prUrl === url || (others.length > 0 && typeof prUrl === "string" && (prWait?.prs[0] === prUrl || wroteReviewWait(meta, prUrl) || others.some(other => other.wrote?.includes(prUrl))));
			if (!named) { why.push(mergeHold.otherPr(prUrl)); recheck = false; }
			// The issue's own wait must name exactly the PRs found merged; a sibling item's names its own.
			// A recorded wait nothing shows yet is as good as written.
			const ours = (wait.attention === "needs-human" && isPrWaitMessage({ ...meta, [META.attentionMsg]: wait.message }, named && prUrl !== url ? prUrl as string : waited))
				|| ((wait.attention === undefined || wait.attention === "ok") && !!prWait?.was && prWait.prs.join(", ") === waited);
			const theirs = others.length > 0 && ((attention === "ok" && message === undefined) || (attention === "stuck" && others.some(other => other.status === "blocked" && other.blocker === message))
				|| (wait.attention === "needs-human" && wait.message === (prWait?.message ?? meta[META.prWait]) && others.some(other => other.status === "blocked" && other.blocker === wait.message)));
			// Behind somebody's question the wait is asked about again once that is gone.
			if (!ours && !theirs) { why.push(mergeHold.attention(attention, message)); if (!(prWait?.was && standingQuestion(meta))) recheck = false; }
			const blockers = (shown.links ?? []).filter(l => l.type === "blocks" && l.to.uid === issue.uid && l.from.status !== "closed").map(l => l.from.qualified_id ?? l.from.short_id);
			if (blockers.length) why.push(mergeHold.blockers(blockers));
			const children = plainTask ? held.stranded(shown, ref, undefined) : openChildren(shown, ref);
			if (children.length) why.push(mergeHold.children(children));
		}
		if (!why.length) return false;
		tellLead(`pr-merged-held:${subject}:${digest(waited, ...why)}`, mergedNotClosedLine(waited, named, why, recheck));
		return true;
	}
	async function closeParked(job: Job, task: Task, urls: string[], cwd: string): Promise<void> {
		const url = urls.join(", ");
		const named = refAndRow(task);
		const key = `pr-merged:${windowKey(task)}`;
		const confirmKey = mergedConfirmKey(task);
		const others = task.ticket ? state.named.filter(other => other !== task && other.ticket === task.ticket) : [];
		if (await issues.waitDropped(job, task.ticket ?? task.ref, cwd)) return;
		if (await mergeHeldBack(job, task.ticket ?? task.ref, urls, cwd, named, windowKey(task), { others, plainTask: !task.ticket })) return;
		try { await transition(job, task, "completed", { message: mergedCloseMessage(task.content, url), evidence: urls.map(u => `pr:${u}`) }, cwd, undefined, false); }
		catch (error) {
			if (error instanceof ConfirmationRequired) { tellLead(confirmKey, mergedUnconfirmedLine(urls, error.ref, wording, task.content.replace(/\s+/g, " ").trim())); return; }
			if (!(error instanceof ClosePending)) throw error;
			tellLead(key, error instanceof ChildrenHeld
				? mergedHeldLine(url, named)
				: mergedDelayedLine(url, named));
			return;
		}
		// A ticket item that is not its ticket's last open item only notes the done on the ticket, which stays open.
		tellLead(key, task.ticket && mem.ticketClosed.get(task.ticket) !== true
			? mergedTicketOpenLine(url, named, task.ticket)
			: mergedClosedLine(url, named));
	}

	// The Kata step a refused bind left holds the parent it was bound to. A parent set or dropped by anything else (an adopted ref, a deleted parent's restart) ends that step: running it again would put the old parent back over the new one, and the snapshot would keep naming the old one.
	// Not while the step itself runs: its own parent changes are the step's answer, and the restored plan stays what a save writes until it ends.
	let stepping = false;
	function releaseStep() {
		if (stepping) return;
		state.pending = undefined; state.hubOutage = undefined; state.held = undefined; state.settled = true;
	}

	function setParent(binding: Binding) {
		if (state.held && !state.settled && state.held.parent !== binding.parent) releaseStep();
		labelLead(binding.parent);
		state.scope = "bound";
		markPlanRead();
		if (!binding.auto) settlement.dropAutoParent(binding.parent);
		if (state.plan.parent === binding.parent && state.plan.workspace === binding.workspace && state.plan.auto === binding.auto && state.plan.label === binding.label) return;
		if (state.plan.parent !== binding.parent) state.aliases.clear();
		state.plan = { ...binding, tasks: withNamed(state.plan.parent === binding.parent ? state.plan.tasks : []) };
		if (binding.auto) { settlement.addAutoParent(binding); boundHere.add(binding.parent); }
		void box.rescope().catch(debug);
		saveParent(binding);
	}

	// A claim or `/todo ref` sets the parent of the session's first plan only.
	const hasPlanned = () => mem.planned ||= state.plan.tasks.some(t => !runMade(t));
	// A ticket the lead was told to claim is its own work: its claim is kept, never adopted, never told. A claim note made before the hint goes with it.
	const hintedRef = (ref: string) => [...mem.hinted].some(h => sameRef(h, ref));
	// The set holds qualified refs. A bare id the readers meet is matched by its short id (`sameRef`): it cannot be qualified without asking Kata, and a claim of another project's
	// same short id left unadopted and untold costs less than adopting the ticket the lead was told to take. Only removal needs the exact qualified ref.
	function noteHint(ref: string): void {
		mem.hinted.add(ref);
		for (const [key, note] of mem.claimNotes) if (sameRef(note.ref, ref)) mem.claimNotes.delete(key);
		persist(NO_JOB);
	}
	// The original error is kept as the `cause`, so outage detection still finds it.
	async function retireStep<T>(old: string, fn: () => Promise<T>): Promise<T> {
		try { return await fn(); }
		catch (error) {
			if (!(error instanceof Error)) throw error;
			const message = retireFailedMessage(old, error.message);
			const wrapped = error instanceof KataError ? new KataError(message, error.info) : new Error(message);
			Object.assign(wrapped, { cause: error });
			throw wrapped;
		}
	}
	// An empty automatic parent is retired as superseded: the read-only checks come first, then the claim's expiry is dropped, then the close, so a failure before the close changes nothing.
	// A close that fails after the drop leaves the plan bound to the old parent, still open and automatic, and the claimed issue without its expiry.
	async function adopt(job: Job, ref: string, ctx: HostContext, workspace = ctx.cwd, beforeBind?: () => Promise<void>) {
		const parent = await kata.pin(job, ref, workspace);
		const from = state.plan.parent && state.plan.parent !== parent ? state.plan.parent : undefined;
		const old = from && state.plan.auto ? from : undefined;
		// The items of the host's agent runs the old parent holds, whatever its kind, move to the adopted parent: they are the run's, not a plan's.
		let moving: KataIssue[] = [];
		const runKids = (kids: readonly KataIssue[]) => kids.filter(c => options.workflow?.ownsChild(c, qualifiedRef(c, from!)));
		// An automatic parent with no other children only marks the session; retire it rather than leave an empty child that can never auto-close.
		const retire = old ? await retireStep(old, async () => {
			const shown = await kata.show(job, old, state.plan.workspace).catch(error => orForgotten(error, old));
			const kids = shown?.children ?? [];
			moving = runKids(kids);
			if (shown?.issue.status !== "open" || moving.length !== kids.length) return undefined;
			return (await plan.releaseToClose(job, old, state.plan.workspace, shown.issue, {}))?.revision;
		}) : undefined;
		if (from && !old) moving = runKids((await kata.show(job, from, state.plan.workspace).catch(error => { debug(error); return undefined; }))?.children ?? []);
		// A failed drop fails adopt: the explicit parent was asked for, so its claim must not be left to Kata's sweep.
		await dropExpiry(job, parent, workspace);
		await beforeBind?.();
		let at = retire;
		if (from && moving.length) {
			try {
				for (const child of moving) await kata.run(job, ["edit", qualifiedRef(child, from), "--parent", parent], state.plan.workspace);
				if (at !== undefined) at = (await kata.show(job, from, state.plan.workspace)).issue.revision;
			} catch (error) {
				debug(error);
				at = undefined;
			}
		}
		if (old && at !== undefined) {
			await retireStep(old, () => kata.run(job, ["close", old, "--if-match", String(at), "--superseded-by", parent, "--message", adoptedParentClose(parent)], state.plan.workspace));
			settlement.dropAutoParent(old);
		}
		setParent({ parent, workspace: path.resolve(workspace), sessionId: sid(ctx), auto: false });
		await load(job, workspace);
	}

	const citedRef = (cited: { ref: string }) => state.plan.tasks.find(t => t.content === cited.ref)?.ref ?? cited.ref;
	const commentTakeover = (job: Job, ref: string, from: string, to: string, revision: number, kind: string, cwd: string) =>
		kata.run(job, ["comment", ref, "--idempotency-key", `${namespace}-takeover:${digest(ref, from, to, String(revision))}`, "--body", takeoverComment(to, from, kind)], cwd);

	// After a takeover: when the plan's parent is the automatic parent of a session whose task was just taken over (`previous`), taking over its work takes the parent too: the mark moves to this session.
	// A parent this actor cannot write to stays explicit; an outage or a Kata error is not a refusal and propagates.
	async function takeAutomaticParent(job: Job, session: string, previous: ReadonlySet<string>, cwd: string): Promise<void> {
		const parent = state.plan.parent;
		if (!parent || state.plan.auto || state.plan.local) return;
		const shown = (await kata.show(job, parent, cwd)).issue;
		const made = shown.metadata?.[keys.session];
		if (shown.status !== "open" || shown.metadata?.[keys.auto] !== true || typeof made !== "string" || !previous.has(made)) return;
		let decision: KataIssue;
		try { decision = await owned(job, parent, cwd, { mayClaim: "check", who: { takeover: true }, silent: true }); }
		catch (error) { if (error instanceof KataError || outageOf(error)) throw error; return; }
		await commentTakeover(job, parent, made, session, decision.revision, "which made it as its automatic parent", cwd);
		let current = await owned(job, parent, cwd, { mayClaim: "check", who: { takeover: true } });
		// The sessions it is taken from may still be running: each still closes it if it is the last to end (see `isAutomaticParent`).
		const shared = String(current.metadata?.[keys.shared] ?? "").split(",").filter(other => other && other !== session && other !== made);
		current = await work(job, parent, keys.shared, [...shared, made].join(","), cwd, current);
		await work(job, parent, keys.session, session, cwd, current);
		setParent({ parent, workspace: state.plan.workspace, sessionId: session, auto: true, label: state.plan.label });
	}

	const candidatesOf = (error: unknown): Candidate[] => {
		const list = (error as KataError).info?.data?.candidates;
		return Array.isArray(list) ? list.filter((c): c is Candidate => !!c && typeof c.qualified_id === "string" && typeof c.title === "string") : [];
	};
	// What `kata create --json` prints: the new issue's event, or on a replay the first create's.
	type CreateOutput = { issue?: KataIssue; event?: { project_name?: string } | null; original_event?: { project_name?: string } };

	// The refs a new issue may link to: a link writes both ends, so none goes to an issue whose timed claim lapsed.
	async function unlapsed(job: Job, refs: string[], cwd: string): Promise<string[]> {
		const kept: string[] = [];
		for (const ref of refs) if (!await issues.gone(job, ref, cwd)) kept.push(ref);
		return kept;
	}

	// Creates under a key only this plugin uses, so a replay returns the first create's issue. Kata fingerprints that create (effective priority, session mark, parent teammate), so a changed one is refused with `idempotency_mismatch`; the issue it names is still this key's and is adopted. No priority is passed, so a broken [create] section fails with Kata's own validation error.
	// `--force-new` skips Kata's look-alike soft-block, since keyed issues are deliberate. With `lookalikes` the create goes without it first; on `duplicate_candidates`
	// it is made all the same, related to the open ones `lookalikes` picks, and returns all it picks. `args` ends with `--` and the title.
	async function keyedCreate(job: Job, key: string, args: string[], cwd: string, lookalikes?: LookalikeFilter, bare = false): Promise<Created | { deleted: string; error: unknown }> {
		let out: CreateOutput, alike: Lookalike[] | undefined;
		const run = (force: boolean, related: string[] = []) => kata.run(job, ["create", "--idempotency-key", key, ...(force ? ["--force-new"] : []), ...args.slice(0, -2), ...related.flatMap(ref => ["--related", ref]), ...args.slice(-2)], cwd, bare ? { bare } : undefined);
		try {
			try { out = JSON.parse(await run(!lookalikes)); }
			catch (error) {
				if (!lookalikes || !isKataCode(error, "duplicate_candidates")) throw error;
				alike = await lookalikes(candidatesOf(error));
				const related = await unlapsed(job, alike.filter(a => a.status === "open" && !args.includes(a.ref)).map(a => a.ref), cwd);
				try { out = JSON.parse(await run(true, related)); }
				// A link Kata refuses (a claim the other issue needs, say) must not lose the item: it is made without the links, and the lead is still told.
				catch (refused) {
					if (!related.length || !(refused instanceof KataError || refused instanceof LapsedRefused) || (refused instanceof KataError && (isUnusable(refused) || refused.info.data?.uid !== undefined))) throw refused;
					out = JSON.parse(await run(true));
				}
			}
		}
		catch (error) {
			const { uid, qualified_id: qualified } = (error as KataError).info?.data ?? {};
			if (typeof uid !== "string") throw error;
			if (isKataCode(error, "idempotency_deleted")) return { deleted: uid, error };
			if (!isKataCode(error, "idempotency_mismatch") || typeof qualified !== "string") throw error;
			try { const shown = await kata.show(job, qualified, cwd); return { ref: qualified, issue: { ...shown.issue, labels: shown.labels }, adopted: true, ...(alike?.length ? { alike } : {}) }; }
			catch (showError) { if (isKataCode(showError, "issue_not_found")) return { deleted: uid, error }; throw showError; }
		}
		const event = out?.event ?? out?.original_event;
		if (typeof out?.issue?.short_id !== "string" || !event?.project_name) throw new Error("kata create returned no issue identity");
		return { ref: qualify(out.issue.short_id, event.project_name), issue: out.issue, ...(out.event ? {} : { replayed: true as const }), ...(alike?.length ? { alike } : {}) };
	}

	// A closed plan task holds nothing: once reopened it is this session's, whoever's mark it still carries.
	async function reopen(job: Job, ref: string, cwd: string, closed: KataIssue, mayClaim: boolean | "check" = false): Promise<KataIssue> {
		await kata.run(job, ["reopen", ref], cwd);
		return owned(job, ref, cwd, { mayClaim, revision: nextRevision(closed), who: { takeover: true } });
	}

	const finished = (issue: KataIssue) => closedTaskStatus(issue.closed_reason) === "completed";
	// A closed replay is brought back only when it was dropped and is still the child of this title that the create asks for.
	const restorable = (issue: KataIssue, title: string) => !finished(issue) && issue.title.trim() === title.trim() && loaded.some(c => c.uid === issue.uid);

	// Whether a create answered with an issue that is not the step asked for. A step finished offline (`open` false) keeps an issue closed
	// after it was planned (`since`), which an earlier replay closed; one closed before is another plan's.
	async function otherStep(job: Job, { ref, issue, replayed, adopted }: Created, phase: string, content: string, cwd: string, open: boolean, since: number): Promise<boolean> {
		// The key holds the phase an issue was made under. One moved since (see `movePhases`) is no longer the step of that name.
		if ((replayed || adopted) && typeof issue.metadata?.[META.phase] === "string" && issue.metadata[META.phase] !== phase) return true;
		if (issue.status === "closed") return (open || Date.parse(issue.closed_at ?? "") < since) && !restorable(issue, content);
		if (!replayed && !adopted) return false;
		if (issue.title.trim() !== content.trim()) return true;
		if (loaded.some(c => c.uid === issue.uid)) return false;
		const under = (await kata.show(job, ref, cwd)).parent?.qualified_id;
		return !under || !namesPlanParent(state.plan.parent, state.aliases, under);
	}

	// `pool`: the plan's tasks as the caller sees them; the new task joins it as its last entry, so the next create of the same call (the plan is not reloaded between them) waits on it too.
	// `tickets`: the tickets the call plans as ticket items, whatever their order in it: an item citing one is no cite.
	type NewTask = { phase: string; content: string; cwd: string; pool: Task[]; status?: Status; given?: string; keyed?: string; meta?: readonly (readonly [string, string | undefined])[]; owner?: string; made?: (ref: string, fresh: boolean, issue: KataIssue) => void; tickets?: readonly string[]; since?: number; order?: readonly string[] };
	const metaArgs = (meta: NewTask["meta"] = []) => meta.flatMap(([key, value]) => value === undefined ? [] : ["--meta", `${key}=${value}`]);
	async function create(job: Job, { phase, content, cwd, pool, status = "pending", given, keyed, meta, owner, made, tickets = [], since = 0, order = loadedPhases }: NewTask): Promise<KataIssue | undefined> {
		refuseUnread([[content, itemRead(job, content)]]);
		const parent = state.plan.parent;
		// Owned from the start, so `kata next --claim` offers a pending item to nobody. The teammate comes with the first start or block (`forAnyTeammate`).
		const holder = owner ?? await actor(job, cwd, parent);
		const before = blockersFor(phase, pool.filter(t => !settlement.owesRemoval(t.ref) && !t.leftOut), order), blockers = await unlapsed(job, before.map(t => t.ref), cwd);
		const due = before.filter(t => blockers.includes(t.ref));
		// An item that cites a ticket (not the plan's own parent, nor another item of the plan) gets a related link to it, and the lead a line saying it got its own issue.
		const planned = (ref: string) => namesPlanParent(parent, state.aliases, ref) || tickets.some(t => sameRef(t, ref)) || [...pool, ...state.named].some(t => sameRef(t.ref, ref) || (!!t.ticket && sameRef(t.ticket, ref)));
		const cites = content.includes("#") ? await unlapsed(job, qualifiedRefs(content, await kata.projectNames(job, cwd)).filter(ref => !planned(ref)), cwd) : [];
		const base = keyed ?? `${namespace}-kata:${digest(parent!, phase, content)}`;
		const args = (related?: string) => [
			"--parent", parent!, "--project", projectOf(parent!), ...(given === undefined ? [] : ["--body", given]),
			"--meta", `${META.phase}=${phase}`, ...(meta?.some(([key]) => key === META.status) ? [] : ["--meta", `${META.status}=pending`]), "--owner", holder, "--meta", `${META.links}=${due.map(t => t.uid).join(",") || "none"}`, ...(markingSession(job) ? ["--meta", `${SESSION_KEY}=${markingSession(job)}`] : []),
			"--label", PLAN_LABEL, ...(state.plan.label ? ["--label", state.plan.label] : []),
			...metaArgs(meta), ...blockers.flatMap(ref => ["--blocked-by", ref]), ...(related ? ["--related", related] : []), "--", content,
		];
		// A cited ref Kata has no issue for (a GitHub ref, say) is only text: the next cited ref is tried, and none left gives no link and no line.
		// Any other refusal of the link (a federated or archived project, a claim the cited issue needs) creates the item without it; the line stays.
		let key = base, cited: string | undefined, created: Created | { deleted: string; error: unknown } | undefined, deleted: string | undefined;
		// A listed step of the lead's, not a spawn's item: no writer, no wait.
		const recorded = !keyed && isLeadCall(job) ? nativeMirror.sending(content) : undefined;
		if (recorded) await recorded;
		// A spawn's item (`keyed`) is the lead's whatever context its queued job carries. A delegate's own plan looks at nothing.
		const lookalikes: LookalikeFilter = async candidates => isLeadCall(job) || keyed !== undefined ? outsideLookalikes(job, content, candidates, state.plan.workspace, pool) : [];
		for (const spent = new Set<string>(); ;) {
			const linkable = [...cites];
			created = undefined;
			while (!created) {
				cited = linkable[0];
				try { created = await keyedCreate(job, key, args(cited), cwd, lookalikes); }
				catch (error) {
					if (!cited || !(error instanceof KataError || error instanceof LapsedRefused) || isUnusable(error)) throw error;
					if (isKataCode(error, "issue_not_found")) { linkable.shift(); continue; }
					created = await keyedCreate(job, key, args(), cwd, lookalikes);
				}
			}
			// A deleted issue stays deleted: the step gets a new one, under a key derived from it.
			if ("deleted" in created) {
				if (keyed || spent.has(created.deleted)) throw created.error;
				deleted = created.deleted;
				spent.add(deleted);
				key = `${base}:after:${deleted}`;
				continue;
			}
			// A key that replays a finished task, or one renamed or moved since, hands over to the key derived from it, one hop at a time: a
			// repeated step gets an issue of its own, and a retry of this call reaches that same one.
			const past = created.issue.uid;
			if (keyed || spent.has(past) || !await otherStep(job, created, phase, content, cwd, OPEN.has(status), since)) break;
			spent.add(past);
			key = `${base}:after:${past}`;
		}
		const { ref, issue } = created;
		if (deleted) tellLead(`restore:${deleted}`, remadeItemLine(content, ref, deleted));
		made?.(ref, !created.adopted && !created.replayed, issue);
		// A closed or removed issue the create answered with is put back below, and counts as the step's only then: noted now, a hook that stops in between would leave the step taken as made.
		const restores = !keyed && (issue.status === "closed" || issue.metadata?.[META.removed] === true);
		if (!restores) nativeMirror.made(content, ref);
		if (cited) mem.cited.set(ref, { item: content, cited, ref });
		pool.push({ uid: issue.uid, ref, content, phase, status });
		// A replay writes no links; a new task's `--blocked-by` bumps each blocker once.
		if (!created.adopted && !created.replayed) for (const blocker of blockers) await rebaseClose(job, blocker, cwd, 1);
		if (created.alike) tellLookalikes({ ref, content }, created.alike);
		// Replays may restore removed work, but never another writer's task.
		if (restores) {
			let decision = await owned(job, ref, cwd, { mayClaim: "check", allowClosed: true, revision: issue.revision });
			if (decision.status === "closed") decision = await work(job, ref, META.status, "pending", cwd, await reopen(job, ref, cwd, decision, "check"));
			await work(job, ref, META.removed, undefined, cwd, decision);
			nativeMirror.made(content, ref);
		}
		// A task an earlier version created has no plan label, and Kata's replay refusal adopted it as it is (a create's own output
		// lists no labels, and an exact replay was made with the label). The write is best effort: the next adoption tries again.
		if (created.adopted && !hasLabel(issue, PLAN_LABEL)) await kata.run(job, ["label", "add", ref, PLAN_LABEL], cwd).catch(debug);
		// The row as the parent's next read would show it, when nothing but this create touched it: a blocker link, a replay, an adoption or a reopen changes rows.
		const plain = !created.adopted && !created.replayed && !blockers.length && issue.status === "open" && issue.metadata?.[META.removed] !== true;
		return plain ? issue : undefined;
	}

	// The issues outside the plan that a new one titled `content` repeats: the open ones, then the closed ones of the same title, at most LOOKALIKES_NAMED.
	// From a daemon older than 0.28.0 candidates carry no status or labels, so up to that many are read; a read that fails leaves its candidate out.
	async function outsideLookalikes(job: Job, content: string, candidates: Candidate[], cwd: string, pool: Task[]): Promise<Lookalike[]> {
		const parent = state.plan.parent;
		const own = new Set<string>([...(parent ? [parent] : []), ...state.aliases, ...pool.map(t => t.ref), ...state.named.flatMap(t => t.ticket ? [t.ticket] : [])]);
		const uids = new Set<string>();
		// A sub-issue the plan did not make is outside it, like any other issue.
		if (parent) for (const child of loaded) if (typeof child.metadata?.[META.phase] === "string") { own.add(qualifiedRef(child, parent)); uids.add(child.uid); }
		let rows = candidates.filter(c => !own.has(c.qualified_id) && !uids.has(c.uid));
		if (rows.some(c => c.status === undefined)) {
			const read = await Promise.all(rows.slice(0, LOOKALIKES_NAMED).map(c => kata.show(job, c.qualified_id, cwd, { timeout: LIMITS.parentReadMs })
				.then(({ issue, labels }): Candidate => ({ ...c, status: issue.status, metadata: issue.metadata, labels }), () => undefined)));
			rows = read.filter(c => c !== undefined);
		}
		return rows.filter(c => !hasLabel({ labels: c.labels }, PLAN_LABEL) && c.metadata?.[META.phase] === undefined && !hasAutoParentMark(c)
				&& (c.status === "open" || (c.exact_title ?? c.title.trim() === content.trim())))
			.map(c => ({ ref: c.qualified_id, title: c.title, status: c.status! }))
			.sort((a, b) => Number(a.status !== "open") - Number(b.status !== "open"))
			.slice(0, LOOKALIKES_NAMED);
	}

	function tellLookalikes(made: { ref: string; content: string }, alike: Lookalike[], kind?: string): void {
		tellLead(`lookalike:${made.ref}:${alike.map(a => a.ref).join(",")}`, lookalikeLine(made, alike, kind));
	}

	async function mark(job: Job, ref: string, task: Task, from: Status, to: "in_progress" | "pending" | "blocked", change: Change, cwd: string, decision: KataIssue): Promise<KataIssue> {
		if (to === "in_progress") claims.started(ref);
		// A started or blocked plan task is this session's: another session's lead may not rework it without a takeover.
		const session = markingSession(job);
		if (session && !task.ticket && WORKING.has(to)) { decision = await work(job, ref, SESSION_KEY, session, cwd, decision); task.marked = true; }
		if (to === "blocked") {
			// A block with no PR ends an earlier PR wait, so that PR's merge closes nothing.
			const meta = decision.metadata ?? {}, waited = meta[META.prUrl], prs = change.prs?.length ? change.prs : undefined, several = prs && prs.length > 1 ? prs : undefined;
			// Another item of the ticket still waiting on a PR keeps it.
			const othersWait = !!task.ticket && state.named.some(other => other !== task && other.ticket === task.ticket && other.status === "blocked" && !!other.pr);
			// `work.pr_url` goes only when it is a PR of this item: the agent may have set its own.
			const ofPlan = typeof waited === "string" && (!!waitOf(meta)?.prs.includes(waited) || wroteReviewWait(meta, waited) || waitedPrs(task).includes(waited) || !!task.wrote?.includes(waited));
			if (!prs && !othersWait && typeof waited === "string" && ofPlan && (from === "blocked" || isPrWaitMessage(meta, waitPrs(meta).join(", ") || waited))) {
				decision = await work(job, ref, META.prState, undefined, cwd, decision);
				decision = await work(job, ref, META.prUrl, undefined, cwd, decision);
				task.prUrl = undefined;
			}
			// A block that cites PRs parks the task on their review: they are recorded and attention asks for it, until a session start finds them all merged (see `sweepParked`).
			const reason = prs ? waitingOnReviewReason(prs.join(", "), change.reason) : change.reason || blockedInPlanReason(wording.tool);
			if (prs && waited !== prs[0]) decision = await work(job, ref, META.prState, undefined, cwd, decision);
			task.blocker = reason;
			task.pr = prs?.[0];
			task.prs = several;
			task.prState = undefined;
			// A ticket's items are what its wait is written from, so this one holds before the writes: cut short, the next plan read writes it.
			if (task.ticket) { task.status = "blocked"; noteWrote(task.ticket, [reason, ...prs ?? []]); persist(job); }
			try { decision = await plan.writeWait(job, ref, cwd, decision, { kind: prs ? "review" : "block", prs: prs ?? [], reason: change.reason, message: reason }, false, "blocked"); }
			catch (error) {
				// The claim lapsed under the block: the item may not stay blocked, or a new claim would write the block after all.
				if (error instanceof LapsedRefused && task.ticket) { task.status = from; task.blocker = undefined; task.pr = undefined; task.prs = undefined; }
				throw error;
			}
		} else if (to === "in_progress" || from === "blocked" || !OPEN.has(from) || waitRecord(decision.metadata ?? {})?.was) {
			if (to === "in_progress") {
				const reviewed = await endReview(job, ref, decision, cwd, from !== "blocked");
				if (reviewed !== decision) task.review = false;
				decision = reviewed;
			}
			plan.sayStands(ref, decision);
			decision = await plan.endWait(job, ref, cwd, decision);
			if (task.leftOut) {
				decision = await work(job, ref, META.leftOut, undefined, cwd, decision);
				task.leftOut = undefined;
			}
		}
		return work(job, ref, META.status, to, cwd, decision);
	}

	// An item's attention, which a done clears just before its close attempt so a reader that sees the issue closed never sees it on the issue (a park's `needs-human`, a block's `stuck`); undefined when there is nothing to clear.
	// Every attempt clears afresh and puts it back when the attempt does not close the issue, so a blocked issue stays visibly blocked until it closes.
	const attentionOf = (issue: KataIssue): Cleared | undefined => issue.metadata?.[META.attention] === "ok" && issue.metadata?.[META.attentionMsg] === undefined ? undefined
		: { attention: issue.metadata?.[META.attention] as string | undefined, message: issue.metadata?.[META.attentionMsg] as string | undefined };
	// What a retry of a close may clear: the pair the first attempt cleared, while the issue holds exactly it or its half-cleared form (`ok` with that message, a clear whose restore failed). Anything else on the issue (another writer's attention) stays where it is.
	const clearedBy = (issue: KataIssue, cleared: Cleared | undefined): Cleared | undefined => {
		if (!cleared) return undefined;
		const attention = issue.metadata?.[META.attention], message = issue.metadata?.[META.attentionMsg];
		return message === cleared.message && (attention === cleared.attention || (attention === "ok" && message !== undefined)) ? cleared : undefined;
	};
	// Clears the park just before a close attempt. A clear that fails part way (the attention written, its message not) puts the park back from `was` and throws: no close goes on a half-cleared issue.
	async function clearPark(job: Job, ref: string, cwd: string, decision: KataIssue, was: Cleared): Promise<KataIssue> {
		try { return await clearAttention(job, ref, cwd, decision); }
		catch (error) { await restoreAttention(job, ref, cwd, was); throw error; }
	}
	// Put back only while the issue is open and its attention is still as the clear left it (`ok`, with no message or the message the clear failed to unset): another writer's `stuck`, or a close that landed meanwhile, stays.
	// Returns the issue's revision after the put back, or undefined when nothing was written.
	async function restoreAttention(job: Job, ref: string, cwd: string, was: Cleared): Promise<number | undefined> {
		try {
			const fresh = (await kata.show(kata.fresh(job), ref, cwd)).issue;
			const message = fresh.metadata?.[META.attentionMsg];
			if (fresh.status !== "open" || fresh.metadata?.[META.attention] !== "ok" || (message !== undefined && message !== was.message)) return undefined;
			// The message first: a flag without it would read as someone else's.
			const set = await work(job, ref, META.attentionMsg, was.message, cwd, fresh);
			return (await work(job, ref, META.attention, was.attention, cwd, set)).revision;
		} catch (error) { debug(error); return undefined; }
	}

	const isClosing = (to: Status) => to === "completed" || to === "abandoned";
	const afterClose = (issue: KataIssue, closed_reason: string): KataIssue => ({ ...issue, status: "closed", closed_reason, revision: nextRevision(issue) });
	// What the close just made leaves on the issue (see Delegates.tidyClosed), as the issue the next write guards on.
	const tidyAfterClose = async (job: Job, ref: string, cwd: string, closed: KataIssue): Promise<KataIssue> => {
		plan.sayStands(ref, closed);
		return { ...closed, revision: await tidy(job, ref, cwd, closed) };
	};

	// `asked` is false for a close the plugin makes on its own (the PR sweep): it labels no session.
	async function transition(job: Job, task: Task, to: Status, change: Change, cwd: string, validated?: KataIssue, asked = true, call?: Call): Promise<void> {
		const from = task.status;
		await transitionWrite(job, task, to, change, cwd, validated, asked, call);
		if (OPEN.has(to) && !task.ticket) task.waiting = undefined;
		// The lead's own block, restart or pause of an item with a held close ends the hold once its write landed (a refused one leaves it), so a later start does not bring the close back.
		if (to !== "completed" && to !== "abandoned" && !(from === to && to !== "blocked") && held.cancel(task.ticket ?? task.ref)) persist(job);
	}

	async function transitionWrite(job: Job, task: Task, to: Status, change: Change, cwd: string, validated: KataIssue | undefined, asked: boolean, call?: Call): Promise<void> {
		const from = task.status;
		if (from === to && to !== "blocked") {
			// Starting a started plan task again changes only its mark: a task no session holds (released by a graceful end, or
			// older than the mark) becomes this session's.
			const session = markingSession(job);
			if (to === "in_progress" && session && validated) { task.revision = (await work(job, task.ref, SESSION_KEY, session, cwd, validated)).revision; task.marked = true; }
			return;
		}
		if (task.ticket) { await transitionNamed(job, task, to, change, cwd, asked, call); if (to === "in_progress") touched.seen.start(windowKey(task)); return; }
		const ref = task.ref;
		const taken = takenLine(task, ref);
		if (taken) throw new Error(taken);
		if (state.plan.local) {
			task.status = to; task.blocker = to === "blocked" ? change.reason || BLOCKED_IN_LOCAL_PLAN : undefined;
			task.pr = to === "blocked" ? change.prs?.[0] : undefined;
			task.prs = to === "blocked" && change.prs && change.prs.length > 1 ? change.prs : undefined;
			if (isClosing(to)) task.proof = { message: change.message, evidence: change.evidence };
			if (to === "in_progress") touched.seen.start(windowKey(task));
			return;
		}
		if (to === "completed") requireProof(job, task, ref, change);
		let decision = validated ?? await owned(job, ref, cwd, { mayClaim: isClosing(to) || (to === "pending" && !OPEN.has(from)) ? "check" : true, allowClosed: !OPEN.has(from) && (to === "in_progress" || to === "pending"), revision: task.revision, ...(links(change) ? {} : { known: loadedRow(task) }) });
		if (!OPEN.has(from) && (to === "in_progress" || to === "pending")) {
			if (decision.status !== "closed") throw new Error(changedBeforeRestartLine(ref));
			// A task moved back to pending may never have been claimed: the ownership check after the reopen takes it as it is.
			decision = await reopen(job, ref, cwd, decision, to === "pending" ? "check" : false);
		}

		switch (to) {
			case "in_progress":
			case "pending":
			case "blocked":
				decision = await mark(job, ref, task, from, to, change, cwd, decision);
				break;
			case "completed": {
				const linked = await linkDocbank(job, ref, change, cwd, decision, { mayClaim: "check" });
				decision = linked.issue;
				// A blocked item's attention is cleared before the close: a reader that sees the issue closed must not still see it.
				const parked = from === "blocked" && oursToChange(decision.metadata ?? {}) ? attentionOf(decision) : undefined;
				const sent = linked.change, said = proofMessage({ message: sent.message, evidence: shownEvidence(sent) });
				try {
					if (parked) decision = await clearPark(job, ref, cwd, decision, parked);
					const message = `${said} ${taskTail(task)}`;
					// The close message is only the close reason; the comment keeps it in the issue's activity.
					const args = doneCloseArgs(ref, decision.revision, message, sent.evidence!, { comment: taskDoneComment(said, shownEvidence(sent)) });
					task.revision = decision.revision;
					task.contentRevision = decision.content_revision;
					await closeTask(job, args, task, to, sent, cwd, parked);
				} catch (error) {
					// A close that is deferred or held, like a refused one, leaves the park visible; the revision the deferred retry waits on moves with it.
					const revision = parked ? await restoreAttention(job, ref, cwd, parked) : undefined;
					if (revision !== undefined) { task.revision = revision; settlement.rebaseTaskClose(ref, revision, 2); }
					throw withLinked(error, Object.keys(sent.linked ?? {}), ref);
				}
				// The tidy of a handed-back item ends its review, label included (see `endReview`).
				const reviewed = decision.metadata?.[META.handedBack] !== undefined || isHandBackAttention(decision.metadata?.[META.attentionMsg]);
				decision = await tidyAfterClose(job, ref, cwd, afterClose(decision, "done"));
				if (reviewed) task.review = false;
				else if (task.review) await markReview(job, task, false, cwd, decision.revision);
				break;
			}
			case "abandoned": {
				task.revision = decision.revision;
				task.contentRevision = decision.content_revision;
				const cited = citedClose(change.evidence);
				const by = cited && citedRef(cited);
				try { await closeTask(job, ["close", ref, ...(cited ? [cited.flag, by!] : ["--wontfix"]), "--if-match", String(decision.revision), "--message", wontfix("Dropped", task, change)], task, to, change, cwd); }
				catch (error) { if (!cited && call && error instanceof ClosePending) call.wontfixDeferred++; throw error; }
				decision = await tidyAfterClose(job, ref, cwd, afterClose(decision, cited?.reason ?? "wontfix"));
				if (!cited && call) call.wontfixClosed++;
				break;
			}
		}
		task.revision = decision.revision;
		task.status = to;
		if (!OPEN.has(to)) delete task.reopened;
		// A step restored by its issue gets the plan label a failed add, or an earlier version, left it without (a restore by create does the same).
		if (!OPEN.has(from) && OPEN.has(to) && state.plan.parent) {
			const row = loaded.find(c => qualifiedRef(c, state.plan.parent!) === ref);
			if (row && !hasLabel(row, PLAN_LABEL)) await kata.run(job, ["label", "add", ref, PLAN_LABEL], cwd).catch(debug);
		}
		if (to === "in_progress") touched.seen.start(windowKey(task));
		if (!change.remove) settlement.cancelTaskClose(ref);
		if (to !== "blocked") { task.blocker = undefined; task.pr = undefined; task.prs = undefined; task.prState = undefined; }
	}

	const taskTail = (task: Task) => taskTailText(task.ticket ? "item" : "task", task.content, task.ticket ?? task.ref);

	// Kata refuses `close --docbank` beside the revision guard and the idempotency key the plugin always sends, so a `docbank:` evidence value is linked to the issue first and the close cites the attachment.
	// Every done asks again: `--reuse-existing` answers a retry with the same id, and a task reopened since its file changed gets the current version.
	const attachmentIdOf = (out: string): string => {
		const id = JSON.parse(out)?.attachment_id;
		if (typeof id !== "string" || !id) throw new Error("kata docbank attachments link printed no attachment_id.");
		return id;
	};
	// The attachments a done had already linked stay linked, and the same `docbank:` evidence on a retry reuses them.
	function withLinked(error: unknown, ids: Iterable<string>, issue: string): unknown {
		const list = [...ids];
		if (error instanceof ClosePending) return error;
		if (error instanceof ConfirmationRequired) return list.length ? new ConfirmationRequired(error.ref, error.info, error.note + linkedKeptNote(list.map(attachmentEvidence), issue)) : error;
		const code = error instanceof KataError ? error.code : undefined, base = messageOf(error);
		const text = `${base}${code && !base.includes(code) ? ` (Kata error code: ${code})` : ""}${list.length ? linkedKeptNote(list.map(attachmentEvidence), issue) : ""}`;
		return text === base ? error : error instanceof KataError ? new KataError(text, error.info) : new Error(text, { cause: error });
	}
	// A link moves the issue's revision by at most one; a larger jump (another writer) refuses. Any failure leaves the issue open and no reference removed.
	const links = (change: Change) => (change.evidence ?? []).some(value => docbankSelector(value) !== undefined);
	async function linkDocbank(job: Job, issue: string, change: Change, cwd: string, read: KataIssue, again: OwnedOptions): Promise<{ change: Change; issue: KataIssue }> {
		const selectors = (change.evidence ?? []).map(docbankSelector);
		if (selectors.every(selector => selector === undefined)) return { change, issue: read };
		// A close proof saved for replay was not checked by `refuseBeforeChanging`.
		const problem = docbankProblem(change.evidence);
		if (problem) throw new Error(problem);
		const ids = new Map<string, string>();
		let after = read;
		try {
			for (const selector of new Set(selectors.filter((s): s is string => s !== undefined))) {
				ids.set(selector, attachmentIdOf(await kata.run(job, ["docbank", "attachments", "link", issue, selector, "--reuse-existing", "--json"], cwd)));
			}
			after = await owned(job, issue, cwd, again);
			if (after.revision < read.revision || after.revision > read.revision + ids.size) throw new Error(docbankRaceLine(issue));
		} catch (error) { throw withLinked(isKataCode(error, "docbank_not_found") && error instanceof KataError ? new KataError(`${error.message} ${DOCBANK_PATH_HINT}`, error.info) : error, ids.values(), issue); }
		const linked = { ...change.linked };
		const evidence = change.evidence!.map(value => {
			const selector = docbankSelector(value);
			if (selector === undefined) return value;
			const id = ids.get(selector)!;
			linked[id] = selector;
			return attachmentEvidence(id);
		});
		return { change: { ...change, evidence, linked }, issue: after };
	}

	function requireProof(job: Job, task: Task, ref: string, change: Change): void {
		const problem = proofProblem(change, taskTail(task));
		if (!problem) return;
		// Only missing evidence gets the suggestion: a task that has evidence is refused for its message alone.
		const seen = change.evidence?.some(e => e.trim()) ? undefined : touched.seen.line(windowKey(task));
		throw new Error(requireProofLine(problem, ref, task.content, !options.blockedStatus ? RULES.openPr("block it") : RULES.openPrBlock("block it"), seen, { noTest: docsOnly(job), delegate: isDelegate(job) }));
	}

	// A closed ticket is never reopened and never replaced by a new issue.
	async function transitionNamed(job: Job, task: Task, to: Status, change: Change, cwd: string, asked: boolean, call?: Call): Promise<void> {
		const from = task.status, ticket = task.ticket!;
		let delayed: string | undefined;
		const taken = takenLine(task, ticket);
		if (taken) throw new Error(taken);
		if (to === "completed") requireProof(job, task, ticket, change);
		if (to === "abandoned") {
			refuseTicketClose(task, change);
			await note(job, task, "drop", leftPlan("Dropped", task, change), cwd);
			plan.sayStands(ticket, (await kata.show(job, ticket, cwd)).issue);
			if (WORKING.has(from)) { const written = await settleTicket(job, task, cwd); if (call) call.settled = written; }
		} else {
			const shown: KataIssue = (await kata.show(job, ticket, cwd)).issue;
			// A tidied ticket is not read with the plan, so its items take its checklist from this read.
			const steps = stepsOf(shown.metadata);
			for (const item of state.named) if (item.ticket === ticket) item.steps = steps;
			if (shown.status !== "open") {
				if (to !== "pending") throw new Error(ticketClosedLine(ticket, task.content, successorOf(shown)));
			} else if (to !== "completed") {
				// A pause never claims; the sweep's flag is still taken off, as a claim would.
				let decision = await owned(job, ticket, cwd, { mayClaim: to === "pending" ? "check" : true, who: TICKET });
				if (to === "pending") decision = await recoverClaim(job, ticket, cwd, decision);
				await mark(job, ticket, task, from, to as "in_progress" | "pending" | "blocked", change, cwd, decision);
			} else {
				let decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET });
				// A blocked plan task that is this ticket (see `closeNamed`) holds it open like a blocked item, and keeps its marks.
				const childBlocked = state.plan.tasks.some(t => !t.ticket && t.status === "blocked" && sameRef(t.ref, ticket));
				// A ticket the lead closes is only noted by the delegate assigned to it.
				const own = delegates.assignment(job.ctx ?? currentCtx), leftToLead = !!own?.leaveOpen && sameRef(own.ref, ticket);
				const last = !leftToLead && !childBlocked && !state.named.some(other => other !== task && other.ticket === ticket && OPEN.has(other.status));
				// Only the done that closes the ticket links its Docbank files, to the ticket the close cites them on; any other keeps the evidence as written in its note.
				let sent = change;
				if (last) ({ change: sent, issue: decision } = await linkDocbank(job, ticket, change, cwd, decision, { mayClaim: "check", who: TICKET }));
				const comment = ticketItemDoneComment(task.content, proofMessage({ message: sent.message, evidence: shownEvidence(sent) }), shownEvidence(sent));
				// The closing item's comment goes with the close, so evidence Kata refuses is never posted as done.
				if (!last) await note(job, task, "done", comment, cwd);
				if (last) {
					plan.sayStands(ticket, decision);
					// Cleared before the close attempt, so a reader that sees the ticket closed never still sees the parked item's `needs-human`.
					const parked = from === "blocked" && oursToChange(decision.metadata ?? {}) ? attentionOf(decision) : undefined;
					try {
						if (parked) decision = await clearPark(job, ticket, cwd, decision, parked);
						delayed = await closeTicket(job, task, decision, sent, comment, cwd, asked, parked, call);
					} catch (error) {
						if (parked) await restoreAttention(job, ticket, cwd, parked);
						throw withLinked(error, Object.keys(sent.linked ?? {}), ticket);
					}
				}
				else if (WORKING.has(from) && !childBlocked && !leftToLead) await settleTicket(job, task, cwd);
				// The ticket stays the delegate's until it ends, but the block it finished goes. One on a ticket with a PR stays for the lead to see through: a later block may have taken the place of the wait on it.
				else if (leftToLead && from === "blocked" && !decision.metadata?.[META.prUrl] && !childBlocked && !state.named.some(other => other !== task && other.ticket === ticket && other.status === "blocked"))
					await mark(job, ticket, task, from, "in_progress", change, cwd, decision);
			}
		}
		task.status = to;
		if (to !== "pending") delete task.reopened;
		if (to !== "blocked") { task.blocker = undefined; task.pr = undefined; task.prs = undefined; task.prState = undefined; }
		if (OPEN.has(to)) {
			unflag(task);
			// An item taken up again is noted and closed afresh: a key of its earlier run would replay that run's comment. A mirrored list's
			// comment carries no evidence, so it keeps its key rather than repeat itself.
			if (!OPEN.has(from) && !options.mirror) task.again = nextStamp();
		}
		if (delayed) throw new ClosePending(delayed);
	}

	// A ticket that is itself a task of this plan cannot also be a ticket item of it: finishing either row would finish both.
	function refusePlanChildTickets(items: { phase: string; content: string }[], tickets: ReadonlyMap<string, string>, tasks: Task[]): void {
		const unusable: Unresolved[] = [], lines: string[] = [];
		for (const item of items) {
			const ticket = tickets.get(itemKey(item));
			const child = ticket && tasks.find(t => !t.ticket && sameRef(t.ref, ticket));
			if (child) unusable.push({ content: item.content, ref: ticket, why: "planned" });
			if (child) lines.push(planChildTicketLine(item.content, ticket, child.content));
		}
		if (unusable.length) throw new UnresolvedItem(lines.join("\n"), unusable);
	}

	function addNamed(phase: string, content: string, ticket: string) {
		const wrote = state.named.find(t => t.ticket === ticket)?.wrote;
		state.named.push({ ref: `item:${digest(phase, content)}`, content, phase, status: "pending", ticket, at: nextStamp(), ...(wrote ? { wrote: [...wrote] } : {}) });
		state.tidied.delete(ticket);
	}

	// The plan task of that text, an open one first: it keeps the reading it was saved with, a ticket item or a plain task.
	// A task a Workflow run made is its agent's own, titled by a label nothing read as a ticket: it saves no reading for that text.
	const heldItem = (content: string) => { const same = [...state.named, ...state.plan.tasks].filter(t => t.content === content && (t.ticket || !runMade(t))); return same.find(t => OPEN.has(t.status)) ?? same[0]; };
	// What an operation read of an item, and why the list could not tell more: every later step of the operation takes it.
	type ItemRead = { reading?: Reading; failure?: unknown };
	const itemReads = new WeakMap<object, Map<string, ItemRead>>();
	function heldRead(content: string): ItemRead | undefined {
		const held = heldItem(content);
		return held && (held.ticket ? { reading: { ref: held.ticket, action: ticketAction(held.content) } } : {});
	}
	// The operation's readings by item text, kept for its later steps.
	function itemReadsOf(job: Job): Map<string, ItemRead> {
		const found = (job.reads && itemReads.get(job.reads)) ?? new Map<string, ItemRead>();
		if (job.reads) itemReads.set(job.reads, found);
		return found;
	}
	// Reads `contents`, asking Kata's list only for the names of items the plan does not hold, at most once per operation.
	// `replaying`: the items of a local plan, held as plain and none read yet.
	async function readItems(job: Job, contents: readonly string[], cwd: string, replaying = false): Promise<Map<string, ItemRead>> {
		const found = itemReadsOf(job);
		const saved = (content: string) => replaying ? undefined : heldRead(content);
		// A local plan does not ask for names: its replay does.
		const local = !replaying && !!state.plan.local;
		let failure: unknown;
		if (!local) await kata.learnNames(job, contents.map(content => { const ref = saved(content) ? undefined : itemPrefix(content); return ref && projectOf(ref); }), cwd)
			.catch(error => { failure = error; });
		for (const content of contents) found.set(content, saved(content) ?? { reading: readItem(content, names(), !local && !failure), failure });
		return found;
	}
	// The item's saved reading when the plan holds it, else what this operation read of it.
	const itemRead = (job: Job, content: string): ItemRead | undefined => heldRead(content) ?? (job.reads && itemReads.get(job.reads)?.get(content));
	const readingOf = (job: Job, content: string) => itemRead(job, content)?.reading;
	// A line about a list no operation read (a notice, a wait) may take a new text at the names at hand; nothing is created from that.
	function ticketRefOf(job: Job, content: string): string | undefined {
		const read = itemRead(job, content), reading = read ? read.reading : readItem(content, names());
		return reading?.refused || reading?.unread ? undefined : reading?.ref;
	}
	const needsOwnIssue = (job: Job, contents: string[]) => needsParent(contents, content => readingOf(job, content));
	// No issue is made for an item the list was not read for: the read's error is the call's.
	function refuseUnread(items: Iterable<[string, ItemRead | undefined]>): void {
		for (const [content, read] of items) {
			if (!read) throw new Error(`No reading of "${content}": read it before creating from it.`);
			const { reading, failure } = read;
			if (reading?.unread) throw new Error(itemNotCreatedLine(content, unresolvableRefLine(reading.ref, messageOf(failure ?? state.outage))), { cause: failure });
		}
	}

	// Every failing item is named (UnresolvedItem) and fails the whole call; a Kata error that says nothing of the ticket (an outage, a refused read) fails at once.
	// `replaying`: the items of a local plan, none read yet.
	async function resolveNamed(job: Job, items: { phase: string; content: string }[], cwd: string, isNew: (item: { phase: string; content: string }) => boolean, replaying = false): Promise<Map<string, string>> {
		const tickets = new Map<string, string>(), checked = new Map<string, string>(), unresolved: { item: Unresolved; message: string; cause?: unknown }[] = [];
		const found = await readItems(job, items.map(item => item.content), cwd, replaying);
		// A replay keeps the local plan over an item still unread; under a parent no local plan can take it, and nothing is removed first.
		if (replaying || (state.plan.parent && !state.plan.local)) refuseUnread(items.filter(isNew).map(item => [item.content, found.get(item.content)]));
		for (const item of items) {
			if (!isNew(item)) continue;
			const { reading } = found.get(item.content)!;
			if (!reading || reading.unread) continue;
			const { ref } = reading;
			const skip = (why: Unresolved["why"], message: string, at = ref, cause?: unknown, successor?: Successor, hint?: string) => { unresolved.push({ item: { content: item.content, ref: at, why, ...(successor && { successor }), ...(hint && { hint }) }, message: itemNotCreatedLine(item.content, message), cause }); };
			if (reading.refused) {
				skip("missing", unresolvableRefLine(ref, noProjectLine(projectOf(ref))));
				continue;
			}
			let ticket = checked.get(ref);
			if (!ticket) {
				let shown: KataIssue;
				try { shown = (await kata.show(job, ref, cwd)).issue; }
				catch (error) {
					const message = unresolvableRefLine(ref, messageOf(error));
					if (!isKataCode(error, "issue_not_found") && !isKataCode(error, "project_not_initialized")) throw new Error(itemNotCreatedLine(item.content, message), { cause: error });
					// The name came from a list that no longer holds: a text only the list made a ticket item is read again.
					if (isKataCode(error, "project_not_initialized") && asksList(projectOf(ref))) {
						await kata.learnNames(job, [projectOf(ref)], cwd).catch(debug);
						const again = readItem(item.content, names());
						found.set(item.content, { reading: again });
						if (!again) continue;
					}
					skip("missing", message, ref, error);
					continue;
				}
				ticket = await kata.qualify(job, shown, cwd, ref);
				// A ticket this session's own delegate was assigned and has closed joins the plan as completed: the next read of the ticket completes the item.
				if (shown.status !== "open" && !delegates.tookRef(ticket)) {
					const successor = successorOf(shown);
					skip("closed", successor ? `names ${ref}, which is already closed as ${closedAs(successor)}${successor.open ? "" : ", which is closed too"}; the plugin never reopens a ticket.${successor.open ? ` Name ${successor.ref} as the ticket instead.` : ""}` : `names ${ref}, which is already closed; the plugin never reopens a ticket.`, ref, undefined, successor);
					continue;
				}
				// A ticket this session's own delegate holds joins the plan as it would have had the plan held it first: the delegate keeps it.
				if (shown.status === "open" && !delegates.liveHolder(ticket)) {
					try { await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }); }
					catch (error) {
						const message = `cannot work ${ticket}: ${messageOf(error)}`;
						// Only the check's own refusal says another owner holds it: a Kata error or an outage says nothing of the owner.
						if (error instanceof KataError || outageOf(error)) throw new Error(itemNotCreatedLine(item.content, message), { cause: error });
						skip("held", message, ticket, error, undefined, error instanceof OwnershipRefused ? error.advice : undefined);
						continue;
					}
				}
				checked.set(ref, ticket);
			}
			tickets.set(itemKey(item), ticket);
		}
		if (unresolved.length) throw new UnresolvedItem(unresolved.map(u => u.message).join("\n"), unresolved.map(u => u.item), unresolved[0]!.cause);
		return tickets;
	}

	// Kata refuses a ticket with open children; it stays open and says why once. When every open child is a task of this plan the close is held (see settlement.ts); an umbrella with outside children stays open.
	// A close Kata's throttle delays is owed like a held one, and answers with the line that says so.
	async function closeTicket(job: Job, task: Task, decision: KataIssue, change: Change, comment: string, cwd: string, asked: boolean, parked?: Cleared, call?: Call): Promise<string | undefined> {
		const ticket = task.ticket!;
		const request: PendingClose = { key: noteKey(task, "close"), message: `${proofMessage({ message: change.message, evidence: shownEvidence(change) })} ${taskTail(task)}`, evidence: change.evidence!, comment, done: { item: task.ref, key: noteKey(task, "done") }, ...(decision.content_revision === undefined ? {} : { contentRevision: decision.content_revision }), ...(asked && isLeadCall(job) ? { label: true as const } : {}), cwd };
		try { await closeWith(job, ticket, decision, request); }
		catch (error) {
			if (isKataCode(error, "confirmation_required") && error instanceof KataError) throw new ConfirmationRequired(ticket, error.info);
			if (isKataCode(error, "sibling_throttle")) {
				settlement.pendTicketClose(ticket, { ...request, ...(parked ? { cleared: parked } : {}) }, cwd);
				if (parked) await restoreAttention(job, ticket, cwd, parked);
				await issues.refuseGone(job, ticket, cwd);
				// As a plain task's delayed done: the next task starts when the close lands (see `performTicket`).
				mem.deferredDone.set(ticket, mem.stopOps);
				return ticketDelayedLine(task.content, ticket);
			}
			if (!isKataCode(error, "parent_has_open_children")) throw error;
			const shown: KataShow = await kata.show(job, ticket, cwd);
			const open = openChildren(shown, ticket);
			const outside = open.filter(ref => !state.plan.tasks.some(t => (t.ticket ?? t.ref) === ref) && !options.workflow?.isChild(ref));
			if (!outside.length) settlement.pendTicketClose(ticket, { ...request, key: noteKey(task, "close-after-children"), ...(parked ? { cleared: parked } : {}) }, cwd);
			// The ticket stays open: its park shows again until the close (the retry clears it afresh, or an umbrella with outside children keeps it).
			if (parked) await restoreAttention(job, ticket, cwd, parked);
			await issues.refuseGone(job, ticket, cwd);
			const why = ticketBlockedByChildrenLine(ticket, open.length);
			// No close of the plugin's is coming to carry the done comment.
			if (outside.length) await note(job, task, "done", comment, cwd);
			await note(job, task, "blocked", outside.length
				? ticketOutsidePlanLine(why, open.length)
				: ticketRetriesLine(why, open.length), cwd);
			if (outside.length) call?.lines.push(ticketStaysOpenLine(task.content, ticket, outside));
		}
	}

	// The deferred close of a ticket: the attention its first attempt cleared goes just before it, and comes back if the attempt does not close the ticket.
	async function performTicket(job: Job, ticket: string, request: PendingClose) {
		const urls = mergedCloseUrls(request.message, request.evidence);
		if (urls && await mergeHeldBack(job, ticket, urls, request.cwd, ticket, ticket, { cleared: request.cleared, others: state.named.filter(t => t.ticket === ticket).slice(1), recheck: false })) return ticketDropped(job, ticket, request, "its PR wait no longer allows the close");
		let decision = await owned(job, ticket, request.cwd, { mayClaim: "check", who: TICKET });
		plan.sayStands(ticket, decision);
		const parked = clearedBy(decision, request.cleared);
		if (parked) decision = await clearPark(job, ticket, request.cwd, decision, parked);
		try { await closeWith(job, ticket, decision, request); }
		catch (error) { if (parked) await restoreAttention(job, ticket, request.cwd, parked); throw error; }
		const quiet = mem.deferredDone.get(ticket) === mem.stopOps;
		mem.deferredDone.delete(ticket);
		if (!quiet) return;
		// The close has landed: a failure to start the next task is not the close's.
		try {
			await load(job, state.plan.workspace);
			const unstarted = await advance(job, state.plan.workspace);
			if (unstarted) tellLead("unstarted", unstarted, undefined, { repeat: true });
		} catch (error) { debug(error); }
	}

	// The claim of `ref` lapsed (see `IssueGuard.gone`): what was owed under it goes, with nothing written, and its items are open again.
	// `owedOnly`: the lapse was judged before, so it is told only if this finds something still owed.
	function claimLapsed(ref: string, { held, waited, closed, unknown }: Lapse, owedOnly = false): void {
		// What is queued before the first bind goes with the memory that bind replaces.
		const mark = currentId !== undefined ? claims.find(ref) : undefined;
		if (mark?.[1].lapsed && !mark[1].told) claims.set(mark[0], { ...mark[1], told: true });
		const { dropped, ticket } = settlement.dropLapsed(ref);
		mem.deferredDone.delete(ref);
		let parked = 0;
		if (!closed) {
			// A step it was working stays set back also once it is claimed again, when the claim did lapse.
			if (!unknown) for (const task of state.plan.tasks) if (!task.ticket && sameRef(task.ref, ref)) claims.heldBack(task.ref, true, true);
			const item = ticket && state.named.find(t => t.ref === ticket.done?.item);
			if (item?.status === "completed") reopenItem(item);
			// An item parked on a PR would have its wait written again from the item itself.
			if (waited) for (const task of state.named) if (task.ticket && sameRef(task.ticket, ref) && task.pr) {
				// A point of the session before this shows the item parked still; it is opened again there too.
				claims.drop(droppedWaitId(task));
				reopenItem(task);
				parked++;
			}
		}
		const lost = dropped || (owedOnly ? parked > 0 : waited);
		if ((held || closed || owedOnly) && !lost) return;
		const line = closed ? closedLapsedLine(ref) : held ? closeLapsedLine(ref) : claimLapsedLine(ref, lost);
		tellLead(`claim-lapsed${lost ? "-close" : ""}:${ref}`, line, undefined, { keep: true, repeat: true });
	}
	function reopenItem(item: Task): void {
		item.status = "pending";
		item.again = nextStamp();
		item.blocker = undefined; item.pr = undefined; item.prs = undefined; item.prState = undefined;
		plan.unflag(item);
		state.tidied.delete(item.ticket!);
	}
	// A line still queued that asks for a claim is out of date once the claim is back or nothing is left to claim; what it said of a dropped
	// close is told without it.
	function lapseOver(ref: string, how: LapseEnd): void {
		mem.lead.unqueue(`claim-lapsed:${ref}:`);
		if (!mem.lead.unqueue(`claim-lapsed-close:${ref}:`)) return;
		const line = how === "claimed" ? closeLapsedLine(ref) : how === "closed" ? closedLapsedLine(ref) : releasedLapsedLine(ref);
		tellLead(`claim-lapsed-close:${ref}`, line, undefined, { keep: true, repeat: true });
	}
	// What tells a parked item from the same one after a lapse opened it again.
	const droppedWaitId = (item: Task) => `wait\0${item.ref}\0${item.again ?? item.at ?? 0}`;
	// The PR wait a lapse dropped, ended once the issue is held again, so no merge closes on it.
	async function endLapsedWait(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue> {
		issue = await plan.endWait(job, ref, cwd, issue);
		return work(job, ref, META.status, "pending", cwd, issue);
	}
	// An issue's ref changed: its ledger entries and the lines queued about it follow.
	function moveTimed(moved: (ref: string) => string): void {
		for (const [from, to] of claims.rename(moved)) mem.lead.rename(from, to);
	}

	// An owed ticket close that will not be made (see settlement.ts): the done comment it was to carry goes on the ticket now, and the item opens again
	// unless the ticket is closed or another of its items is open (that one's done closes the ticket).
	async function ticketDropped(job: Job, ticket: string, { comment, done, cwd }: PendingClose, reason: string, last = false) {
		let closed = false, unposted = false;
		try {
			const shown: KataShow = await kata.show(kata.fresh(job), ticket, cwd);
			closed = shown.issue.status !== "open";
			// A close that did land carried the comment: nothing is lost, and nothing to say. On an open ticket the comment's key keeps it from going twice.
			if (closed && comment && shown.comments?.some(c => c.body === sendable(comment))) return;
			if (comment && done) await kata.run(job, ["comment", ticket, "--idempotency-key", done.key, "--body", comment], cwd)
				.catch(error => { if (!isKataCode(error, "idempotency_mismatch")) throw error; });
		} catch (error) {
			// A refusal that outlasts the last try (a deleted ticket, a read-only project) would keep the close owed for good.
			if (!last || outageOf(error) || isHubOutage(error)) throw error;
			debug(error);
			unposted = true;
		}
		// With the note refused, the ticket may take no other write either (a drop, a removal): the item stays done.
		const item = closed || unposted ? undefined : state.named.find(t => t.ref === done?.item);
		const waits = item ? state.named.filter(t => t !== item && t.ticket === ticket && OPEN.has(t.status)).map(t => t.content) : [];
		if (!waits.length && item?.status === "completed") {
			item.status = "pending";
			item.again = nextStamp();
			unflag(item);
			state.tidied.delete(ticket);
		}
		tellLead(`close-dropped:${ticket}`, ticketDroppedLine(ticket, reason, closed, item?.content, waits, unposted), undefined, { keep: true, repeat: true });
	}

	async function closeWith(job: Job, ticket: string, decision: KataIssue, request: PendingClose) {
		await settlement.close(job, doneCloseArgs(ticket, decision.revision, request.message, request.evidence, { key: request.key, comment: request.comment }), request.cwd);
		mem.closes++;
		mem.ticketClosed.set(ticket, true);
		closedSinceLoad.add(ticket);
		for (const task of state.named) if (task.ticket === ticket && task.status !== "abandoned") task.shut = true;
		if (request.label) labelLead(ticket);
		await tidy(job, ticket, request.cwd, afterClose(decision, "done")).then(() => { state.tidied.add(ticket); }, debug);
	}

	// Kata wants WONTFIX_MIN characters for wontfix. The ref tells two tasks of one title apart: with Kata's close throttle on, a repeated message is refused (`duplicate_message`).
	function wontfix(verb: string, task: Task, change: Change): string {
		return wontfixMessage(verb, state.plan.parent!, task.content, task.ref, change);
	}

	// A ticket item's drop or rm only comments on its ticket, so a close reason it cites cannot take effect: refused, nothing changed.
	function refuseTicketClose(task: Task, change: Change): void {
		const cited = citedClose(change.evidence);
		if (!cited) return;
		const by = citedRef(cited);
		throw new Error(ticketDropCitedLine(task.ticket!, cited, quoteIfNeeded(by, /^[\w.#:-]+$/)));
	}

	// A done, drop or rm of an item somebody else holds gets the ownership check's own refusal before any other. A ticket item's drop or rm only comments, so it goes on.
	async function refuseSomebodyElses(job: Job, tasks: Task[], done: boolean, cwd: string): Promise<void> {
		for (const task of tasks) if (task.owner && (done || !task.ticket)) await owned(job, task.ticket ?? task.ref, cwd, { mayClaim: "check", who: task.ticket ? TICKET : undefined });
	}

	// Refusals that need no Kata read, checked on every resolved task before the first change.
	// Only Kata's own state (issue ownership, a ticket closed meanwhile) can still refuse part way.
	function refuseBeforeChanging(job: Job, tasks: Task[], to: Status, change: Change, removing = false): void {
		for (const task of tasks) {
			const ref = task.ticket ?? task.ref;
			if (to !== "completed") { if (task.ticket) refuseTicketClose(task, change); else citedClose(change.evidence); }
			if (removing && (task.ticket || !OPEN.has(task.status) || state.plan.local)) continue;
			if (task.holder && !task.ticket) throw new OwnershipRefused(...ownership.held(task.ref, task.holder, wording.retryTakeover));
			const taken = takenLine(task, ref);
			if (taken) throw new Error(taken);
			if (to !== "completed") continue;
			if (task.ticket || !state.plan.local) requireProof(job, task, ref, change);
			const problem = docbankProblem(change.evidence);
			if (problem) throw new Error(problem);
		}
	}

	// A subagent's own store has its own record: the issue it was assigned is its own to work, not another agent's.
	const ownIssue = (ref: string) => !!state.assignedRef && sameRef(state.assignedRef, ref);
	const heldByAgent = (ref: string) => delegates.holds(ref) && !ownIssue(ref);
	const delegatedTask = (t: Task) => t.delegated || heldByAgent(t.ticket ?? t.ref);
	// A subagent's item from the lead's side of a write: held by one, or reserved by a spawn whose subagent has not started.
	const spokenFor = (t: Task) => delegatedTask(t) || delegates.reserves(t.ticket ?? t.ref);
	// Why a write to such an item is refused; undefined for any other item.
	function takenLine(task: Task, ref: string): string | undefined {
		const kind = task.ticket ? "ticket" : "task";
		if (task.delegated || heldByAgent(ref)) return delegatedMessage(kind, ref, wording, delegates.liveHolder(ref));
		if (delegates.reserves(ref)) return reservedLine(`Kata ${kind} ${ref}`);
	}
	const leads = (t: Task) => !spokenFor(t) && !t.holder && !t.owner;
	const isDelegated = (t: Task) => OPEN.has(t.status) && !t.waiting && delegatedTask(t);
	const liveHolderOf = (t: Task) => OPEN.has(t.status) && !ownIssue(t.ticket ?? t.ref) ? delegates.liveHolder(t.ticket ?? t.ref) : undefined;
	const delegation = (t: Task) => {
		if (!OPEN.has(t.status)) return "";
		if (delegatedTask(t)) return delegatedMark(liveHolderOf(t));
		// A stalled hold is said even while another Workflow has the item waiting.
		const stalled = stalledMark(t);
		if (stalled) return stalled;
		const label = options.workflow?.waitLabel(t.ref);
		return label ? ` — waiting on Workflow ${label}` : "";
	};
	const stalledMark = (t: Task) => {
		const children = options.workflow?.stalled(t.ticket ?? t.ref) ?? [];
		return children.length ? stalledHoldMark(children, !options.toolGone?.()) : "";
	};

	async function remove(job: Job, task: Task, change: Change, cwd: string, forget = false, call?: Call): Promise<void> {
		// `forget`: an init that leaves out a task waiting on a PR, or an item somebody else holds, forgets it, not closes it: it stays open in Kata, a plan task under its parent.
		if (forget && (waitsOnPr(task) || task.owner || (!state.plan.local && await issues.gone(job, task.ticket ?? task.ref, cwd)))) {
			state.named = state.named.filter(t => t !== task);
			state.plan.tasks = state.plan.tasks.filter(t => t !== task);
			// Nothing is written for it, so its wait is no longer the other items' to end.
			for (const item of state.named) if (item.ticket === task.ticket && item.wrote) item.wrote = item.wrote.filter(value => value !== task.blocker);
			return;
		}
		if (task.ticket) {
			const working = WORKING.has(task.status);
			refuseTicketClose(task, change);
			if (OPEN.has(task.status)) {
				await note(job, task, "rm", leftPlan("Removed", task, change), cwd);
				plan.sayStands(task.ticket, (await kata.show(job, task.ticket, cwd)).issue);
			}
			state.named = state.named.filter(t => t !== task);
			state.plan.tasks = state.plan.tasks.filter(t => t !== task);
			if (working) { const written = await settleTicket(job, task, cwd); if (call) call.settled = written; }
			return;
		}
		if (state.plan.local) { state.plan.tasks = state.plan.tasks.filter(t => t !== task); return; }
		const closed = OPEN.has(task.status);
		if (closed) {
			await transition(job, task, "abandoned", { ...change, remove: true }, cwd, undefined, true, call);
		}
		// After the close above, the revision is the one our own writes left (`task.revision`): the mark is guarded by it, so no read.
		const row = closed ? loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref) : undefined;
		let decision: KataIssue;
		try { decision = row && task.revision !== undefined ? { ...row, revision: task.revision } : await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision: task.revision }); }
		catch (error) {
			// A finished item somebody else holds never blocks a new plan: it leaves the list with nothing written to it.
			if (!forget || closed || delegates.holds(task.ref) || !(error instanceof OwnershipRefused)) throw error;
			state.plan.tasks = state.plan.tasks.filter(t => t !== task);
			return;
		}
		await work(job, task.ref, META.removed, true, cwd, decision);
		state.plan.tasks = state.plan.tasks.filter(t => t !== task);
		loaded = loaded.filter(c => c !== row);
		settlement.cancelTaskClose(task.ref);
	}

	// Kata bumps both ends of a link write: a close pended on `ref` moves past the `bumps` revisions our own links added,
	// so the drain does not take them for another writer's change. Best effort: a failed read leaves the close to be dropped.
	async function rebaseClose(job: Job, ref: string, cwd: string, bumps: number): Promise<void> {
		if (!bumps || !settlement.hasTaskClose(ref)) return;
		try { settlement.rebaseTaskClose(ref, (await kata.show(job, ref, cwd)).issue.revision, bumps); }
		catch (error) { debug(error); }
	}

	// The saved order; a plan that never saved one has the order its tasks were made in.
	// A local plan has only its tasks: `loadedPhases` may still be an earlier parent's.
	const knownPhases = () => !state.plan.local && loadedPhases.length ? loadedPhases : [...new Set(state.plan.tasks.map(t => t.phase))];
	const pendingOrder = () => unsavedOrder && unsavedOrder.parent === state.plan.parent ? unsavedOrder.order : undefined;
	// The order last submitted, saved or not.
	const lastOrder = () => pendingOrder() ?? knownPhases();
	// Saves the submitted phase order on the plan parent, once it differs from `knownPhases`. Answers the line of a save that failed.
	// `renamed`: it holds a new name of a phase, whose place is kept though no task has it yet.
	async function keepShape(job: Job, cwd: string, order: string[], renamed = false): Promise<string | undefined> {
		// A local plan keeps the order in its tasks, which the replay makes its issues in.
		if (state.plan.local) { state.plan.tasks = byPhase(state.plan.tasks, order); return; }
		if (!state.plan.parent) return;
		const current = knownPhases(), next = loadedPhases.length || renamed ? order : order.filter(phase => current.includes(phase));
		if (next.join("\0") === current.join("\0")) { unsavedOrder = undefined; return; }
		try { await kata.run(job, ["meta", "set", state.plan.parent, META.phases, JSON.stringify(order)], cwd); }
		catch (error) { debug(error); unsavedOrder = { parent: state.plan.parent, order }; return phaseOrderUnsavedLine(messageOf(error)); }
		unsavedOrder = undefined;
		loadedPhases = order;
		state.plan.tasks = byPhase(state.plan.tasks, order);
	}

	// `owner` is read for open issues only (see `elsewhere`), so a closed task's is asked of its row as if it were open.
	async function closedElsewhere(job: Job, task: Task, cwd: string): Promise<boolean> {
		const row = loaded.find(c => c.uid === task.uid);
		if (!row?.owner || delegates.holds(task.ref)) return false;
		await actor(job, cwd, task.ref).catch(debug);
		return !!issues.elsewhere({ ...row, status: "open" }, task.ref);
	}

	// A plan task or ticket item the list holds (`listedAs` answers its phase there) whose phase is none of the list's (`names`) takes the listed one:
	// the list renamed its phase, or gathered it into another. Every pass compares them afresh, so it makes up for an outage or a refusal. Not written:
	// what somebody else or another session holds, a closed task somebody else owns, and a Workflow run's items. A local plan waits for its replay, whose create keys hold the phase.
	async function movePhases(job: Job, cwd: string, names: ReadonlySet<string>, listedAs: (task: Task) => string | undefined): Promise<void> {
		if (state.plan.local) return;
		const renames: [string, string][] = [], moves: [Task, string][] = [];
		for (const task of [...state.plan.tasks.filter(t => !t.ticket), ...state.named]) {
			if (names.has(task.phase)) { mem.lead.untell(`phase-stays:${task.ref}`); continue; }
			const to = listedAs(task);
			if (to === undefined || runMade(task)) continue;
			renames.push([task.phase, to]);
			if ((OPEN.has(task.status) ? task.owner || task.holder : !task.ticket && await closedElsewhere(job, task, cwd))) continue;
			moves.push([task, to]);
		}
		if (!renames.length) return;
		// A new name takes its place behind the old one in the saved order before any item moves, and also when none can move yet: what followed
		// the old name stays behind the new one after a pass cut short too. `followList` drops the old name once nothing uses it.
		const order = lastOrder();
		await keepShape(job, cwd, [...new Set(order.flatMap(phase => [phase, ...renames.flatMap(([from, to]) => from === phase && !order.includes(to) ? [to] : [])]))], true);
		let wrote = false;
		for (const [task, to] of moves) {
			const from = task.phase, key = `phase-stays:${task.ref}`;
			if (task.ticket) {
				// The keys of an item's done and notices name its phase: they move with it, or it is done and told a second time.
				const flag = ownPlanOps.flagKey(task), told = noteKey(task, "native-done");
				task.phase = to;
				for (const last of [true, false]) if (mem.flagged.delete(`${flag}:${last}`)) mem.flagged.add(`${ownPlanOps.flagKey(task)}:${last}`);
				if (mem.toldDone.delete(told)) mem.toldDone.add(noteKey(task, "native-done"));
				continue;
			}
			try { await kata.run(job, ["meta", "set", task.ref, META.phase, "--", to], cwd); }
			catch (error) {
				if (outageOf(error)) throw error;
				debug(error);
				tellLead(key, phaseStaysLine(task.content, task.ref, from, messageOf(error)));
				continue;
			}
			mem.lead.untell(key);
			task.phase = to;
			wrote = true;
			await rebaseClose(job, task.ref, cwd, 1);
		}
		if (wrote) await load(job, cwd);
	}

	// Marks each open task of `tasks` the submitted plan does not hold, so no phase link is made to or from it (what it leaves waiting on a PR),
	// and unmarks one it holds again. Another session's task, and somebody else's, are not written to; a subagent's work stays the plan's.
	async function markLeftOut(job: Job, cwd: string, held: (task: Task) => boolean, tasks: Task[] = state.plan.tasks): Promise<void> {
		if (state.plan.local) return;
		let wrote = false;
		for (const task of tasks) {
			const out = !held(task);
			// A task whose removal is only delayed is on its way out already.
			if (task.ticket || !task.uid || !OPEN.has(task.status) || task.holder || task.owner || !!task.leftOut === out || (out && (runMade(task) || spokenFor(task) || settlement.owesRemoval(task.ref)))) continue;
			try {
				await kata.run(job, out ? ["meta", "set", task.ref, META.leftOut, "true"] : ["meta", "unset", task.ref, META.leftOut], cwd);
				wrote = true;
				await rebaseClose(job, task.ref, cwd, 1);
			} catch (error) { debug(error); }
		}
		if (wrote) await load(job, cwd);
	}

	// Drops the noted pending entries no record holds any more, and notes those the rows now show done (see `Memory.linkNotes`).
	function noteSettled(): void {
		mem.linkNotes = new Set(loaded.flatMap(row => doneEntries(row, mem.linkNotes)));
	}

	// Writes the phase links the loaded rows lack under the phase order, and nothing when they lack none: among the submitted plan's tasks that this session or its
	// subagents work, so none it left out, somebody else's, a Workflow agent's item, or closing. A link with no record, and a task with none, are left alone.
	// Each record is written before the link it speaks of (see `settledLinks`). A record write that finds its issue moved reads the plan and works it out once more.
	async function relink(job: Job, cwd: string, again = false): Promise<void> {
		const parent = state.plan.parent;
		if (linksHeld || state.plan.local || state.plan.error || !parent) return;
		const pending = pendingOrder();
		if (pending && await keepShape(job, cwd, pending)) return;
		noteSettled();
		const noted = mem.linkNotes;
		const rows = new Map(loaded.map(row => [qualifiedRef(row, parent), row]));
		const pool = state.plan.tasks.filter(t => !t.ticket && !t.owner && !t.holder && !t.leftOut && !runMade(t) && !closing(t.ref));
		const open = new Set(pool.filter(t => OPEN.has(t.status)).map(t => t.uid));
		// The plan is newer than the rows for its own tasks.
		const closed = new Set(state.plan.tasks.filter(t => !t.ticket && !OPEN.has(t.status)).map(t => t.uid));
		const removals = new Set(state.plan.tasks.filter(t => settlement.owesRemoval(t.ref)).map(t => t.uid));
		// `note`: what a refusal of this link is noted as.
		type Link = { task: string; blocker: string; add: boolean; note: string };
		// A link writes both ends and names them by uid, which the write guard does not know: none goes to or from a lapsed claim.
		const lapsed = new Set<string>();
		for (const task of pool) if (await issues.gone(job, task.ref, cwd)) lapsed.add(task.uid!);
		const links: Link[] = [];
		const records: { ref: string; uid: string; revision: number; value: string }[] = [];
		for (const task of pool) {
			const row = rows.get(task.ref), settled = settledLinks(row, noted);
			if (!row || !settled || !OPEN.has(task.status) || lapsed.has(task.uid!)) continue;
			const current = new Map(row.blocked_by?.map(b => [b.uid!, b.status]));
			const wanted = blockersFor(task.phase, pool, loadedPhases).map(t => t.uid!).filter(uid => !lapsed.has(uid) || current.has(uid));
			// A link to a closed task holds nothing back, and is the order again if that task is reopened.
			const gone = settled.ours.filter(uid => !wanted.includes(uid) && current.get(uid) !== "closed" && !closed.has(uid) && !lapsed.has(uid) && (open.has(uid) || removals.has(uid)));
			// What a person removed stays noted unless its blocker is open and the order asks for another: it may be closed, or owed its close.
			const removed = settled.removed.filter(uid => wanted.includes(uid) || !open.has(uid));
			const added = wanted.filter(uid => !current.has(uid) && !removed.includes(uid));
			const entries = [...settled.ours.filter(uid => !gone.includes(uid)), ...added.map(uid => `+${uid}`), ...gone.map(uid => `~${uid}`), ...removed.map(uid => `-${uid}`)];
			// Kata reads a value that starts with `-` as a flag or a number, so such a record opens with `none`.
			const value = (!entries.length || entries[0]!.startsWith("-") ? ["none", ...entries] : entries).join(","), uid = task.uid!;
			const lacking = [...gone.map(blocker => ({ task: task.ref, blocker, add: false, note: `${uid} ~${blocker}` })), ...added.map(blocker => ({ task: task.ref, blocker, add: true, note: `${uid} +${blocker}` }))]
				.filter(link => !mem.linkRefused.has(link.note));
			if (mem.linkRefused.has(`${uid}=${value}`) || (!lacking.length && [...entries].sort().join() === [...settled.stored].sort().join())) continue;
			records.push({ ref: task.ref, uid, revision: row.revision, value });
			links.push(...lacking);
		}
		if (!records.length) return;
		// Kata bumps each issue of a link write once, and a metadata write its issue.
		const bumps = new Map<string, number>();
		const bump = (ref: string) => bumps.set(ref, (bumps.get(ref) ?? 0) + 1);
		const written = new Set<string>();
		const refused: { ref: string; note: string; error: unknown }[] = [];
		const failed = (error: unknown, ref: string, note: string) => {
			debug(error);
			if (!passingRefusal(error)) refused.push({ ref, note, error });
			// These pass only once somebody acts, so the lead hears of them, once a session.
			else if (["claim_required", "claim_denied", "claim_expired", "claim_not_held", "project_archived"].includes(kataErrorOf(error)?.code ?? "")) tellLead("link-waiting", linkWaitingLine(ref, messageOf(error)));
		};
		let moved = false;
		// Every record first, each guarded by the revision just read, which no link write has moved yet.
		for (const { ref, uid, revision, value } of records) {
			try {
				await kata.run(job, ["meta", "set", ref, META.links, value, "--if-match", String(revision)], cwd);
				written.add(ref); bump(ref);
				// What was noted of this task spoke of the record just replaced.
				for (const note of noted) if (note.startsWith(`${uid} `)) noted.delete(note);
			} catch (error) {
				moved ||= isKataCode(error, "revision_conflict");
				failed(error, ref, `${uid}=${value}`);
			}
		}
		// One edit per issue, from whichever end of the links takes fewer: many tasks waiting on one new task are one edit of it.
		const due = links.filter(link => written.has(link.task));
		const byTask = new Set(due.map(link => link.task)).size <= new Set(due.map(link => link.blocker)).size;
		const edits = new Map<string, Link[]>();
		for (const link of due) { const key = byTask ? link.task : link.blocker; edits.set(key, [...edits.get(key) ?? [], link]); }
		const refOf = new Map(loaded.map(row => [row.uid, qualifiedRef(row, parent)]));
		const send = async (issue: string, group: Link[]): Promise<void> => {
			const args = group.flatMap(link => [byTask ? (link.add ? "--blocked-by" : "--remove-blocked-by") : link.add ? "--blocks" : "--remove-blocks", byTask ? link.blocker : link.task]);
			try {
				await kata.run(job, ["edit", issue, ...args], cwd);
				for (const ref of new Set(group.flatMap(link => [link.task, refOf.get(link.blocker)]))) if (ref) bump(ref);
			} catch (error) {
				// One refused link refuses the whole edit: each is then written alone.
				if (group.length > 1 && !passingRefusal(error)) for (const link of group) await send(issue, [link]);
				else failed(error, group[0]!.task, group[0]!.note);
			}
		};
		// Removals first: an added link could otherwise close a cycle with one about to go.
		for (const [issue, group] of [...edits].sort(([, a], [, b]) => Number(a.every(l => l.add)) - Number(b.every(l => l.add)))) await send(issue, group);
		for (const [ref, count] of bumps) await rebaseClose(job, ref, cwd, count);
		if (refused.length) {
			for (const { note } of refused) mem.linkRefused.add(note);
			const [first] = refused;
			tellLead(`link-refused:${digest(refused.map(r => r.note).sort().join())}`, linkRefusedLine(first!.ref, refused.length - 1, messageOf(first!.error)));
		}
		await load(job, cwd);
		noteSettled();
		if (moved && !again) await relink(job, cwd, true);
	}

	const holdLinks = () => {
		linksHeld = true;
		return () => { linksHeld = false; };
	};

	// What a mirrored list's pass leaves to do, worked out afresh each pass. `stale`: its steps wrote since the rows were read.
	// `listed`: the list's phases in its order; none for a list that names no phases, which leaves the plan's order as it is.
	async function followList(job: Job, listed: readonly string[] | undefined, held: () => ReadonlySet<string>, stale: boolean): Promise<void> {
		if (state.plan.local || !state.plan.parent) return;
		const cwd = state.plan.workspace;
		// A plan of one phase has no links to work out from fresh rows.
		if (stale && new Set(state.plan.tasks.map(t => t.phase)).size > 1) await load(job, cwd);
		const kept = held();
		await markLeftOut(job, cwd, t => kept.has(t.ref));
		// The list's order is the plan's; a phase that only items outside the list still use keeps its place in the last one.
		const used = new Set(state.plan.tasks.map(t => t.phase));
		const unsaved = listed && await keepShape(job, cwd, submittedPhases(lastOrder().filter(phase => used.has(phase) || listed.includes(phase)), listed));
		if (unsaved) tellLead("phase-order", `Kata: ${unsaved}`);
		else await relink(job, cwd);
	}

	// A task whose close the plugin still owes (throttled, or held for its children) is neither sent back to pending nor started again by the plugin: both would change the item the close stands on.
	const closing = (ref: string) => settlement.hasTaskClose(ref) || held.has(ref);

	// The plan tasks auto-start would take, in order, whatever holds them back. A ticket item is never one: claiming a ticket is the model's call, made with an explicit start.
	// None while an item of this session's is in progress; one whose close is only owed is no longer being worked.
	function startCandidates(tasks: Task[]): Task[] {
		if (!autoStart || tasks.some(t => t.status === "in_progress" && leads(t) && !closing(t.ref))) return [];
		return phasesOf(tasks).flatMap(p => p.tasks).filter(t => t.status === "pending" && !t.waiting && leads(t) && !t.ticket && !closing(t.ref));
	}

	// The plan task's row of the last read of the parent. A ticket item has none.
	function rowOf(task: Task): KataIssue | undefined {
		const parent = state.plan.parent;
		return parent ? loaded.find(c => qualifiedRef(c, parent) === task.ref) : undefined;
	}

	// The first blocker of a row that is still open, in the words that follow the task's title.
	// `reminding`: a blocker whose close only waits for Kata to take it (the sibling throttle) is finished work here, and no reason to stop reminding. Auto-start still waits for the close.
	function waitsOn(row: KataIssue | undefined, reminding = false): string | undefined {
		for (const link of row?.blocked_by ?? []) {
			if (reminding && settlement.hasTaskClose(link.qualified_id!)) continue;
			// The plan is newer than the row for its own tasks: a done of this call closed one the row still shows open.
			const blocker = state.plan.tasks.find(t => !t.ticket && t.ref === link.qualified_id);
			if (blocker ? OPEN.has(blocker.status) : link.status !== "closed" && !closedSinceLoad.has(link.qualified_id!)) return `waits on ${blocker ? `"${blocker.content}" (${blocker.ref})${waitsOnPr(blocker) ? ", whose PR is not merged" : ""}` : link.qualified_id}`;
		}
	}

	// Why a candidate may not start on its own, in the words that follow its title.
	function heldBack(task: Task): string | undefined {
		const row = rowOf(task);
		if (row?.metadata?.someday === true) return "is marked someday";
		const on = scheduledAhead(row, now());
		if (on) return `is scheduled for ${on}`;
		return waitsOn(row);
	}

	const nextTask = (tasks: Task[]) => startCandidates(tasks).find(t => !heldBack(t));

	// Auto-start, run by init and done only. Answers the line that says why it started nothing it could have.
	async function advance(job: Job, cwd: string): Promise<string | undefined> {
		const candidates = startCandidates(state.plan.tasks);
		const next = candidates.find(t => !heldBack(t));
		if (!next) return candidates[0] && nothingStartedLine(candidates[0].content, heldBack(candidates[0])!);
		// The call that got here succeeded: a start Kata or the ownership check refuses is not its error.
		try { await transition(job, next, "in_progress", {}, cwd); }
		catch (error) { return notStartedLine(next.content, messageOf(error)); }
	}

	// A delegate's `todo` plans under its own issue, so that issue is no task of it. A `done`, `drop`, `block`, `step` or `tick` that names it,
	// by its ref or its title, is refused with the commands that finish it. A sub-task that bears that exact name is what the call means.
	// Answers the ref a full id was pinned to, which `resolve` then takes in its place, so the id is pinned once.
	async function refuseOwnIssue(job: Job, target: string | undefined, note = ""): Promise<string | undefined> {
		if (!target) return;
		const ref = state.assignedRef, binding = state.assignedBinding, teammate = state.sessionTeammate;
		if (!ref || !binding || !teammate) return;
		if (state.plan.tasks.some(t => hasRef(t.ref, target) || spaced(t.content) === spaced(target) || spaced(listedName(t)) === spaced(target))) return;
		let named = hasRef(ref, target), pinnedTo: string | undefined;
		// A full 26-character id names the issue too: it is pinned to the ref it stands for.
		if (!named && !state.plan.local && FULL_ID_REF.test(target)) {
			pinnedTo = await kata.pin(job, target, state.plan.workspace).catch(() => undefined);
			named = !!pinnedTo && sameRef(pinnedTo, ref);
		}
		if (!named) {
			try {
				if (state.assignedTitle?.ref !== ref) state.assignedTitle = { ref, title: (await kata.show(job, ref, binding.workspace)).issue.title };
				named = spaced(state.assignedTitle.title) === spaced(target);
			} catch (error) { if (isKataCode(error, "issue_not_found")) return pinnedTo; throw error; }
		}
		if (!named) return pinnedTo;
		const command = delegateCommand(options.executable, teammate, binding);
		throw new Error(`${assignedIssueLine(target, ref, command, quote(ref), delegates.assignment(job.ctx ?? currentCtx)?.leaveOpen)}${note}`);
	}

	// A title as a name is compared: case and runs of whitespace aside.
	const spaced = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

	// The one item a todo call names, or a refusal that changes nothing: a title is matched whole, never by a part of it.
	// `may`: what a call that names no task may act on, the items of its `phase` or the one task in progress; `openCopy`: of items of one title, the only open one is meant.
	async function resolve(job: Job, target: string | undefined, phase: string | undefined, may: { wholePhase?: boolean; active?: boolean; openCopy?: boolean } = {}): Promise<Task[]> {
		const inPhase = phase ? state.plan.tasks.filter(t => t.phase === phase) : state.plan.tasks;
		if (phase && !target) {
			if (inPhase.length === 0) throw new Error(noPhaseLine(phase, phasesOf(state.plan.tasks).map(p => p.name)));
			// A whole phase passes over somebody else's items, unless they are all it has open: then the call is refused naming their owner.
			if (may.wholePhase) {
				const mine = inPhase.filter(t => !t.owner);
				return mine.some(t => OPEN.has(t.status)) ? mine : inPhase;
			}
		}
		if (!target) {
			// Never guess between two active tasks: closing one closes it with this evidence. A task another session started
			// counts too: the caller may mean it, and closing this session's own task with that evidence would be wrong.
			// A reserved item still counts as active, so that no other item is closed in its place; the write gate then refuses it.
			const active = inPhase.filter(t => t.status === "in_progress" && !delegatedTask(t) && !t.holder && !t.owner);
			const held = inPhase.filter(t => t.status === "in_progress" && t.holder);
			if (may.active && active.length === 1 && !held.length) return active;
			if (may.active && active.length + held.length > 1) throw new Error(severalActiveLine([...active, ...held].map(t => t.content)));
			throw new Error(NAME_THE_TASK);
		}
		if (!state.plan.local && !state.plan.tasks.some(t => t.content === target) && FULL_ID_REF.test(target)) {
			const full = target, gone = goneList().find(t => !!t.uid && full.includes(t.uid));
			if (gone) throw await goneItem(job, gone);
			target = await kata.pin(job, full, state.plan.workspace);
		}
		const name: string = target;
		let found = await namedBy(job, name);
		if (phase && found.length) {
			const here = found.filter(t => t.phase === phase);
			if (!here.length) throw new Error(otherPhaseLine(name, phase, [...new Set(found.map(t => t.phase))]));
			found = here;
		}
		// A plan task's own qualified ref beats a ticket item's ticket of the same ref.
		const own = found.filter(t => t.ref === name);
		if (own.length === 1) return own;
		if (found.length === 1) return found;
		// A repeated step leaves the finished issue beside the new one: the name means the open one, else the latest.
		if (found.length && new Set(found.map(itemKey)).size === 1) {
			const open = found.filter(t => OPEN.has(t.status));
			if (open.length < 2) return open.length ? open : found.slice(-1);
		}
		if (may.openCopy && new Set(found.map(t => spaced(t.content))).size === 1) {
			const open = found.filter(t => OPEN.has(t.status));
			if (open.length === 1) return open;
		}
		if (found.length) throw new Error(noTaskLine(true, name, found));
		const gone = await goneNamed(job, name);
		if (gone) throw await goneItem(job, gone);
		const needle = spaced(name), words = needle.split(" ").filter(word => word.length > 2);
		const close = state.plan.tasks.filter(t => { const title = spaced(t.content); return title.includes(needle) || needle.includes(title) || words.some(word => title.split(" ").includes(word)); });
		throw new Error(noTaskLine(false, name, close.length ? close : state.plan.tasks));
	}

	// `/todo block`'s argument is `[task] [-- reason]`. All of it that names an item is the task; else it is cut at a ` -- `, the first whose head names one.
	async function splitReason(job: Job, arg: string, tasks?: readonly Task[]): Promise<{ task?: string; reason?: string }> {
		if ((await namedBy(job, arg, tasks)).length) return { task: arg };
		let first: { task?: string; reason?: string } | undefined;
		for (const cut of arg.matchAll(/(?:^|\s+)--(?=\s|$)/g)) {
			const split = { task: arg.slice(0, cut.index) || undefined, reason: arg.slice(cut.index + cut[0].length).trim() || undefined };
			if (split.task && (await namedBy(job, split.task, tasks)).length) return split;
			first ??= split;
		}
		return first ?? { task: arg };
	}

	// Every plan item `name` stands for: by its ref or its ticket's, by its whole title, or by a form the plugin prints for it.
	async function namedBy(job: Job, name: string, tasks: readonly Task[] = state.plan.tasks): Promise<Task[]> {
		const byRef = (t: Task, ref: string) => hasRef(t.ref, ref) || (t.ticket !== undefined && hasRef(t.ticket, ref));
		const printed = (t: Task) => [t.content, listedName(t), withRef(t)];
		const verbatim = tasks.some(t => printed(t).includes(name));
		const titled = (t: Task) => verbatim ? printed(t).includes(name) : printed(t).some(form => spaced(form) === spaced(name));
		const exact = tasks.filter(t => byRef(t, name) || titled(t));
		if (exact.length) return exact;
		// A ticket item is also named by its text alone, without the ref it is written with.
		const text = tasks.filter(t => t.ticket !== undefined && spaced(ticketAction(t.content)) === spaced(name));
		if (text.length) return text;
		// A short id is only unique per project: compare what a ref names now, never its short id alone.
		const pinned = async (ref: string) => isRefValue(ref, names().earlier) && !state.plan.local ? kata.pin(job, ref, state.plan.workspace).catch(() => undefined) : undefined;
		// `<ref>: <text>` as a ticket item is written, `<ref> <text>` as a reminder row, `<title> (<ref>)` and `"<title>" (<ref>)` as a refusal lists it.
		const led = /^(\S+?):?\s+(\S[\s\S]*)$/.exec(name), tailed = /^([\s\S]*\S)\s+\(([^()\n]*#[^()\s]+|\S+)\)$/.exec(name), quoted = /^"([\s\S]+)"$/.exec(tailed?.[1] ?? name);
		// The first two forms with a project name that holds a space.
		const spacedLed = /^([^\n]*?#[0-9a-z]{4,26}):?\s+(\S[\s\S]*)$/i.exec(name);
		const forms: { ref?: string; title: string }[] = [
			...(led ? [{ ref: led[1]!, title: led[2]! }] : []),
			...(spacedLed && spacedLed[1] !== led?.[1] ? [{ ref: spacedLed[1]!, title: spacedLed[2]! }] : []),
			...(tailed ? [{ ref: tailed[2]!, title: quoted?.[1] ?? tailed[1]! }] : []),
			...(quoted && !tailed ? [{ title: quoted[1]! }] : []),
		];
		for (const { ref, title } of forms) {
			const moved = ref ? await pinned(ref) : undefined;
			const found = tasks.filter(t => (!ref || byRef(t, ref) || (moved !== undefined && (t.ref === moved || t.ticket === moved)))
				&& [t.content, withRef(t), itemTitle(t)].some(form => spaced(form) === spaced(title)));
			if (found.length) return found;
		}
		const moved = await pinned(name);
		return moved === undefined ? [] : tasks.filter(t => t.ref === moved || t.ticket === moved);
	}

	// An item named as the plan view lists it drops the view's ' (<ticket or ref>)' suffix, and a new ticket item drops
	// a trailing ' (<ref>)' that repeats its own ticket. An item already in the plan under that exact content keeps it.
	function withoutListedSuffix(content: string): string {
		const task = state.plan.tasks.find(t => t.content === content) ?? state.plan.tasks.find(t => listedName(t) === content);
		if (task) return task.content;
		const ref = itemPrefix(content), suffix = ` (${ref})`;
		return ref && content.endsWith(suffix) ? content.slice(0, -suffix.length) : content;
	}

	const ownPlanOps = createPlanOps({
		namespace, state, memory: () => mem, kata, debug, path, platform, home, nextStamp, configuredRef, currentId: () => currentId, sessionName: () => host.getSessionName?.(), firstRequest: () => ledger.opening, issues, tellLead,
		wentDown, workspaceProject, dropAutoParent: ref => settlement.dropAutoParent(ref), probedSession, adopt, adoptClaimed, goLocal, setParent, orForgotten, destination, tellOldProject, keyedCreate, outsideLookalikes, tellLookalikes, remove, load, readingOf, refuseUnread: (job, contents) => refuseUnread(contents.map(content => [content, itemRead(job, content)])),
	});
	const { noteKey, note, unflag, inPlan, localTask, clearAttention, settleTicket, parentSources, createAutomaticParent, markAutomaticParent, ensureParent, planFolder, movePlan, retireLeft } = ownPlanOps;
	// The ref a Kata call from the session's folder names for KATA_REF: the qualified parent a short one was kept on (see `explicitParent`), else KATA_REF itself.
	const attendedRef = (ctx: HostContext) => { const explicit = configuredRef(); return explicit ? explicitParent(parentSources(ctx))?.parent ?? explicit : undefined; };
	const plan: PlanOps = { ...ownPlanOps, apply, transition, load, enterPlan, replayLocal, reopenParent };

	async function describeParent(job: Job, where: { parent: string; workspace: string }, delegate: { name?: string; description?: string }): Promise<void> {
		const line = delegateEntry(delegate), label = delegateLabel(delegate);
		if (!line) return;
		const occurrences = (body: string | undefined) => (body ?? "").split("\n").filter(l => l === line).length;
		const shown = await kata.show(job, where.parent, where.workspace), issue = shown.issue, made = issue.metadata?.[keys.title];
		if (issue.status === "closed" || issue.metadata?.[keys.auto] === undefined || typeof made !== "string") return;
		const before = occurrences(issue.body);
		const append = (body: string | undefined) => { const text = (body ?? "").trimEnd(); return `${text}${text.split("\n").some(l => l.startsWith("- ")) ? "\n" : "\n\n"}${line}`; };
		const count = (issue.body ?? "").split("\n").filter(l => l.startsWith("- ")).length + 1;
		const named = issue.metadata?.[keys.titled] !== undefined && issue.title === made && !shown.children?.length;
		const title = !named ? undefined : count === 1 ? label : count === 2 ? delegatesTitle(issue.title, label, count) : undefined;
		await kata.run(job, ["edit", where.parent, ...(title ? ["--title", title] : []), "--body", append(issue.body)], where.workspace);
		let pending = title, landed = false;
		for (let attempt = 0; attempt < 4 && !(landed && !pending); attempt++) {
			const now = (await kata.show(kata.fresh(job), where.parent, where.workspace)).issue;
			if (now.status === "closed") return;
			landed = occurrences(now.body) > before;
			if (!landed) { await kata.run(job, ["edit", where.parent, "--body", append(now.body)], where.workspace); continue; }
			if (pending && now.metadata?.[keys.title] === pending) pending = undefined;
			if (pending) {
				try { await kata.run(job, ["meta", "set", where.parent, keys.title, "--if-match", String(now.revision), "--", pending], where.workspace); pending = undefined; }
				catch (error) { debug(error); }
			}
		}
		if (!landed) throw new Error(lineNotKeptLine(delegate.name, where.parent));
	}

	// A delegate is about to need a parent and the plan has none: an issue the lead's shell claimed (a command the plugin did not read as binding, or that
	// failed after Kata applied it) becomes the parent when Kata shows it open and owned by this session's actor, as a proven claim would have. Newest claim first.
	async function adoptClaimed(job: Job, ctx: HostContext): Promise<boolean> {
		if (configuredRef() || hasPlanned() || state.plan.local) return false;
		for (const note of [...mem.claimNotes.values()].reverse()) {
			if (!note.workspace || note.outcome || hintedRef(note.ref)) continue;
			try {
				await owned(job, note.ref, note.workspace, { silent: true });
				await adoptParent(job, note.ref, ctx, note.workspace);
				return !!state.plan.parent;
			} catch (error) {
				debug(error);
				// Only a refusal settles the note; an outage leaves it for the next spawn.
				if (!outageOf(error)) { note.outcome = "refused"; note.reason = reasonOf(error); }
			}
		}
		return false;
	}

	// The plan parent when it was named explicitly and is closed: new work is refused under it, never reopened for.
	async function closedExplicitParent(job: Job): Promise<string | undefined> {
		if (!state.plan.parent || state.plan.auto || state.plan.local) return;
		const { issue } = await kata.show(job, state.plan.parent, state.plan.workspace);
		return issue.status === "closed" ? state.plan.parent : undefined;
	}

	// A new issue under a plan parent whose timed claim lapsed would be refused only once the plan had moved.
	async function refuseLapsedParent(job: Job, parent: string | undefined, cwd: string): Promise<void> {
		if (parent && !state.plan.local) await issues.refuseGone(job, parent, cwd);
	}

	// About to create a child issue under the plan parent: an automatic parent that is closed is reopened and marked; an explicit one that is closed is refused, never reopened.
	async function reopenForChild(job: Job): Promise<void> {
		if (await closedExplicitParent(job)) throw new Error(closedParentLine(state.plan.parent!, wording, !!configuredRef()));
		const decision = await reopenParent(job);
		if (decision && state.plan.parent) await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
	}

	async function reopenParent(job: Job) {
		if (!state.plan.parent || !state.plan.auto) return;
		const decision = await owned(job, state.plan.parent, state.plan.workspace, { mayClaim: true, allowClosed: true });
		return decision.status === "closed" ? reopen(job, state.plan.parent, state.plan.workspace, decision) : decision;
	}

	async function closeTask(job: Job, args: string[], task: Task, to: Status, change: Change, cwd: string, cleared?: Cleared) {
		try { await settlement.close(job, args, cwd); mem.closes++; }
		catch (error) {
			if (isKataCode(error, "confirmation_required") && error instanceof KataError) throw new ConfirmationRequired(task.ref, error.info);
			if (isKataCode(error, "parent_has_open_children")) {
				if (to === "completed" && !task.ticket) await holdForChildren(job, args, task, cwd, cleared);
				// Kata closes no item before its children, whatever the reason: a drop is refused too, and a close held for the item stays.
				else if (to === "abandoned" && error instanceof KataError) throw await dropRefused(job, task, cwd, error);
			}
			if (!isKataCode(error, "sibling_throttle")) throw error;
			const text = settlement.pendTaskClose(task, to, change, cwd, task.ticket ? undefined : state.plan.parent);
			if (to === "completed") mem.deferredDone.set(task.ref, mem.stopOps);
			persist(job);
			throw new ClosePending(text);
		}
	}

	// A drop Kata refused for open children: the error says which, and what to do instead. The hold the item may carry stays (a block of the item cancels it).
	async function dropRefused(job: Job, task: Task, cwd: string, error: KataError): Promise<KataError> {
		const open = await kata.show(job, task.ref, cwd).then(shown => openChildren(shown, task.ref), () => []);
		return new KataError(dropRefusedLine(task.content, task.ref, open, held.has(task.ref)), error.info);
	}

	// The close of a plain task whose Kata refused it for open children is held (see held-close.ts) when each of them is a child issue of a Workflow agent that shared the item: it is retried
	// whole, with its message, comment and evidence, once they close. Anything else Kata refuses stays the caller's error.
	async function holdForChildren(job: Job, args: string[], task: Task, cwd: string, cleared?: Cleared) {
		const shown = await kata.show(job, task.ref, cwd);
		if (shown.issue.status !== "open") return;
		const open = openChildren(shown, task.ref);
		if (!open.length || held.stranded(shown, task.ref, undefined).length) return;
		held.hold(task.ref, cwd, { args, holder: LEAD, mark: held.markOf(shown.issue), ...(cleared ? { cleared } : {}) });
		persist(job);
		throw new ChildrenHeld(doneHeldLine(task.content, task.ref, open));
	}

	async function closeHeld(job: Job, ref: string, { args, key, cwd, cleared, teammate }: HeldClose) {
		const request = { key, cwd };
		const urls = mergedCloseUrls(args[args.indexOf("--message") + 1], args.filter((_, i) => args[i - 1] === "--evidence"));
		if (urls && await mergeHeldBack(job, ref, urls, cwd, ref, ref, { cleared, plainTask: true })) return;
		let decision = await owned(job, ref, request.cwd, { mayClaim: "check" });
		// The attention the first attempt cleared goes again just before the close, and comes back if the attempt does not close the issue.
		const parked = clearedBy(decision, cleared);
		if (parked) decision = await clearPark(job, ref, request.cwd, decision, parked);
		// Kata refuses `--docbank` (either form) beside the revision guard and the key: such a close goes as written, and the drain has just read the item it stands on.
		const guard = args.some(arg => arg === "--docbank" || arg.startsWith("--docbank=")) ? [] : ["--if-match", String(decision.revision), "--idempotency-key", request.key];
		try { await settlement.close(job, [...args, ...guard, ...(teammate ? ["--teammate", teammate] : [])], request.cwd); }
		catch (error) { if (parked) await restoreAttention(job, ref, request.cwd, parked); throw error; }
		mem.closes++;
		// The close's own reason decides what the item is left as: a held drop is wontfix, not done.
		await tidyAfterClose(job, ref, request.cwd, afterClose(decision, closeReasonOf(args))).catch(debug);
		if (state.plan.tasks.some(t => t.ref === ref || t.ticket === ref)) await load(job, state.plan.workspace).catch(debug);
	}

	async function performTask(job: Job, pending: TaskClose) {
		const { task, change, cwd } = pending;
		const urls = pending.to === "completed" ? mergedCloseUrls(change.message, change.evidence ?? []) : undefined;
		if (urls && await mergeHeldBack(job, task.ticket ?? task.ref, urls, cwd, refAndRow(task), windowKey(task), { plainTask: !task.ticket })) return;
		if (change.remove) await remove(job, task, change, cwd);
		else await transition(job, task, pending.to, change, cwd);
		// A deferred done auto-starts the next task at its retry only when no block, drop or rm ran since it (those mean "not this one"); nextTask starts nothing while a task is in progress.
		const quiet = mem.deferredDone.get(task.ref) === mem.stopOps;
		mem.deferredDone.delete(task.ref);
		if (!state.plan.tasks.some(t => t.ref === task.ref)) return;
		await load(job, state.plan.workspace);
		const unstarted = pending.to === "completed" && quiet ? await advance(job, state.plan.workspace) : undefined;
		if (unstarted) tellLead("unstarted", unstarted, undefined, { repeat: true });
	}

	async function flagDropped(job: Job, ref: string, cwd: string, error: unknown) {
		const code = error instanceof KataError ? error.code : undefined;
		const body = gaveUpLine(ref, MAX_FAILURES, code, messageOf(error));
		tellLead(`gave-up:${ref}`, body, undefined, { keep: true, repeat: true });
		await flagForReview(job, { ref }, `${namespace}-gave-up:${digest(ref, body)}`, body, cwd);
	}

	// `which`: the delegates' records this drain settles (see `Delegates.settle`).
	async function drain(job: Job, which?: "all" | StoredDelegate) { return sweep(job, options.closeParent !== "shutdown", false, which); }
	let draining = false;
	async function sweep(job: Job, closeParents: boolean | (() => boolean), ending = false, which?: "all" | StoredDelegate) {
		const outer = draining;
		draining = true;
		try { await sweepOnce(job, closeParents, ending, which); } finally { draining = outer; }
	}
	async function sweepOnce(job: Job, closeParents: boolean | (() => boolean), ending: boolean, which?: "all" | StoredDelegate) {
		// A deleted automatic parent takes its plan tasks' pending closes with it: the load forgets it before they run.
		if (state.plan.parent && state.plan.auto && settlement.hasPlanCloses(state.plan.parent)) await load(job, state.plan.workspace).catch(debug);
		await delegates.settle(job, ending ? "all" : which, ending);
		if (state.plan.local && currentCtx) await replayLocal(job, currentCtx).catch(debug);
		await settlement.drain(job, { parents: closeParents, ending });
		if (state.plan.local) settlement.schedule();
		persist(job);
	}

	function refuseDropped(replace: boolean, tasks: Task[], wanted: Set<string>): void {
		const open = tasks.filter(t => OPEN.has(t.status) && !t.owner && !waitsOnPr(t) && !runMade(t) && !wanted.has(itemKey(t)) && !closing(t.ref));
		// A replace that would remove tasks their delegates hold is refused whole, before any write.
		const delegated = replace ? open.filter(delegatedTask) : [];
		if (delegated.length) throw new Error(initDelegatedLine(delegated.map(t => t.ticket ?? t.ref)));
		const reserved = replace ? open.filter(t => !t.holder && delegates.reserves(t.ticket ?? t.ref)) : [];
		if (reserved.length) throw new Error(`init refused: ${reservedLine(reserved.map(t => t.ticket ?? t.ref).join(", "))}`);
		// `replace` cannot drop these either, so a plain init is told to keep them before anything about replacing.
		const held = open.filter(t => t.holder);
		if (held.length) throw new Error(leavesOutHeldLine(held, wording));
		if (replace || !open.length) return;
		throw new Error(leavesOutOpenLine(open, wording));
	}

	// Moves tasks another session started to this one, and says which it moved (by ref). Nothing tells the plugin
	// whether that session still runs, so only an explicit request takes over, and the comment, written before the marker
	// moves, names both sessions.
	async function takeOver(job: Job, tasks: Task[], cwd: string): Promise<Set<string>> {
		const taken = new Set<string>();
		const held = state.plan.local ? [] : tasks.filter(t => !t.ticket && t.holder);
		if (!held.length) return taken;
		const session = markingSession(job);
		if (!session) throw new Error(TAKEOVER_NEEDS_SESSION);
		const who = { takeover: true };
		// Every check first, then the parent, then the marks: a Kata error before the last step leaves every step undone, so the retry takes them all.
		const moves: { task: Task; previous: string; first: KataIssue }[] = [];
		for (const task of held) {
			const first = await owned(job, task.ref, cwd, { mayClaim: "check", revision: task.revision, who });
			const previous = heldBySession(first, state.ownSessions);
			if (previous) moves.push({ task, previous, first });
		}
		await takeAutomaticParent(job, session, new Set(moves.map(m => m.previous)), cwd);
		for (const { task, previous, first } of moves) {
			await commentTakeover(job, task.ref, previous, session, first.revision, "which started it", cwd);
			const current = await owned(job, task.ref, cwd, { mayClaim: "check", who });
			let moved = current;
			if (heldBySession(current, state.ownSessions) === previous) moved = await work(job, task.ref, SESSION_KEY, session, cwd, current);
			// A host-default teammate the other session left on the item is this session's from the takeover on.
			const mine = ownTeammate(), theirs = teammateOf(moved);
			if (mine && implicitTeammate() !== undefined && theirs && theirs !== mine && isDefaultName(theirs)) await work(job, task.ref, META.teammate, mine, cwd, moved);
			taken.add(task.ref);
		}
		return taken;
	}

	// A lead that ends gracefully releases its open tasks, pending ones included (a task carries its session's mark whatever its status), so the next session continues without a takeover; a crash releases nothing.
	// A task whose close waits to retry keeps its mark: moving it changes the task's revision, which voids that close.
	function leaving(session = currentId): Leaving | undefined {
		if (!session || !state.plan.parent || state.plan.local) return undefined;
		// The shutdown has a time limit, so what is released first is what the loaded plan shows marked (started ones before pending ones); an item it shows unmarked needs no read at all.
		const rank = (t: Task) => (t.marked ? 0 : 1) + (WORKING.has(t.status) ? 0 : 0.5);
		const refs = state.plan.tasks.filter(t => !t.ticket && !t.delegated && !t.holder && !t.owner && t.marked !== false && OPEN.has(t.status) && !settlement.hasTaskClose(t.ref)).sort((a, b) => rank(a) - rank(b)).map(t => t.ref);
		return refs.length ? { session, workspace: state.plan.workspace, parent: state.plan.parent, refs } : undefined;
	}
	async function moveMarks(job: Job, from: Leaving | undefined, to: string | undefined): Promise<void> {
		if (!from) return;
		for (const ref of from.refs) {
			try {
				const issue: KataIssue = (await kata.show(job, ref, from.workspace)).issue;
				if (issue.status === "open" && issue.metadata?.[SESSION_KEY] === from.session) await work(job, ref, SESSION_KEY, to, from.workspace, issue);
			} catch (error) { debug(error); }
		}
	}
	const settleFork = (job: Job, source: Leaving | undefined, fork: string | undefined) =>
		moveMarks(job, source, fork && source && (state.plan.parent === source.parent || state.aliases.has(source.parent)) ? fork : undefined);

	// The end-of-session audit of the lead whose plan is bound (a shutdown of kind `end`, or `session.leave`): the plan is read, `prepare` runs
	// (teammates end, a parent probe), then every automatic parent is swept as the session's end. Returns the tasks the lead leaves.
	// The session whose end audit ran last, and whether the person spoke since: a session that goes on after its end (a switch omp vetoed, a resume) takes back the marks at its next prompt.
	// `carriesEnd`: the session whose parent carries the marks of its end (it ended here, or was bound with them), so only its next prompt reads the parent again.
	let endedSession: string | undefined, carriesEnd: string | undefined, spoke = false;
	async function reclaimEnded(job: Job): Promise<void> {
		spoke = false;
		endedSession = undefined;
		carriesEnd = undefined;
		if (!state.plan.parent || !state.plan.auto || state.plan.local) return;
		try {
			const decision = await owned(job, state.plan.parent, state.plan.workspace, { mayClaim: true, silent: true });
			if (decision.metadata?.[keys.ended] !== undefined) await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
		} catch (error) { debug(error); }
	}
	async function endLead(job: Job, prepare?: () => Promise<void> | void): Promise<Leaving | undefined> {
		await load(job, state.plan.workspace).catch(debug);
		await prepare?.();
		await sweep(job, true, true);
		endedSession = carriesEnd = currentId;
		return leaving();
	}
	// A main session starts: the session it replaces ends (its attention, its tasks) or hands its tasks to this fork, then this one binds and its attention
	// starts. `session.start` runs it, and so does every other entry of a native host that finds a new main session first (a mirrored list, a guarded call,
	// `/todo ref`, a prompt: omp may deliver any of them before `session_start`), so the switch is handled once, whichever comes first.
	async function enterSession(job: Job, ctx: HostContext, begin: Pick<StartOptions, "forked" | "source" | "attention" | "live" | "resumed" | "parkedPrMs"> = {}, opts: BindOptions = {}): Promise<void> {
		// The items still to be made are of the session being left.
		await runBackground(job);
		const id = sid(ctx), explicit = configuredRef();
		// A switch away from a bound lead ends it; a switch to its own fork hands its tasks on (settleFork).
		const forkOf = forkSource(ctx);
		const switchedToFork = !!currentId && forkOf === currentId && state.bound;
		const switchedAway = !!currentId && !!id && currentId !== id && state.bound && !switchedToFork;
		// A host that fires no shutdown for the session a switch leaves (Claude Code's /clear and /resume) has it audited as an end here, before the bind replaces its plan.
		if (switchedAway && endedSession !== currentId && !state.plan.local) await endLead(job).catch(debug);
		const ending = switchedAway ? leaving() : undefined;
		// Before the bind resets the plan.
		if (switchedAway || switchedToFork) delegates.leave(job);
		let source: Leaving | undefined;
		if (switchedToFork) source = leaving();
		// pi: the source's instance handed over what it left at its fork shutdown (read below, after bind, if it did not).
		else if (begin.forked && forkOf) source = begin.source;
		// The previous session ended whether or not this one binds: its attention, its tasks and its fork's share go either way.
		const unbound = await bind(job, ctx, { ...opts, ...begin.live ? { live: begin.live } : {}, ...begin.resumed !== undefined ? { resumed: begin.resumed } : {}, ...begin.parkedPrMs !== undefined ? { parkedPrMs: begin.parkedPrMs } : {} }).then(() => undefined, (error: unknown) => ({ error }));
		// A host that learns its attention harness from Kata's status decides before any attention starts.
		if (begin.attention) {
			const decided = await begin.attention;
			attention.use(decided.harness, decided.hookOwnsRef);
			attentionRead = decided.read;
		}
		if (id) await attention.enter(job, { id, cwd: state.plan.workspace, ref: explicit && state.plan.parent, hostCwd: path.resolve(ctx.cwd), hostRef: explicit, parent: state.plan.parent }, () => startParentAttention(job));
		await moveMarks(job, ending, undefined);
		// No tasks left by a pi source: the fork's own view of the tasks the source holds in the plan it bound.
		if (!source && begin.forked && forkOf && forkOf !== id) source = leaving(forkOf);
		await settleFork(job, source, unbound ? undefined : id);
		if (unbound) throw unbound.error;
		// The plan was loaded while the previous session still held its tasks: show them as they are now.
		if (ending || source) { await load(job, state.plan.workspace).catch(debug); refresh(ctx); }
	}
	const enter = (job: Job, ctx: HostContext, opts: BindOptions = {}): Promise<void> =>
		options.entersEarly && main(ctx) && currentId !== sid(ctx) ? enterSession(job, ctx, {}, opts) : bind(job, ctx, opts);

	async function enterPlan(job: Job, ctx: HostContext, opts: BindOptions = {}, force = false): Promise<void> {
		if (state.bound && currentId === sid(ctx)) await retryKata(job, ctx, force);
		if (!state.bound || currentId !== sid(ctx)) await enter(job, ctx, opts);
		// A bind step still pending means this call has found Kata down already.
		if (main(ctx) && attention.owed && !state.pending) await attention.retry(job);
		currentCtx = ctx;
		nativeMirror.nativeFromBranch(ctx);
		currentId ||= sid(ctx);
	}

	// Every plain task a replace, phase done or phase drop would close is read before the first write: one Kata would refuse for its open children, or (`ownership`) one this session may not write to, refuses the whole call.
	// The row of the parent's read in hand (`rowOf`) says whether a task has open children, so only one that has some costs a read of its own.
	async function checkCloses(job: Job, tasks: Task[], to: "completed" | "abandoned", cwd: string, ownership = true, rowOf: (task: Task) => KataIssue | undefined = loadedRow): Promise<void> {
		if (state.plan.local) return;
		const earlier = new Set<string>(), refusals: string[] = [];
		for (const task of tasks) {
			const row = rowOf(task);
			// Kata leaves `child_counts` out of a row with no children.
			const shown: KataShow = row && !row.child_counts?.open ? { issue: row } : await kata.show(job, task.ref, cwd);
			if (ownership) await owned(job, task.ref, cwd, { mayClaim: "check", revision: task.revision, known: shown.issue });
			// A done waits for the children of Workflow agents (it is held); a drop waits for none. A task closed earlier in the call blocks nothing.
			const open = (to === "completed" ? held.stranded(shown, task.ref, undefined) : openChildren(shown, task.ref)).filter(ref => !earlier.has(ref));
			if (open.length) refusals.push(to === "completed" ? doneRefusedLine(task.content, task.ref, open) : dropRefusedLine(task.content, task.ref, open, held.has(task.ref)));
			earlier.add(task.ref);
		}
		if (refusals.length) throw new Error([...refusals, NOTHING_CHANGED].join("\n"));
	}
	const openPlain = (tasks: Task[]) => tasks.filter(t => !t.ticket && OPEN.has(t.status));

	// Runs a done, drop or removal for each task. One Kata delays or refuses does not stop the rest, and the call reports each: a refusal throws, a delay is returned.
	// `unmade`: what a failure also leaves undone (a replace's new plan), said with it.
	async function closeEach(verb: "Done" | "Dropped" | "Removed", tasks: Task[], call: Call, one: (task: Task) => Promise<void>, unmade?: string): Promise<ClosePending | undefined> {
		const closed: string[] = [], delayed: ClosePending[] = [], refused: string[] = [];
		const why = (error: unknown) => error instanceof ConfirmationRequired ? (call.user ? confirmationRequiredUserLine(error.ref) : confirmationRequiredLine(error.ref) + error.note) : messageOf(error);
		// Keeps Kata's code, by which a caller tells an outage.
		const failure = (error: unknown, text: string) => error instanceof KataError ? new KataError(text, error.info) : new Error(text, { cause: error });
		for (const [at, task] of tasks.entries()) {
			try { await one(task); closed.push(`"${task.content}"`); }
			catch (error) {
				if (error instanceof ClosePending) delayed.push(error);
				else if (tasks.length === 1) {
					if (!unmade) throw error;
					if (error instanceof ConfirmationRequired) throw new ConfirmationRequired(error.ref, error.info, `${error.note || "."}\n${unmade}`);
					throw failure(error, `${messageOf(error)}\n${unmade}`);
				} else if (outageOf(error)) {
					const rest = tasks.slice(at + 1).map(t => t.content);
					refused.push(closeFailedLine(task.content, task.ticket ?? task.ref, why(error)), ...(rest.length ? [notTriedLine(rest)] : []), ...(unmade ? [unmade] : []));
					throw failure(error, closeReport(verb, closed, delayed.map(d => d.message), refused));
				} else refused.push(closeRefusedLine(task.content, task.ticket ?? task.ref, why(error)));
			}
		}
		if (!refused.length && (tasks.length === 1 || !delayed.length)) return delayed[0];
		const report = closeReport(verb, closed, delayed.map(d => d.message), refused);
		if (refused.length) throw new Error(unmade ? `${report}\n${unmade}` : report);
		return new ClosePending(report);
	}

	// Says that a named item is not open, and how it was closed. A ticket item can be done or dropped while its ticket stays open.
	async function sayNotOpen(job: Job, task: Task, cwd: string, call: Call): Promise<void> {
		const issue: KataIssue | undefined = state.plan.local ? undefined
			: task.ticket ? await kata.show(job, task.ticket, cwd).then(shown => shown.issue, error => { debug(error); return undefined; })
			: loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref);
		call.lines.push(notOpenLine(task.content, task.status, issue?.status === "closed" ? issue.closed_reason : undefined));
	}

	async function apply(job: Job, params: PlanParams, ctx: HostContext, call: Call = newCall(), force = false): Promise<string> {
		if (givenBody(params.body) !== undefined) {
			const items: string[] = params.items?.length ? params.items : params.task ? [params.task] : [];
			if (params.op === "init" && params.ref) throw new Error(BODY_WITH_REF);
			if (params.op === "append" && items.length !== 1) throw new Error(BODY_SEVERAL_ITEMS);
			if (params.op !== "init" && params.op !== "append") throw new Error(bodyNotForOpLine(params.op));
		}
		// An op on a task that names one in another argument, or in a blank `task`, meant to name something: it never falls back to the task in progress.
		const stepOp = params.op === "step" || params.op === "tick";
		if (params.op !== "init" && params.op !== "append" && params.op !== "view" && !params.task?.trim()) {
			const misnamed = Object.entries(params).find(([key, value]) => value !== undefined && value !== null && !(stepOp && key === "items") && (NAMING_PARAMS.has(key) || !Object.hasOwn(TODO_SCHEMA.properties, key)));
			if (misnamed) throw new Error(misnamedTaskLine(params.op, misnamed[0], ["done", "drop", "block", "step", "tick"].includes(params.op) && !params.phase));
		}
		if (stepOp) {
			if (params.takeover === true) throw new Error(stepsTakeoverLine(params.op));
			if (!params.items?.length || params.items.some(item => !item.trim())) throw new Error(stepItemsLine(params.op));
		}
		await enterPlan(job, ctx, { replay: params.op === "view", initRef: params.ref ?? (!state.bound ? state.requestedRef : undefined), first: params.op === "init" || params.op === "append" }, force);
		// With no parent there is no read to clear an earlier call's failure.
		if (!state.plan.parent && !state.pending) delete state.plan.error;
		if (state.plan.local) {
			try { await replayLocal(job, ctx); }
			catch (error) { if (params.op !== "view") throw new Error(replayFailedLine(messageOf(error)), { cause: error }); }
		}
		let cwd = state.plan.workspace;
		// Read once the session is bound and a local plan replayed: both change how the item reads.
		if (params.op === "append" && givenBody(params.body) !== undefined) {
			const item = withoutListedSuffix((params.items?.length ? params.items[0] : params.task)!);
			await readItems(job, [item], cwd);
			if (ticketRefOf(job, item)) throw new Error(BODY_TICKET_ITEM);
		}
		const change: Change = { message: params.message?.trim() || undefined, evidence: params.evidence?.filter((e: string) => e.trim()), reason: params.reason?.trim() || undefined };
		const op = params.op as PlanParams["op"];
		if (op === "view") {
			await load(job, cwd);
			await drain(job);
			// A Kata known to be down is asked again; one still away is named, so that an empty view is not taken for the whole plan.
			if (state.scope === "down") await probe(job, ctx.cwd).catch(debug);
			const view = render(state.plan, wording, delegation, isDelegated);
			return state.scope === "down" && !state.plan.local && !state.plan.error ? `${unreachableViewLine(state.outage)}\n${view}` : view;
		}
		if (op === "init") {
			if (params.takeover === true) throw new Error(initTakeoverLine(wording));
			const desired: { phase: string; content: string }[] = (params.list?.length
				? params.list.flatMap(p => p.items.map((content: string) => ({ phase: p.phase, content })))
				: (params.items ?? []).map((content: string) => ({ phase: params.phase || "Tasks", content })))
				.map((d: { phase: string; content: string }) => ({ ...d, content: withoutListedSuffix(d.content) }));
			if (desired.length === 0) throw new Error(INIT_NEEDS_LIST);
			if (desired.some(d => !d.content.trim() || !d.phase.trim())) throw new Error(BLANK_NAMES);
			const wanted = new Set(desired.map(itemKey));
			// A parent made or adopted for this list is made for the items as they are read.
			params = { ...params, list: undefined, items: desired.map(d => d.content) };
			const resolved = await resolveNamed(job, desired, state.plan.workspace, d => !state.named.some(t => itemKey(t) === itemKey(d)));
			call.tickets = [...resolved.values()];
			// The ticket items held before: one a read below drops (its issue was deleted) is not made as a plain task.
			const wasNamed = new Set(state.named.map(itemKey));
			if (state.plan.parent && state.plan.auto) await load(job, state.plan.workspace);
			refusePlanChildTickets(desired, resolved, state.plan.tasks);
			// The tasks waiting on a PR that the new list leaves out, named once to the lead as left open.
			const stayed = new Set<string>();
			const unwatched = new Set<string>();
			const keepsOpen = (t: Task) => {
				if (!waitsOnPr(t) || wanted.has(itemKey(t))) return;
				stayed.add(refAndRow(t));
				if (t.ticket) unwatched.add(t.ticket);
			};
			// Before anything moves the plan: a new parent's tasks do not hold the ones it leaves.
			state.plan.tasks.forEach(keepsOpen);
			// What a replace leaves out of the lapsed claims only leaves the plan (see `remove`): no close of it is checked.
			const dead = new Set<string>();
			for (const t of state.plan.tasks) if (!wanted.has(itemKey(t)) && await issues.gone(job, t.ticket ?? t.ref, state.plan.workspace)) dead.add(t.ref);
			const from = state.plan.parent, waited = state.plan.tasks.filter(t => !t.ticket && waitsOnPr(t));
			// `workspace` naming another project's folder: a new automatic parent is made there, and the plan's open tasks are closed as replaced where they are.
			const moving = params.workspace !== undefined ? await planFolder(params, ctx) : undefined;
			if (moving?.moves) {
				if (!needsOwnIssue(job, desired.map(d => d.content))) throw new Error(WORKSPACE_TICKETS_ONLY);
				const left = state.plan.tasks.filter(t => !t.ticket && !t.owner && !runMade(t) && OPEN.has(t.status) && !waitsOnPr(t) && !closing(t.ref));
				if (left.length && params.replace !== true) throw new Error(workspaceLeavesOpenLine(moving.project, state.plan.parent!, left));
				refuseDropped(params.replace === true, state.plan.tasks, new Set(state.plan.tasks.filter(t => t.ticket && wanted.has(itemKey(t))).map(itemKey)));
				await checkCloses(job, left, "abandoned", state.plan.workspace);
				await movePlan(job, ctx, params, moving, left);
				// The new parent took the body; the rest of the init runs under it as under any parent.
				params = { ...params, body: undefined };
			}
			const choice = await decidePlanParent(parentSources(ctx, params.ref));
			const target = choice.parent;
			// What the replace removes by closing it: a close already owed is left to land.
			const removable = (tasks: Task[]) => openPlain(tasks).filter(t => !wanted.has(itemKey(t)) && !dead.has(t.ref) && !t.owner && !runMade(t) && !waitsOnPr(t) && !closing(t.ref));
			if (givenBody(params.body) !== undefined && (target || !needsOwnIssue(job, desired.map(d => d.content)))) throw new Error(BODY_NO_AUTO_PARENT);
			const old = state.plan.parent, oldWorkspace = state.plan.workspace, oldAuto = state.plan.auto;
			// The open tasks an init `ref` naming another parent would leave behind, and that parent: they are closed there as replaced, as a move to another folder's project closes them.
			let left: Task[] = [], under = "";
			if (target) {
				const workspace = choice.workspace;
				const keepsParent = choice.provenance === "init" ? target === state.plan.parent || state.aliases.has(target) : namesPlanParent(state.plan.parent, state.aliases, target);
				const parent = keepsParent && state.plan.parent ? state.plan.parent : await kata.pin(job, target, workspace);
				if (choice.overridden && parent !== await kata.pin(job, choice.overridden, workspace)) throw new Error(refConflictLine(params.ref, target));
				const shownParent = await showParent(job, parent, workspace);
				await learnActor(job, workspace, parent, shownParent.children ?? []);
				// Refused before ensureParent moves the plan to it or clears the claim notes.
				if (shownParent.issue.status === "closed" && needsOwnIssue(job, desired.map(d => d.content)) && !(state.plan.auto && parent === state.plan.parent)) throw new Error(closedParentLine(parent, wording, !!configuredRef()));
				const tasks = planTasks(shownParent.children ?? [], parent);
				refuseDropped(params.replace === true, [...tasks, ...state.named], wanted);
				refusePlanChildTickets(desired, resolved, tasks);
				const kept = tasks.filter(t => wanted.has(itemKey(t)));
				// What is left out without a write needs no ownership check: a task waiting on a PR, and one somebody else holds. A finished one is checked as it is removed, which leaves somebody else's, unless a delegate still holds it.
				const affected = new Set(tasks.filter(t => !kept.includes(t) && !dead.has(t.ref) && (OPEN.has(t.status) || delegates.holds(t.ref)) && !runMade(t) && !waitsOnPr(t) && !t.owner));
				const next = nextTask(kept);
				if (next) affected.add(next);
				for (const task of affected) await owned(job, task.ref, workspace, { mayClaim: "check", allowClosed: true, revision: task.revision, known: loadedRow(task) });
				// Their ownership is among the checks above.
				const rows = new Map((shownParent.children ?? []).map(c => [qualifiedRef(c, parent), c]));
				await checkCloses(job, removable(tasks), "abandoned", workspace, false, task => rows.get(task.ref));
				if (choice.provenance === "init" && old && parent !== old) {
					under = parent;
					// An old parent Kata cannot read leaves its tasks as the session restored them.
					// One a person deleted has no tasks to close, and does not hold the plan.
					const gone = await load(job, oldWorkspace).then(() => false, error => { if (!outageOf(error) && !isKataCode(error, "issue_not_found")) throw error; debug(error); return !outageOf(error); });
					left = gone ? [] : state.plan.tasks.filter(t => !t.ticket && !t.owner && !runMade(t) && OPEN.has(t.status) && !waitsOnPr(t) && !closing(t.ref) && t.ref !== parent);
					if (left.length && params.replace !== true) throw new Error(refLeavesOpenLine(parent, old, left));
					refuseDropped(params.replace === true, left, new Set());
					await checkCloses(job, left, "abandoned", oldWorkspace);
				}
			}
			if (!target) {
				refuseDropped(params.replace === true, state.plan.tasks, wanted);
				await checkCloses(job, removable(state.plan.tasks), "abandoned", state.plan.workspace);
			}
			const creates = needsOwnIssue(job, desired.map(d => d.content));
			if (creates && desired.some(d => !resolved.has(itemKey(d)) && !state.plan.tasks.some(t => OPEN.has(t.status) && itemKey(t) === itemKey(d)))) await refuseLapsedParent(job, target ?? state.plan.parent, target ? choice.workspace : state.plan.workspace);
			if (target || creates) {
				const prior = state.plan.parent;
				// Run once the new parent is checked and before the plan takes it, so a close Kata defers retries under the old one. A refused close is told and holds back no other.
				const closeLeft = async () => {
					for (const [i, task] of left.entries()) {
						try { await remove(job, task, { message: replacedByPlanMessage({ project: projectOf(under), parent: under }) }, oldWorkspace); }
						catch (error) {
							if (!(error instanceof ClosePending)) debug(error);
							tellLead(`moved-left:${under}:${i}`, error instanceof ClosePending ? error.message : movedLeftFailedLine(under, task.ref, task.content, messageOf(error)), ctx);
						}
					}
				};
				await ensureParent(job, left.length ? { ...params, beforeBind: closeLeft } : params, ctx);
				if (left.length && oldAuto) await retireLeft(job, old!, oldWorkspace, under).catch(debug);
				// An init that binds a different parent starts the plan afresh: a claim seen before it is not news about this plan.
				if (target && state.plan.parent !== prior) {
					mem.claimNotes.clear();
					// A hinted record is the lead's own claim of a ticket it was told to claim, whatever the plan's parent.
					for (const [key, record] of [...mem.unqualified]) if (!record.hinted) mem.unqualified.delete(key);
				}
				if (creates && !state.plan.local) await reopenForChild(job);
			}
			cwd = state.plan.workspace;
			await load(job, cwd);
			// ensureParent may have found a parent with open tasks (a restored one, or one a pi child created).
			if (!target) refuseDropped(params.replace === true, state.plan.tasks, wanted);
			refusePlanChildTickets(desired, resolved, state.plan.tasks);
			for (const task of state.plan.tasks) if (wanted.has(itemKey(task))) settlement.cancelRemoval(task.ref);
			// A task whose close is delayed or held stays until it lands: removing it would close it for another reason.
			const leftOut = state.plan.tasks.filter(t => !wanted.has(itemKey(t)) && !runMade(t) && !(OPEN.has(t.status) && closing(t.ref)));
			leftOut.forEach(keepsOpen);
			const owedRemovals = await closeEach("Removed", leftOut, call, task => remove(job, task, { message: replacedByPlanMessage() }, cwd, true), PLAN_NOT_MADE);
			if (owedRemovals) call.lines.push(...owedRemovals.message.split("\n").map(line => `Kata: ${line}`));
			// Under another parent the old one's waiting tasks stay behind, also one whose title the new plan repeats.
			if (from && state.plan.parent && !namesPlanParent(state.plan.parent, state.aliases, from)) for (const t of waited) stayed.add(refAndRow(t));
			if (stayed.size) tellLead(`left-waiting:${digest(...stayed)}`, stayedOpenLine([...stayed], [...unwatched]), ctx, { repeat: true });
			// A finished or dropped task is not this list's step: the create below makes a new issue, or restores the dropped one. A local plan has
			// one row per title.
			const have = new Set(state.plan.tasks.filter(t => state.plan.local || t.ticket || OPEN.has(t.status)).map(itemKey));
			const order = [...new Set(desired.map(d => d.phase))];
			// The tasks removed above no longer block, and the plan is not reloaded between these creates.
			const pool = state.plan.tasks.filter(t => wanted.has(itemKey(t))).map(t => ({ ...t, leftOut: undefined }));
			for (const d of desired) if (!have.has(itemKey(d))) {
				const ticket = resolved.get(itemKey(d));
				if (ticket) {
					addNamed(d.phase, d.content, ticket);
					if (!state.plan.local) await plan.reopenTicketStatus(job, ticket, state.plan.workspace).catch(debug);
				} else if (wasNamed.has(itemKey(d))) continue;
				else if (state.plan.local) state.plan.tasks.push(localTask(d.phase, d.content));
				else await create(job, { phase: d.phase, content: d.content, cwd: state.plan.workspace, pool, order, tickets: call.tickets });
				have.add(itemKey(d));
			}
			await load(job, cwd);
			await markLeftOut(job, cwd, t => wanted.has(itemKey(t)));
			const unsaved = await keepShape(job, cwd, order);
			if (unsaved) call.lines.push(`Kata: ${unsaved}`);
			else await relink(job, cwd);
			const unstarted = await advance(job, cwd);
			return [render(state.plan, wording, delegation, isDelegated), unstarted].filter(Boolean).join("\n");
		}
		if (op === "block" || op === "drop" || op === "rm") mem.stopOps++;
		const closedBefore = mem.closes;
		// A done with nothing open to close changes nothing, so it starts nothing.
		let finishing = false;
		let children = await load(job, cwd);
		if (!state.plan.parent && !state.plan.local && !state.named.length && !(op === "append" && mem.endedParent)) {
			// `/todo block` still carries its reason in `task` here.
			const name = op === "block" && call.reasonInTask && params.task && goneList().length ? (await splitReason(job, params.task, goneList())).task : params.task;
			const gone = op !== "append" && name ? await goneNamed(job, name) : undefined;
			throw gone ? await goneItem(job, gone) : new Error(noPlanYetLine(wording));
		}
		// Refused before anything changes: one proof does not cover a phase's tasks whose PRs are still open. Somebody else's wait is passed over below.
		if (op === "done" && !params.task && params.phase) {
			const waiting = state.plan.tasks.filter(t => t.phase === params.phase && OPEN.has(t.status) && waitsOnPr(t) && !t.owner && !delegatedTask(t) && (params.takeover || !t.holder));
			if (waiting.length) throw new Error(bulkWaitingLine(waiting));
		}
		// A whole phase passes over what waits on a PR, and names it: naming the task acts on it.
		const passedOver = (t: Task) => !params.task && !!params.phase && ["done", "drop", "rm"].includes(op) && OPEN.has(t.status) && waitsOnPr(t) && !t.owner;
		const passOverWaiting = (tasks: Task[]): Task[] => {
			const waiting = tasks.filter(passedOver);
			if (waiting.length) tellLead(`left-waiting:${digest(...waiting.map(refAndRow))}`, stayedOpenLine(waiting.map(refAndRow)), ctx, { repeat: true });
			return tasks.filter(t => !passedOver(t));
		};
		let taken: Set<string> | undefined;
		// A start of a reserved item writes nothing, its session mark included. Read once per item: a spawn can end while a takeover waits.
		const startsReserved = new Map<string, boolean>();
		const isStartReserved = (t: Task) => startsReserved.get(t.ref) ?? startsReserved.set(t.ref, delegates.reserves(t.ticket ?? t.ref)).get(t.ref)!;
		if (params.takeover === true) {
			if (!params.task && !(params.phase && ["done", "drop", "rm"].includes(op))) throw new Error(TAKEOVER_NEEDS_TASK);
			// Everything else the call says is checked before the takeover writes anything.
			if (op === "block") parkedPrs(change.evidence);
			const named = await resolve(job, params.task, params.phase, { wholePhase: true, openCopy: op === "done" || op === "drop" || op === "block" });
			// Only the user's own command takes a lapsed claim again: a model's `takeover` meets the refusal.
			// What refuses the start itself refuses it before the claim.
			if (call.user && !state.plan.local) for (const task of named) {
				const ref = task.ticket ?? task.ref;
				if (takenLine(task, ref) || isStartReserved(task)) continue;
				const claim = await issues.reclaim(job, ref, cwd, false);
				if (claim?.owner) throw new Error(claimTakenLine(ref, claim.owner));
				if (claim?.claimed) call.lines.push(`Kata: ${claimedAgainLine(ref)}`);
			}
			if (op === "done" || op === "drop" || op === "rm") {
				const acted = (op === "rm" ? named : named.filter(t => OPEN.has(t.status))).filter(t => !passedOver(t)).map(t => ({ ...t, holder: undefined }));
				await refuseSomebodyElses(job, acted, op === "done", cwd);
				refuseBeforeChanging(job, acted, op === "done" ? "completed" : "abandoned", change, op === "rm");
				// The takeover's own checks cover ownership.
				if (acted.length > 1) await checkCloses(job, openPlain(acted), op === "done" ? "completed" : "abandoned", cwd, false);
			} else if (op === "block" || op === "unblock") {
				const acted = named.filter(t => OPEN.has(t.status) && (op === "block" || t.status === "blocked" || delegates.reserves(t.ticket ?? t.ref))).map(t => ({ ...t, holder: undefined }));
				await refuseSomebodyElses(job, acted, true, cwd);
				refuseBeforeChanging(job, acted, "pending", {});
			}
			// A done or drop writes nothing to a closed item, its session mark included.
			taken = await takeOver(job, named.filter(t => !passedOver(t) && (OPEN.has(t.status) || (op !== "done" && op !== "drop")) && !(op === "start" && isStartReserved(t))), cwd);
			children = await load(job, cwd);
		}
		let orderUnsaved: string | undefined;
		switch (op) {
			case "append": {
				const items: string[] = (params.items?.length ? params.items : params.task ? [params.task] : []).map(withoutListedSuffix);
				if (items.length === 0) throw new Error(APPEND_NEEDS_ITEMS);
				if (items.some(content => !content.trim()) || (params.phase !== undefined && !params.phase.trim())) throw new Error(BLANK_NAMES);
				const phase = params.phase || defaultPhase();
				const resolved = await resolveNamed(job, items.map(content => ({ phase, content })), cwd, d => !state.named.some(t => itemKey(t) === itemKey(d) && OPEN.has(t.status)));
				call.tickets = [...resolved.values()];
				const added = items.map(content => ({ phase, content }));
				refusePlanChildTickets(added, resolved, state.plan.tasks);
				const creates = needsOwnIssue(job, items);
				if (creates && added.some(d => !resolved.has(itemKey(d)) && !state.plan.tasks.some(t => OPEN.has(t.status) && itemKey(t) === itemKey(d)))) await refuseLapsedParent(job, state.plan.parent, cwd);
				if (creates && !state.plan.parent && !state.plan.local) {
					await ensureParent(job, { list: [{ phase }], items, message: params.message }, ctx);
					cwd = state.plan.workspace;
					children = await load(job, cwd);
					refusePlanChildTickets(added, resolved, state.plan.tasks);
				}
				if (!state.plan.local) {
					for (const child of children) {
						const ref = qualifiedRef(child, state.plan.parent!);
						if (child.metadata?.[META.phase] === phase && items.includes(child.title) &&
							(child.status === "closed" ? !finished(child) : child.metadata?.[META.removed] === true)) {
							await owned(job, ref, cwd, { mayClaim: "check", allowClosed: true, revision: child.revision });
						}
					}
				}
				if (creates) await reopenForChild(job);
				const pool = [...state.plan.tasks];
				// A mirrored host's list was submitted whole, in its own order; any other append puts a new phase last.
				const known = lastOrder(), listed = mem.listPhases;
				const order = submittedPhases(known, listed?.includes(phase) ? listed : [...known, phase]);
				// The rows this append created, to add to the plan without a read; any other outcome reads the parent again.
				const made: KataIssue[] = [];
				let reread = false;
				for (const content of items) {
					const key = itemKey({ phase, content }), ticket = resolved.get(key);
					if (!ticket && ticketRefOf(job, content)) continue;
					if (ticket) {
						reread = true;
						state.named = state.named.filter(t => itemKey(t) !== key || OPEN.has(t.status));
						if (!state.named.some(t => itemKey(t) === key)) {
							addNamed(phase, content, ticket);
							if (!state.plan.local) await plan.reopenTicketStatus(job, ticket, cwd).catch(debug);
						}
					} else if (state.plan.local) {
						reread = true;
						const existing = state.plan.tasks.filter(t => itemKey(t) === key);
						if (existing.length > 1) throw new Error(ambiguousLocalLine(content));
						if (!existing.length) state.plan.tasks.push(localTask(phase, content));
					} else {
						// An open task of this phase and title is the item, also once Kata has forgotten the key that made it.
						if (!state.plan.tasks.some(t => !t.ticket && OPEN.has(t.status) && itemKey(t) === key)) {
							const row = await create(job, { phase, content, cwd, pool, order, given: givenBody(params.body), tickets: call.tickets });
							if (row) made.push(row); else reread = true;
						}
						for (const task of state.plan.tasks.filter(t => itemKey(t) === key)) settlement.cancelRemoval(task.ref);
					}
				}
				if (reread || !made.length) await load(job, cwd);
				else { loaded = [...loaded, ...made]; state.plan.tasks = byPhase(withNamed(planTasks(loaded, state.plan.parent!)), loadedPhases); noteAppeared(); }
				// A task left out that this append names is the plan's again.
				await markLeftOut(job, cwd, () => true, state.plan.tasks.filter(t => items.some(content => itemKey(t) === itemKey({ phase, content }))));
				orderUnsaved = await keepShape(job, cwd, order);
				if (orderUnsaved) call.lines.push(`Kata: ${orderUnsaved}`);
				break;
			}
			case "start": {
				const [task] = await resolve(job, params.task, params.phase);
				if (task.status === "blocked") {
					// A takeover moves a blocked task to this session as it is: unblocking it is a call of its own.
					if (taken?.has(task.ref)) break;
					throw new Error(blockedFirstLine(task.content));
				}
				const target = task.ticket ?? task.ref;
				if (isStartReserved(task) && !delegatedTask(task)) {
					if (!state.plan.local) await owned(job, target, cwd, { mayClaim: "check", who: task.ticket ? TICKET : params.takeover === true ? { takeover: true } : undefined });
					call.lines.push(reservedStartLine(task.content));
					break;
				}
				// A start that sends other tasks back writes to them before its own first guarded write: it reads the task itself, so a stale row stops it first.
				const movesOthers = autoStart && state.plan.tasks.some(other => other !== task && other.status === "in_progress" && leads(other) && !closing(other.ref));
				const decision = state.plan.local || task.ticket ? undefined : await owned(job, task.ref, cwd, { mayClaim: true, allowClosed: !OPEN.has(task.status), revision: task.revision, ...(movesOthers ? {} : { known: loadedRow(task) }) })
					// The agent may have meant a step of its own that shares the title.
					.catch(error => { throw task.owner && error instanceof OwnershipRefused ? new OwnershipRefused(error.why, [error.advice, OWN_TITLE_ADVICE].filter(Boolean).join(" ")) : error; });
				// owned(job) may have returned a closed item a past delegate still marked; it no longer is delegated.
				if (decision) { task.revision = decision.revision; task.delegated = false; }
				// Everything that would refuse the start itself, before anything goes back to pending.
				const refused = takenLine(task, target);
				if (refused) throw new Error(refused);
				if (task.ticket) {
					const shown: KataIssue = (await kata.show(job, task.ticket, cwd)).issue;
					if (shown.status !== "open") throw new Error(ticketClosedLine(task.ticket, task.content, successorOf(shown)));
					await owned(job, task.ticket, cwd, { mayClaim: "check", who: TICKET, known: shown });
				}
				if (!OPEN.has(task.status) && !task.ticket) await reopenParent(job);
				// A host whose list says what is in progress (autoStart: false) may have several tasks started.
				const sentBack: string[] = [];
				if (autoStart) for (const other of state.plan.tasks) if (other !== task && other.status === "in_progress" && leads(other) && !closing(other.ref)) {
					if (!state.plan.local && await issues.gone(job, other.ticket ?? other.ref, cwd)) { other.status = "pending"; continue; }
					await transition(job, other, "pending", {}, cwd);
					sentBack.push(`"${other.content}"`);
				}
				try { await transition(job, task, "in_progress", change, cwd, decision); }
				finally {
					// The lead sees what its start undid, also when the start itself failed; a delegate spawned on an item starts it, so parallel delegates need no start.
					if (sentBack.length) tellLead(`pending:${task.ref}`, sentBackLine(sentBack.join(", ")), ctx, { keep: true, repeat: true });
				}
				settlement.cancelTaskClose(task.ref);
				break;
			}
			case "done":
			case "drop": {
				const named = await refuseOwnIssue(job, params.task);
				const found = await resolve(job, named ?? params.task, params.phase, { wholePhase: true, active: true, openCopy: true });
				// Said for a named item only: a whole phase passes its closed items over.
				if (params.task) for (const task of found) if (!OPEN.has(task.status)) await sayNotOpen(job, task, cwd, call);
				const tasks = passOverWaiting(found.filter(t => OPEN.has(t.status)));
				await refuseSomebodyElses(job, tasks, op === "done", cwd);
				refuseBeforeChanging(job, tasks, op === "done" ? "completed" : "abandoned", change);
				if (tasks.length > 1) await checkCloses(job, openPlain(tasks), op === "done" ? "completed" : "abandoned", cwd);
				finishing = op === "done" && tasks.length > 0;
				// A done that cites a test is checked like a shell close: once it stands, or once it waits for Kata to allow it.
				const cite = (task: Task, settled: boolean) => { if (op === "done" && !state.plan.local) adviseCall(ctx, { cited: citedEvidence(task.ticket ?? task.ref, change.evidence) }, settled); };
				let pending: Error | undefined;
				try {
					pending = await closeEach(op === "done" ? "Done" : "Dropped", tasks, call, async task => {
						try { await transition(job, task, op === "done" ? "completed" : "abandoned", change, cwd, undefined, true, call); }
						catch (error) { if (error instanceof ClosePending) cite(task, false); throw error; }
						// A ticket item's done that leaves its ticket open closes nothing.
						if (task.ticket && !task.shut) return;
						cite(task, true);
						const left = op === "done" ? closedWithStepsLine(task) : undefined;
						if (left) call.lines.push(left);
					});
				// Also part way: a later phase may now wait on another one.
				} finally { await relink(job, cwd).catch(debug); }
				if (pending) throw pending;
				break;
			}
			case "rm": {
				const tasks = passOverWaiting(await resolve(job, params.task, params.phase, { wholePhase: true }));
				await refuseSomebodyElses(job, tasks, false, cwd);
				refuseBeforeChanging(job, tasks, "abandoned", change, true);
				if (tasks.length > 1) await checkCloses(job, openPlain(tasks), "abandoned", cwd);
				// A refusal part way leaves earlier tasks removed, so the links are rebuilt whatever the outcome.
				const phased = knownPhases().length > 1;
				let pending: Error | undefined;
				try { pending = await closeEach("Removed", tasks, call, task => remove(job, task, change, cwd, false, call)); }
				finally { if (phased) await load(job, cwd).then(() => relink(job, cwd)).catch(debug); }
				if (pending) throw pending;
				break;
			}
			case "block": {
				// Refused before anything changes: a `pr:` that is not one https URL.
				change.prs = parkedPrs(change.evidence);
				change.reason ??= change.message;
				if (call.reasonInTask && params.task) {
					const split = await splitReason(job, params.task);
					params = { ...params, task: split.task };
					change.reason = split.reason;
				}
				const named = await refuseOwnIssue(job, params.task);
				const tasks = await resolve(job, named ?? params.task, params.phase, { active: true, openCopy: true });
				// Checked on every item first, so a refused one leaves the others as they were.
				const open = tasks.filter(t => OPEN.has(t.status));
				await refuseSomebodyElses(job, open, true, cwd);
				refuseBeforeChanging(job, open, "pending", {});
				for (const task of tasks) await transition(job, task, "blocked", change, cwd);
				break;
			}
			case "step":
			case "tick": {
				if (state.plan.local) throw new Error(stepsLocalLine(op));
				const version = kata.release()?.version;
				// With no version read, Kata has answered nothing yet: the reads below say why.
				if (version && !meetsMinimum(version, CHECKLIST_FROM)) throw new Error(stepsVersionLine(op, CHECKLIST_FROM, version));
				const named = await refuseOwnIssue(job, params.task, ` ${STEPS_IN_SHELL}`);
				const task = (await resolve(job, named ?? params.task, params.phase, { active: true, openCopy: true }))[0]!;
				if (!OPEN.has(task.status)) {
					await sayNotOpen(job, task, cwd, call);
					break;
				}
				await refuseSomebodyElses(job, [task], true, cwd);
				if (task.holder && !task.ticket) throw new OwnershipRefused(...ownership.held(task.ref, task.holder, stepsRetryTakeover(op)));
				// The holder and delegate checks every change of an item starts with.
				refuseBeforeChanging(job, [task], "pending", {});
				const ref = task.ticket ?? task.ref, name = listedName(task);
				const target = { kata, job, ref, cwd, read: () => owned(kata.fresh(job), ref, cwd, { mayClaim: "check", who: task.ticket ? TICKET : undefined }) };
				const written: StepsAdded & StepsTicked = { added: [], there: [], ticked: [], already: [], gone: [], failed: [], untried: [] };
				// Said also when a later write fails, for what was written before it.
				try {
					if (op === "step") await addSteps(target, params.items!, written);
					else await tickSteps(target, params.items!, written, why => new Error(tickRefusedLine(name, why)));
				} catch (error) {
					if (error instanceof OwnershipRefused && (written.added.length || written.ticked.length)) throw new Error(stepsStoppedLine(error.why, error.advice), { cause: error });
					throw error;
				} finally { call.lines.push(...stepsLines(name, written)); }
				await load(job, cwd);
				break;
			}
			case "park":
				for (const task of await resolve(job, params.task, params.phase, { openCopy: true })) await nativeMirror.parkOnPr(job, task, cwd);
				break;
			case "unblock": {
				const tasks = await resolve(job, params.task, params.phase);
				const changed = tasks.filter(t => OPEN.has(t.status) && (t.status === "blocked" || delegates.reserves(t.ticket ?? t.ref)));
				await refuseSomebodyElses(job, changed, true, cwd);
				refuseBeforeChanging(job, changed, "pending", {});
				for (const task of tasks) {
					if (task.status === "blocked") await transition(job, task, "pending", change, cwd);
					else if (!OPEN.has(task.status)) await sayNotOpen(job, task, cwd, call);
					else call.lines.push(notBlockedLine(task.content));
				}
				break;
			}
			default: {
				const unknown: never = op;
				throw new Error(`Unknown op ${unknown}.`);
			}
		}
		// Links follow the saved order, which an unsaved one would turn round.
		if (!orderUnsaved) await relink(job, cwd).catch(debug);
		// Only init (above) and done start the next pending task: every other op, a block, drop or rm included, means "not this one", not "go on to the next".
		const unstarted = finishing ? await advance(job, cwd) : undefined;
		// The audit follows any close this op or its sweep's drain landed, a deferred one included.
		await sweep(job, () => options.closeParent !== "shutdown" && mem.closes !== closedBefore);
		return [render(state.plan, wording, delegation, isDelegated), unstarted].filter(Boolean).join("\n");
	}

	function view(): PlanView {
		return {
			parent: state.plan.parent, workspace: state.plan.workspace, label: state.plan.label, ...(state.plan.local ? { local: true as const } : {}),
			...(state.plan.error ? { error: render(state.plan, wording, delegation, isDelegated) } : {}),
			phases: phasesOf(state.plan.error ? [] : state.plan.tasks, state.native.order).map(p => ({
				name: p.name,
				tasks: p.tasks.map(t => { const delegate = liveHolderOf(t), held = t.ticket ? delegate : undefined; return { content: t.content, status: t.status, ref: t.ticket ?? t.ref, ...(t.ticket ? { ticket: true as const } : {}), ...(t.blocker ? { blocker: t.blocker } : {}), ...(t.pr ? { pr: t.pr } : {}), ...(t.prs ? { prs: t.prs } : {}), ...(t.reopened ? { reopened: t.reopened } : {}), ...(held ? { held } : {}), ...(OPEN.has(t.status) && delegatedTask(t) ? { delegated: true as const } : OPEN.has(t.status) && !t.holder && !t.owner && delegates.reserves(t.ticket ?? t.ref) ? { reserved: true as const } : {}), ...(delegate ? { delegate } : {}), ...(t.owner ? { owner: t.owner } : {}), ...(waitsOnPr(t) ? { waits: true as const } : {}), ...(t.handedBack && t.status === "pending" ? { handedBack: true as const } : {}), ...(t.prUrl && !t.ticket ? { prUrl: t.prUrl } : {}) }; }),
			})),
		};
	}

	// The Kata lines on a plan parent the plugin did not make (an init `ref`, KATA_REF, a claim, `/todo ref`), for the lead's result. The plugin
	// claims no such parent, so one nobody owns is said once per parent; and it never closes one, so that is said once per stretch
	// in which the plan has no open task (`open`: whether the plan has one; a task gained resets the stretch in `persist`). `namedParentDue` decides from the
	// session alone which lines a result owes, so that a caller waits for the read only when there is one.
	function namedParentDue(ctx: HostContext, open: boolean, on = mem) {
		// A delegate is told only that the issue it planned under, its own assignment, stays open: it owns that one, and the lead's parent is not its to judge.
		const delegate = !main(ctx);
		if (delegate && (!state.assignedRef || state.plan.parent !== state.assignedRef)) return undefined;
		// A delegate that leaves its issue to the lead is told nothing of closing it.
		if (delegate && delegates.assignment(ctx)?.leaveOpen) return undefined;
		if (open) on.namedParentTold = false;
		const parent = state.plan.parent;
		if (!parent || state.plan.auto || state.plan.local || state.plan.error) return undefined;
		const ownerDue = !delegate && on.ownerChecked !== parent, closeDue = !open && !on.namedParentTold && hasPlanned();
		return ownerDue || closeDue ? { parent, ownerDue, closeDue } : undefined;
	}
	const planOpen = () => state.plan.tasks.some(t => OPEN.has(t.status));
	// A kept claim is told once per reason: claimed again when something else keeps the plan, it says so.
	const keptKey = (ref: string, kept: Kept | undefined) => `kept-claim:${ref}:${kept?.next ?? ""}`;
	// What keeps a plan that has had work from moving to a newly claimed issue; nothing once it is finished.
	function planKeeps(): Kept | undefined {
		if (delegates.running()) return { why: "a subagent is still running", next: "Wait for it to finish" };
		if (delegates.itemsOwed()) return { why: "an ended subagent's item is still to be made", next: "Wait for the plugin to make it" };
		const named = (tasks: Task[]) => tasks.map(t => t.ticket ?? t.ref).join(", ");
		// What somebody else owns or another live session holds is not this session's to finish: it stays under the old parent.
		const own = state.plan.tasks.filter(t => !t.owner && !t.holder);
		const waiting = own.filter(waitsOnPr), open = own.filter(t => OPEN.has(t.status) && !waitsOnPr(t));
		if (open.length) return { why: `${named(open)} ${open.length === 1 ? "is" : "are"} still open`, next: "Finish or drop what is open" };
		if (waiting.length) return { why: `${named(waiting)} ${waiting.length === 1 ? "waits" : "wait"} on a PR`, next: "Once merged, close with the PR as evidence" };
		if (settlement.owesClose()) return { why: "the plugin still owes a close", next: "Wait for the plugin to make it" };
	}
	// The due lines, marked as said once the read answers, in `on`, the memory of the session the call started in; `open` is read from the plan when the job runs. A read that
	// fails other than by `issue_not_found`, or outlasts `LIMITS.parentReadMs`, leaves them unsaid, for the next result.
	async function namedParentNotices(job: Job, ctx: HostContext, on = mem): Promise<TodoNotice[]> {
		const due = namedParentDue(ctx, planOpen(), on);
		if (!due) return [];
		const { parent, ownerDue, closeDue } = due, bound = currentId;
		let issue: KataIssue | undefined;
		try { ({ issue } = await kata.show(job, parent, state.plan.workspace, { timeout: LIMITS.parentReadMs })); }
		catch (error) {
			debug(error);
			if (!isKataCode(error, "issue_not_found")) return [];
		}
		// The session was left while the read answered: its lines are no one's now.
		if (bound !== currentId) return [];
		// A parent that is not open, or that is gone, has nothing to say, and no later result needs to read it again.
		const notices: TodoNotice[] = [];
		if (issue?.status === "open") {
			if (ownerDue && !issue.owner) notices.push({ kind: "parent-unowned", ref: parent, claim: wording.feedsClaims });
			if (closeDue) notices.push({ kind: "parent-open", ref: parent });
		}
		if (ownerDue) on.ownerChecked = parent;
		if (closeDue) on.namedParentTold = true;
		return notices;
	}

	// One todo call, from the tool or from /todo: one job that binds the session, applies the op and, when it failed, reloads
	// the plan so the result shows it as Kata has it. `text` is the notice and the plan. `failed`: "pending" when the only
	// failure is a close Kata deferred, "identity" when the call came from another agent than the one the plan is bound for.
	type TodoOutcome = Omit<TodoResult, "view">;
	const withNotice = (notice: string, planText: string, told: string[] = []) => {
		const body = notice ? `${notice}\n\n${planText}` : planText;
		return { text: [body, ...told].join("\n"), body, told, notice };
	};
	// The lead's session only: a delegate's call, or a call of a session the core has left behind, takes nothing.
	// A line taken is told: the snapshot is saved again, so a reload does not bring it back.
	const leadLines = (ctx: HostContext, sent?: ReadonlyMap<string, Status>): string[] => {
		if (!isCurrentLead(ctx)) return [];
		// One line for the items made since the last result; an item told before (a retried call replays it) is not told again.
		const cited = [...mem.cited.values()].filter(i => !mem.lead.has(`cited:${i.ref}`));
		mem.cited.clear();
		if (cited.length && !state.plan.local) {
			tellLead(`cited-items:${cited.map(i => i.ref).join(",")}`, citedLine(cited));
			for (const i of cited) mem.lead.told(`cited:${i.ref}`);
		}
		tellReopened(sent);
		tellSubissues();
		return mem.lead.take();
	};
	// The open sub-issues the plan did not make are no plan items: they are named at the first result after their parent's read, once per parent.
	// Named here, not at the read, so a ticket item the same call adds is left out.
	function tellSubissues(): void {
		const parent = state.plan.parent;
		if (!parent || parent !== loadedParent || state.plan.local) return;
		const key = `subissues:${parent}`;
		if (mem.lead.known(key)) return;
		const planned = [...state.named.flatMap(t => t.ticket ? [t.ticket] : []), ...(state.assignedRef ? [state.assignedRef] : [])];
		const open = loaded.filter(c => c.status === "open" && c.metadata?.[META.phase] === undefined)
			.map(c => ({ ref: qualifiedRef(c, parent), title: c.title }))
			.filter(c => !planned.some(ref => sameRef(ref, c.ref)));
		if (open.length) tellLead(key, openSubissuesLine(parent, open));
		else mem.lead.once(key);
	}
	// The snapshot holds what a notice taken has marked told: it is saved soon after one is taken, so a reload does not tell it again.
	const saveSoon = () => { void serial(async job => { persist(job); }).catch(debug); };
	// What the lead is owed beyond its plan, taken once: Kata's verdicts on its delegates' comments are read first (within `budget`), then each delegate's
	// finding, failure, untracked and run notices, and the one-time lines queued for the lead.
	async function owedNotices(ctx: HostContext, budget?: number, acks?: Array<() => void>, sent?: ReadonlyMap<string, Status>): Promise<{ delegate: TodoNotice[]; lead: string[] }> {
		if (main(ctx)) await bounded(Promise.all([verdicts.poll(), delegates.dropClosedLeft().catch(debug)]), budget);
		// The delegates' findings, failures and untracked runs, and the lines of a Workflow run, each told once.
		const delegate: TodoNotice[] = isCurrentLead(ctx) ? [...delegates.owed(state.plan.tasks, acks), ...(options.workflow?.owed(ctx) ?? []).map((line): TodoNotice => ({ kind: "lead", line }))] : [];
		const lead = leadLines(ctx, sent);
		// The claim result's line, when its hook ended before taking it.
		if (main(ctx) && isCurrentLead(ctx) && mem.moved) { lead.push(mem.moved); mem.moved = undefined; saveSoon(); }
		// A deferred delegate line is marked, and saved, by its ack.
		if ((acks ? 0 : delegate.length) || lead.length) saveSoon();
		return { delegate, lead };
	}
	const unassigned = (ctx: HostContext) => !main(ctx) && !delegates.assignment(ctx);
	const entryRefusal = (ctx: HostContext): "identity" | "unassigned" | undefined =>
		state.boundAgent && state.boundAgent !== agentKey(ctx) ? "identity" : unassigned(ctx) ? "unassigned" : undefined;
	// `quiet`: a /todo of the user, or a call whose result no one reads: it neither says the lead's owed lines nor uses them up.
	function todoCall(params: PlanParams, ctx: HostContext, within: Job, { quiet = false, force = false, user = false, reasonInTask = false }: { quiet?: boolean; force?: boolean; user?: boolean; reasonInTask?: boolean } = {}): Promise<TodoOutcome> {
		return serial(async (job): Promise<TodoOutcome> => {
			const call = newCall();
			call.reasonInTask = reasonInTask;
			call.user = user;
			const refusal = entryRefusal(ctx);
			if (refusal === "identity") {
				const text = IDENTITY_CHANGED;
				return { text, body: text, told: [], notice: text, failed: "identity" };
			}
			const changes = kata.changes();
			try {
				if (refusal === "unassigned") throw new Error(delegates.unassigned(ctx));
				const planText = await apply(job, params, ctx, call, force);
				// A view carries the owed one-time lines like any result (a lead that only views its plan still hears of a delegate); a quiet call (the user's /todo) is not shown, and neither says nor uses them up.
				// The parent's own lines (`namedParentNotices`) stay with the results that change the plan.
				const notices = params.op === "view" || quiet ? [] : await namedParentNotices(job, ctx);
				if (params.op === "view" && !quiet && !state.plan.parent && !state.plan.local) await tellOldProject(job, ctx, ctx.cwd);
				// Taken last, with nothing after it that can fail: a call that fails leaves the queue for the next result.
				const { delegate, lead } = quiet ? { delegate: [], lead: [] } : await owedNotices(ctx);
				// A delegate's note on its own close rides the result of the call that made it, as it rides a shell close's.
				const own = quiet ? undefined : takeAdvice(ctx);
				const owed = [...delegate, ...quiet ? [] : claimNotices(ctx)].map(noticeLine), queued = own ? [...lead, own] : lead;
				const option = !quiet && (params.op === "drop" || params.op === "rm") && call.wontfixClosed > 0 ? [WONTFIX_OPTION] : [];
				return withNotice(deletionNotice(params.op === "init"), planText, [...option, ...call.lines, ...owed, ...notices.map(noticeLine), ...queued]);
			} catch (err) {
				// Read before the reload below, which may tidy.
				const unchanged = kata.changes() === changes;
				// A failed initial binding has no authoritative plan to render yet; a deleted parent's notice is one.
				// Having no plan yet, or naming an item whose ticket was deleted, is no failed read.
				if (!(err instanceof ItemGone) && messageOf(err) !== noPlanYetLine(wording) && (!state.bound || !state.plan.parent && !state.plan.local && !state.named.length && !state.deletedParent)) state.plan.error = messageOf(err);
				// Kata may have applied part of a batch. A failed reload marks the
				// cached tasks unavailable instead of presenting them as current.
				if (state.plan.parent || state.named.length) await load(job, state.plan.workspace).catch(debug);
				const planText = render(state.plan, wording, delegation, isDelegated);
				// A drop or rm that closed or deferred a task as wontfix before it failed says what else a close can cite.
				const option = quiet || (params.op !== "drop" && params.op !== "rm") ? "" : call.wontfixClosed > 0 ? WONTFIX_OPTION : call.wontfixDeferred > 0 ? WONTFIX_DEFERRED_OPTION : "";
				// A refused close is told to whoever asked: the model cites confirmed evidence in todo, the user's /todo done is a kata close of their own.
				// The user line suggests a `kata close` that cites no attachment, so the note that a retry reuses linked ones is the model's alone.
				const said = err instanceof ConfirmationRequired ? (user ? confirmationRequiredUserLine(err.ref) : (err.note ? confirmationRequiredLine(err.ref).replace(/\.+$/, "") : confirmationRequiredLine(err.ref)) + err.note) : messageOf(err);
				const notice = [deletionNotice(), said, isHubOutage(err) ? HUB_UNREACHABLE : "", option].filter(Boolean).join("\n\n");
				return { ...withNotice(notice, planText, call.lines), ...(err instanceof ClosePending ? { pending: true as const } : { failed: "error" as const }), ...(outageOf(err) ? { outage: true as const } : {}), ...(unchanged ? { unchanged: true as const } : {}), ...(err instanceof UnresolvedItem ? { unresolved: err.items } : {}) };
			} finally {
				persist(job);
				refresh(ctx);
			}
		}, { ...within, ctx });
	}

	// A task a delegate holds is closed by its delegate, which may run in another process (a pi child): this session's memory of the plan is behind once it
	// has. So a prompt's plan section is built after a read of Kata when the plan has an open delegated task (`delegated`); a stop reminder reads on every
	// call (`always`), as Kata may have closed any open task from the shell; `/kata refresh` (`refresh`) reads too. The returned promise ends with the read (true: the plan is as Kata has it; false:
	// the read failed, and a plan error it set is undone); the drain that follows is not waited for. undefined: nothing to read.
	function reloadPlan(ctx: HostContext, when: "delegated" | "always" | "refresh"): Promise<boolean> | undefined {
		if (!main(ctx) || currentId !== sid(ctx) || state.plan.local || (when === "delegated" && !state.plan.tasks.some(t => OPEN.has(t.status) && delegatedTask(t)))) return undefined;
		return new Promise<boolean>(resolve => {
			void serial(async job => {
				// A prompt and `/kata refresh` fail only for a read Kata did not answer: a ticket it refuses to show would hide the plan from every one.
				const failures = () => when === "always" ? failedReads : unanswered;
				const before = state.plan.error, failed = failures();
				let ok = true;
				try { await load(job, state.plan.workspace); }
				catch (error) { debug(error); ok = false; if (before === undefined) delete state.plan.error; }
				// A ticket read that failed leaves its item as it was.
				finally { resolve(ok && failures() === failed); }
				await drain(job);
			}).catch(debug);
		});
	}

	// The plan section of a prompt (a host with its own todo tracker has `sections.plan` instead): "" when there is no plan. A
	// `todo` call's result carries the same plan, so a host that records this text as sent after such a call does not send the plan again.
	const todoSection = () => todoSectionText(state.plan, options.toolGone?.() ? TOOL_GONE_WORDING : wording, delegation, isDelegated);

	// The plan section of a prompt for a host with its own todo tracker: "" when there is no plan, undefined while this session's plan is not known yet
	// (a rebind still running, a Kata that is down).
	function nativePlanSection(ctx: HostContext): string | undefined {
		const known = !main(ctx) || (currentId === sid(ctx) && (state.plan.local || state.planRead));
		if (!known) return undefined;
		return nativePlanText(state.plan, wording, delegation, isDelegated, state.native.order);
	}

	// One `todo` call of the tool: the input is checked against the tool's schema first, whatever the host did.
	async function execute(params: unknown, ctx: HostContext, within: Job, quiet = false, force = false): Promise<TodoResult> {
		const shape = todoInputProblem(params);
		if (shape) return { text: shape, body: shape, told: [], notice: shape, failed: "error" };
		const outcome = await todoCall(params as PlanParams, ctx, within, { quiet, force });
		return outcome.failed === "identity" ? outcome : { ...outcome, view: view() };
	}

	// A claim of the lead's that is not the plan parent and whose outcome `why` has not been told.
	// An unchecked `next --claim` may come from copied output: only a failed lookup is told of it, or a folder that leaves nowhere to look it up from.
	const untoldClaim = (note: ClaimNote, why: ClaimWhy): boolean => (!note.unchecked || why === "outage" || !note.workspace) && !note.failed && !note.qualifying && why !== "pending" && !hintedRef(note.ref) && !mem.toldClaims.has(toldKey(note.ref, why)) && !namesPlanParent(state.plan.parent, state.aliases, note.ref) && !inPlan(note.ref);
	function claimNotice(note: ClaimNote, why: ClaimWhy): Extract<TodoNotice, { kind: "claim" }> {
		// A bare id names a ticket only with the project of the folder it ran in: the plan's, when that folder is the plan's.
		const itemRef = isRefValue(note.ref, names().earlier) ? note.ref : note.workspace && note.workspace === state.plan.workspace && state.plan.parent ? qualify(note.ref, projectOf(state.plan.parent)) : undefined;
		return { kind: "claim", ref: itemRef ?? note.ref, itemRef, parent: state.plan.parent, why, reason: note.reason };
	}
	// The claim lines a todo result owes. A proven claim the plan keeps its parent against is `keptClaim`'s.
	function claimNotices(ctx: HostContext): TodoNotice[] {
		if (!isCurrentLead(ctx) || state.plan.local) return [];
		return [...mem.claimNotes.values()].flatMap(note => {
			const why = claimWhy(note);
			if (!untoldClaim(note, why) || note.proven && !note.unchecked && (why === "fixed" || why === "kept")) return [];
			mem.toldClaims.add(toldKey(note.ref, why));
			note.told = true;
			return [claimNotice(note, why)];
		});
	}

	function claimWhy(note: ClaimNote): ClaimWhy {
		if (configuredRef()) return "fixed";
		// Nothing checked it, so it is not told as kept.
		if (note.unchecked && !note.workspace) return "folder";
		if (note.hadPlan || note.outcome === "kept") return "kept";
		if (!note.proven) return "unread";
		if (!note.workspace) return "folder";
		return note.outcome ?? (note.outage ? "outage" : note.reason ? "refused" : "pending");
	}

	// The owed one-time lines a main session's `view` of its plan carries (omp's native `todo` view): the finding, untracked and queued lead lines, with no mirror pass or plan wait.
	// Taken like any result's, so they are told once; "" when none is owed or the session is a delegate's.
	// `force`: the model's own view first retries a held Kata step at once, inside a hub outage's backoff.
	const viewNotice = async (ctx: HostContext, { force = false }: { force?: boolean } = {}): Promise<string> => {
		if (!main(ctx)) return "";
		if (force && state.pending) await serial(job => parentReady(job, ctx, true)).catch(debug);
		const { delegate, lead } = await owedNotices(ctx);
		return [...delegate.map(noticeLine), ...lead].join("\n");
	};

	// `/todo ref <id>`: makes the Kata issue the plan's parent at once, loading its open children, but only for the session's first plan (as a claim does; an empty automatic parent is retired). A plan that has had a task or ticket item keeps its parent.
	function pinRef(ctx: HostContext, ref: string | undefined): Promise<string> {
		if (!ref) return Promise.resolve(PIN_REF_NEEDS_REF);
		if (!main(ctx)) return Promise.resolve(PIN_REF_MAIN_ONLY);
		return serial(async job => {
			try {
				await enterPlan(job, ctx, { replay: false });
				const pinned = await kata.pin(job, ref, path.resolve(ctx.cwd));
				touched.claimed.add(pinned);
				const explicit = attendedRef(ctx);
				if (explicit && await kata.pin(job, explicit, path.resolve(ctx.cwd)) !== pinned) return pinRefFixedLine(explicit, ref);
				// The user's own `/todo ref` claims a lapsed ref again, and says so: what follows may leave the plan as it was.
				const claim = await issues.reclaim(job, pinned, path.resolve(ctx.cwd), !state.named.some(t => !!t.ticket && sameRef(t.ticket, pinned)));
				if (claim?.owner) return claimTakenLine(pinned, claim.owner);
				const answer = (line: string) => claim?.claimed ? `${claimedAgainLine(pinned)} ${line}` : line;
				const names = !!state.plan.parent && namesPlanParent(state.plan.parent, state.aliases, pinned);
				// The same rule as a claim: only the session's first plan takes a parent from the user.
				if (hasPlanned() && !names) return answer(pinRefKeptLine(state.plan.parent));
				if (state.plan.parent && names) {
					if (!state.plan.auto) return answer(pinRefAlreadyLine(state.plan.parent));
					// Naming the automatic parent makes it explicit: it no longer closes by itself, and the plan keeps it.
					state.requestedRef = state.plan.parent;
					await adoptParent(job, state.plan.parent, ctx);
					persist(job);
					return answer(pinRefExplicitLine(state.plan.parent));
				}
				state.requestedRef = pinned;
				await adoptParent(job, pinned, ctx);
				persist(job);
				return answer(pinRefDoneLine(pinned));
			} catch (error) {
				debug(error);
				return commandFailedLine("ref", ref, messageOf(error));
			}
		}, { ctx });
	}

	// `/todo workspace <folder>`: makes the plan in the Kata project the folder's `.kata.toml` names, at once, with a new automatic parent there, but only for the session's
	// first plan, as `/todo ref` binds. An empty automatic parent the session already had is closed as superseded by the new one.
	function pinWorkspace(ctx: HostContext, folder: string | undefined): Promise<string> {
		if (!folder) return Promise.resolve(PIN_WORKSPACE_NEEDS_FOLDER);
		if (!main(ctx)) return Promise.resolve(PIN_WORKSPACE_MAIN_ONLY);
		return serial(async job => {
			try {
				await enterPlan(job, ctx, { replay: false });
				const to = await planFolder({ workspace: folder }, ctx);
				if (!to.moves) return pinWorkspaceAlreadyLine(to.project, state.plan.parent);
				if (hasPlanned()) return pinWorkspaceStaysLine(state.plan.parent ? projectOf(state.plan.parent) : "its project", to.project, to.folder);
				const ref = await movePlan(job, ctx, {}, to);
				persist(job);
				return pinWorkspaceDoneLine(ref, to.project);
			} catch (error) {
				debug(error);
				return commandFailedLine("workspace", folder, messageOf(error));
			}
		}, { ctx });
	}

	// `changed`: the command ran a plan-changing subcommand and Kata took it; a view, a refusal and a failure change nothing the model must hear of.
	async function command(ctx: HostContext, args: string): Promise<{ text: string; changed: boolean }> {
		const match = /^(\S+)?(?:\s+([\s\S]*))?$/.exec(args.trim());
		const sub = match?.[1] ?? "";
		const arg = match?.[2]?.trim() || undefined;
		if (sub === "ref") return { text: await pinRef(ctx, arg), changed: false };
		if (sub === "workspace") return { text: await pinWorkspace(ctx, arg), changed: false };
		const user = setting("USER") || "user";
		const supported: Record<"" | Exclude<(typeof TODO_COMMANDS)[number], (typeof PLAN_COMMANDS)[number]>, PlanParams> = {
			"": { op: "view" },
			start: { op: "start", task: arg },
			done: { op: "done", task: arg, message: commandDoneMessage(user, namespace), evidence: [evidenceValue("external", user)] },
			drop: { op: "drop", task: arg, message: commandDropMessage(user) },
			rm: { op: "rm", task: arg, message: commandRmMessage(user) },
			append: { op: "append", items: arg ? [arg] : [] },
			// `[task] [-- reason]`, split once the plan is read (see `splitReason`).
			block: { op: "block", task: arg },
			unblock: { op: "unblock", task: arg },
			// The user takes a task over from a session that crashed, and continues it here.
			takeover: { op: "start", task: arg, takeover: true },
		};
		if (sub !== "" && !(TODO_COMMANDS as readonly string[]).includes(sub)) return { text: commandUnavailableLine(sub, TODO_COMMANDS), changed: false };
		const params = supported[sub as keyof typeof supported];
		const { text, notice, failed, pending } = await todoCall(params, ctx, NO_JOB, { quiet: true, force: true, user: true, reasonInTask: sub === "block" });
		return { text: failed || pending ? notice : text, changed: !failed && !pending && sub !== "" };
	}

	// The lead's shell replies recorded before their command ran are settled by its result, whichever entry a host's shell result comes through (`tools.result`, or `tools.learn` for the hosts that report only that).
	async function learnResult(ctx: HostContext, event: ToolResult): Promise<void> {
		const invocation = leadCore ? shellInvocation(ctx, event) : undefined;
		if (invocation) {
			const { uids, calls } = replyOutcomes(event, invocation.command, invocation.cwd);
			if (uids.length || calls.length) verdicts.settleOwnReplies(invocation.command, { uids, refused: calls.filter(call => call.outcome === "refused").map(call => call.reply) });
		}
		if (issues.keepsExpiry() && !main(ctx) && event.shell && !event.isError && !event.details?.exitCode) {
			// A subagent's claim is its own core's to take in; the lead has to know of it, or a renewal reads as a lapse.
			for (const call of shell.call(event.shell.command, event.shell.cwd || ctx.cwd).calls) if (call.kind === "claim" && call.ttl && call.target && !call.as) delegates.sawClaim(ctx, qualify(call.target, call.project), call.ttlSeconds ?? true);
		}
		await learn(ctx, event);
	}

	// A claim of a ticket the lead was told to claim is the session's work: owned first (a refusal stops here, and nothing is written), then its expiry dropped and
	// attention started, which `recoverClaim` replaces only when the start did not apply, as in `adopt`. Attention is recorded in `attended`, so the session's end ends it
	// under the owner guard. Only the lead's shell reaches this (`shellInvocation`), never a delegate's.
	async function keepOwnClaim(job: Job, target: string, workspace: string, claiming = true, plan = false): Promise<"kept" | "refused" | "failed"> {
		try {
			// A planned ticket's (or the configured parent's) claim brings its expiry back and recovers an expired claim, since no attention start follows.
			if (plan) {
				if (claiming) {
					await dropExpiry(job, target, workspace);
					await recoverClaim(job, target, workspace, await owned(job, target, workspace, { silent: true }));
				}
				return "kept";
			}
			const issue = await owned(job, target, workspace, { silent: true });
			if (claiming) await dropExpiry(job, target, workspace, issue);
			const started = await attention.startParent(job, target, workspace) === "started";
			if (claiming && !started) await recoverClaim(job, target, workspace, await owned(job, target, workspace, { silent: true }));
			return "kept";
		} catch (error) {
			debug(error);
			if (!(error instanceof OwnershipRefused)) return "failed";
			if (error instanceof HoldRefused || error instanceof LapsedRefused) return "refused";
			// A refusal is the claim not being ours to keep when this actor's other session or a delegate holds the issue (the claim is the actor's, and nothing is kept here), or another
			// name does; the write races (the claim or its expiry changed under the check) and a closed or mismatched ticket are retried.
			try {
				const owner = (await kata.show(job, target, workspace)).issue.owner;
				if (!owner || owner === await actor(job, workspace, target)) return "failed";
				attention.forget(target);
				return "refused";
			} catch (again) { debug(again); return "failed"; }
		}
	}

	// A saved claim's next step is decided by `savedClaimNext`; a verdict is applied to the record as it is now (`settleSaved`), by the session that holds it.
	// `told` is what the claim was told already; the claim's own step asks with `false`, as it tells nothing and keeps a repeated claim too. `planned` is the plan's state now, or at the
	// claim for a note's claim, which a plan made after it does not turn into a kept one.
	const savedNext = (pinned: string, hinted: boolean, parent?: string, told = mem.toldClaims.has(toldKey(pinned, configuredRef() ? "fixed" : "kept")) || mem.lead.has(`kept-claim:${pinned}`), planned = hasPlanned(), who: "step" | "hook" = "hook") => savedClaimNext({
		hinted, hintedRef: hintedRef(pinned), inPlan: inPlan(pinned), namesParent: namesPlanParent(parent ?? state.plan.parent, state.aliases, pinned), configured: !!configuredRef(), planned, told, who });
	// What a claim's own step does with `ref`, which `meta set ... work.attention ok` and the retry of a lost start ask too.
	const stepNext = (ref: string, planned?: boolean) => savedNext(ref, hintedRef(ref), undefined, false, planned, "step");
	const settle = (memory: Memory, key: string, entry: SavedClaim, how: "finish" | "retry"): void => { if (memory === mem && settleSaved(memory.unqualified, key, entry, how)) persist(NO_JOB); };

	// Kata chose the issue of a `next --claim`, so only its answer names it: one such call with one answer takes its issue. More answers than calls may hold a line another program printed.
	// Anything else leaves the call without a target, and it binds nothing.
	function takeNext(calls: KataCall[], text: string, quoted: boolean): KataCall[] {
		if (calls.filter(call => call.takesNext).length !== 1) return calls;
		const answers = nextAnswers(text, quoted), ref = answers.length === 1 ? answers[0].ref : undefined;
		return ref ? calls.map(call => call.takesNext ? { ...call, target: ref } : call) : calls;
	}

	// A claim made again is the newest note, which `adoptClaimed` takes first. A proven claim's note stands against a later unproven or unchecked one, whose outcome is not its own, while it can still be adopted.
	const noteClaim = (notes: Memory["claimNotes"], key: string, note: ClaimNote) => {
		const older = notes.get(key);
		const stands = (!note.proven || note.unchecked) && older?.proven && (older.workspace || !note.workspace) && !older.outage && !older.reason && older.outcome !== "refused";
		notes.delete(key);
		notes.set(key, stands ? older : note);
	};

	// A claim whose ref the command does not spell (a shell variable, a substitution) takes it from Kata's answer, when one claim of the command is unread and
	// one issue is left for it. Otherwise the lead is told that the plan did not move. A refusal in the output is read first: then nothing is taken.
	function readClaimWords<T extends { kind?: string; target?: string; project?: string; as: boolean; word?: string; takesNext?: true }>(calls: T[], text: string, quoted: boolean, ctx: HostContext): T[] {
		const readable = (ref: string) => isRefValue(ref, names().earlier) || SHORT_ID_ONLY.test(ref);
		// A next --claim is read from its own answer line, so it is neither unread nor a twin here.
		const claims = calls.filter(call => call.kind === "claim" && call.target && !call.as && !call.takesNext);
		const unread = claims.filter(call => !readable(qualify(call.target!, call.project)));
		if (!unread.length || CLAIM_ERROR.test(text) || DENIED_CLAIM.test(text)) return calls;
		const spelled = claims.filter(call => !unread.includes(call));
		const left = [...new Map(answeredClaims(text, quoted).filter(found => readable(found.ref) && !spelled.some(call => sameRef(found.short, qualify(call.target!, call.project)))).map(found => [found.ref, found])).keys()];
		if (unread.length === 1 && left.length === 1) return calls.map(call => call === unread[0] ? { ...call, target: left[0], word: call.target } : call);
		for (const { target } of unread) tellUnread(target!, ctx);
		return calls;
	}
	const tellUnread = (word: string, ctx: HostContext) => {
		if (!main(ctx)) return;
		tellLead(`unread-claim:${state.plan.parent}:${word}`, unreadClaimLine(word), ctx);
		persist(NO_JOB);
	};

	// A claim Kata refused (exit 4 or 5, `already_claimed`/`not_found`, or a `claim conflict` line); a timeout or daemon error (exit 1, 7, 8) is not one.
	const refusedClaim = (text: string, exit: number | null | undefined) => exit === 4 || exit === 5 || DENIED_CLAIM.test(text) || /^\s*ERR claim conflict\b/m.test(text);

	// A claim of a hinted ticket that Kata did not confirm: its owner says whether it applied (kept as any claim of one) or another name holds it. Only a claim Kata refused
	// (`refused`) takes the ticket out of the hinted set, by its qualified ref; a timeout that found another owner leaves it. An unowned, closed or unreadable ticket changes nothing.
	async function hintedVerdict(job: Job, ref: string, workspace: string, memory: Memory, refused: boolean): Promise<void> {
		try {
			const issue = (await kata.show(job, ref, workspace)).issue;
			if (issue.status !== "open" || !issue.owner) return;
			if (issue.owner === await actor(job, workspace, ref)) await keepOwnClaim(job, issue.qualified_id || ref, workspace);
			else if (refused) {
				const qualified = await kata.qualify(job, issue, workspace, ref);
				if (memory.hinted.delete(qualified) && memory === mem) persist(job);
			}
		} catch (error) { debug(error); }
	}

	// The owner check of a hinted ticket's failed claim, queued behind the session's other Kata steps and bounded by the host's deadline.
	async function hintedClaimVerdict(ref: string, workspace: string | undefined, deadline: number | undefined, refused: boolean): Promise<void> {
		if (!workspace) return;
		const queuedFor = currentId, memory = mem;
		await bounded(serial(async job => { if (queuedFor === currentId) await hintedVerdict(job, ref, workspace, memory, refused); }).catch(debug), untilDeadline(LIMITS.pinWaitMs, deadline));
	}

	// A command or MCP call that names a spaced project is read only once the list has given its name. Claims and closes create nothing, so a failed read leaves the ref unread.
	async function learnRefs(refs: readonly string[], cwd: string | undefined, deadline: number | undefined): Promise<void> {
		if (!cwd || state.plan.local || state.scope === "down") return;
		await bounded(kata.learnNames(NO_JOB, refs.map(ref => ref.includes("#") ? projectOf(ref) : undefined), cwd).catch(debug), untilDeadline(LIMITS.pinWaitMs, deadline));
	}

	// Whether the close that stands on `issue` records this session's transcript, the pair the plugin sets on its closes. One user's sessions share an actor, so the
	// transcript says which session closed; a close with none, or another's, is not this one's. A host whose subagents close under the lead's transcript tells them apart
	// by the teammate they close under. The audit row only says which event to read.
	async function closedByThisSession(job: Job, issue: KataIssue, ref: string, cwd: string, ctx: HostContext): Promise<boolean> {
		const session = options.noTranscript ? undefined : transcriptOf(ctx);
		if (!session || !issue.closed_at) return false;
		const project = projectOf(ref);
		const { rows } = JSON.parse(await kata.run(job, ["audit", "closes", "--project", project, "--since", issue.closed_at], cwd));
		const id = (rows as { issue?: string; event_id: number }[]).filter(r => r.issue === issue.short_id).reduce((last, r) => Math.max(last, r.event_id), 0);
		if (!id) return false;
		const event = JSON.parse(await kata.run(job, ["events", "--project", project, "--after", String(id - 1), "--limit", "1"], cwd)).events?.[0];
		if (event?.event_id !== id || event.type !== "issue.closed" || event.issue_uid !== issue.uid) return false;
		const transcript = event.payload?.transcript;
		const teammate = event.payload?.attributed_teammate;
		return transcript?.agent === namespace && transcript.session_id === session && (!teammate || teammate === ownTeammate());
	}

	// The worker's own release or assignment of an issue ends its timed claim, so the next read is no lapse. One a later call of the same
	// command claims again stays. Kata's MCP tools for these print no issue, so their ref is read from the call. Answers whether the command
	// ended the claim of a ref, so that an earlier claim in it marks nothing.
	function releaseObserved(ctx: HostContext, event: ToolResult, calls: readonly KataCall[], command: string | undefined, taken: boolean): (ref: string) => boolean {
		const ended: string[] = [];
		if (issues.keepsExpiry() && main(ctx)) {
			const claimed = (ref: string, from: number) => calls.slice(from).some(call => call.kind === "claim" && !!call.target && sameRef(qualify(call.target, call.project), ref));
			for (const [at, call] of calls.entries()) {
				if (!call.released || !call.proven || call.as) continue;
				const ref = qualify(call.released, call.project);
				if (!claimed(ref, at + 1)) ended.push(ref);
			}
			const releases = (verb: string | undefined) => verb === "unassign" || verb === "assign";
			const input = event.input && typeof event.input === "object" ? (event.input as { ref?: unknown }).ref : undefined;
			if (event.mcp && releases(mcpVerb(event.mcp)) && typeof input === "string") ended.push(input);
			else if (command !== undefined) for (const named of shell.mcpCommands(command)) if (named.proven && releases(named.verb) && named.words[0]) ended.push(named.words[0]);
			if (!taken) for (const ref of ended) issues.released(ref);
		}
		return ref => ended.some(other => sameRef(other, ref));
	}

	// What a result's proven closes and its claims say of the timed claims, in command order. A bare id Kata has still to resolve, and what
	// `next --claim` names, are left to the claim step.
	function noteClaims(event: ToolResult, calls: readonly KataCall[], claimed: readonly { call: KataCall; ref: string; folder: string | undefined }[], ended: (ref: string) => boolean): void {
		const text = textOf(event.content), exit = event.details && "exitCode" in event.details ? event.details.exitCode : 0;
		for (const call of calls) {
			if (call.kind === "close" && call.closes && call.proven && !call.as) { issues.released(qualify(call.closes, call.project), true); continue; }
			const claim = claimed.find(c => c.call === call);
			if (!claim || call.takesNext) continue;
			const { ref, folder } = claim;
			if (!(SHORT_ID_ONLY.test(ref) ? !folder : isRefValue(ref, names().earlier)) || ended(ref)) continue;
			const landed = claimLanded(text, { ref, folder }, claimed.filter(c => c.call !== call && !c.call.takesNext));
			if (!call.proven && !landed && (CLAIM_ERROR.test(text) || exit !== 0)) continue;
			issues.claimed(ref, call.proven || landed, call.ttl ? call.ttlSeconds ?? true : undefined);
		}
	}

	async function observeToolResult(event: ToolResult, ctx: HostContext) {
		// The ledger is the lead's: a delegate's tool calls are not its progress.
		if (leadCore) ledger.progress();
		const invocation = shellInvocation(ctx, event);
		const written = invocation ? shell.call(invocation.command, invocation.cwd).calls : [];
		// A read that prints comments or bodies can quote a claim's success line: beside one, no text line names a claim the command does not spell.
		const quotes = (calls: readonly { kind?: string }[]) => calls.some(call => call.kind === "show" || call.kind === "brief" || call.kind === "events");
		const shellCalls = takeNext(written, textOf(event.content), quotes(written));
		// The shell made, renamed or merged a project: the held list is read again when next asked.
		if (shellCalls.some(call => call.projects)) kata.forgetProjects();
		// Naming a project may wait for Kata: a result whose session has ended by then is dropped.
		// `origin`: the session the result is of, as omp's live context answers it only until the first wait.
		const session = currentId, origin = sid(ctx);
		if (failedResult(event)) {
			// A claim whose outcome is unknown (exit 1, 7 or 8: a timeout or a daemon error after Kata may have applied it) may still own the issue: it is kept for a delegate to adopt, and tells the lead
			// nothing. Any other failure (exit 4 or 5: refused, already claimed, even by this actor's other session) or an unreadable exit code keeps nothing, but for a `next --claim` whose answer says held.
			const text = textOf(event.content), exit = event.details?.exitCode;
			const refused = refusedClaim(text, exit);
			const shellClaims = shellCalls.flatMap(found => found.target && !found.as && found.kind === "claim" ? [{ ref: qualify(found.target, found.project), folder: callFolder(found), shell: true, held: !!found.takesNext }] : []);
			// A failed MCP claim shows no shape of its own: the ref comes from the call's input, in the session's folder.
			const input = event.input && typeof event.input === "object" ? (event.input as { ref?: unknown }).ref : undefined;
			const mcpClaims = event.mcp && mcpVerb(event.mcp) === "claim" && typeof input === "string" && input ? [{ ref: input, folder: ctx.cwd as string | undefined, shell: false, held: false }] : [];
			await learnRefs([...shellClaims, ...mcpClaims].map(claim => claim.ref), ctx.cwd, event.deadline);
			if (session !== currentId) return;
			// `held`: Kata's own answer says the claim landed, so the failure is a later command's, whatever its exit code or output.
			for (const { ref, folder, shell: viaShell, held } of [...shellClaims, ...mcpClaims]) {
				if (hintedRef(ref)) { await hintedClaimVerdict(ref, folder, event.deadline, refused); continue; }
				const older = mem.claimNotes.get(ref);
				if (viaShell && (held || (exit != null && [1, 7, 8].includes(exit) && !DENIED_CLAIM.test(text))) && (isRefValue(ref, names().earlier) || SHORT_ID_ONLY.test(ref))) {
					// Deleted first: `adoptClaimed` takes the newest note, and a replaced key keeps its old place.
					mem.claimNotes.delete(ref);
					mem.claimNotes.set(ref, older?.workspace && older.outcome !== "refused" ? older : { ref, workspace: folder, proven: false, failed: true, hadPlan: hasPlanned() });
				}
			}
			return;
		}
		const seen = [...shellCalls, ...mcpCalls(ctx, event).map(({ call }) => call)];
		const quoted = quotes(seen);
		// Before the claim words are read: a spelled ref of a project with a space is unreadable until the list has given its name.
		// Until the ledger has taken the result, a /reload has the next instance replay it.
		const waiting = issues.keepsExpiry() && main(ctx) && event.claimsTaken === undefined ? { event, session: origin } : undefined;
		if (waiting) claimSteps.add(waiting);
		await learnRefs(seen.flatMap(call => { const target = call.kind === "close" ? call.closes : call.target; return target ? [qualify(target, call.project)] : []; }), ctx.cwd, event.deadline)
			.finally(() => { if (waiting) claimSteps.delete(waiting); });
		if (session !== currentId) return;
		const calls = readClaimWords(seen, textOf(event.content), quoted, ctx);
		// A result a /reload replays for its claim step: the ledger it took over already holds what the result said.
		const taken = event.claimsTaken !== undefined;
		const ended = releaseObserved(ctx, event, calls, invocation?.command, taken);
		const claimed = calls.flatMap(call => call.kind === "claim" && call.target && !call.as ? [{ call, ref: qualify(call.target, call.project), folder: callFolder(call) }] : []);
		const closes = calls.flatMap(call => call.kind === "close" && call.closes && !call.as ? [{ call, ref: qualify(call.closes, call.project), folder: callFolder(call) }] : []);
		const pendingPins: Promise<unknown>[] = [];
		// Each wait of this result ends by the host's deadline, whatever its own bound says.
		const within = (cap: number) => untilDeadline(cap, event.deadline);
		// When the plugin saw the result's claims: a release it sees later ends them. After the releases of this result, which are applied.
		const claimedAt = event.claimsTaken ?? now();
		// The ledger takes the whole result in before anything of it is waited for: a /reload hands the ledger over as it then stands.
		// A replaced instance leaves the event to the one replaying it.
		if (issues.keepsExpiry() && !taken && !host.superseded?.()) {
			noteClaims(event, calls, claimed, ended);
			event.claimsTaken = claimedAt;
		}
		for (const found of calls) {
			// A close the command's success proves: what the plugin wrote on that issue while it was open no longer holds.
			if (found.kind === "close" && found.closes && found.proven && !found.as) {
				const workspace = callFolder(found), ref = qualify(found.closes, found.project);
				if (workspace && (isRefValue(ref, names().earlier) || SHORT_ID_ONLY.test(ref))) {
					// A qualified ref is labelled without waiting for Kata; a bare id needs the ref Kata resolves it to.
					if (isRefValue(ref, names().earlier) && !isPlanTask(ref)) labelLead(ref, ctx);
					const bound = currentId, memory = mem;
					await bounded(serial(async job => {
						// Queued for the session that ran the command: a session bound since has none of its plan, and its memory is not to be written.
						if (bound !== currentId) return;
						const closed = (await kata.show(job, ref, workspace)).issue;
						const qualified = closed.qualified_id || ref;
						const resolved = await kata.qualify(job, closed, workspace, ref);
						if (bound !== currentId) return;
						if (!isPlanTask(resolved)) labelLead(resolved, ctx);
						memory.ticketClosed.set(qualified, closed.status !== "open");
						await tidy(job, qualified, workspace, closed);
					}).catch(debug), within(LIMITS.boundMs));
				}
				continue;
			}
			// A close whose exit proves nothing (piped, or followed by another command) may still have run: the lead labels it only when its output holds Kata's success line for the close, or Kata's close event names this session.
			if (found.kind === "close" && found.closes && !found.proven && !found.as && main(ctx) && agentsviewOn()) {
				const workspace = callFolder(found), ref = qualify(found.closes, found.project);
				if (workspace && (isRefValue(ref, names().earlier) || SHORT_ID_ONLY.test(ref))) {
					const bound = currentId;
					await bounded(serial(async job => {
						if (bound !== currentId) return;
						const shown = (await kata.show(job, ref, workspace)).issue;
						if (shown.status === "open") return;
						const resolved = await kata.qualify(job, shown, workspace, ref);
						if (bound !== currentId || isPlanTask(resolved)) return;
						if ((!quoted && closeLanded(textOf(event.content), { ref: resolved, folder: workspace }, closes.filter(c => c.call !== found && !(c.ref === ref && c.folder === workspace))) || await closedByThisSession(job, shown, resolved, workspace, ctx)) && bound === currentId) labelLead(resolved, ctx);
					}).catch(debug), within(LIMITS.boundMs));
				}
				continue;
			}
			if (!found.target || found.as) continue;
			const claiming = found.kind === "claim";
			// Only a bare id, which Kata resolves in a folder, and the adoption below need to know the folder; a qualified claim counts wherever it ran.
			const workspace = callFolder(found);
			const ref = qualify(found.target, found.project);
			const isRef = isRefValue(ref, names().earlier) || SHORT_ID_ONLY.test(ref);
			// A piped claim's visible output may show Kata refused it: no note then, since the issue is another session's or missing.
			// A host that reports `details.exitCode` proves a claim only by 0 (Codex reports none: null); its text must then hold Kata's success line for the ref. A refusal in the text stops every host unless the ref has its own success line (one command may claim several, judged together by `claimLanded`).
			// A held `next --claim` is exempt from both: its own answer says the claim landed.
			const text = textOf(event.content);
			if (claiming && !found.takesNext && !claimLanded(text, { ref, folder: workspace }, claimed.filter(c => c.call !== found && !c.call.takesNext)) && (CLAIM_ERROR.test(text) || (event.details && "exitCode" in event.details && event.details.exitCode !== 0))) {
				if (hintedRef(ref)) await hintedClaimVerdict(ref, workspace, event.deadline, refusedClaim(text, event.details?.exitCode));
				continue;
			}
			// A bare claim is qualified once, in the queue, by the ref Kata resolves it to in the claim's folder; until then its note is `qualifying` and nothing tells it.
			const pinning = claiming && !!workspace && SHORT_ID_ONLY.test(ref);
			const key = pinning ? `${workspace}\0${ref}` : ref;
			const note: ClaimNote | undefined = claiming && isRef && !hintedRef(ref) && (found.proven || found.takesNext || !DENIED_CLAIM.test(text)) && (pinning || !namesPlanParent(state.plan.parent, state.aliases, ref)) ? { ref, workspace, proven: found.proven, hadPlan: hasPlanned(), ...pinning ? { qualifying: true as const } : {}, ...found.word !== undefined ? { word: found.word } : {}, ...found.takesNext ? { unchecked: true as const } : {} } : undefined;
			if (note) noteClaim(mem.claimNotes, key, note);
			const ttl = claiming && isRef && !!found.ttl;
			if (ttl) mem.ttlClaims.add(ref);
			// What a bare id or `next --claim` names is taken in by the step, once Kata has said it is this actor's.
			const asked = ttl ? found.ttlSeconds ?? true : undefined;
			// A hinted bare id has no note: its claim is saved as one record before any wait, so a hook that ends first still leaves the keep step to the next.
			const savedHinted = pinning && !!found.proven && isRef && hintedRef(ref);
			const savedEntry: SavedClaim | undefined = savedHinted ? { ref, workspace: workspace!, hinted: true, ...ttl ? { ttl: true as const } : {} } : undefined;
			if (savedEntry) { mem.unqualified.set(key, savedEntry); mem.stepping.set(key, savedEntry); persist(NO_JOB); }
			// A word the shell expands (`$ref`, a glob) names nothing yet; only the shape of a ref counts. A qualified ref is recorded at once; a bare id with the plan's
			// project when the workspace is its own, and replaced by the qualified ref in the queue.
			const placeholder = qualify(ref, state.plan.parent && state.plan.workspace === workspace ? projectOf(state.plan.parent) : undefined);
			if (claiming && isRefValue(ref, names().earlier)) touched.claimed.add(ref);
			else if (pinning) touched.claimed.add(placeholder);
			const adopts = !!workspace && found.proven && isRef;
			// A qualified ref means the same from any folder, so the session's serves to check one a `next --claim` took in a folder the command does not say.
			const checkIn = workspace ?? (isQualifiedRef(ref) ? invocation?.cwd ?? (ctx.cwd as string | undefined) : undefined);
			// The issue of a `next --claim` comes from output that may be a copy, so its owner is checked even when the claim adopts nothing.
			if (!pinning && !adopts && !(found.takesNext && note && checkIn)) continue;
			const queuedFor = currentId, memory = mem;
			// The step owns its saved record until it ends, wherever it ends: a hook's keep leaves the record to it (`mem.stepping`).
			const unfinished = { event, session: origin };
			claimSteps.add(unfinished);
			const step = serial(job => stepOf(job).finally(() => { claimSteps.delete(unfinished); if (savedEntry && memory.stepping.get(key) === savedEntry) memory.stepping.delete(key); }));
			const stepOf = async (job: Job): Promise<void> => {
				if (queuedFor !== currentId) return;
				let target = ref;
				// Every proven claim owes its attention start from here, before Kata is first read for it: a step that meets an outage leaves it owed, and one that settles that
				// no start follows forgets it. `owes`: this claim's step added the debt.
				let owes = adopts && attention.owe(ref, workspace!, claiming);
				const forget = () => { if (owes) attention.forget(target); };
				// Whether this claim may move a plan that has had work: decided from the plan as Kata has it now.
				const mayMove = claiming && main(ctx) && hasPlanned() && !configuredRef() && !state.plan.local;
				// Read beside the pin: the move check below shares the answer (see `Job.reads`), so a slow Kata is waited for once.
				if (pinning && mayMove && state.plan.parent) void showParent(job, state.plan.parent, state.plan.workspace).catch(debug);
				const word = note?.word;
				// An issue `next --claim` names that Kata cannot be asked about is not told as kept either.
				const notOurs = (issueRef: string) => kata.show(job, issueRef, checkIn!).then(async ({ issue }) => {
					const other = issue.owner !== await actor(job, checkIn!, issueRef);
					if (!other && note) delete note.unchecked;
					return other;
				}, error => {
					debug(error);
					const down = outageOf(error);
					if (down && note && found.takesNext) note.outage = true;
					return !!found.takesNext && !down;
				});
				const discardNote = () => {
					forget();
					if (memory.claimNotes.get(key) === note) memory.claimNotes.delete(key);
					touched.claimed.delete(placeholder);
					if (word !== undefined) tellUnread(word, ctx);
				};
				if (pinning) {
					let pinError: unknown;
					const pinned = await kata.pin(job, ref, workspace!).catch(error => { debug(error); pinError = error; return undefined; });
					if (queuedFor !== currentId) return;
					if (note) delete note.qualifying;
					if (!savedHinted) memory.unqualified.delete(key);
					// A bare id taken from Kata's answer was looked up in the claim's folder: the ticket may be another project's, so only one this actor owns there is it.
					if ((word !== undefined || found.takesNext) && (pinned ? await notOurs(pinned) : !outageOf(pinError))) return discardNote();
					if (!pinned) {
						if (!outageOf(pinError)) forget();
						// Kata did not answer: the claim stays unadopted, and the note says why, for the line that tells it and for the next spawn's `adoptClaimed`.
						if (adopts && note) { if (outageOf(pinError)) note.outage = true; else note.reason = reasonOf(pinError); }
						return;
					}
					touched.claimed.delete(placeholder);
					touched.claimed.add(pinned);
					target = pinned;
					if (owes) owes = attention.rekey(ref, pinned);
					if (memory.ttlClaims.delete(ref)) memory.ttlClaims.add(pinned);
					if (note && memory.claimNotes.get(key) === note) {
						memory.claimNotes.delete(key);
						// A claim of the plan parent needs no advice.
						if (!namesPlanParent(state.plan.parent, state.aliases, pinned)) { note.ref = pinned; noteClaim(memory.claimNotes, pinned, note); }
					}
				} else if (found.takesNext && checkIn && await notOurs(ref)) return discardNote();
				if (claiming && (pinning || found.takesNext) && !ended(ref) && !claims.releasedSince(target, claimedAt)) issues.claimed(target, found.proven || !!found.takesNext, asked);
				if (!adopts) return;
				// What the claim needs is `savedClaimNext`'s (asked as `step`; the hook loops ask as `hook`): a planned ticket's or the configured parent's claim brings its expiry back and recovers an expired one (no attention start follows);
				// a ticket the lead was told to claim, or a claim after the plan has planned, is kept and never adopted; a claim nothing keeps adopts its issue below.
				// The saved record of a hinted bare id ends with the step when the claim is kept or settled here (a recovery that landed, a keep that succeeded or was refused); a recovery or keep
				// that failed leaves it to the next `keptClaim`, as does a step the process ends before it gets here.
				// A claim of the lead's own moves a plan that is finished, as Kata has it, the way a session's first claim binds it.
				let moves = false, kept: Kept | undefined;
				const from = state.plan.parent;
				if (mayMove && !hintedRef(target) && !inPlan(target) && !namesPlanParent(from, state.aliases, target)) {
					try { await load(job, state.plan.workspace); kept = planKeeps(); moves = !kept; }
					catch (error) { debug(error); }
					if (moves && note) note.hadPlan = false;
					else if (kept && await closedExplicitParent(job).catch(debug)) kept.closed = true;
				}
				const next = stepNext(target, moves ? false : undefined);
				const finished = () => { if (savedEntry) settle(memory, key, savedEntry, "finish"); };
				if (next.how === "keep") {
					if (next.tell && note) { note.outcome = "kept"; note.kept = kept; }
					// A planned ticket's claim is followed by no attention start.
					if (next.plan) forget();
					// The claim is still the session's work (see `keepOwnClaim`).
					if (await keepOwnClaim(job, target, workspace, claiming, !!next.plan) !== "failed") finished();
					return;
				}
				if (!next.adopt) { forget(); finished(); return; }
				let applied = false;
				const left = moves ? [...state.plan.tasks] : [];
				try {
					await owned(job, target, workspace, { silent: true });
					applied = await adoptParent(job, target, ctx, workspace);
				} catch (error) {
					// The lapse's own line has told it: the claim adds none of its own.
					if (error instanceof LapsedRefused) {
						forget(); finished();
						if (memory.claimNotes.get(key) === note) memory.claimNotes.delete(key);
						return;
					}
					if (error instanceof OwnershipRefused && !(error instanceof HoldRefused)) forget();
					if (note) { if (outageOf(error)) note.outage = true; else { note.outcome = "refused"; note.reason = reasonOf(error); } }
					// Somebody else holds the issue: the claim's own result says why the plan stays.
					if (moves && error instanceof OwnershipRefused) {
						mem.moved = unmovedClaimLine(target, from, reasonOf(error));
						mem.toldClaims.add(toldKey(target, "refused"));
						persist(job);
					}
					throw error;
				}
				// The parent is adopted: a hinted record of this claim ends here, and no hook keeps it again.
				if (applied) forget();
				finished();
				if (moves) {
					nativeMirror.moved(left);
					mem.moved = movedClaimLine(target, from, wording);
					persist(job);
				}
				// Without an attention start, nothing else recovers the parent's expired claim.
				if (claiming && !applied && state.plan.parent) await recoverClaim(job, state.plan.parent, state.plan.workspace, await owned(job, state.plan.parent, state.plan.workspace, { silent: true }));
			};
			// A claim that adopts waits as it always did; the ones that only need their ref qualified are waited for together, once, after the loop.
			if (adopts && note?.hadPlan) { note.deciding = true; void step.catch(() => undefined).finally(() => { delete note.deciding; }); }
			if (adopts) await bounded(step, within(LIMITS.boundMs)); else pendingPins.push(step.catch(debug));
		}
		// One wait for every pin of the result, within what the host has left: a quick pin tells its claim's warning with the claim's own result.
		if (pendingPins.length) await bounded(Promise.all(pendingPins), within(LIMITS.pinWaitMs));
	}

	// The end of a lead's turn: reloads the plan and runs the settlement pass, waiting up to `LIMITS.turnSettleMs` while exited
	// delegates are still being handed back. False when the wait ended first (a busy queue, an abort) or `ctx` is no lead's.
	async function settleTurn(ctx: HostContext, signal?: AbortSignal): Promise<boolean> {
		if (!main(ctx)) return false;
		const deadline = now() + LIMITS.turnSettleMs;
		// An abort (Esc) ends the wait only; the queued cleanups keep running and are safe to repeat.
		let onAbort: (() => void) | undefined;
		const aborted = new Promise<undefined>(resolve => {
			if (signal?.aborted) return resolve(undefined);
			onAbort = () => resolve(undefined);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
		const until = <T>(promise: Promise<T | undefined>) => Promise.race([promise, aborted]);
		// A drain that finished a cleanup may have handed a task back: the plan is read again then, so the reminder sees it.
		const drained = async (job: Job) => {
			const before = delegates.pendingIds().join();
			await drain(job, "all");
			if (delegates.pendingIds().join() !== before) await load(job, state.plan.workspace);
			return true;
		};
		const reload = serial(async job => { await load(job, state.plan.workspace); return drained(job); });
		let refreshed: boolean | undefined;
		try {
			// Checked after the short bound, not before queuing: a delegate that exited while the queue was busy still counts.
			const pendingAtStop = delegates.cleanupPending();
			refreshed = await until(bounded(reload));
			// A cleanup that finished during the short bound leaves the refresh queued behind it, so what was pending at the stop counts too.
			if (!refreshed && (pendingAtStop || delegates.cleanupPending())) refreshed = await until(bounded(reload, deadline - now()));
			// A delegate that exits during the wait queues its own cleanup after the refresh: wait for those too. Stop when a pass
			// leaves the same cleanups pending (Kata unreachable, a step failing), so an outage does not hold every turn end.
			while (refreshed && !signal?.aborted && delegates.cleanupPending() && now() < deadline) {
				const seen = delegates.pendingIds().join();
				await until(bounded(serial(drained), deadline - now()));
				if (delegates.pendingIds().join() === seen) break;
			}
		} finally { if (onAbort) signal?.removeEventListener("abort", onAbort); }
		return !!refreshed && !signal?.aborted;
	}

	async function claimMoveLine(ctx: HostContext, deadline?: number): Promise<string | undefined> {
		if (!main(ctx) || sid(ctx) !== currentId || state.plan.local || (!state.plan.parent && !mem.unqualified.size && !mem.moved && ![...mem.claimNotes.values()].some(n => n.deciding))) return undefined;
		const session = currentId;
		// Whether the plan moved is the queued step's to find. A bare id is qualified by the pin queued behind the claim: the told mark is keyed by the qualified ref, so another project's same short id is its own claim.
		// A later process also waits for its own bind to restore the plan parent a saved claim is judged against.
		if (mem.unqualified.size || [...mem.claimNotes.values()].some(n => n.qualifying || n.deciding)) await bounded(serial(async () => undefined), untilDeadline(LIMITS.pinWaitMs, deadline)).catch(debug);
		if (currentId !== session) return undefined;
		const moved = mem.moved;
		if (moved) { mem.moved = undefined; persist(NO_JOB); return moved; }
		const stillQualifying = (entry: { ref: string; workspace: string }) => [...mem.claimNotes.values()].some(n => n.qualifying && n.workspace === entry.workspace && n.ref === entry.ref);
		// A saved claim is qualified now, within what the hook has left. A try counts only when the pin asked Kata with time to be answered; an issue or folder that is gone, or enough tries, drops it.
		const pinSaved = async (key: string, entry: SavedClaim): Promise<string | undefined> => {
			const left = untilDeadline(LIMITS.pinWaitMs, deadline);
			if (left < LIMITS.savedClaimMinMs) return undefined;
			if (mem.unqualified.get(key) !== entry) return undefined;
			let pinError: unknown;
			const pinned = await bounded(kata.pin(NO_JOB, entry.ref, entry.workspace).catch(error => { debug(error); pinError = error; return undefined; }), left);
			if (currentId !== session) return undefined;
			if (pinned) { if (entry.ttl) mem.ttlClaims.add(pinned); return pinned; }
			const folderGone = await platform.realpath(entry.workspace).then(() => false, () => true);
			settle(mem, key, entry, folderGone || isKataCode(pinError, "issue_not_found") ? "finish" : "retry");
			return undefined;
		};
		// The keep step of a saved claim, with the hook's time. It counts a try when it failed having had `savedKeepMinMs` to run (a pin counts from `savedClaimMinMs`); a hook with less leaves the record as it is.
		const keepSaved = async (key: string, entry: SavedClaim, pinned: string, plan: boolean): Promise<"kept" | "finish" | "retry"> => {
			const left = untilDeadline(LIMITS.pinWaitMs, deadline);
			const kept = await bounded(serial(job => keepOwnClaim(job, pinned, entry.workspace, true, plan)), left).catch(debug) ?? "failed";
			if (currentId !== session) return "retry";
			if (kept === "kept") return "kept";
			if (kept === "refused") { settle(mem, key, entry, "finish"); return "finish"; }
			if (left >= LIMITS.savedKeepMinMs) settle(mem, key, entry, "retry");
			return "retry";
		};
		// A hinted claim is the lead's own work: its record goes once the claim is kept (or its owner check refused), and nothing is told.
		for (const [key, entry] of [...mem.unqualified]) {
			if (!entry.hinted || stillQualifying(entry) || mem.stepping.has(key)) continue;
			const pinned = await pinSaved(key, entry);
			if (!pinned || currentId !== session) continue;
			const next = savedNext(pinned, true);
			if (next.how === "finish" || await keepSaved(key, entry, pinned, !!(next.how === "keep" && next.plan)) === "kept") settle(mem, key, entry, "finish");
		}
		if (currentId !== session || !state.plan.parent) return undefined;
		const parent = state.plan.parent;
		// A pin still running when the wait ended dies with a process that ends at once: its claim is saved by its bare id and folder, for the next hook to qualify and tell.
		let saved = false;
		for (const [key, note] of mem.claimNotes) {
			if (!note.qualifying || !note.workspace || !note.proven || mem.unqualified.has(key)) continue;
			// Whether the plan keeps its parent against a claim is known before its pin: the claim's step decides it by the same table.
			const next = savedNext(note.ref, false, parent, false);
			// The later hook checks the owner only of a claim it keeps.
			if (next.how === "finish" && (!next.tell || note.unchecked)) continue;
			mem.unqualified.set(key, { ref: note.ref, workspace: note.workspace, ...mem.ttlClaims.has(note.ref) ? { ttl: true as const } : {} });
			saved = true;
		}
		if (saved) persist(NO_JOB);
		for (const [key, entry] of [...mem.unqualified]) {
			if (entry.hinted || stillQualifying(entry) || mem.stepping.has(key)) continue;
			const pinned = await pinSaved(key, entry);
			if (!pinned || currentId !== session || state.plan.parent !== parent) continue;
			const kept = planKeeps();
			const next = savedNext(pinned, false, parent, mem.lead.has(keptKey(pinned, kept)));
			// The claim's own step died with its process before it kept the claim (owner checked, expiry dropped, attention started): it is kept here before it is told. A keep that timed out
			// or met an outage leaves the record and the told key for the next hook; a refusal means the claim is not ours to keep, and nothing is told.
			if (next.how === "keep" && await keepSaved(key, entry, pinned, !!next.plan) !== "kept") continue;
			const why = next.tell;
			settle(mem, key, entry, "finish");
			if (!why) continue;
			if (!mem.lead.once(why === "kept" ? keptKey(pinned, kept) : `kept-claim:${pinned}`)) continue;
			mem.toldClaims.add(toldKey(pinned, why));
			persist(NO_JOB);
			return why === "fixed" ? fixedClaimLine(pinned, parent, wording) : keptClaimLine(pinned, parent, wording, kept);
		}
		for (const note of mem.claimNotes.values()) {
			// A claim whose adoption failed (outage, refusal) is not kept. A ref the pin has not qualified in time is left untold: a bare key saved now would let the qualified claim be told again in a later process.
			if (note.failed || note.qualifying || note.unchecked || note.deciding || note.told || !note.proven || note.outcome === "refused" || note.outage || note.reason || SHORT_ID_ONLY.test(note.ref)) continue;
			const kept = note.kept ?? planKeeps(), key = configuredRef() ? `kept-claim:${note.ref}` : keptKey(note.ref, kept);
			const why = savedNext(note.ref, false, parent, configuredRef() ? undefined : mem.lead.has(key), note.hadPlan || note.outcome === "kept").tell;
			if (!why || !mem.lead.once(key)) continue;
			mem.toldClaims.add(toldKey(note.ref, why));
			note.told = true;
			// Saved here, not queued: this runs in the claim's own hook, which ends right after, and a later process must find the mark.
			persist(NO_JOB);
			return why === "fixed" ? fixedClaimLine(note.ref, parent, wording) : keptClaimLine(note.ref, parent, wording, kept);
		}
		return undefined;
	}

	async function remind(messages: any[], ctx: HostContext, { signal, plain = false, waiting = false }: StopOptions = {}): Promise<string | undefined> {
		if (!await settleTurn(ctx, signal) || state.plan.error) return;
		// A Workflow, a subagent or a shell is still running or pending: a stop now is not an idle one, so it neither reminds nor counts. A monitor alone does not hold it.
		if (waiting) return;
		const waited = options.workflow?.waited() ?? new Set<string>();
		// A host's list order shows here as it does in the plan.
		const ordered = state.native.order.length ? phasesOf(state.plan.tasks, state.native.order).flatMap(p => p.tasks) : state.plan.tasks;
		// A pending task that waits on an open one is no work to continue with; one in progress was started on purpose.
		const open = ordered.filter(t => (t.status === "pending" || t.status === "in_progress") && !t.waiting && !t.asks && leads(t) && (!waited.has(t.ref) && !closing(t.ref) && !(t.status === "pending" && waitsOn(rowOf(t), true)) || !!stalledMark(t)));
		if (open.length === 0 || ledger.reminders >= LIMITS.maxReminders || !ledger.progressed) return;
		// Do not push past a question the assistant just asked the user.
		const last = [...(messages)].reverse().find((m: any) => m?.role === "assistant");
		if (endsInQuestion(textOf(last?.content))) return;
		return reminderText(state.plan.parent, ledger.reminded(), open, plain, options.toolGone?.() ? TOOL_GONE_WORDING.advice : advice, stalledMark);
	}

	// What the latest session start decided about attention, for /kata status.
	let attentionRead: AgentHook | undefined;
	const attention = createAttention({ harness: options.attentionHarness, namespace, executable: options.executable, platform, httpTimeout: () => setting("KATA_HTTP_TIMEOUT"), now, dropExpiry, keepsExpiry: issues.keepsExpiry, kata, detached: host.detached, owned: (job, ref, cwd, options) => owned(job, ref, cwd, { ...options, silent: true }),
		delegateTeammates: id => delegates.roster(id).map(agent => agent.teammate), log: logFailure("Kata attention skipped"),
		// Asked as the claim's own step asks: a claim nothing keeps adopts its issue, whose start this then is.
		startFollows: ref => { const next = stepNext(ref); return next.how === "keep" ? !next.plan : !!next.adopt; } });
	const startParentAttention = async (job: Job): Promise<ParentStart> => configuredRef() || !state.plan.parent || state.plan.auto ? "skipped" : attention.startParent(job, state.plan.parent, state.plan.workspace);
	const adoptParent = async (job: Job, ref: string, ctx: HostContext, workspace?: string) => { await adopt(job, ref, ctx, workspace); return await startParentAttention(job) === "started"; };

	// `restoring`: a parent was stored for this session (or the restore never finished), so a bind that did not settle may still find one.
	const lead = (): Lead => ({ parent: state.plan.parent, workspace: state.plan.workspace, label: state.plan.label, settled: state.settled, restoring: !state.restored || !!state.held });
	// The lead stays attached to the main context: a sub identity can reach a main-session handler (omp's advisor).
	const see = (ctx: HostContext) => { if (main(ctx) || !currentCtx || !main(currentCtx)) currentCtx = ctx; };
	const rebind = async (ctx: HostContext): Promise<Lead> => {
		see(ctx);
		if (main(ctx)) await bounded(serial(job => enter(job, ctx)));
		return lead();
	};
	// Kata's own hook gives a subagent no contract, and a delegate's assignment already says what to comment and close, so only the main session reads one.
	const warmFor = (ctx: HostContext, inbox = true, contract = true) => { kickVerdicts(ctx); return box.warm(ctx, { inbox, contract }); };
	const prefetch = (ctx: HostContext) => { if (options.prefetch) void warmFor(ctx); };

	// The lead's automatic parent for a pi child that starts before its lead planned: found, or made in the lead's name. It establishes the
	// parent's identity only: the lead's work.* is never the child's to write.
	async function childParent(lead: ChildLead): Promise<{ ref: string; label?: string }> {
		const job = NO_JOB, workspace = lead.workspace;
		await serial(async job => { await probe(job, workspace); });
		const found = await automaticParentOf(job, lead.sessionId, workspace);
		if (found) return { ref: found.parent };
		const where = await destination(job, workspace);
		// Titled from what is known of the lead: a request or session name the child holds is its own.
		const title = clip(lead.sessionName?.trim() || sessionTitle(namespace, lead.sessionId), TITLE_MAX);
		const created = await createAutomaticParent(job, lead.sessionId, title, where, workspace, undefined, true);
		if (!created.issue.owner) await kata.run(job, ["claim", created.ref, "--if-unowned"], workspace, { bare: true });
		await markAutomaticParent(job, created.ref, workspace, (await kata.show(job, created.ref, workspace)).issue, false);
		return { ref: created.ref, label: lead.label ?? where.label };
	}

	const owing = () => settlement.owes() || delegates.owes();

	async function shutdown(ctx: HostContext, reason: ShutdownReason = { kind: "end" }): Promise<void> {
		see(ctx);
		// A delegate's reads live in its own core (the lead's core never holds them) and go when its own session ends.
		if (!main(ctx)) { const own = delegates.agentOf(ctx); if (own) box.forgetDelegate(own.id); }
		if (!main(ctx) && !(reason.kind === "end" && reason.delegate)) return;
		box.stop();
		verdicts.stop();
		if (main(ctx)) nativeMirror.forget(sid(ctx) ?? "");
		// Left for the fork before the bounded work: pi starts the fork's instance once this shutdown returns or times out.
		const forking = main(ctx) && reason.kind === "fork" ? leaving() : undefined;
		if (forking && reason.kind === "fork") reason.leave(forking);
		const handedOver = main(ctx) && reason.kind === "end" ? reason.handedOver : undefined;
		if (handedOver?.attended) attention.takeOver(handedOver.attended);
		if (main(ctx) && reason.kind === "reload" && reason.session !== undefined) attention.endOthers(reason.session, forkSource(ctx));
		const handOver = (last?: boolean) => { const kept = main(ctx) && reason.keepAttention && !(reason.kind === "reload" && reason.taken?.()) ? attention.handOver(last) : undefined; if (kept) reason.keepAttention!(kept); };
		handOver();
		attention.detachStarted();
		if (reason.kind === "reload" && reason.quiet) return;
		await bounded((async () => {
			await serial(async job => {
				await runBackground(job);
				// A host without detached ends runs them before the audit, which a short shutdown may cut off.
				await attention.release()(job);
				if (handedOver) await bind(job, ctx).catch(debug);
				if (main(ctx)) await parentReady(job, ctx);
				const ends = main(ctx) && reason.kind === "end";
				let ending: Leaving | undefined;
				if (ends) ending = await endLead(job, async () => {
					if (reason.kind === "end") delegates.endTeammates(job);
					// A pi child that started before this lead had a plan made the session's automatic parent itself (see `childParent`),
					// and may have left reports on it: an ending lead with no plan binds that parent, so its close is audited.
					if (!state.plan.parent && !state.plan.local) {
						const found = await probedSession(job, ctx).catch(error => { debug(error); return undefined; });
						if (found && found !== "down") { setParent(found); await load(job, found.workspace).catch(debug); }
					}
				});
				else {
					await load(job, state.plan.workspace).catch(debug);
					await sweep(job, options.closeParent !== "shutdown", false);
				}
				await moveMarks(job, ending, undefined);
			});
			if (reason.kind === "end") await reason.delegate?.settle();
		})(), reason.kind === "end" && reason.delegate ? LIMITS.delegateShutdownMs : LIMITS.shutdownMs);
		// Done or given up on: a bind that was queued may have made its session since, and the host starts the next instance once this returns.
		handOver(true);
	}

	const sessionView = createSessionView({ state, touched: () => touched, currentId: () => currentId, platform, kata, attention, attentionRead: () => attentionRead, inbox: box, debug, probe, askKata, wentDown, linked, actor,
		retryHeld: ctx => state.hubOutage && main(ctx) ? serial(job => parentReady(job, ctx, true)).catch(debug) : Promise.resolve(),
		actorConfirmed: id => issues.confirmed(id), candidate, workspaceProject,
		refused: async (cwd, refusal) => {
			const held = state.refusal, next = await withInitName(NO_JOB, cwd, refusal);
			// A first plan under way stores its own choice in the refusal it holds: one that says the same is left in place.
			if (state.refusal === held && !state.plan.parent && !(held && held.project === next.project && held.named === next.named)) state.refusal = next;
		},
		teammate: ownTeammate, teammateImplicit: () => implicitTeammate() !== undefined, configuredRef, refGuardOn, executable: options.executable,
		executableSetting: options.executableSetting, debugFile: options.debugFile, get liveInbox() { return host.liveInbox; }, pluginVersion: options.pluginVersion, settingsReport: options.settingsReport });
	const { agentHooks, agentHook, startupProblem } = sessionView;
	const completion = createTicketCompletion(kata, () => ({ session: currentId, cwd: workingDir(), defaultProject: setting("KATA_DEFAULT_PROJECT") }), debug, platform);

	const nativeMirror = createNativeMirror({
		state, memory: () => mem, currentId: () => currentId, currentCtx: () => currentCtx, namespace, native: !!options.mirror, perEventProcess: !!options.perEventProcess, issuesTitled: content => loaded.filter(c => c.title === content && planHolds(c)).map(c => c.uid), wholeList: !!options.wholeList, wording, listName, advice, timers: platform, kata, debug, main, serial, bounded, now, persist, uiOf, wentDown,
		isLeadCall, delegates, leads, delegatedTask, closing, holdLinks, movePhases, followList, lastPhase, issues, plan, unassigned, entryRefusal, forkSource, noTest: docsOnly, probe,
		owedNotices, nativePlanSection, namedParentDue, namedParentNotices, claimWhy, claimNotice, hintedRef, saveSoon,
		readingOf, ticketOf: ticketRefOf, readItems,
	});

	const mcpRoute = createMcpRoute(delegates);
	// A call a host routes is also what its actor's close cites: the note for a test no one saw it run (see `adviseCall`).
	const mcp: McpRoute = { ...mcpRoute, route(ctx, tool, input, caller) { adviseCall(ctx as HostContext, { mcp: { tool, input } }, false); return mcpRoute.route(ctx, tool, input, caller); } };
	const route = createShellRoute({ shell, platform, namespace, transcript: transcriptOf, noTranscript: options.noTranscript, delegates: () => delegates,
		actor: (cwd, ref) => actor(NO_JOB, cwd, ref), localActor: issues.localActor, derivedAddress: () => box.derivedFor() });

	return {
		shell: { variableCommand: shell.variableCommand, route, runsKata: command => shell.commands(command).length > 0 || shell.variableCommand(command) !== undefined },
		mcp,
		session: {
			refreshPlan: async (ctx: HostContext) => {
				if (!await reloadPlan(ctx, "refresh")) return false;
				const hidden = [...refused];
				// With no parent the reload may have asked Kata nothing.
				if (!state.plan.parent && !await serial(async job => ["ok", "unbound"].includes((await askKata(job, state.plan.workspace)).kind))) return false;
				return hidden.length ? hidden : true;
			},
			view: sessionView.view,
			ready: sessionView.ready,
			async startupNotice(ctx, opts = {}) {
				if (!main(ctx) || startupChecked) return undefined;
				startupChecked = true;
				const id = sid(ctx) ?? "";
				const [problem, hooks] = await Promise.all([startupProblem(ctx.cwd), opts.hook ? agentHooks(ctx, opts.hook) : undefined]);
				if (opts.live && !opts.live()) return undefined;
				const found: StartupProblem | undefined = problem ?? (opts.hook && hooks && (["none", "attention", "outdated"].includes(hooks.contract.kind)) ? { kind: "hook", hook: hooks.contract, harness: opts.hook } : undefined);
				if (!found) return undefined;
				const text = opts.status === undefined ? startupText(found, options.executableSetting)
					: `${startupProblemText(found, options.executableSetting)}${opts.status ? ` For more, run ${opts.status}` : ""}`;
				const outage = found.kind === "notRun" || found.kind === "unreachable";
				// The session changed while Kata was asked. An outage is told per session, and the new session meets it itself; a release or hook problem
				// holds for the whole process, so the session now in front is told.
				const changed = (box.starting ?? currentId ?? id) !== id;
				if (changed && outage) return undefined;
				if (outage) { if (warnedFor === id) return text; warnedFor = id; }
				uiOf(changed && currentCtx ? currentCtx : ctx)?.notify?.(text, "warning");
				return text;
			},
			inbox: sessionView.inbox,
			agentHook,
			agentHooks,
			attendedRef,
			async nativeAttention(ctx, mode, call) {
				const ref = (call.ref ?? attendedRef(ctx))?.trim();
				if (!ref) return "skipped";
				const inherited = !!platform.env.get("KATA_SESSION_ID")?.trim();
				const args = ["agent-hook", "attention-native", call.harness, mode, "--session", call.session, ...call.hostPid && call.hostPid > 0 ? ["--host-pid", String(call.hostPid)] : [], "--ref", ref];
				const generation = call.generation ?? (call.launcher && !inherited ? call.launcher : undefined);
				try {
					await kata.run(NO_JOB, args, call.cwd ?? ctx.cwd, { timeout: Math.min(kataWait(mode === "start" ? LIMITS.attentionStartHookMs : LIMITS.attentionEndHookMs, setting("KATA_HTTP_TIMEOUT")), call.timeoutMs ?? Infinity), ...generation ? { env: { KATA_SESSION_ID: generation } } : {} });
					return "done";
				} catch (error) { logFailure("Kata attention skipped")(error); return outageOf(error) ? "failed" : "refused"; }
			},
			async fresh(ctx) {
				if (!main(ctx)) return;
				await serial(async () => { if (unsaid !== undefined && unsaid === sid(ctx)) { unsaid = undefined; ran.fresh(); } });
			},
			async start(ctx, begin = {}) {
				if (!main(ctx)) {
					if (begin.child !== undefined && !await probe(NO_JOB, begin.child)) return undefined;
					see(ctx);
					void Promise.resolve(begin.after).then(() => prefetch(ctx)).catch(debug);
					return lead();
				}
				see(ctx);
				// Before the bind, which may start attention on a parent.
				if (begin.attended) attention.takeOver(begin.attended);
				const explicit = configuredRef(), id = sid(ctx);
				const switching = box.begin(ctx, id, { prefetch: () => prefetch(ctx), bind: () => serial(job => enterSession(job, ctx, begin)) });
				// OMP snapshots the bash environment after this handler returns.
				await bounded(switching, explicit && attention.enabled && !attention.hookOwnsRef && id ? LIMITS.attentionStartMs : begin.wait);
				return lead();
			},
			timedClaims: () => claims.hand(currentId),
			adoptTimedClaims: saved => claims.adopt(saved),
			async restore(ctx) {
				see(ctx);
				await serial(job => bind(job, ctx, { restoreOnly: true }));
				return !mem.unqualified.size && !mem.moved;
			},
			// Not for a delegate, a local plan or a session the core does not hold. `abandon` aborted before the audit's turn in the queue comes skips it
			// (a call of the session is still running), and `started` is called when that turn comes.
			async leave(ctx, { abandon, started } = {}) {
				if (!main(ctx)) return;
				see(ctx);
				await serial(async job => {
					if (abandon?.aborted) return;
					started?.();
					await runBackground(job);
					if (!state.bound || state.plan.local || !currentId || sid(ctx) !== currentId) return;
					await endLead(job).catch(debug);
				});
			},
			// A branch switch reloads the host's settings first, so the live inbox follows the address they now give; a tree move stays in one session and only rebinds.
			async branch(ctx) { const lead = await rebind(ctx); if (main(ctx)) box.rejoin(ctx); return lead; },
			address: () => box.sessionAddress(),
			teammate: () => ownTeammate(),
			teammateImplicit: () => implicitTeammate() !== undefined,
			inboxReady: () => box.ready(),
			stopInbox: () => box.stop(),
			// A move within the session may leave the messages a live request was delivered in behind.
			tree: ctx => { box.forgetTold(); return rebind(ctx); },
			// `recipient`'s ledger (default: the session's own) sends its sections again, and so does the inbox section its polled reads delivered.
			forgetTold(recipient = LEAD_RECIPIENT) { box.forgetTold(); ledger.forget(recipient); },
			// Shared with the delegates' cores.
			ledger,
			input(text) { spoke = true; ledger.input(text); },
			// Nothing until the poll interval has passed since the last mark, then the section's text when it differs from what `recipient` was last given (an empty one says so).
			async inboxDue(ctx, recipient = LEAD_RECIPIENT) {
				const marks = ledger.inbox(recipient);
				if (marks.polledAt !== undefined && now() - marks.polledAt < box.inboxIntervalMs()) return { text: "", mark: () => undefined };
				// The read marks what the prompt would carry; only `mark`, once the host delivered it, may.
				const { delivered, at, polledAt } = marks, forgets = ledger.forgets(recipient);
				const { sections } = await this.beforePrompt(ctx, { contract: false });
				// A reset that landed during the read leaves the delivered mark forgotten.
				marks.delivered = forgets === ledger.forgets(recipient) ? delivered : undefined; marks.at = at; marks.polledAt = polledAt;
				const inbox = sections.inbox, inboxAt = sections.inboxAt;
				// What was delivered at another address is neither replaced nor cleared.
				const held = at === undefined || inboxAt === undefined || at === inboxAt ? marks.delivered : undefined;
				if (inbox === undefined || inbox === (held ?? "")) return { text: "", mark: () => ledger.polled(recipient) };
				return { text: !inbox ? INBOX_EMPTY : held ? inboxAgain(inbox, sections.inboxTold) : inbox, mark: () => ledger.polled(recipient, inbox, inboxAt) };
			},
			inboxOwed(recipient = LEAD_RECIPIENT) {
				const { polledAt } = ledger.inbox(recipient);
				return box.reads() && (polledAt === undefined || now() - polledAt >= box.inboxIntervalMs());
			},
			// A pending close, a delegate still to settle, or an automatic parent's close the last audit still means to make; a parent left open on purpose (flagged for a person) is not owed.
			owes: owing,
			// Exited delegates are handed back and due closes retried, with the wait `stop` has. For a host that wants no reminder: none is built, and none is counted.
			async settle(ctx, signal) {
				see(ctx);
				await settleTurn(ctx, signal);
			},
			stop(ctx, messages, stopping = {}) {
				see(ctx);
				return remind(messages, ctx, stopping);
			},
			// True while the host must keep what the session saved (see `holdsWork`): it ends again once the owed closes can be made.
			// `resumable: false` (a session that can never come back, such as a deleted one) keeps only what is owed.
			async end(ctx, { resumable = true } = {}) {
				await shutdown(ctx);
				// A bind that never restored the saved snapshot leaves it unread, not empty: what it holds is kept.
				if (resumable && main(ctx) && currentId !== undefined && !state.restored) return true;
				return resumable ? holdsWork(snapshotNow(), owing()) : owing();
			},
			shutdown,
			// The settlement timer is cleared and never armed again, so no drain starts on its own afterwards.
			halt: () => settlement.halt(),
			// `contract: false` leaves the contract to another extension; `inbox: false` says the host shows no inbox section, so none is read nor named; `plan: false` says the host will not send the plan section, so Kata is not read for it.
			async beforePrompt(ctx, prompt = {}) {
				see(ctx);
				const contract = prompt.contract !== false, wantsInbox = prompt.inbox !== false;
				// Queued before the reads, so that a derive they start runs after this bind has restored the session's saved state.
				const entering = main(ctx) && currentId !== sid(ctx) ? serial(job => enter(job, ctx)) : undefined;
				// A delegate cannot learn its assignment later, so its prompt waits for it (`after`) up to `LIMITS.delegateBindMs`. The
				// contract and inbox reads keep their usual budget; a slower read lands in the cache for the next turn.
				if (!main(ctx)) await bounded(Promise.resolve(prompt.after), LIMITS.delegateBindMs);
				const turnReads = contract || wantsInbox ? warmFor(ctx, wantsInbox, contract) : undefined;
				let fresh: boolean | undefined;
				const read = prompt.plan !== false && !options.mirror ? reloadPlan(ctx, "delegated")?.then(ok => { fresh = ok; }) : undefined;
				// Queued after that bind and the plan read, so it costs neither of them the wait below.
				const retrying = main(ctx) && attention.owed ? serial(async job => { if (!entering || !state.pending) await attention.retry(job); }) : undefined;
				await bounded(Promise.all([
					entering,
					retrying,
					main(ctx) && spoke && carriesEnd !== undefined && carriesEnd === currentId ? serial(job => reclaimEnded(job)) : undefined,
					turnReads?.done,
					read,
				]), main(ctx) ? LIMITS.boundMs : LIMITS.delegatePromptMs);
				const sections: PromptSections = turnReads ? box.sections(ctx, turnReads, { contract, inbox: wantsInbox }) : {};
				const agent = turnReads?.agent ?? (!main(ctx) && !turnReads ? delegates.agentOf(ctx) : undefined);
				// Known once the inbox read resolved it; a read still running leaves the line out.
				const briefing = agent ? delegates.briefing(ctx, { executable: options.executable, inbox: turnReads?.address() }) : undefined;
				if (briefing) sections.assignment = briefing;
				if (options.mirror) {
					sections.todoRules = wording.todoRules(main(ctx), delegates.assignment(ctx)?.leaveOpen);
					// Known only once this session's plan was read: a rebind still running, or a Kata that is down, leaves it out.
					sections.plan = nativePlanSection(ctx);
				}
				// A plan that had to be read and was not (the read failed or ran out) is not sent from memory, which a close elsewhere may have made stale.
				else if (!read || fresh) { const todo = todoSection(); if (todo) sections.todo = todo; }
				return { sections, lead: lead() };
			},
		},
		tools: {
			// A host that tells the model about the inbox in its own way (omp's message, which also announces a clear) records what it told here, so a result neither repeats it nor announces a clear twice.
			delivered: (ctx, inbox) => box.delivered(ctx, inbox),
			inbox(ctx, recipient) {
				kickVerdicts(ctx);
				// The note a delegate's close of an issue owes it (see `adviseCall`) rides with its tool result, after the inbox.
				return [box.toolNotice(ctx, recipient), takeAdvice(ctx)].filter(Boolean).join("\n") || undefined;
			},
			advise: (ctx, call) => adviseCall(ctx, call, false),
			async call(ctx, call = {}) {
				see(ctx);
				// A core that has entered no session, or whose bind of this session did not complete, binds first (a fresh one has nothing to restore); a call carrying another session's context never switches it. A bind that has not settled makes no parent for the child (as `recordParent`); the parent the bind finds is bound when it settles.
				if (call.startsChild && main(ctx)) await serial(async job => {
					const fresh = currentId === undefined;
					const entering = fresh || (currentId === sid(ctx) && !state.bound);
					if (entering) await enter(job, ctx).catch(error => { if (fresh) throw error; debug(error); });
					// A bind that just ran in this call has already made the Kata attempt; running its held step again would cost a second Kata timeout.
					else await parentReady(job, ctx);
					if (state.settled) await ensureParent(job, { delegated: true, claimed: true }, ctx);
				});
				return lead();
			},
			unfinished: session => [...new Set([...claimSteps].filter(step => step.session === session).map(step => step.event))],
			async result(ctx, event) {
				see(ctx);
				await observeToolResult(event, ctx);
				await learnResult(ctx, event);
				return lead();
			},
			async idle(ms) {
				// A bind still in the queue starts its sweep at its end: what runs beside the queue is read once the queue is through.
				const settled = async () => { await serial(runBackground); await Promise.all([labels.idle(), verdicts.idle(), box.idle(), ...sweeping]); };
				await bounded(settled(), ms);
			},
			async prsChecked(ms) { await bounded(serial(async () => undefined).then(() => Promise.all(sweeping)), ms); },
			learn: learnResult,
			unboundClaim(ctx) {
				if (!main(ctx) || sid(ctx) !== currentId || state.plan.local) return undefined;
				for (const note of mem.claimNotes.values()) {
					const why = claimWhy(note);
					if (!untoldClaim(note, why) || why === "fixed" || why === "kept") continue;
					const line = unboundClaimLine({ kind: "claim", ref: note.ref, parent: state.plan.parent, why, reason: note.reason }, wording);
					if (!line) return undefined;
					mem.toldClaims.add(toldKey(note.ref, why));
					note.told = true;
					return line;
				}
				return undefined;
			},
			async keptClaim(ctx, deadline) {
				const kept = await claimMoveLine(ctx, deadline);
				if (!main(ctx) || sid(ctx) !== currentId || !mem.unexpired.size) return kept;
				const lines = [...kept ? [kept] : [], ...[...mem.unexpired].map(expiryDroppedLine)];
				mem.unexpired.clear();
				return lines.join("\n");
			},
			// Before the command runs: the lead's own shell reply to a comment comes back from Kata with no teammate, as a user's does, and the inbox follower may read it before the result arrives,
			// so it is remembered now to keep it from being read as a verdict; a call the guard refuses never runs and is not remembered.
			refGuard: async (ctx, call, also, folders) => {
				const refused = await refGuard(ctx, call, also, folders);
				if (refused === undefined && leadCore && main(ctx) && "shell" in call && typeof call.shell.command === "string") for (const found of shell.call(call.shell.command, call.shell.cwd ?? ctx.cwd ?? platform.cwd()).calls) if (found.reply) verdicts.ownReply(found.reply, call.shell.command);
				return refused;
			},
			refs: ctx => ({ refs: [...knownRefs(ctx)], projects: [...touched.learnedProjects] }),
		},
		todo: {
			apply: (ctx, op, params, { within = NO_JOB, quiet = false, force = false } = {}) => execute({ ...params, op }, ctx, within, quiet, force),
			park: (ctx, task, { within }) => todoCall({ op: "park", task }, ctx, within).then(outcome => ({ ...outcome, view: view() })),
			tell: (ctx, key, line) => tellLead(key, line, ctx),
			section: todoSection,
			seen: content => {
				const task = state.plan.tasks.find(t => t.content === content && OPEN.has(t.status));
				return task ? touched.seen.line(windowKey(task)) : undefined;
			},
			batch,
			command,
			past: () => state.native.past,
			ticketRefs: (ctx, contents) => serial(async job => {
				await readItems(job, contents, ctx.cwd);
				return new Map(contents.flatMap(content => { const ref = ticketRefOf(job, content); return ref === undefined ? [] : [[content, ref] as const]; }));
			}, { ctx }),
			once: key => mem.lead.once(key),
			mirror: nativeMirror.mirror,
			recovery: nativeMirror.recovery,
			mirrorFailed: nativeMirror.mirrorFailed,
			result: nativeMirror.todoResult,
			view: viewNotice,
			urlOf: ref => [...state.plan.tasks, ...state.named].find(t => (t.ticket ?? t.ref) === ref)?.url,
			listRefusal: nativeMirror.listRefusal,
			listed: nativeMirror.listed,
			async remind(ctx, todos) {
				if (!main(ctx) || currentId !== sid(ctx) || state.plan.local) return undefined;
				await bounded(reloadPlan(ctx, "always") ?? Promise.resolve(true));
				const rows = todos.filter(todo => todo.status === "pending" || todo.status === "in_progress").flatMap(todo => {
					const task = state.plan.tasks.find(t => t.content === todo.content && OPEN.has(t.status));
					return task && !task.asks && leads(task) && !closing(task.ref) && (todo.status === "in_progress" || !waitsOn(rowOf(task), true)) ? [{ ...itemRow(todo.content, task.ticket ?? task.ref, !!task.ticket), ticket: !!task.ticket }] : [];
				});
				return rows.length ? reminderRefs(rows) : undefined;
			},
			reminder: ctx => {
				if (!main(ctx) || currentId !== sid(ctx)) return undefined;
				const refs = new Map<string, string | undefined>(), tickets = new Set<string>();
				// An open task's ref wins over a closed one's that shares its text; a local plan's tasks have no Kata ref.
				for (const task of state.plan.tasks) {
					if (refs.has(task.content) && !OPEN.has(task.status)) continue;
					refs.set(task.content, task.ticket ?? (state.plan.local ? undefined : task.ref));
					if (task.ticket) tickets.add(task.content); else tickets.delete(task.content);
				}
				return { ...state.plan.parent && !state.plan.local && { parent: state.plan.parent }, refs, tickets };
			},
		},
		delegates,
		child: {
			parent: childParent,
			pin: (ref, workspace) => kata.pin(NO_JOB, ref, workspace),
			inbox: async (teammate, cwd, ref) => `${await actor(NO_JOB, cwd, ref)}/${teammate}`,
			bind: async ctx => { if (currentId !== sid(ctx)) await bounded(serial(job => bind(job, ctx)), LIMITS.delegateBindMs); },
		},
		offerTickets: completion.offer,
		suggestTickets: completion.suggest,
	};
}

