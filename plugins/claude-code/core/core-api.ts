// Generated from core/core-api.ts; edit there.
// What a host sees of the engine: the plan, the prompt, the lead and the answers of one `todo` call, and the `KataCore` a host drives them through.
import type { SavedClaims } from "./claim-ledger";
import type { AttentionDecision, KeptAttention, NativeAttention } from "./attention";
import type { AgentHook, AgentHooks } from "./agent-hook";
import type { Delegates } from "./delegates";
import type { HostContext } from "./host-types";
import type { Job } from "./kata-cli";
import type { KataIssue } from "./model";
import type { Known, ToolResult, MoreRefs } from "./ref-learning";
import type { InboxView, ReadyFilter, ReadyView, SessionView, ViewOptions } from "./session-status";
import type { McpRoute } from "./mcp";
import type { KataShell } from "./shell";
import type { ShellRoute } from "./shell-route";
import type { GuardCall } from "./ref-guard";
import type { Status } from "./status";
import type { InterruptedUpdate, NativePhase, NativeRename } from "./native-mirror";
import type { TicketCompletion } from "./autocomplete";
import type { Ledger } from "./session-ledger";

// `settled`: the lead's Kata step (the bind) is over, so no later call retries it. False until the bind has asked Kata, and while a Kata that could not be reached for the plan parent leaves the step pending (`parentReady` still owes it); a hub outage on the plan parent keeps the step pending, and the step ends as down (settled) only when no parent is stored or given and the probe fails on any outage.
export type Lead = { parent?: string; workspace: string; label?: string; settled?: boolean; restoring?: boolean };
// Why a session shuts down. `end`: the session is over, so its lead's work in Kata is left as it stands. `reload`: the same session goes on (pi's reload) and keeps its tasks.
// `fork`: a fork replaces this session in a new instance (pi's /fork into a saved session); `leave` is given the tasks this session leaves for it, before the bounded work, and the host hands them to the fork's `session.start` as `source`.
// `delegate` (of `end`): the session is a delegate's own: its audit runs on the shorter delegate budget, then `settle` (the host's report and exit of the delegate) runs inside that budget.
// `quiet`: a reload that only stops the timers and saves nothing new: no Kata call is started (the host's cleanup ran out of time).
// `keepAttention`: the host goes on in a new instance of the plugin in this process (pi's /reload and /fork), so no attention ends:
// what the session attends is handed to it, for that instance's start (`StartOptions.attended`) to end when it ends. It may be called twice in one shutdown, the
// second time when the shutdown stops waiting for the queued work; the last call counts, and this instance attends nothing after it.
// `handedOver`: an end of a session an earlier instance handed over and no start took up: what that attended ends here, and this instance binds the session to end it.
// `taken`: another end or instance has taken the session up since this reload began, so it hands nothing over any more.
// `session` (of `reload`): the session being reloaded. What is attended for another one, which it is no fork of, is not handed over: it ends.
export type ShutdownReason = ({ kind: "end"; delegate?: { settle(): Promise<void> }; handedOver?: { attended?: KeptAttention } } | { kind: "fork"; leave(tasks: Leaving): void } | { kind: "reload"; quiet?: boolean; session?: string; taken?(): boolean }) & { keepAttention?(kept: KeptAttention): void };
export type Leaving = { session: string; workspace: string; parent: string; refs: string[] };
export type ChildLead = { sessionId: string; workspace: string; teammate: string; label?: string; sessionName?: string };
// The plan as todo results and the widget hand it to the host. `ref` is the task's issue or named ticket.
// `error`: the plan could not be read; `phases` is then empty and `error` is the line a widget shows instead.
export type PlanView = {
	parent?: string; workspace?: string; label?: string; local?: true; error?: string;
	phases: { name: string; tasks: { content: string; status: Status; ref: string; blocker?: string; pr?: string; prs?: string[]; reopened?: "completed" | "abandoned"; held?: string; delegate?: string; owner?: string; waits?: true; ticket?: true; handedBack?: true; prUrl?: string; delegated?: true; reserved?: true }[] }[];
};
// What one `todo` call answers. `text` is what the model reads: `body` (the notice and the plan), then each of `told`, the one-time `Kata:` lines the call owed, one per line.
// `notice` is the lines before the plan. `failed`: the call did
// not do what it asked (refused or failed: "error"), or came from another agent than the one the plan is bound for ("identity"). `pending`: a close Kata
// deferred, which is no failure. `outage`: the failure is Kata being out of reach. `view`: the plan after the call, none for an input refused at the door.
export interface TodoResult { text: string; body: string; told: string[]; notice: string; failed?: "error" | "identity"; pending?: true; outage?: true; view?: PlanView; /** A failed call that changed nothing in Kata. */ unchanged?: true; /** The ticket items that failed an `init` or `append`: none of its items was added. */ unresolved?: readonly { content: string }[] }
// What a prompt gets from the core, as text: the host formats each section for its prompt.
// inbox is omitted when unknown or not requested, empty when known empty or disabled, otherwise rendered trusted inbox text.
// plan (a host with its own todo tracker): omitted while the session's plan is not known yet (a rebind still running, Kata unreachable), empty when known empty.
// contractStub: the contract section is the failure stub, not Kata's contract.
export type PromptSections = { contract?: string; inbox?: string; /** The address `inbox` is of; `""`: the session reads none. */ inboxAt?: string; /** The live inbox delivered requests to the session that its section leaves out: they still stand. */ inboxTold?: true; todo?: string; assignment?: string; todoRules?: string; plan?: string; contractStub?: true };

