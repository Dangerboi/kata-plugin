// Generated from core/kata-core.ts; edit there.
import { decidePlanParent, explicitParent, isExplicitParent, namesPlanParent, type ParentSources, type SavedParent } from "./plan-parent";
import { createRefLearning, type Known, type ToolResult } from "./ref-learning";
import type { ChildLead, KataCore, Lead, Leaving, PlanView, PromptSections, ShutdownReason, StartOptions, StopOptions, TodoResult } from "./core-api";
import { createSessionView } from "./session-view";
import { createOwedNotices } from "./delegate-notices";
import { createLeadVerdicts } from "./lead-verdicts";
import { createSessionInbox, INBOX_EMPTY } from "./session-inbox";
import { createLedger, LEAD_RECIPIENT, type Ledger } from "./session-ledger";
import { countInbox, createInboxFollower, createInboxSignals, createReplyStore, inboxRequests, knownProjectHead, projectHead, replyLookups, slotKey, trustedInbox, type InboxFollower, type InboxSignals, type LiveInbox } from "./inbox";
import { createDelegates, type Delegates, type DelegateAssignment, type DelegateHost, type DelegateStore, type RunPlugin } from "./delegates";
import { FINAL, type SavedDelegate } from "./delegate-record";
import { passingRuns } from "./seen";
import { createHeldCloses, LEAD, type HeldClose } from "./held-close";
import { autoParentCloses, createSettlement, MAX_FAILURES, openChildren, type PendingClose, type SettlementSnapshot, type TaskClose } from "./settlement";
import { createKata, isKataCode, isUnusable, kataErrorOf, KataError, locateDaemon, NO_JOB, outageKindOf, outageOf, reasonOf, type Job } from "./kata-cli";
import { closeEnv, debugFileOf, debugTo, messageOf, switchValue, waitAtMost, type CoreEnvName, type Exec, type OwnerGuard, type PathOps, type Platform, type Timers } from "./platform";
import { executableSettingOf, HOST_FACTS, inboxPollMs, settingByName, varsOf, type HostFacts, type HostSettings } from "./settings";
import { canonicalNew, canonicalPath } from "./canonical-path";
import { ChildrenHeld, ClosePending, newCall, newMemory, newShell, newState, type Call, type ClaimNote, type Memory } from "./engine-state";
import { createIssueGuard, OwnershipRefused } from "./issue-guard";
import { sweepParked, type ParkedSweepDeps } from "./parked-prs";
import { branchSnapshot, decodeSnapshot, onBranch, encodeFinished, encodeSnapshot, finishedEntry, finishedWritten, holdsWork, parentEntry, savedDelegates, savedParent, snapshotEntry, type ParentEntry, type Snapshot } from "./saved-state";
import { PLAN_COMMANDS, TODO_COMMANDS, TODO_OPS, todoInputProblem } from "./todo-tool";
import { createTicketCompletion } from "./autocomplete";
import { mcpBlocks, mcpOutcome, mcpToolCommands, mcpVerb, type McpOutcome } from "./mcp";
import { delegateCommand } from "./delegate-context";
import { kataShell, type KataCall } from "./shell";
import { createShellRoute } from "./shell-route";
import { isShellTool, quote, quoteIfNeeded } from "./shell-lex";
import { attachmentEvidence, delegateKeys, citedClose, CLAIM_EXPIRED, closedTaskStatus, digest, docbankSelector, doneCloseArgs, evidenceValue, hasLabel, isSessionAddress, heldBySession, hasAutoParentMark, heldMessage, isAutomaticParent, itemTicket, leadArchiveId, META, NEEDS_REVIEW, NO_PROOF_REASONS, nextRevision, outputRefs, parkedPr, PLAN_LABEL, PROOF_MIN, proofMessage, proofProblem, reviewLabelArgs, SESSION_KEY, sessionParentKeys, shownEvidence, slug, sweepMarked, tasksOf, teammateOf, textOf, TITLE_MAX, webUrl, NAMELESS_PLAN_TITLE, delegateEntry, delegateLabel, delegatesTitle, ownWriteLanded, type Binding, type Change, type KataIssue, type KataShow, type OwnedOptions, type Plan, type Task, type Who } from "./model";
import { OPEN, WORKING, isRecord, type Status } from "./status";
import { FULL_ID_REF, hasRef, projectOf, qualify, QUALIFIED_REF_ONLY, qualifiedRef, qualifiedRefs, SHORT_ID_ONLY, sameRef } from "./refs";
import { afterLanded, createNativeMirror, nativeOpen, savedNative, UnresolvedItem, type NativePhase, type Unresolved } from "./native-mirror";
import { createAttention, type AttentionDecision, type ParentStart } from "./attention";
import { createLabels } from "./agentsview";
import { kataWait, LIMITS } from "./limits";
import { expandHome, findKataToml, projectOfToml, readKataToml } from "./kata-toml";
import { closeCommand, delegatedMark, delegatedMessage, escapeMarkup, leftPlan, listedName, MARK, nativePlanText, ownership, phasesOf, reminderText, render, startsWithRef, todoSectionText, whyDropped, withRef, RULES, TODO_PARAMS, TODO_WORDING, lookalikeLine, LOOKALIKES_NAMED, todoNoticeLine, unboundClaimLine, REFS_PENDING, itemRow, reminderRefs, wontfixCommand, citedLine, WONTFIX_DEFERRED_OPTION, WONTFIX_OPTION, workFolderLine, delegateFolderLine, heldStuckLine, heldStuckNote, noSessionIdLine, parentDeletedLine, changedBeforeRestartLine, EMPTY_DOCBANK, docbankRaceLine, ticketClosedLine, itemNotCreatedLine, unresolvableRefLine, ticketBlockedByChildrenLine, ticketRetriesLine, severalActiveLine, NAME_THE_TASK, INIT_REF_AND_WORKSPACE, WORKSPACE_NEEDS_KATA, noKataTomlLine, explicitParentKeepsLine, closeDroppedLine, initDelegatedLine, leavesOutHeldLine, leavesOutOpenLine, BODY_NO_AUTO_PARENT, BODY_WITH_REF, BODY_SEVERAL_ITEMS, BODY_TICKET_ITEM, replayFailedLine, initTakeoverLine, BLANK_NAMES, WORKSPACE_TICKETS_ONLY, workspaceLeavesOpenLine, refConflictLine, noPlanYetLine, ambiguousLocalLine, IDENTITY_CHANGED, mergedHeldLine, mergedDelayedLine, mergedTicketOpenLine, mergedClosedLine, ticketDropCitedLine, assignedIssueLine, gaveUpLine, dropRefusedLine, doneHeldLine, type ClaimWhy, type ToolAdvice, type ToolWording, type TodoNotice } from "./wording";
import { forkSourceOf, sessionIdOf as sid, type HostContext, type SavedEntry } from "./host-types";
import { hookText, readAgentHooks, type AgentHook, type AgentHooks } from "./agent-hook";
import { startupText, supplies, type InboxView, type Outage, type SessionView, type StartupProblem, type ViewOptions } from "./session-status";

// Canonical shared source. scripts/vendor-core.ts copies it, and the core modules it imports, into each self-contained
// plugin; host adapters own their event/schema/identity APIs.

// The host's callbacks get the context back as the host passed it, so they see their own type.
interface CoreHost {
	platform: Platform;
	detached?(file: string, args: string[], options: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }): void;
	// Timers the event's context owns, preferred over the platform's: omp's are contained in the session and cleared at its shutdown.
	contextTimers?(ctx: any): Timers | undefined;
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
	getSessionName?(): string | undefined;
	// Whether the context is the main session's. Default: a context with an `agent` is a delegate's (the convention of `hostContext`).
	isMain?(ctx: any): boolean;
	allowUI?(ctx: any): boolean;
	delegateStore: DelegateStore;
	// Present: the main session follows its session inbox live (the host spawns the event stream and delivers each request as an aside).
	// Absent: the inbox is read once per turn.
	liveInbox?: LiveInbox;
}
// A job queued from inside a batch joins it: it runs after the batch's earlier jobs, in the batch's place in the queue
// and with its Kata reads. It ends once the batch's function and every job queued inside it have ended.
type Batch = { open: boolean; tail: Promise<unknown> };
type QueuedJob = Job & { readonly batch?: Batch };

interface CoreOptions {
	// The host's settings: its id, which is the namespace of everything the core saves and writes to Kata, and everything the registry derives from it (executable, the variables a shell command may name it by, debug file, environment lookup, status report) and the host table (`HOST_FACTS`).
	settings: HostSettings;
	// Start the contract and inbox reads at session start, not at the first prompt (a host whose context another extension may supply waits for the prompt).
	prefetch?: boolean;
	// The progress widget's content for the plan. Absent: a summary line. false: no widget, because the host's own list shows the plan (every host that mirrors).
	widget?: false | ((view: PlanView) => unknown);
	// false: the core never starts a pending task on its own after a change, because the host's own list says what is in progress (OpenCode and every host that mirrors).
	autoStart?: boolean;
	// "shutdown": the automatic parent closes only when the lead's session ends (a shutdown of kind `end`), never in a turn's settle or a drain. Default "drain".
	closeParent?: "drain" | "shutdown";
	// true once the host's cleanup deadline has passed: no Kata call starts after that (one already running may still land), so every caller sees a Kata that is not reachable and keeps its work saved.
	abandoned?(): boolean;
	// How the host's todo tool is named and used, for the advice in the core's messages. Default: the `todo` tool's (TODO_WORDING).
	wording?: ToolWording;
	// true: the host's own todo list is mirrored into Kata (`todo.mirror`), and `todo.listRefusal` refuses what Kata's rules forbid. The plan follows that
	// list, so a prompt carries the rules and the plan section from the mirror even before a plan exists, no plan is reloaded before it, and the mirror's
	// memory is saved and resumed with the branch. Set by omp, Codex, Antigravity and Hermes.
	mirror?: true;
	// false: no `gh` sweep of parked PRs at the start of a session (it needs `host.background`, which only Claude Code supplies, and a mirror host has no such start). Set by every host that mirrors.
	parkedSweep?: false;
	// false: the host's list has no blocked status, so a plan replayed from a Kata outage flags a task it cannot close for review instead of blocking it, and a refused done
	// says to keep the PR open instead of blocking. Set by every host that mirrors.
	blockedStatus?: false;
	// false: the passing runs of the lead's shell calls are not recorded as evidence for a refused done, because the host's todo takes no evidence. Set by every host that mirrors.
	recordRuns?: false;
	// true: any entry may find a new main session first (a mirrored list, a guarded call, `/todo ref`, a prompt), so each one starts the session switch that `session.start` otherwise starts. Set by every host that mirrors:
	// omp may deliver any of them before `session_start`, and the others run each event in a process of its own.
	entersEarly?: true;
	// The core's clock, in milliseconds since the epoch: task stamps, the claim-drop margin and the turn's settle deadline read it, as do settlement and delegates. Default: the system clock.
	clock?: () => number;
	// The host's own metadata on its delegates' issues: observed run state and parent agent. Default: none.
	delegateHost?: DelegateHost;
	// The host's run plug-in (Claude Code's Workflow runs, `core/workflow-runs.ts`). Absent: no agent belongs to a run, as on every other host.
	workflow?: RunPlugin;
	// Whether this session may derive an inbox address, besides the host's `sessionInbox` setting being on (pi: only a main session that is not shared). Absent: it may.
	sessionInbox?(): boolean;
}

// The options as the buildCore reads them: the host's given options, and what its id and settings derive.
function resolved(given: CoreOptions) {
	const { settings } = given, host = settings.host, facts: HostFacts = HOST_FACTS[host];
	const switched = !!settingByName("sessionInbox")!.hosts[host];
	return {
		...given,
		namespace: host,
		executable: settings.executable,
		executableVars: varsOf(settingByName("executable")!, host),
		executableSetting: executableSettingOf(host),
		debugFile: settings.debugFile,
		env: (name: CoreEnvName) => settings.env(name),
		settingsReport: () => settings.report(),
		attentionHarness: facts.attentionHarness,
		noTranscript: !!facts.noTranscript,
		sessionInbox: (): string | undefined => facts.inboxPrefix && (!switched || settings.on("sessionInbox")) && (given.sessionInbox?.() ?? true) ? facts.inboxPrefix : undefined,
	};
}

// A folder a plan is made in at the agent's request, and the project its `.kata.toml` names.
type PlanFolder = { folder: string; project: string };

