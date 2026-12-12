// Generated from core/core-api.ts; edit there.
// What a host sees of the engine: the plan, the prompt, the lead and the answers of one `todo` call, and the `KataCore` a host drives them through.
import type { AttentionDecision } from "./attention";
import type { AgentHook, AgentHooks } from "./agent-hook";
import type { Delegates } from "./delegates";
import type { HostContext } from "./host-types";
import type { Job } from "./kata-cli";
import type { Known, ToolResult, MoreRefs } from "./ref-learning";
import type { InboxView, SessionView, ViewOptions } from "./session-status";
import type { KataShell } from "./shell";
import type { ShellRoute } from "./shell-route";
import type { GuardCall } from "./ref-guard";
import type { Status } from "./status";
import type { NativePhase, NativeRename } from "./native-mirror";
import type { TicketCompletion } from "./autocomplete";
import type { Ledger } from "./session-ledger";

export type Lead = { parent?: string; workspace: string; label?: string };
// Why a session shuts down. `end`: the session is over, so its lead's work in Kata is left as it stands. `reload`: the same session goes on (pi's reload) and keeps its tasks.
// `fork`: a fork replaces this session in a new instance (pi's /fork into a saved session); `leave` is given the tasks this session leaves for it, before the bounded work, and the host hands them to the fork's `session.start` as `source`.
// `delegate` (of `end`): the session is a delegate's own: its audit runs on the shorter delegate budget, then `settle` (the host's report and exit of the delegate) runs inside that budget.
// `quiet`: a reload that only stops the timers and saves nothing new: no Kata call is started (the host's cleanup ran out of time).
export type ShutdownReason = { kind: "end"; delegate?: { settle(): Promise<void> } } | { kind: "fork"; leave(tasks: Leaving): void } | { kind: "reload"; quiet?: boolean };
// The plan tasks a session leaves unfinished for the fork that replaces it.
export type Leaving = { session: string; workspace: string; parent: string; refs: string[] };
// The lead a pi child joins: the session that started it.
export type ChildLead = { sessionId: string; workspace: string; teammate: string; label?: string };
// The plan as todo results and the widget hand it to the host. `ref` is the task's issue or named ticket.
export type PlanView = {
	parent?: string; workspace?: string; label?: string; local?: true;
	phases: { name: string; tasks: { content: string; status: Status; ref: string; blocker?: string; pr?: string; held?: string }[] }[];
};
// What one `todo` call answers. `text` is the notice and the plan as the model reads them; `notice` the lines before the plan. `failed`: the call did
// not do what it asked (refused or failed: "error"), or came from another agent than the one the plan is bound for ("identity"). `pending`: a close Kata
// deferred, which is no failure. `outage`: the failure is Kata being out of reach. `view`: the plan after the call, none for an input refused at the door.
export interface TodoResult { text: string; notice: string; failed?: "error" | "identity"; pending?: true; outage?: true; view?: PlanView }
// What a prompt gets from the core, as text: the host formats each section for its prompt.
// inbox is omitted when unknown or not requested, empty when known empty or disabled, otherwise rendered trusted inbox text.
// plan (a host with its own todo tracker): omitted while the session's plan is not known yet (a rebind still running, Kata unreachable), empty when known empty.
// contractStub: the contract section is the failure stub, not Kata's contract.
export type PromptSections = { contract?: string; inbox?: string; /** The live inbox delivered requests to the session that its section leaves out: they still stand. */ inboxTold?: true; todo?: string; assignment?: string; todoRules?: string; plan?: string; contractStub?: true };

export interface StartOptions {
	// Host work (a delegate's assignment retry) the first context read waits for.
	after?: Promise<unknown>;
	// The workspace of a pi child still to join its parent; when Kata does not answer there, nothing starts and the result is undefined.
	child?: string;
	// This session is a fork that replaces its source in this process (pi's /fork); it inherits the source's tasks.
	forked?: boolean;
	// What the source's shutdown left (its `fork` reason's `leave`), when the fork runs in a new instance; the fork reads the source's tasks from its own plan otherwise.
	source?: Leaving;
	// How long the start waits for the bind (default 250 ms).
	wait?: number;
	// Who writes this session's attention, decided from a status read that runs beside the start.
	attention?: Promise<AttentionDecision>;
	// Ids of the delegates whose runs are still going: a resumed lead takes their records back unexited.
	live?: ReadonlySet<string>;
}

// `plain`: the reminder as plain text, for a host that does not render markup. `waiting`: a Workflow, a subagent or a shell is still running or pending, so this stop is not an idle one and neither reminds nor counts.
export interface StopOptions { signal?: AbortSignal; plain?: boolean; waiting?: boolean }