export interface StartOptions {
	// Host work (a delegate's assignment retry) the first context read waits for. Only a delegate's start (a context that is not main) takes it.
	after?: Promise<unknown>;
	// The workspace of a pi child still to join its parent; when Kata does not answer there, nothing starts and the result is undefined.
	child?: string;
	// This session is a fork that replaces its source in this process (pi's /fork); it inherits the source's tasks.
	forked?: boolean;
	// What the source's shutdown left (its `fork` reason's `leave`), when the fork runs in a new instance; the fork reads the source's tasks from its own plan otherwise.
	source?: Leaving;
	// What the instance this one replaces handed over (see `ShutdownReason.keepAttention`).
	attended?: KeptAttention;
	// How long the start waits for the bind (default 250 ms; an explicit ref on a host with an attention harness waits for the attention start instead, unless Kata's hook writes that ref's attention).
	wait?: number;
	// Who writes this session's attention, decided from a status read that runs beside the start (`harness`: the one Kata's hook is told, undefined: the plugin writes none; `read`: what the status said, for /kata status); no attention starts before it settles.
	attention?: Promise<AttentionDecision>;
	// Ids of the delegates whose runs are still going: a resumed lead takes their records back unexited.
	live?: ReadonlySet<string>;
	// This start opens a session: check the PRs its tasks wait on, for at most this long. Only a host whose process ends with each event needs to say (see `CoreOptions.perEventProcess`).
	parkedPrMs?: () => number;
	// Whether this start continues a session that had a life before this process (a resume, a continuation, a reload): the actors' earlier runs are then unknown and the record stays silent.
	// false only when the host knows the session starts empty (a new session, a clear). Absent: resumed.
	resumed?: boolean;
}

// `plain`: the reminder as plain text, for a host that does not render markup. `waiting`: a Workflow, a subagent or a shell is still running or pending, so this stop is not an idle one and neither reminds nor counts.
export interface StopOptions { signal?: AbortSignal; plain?: boolean; waiting?: boolean }