// The workspace name Kata would infer, read from the project_not_initialized
// error's structured data: the project it names, else its alias ("local://" and
// ".git" dropped, last segment kept), else the folder.
function inferredName(path: PathOps, data: Record<string, unknown> | undefined, cwd: string): string {
	const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
	const alias = text(data?.alias)?.replace(/^local:\/\//, "").replace(/\/+$/, "").split("/").pop();
	return slug((text(data?.project) ?? alias ?? path.basename(path.resolve(cwd))).replace(/\.git$/, ""), true) ?? slug(path.basename(path.resolve(cwd)), true) ?? "workspace";
}

const itemKey = (item: { phase: string; content: string }) => `${item.phase}\u0000${item.content}`;


const needsParent = (contents: string[]) => contents.some(content => !itemTicket(content));
// The refs a task created in `phase` waits on: the open plain tasks of the nearest earlier phase that has one. Phases run in first-seen
// order and a phase `tasks` does not hold yet follows them all. A ticket item is never a blocker (it is no plain task of this plan).
function blockersFor(phase: string, tasks: Task[]): string[] {
	const phases = phasesOf(tasks);
	const at = phases.findIndex(p => p.name === phase);
	for (let i = (at < 0 ? phases.length : at) - 1; i >= 0; i--) {
		const open = phases[i]!.tasks.filter(t => !t.ticket && OPEN.has(t.status) && !t.waiting);
		if (open.length) return open.map(t => t.ref);
	}
	return [];
}


// What Kata's output says of a claim it refused.
const DENIED_CLAIM = /already_claimed|not_found/;

// A delegate's core: the same host and options, but never main and saving nothing. Its store lists no records, because its lead's core owes, saves and
// settles them: what it asks of the store is its own record (`get`, `of`), which it writes through the lead's.
function delegateHost(host: CoreHost, id: string): CoreHost {
	const lead = host.delegateStore;
	return { ...host, isMain: () => false, appendEntry: () => {},
		delegateStore: { records: () => [], get: key => key === id ? lead.get(key) : undefined, put: record => lead.put(record), of: ctx => { const own = lead.of(ctx); return own?.id === id ? own : lead.get(id); } } };
}

export function createKataCore(host: CoreHost, options: CoreOptions): KataCore {
	return assemble(host, options, createInboxSignals(), createLedger(() => (options.clock ?? Date.now)()));
}

// A core and the cores of the delegates it serves, which share its inbox signals and its ledger of what the model holds.
function assemble(host: CoreHost, options: CoreOptions, signals: InboxSignals, ledger: Ledger): KataCore {
	const delegateCores = new Map<string, KataCore>();
	return {
		...buildCore(host, options, () => delegateCores.clear(), signals, ledger),
		delegate(id) {
			let known = delegateCores.get(id);
			if (!known) delegateCores.set(id, known = assemble(delegateHost(host, id), options, signals, ledger));
			return known;
		},
	};
}

// `newSession` runs after the host's `switched`, when a bind makes a different session the core's.
function buildCore(host: CoreHost, given: CoreOptions, newSession: () => void, signals: InboxSignals, ledger: Ledger): Omit<KataCore, "delegate"> {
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
	const saveParent = (entry: ParentEntry) => host.appendEntry(parentEntry(namespace), entry);
	const SNAPSHOT_ENTRY = snapshotEntry(namespace);
	const keys = sessionParentKeys(namespace);
	const WIDGET = `${namespace}-kata`;
	const main = (ctx: HostContext | undefined) => host.isMain?.(ctx) ?? !ctx?.agent;
	const setting = (name: CoreEnvName) => options.env?.(name) ?? platform.env.get(name);
	const agentsviewOn = () => switchValue(setting("KATA_AGENTSVIEW_LABELS")) !== false;
	const refGuardOn = () => switchValue(setting("KATA_REF_GUARD")) !== false;
	// A leading `~/` is expanded here: omp's stored setting reaches no shell. A relative value stays relative, for Kata to resolve against the folder.
	const contractSourceSetting = () => { const value = setting("KATA_CONTRACT_SOURCE")?.trim(); return value ? home(value) : undefined; };
	const now = options.clock ?? (() => Date.now());
	const uiOf = (ctx: HostContext | undefined) => main(ctx) && host.allowUI?.(ctx) !== false ? ctx?.ui : undefined;
	const state = newState(path.resolve(platform.cwd()));
	let mem = newMemory(), touched = newShell();
	let queue: Promise<unknown> = Promise.resolve();
	let warnedFor: string | undefined;
	let startupChecked = false;
	let currentId: string | undefined;
	// The one way a feature queues a one-time line for the lead's next todo result (see `./lead-notices`): for the current session's lead only, and none while its plan is local.
	// `ctx`: the call it comes from, when there is one; a delegate's or another session's tells nothing. `keep`: the line is queued whatever the plan is, for an event whose cursor
	// has moved on (a verdict), so nothing else would tell the lead. `on`: the session's memory the line is queued in. `repeat`: each event is news, so the line is told again
	// whatever its key told before.
	let repeats = 0;
	const tellLead = (key: string, line: string, ctx?: HostContext, { keep = false, repeat = false, on = mem }: { keep?: boolean; repeat?: boolean; on?: Memory } = {}): void => {
		if ((!ctx || main(ctx) && sid(ctx) === currentId) && (keep || !state.plan.local)) on.lead.push({ key: repeat ? `${key}:${now()}:${++repeats}` : key, line });
	};
	// The automatic parents this core created or bound since it started: the only closed ones a rebind may bind again. Forks in this core share it.
	const boundHere = new Set<string>();
	// The session a lead's writes mark plan tasks with. A delegate never marks: its issue is held through the delegate keys.
	const markingSession = (job: Job) => isLeadCall(job) && currentId ? currentId : undefined;
	const configuredRef = () => setting("KATA_REF");

	const autoStart = options.autoStart !== false;
	const ownTeammate = () => state.sessionTeammate ?? setting("KATA_TEAMMATE") ?? "";
	// A ticket item's ticket keeps the actor and teammate rule alone: it is not this plan's task, whoever's plan holds it.
	const TICKET: Who = { ticket: true };
	const agentKey = (ctx: HostContext) => JSON.stringify([ctx?.agent?.kind, ctx?.agent?.id]);
	let currentCtx: HostContext | undefined;
	// Whether the work at hand is the lead's: the context of the todo call its job serves says so (another identity's event can
	// move currentCtx while the call awaits), else the latest context seen.
	const isLeadCall = (job: Job) => main(job.ctx ?? currentCtx);
	const labels = createLabels({ run: (...args) => (host.background ?? host.exec)(...args), enabled: agentsviewOn, debug, cwd: () => platform.cwd() });
	// Labels the lead's own session with `ref`: the plan parent it adopts or binds and the tickets it closes itself (a shell or MCP close, or a ticket
	// item's last done). Never a plan task, nor a close the plugin makes on its own (the PR sweep, the settlement). A delegate's own
	// session is labelled by the delegates (a delegate never labels the lead's).
	const labelLead = (ref: string | undefined, ctx: HostContext | undefined = currentCtx) => { const id = sid(ctx); if (id && main(ctx)) labels.request(leadArchiveId(namespace, id), ref); };
	const isPlanTask = (ref: string) => state.plan.tasks.some(t => !t.ticket && t.ref === ref);
	// Every Kata close the plugin runs records the session that made it, on every host.
	const transcriptOf = (ctx: HostContext | undefined) => host.transcript ? host.transcript(ctx) : sid(ctx);
	const exec: Exec = (file, args, run) => {
		const pair = closeEnv(platform.env, args, namespace, options.noTranscript ? undefined : transcriptOf(run.ctx));
		return host.exec(file, args, pair ? { ...run, env: { ...pair, ...run.env } } : run);
	};
	const kata = createKata({ path, exec, executable: options.executable, teammate: () => state.sessionTeammate, ctx: () => currentCtx, session: () => currentId, debug, abandoned: options.abandoned });
	// What the engine's helper modules ask of the delegates before they exist.
	const late: Pick<Delegates, "assignment" | "agentOf" | "refs" | "roster" | "finding"> = {
		assignment: ctx => delegates.assignment(ctx), agentOf: ctx => delegates.agentOf(ctx), refs: (purpose, ctx) => delegates.refs(purpose, ctx),
		roster: lead => delegates.roster(lead), finding: uid => delegates.finding(uid),
	};
	const issues = createIssueGuard({ kata, exec, path, debug, now, setting, retryTakeover: wording.retryTakeover,
		session: () => ({ id: currentId, down: state.scope === "down", parent: state.plan.parent, ownSessions: state.ownSessions, teammate: ownTeammate() }),
		isLead: isLeadCall, delegates: () => delegates });
	const { actor, whoami, work, owned, dropExpiry, recoverClaim, clearExpiryFlag, markReview, flagForReview } = issues;
	const shell = kataShell({ basename: file => path.basename(file), executable: options.executable, vars: options.executableVars });
	const learning = createRefLearning({ state, memory: () => mem, touched: () => touched, currentId: () => currentId, platform, shell, records: options.recordRuns !== false, wording, delegates: late,
		configuredRef, refGuardOn, home, main, bounded, debug, tellLead: (key, line) => tellLead(key, line) });
	const { knownRefs, workspaceProject, callFolder, shellInvocation, failedResult, mcpCalls, learn, refGuard } = learning;
	const box = createSessionInbox({ state, currentId: () => currentId, currentCtx: () => currentCtx, platform, kata, debug, setting, main, serial, bounded, uiOf, probe, actor, whoami, wentDown, tellLead,
		assignment: ctx => delegates.assignment(ctx), delegateAgent: ctx => delegates.agentOf(ctx), sessionInbox: () => options.sessionInbox?.(), get liveInbox() { return host.liveInbox; }, home, executable: options.executable,
		signals, askKata, pollVerdicts: poll => verdicts.poll(poll) });
	const verdicts = createLeadVerdicts({ now, intervalMs: () => box.inboxIntervalMs(), kata, debug, currentId: () => currentId, memory: () => mem, workingDir: () => workingDir(), actor, delegates: late, leadTeammate: ownTeammate,
		tell: (key, line, on) => tellLead(key, line, undefined, { keep: true, on }), setTimer: (fire, ms) => platform.setTimer(fire, ms), clearTimer: handle => platform.clearTimer(handle),
		deliverLive: (text, report) => { if (!box.following || !host.liveInbox) return false; box.deliverLive(host.liveInbox, text, report); return true; } });
	// A main session's verdict read, started in the background when a prompt or a tool result finds one due.
	const kickVerdicts = (ctx: HostContext) => { if (main(ctx) && sid(ctx) === currentId) void verdicts.poll(); };
	// The timer is omp's ctx timer (contained, cleared on session_shutdown) when the host has one; pi has none.
	const held = createHeldCloses({
		namespace,
		identityKeys: [delegateKeys(namespace).name, ...options.workflow?.identityKeys(namespace) ?? []],
		isChild: ref => delegates.isChild(ref),
		agentHolds: ref => delegates.holds(ref),
		flag: (job, ref, cwd, key, body) => flagForReview(job, { ref }, key, body, cwd),
		tell: (key, line) => tellLead(key, line, undefined, { keep: true, repeat: true }),
		stuckNote: heldStuckNote, stuckLine: heldStuckLine,
	});
	const settlement = createSettlement({
		namespace, kata, owned, held,
		clock: now,
		timer(fire, ms) {
			const timers = host.contextTimers?.(currentCtx) ?? platform;
			const handle = timers.setTimer(fire, ms);
			return () => timers.clearTimer(handle);
		},
		due: () => { void serial(drain).catch(debug); },
		delegatesRunning: () => delegates.running(),
		itemsOpen: ticket => state.named.some(t => t.ticket === ticket && OPEN.has(t.status)),
		heldDropped: dropHeld,
		performTask, performTicket: (job, ticket, request) => owned(job, ticket, request.cwd, { mayClaim: "check", who: TICKET }).then(decision => closeWith(job, ticket, decision, request)),
		performHeld: (job, ref, hold) => closeHeld(job, ref, hold),
		flag: flagDropped, debug,
	});
	const workingDir = () => path.resolve(currentCtx?.cwd ?? platform.cwd());
	const nextStamp = () => (state.stamp = Math.max(now(), state.stamp + 1));
	const withNamed = (base: Task[]) => state.named.length ? [...base.filter(t => !t.ticket), ...state.named].sort((a, b) => (a.at || 0) - (b.at || 0)) : base;
	const delegates = createDelegates({
		namespace, host: options.delegateHost ?? {}, wording, store: host.delegateStore, persist, kata, serial, sessionId: () => currentId, cwd: workingDir, teammate: ownTeammate,
		...(options.workflow ? { workflow: options.workflow } : {}),
		isLead: ctx => main(ctx as HostContext) && sid(ctx as HostContext) === currentId,
		guard: { actor, owned, work, clearExpiryFlag, close: (job, args, cwd) => settlement.close(job, args, cwd) },
		notices: {
			tell: (key, line, lead, keep = false) => { if (!lead || lead === currentId) tellLead(key, line, undefined, { keep }); },
			once: key => mem.lead.once(key), toldKey: key => mem.lead.has(key), markTold: key => mem.lead.told(key), dropped: dropHeld,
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
				// A child of that title that is closed or was removed is never brought back: the caller runs its agent untracked with it as context.
				const wanted = item.title.trim().toLowerCase();
				const gone = item.distinct ? undefined : loaded.find(c => typeof c.metadata?.[META.phase] === "string" && c.title.trim().toLowerCase() === wanted && (c.status === "closed" || c.metadata?.[META.removed] === true));
				if (gone) return { ref: qualifiedRef(gone, state.plan.parent!), fresh: false, gone: gone.metadata?.[META.removed] === true ? "removed" : "closed" };
				let out: { ref: string; fresh: boolean; gone?: "closed" | "removed" } | undefined;
				// No blockers: the agent works the item now, not after an earlier phase.
				// A step after the create that fails (a lookalike read, the plan reload) must not lose the item the create made: its ref is returned,
				// so the spawn counts it as made, and the next plan read shows it.
				try {
					await create(job, { phase, content: item.title, cwd, pool: [], keyed: `${namespace}-kata:${digest(state.plan.parent!, "spawn", item.key, item.title)}`, made: (ref, fresh, issue) => { out = { ref, fresh, gone: issue.metadata?.[META.removed] === true ? "removed" : issue.status === "closed" ? "closed" : undefined }; } });
					await load(job, cwd);
				} catch (error) {
					if (!out) throw error;
					debug(error);
				}
				return out!;
			},
			// A Workflow agent that shares an item another agent of its run holds works an issue of its own under it: a plain child, no plan item, so the plan never lists it.
			async appendChild(job, child) {
				const args = [...(child.withoutParent ? [] : ["--parent", child.parent]), "--project", projectOf(child.parent), "--body", child.body, ...(child.run === undefined ? [] : ["--meta", `${delegateKeys(namespace).run}=${child.run}`]), "--", child.title];
				const created = await keyedCreate(job, child.key, args, child.workspace);
				if ("deleted" in created) return { deleted: created.error };
				return { ref: created.ref };
			},
			async recordParent(job) {
				// A local plan replays into its own parent first; a parent made now would orphan its tasks.
				if (state.plan.local || !currentCtx || !main(currentCtx)) return undefined;
				if (!state.plan.parent) await ensureParent(job, { delegated: true, claimed: true }, currentCtx);
				return state.plan.parent && !state.plan.local ? { parent: state.plan.parent, workspace: state.plan.workspace } : undefined;
			},
			describeParent: (job, where, delegate) => describeParent(job, where, delegate),
		},
		held,
		// A delegate that begins arms the verdict cursor (see `./verdicts`), so a verdict on its comments is never missed.
		began: () => verdicts.arm(),
		inFolder: delegate => learning.noteDelegateFolder(delegate),
		debug, label: labels.request,
		clock: now,
		httpTimeout: () => setting("KATA_HTTP_TIMEOUT"),
	});
	// The snapshot holds the unfinished delegates; a finished one is saved in its own entry (see `finishedEntry`).
	const snapshotNow = (records = delegates.saved()): Snapshot => encodeSnapshot({ sessionId: currentId ?? "", ownSessions: state.ownSessions, plan: state.plan, named: state.named, deletedParent: state.deletedParent, planned: mem.planned,
		settlement: settlement.snapshot(), delegates: records.filter(r => !FINAL.has(r.state)), lead: mem.lead.saved(), verdicts: mem.verdictCursor, native: savedNative(state.native) });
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

	// Serialize every plan mutation: tool calls, /todo, session reloads and delegate events. Each job is one Kata operation
	// (see kata.operation) and gets the job its code passes on to every Kata call and every job it queues. `within`: the job
	// of the code that queues this one. It lends its context, and when it is a batch's job that is still open, this one joins
	// the batch: it runs after the batch's earlier jobs, in the batch's place in the queue and with its Kata reads. A job that
	// holds the batch's job after the batch ended (a timer, a callback) queues as usual.
	function serial<T>(fn: (job: Job) => Promise<T>, within: QueuedJob = NO_JOB): Promise<T> {
		const joined = within.batch?.open ? within.batch : undefined;
		const run = joined ? joined.tail.then(() => fn(within)) : queue.then(() => kata.operation({ ctx: within.ctx }, fn));
		const settled = run.catch(() => undefined);
		if (joined) joined.tail = settled; else queue = settled;
		return run;
	}
	// One job that keeps its place in the queue while `fn` queues further jobs, through the job it is given (see todo.batch). It
	// ends once `fn` and every job queued inside it have ended: one nothing waited for (a bind's background restore) still
	// belongs to it.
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

	// The plan parent's child row for an open task, when the plan's read of it is still current: its ownership check needs no `kata show` of its
	// own, and the first `--if-match` write after it fails with `revision_conflict` if the task changed since the parent was read.
	function loadedRow(task: Task): KataIssue | undefined {
		if (!state.plan.parent || task.ticket) return undefined;
		const row = loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref);
		return row?.status === "open" && row.revision === task.revision ? row : undefined;
	}


	// -------------------------------------------------------------- plan state

	async function showParent(job: Job, parent: string, cwd: string): Promise<KataShow> {
		const shown = await kata.show(job, parent, cwd);
		const children = shown.children ?? [];
		if (!shown.issue || !Array.isArray(children) || children.some(c => !c || typeof c.title !== "string" || typeof c.short_id !== "string")) {
			throw new Error("kata show returned an invalid issue or children response");
		}
		return shown;
	}

	// `kata move` keeps old refs resolving but the issue and its open children now
	// live in another project. Follow the parent: the saved binding, child
	// creation, delegate context and the pi marker all derive the project from it.
	async function rehome(job: Job, shown: KataShow, old: string, cwd: string): Promise<void> {
		let current: string;
		try { current = await kata.qualify(job, shown.issue, cwd); }
		catch (error) { debug(error); return; }
		if (current === old || state.plan.parent !== old) return;
		settlement.renamePlan(old, current);
		state.plan.parent = current;
		state.aliases.add(old);
		if (mem.ownerChecked === old) mem.ownerChecked = current;
		saveParent({ parent: current, workspace: state.plan.workspace, sessionId: state.plan.sessionId, auto: state.plan.auto, label: state.plan.label });
	}

	// The phase an item with none goes in: the plan's last, leaving out the phases Workflow runs made for their agents' items.
	const runMade = (t: Pick<Task, "phase">) => !!options.workflow?.owns(t.phase);
	const defaultPhase = () => [...state.plan.tasks].reverse().find(t => !runMade(t))?.phase ?? "Tasks";
	const planTasks = (children: KataIssue[], parent: string) => tasksOf(children.filter(c => typeof c?.metadata?.[META.phase] === "string" && c.metadata[META.removed] !== true), parent, {
		delegated: c => delegates.heldBy(c.metadata) && teammateOf(c) !== ownTeammate(),
		holder: c => heldBySession(c, state.ownSessions),
	});

	function closeNamed(ticket: string, shown: KataIssue) {
		for (const task of state.named) if (task.ticket === ticket && OPEN.has(task.status)) { task.status = closedTaskStatus(shown.closed_reason); task.blocker = undefined; }
	}

	// Take the settle's issue as a plan read would, without another Kata call.
	// The patch runs in the settle's serial job and needs no queue slot.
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

	// Whether a closed issue's owner and teammate are this session's; `heldOk`: a teammate that a delegate's keys explain (the lead's return) passes.
	async function ours(job: Job, ref: string, cwd: string, issue: KataIssue, heldOk = false): Promise<boolean> {
		const teammate = teammateOf(issue);
		if (issue.owner && issue.owner !== await actor(job, cwd, ref)) return false;
		return !teammate || teammate === ownTeammate() || (heldOk && delegates.heldBy(issue.metadata));
	}
	// A closed issue the plugin worked, tidied as the role of the job's session finds it (see Delegates.tidyClosed).
	// The lead tidies only what is its own: an issue owned by another actor, or held by another teammate, is left as it is. A delegate
	// tidies the issue it was assigned and its own plan: the plan tasks under that issue, and the tickets of its ticket items when they are its
	// own (its owner and teammate, no other delegate's keys). It never tidies the lead's plan.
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

	// An item follows its ticket: closed by anyone (a delegate, the user) it is completed,
	// or abandoned when closed as wontfix. A ticket that cannot be read keeps its item as is. False when Kata answered nothing
	// (it is down), so the statuses held are not known to be current. A closed ticket is tidied (see Delegates.tidyClosed) before
	// its items change. A ticket with an open item is read on every load. A ticket whose items are all past open (dropped, or done with the
	// ticket left open) is read once after its last item left open, since a ticket the mirror left open has nothing stale until a person
	// closes it; then it is settled (`state.tidied`) until an item for it opens again. One that is also a plan child is tidied here, and
	// its read child takes the revision (`done` lists it).
	async function followTickets(job: Job, cwd: string, children: KataIssue[] = [], done = new Set<string>()): Promise<boolean> {
		let answered = true;
		await Promise.all([...new Set(state.named.filter(t => OPEN.has(t.status) || !state.tidied.has(t.ticket!)).map(t => t.ticket!))].map(async ticket => {
			try {
				const read = await kata.show(job, ticket, cwd);
				const shown: KataIssue = read.issue;
				mem.ticketClosed.set(ticket, shown.status === "closed");
				const url = webUrl(read.web_url);
				for (const task of state.named) if (task.ticket === ticket) task.url = url;
				if (shown.status !== "closed") {
					if (!state.named.some(t => t.ticket === ticket && OPEN.has(t.status))) state.tidied.add(ticket);
					return;
				}
				let tidied = true;
				try {
					const revision = await tidy(job, ticket, cwd, shown);
					const child = state.plan.parent ? children.find(c => qualifiedRef(c, state.plan.parent!) === ticket) : undefined;
					if (child) child.revision = revision;
					done.add(ticket);
				} catch (error) { debug(error); tidied = false; }
				closeNamed(ticket, shown);
				if (tidied) state.tidied.add(ticket);
			} catch (error) { debug(error); if (isUnusable(error)) answered = false; }
		}));
		return answered;
	}

	// A child closed outside the mirror (by the lead's shell, a person, a delegate) keeps what the plugin wrote while it was open; the
	// children read already carry it, so an issue with nothing stale costs no call. A write that fails is tried again by the next read.
	async function tidyChildren(job: Job, children: KataIssue[], parent: string, cwd: string, done: ReadonlySet<string>): Promise<void> {
		for (const child of children) {
			if (child?.status !== "closed") continue;
			const ref = qualifiedRef(child, parent);
			if (done.has(ref)) continue;
			try { child.revision = await tidy(job, ref, cwd, child); }
			catch (error) { debug(error); }
		}
	}

	// The plan parent's children as the last `load` read them.
	let loaded: KataIssue[] = [];
	// The key a task's window is kept under: a ticket item is told apart from the others of its ticket by its text.
	const windowKey = (task: Task) => task.ticket ? `${task.ticket}\n${task.content}` : task.ref || task.content;
	const noteAppeared = () => touched.seen.appear(state.plan.tasks.map(windowKey));
	const markPlanRead = () => { if (state.bound) state.planRead = true; };
	// A successful read of the plan also redraws the plan widget, so a change made outside the lead's own todo call shows at that read
	// (a delegate's own close or hand back already shows at its exit, through patchItem). A failed read draws nothing
	// here (a todo call draws its error itself), and a redraw that throws (a host context gone stale) never fails the read. Only the main session draws.
	function redraw() {
		try { if (currentCtx && main(currentCtx)) refresh(currentCtx); }
		catch (error) { debug(error); }
	}
	async function load(job: Job, cwd: string): Promise<KataIssue[]> {
		const issues = await readPlan(job, cwd);
		redraw();
		return issues;
	}
	async function readPlan(job: Job, cwd: string): Promise<KataIssue[]> {
		if (state.plan.local) { delete state.plan.error; state.plan.tasks = withNamed(state.plan.tasks); noteAppeared(); return []; }
		if (!state.plan.parent) { if (state.named.length) { if (await followTickets(job, cwd)) { delete state.plan.error; markPlanRead(); } } state.plan.tasks = withNamed([]); noteAppeared(); return []; }
		const ref = state.plan.parent;
		try {
			const shown = await showParent(job, ref, cwd);
			await rehome(job, shown, ref, cwd);
			const children = shown.children ?? [];
			loaded = children;
			const done = new Set<string>();
			const followed = await followTickets(job, cwd, children, done);
			await tidyChildren(job, children, state.plan.parent, cwd, done);
			state.plan.tasks = withNamed(planTasks(children, state.plan.parent));
			noteAppeared();
			delete state.plan.error;
			if (followed) markPlanRead();
			return children;
		} catch (error) {
			state.plan.error = messageOf(error);
			orForgotten(error, ref);
			return readPlan(job, cwd);
		}
	}

	// A person deleted the automatic parent (Kata 0.22's TUI does it with X): the plan goes with it, and so do its pending
	// closes. Its tasks stay in Kata untouched, and the next init creates a new parent. An explicit parent must exist: `error` is
	// rethrown unless it says `ref`, an automatic parent (by default the plan's own), is gone, and then the parent is forgotten.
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
		// The plan ended with its parent: the next one is the session's first again, as at the start.
		mem.planned = false;
		state.deletedParent = parent;
	}
	function restartPlan(tasks: Task[] = [], local = false) {
		state.plan = { tasks, ...(local ? { local: true as const } : {}), workspace: state.plan.workspace };
	}

	// The deleted parent's notice, shown with every todo result until a new plan starts: a new plan parent, whose first result
	// still carries it, or a successful init without one (`started`). A restored parent bound again ends it silently.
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
		if (state.plan.error) { ui.setWidget(WIDGET, [render(state.plan, wording, delegation)]); return; }
		if ((!state.plan.parent && !state.named.length) || state.plan.tasks.length === 0) {
			ui.setWidget(WIDGET, undefined);
			return;
		}
		const done = state.plan.tasks.filter(t => t.status === "completed" || t.waiting).length;
		const active = state.plan.tasks.find(t => t.status === "in_progress");
		const blocked = state.plan.tasks.filter(t => t.status === "blocked").length;
		const line = `Kata ${state.plan.parent ?? "tickets"} · ${done}/${state.plan.tasks.length} done${blocked ? ` · ${blocked} blocked` : ""}${active ? ` · ▶ ${active.content}` : ""}`;
		ui.setWidget(WIDGET, options.widget ? options.widget(view()) : [line]);
	}

	// True while Kata answers. An unregistered cwd is not an outage: it resolves
	// to the default or inferred project. Only an unusable Kata (missing
	// executable, unreachable daemon) is down, and it is probed again next time.
	// Concurrent probes of one cwd (session start warms the contract while it binds the plan) share one call.
	let probing: { cwd: string; done: Promise<boolean> } | undefined;
	// The one question the engine asks Kata to learn whether it answers and whether `cwd` has a project: `kata list --limit 1`, classified.
	type Asked = { kind: "ok" } | { kind: "unbound"; refusal: Record<string, unknown> } | { kind: "down"; error: unknown } | { kind: "other"; error: unknown };
	async function askKata(job: Job, cwd: string): Promise<Asked> {
		try { await kata.run(job, ["list", "--limit", "1"], cwd, { timeout: LIMITS.probeMs }); return { kind: "ok" }; }
		catch (error) {
			if (isKataCode(error, "project_not_initialized")) return { kind: "unbound", refusal: (error as KataError).info.data ?? {} };
			return isUnusable(error) ? { kind: "down", error } : { kind: "other", error };
		}
	}
	function probe(job: Job, cwd: string): Promise<boolean> {
		if (state.scope !== "unknown" && state.scope !== "down") return Promise.resolve(true);
		if (probing?.cwd === cwd) return probing.done;
		const done: Promise<boolean> = (async () => {
			const asked = await askKata(job, cwd);
			// A missing project or a refused login is an error, never a local plan.
			if (asked.kind === "other") throw asked.error;
			if (asked.kind === "down") { wentDown(asked.error); return false; }
			state.scope = asked.kind === "unbound" ? "unbound" : "workspace";
			state.refusal = asked.kind === "unbound" ? asked.refusal : undefined;
			return true;
		})().finally(() => { if (probing?.done === done) probing = undefined; });
		probing = { cwd, done };
		return done;
	}
	function wentDown(error: unknown) {
		state.scope = "down"; state.outage = messageOf(error); state.outageKind = outageKindOf(error); debug(error);
	}

	function candidate(cwd: string): { project?: string; label?: string; register?: boolean } {
		if (!state.refusal) return {};
		const name = inferredName(path, state.refusal, cwd);
		const configured = setting("KATA_DEFAULT_PROJECT")?.trim();
		return configured ? { project: configured, label: slug(name) } : { project: name, register: true };
	}

	async function destination(job: Job, cwd: string) {
		const target = candidate(cwd);
		if (target.register) await kata.createProject(job, target.project!, cwd);
		return target;
	}

	function goLocal(ctx: HostContext) {
		state.plan.local = true; delete state.plan.error;
		settlement.schedule();
		if (warnedFor === (currentId ?? "")) return;
		warnedFor = currentId ?? "";
		uiOf(ctx)?.notify?.(`Kata is unreachable${state.outage ? ` (${state.outage})` : ""}. todo keeps a local plan and replays it into Kata when Kata returns.`, "warning");
	}

	async function replayLocal(job: Job, ctx: HostContext) {
		if (!state.plan.local || !await probe(job, ctx.cwd)) return;
		const local = state.plan.tasks.filter(t => !t.ticket);
		if (!local.length) { delete state.plan.local; markPlanRead(); return; }
		restartPlan();
		try {
			const phases = [...new Set(local.map(t => t.phase))].map(phase => ({ phase }));
			await ensureParent(job, { list: phases }, ctx);
			if (state.plan.local) { restartPlan(withNamed(local), true); return; }
			const cwd = state.plan.workspace;
			// Only what the local plan holds blocks: a task completed or dropped while Kata was down is no open blocker.
			const pool: Task[] = [];
			for (const t of local) await create(job, { phase: t.phase, content: t.content, cwd, pool, status: t.status });
			await load(job, cwd);
			for (const t of local) {
				const task = state.plan.tasks.find(x => itemKey(x) === itemKey(t));
				if (!task || t.status === "pending") continue;
				try {
					if (t.status === "completed" && proofProblem(t.proof ?? {})) {
						// omp's list marked it completed with no Kata close and has no blocked status: flag it for review, as the mirror does.
						if (options.blockedStatus === false) await nativeMirror.flagCompleted(job, task, false, cwd);
						else await transition(job, task, "blocked", { reason: "Completed while Kata was unreachable; add evidence and close it." }, cwd);
					} else await transition(job, task, t.status, { ...t.proof, reason: t.blocker, pr: t.pr }, cwd);
				} catch (error) {
					debug(error);
					const reason = `Replaying "${t.status}" from the local plan failed: ${messageOf(error)}`;
					// omp's list has no blocked status and nothing unblocks a task there: the task is flagged for review with one comment instead.
					if (options.blockedStatus === false) await flagForReview(job, task, `${namespace}-native-replay:${digest(task.ref)}`, `${reason}\nThe task stays open: check it, then set it in ${listName}.`, cwd, afterLanded("label")).catch(debug);
					else await transition(job, task, "blocked", { reason }, cwd).catch(debug);
				}
			}
			// Each task keeps the window it had in the local plan, whatever the replay did to it: what the shell ran while Kata was down still counts for it.
			for (const t of local) {
				const task = state.plan.tasks.find(x => itemKey(x) === itemKey(t));
				if (task) touched.seen.carry(windowKey(t), windowKey(task));
			}
		} catch (error) {
			// Whatever Kata took stays; the unreplayed plan is retried (creates are idempotent).
			restartPlan(withNamed(local), true);
			settlement.schedule();
			throw error;
		}
	}

	// The session's automatic parents of one status, newest created first. Open ones: two are enough to tell the session has more than one.
	async function sessionParents(job: Job, sessionId: string, project: string | undefined, cwd: string, status: "open" | "closed"): Promise<any[]> {
		try { return JSON.parse(await kata.run(job, ["list", "--status", status, "--sort", "created", ...(project ? ["--project", project] : []), "--meta", `${keys.session}=${sessionId}`, "--label", keys.label, "--limit", status === "open" ? "2" : "20"], cwd)).issues ?? []; }
		catch (error) { if (project && isKataCode(error, "project_not_initialized")) return []; throw error; }
	}

	// The session's automatic parents of one status that were made for `cwd`. Creation records session identity before the guarded claim can finish.
	async function sessionParentsAt(job: Job, id: string, cwd: string, status: "open" | "closed"): Promise<any[]> {
		const list = await sessionParents(job, id, candidate(cwd).project, cwd, status);
		const here = await canonicalPath(platform, cwd, cwd), found = [];
		for (const issue of list) {
			if (isAutomaticParent(namespace, issue, id, true) && await canonicalPath(platform, issue.metadata?.[keys.workspace] || ".", cwd) === here) found.push(issue);
		}
		return found;
	}

	// The newest closed automatic parent of a session made after `since` that this core created or bound: one the session made after it started on a closed one.
	async function closedParentOf(job: Job, id: string, cwd: string, since: number): Promise<Binding | undefined> {
		const found = (await sessionParentsAt(job, id, cwd, "closed")).find(issue => Date.parse(issue.created_at) > since && boundHere.has(issue.qualified_id));
		if (found) return { parent: found.qualified_id, workspace: found.metadata[keys.workspace], sessionId: id, auto: true, label: candidate(cwd).label };
	}

	// The open automatic parent Kata holds for a session that plans from `cwd`, when there is exactly one: the lead finds its own
	// with it, and a pi child its lead's. A closed one is never the session's parent for new work.
	async function automaticParentOf(job: Job, id: string, cwd: string): Promise<Binding | undefined> {
		const open = await sessionParentsAt(job, id, cwd, "open");
		if (open.length === 1) return { parent: open[0].qualified_id, workspace: open[0].metadata[keys.workspace], sessionId: id, auto: true, label: candidate(cwd).label };
	}
	// The automatic parent Kata holds for the session of `ctx`, "down" when Kata cannot be reached to ask. A restored local plan (`local`)
	// replays into its parent itself, so none is found for it.
	async function probedSession(job: Job, ctx: HostContext, local = false): Promise<Binding | "down" | undefined> {
		if (!await probe(job, ctx.cwd)) return "down";
		const id = sid(ctx);
		if (id && !local) return automaticParentOf(job, id, ctx.cwd);
	}

	const forkSource = (ctx: HostContext): string | undefined => forkSourceOf(ctx.sessionManager?.getHeader?.()?.parentSession);

	type BindOptions = { replay?: boolean; initRef?: string; live?: ReadonlySet<string> };
	async function bind(job: Job, ctx: HostContext, { replay = true, initRef, live }: BindOptions = {}) {
		let assigned: DelegateAssignment | undefined;
		if (!main(ctx)) { assigned = delegates.assignment(ctx); if (!assigned) return; }
		const priorEnded = mem.endedParent;
		Object.assign(state, newState(path.resolve(ctx.cwd)));
		state.boundAgent = agentKey(ctx);
		state.sessionTeammate = assigned?.teammate;
		state.assignedRef = assigned?.ref;
		state.assignedBinding = assigned?.binding;
		const sources = parentSources(ctx, initRef, assigned);
		const requested = explicitParent(sources)?.parent;
		state.requestedRef = requested;
		const id = sid(ctx);
		// Only a bind that starts a session this core did not already hold restores delegates: /tree and a branch switch keep the same one.
		const isNew = currentId !== id, previous = currentId;
		currentId = id;
		const forkedFlags = mem.flagged;
		if (isNew && main(ctx)) { host.switched?.(ctx); newSession(); mem = newMemory(); signals.derived = undefined; if (previous !== undefined) ledger.reset(); }
		currentCtx = ctx;
		const branch: readonly any[] = main(ctx) ? ctx.sessionManager?.getBranch?.() ?? [] : [];
		state.finished = finishedWritten(branch, namespace, id);
		// A fork gets a new session id and copies the source's entries. It shares the source's work:
		// adopt its parent and ticket items, but not its retries (the source still owns those closes)
		// nor its local plan (replaying that would make a second automatic parent).
		const { snapshot, source } = branchSnapshot(branch, namespace, id, { lead: main(ctx), source: () => forkSource(ctx) }, onBranch(branch));
		// A fork shares the tickets its source completed: a task the fork has open again is reopened afresh, which needs the source's flags.
		if (isNew && main(ctx) && source && source === previous) mem.flagged = forkedFlags;
		// The shell claims belong to the session: /tree and a branch switch keep it, a fork of it shares them, any other new session starts with none.
		if (!isNew || (source && source === previous)) touched.seen.rebind(); else touched = newShell();
		// A forked session keeps the source id as the parent's owner: the parent's session_id metadata names it.
		const parentOwner = source ?? id;
		const saved = decodeSnapshot(snapshot);
		mem.planned ||= saved.planned;
		// A resumed lead takes its queue and told keys back; a fork takes the told keys only: the queued lines are its source's to show.
		if (isNew && main(ctx)) mem.lead.restore(saved.lead, { toldOnly: !!source });
		// A fork has no delegates of its own, so it reads no verdicts; a resumed lead goes on from the saved cursor.
		if (isNew && !source && main(ctx)) mem.verdictCursor = saved.verdicts;
		// A resumed lead keeps its saved sessions; a fork adds itself to its source's, so it works on what its source started.
		// A delegate has none: its own issue is held through the delegate keys, and the lead's tasks are not its to judge.
		state.ownSessions = id && main(ctx) ? [...new Set([id, ...(source ? [source] : []), ...saved.lineage])] : [];
		settlement.restore(snapshot && !source ? snapshot : undefined);
		// Delegate records are in memory only: a resumed lead takes back the ones it saved (its snapshot and its finished entries). A fork leaves them to the source.
		if (isNew && !source && id && main(ctx)) { const restored = savedDelegates(branch, namespace, id, snapshot); delegates.restore(restored, job, live); if (restored.length) verdicts.arm(); }
		if (!source && saved.localPlan && !requested) state.plan = { ...saved.localPlan, workspace: state.plan.workspace };
		state.named = saved.named;
		state.stamp = Math.max(0, ...state.named.map(t => t.at || 0));
		state.plan.tasks = withNamed(state.plan.tasks);
		// A deletion noticed without a todo result (shutdown, a drain, a pi launch) is still reported after a resume.
		state.deletedParent = saved.deletedParent;
		// The mirror continues from the list this branch's snapshot last mirrored, or from none: a tree move or a branch switch must not carry the old branch's.
		if (main(ctx) && options.mirror) nativeMirror.resume(ctx, snapshot, branch);
		let stored = savedParent(branch, namespace, parentOwner, saved.parent);
		if (source && !snapshot) stored = stored && { ...stored, sessionId: parentOwner };
		if (state.plan.local && !requested) stored = undefined;
		const choice = await decidePlanParent({ ...sources, stored, session: () => probedSession(job, ctx, state.plan.local) });
		if (choice.provenance === "down") { await drain(job); state.bound = true; refresh(ctx); return; }
		const savedChoice = choice.saved;
		if (choice.parent) {
			const workspace = choice.workspace;
			const shown = await kata.pin(job, choice.parent, workspace)
				.then(async qualified => ({ qualified, issue: (await kata.show(job, qualified, workspace)).issue }))
				.catch(error => orForgotten(error, choice.parent!, !isExplicitParent(choice) && savedChoice?.auto === true));
			if (shown) {
				const { qualified, issue } = shown;
				const owner = savedChoice?.auto && typeof savedChoice.sessionId === "string" && savedChoice.sessionId !== id ? savedChoice.sessionId : id;
				const auto = !isExplicitParent(choice) && isAutomaticParent(namespace, issue, owner, savedChoice?.auto);
				// A session that starts on an automatic parent that is already closed leaves it closed: its next child issue goes under a new one.
				// A rebind (`/tree`) leaves that same parent closed wherever it moves to, and one the session made since and closed is its own to reopen.
				// A fork is ended on it only when the session it forks from was, in this process; a fork that starts a process (no session held before) is a new start.
				const leftClosed = priorEnded === qualified, inProcessFork = !!source && previous !== undefined;
				if (auto && issue.status === "closed" && (inProcessFork ? leftClosed : isNew || leftClosed)) {
					mem.endedParent = qualified;
					// A session that starts on it begins again as a deleted parent's plan does: its next plan is its first, unless a parent bound below or a
					// ticket item says otherwise. A rebind or an in-process fork keeps what the session it continues had planned.
					if (isNew && !inProcessFork) mem.planned = false;
					settlement.dropAutoParent(qualified);
					if (parentOwner && await probe(job, ctx.cwd)) {
						// The session's own open parent made since is bound; a fork looks under its own id, then its source's. A rebind or an in-process fork also binds
						// a closed one made since, which its next plan task reopens as in a running session; a new start never binds a closed parent.
						const owners = [...new Set([id, parentOwner].filter((x): x is string => !!x))];
						let own: Binding | undefined;
						for (const who of owners) {
							own ??= await automaticParentOf(job, who, ctx.cwd);
							if (!isNew || inProcessFork) own ??= await closedParentOf(job, who, ctx.cwd, Date.parse(issue.created_at));
						}
						if (own) { setParent(own); await load(job, own.workspace); }
					}
					markPlanRead();
				} else {
					setParent({ parent: qualified, workspace, sessionId: owner, auto, label: savedChoice?.label });
					// An explicit parent loses its claim expiry for the session. A failed drop leaves the claim to Kata's sweep: bind logs that and goes on.
					if (isExplicitParent(choice)) await dropExpiry(job, qualified, workspace, issue).catch(logFailure("Kata claim expiry not dropped"));
					await load(job, workspace);
				}
			}
		}
		if (replay) await drain(job);
		state.bound = true; state.planRead = true;
		refresh(ctx);
		// Only a bind that starts a session looks at parked PRs (a resume, a fork or a new session); /tree and a branch switch do not.
		if (isNew && main(ctx) && options.parkedSweep !== false && id) void sweepParked(parkedDeps, id).catch(debug);
	}

	const parkedDeps: ParkedSweepDeps = {
		run: (...args) => (host.background ?? host.exec)(...args), now, debug, serial,
		plan: () => ({ id: currentId, local: !!state.plan.local, down: state.scope === "down", workspace: state.plan.workspace, tasks: state.plan.tasks }),
		sweepable: t => t.status === "blocked" && !!t.pr && !delegatedTask(t) && !t.holder,
		reload: async job => { await load(job, state.plan.workspace); },
		close: (job, task, url) => closeParked(job, task, url, state.plan.workspace),
		drain,
	};
	async function closeParked(job: Job, task: Task, url: string, cwd: string): Promise<void> {
		const named = `${task.ticket ?? task.ref} ("${task.content.replace(/\s+/g, " ").trim()}")`;
		const key = `pr-merged:${windowKey(task)}`;
		try { await transition(job, task, "completed", { message: `Merged: ${task.content} (${url}); the session start found its PR merged`, evidence: [`pr:${url}`] }, cwd, undefined, false); }
		catch (error) {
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

	function setParent(binding: Binding) {
		labelLead(binding.parent);
		state.scope = "bound";
		markPlanRead();
		if (!binding.auto) settlement.dropAutoParent(binding.parent);
		if (state.plan.parent === binding.parent && state.plan.workspace === binding.workspace && state.plan.auto === binding.auto && state.plan.label === binding.label) return;
		if (state.plan.parent !== binding.parent) state.aliases.clear();
		state.plan = { ...binding, tasks: withNamed(state.plan.parent === binding.parent ? state.plan.tasks : []) };
		if (binding.auto) { settlement.addAutoParent(binding); boundHere.add(binding.parent); }
		void box.rescopeFollower().catch(debug);
		saveParent(binding);
	}

	// The session has planned: its plan has held a task (open, closed or since removed) or a ticket item, with or without a parent (`state.planned`). A claim or `/todo ref` sets the parent of the session's first plan only.
	const hasPlanned = () => mem.planned ||= state.plan.tasks.some(t => !runMade(t));
	// Runs `fn`; a failure is rethrown as a fresh error whose message says it concerns retiring the automatic parent `old`. A `KataError` keeps its class, code and info,
	// any other error becomes a plain `Error`; the original is the `cause`, so outage detection still finds it.
	async function retireStep<T>(old: string, fn: () => Promise<T>): Promise<T> {
		try { return await fn(); }
		catch (error) {
			if (!(error instanceof Error)) throw error;
			const message = `could not retire the empty automatic parent ${old}: ${error.message}`;
			const wrapped = error instanceof KataError ? new KataError(message, error.info) : new Error(message);
			Object.assign(wrapped, { cause: error });
			throw wrapped;
		}
	}
	// Makes `ref` the plan parent. An empty automatic parent is retired as superseded: every read-only check (it and its owner) comes first, then the claim's
	// expiry is dropped, then the close, so a failure before the close changes nothing. A close that fails after the drop leaves the plan bound to the old
	// parent, which is still open and automatic (so nothing is stranded), and the claimed issue without its expiry.
	async function adopt(job: Job, ref: string, ctx: HostContext, workspace = ctx.cwd) {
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
			return (await owned(job, old, state.plan.workspace, { revision: shown.issue.revision })).revision;
		}) : undefined;
		if (from && !old) moving = runKids((await kata.show(job, from, state.plan.workspace).catch(error => { debug(error); return undefined; }))?.children ?? []);
		// A failed drop fails adopt: the explicit parent was asked for, so its claim must not be left to Kata's sweep.
		await dropExpiry(job, parent, workspace);
		let at = retire;
		if (from && moving.length) {
			try {
				for (const child of moving) await kata.run(job, ["edit", qualifiedRef(child, from), "--parent", parent], state.plan.workspace);
				if (at !== undefined) at = (await kata.show(job, from, state.plan.workspace)).issue.revision;
			} catch (error) {
				// A move that failed leaves the rest where it is, and the old parent open with them.
				debug(error);
				at = undefined;
			}
		}
		if (old && at !== undefined) {
			await retireStep(old, () => kata.run(job, ["close", old, "--if-match", String(at), "--superseded-by", parent, "--message", `This session adopted ${parent} as its plan parent.`], state.plan.workspace));
			settlement.dropAutoParent(old);
		}
		setParent({ parent, workspace: path.resolve(workspace), sessionId: sid(ctx), auto: false });
		await load(job, workspace);
	}

	// A plan item's text names its issue as a ref does: the ref of the item a cited close names, else the cited text itself.
	const citedRef = (cited: { ref: string }) => state.plan.tasks.find(t => t.content === cited.ref)?.ref ?? cited.ref;
	// The comment on an issue a session took over from another, keyed so a replay writes it once: `kind` says how the other session held it.
	const commentTakeover = (job: Job, ref: string, from: string, to: string, revision: number, kind: string, cwd: string) =>
		kata.run(job, ["comment", ref, "--idempotency-key", `${namespace}-takeover:${digest(ref, from, to, String(revision))}`, "--body", `Taken over by session ${to} from session ${from}, ${kind}.`], cwd);

	// After a takeover: the plan's parent is another session's automatic parent (made by one of `previous`, the sessions whose task was just taken over, and not by this session
	// or one it descends from), and this session adopted it as an explicit parent. Taking over that session's work takes the parent too: the mark moves to this
	// session, with a comment on the issue, and the plan closes the parent with its last child as for its own. A parent this actor cannot write to stays explicit;
	// an outage or a Kata error is not a refusal and propagates.
	async function takeAutomaticParent(job: Job, session: string, previous: ReadonlySet<string>, cwd: string): Promise<void> {
		const parent = state.plan.parent;
		if (!parent || state.plan.auto || state.plan.local) return;
		const shown = (await kata.show(job, parent, cwd)).issue;
		const made = shown.metadata?.[keys.session];
		if (shown.status !== "open" || shown.metadata?.[keys.auto] !== true || typeof made !== "string" || !previous.has(made)) return;
		let decision: KataIssue;
		try { decision = await owned(job, parent, cwd, { mayClaim: "check", who: { takeover: true } }); }
		catch (error) { if (error instanceof KataError || outageOf(error)) throw error; return; }
		await commentTakeover(job, parent, made, session, decision.revision, "which made it as its automatic parent", cwd);
		await work(job, parent, keys.session, session, cwd, await owned(job, parent, cwd, { mayClaim: "check", who: { takeover: true } }));
		setParent({ parent, workspace: state.plan.workspace, sessionId: session, auto: true, label: state.plan.label });
	}

	// ------------------------------------------------------------- transitions

	// `adopted`: the issue is one a create refused with `idempotency_mismatch`, and carries the labels `show` lists.
	// `candidates`: the issues Kata found alike when the create was made (a plan task's; a replay answers by key before Kata looks for look-alikes).
	type Candidate = { short_id: string; qualified_id: string; title: string; uid: string };
	// `replayed`: Kata answered with the key's first create (`original_event`), so this call wrote nothing.
	type Created = { ref: string; issue: KataIssue; adopted?: true; replayed?: true; candidates?: Candidate[] };
	const candidatesOf = (error: unknown): Candidate[] => {
		const list = (error as KataError).info?.data?.candidates;
		return Array.isArray(list) ? list.filter((c): c is Candidate => !!c && typeof c.qualified_id === "string" && typeof c.title === "string") : [];
	};
	// What `kata create --json` prints: the new issue's event, or on a replay the first create's.
	type CreateOutput = { issue?: KataIssue; event?: { project_name?: string } | null; original_event?: { project_name?: string } };

	// Creates an issue under a key only this plugin uses, so a replay returns the issue the first create made. Kata
	// fingerprints the whole first create: the effective priority (the [create].default_priority when none is passed), a
	// plan task's session mark and the teammate of a parent a pi child made are in it, so a replay after the default
	// changed, by another session (an item appended again after a drop) or by the lead (the parent its child made) is
	// refused with `idempotency_mismatch`. The issue that names is still this key's, so it is adopted as it is now,
	// whatever priority it carries (an earlier version pinned `--priority none`). No priority is passed, so a broken
	// [create] section fails the create with Kata's own validation error. A deleted issue comes back as `deleted`: Kata
	// refuses its key with `idempotency_deleted`, or with `idempotency_mismatch` naming an issue `show` no longer finds.
	// `--force-new`: keyed issues are deliberate, e.g. sibling tasks that read alike ("write x" / "verify x"), so it skips Kata's
	// look-alike soft-block. A plan task (`lookalikes`) is created without it first: on `duplicate_candidates` the same create is
	// retried with it, and the candidates come back for the caller to weigh (a replay answers by key before Kata looks for look-alikes, so it has none).
	async function keyedCreate(job: Job, key: string, args: string[], cwd: string, lookalikes = false): Promise<Created | { deleted: string; error: unknown }> {
		let out: CreateOutput, candidates: Candidate[] | undefined;
		const run = (force: boolean) => kata.run(job, ["create", "--idempotency-key", key, ...(force ? ["--force-new"] : []), ...args], cwd);
		try {
			try { out = JSON.parse(await run(!lookalikes)); }
			catch (error) {
				if (!lookalikes || !isKataCode(error, "duplicate_candidates")) throw error;
				candidates = candidatesOf(error);
				out = JSON.parse(await run(true));
			}
		}
		catch (error) {
			const { uid, qualified_id: qualified } = (error as KataError).info?.data ?? {};
			if (typeof uid !== "string") throw error;
			if (isKataCode(error, "idempotency_deleted")) return { deleted: uid, error };
			if (!isKataCode(error, "idempotency_mismatch") || typeof qualified !== "string") throw error;
			try { const shown = await kata.show(job, qualified, cwd); return { ref: qualified, issue: { ...shown.issue, labels: shown.labels }, adopted: true }; }
			catch (showError) { if (isKataCode(showError, "issue_not_found")) return { deleted: uid, error }; throw showError; }
		}
		const event = out?.event ?? out?.original_event;
		if (typeof out?.issue?.short_id !== "string" || !event?.project_name) throw new Error("kata create returned no issue identity");
		return { ref: qualify(out.issue.short_id, event.project_name), issue: out.issue, ...(out.event ? {} : { replayed: true as const }), ...(candidates?.length ? { candidates } : {}) };
	}

	// Reopens a closed issue and checks it again at the revision the reopen leaves, so any other change in between refuses.
	// A closed plan task holds nothing: once reopened it is this session's, whoever's mark it still carries.
	async function reopen(job: Job, ref: string, cwd: string, closed: KataIssue, mayClaim: boolean | "check" = false): Promise<KataIssue> {
		await kata.run(job, ["reopen", ref], cwd);
		return owned(job, ref, cwd, { mayClaim, revision: nextRevision(closed), who: { takeover: true } });
	}

	// `pool`: the plan's tasks as the caller sees them, whose open ones of the earlier phase block this task; the new task joins it
	// as `status`, so the next create of the same call (the plan is not reloaded between them) waits on it too. `tickets`: the tickets the call
	// plans as ticket items, whatever their order in it: an item citing one is no cite.
	type NewTask = { phase: string; content: string; cwd: string; pool: Task[]; status?: Status; given?: string; keyed?: string; made?: (ref: string, fresh: boolean, issue: KataIssue) => void; tickets?: readonly string[] };
	async function create(job: Job, { phase, content, cwd, pool, status = "pending", given, keyed, made, tickets = [] }: NewTask): Promise<KataIssue | undefined> {
		const parent = state.plan.parent;
		const blockers = blockersFor(phase, pool);
		// An item that cites a ticket (not the plan's own parent, nor another item of the plan) gets a related link to it, and the lead a line saying it got its own issue.
		const planned = (ref: string) => namesPlanParent(parent, state.aliases, ref) || tickets.some(t => sameRef(t, ref)) || [...pool, ...state.named].some(t => sameRef(t.ref, ref) || (!!t.ticket && sameRef(t.ticket, ref)));
		const cites = content.includes("#") ? qualifiedRefs(content, await kata.projectNames(job, cwd)).filter(ref => !planned(ref)) : [];
		const key = keyed ?? `${namespace}-kata:${digest(parent!, phase, content)}`;
		const args = (related?: string) => [
			"--parent", parent!, "--project", projectOf(parent!), ...(given === undefined ? [] : ["--body", given]),
			"--meta", `${META.phase}=${phase}`, "--meta", `${META.status}=pending`, ...(markingSession(job) ? ["--meta", `${SESSION_KEY}=${markingSession(job)}`] : []),
			"--label", PLAN_LABEL, ...(state.plan.label ? ["--label", state.plan.label] : []),
			...blockers.flatMap(ref => ["--blocked-by", ref]), ...(related ? ["--related", related] : []), "--", content,
		];
		// A cited ref Kata has no issue for (a GitHub ref, say) is only text: the next cited ref is tried, and none left gives no link and no line.
		// Any other refusal of the link (a federated or archived project, a claim the cited issue needs) creates the item without it; the line stays.
		const linkable = [...cites];
		let cited: string | undefined, created: Created | { deleted: string; error: unknown } | undefined;
		while (!created) {
			cited = linkable[0];
			try { created = await keyedCreate(job, key, args(cited), cwd, true); }
			catch (error) {
				if (!cited || !(error instanceof KataError) || isUnusable(error)) throw error;
				if (isKataCode(error, "issue_not_found")) { linkable.shift(); continue; }
				created = await keyedCreate(job, key, args(), cwd, true);
			}
		}
		if ("deleted" in created) throw created.error;
		const { ref, issue } = created;
		made?.(ref, !created.adopted && !created.replayed, issue);
		if (cited) mem.cited.set(ref, { item: content, cited, ref });
		pool.push({ ref, content, phase, status });
		// A replay writes no links; a new task's `--blocked-by` bumps each blocker once.
		if (!created.adopted && !created.replayed) for (const blocker of blockers) await rebaseClose(job, blocker, cwd, 1);
		if (created.candidates) await warnLookalikes(job, ref, issue.uid, content, created.candidates, pool);
		// Replays may restore removed work, but never another writer's task.
		if (!keyed && (issue.status === "closed" || issue.metadata?.[META.removed] === true)) {
			let decision = await owned(job, ref, cwd, { mayClaim: "check", allowClosed: true, revision: issue.revision });
			if (decision.status === "closed") decision = await work(job, ref, META.status, "pending", cwd, await reopen(job, ref, cwd, decision, "check"));
			await work(job, ref, META.removed, undefined, cwd, decision);
		}
		// A task an earlier version created has no plan label, and Kata's replay refusal adopted it as it is (a create's own output
		// lists no labels, and an exact replay was made with the label). The write is best effort: the next adoption tries again.
		if (created.adopted && !hasLabel(issue, PLAN_LABEL)) await kata.run(job, ["label", "add", ref, PLAN_LABEL], cwd).catch(debug);
		// The row as the parent's next read would show it, when nothing but this create touched it: a blocker link, a replay, an adoption or a reopen changes rows.
		const plain = !created.adopted && !created.replayed && !blockers.length && issue.status === "open" && issue.metadata?.[META.removed] !== true;
		return plain ? issue : undefined;
	}

	// A new plan task whose title Kata found alike an issue: the lead is told, once, of each open one that is not the plan's own work.
	// Candidates carry no status or labels, so the plan's tasks (the parent's children as `load` read them, with this call's earlier
	// creates), its parent and the tickets its items name are told apart by ref, and up to LOOKALIKES_NAMED others are read, in
	// parallel and bounded. A read that fails leaves its candidate out; the task stands either way.
	async function warnLookalikes(job: Job, ref: string, uid: string | undefined, content: string, candidates: Candidate[], pool: Task[]): Promise<void> {
		if (!isLeadCall(job) || state.plan.local || !state.plan.parent) return;
		const own = new Set<string>([ref, state.plan.parent, ...state.aliases, ...pool.map(t => t.ref), ...state.named.flatMap(t => t.ticket ? [t.ticket] : [])]);
		const uids = new Set<string>(uid ? [uid] : []);
		for (const child of loaded) { own.add(qualifiedRef(child, state.plan.parent)); uids.add(child.uid); }
		const outside = candidates.filter(c => !own.has(c.qualified_id) && !uids.has(c.uid)).slice(0, LOOKALIKES_NAMED);
		if (!outside.length) return;
		const cwd = state.plan.workspace;
		const read = await Promise.all(outside.map(c => kata.show(job, c.qualified_id, cwd, { timeout: LIMITS.parentReadMs }).then(shown => ({ c, shown }), () => undefined)));
		const alike = read.flatMap(r => r && r.shown.issue.status === "open" && !hasLabel({ labels: r.shown.labels }, PLAN_LABEL) && r.shown.issue.metadata?.[META.phase] === undefined && !hasAutoParentMark(r.shown.issue)
			? [{ ref: r.c.qualified_id, title: r.c.title }] : []);
		if (alike.length) tellLead(`lookalike:${ref}:${alike.map(a => a.ref).join(",")}`, lookalikeLine({ ref, content }, alike));
	}

	async function clearAttention(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		decision = await work(job, ref, META.attention, "ok", cwd, decision);
		return work(job, ref, META.attentionMsg, undefined, cwd, decision);
	}

	async function mark(job: Job, ref: string, task: Task, from: Status, to: "in_progress" | "pending" | "blocked", change: Change, cwd: string, decision: KataIssue): Promise<KataIssue> {
		// A started or blocked plan task is this session's: another session's lead may not rework it without a takeover.
		const session = markingSession(job);
		if (session && !task.ticket && WORKING.has(to)) decision = await work(job, ref, SESSION_KEY, session, cwd, decision);
		if (to === "blocked") {
			// A block that cites a PR parks the task on its review: the PR is recorded and attention asks for it, until a session start finds the PR merged (see `sweepParked`).
			const reason = change.pr ? `Waiting on review of ${change.pr}${change.reason ? `: ${change.reason}` : ""}` : change.reason || "Blocked in the todo plan.";
			if (change.pr) decision = await work(job, ref, META.prUrl, change.pr, cwd, decision);
			decision = await work(job, ref, META.attention, change.pr ? "needs-human" : "stuck", cwd, decision);
			decision = await work(job, ref, META.attentionMsg, reason, cwd, decision);
			task.blocker = reason;
			task.pr = change.pr;
		} else if (to === "in_progress" || from === "blocked") decision = await clearAttention(job, ref, cwd, decision);
		return work(job, ref, META.status, to, cwd, decision);
	}

	const isClosing = (to: Status) => to === "completed" || to === "abandoned";
	const afterClose = (issue: KataIssue, closed_reason: string): KataIssue => ({ ...issue, status: "closed", closed_reason, revision: nextRevision(issue) });
	// What the close just made leaves on the issue (see Delegates.tidyClosed), as the issue the next write guards on.
	const tidyAfterClose = async (job: Job, ref: string, cwd: string, closed: KataIssue): Promise<KataIssue> => ({ ...closed, revision: await tidy(job, ref, cwd, closed) });

	// `asked` is false for a close the plugin makes on its own (the PR sweep): it labels no session.
	async function transition(job: Job, task: Task, to: Status, change: Change, cwd: string, validated?: KataIssue, asked = true, call?: Call): Promise<void> {
		const from = task.status;
		await transitionWrite(job, task, to, change, cwd, validated, asked, call);
		if (OPEN.has(to) && !task.ticket) task.waiting = undefined;
		// The lead's own block, restart or pause of an item that carries a held close ends it, once its write landed (a refused one leaves the hold): a later start must not bring that close back on the item's new state. A done or drop leaves it to their own paths.
		if (to !== "completed" && to !== "abandoned" && !(from === to && to !== "blocked") && held.cancel(task.ticket ?? task.ref)) persist(job);
	}

	async function transitionWrite(job: Job, task: Task, to: Status, change: Change, cwd: string, validated: KataIssue | undefined, asked: boolean, call?: Call): Promise<void> {
		const from = task.status;
		if (from === to && to !== "blocked") {
			// Starting a started plan task again changes only its mark: a task no session holds (released by a graceful end, or
			// older than the mark) becomes this session's.
			const session = markingSession(job);
			if (to === "in_progress" && session && validated) task.revision = (await work(job, task.ref, SESSION_KEY, session, cwd, validated)).revision;
			return;
		}
		if (task.ticket) { await transitionNamed(job, task, to, change, cwd, asked); if (to === "in_progress") touched.seen.start(windowKey(task)); return; }
		const ref = task.ref;
		if (task.delegated || delegates.holds(ref)) throw new Error(delegatedMessage("task", ref, wording));
		if (state.plan.local) {
			task.status = to; task.blocker = to === "blocked" ? change.reason || "Blocked in the local plan." : undefined;
			task.pr = to === "blocked" ? change.pr : undefined;
			if (isClosing(to)) task.proof = { message: change.message, evidence: change.evidence };
			if (to === "in_progress") touched.seen.start(windowKey(task));
			return;
		}
		if (to === "completed") requireProof(task, ref, change);
		let decision = validated ?? await owned(job, ref, cwd, { mayClaim: isClosing(to) ? "check" : true, allowClosed: !OPEN.has(from) && to === "in_progress", revision: task.revision, ...(links(change) ? {} : { known: loadedRow(task) }) });
		if (!OPEN.has(from) && to === "in_progress") {
			if (decision.status !== "closed") throw new Error(changedBeforeRestartLine(ref));
			decision = await reopen(job, ref, cwd, decision);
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
				const sent = linked.change, said = proofMessage({ message: sent.message, evidence: shownEvidence(sent) });
				const message = `${said} ${taskTail(task)}`;
				// The close message is only the close reason; the comment keeps it in the issue's activity.
				const args = doneCloseArgs(ref, decision.revision, message, sent.evidence!, { comment: `Done: ${said}\nEvidence: ${shownEvidence(sent).join(", ")}` });
				task.revision = decision.revision;
				try { await closeTask(job, args, task, to, sent, cwd); }
				catch (error) { throw withLinked(error, Object.keys(sent.linked ?? {}), ref); }
				decision = await tidyAfterClose(job, ref, cwd, afterClose(decision, "done"));
				// A done on a blocked task ends its wait: attention no longer asks for anything.
				if (from === "blocked") decision = await clearAttention(job, ref, cwd, decision).catch(error => { debug(error); return decision; });
				if (task.review) await markReview(job, task, false, cwd, decision.revision);
				break;
			}
			case "abandoned": {
				task.revision = decision.revision;
				const cited = citedClose(change.evidence);
				// A plan item's text names its issue as a ref does.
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
		if (to === "in_progress") touched.seen.start(windowKey(task));
		if (!change.remove) settlement.cancelTaskClose(ref);
		if (to !== "blocked") { task.blocker = undefined; task.pr = undefined; }
	}

	const taskTail = (task: Task) => task.ticket ? `(item: ${task.content}; ${task.ticket})` : `(task: ${task.content}; ${task.ref})`;

	// ------------------------------------------------- docbank evidence

	// Kata refuses `close --docbank` beside the revision guard and the idempotency key the plugin always sends, so a `docbank:<node id | absolute path>` evidence
	const attachmentIdOf = (out: string): string => {
		const id = JSON.parse(out)?.attachment_id;
		if (typeof id !== "string" || !id) throw new Error("kata docbank attachments link printed no attachment_id.");
		return id;
	};
	// The error with Kata's code and the attachments a done had already linked: they stay linked, and the same `docbank:` evidence on a retry reuses them.
	function withLinked(error: unknown, ids: Iterable<string>, issue: string): unknown {
		const list = [...ids];
		if (error instanceof ClosePending) return error;
		const code = error instanceof KataError ? error.code : undefined, base = messageOf(error);
		const text = `${base}${code && !base.includes(code) ? ` (Kata error code: ${code})` : ""}${list.length ? `. The task stays open; ${list.map(attachmentEvidence).join(", ")} ${list.length === 1 ? "is" : "are"} already linked to ${issue}, and the same docbank: evidence on a retry reuses ${list.length === 1 ? "it" : "them"}` : ""}`;
		return text === base ? error : error instanceof KataError ? new KataError(text, error.info) : new Error(text, { cause: error });
	}
	// `change` with each `docbank:` value linked to `issue` and replaced by `attachment:<id>`, and the issue as read after the links. A link moves the issue's revision
	// by at most one: the close is guarded by the revision read after them, with `again` as the ownership check, and a larger jump (another writer) refuses.
	// A change with no `docbank:` evidence comes back as it was, with no call. Any failure leaves the issue open and no reference removed.
	const links = (change: Change) => (change.evidence ?? []).some(value => docbankSelector(value) !== undefined);
	async function linkDocbank(job: Job, issue: string, change: Change, cwd: string, read: KataIssue, again: OwnedOptions): Promise<{ change: Change; issue: KataIssue }> {
		const selectors = (change.evidence ?? []).map(docbankSelector);
		if (selectors.every(selector => selector === undefined)) return { change, issue: read };
		if (selectors.includes("")) throw new Error(EMPTY_DOCBANK);
		const ids = new Map<string, string>();
		let after = read;
		try {
			let calls = 0;
			for (const selector of new Set(selectors.filter((s): s is string => s !== undefined))) {
				const key = `${issue}\0${selector}`;
				let id = mem.linkedFiles.get(key);
				if (!id) {
					id = attachmentIdOf(await kata.run(job, ["docbank", "attachments", "link", issue, selector, "--reuse-existing", "--json"], cwd));
					mem.linkedFiles.set(key, id);
					calls++;
				}
				ids.set(selector, id);
			}
			if (calls) {
				after = await owned(job, issue, cwd, again);
				if (after.revision < read.revision || after.revision > read.revision + calls) throw new Error(docbankRaceLine(issue));
			}
		} catch (error) { throw withLinked(error, ids.values(), issue); }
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

	function requireProof(task: Task, ref: string, change: Change): void {
		const problem = proofProblem(change, taskTail(task));
		if (!problem) return;
		// Only missing evidence gets the suggestion: a task that has evidence is refused for its message alone.
		const seen = change.evidence?.some(e => e.trim()) ? undefined : touched.seen.line(windowKey(task));
		throw new Error(`Kata needs ${problem} to close ${ref} ("${task.content}") as done; evidence is ${RULES.evidence}. If it is not verified, block it instead. ${options.blockedStatus === false ? RULES.openPr("block it") : RULES.openPrBlock("block it")}${seen ? `\n${seen}` : ""}`);
	}

	// ------------------------------------------------- items naming a ticket

	const flagKey = (task: Task) => `${namespace}-done:${digest(task.ticket!, task.phase, task.content, String(task.at ?? 0))}`;
	const noteKey = (task: Task, verb: string) => `${namespace}-item:${digest(currentId ?? "", task.ticket!, task.phase, task.content, String(task.at ?? 0))}:${verb}`;
	const note = (job: Job, task: Task, verb: string, body: string, cwd: string) => kata.run(job, ["comment", task.ticket!, "--idempotency-key", noteKey(task, verb), "--body", body], cwd);
	// An item that starts or pauses again is done afresh the next time: its done and notice keys are cleared, so the second done takes the whole path
	// (its comment keeps its key: the same item's second done comment would repeat the first).
	function unflag(task: Task): void {
		const flag = flagKey(task);
		mem.flagged.delete(`${flag}:true`); mem.flagged.delete(`${flag}:false`);
		mem.toldDone.delete(noteKey(task, "native-done"));
	}
	const inPlan = (ref: string) => state.plan.tasks.some(t => hasRef(t.ref, ref) || (t.ticket !== undefined && hasRef(t.ticket, ref)));

	// A ticket whose last working item left in_progress/blocked goes back to pending and ok.
	// An unowned-by-us or closed ticket is left alone.
	// `keepAttention`: a done leaves the ticket's attention as it is; a start or pause clears it.
	async function settleTicket(job: Job, task: Task, cwd: string, keepAttention = false): Promise<void> {
		const ticket = task.ticket!;
		if (state.named.some(other => other !== task && other.ticket === ticket && WORKING.has(other.status))) return;
		let decision: KataIssue;
		try { decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }); }
		catch (error) { debug(error); return; }
		await work(job, ticket, META.status, "pending", cwd, keepAttention ? decision : await clearAttention(job, ticket, cwd, decision));
	}

	// An item works its ticket: start claims it, done comments and the last done item closes it,
	// drop only comments. A closed ticket is never reopened and never replaced by a new issue.
	async function transitionNamed(job: Job, task: Task, to: Status, change: Change, cwd: string, asked: boolean): Promise<void> {
		const from = task.status, ticket = task.ticket!;
		if (delegates.holds(ticket)) throw new Error(delegatedMessage("ticket", ticket, wording));
		if (to === "completed") requireProof(task, ticket, change);
		if (to === "abandoned") {
			refuseTicketClose(task, change);
			await note(job, task, "drop", leftPlan("Dropped", task, change), cwd);
			if (WORKING.has(from)) await settleTicket(job, task, cwd);
		} else {
			const shown: KataIssue = (await kata.show(job, ticket, cwd)).issue;
			if (shown.status !== "open") {
				if (to !== "pending") throw new Error(ticketClosedLine(ticket, task.content));
			} else if (to !== "completed") {
				await mark(job, ticket, task, from, to as "in_progress" | "pending" | "blocked", change, cwd, await owned(job, ticket, cwd, { mayClaim: true, who: TICKET }));
			} else {
				let decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET });
				const last = !state.named.some(other => other !== task && other.ticket === ticket && OPEN.has(other.status));
				// Only the done that closes the ticket links its Docbank files, to the ticket the close cites them on; any other keeps the evidence as written in its note.
				let sent = change;
				if (last) ({ change: sent, issue: decision } = await linkDocbank(job, ticket, change, cwd, decision, { mayClaim: "check", who: TICKET }));
				await note(job, task, "done", `Todo item done: "${task.content}"\n${proofMessage({ message: sent.message, evidence: shownEvidence(sent) })}\nEvidence: ${shownEvidence(sent).join(", ")}`, cwd);
				if (last) {
					try { await closeTicket(job, task, decision, sent, cwd, asked); } catch (error) { throw withLinked(error, Object.keys(sent.linked ?? {}), ticket); }
					if (from === "blocked") await kata.show(job, ticket, cwd).then(shown => clearAttention(job, ticket, cwd, shown.issue)).catch(debug);
				}
				else if (WORKING.has(from)) await settleTicket(job, task, cwd);
			}
		}
		task.status = to;
		if (to !== "blocked") { task.blocker = undefined; task.pr = undefined; }
		if (OPEN.has(to)) unflag(task);
	}

	function addNamed(phase: string, content: string, ticket: string) {
		state.named.push({ ref: `item:${digest(phase, content)}`, content, phase, status: "pending", ticket, at: nextStamp() });
		state.tidied.delete(ticket);
	}
	const localTask = (phase: string, content: string): Task => ({ phase, content, ref: `local-${digest(phase, content)}`, status: "pending", at: nextStamp() });

	// Resolve and check every ticket the new items name before anything is created: an unresolvable, closed, or foreign-owned
	// ticket fails the whole call. Every such item is checked and named (UnresolvedItem); a Kata error that says nothing of the ticket (an outage, a refused read) fails at once.
	async function resolveNamed(job: Job, items: { phase: string; content: string }[], cwd: string, isNew: (item: { phase: string; content: string }) => boolean): Promise<Map<string, string>> {
		const tickets = new Map<string, string>(), checked = new Map<string, string>(), unresolved: { item: Unresolved; message: string; cause?: unknown }[] = [];
		for (const item of items) {
			const ref = itemTicket(item.content)?.ref;
			if (!ref || !isNew(item)) continue;
			let ticket = checked.get(ref);
			if (!ticket) {
				const skip = (why: Unresolved["why"], message: string, at = ref, cause?: unknown) => { unresolved.push({ item: { content: item.content, ref: at, why }, message: itemNotCreatedLine(item.content, message), cause }); };
				let shown: KataIssue;
				try { shown = (await kata.show(job, ref, cwd)).issue; }
				catch (error) {
					const message = unresolvableRefLine(ref, messageOf(error));
					if (!isKataCode(error, "issue_not_found") && !isKataCode(error, "project_not_initialized")) throw new Error(itemNotCreatedLine(item.content, message), { cause: error });
					skip("missing", message, ref, error);
					continue;
				}
				ticket = await kata.qualify(job, shown, cwd, ref);
				// A ticket this session's own delegate was assigned and has closed joins the plan as completed: the next read of the ticket completes the item.
				if (shown.status !== "open" && !delegates.tookRef(ticket)) { skip("closed", `names ${ref}, which is already closed; the plugin never reopens a ticket.`); continue; }
				// A ticket this session's own delegate holds joins the plan as it would have had the plan held it first: the delegate keeps it.
				if (shown.status === "open" && !delegates.liveHolder(ticket)) {
					try { await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }); }
					catch (error) {
						const message = `cannot work ${ticket}: ${messageOf(error)}`;
						// Only the check's own refusal says another owner holds it: a Kata error or an outage says nothing of the owner.
						if (error instanceof KataError || outageOf(error)) throw new Error(itemNotCreatedLine(item.content, message), { cause: error });
						skip("held", message, ticket, error);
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

	// The last item of a ticket is done: close it with that item's evidence. Kata
	// refuses a ticket with open children; it stays open and says why once. When
	// every open child is a task of this plan the close is held (see settlement.ts)
	// as they close; an umbrella with children outside the plan stays open.
	async function closeTicket(job: Job, task: Task, decision: KataIssue, change: Change, cwd: string, asked: boolean) {
		const ticket = task.ticket!;
		const request: PendingClose = { key: noteKey(task, "close"), message: `${proofMessage({ message: change.message, evidence: shownEvidence(change) })} ${taskTail(task)}`, evidence: change.evidence!, ...(asked && isLeadCall(job) ? { label: true as const } : {}), cwd };
		try { await closeWith(job, ticket, decision, request); }
		catch (error) {
			if (!isKataCode(error, "parent_has_open_children")) throw error;
			const shown: KataShow = await kata.show(job, ticket, cwd);
			const open = openChildren(shown, ticket);
			const many = open.length !== 1;
			const ours = open.every(ref => state.plan.tasks.some(t => (t.ticket ?? t.ref) === ref) || delegates.isChild(ref));
			if (ours) settlement.pendTicketClose(ticket, { ...request, key: noteKey(task, "close-after-children") }, cwd);
			const why = ticketBlockedByChildrenLine(ticket, open.length);
			await note(job, task, "blocked", ours
				? ticketRetriesLine(why, open.length)
				: `${why} ${many ? "They are" : "It is"} outside this todo plan, so close the ticket yourself once ${many ? "they are" : "it is"} done.`, cwd);
		}
	}

	async function closeWith(job: Job, ticket: string, decision: KataIssue, request: PendingClose) {
		await settlement.close(job, doneCloseArgs(ticket, decision.revision, request.message, request.evidence, { key: request.key }), request.cwd);
		mem.closes++;
		mem.ticketClosed.set(ticket, true);
		if (request.label) labelLead(ticket);
		await tidy(job, ticket, request.cwd, afterClose(decision, "done")).then(() => { state.tidied.add(ticket); }, debug);
	}

	// Kata wants WONTFIX_MIN characters for wontfix; the task and plan context supply that around the caller's reason. The ref
	// tells two tasks of one title apart: with Kata's close throttle on, a close that repeats a sibling's message is
	// refused (`duplicate_message`).
	function wontfix(verb: string, task: Task, change: Change): string {
		return `${verb} from the todo plan under ${state.plan.parent}: "${task.content}" (${task.ref}). Reason: ${whyDropped(change)}. This task was intentionally retired from the plan without asserting completion.`;
	}

	// A ticket item's drop or rm only comments on its ticket, so a close reason it cites cannot take effect: refused, nothing changed.
	function refuseTicketClose(task: Task, change: Change): void {
		const cited = citedClose(change.evidence);
		if (!cited) return;
		// A plan item's text names its issue as a ref does.
		const by = citedRef(cited);
		throw new Error(ticketDropCitedLine(task.ticket!, cited, quoteIfNeeded(by, /^[\w.#:-]+$/)));
	}

	// What a drop, rm or done refuses without asking Kata, checked on every resolved task before the first changes: a task a delegate holds or another
	// session started, a ticket item's cited reason, a done without proof. What only Kata's own state decides (ownership of the issue, a ticket closed
	// meanwhile) can still refuse part way.
	function refuseBeforeChanging(tasks: Task[], to: Status, change: Change, removing = false): void {
		for (const task of tasks) {
			const ref = task.ticket ?? task.ref;
			if (to !== "completed") { if (task.ticket) refuseTicketClose(task, change); else citedClose(change.evidence); }
			// A removed ticket item is only dropped from the plan; every other change of a task checks who holds it.
			if (removing && (task.ticket || !OPEN.has(task.status) || state.plan.local)) continue;
			if (task.holder && !task.ticket) throw new OwnershipRefused(...ownership.held(task.ref, task.holder, wording.retryTakeover));
			if (task.ticket ? delegates.holds(ref) : task.delegated || delegates.holds(ref)) throw new Error(delegatedMessage(task.ticket ? "ticket" : "task", ref, wording));
			// A local plan asks for no proof.
			if (to === "completed" && (task.ticket || !state.plan.local)) requireProof(task, ref, change);
		}
	}

	const delegatedTask = (t: Task) => t.delegated || delegates.holds(t.ticket ?? t.ref);
	const leads = (t: Task) => !delegatedTask(t) && !t.holder;
	// A task the lead leaves to a delegate says so, naming the delegate where this session has one that runs. A task that is completed or abandoned is no longer left to anyone.
	const liveHolderOf = (t: Task) => OPEN.has(t.status) ? delegates.liveHolder(t.ticket ?? t.ref) : undefined;
	const delegation = (t: Task) => {
		if (!OPEN.has(t.status)) return "";
		if (delegatedTask(t)) return delegatedMark(liveHolderOf(t));
		const label = options.workflow?.waitLabel(t.ref);
		return label ? ` — waiting on Workflow ${label}` : "";
	};

	async function remove(job: Job, task: Task, change: Change, cwd: string, forget = false, call?: Call): Promise<void> {
		if (task.ticket) {
			const working = WORKING.has(task.status);
			refuseTicketClose(task, change);
			if (OPEN.has(task.status)) await note(job, task, "rm", leftPlan("Removed", task, change), cwd);
			state.named = state.named.filter(t => t !== task);
			state.plan.tasks = state.plan.tasks.filter(t => t !== task);
			if (working) await settleTicket(job, task, cwd);
			return;
		}
		// `forget`: an init that leaves a task parked on its PR's merge out forgets it, not closes it: it stays open under its parent and closes with `--pr` after the merge.
		// An explicit rm closes it as wontfix like any open task.
		if (state.plan.local || (forget && task.waiting)) { state.plan.tasks = state.plan.tasks.filter(t => t !== task); return; }
		const closed = OPEN.has(task.status);
		if (closed) {
			try { await transition(job, task, "abandoned", { ...change, remove: true }, cwd, undefined, true, call); }
			catch (error) {
				// A close Kata defers leaves the task open for a while, and an open blocker holds its dependants: free them now. A close that lands frees them itself.
				if (error instanceof ClosePending) await rebaseClose(job, task.ref, cwd, await unblockDependants(job, task, cwd));
				throw error;
			}
		}
		// After the close above, the revision is the one our own writes left (`task.revision`): the mark is guarded by it, so no read.
		const row = closed ? loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref) : undefined;
		const decision = row && task.revision !== undefined ? { ...row, revision: task.revision } : await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision: task.revision });
		await work(job, task.ref, META.removed, true, cwd, decision);
		state.plan.tasks = state.plan.tasks.filter(t => t !== task);
		loaded = loaded.filter(c => c !== row);
		settlement.cancelTaskClose(task.ref);
	}

	// Takes `task` out of the blockers of the open tasks that wait on it, as the plan last read them from Kata, and returns how many
	// links it removed. Best effort: a link left behind only holds the dependant back.
	async function unblockDependants(job: Job, task: Task, cwd: string): Promise<number> {
		let removed = 0;
		for (const child of loaded) {
			if (child.status !== "open" || !child.blocked_by?.some(b => b.qualified_id === task.ref)) continue;
			await kata.run(job, ["edit", qualifiedRef(child, state.plan.parent!), "--remove-blocked-by", task.ref], cwd).then(() => removed++, debug);
		}
		return removed;
	}

	// Kata after 0.24 bumps both ends of a link write: a close pended on `ref` moves past the `bumps` revisions our own links added,
	// so the drain does not take them for another writer's change. Best effort: a failed read leaves the close to be dropped.
	async function rebaseClose(job: Job, ref: string, cwd: string, bumps: number): Promise<void> {
		if (!bumps || !settlement.hasTaskClose(ref)) return;
		try { settlement.rebaseTaskClose(ref, (await kata.show(job, ref, cwd)).issue.revision, bumps); }
		catch (error) { debug(error); }
	}

	// A task whose close the plugin still owes (throttled, or held for its children) is neither sent back to pending nor started again by the plugin: both would change the item the close stands on.
	const closing = (ref: string) => settlement.hasTaskClose(ref) || held.has(ref);

	// Auto-start, run by init and done only, begins a plain task: a ticket item is never started by it, as claiming a ticket is the model's call, made with an explicit start.
	function nextTask(tasks: Task[]): Task | undefined {
		if (!autoStart || tasks.some(t => t.status === "in_progress" && leads(t))) return;
		return phasesOf(tasks).flatMap(p => p.tasks).find(t => t.status === "pending" && !t.waiting && leads(t) && !t.ticket && !closing(t.ref));
	}

	async function advance(job: Job, cwd: string): Promise<void> {
		const next = nextTask(state.plan.tasks);
		if (next) await transition(job, next, "in_progress", {}, cwd);
	}

	// A delegate's `todo` plans under its own issue, so that issue is no task of it. A `done`, `drop` or `block` that names it, by its ref or
	// its title, is refused with the commands that finish it (before any looser match, which could pick a sub-task whose title only contains
	// it). A sub-task that bears that exact name is what the call means.
	// Answers the ref a full id was pinned to, which `resolve` then takes in its place, so the id is pinned once.
	async function refuseOwnIssue(job: Job, target: string | undefined): Promise<string | undefined> {
		if (!target) return;
		const ref = state.assignedRef, binding = state.assignedBinding, teammate = state.sessionTeammate;
		if (!ref || !binding || !teammate) return;
		if (state.plan.tasks.some(t => t.content === target || hasRef(t.ref, target) || listedName(t) === target)) return;
		let named = hasRef(ref, target), pinnedTo: string | undefined;
		// A full 26-character id names the issue too: it is pinned to the ref it stands for.
		if (!named && !state.plan.local && FULL_ID_REF.test(target)) {
			pinnedTo = await kata.pin(job, target, state.plan.workspace).catch(() => undefined);
			named = !!pinnedTo && sameRef(pinnedTo, ref);
		}
		if (!named) {
			try {
				if (state.assignedTitle?.ref !== ref) state.assignedTitle = { ref, title: (await kata.show(job, ref, binding.workspace)).issue.title };
				named = state.assignedTitle.title.trim().toLowerCase() === target.trim().toLowerCase();
			} catch (error) { if (isKataCode(error, "issue_not_found")) return pinnedTo; throw error; }
		}
		if (!named) return pinnedTo;
		const command = delegateCommand(options.executable, teammate, binding);
		throw new Error(assignedIssueLine(target, ref, command, quote(ref)));
	}

	async function resolve(job: Job, target: string | undefined, phase: string | undefined, fallback: "active" | "none"): Promise<Task[]> {
		if (phase && !target) {
			const tasks = state.plan.tasks.filter(t => t.phase === phase);
			if (tasks.length === 0) throw new Error(`No phase "${phase}". Phases: ${phasesOf(state.plan.tasks).map(p => p.name).join(", ") || "none"}`);
			return tasks;
		}
		if (!target) {
			// Never guess between two active tasks: closing one closes it with this evidence. A task another session started
			// counts too: the caller may mean it, and closing this session's own task with that evidence would be wrong.
			const active = state.plan.tasks.filter(t => t.status === "in_progress" && leads(t));
			const held = state.plan.tasks.filter(t => t.status === "in_progress" && t.holder);
			if (fallback === "active" && active.length === 1 && !held.length) return active;
			if (fallback === "active" && active.length + held.length > 1) throw new Error(severalActiveLine([...active, ...held].map(t => t.content)));
			throw new Error(NAME_THE_TASK);
		}
		if (!state.plan.local && !state.plan.tasks.some(t => t.content === target) && FULL_ID_REF.test(target)) target = await kata.pin(job, target, state.plan.workspace);
		const name = target;
		// A name copied from an earlier result lists a ticket item with its ref after it, as `<content> (<ref>)`.
		const exact = state.plan.tasks.filter(t => t.content === name || hasRef(t.ref, name) || listedName(t) === name || withRef(t) === name);
		if (exact.length === 1) return exact;
		// `<ref>: <text>`, as a ticket item is written: the ref names the task (itself, its ticket, or the ticket's ref after a move) and the text is its content.
		const written = /^(\S+):\s+(\S[\s\S]*)$/.exec(name);
		if (written && !exact.length) {
			const [, ref, rest] = written;
			const text = rest!.trim().toLowerCase();
			const pinned = QUALIFIED_REF_ONLY.test(ref!) && !state.plan.local ? await kata.pin(job, ref!, state.plan.workspace).catch(() => undefined) : undefined;
			const names = (t: Task) => hasRef(t.ref, ref!) || (t.ticket !== undefined && hasRef(t.ticket, ref!)) || (pinned !== undefined && (t.ref === pinned || t.ticket === pinned));
			const bare = (t: Task) => t.content.toLowerCase() === text || withRef(t).toLowerCase() === text;
			const named = state.plan.tasks.filter(t => bare(t) && names(t));
			if (named.length === 1) return named;
		}
		if (QUALIFIED_REF_ONLY.test(target) && !exact.length && !state.plan.local) {
			// A short id is only unique per project: compare the ticket the ref names now, never its short id alone.
			const pinned = await kata.pin(job, target, state.plan.workspace).catch(() => undefined);
			const moved = state.plan.tasks.filter(t => t.ref === pinned);
			if (moved.length === 1) return moved;
		}
		const needle = target.toLowerCase();
		const fuzzy = state.plan.tasks.filter(t => t.content.toLowerCase().includes(needle));
		if (fuzzy.length === 1) return fuzzy;
		throw new Error(
			`${fuzzy.length ? "Ambiguous" : "No"} task "${target}". Tasks: ${state.plan.tasks.map(t => `"${t.content}"${startsWithRef(t) ? "" : ` (${t.ticket ?? t.ref})`}`).join(", ") || "none"}`,
		);
	}

	// An item named as the plan view lists it drops the view's ' (<ticket or ref>)' suffix, and a new ticket item drops
	// a trailing ' (<ref>)' that repeats its own ticket. An item already in the plan under that exact content keeps it.
	function withoutListedSuffix(content: string): string {
		const task = state.plan.tasks.find(t => t.content === content) ?? state.plan.tasks.find(t => listedName(t) === content);
		if (task) return task.content;
		const ref = itemTicket(content)?.ref, suffix = ` (${ref})`;
		return ref && content.endsWith(suffix) ? content.slice(0, -suffix.length) : content;
	}

	function parentSources(ctx: HostContext, initRef?: string, assigned: ParentSources["assigned"] = { ref: state.assignedRef, workspace: state.plan.workspace }): ParentSources {
		return { path, cwd: ctx.cwd, assigned, explicit: configuredRef(), initRef, stored: state.plan.parent ? { parent: state.plan.parent, workspace: state.plan.workspace } : undefined };
	}

	// Creates the session's automatic parent. When the key replays a parent that is closed or that a person deleted, the new parent
	// takes a key derived from that one, so a retry, the lead and its pi children all reach the same issue. `scope`: for a plan moved to another folder's project
	// (`todo init` with `workspace`), that project and the parent it left, so a retry reaches the same new parent and a later move into the same project makes another.
	async function createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, teammate?: string, body?: string, delegated = false, scope?: string): Promise<Created> {
		const args = [...(where.project ? ["--project", where.project] : []), ...(where.label ? ["--label", where.label] : []), "--body", body ?? `Todo plan from ${namespace} session ${sessionId}.`, ...(teammate !== undefined ? ["--teammate", teammate] : []),
			"--meta", `${keys.session}=${sessionId}`, "--meta", `${keys.workspace}=${workspace}`, ...(delegated ? ["--meta", `${keys.title}=${title}`, ...(title === NAMELESS_PLAN_TITLE ? ["--meta", `${keys.titled}=true`] : [])] : []), "--label", keys.label, "--", title];
		let key = `${namespace}-session:${sessionId}${scope ? `:in:${scope}` : ""}`;
		for (const spent = new Set<string>(); ;) {
			const created = await keyedCreate(job, key, args, workspace);
			// A key that replays a closed parent, or a deleted one, hands over to the key derived from that parent, one hop at a time.
			const past = "deleted" in created ? created.deleted : created.issue.status === "closed" ? created.issue.uid : undefined;
			if (past === undefined) return created as Created;
			if (spent.has(past)) { if ("deleted" in created) throw created.error; return created; }
			spent.add(past);
			key = `${namespace}-session:${sessionId}:after:${past}`;
		}
	}

	// The one mark of a session's automatic parent, on an issue this actor owns: the flag, and for the lead `work.attention`.
	// A mark already in place is left, and each write is guarded by the issue's revision. A pi child marks the parent it
	// made for its lead and leaves the lead's work.* alone (`attention: false`).
	async function markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention = true): Promise<void> {
		if (decision.metadata?.[keys.auto] === undefined) decision = await work(job, ref, keys.auto, true, cwd, decision);
		if (attention && decision.metadata?.[META.attention] === undefined) await work(job, ref, META.attention, "ok", cwd, decision);
	}

	// Establishes the plan parent and leaves a closed automatic parent closed: a caller that is about to create a child issue reopens it (`reopenForChild`).
	async function ensureParent(job: Job, params: any, ctx: HostContext): Promise<string | undefined> {
		const choice = await decidePlanParent({
			...parentSources(ctx, params.ref),
			// A Pi child may establish the automatic parent before the lead uses todo.
			session: () => probedSession(job, ctx),
		});
		if (choice.parent && givenBody(params.body) !== undefined) throw new Error(NO_PARENT_BODY);
		if (choice.parent && isExplicitParent(choice) && (choice.provenance === "init" || !namesPlanParent(state.plan.parent, state.aliases, choice.parent))) {
			state.requestedRef = choice.parent;
			try { await adopt(job, choice.parent, ctx); }
			catch (error) { state.bound = false; throw error; }
		}
		if (choice.provenance === "down") { goLocal(ctx); return; }
		if (!state.plan.parent && choice.provenance === "session") { setParent({ ...choice.saved!, parent: choice.parent!, workspace: choice.workspace }); await load(job, choice.workspace); }
		if (state.plan.parent) {
			const ref = state.plan.parent;
			let decision: KataIssue | undefined;
			try { decision = state.plan.auto ? await owned(job, ref, state.plan.workspace, { mayClaim: true, allowClosed: true }) : undefined; }
			catch (error) { orForgotten(error, ref); }
			if (state.plan.parent) {
				if (decision && decision.status !== "closed") await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
				return state.plan.parent;
			}
		}
		if (params.claimed && await adoptClaimed(job, ctx)) return state.plan.parent;
		return newAutomaticParent(job, ctx, params);
	}

	// Creates the session's automatic parent and makes it the plan's: in the session's folder, or in `moved.folder`, the folder `todo init`'s
	// `workspace` named, whose project is `moved.project`.
	// `beforeBind`: runs once the parent exists and before the plan takes it, while the plan is still the one the session had.
	async function newAutomaticParent(job: Job, ctx: HostContext, params: any, moved?: PlanFolder, beforeBind?: (ref: string) => Promise<void>): Promise<string | undefined> {
		const sessionId = sid(ctx);
		if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error(noSessionIdLine());
		const title = ((params.message as string | undefined)?.trim() || host.getSessionName?.() || `Todo plan: ${(params.list ?? []).map((p: any) => p.phase).join(", ") || "tasks"}`).slice(0, TITLE_MAX);
		const cwd = moved?.folder ?? path.resolve(ctx.cwd);
		let where: Awaited<ReturnType<typeof destination>>, created: Created;
		try {
			// A moved plan's folder names its project in its `.kata.toml`, so Kata reads the project from it.
			where = moved ? {} : await destination(job, cwd);
			created = await createAutomaticParent(job, sessionId, title, where, cwd, undefined, givenBody(params.body), !!params.delegated, moved && `${moved.project}${state.plan.parent ? `:from:${state.plan.parent}` : ""}`);
		} catch (error) {
			// A folder with no git ancestor is refused client-side, so the probe never reached the daemon.
			if (moved || !isUnusable(error)) throw error;
			wentDown(error);
			goLocal(ctx); return;
		}
		const { ref } = created;
		await markAutomaticParent(job, ref, cwd, await owned(job, ref, cwd, { mayClaim: true, revision: created.issue.revision }));
		await beforeBind?.(ref);
		setParent({ parent: ref, workspace: cwd, sessionId, auto: true, label: where.label });
		return ref;
	}

	// The folder `todo init`'s `workspace` (or omp's `/todo workspace`) names and the project its `.kata.toml` names. `moves`: that project is not the plan's
	// (with no parent yet, not the project of the session's folder's `.kata.toml`), so the plan gets a new automatic parent there. Refused, changing nothing, when
	// a parent the plan must keep fixes it (KATA_REF, a delegate's assignment, an init `ref`, a parent named explicitly), when Kata is unreachable, or when no
	// `.kata.toml` names a project.
	async function planFolder(params: { workspace?: unknown; ref?: unknown }, ctx: HostContext): Promise<PlanFolder & { moves: boolean }> {
		const given = typeof params.workspace === "string" ? params.workspace.trim() : "";
		if (!given) throw new Error("workspace needs the folder of the repo the work is in, so nothing changed.");
		if (params.ref) throw new Error(INIT_REF_AND_WORKSPACE);
		const fixed = state.assignedRef ? `Your assigned issue ${state.assignedRef}` : configuredRef() ? `KATA_REF (${configuredRef()})` : undefined;
		if (fixed) throw new Error(`${fixed} fixes the plan parent, so workspace is not used and nothing changed.`);
		if (state.plan.local) throw new Error(WORKSPACE_NEEDS_KATA);
		const folder = path.resolve(ctx.cwd, home(given));
		const found = await findKataToml(platform, folder);
		const project = found && projectOfToml(found.text);
		if (!project) throw new Error(noKataTomlLine(folder));
		const here = state.plan.parent ? projectOf(state.plan.parent) : await workspaceProject(ctx.cwd);
		if (project === here) return { folder, project, moves: false };
		if (state.plan.parent && !state.plan.auto) throw new Error(explicitParentKeepsLine(state.plan.parent, project));
		return { folder, project, moves: true };
	}

	// Moves the plan to a new automatic parent in `to.folder`'s project. The automatic parent it leaves keeps its issues: one that holds no work (no child, or only
	// children closed without a claim of work) is closed as wontfix naming the new one (Kata takes a `superseded-by` ref only in the issue's own project); any
	// other is closed by the settlement audit like every automatic parent.
	// `left`: the open tasks of the plan it leaves, closed in their project as replaced once the new parent exists (so a create that fails leaves the old plan whole) and
	// before the plan takes it, so a close Kata defers is retried under the parent it belongs to. The parent left behind records where the plan went (`moved`), so the
	// settlement audit closes it as wontfix once such a close lands; a close that fails is left to the lead, who is told how to close it.
	async function movePlan(job: Job, ctx: HostContext, params: any, to: PlanFolder, left: Task[] = []): Promise<string | undefined> {
		const old = state.plan.auto ? state.plan.parent : undefined, oldWorkspace = state.plan.workspace, oldParent = state.plan.parent;
		const failed: string[] = [];
		const ref = await newAutomaticParent(job, ctx, params, to, async made => {
			if (old) await kata.run(job, ["meta", "set", old, keys.moved, made], oldWorkspace).catch(debug);
			for (const task of left) {
				try { await remove(job, task, { message: `replaced by a new todo plan in ${to.project} (${made})` }, oldWorkspace); }
				catch (error) {
					if (error instanceof ClosePending) continue;
					debug(error);
					failed.push(`Kata: the plan moved to ${made}, but closing ${task.ref} ("${task.content}") in ${projectOf(task.ref)} failed (${messageOf(error)}); close it with ${wontfixCommand(task.ref)}.`);
				}
			}
		});
		if (!ref) return ref;
		// A line queued about this project for the plan it left asks for what was just done.
		if (oldParent) mem.lead.told(`work-folder:${oldParent}:${to.project}`);
		for (const [i, line] of failed.entries()) tellLead(`moved-left:${ref}:${i}`, line);
		if (old) await retireLeft(job, old, oldWorkspace, ref).catch(debug);
		return ref;
	}

	async function retireLeft(job: Job, old: string, workspace: string, by: string): Promise<void> {
		const shown = await kata.show(job, old, workspace);
		if (shown.issue.status !== "open" || (shown.children ?? []).some(c => c.status !== "closed" || !NO_PROOF_REASONS.has(c.closed_reason ?? ""))) return;
		const decision = await owned(job, old, workspace, { revision: shown.issue.revision });
		await kata.run(job, ["close", old, "--if-match", String(decision.revision), "--wontfix", "--message", `This session moved its plan to ${by}, in project ${projectOf(by)}; this parent held no completed work.`], workspace);
		settlement.dropAutoParent(old);
	}

	// Lists a delegate in the body of an automatic parent made for delegates (the one carrying `keys.title`, the title the plugin gave it). The
	// title follows the first delegate, then the first two, only when the parent was made with the fallback title and nobody changed it since.
	// A `todo init` parent with plan tasks keeps its title. Other processes (pi children) edit the same body without a revision guard, so after the
	// write the body is read again and the line added again while it is missing.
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
				try { await kata.run(job, ["meta", "set", where.parent, keys.title, pending, "--if-match", String(now.revision)], where.workspace); pending = undefined; }
				catch (error) { debug(error); }
			}
		}
		if (!landed) throw new Error(`The line for ${delegate.name ?? "a delegate"} did not stay in the body of ${where.parent}.`);
	}

	// A delegate is about to need a parent and the plan has none: an issue the lead's shell claimed (a command the plugin did not read as binding, or that
	// failed after Kata applied it) becomes the parent when Kata shows it open and owned by this session's actor, as a proven claim would have. Newest claim first.
	async function adoptClaimed(job: Job, ctx: HostContext): Promise<boolean> {
		if (configuredRef() || hasPlanned() || state.plan.local) return false;
		for (const note of [...mem.claimNotes.values()].reverse()) {
			if (!note.workspace || note.outcome) continue;
			try {
				await owned(job, note.ref, note.workspace);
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

	// About to create a child issue under the plan parent: an automatic parent that is closed is reopened and marked.
	async function reopenForChild(job: Job): Promise<void> {
		const decision = await reopenParent(job);
		if (decision && state.plan.parent) await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
	}

	async function reopenParent(job: Job) {
		if (!state.plan.parent || !state.plan.auto) return;
		const decision = await owned(job, state.plan.parent, state.plan.workspace, { mayClaim: true, allowClosed: true });
		return decision.status === "closed" ? reopen(job, state.plan.parent, state.plan.workspace, decision) : decision;
	}

	// How many block, drop and rm calls this session ran, and its value when each deferred done was told: the retry of a done starts the next task only if it is unchanged.
	async function closeTask(job: Job, args: string[], task: Task, to: Status, change: Change, cwd: string) {
		try { await settlement.close(job, args, cwd); mem.closes++; }
		catch (error) {
			if (isKataCode(error, "parent_has_open_children")) {
				if (to === "completed" && !task.ticket) await holdForChildren(job, args, task, cwd);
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

	// The close of a plain task whose Kata refused it for open children, held (see held-close.ts) when each of them is a child issue of a Workflow agent that shared the item: it is retried
	// whole, with its message, comment and evidence, once they close. The open children, or undefined when the close is not held (anything else Kata refuses stays the caller's error).
	async function holdTaskClose(job: Job, ref: string, cwd: string, written: string[], holder: string): Promise<string[] | undefined> {
		const shown = await kata.show(job, ref, cwd);
		if (shown.issue.status !== "open") return undefined;
		const open = openChildren(shown, ref);
		if (!open.length || held.stranded(shown, ref, undefined).length) return undefined;
		held.hold(ref, cwd, { args: written, holder, mark: held.markOf(shown.issue) });
		persist(job);
		return open;
	}

	// A held close dropped (the item is no longer the finished one it was made for): the lead is told.
	function dropHeld(ref: string, reason: string) {
		tellLead(`close-dropped:${ref}`, closeDroppedLine(ref, reason), undefined, { keep: true, repeat: true });
	}

	// A drop Kata refused for open children: the error says which, and what to do instead. The hold the item may carry stays (a block of the item cancels it).
	async function dropRefused(job: Job, task: Task, cwd: string, error: KataError): Promise<KataError> {
		const open = await kata.show(job, task.ref, cwd).then(shown => openChildren(shown, task.ref), () => []);
		return new KataError(dropRefusedLine(task.content, task.ref, open, held.has(task.ref)), error.info);
	}

	async function holdForChildren(job: Job, args: string[], task: Task, cwd: string) {
		const open = await holdTaskClose(job, task.ref, cwd, args, LEAD);
		if (!open) return;
		throw new ChildrenHeld(doneHeldLine(task.content, task.ref, open));
	}

	async function closeHeld(job: Job, ref: string, { args, key, cwd }: HeldClose) {
		const request = { key, cwd };
		const decision = await owned(job, ref, request.cwd, { mayClaim: "check" });
		// Kata refuses `--docbank` (either form) beside the revision guard and the key: such a close goes as written, and the drain has just read the item it stands on.
		const guard = args.some(arg => arg === "--docbank" || arg.startsWith("--docbank=")) ? [] : ["--if-match", String(decision.revision), "--idempotency-key", request.key];
		await settlement.close(job, [...args, ...guard], request.cwd);
		mem.closes++;
		// The close's own reason decides what the item is left as: a held drop is wontfix, not done.
		const reason = args.includes("--wontfix") ? "wontfix" : args.includes("--duplicate-of") ? "duplicate" : args.includes("--superseded-by") ? "superseded" : args.includes("--audit-no-change") ? "audit-no-change" : "done";
		await tidyAfterClose(job, ref, request.cwd, afterClose(decision, reason)).catch(debug);
		if (state.plan.tasks.some(t => t.ref === ref || t.ticket === ref)) await load(job, state.plan.workspace).catch(debug);
	}

	async function performTask(job: Job, pending: TaskClose) {
		const { task, change, cwd } = pending;
		if (change.remove) await remove(job, task, change, cwd);
		else await transition(job, task, pending.to, change, cwd);
		// A deferred done auto-starts the next task at its retry only when no block, drop or rm ran since it (those mean "not this one"); nextTask starts nothing while a task is in progress.
		const quiet = mem.deferredDone.get(task.ref) === mem.stopOps;
		mem.deferredDone.delete(task.ref);
		if (state.plan.tasks.some(t => t.ref === task.ref)) { await load(job, state.plan.workspace); if (pending.to === "completed" && quiet) await advance(job, state.plan.workspace); }
	}

	async function flagDropped(job: Job, ref: string, cwd: string, error: unknown) {
		const code = error instanceof KataError ? error.code : undefined;
		const body = gaveUpLine(ref, MAX_FAILURES, code, messageOf(error));
		await flagForReview(job, { ref }, `${namespace}-gave-up:${digest(ref, body)}`, body, cwd);
	}

	async function drain(job: Job) { return sweep(job, options.closeParent !== "shutdown"); }
	async function sweep(job: Job, closeParents: boolean | (() => boolean), ending = false) {
		// A deleted automatic parent takes its plan tasks' pending closes with it: the load forgets it before they run.
		if (state.plan.parent && state.plan.auto && settlement.hasPlanCloses(state.plan.parent)) await load(job, state.plan.workspace).catch(debug);
		await delegates.settle(job);
		if (state.plan.local && currentCtx) await replayLocal(job, currentCtx).catch(debug);
		await settlement.drain(job, { parents: closeParents, ending });
		if (state.plan.local) settlement.schedule();
		persist(job);
	}

	// ---------------------------------------------------------------------- ops

	function refuseDropped(replace: boolean, tasks: Task[], wanted: Set<string>): void {
		const open = tasks.filter(t => OPEN.has(t.status) && !t.waiting && !runMade(t) && !wanted.has(itemKey(t)));
		// A replace that would remove tasks their delegates hold is refused whole, before any write.
		const delegated = replace ? open.filter(delegatedTask) : [];
		if (delegated.length) throw new Error(initDelegatedLine(delegated.map(t => t.ticket ?? t.ref)));
		const held = open.filter(t => t.holder);
		if (replace && held.length) throw new Error(leavesOutHeldLine(held, wording));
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
		if (!session) throw new Error("takeover needs a lead session with an id; nothing was taken over.");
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
			if (heldBySession(current, state.ownSessions) === previous) await work(job, task.ref, SESSION_KEY, session, cwd, current);
			taken.add(task.ref);
		}
		return taken;
	}

	// A lead that ends gracefully (shutdown, or a switch to another session) releases the tasks it holds, so the next
	// session continues them without a takeover; a crash releases nothing, and those still need one. A fork that replaces
	// its source in this process inherits the source's tasks (settleFork) when it works the same plan parent, so its own end
	// releases them later; a fork whose history predates that plan gets nothing, and the tasks are released. The source's
	// tasks come from the source's own plan: captured before the switch rebinds (omp), or left by the source's instance at
	// its fork shutdown (pi, which starts a new instance for the fork). A fork started elsewhere leaves its source's alone.
	// A task whose close waits to retry keeps its mark: moving it changes the task's revision, which voids that close.
	function leaving(session = currentId): Leaving | undefined {
		if (!session || !state.plan.parent || state.plan.local) return undefined;
		const refs = state.plan.tasks.filter(t => !t.ticket && !t.delegated && !t.holder && WORKING.has(t.status) && !settlement.hasTaskClose(t.ref)).map(t => t.ref);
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
	async function endLead(job: Job, prepare?: () => Promise<void> | void): Promise<Leaving | undefined> {
		await load(job, state.plan.workspace).catch(debug);
		await prepare?.();
		await sweep(job, true, true);
		return leaving();
	}
	// A main session starts: the session it replaces ends (its attention, its tasks) or hands its tasks to this fork, then this one binds and its attention
	// starts. `session.start` runs it, and so does every other entry of a native host that finds a new main session first (a mirrored list, a guarded call,
	// `/todo ref`, a prompt: omp may deliver any of them before `session_start`), so the switch is handled once, whichever comes first.
	async function enterSession(job: Job, ctx: HostContext, begin: { forked?: boolean; source?: Leaving; attention?: Promise<AttentionDecision>; live?: ReadonlySet<string> } = {}, opts: BindOptions = {}): Promise<void> {
		const id = sid(ctx), explicit = configuredRef();
		// A switch away from a bound lead ends it; a switch to its own fork hands its tasks on (settleFork).
		const forkOf = forkSource(ctx);
		const switchedToFork = !!currentId && forkOf === currentId && state.bound;
		const ending = currentId && id && currentId !== id && state.bound && !switchedToFork ? leaving() : undefined;
		let source: Leaving | undefined;
		if (switchedToFork) source = leaving();
		// pi: the source's instance handed over what it left at its fork shutdown (read below, after bind, if it did not).
		else if (begin.forked && forkOf) source = begin.source;
		// The previous session ended whether or not this one binds: its attention, its tasks and its fork's share go either way.
		const unbound = await bind(job, ctx, begin.live ? { ...opts, live: begin.live } : opts).then(() => undefined, (error: unknown) => ({ error }));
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

	async function enterPlan(job: Job, ctx: HostContext, opts: BindOptions = {}): Promise<void> {
		if (!state.bound || currentId !== sid(ctx)) await enter(job, ctx, opts);
		currentCtx = ctx;
		nativeMirror.nativeFromBranch(ctx);
		currentId ||= sid(ctx);
	}

	const NO_PARENT_BODY = BODY_NO_AUTO_PARENT;
	const givenBody = (body: unknown): string | undefined => typeof body === "string" && body.trim() ? body.trim() : undefined;

	// `call` tallies what this call did, for its result (see `Call`).
	async function apply(job: Job, params: any, ctx: HostContext, call: Call = newCall()): Promise<string> {
		if (givenBody(params.body) !== undefined) {
			const items: string[] = params.items?.length ? params.items : params.task ? [params.task] : [];
			if (params.op === "init" && params.ref) throw new Error(BODY_WITH_REF);
			if (params.op === "append" && items.length !== 1) throw new Error(BODY_SEVERAL_ITEMS);
			if (params.op === "append" && itemTicket(items[0])) throw new Error(BODY_TICKET_ITEM);
			if (params.op !== "init" && params.op !== "append") throw new Error(`body is for init or append, not ${params.op}, so nothing changed.`);
		}
		await enterPlan(job, ctx, { replay: params.op === "view", initRef: params.ref ?? (!state.bound ? state.requestedRef : undefined) });
		if (state.plan.local) {
			try { await replayLocal(job, ctx); }
			catch (error) { if (params.op !== "view") throw new Error(replayFailedLine(messageOf(error)), { cause: error }); }
		}
		let cwd = state.plan.workspace;
		const change: Change = { message: params.message?.trim() || undefined, evidence: params.evidence?.filter((e: string) => e.trim()), reason: params.reason?.trim() || undefined };
		const op = params.op as (typeof TODO_OPS)[number];
		if (op === "view") {
			await load(job, cwd);
			await drain(job);
			return render(state.plan, wording, delegation);
		}
		if (op === "init") {
			if (params.takeover === true) throw new Error(initTakeoverLine(wording));
			const desired: { phase: string; content: string }[] = (params.list?.length
				? params.list.flatMap((p: any) => p.items.map((content: string) => ({ phase: p.phase, content })))
				: (params.items ?? []).map((content: string) => ({ phase: params.phase || "Tasks", content })))
				.map((d: { phase: string; content: string }) => ({ ...d, content: withoutListedSuffix(d.content) }));
			if (desired.length === 0) throw new Error("init needs list (phases with items) or items.");
			if (desired.some(d => !d.content.trim() || !d.phase.trim())) throw new Error(BLANK_NAMES);
			const wanted = new Set(desired.map(itemKey));
			const resolved = await resolveNamed(job, desired, state.plan.workspace, d => !state.named.some(t => itemKey(t) === itemKey(d)));
			call.tickets = [...resolved.values()];
			if (state.plan.parent && state.plan.auto) await load(job, state.plan.workspace);
			// `workspace` naming another project's folder: a new automatic parent is made there, and the plan's open tasks are closed as replaced where they are.
			const moving = params.workspace !== undefined ? await planFolder(params, ctx) : undefined;
			if (moving?.moves) {
				if (!needsParent(desired.map(d => d.content))) throw new Error(WORKSPACE_TICKETS_ONLY);
				const left = state.plan.tasks.filter(t => !t.ticket && !runMade(t) && OPEN.has(t.status) && !t.waiting);
				if (left.length && params.replace !== true) throw new Error(workspaceLeavesOpenLine(moving.project, state.plan.parent!, left));
				refuseDropped(params.replace === true, state.plan.tasks, new Set(state.plan.tasks.filter(t => t.ticket && wanted.has(itemKey(t))).map(itemKey)));
				await movePlan(job, ctx, params, moving, left);
				// The new parent took the body; the rest of the init runs under it as under any parent.
				params = { ...params, body: undefined };
			}
			const choice = await decidePlanParent(parentSources(ctx, params.ref));
			const target = choice.parent;
			if (givenBody(params.body) !== undefined && (target || !needsParent(desired.map(d => d.content)))) throw new Error(NO_PARENT_BODY);
			if (target) {
				const workspace = choice.workspace;
				const keepsParent = choice.provenance === "init" ? target === state.plan.parent || state.aliases.has(target) : namesPlanParent(state.plan.parent, state.aliases, target);
				const parent = keepsParent && state.plan.parent ? state.plan.parent : await kata.pin(job, target, workspace);
				if (choice.overridden && parent !== await kata.pin(job, choice.overridden, workspace)) throw new Error(refConflictLine(params.ref, target));
				const tasks = planTasks((await showParent(job, parent, workspace)).children ?? [], parent);
				refuseDropped(params.replace === true, [...tasks, ...state.named], wanted);
				const kept = tasks.filter(t => wanted.has(itemKey(t)));
				const affected = new Set(tasks.filter(t => !kept.includes(t) && !runMade(t)));
				const next = nextTask(kept);
				if (next) affected.add(next);
				for (const task of affected) await owned(job, task.ref, workspace, { mayClaim: "check", allowClosed: true, revision: task.revision, known: loadedRow(task) });
			}
			if (!target) refuseDropped(params.replace === true, state.plan.tasks, wanted);
			const creates = needsParent(desired.map(d => d.content));
			if (target || creates) {
				const prior = state.plan.parent;
				await ensureParent(job, params, ctx);
				// An init that binds a different parent starts the plan afresh: a claim seen before it is not news about this plan.
				if (target && state.plan.parent !== prior) mem.claimNotes.clear();
				if (creates && !state.plan.local) await reopenForChild(job);
			}
			cwd = state.plan.workspace;
			await load(job, cwd);
			// ensureParent may have found a parent with open tasks (a restored one, or one a pi child created).
			if (!target) refuseDropped(params.replace === true, state.plan.tasks, wanted);
			for (const task of state.plan.tasks) if (wanted.has(itemKey(task))) settlement.cancelRemoval(task.ref);
			for (const task of state.plan.tasks) {
				if (!wanted.has(itemKey(task)) && !runMade(task)) await remove(job, task, { message: "replaced by a new todo plan" }, cwd, true);
			}
			const have = new Set(state.plan.tasks.map(itemKey));
			// The tasks removed above no longer block, and the plan is not reloaded between these creates.
			const pool = state.plan.tasks.filter(t => wanted.has(itemKey(t)));
			for (const d of desired) if (!have.has(itemKey(d))) {
				const ticket = resolved.get(itemKey(d));
				if (ticket) addNamed(d.phase, d.content, ticket);
				else if (state.plan.local) state.plan.tasks.push(localTask(d.phase, d.content));
				else await create(job, { phase: d.phase, content: d.content, cwd: state.plan.workspace, pool, tickets: call.tickets });
				have.add(itemKey(d));
			}
			await load(job, cwd);
			await advance(job, cwd);
			return render(state.plan, wording, delegation);
		}
		if (op === "block" || op === "drop" || op === "rm") mem.stopOps++;
		const closedBefore = mem.closes;
		let children = await load(job, cwd);
		if (!state.plan.parent && !state.plan.local && !state.named.length && !(op === "append" && mem.endedParent)) throw new Error(noPlanYetLine(wording));
		let taken: Set<string> | undefined;
		if (params.takeover === true) {
			if (!params.task && !(params.phase && ["done", "drop", "rm"].includes(op))) throw new Error("takeover needs the task it takes over; nothing was taken over.");
			taken = await takeOver(job, await resolve(job, params.task, params.phase, "none"), cwd);
			children = await load(job, cwd);
		}
		switch (op) {
			case "append": {
				const items: string[] = (params.items?.length ? params.items : params.task ? [params.task] : []).map(withoutListedSuffix);
				if (items.length === 0) throw new Error("append needs items.");
				if (items.some(content => !content.trim()) || (params.phase !== undefined && !params.phase.trim())) throw new Error(BLANK_NAMES);
				const phase = params.phase || defaultPhase();
				const resolved = await resolveNamed(job, items.map(content => ({ phase, content })), cwd, d => !state.named.some(t => itemKey(t) === itemKey(d) && OPEN.has(t.status)));
				call.tickets = [...resolved.values()];
				const creates = needsParent(items);
				if (creates && !state.plan.parent && !state.plan.local) {
					await ensureParent(job, { list: [{ phase }], message: params.message }, ctx);
					cwd = state.plan.workspace;
					children = await load(job, cwd);
				}
				if (!state.plan.local) {
					for (const child of children) {
						const ref = qualifiedRef(child, state.plan.parent!);
						if (child.metadata?.[META.phase] === phase && items.includes(child.title) &&
							(child.status === "closed" || child.metadata?.[META.removed] === true)) {
							await owned(job, ref, cwd, { mayClaim: "check", allowClosed: true, revision: child.revision });
						}
					}
				}
				if (creates) await reopenForChild(job);
				const pool = [...state.plan.tasks];
				// The rows this append created, to add to the plan without a read; any other outcome reads the parent again.
				const made: KataIssue[] = [];
				let reread = false;
				for (const content of items) {
					const key = itemKey({ phase, content }), ticket = resolved.get(key);
					if (!ticket && itemTicket(content)) continue;
					if (ticket) {
						reread = true;
						state.named = state.named.filter(t => itemKey(t) !== key || OPEN.has(t.status));
						if (!state.named.some(t => itemKey(t) === key)) addNamed(phase, content, ticket);
					} else if (state.plan.local) {
						reread = true;
						const existing = state.plan.tasks.filter(t => itemKey(t) === key);
						if (existing.length > 1) throw new Error(ambiguousLocalLine(content));
						if (!existing.length) state.plan.tasks.push(localTask(phase, content));
					} else {
						const row = await create(job, { phase, content, cwd, pool, given: givenBody(params.body), tickets: call.tickets });
						if (row) made.push(row); else reread = true;
						for (const task of state.plan.tasks.filter(t => itemKey(t) === key)) settlement.cancelRemoval(task.ref);
					}
				}
				if (reread || !made.length) await load(job, cwd);
				else { loaded = [...loaded, ...made]; state.plan.tasks = withNamed(planTasks(loaded, state.plan.parent!)); noteAppeared(); }
				break;
			}
			case "start": {
				const [task] = await resolve(job, params.task, undefined, "none");
				if (task.status === "blocked") {
					// A takeover moves a blocked task to this session as it is: unblocking it is a call of its own.
					if (taken?.has(task.ref)) break;
					throw new Error(`"${task.content}" is blocked; unblock it first.`);
				}
				// A start that sends other tasks back writes to them before its own first guarded write: it reads the task itself, so a stale row stops it first.
				const movesOthers = autoStart && state.plan.tasks.some(other => other !== task && other.status === "in_progress" && leads(other) && !closing(other.ref));
				const decision = state.plan.local || task.ticket ? undefined : await owned(job, task.ref, cwd, { mayClaim: true, allowClosed: !OPEN.has(task.status), revision: task.revision, ...(movesOthers ? {} : { known: loadedRow(task) }) });
				// owned(job) may have returned a closed item a past delegate still marked; it no longer is delegated.
				if (decision) { task.revision = decision.revision; task.delegated = false; }
				if (!OPEN.has(task.status) && !task.ticket) await reopenParent(job);
				// A host whose list says what is in progress (autoStart: false) may have several tasks started.
				const sentBack: string[] = [];
				if (autoStart) for (const other of state.plan.tasks) if (other !== task && other.status === "in_progress" && leads(other) && !closing(other.ref)) { await transition(job, other, "pending", {}, cwd); sentBack.push(`"${other.content}"`); }
				try { await transition(job, task, "in_progress", change, cwd, decision); }
				finally {
					// The lead sees what its start undid, also when the start itself failed; a delegate spawned on an item starts it, so parallel delegates need no start.
					if (sentBack.length) tellLead(`pending:${task.ref}`, `${sentBack.join(", ")} went back to pending: one item of yours is in progress at a time. A delegate spawned on an item starts it, so parallel delegates need no start.`, ctx, { keep: true, repeat: true });
				}
				settlement.cancelTaskClose(task.ref);
				break;
			}
			case "done":
			case "drop": {
				const named = await refuseOwnIssue(job, params.task);
				const tasks = (await resolve(job, named ?? params.task, params.phase, "active")).filter(t => OPEN.has(t.status));
				refuseBeforeChanging(tasks, op === "done" ? "completed" : "abandoned", change);
				for (const task of tasks) await transition(job, task, op === "done" ? "completed" : "abandoned", change, cwd, undefined, true, call);
				break;
			}
			case "rm": {
				const tasks = await resolve(job, params.task, params.phase, "none");
				refuseBeforeChanging(tasks, "abandoned", change, true);
				for (const task of tasks) await remove(job, task, change, cwd, false, call);
				break;
			}
			case "block": {
				// Refused before anything changes: a `pr:` that is not one https URL.
				change.pr = parkedPr(change.evidence);
				const named = await refuseOwnIssue(job, params.task);
				for (const task of await resolve(job, named ?? params.task, undefined, "active")) await transition(job, task, "blocked", change, cwd);
				break;
			}
			case "unblock":
				for (const task of await resolve(job, params.task, undefined, "none")) if (task.status === "blocked") await transition(job, task, "pending", change, cwd);
				break;
			default: {
				const unknown: never = op;
				throw new Error(`Unknown op ${unknown}.`);
			}
		}
		// Only init (above) and done start the next pending task: every other op, a block, drop or rm included, means "not this one", not "go on to the next".
		if (op === "done") await advance(job, cwd);
		// The audit follows any close this op or its sweep's drain landed, a deferred one included.
		await sweep(job, () => options.closeParent !== "shutdown" && mem.closes !== closedBefore);
		return render(state.plan, wording, delegation);
	}

	function view(): PlanView {
		return {
			parent: state.plan.parent, workspace: state.plan.workspace, label: state.plan.label, ...(state.plan.local ? { local: true as const } : {}),
			phases: phasesOf(state.plan.error ? [] : state.plan.tasks).map(p => ({
				name: p.name,
				tasks: p.tasks.map(t => { const held = t.ticket ? liveHolderOf(t) : undefined; return { content: t.content, status: t.status, ref: t.ticket ?? t.ref, ...(t.blocker ? { blocker: t.blocker } : {}), ...(t.pr ? { pr: t.pr } : {}), ...(held ? { held } : {}) }; }),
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
		// A delegate its lead told to leave the issue open is not to close it: it is told nothing of closing it.
		if (delegate && delegates.assignment(ctx)?.leaveOpen) return undefined;
		if (open) on.namedParentTold = false;
		const parent = state.plan.parent;
		if (!parent || state.plan.auto || state.plan.local || state.plan.error) return undefined;
		const ownerDue = !delegate && on.ownerChecked !== parent, closeDue = !open && !on.namedParentTold && hasPlanned();
		return ownerDue || closeDue ? { parent, ownerDue, closeDue } : undefined;
	}
	const planOpen = () => state.plan.tasks.some(t => OPEN.has(t.status));
	// The due lines, marked as said once the read answers, in `on`, the memory of the session the call started in; `open` is read from the plan when the job runs. A read that
	// fails other than by `issue_not_found`, or outlasts `LIMITS.parentReadMs`, leaves them unsaid, for the next result.
	async function namedParentNotices(job: Job, ctx: HostContext, on = mem): Promise<TodoNotice[]> {
		const due = namedParentDue(ctx, planOpen(), on);
		if (!due) return [];
		const { parent, ownerDue, closeDue } = due;
		let issue: KataIssue | undefined;
		try { ({ issue } = await kata.show(job, parent, state.plan.workspace, { timeout: LIMITS.parentReadMs })); }
		catch (error) {
			debug(error);
			if (!isKataCode(error, "issue_not_found")) return [];
		}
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
	const withNotice = (notice: string, planText: string) => ({ text: notice ? `${notice}\n\n${planText}` : planText, notice });
	// The lead's session only: a delegate's call, or a call of a session the core has left behind, takes nothing.
	// A line taken is told: the snapshot is saved again, so a reload does not bring it back.
	const leadLines = (ctx: HostContext): string[] => {
		if (!main(ctx) || sid(ctx) !== currentId) return [];
		// One line for the items made since the last result; an item told before (a retried call replays it) is not told again.
		const cited = [...mem.cited.values()].filter(i => !mem.lead.has(`cited:${i.ref}`));
		mem.cited.clear();
		if (cited.length && !state.plan.local) {
			tellLead(`cited-items:${cited.map(i => i.ref).join(",")}`, citedLine(cited));
			for (const i of cited) mem.lead.told(`cited:${i.ref}`);
		}
		return mem.lead.take();
	};
	// The snapshot holds what a notice taken has marked told: it is saved soon after one is taken, so a reload does not tell it again.
	const saveSoon = () => { void serial(async job => { persist(job); }).catch(debug); };
	// What the lead is owed beyond its plan, taken once: Kata's verdicts on its delegates' comments are read first (within `budget`), then each delegate's
	// finding, failure, untracked and run notices, and the one-time lines queued for the lead.
	async function owedNotices(ctx: HostContext, budget?: number): Promise<{ delegate: TodoNotice[]; lead: string[] }> {
		if (main(ctx)) await bounded(verdicts.poll(), budget);
		const delegate = delegateNotices(ctx), lead = leadLines(ctx);
		if (delegate.length || lead.length) saveSoon();
		return { delegate, lead };
	}
	const unassigned = (ctx: HostContext) => !main(ctx) && !delegates.assignment(ctx);
	const entryRefusal = (ctx: HostContext): "identity" | "unassigned" | undefined =>
		state.boundAgent && state.boundAgent !== agentKey(ctx) ? "identity" : unassigned(ctx) ? "unassigned" : undefined;
	// `quiet`: a /todo of the user, or a call whose result no one reads: it neither says the lead's owed lines nor uses them up.
	function todoCall(params: any, ctx: HostContext, within: Job, { quiet = false }: { quiet?: boolean } = {}): Promise<TodoOutcome> {
		return serial(async (job): Promise<TodoOutcome> => {
			const call = newCall();
			const refusal = entryRefusal(ctx);
			if (refusal === "identity") {
				const text = IDENTITY_CHANGED;
				return { text, notice: text, failed: "identity" };
			}
			try {
				if (refusal === "unassigned") throw new Error(delegates.unassigned(ctx));
				const planText = await apply(job, params, ctx, call);
				// A view carries the owed one-time lines like any result (a lead that only views its plan still hears of a delegate); a quiet call (the user's /todo) is not shown, and neither says nor uses them up.
				// The parent's own lines (`namedParentNotices`) stay with the results that change the plan.
				const notices = params.op === "view" || quiet ? [] : await namedParentNotices(job, ctx);
				// Taken last, with nothing after it that can fail: a call that fails leaves the queue for the next result.
				const { delegate, lead } = quiet ? { delegate: [], lead: [] } : await owedNotices(ctx);
				const owed = delegate.map(noticeLine), queued = lead;
				const option = !quiet && (params.op === "drop" || params.op === "rm") && call.wontfixClosed > 0 ? [WONTFIX_OPTION] : [];
				return withNotice(deletionNotice(params.op === "init"), [planText, ...option, ...owed, ...notices.map(noticeLine), ...queued].join("\n"));
			} catch (err) {
				// A failed initial binding has no authoritative plan to render yet; a deleted parent's notice is one.
				if (!state.bound || !state.plan.parent && !state.plan.local && !state.named.length && !state.deletedParent) state.plan.error = messageOf(err);
				// Kata may have applied part of a batch. A failed reload marks the
				// cached tasks unavailable instead of presenting them as current.
				if (state.plan.parent || state.named.length) await load(job, state.plan.workspace).catch(debug);
				const planText = render(state.plan, wording, delegation);
				// A drop or rm that closed or deferred a task as wontfix before it failed says what else a close can cite.
				const option = quiet || (params.op !== "drop" && params.op !== "rm") ? "" : call.wontfixClosed > 0 ? WONTFIX_OPTION : call.wontfixDeferred > 0 ? WONTFIX_DEFERRED_OPTION : "";
				const notice = [deletionNotice(), messageOf(err), option].filter(Boolean).join("\n\n");
				return { ...withNotice(notice, planText), ...(err instanceof ClosePending ? { pending: true as const } : { failed: "error" as const }), ...(outageOf(err) ? { outage: true as const } : {}) };
			} finally {
				persist(job);
				refresh(ctx);
			}
		}, { ...within, ctx });
	}

	// A task a delegate holds is closed by its delegate, which may run in another process (a pi child): this session's memory of the plan is behind once it
	// has. So a prompt's plan section is built after a read of Kata when the plan has an open delegated task (`delegated`); a stop reminder reads on every
	// call (`always`), as Kata may have closed any open task from the shell. The returned promise ends with the read (true: the plan is as Kata has it; false:
	// the read failed, and a plan error it set is undone); the drain that follows is not waited for. undefined: nothing to read.
	function reloadPlan(ctx: HostContext, when: "delegated" | "always"): Promise<boolean> | undefined {
		if (!main(ctx) || currentId !== sid(ctx) || state.plan.local || (when === "delegated" && !state.plan.tasks.some(t => OPEN.has(t.status) && delegatedTask(t)))) return undefined;
		return new Promise<boolean>(resolve => {
			void serial(async job => {
				const before = state.plan.error;
				let ok = true;
				try { await load(job, state.plan.workspace); }
				catch (error) { debug(error); ok = false; if (before === undefined) delete state.plan.error; }
				finally { resolve(ok); }
				await drain(job);
			}).catch(debug);
		});
	}

	// The plan section of a prompt (a host with its own todo tracker has `sections.plan` instead): "" when there is no plan. A
	// `todo` call's result carries the same plan, so a host that records this text as sent after such a call does not send the plan again.
	const todoSection = () => todoSectionText(state.plan, wording, delegation);

	// The plan section of a prompt for a host with its own todo tracker: "" when there is no plan, undefined while this session's plan is not known yet
	// (a rebind still running, a Kata that is down).
	function nativePlanSection(ctx: HostContext): string | undefined {
		const known = !main(ctx) || (currentId === sid(ctx) && (state.plan.local || state.planRead));
		if (!known) return undefined;
		return nativePlanText(state.plan, wording, delegation);
	}

	// One `todo` call of the tool: the input is checked against the tool's schema first, whatever the host did.
	async function execute(params: unknown, ctx: HostContext, within: Job, quiet = false): Promise<TodoResult> {
		const shape = todoInputProblem(params);
		if (shape) return { text: shape, notice: shape, failed: "error" };
		const outcome = await todoCall(params, ctx, within, { quiet });
		return outcome.failed === "identity" ? outcome : { ...outcome, view: view() };
	}

	function claimWhy(note: ClaimNote): ClaimWhy {
		if (configuredRef()) return "fixed";
		if (note.hadPlan || note.outcome === "kept") return "kept";
		if (!note.proven) return "unread";
		if (!note.workspace) return "folder";
		return note.outcome ?? "pending";
	}

	// The owed one-time lines a main session's `view` of its plan carries (omp's native `todo` view): the finding, untracked and queued lead lines, with no mirror pass or plan wait.
	// Taken like any result's, so they are told once; "" when none is owed or the session is a delegate's.
	const viewNotice = async (ctx: HostContext): Promise<string> => {
		if (!main(ctx)) return "";
		const { delegate, lead } = await owedNotices(ctx);
		return [...delegate.map(noticeLine), ...lead].join("\n");
	};
	const todoNotice = async (ctx: HostContext, phases: NativePhase[], options: { applies?: boolean } = {}) => (await nativeMirror.todoResult(ctx, phases, options)).notice;

	// `/todo ref <id>`: makes the Kata issue the plan's parent at once, loading its open children, but only for the session's first plan (as a claim does; an empty automatic parent is retired). A plan that has had a task or ticket item keeps its parent.
	function pinRef(ctx: HostContext, ref: string | undefined): Promise<string> {
		if (!ref) return Promise.resolve("/todo ref needs the Kata issue the todo plan serves: /todo ref <project>#<id>.");
		if (!main(ctx)) return Promise.resolve("/todo ref sets the main session's plan parent.");
		return serial(async job => {
			try {
				await enterPlan(job, ctx, { replay: false });
				const pinned = await kata.pin(job, ref, path.resolve(ctx.cwd));
				touched.claimed.add(pinned);
				const explicit = configuredRef();
				if (explicit && await kata.pin(job, explicit, path.resolve(ctx.cwd)) !== pinned) return `KATA_REF is set to ${explicit}, which fixes the plan parent; ${ref} is not used.`;
				const names = !!state.plan.parent && namesPlanParent(state.plan.parent, state.aliases, pinned);
				// The same rule as a claim: only the session's first plan takes a parent from the user.
				if (hasPlanned() && !names) return state.plan.parent ? `This plan's parent is ${state.plan.parent}; it is not changed.` : "This plan already has items and no parent issue; it is not changed.";
				if (state.plan.parent && names) {
					if (!state.plan.auto) return `${state.plan.parent} is already this plan's parent.`;
					// Naming the automatic parent makes it explicit: it no longer closes by itself, and the plan keeps it.
					state.requestedRef = state.plan.parent;
					await adoptParent(job, state.plan.parent, ctx);
					persist(job);
					return `${state.plan.parent} is now this plan's parent, and it will not close automatically.`;
				}
				state.requestedRef = pinned;
				await adoptParent(job, pinned, ctx);
				persist(job);
				return `${pinned} is now this plan's parent.`;
			} catch (error) {
				debug(error);
				return `/todo ref ${ref} failed: ${messageOf(error)}`;
			}
		}, { ctx });
	}

	// `/todo workspace <folder>`: makes the plan in the Kata project the folder's `.kata.toml` names, at once, with a new automatic parent there, but only for the session's
	// first plan, as `/todo ref` binds. An empty automatic parent the session already had is closed as superseded by the new one.
	function pinWorkspace(ctx: HostContext, folder: string | undefined): Promise<string> {
		if (!folder) return Promise.resolve("/todo workspace needs the folder of the repo the plan's work is in: /todo workspace <folder>.");
		if (!main(ctx)) return Promise.resolve("/todo workspace sets the main session's plan.");
		return serial(async job => {
			try {
				await enterPlan(job, ctx, { replay: false });
				const to = await planFolder({ workspace: folder }, ctx);
				if (!to.moves) return `The plan is already in ${to.project}${state.plan.parent ? `, under ${state.plan.parent}` : ""}.`;
				if (hasPlanned()) return `This plan has had tasks, so it stays in ${state.plan.parent ? projectOf(state.plan.parent) : "its project"}. To plan in ${to.project}, start the next session in ${to.folder}.`;
				const ref = await movePlan(job, ctx, {}, to);
				persist(job);
				return `${ref} is now this plan's parent, in ${to.project}.`;
			} catch (error) {
				debug(error);
				return `/todo workspace ${folder} failed: ${messageOf(error)}`;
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
		const supported: Record<"" | Exclude<(typeof TODO_COMMANDS)[number], (typeof PLAN_COMMANDS)[number]>, any> = {
			"": { op: "view" },
			start: { op: "start", task: arg },
			done: { op: "done", task: arg, message: `Marked done by ${user} through /todo in ${namespace}; the user attests the work is complete.`, evidence: [evidenceValue("external", user)] },
			drop: { op: "drop", task: arg, message: `dropped by ${user} through /todo` },
			rm: { op: "rm", task: arg, message: `removed by ${user} through /todo` },
			append: { op: "append", items: arg ? [arg] : [] },
			block: { op: "block", reason: arg },
			unblock: { op: "unblock", task: arg },
			// The user takes a task over from a session that crashed, and continues it here.
			takeover: { op: "start", task: arg, takeover: true },
		};
		if (sub !== "" && !(TODO_COMMANDS as readonly string[]).includes(sub)) return { text: `/todo ${sub} is not available with Kata. Use /todo [${TODO_COMMANDS.join("|")}], or kata tui.`, changed: false };
		const params = supported[sub as keyof typeof supported];
		const { text, notice, failed, pending } = await todoCall(params, ctx, NO_JOB, { quiet: true });
		return { text: failed || pending ? notice : text, changed: !failed && !pending && sub !== "" };
	}

	async function observeToolResult(event: ToolResult, ctx: HostContext) {
		ledger.progress();
		const invocation = shellInvocation(ctx, event.toolName, event.input);
		if (failedResult(event)) {
			// A claim whose outcome is unknown (exit 1, 7 or 8: a timeout or a daemon error after Kata may have applied it) may still own the issue: it is kept for a delegate to adopt, and tells the lead
			// nothing. Any other failure (exit 4 or 5: refused, already claimed, even by this actor's other session) or an unreadable exit code keeps nothing.
			const text = textOf(event.content), exit = event.details?.exitCode;
			if (invocation && exit != null && [1, 7, 8].includes(exit) && !DENIED_CLAIM.test(text)) for (const found of shell.call(invocation.command, invocation.cwd).calls) {
				const ref = found.target && !found.as && found.kind === "claim" ? qualify(found.target, found.project) : undefined;
				if (ref && (QUALIFIED_REF_ONLY.test(ref) || SHORT_ID_ONLY.test(ref)) && !mem.claimNotes.has(ref)) mem.claimNotes.set(ref, { ref, workspace: callFolder(found), proven: false, failed: true, hadPlan: hasPlanned() });
			}
			return;
		}
		const calls = [...invocation ? shell.call(invocation.command, invocation.cwd).calls : [], ...mcpCalls(ctx, event).map(({ call }) => call)];
		for (const found of calls) {
			// A close the command's success proves: what the plugin wrote on that issue while it was open no longer holds.
			if (found.kind === "close" && found.closes && found.proven && !found.as) {
				const workspace = callFolder(found), ref = qualify(found.closes, found.project);
				if (workspace && (QUALIFIED_REF_ONLY.test(ref) || SHORT_ID_ONLY.test(ref))) {
					// A qualified ref is labelled without waiting for Kata; a bare id needs the ref Kata resolves it to.
					if (QUALIFIED_REF_ONLY.test(ref) && !isPlanTask(ref)) labelLead(ref, ctx);
					await bounded(serial(async job => {
						const closed = (await kata.show(job, ref, workspace)).issue;
						const qualified = closed.qualified_id || ref;
						const resolved = await kata.qualify(job, closed, workspace, ref);
						if (!isPlanTask(resolved)) labelLead(resolved, ctx);
						mem.ticketClosed.set(qualified, closed.status !== "open");
						await tidy(job, qualified, workspace, closed);
					}).catch(debug));
				}
				continue;
			}
			if (!found.target || found.as) continue;
			const claiming = found.kind === "claim";
			// Only a bare id, which Kata resolves in a folder, and the adoption below need to know the folder; a qualified claim counts wherever it ran.
			const workspace = callFolder(found);
			const ref = qualify(found.target, found.project);
			const names = QUALIFIED_REF_ONLY.test(ref) || SHORT_ID_ONLY.test(ref);
			// A piped claim's visible output may show Kata refused it: no note then, since the issue is another session's or missing.
			const note: ClaimNote | undefined = claiming && names && !namesPlanParent(state.plan.parent, state.aliases, ref) && (found.proven || !DENIED_CLAIM.test(textOf(event.content))) ? { ref, workspace, proven: found.proven, hadPlan: hasPlanned() } : undefined;
			if (note) mem.claimNotes.set(ref, note);
			// A word the shell expands (`$ref`, a glob) names nothing yet; only the shape of a ref counts. A bare id is recorded at once (with the
			// plan's project when the workspace is its own) and replaced by the ref Kata resolves it to, in the background: the hook never waits.
			if (claiming && QUALIFIED_REF_ONLY.test(ref)) touched.claimed.add(ref);
			else if (workspace && claiming && SHORT_ID_ONLY.test(ref)) {
				const bare = ref, session = currentId;
				touched.claimed.add(qualify(bare, state.plan.parent && state.plan.workspace === workspace ? projectOf(state.plan.parent) : undefined));
				void serial(job => kata.pin(job, bare, workspace)).then(pinned => { if (currentId === session) { touched.claimed.delete(bare); touched.claimed.add(pinned); if (note) note.ref = pinned; } }).catch(debug);
			}
			if (!workspace || !found.proven || !names) continue;
			const target = ref;
			await bounded(serial(async job => {
				const planned = inPlan(target);
				const configuredParent = !!configuredRef() && namesPlanParent(state.plan.parent, state.aliases, target);
				// A claim of a planned ticket or of the configured parent may bring a TTL back, as a renewal does; the claim also recovers
				// an expired one, since no attention start follows. Any other claim adopts its issue below.
				if (planned || configuredRef()) {
					if (claiming && (planned || configuredParent)) {
						await dropExpiry(job, target, workspace);
						await recoverClaim(job, target, workspace, await owned(job, target, workspace));
					}
					return;
				}
				// A claim sets the parent only of the session's first plan: once the plan has had a task or ticket item, it keeps its parent (or lack of one), whatever it is.
				// A parent the plugin made for a subagent's run or a launch holds no plan, so it is replaced (an empty automatic one is retired).
				if (hasPlanned() && !(state.plan.parent && namesPlanParent(state.plan.parent, state.aliases, target))) {
					if (note) note.outcome = "kept";
					// The claim is still the session's work: owned first (a refusal stops here, and nothing is written), then its expiry dropped and attention started,
					// which `recoverClaim` replaces only when the start did not apply, as in `adopt`. Attention is recorded in `attended`, so the session's end ends it
					// under the owner guard. A refusal by the owner check writes nothing. Only the lead's shell reaches this (`shellInvocation`), never a delegate's.
					try {
						const issue = await owned(job, target, workspace);
						if (claiming) await dropExpiry(job, target, workspace, issue);
						const started = await attention.startParent(job, target, workspace) === "started";
						if (claiming && !started) await recoverClaim(job, target, workspace, await owned(job, target, workspace));
					} catch (error) { debug(error); }
					return;
				}
				let applied = false;
				try {
					await owned(job, target, workspace);
					applied = await adoptParent(job, target, ctx, workspace);
				} catch (error) { if (note) { note.outcome = "refused"; note.reason = reasonOf(error); } throw error; }
				// Without an attention start, nothing else recovers the parent's expired claim.
				if (claiming && !applied && state.plan.parent) await recoverClaim(job, state.plan.parent, state.plan.workspace, await owned(job, state.plan.parent, state.plan.workspace));
			}));
		}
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
			await drain(job);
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

	async function remind(messages: any[], ctx: HostContext, { signal, plain = false, waiting = false }: StopOptions = {}): Promise<string | undefined> {
		if (!await settleTurn(ctx, signal) || state.plan.error) return;
		// A Workflow, a subagent or a shell is still running or pending: a stop now is not an idle one, so it neither reminds nor counts. A monitor alone does not hold it.
		if (waiting) return;
		const waited = options.workflow?.waited() ?? new Set<string>();
		const open = state.plan.tasks.filter(t => (t.status === "pending" || t.status === "in_progress") && !t.waiting && leads(t) && !waited.has(t.ref) && !closing(t.ref));
		if (open.length === 0 || ledger.reminders >= LIMITS.maxReminders || !ledger.progressed) return;
		// Do not push past a question the assistant just asked the user.
		const last = [...(messages)].reverse().find((m: any) => m?.role === "assistant");
		if (textOf(last?.content).trim().endsWith("?")) return;
		return reminderText(state.plan.parent, ledger.reminded(), open, plain, advice);
	}

	// --------------------------------------------------------------- attention

	// What the latest session start decided about attention, for /kata status.
	let attentionRead: AgentHook | undefined;
	const attention = createAttention({ harness: options.attentionHarness, namespace, executable: options.executable, platform, kata, detached: host.detached, owned,
		delegateTeammates: id => delegates.roster(id).map(agent => agent.teammate), log: logFailure("Kata attention skipped") });
	const startParentAttention = async (job: Job): Promise<ParentStart> => configuredRef() || !state.plan.parent || state.plan.auto ? "skipped" : attention.startParent(job, state.plan.parent, state.plan.workspace);
	const adoptParent = async (job: Job, ref: string, ctx: HostContext, workspace?: string) => { await adopt(job, ref, ctx, workspace); return await startParentAttention(job) === "started"; };

	// -------------------------------------------------------------- the host

	const lead = (): Lead => ({ parent: state.plan.parent, workspace: state.plan.workspace, label: state.plan.label });
	// The lead stays attached to the main context: a sub identity can reach a main-session handler (omp's advisor).
	const see = (ctx: HostContext) => { if (main(ctx) || !currentCtx || !main(currentCtx)) currentCtx = ctx; };
	const rebind = async (ctx: HostContext): Promise<Lead> => {
		see(ctx);
		if (main(ctx)) await bounded(serial(job => enter(job, ctx)));
		return lead();
	};
	// Kata's own hook gives a subagent no contract, and a delegate's assignment already says what to comment and close, so only the main session reads one.
	const warmFor = (ctx: HostContext, inbox = true, contract = true) => { kickVerdicts(ctx); return warmRead(ctx, inbox, contract); };
	const warmRead = (ctx: HostContext, inbox: boolean, contract: boolean) => box.warm(ctx, box.readsOf(ctx), { inbox: inbox && !(main(ctx) && box.following), contract: contract && main(ctx) });
	const prefetch = (ctx: HostContext) => { if (options.prefetch) void warmFor(ctx); };

	// The lead's automatic parent for a pi child that starts before its lead planned: found, or made in the lead's name. It establishes the
	// parent's identity only: the lead's work.* is never the child's to write.
	async function childParent(lead: ChildLead): Promise<{ ref: string; label?: string }> {
		const job = NO_JOB, workspace = lead.workspace;
		await serial(async job => { await probe(job, workspace); });
		const found = await automaticParentOf(job, lead.sessionId, workspace);
		if (found) return { ref: found.parent };
		const where = await destination(job, workspace);
		const created = await createAutomaticParent(job, lead.sessionId, NAMELESS_PLAN_TITLE, where, workspace, lead.teammate, undefined, true);
		if (!created.issue.owner) await kata.run(job, ["claim", created.ref, "--if-unowned", "--teammate", lead.teammate], workspace);
		await markAutomaticParent(job, created.ref, workspace, (await kata.show(job, created.ref, workspace)).issue, false);
		return { ref: created.ref, label: lead.label ?? where.label };
	}

	const owing = () => settlement.owes() || delegates.owes();

	async function shutdown(ctx: HostContext, reason: ShutdownReason = { kind: "end" }): Promise<void> {
		see(ctx);
		// A delegate's reads live in its own core (the lead's core never holds them) and go when its own session ends.
		if (!main(ctx)) { const own = delegates.agentOf(ctx); if (own) box.forgetDelegate(own.id); }
		if (!main(ctx) && !(reason.kind === "end" && reason.delegate)) return;
		box.stopFollower();
		verdicts.stop();
		if (main(ctx)) nativeMirror.forget(sid(ctx) ?? "");
		// Left for the fork before the bounded work: pi starts the fork's instance once this shutdown returns or times out.
		const forking = main(ctx) && reason.kind === "fork" ? leaving() : undefined;
		if (forking && reason.kind === "fork") reason.leave(forking);
		attention.detachStarted();
		if (reason.kind === "reload" && reason.quiet) return;
		await bounded((async () => {
			await serial(async job => {
				// A host without detached ends runs them before the audit, which a short shutdown may cut off.
				await attention.release()(job);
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
	}

	const sessionView = createSessionView({ state, touched: () => touched, currentId: () => currentId, platform, kata, attention, attentionRead: () => attentionRead, inbox: box, debug, main, probe, askKata, wentDown, actor,
		actorConfirmed: id => issues.confirmed(id), candidate, workspaceProject, teammate: ownTeammate, configuredRef, refGuardOn, executable: options.executable,
		executableSetting: options.executableSetting, debugFile: options.debugFile, get liveInbox() { return host.liveInbox; }, sessionInbox: () => options.sessionInbox?.(), settingsReport: options.settingsReport });
	const { agentHooks, agentHook, startupProblem } = sessionView;
	const completion = createTicketCompletion(kata, () => ({ session: currentId, cwd: workingDir(), defaultProject: setting("KATA_DEFAULT_PROJECT") }), debug, platform);

	const delegateNotices = createOwedNotices({ delegates, ...(options.workflow ? { workflow: options.workflow } : {}), main, currentId: () => currentId, plan: () => state.plan });
	const nativeMirror = createNativeMirror({
		state, memory: () => mem, currentId: () => currentId, currentCtx: () => currentCtx, namespace, native: !!options.mirror, wording, listName, advice, timers: platform, kata, debug, main, serial, bounded, now, persist, uiOf, wentDown,
		isLeadCall, delegates, leads, delegatedTask, owned, work, markReview, flagForReview, clearAttention, settleTicket, note, noteKey, flagKey, unflag, inPlan, ticket: TICKET,
		apply, transition, load, enterPlan, replayLocal, reopenParent, markAutomaticParent, ensureParent, parentSources, parentKeys: keys, localTask, needsParent, itemKey, unassigned, entryRefusal, forkSource,
		owedNotices, nativePlanSection, namedParentDue, namedParentNotices, claimWhy, saveSoon,
	});

	const route = createShellRoute({ shell, platform, namespace, transcript: transcriptOf, noTranscript: options.noTranscript, delegates: () => delegates,
		actor: (cwd, ref) => actor(NO_JOB, cwd, ref), localActor: issues.localActor, derivedAddress: () => box.derivedFor() });

	return {
		shell: { ...shell, route },
		session: {
			refreshPlan: (ctx: HostContext) => reloadPlan(ctx, "always") ?? Promise.resolve(false),
			view: sessionView.view,
			// One check, at the first main session's start, of whether Kata can serve it; shows the notice through the host's UI (a warning) and resolves to its text.
			// Undefined: Kata answers, a delegate's context, or this core already checked. Never rejects for a Kata failure.
			// `hook`: also read Kata's agent hook for this harness and report a contract it does not supply. `live`: false once the host can no longer
			// run Kata calls for this start (Claude Code: its hook returned); a later answer is dropped.
			async startupNotice(ctx: HostContext, opts: { hook?: string; live?: () => boolean } = {}): Promise<string | undefined> {
				if (!main(ctx) || startupChecked) return undefined;
				startupChecked = true;
				const id = sid(ctx) ?? "";
				const [problem, hooks] = await Promise.all([startupProblem(ctx.cwd), opts.hook ? agentHooks(ctx, opts.hook) : undefined]);
				if (opts.live && !opts.live()) return undefined;
				const found: StartupProblem | undefined = problem ?? (opts.hook && hooks && (hooks.contract.kind === "none" || hooks.contract.kind === "attention") ? { kind: "hook", hook: hooks.contract, harness: opts.hook } : undefined);
				if (!found) return undefined;
				const text = startupText(found, options.executableSetting);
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
			// Whether Kata's own hook supplies the contract for `harness` in this session's folder; a failed read is `unknown`.
			agentHook,
			// The same read, for a host that also decides session attention from it: `contract` as `agentHook` gives it, `attention` for `claude`.
			agentHooks,
			// The session began or switched: bind the plan, follow the inbox live when the host can, start attention.
			// `after` is host work (a delegate's assignment retry) the first context read waits for.
			// `child`: the workspace of a pi child still to join its parent; when Kata does not answer there, nothing starts and the result is undefined: the host runs the session as a main session and starts it again.
			// `forked`: this session is a fork that replaces its source in this process (pi's /fork); it inherits the source's tasks. `source`: what the source's
			// shutdown left (its `fork` reason's `leave`), when the fork runs in a new instance; the fork reads the source's tasks from its own plan otherwise.
			// `live`: ids of the delegates whose runs are still going (a host that loads the plugin again under running children): a resumed lead takes their records back unexited, with nothing settled for them.
			// `attention`: who writes this session's attention, decided from a status read that runs beside the start (`harness`: the one Kata's hook is told, undefined: the plugin writes none; `read`: what the status said, for /kata status); no attention starts before it settles.
			// `wait`: how long the start waits for the bind (default 250 ms; an explicit ref on a host with an attention harness waits for the attention start instead, unless Kata's hook writes that ref's attention).
			async start(ctx: HostContext, begin: { after?: Promise<unknown>; child?: string; forked?: boolean; source?: Leaving; wait?: number; attention?: Promise<AttentionDecision>; live?: ReadonlySet<string> } = {}): Promise<Lead | undefined> {
				if (!main(ctx)) {
					if (begin.child !== undefined && !await probe(NO_JOB, begin.child)) return undefined;
					see(ctx);
					void Promise.resolve(begin.after).then(() => prefetch(ctx)).catch(debug);
					return lead();
				}
				see(ctx);
				const explicit = configuredRef(), id = sid(ctx);
				// The previous session's address must not be read while the new one binds (the prefetch below, a delegate's core, a hand-back).
				box.resetDerived(id);
				box.stopFollower();
				box.keepOnlyReads(id);
				const address = box.liveAddress(id);
				prefetch(ctx);
				if (address) box.startFollower(ctx, address);
				box.markStarting(id);
				const switching = serial(job => enterSession(job, ctx, begin));
				void switching.catch(debug).finally(() => box.endStarting(id));
				box.deriveThenReconcile(ctx);
				// OMP snapshots the bash environment after this handler returns.
				await bounded(switching, explicit && attention.enabled && !attention.hookOwnsRef && id ? LIMITS.attentionStartMs : begin.wait);
				return lead();
			},
			// The lead's session is about to be left for another one, and the host emits no shutdown for it (omp's `session_before_switch` of a `/new` or `/resume`):
			// its automatic parents get the audit of a session's end, while the context, settings and records the Kata calls read are still its own. A host that
			// can cancel the switch has the session go on with a parent the audit closed. Not for a delegate, a local plan or a session the core does not hold.
			// Resolves when the audit has ended; the host decides how long to wait for it. `abandon` aborted before the audit's turn in the queue comes skips it
			// (a call of the session is still running), and `started` is called when that turn comes.
			async leave(ctx: HostContext, { abandon, started }: { abandon?: AbortSignal; started?: () => void } = {}): Promise<void> {
				if (!main(ctx)) return;
				see(ctx);
				await serial(async job => {
					if (abandon?.aborted) return;
					started?.();
					if (!state.bound || state.plan.local || !currentId || sid(ctx) !== currentId) return;
					await endLead(job).catch(debug);
				});
			},
			// A branch switch reloads the host's settings first, so the live inbox follows the address they now give; a tree move stays in one session and only rebinds.
			async branch(ctx: HostContext) { const lead = await rebind(ctx); if (main(ctx)) { box.reconcileFollower(ctx); box.deriveThenReconcile(ctx); } return lead; },
			// The address this session reads, explicit or derived; undefined when it has none.
			address: () => box.sessionAddress(),
			// The address the plugin derived for the bound session (not an explicit `KATA_INBOX_USER`), or undefined.
			derivedAddress: (): string | undefined => box.derivedFor(),
			// Resolves once a derive in flight has ended (at most the `whoami` wait): a child about to be started names the lead's address then.
			inboxReady: (): Promise<void> => box.derivePending ? bounded(box.derivePending, LIMITS.whoamiMs + 250).then(() => undefined) : Promise.resolve(),
			stopInbox: () => box.stopFollower(),
			// A move within the session may leave the messages a live request was delivered in behind.
			tree: (ctx: HostContext) => { box.forgetTold(); return rebind(ctx); },
			// The model no longer holds what it was told (a compaction): the inbox section carries the delivered requests again, and `recipient`'s ledger
			// (default: the session's own) sends its sections again.
			forgetTold(recipient: string = LEAD_RECIPIENT) { box.forgetTold(); ledger.forget(recipient); },
			// What the model of each recipient already holds, and the stop reminders given: shared with the delegates' cores. A host that saves it gives it back with `ledger.load`.
			ledger,
			// The person spoke: the reminder count starts again, and the next stop may remind.
			input() { ledger.input(); },
			// The inbox change due for `recipient` now, for a host that runs each hook in a process of its own: nothing until the poll interval has passed since the last mark,
			// then the section's text when it differs from what `recipient` was last given (an empty one says so). The caller marks it in the step that sets its answer.
			async inboxDue(ctx: HostContext, recipient: string = LEAD_RECIPIENT): Promise<{ text: string; mark: () => void }> {
				const marks = ledger.inbox(recipient);
				if (marks.polledAt !== undefined && now() - marks.polledAt < box.inboxIntervalMs()) return { text: "", mark: () => undefined };
				const { sections } = await this.beforePrompt(ctx, { contract: false });
				const inbox = sections.inbox;
				if (inbox === undefined || inbox === (marks.delivered ?? "")) return { text: "", mark: () => ledger.polled(recipient) };
				return { text: inbox || INBOX_EMPTY, mark: () => ledger.polled(recipient, inbox) };
			},
			// Whether the session still owes Kata closes: a pending close, a delegate still to settle, or an automatic parent's close the
			// last audit still means to make. A parent it left open on purpose (flagged for a person) is not owed.
			owes: owing,
			// The lead's turn ended: exited delegates are handed back and due closes retried, with the wait `stop` has. For a host
			// that wants no reminder: none is built, and none is counted.
			async settle(ctx: HostContext, signal?: AbortSignal): Promise<void> {
				see(ctx);
				await settleTurn(ctx, signal);
			},
			stop(ctx: HostContext, messages: any[], stopping: StopOptions = {}): Promise<string | undefined> {
				see(ctx);
				return remind(messages, ctx, stopping);
			},
			// The session ended for good on a host that keeps sessions (deleted, archived): the shutdown of an ending lead. True while
			// the host must keep what the session saved (see `holdsWork`): it ends again once the owed closes can be made.
			// `resumable: false` (a session that can never come back, such as a deleted one) keeps only what is owed.
			async end(ctx: HostContext, { resumable = true }: { resumable?: boolean } = {}): Promise<boolean> {
				await shutdown(ctx);
				return resumable ? holdsWork(snapshotNow(), owing()) : owing();
			},
			shutdown,
			// The instance is going away: the settlement timer is cleared and never armed again, so no drain starts on its own afterwards.
			halt: () => settlement.halt(),
			// What the next prompt carries. `contract: false` leaves the contract to another extension; `inbox: false` says the host shows no inbox section, so none is read nor named; `plan: false` says the host will not send the plan section, so Kata is not read for it.
			async beforePrompt(ctx: HostContext, prompt: { after?: Promise<unknown>; contract?: boolean; inbox?: boolean; plan?: boolean } = {}): Promise<{ sections: PromptSections; lead: Lead }> {
				see(ctx);
				const contract = prompt.contract !== false, wantsInbox = prompt.inbox !== false;
				// A delegate cannot learn its assignment later, so its prompt waits for it (`after`) up to `LIMITS.delegateBindMs`. The
				// contract and inbox reads keep their usual budget; a slower read lands in the cache for the next turn.
				if (!main(ctx)) await bounded(Promise.resolve(prompt.after), LIMITS.delegateBindMs);
				const turnReads = contract || wantsInbox ? warmFor(ctx, wantsInbox, contract) : undefined;
				let fresh: boolean | undefined;
				const read = prompt.plan !== false && !options.mirror ? reloadPlan(ctx, "delegated")?.then(ok => { fresh = ok; }) : undefined;
				await bounded(Promise.all([
					main(ctx) && currentId !== sid(ctx) ? serial(job => enter(job, ctx)) : undefined,
					turnReads?.done,
					read,
				]), main(ctx) ? LIMITS.boundMs : LIMITS.delegatePromptMs);
				const sections: PromptSections = {};
				if (turnReads) {
					const { entry } = turnReads;
					// Only the main session is given the contract; a non-main entry may be the lead's.
					if (contract && main(ctx)) {
						if (entry.contract) sections.contract = entry.contract;
						else if (entry.contractError) {
							const how = entry.contractSource
								? `read the configured contract source \`${escapeMarkup(entry.contractSource)}\``
								: `run: ${quoteIfNeeded(options.executable, /^[\w./-]+$/)} quickstart --format contract`;
							sections.contract = `Kata contract is unavailable (${escapeMarkup(entry.contractError)}). Before using kata, ${how}`;
							sections.contractStub = true;
						}
					}
					if (contract) box.warnContract(ctx, entry);
					const inbox = main(ctx) && box.liveInbox !== undefined ? box.liveInbox : entry.inbox;
					if (turnReads.showsInbox && wantsInbox) sections.inbox = turnReads.inboxEligible ? inbox : "";
					if (main(ctx) && box.following && box.liveRequests && box.liveRequests.told > 0) sections.inboxTold = true;
					if (sections.inbox) entry.delivered = sections.inbox;
				}
				const agent = turnReads?.agent ?? (!main(ctx) && !turnReads ? delegates.agentOf(ctx) : undefined);
				// Known once the inbox read resolved it; a read still running leaves the line out.
				const briefing = agent ? delegates.briefing(ctx, { executable: options.executable, inbox: turnReads?.entry.address }) : undefined;
				if (briefing) sections.assignment = briefing;
				if (options.mirror) {
					sections.todoRules = wording.todoRules(main(ctx));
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
			delivered(ctx: HostContext, inbox?: string): string | undefined {
				if (!main(ctx) && !delegates.agentOf(ctx)) return undefined;
				const { entry } = box.readsOf(ctx);
				if (inbox !== undefined) entry.delivered = inbox;
				return entry.delivered;
			},
			inbox(ctx: HostContext): string | undefined {
				kickVerdicts(ctx);
				return box.toolNotice(ctx);
			},
			// A tool is about to run. `startsChild`: it may start an agent that inherits this session's plan parent, so the parent is established first.
			async call(ctx: HostContext, call: { startsChild?: boolean } = {}): Promise<Lead> {
				see(ctx);
				if (call.startsChild && main(ctx)) await serial(async job => { await ensureParent(job, { delegated: true, claimed: true }, ctx); });
				return lead();
			},
			async result(ctx: HostContext, event: ToolResult): Promise<Lead> {
				see(ctx);
				await observeToolResult(event, ctx);
				await learn(ctx, event);
				return lead();
			},
			// Waits (at most `ms`) until every Kata job queued so far has finished: the adoption of a claim or the tidy of a close that `result` left running past its short bound.
			// For a host whose hook is a process of its own, which saves what the core wrote and ends.
			async idle(ms: number): Promise<void> { await bounded(serial(async () => undefined), ms); },
			learn,
			// The one-time line for a claim the lead's shell ran that did not become the plan parent, for a host whose lead may never call todo: why, and how to bind it. Taken like a todo
			// result's claim line, which then skips it. Undefined when there is none, the host has no way to bind, or the plugin is still looking the claim up.
			unboundClaim(ctx: HostContext): string | undefined {
				if (!main(ctx) || sid(ctx) !== currentId || state.plan.local) return undefined;
				for (const note of mem.claimNotes.values()) {
					const why = claimWhy(note);
					if (note.failed || why === "fixed" || why === "kept" || why === "pending" || mem.toldClaims.has(note.ref) || namesPlanParent(state.plan.parent, state.aliases, note.ref) || inPlan(note.ref)) continue;
					const line = unboundClaimLine({ kind: "claim", ref: note.ref, parent: state.plan.parent, why, reason: note.reason }, wording);
					if (!line) return undefined;
					mem.toldClaims.add(note.ref);
					return line;
				}
				return undefined;
			},
			// A tool is about to run: the text that refuses it for putting a Kata ref into the repository, or undefined (see `refGuard`). Not `todo.listRefusal`, which checks a change of the host's own list.
			refGuard,
			refs: (ctx: HostContext): Known => ({ refs: [...knownRefs(ctx)], projects: [...touched.learnedProjects] }),
		},
		todo: {
			// `quiet`: for a call whose result no one reads (a host binding a session at its start): it leaves the lead's owed lines for a result that is shown.
			apply: (ctx: HostContext, op: string, params: any, within: Job, quiet = false) => execute({ ...params, op }, ctx, within, quiet),
			// Queues a one-time line for the lead's next todo result, as `tellLead` does for the core's own features: nothing for a delegate or another session.
			tell: (ctx: HostContext, key: string, line: string): void => tellLead(key, line, ctx),
			section: todoSection,
			// The `Kata:` line a refused done for the item named `content` carries, from the plan as last read; undefined when the shell ran nothing it could cite.
			seen: (content: string): string | undefined => {
				const task = state.plan.tasks.find(t => t.content === content && OPEN.has(t.status));
				return task ? touched.seen.line(windowKey(task)) : undefined;
			},
			// Runs `fn` as one job of this session: the todo calls and delegate checks `fn` makes run in it one after another, share
			// its Kata reads until a write, and no delegate event, timer or other call runs between them. For a host whose one tool
			// call is several todo calls (OpenCode's todowrite).
			batch,
			command,
			mirror: nativeMirror.mirror,
			mirrorFailed: nativeMirror.mirrorFailed,
			notice: todoNotice,
			result: nativeMirror.todoResult,
			view: viewNotice,
			// The web page of the plan item with this ref as the daemon last printed it, for a terminal link drawn now. Never saved: the address changes between runs.
			urlOf: (ref: string): string | undefined => [...state.plan.tasks, ...state.named].find(t => (t.ticket ?? t.ref) === ref)?.url,
			listRefusal: nativeMirror.listRefusal,
			listed: nativeMirror.listed,
			// The hidden message for a native host's stop-time reminder: the Kata refs of the open items it names, from the plan as read from Kata now (a read that fails or runs out restores the plan error and uses the plan as last read).
			// A task a delegate holds, another session started or Kata already closed is not listed; undefined when no listed item has a ref.
			async remind(ctx: HostContext, todos: { content: string; status: string }[]): Promise<string | undefined> {
				if (!main(ctx) || currentId !== sid(ctx) || state.plan.local) return undefined;
				await bounded(reloadPlan(ctx, "always") ?? Promise.resolve(true));
				const rows = todos.filter(todo => todo.status === "pending" || todo.status === "in_progress").flatMap(todo => {
					const task = state.plan.tasks.find(t => t.content === todo.content && OPEN.has(t.status));
					return task && leads(task) && !closing(task.ref) ? [{ ...itemRow(todo.content, task.ticket ?? task.ref), ticket: !!task.ticket }] : [];
				});
				return rows.length ? reminderRefs(rows) : undefined;
			},
			// What a host needs to draw its own todo reminder with Kata refs, from the plan as last read, without waiting on Kata: the plan parent and each item's ref by content. Only the main session's current plan has one; an item with no Kata ref (a local plan's) maps to undefined.
			reminder: (ctx: HostContext): { parent?: string; refs: Map<string, string | undefined> } | undefined => {
				if (!main(ctx) || currentId !== sid(ctx)) return undefined;
				const refs = new Map<string, string | undefined>();
				// An open task's ref wins over a closed one's that shares its text; a local plan's tasks have no Kata ref.
				for (const task of state.plan.tasks) {
					if (refs.has(task.content) && !OPEN.has(task.status)) continue;
					refs.set(task.content, task.ticket ?? (state.plan.local ? undefined : task.ref));
				}
				return { ...state.plan.parent && !state.plan.local && { parent: state.plan.parent }, refs };
			},
		},
		delegates,
		// What a pi child needs of the engine to join the session that started it (see `createPiChild`).
		child: {
			parent: childParent,
			pin: (ref: string, workspace: string) => kata.pin(NO_JOB, ref, workspace),
			inbox: async (teammate: string, cwd: string, ref?: string) => `${await actor(NO_JOB, cwd, ref)}/${teammate}`,
			bind: async (ctx: HostContext) => { if (currentId !== sid(ctx)) await bounded(serial(job => bind(job, ctx)), LIMITS.delegateBindMs); },
		},
		offerTickets: completion.offer,
		suggestTickets: completion.suggest,
	};
}