export interface SessionApi {
	refreshPlan(ctx: HostContext): Promise<boolean>;
	view(ctx: HostContext, options?: ViewOptions): Promise<SessionView>;
	// One check, at the first main session's start, of whether Kata can serve it; the text of the notice, undefined when Kata answers.
	startupNotice(ctx: HostContext, options?: { hook?: string; live?: () => boolean }): Promise<string | undefined>;
	inbox(ctx: HostContext, options?: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean }): Promise<InboxView>;
	// Whether Kata's own hook supplies the contract for `harness` in this session's folder; a failed read is `unknown`.
	agentHook(ctx: HostContext, harness: string): Promise<AgentHook>;
	agentHooks(ctx: HostContext, harness: string): Promise<AgentHooks>;
	// The session began or switched: bind the plan, follow the inbox live when the host can, start attention.
	start(ctx: HostContext, begin?: StartOptions): Promise<Lead | undefined>;
	// The lead's session is about to be left for another one and the host emits no shutdown for it: its automatic parents get the audit of a session's end.
	leave(ctx: HostContext, options?: { abandon?: AbortSignal; started?: () => void }): Promise<void>;
	branch(ctx: HostContext): Promise<Lead>;
	// The address this session reads, explicit or derived; undefined when it has none.
	address(): string | undefined;
	derivedAddress(): string | undefined;
	// Resolves once a derive in flight has ended: a child about to be started names the lead's address then.
	inboxReady(): Promise<void>;
	stopInbox(): void;
	tree(ctx: HostContext): Promise<Lead>;
	// The model no longer holds what it was told (a compaction): the inbox section carries the delivered requests again.
	// `recipient`: whose ledger sends its sections again (default: the session's own).
	forgetTold(recipient?: string): void;
	// What the model of each recipient already holds and the stop reminders given (see `./session-ledger`).
	readonly ledger: Ledger;
	// The person spoke: the reminder count starts again, and the next stop may remind. Every host that sees a user prompt calls it.
	input(): void;
	// The inbox change due for `recipient` now, for a host whose hooks are processes of their own (see `Ledger.polled`): `mark` when the answer carrying `text` is set.
	inboxDue(ctx: HostContext, recipient?: string): Promise<{ text: string; mark: () => void }>;
	// Whether the session still owes Kata closes.
	owes(): boolean;
	settle(ctx: HostContext, signal?: AbortSignal): Promise<void>;
	// The reminder of the open tasks at the end of a lead's turn.
	stop(ctx: HostContext, messages: unknown[], options?: StopOptions): Promise<string | undefined>;
	// The session ended for good on a host that keeps sessions: true while the host must keep what the session saved.
	end(ctx: HostContext, options?: { resumable?: boolean }): Promise<boolean>;
	shutdown(ctx: HostContext, reason?: ShutdownReason): Promise<void>;
	halt(): void;
	beforePrompt(ctx: HostContext, prompt?: { after?: Promise<unknown>; contract?: boolean; inbox?: boolean; plan?: boolean }): Promise<{ sections: PromptSections; lead: Lead }>;
}

export interface ToolsApi {
	delivered(ctx: HostContext, inbox?: string): string | undefined;
	inbox(ctx: HostContext): string | undefined;
	call(ctx: HostContext, call?: { startsChild?: boolean }): Promise<Lead>;
	result(ctx: HostContext, event: ToolResult): Promise<Lead>;
	idle(ms: number): Promise<void>;
	learn(ctx: HostContext, event: ToolResult): Promise<void>;
	unboundClaim(ctx: HostContext): string | undefined;
	refGuard(ctx: HostContext, call: GuardCall, also?: MoreRefs): Promise<string | undefined>;
	refs(ctx: HostContext): Known;
}

export interface TodoApi {
	apply(ctx: HostContext, op: string, params: Record<string, unknown>, within: Job, quiet?: boolean): Promise<TodoResult>;
	tell(ctx: HostContext, key: string, line: string): void;
	section(): string;
	seen(content: string): string | undefined;
	batch<T>(ctx: HostContext, fn: (job: Job) => Promise<T>): Promise<T>;
	command(ctx: HostContext, args: string): Promise<{ text: string; changed: boolean }>;
	mirror(ctx: HostContext, phases: NativePhase[], options?: { renames?: readonly NativeRename[] }): Promise<boolean>;
	mirrorFailed(ctx: HostContext, phases: NativePhase[]): void;
	notice(ctx: HostContext, phases: NativePhase[], options?: { applies?: boolean }): Promise<string | undefined>;
	result(ctx: HostContext, phases: NativePhase[], options?: { applies?: boolean; plan?: boolean; read?: string }): Promise<{ notice?: string; plan?: string }>;
	view(ctx: HostContext): Promise<string>;
	urlOf(ref: string): string | undefined;
	// The text that refuses a change of the host's list that Kata's rules forbid, or undefined: for a lead and for a delegate (see `createNativeMirror`).
	listRefusal(ctx: HostContext, previous: NativePhase[], next: NativePhase[], options?: { op?: string; after?: Promise<unknown>; within?: Job }): Promise<string | undefined>;
	// The list the host last held for this session, as the core mirrors it, and the open tasks of its Kata plan.
	listed(ctx: HostContext, after?: Promise<unknown>): Promise<{ list: NativePhase[]; plan: string[] } | undefined>;
	remind(ctx: HostContext, todos: { content: string; status: string }[]): Promise<string | undefined>;
	reminder(ctx: HostContext): { parent?: string; refs: Map<string, string | undefined> } | undefined;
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
export type HostShell = Omit<KataShell, "delegate" | "withTranscript" | "mcpDelegate"> & { route: ShellRoute };

export interface KataCore {
	shell: HostShell;
	session: SessionApi;
	tools: ToolsApi;
	todo: TodoApi;
	delegates: Delegates;
	child: ChildApi;
	// `#` ticket completion: `offer` adds it to the host's editor, `suggest` serves a host that draws its own menu.
	offerTickets: TicketCompletion["offer"];
	suggestTickets: TicketCompletion["suggest"];
	// A delegate's own core: the same host and options, but never main and saving nothing.
	delegate(id: string): KataCore;
}