export interface SessionApi {
	// False: Kata could not be read. A list: the plan is read but for these tickets, which Kata would not show.
	refreshPlan(ctx: HostContext): Promise<boolean | string[]>;
	view(ctx: HostContext, options?: ViewOptions): Promise<SessionView>;
	// The unowned tickets ready to work on, by priority, in the project `view` names; `filter` narrows them. Rejects when Kata cannot answer.
	ready(ctx: HostContext, filter?: ReadyFilter): Promise<ReadyView>;
	// One check, at the first main session's start, of whether Kata can serve it; shows the notice through the host's UI (a warning) and resolves to its text. Undefined: Kata answers,
	// a delegate's context, or this core already checked. Never rejects for a Kata failure. `hook`: also read Kata's agent hook for this harness and report a contract it does not supply.
	// `live`: false once the host can no longer run Kata calls for this start (Claude Code: its hook returned); a later answer is dropped.
	// `status`: the shell command that shows status, for a host without a `/kata status` command; the notice ends with it instead of the slash command. "": a host with no status to show, so the notice ends with the fix.
	startupNotice(ctx: HostContext, options?: { hook?: string; live?: () => boolean; status?: string }): Promise<string | undefined>;
	inbox(ctx: HostContext, options?: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean }): Promise<InboxView>;
	// Whether Kata's own hook supplies the contract for `harness` in this session's folder; a failed read is `unknown`.
	agentHook(ctx: HostContext, harness: string): Promise<AgentHook>;
	// The same read, for a host that also decides session attention from it: `contract` as `agentHook` gives it, `attention` for `claude`.
	agentHooks(ctx: HostContext, harness: string): Promise<AgentHooks>;
	// One session-attention call for the configured ref (`KATA_REF`), made the way Kata's own hook makes it (`kata agent-hook attention-native <harness> <mode>`), for a host whose plugin writes
	// that attention in place of Kata's hook outside the core's attention (see `NativeAttention`). "skipped": no ref is configured; "failed": Kata was not reachable or the call timed out, so a retry may work;
	// "refused": Kata answered with an error, so a retry will not (both are logged).
	nativeAttention(ctx: HostContext, mode: "start" | "end", call: NativeAttention): Promise<"done" | "skipped" | "failed" | "refused">;
	// The ref `nativeAttention` names when its call gives none: the qualified parent `KATA_REF` was kept on, else `KATA_REF` itself; undefined without `KATA_REF`.
	attendedRef(ctx: HostContext): string | undefined;
	start(ctx: HostContext, begin?: StartOptions): Promise<Lead | undefined>;
	// The lead's saved plan and records taken back with no Kata call, for an event that needs none: deferred closes and parent checks wait for the next `start`. False when what was saved
	// does need Kata (a claim still to qualify, a moved plan), so the host calls `start`.
	restore(ctx: HostContext): Promise<boolean>;
	// The claim ledger of the session under `KATA_KEEP_CLAIM_EXPIRY` (see `./claim-ledger`), for a host whose next instance goes on with it
	// (omp's /reload): `timedClaims` as this instance holds it now, `adoptTimedClaims` taken over before anything is judged by it.
	timedClaims(): SavedClaims | undefined;
	adoptTimedClaims(claims: SavedClaims | undefined): void;
	// A host that bound the session without knowing whether it was a resume now knows it started fresh: the lead's record is complete again. No rebind; nothing when the session was not left unknown.
	fresh(ctx: HostContext): Promise<void>;
	// The lead's session is about to be left for another one and the host emits no shutdown for it (omp's `session_before_switch` of a `/new` or `/resume`): its automatic parents get the audit of a session's end,
	// while the context, settings and records the Kata calls read are still its own. A host that can cancel the switch has the session go on with a parent the audit closed.
	// Resolves when the audit has ended; the host decides how long to wait for it.
	leave(ctx: HostContext, options?: { abandon?: AbortSignal; started?: () => void }): Promise<void>;
	branch(ctx: HostContext): Promise<Lead>;
	// The address this session reads, explicit or derived; undefined when it has none.
	address(): string | undefined;
	// The teammate the session's own Kata writes carry: `KATA_TEAMMATE`, else the host's default fixed at its bind, else empty.
	teammate(): string;
	// The teammate is that host default, not one the user set.
	teammateImplicit(): boolean;
	// Resolves once a derive in flight has ended: a child about to be started names the lead's address then.
	inboxReady(): Promise<void>;
	stopInbox(): void;
	tree(ctx: HostContext): Promise<Lead>;
	// The model no longer holds what it was told (a compaction): the inbox section carries the delivered requests again.
	// `recipient`: whose ledger sends its sections again (default: the session's own).
	forgetTold(recipient?: string): void;
	// What the model of each recipient already holds and the stop reminders given (see `./session-ledger`): shared with the delegates' cores. A host that saves it gives it back with `ledger.load`.
	readonly ledger: Ledger;
	// The person spoke: the reminder count starts again, and the next stop may remind. Every host that sees a user prompt calls it; `text`: their request, whose first line is kept the first time (see `Ledger.opening`).
	input(text?: string): void;
	// The inbox change due for `recipient` now, for a host whose hooks are processes of their own (see `Ledger.polled`): the section's text when it differs from what `recipient` was last given
	// (an empty one says so), nothing before the poll interval has passed since the last mark. `mark` when the answer carrying `text` is set.
	inboxDue(ctx: HostContext, recipient?: string): Promise<{ text: string; mark: () => void }>;
	// Whether `inboxDue` would read an inbox now.
	inboxOwed(recipient?: string): boolean;
	// Whether the session still owes Kata closes: a pending close, a delegate still to settle, or an automatic parent's close the last audit still means to make. A parent left open on purpose (flagged for a person) is not owed.
	owes(): boolean;
	// The lead's turn ended: exited delegates are handed back and due closes retried, with the wait `stop` has. For a host that wants no reminder: none is built, and none is counted.
	settle(ctx: HostContext, signal?: AbortSignal): Promise<void>;
	stop(ctx: HostContext, messages: unknown[], options?: StopOptions): Promise<string | undefined>;
	// The session ended for good on a host that keeps sessions: true while the host must keep what the session saved.
	end(ctx: HostContext, options?: { resumable?: boolean }): Promise<boolean>;
	shutdown(ctx: HostContext, reason?: ShutdownReason): Promise<void>;
	// The instance is going away: the settlement timer is cleared and never armed again.
	halt(): void;
	// What the next prompt carries. `contract: false` leaves the contract to another extension; `inbox: false` says the host shows no inbox section, so none is read nor named; `plan: false` says the host will not send the plan section, so Kata is not read for it.
	beforePrompt(ctx: HostContext, prompt?: { after?: Promise<unknown>; contract?: boolean; inbox?: boolean; plan?: boolean }): Promise<{ sections: PromptSections; lead: Lead }>;
}

export interface ToolsApi {
	// A host that tells the model about the inbox in its own way (omp's message, which also announces a clear) records what it told here, so a result neither repeats it nor announces a clear twice.
	delivered(ctx: HostContext, inbox?: string): string | undefined;
	// What a tool result tells of the inbox: the section as a notice when it changed since the model was told.
	// Also the note owed to a delegate for a close it made that cites a test the plugin never saw it run (see `./actor-record`).
	// `recipient`: the name the host's prompts keep this context's sections under in the ledger, when it is not the core's.
	inbox(ctx: HostContext, recipient?: string): string | undefined;
	// A Kata MCP call is about to run: the same note a shell close earns, for a host whose lead's MCP calls pass no other check (omp's `tool_call`).
	advise(ctx: HostContext, call: { mcp: { tool: string; input: unknown } }): void;
	// A tool is about to run. `startsChild`: it may start an agent that inherits this session's plan parent, so the parent is established first.
	call(ctx: HostContext, call?: { startsChild?: boolean }): Promise<Lead>;
	result(ctx: HostContext, event: ToolResult): Promise<Lead>;
	// The results whose claim step is still queued or running, for a host that replaces its instance to give to `result` again.
	unfinished(session: string | undefined): ToolResult[];
	// Waits (at most `ms`) until every Kata job queued so far has finished (the adoption of a claim or the tidy of a close that `result` left running past its short bound) and the background work started so far has ended: label commands, verdict, contract and inbox reads, the parked-PR sweep.
	// For a host whose hook is a process of its own, which saves what the core wrote and ends.
	idle(ms: number): Promise<void>;
	// Waits (at most `ms`) for the bind and the parked-PR check it started, and for nothing else.
	prsChecked(ms: number): Promise<void>;
	learn(ctx: HostContext, event: ToolResult): Promise<void>;
	// The one-time line for a claim the lead's shell ran that did not become the plan parent, for a host whose lead may never call todo: why, and how to bind it. Taken like a todo
	// result's claim line, which then skips it. Undefined when there is none, the host has no way to bind, or the plugin is still looking the claim up.
	unboundClaim(ctx: HostContext): string | undefined;
	// The one-time line for a proven claim of another issue than the plan parent: that the plan moved there, or, when it has open work, what keeps it and that claiming it again once nothing is open moves it.
	// For a host whose hook process ends before the next todo result, so the line must come with the claim's own result. Undefined when none is owed; told once per claimed ref, across processes.
	// `deadline`: when the host must answer (epoch ms); the wait for a bare claim's pin ends by it.
	keptClaim(ctx: HostContext, deadline?: number): Promise<string | undefined>;
	// A tool is about to run: the text that refuses it for putting a Kata ref into the repository, or undefined. Not `todo.listRefusal`, which checks a change of the host's own list.
	// `folders`: repositories guarded beside `ctx.cwd` and the plan's workspace (a host that moved the session keeps its first one guarded).
	refGuard(ctx: HostContext, call: GuardCall, also?: MoreRefs, folders?: readonly string[]): Promise<string | undefined>;
	refs(ctx: HostContext): Known;
}

export interface TodoApi {
	// `quiet`: for a call whose result no one reads (a host binding a session at its start): it leaves the lead's owed lines for a result that is shown.
	// `force`: the model's own todo view retries a held Kata step at once, inside a hub outage's backoff; a host's own reads leave it.
	apply(ctx: HostContext, op: string, params: Record<string, unknown>, options?: { within?: Job; quiet?: boolean; force?: boolean }): Promise<TodoResult>;
	// Queues a one-time line for the lead's next todo result, as the core does for its own features: nothing for a delegate or another session.
	tell(ctx: HostContext, key: string, line: string): void;
	section(): string;
	// The `Kata:` line a refused done for the item named `content` carries, from the plan as last read; undefined when the shell ran nothing it could cite.
	seen(content: string): string | undefined;
	// Whether `key` was not told yet in this session, which now counts as told; saved with the session.
	once(key: string): boolean;
	// Parks the plan task `task` (a content or ref) on the merge of the PR its issue names (`work.pr_url`): for a list host, whose items cite no proof.
	park(ctx: HostContext, task: string, options: { within: Job }): Promise<TodoResult>;
	// What the plan held before it moved to another parent, by content; `true`: left open there. A whole-list host's diff leaves these out (see `diffTodoList`).
	past(): ReadonlyMap<string, boolean>;
	// The ticket each of `contents` names, by content, those that name none left out. Only the core knows every project's name.
	ticketRefs(ctx: HostContext, contents: readonly string[]): Promise<ReadonlyMap<string, string>>;
	// Runs `fn` as one job of this session: the todo calls and delegate checks `fn` makes run in it one after another, share its Kata reads until a write, and no delegate event,
	// timer or other call runs between them. For a host whose one tool call is several todo calls (OpenCode's todowrite).
	batch<T>(ctx: HostContext, fn: (job: Job) => Promise<T>): Promise<T>;
	command(ctx: HostContext, args: string): Promise<{ text: string; changed: boolean }>;
	mirror(ctx: HostContext, phases: NativePhase[], options?: { renames?: readonly NativeRename[] }): Promise<boolean>;
	// For a host whose hooks are processes of their own, and may be cut off before a mirror pass is saved: the accepted list of an update, kept with its landed steps beside the saved entries
	// (`saved` and `load`), so that no later pass reopens what Kata has closed since and the list can be replayed (`recover`, within `wait` ms) when the lead next speaks: its line says which
	// steps still have no issue, once per set of them, and never while Kata is out of reach. `begin`: before the accepted list is mirrored. `settle`: true when it cleared the record, whose last pass took every step.
	// `writer`: how the host saves its state, the record with it; while there is a record, each create of a listed step of the lead's waits for one such save.
	readonly recovery: {
		begin(list: NativePhase[]): void;
		freeze(): void;
		writer(save: () => Promise<unknown>): void;
		load(saved: InterruptedUpdate | undefined): void;
		saved(): InterruptedUpdate | undefined;
		settle(): boolean;
		// `hold`: the host could not give the line to the model, so the record stays for a later hook to say it.
		recover(ctx: HostContext, wait: number): Promise<{ line?: string; mark(): void; hold(): void }>;
	};
	mirrorFailed(ctx: HostContext, phases: NativePhase[]): void;
	result(ctx: HostContext, phases: NativePhase[], options?: { applies?: boolean; plan?: boolean; read?: string; deferTold?: boolean }): Promise<{ notice?: string; plan?: string; ack?: () => void }>;
	// `force`: the model's own view of the plan retries a held Kata step at once, inside a hub outage's backoff; a host's per-prompt read leaves it.
	view(ctx: HostContext, options?: { force?: boolean }): Promise<string>;
	// The web page of the plan item with this ref as the daemon last printed it, for a terminal link drawn now. Never saved: the address changes between runs.
	urlOf(ref: string): string | undefined;
	// The text that refuses a change of the host's list that Kata's rules forbid, or undefined: for a lead and for a delegate (see `createNativeMirror`).
	listRefusal(ctx: HostContext, previous: NativePhase[], next: NativePhase[], options?: { op?: string; after?: Promise<unknown>; within?: Job }): Promise<string | undefined>;
	// The list the host last held for this session, as the core mirrors it, and the open tasks of its Kata plan.
	listed(ctx: HostContext, after?: Promise<unknown>): Promise<{ list: NativePhase[]; plan: string[] } | undefined>;
	// The hidden message for a native host's stop-time reminder: the Kata refs of the open items it names, from the plan as read from Kata now (a read that fails or runs out restores the plan error and uses the plan as last read).
	// A task a delegate holds, another session started or Kata already closed is not listed, nor is a pending one that waits on an open issue; undefined when no listed item has a ref.
	remind(ctx: HostContext, todos: { content: string; status: string }[]): Promise<string | undefined>;
	// What a host needs to draw its own todo reminder with Kata refs, from the plan as last read, without waiting on Kata: the plan parent and each item's ref by content.
	// Only the main session's current plan has one; an item with no Kata ref (a local plan's) maps to undefined.
	// `tickets`: the contents that are ticket items, whose ref is their ticket.
	reminder(ctx: HostContext): { parent?: string; refs: Map<string, string | undefined>; tickets: ReadonlySet<string> } | undefined;
}

// What a pi child needs of the engine to join the session that started it (see `createPiChild`).
export interface ChildApi {
	// The lead's automatic parent for a child that starts before its lead planned: found, or made in the lead's name.
	parent(lead: ChildLead): Promise<{ ref: string; label?: string }>;
	pin(ref: string, workspace: string): Promise<string>;
	inbox(teammate: string, cwd: string, ref?: string): Promise<string>;
	bind(ctx: HostContext): Promise<void>;
}

// The shell as a host sees it: what reads a command, and `route`, the one call that says what a lead's or a delegate's command runs as.
export type HostShell = Pick<KataShell, "variableCommand"> & { route: ShellRoute; runsKata(command: string): boolean };

// What the engine asks of a host's run plug-in beside the lifecycle: the core reads these where it plans, closes and lists, never the delegate lifecycle.
export interface RunEngine {
	// The metadata keys beside the agent's name that its assignment writes on its issue (see `RunPlugin.identity`).
	identityKeys(namespace: string): readonly string[];
	isChild(ref: string): boolean;
	owed(ctx: unknown): string[];
	// Whether a plan phase holds items made for groups, which the lead's own plan operations leave alone.
	owns(phase: string): boolean;
	// Whether `child` of an old plan parent (qualified `qualified`) is a group's own item, which moves with the lead to an adopted parent.
	ownsChild(child: KataIssue, qualified: string): boolean;
	// The label of the wait the lead has `ref` in, and the refs it waits for.
	waitLabel(ref: string): string | undefined;
	waited(): Set<string>;
	// The open child issues a held close of `ref` waits on although no agent of their runs is still working; empty otherwise.
	stalled(ref: string): string[];
}

// What a host asks of the delegates: the lifecycle events and spawn checks it reports, and the answers about an agent it needs for its own calls. The rest of `Delegates` is the engine's own.
export type HostDelegates = Pick<Delegates, "start" | "apply" | "exit" | "begins" | "ends" | "itemDue" | "reportsOnParent" | "resume" | "check" | "reserve" | "reservedFor" | "remoteStarted" | "remoteEnded" | "markerBinds" | "release" | "releaseAll" | "used" | "retryAssignment" | "woken" | "agent" | "agentOf" | "teammateOf" | "assignment" | "offersTodo"
	| "cleanupPending" | "untrackedAtSpawn" | "toldAtSpawn" | "noteLeftTicket" | "noteFlagSet" | "noteClaimed" | "pending" | "restorePending" | "replay" | "spawnText" | "holdReport" | "lateReport" | "takeRefused" | "restore" | "loseRuns">;

export interface KataCore {
	shell: HostShell;
	// Kata's MCP tools: the teammate a call goes under (`route`), and what the results taught of which servers are Kata's (`learn`; `known` is what a host that keeps it between processes saves and restores).
	mcp: McpRoute;
	session: SessionApi;
	tools: ToolsApi;
	todo: TodoApi;
	delegates: HostDelegates;
	child: ChildApi;
	// `#` ticket completion: `offer` adds it to the host's editor, `suggest` serves a host that draws its own menu.
	offerTickets: TicketCompletion["offer"];
	suggestTickets: TicketCompletion["suggest"];
	// A delegate's own core: the same host and options, but never main and saving nothing.
	delegate(id: string): KataCore;
}
