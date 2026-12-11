// Generated from core/kata-core.ts; edit there.
import { decidePlanParent, explicitParent, isExplicitParent, namesPlanParent, type ParentSources, type SavedParent } from "./plan-parent";
import { createVerdicts } from "./verdicts";
import { countInbox, createInboxFollower, createInboxSignals, createReplyStore, escapeMarkup, inboxRequests, knownProjectHead, projectHead, replyLookups, slotKey, trustedInbox, type InboxFollower, type InboxSignals, type LiveInbox } from "./inbox";
import { createDelegates, delegateTeammates, FINAL, isUntracked, nameOf, resemblanceOpen, type DelegateAssignment, type DelegateEvent, type DelegateHost, type DelegateRecord, type DelegateStore, type SavedDelegate } from "./delegates";
import { createLeadNotices, type LeadNotices, type SavedLeadNotices } from "./lead-notices";
import { createSeen, passingRuns, type Seen } from "./seen";
import { autoParentCloses, createSettlement, heldMark, LEAD, MAX_FAILURES, openChildren, type HeldMark, type PendingClose, type SettlementSnapshot, type TaskClose } from "./settlement";
import { createKata, isKataCode, isUnusable, KataError, locateDaemon, NO_JOB, type Job } from "./kata-cli";
import { debugFileOf, debugTo, messageOf, switchValue, waitAtMost, type CoreEnvName, type Exec, type OwnerGuard, type PathOps, type Platform, type Timers } from "./platform";
import { createTicketCompletion } from "./autocomplete";
import { offendingRefs, writtenFiles } from "./ref-guard";
import { mcpBlocks, mcpOutcome, mcpToolCommands, mcpVerb, type McpOutcome } from "./mcp";
import { delegateCommand, delegateContext, untrackedDelegateContext } from "./delegate-context";
import { kataShell, movesActor, type KataCall } from "./shell";
import { isShellTool, quote, quoteIfNeeded } from "./shell-lex";
import { attachmentEvidence, delegateKeys, citedClose, CLAIM_EXPIRED, closedTaskStatus, digest, docbankSelector, doneCloseArgs, evidenceValue, hasLabel, isSessionAddress, heldBySession, hasAutoParentMark, heldMessage, isAutomaticParent, itemTicket, leadArchiveId, META, NEEDS_REVIEW, NO_PROOF_REASONS, nextRevision, OPEN, outputRefs, parkedPr, PLAN_LABEL, PROOF_MIN, proofMessage, proofProblem, reviewLabelArgs, SESSION_KEY, sessionParentKeys, shownEvidence, slug, sweepMarked, tasksOf, teammateOf, textOf, TITLE_MAX, webUrl, WORKING, NAMELESS_PLAN_TITLE, delegateEntry, delegateLabel, delegatesTitle, ownWriteLanded, isRecord, type Binding, type Change, type KataIssue, type KataShow, type OwnedOptions, type Plan, type Status, type Task, type Who } from "./model";
import { FULL_ID_REF, hasRef, projectOf, qualify, QUALIFIED_REF_ONLY, qualifiedRef, qualifiedRefs, SHORT_ID_ONLY, sameRef } from "./refs";
import { diffNativeList, lastOfTicket, nativeOpen, nativeTargets, type NativeItem, type NativePhase, type NativeRename, type NativeStatus } from "./native-mirror";
import { createAttention, type AttentionDecision, type ParentStart } from "./attention";
import { createAppliedLists, listDigest } from "./applied-lists";
import { createPiChild } from "./pi-child";
import { createLabels } from "./agentsview";
import { kataWait, LIMITS } from "./limits";
import { expandHome, findKataToml, projectOfToml, readKataToml } from "./kata-toml";
import { closeCommand, nativeTodoRules, TODO_ADVICE, NATIVE_WORDING, RULES, TODO_PARAMS, TODO_WORDING, lookalikeLine, LOOKALIKES_NAMED, todoNoticeLine, unboundClaimLine, REFS_PENDING, itemRow, reminderRefs, wontfixCommand, citedLine, WONTFIX_DEFERRED_OPTION, WONTFIX_OPTION, workFolderLine, delegateFolderLine, waitEndedLine, workflowLocalLine, workflowOffLine, workflowTrackedLine, heldStuckLine, heldStuckNote, type ClaimWhy, type ToolAdvice, type ToolWording, type TodoNotice } from "./wording";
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
	// `ctx` is the context of the event the call serves, for a host that spawns differently per agent (omp's transcript identity).
	exec: Exec;
	// Runs work that must outlive the event that started it (the AgentsView labels, the parked-PR `gh` check), when `exec` is bound to the event it serves and would cancel them when the event ends (Claude Code).
	background?: Exec;
	appendEntry(type: string, data: unknown): void;
	// Called inside the core's queue when a bind makes a different main session the core's own, after the jobs queued for the
	// session before it: the host moves what it keeps per session (its saved record, its delegate records) at that point, not
	// before. A bind of the session the core already holds (/tree, a branch switch) does not call it.
	switched?(ctx: any): void;
	getSessionName?(): string | undefined;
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
	namespace: string;
	executable: string;
	// Environment variable names (without $) a shell command may use for the executable.
	executableVars: readonly string[];
	// The host's name for its executable setting, as the fix names it; absent: the variable names joined with " or ".
	executableSetting?: string;
	debugFile?: string;
	explicitRef?(): string | undefined;
	// The harness name Kata's `agent-hook attention-native` is told when the main session starts and ends (the omp adapter has none of its own; pi's is closest). Absent: no attention hook.
	attentionHarness?: string;
	// Start the contract and inbox reads at session start, not at the first prompt (a host whose context another extension may supply waits for the prompt).
	prefetch?: boolean;
	// The progress widget's content for this host and the event's context. Absent: the summary line alone.
	widget?: ((line: string, view: PlanView, ctx: any) => unknown);
	// false: the core never starts a pending task on its own after a change (OpenCode's todowrite list says what is in progress).
	autoStart?: boolean;
	// The host's own lookup of the settings it keeps per session or takes from its options (the registry's shared variables, KATA_INBOX_USER, USER): asked first, then the platform environment.
	// A host that serves several sessions from one process cannot hold them in the process environment. A switch is answered as `on` or `off`.
	env?(name: CoreEnvName): string | undefined;
	// "shutdown": the automatic parent closes only when the lead's session ends (a shutdown of kind `end`), never in a turn's settle or a drain. Default "drain".
	closeParent?: "drain" | "shutdown";
	// true once the host's cleanup deadline has passed: no Kata call starts after that (one already running may still land), so every caller sees a Kata that is not reachable and keeps its work saved.
	abandoned?(): boolean;
	// How the host's todo tool is named and used, for the advice in the core's messages. Default: the `todo` tool's, or omp's own tool's (NATIVE_WORDING) when `native`.
	wording?: ToolWording;
	// true: the host's own todo list is mirrored into Kata (omp's native todo through `todo.mirror`), and `todo.applyRefusal` (a delegate: `todo.guard`) refuses what Kata's
	// rules forbid. The plan follows that list, so the core never starts a task on its own, and the prompt carries the rules even before a plan exists.
	// The host's own list shows the plan, so the core sets no widget; `/todo ref` is routed to `todo.command`.
	native?: true;
	// The core's clock, in milliseconds since the epoch: task stamps, the claim-drop margin and the turn's settle deadline read it, as do settlement and delegates. Default: the system clock.
	clock?: () => number;
	// The host's own metadata on its delegates' issues: observed run state, parent agent, other hosts' keys that also mark an issue as held. Default: none.
	delegateHost?: DelegateHost;
	// Whether a Workflow agent whose prompt names no item gets one from its label (Claude Code's `workflowItems` option). Absent: that never happens, as on every other host.
	trackDelegates?(): boolean;
	// The host's address prefix ("cc", "omp", "pi") while its session-inbox switch is on: a main session with no KATA_INBOX_USER gets its own address, `<actor>/<prefix>-<folder>-<session>`. Absent or undefined: none is derived.
	sessionInbox?(): string | undefined;
	// Where each non-default setting came from and what was wrong with the sources, for `/kata status` (platform.ts `settingsReport`).
	settingsReport?(): { sources: Partial<Record<string, string>>; warnings: readonly string[] };
}

// What a session works, as another thread's ref guard needs it: its refs, and the projects it learned without any ref of them.
export type Known = { refs: string[]; projects: string[] };
export type Lead = { parent?: string; workspace: string; label?: string };
// Why a session shuts down. `end`: the session is over, so its lead's work in Kata is left as it stands. `reload`: the same session goes on (pi's reload) and keeps its tasks.
// `fork`: a fork replaces this session in a new instance (pi's /fork into a saved session); the tasks are left for it. `delegate`: a delegate that ends with its session;
// `ended` makes the call report its exit, after its `report`.
// `quiet`: a reload that only stops the timers and saves nothing new: no Kata call is started (the host's cleanup ran out of time).
export type ShutdownReason = { kind: "end" | "fork" } | { kind: "reload"; quiet?: boolean } | { kind: "delegate"; id: string; ended: boolean; report?: string };
// The plan as todo results (`details.kata`) and the widget hand it to the host. `ref` is the task's issue or named ticket.
export type PlanView = {
	parent?: string; workspace?: string; label?: string; local?: true;
	phases: { name: string; tasks: { content: string; status: Status; ref: string; blocker?: string; pr?: string; held?: string }[] }[];
};
// What a prompt gets from the core, as text: the host formats each section for its prompt.
// inbox is omitted when unknown or not requested, empty when known empty or disabled, otherwise rendered trusted inbox text.
// plan (a host with its own todo tracker): omitted while the session's plan is not known yet (a rebind still running, Kata unreachable), empty when known empty.
// contractStub: the contract section is the failure stub, not Kata's contract.
export type PromptSections = { contract?: string; inbox?: string; /** The live inbox delivered requests to the session that its section leaves out: they still stand. */ inboxTold?: true; todo?: string; assignment?: string; todoRules?: string; plan?: string; contractStub?: true };
// The tag each section is wrapped in where a host's prompt has no structure of its own.
export const PROMPT_TAGS = { contract: "kata_contract", inbox: "kata_inbox", assignment: "kata_binding", todo: "kata_todo" } as const satisfies Record<"contract" | "inbox" | "assignment" | "todo", string>;
export const PROMPT_SECTIONS = Object.keys(PROMPT_TAGS) as (keyof typeof PROMPT_TAGS)[];
export const tagged = (name: keyof typeof PROMPT_TAGS, text: string) => `<${PROMPT_TAGS[name]}>\n${text}\n</${PROMPT_TAGS[name]}>`;
// The name of an entry a host saves for the core under `namespace`: `io.kata.<namespace>.<kind>`.
export const entryName = (namespace: string, kind: string) => `io.kata.${namespace}.${kind}`;
// The session entry the core saves its state in: appended after each change, and the session's latest is read at the next bind.
export const snapshotEntry = (namespace: string) => entryName(namespace, "state");
export type Snapshot = SettlementSnapshot & { version: number; sessionId: string; ownSessions?: string[]; plan: Plan; delegates?: SavedDelegate[]; named?: Task[]; deletedParent?: string; planned?: true; lead?: SavedLeadNotices; verdicts?: number; native?: { prev: Record<string, NativeStatus>; phase: Record<string, string>; listed?: true; leaf?: string } };
const SNAPSHOT_VERSION = 1;
type SnapshotParts = { sessionId: string; ownSessions: readonly string[]; plan: Plan; named: readonly Task[]; deletedParent?: string; planned?: boolean; settlement: SettlementSnapshot; delegates: readonly SavedDelegate[]; lead: SavedLeadNotices; verdicts?: number; native?: Snapshot["native"] };
// A web URL names the daemon's per-run address, so a saved task keeps none: the next read supplies it.
const withoutUrl = ({ url: _url, ...task }: Task): Task => task;
function writeSnapshot({ sessionId, ownSessions, plan, named, deletedParent, planned, settlement, delegates, lead, verdicts, native }: SnapshotParts): Snapshot {
	return { version: SNAPSHOT_VERSION, sessionId, ...(ownSessions.length ? { ownSessions: [...ownSessions] } : {}),
		plan: structuredClone({ ...plan, tasks: plan.tasks.filter(t => !t.ticket).map(withoutUrl) }), ...settlement,
		...(delegates.length ? { delegates: structuredClone(delegates) as SavedDelegate[] } : {}),
		...(named.length ? { named: structuredClone(named.map(withoutUrl)) as Task[] } : {}), ...(deletedParent ? { deletedParent } : {}), ...(planned ? { planned: true as const } : {}),
		...(lead.notices || lead.told ? { lead } : {}), ...(verdicts !== undefined ? { verdicts } : {}), ...(native ? { native } : {}) };
}
function readSnapshot(snapshot: Snapshot | undefined) {
	return {
		lineage: Array.isArray(snapshot?.ownSessions) ? snapshot.ownSessions.filter((o: unknown): o is string => typeof o === "string" && !!o) : [],
		named: structuredClone(snapshot?.named ?? []),
		deletedParent: typeof snapshot?.deletedParent === "string" ? snapshot.deletedParent : undefined,
		planned: snapshot?.planned === true,
		lead: snapshot?.lead,
		verdicts: typeof snapshot?.verdicts === "number" ? snapshot.verdicts : undefined,
		localPlan: snapshot?.plan?.local ? structuredClone(snapshot.plan) : undefined,
		parent: snapshot?.plan?.parent ? { ...snapshot.plan, parent: snapshot.plan.parent } : undefined,
	};
}
// Whether a saved session left work a later instance must finish: a pending close (a task's or a ticket's) or an unfinished
// delegate. The automatic parent's close is not counted: a session owes it only once it ends (see session.end).
export function owes(snapshot: Partial<Snapshot> | undefined): boolean {
	return !!(snapshot?.retries?.length || snapshot?.pendingCloses?.length || snapshot?.delegates?.some(d => !FINAL.has(d.state)));
}
export const withEntry = (entries: readonly SavedEntry[], customType: string, data: unknown): SavedEntry[] =>
	[...entries.filter(entry => entry.customType !== customType), { type: "custom", customType, data: structuredClone(data) }];
// The entry a lead saves a finished delegate's record in (one handed back, settled or recorded), one type per delegate: written when
// that record changes, so the snapshot does not repeat every finished record at each change. The id in the type keeps one entry per
// delegate in a host's log that keeps the latest entry of each type. `record` is absent once the record is no longer saved.
export const finishedEntry = (namespace: string, id: string) => `${entryName(namespace, "finished")}.${id}`;
export const isFinishedEntry = (namespace: string, type: string) => type.startsWith(`${entryName(namespace, "finished")}.`);
export type FinishedData = { version: number; sessionId: string; id: string; record?: SavedDelegate };
export const FINISHED_VERSION = 1;
// The latest finished entry `session` saved for each delegate among `entries`, and where it is.
function finishedEntries(entries: readonly unknown[], namespace: string, session: string): Map<string, { at: number; record?: SavedDelegate }> {
	const found = new Map<string, { at: number; record?: SavedDelegate }>();
	entries.forEach((entry, at) => {
		const { type, customType, data } = (entry ?? {}) as { type?: string; customType?: string; data?: FinishedData };
		if (type !== "custom" || typeof customType !== "string" || !isFinishedEntry(namespace, customType)) return;
		if (data?.version === FINISHED_VERSION && data.sessionId === session && typeof data.id === "string") found.set(data.id, { at, record: isRecord(data.record) ? data.record : undefined });
	});
	return found;
}
// The delegates a lead saved: `snapshot`'s (its latest snapshot among `entries`), each replaced by the delegate's finished entry when that
// is newer, and the finished records the snapshot does not hold. A snapshot an earlier version wrote holds the finished records too.
export function savedDelegates(entries: readonly unknown[], namespace: string, session: string, snapshot: Snapshot | undefined): SavedDelegate[] {
	const finished = finishedEntries(entries, namespace, session), at = snapshot ? entries.findIndex(entry => (entry as { data?: unknown } | undefined)?.data === snapshot) : -1;
	const kept = (Array.isArray(snapshot?.delegates) ? snapshot.delegates : []).filter(r => !((finished.get(r.id)?.at ?? -1) > at));
	const held = new Set(kept.map(r => r.id));
	return [...kept, ...[...finished].flatMap(([id, e]) => e.record && !held.has(id) ? [e.record] : [])];
}
// What the lead's finished entries among `entries` hold, by delegate: the encoding the next save compares a record with.
const finishedWritten = (entries: readonly unknown[], namespace: string, session: string | undefined): Map<string, string> =>
	new Map(session ? [...finishedEntries(entries, namespace, session)].flatMap(([id, e]) => e.record ? [[id, JSON.stringify(e.record)] as const] : []) : []);
// The latest snapshot of `namespace` among `entries` that the core can read: version 1, written by `session` when one is named,
// and accepted by `accept`. Hosts that keep one session's entries name no session.
export function savedSnapshot(entries: readonly unknown[] | undefined, namespace: string, session?: string, accept: (data: Snapshot) => boolean = () => true): Snapshot | undefined {
	for (let at = (entries?.length ?? 0) - 1; at >= 0; at--) {
		const entry = entries![at] as { type?: string; customType?: string; data?: Snapshot } | undefined;
		const data = entry?.data;
		if (entry?.type === "custom" && entry.customType === snapshotEntry(namespace) && data?.version === SNAPSHOT_VERSION && (session === undefined || data.sessionId === session) && accept(data)) return data;
	}
}
// The entry that names the plan parent: written when it is set or rehomed, and as `parent: null` once a person deleted it, so
// that a resumed or forked session does not look for it again.
type ParentEntry = { parent: string | null; workspace?: string; sessionId?: string; auto?: boolean; label?: string };
// A folder a plan is made in at the agent's request, and the project its `.kata.toml` names.
type PlanFolder = { folder: string; project: string };
const parentEntry = (namespace: string) => entryName(namespace, "parent");
function savedParent(branch: readonly any[], namespace: string, owner: string | undefined, from: SavedParent | undefined): SavedParent | undefined {
	let stored = from;
	for (const entry of branch) {
		if (entry?.type !== "custom" || entry.customType !== parentEntry(namespace)) continue;
		const data: ParentEntry | undefined = entry.data;
		if (data?.sessionId && data.sessionId !== owner) continue;
		if (typeof data?.parent === "string") stored = data as SavedParent;
		else if (data?.parent === null) stored = undefined;
	}
	return stored;
}
// The one rule for whether a host keeps what an ended session saved: it has work a resume would take up. That is what the core
// owes (`owing`: its live answer, which also counts an automatic parent's close the snapshot does not), what the snapshot says
// is owed, or a plan that still has open tasks, whatever holds it (an automatic parent, an explicit one, named tickets or a
// session-local plan).
export const holdsWork = (snapshot: Partial<Snapshot> | undefined, owing = false): boolean =>
	owing || owes(snapshot) || [...(snapshot?.plan?.tasks ?? []), ...(snapshot?.named ?? [])].some(task => OPEN.has(task.status));
export const todoText = (result: { content: readonly { text: string }[] }): string => result.content.map(part => part.text).join("\n");

// `file` against `cwd` with symlinks resolved: the path itself when it exists, else the nearest existing ancestor within `levels` folders up
// with the rest appended, else the path as written.
async function resolvedPath(host: Pick<Platform, "path" | "realpath">, file: string, cwd: string, levels: number): Promise<string> {
	const { path, realpath } = host, absolute = path.resolve(cwd, file), rest: string[] = [];
	for (let at = absolute, up = 0; up <= levels; up++) {
		try { return rest.length ? path.join(await realpath(at), ...rest) : await realpath(at); }
		catch { /* climb */ }
		const parent = path.dirname(at);
		if (parent === at) break;
		rest.unshift(path.basename(at));
		at = parent;
	}
	return absolute;
}

// The path as the host's filesystem names it: `file` against `cwd`, with symlinks resolved. A file that does not exist yet
// resolves through its folder, and a folder that does not either stays as written. Two workspaces are the same when their
// canonical paths are.
export const canonicalPath = (host: Pick<Platform, "path" | "realpath">, file: string, cwd: string): Promise<string> => resolvedPath(host, file, cwd, 1);

// The same for a file in folders that do not exist yet (a write creates them): the nearest existing ancestor decides.
const canonicalNew = (host: Pick<Platform, "path" | "realpath">, file: string, cwd: string): Promise<string> => resolvedPath(host, file, cwd, Infinity);

// The workspace name Kata would infer, read from the project_not_initialized
// error's structured data: the project it names, else its alias ("local://" and
// ".git" dropped, last segment kept), else the folder.
function inferredName(path: PathOps, data: Record<string, unknown> | undefined, cwd: string): string {
	const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
	const alias = text(data?.alias)?.replace(/^local:\/\//, "").replace(/\/+$/, "").split("/").pop();
	return slug((text(data?.project) ?? alias ?? path.basename(path.resolve(cwd))).replace(/\.git$/, ""), true) ?? slug(path.basename(path.resolve(cwd)), true) ?? "workspace";
}

const MARK: Record<Status, string> = { pending: "[ ]", in_progress: "[/]", completed: "[x]", abandoned: "[~]", blocked: "[!]" };
const itemKey = (item: { phase: string; content: string }) => `${item.phase}\u0000${item.content}`;

const TODO_OPS = ["init", "start", "done", "rm", "drop", "block", "unblock", "append", "view"] as const;
export const TODO_COMMANDS = ["start", "done", "drop", "rm", "append", "block", "unblock", "takeover"] as const;
export const TODO_COMMAND_HELP: Record<(typeof TODO_COMMANDS)[number], string> = {
	start: "Mark a task in progress",
	done: "Mark a task done, closing its issue with your attestation as the evidence",
	drop: "Drop a task and close its issue as wontfix",
	rm: "Remove a task and close its issue as wontfix",
	append: "Add a task to the plan",
	block: "Mark a task blocked, with a reason",
	unblock: "Put a blocked task back to pending",
	takeover: "Take over a task another session started",
};
// The `/todo` subcommands a native host routes to `todo.command`; its own `/todo` handles the rest.
export const NATIVE_TODO_COMMANDS = ["takeover", "ref", "workspace"] as const;

const strings = (description?: string) => ({ type: "array", items: { type: "string" }, ...(description ? { description } : {}) });
/** The `todo` tool's input as one JSON Schema object; every host that takes ops passes it on as it is. */
export const TODO_SCHEMA = {
	type: "object",
	properties: {
		op: { type: "string", enum: [...TODO_OPS] },
		list: {
			type: "array",
			description: TODO_PARAMS.list,
			items: { type: "object", properties: { phase: { type: "string" }, items: { ...strings(), minItems: 1 } }, required: ["phase", "items"] },
		},
		task: { type: "string", description: TODO_PARAMS.task },
		phase: { type: "string" },
		items: strings(TODO_PARAMS.items),
		reason: { type: "string", description: TODO_PARAMS.reason },
		ref: { type: "string", description: TODO_PARAMS.ref },
		workspace: { type: "string", description: TODO_PARAMS.workspace },
		replace: { type: "boolean", description: TODO_PARAMS.replace },
		takeover: { type: "boolean", description: TODO_PARAMS.takeover },
		message: { type: "string", description: TODO_PARAMS.message },
		body: { type: "string", description: TODO_PARAMS.body },
		evidence: strings(TODO_PARAMS.evidence),
	},
	required: ["op"],
};

type Shape = { type: string; enum?: readonly unknown[]; minItems?: number; items?: Shape; required?: readonly string[]; properties?: Record<string, Shape> };
const typeName = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "an array" : typeof value === "object" ? "an object" : `a ${typeof value}`;

/** The first place `value` breaks `schema` (the subset of JSON Schema `TODO_SCHEMA` uses), worded for the model; undefined when it fits. Claude Code passes a plugin tool's input on unchecked. */
export function schemaProblem(value: unknown, schema: Shape, path = ""): string | undefined {
	const name = path || "todo input";
	const isObject = isRecord(value);
	const typeOk = schema.type === "array" ? Array.isArray(value) : schema.type === "object" ? isObject : typeof value === schema.type;
	if (!typeOk) return `${name} must be ${/^[aeiou]/.test(schema.type) ? "an" : "a"} ${schema.type}, not ${typeName(value)}.`;
	if (schema.enum && !schema.enum.includes(value)) return `${name} must be one of ${schema.enum.join(", ")}.`;
	if (Array.isArray(value)) {
		if (schema.minItems && value.length < schema.minItems) return `${name} needs at least ${schema.minItems} item${schema.minItems > 1 ? "s" : ""}.`;
		for (const [i, item] of value.entries()) {
			const problem = schema.items && schemaProblem(item, schema.items, `${path}[${i}]`);
			if (problem) return problem;
		}
	}
	if (isObject) {
		const fields = value as Record<string, unknown>;
		for (const key of schema.required ?? []) if (fields[key] === undefined) return `${path ? `${path}.` : ""}${key} is required.`;
		for (const [key, sub] of Object.entries(schema.properties ?? {})) {
			if (fields[key] === undefined) continue;
			const problem = schemaProblem(fields[key], sub, `${path ? `${path}.` : ""}${key}`);
			if (problem) return problem;
		}
	}
	return undefined;
}

const needsParent = (contents: string[]) => contents.some(content => !itemTicket(content));
// The plan view lists an item as '<content> (<ticket or ref>)'; a name copied from it names that item.
// A ticket item's text already starts with its ticket's ref, so the suffix would print it twice.
const withRef = (task: Task) => `${task.content} (${task.ticket ?? task.ref})`;
const startsWithRef = (task: Task) => task.content.startsWith(task.ticket ?? task.ref);
const listedName = (task: Task) => startsWithRef(task) ? task.content : withRef(task);
const whyDropped = (change: Change) => change.message || change.reason || "no longer needed";
// The comment a ticket gets when its item leaves the plan: a drop never closes a ticket.
const leftPlan = (verb: "Dropped" | "Removed", task: Task, change: Change) => `${verb} from the todo plan: "${task.content}". Reason: ${whyDropped(change)}. The ticket stays open.`;
const delegatedMessage = (kind: "task" | "ticket", ref: string, wording: ToolWording) => `Kata ${kind} ${ref} is delegated. Its subagent must manage and close it. ${wording.refresh}`;

function phasesOf(tasks: Task[]): { name: string; tasks: Task[] }[] {
	const phases: { name: string; tasks: Task[] }[] = [];
	for (const task of tasks) {
		let phase = phases.find(p => p.name === task.phase);
		if (!phase) phases.push((phase = { name: task.phase, tasks: [] }));
		phase.tasks.push(task);
	}
	return phases;
}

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

// What a pending plain task a subagent handed back shows: it is no plain pending item, a report waits for the lead. A task the lead started or
// a new delegate holds is no longer the hand-back's (its label and message stay until that run closes or hands back again).
const handedBackMark = (t: Task) => t.handedBack && t.status === "pending" ? ` — handed back by ${t.handedBack}: review its report` : "";

// `delegation` returns the mark for a task its subagent holds (empty for any other).
export function render(plan: Plan, wording: ToolWording, delegation: (task: Task) => string): string {
	if (plan.error) return `Kata state unavailable${plan.parent ? ` for ${plan.parent}` : ""}: ${plan.error}. ${wording.refresh}`;
	if (!plan.parent && !plan.local && plan.tasks.length === 0) return `No todo plan. ${wording.plan}`;
	if (plan.tasks.length === 0) return `Kata parent ${plan.parent}: no tasks.${plan.auto && wording.bind ? ` To plan under another issue, use ${wording.bind("<issue>")}.` : ""}`;
	const done = plan.tasks.filter(t => t.status === "completed" || t.waiting).length;
	const lines = [`${plan.local ? "Session-local plan (Kata is unreachable; it replays into Kata when Kata returns)" : plan.parent ? `Kata parent ${plan.parent}` : "Kata tickets (no parent issue)"}: ${done}/${plan.tasks.length} done`];
	for (const phase of phasesOf(plan.tasks)) {
		lines.push(`${phase.name}:`);
		for (const t of phase.tasks) lines.push(`  ${t.waiting ? MARK.completed : MARK[t.status]} ${listedName(t)}${t.waiting && t.prUrl ? ` — waiting on merge of ${t.prUrl}` : ""}${t.blocker ? ` — blocked: ${t.blocker}` : ""}${t.holder ? ` — started by session ${t.holder}` : ""}${delegation(t) || handedBackMark(t)}`);
	}
	return lines.join("\n");
}

// The mark of an open task a delegate holds, naming the delegate (`name`) where this session has one that runs.
export const delegatedMark = (name?: string) => name ? ` — delegated to ${name}` : " — delegated";

// The plan section of a prompt (a host with its own todo tracker has `nativePlanText` instead): "" when there is no plan.
export const todoSectionText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string) =>
	plan.parent || plan.tasks.some(t => t.ticket) ? `The ${wording.tool} tool is backed by Kata. Current plan:\n${render(plan, wording, delegation)}` : "";

// The plan section of a prompt for a host with its own todo tracker: "" when there is no plan.
export const nativePlanText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string) =>
	plan.parent || plan.local || plan.tasks.some(t => t.ticket) ? `Current plan (refs in parentheses):\n${render(plan, wording, delegation)}` : "";

// The end-of-turn reminder of the open tasks the lead works itself (`open`), the `count`th of the session. A host that escapes markup in the text it
// shows the model (`plain`) gets plain text and one instruction line.
export function reminderText(parent: string | undefined, count: number, open: Task[], plain: boolean, advice: ToolAdvice = TODO_ADVICE): string {
	const head = `Open Kata ${advice.tasks}${parent ? ` under ${parent}` : ""} (reminder ${count}/${LIMITS.maxReminders}):`;
	const list = open.map(t => `- ${listedName(t)} — ${t.status}${handedBackMark(t)}`);
	if (plain) return [head, ...list, "Continue, or update the plan: done with evidence, block or drop with a reason. If the user asked you to stop, block them with that reason."].join("\n");
	return [
		"<system-reminder>",
		head,
		...list,
		advice.reminderNext,
		advice.reminderStop,
		"</system-reminder>",
	].join("\n");
}

// A delegate's core: the same host and options, but never main and saving nothing. Its store sees only its own record, which
// it writes through the lead's.
function delegateHost(host: CoreHost, id: string): CoreHost {
	const lead = host.delegateStore;
	return { ...host, isMain: () => false, appendEntry: () => {},
		delegateStore: { records: () => [], get: key => key === id ? lead.get(key) : undefined, put: record => lead.put(record), of: ctx => { const own = lead.of(ctx); return own?.id === id ? own : lead.get(id); } } };
}

export type KataCore = ReturnType<typeof buildCore> & {
	delegate(id: string): KataCore;
};

export function createKataCore(host: CoreHost, options: CoreOptions, signals: InboxSignals = createInboxSignals()): KataCore {
	const delegateCores = new Map<string, KataCore>();
	return {
		...buildCore(host, options, () => delegateCores.clear(), signals),
		delegate(id) {
			let known = delegateCores.get(id);
			if (!known) delegateCores.set(id, known = createKataCore(delegateHost(host, id), options, signals));
			return known;
		},
	};
}

// A native `todo` call as omp receives it. omp infers a missing `op` (inferTodoOp): a non-empty `list` is init, `items` with a phase is
// append, and `items` alone is init while omp's list has no phases (`listed` false).
type NativeCall = { op?: unknown; task?: unknown; phase?: unknown; items?: unknown; list?: unknown };
const GUARDED_OPS: readonly string[] = ["init", "start", "done", "drop", "rm"];
function inferNativeOp(call: NativeCall, listed: boolean): string | undefined {
	if (typeof call.op === "string") return call.op;
	if (Array.isArray(call.list) && call.list.length) return "init";
	if (Array.isArray(call.items) && call.items.length) {
		if (typeof call.phase === "string" && call.phase) return "append";
		if (!listed) return "init";
	}
	return undefined;
}
// Whether the guard checks this call: init, start, done, drop or rm, with the op omp would infer. Conservative: a call with only `items`
// and no `phase` counts as init, since whether omp's list has phases is known only inside the guard.
function guardedNativeCall(input: unknown): boolean {
	if (!input || typeof input !== "object") return false;
	const op = inferNativeOp(input as NativeCall, false);
	return !!op && GUARDED_OPS.includes(op);
}
// What a native `todo` call is about to change, as omp hands it to the backend's `apply`.
type NativeChange = { op: string; previous: NativePhase[]; next: NativePhase[] };
// The ops that set a task's status, and the status each sets.
const STATUS_OPS: ReadonlyMap<string, NativeStatus> = new Map([["start", "in_progress"], ["done", "completed"], ["drop", "abandoned"]]);
// The notices a todo result puts first: what the call's own drop or removal did.
const OWN_LINES: ReadonlySet<TodoNotice["kind"]> = new Set(["closed", "ticket-open", "closing", "waiting", "delayed", "failed"]);
// A ticket item Kata cannot track, so the mirror leaves it out: the error carries what the call's result tells the model.
type Unresolved = Omit<Extract<TodoNotice, { kind: "unresolved" }>, "kind">;
class UnresolvedItem extends Error {
	constructor(message: string, readonly items: Unresolved[], cause?: unknown) { super(message, { cause }); }
}
// A failure of a mirror pass: `outage` is Kata being out of reach (the next change tries again), anything else a refusal.
// `task` is the task whose step Kata refused (none: a refused setup, init or parent mark); `removed` marks a refused removal (of a plain
// task, or of a ticket item), whose item has left omp's list, so it is worded apart from the other steps.
type MirrorFailure = { error: unknown; outage: boolean; task?: { content: string; ref?: string }; removed?: "task" | "ticket"; status?: true; landed?: "start" | "label"; again?: true };
// What Kata's output says of a claim it refused.
const DENIED_CLAIM = /already_claimed|not_found/;
const kataErrorOf = (error: unknown): KataError | undefined => error instanceof KataError ? error : error instanceof Error && error.cause !== undefined ? kataErrorOf(error.cause) : undefined;
// Kata never started (missing executable) is a setup problem; an abandoned call and everything else unusable is Kata not answering.
const outageKindOf = (error: unknown): Outage => { const k = kataErrorOf(error); return k?.info.notRun && k.code !== "abandoned" ? "notRun" : "unreachable"; };
const outageOf = (error: unknown): boolean => isUnusable(error) || (error instanceof Error && error.cause !== undefined && outageOf(error.cause));
const mapOf = <T>(value: unknown) => new Map<string, T>(Object.entries(typeof value === "object" && value ? value as Record<string, T> : {}));
type NativeMemory = {
	prev: Map<string, NativeStatus>;
	// omp's phase per content at the same mirror: a `{phase}` target of a todo call names omp's phases, which Kata's `todo.phase` may no longer match.
	phase: Map<string, string>;
	// Whether omp's list had phases (an emptied list still has them), as omp's own check of `todo` calls without an op reads it.
	listed: boolean;
	leaf?: string;
};
// The saved form of the memory; `leaf` goes in only when asked, as the comparison of snapshots leaves it out.
const savedNative = (memory: NativeMemory, withLeaf = false): Snapshot["native"] => {
	const leaf = withLeaf ? memory.leaf : undefined;
	return memory.prev.size || memory.phase.size || memory.listed || leaf
		? { prev: Object.fromEntries(memory.prev), phase: Object.fromEntries(memory.phase), ...(memory.listed ? { listed: true as const } : {}), ...(leaf ? { leaf } : {}) } : undefined;
};
const nativeMemory = (saved: Snapshot["native"], leaf?: string): NativeMemory => ({ prev: mapOf<NativeStatus>(saved?.prev), phase: mapOf<string>(saved?.phase), listed: saved?.listed === true, leaf });
const tipOf = (branch: readonly any[]): string | undefined => branch[branch.length - 1]?.id;
// A shell `kata claim` the lead ran: `workspace` is the folder it resolved in (undefined when unknown), `proven` whether the plugin read it as able to set
// the parent, `hadPlan` whether the plan had already had a task or ticket item when it ran, and `outcome` what its adoption found once it ran: the
// plan had a parent it keeps, or the issue could not be adopted (`reason`). `failed`: the command failed, so it is kept for a delegate's adoption only and never told.
type ClaimNote = { ref: string; workspace?: string; proven: boolean; failed?: true; hadPlan: boolean; outcome?: "kept" | "refused"; reason?: string };
// Everything a bound session holds: `bind` replaces it as a whole, so a field added here starts fresh with each bind.
type SessionState = {
	// Whether the last bind ended; `planRead`: whether that bind read the plan from Kata (false while it runs and when it ended with Kata unreachable).
	bound: boolean;
	planRead: boolean;
	boundAgent?: string;
	sessionTeammate?: string;
	assignedRef?: string;
	assignedBinding?: Binding;
	// The assigned issue's title, read once per ref for the own-issue refusal.
	assignedTitle?: { ref: string; title: string };
	requestedRef?: string;
	plan: Plan;
	// Items that name an existing ticket. They live in the session's snapshot, not in Kata: the ticket can sit under any parent or
	// project, and several items may name one ticket.
	named: Task[];
	stamp: number;
	// Refs the plan's parent was rehomed from: they still name it.
	aliases: Set<string>;
	// An automatic parent a person deleted: todo results say so until a new plan starts. Saved in the session snapshot.
	deletedParent?: string;
	// The ref of the closed automatic parent the session started on and did not bind: the next work that creates a child issue starts a new one.
	endedParent?: string;
	// unknown: not probed; workspace: the cwd has its own project; unbound: Kata is up but the cwd is unregistered; bound: a parent is set or an ended one was left; down: Kata unusable.
	scope: "unknown" | "workspace" | "unbound" | "bound" | "down";
	refusal?: Record<string, unknown>;
	outage: string;
	outageKind?: Outage;
	lastSnapshot?: string;
	// The record each of the lead's finished entries on the branch holds, by delegate (see `persist`). Read from the branch at each bind.
	finished: Map<string, string>;
	notices: Set<string>;
	// Refs this session claimed in its shell or named with `/todo ref`: its work, though the plan may never hold them. Listed by `/kata status`; read by `tools.refGuard`.
	claimed: Set<string>;
	// Refs it only looked at (learned from its kata calls and output): read by `tools.refGuard` and the refs a delegate's host asks for, never listed as its work.
	learned: Set<string>;
	learnedProjects: Set<string>;
	// This session and the sessions it was forked from: plan tasks any of them started are this session's own. Saved in the snapshot.
	ownSessions: string[];
	// Tickets of the plan's items that need no more reads this session: seen closed and tidied, or seen open once none of their items is open. A new item for the ticket removes it.
	tidied: Set<string>;
	native: NativeMemory;
	// What todo results still owe the model about Kata (see `todoNotice`), kept per session so a new session starts with none.
	todoNotices: TodoNotice[];
	// Refs whose unfinished close a result already told of: not told again, and not waited on, until the mirror closes them.
	toldWaiting: Set<string>;
	// The ticket items a result already said the mirror left out of Kata, by ref and text.
	toldUnresolved: Set<string>;
	// Whether the line saying the plugin closes the automatic parent was given for the plan's current stretch with no open task.
	autoParentTold: boolean;
	// A parent the plugin did not make (see `namedParentNotices`): the one whose owner a result has checked, and whether the line saying it is
	// the agent's to close was given for the plan's current stretch with no open task.
	ownerChecked?: string;
	namedParentTold: boolean;
	// Issues the lead's shell `kata claim` named that may not be the plan parent, until a todo result says so.
	claimNotes: Map<string, ClaimNote>;
	toldClaims: Set<string>;
	// Workflow agents Kata refused, until a result or prompt tells the lead (see `refusedNotices`).
	refusedSpawns: { run: string; name: string; reason: string }[];
	// Workflow runs the lead launched, with the in-progress tasks it left waiting on each (see `waitOn`): by the call's id, and by the id of its background task.
	waits: Wait[];
	// The session has planned: its plan has held a task or ticket item (open, closed or since removed). Saved in the snapshot, so a resume or a fork keeps it.
	planned: boolean;
	// The lead notice channel (see `./lead-notices`): lines queued for the lead's next todo result, and the keys already told. Saved in the snapshot.
	lead: LeadNotices;
	// The passing tests and commits the lead's shell ran, and where each task's window opened (see `./seen`). In memory only; `/tree` and a fork keep it with the shell claims.
	seen: Seen;
	// The newest Kata event id read for the lead's verdicts (see `./verdicts`); undefined until its first delegate began. Saved in the snapshot.
	verdictCursor?: number;
};
type Wait = { call: string; task?: string; label: string; refs: string[] };
const newSessionState = (workspace: string): SessionState => ({
	bound: false, planRead: false, plan: { tasks: [], workspace }, named: [], stamp: 0, aliases: new Set(), scope: "unknown", outage: "", notices: new Set(),
	claimed: new Set(), learned: new Set(), learnedProjects: new Set(), ownSessions: [], tidied: new Set(), native: nativeMemory(undefined),
	todoNotices: [], toldWaiting: new Set(), toldUnresolved: new Set(), autoParentTold: false, namedParentTold: false, claimNotes: new Map(), toldClaims: new Set(), refusedSpawns: [], waits: [], planned: false, lead: createLeadNotices(), seen: createSeen(), finished: new Map(),
});

// `newSession` runs after the host's `switched`, when a bind makes a different session the core's.
function buildCore(host: CoreHost, options: CoreOptions, newSession: () => void, signals: InboxSignals) {
	const namespace = options.namespace;
	const wording = options.wording ?? (options.native ? NATIVE_WORDING : TODO_WORDING);
	const listName = wording.list ?? "the todo list";
	const advice = { ...TODO_ADVICE, ...wording.advice };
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
	const main = (ctx: HostContext | undefined) => host.isMain?.(ctx) ?? true;
	const setting = (name: CoreEnvName) => options.env?.(name) ?? platform.env.get(name);
	const agentsviewOn = () => switchValue(setting("KATA_AGENTSVIEW_LABELS")) !== false;
	const refGuardOn = () => switchValue(setting("KATA_REF_GUARD")) !== false;
	// A leading `~/` is expanded here: omp's stored setting reaches no shell. A relative value stays relative, for Kata to resolve against the folder.
	const contractSourceSetting = () => { const value = setting("KATA_CONTRACT_SOURCE")?.trim(); return value ? home(value) : undefined; };
	const now = options.clock ?? (() => Date.now());
	const uiOf = (ctx: HostContext | undefined) => main(ctx) && host.allowUI?.(ctx) !== false ? ctx?.ui : undefined;
	let state = newSessionState(path.resolve(platform.cwd()));
	let queue: Promise<unknown> = Promise.resolve();
	let warnedFor: string | undefined;
	let startupChecked = false;
	let currentId: string | undefined;
	// Plan items made since the last result whose text cites a ticket: the next result tells them in one line (see `leadLines`).
	const citedNow = new Map<string, { item: string; cited: string; ref: string }>();
	// The tickets the current init or append plans as ticket items, whatever their order in it: an item citing one is no cite (see `create`).
	let callTickets: string[] = [];
	// The one way a feature queues a one-time line for the lead's next todo result (see `./lead-notices`): for the current session's lead only, and none while its plan is local.
	// `ctx`: the call it comes from, when there is one; a delegate's or another session's tells nothing. `keep`: the line is queued whatever the plan is, for an event whose cursor
	// has moved on (a verdict), so nothing else would tell the lead. `session`: the session the line is queued on.
	const tellLead = (key: string, line: string, ctx?: HostContext, session = state, keep = false): void => {
		if ((!ctx || main(ctx) && sid(ctx) === currentId) && (keep || !session.plan.local)) session.lead.push({ key, line });
	};
	// The automatic parents this core created or bound since it started: the only closed ones a rebind may bind again. Forks in this core share it.
	const boundHere = new Set<string>();
	let sentBackCount = 0;
	// The session a lead's writes mark plan tasks with. A delegate never marks: its issue is held through the delegate keys.
	const markingSession = (job: Job) => isLeadCall(job) && currentId ? currentId : undefined;
	const configuredRef = () => options.explicitRef?.() ?? setting("KATA_REF");

	const autoStart = options.autoStart !== false && !options.native;
	const mirrorStamps = new Map<string, number>();
	// Renames a host reported with a list, by session, until a mirror pass of that session runs.
	const pendingRenames = new Map<string, NativeRename[]>();
	// Per session, the newest list a mirror pass applied and its outcome: what a lead's todo result waits on (see `todoResult`).
	const lists = createAppliedLists(platform);
	// The ids of the entries this core has read: the branch at a bind, a reload or a mirror pass, and every `getEntries` id at a bind or a reload.
	const seenIds = new Set<unknown>();
	const flagged = new Set<string>();
	// What the todo result's `ticket-done` line reads (see `ticketDoneNotices`): `callDone` the contents the model's current `todo done` call completes (set by
	// `applyRefusal`, taken by the result), `toldDone` the item keys already told. `ticketClosed`: whether the plugin last read a ticket as closed.
	let callDone = new Set<string>();
	const toldDone = new Set<string>(), ticketClosed = new Map<string, boolean>();
	const ownTeammate = () => state.sessionTeammate ?? setting("KATA_TEAMMATE") ?? "";
	// A ticket item's ticket keeps the actor and teammate rule alone: it is not this plan's task, whoever's plan holds it.
	const TICKET: Who = { ticket: true };
	const agentKey = (ctx: HostContext) => JSON.stringify([ctx?.agent?.kind, ctx?.agent?.id]);
	let currentCtx: HostContext | undefined;
	// Whether the work at hand is the lead's: the context of the todo call its job serves says so (another identity's event can
	// move currentCtx while the call awaits), else the latest context seen.
	const isLeadCall = (job: Job) => main(job.ctx ?? currentCtx);
	let reminders = 0;
	let progressed = true;
	// What one session's prompt reads from Kata, kept between turns. A core serves the lead and every delegate running in its
	// process, so each has its own: the lead's by session id ("" when the host gives none), a delegate's by delegate id.
	type PromptReads = { cwd: string; contract?: string; contractError?: string; contractWarned?: boolean; contractSource?: string; missingSourceWarned?: boolean; inbox?: string; address?: string; pending?: Promise<void>; inboxPending?: Promise<void>; inboxNext?: Promise<void>; personInbox?: boolean; delivered?: string; polledAt?: number };
	const leadReads = new Map<string, PromptReads>();
	const delegateReads = new Map<string, PromptReads>();
	const leadKey = (id: string | undefined) => id ?? "";
	const labels = createLabels({ run: (...args) => (host.background ?? host.exec)(...args), enabled: agentsviewOn, debug, cwd: () => platform.cwd() });
	// Labels the lead's own session with `ref`: the plan parent it adopts or binds and the tickets it closes itself (a shell or MCP close, or a ticket
	// item's last done). Never a plan task, nor a close the plugin makes on its own (the PR sweep, the settlement). A delegate's own
	// session is labelled by the delegates (a delegate never labels the lead's).
	const labelLead = (ref: string | undefined, ctx: HostContext | undefined = currentCtx) => { const id = sid(ctx); if (id && main(ctx)) labels.request(leadArchiveId(namespace, id), ref); };
	const isPlanTask = (ref: string) => state.plan.tasks.some(t => !t.ticket && t.ref === ref);
	const kata = createKata({ path, exec: (...args) => host.exec(...args), executable: options.executable, teammate: () => state.sessionTeammate, ctx: () => currentCtx, session: () => currentId, debug, abandoned: options.abandoned });
	// The timer is omp's ctx timer (contained, cleared on session_shutdown) when the host has one; pi has none.
	const settlement = createSettlement({
		namespace, kata, owned,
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
		isRunChild: ref => delegates.isChild(ref),
		heldStuck: heldStuck,
		heldByAgent: ref => delegates.holds(ref),
		performTask, performTicket: (job, ticket, request) => request.args ? closeHeld(job, ticket, request.args, request) : owned(job, ticket, request.cwd, { mayClaim: "check", who: TICKET }).then(decision => closeWith(job, ticket, decision, request)),
		flag: flagDropped, debug,
	});
	const workingDir = () => path.resolve(currentCtx?.cwd ?? platform.cwd());
	const nextStamp = () => (state.stamp = Math.max(now(), state.stamp + 1));
	const withNamed = (base: Task[]) => state.named.length ? [...base.filter(t => !t.ticket), ...state.named].sort((a, b) => (a.at || 0) - (b.at || 0)) : base;
	const delegates = createDelegates({
		namespace, host: options.delegateHost ?? {}, wording, tell: (key, line, lead, keep = false) => { if (!lead || lead === currentId) tellLead(key, line, undefined, state, keep); }, store: host.delegateStore, persist, kata,
		actor, owned, work, clearExpiryFlag, serial, plan: () => state.plan, parentAliases: () => state.aliases, sessionId: () => currentId,
		load, drain, patchItem, cwd: workingDir, teammate: ownTeammate,
		inbox: sessionAddress,
		keptInbox: kept => kept && (options.sessionInbox?.() || setting("KATA_INBOX_USER")) ? kept : undefined,
		...(options.trackDelegates ? { trackDelegates: options.trackDelegates } : {}),
		derivedInbox: () => derived && derived.sid === currentId && options.sessionInbox?.() ? derived.address : undefined,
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
				await create(job, phase, item.title, cwd, [], "pending", undefined, `${namespace}-kata:${digest(state.plan.parent!, "spawn", item.key, item.title)}`, (ref, fresh, issue) => { out = { ref, fresh, gone: issue.metadata?.[META.removed] === true ? "removed" : issue.status === "closed" ? "closed" : undefined }; });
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
		holdClose: (job, ref, cwd, args, holder, run, mark) => holdAgentClose(job, ref, cwd, args, holder, run, mark),
		close: (job, args, cwd) => settlement.close(job, args, cwd),
		heldBy: ref => settlement.heldBy(ref),
		cancelHeldClose: ref => { settlement.cancelHeldClose(ref); },
		dropHeldClose: (ref, reason) => { if (settlement.cancelHeldClose(ref)) { dropHeld(ref, reason); } },
		rebaseHeldClose: (job, ref, written) => { settlement.rebaseHeldClose(ref, written); persist(job); },
		retryLater: () => settlement.schedule(),
		inFolder: delegate => noteDelegateFolder(delegate),
		debug, label: labels.request,
		clock: now,
		httpTimeout: () => platform.env.get("KATA_HTTP_TIMEOUT"),
	});
	// The snapshot holds the unfinished delegates; a finished one is saved in its own entry (see `finishedEntry`).
	const snapshotNow = (records = delegates.saved()): Snapshot => writeSnapshot({ sessionId: currentId ?? "", ownSessions: state.ownSessions, plan: state.plan, named: state.named, deletedParent: state.deletedParent, planned: state.planned,
		settlement: settlement.snapshot(), delegates: records.filter(r => !FINAL.has(r.state)), lead: state.lead.saved(), verdicts: state.verdictCursor, native: savedNative(state.native) });
	function persist(job: Job): boolean {
		state.planned ||= state.plan.tasks.some(t => !runMade(t));
		// A task gained ends the stretch the parent's "stays open" line was said for, whoever gained it (a /todo command included).
		if (planOpen()) state.namedParentTold = false;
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
			host.appendEntry(finishedEntry(namespace, r.id), { version: FINISHED_VERSION, sessionId: currentId, id: r.id, record: structuredClone(r) } satisfies FinishedData);
			state.finished.set(r.id, encoded);
		}
		// A record no longer saved: its entry says so, or a resume would take the older one back.
		for (const id of state.finished.keys()) {
			if (kept.has(id)) continue;
			host.appendEntry(finishedEntry(namespace, id), { version: FINISHED_VERSION, sessionId: currentId, id } satisfies FinishedData);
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

	// Kata's effective actor for a ref comes from the author setting or the user, not from the issue: read once per session,
	// workspace, project and author setting. With no ref (no plan parent yet) it is the actor `kata whoami` names when the daemon
	// does (token identity mode: the daemon ignores the client's actor), kept the same way; otherwise the author setting or the
	// user, else git's user name, not kept for the author setting or user, so the next read asks Kata again until it names one.
	// A failed read is not kept. Ownership checks and the inbox's trust rule share it.
	const actors = new Map<string, Promise<string>>();
	// The actor Kata itself reported for each session (`kata status <ref>`, `kata whoami`): an actor shown that is not this one is unconfirmed.
	const actorConfirmed = new Map<string | undefined, string>();
	// `answered` is false when Kata gave no usable reply (down, timeout, unparsable): a later read may still name the actor.
	async function whoami(job: Job, cwd: string): Promise<{ answered: boolean; actor?: string; source?: string }> {
		if (state.scope === "down") return { answered: false };
		try {
			const who = JSON.parse(await kata.run(job, ["whoami", "--json"], cwd, { timeout: kataWait(LIMITS.whoamiMs, platform.env.get("KATA_HTTP_TIMEOUT")) }));
			return { answered: true, source: typeof who?.source === "string" ? who.source : "", actor: who?.source === "daemon" && typeof who.actor === "string" && who.actor.trim() ? who.actor : undefined };
		} catch (error) { debug(error); return { answered: false }; }
	}
	const daemonActor = async (job: Job, cwd: string): Promise<string | undefined> => (await whoami(job, cwd)).actor;
	async function actor(job: Job, cwd: string, ref = state.plan.parent): Promise<string> {
		const key = [currentId, path.resolve(cwd), ref ? projectOf(ref) : "", setting("KATA_AUTHOR")].join("\0");
		let known = actors.get(key);
		if (known) return known;
		if (!ref) {
			const confirmed = await daemonActor(job, cwd);
			if (confirmed) {
				actorConfirmed.set(currentId, confirmed);
				actors.set(key, Promise.resolve(confirmed));
				return confirmed;
			}
			const author = setting("KATA_AUTHOR") || setting("USER");
			if (author) return author;
		}
		const localKey = `${key}\0local`;
		known = actors.get(localKey);
		if (!known) {
			known = ref
				? kata.run(job, ["status", ref], cwd).then(out => {
					const status = JSON.parse(out);
					if (typeof status.actor !== "string" || !status.actor.trim()) throw new Error("Kata status returned no effective actor.");
					actorConfirmed.set(currentId, status.actor);
					return status.actor as string;
				})
				: host.exec("git", ["config", "user.name"], { cwd, timeout: LIMITS.gitUserMs }).then(result => result.code === 0 && result.stdout.trim() ? result.stdout.trim() : "anonymous");
			actors.set(localKey, known);
			known.catch(() => { if (actors.get(localKey) === known) actors.delete(localKey); });
		}
		return known;
	}

	// The plan parent's child row for an open task, when the plan's read of it is still current: its ownership check needs no `kata show` of its
	// own, and the first `--if-match` write after it fails with `revision_conflict` if the task changed since the parent was read.
	function loadedRow(task: Task): KataIssue | undefined {
		if (!state.plan.parent || task.ticket) return undefined;
		const row = loaded.find(c => qualifiedRef(c, state.plan.parent!) === task.ref);
		return row?.status === "open" && row.revision === task.revision ? row : undefined;
	}

	// Starting unowned work requires a successful claim. Already-owned tasks
	// require both the actor and teammate, since delegates share an actor.
	// "check" validates assignment without taking ownership.
	// `who` (see Who): the delegate, a takeover, or a ticket item's ticket; the session holding a plan task refuses everyone else.
	async function owned(job: Job, ref: string, cwd: string, { mayClaim = false, allowClosed = false, revision, who, known }: OwnedOptions = {}): Promise<KataIssue> {
		let issue: KataIssue = known ?? (await kata.show(job, ref, cwd)).issue;
		if (revision !== undefined && issue.revision !== revision) throw new Error(`Kata issue ${ref} changed since the task was selected; no work metadata was written.`);
		const currentActor = await actor(job, cwd, ref);
		if (!who?.delegate && isLeadCall(job) && delegates.heldBy(issue.metadata)) {
			// A closed item left marked (its delegate was killed after closing, its lead never resumed, or another session owns the
			// plan) returns to the lead, unless an unfinished delegate of this session still holds it.
			if (!(allowClosed && issue.status === "closed" && !delegates.holds(ref) && issue.owner === currentActor)) throw new Error(`Kata issue ${ref} belongs to a delegate; no work metadata was written.`);
			await delegates.returnClosed(job, ref, cwd, issue, ownTeammate());
			issue = (await kata.show(job, ref, cwd)).issue;
		}
		const holder = !who?.delegate && !who?.takeover && !who?.ticket && isLeadCall(job) ? heldBySession(issue, state.ownSessions) : undefined;
		if (holder) throw new Error(`${heldMessage(ref, holder)}; no work metadata was written. If that session crashed or was killed, ${wording.retryTakeover}; the takeover is recorded on the issue.`);
		const teammate = who?.teammate ?? ownTeammate();
		if (issue.status !== "open" && !(allowClosed && issue.status === "closed")) throw new Error(`Kata issue ${ref} is closed or unavailable; no work metadata was written.`);
		const assignedTeammate = teammateOf(issue);
		if (assignedTeammate !== teammate && (issue.owner || assignedTeammate)) {
			throw new Error(`Kata issue ${ref} belongs to teammate ${assignedTeammate || "(none)"}, not ${teammate || "(none)"}; no work metadata was written.`);
		}
		const claimedNow = !issue.owner && mayClaim === true;
		if (claimedNow) {
			await kata.run(job, ["claim", ref, "--if-unowned"], cwd);
			// Read the issue again, not the one claim prints: a delegate marker another writer added right after the claim
			// must stop this call before it changes any other task.
			issue = (await kata.show(job, ref, cwd)).issue;
			if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || issue.owner !== currentActor) throw new Error(`Kata issue ${ref} is no longer owned by ${currentActor}; no work metadata was written.`);
			if (teammate && !teammateOf(issue)) issue = await work(job, ref, META.teammate, teammate, cwd, issue);
		}
		const unclaimed = mayClaim === "check" && !issue.owner;
		if ((issue.status !== "open" && !(allowClosed && issue.status === "closed")) || (!unclaimed && (issue.owner !== currentActor || teammateOf(issue) !== teammate)) ||
			(!who?.delegate && isLeadCall(job) && delegates.heldBy(issue.metadata))) {
			throw new Error(`Kata issue ${ref} is not owned by actor ${currentActor} and teammate ${teammate || "(none)"}; no work metadata was written.`);
		}
		if (!Number.isInteger(issue.revision) || issue.revision < 0) throw new Error(`Kata issue ${ref} has no valid metadata revision; no work metadata was written.`);
		if (mayClaim === true) issue = await keepClaim(job, ref, cwd, issue, claimedNow);
		return issue;
	}

	// An issue the actor has claimed with an expiry is kept for the session: the plugin drops the expiry, so Kata's sweep never takes the claim
	// back. `assign` has no `--if-match` and no owner guard, so the margin (see `LIMITS.claimDropMarginMs`) is checked again after `actor()`,
	// with the owner, on a read taken then rather than the caller's: a renewal made since keeps its own deadline, which the delegates
	// then see through `renewed`. An issue another actor holds is returned at once, with no second read. The fresh read must match the
	// caller's in status, owner and metadata (a renewal changes only the revision and the expiry): a difference means the caller decided
	// on a stale issue, and the call stops before it writes. A parent left to lapse is recovered by the agent's own `kata claim` of it,
	// through the hook, on hosts that feed it; a ticket, by its next claim. `assign` writes first: if anything else changed the issue
	// since that read, the call stops after its own write. No expiry, no write, and no `kata status` for it.
	async function dropExpiry(job: Job, ref: string, cwd: string, shown?: KataIssue): Promise<KataIssue> {
		let issue = shown ?? (await kata.show(job, ref, cwd)).issue;
		if (issue.status !== "open" || !issue.owner || !issue.assignment_expires_on) return issue;
		// Negated so that a date that does not parse (NaN) is skipped too.
		const insideMargin = () => !(Date.parse(issue.assignment_expires_on!) - now() >= LIMITS.claimDropMarginMs);
		if (insideMargin()) return issue;
		const me = await actor(job, cwd, ref);
		if (shown) {
			if (issue.owner !== me) return issue;
			issue = (await kata.show(kata.fresh(job), ref, cwd)).issue;
			const heldState = (i: KataIssue) => JSON.stringify([i.status, i.owner, Object.entries(i.metadata ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
			if (heldState(issue) !== heldState(shown)) throw new Error(`Kata issue ${ref} changed while its claim expiry was being dropped; no work metadata was written.`);
		}
		if (issue.status !== "open" || issue.owner !== me || !issue.assignment_expires_on || insideMargin()) return issue;
		const out: { issue: KataIssue } = JSON.parse(await kata.run(job, ["assign", ref, me], cwd));
		if (out.issue.status !== "open" || !ownWriteLanded(out.issue, me, issue)) {
			throw new Error(`Kata issue ${ref} changed while its claim was held; no work metadata was written.`);
		}
		// A delegate holding the issue gives the lead's claim back its deadline on a rollback: the renewed one, not the one it saved.
		delegates.renewed(job, ref, issue.assignment_expires_on);
		return out.issue;
	}

	// A claim kept for the session: its expiry dropped, and when `recover` (the claim was just made, or the agent's own `kata claim` brought it back)
	// the sweep's flag cleared. A claim the sweep took back flags its issue `needs-human` with a fixed message; claimed again, the issue is under
	// way again, as in Kata's own attention start.
	async function keepClaim(job: Job, ref: string, cwd: string, issue: KataIssue, recover: boolean): Promise<KataIssue> {
		issue = await dropExpiry(job, ref, cwd, issue);
		return recover ? recoverClaim(job, ref, cwd, issue) : issue;
	}

	// The sweep's flag cleared from a claim that is held again.
	const recoverClaim = (job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue> =>
		issue.status === "open" && sweepMarked(issue) ? clearExpiryFlag(job, ref, cwd, issue) : Promise.resolve(issue);

	// `ok`, and the sweep's message dropped if that is what the issue says.
	async function clearExpiryFlag(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<KataIssue> {
		issue = await work(job, ref, META.attention, "ok", cwd, issue);
		return issue.metadata?.[META.attentionMsg] === CLAIM_EXPIRED ? work(job, ref, META.attentionMsg, undefined, cwd, issue) : issue;
	}

	// Keep the validated decision through each conditional write. Any intervening
	// assignment or metadata change invalidates its revision, including after close.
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
		if (state.ownerChecked === old) state.ownerChecked = current;
		saveParent({ parent: current, workspace: state.plan.workspace, sessionId: state.plan.sessionId, auto: state.plan.auto, label: state.plan.label });
	}

	// The phase an item with none goes in: the plan's last, leaving out the phases Workflow runs made for their agents' items.
	const runMade = (t: Pick<Task, "phase">) => t.phase.startsWith("Workflow: ");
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
			const own = host.delegateStore.of(job.ctx ?? currentCtx);
			const assigned = own?.ref ?? own?.planRef;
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
		// The tickets' reads are independent: they run together.
		await Promise.all([...new Set(state.named.filter(t => OPEN.has(t.status) || !state.tidied.has(t.ticket!)).map(t => t.ticket!))].map(async ticket => {
			try {
				const read = await kata.show(job, ticket, cwd);
				const shown: KataIssue = read.issue;
				ticketClosed.set(ticket, shown.status === "closed");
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
	const noteAppeared = () => state.seen.appear(state.plan.tasks.map(windowKey));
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
		state.planned = false;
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
		return state.plan.parent === deleted ? "" : `Kata parent ${deleted} was deleted, and this session's plan with it. Its tasks stay in Kata as they were.`;
	}

	function refresh(ctx: HostContext) {
		if (options.native) return;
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
		ui.setWidget(WIDGET, options.widget ? options.widget(line, view(), ctx) : [line]);
	}

	// True while Kata answers. An unregistered cwd is not an outage: it resolves
	// to the default or inferred project. Only an unusable Kata (missing
	// executable, unreachable daemon) is down, and it is probed again next time.
	// Concurrent probes of one cwd (session start warms the contract while it binds the plan) share one call.
	let probing: { cwd: string; done: Promise<boolean> } | undefined;
	function probe(job: Job, cwd: string): Promise<boolean> {
		if (state.scope !== "unknown" && state.scope !== "down") return Promise.resolve(true);
		if (probing?.cwd === cwd) return probing.done;
		const done: Promise<boolean> = (async () => {
			try { await kata.run(job, ["list", "--limit", "1"], cwd, { timeout: LIMITS.probeMs }); state.scope = "workspace"; state.refusal = undefined; }
			catch (error) {
				if (isKataCode(error, "project_not_initialized")) { state.scope = "unbound"; state.refusal = (error as KataError).info.data ?? {}; }
				else if (isUnusable(error)) { wentDown(error); return false; }
				else throw error; // a missing project or a refused login is an error, never a local plan
			}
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
			for (const t of local) await create(job, t.phase, t.content, cwd, pool, t.status);
			await load(job, cwd);
			for (const t of local) {
				const task = state.plan.tasks.find(x => itemKey(x) === itemKey(t));
				if (!task || t.status === "pending") continue;
				try {
					if (t.status === "completed" && proofProblem(t.proof ?? {})) {
						// omp's list marked it completed with no Kata close and has no blocked status: flag it for review, as the mirror does.
						if (options.native) await flagCompleted(job, task, false, cwd);
						else await transition(job, task, "blocked", { reason: "Completed while Kata was unreachable; add evidence and close it." }, cwd);
					} else await transition(job, task, t.status, { ...t.proof, reason: t.blocker, pr: t.pr }, cwd);
				} catch (error) {
					debug(error);
					const reason = `Replaying "${t.status}" from the local plan failed: ${messageOf(error)}`;
					// omp's list has no blocked status and nothing unblocks a task there: the task is flagged for review with one comment instead.
					if (options.native) await flagForReview(job, task, `${namespace}-native-replay:${digest(task.ref)}`, `${reason}\nThe task stays open: check it, then set it in ${listName}.`, cwd).catch(debug);
					else await transition(job, task, "blocked", { reason }, cwd).catch(debug);
				}
			}
			// Each task keeps the window it had in the local plan, whatever the replay did to it: what the shell ran while Kata was down still counts for it.
			for (const t of local) {
				const task = state.plan.tasks.find(x => itemKey(x) === itemKey(t));
				if (task) state.seen.carry(windowKey(t), windowKey(task));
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
		const prior = state;
		state = newSessionState(path.resolve(ctx.cwd));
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
		if (isNew && main(ctx)) { host.switched?.(ctx); newSession(); citedNow.clear(); signals.derived = undefined; }
		else { state.notices = prior.notices; state.endedParent = prior.endedParent; state.todoNotices = prior.todoNotices; state.toldWaiting = prior.toldWaiting; state.toldUnresolved = prior.toldUnresolved; state.autoParentTold = prior.autoParentTold; state.ownerChecked = prior.ownerChecked; state.namedParentTold = prior.namedParentTold; state.claimNotes = prior.claimNotes; state.toldClaims = prior.toldClaims; state.refusedSpawns = prior.refusedSpawns; state.waits = prior.waits; state.planned = prior.planned; state.lead = prior.lead; state.verdictCursor = prior.verdictCursor; }
		currentCtx = ctx;
		const branch: readonly any[] = main(ctx) ? ctx.sessionManager?.getBranch?.() ?? [] : [];
		state.finished = finishedWritten(branch, namespace, id);
		// A fork gets a new session id and copies the source's entries. It shares the source's work:
		// adopt its parent and ticket items, but not its retries (the source still owns those closes)
		// nor its local plan (replaying that would make a second automatic parent).
		const { snapshot, source } = branchSnapshot(ctx, branch, id, onBranch(branch));
		// The shell claims belong to the session: /tree and a branch switch keep it, a fork of it shares them, any other new session starts with none.
		if (!isNew || (source && source === previous)) { state.claimed = prior.claimed; state.learned = prior.learned; state.learnedProjects = prior.learnedProjects; state.seen = prior.seen; state.seen.rebind(); }
		// A forked session keeps the source id as the parent's owner: the parent's session_id metadata names it.
		const parentOwner = source ?? id;
		const saved = readSnapshot(snapshot);
		state.planned ||= saved.planned;
		// A resumed lead takes its queue and told keys back; a fork takes the told keys only: the queued lines are its source's to show.
		if (isNew && main(ctx)) state.lead.restore(saved.lead, { toldOnly: !!source });
		// A fork has no delegates of its own, so it reads no verdicts; a resumed lead goes on from the saved cursor.
		if (isNew && !source && main(ctx)) state.verdictCursor = saved.verdicts;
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
		if (main(ctx) && options.native) { seenIds.clear(); state.native = loadNative(ctx, snapshot, branch); }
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
				const leftClosed = prior.endedParent === qualified, inProcessFork = !!source && previous !== undefined;
				if (auto && issue.status === "closed" && (inProcessFork ? leftClosed : isNew || leftClosed)) {
					state.endedParent = qualified;
					// A session that starts on it begins again as a deleted parent's plan does: its next plan is its first, unless a parent bound below or a
					// ticket item says otherwise. A rebind or an in-process fork keeps what the session it continues had planned.
					if (isNew && !inProcessFork) state.planned = false;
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
		if (isNew && main(ctx) && !options.native && id) void sweepParked(id).catch(debug);
	}

	// A session start's check of the PRs its parked tasks wait on: a task blocked with `pr:<url>` closes done, citing the PR, once `gh` says the PR is merged.
	// Background work that never holds the prompt. `gh` runs outside the serialized queue (it may be slow); a close then re-reads the plan in a job and
	// closes only a task that is still parked on a merged PR and that this session may close, so a second sweep, a task another session holds or one the model closed meanwhile leaves nothing to do.
	// A `gh` that is missing, not logged in, offline, too slow or without an answer for the URL means the PR's state is unknown: the task stays parked and the next start asks again.
	const sweepable = (t: Task) => t.status === "blocked" && !!t.pr && !delegatedTask(t) && !t.holder;
	async function prState(url: string, cwd: string, timeout: number): Promise<string | undefined> {
		try {
			const out = await (host.background ?? host.exec)("gh", ["pr", "view", url, "--json", "state"], { cwd, timeout });
			if (out.code !== 0 || out.killed) { debug(`gh pr view ${url} gave no state (exit ${out.code}): ${out.stderr ?? ""}`); return undefined; }
			const found = JSON.parse(out.stdout)?.state;
			return typeof found === "string" ? found : undefined;
		} catch (error) { debug(error); return undefined; }
	}
	async function sweepParked(id: string): Promise<void> {
		if (state.plan.local || state.scope === "down" || currentId !== id) return;
		const urls = [...new Set(state.plan.tasks.filter(sweepable).map(t => t.pr!))].slice(0, LIMITS.parkedPrMax);
		if (!urls.length) return;
		const cwd = state.plan.workspace, deadline = now() + LIMITS.parkedPrSweepMs, merged = new Set<string>();
		for (const url of urls) {
			const left = deadline - now();
			if (left <= 0) break;
			if (await prState(url, cwd, Math.min(LIMITS.parkedPrViewMs, left)) === "MERGED") merged.add(url);
		}
		if (!merged.size) return;
		await serial(async job => {
			if (currentId !== id || state.plan.local) return;
			await load(job, state.plan.workspace);
			for (const task of state.plan.tasks.filter(t => sweepable(t) && merged.has(t.pr!))) await closeParked(job, task, task.pr!, state.plan.workspace).catch(debug);
			await drain(job);
		});
	}
	async function closeParked(job: Job, task: Task, url: string, cwd: string): Promise<void> {
		const named = `${task.ticket ?? task.ref} ("${task.content.replace(/\s+/g, " ").trim()}")`;
		const key = `pr-merged:${windowKey(task)}`;
		try { await transition(job, task, "completed", { message: `Merged: ${task.content} (${url}); the session start found its PR merged`, evidence: [`pr:${url}`] }, cwd, undefined, false); }
		catch (error) {
			if (!(error instanceof ClosePending)) throw error;
			tellLead(key, error instanceof ChildrenHeld
				? `Kata: PR ${url} is merged; closing ${named} is held until its child issues of Workflow agents close, and the plugin closes it then.`
				: `Kata: PR ${url} is merged; closing ${named} is delayed by Kata's close limit, and the plugin closes it later.`);
			return;
		}
		// A ticket item that is not its ticket's last open item only notes the done on the ticket, which stays open.
		tellLead(key, task.ticket && ticketClosed.get(task.ticket) !== true
			? `Kata: PR ${url} is merged; the plugin marked ${named} done, and ${task.ticket} is still open.`
			: `Kata: PR ${url} is merged; the plugin closed ${named} as done.`);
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
		void rescopeFollower().catch(debug);
		saveParent(binding);
	}

	// The session has planned: its plan has held a task (open, closed or since removed) or a ticket item, with or without a parent (`state.planned`). A claim or `/todo ref` sets the parent of the session's first plan only.
	const hasPlanned = () => state.planned ||= state.plan.tasks.some(t => !runMade(t));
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
		// The items of Workflow agents (see `trackDelegates`) the old parent holds, whatever its kind, move to the adopted parent: they are the run's, not a plan's.
		let moving: KataIssue[] = [];
		// Only the runs this session's delegates belong to: another session's items, and the closed items of an earlier run, stay where they are.
		const runs = new Set(host.delegateStore.records().filter(r => r.leadSessionId === currentId && r.run !== undefined).map(r => r.run!));
		const runKey = delegateKeys(namespace).run;
		// An item a rollback took its run key from is still the run's: its record names it.
		const made = host.delegateStore.records().filter(r => r.leadSessionId === currentId).flatMap(r => [r.madeItem?.ref, r.ref, r.planRef].filter((x): x is string => !!x));
		const runKids = (kids: readonly KataIssue[]) => kids.filter(c => runMade({ phase: String(c.metadata?.[META.phase] ?? "") }) && (runs.has(String(c.metadata?.[runKey] ?? "")) || made.some(m => sameRef(m, qualifiedRef(c, from!)))));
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
		await kata.run(job, ["comment", parent, "--idempotency-key", `${namespace}-takeover:${digest(parent, made, session, String(decision.revision))}`,
			"--body", `Taken over by session ${session} from session ${made}, which made it as its automatic parent.`], cwd);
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
	// as `status`, so the next create of the same call (the plan is not reloaded between them) waits on it too.
	async function create(job: Job, phase: string, content: string, cwd: string, pool: Task[], status: Status = "pending", given?: string, keyed?: string, made?: (ref: string, fresh: boolean, issue: KataIssue) => void): Promise<KataIssue | undefined> {
		const parent = state.plan.parent;
		const blockers = blockersFor(phase, pool);
		// An item that cites a ticket (not the plan's own parent, nor another item of the plan) gets a related link to it, and the lead a line saying it got its own issue.
		const planned = (ref: string) => namesPlanParent(parent, state.aliases, ref) || callTickets.some(t => sameRef(t, ref)) || [...pool, ...state.named].some(t => sameRef(t.ref, ref) || (!!t.ticket && sameRef(t.ticket, ref)));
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
		if (cited) citedNow.set(ref, { item: content, cited, ref });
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
	async function transition(job: Job, task: Task, to: Status, change: Change, cwd: string, validated?: KataIssue, asked = true): Promise<void> {
		const from = task.status;
		await transitionWrite(job, task, to, change, cwd, validated, asked);
		if (OPEN.has(to) && !task.ticket) task.waiting = undefined;
		// The lead's own block, restart or pause of an item that carries a held close ends it, once its write landed (a refused one leaves the hold): a later start must not bring that close back on the item's new state. A done or drop leaves it to their own paths.
		if (to !== "completed" && to !== "abandoned" && !(from === to && to !== "blocked") && settlement.cancelHeldClose(task.ticket ?? task.ref)) persist(job);
	}

	async function transitionWrite(job: Job, task: Task, to: Status, change: Change, cwd: string, validated: KataIssue | undefined, asked: boolean): Promise<void> {
		const from = task.status;
		if (from === to && to !== "blocked") {
			// Starting a started plan task again changes only its mark: a task no session holds (released by a graceful end, or
			// older than the mark) becomes this session's.
			const session = markingSession(job);
			if (to === "in_progress" && session && validated) task.revision = (await work(job, task.ref, SESSION_KEY, session, cwd, validated)).revision;
			return;
		}
		if (task.ticket) { await transitionNamed(job, task, to, change, cwd, asked); if (to === "in_progress") state.seen.start(windowKey(task)); return; }
		const ref = task.ref;
		if (task.delegated || delegates.holds(ref)) throw new Error(delegatedMessage("task", ref, wording));
		if (state.plan.local) {
			task.status = to; task.blocker = to === "blocked" ? change.reason || "Blocked in the local plan." : undefined;
			task.pr = to === "blocked" ? change.pr : undefined;
			if (isClosing(to)) task.proof = { message: change.message, evidence: change.evidence };
			if (to === "in_progress") state.seen.start(windowKey(task));
			return;
		}
		if (to === "completed") requireProof(task, ref, change);
		let decision = validated ?? await owned(job, ref, cwd, { mayClaim: isClosing(to) ? "check" : true, allowClosed: !OPEN.has(from) && to === "in_progress", revision: task.revision, ...(links(change) ? {} : { known: loadedRow(task) }) });
		if (!OPEN.has(from) && to === "in_progress") {
			if (decision.status !== "closed") throw new Error(`Kata task ${ref} changed before restart.`);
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
				const by = cited && (state.plan.tasks.find(t => t.content === cited.ref)?.ref ?? cited.ref);
				try { await closeTask(job, ["close", ref, ...(cited ? [cited.flag, by!] : ["--wontfix"]), "--if-match", String(decision.revision), "--message", wontfix("Dropped", task, change)], task, to, change, cwd); }
				catch (error) { if (!cited && error instanceof ClosePending) wontfixDeferred++; throw error; }
				decision = await tidyAfterClose(job, ref, cwd, afterClose(decision, cited?.reason ?? "wontfix"));
				if (!cited) wontfixClosed++;
				break;
			}
		}
		task.revision = decision.revision;
		task.status = to;
		if (to === "in_progress") state.seen.start(windowKey(task));
		if (!change.remove) settlement.cancelTaskClose(ref);
		if (to !== "blocked") { task.blocker = undefined; task.pr = undefined; }
	}

	// What the plugin sends after the agent's message: the task's title and ref (a ticket item names its ticket).
	const taskTail = (task: Task) => task.ticket ? `(item: ${task.content}; ${task.ticket})` : `(task: ${task.content}; ${task.ref})`;

	// ------------------------------------------------- docbank evidence

	// Kata refuses `close --docbank` beside the revision guard and the idempotency key the plugin always sends, so a `docbank:<node id | absolute path>` evidence
	// value is linked to the issue the close targets first (`docbank attachments link`) and the close cites the attachment it made. The ids this session linked, by
	// issue and selector, let a done retried after a failed close link nothing again; after a reload the link runs again and `--reuse-existing` returns the same id.
	const linkedFiles = new Map<string, string>();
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
	// Whether a done links Docbank files, writing to Kata before the task's own guarded close.
	const links = (change: Change) => (change.evidence ?? []).some(value => docbankSelector(value) !== undefined);
	async function linkDocbank(job: Job, issue: string, change: Change, cwd: string, read: KataIssue, again: OwnedOptions): Promise<{ change: Change; issue: KataIssue }> {
		const selectors = (change.evidence ?? []).map(docbankSelector);
		if (selectors.every(selector => selector === undefined)) return { change, issue: read };
		if (selectors.includes("")) throw new Error("A docbank: evidence names a Docbank file as docbank:<node-id|/absolute/path>; this one is empty, so nothing changed.");
		const ids = new Map<string, string>();
		let after = read;
		try {
			let calls = 0;
			for (const selector of new Set(selectors.filter((s): s is string => s !== undefined))) {
				const key = `${issue}\0${selector}`;
				let id = linkedFiles.get(key);
				if (!id) {
					id = attachmentIdOf(await kata.run(job, ["docbank", "attachments", "link", issue, selector, "--reuse-existing", "--json"], cwd));
					linkedFiles.set(key, id);
					calls++;
				}
				ids.set(selector, id);
			}
			if (calls) {
				after = await owned(job, issue, cwd, again);
				if (after.revision < read.revision || after.revision > read.revision + calls) throw new Error(`Kata issue ${issue} changed while its Docbank files were linked; nothing was closed.`);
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
		const seen = change.evidence?.some(e => e.trim()) ? undefined : state.seen.line(windowKey(task));
		throw new Error(`Kata needs ${problem} to close ${ref} ("${task.content}") as done; evidence is ${RULES.evidence}. If it is not verified, block it instead. ${options.native ? RULES.openPr("block it") : RULES.openPrBlock("block it")}${seen ? `\n${seen}` : ""}`);
	}

	// ------------------------------------------------- items naming a ticket

	// Kata deduplicates by this key, so a replay never comments twice for one item.
	// A ticket item's done flag outlives the session id its comments are keyed by: a fork made at an earlier entry finds the flags of the session it came from.
	let plainSeen: { session: string | undefined; refs: Set<string> } | undefined;
	const flagKey = (task: Task) => `${namespace}-done:${digest(task.ticket!, task.phase, task.content, String(task.at ?? 0))}`;
	const noteKey = (task: Task, verb: string) => `${namespace}-item:${digest(currentId ?? "", task.ticket!, task.phase, task.content, String(task.at ?? 0))}:${verb}`;
	const note = (job: Job, task: Task, verb: string, body: string, cwd: string) => kata.run(job, ["comment", task.ticket!, "--idempotency-key", noteKey(task, verb), "--body", body], cwd);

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
				if (to !== "pending") throw new Error(`Kata ticket ${ticket} ("${task.content}") is already closed; the plugin never reopens a ticket. Reopen it yourself if the work continues.`);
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
				const skip = (why: Unresolved["why"], message: string, at = ref, cause?: unknown) => { unresolved.push({ item: { content: item.content, ref: at, why }, message: `Todo item "${item.content}" ${message} Nothing was created.`, cause }); };
				let shown: KataIssue;
				try { shown = (await kata.show(job, ref, cwd)).issue; }
				catch (error) {
					const message = `names ${ref}, which Kata cannot resolve: ${messageOf(error)}.`;
					if (!isKataCode(error, "issue_not_found") && !isKataCode(error, "project_not_initialized")) throw new Error(`Todo item "${item.content}" ${message} Nothing was created.`, { cause: error });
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
						if (error instanceof KataError || outageOf(error)) throw new Error(`Todo item "${item.content}" ${message} Nothing was created.`, { cause: error });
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
			if (ours) settlement.holdClose(ticket, { ...request, key: noteKey(task, "close-after-children") }, cwd);
			const why = `Every todo item for ${ticket} is done, but ${open.length} open ${many ? "children block" : "child blocks"} closing it, so it stays open.`;
			await note(job, task, "blocked", ours
				? `${why} It closes once ${many ? "they are" : "that child is"} closed; the plugin retries when ${many ? "they close" : "it closes"} during this session.`
				: `${why} ${many ? "They are" : "It is"} outside this todo plan, so close the ticket yourself once ${many ? "they are" : "it is"} done.`, cwd);
		}
	}

	async function closeWith(job: Job, ticket: string, decision: KataIssue, request: Extract<PendingClose, { args?: undefined }>) {
		await settlement.close(job, doneCloseArgs(ticket, decision.revision, request.message, request.evidence, { key: request.key }), request.cwd);
		closedCount++;
		ticketClosed.set(ticket, true);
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
		const by = state.plan.tasks.find(t => t.content === cited.ref)?.ref ?? cited.ref;
		throw new Error(`A ticket item's drop or rm only comments on its ticket, so it cannot close ${task.ticket} as ${cited.reason}. Close the ticket yourself with \`kata close ${task.ticket} ${cited.flag} ${quoteIfNeeded(by, /^[\w.#:-]+$/)} --message '<reason>'\`; nothing changed.`);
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
			if (task.holder && !task.ticket) throw new Error(`${heldMessage(task.ref, task.holder)}; no work metadata was written. If that session crashed or was killed, ${wording.retryTakeover}; the takeover is recorded on the issue.`);
			if (task.ticket ? delegates.holds(ref) : task.delegated || delegates.holds(ref)) throw new Error(delegatedMessage(task.ticket ? "ticket" : "task", ref, wording));
			// A local plan asks for no proof.
			if (to === "completed" && (task.ticket || !state.plan.local)) requireProof(task, ref, change);
		}
	}

	const delegatedTask = (t: Task) => t.delegated || delegates.holds(t.ticket ?? t.ref);
	const leads = (t: Task) => !delegatedTask(t) && !t.holder;
	// A task the lead leaves to a delegate says so, naming the delegate where this session has one that runs. A task that is completed or abandoned is no longer left to anyone.
	const liveHolderOf = (t: Task) => OPEN.has(t.status) ? delegates.liveHolder(t.ticket ?? t.ref) : undefined;
	// The line for an ended wait: only the tasks that are still open, still the lead's and not held by another wait that goes on.
	const endedWait = (wait: Wait, status?: string): string | undefined => {
		const held = new Set(state.waits.flatMap(w => w.refs));
		const refs = wait.refs.filter(ref => !held.has(ref) && state.plan.tasks.some(t => t.ref === ref && OPEN.has(t.status) && leads(t)));
		return refs.length ? waitEndedLine({ label: wait.label, refs }, status) : undefined;
	};
	const delegation = (t: Task) => {
		if (!OPEN.has(t.status)) return "";
		if (delegatedTask(t)) return delegatedMark(liveHolderOf(t));
		const wait = state.waits.find(w => w.refs.includes(t.ref));
		return wait ? ` — waiting on Workflow ${wait.label}` : "";
	};

	async function remove(job: Job, task: Task, change: Change, cwd: string, forget = false): Promise<void> {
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
			try { await transition(job, task, "abandoned", { ...change, remove: true }, cwd); }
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
	const closing = (ref: string) => settlement.hasTaskClose(ref) || settlement.hasHeldClose(ref);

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
			} catch { return pinnedTo; }
		}
		if (!named) return pinnedTo;
		const command = delegateCommand(options.executable, teammate, binding);
		throw new Error(`"${target}" is your assigned issue ${ref}, not a task in your todo list: the tasks you plan are its sub-tasks. Finish it with Kata: ${command} close ${quote(ref)} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>'. If you cannot finish it, ${command} meta set ${quote(ref)} work.attention needs-human (or stuck), and say why in a comment.`);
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
			if (fallback === "active" && active.length + held.length > 1) throw new Error(`Several tasks are in progress (${[...active, ...held].map(t => `"${t.content}"`).join(", ")}); name the task.`);
			throw new Error("Name the task (verbatim content or Kata ref).");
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
		if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Kata needs a real session id before creating an automatic parent.");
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
		if (params.ref) throw new Error("init takes ref or workspace, not both: ref names an existing parent, workspace the folder whose project gets a new one. Nothing changed.");
		const fixed = state.assignedRef ? `Your assigned issue ${state.assignedRef}` : configuredRef() ? `KATA_REF (${configuredRef()})` : undefined;
		if (fixed) throw new Error(`${fixed} fixes the plan parent, so workspace is not used and nothing changed.`);
		if (state.plan.local) throw new Error("Kata is unreachable, so the plan is kept locally and has no project yet; workspace needs Kata. Nothing changed.");
		const folder = path.resolve(ctx.cwd, home(given));
		const found = await findKataToml(platform, folder);
		const project = found && projectOfToml(found.text);
		if (!project) throw new Error(`${folder} has no .kata.toml naming a Kata project (looked for up to its git root), so nothing changed. Run kata init there, or leave workspace out.`);
		const here = state.plan.parent ? projectOf(state.plan.parent) : await workspaceProject(ctx.cwd);
		if (project === here) return { folder, project, moves: false };
		if (state.plan.parent && !state.plan.auto) throw new Error(`The plan's parent ${state.plan.parent} was named explicitly, so workspace does not replace it and nothing changed. To plan in ${project}, name an issue there as the parent instead.`);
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
		if (oldParent) state.lead.told(`work-folder:${oldParent}:${to.project}`);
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
		for (const note of [...state.claimNotes.values()].reverse()) {
			if (!note.workspace || note.outcome) continue;
			try {
				await owned(job, note.ref, note.workspace);
				await adoptParent(job, note.ref, ctx, note.workspace);
				return !!state.plan.parent;
			} catch (error) {
				debug(error);
				// Only a refusal settles the note; an outage leaves it for the next spawn.
				if (!outageOf(error)) { note.outcome = "refused"; note.reason = messageOf(error).replace(/\s+/g, " ").trim().slice(0, 200); }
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

	// How many plan tasks the call being applied closed as wontfix, for the result of a drop or rm.
	let wontfixClosed = 0, wontfixDeferred = 0;
	// How many tasks and tickets this session has closed: the audit of an automatic parent runs after a todo op that closed one.
	let closedCount = 0;
	class ClosePending extends Error {}
	// A done held because the item's open children are agents' child issues: `closeParked` tells it apart from Kata's throttle.
	class ChildrenHeld extends ClosePending {}
	// How many block, drop and rm calls this session ran, and its value when each deferred done was told: the retry of a done starts the next task only if it is unchanged.
	let stopOps = 0;
	const deferredDone = new Map<string, number>();
	async function closeTask(job: Job, args: string[], task: Task, to: Status, change: Change, cwd: string) {
		try { await settlement.close(job, args, cwd); closedCount++; }
		catch (error) {
			if (isKataCode(error, "parent_has_open_children")) {
				if (to === "completed" && !task.ticket) await holdForChildren(job, args, task, cwd);
				// Kata closes no item before its children, whatever the reason: a drop is refused too, and a close held for the item stays.
				else if (to === "abandoned" && error instanceof KataError) throw await dropRefused(job, task, cwd, error);
			}
			if (!isKataCode(error, "sibling_throttle")) throw error;
			const text = settlement.pendTaskClose(task, to, change, cwd, task.ticket ? undefined : state.plan.parent);
			if (to === "completed") deferredDone.set(task.ref, stopOps);
			persist(job);
			throw new ClosePending(text);
		}
	}

	// The close of a plain task whose Kata refused it for open children, held (see settlement.ts) when each of them is a child issue of a Workflow agent that shared the item: it is retried
	// whole, with its message, comment and evidence, once they close. The open children, or undefined when the close is not held (anything else Kata refuses stays the caller's error).
	async function holdTaskClose(job: Job, ref: string, cwd: string, written: string[], holder: string): Promise<string[] | undefined> {
		const shown = await kata.show(job, ref, cwd);
		if (shown.issue.status !== "open") return undefined;
		const open = openChildren(shown, ref);
		if (!open.length || !open.every(child => delegates.isChild(child))) return undefined;
		// The retry guards the revision it reads and keys itself.
		const args: string[] = [];
		for (let i = 0; i < written.length; i++) { if (written[i] === "--if-match" || written[i] === "--idempotency-key") i++; else args.push(written[i]!); }
		settlement.holdClose(ref, { key: `${namespace}-close-held:${digest(ref, ...args)}`, args, holder, mark: heldMark(namespace, shown.issue) }, cwd);
		persist(job);
		return open;
	}

	// An agent's own done close, held before it runs (the records decided it, no Kata call did): `args` is the close as the agent wrote it, and `mark` the item as its assignment left it.
	function holdAgentClose(job: Job, ref: string, cwd: string, args: string[], holder: string, run: string | undefined, mark: HeldMark): Promise<void> {
		settlement.holdClose(ref, { key: `${namespace}-close-held:${digest(ref, ...args)}`, args, holder, ...(run === undefined ? {} : { run }), mark }, cwd);
		persist(job);
		return Promise.resolve();
	}

	// A held close dropped (the item is no longer the finished one it was made for): the lead is told.
	function dropHeld(ref: string, reason: string) {
		tellLead(`close-dropped:${ref}:${now()}`, `Kata: the close held for ${ref} was dropped because ${reason}. The item stays open.`, undefined, state, true);
	}

	// An agent's held close that waits on open children no agent of the run closes: flagged for review like an agent's exit with its item left open, and the lead is told of each drop.
	async function heldStuck(job: Job, ref: string, cwd: string, others: string[]) {
		await flagForReview(job, { ref }, `${namespace}-held-stuck:${digest(ref, ...others)}`, heldStuckNote(ref, others), cwd);
		tellLead(`close-stuck:${ref}:${now()}`, heldStuckLine(ref, others), undefined, state, true);
	}

	// A drop Kata refused for open children: the error says which, and what to do instead. The hold the item may carry stays (a block of the item cancels it).
	async function dropRefused(job: Job, task: Task, cwd: string, error: KataError): Promise<KataError> {
		const open = await kata.show(job, task.ref, cwd).then(shown => openChildren(shown, task.ref), () => []);
		const held = settlement.hasHeldClose(task.ref) ? ` Its held done stays; block the item to cancel it.` : "";
		return new KataError(`"${task.content}" cannot be dropped yet: Kata closes ${task.ref} only after its children${open.length ? `, and ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open` : ""}. Close ${open.length === 1 ? "it" : "them"} first.${held}`, error.info);
	}

	// A done the lead made on such an item.
	async function holdForChildren(job: Job, args: string[], task: Task, cwd: string) {
		const open = await holdTaskClose(job, task.ref, cwd, args, LEAD);
		if (!open) return;
		throw new ChildrenHeld(`Done for "${task.content}" is held: ${open.join(", ")} ${open.length === 1 ? "is a child issue" : "are child issues"} of Workflow agents that shared it, and Kata closes ${task.ref} only after its children. It stays open; the plugin closes it with this evidence once ${open.length === 1 ? "that child closes" : "they close"}, unless you block the item first (Kata refuses a drop while its children are open).`);
	}

	// The retry of a held close: the close as it was written, under the revision read now.
	async function closeHeld(job: Job, ref: string, args: string[], request: { key: string; cwd: string }) {
		const decision = await owned(job, ref, request.cwd, { mayClaim: "check" });
		// Kata refuses `--docbank` (either form) beside the revision guard and the key: such a close goes as written, and the drain has just read the item it stands on.
		const guard = args.some(arg => arg === "--docbank" || arg.startsWith("--docbank=")) ? [] : ["--if-match", String(decision.revision), "--idempotency-key", request.key];
		await settlement.close(job, [...args, ...guard], request.cwd);
		closedCount++;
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
		const quiet = deferredDone.get(task.ref) === stopOps;
		deferredDone.delete(task.ref);
		if (state.plan.tasks.some(t => t.ref === task.ref)) { await load(job, state.plan.workspace); if (pending.to === "completed" && quiet) await advance(job, state.plan.workspace); }
	}

	async function flagDropped(job: Job, ref: string, cwd: string, error: unknown) {
		const code = error instanceof KataError ? error.code : undefined;
		const body = `The plugin gave up closing ${ref} after ${MAX_FAILURES} failed attempts (Kata error code: ${code ?? "none, not a Kata error"}): ${messageOf(error)}. Review it and close it yourself.`;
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
		if (delegated.length) throw new Error(`init refused: ${delegated.length} ${delegated.length === 1 ? "task is" : "tasks are"} delegated (${delegated.map(t => t.ticket ?? t.ref).join(", ")}). Wait for ${delegated.length === 1 ? "it" : "them"}, or append instead.`);
		const held = open.filter(t => t.holder);
		if (replace && held.length) throw new Error(`The new list leaves out tasks another session started, so nothing changed:\n${held.map(t => `- ${MARK[t.status]} ${t.content} (session ${t.holder})`).join("\n")}\nIf that session crashed or was killed, take them over first (${wording.takeOverFirst}), or keep them in the list.`);
		if (replace || !open.length) return;
		throw new Error(`The new list leaves out open tasks, so nothing changed:\n${open.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\n${wording.leftOut}`);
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
			await kata.run(job, ["comment", task.ref, "--idempotency-key", `${namespace}-takeover:${digest(task.ref, previous, session, String(first.revision))}`,
				"--body", `Taken over by session ${session} from session ${previous}, which started it.`], cwd);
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
	type Leaving = { session: string; workspace: string; parent: string; refs: string[] };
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
	// Tasks a pi source left for the fork that replaces it, by source session id: the fork runs in a new plugin instance.
	const forkSources = ((globalThis as Record<symbol, unknown>)[Symbol.for(`kata.${namespace}.forkSources`)] ??= new Map<string, Leaving>()) as Map<string, Leaving>;

	// The end-of-session audit of the lead whose plan is bound (a shutdown of kind `end` or `delegate`, or `session.leave`): the plan is read, `prepare` runs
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
	async function enterSession(job: Job, ctx: HostContext, begin: { forked?: boolean; attention?: Promise<AttentionDecision>; live?: ReadonlySet<string> } = {}, opts: BindOptions = {}): Promise<void> {
		const id = sid(ctx), explicit = configuredRef();
		// A switch away from a bound lead ends it; a switch to its own fork hands its tasks on (settleFork).
		const forkOf = forkSource(ctx);
		const switchedToFork = !!currentId && forkOf === currentId && state.bound;
		const ending = currentId && id && currentId !== id && state.bound && !switchedToFork ? leaving() : undefined;
		let source: Leaving | undefined;
		if (switchedToFork) source = leaving();
		// pi: the source's instance left its tasks at its fork shutdown (read below, after bind, if it did not).
		else if (begin.forked && forkOf) { source = forkSources.get(forkOf); forkSources.delete(forkOf); }
		// The previous session ended whether or not this one binds: its attention, its tasks and its fork's share go either way.
		const unbound = await bind(job, ctx, begin.live ? { ...opts, live: begin.live } : opts).then(() => undefined, (error: unknown) => ({ error }));
		reminders = 0;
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
		options.native && main(ctx) && currentId !== sid(ctx) ? enterSession(job, ctx, {}, opts) : bind(job, ctx, opts);

	async function enterPlan(job: Job, ctx: HostContext, opts: BindOptions = {}): Promise<void> {
		if (!state.bound || currentId !== sid(ctx)) await enter(job, ctx, opts);
		currentCtx = ctx;
		nativeFromBranch(ctx);
		currentId ||= sid(ctx);
	}

	const NO_PARENT_BODY = "body is for the automatic parent init creates, and this init creates none (the plan already has a parent, or every item is a ticket item), so nothing changed. Drop body.";
	// The `body` a call gives the issue it creates; blank is as good as none.
	const givenBody = (body: unknown): string | undefined => typeof body === "string" && body.trim() ? body.trim() : undefined;

	// The tickets a call cites are its own: a refused or failed call must not leave them for a later replay's create to read.
	async function apply(job: Job, params: any, ctx: HostContext): Promise<string> {
		try { return await applyOp(job, params, ctx); }
		finally { callTickets = []; }
	}

	async function applyOp(job: Job, params: any, ctx: HostContext): Promise<string> {
		if (givenBody(params.body) !== undefined) {
			const items: string[] = params.items?.length ? params.items : params.task ? [params.task] : [];
			if (params.op === "init" && params.ref) throw new Error("body is for the plan parent init creates, and init with ref uses an existing issue as the parent, so nothing changed. Drop body or ref.");
			if (params.op === "append" && items.length !== 1) throw new Error("body is one task's body, and append with several items would give it to each, so nothing changed. Append one item per body.");
			if (params.op === "append" && itemTicket(items[0])) throw new Error("body is for a task the plugin creates, and a ticket item uses its ticket's issue, so nothing changed. Drop body.");
			if (params.op !== "init" && params.op !== "append") throw new Error(`body is for init or append, not ${params.op}, so nothing changed.`);
		}
		await enterPlan(job, ctx, { replay: params.op === "view", initRef: params.ref ?? (!state.bound ? state.requestedRef : undefined) });
		if (state.plan.local) {
			try { await replayLocal(job, ctx); }
			catch (error) { if (params.op !== "view") throw new Error(`Kata is reachable again, but the local plan could not be replayed into it: ${messageOf(error)}`, { cause: error }); }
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
			if (params.takeover === true) throw new Error(`init does not take tasks over, so nothing changed. Take them over first (${wording.takeOverFirst}), then init.`);
			const desired: { phase: string; content: string }[] = (params.list?.length
				? params.list.flatMap((p: any) => p.items.map((content: string) => ({ phase: p.phase, content })))
				: (params.items ?? []).map((content: string) => ({ phase: params.phase || "Tasks", content })))
				.map((d: { phase: string; content: string }) => ({ ...d, content: withoutListedSuffix(d.content) }));
			if (desired.length === 0) throw new Error("init needs list (phases with items) or items.");
			if (desired.some(d => !d.content.trim() || !d.phase.trim())) throw new Error("Task and phase names must not be blank.");
			const wanted = new Set(desired.map(itemKey));
			const resolved = await resolveNamed(job, desired, state.plan.workspace, d => !state.named.some(t => itemKey(t) === itemKey(d)));
			callTickets = [...resolved.values()];
			if (state.plan.parent && state.plan.auto) await load(job, state.plan.workspace);
			// `workspace` naming another project's folder: a new automatic parent is made there, and the plan's open tasks are closed as replaced where they are.
			const moving = params.workspace !== undefined ? await planFolder(params, ctx) : undefined;
			if (moving?.moves) {
				if (!needsParent(desired.map(d => d.content))) throw new Error("workspace places the plan's parent issue, and a plan of only ticket items has none, so nothing changed. Leave workspace out.");
				const left = state.plan.tasks.filter(t => !t.ticket && !runMade(t) && OPEN.has(t.status) && !t.waiting);
				if (left.length && params.replace !== true) throw new Error(`init with workspace makes a new plan in ${moving.project}, and the open tasks of ${state.plan.parent} would stay in ${projectOf(state.plan.parent!)}, so nothing changed:\n${left.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\nTo close them there as replaced, call init again with replace: true.`);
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
				if (choice.overridden && parent !== await kata.pin(job, choice.overridden, workspace)) throw new Error(`Kata init ref ${params.ref} conflicts with the explicit binding ${target}; neither plan was replaced.`);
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
				if (target && state.plan.parent !== prior) state.claimNotes.clear();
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
				else await create(job, d.phase, d.content, state.plan.workspace, pool);
				have.add(itemKey(d));
			}
			callTickets = [];
			await load(job, cwd);
			await advance(job, cwd);
			return render(state.plan, wording, delegation);
		}
		if (op === "block" || op === "drop" || op === "rm") stopOps++;
		const closedBefore = closedCount;
		let children = await load(job, cwd);
		if (!state.plan.parent && !state.plan.local && !state.named.length && !(op === "append" && state.endedParent)) throw new Error(`No todo plan yet. ${wording.planFirst}`);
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
				if (items.some(content => !content.trim()) || (params.phase !== undefined && !params.phase.trim())) throw new Error("Task and phase names must not be blank.");
				const phase = params.phase || defaultPhase();
				const resolved = await resolveNamed(job, items.map(content => ({ phase, content })), cwd, d => !state.named.some(t => itemKey(t) === itemKey(d) && OPEN.has(t.status)));
				callTickets = [...resolved.values()];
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
						if (existing.length > 1) throw new Error(`Ambiguous local task "${content}"; no task was appended.`);
						if (!existing.length) state.plan.tasks.push(localTask(phase, content));
					} else {
						const row = await create(job, phase, content, cwd, pool, "pending", givenBody(params.body));
						if (row) made.push(row); else reread = true;
						for (const task of state.plan.tasks.filter(t => itemKey(t) === key)) settlement.cancelRemoval(task.ref);
					}
				}
				callTickets = [];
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
					if (sentBack.length) tellLead(`pending:${task.ref}:${now()}:${++sentBackCount}`, `${sentBack.join(", ")} went back to pending: one item of yours is in progress at a time. A delegate spawned on an item starts it, so parallel delegates need no start.`, ctx, state, true);
				}
				settlement.cancelTaskClose(task.ref);
				break;
			}
			case "done":
			case "drop": {
				const named = await refuseOwnIssue(job, params.task);
				const tasks = (await resolve(job, named ?? params.task, params.phase, "active")).filter(t => OPEN.has(t.status));
				refuseBeforeChanging(tasks, op === "done" ? "completed" : "abandoned", change);
				for (const task of tasks) await transition(job, task, op === "done" ? "completed" : "abandoned", change, cwd);
				break;
			}
			case "rm": {
				const tasks = await resolve(job, params.task, params.phase, "none");
				refuseBeforeChanging(tasks, "abandoned", change, true);
				for (const task of tasks) await remove(job, task, change, cwd);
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
		await sweep(job, () => options.closeParent !== "shutdown" && closedCount !== closedBefore);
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

	function details(op: string, notice: string) {
		// The plan sits under `kata`, not a top-level `phases`: a host that tracks its own todo list reads that key from
		// any result named `todo` and would take the plan for its list.
		return { op, kata: { ...view(), ...(notice ? { notice } : {}) } };
	}

	// The Kata lines on a plan parent the plugin did not make (an init `ref`, KATA_REF, a claim, `/todo ref`), for the lead's result. The plugin
	// claims no such parent, so one nobody owns is said once per parent; and it never closes one, so that is said once per stretch
	// in which the plan has no open task (`open`: whether the plan has one; a task gained resets the stretch in `persist`). `namedParentDue` decides from the
	// session alone which lines a result owes, so that a caller waits for the read only when there is one.
	function namedParentDue(ctx: HostContext, open: boolean, session = state) {
		// A delegate is told only that the issue it planned under, its own assignment, stays open: it owns that one, and the lead's parent is not its to judge.
		const delegate = !main(ctx);
		if (delegate && (!session.assignedRef || session.plan.parent !== session.assignedRef)) return undefined;
		// A delegate its lead told to leave the issue open is not to close it: it is told nothing of closing it.
		if (delegate && delegates.assignment(ctx)?.leaveOpen) return undefined;
		if (open) session.namedParentTold = false;
		const parent = session.plan.parent;
		if (!parent || session.plan.auto || session.plan.local || session.plan.error) return undefined;
		const ownerDue = !delegate && session.ownerChecked !== parent, closeDue = !open && !session.namedParentTold && hasPlanned();
		return ownerDue || closeDue ? { parent, ownerDue, closeDue } : undefined;
	}
	const planOpen = (session = state) => session.plan.tasks.some(t => OPEN.has(t.status));
	// The due lines, marked as said once the read answers, in `session`, the one the call started in; `open` is read from its plan when the job runs. A read that
	// fails other than by `issue_not_found`, or outlasts `LIMITS.parentReadMs`, leaves them unsaid, for the next result.
	async function namedParentNotices(job: Job, ctx: HostContext, session = state): Promise<TodoNotice[]> {
		const due = namedParentDue(ctx, planOpen(session), session);
		if (!due) return [];
		const { parent, ownerDue, closeDue } = due;
		let issue: KataIssue | undefined;
		try { ({ issue } = await kata.show(job, parent, session.plan.workspace, { timeout: LIMITS.parentReadMs })); }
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
		if (ownerDue) session.ownerChecked = parent;
		if (closeDue) session.namedParentTold = true;
		return notices;
	}

	// One todo call, from the tool or from /todo: one job that binds the session, applies the op and, when it failed, reloads
	// the plan so the result shows it as Kata has it. `text` is the notice and the plan. `failed`: "pending" when the only
	// failure is a close Kata deferred, "identity" when the call came from another agent than the one the plan is bound for.
	type TodoOutcome = { text: string; notice: string; failed?: "error" | "pending" | "identity"; outage?: true };
	const withNotice = (notice: string, planText: string) => ({ text: notice ? `${notice}\n\n${planText}` : planText, notice });
	// The lead's session only: a delegate's call, or a call of a session the core has left behind, takes nothing.
	// A line taken is told: the snapshot is saved again, so a reload does not bring it back.
	const leadLines = (ctx: HostContext): string[] => {
		if (!main(ctx) || sid(ctx) !== currentId) return [];
		// One line for the items made since the last result; an item told before (a retried call replays it) is not told again.
		const cited = [...citedNow.values()].filter(i => !state.lead.has(`cited:${i.ref}`));
		citedNow.clear();
		if (cited.length && !state.plan.local) {
			tellLead(`cited-items:${cited.map(i => i.ref).join(",")}`, citedLine(cited));
			for (const i of cited) state.lead.told(`cited:${i.ref}`);
		}
		const lines = state.lead.take();
		if (lines.length) void serial(async job => { persist(job); }).catch(debug);
		return lines;
	};
	const unassigned = (ctx: HostContext) => !main(ctx) && !delegates.assignment(ctx);
	const entryRefusal = (ctx: HostContext): "identity" | "unassigned" | undefined =>
		state.boundAgent && state.boundAgent !== agentKey(ctx) ? "identity" : unassigned(ctx) ? "unassigned" : undefined;
	// `quiet`: a /todo of the user, or a call whose result no one reads: it neither says the lead's owed lines nor uses them up.
	function todoCall(params: any, ctx: HostContext, within: Job, { quiet = false }: { quiet?: boolean } = {}): Promise<TodoOutcome> {
		return serial(async (job): Promise<TodoOutcome> => {
			const refusal = entryRefusal(ctx);
			if (refusal === "identity") {
				const text = "Kata agent identity changed; use this worker's own extension context.";
				return { text, notice: text, failed: "identity" };
			}
			try {
				if (refusal === "unassigned") throw new Error(delegates.unassigned(ctx));
				wontfixClosed = wontfixDeferred = 0;
				const planText = await apply(job, params, ctx);
				// A view carries the owed one-time lines like any result (a lead that only views its plan still hears of a delegate); a quiet call (the user's /todo) is not shown, and neither says nor uses them up.
				// The parent's own lines (`namedParentNotices`) stay with the results that change the plan.
				const notices = params.op === "view" || quiet ? [] : await namedParentNotices(job, ctx);
				// Taken last, with nothing after it that can fail: a call that fails leaves the queue for the next result.
				if (!quiet && main(ctx)) await bounded(verdicts.poll());
				const owed = quiet ? [] : [...findingNotices(ctx), ...failureNotices(ctx), ...untrackedNotices(ctx), ...runNotices(ctx)].map(noticeLine);
				const queued = quiet ? [] : leadLines(ctx);
				const option = !quiet && (params.op === "drop" || params.op === "rm") && wontfixClosed > 0 ? [WONTFIX_OPTION] : [];
				return withNotice(deletionNotice(params.op === "init"), [planText, ...option, ...owed, ...notices.map(noticeLine), ...queued].join("\n"));
			} catch (err) {
				// A failed initial binding has no authoritative plan to render yet; a deleted parent's notice is one.
				if (!state.bound || !state.plan.parent && !state.plan.local && !state.named.length && !state.deletedParent) state.plan.error = messageOf(err);
				// Kata may have applied part of a batch. A failed reload marks the
				// cached tasks unavailable instead of presenting them as current.
				if (state.plan.parent || state.named.length) await load(job, state.plan.workspace).catch(debug);
				const planText = render(state.plan, wording, delegation);
				// A drop or rm that closed or deferred a task as wontfix before it failed says what else a close can cite.
				const option = quiet || (params.op !== "drop" && params.op !== "rm") ? "" : wontfixClosed > 0 ? WONTFIX_OPTION : wontfixDeferred > 0 ? WONTFIX_DEFERRED_OPTION : "";
				const notice = [deletionNotice(), messageOf(err), option].filter(Boolean).join("\n\n");
				return { ...withNotice(notice, planText), failed: err instanceof ClosePending ? "pending" : "error", ...(outageOf(err) ? { outage: true as const } : {}) };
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

	async function execute(params: any, ctx: HostContext, within: Job, quiet = false) {
		if (!(TODO_OPS as readonly string[]).includes(params.op)) {
			const text = `todo needs op: one of ${TODO_OPS.join(", ")}.`;
			return { content: [{ type: "text" as const, text }], details: { op: String(params.op), kata: { notice: text } }, isError: true as const };
		}
		const shape = schemaProblem(params, TODO_SCHEMA);
		if (shape) {
			const text = `${shape} Nothing changed; send it as the tool schema describes.`;
			return { content: [{ type: "text" as const, text }], details: { op: params.op as string, kata: { notice: text } }, isError: true as const };
		}
		const { text, notice, failed, outage } = await todoCall(params, ctx, within, { quiet });
		return {
			content: [{ type: "text" as const, text }],
			// `outage`: the failure is Kata being out of reach, not a refusal.
			details: failed === "identity" ? { op: params.op as string, kata: { notice } } : outage ? { op: params.op as string, kata: { ...details(params.op, notice).kata, outage: true as const } } : details(params.op, notice),
			...(failed && failed !== "pending" ? { isError: true as const } : {}),
		};
	}

	// ------------------------------------------------------ omp's native todo list

	const nativeItems = (phases: NativePhase[]): NativeItem[] => phases.flatMap(p => p.tasks.map(t => ({ phase: p.name || "Tasks", content: t.content, status: t.status })));
	// Content → status of a list: the first copy of a text wins, as in omp's findTaskByContent and diffNativeList; blank contents are skipped.
	const statusMap = (items: NativeItem[]) => {
		const map = new Map<string, NativeStatus>();
		for (const item of items) if (item.content.trim() && !map.has(item.content)) map.set(item.content, item.status);
		return map;
	};

	// omp's list stays the truth when Kata cannot take a change, and the next change repeats it all. An outage is shown once, until a pass has none. A refused
	// parent setup, init or parent mark is tried again on the next change; a refused step of a task is sent to Kata again only when that task changes in the
	// list, and a refused removal never is, as the item has left the list. Each distinct refusal (message, kind and task) is shown once, until a pass has no
	// failure at all; a step refused with a message the setup already showed is not shown again, and one notice names every task refused with the same message.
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
		if (!all.length) { state.notices.clear(); return; }
		const wasDown = state.notices.has(OUTAGE) || state.notices.has(LANDED_OUTAGE);
		const plainDown = all.find(f => f.outage), landedDown = all.find(downAfterLanded);
		if (!plainDown) state.notices.delete(OUTAGE);
		if (!landedDown) state.notices.delete(LANDED_OUTAGE);
		const down = [plainDown, landedDown].find(f => f && outageOf(f.error));
		if (down) wentDown(down.error);
		// A pass that meets an outage already shown keeps it shown, whichever kind showed it.
		if (wasDown) { if (plainDown) state.notices.add(OUTAGE); if (landedDown) state.notices.add(LANDED_OUTAGE); }
		for (const f of all) {
			if (!f.status && !f.landed) continue;
			const outage = downAfterLanded(f);
			const key = outage ? LANDED_OUTAGE : landedKey(f);
			if (outage ? wasDown : state.notices.has(key)) continue;
			state.notices.add(key);
			debug(f.error);
			const retry = f.again ? "the next change tries again" : "nothing tries again";
			uiOf(ctx)?.notify?.(f.status
				? `Kata did not write the ticket's todo.status (${messageOf(f.error)}). The status was not written, and ${f.again ? `the next change tries again` : `nothing tries again`}.`
				: f.landed === "start"
					? `Kata added "${f.task!.content}" but did not start it (${messageOf(f.error)}). The item is added, and ${retry}.`
					: `Kata did not add the ${NEEDS_REVIEW} label to "${f.task!.content}" (${messageOf(f.error)}). The flag comment is on the task, and ${retry}.`, "warning");
		}
		const failures = all.filter(f => !f.status && !f.landed);
		const groups = new Map<string, MirrorFailure[]>();
		for (const f of failures) {
			if (f.outage ? wasDown : state.notices.has(shownKey(f)) || (f.task !== undefined && state.notices.has(setupKey(messageOf(f.error))))) continue;
			const group = f.outage ? OUTAGE : JSON.stringify([messageOf(f.error), kindOf(f)]);
			groups.set(group, [...(groups.get(group) ?? []), f]);
		}
		for (const [group, members] of groups) {
			const { error, removed } = members[0], message = messageOf(error);
			debug(error);
			if (group === OUTAGE) {
				state.notices.add(OUTAGE);
				uiOf(ctx)?.notify?.(`Kata did not take the latest change to the todo list (${message}). The change stays in ${listName}; the next change tries again.`, "warning");
				continue;
			}
			for (const f of members) state.notices.add(shownKey(f));
			const tasks = [...new Map(members.flatMap(f => f.task ? [[f.task.content, f.task] as const] : [])).values()];
			const names = tasks.map(t => `"${t.content}"`).join(", "), many = tasks.length > 1;
			const closes = tasks.map(t => `\`${wontfixCommand(String(t.ref))}\``).join(", ");
			const stays = !tasks.length
				? `The change stays in ${listName}; the next change tries again.`
				: removed === "ticket"
					? `${names} ${many ? "are ticket items" : "is a ticket item"}. Kata refused part of removing ${many ? "them" : "it"} from the plan; ${many ? "the tickets stay" : "the ticket stays"} open and ${many ? "need" : "needs"} no close, and if ${many ? "one was" : "it was"} in progress or blocked, Kata may still show it so.`
					: removed
						? `${names} ${many ? "stay" : "stays"} open in Kata; close ${many ? "them" : "it"} there with ${closes}.`
						: `${names} ${many ? "stay" : "stays"} in ${listName}. ${many ? "Each is" : "It is"} sent to Kata again only when ${many ? "it" : "that task"} changes in the list.`;
			uiOf(ctx)?.notify?.(`Kata refused the latest change to the todo list (${message}). ${stays}`, "warning");
		}
	}

	// A failed write of a ticket's `todo.status` that nothing sends again.
	const statusFailure = (error: unknown): MirrorFailure => ({ error, outage: false, status: true });

	// A step's change landed in Kata and only a later write of the same step failed (`status`: the ticket's todo.status; `start`: starting an item just
	// added; `label`: the review label after the flag comment): the warning names that write, not the whole change. An outage is retried by the next mirror.
	class AfterLanded extends Error {
		constructor(readonly step: "status" | "start" | "label", cause: unknown) { super(messageOf(cause), { cause }); }
	}
	const afterLanded = (step: "status" | "start" | "label") => (error: unknown): never => { throw new AfterLanded(step, error); };

	function failureOf(error: unknown, task?: MirrorFailure["task"], removed?: MirrorFailure["removed"]): MirrorFailure {
		if (error instanceof AfterLanded) {
			const again = outageOf(error) || state.plan.local;
			return { error: error.cause, outage: false, task, removed, ...error.step === "status" ? { status: true as const } : { landed: error.step }, ...(again ? { again: true as const } : {}) };
		}
		return outageOf(error) || state.plan.local ? { error, outage: true } : { error, outage: false, task, removed };
	}

	type Reviewed = { ref: string; review?: boolean };
	// The review label and the task's `review` flag, together. Taking the label off first checks the issue is still ours, at `revision` when given.
	async function markReview(job: Job, task: Reviewed, on: boolean, cwd: string, revision?: number): Promise<void> {
		if (!on) await owned(job, task.ref, cwd, { mayClaim: "check", allowClosed: true, revision });
		await kata.run(job, reviewLabelArgs(task.ref, on), cwd);
		task.review = on;
	}

	// A task omp's list marks completed while Kata still has it open: the agent skipped the close. A plan task stays open and is labeled
	// the review label, with one comment saying why. A ticket item is done in the plan and comments on its ticket, which stays open; the
	// ticket's last open item also marks the ticket's own `todo.status` completed (see `doneTicket`).
	// The comment's key makes it once-only; the label or mark comes after it, so a retry never marks without the comment.
	async function flagForReview(job: Job, task: Reviewed, key: string, body: string, cwd: string, mirrored = false): Promise<void> {
		await kata.run(job, ["comment", task.ref, "--idempotency-key", key, "--body", body], cwd);
		const labelled = markReview(job, task, true, cwd);
		await (mirrored ? labelled.catch(afterLanded("label")) : labelled);
	}

	// A plan task marked completed while its issue names an open PR (`work.pr_url`): its work is done here and waits on the merge. The issue stays open
	// with `todo.status=completed` and attention asking for the merge; the close, with the merged PR as evidence, stays the agent's. The comment's key makes it once-only.
	async function parkOnPr(job: Job, task: Task, cwd: string): Promise<void> {
		let decision = await owned(kata.fresh(job), task.ref, cwd, { mayClaim: "check", revision: task.revision });
		// The comment's key holds the PR: a task parked again on another PR gets its own comment, and the same PR after a restart none.
		await kata.run(job, ["comment", task.ref, "--idempotency-key", `${namespace}-native-parked:${digest(task.ref, task.prUrl!)}`, "--body", `Todo item done: "${task.content}"\nMarked completed in ${listName}: its work is done here and waits on ${task.prUrl}. The issue stays open; close it with the merged PR as evidence once the PR is merged.`], cwd);
		try {
			decision = await work(job, task.ref, META.attention, "needs-human", cwd, decision);
			decision = await work(job, task.ref, META.attentionMsg, `Waiting on merge of ${task.prUrl}`, cwd, decision);
			await work(job, task.ref, META.status, "completed", cwd, decision);
			if (task.review) await markReview(job, task, false, cwd);
			task.waiting = true;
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
			ticketClosed.set(ticket, shown.status !== "open");
			if (shown.status === "open") decision = await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET });
		}
		await note(job, task, "native-done", `Todo item done: "${task.content}"\nMarked completed in ${listName}: its work is done here. The ticket stays open${delegated ? "." : `; close it ${RULES.ticketClose}.`}`, cwd);
		if (!decision) return;
		// A delegate's done on a ticket it was not assigned leaves that ticket for the lead to close: the record carries it to both todo results.
		const own = isLeadCall(job) ? undefined : host.delegateStore.of(job.ctx ?? currentCtx);
		if (own && !(own.ref && sameRef(own.ref, ticket)) && !own.doneTickets?.some(d => sameRef(d.ref, ticket))) {
			own.doneTickets = [...(own.doneTickets ?? []), { ref: ticket, content: task.content }];
			host.delegateStore.put(own);
		}
		await writeTicketStatus(job, ticket, cwd, "completed", decision).catch(afterLanded("status"));
	}

	// `superseded`: a later item of the same ticket completes in the same pass and writes the ticket's status, so this one writes none.
	async function flagCompleted(job: Job, task: Task, lastOfTicket: boolean, cwd: string, superseded = false): Promise<void> {
		const key = task.ticket ? flagKey(task) : `${namespace}-native-done:${digest(task.ref)}`;
		const flag = `${key}:${lastOfTicket}`;
		// A plain task that names a PR and is not yet parked on it is done afresh whatever an earlier flag said.
		if ((flagged.has(flag) && !(!task.ticket && task.prUrl && !task.waiting)) || (!task.ticket && task.review && !task.prUrl)) return;
		if (!task.ticket) {
			if (task.prUrl) await parkOnPr(job, task, cwd);
			else await flagForReview(job, task, key, `"${task.content}" was marked completed in ${listName} without a Kata close, so it stays open. Close it with its evidence, or set it back to pending in ${listName}.`, cwd, true);
		} else {
			if (lastOfTicket) await doneTicket(job, task, cwd);
			else {
				// An earlier item of a ticket that still has open items: a plain done comment, and the plan has it done, so the last one is seen as last.
				await note(job, task, "native-done", `Todo item done: "${task.content}"\nMarked completed in ${listName}; the ticket stays open while other items of it are open.`, cwd);
				if (WORKING.has(task.status) && !superseded) await settleTicket(job, task, cwd, true);
			}
			task.status = "completed";
			task.blocker = undefined;
		}
		flagged.add(flag);
	}

	// An item that starts or pauses again is done afresh the next time: its done and notice keys are cleared, so the second done takes the whole path
	// (its comment keeps its key: the same item's second done comment would repeat the first).
	function unflag(task: Task): void {
		const flag = flagKey(task);
		flagged.delete(`${flag}:true`); flagged.delete(`${flag}:false`);
		toldDone.delete(noteKey(task, "native-done"));
	}

	// Writes a ticket's `todo.status` under the revision `decision` was read at. A write that conflicts with another change (Kata's revision_conflict)
	// reads the ticket once more and tries again, unless it was closed meanwhile or its status is no longer the one read; any other failure throws.
	async function writeTicketStatus(job: Job, ticket: string, cwd: string, value: "completed" | "pending" | "in_progress", decision: KataIssue): Promise<void> {
		try { await work(job, ticket, META.status, value, cwd, decision); }
		catch (error) {
			if (!isKataCode(error, "revision_conflict")) throw error;
			debug(error);
			const again: KataIssue = (await kata.show(kata.fresh(job), ticket, cwd)).issue;
			ticketClosed.set(ticket, again.status !== "open");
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
		ticketClosed.set(ticket, shown.status !== "open");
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
			if (!task.ticket || !OPEN.has(task.status) || (!flagged.has(`${flagKey(task)}:true`) && !flagged.has(`${flagKey(task)}:false`))) continue;
			unflag(task);
			await setTicketStatus(job, task.ticket, state.plan.workspace, task.status === "in_progress" ? "in_progress" : "pending").catch(error => { debug(error); failures.push(statusFailure(error)); });
		}
	}

	const inPlan = (ref: string) => state.plan.tasks.some(t => hasRef(t.ref, ref) || (t.ticket !== undefined && hasRef(t.ticket, ref)));

	// The Kata lines of a todo result (see TodoNotice): what a mirror pass did for a dropped or removed task, kept until a result takes them.
	// A ticket item is only commented on; a plan task's issue is closed as wontfix. A local plan has no issue to close, so it says nothing.
	// A pass for a session the core has left behind tells nothing: its lines would reach another session's result.
	function pushNotice(ctx: HostContext, notice: TodoNotice): void {
		if (sid(ctx) === currentId && !state.plan.local) state.todoNotices.push(notice);
	}
	// Each ticket item the mirror left out is told once: a list the mirror refuses is tried again at the next change, and would tell it again.
	function tellUnresolved(ctx: HostContext, error: UnresolvedItem): void {
		for (const item of error.items) {
			const key = `${item.ref}\0${item.content}`;
			if (state.toldUnresolved.has(key)) continue;
			state.toldUnresolved.add(key);
			pushNotice(ctx, { kind: "unresolved", ...item });
		}
	}
	function noteDropped(ctx: HostContext, task: Task, wasOpen: boolean): void {
		if (sid(ctx) === currentId) state.toldWaiting.delete(task.ticket ?? task.ref);
		if (wasOpen) pushNotice(ctx, task.ticket ? { kind: "ticket-open", ref: task.ticket, content: task.content } : { kind: "closed", ref: task.ref, content: task.content });
	}
	async function noteDropFailure(job: Job, ctx: HostContext, task: Task, error: unknown, outage: boolean): Promise<void> {
		const ref = task.ticket ?? task.ref, base = { ref, content: task.content };
		if (error instanceof ClosePending) return pushNotice(ctx, { kind: "delayed", ...base });
		// An outage is retried by the next mirror: told once, not on every later call.
		if (outage) {
			if (sid(ctx) !== currentId || state.toldWaiting.has(ref)) return;
			state.toldWaiting.add(ref);
			return pushNotice(ctx, { kind: "waiting", ...base, ticket: !!task.ticket });
		}
		// The close may have landed before a later write of the step failed: the issue is closed then.
		const landed = !task.ticket && await kata.show(kata.fresh(job), ref, state.plan.workspace).then(shown => shown.issue.status === "closed", () => false);
		pushNotice(ctx, landed ? { kind: "closed", ...base } : { kind: "failed", ...base, ticket: !!task.ticket, reason: messageOf(error).replace(/\s+/g, " ").trim().slice(0, 200) });
	}

	// The tasks the plan has open that a list leaves dropped or removed, which the last mirrored list had open and whose unfinished close was not told yet.
	function droppedBy(phases: NativePhase[]) {
		const now = statusMap(nativeItems(phases));
		return state.plan.tasks.filter(t => OPEN.has(t.status) && !state.toldWaiting.has(t.ticket ?? t.ref) && nativeOpen(state.native.prev.get(t.content)) && !nativeOpen(now.get(t.content)) && now.get(t.content) !== "completed" && leads(t));
	}

	// The ticket items this model call's `todo done` completes (`callDone`, set by `applyRefusal` before the call commits) that are the last open item of an
	// open ticket, from the call's list and the plan as last read. `open`: the mirror has not marked them yet. A ticket the plugin read as closed, and an item whose
	// plan status is completed without a done of ours (the ticket was closed outside the mirror), give none. A /todo completion is never in `callDone`.
	function doneTicketItems(ctx: HostContext, phases: NativePhase[], open: boolean): Task[] {
		if (!main(ctx) || sid(ctx) !== currentId || state.plan.local || !callDone.size) return [];
		const listed = statusMap(nativeItems(phases));
		const parent = state.plan.parent, isParent = (ticket: string) => parent !== undefined && sameRef(ticket, parent);
		return state.plan.tasks.filter(t => {
			if (!t.ticket || !callDone.has(t.content) || listed.get(t.content) !== "completed" || ticketClosed.get(t.ticket) === true || !leads(t)) return false;
			const key = noteKey(t, "native-done");
			if (open ? !OPEN.has(t.status) : toldDone.has(key) || !(OPEN.has(t.status) || flagged.has(`${flagKey(t)}:true`))) return false;
			return lastOfTicket(state.plan.tasks, state.native.prev, listed, leads, t, isParent);
		});
	}

	// The `ticket-done` lines of a todo result, one per ticket, built from the list and what the plugin last read, so a result never waits on Kata for them:
	// when Kata is too slow for the call's own read, the line is told from that (a ticket the plugin has not seen closed is told as open), and the mirror's own
	// ownership check then runs when it catches up. The lead's result only: a delegate closes its ticket before its last item is done.
	function ticketDoneNotices(ctx: HostContext, phases: NativePhase[]): TodoNotice[] {
		const told = new Map<string, TodoNotice>();
		for (const task of doneTicketItems(ctx, phases, false)) {
			toldDone.add(noteKey(task, "native-done"));
			told.set(task.ticket!, { kind: "ticket-done", ref: task.ticket!, content: task.content });
		}
		if (main(ctx) && sid(ctx) === currentId) callDone = new Set();
		return [...told.values()];
	}

	// The `ticket-leave` line of a delegate's todo result and the `ticket-done` lines of its lead's, one per ticket a delegate marked done without being assigned
	// it (see `doneTicket`), each told once. The lead's line does not wait for the delegate's: a delegate may never make another todo call. A ticket the lead's
	// read finds closed is not told. A line the lead's closed-ticket read has no time left for (or that did not finish in time) is held for its next todo result,
	// with no read queued; the third result sends it unchecked, with no read, so it may name a ticket closed moments earlier. The tries are counted in memory only.
	// `leadTold` goes into the lead's snapshot, so a resumed lead does not tell it again.
	const heldTries = new WeakMap<object, number>();
	async function handoffNotices(ctx: HostContext, left: () => number): Promise<TodoNotice[]> {
		if (!main(ctx)) {
			const own = host.delegateStore.of(ctx), out: TodoNotice[] = [];
			for (const d of own?.doneTickets ?? []) if (!d.delegateTold) { d.delegateTold = true; out.push({ kind: "ticket-leave", ref: d.ref, content: d.content }); }
			if (own && out.length) host.delegateStore.put(own);
			return out;
		}
		if (sid(ctx) !== currentId || state.plan.local) return [];
		const out: TodoNotice[] = [];
		for (const r of host.delegateStore.records().filter(r => r.leadSessionId === currentId)) {
			for (const d of r.doneTickets ?? []) {
				if (d.leadTold) continue;
				const held = heldTries.get(d) ?? 0, unchecked = held >= 2;
				if (!unchecked && left() <= 0) { heldTries.set(d, held + 1); continue; }
				d.leadTold = true;
				const closed = unchecked ? false : await bounded(serial(async job => (await kata.show(kata.fresh(job), d.ref, state.plan.workspace)).issue.status !== "open"), left()).catch(() => false);
				if (closed === undefined) { d.leadTold = false; heldTries.set(d, held + 1); continue; }
				if (closed !== true) out.push({ kind: "ticket-done", ref: d.ref, content: d.content, by: nameOf(r) });
				void serial(async job => { persist(job); }).catch(debug);
			}
		}
		return out;
	}

	// One line per delegate of this lead whose finding (the comment that holds its report) was not told yet, in record order; `finding.told` goes into the
	// lead's snapshot, so a resumed lead does not tell it again. A later report replaces the finding, which is then told again.
	function findingNotices(ctx: HostContext): TodoNotice[] {
		return tellOnce(ctx, r => r.finding, (r, f) => ({ kind: "finding", name: nameOf(r), ref: f.ref, handle: f.handle, outcome: f.outcome }));
	}

	// One line per delegate of this lead that failed before it ran a tool or answered (so it left no comment and has no finding), told once; `failure.told` goes into the lead's snapshot.
	function failureNotices(ctx: HostContext): TodoNotice[] {
		return tellOnce(ctx, r => r.exited === "failed" && !r.ranTool ? r.failure : undefined, (r, f) => ({ kind: "delegate-failed", name: nameOf(r), reason: f.reason }));
	}

	// One line per delegate of this lead that ran untracked (its text named no plan item or ticket) and exited, told once; `unnamed.told` goes into the lead's snapshot.
	// The item it resembles is named only while it is still open; otherwise the line is the generic one.
	function untrackedNotices(ctx: HostContext): TodoNotice[] {
		// A mark of the plan parent that the plan has since moved off is no news (and is told, so it is not read again); a run is told once, whichever of its agents exits first.
		const stale = (r: DelegateRecord) => {
			if (!r.unnamed || r.unnamed.told || !r.unnamed.parent || delegates.namedParent(r)) return false;
			r.unnamed.told = true;
			host.delegateStore.put(r);
			return true;
		};
		return tellOnce(ctx, r => r.exited && isUntracked(r) && (!r.run || r.unnamed?.parent) ? (stale(r) ? undefined : r.unnamed) : undefined, (r, u) => {
			const parent = u.parent ? delegates.namedParent(r) : undefined;
			if (parent) return { kind: "untracked", name: nameOf(r), parent, ...(r.run ? { run: r.run } : {}) };
			const match = u.match && resemblanceOpen(state.plan.tasks, u.match) ? u.match : undefined;
			return { kind: "untracked", name: nameOf(r), ...(match ? { title: match.title, ...(match.ref ? { ref: match.ref } : {}) } : {}) };
		}).filter(n => {
			if (n.kind !== "untracked" || !n.run || !n.parent) return true;
			const key = `parent-named:${n.run}`;
			if (state.lead.has(key) || state.lead.queued(key)) return false;
			state.lead.told(key);
			return true;
		});
	}
	// The agents of one Workflow run that ran untracked and exited, told once as one line per run (a script's agents otherwise tell one line each).
	function untrackedRunNotices(ctx: HostContext): TodoNotice[] {
		const runs = new Map<string, string[]>();
		for (const n of tellOnce(ctx, r => r.exited && isUntracked(r) && r.run && !r.unnamed?.parent ? r.unnamed : undefined, (r): TodoNotice => ({ kind: "untracked-run", run: r.run!, names: [nameOf(r)] }))) {
			if (n.kind === "untracked-run") runs.set(n.run, [...runs.get(n.run) ?? [], ...n.names]);
		}
		return [...runs].map(([run, names]): TodoNotice => ({ kind: "untracked-run", run, names }));
	}

	// The Workflow agents Kata refused since the last result, one line per run and reason.
	function refusedNotices(ctx: HostContext): TodoNotice[] {
		if (!main(ctx) || sid(ctx) !== currentId || !state.refusedSpawns.length) return [];
		const groups = new Map<string, { run: string; reason: string; names: string[] }>();
		for (const s of state.refusedSpawns.splice(0)) {
			const key = `${s.run}\0${s.reason}`;
			const group = groups.get(key) ?? { run: s.run, reason: s.reason, names: [] };
			group.names.push(s.name);
			groups.set(key, group);
		}
		return [...groups.values()].map((g): TodoNotice => ({ kind: "workflow-refused", ...g }));
	}
	// The plan items the `Kata task:` lines of delegates made, told once: a Workflow run's together, a lone agent's one by one.
	function madeNotices(ctx: HostContext): TodoNotice[] {
		const each = tellOnce(ctx, r => r.madeItem, (r, m): TodoNotice => r.run
			? { kind: "items-made", run: r.run, count: 1, phase: state.plan.tasks.find(t => t.ref === (r.ref ?? r.planRef))?.phase || m.phase }
			: { kind: "item-made", name: nameOf(r), title: m.title, ref: r.ref ?? r.planRef ?? "" });
		const runs = new Map<string, Extract<TodoNotice, { kind: "items-made" }>>();
		const out: TodoNotice[] = [];
		for (const n of each) {
			if (n.kind !== "items-made") { out.push(n); continue; }
			const seen = runs.get(n.run);
			if (seen) seen.count += n.count; else { runs.set(n.run, n); out.push(n); }
		}
		return out;
	}
	// The agents of one Workflow run that work a child issue of an item they share, told once as one line per run and item.
	function childNotices(ctx: HostContext): TodoNotice[] {
		const groups = new Map<string, Extract<TodoNotice, { kind: "run-children" }>>();
		for (const n of tellOnce(ctx, r => r.run && r.childOf?.ref ? r.childOf : undefined, (r, c): TodoNotice => ({ kind: "run-children", run: r.run!, item: c.item, count: 1 }))) {
			if (n.kind !== "run-children") continue;
			const key = `${n.run}\0${n.item}`, seen = groups.get(key);
			if (seen) seen.count += n.count; else groups.set(key, n);
		}
		return [...groups.values()];
	}
	const runNotices = (ctx: HostContext): TodoNotice[] => [...madeNotices(ctx), ...childNotices(ctx), ...untrackedRunNotices(ctx), ...refusedNotices(ctx)];

	// The notices of the lead's delegate records whose `slot` (the part of the record that tells, if any) is not told yet: each is marked told, saved with the lead's snapshot, and `notice` makes its line.
	function tellOnce<S extends { told?: boolean }>(ctx: HostContext, slot: (record: DelegateRecord) => S | undefined, notice: (record: DelegateRecord, slot: S) => TodoNotice): TodoNotice[] {
		if (!main(ctx) || sid(ctx) !== currentId) return [];
		const out: TodoNotice[] = [];
		for (const r of host.delegateStore.records().filter(r => r.leadSessionId === currentId)) {
			const s = slot(r);
			if (!s || s.told) continue;
			s.told = true;
			host.delegateStore.put(r);
			out.push(notice(r, s));
		}
		if (out.length) void serial(async job => { persist(job); }).catch(debug);
		return out;
	}

	// Why a proven or unproven claim did not become the plan parent.
	function claimWhy(note: ClaimNote): ClaimWhy {
		if (configuredRef()) return "fixed";
		if (note.hadPlan || note.outcome === "kept") return "kept";
		if (!note.proven) return "unread";
		if (!note.workspace) return "folder";
		return note.outcome ?? "pending";
	}

	// When `applyRefusal` last gave up waiting on Kata: the result that follows has used omp's time, so its notice does not wait again.
	let applyStalledAt = -Infinity;
	// The Kata lines for the result of a todo call whose list is `phases`, or undefined when Kata did nothing worth telling. A call that drops
	// or removes tasks waits (at most `LIMITS.todoApplyMs` in all) for the mirror to apply it, since omp's own mirror does not hold the result; a task
	// whose Kata step has not finished by then is reported as still running. So does a call while a claim waits to be told and the plan has no
	// parent yet (the mirror makes it), and one for a list nothing else mirrors (`applies`: a delegate's). Anything else the mirror recorded since the last result is told too.
	// A call that completes the last open item of an open ticket waits the same way, so that the agent's next read of the ticket shows `todo.status` completed; its
	// `ticket-done` line comes from the list and the plan as last read (see `ticketDoneNotices`), so it is told whether or not the wait ran out. Other ticket-item dones do not wait.
	// Whether a claim line may still depend on the mirror, while the plan has no parent: a note whose adoption is not settled, or a call that holds an open
	// item the mirror turns into what the line needs (a plain item makes the parent; while the plan has no tasks, a ticket item makes the first one).
	function claimWait(phases: NativePhase[]): boolean {
		if (state.plan.parent || state.plan.local || !state.claimNotes.size) return false;
		return [...state.claimNotes.values()].some(n => !n.hadPlan && !n.outcome && n.proven && n.workspace) || nativeItems(phases).some(item => nativeOpen(item.status) && (!state.plan.tasks.length || !itemTicket(item.content)));
	}
	// `plan` (a lead's omp list, whose own mirror omp queues without holding the result) also asks for the plan section: it is `plan` of the answer
	// when a mirror pass covering this list (the same list, or a newer one) took the whole of it, so a host that records it as sent need not send it again.
	// The result waits for that pass in the same wait and never starts one: it returns at once when a pass has covered the list already (omp sends no
	// replace for an unchanged list). `read` is the plan the model last read, from a result or a prompt: the section is left out when it is the same text.
	// A wait that ran out leaves the plan out, and the stall rule above applies to the results that follow; a result that did not wait never sets it.
	async function todoResult(ctx: HostContext, phases: NativePhase[], { applies = false, plan: wantsPlan = false, read }: { applies?: boolean; plan?: boolean; read?: string } = {}): Promise<{ notice?: string; plan?: string }> {
		const deadline = now() - applyStalledAt < LIMITS.todoApplyMs ? 0 : now() + LIMITS.todoApplyMs, left = () => Math.max(0, deadline - now());
		const session = sid(ctx) ?? "", listKey = listDigest(phases), since = lists.mark();
		// A Kata known to be down answers no plan: the result does not wait for it.
		let arrived = wantsPlan && state.scope !== "down" ? lists.wait(session, listKey, since, left()) : undefined;
		const open = nativeItems(phases).some(item => nativeOpen(item.status));
		if (open) state.autoParentTold = false;
		const dropped = droppedBy(phases).map(t => ({ ref: t.ticket ?? t.ref, content: t.content, ticket: !!t.ticket }));
		let applied = true;
		// The pass for `phases` ran, or a newer list's, and every job queued before it is done.
		if ((applies || dropped.length || doneTicketItems(ctx, phases, true).length || claimWait(phases)) && !(wantsPlan && lists.outcome(session, listKey, since))) {
			// The wait above may have resolved from an earlier pass that failed: only this retry's pass, or a later one, answers for the result.
			const stale = arrived && !arrived.ran, retried = lists.mark();
			if (stale) lists.take(session, listKey);
			applied = await bounded(mirror(ctx, phases).then(() => serial(async () => true)), left()) === true;
			if (stale) arrived = lists.wait(session, listKey, retried, left(), true);
		}
		const notices = state.todoNotices.splice(0);
		if ((state.plan.parent || state.plan.tasks.length) && !state.plan.local) for (const [key, note] of state.claimNotes) {
			state.claimNotes.delete(key);
			if (note.failed) continue;
			// An item this call's list names is the claim worked as an item: nothing to advise, even before the mirror has appended it.
			const listed = nativeItems(phases).some(item => { const ticket = itemTicket(item.content); return ticket !== undefined && hasRef(ticket.ref, note.ref); });
			if (namesPlanParent(state.plan.parent, state.aliases, note.ref) || inPlan(note.ref) || listed || state.toldClaims.has(note.ref)) continue;
			state.toldClaims.add(note.ref);
			// A bare id names a ticket only with the project of the folder it ran in: the plan's, when that folder is the plan's.
			const itemRef = QUALIFIED_REF_ONLY.test(note.ref) ? note.ref : note.workspace && note.workspace === state.plan.workspace && state.plan.parent ? qualify(note.ref, projectOf(state.plan.parent)) : undefined;
			notices.push({ kind: "claim", ref: itemRef ?? note.ref, itemRef, parent: state.plan.parent, why: claimWhy(note), reason: note.reason });
		}
		for (const d of dropped) {
			if (notices.some(n => "ref" in n && n.ref === d.ref)) continue;
			if (!applied) notices.push({ kind: "closing", ...d });
			// A pass that failed before any step ran left the task unmirrored, with nothing said.
			else if (!state.plan.local && nativeOpen(state.native.prev.get(d.content))) { state.toldWaiting.add(d.ref); notices.push({ kind: "waiting", ...d }); }
		}
		// Only when the settlement audit will close the parent: one whose children are all wontfix is left open for review.
		if (!open && !state.autoParentTold && state.plan.auto && state.plan.parent && !state.plan.local) {
			const parent = state.plan.parent, binding = { sessionId: state.plan.sessionId, auto: state.plan.auto };
			const closes = await bounded(serial(async job => autoParentCloses(namespace, await kata.show(kata.fresh(job), parent, state.plan.workspace), binding)), left());
			if (closes) { state.autoParentTold = true; notices.push({ kind: "auto-parent", ref: parent, closed: closes === "closed" }); }
		}
		// Only a result that owes a line waits for the read; one that outlasts the wait leaves its lines owed to the next result.
		if (namedParentDue(ctx, open)) {
			const session = state;
			await bounded(serial(async job => { session.todoNotices.push(...await namedParentNotices(job, ctx, session)); }), left());
			notices.push(...session.todoNotices.splice(0));
		}
		// Last, so that it ends the result.
		if (main(ctx)) await bounded(verdicts.poll(), left());
		notices.push(...leadLines(ctx).map((line): TodoNotice => ({ kind: "lead", line })), ...ticketDoneNotices(ctx, phases), ...await handoffNotices(ctx, left));
		// A delegate's finding and untracked line lead the result, as in the todo call.
		notices.unshift(...findingNotices(ctx), ...failureNotices(ctx), ...untrackedNotices(ctx), ...runNotices(ctx));
		// What the call's own drop or removal did comes before every other line.
		notices.sort((a, b) => +!OWN_LINES.has(a.kind) - +!OWN_LINES.has(b.kind));
		const lines = [...new Set(notices.map(noticeLine))];
		const joined = (all: string[]) => all.length ? all.join("\n") : undefined;
		if (!arrived) return { notice: joined(lines) };
		const took = await arrived.done;
		lists.take(session, listKey);
		if (took === undefined && arrived.ran) applyStalledAt = now();
		// A list that adds a plain task the plan does not hold yet, answered by no pass in time, leaves its ref for the next prompt: said, so the model does not go looking.
		const unassigned = took === undefined && nativeItems(phases).some(item => nativeOpen(item.status) && !itemTicket(item.content) && !state.native.prev.has(item.content) && !state.plan.tasks.some(t => t.content === item.content));
		// The pass that answered the wait may have left lines of its own (a ticket item it could not track).
		const late = [...new Set(state.todoNotices.splice(0).map(noticeLine))].filter(line => !lines.includes(line));
		const notice = joined(unassigned ? [...lines, ...late, REFS_PENDING] : [...lines, ...late]);
		const section = took ? nativePlanSection(ctx) || undefined : undefined;
		return { notice, ...section !== undefined && section !== read && { plan: section } };
	}
	// The owed one-time lines a main session's `view` of its plan carries (omp's native `todo` view): the finding, untracked and queued lead lines, with no mirror pass or plan wait.
	// Taken like any result's, so they are told once; "" when none is owed or the session is a delegate's.
	const viewNotice = async (ctx: HostContext): Promise<string> => {
		if (!main(ctx)) return "";
		await bounded(verdicts.poll());
		const lines = [...findingNotices(ctx), ...failureNotices(ctx), ...untrackedNotices(ctx), ...runNotices(ctx)].map(noticeLine).concat(leadLines(ctx));
		return lines.join("\n");
	};
	const todoNotice = async (ctx: HostContext, phases: NativePhase[], options: { applies?: boolean } = {}) => (await todoResult(ctx, phases, options)).notice;

	// One mirror pass: starts the plan from omp's list when there is none, then brings each plan task in line with it (see diffNativeList). One
	// task's failure does not stop the others; each distinct failure is returned.
	// `renames`: each one this pass settles (renamed, or skipped for good) leaves the array; what is left when the pass ends waits for the next.
	async function mirrorList(job: Job, ctx: HostContext, phases: NativePhase[], renames: NativeRename[] = []): Promise<MirrorFailure[]> {
		const plainOpenRefs = () => new Set(state.plan.tasks.filter(t => !t.ticket && OPEN.has(t.status)).map(t => t.ref));
		// The list just mirrored becomes `prev`, with each task's phase; a task whose step failed keeps its old entries, so the next mirror sees the change again.
		const remember = (items: NativeItem[], failed: ReadonlySet<string> = new Set()) => {
			const next = new Map<string, NativeStatus>(), phaseOf = new Map<string, string>();
			for (const item of items) if (!next.has(item.content)) { next.set(item.content, item.status); phaseOf.set(item.content, item.phase); }
			for (const content of failed) {
				const old = state.native.prev.get(content), oldPhase = state.native.phase.get(content);
				if (old === undefined) next.delete(content); else next.set(content, old);
				if (oldPhase === undefined) phaseOf.delete(content); else phaseOf.set(content, oldPhase);
			}
			const own: readonly any[] = main(ctx) ? ctx.sessionManager?.getBranch?.() ?? [] : [];
			state.native = { prev: next, phase: phaseOf, listed: phases.length > 0, leaf: tipOf(own) };
			markSeen(own);
		};
		if (entryRefusal(ctx)) return [];
		await enterPlan(job, ctx, { replay: false });
		if (state.plan.local) await replayLocal(job, ctx).catch(debug);
		const items = nativeItems(phases).filter(item => item.content.trim());
		// An item that left the list is forgotten, so adding it again is told again.
		for (const key of state.toldUnresolved) if (!items.some(item => item.content === key.split("\0")[1])) state.toldUnresolved.delete(key);
		await load(job, state.plan.workspace);
		// A local plan with no task yet (Kata was down when the session bound) starts from omp's list the same way: init builds it locally.
		if (!state.plan.parent && !state.named.length && (!state.plan.local || !state.plan.tasks.length)) {
			const open = items.filter(item => nativeOpen(item.status));
			// A session that started on a closed automatic parent makes the new one only for what the list adds: an item omp kept from before
			// stays with the old parent until its status changes, when the diff appends it again.
			const added = state.endedParent ? new Set(diffNativeList(state.plan.tasks, state.native.prev, items, leads).flatMap(step => step.step === "append" ? [step.content] : [])) : undefined;
			let wanted = added ? open.filter(item => added.has(item.content)) : open;
			if (!wanted.length) { remember(items); return []; }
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
					const creates = needsParent(wanted.map(item => item.content));
					if (creates || (await decidePlanParent(parentSources(ctx))).parent) {
						await ensureParent(job, { list }, ctx);
						// Kata is unreachable: the plan is local, so it takes omp's open items itself, as init does, for the replay to create later. A ticket item
						// waits: Kata alone can resolve it, so the next mirror once Kata is back appends it (a plain local task would lose its ticket).
						if (state.plan.local) for (const { phase, content } of wanted) { if (!itemTicket(content) && !state.plan.tasks.some(t => itemKey(t) === itemKey({ phase, content }))) state.plan.tasks.push(localTask(phase, content)); }
						else await load(job, state.plan.workspace);
					} else await apply(job, { op: "init", list }, ctx);
					started = true;
				} catch (error) {
					// A refusal (not an outage) leaves no parent: the list is not remembered, so the next mirror after a parent exists appends every open item.
					const refused = failureOf(error);
					if (refused.outage) throw error;
					if (!(error instanceof UnresolvedItem)) return [refused];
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
				if (shown.metadata?.[keys.auto] === undefined) {
					const decision = await reopenParent(job);
					if (decision) await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision);
				}
			} catch (error) { debug(error); failures.push(failureOf(error)); }
		}
		const failed = new Set<string>();
		await reopenResumedItems(job, failures);
		// An item the host renamed under its own id renames its issue, so the diff below sees one task, not a removal and an addition.
		// Only an open plain task this session leads, to a title no task holds; a rename Kata refuses leaves the diff to drop and append.
		// Kata out of reach ends the pass before the diff: the rename and the list are tried again together.
		for (; renames.length; renames.shift()) {
			const { from, to } = renames[0];
			const task = state.plan.tasks.find(t => t.content === from && OPEN.has(t.status) && !t.ticket && leads(t));
			if (!task || state.plan.local || state.plan.tasks.some(t => t.content === to)) continue;
			try { await kata.run(job, ["edit", task.ref, "--title", to], state.plan.workspace); }
			catch (error) { if (outageOf(error)) throw error; debug(error); continue; }
			task.content = to;
			for (const memory of [state.native.prev, state.native.phase] as Map<string, unknown>[]) {
				if (!memory.has(from)) continue;
				memory.set(to, memory.get(from));
				memory.delete(from);
			}
		}
		const steps = diffNativeList(state.plan.tasks, state.native.prev, items, leads, ticket => !!state.plan.parent && sameRef(ticket, state.plan.parent));
		for (const step of steps) {
			try {
				const cwd = state.plan.workspace;
				// `apply` reloads the plan, so a step names its task by ref; the task object may be stale.
				const current = () => state.plan.tasks.find(t => "task" in step && t.ref === step.task.ref);
				const wasOpen = "task" in step && OPEN.has(step.task.status);
				switch (step.step) {
					case "rm": await apply(job, { op: "rm", task: step.task.ref, message: `removed from ${listName}` }, ctx); noteDropped(ctx, step.task, wasOpen); break;
					case "drop": await apply(job, { op: "drop", task: step.task.ref, message: `dropped in ${listName}` }, ctx); noteDropped(ctx, step.task, wasOpen); break;
					// A ticket this session's delegate closed completes its item: omp listing it in progress is no reopening to refuse.
					case "start": if (!OPEN.has(step.task.status) && step.task.ticket && delegates.tookRef(step.task.ticket)) break; await apply(job, { op: "start", task: step.task.ref }, ctx); break;
					case "append": {
						// A ticket item the plan had done and omp's list wants open again: its ticket's status, which the done marked completed, goes back with it.
						const closedItem = !step.start && state.plan.tasks.some(t => t.ticket && t.content === step.content && !OPEN.has(t.status));
						await apply(job, { op: "append", items: [step.content], phase: step.phase }, ctx);
						const added = step.start && state.plan.tasks.find(t => t.content === step.content && OPEN.has(t.status));
						if (added && added.status === "pending" && leads(added)) await apply(job, { op: "start", task: added.ref }, ctx).catch(afterLanded("start"));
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
							decision = await clearAttention(job, task.ref, cwd, decision);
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
			} catch (error) {
				debug(error);
				// A ticket item left out of Kata would look tracked: the model is told once, on the result of the call that added it.
				if (error instanceof UnresolvedItem && step.step === "append") tellUnresolved(ctx, error);
				const task = step.step === "append" ? { content: step.content } : { content: step.task.content, ref: step.task.ref };
				const next = failureOf(error, task, step.step === "rm" ? (step.task.ticket ? "ticket" : "task") : undefined);
				if ((step.step === "rm" || step.step === "drop") && OPEN.has(step.task.status)) await noteDropFailure(job, ctx, step.task, error, next.outage);
				// An outage is what the next mirror repeats, so the step stays unmirrored. A refusal fails the same way next time: it counts as applied
				// (the list is remembered with it, and the diff asks for it again only when its status changes).
				if (next.outage || next.again) failed.add(task.content);
				failures.push(next);
			}
		}
		// A pass that changed which plain tasks are open (one closed in Kata, completed, dropped, appended or set back to pending) may finish or reopen the plan parent's ticket.
		// What changed is measured against the end of this session's previous pass: other reads of the plan (a refusal check) see a close first.
		const plainNow = plainOpenRefs(), plainBefore = plainSeen && plainSeen.session === currentId ? plainSeen.refs : undefined;
		plainSeen = { session: currentId, refs: plainNow };
		if (!state.plan.local && plainBefore && (plainNow.size !== plainBefore.size || [...plainNow].some(ref => !plainBefore.has(ref)))) {
			await settleParentTicket(job, state.plan.workspace, delegates.assignment(ctx)?.ref, [...plainNow].some(ref => !plainBefore.has(ref))).catch(error => { debug(error); failures.push(statusFailure(error)); });
		}
		// A ticket item that is no longer open, that omp's list no longer holds and whose ticket was read closed has left the plan: a finished plan stops showing in later ones.
		// An item whose ticket is still open stays, so its follow-up reads (and the plan parent's settle) still see it. A failed step keeps its task, and an item a delegate holds is not the lead's to drop.
		const listed = new Set(items.map(item => item.content));
		const gone = state.named.filter(t => !OPEN.has(t.status) && !listed.has(t.content) && !failed.has(t.content) && leads(t) && ticketClosed.get(t.ticket!) === true);
		if (gone.length) {
			state.named = state.named.filter(t => !gone.includes(t));
			state.plan.tasks = state.plan.tasks.filter(t => !gone.includes(t));
		}
		remember(items, failed);
		return failures;
	}

	function markSeen(entries: readonly any[]) {
		for (const entry of entries) seenIds.add(entry?.id);
	}
	const markAllSeen = (ctx: HostContext) => { markSeen(ctx.sessionManager?.getBranch?.() ?? []); markSeen(ctx.sessionManager?.getEntries?.() ?? []); };

	function loadNative(ctx: HostContext, snapshot: Snapshot | undefined, branch: readonly any[]): NativeMemory {
		markAllSeen(ctx);
		return nativeMemory(snapshot?.native, tipOf(branch));
	}

	const onBranch = (branch: readonly any[]) => (data: Snapshot) => data.native?.leaf === undefined || branch.some(entry => entry?.id === data.native!.leaf);

	function branchSnapshot(ctx: HostContext, branch: readonly any[], id: string | undefined, accept: (data: Snapshot) => boolean = () => true): { snapshot?: Snapshot; source?: string } {
		const own = id ? savedSnapshot(branch, namespace, id, accept) : undefined;
		if (own || !id || !main(ctx)) return { snapshot: own };
		const source = forkSource(ctx);
		return { snapshot: source ? savedSnapshot(branch, namespace, source, accept) : undefined, source };
	}

	// The mirror's memory belongs to the branch whose last entry is `native.leaf`. It is kept while that entry is on the ctx's branch and none of the
	// entries after it was read before: they are new since the memory was made (messages, tool results, snapshots this core or a delegate saved), so only a
	// mirror pass, a reload or a bind moves `leaf` and `seenIds`. Otherwise the branch moved (a `/tree` to a sibling, back, forward to entries read before):
	// the memory is reloaded from the branch's latest snapshot of this session or of its direct fork source (not the source's own source) that is on the
	// branch, or starts from none.
	function nativeFromBranch(ctx: HostContext) {
		if (!options.native || !main(ctx)) return;
		const branch: readonly any[] = ctx.sessionManager?.getBranch?.() ?? [];
		const at = state.native.leaf === undefined ? -1 : branch.findIndex(entry => entry?.id === state.native.leaf);
		if (at >= 0 && !branch.slice(at + 1).some(entry => seenIds.has(entry?.id))) return;
		// Every entry of the session as it is now was read: a later `/tree` forward to one of them reloads.
		const saved = loadNative(ctx, branchSnapshot(ctx, branch, sid(ctx), onBranch(branch)).snapshot, branch);
		// The finished entries the next save compares with are this branch's.
		state.finished = finishedWritten(branch, namespace, sid(ctx));
		// The branch moved: the next snapshot is written even when it equals the last one this core wrote on the other branch.
		if (JSON.stringify(savedNative(saved)) !== JSON.stringify(savedNative(state.native))) state.lastSnapshot = undefined;
		state.native = saved;
	}

	// The snapshot a mirror pass just saved is the last entry of the branch its memory belongs to when it was appended under that branch's tip: the host's newest
	// entry is that snapshot, with the tip as its parent. One that landed under another branch's tip (a pass held across a `/tree`) leaves `native.leaf` alone.
	function ownSnapshotLanded(ctx: HostContext) {
		if (!options.native || !main(ctx)) return;
		const branch: readonly any[] = ctx.sessionManager?.getBranch?.() ?? [];
		const entries: readonly any[] = ctx.sessionManager?.getEntries?.() ?? [];
		const last = entries[entries.length - 1];
		if (last?.type !== "custom" || last.customType !== SNAPSHOT_ENTRY || (last.parentId ?? undefined) !== branch[branch.length - 1]?.id) return;
		state.native.leaf = last.id;
		seenIds.add(last.id);
	}

	// The state a mirror pass leaves behind: persisted, then what Kata refused reported. Never rejects on a mirror failure.
	// Every pass takes the renames waiting for the session (see `mirror`), and puts back the ones it did not settle.
	async function mirrorPass(job: Job, ctx: HostContext, phases: NativePhase[]): Promise<boolean> {
		const session = sid(ctx) ?? "", renames = pendingRenames.get(session) ?? [];
		pendingRenames.delete(session);
		let failures: MirrorFailure[];
		try { failures = await mirrorList(job, ctx, phases, renames); }
		catch (error) { failures = [failureOf(error)]; }
		finally {
			if (renames.length) pendingRenames.set(session, [...renames, ...pendingRenames.get(session) ?? []]);
			if (persist(job)) ownSnapshotLanded(ctx);
		}
		report(ctx, failures);
		return !failures.length;
	}

	// Tells the result bookkeeping how the pass for `phases` ended. `seq` is the number its list arrived with.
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
			const clean = await mirrorPass(job, ctx, phases);
			if (mirrorStamps.get(session) === mine) mirrorStamps.delete(session);
			listApplied(ctx, phases, clean, seq);
			return clean;
		}, { ctx }).catch(error => { debug(error); listApplied(ctx, phases, false, seq); return false; });
	}

	// A list omp sent that no pass could start for (the host failed before `mirror`): its result must not wait for one.
	const mirrorFailed = (ctx: HostContext, phases: NativePhase[]) => listApplied(ctx, phases, false);

	const texts = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

	// The tasks a change names, found by diffing omp's list before and after it: the ones that went to the status the op sets, or left the list.
	function targetsOf(change: NativeChange): string[] {
		const before = statusMap(nativeItems(change.previous)), after = statusMap(nativeItems(change.next));
		if (change.op === "rm") return [...before.keys()].filter(content => !after.has(content));
		const status = STATUS_OPS.get(change.op);
		return status ? [...after].filter(([content, now]) => now === status && before.get(content) !== status).map(([content]) => content) : [];
	}

	// What a todo call aims at, as the shared refusal reads it: an init names the tasks its new list keeps and those omp's list held before it;
	// any other op names the tasks it changes.
	type Aim = { init: { kept: ReadonlySet<string>; was: ReadonlySet<string> } } | { contents: string[] };

	// Loads Kata's plan fresh (what the agent closed in its shell counts: every read here reaches Kata) into the plan the caller entered with
	// `enterPlan`; false when there is nothing to check a call against.
	async function loadFresh(job: Job): Promise<boolean> {
		if (state.plan.local) return false;
		await load(kata.fresh(job), state.plan.workspace);
		return !!state.plan.parent || state.named.length > 0;
	}

	// The text that refuses a todo call Kata's rules forbid, or undefined, read from the plan `loadFresh` loaded. The lead's `applyRefusal` and a
	// delegate's `guard` share it, so the wording cannot drift.
	// `assigned`: the ticket a delegate was assigned (the caller is a delegate's guard), whose last item needs the ticket closed first.
	async function todoRefusal(job: Job, op: string, aim: Aim, assigned?: string): Promise<string | undefined> {
		const cwd = state.plan.workspace;
		const held = (t: Task) => `"${t.content}": ${heldMessage(t.ref, t.holder!)}. Do not work around it. ${RULES.takeover(wording.takeOverFirst, "")}`;
		const open = state.plan.tasks.filter(t => OPEN.has(t.status));
		if ("init" in aim) {
			const { kept, was } = aim.init;
			const left = open.filter(t => !t.ticket && !t.waiting && !kept.has(t.content) && !delegatedTask(t));
			const lines = left.filter(t => t.holder).map(held);
			const free = left.filter(t => !t.holder);
			// A task omp's list held can be dropped there; one it never held (it came from Kata) must be appended first, or omp's drop finds nothing.
			const listed = (tasks: Task[]) => tasks.map(t => `- "${t.content}" (${t.ref})`).join("\n");
			const inList = free.filter(t => was.has(t.content)), notInList = free.filter(t => !was.has(t.content));
			if (inList.length) lines.push(`The new list leaves out tasks that are still open in Kata:\n${listed(inList)}\n${advice.dropFirst}`);
			if (notInList.length) lines.push(`The new list leaves out tasks that are open in Kata but were never in your list:\n${listed(notInList)}\n${advice.appendFirst}`);
			return lines.join("\n") || undefined;
		}
		// A start names exactly one task; omp reports any other as an error itself.
		if (op === "start" && aim.contents.length !== 1) return undefined;
		const targets = open.filter(t => aim.contents.includes(t.content));
		const lines = targets.filter(t => t.holder).map(held);
		if (op === "done") {
			const own = targets.filter(t => !t.holder);
			const closes: string[] = [];
			for (const t of own.filter(t => !t.ticket)) {
				if (delegatedTask(t)) lines.push(`"${t.content}" is delegated as ${t.ref}: its subagent holds it. Leave it, or wait for the subagent to finish.`);
				else if (!t.prUrl) closes.push(`"${t.content}" is open in Kata as ${t.ref}. Close it first: ${closeCommand(t.ref)}.`);
			}
			for (const ticket of new Set(own.filter(t => t.ticket).map(t => t.ticket!))) {
				const item = own.find(t => t.ticket === ticket)!;
				if (delegatedTask(item)) { lines.push(`"${item.content}" works ticket ${ticket}, which is delegated: its subagent holds it. Leave it, or wait for the subagent to finish.`); continue; }
				// Only the ticket's last open item is checked against Kata (a plan-parent ticket is also kept open by its plain children); an earlier one just comments.
				// A delegate's assigned ticket is kept open by its other ticket items only: the plain tasks under it are the delegate's own work.
				const isAssigned = !!assigned && sameRef(ticket, assigned);
				const parentTicket = !isAssigned && !!state.plan.parent && sameRef(ticket, state.plan.parent);
				if (open.some(t => !own.includes(t) && (t.ticket === ticket || (!t.ticket && parentTicket)))) continue;
				let shown: KataIssue;
				try { shown = (await kata.show(kata.fresh(job), ticket, cwd)).issue; } catch (error) { debug(error); continue; }
				if (shown.status !== "open") continue;
				if (isAssigned) {
					// A delegate closes the ticket it was assigned: its last open item needs the ticket closed first.
					closes.push(`"${item.content}" is the last open item of ticket ${ticket}, which is open in Kata. Close the ticket first: ${closeCommand(ticket)}.`);
					continue;
				}
				// The item is done with its ticket left open, but only on a ticket it may write to: one another actor or teammate claimed, or a delegate holds, is refused.
				try { await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET }); }
				catch (error) {
					if (outageOf(error)) { debug(error); continue; }
					lines.push(`"${item.content}": ${messageOf(error).replace(/; no work metadata was written\..*$/s, "")}. Leave the item open or drop it from your list, or ask the user to free the ticket; do not work around it.`);
				}
			}
			if (closes.length) lines.push(...closes, advice.doneAgain);
		}
		return lines.join("\n") || undefined;
	}

	// A delegate's `todo` call as the guard sees it, before omp runs it: what it aims at, or undefined when there is nothing to check. Its list
	// is mirrored from the tool result, so `native` holds omp's own phases for a `{phase}` target and tells whether its list had any.
	function delegateAim(call: NativeCall, op: string): Aim | undefined {
		if (op === "init") {
			// No list and no items is no plan: omp refuses it itself. An empty list leaves every open task out.
			if (!Array.isArray(call.list) && !Array.isArray(call.items)) return;
			const list = Array.isArray(call.list) && call.list.length ? call.list.flatMap((p: unknown) => p && typeof p === "object" && "items" in p ? texts(p.items) : []) : texts(call.items);
			return { init: { kept: new Set(list), was: new Set(state.native.prev.keys()) } };
		}
		let contents = nativeTargets(new Set(state.plan.tasks.map(t => t.content)), call.task as string | string[] | undefined);
		if (op !== "start" && !contents.length) contents = texts(call.items);
		// A `{phase}` target names omp's phase, as of the last mirrored list; Kata's own phase is the answer only for a task omp's list never held.
		if (op !== "start" && !contents.length && typeof call.phase === "string") contents = state.plan.tasks.filter(t => (state.native.phase.get(t.content) ?? t.phase) === call.phase).map(t => t.content);
		return { contents };
	}

	// Called before omp runs a delegate's `todo` call (omp asks a backend's `apply` about the main session only): the text that refuses it, or
	// undefined to let it run. It reads Kata fresh, and never rejects: a failed read, input that is no todo call or a context that is no delegate's
	// lets the call through. `after` (a delegate's queued work on the plan) is waited for first, within the same `LIMITS.todoGuardMs` bound.
	function guard(ctx: HostContext, input: unknown, after?: Promise<unknown>): Promise<string | undefined> {
		const call = input as NativeCall | null;
		if (!call || typeof call !== "object" || !guardedNativeCall(call)) return Promise.resolve(undefined);
		// A delegate's own core is never main, so it is guarded when it has an assignment, which its queued next use (`after`) may give it: it is
		// checked once that has run.
		return bounded((async () => {
			await after?.catch(debug);
			if (unassigned(ctx)) return undefined;
			return serial(async job => {
				await enterPlan(job, ctx, { replay: false });
				// Inferred here: whether omp's list had phases is the branch's, known only after the sync above.
				const op = inferNativeOp(call, state.native.listed);
				if (!op || !GUARDED_OPS.includes(op) || !await loadFresh(job)) return undefined;
				const aim = delegateAim(call, op);
				return aim && await todoRefusal(job, op, aim, delegates.assignment(ctx)?.ref);
			}, { ctx });
		})(), LIMITS.todoGuardMs);
	}

	// Asked by omp's `apply` before it commits a `todo` call of the lead: the text that refuses it, or undefined. Never rejects; it answers
	// undefined (accepts) when Kata does not answer within `LIMITS.todoApplyMs`, so the call commits instead of waiting on omp's limit. It checks, and
	// writes only what omp already committed: `apply` is not queued behind `replace`, so Kata may still lack the list omp committed (`previous`), and
	// it is mirrored first. That pass is not stamped: a newer list reaching the plugin meanwhile wins.
	function applyRefusal(ctx: HostContext, change: NativeChange): Promise<string | undefined> {
		if (!main(ctx)) return Promise.resolve(undefined);
		callDone = change.op === "done" ? new Set(targetsOf(change)) : new Set();
		let answered = false;
		return bounded(serial(async job => {
			// Every op, append too, enters the plan here, while omp still waits: otherwise a fork's handoff runs in the `replace` omp does not
			// wait for, and Kata lags the call's result. The memory compared below is the bound branch's only after this.
			await enterPlan(job, ctx, { replay: false });
			const listed = statusMap(nativeItems(change.previous));
			if (listed.size !== state.native.prev.size || [...listed].some(([content, status]) => state.native.prev.get(content) !== status)) { const seq = lists.arrive(); listApplied(ctx, change.previous, await mirrorPass(job, ctx, change.previous), seq); }
			if (!GUARDED_OPS.includes(change.op) || !await loadFresh(job)) return undefined;
			if (change.op === "init") {
				const contents = (phases: NativePhase[]) => new Set(nativeItems(phases).map(i => i.content));
				return await todoRefusal(job, "init", { init: { kept: contents(change.next), was: contents(change.previous) } });
			}
			return await todoRefusal(job, change.op, { contents: targetsOf(change) });
		}, { ctx }).finally(() => { answered = true; }), LIMITS.todoApplyMs).then(text => { if (!answered) applyStalledAt = now(); return text; });
	}

	type MoreRefs = () => Promise<Known | undefined> | Known | undefined;

	function knownRefs(ctx: HostContext): Set<string> {
		const refs = new Set<string>();
		const add = (...found: (string | undefined)[]) => { for (const ref of found) if (ref) refs.add(ref); };
		add(state.plan.parent, state.assignedRef, configuredRef(), state.requestedRef, ...state.aliases, ...state.claimed, ...state.learned);
		if (!state.plan.local) for (const t of state.plan.tasks) add(t.ref, t.ticket);
		for (const t of state.named) add(t.ref, t.ticket);
		for (const r of [...host.delegateStore.records(), host.delegateStore.of(ctx)]) add(r?.ref, r?.planRef, r?.reportedOn?.ref, r?.binding?.parent, r?.parent);
		add(delegates.assignment(ctx)?.ref);
		return refs;
	}

	// The project the folder's `.kata.toml` names, read without starting the daemon; a folder with none is the plan's project when it is the plan's workspace.
	async function workspaceProject(folder: string): Promise<string | undefined> {
		const origin = path.resolve(folder);
		const text = await readKataToml(platform, origin);
		if (text !== undefined) return projectOfToml(text);
		return state.plan.parent && await canonicalPath(platform, state.plan.workspace, state.plan.workspace) === await canonicalPath(platform, origin, origin) ? projectOf(state.plan.parent) : undefined;
	}
	const shell = kataShell({ basename: file => path.basename(file), executable: options.executable, vars: options.executableVars });
	const callFolder = (call: KataCall) => call.folder && path.resolve(...call.folder.map(home));
	async function callProject(call: KataCall): Promise<string | undefined> {
		const folder = callFolder(call);
		return call.project || (folder === undefined ? undefined : workspaceProject(folder));
	}
	// What a main session's shell tool call runs and where; undefined for any other tool call.
	function shellInvocation(ctx: HostContext, tool: string, input: unknown): { command: string; cwd: string } | undefined {
		const { command, cwd, workdir } = (input ?? {}) as { command?: unknown; cwd?: string; workdir?: string };
		return !main(ctx) || !isShellTool(tool) || typeof command !== "string" ? undefined : { command, cwd: cwd || workdir || ctx.cwd };
	}
	// Whether a tool result reports a failure: an error, or a nonzero exit code.
	// `exitCode: null` is a shell call with no exit code yet (running, backgrounded); it is no failure, but it proved nothing either.
	const failedResult = (event: { isError?: boolean; details?: { exitCode?: number | null } }) => !!event.isError || (typeof event.details?.exitCode === "number" && event.details.exitCode !== 0);
	// A tool result as a host hands it over. A Kata MCP result carries its structure where the host puts it: `structuredContent`, `result`, `details` or JSON in `content`.
	type ToolResult = { toolName: string; input?: unknown; content?: unknown; isError?: boolean; details?: { exitCode?: number | null; toolCommands?: unknown }; structuredContent?: unknown; result?: unknown };
	// The lead's Kata calls a result reports through Kata's MCP tools (see `./mcp`): a tool of that name whose result has the shape of its verb, or omp's bash
	// form of one. Never a delegate's, and never a failed result (the caller checks). The folder of an MCP call is the session's, and its refs are qualified by the result.
	function mcpCalls(ctx: HostContext, event: ToolResult): { call: KataCall; outcome: McpOutcome }[] {
		if (!main(ctx)) return [];
		const found: { outcome: McpOutcome; proven: boolean }[] = [];
		const verb = mcpVerb(event.toolName), command = (event.input as { command?: unknown } | undefined)?.command;
		if (verb) {
			const outcome = mcpOutcome(verb, event);
			if (outcome) found.push({ outcome, proven: true });
		} else if (isShellTool(event.toolName) && typeof command === "string") {
			const text = textOf(event.content), used = new Set<McpOutcome>();
			// A result that lists the builtin calls omp ran has them proven, each naming its issue; one without the list has the command text read for them.
			const ran = mcpToolCommands(event.details);
			for (const named of ran ? ran.map(call => ({ verb: call.verb, words: call.ref ? [call.ref] : [], proven: true })) : shell.mcpCommands(command)) {
				// The builtin prints one block per successful call, so a call that failed names no block: its operands must fit the block it takes.
				const outcome = mcpBlocks(named.verb, text).find(block => !used.has(block) && (!named.words.length || !block.issue || named.words.some(word => sameRef(word, block.issue!))));
				if (outcome) { used.add(outcome); found.push({ outcome, proven: named.proven }); }
			}
		}
		return found.map(({ outcome, proven }) => ({
			outcome,
			call: {
				kind: outcome.verb, refs: outcome.issues, project: outcome.projects[0], folder: [ctx.cwd], proven, as: false,
				target: outcome.verb === "claim" ? outcome.issue : undefined,
				// A repeated close changed nothing: there is nothing to tidy a second time.
				closes: outcome.verb === "close" && outcome.changed ? outcome.issue : undefined,
			},
		}));
	}
	// A successful shell result of the lead's: the passing tests and commits it proves, for the suggestion a refused done carries. Off for omp, whose `todo` takes no evidence.
	// A host that reports an exit code (`details.exitCode`) proves success only by 0; the others by no error and no background run, which has no exit code at call time.
	function recordRuns(ctx: HostContext, event: { content?: unknown; input?: unknown; details?: { exitCode?: number | null } }, command: string): void {
		// A late result of a session the core has left is nobody's record now.
		if (options.native || sid(ctx) !== currentId) return;
		const code = event.details && "exitCode" in event.details ? event.details.exitCode : undefined;
		const passed = code === undefined ? !(event.input as { run_in_background?: unknown } | undefined)?.run_in_background : code === 0;
		if (passed) state.seen.record(passingRuns(command, textOf(event.content)));
	}
	async function learnCall(ctx: HostContext, call: { tool: string; input: unknown }): Promise<void> {
		const invocation = shellInvocation(ctx, call.tool, call.input);
		if (!invocation) return;
		for (const found of shell.call(invocation.command, invocation.cwd).calls) {
			const project = await callProject(found);
			if (project) state.learnedProjects.add(project);
			for (const ref of found.refs) state.learned.add(qualify(ref, project));
		}
	}
	async function learn(ctx: HostContext, event: ToolResult): Promise<void> {
		if (failedResult(event)) return;
		for (const { outcome } of mcpCalls(ctx, event)) {
			for (const ref of outcome.issues) state.learnedProjects.add(projectOf(ref));
			for (const project of outcome.projects) state.learnedProjects.add(project);
			// A list or a search only teaches its projects; the issue a call names is this session's work, as the one a shell call prints.
			if (outcome.issue) state.learned.add(outcome.issue);
		}
		const invocation = shellInvocation(ctx, event.toolName, event.input);
		if (!invocation) return;
		recordRuns(ctx, event, invocation.command);
		const { calls, lone } = shell.call(invocation.command, invocation.cwd);
		if (!lone || calls.length !== 1) return;
		const [found] = calls, kind = found.kind;
		if (!kind || !["show", "create", "next", "claim", "list", "search"].includes(kind)) return;
		const output = outputRefs(textOf(event.content));
		if (kind === "list" || kind === "search") { for (const ref of output.refs) state.learnedProjects.add(projectOf(ref)); return; }
		const project = await callProject(found);
		for (const ref of output.lines) state.learned.add(qualify(ref, project));
		// Only the issue the command prints is this session's work; every other ref in its text (links, children, parent, prose) teaches its project.
		for (const ref of output.refs) state.learnedProjects.add(projectOf(ref));
	}
	// The project each folder's `.kata.toml` names, with the folder that holds it, read once per folder a call names.
	const workFolders = new Map<string, Promise<{ folder: string; project?: string } | undefined>>();
	// The project `origin`'s nearest `.kata.toml` names, with the folder that holds it; undefined for a folder that names none, which is read again next time
	// (a `kata init` there may give it one).
	async function projectAt(origin: string): Promise<{ folder: string; project: string } | undefined> {
		if (!workFolders.has(origin)) workFolders.set(origin, findKataToml(platform, origin).then(found => found && { folder: found.folder, project: projectOfToml(found.text) }));
		const found = await workFolders.get(origin)!;
		if (!found?.project) { workFolders.delete(origin); return undefined; }
		return { folder: found.folder, project: found.project };
	}
	// A tracked delegate whose folder is in another project than both its issue's and the plan parent's: the lead is told, once per plan parent and project, how to get an issue there.
	async function noteDelegateFolder(delegate: { name: string; ref: string; dir: string; parent?: string; leadSessionId: string }): Promise<void> {
		// The line goes to the lead session that spawned the delegate; after a /resume or /clear the current session has another parent and lead.
		if (delegate.leadSessionId !== currentId) return;
		const parent = delegate.parent ?? state.plan.parent;
		if (!parent || state.plan.local) return;
		// The lead's own folder is where the lead already works: a delegate there is no delegate in another project.
		if (path.resolve(platform.cwd(), delegate.dir) === path.resolve(platform.cwd())) return;
		const found = await projectAt(path.resolve(platform.cwd(), delegate.dir));
		// The lead session may have changed while the folder was read: the line is for the session that spawned the delegate.
		if (delegate.leadSessionId !== currentId) return;
		// A folder in the plan parent's own project (a worktree of the lead's repo) is where the plan already lives: a cross-project ticket worked there needs no new issue.
		if (!found || found.project === projectOf(delegate.ref) || found.project === projectOf(parent)) return;
		tellLead(`delegate-folder:${parent}:${found.project}`, delegateFolderLine(delegate.name, found.folder, found.project, delegate.ref, parent));
	}
	// A tool call of the lead's, or of a delegate this session runs, that writes in a folder whose `.kata.toml` names another project than the plan's:
	// the lead's next todo result says so, once per project and plan. A write tool's files count, and a shell call's folder when the call names one.
	async function noteWorkFolder(ctx: HostContext, call: { tool: string; input: unknown }): Promise<void> {
		const parent = state.plan.parent;
		// Only a plan `workspace` can move hears of it: an automatic parent, with no KATA_REF or assigned issue fixing it.
		if (!parent || state.plan.local || !state.plan.auto || state.assignedRef || configuredRef() || (main(ctx) ? sid(ctx) !== currentId : !host.delegateStore.of(ctx))) return;
		const base = ctx.cwd ?? platform.cwd();
		const inShell = isShellTool(call.tool), { cwd, workdir } = (call.input ?? {}) as { cwd?: unknown; workdir?: unknown };
		const named = inShell ? [cwd || workdir].filter((folder): folder is string => typeof folder === "string" && !!folder) : writtenFiles(call.tool, call.input);
		for (const name of named) {
			// A written file's folder; a shell call's folder, and `ast_edit`'s paths (folders as well as files), as they are.
			const at = path.resolve(base, home(name)), origin = inShell || call.tool.toLowerCase() === "ast_edit" ? at : path.dirname(at);
			const found = await projectAt(origin);
			if (!found) continue;
			if (found.project === projectOf(parent)) continue;
			tellLead(`work-folder:${parent}:${found.project}`, workFolderLine(found.project, found.folder, projectOf(parent), wording));
		}
	}
	// Called before a tool runs: the text that refuses a call that would put a Kata ref into the repository, or undefined to let it run. It
	// never rejects: an error, a slow check or an off switch (KATA_REF_GUARD=off, 0, false or no) lets the call through. `also`: refs a host knows that
	// this core does not (a delegate on another thread asks its lead); called once, inside the bound, and only for a call that adds text.
	// Every host calls it before each write and shell call, so it also notes the folder the call works in (`noteWorkFolder`), whatever the switch says,
	// within the same bound, so the line is queued before the call runs.
	function refGuard(ctx: HostContext, call: { tool: string; input: unknown }, also: MoreRefs = () => undefined): Promise<string | undefined> {
		const noted = bounded(noteWorkFolder(ctx, call).catch(debug), LIMITS.refGuardMs);
		if (!refGuardOn()) return noted.then(() => undefined);
		return Promise.all([noted, bounded((async () => {
			const cwd = ctx.cwd ?? platform.cwd();
			await learnCall(ctx, call);
			const workspaces = await Promise.all([...new Set([cwd, state.plan.workspace])].map(root => canonicalPath(platform, ".", root)));
			const prefix = (root: string) => path.join(root, "x").slice(0, -1);
			const within = (file: string, root: string) => file === root || file.startsWith(prefix(root));
			let asked: Promise<Known | undefined> | undefined; const more = () => asked ??= Promise.resolve(also());
			const found = await offendingRefs({
				...call,
				folder: cwd,
				async projects() { return [...state.learnedProjects, ...(await more())?.projects ?? [], ...(await Promise.all(workspaces.map(workspaceProject))).filter((name): name is string => !!name)]; },
				async known() { return new Set([...knownRefs(ctx), ...(await more())?.refs ?? []]); },
				async locate(file, role) {
					// `~` is the home folder, as the host's own tools read it; a host that knows none cannot place the file.
					if (!platform.home && (file === "~" || file.startsWith("~/"))) return undefined;
					file = home(file);
					const canonical = await canonicalNew(platform, file, cwd);
					const root = workspaces.filter(dir => within(canonical, dir)).sort((a, b) => b.length - a.length)[0];
					if (!root) return undefined;
					// Git never tracks a `.git` path component below the workspace, so a file written inside one is not repository content; a folder a git message is placed in still counts.
					const base = prefix(root), separator = base.at(-1)!;
					return role !== "message" && canonical.slice(base.length).split(separator).includes(".git") ? undefined : canonical;
				},
				read: file => platform.readFile(file),
				// A `~` left in the path (`~user/m`, or no home known) is not a path to read from the process's folder.
				message: async file => { const at = home(file); return at.startsWith("~") ? "" : platform.readRegularFile(at, LIMITS.messageFileBytes); },
				resolve: (base, dir) => { const at = home(dir); return at.startsWith("~") ? dir : path.resolve(base, at); },
			});
			if (!found.length) return undefined;
			return `Refused: this ${call.tool} call puts ${found.join(", ")} into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.`;
		})(), LIMITS.refGuardMs)]).then(([, refused]) => refused);
	}

	// `/todo ref <id>`: makes the Kata issue the plan's parent at once, loading its open children, but only for the session's first plan (as a claim does; an empty automatic parent is retired). A plan that has had a task or ticket item keeps its parent.
	function pinRef(ctx: HostContext, ref: string | undefined): Promise<string> {
		if (!ref) return Promise.resolve("/todo ref needs the Kata issue the todo plan serves: /todo ref <project>#<id>.");
		if (!main(ctx)) return Promise.resolve("/todo ref sets the main session's plan parent.");
		return serial(async job => {
			try {
				await enterPlan(job, ctx, { replay: false });
				const pinned = await kata.pin(job, ref, path.resolve(ctx.cwd));
				state.claimed.add(pinned);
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
		if (sub === "ref" && options.native) return { text: await pinRef(ctx, arg), changed: false };
		if (sub === "workspace" && options.native) return { text: await pinWorkspace(ctx, arg), changed: false };
		const user = setting("USER") || "user";
		const supported: Record<"" | (typeof TODO_COMMANDS)[number], any> = {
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
		const { text, notice, failed } = await todoCall(params, ctx, NO_JOB, { quiet: true });
		return { text: failed ? notice : text, changed: !failed && sub !== "" };
	}

	async function observeToolResult(event: ToolResult, ctx: HostContext) {
		progressed = true;
		const invocation = shellInvocation(ctx, event.toolName, event.input);
		if (failedResult(event)) {
			// A claim whose outcome is unknown (exit 1, 7 or 8: a timeout or a daemon error after Kata may have applied it) may still own the issue: it is kept for a delegate to adopt, and tells the lead
			// nothing. Any other failure (exit 4 or 5: refused, already claimed, even by this actor's other session) or an unreadable exit code keeps nothing.
			const text = textOf(event.content), exit = event.details?.exitCode ?? Number(/^Exit code (\d+)/m.exec(text)?.[1]);
			if (invocation && [1, 7, 8].includes(exit) && !DENIED_CLAIM.test(text)) for (const found of shell.call(invocation.command, invocation.cwd).calls) {
				const ref = found.target && !found.as && found.kind === "claim" ? qualify(found.target, found.project) : undefined;
				if (ref && (QUALIFIED_REF_ONLY.test(ref) || SHORT_ID_ONLY.test(ref)) && !state.claimNotes.has(ref)) state.claimNotes.set(ref, { ref, workspace: callFolder(found), proven: false, failed: true, hadPlan: hasPlanned() });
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
						ticketClosed.set(qualified, closed.status !== "open");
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
			if (note) state.claimNotes.set(ref, note);
			// A word the shell expands (`$ref`, a glob) names nothing yet; only the shape of a ref counts. A bare id is recorded at once (with the
			// plan's project when the workspace is its own) and replaced by the ref Kata resolves it to, in the background: the hook never waits.
			if (claiming && QUALIFIED_REF_ONLY.test(ref)) state.claimed.add(ref);
			else if (workspace && claiming && SHORT_ID_ONLY.test(ref)) {
				const bare = ref, session = currentId;
				state.claimed.add(qualify(bare, state.plan.parent && state.plan.workspace === workspace ? projectOf(state.plan.parent) : undefined));
				void serial(job => kata.pin(job, bare, workspace)).then(pinned => { if (currentId === session) { state.claimed.delete(bare); state.claimed.add(pinned); if (note) note.ref = pinned; } }).catch(debug);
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
				} catch (error) { if (note) { note.outcome = "refused"; note.reason = messageOf(error).replace(/\s+/g, " ").trim().slice(0, 200); } throw error; }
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

	async function remind(messages: any[], ctx: HostContext, signal?: AbortSignal, plain = false, waiting = false): Promise<string | undefined> {
		if (!await settleTurn(ctx, signal) || state.plan.error) return;
		// A Workflow, a subagent or a shell is still running or pending: a stop now is not an idle one, so it neither reminds nor counts. A monitor alone does not hold it.
		if (waiting) return;
		const waited = new Set(state.waits.flatMap(w => w.refs));
		const open = state.plan.tasks.filter(t => (t.status === "pending" || t.status === "in_progress") && !t.waiting && leads(t) && !waited.has(t.ref) && !closing(t.ref));
		if (open.length === 0 || reminders >= LIMITS.maxReminders || !progressed) return;
		// Do not push past a question the assistant just asked the user.
		const last = [...(messages)].reverse().find((m: any) => m?.role === "assistant");
		if (textOf(last?.content).trim().endsWith("?")) return;
		reminders++;
		progressed = false;
		return reminderText(state.plan.parent, reminders, open, plain, advice);
	}

	function warnContract(ctx: HostContext | undefined, entry: PromptReads) {
		const ui = uiOf(ctx);
		if (sid(currentCtx) !== sid(ctx) || leadReads.get(leadKey(sid(ctx))) !== entry || entry.contractWarned || !entry.contractError || !ui?.notify) return;
		ui.notify(entry.contractSource ? `Kata contract source \`${entry.contractSource}\` could not be read (${entry.contractError}).` : `Kata contract was unavailable (${entry.contractError}).`, "warning");
		entry.contractWarned = true;
	}

	// A custom source's reason is Kata's own text; the default fetch keeps the command that failed in front of it.
	const contractReason = (error: unknown, custom = false) => Array.from((custom ? messageOf(error).replace(/^kata agent-contract-hook failed: /, "") : messageOf(error)).replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";

	// Where the inbox address comes from: KATA_INBOX_USER unset, a person's own inbox (a bare actor: requests written for them, read by
	// kata inbox and tern-kata's Attention Page, never instructions for this session), or a session inbox (`<actor>/<teammate>`).
	type InboxMode = { kind: "unset" } | { kind: "personal"; user: string } | { kind: "session"; user: string; derived?: true };
	// The address the plugin derived for the current main session when KATA_INBOX_USER is unset (see `deriveInbox`).
	let derived: { sid: string; address: string } | undefined;
	// The session id Kata answered a derive's `whoami` for (and whether one is in flight): `warm` asks until Kata answers, once at a time; `session.start` and `branch` may ask again.
	// The id of the session `session.start` is binding, set synchronously, until its bind has run: `currentId` still names the old one while the bind waits in the queue.
	let starting: string | undefined;
	let deriveTried: string | undefined, deriveBusy: string | undefined, derivePending: Promise<void> | undefined, deriveBackoff = false;
	// Why the last answered derive made no address (the source Kata named the actor from), for /kata status.
	let deriveWhy: { sid: string; source: string } | undefined;
	// `forSid`: the session whose address is wanted (default: the one bound); a session being started names itself, since the bind comes later.
	const inboxMode = (forSid = currentId): InboxMode => {
		const user = setting("KATA_INBOX_USER");
		// The derived address needs its host switch still on (a setting turned off takes it away at the next reload).
		if (!user) return derived && derived.sid === forSid && options.sessionInbox?.() ? { kind: "session", user: derived.address, derived: true } : { kind: "unset" };
		return isSessionAddress(user) ? { kind: "session", user } : { kind: "personal", user };
	};
	function sessionAddress(): string | undefined { const mode = inboxMode(); return mode.kind === "session" ? mode.user : undefined; }
	const addressSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 24) || "session";
	// A main session with no KATA_INBOX_USER reads its own address when the host opted in. Only an actor Kata confirmed makes one (never USER or git's name).
	async function deriveInbox(job: Job, ctx: HostContext): Promise<void> {
		const prefix = options.sessionInbox?.(), id = sid(ctx);
		if (!main(ctx) || !prefix || !id || setting("KATA_INBOX_USER") || derived?.sid === id) return;
		const { answered, actor: who, source } = await whoami(job, ctx.cwd);
		if (answered) { deriveTried = id; deriveBackoff = false; }
		else if (!deriveBackoff) { deriveBackoff = true; platform.setTimer(() => { deriveBackoff = false; }, LIMITS.deriveRetryMs); }
		// The session moved on while Kata answered (or another one is being started, its bind queued behind this derive): this id's address is no one's now.
		if (id !== (starting ?? currentId)) return;
		// A daemon that named no actor is no source to blame: it reads as "did not say".
		if (!who) { if (answered) deriveWhy = { sid: id, source: source === "daemon" ? "" : source ?? "" }; return; }
		// A hash of the whole id: a UUIDv7's first digits are a timestamp, so concurrent sessions in one folder would share them.
		const name = setting("KATA_TEAMMATE") || `${prefix}-${addressSlug(path.basename(path.resolve(ctx.cwd)))}-${digest(id).slice(0, 6)}`;
		const address = `${who}/${name}`;
		derived = { sid: id, address };
		signals.derived = address;
		deriveWhy = undefined;
		tellLead(`session-inbox:${id}`, `Kata: this session's Kata inbox is ${address}; a request sent there (\`kata notify <ref> --to ${address}\`) reaches it.`, ctx, state, true);
	}
		// At most one derive per session id in flight; `session.start` and `branch` ask whatever came before, `warm` only outside the backoff after an unanswered `whoami`.
	const deriveThenReconcile = (ctx: HostContext) => {
		const id = sid(ctx);
		if (deriveBusy === id) return;
		deriveBusy = id;
		const run: Promise<void> = serial(job => deriveInbox(job, ctx)).then(() => { if (derived?.sid === currentId || (follower && followed?.address !== liveAddress())) reconcileFollower(ctx); }).catch(debug)
			.finally(() => { if (deriveBusy === id) deriveBusy = undefined; if (derivePending === run) derivePending = undefined; });
		derivePending = run;
	};

	type Reads = { cwd: string; entry: PromptReads; record: DelegateRecord | undefined };
	// Which reads this context gets: the lead's, a delegate's own, or (a non-main context with no record, such as omp's
	// advisor, which shares the lead's session id) the lead's entry, whose contract only the main session is given.
	function readsOf(ctx: HostContext): Reads {
		const cwd = delegates.assignment(ctx)?.workspace || ctx.cwd;
		const record = !main(ctx) ? host.delegateStore.of(ctx) : undefined;
		const folder = path.resolve(cwd);
		const reads = record ? delegateReads : leadReads;
		const key = record ? record.id : leadKey(sid(ctx));
		let entry = reads.get(key);
		// A delegate's entry follows its folder: the assignment may name another than the one its first call used.
		if (!entry || (record && entry.cwd !== folder)) {
			reads.set(key, entry = { cwd: folder });
		}
		return { cwd, entry, record };
	}

	// The contract is fetched until one arrives non-empty: Kata sends an empty one outside a `.kata.toml`
	// folder, so a mid-session `kata init` takes effect on the next turn. The inbox is read on every call, and a call
	// waits for a read that began after it was made, so a request sent before a turn reaches that turn. A read slower
	// than the caller's budget keeps running and lands in the cache for the next turn. `inbox: false` leaves the
	// inbox to a caller that keeps it current another way; `contract: false`, the contract.
	function warm(ctx: HostContext, { cwd, entry, record }: Reads, { inbox = true, contract = true } = {}) {
		const job = NO_JOB;
		if (contract && !entry.pending && !entry.contract) {
			// Keep the reserved source for the default: some Kata builds need this exact form.
			const configured = contractSourceSetting();
			entry.pending = (async () => {
				if (!await probe(job, cwd)) return;
				if (configured) {
					// Kata resolves a relative value against the session folder and keeps it inside; only the check resolves here.
					try { await platform.realpath(path.resolve(cwd, configured)); }
					catch {
						if (!entry.missingSourceWarned && uiOf(ctx)?.notify) {
							entry.missingSourceWarned = true;
							uiOf(ctx)?.notify?.(`Kata contract source \`${configured}\` does not exist; Kata uses its built-in contract.`, "warning");
						}
					}
				}
				const raw = await kata.run(job, ["agent-contract-hook", "--source", configured ?? "kata-agent-contract-hook"], cwd, { timeout: LIMITS.contractFetchMs, workspace: false });
				let output: any;
				try { output = JSON.parse(raw); } catch { throw new Error("invalid JSON from kata agent-contract-hook"); }
				const out = output?.hookSpecificOutput?.additionalContext;
				if (typeof out !== "string") throw new Error("unexpected hook output");
				entry.contract = out;
				entry.contractError = undefined;
			})().catch(async error => {
				debug(error);
				// Kata stopped answering (the daemon, the hook's timeout), or the folder has no project to read a source for: like the probe's outage, no stub and no warning; the next prompt asks again.
				if (isKataCode(error, "unsupported_version") || isUnusable(error)) { entry.contractError = undefined; if (isUnusable(error)) wentDown(error); return; }
				if (configured && await readKataToml(platform, path.resolve(cwd)) === undefined) { entry.contractError = undefined; return; }
				entry.contractSource = configured;
				entry.contractError = contractReason(error, !!configured);
				if (!record) warnContract(currentCtx, entry);
			}).finally(() => { entry.pending = undefined; });
		}
		if (main(ctx) && options.sessionInbox?.() && derived?.sid !== currentId && deriveTried !== currentId && !deriveBusy && !deriveBackoff && !setting("KATA_INBOX_USER")) deriveThenReconcile(ctx);
		// A delegate's core has no derived address of its own: the lead's current one (or the one its record kept when it started) stands in for it.
		const leadAddress = record && options.sessionInbox?.() ? signals.derived ?? record.leadInbox : undefined;
		const lead = inboxMode();
		const mode: InboxMode = lead.kind === "unset" && leadAddress && isSessionAddress(leadAddress) ? { kind: "session", user: leadAddress, derived: true } : lead;
		let inboxRead: Promise<void> | undefined;
		if (!main(ctx)) {
			// A delegate reads its own session inbox, <actor>/<teammate>, and only when the lead opted in with one; with no record
			// it reads none, and never the lead's. A pi child's own process already holds its address in KATA_INBOX_USER.
			if (record && inbox && mode.kind === "session") {
				const user = mode.user, own = user.endsWith(`/${record.teammate}`);
				inboxRead = readInbox(entry, job, cwd, delegates.assignment(ctx)?.ref, mine => { const at = own ? user : `${mine}/${record.teammate}`; signals.keys.set(record.id, slotKey(at)); return at; });
			}
		} else if (mode.kind === "personal") {
			// A bare actor is a person's own inbox (requests written for them, read by kata inbox and tern-kata's
			// Attention Page), never instructions for this session. Only <actor>/<teammate> is a session inbox.
			if (!entry.personInbox) {
				entry.personInbox = true;
				uiOf(ctx)?.notify?.(`KATA_INBOX_USER=${mode.user} is a personal inbox, so this session reads none. Use ${mode.user}/<name> for a session inbox.`, "warning");
			}
		} else if (inbox && mode.kind === "session") {
			const user = mode.user;
			inboxRead = readInbox(entry, job, cwd, undefined, () => user);
		}
		const done = Promise.all([entry.pending && bounded(entry.pending, LIMITS.contractReadMs), inboxRead]).then(() => undefined);
		return { entry, record, showsInbox: main(ctx) || !!record, inboxEligible: mode.kind === "session" && (main(ctx) || !!record), done };
	}

	// A folder with no `.kata.toml` gives Kata no project to read the inbox or the event stream of: they name the plan's project, and every project
	// before a plan exists (`--all` and `--workspace` exclude each other). The probe says whether the folder is one; a plan bound without a probe (a
	// restored parent, `KATA_REF`) leaves it unsaid, and then one `kata list --limit 1` asks. A verdict is kept per folder, except one taken while Kata was down.
	const unboundFolders = new Map<string, boolean>();
	async function unboundFolder(job: Job, cwd: string): Promise<boolean | undefined> {
		const folder = path.resolve(cwd);
		// A verdict taken while Kata answered stands through an outage.
		const kept = unboundFolders.get(folder);
		if (kept !== undefined) return kept;
		await probe(job, folder);
		if (state.scope === "down") return undefined;
		let unbound = state.refusal !== undefined;
		if (!unbound && state.scope === "bound") {
			try { await kata.run(job, ["list", "--limit", "1"], folder, { timeout: LIMITS.probeMs }); }
			catch (error) { if (isKataCode(error, "project_not_initialized")) unbound = true; else if (isUnusable(error)) return undefined; else throw error; }
		}
		unboundFolders.set(folder, unbound);
		return unbound;
	}
	type InboxScope = { args: string[]; workspace: boolean };
	// Undefined while Kata cannot say whether the folder is a workspace (it is down and no verdict was taken yet).
	async function knownScope(job: Job, cwd: string): Promise<InboxScope | undefined> {
		const unbound = await unboundFolder(job, cwd);
		if (unbound === undefined) return undefined;
		if (!unbound) return { args: [], workspace: true };
		return state.plan.parent ? { args: ["--project", projectOf(state.plan.parent)], workspace: true } : { args: ["--all"], workspace: false };
	}
	const inboxScope = async (job: Job, cwd: string): Promise<InboxScope> => await knownScope(job, cwd) ?? { args: [], workspace: true };
	const inboxRecord = async (job: Job, cwd: string, address: string): Promise<unknown> => {
		const { args, workspace } = await inboxScope(job, cwd);
		return JSON.parse(await kata.run(job, ["inbox", "--for", address, ...args], cwd, { workspace }));
	};
	// Reply notices name the comment they answer: one `kata show` per notice, kept for the session.
	const replyStore = createReplyStore();
	const showFor = (job: Job, cwd: string) => (ref: string) => kata.run(job, ["show", ref, "--json"], cwd);
	async function readInboxRequests(job: Job, cwd: string, address: string | ((actor: string) => string), ref?: string) {
		const mine = await actor(job, cwd, ref);
		const at = typeof address === "string" ? address : address(mine);
		return { mine, address: at, requests: inboxRequests(await inboxRecord(job, cwd, at)) };
	}

	// Only requests from the session's own actor reach the prompt. A failed read (or actor lookup) keeps the last inbox;
	// no trusted request removes the section. `ref` picks the actor's project; `addressFor` names the inbox from that actor.
	function readInbox(entry: PromptReads, job: Job, cwd: string, ref: string | undefined, addressFor: (actor: string) => string): Promise<void> {
		const read = (): Promise<void> => {
			entry.polledAt = performance.now();
			const running: Promise<void> = (async () => {
				const { mine, address, requests } = await readInboxRequests(job, cwd, who => entry.address = addressFor(who), ref);
				await Promise.all(replyLookups(requests, mine, LIMITS.replyLookups, replyStore.get).map(r => replyStore.load(r.ref, r.re, showFor(job, cwd))));
				entry.inbox = trustedInbox(requests, mine, address, undefined, replyStore.get);
			})().catch(debug).finally(() => { if (entry.inboxPending === running) entry.inboxPending = undefined; });
			return entry.inboxPending = running;
		};
		// A read already running may have begun before a request this call must show, so one more read follows it,
		// shared by every call made meanwhile.
		return !entry.inboxPending ? read() : entry.inboxNext ??= entry.inboxPending.then(() => { entry.inboxNext = undefined; return read(); });
	}

	// ------------------------------------------------------------ verdicts

	// A verdict key as versions before the comment-uid key wrote it: `verdict:<event id>`.
	const LEGACY_VERDICT_KEY = /^verdict:(\d+)$/;
	const legacyPast = (head: number) => (key: string) => { const m = LEGACY_VERDICT_KEY.exec(key); return !!m && Number(m[1]) > head; };

	// The seconds between inbox reads (`KATA_INBOX_POLL_SECONDS`), as milliseconds.
	const inboxIntervalMs = () => {
		const raw = setting("KATA_INBOX_POLL_SECONDS");
		const seconds = raw?.trim() ? Number(raw) : NaN;
		return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : LIMITS.inboxPollMs;
	};
	// Replies to this lead's delegates' comments, read from the event stream (see `./verdicts`). A read a stream line asked for goes to the host's live
	// delivery while the follower runs; every other read queues its lines for the lead's next todo result.
	const verdicts = createVerdicts({
		now,
		intervalMs: inboxIntervalMs,
		session: () => currentId,
		// `--all` and `--workspace` exclude each other: the verdict reads name no workspace.
		// Read fresh each time, not remembered: a head kept for the process would start a different Kata store past its events.
		head: () => projectHead(args => kata.run(NO_JOB, [...args, "--all"], workingDir(), { workspace: false })),
		cursor: { get: () => state.verdictCursor, set: id => { state.verdictCursor = id; } },
		// Keys an earlier version wrote by event id, past the head a read found, name events no read has seen yet (a restored daemon gives those ids again).
		freshHead: head => state.lead.retire(legacyPast(head)),
		events: (after, limit) => kata.run(NO_JOB, ["events", "--all", "--json", "--after", String(after), "--limit", String(limit)], workingDir(), { workspace: false }),
		show: ref => kata.run(NO_JOB, ["show", ref, "--json"], workingDir()),
		actor: () => actor(NO_JOB, workingDir()),
		delegates: () => new Map(currentId ? host.delegateStore.records(currentId).filter(r => r.leadSessionId === currentId).map(r => [r.teammate, nameOf(r)] as const) : []),
		issues: () => currentId ? host.delegateStore.records(currentId).filter(r => r.leadSessionId === currentId).flatMap(r => [r.ref, r.planRef, r.finding?.ref, r.reportedOn?.ref].filter((ref): ref is string => !!ref)) : [],
		finding: uid => { const r = currentId ? host.delegateStore.records(currentId).find(r => r.leadSessionId === currentId && r.finding?.uid === uid) : undefined; return r ? { teammate: r.teammate, handle: r.finding?.handle } : undefined; },
		leadTeammate: ownTeammate,
		deliver: ({ id, uid, text }, live) => {
			// A live delivery that fails leaves the verdict queued for the next todo result: its cursor has moved on, so nothing else would tell the lead.
			// Queued on the session the read began in, whichever session is current when it ends, and kept while the plan is local: the cursor has moved past the event.
			const session = state, key = `verdict:${uid}`, queue = () => tellLead(key, text, undefined, session, true);
			// A verdict delivered live is told under its key too, and a told key is not delivered again: a resume that reads it again (the cursor was held before an unreadable reply) does not tell it twice, live or queued.
			// The key is the reply's comment uid, which a restored daemon never gives again. A session an earlier version saved holds event-id keys, told or
			// still queued: they stand for the verdict until a head below them retires them.
			const legacy = `verdict:${id}`;
			if (session.lead.has(key) || session.lead.has(legacy) || session.lead.queued(legacy)) return;
			if (live && follower && host.liveInbox) { try { deliverLive(host.liveInbox, text, committed => committed ? session.lead.told(key) : queue()); } catch (error) { debug(error); queue(); } }
			else queue();
		},
		setTimer: (fn, ms) => platform.setTimer(fn, ms),
		clearTimer: handle => platform.clearTimer(handle),
		debug,
	});
	// A main session's read, started in the background when a prompt or a tool result finds one due.
	const kickVerdicts = (ctx: HostContext) => { if (main(ctx) && sid(ctx) === currentId) void verdicts.poll(); };

	// ------------------------------------------------------------ live inbox

	// A host answers a delivery by settling the promise it returns, or (for a message it can only confirm later) by calling `done` and returning nothing.
	// An answer that never comes is a drop when the follower stops (the session ended or changed): every delivery ends up told or queued.
	const unanswered = new Set<() => void>();
	function deliverLive(live: LiveInbox, text: string, report: (committed: boolean) => void) {
		let answered = false;
		const drop = () => done(false);
		const done = (committed: boolean) => { if (answered) return; answered = true; unanswered.delete(drop); report(committed); };
		unanswered.add(drop);
		let outcome: void | Promise<unknown>;
		try { outcome = live.deliver(text, done); } catch (error) { done(false); throw error; }
		if (outcome && typeof (outcome as Promise<unknown>).then === "function") (outcome as Promise<unknown>).then(() => done(true), error => { debug(error); done(false); });
	}
	// While the follower runs, `liveInbox` is the main session's `<kata_inbox>` text and the per-turn read is skipped for it.
	// `liveRequests`: every request the follower holds, so `/kata inbox` lists those the model was told by a notice as well as the ones `liveInbox` (the section) still carries.
	let liveInbox: string | undefined, liveRequests: { requests: unknown[]; mine: string; told: number } | undefined, follower: InboxFollower | undefined;
	function stopFollower() {
		if (follower) signals.following = false;
		follower?.stop();
		follower = undefined;
		followed = undefined;
		for (const drop of [...unanswered]) drop();
		liveInbox = undefined;
		liveRequests = undefined;
	}

	// Where Kata sends this folder's requests, for the head cache; undefined when Kata does not say (the head is then not cached).
	const daemonOf = (job: Job, cwd: string) => locateDaemon(kata.run, job, cwd, platform.env.get("KATA_HTTP_TIMEOUT")).catch(error => { debug(error); return undefined; });

	// The scope the running follower reads and tails with, and the context it started in: a plan bound later (a `KATA_REF` or a restored
	// parent after the stream started, a first `todo`) changes the scope, and the stream restarts to follow the plan's project.
	let followed: { ctx: HostContext; address: string; scope?: string } | undefined;
	const scopeKey = (scope: InboxScope) => JSON.stringify(scope);
	async function rescopeFollower() {
		const at = followed;
		if (!follower || !at || at.scope === undefined) return;
		const scope = await knownScope(NO_JOB, path.resolve(at.ctx.cwd));
		if (followed !== at || !scope || scopeKey(scope) === at.scope) return;
		// The stream follows the new scope from where it was; the requests and what the model was told stay.
		// Claimed before the stream restarts, so two racing calls restart it once.
		at.scope = scopeKey(scope);
		follower.restream();
	}

	// Requests are delivered by the host: an idle session starts a turn on them, a working one takes them at its
	// next step boundary without losing its tool batch. The sender is a relayed agent request, not the person.
	function startFollower(ctx: HostContext, address: string) {
		const job = NO_JOB, cwd = path.resolve(ctx.cwd), live = host.liveInbox!;
		const at: NonNullable<typeof followed> = followed = { ctx, address };
		follower = createInboxFollower({
			address,
			actor: () => actor(job, cwd),
			read: () => inboxRecord(job, cwd, address),
			spawn: async cursor => {
				const known = await knownScope(job, cwd), { args, workspace } = known ?? { args: [], workspace: true };
				// A scope guessed while Kata is down is not what the stream follows: the next change of a known one restarts it.
				at.scope = known ? scopeKey(known) : undefined;
				return live.spawn([options.executable, "events", "--tail", "--json", ...workspace ? ["--workspace", cwd] : [], ...args, ...(cursor ? ["--last-event-id", String(cursor)] : [])], cwd);
			},
			deliver: (text, done) => deliverLive(live, text, done),
			line: text => {
				const all = text.includes('"reset_required"') || text.includes('"type":"issue.soft_deleted"') || text.includes('"type":"issue.restored"');
				for (const [id, key] of signals.keys) if (all || text.includes(key)) signals.due.add(id);
			},
			publish: (text, snapshot) => { liveInbox = text; liveRequests = snapshot; },
			head: async () => {
				const { args: scope, workspace } = await inboxScope(job, cwd);
				const run = (args: string[]) => kata.run(job, [...args, ...scope], cwd, { workspace });
				// Every project's events are one log under store-wide ids, and event ids belong to one daemon: only a project of a located daemon has a head to keep.
				const daemon = workspace ? await daemonOf(job, cwd) : undefined;
				return daemon ? knownProjectHead(cwd, run, platform.env.get("KATA_HOME"), daemon) : projectHead(run);
			},
			now: () => performance.now(),
			setTimer: (fn, ms) => platform.setTimer(fn, ms),
			clearTimer: handle => platform.clearTimer(handle),
			debug,
			replied: () => void verdicts.poll({ live: true, force: true }),
			replies: { get: replyStore.get, load: (ref, re) => replyStore.load(ref, re, showFor(job, cwd)) },
		});
		signals.following = true;
		follower.start();
	}

	function liveAddress(forSid?: string): string | undefined {
		const mode = inboxMode(forSid);
		return host.liveInbox && mode.kind === "session" ? mode.user : undefined;
	}
	function reconcileFollower(ctx: HostContext) {
		const address = liveAddress();
		// A branch may have moved to other messages, and the model may not hold what was delivered on the old one.
		follower?.forgetTold();
		if (!!address === !!follower && followed?.address === address) { void rescopeFollower().catch(debug); return; }
		stopFollower();
		if (address) startFollower(ctx, address);
	}

	// --------------------------------------------------------------- attention

	// What the latest session start decided about attention, for /kata status.
	let attentionRead: AgentHook | undefined;
	const attention = createAttention({ harness: options.attentionHarness, namespace, executable: options.executable, platform, kata, detached: host.detached, owned,
		delegateTeammates: id => delegateTeammates(host.delegateStore, id), log: logFailure("Kata attention skipped") });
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
	const warmRead = (ctx: HostContext, inbox: boolean, contract: boolean) => warm(ctx, readsOf(ctx), { inbox: inbox && !(main(ctx) && !!follower), contract: contract && main(ctx) });
	const prefetch = (ctx: HostContext) => { if (options.prefetch) void warmFor(ctx); };

	const piChild = createPiChild({ namespace, platform, delegateStore: host.delegateStore, delegates, kata, setting, sessionName: () => host.getSessionName?.(), sid, currentId: () => currentId,
		serial, bounded, probe, bind, actor, automaticParentOf, destination, createAutomaticParent, markAutomaticParent, debug });

	const owing = () => settlement.owes() || delegates.owes();

	async function shutdown(ctx: HostContext, reason: ShutdownReason = { kind: "end" }): Promise<void> {
		see(ctx);
		// A delegate's reads live in its own core (the lead's core never holds them) and go when its own session ends.
		if (!main(ctx)) { const own = host.delegateStore.of(ctx); if (own) { delegateReads.delete(own.id); signals.keys.delete(own.id); signals.due.delete(own.id); } }
		if (!main(ctx) && reason.kind !== "delegate") return;
		stopFollower();
		verdicts.stop();
		if (main(ctx)) lists.forget(sid(ctx) ?? "");
		// Left for the fork before the bounded work: pi starts the fork's instance once this shutdown returns or times out.
		const forking = main(ctx) && reason.kind === "fork" ? leaving() : undefined;
		if (forking) forkSources.set(forking.session, forking);
		attention.detachStarted();
		if (reason.kind === "reload" && reason.quiet) return;
		await bounded((async () => {
			await serial(async job => {
				// A host without detached ends runs them before the audit, which a short shutdown may cut off.
				await attention.release()(job);
				const ends = main(ctx) && (reason.kind === "end" || reason.kind === "delegate");
				let ending: Leaving | undefined;
				if (ends) ending = await endLead(job, async () => {
					if (reason.kind === "end") delegates.endTeammates(job);
					// A pi child that started before this lead had a plan made the session's automatic parent itself (see `join` in pi-child.ts),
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
			if (reason.kind === "delegate" && reason.report) await delegates.apply({ type: "reported", id: reason.id, text: reason.report }, NO_JOB);
			if (reason.kind === "delegate" && reason.ended) await delegates.apply({ type: "exited", id: reason.id, outcome: "ended" }, NO_JOB);
		})(), reason.kind === "delegate" ? LIMITS.delegateShutdownMs : LIMITS.shutdownMs);
	}

	const candidateRefs = () => [...new Set([state.plan.parent, configuredRef(), ...state.claimed].filter((ref): ref is string => !!ref))];
	const inboxAddress = (): SessionView["inbox"] => {
		const mode = inboxMode();
		if (mode.kind === "session") return { address: mode.user, ...mode.derived ? { derived: true as const } : {}, delivery: host.liveInbox ? "live" : "per prompt" };
		const why = mode.kind === "unset" && options.sessionInbox?.() && deriveWhy && deriveWhy.sid === currentId ? deriveWhy.source : undefined;
		return { none: mode.kind, ...why !== undefined ? { unconfirmed: why } : {} };
	};
	// A real call, whatever the session knew before: a Kata that stopped mid-session is noticed here.
	async function pingKata(cwd: string): Promise<void> {
		try {
			if (state.scope === "unknown" || state.scope === "down") await probe(NO_JOB, cwd);
			else await kata.run(NO_JOB, ["list", "--limit", "1"], cwd, { timeout: LIMITS.probeMs });
		} catch (error) { if (isUnusable(error)) wentDown(error); else debug(error); }
	}
	async function sessionInbox(ctx: HostContext, opts: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean } = {}): Promise<InboxView> {
		const inbox = inboxAddress();
		if (opts.nativeInbox && !inbox.address) return { none: inbox.none, native: true };
		const hook = opts.nativeInbox && opts.harness ? await suppliedBy(ctx, opts.harness, opts.adapterLoaded) : undefined;
		const native = opts.nativeInbox ? { native: true as const, ...supplies(hook) ? {} : { unsupplied: { kind: hook!.kind === "unknown" ? "unknown" as const : "none" as const, text: hookText(hook!, opts.harness!).replace(/^.*? — /, "") } } } : {};
		if (!inbox.address) return { none: inbox.none };
		// A live follower's snapshot lists every request it holds (its order, its fields); without one, a fresh read does.
		if (main(ctx) && follower && liveRequests) return { address: inbox.address, text: trustedInbox(liveRequests.requests, liveRequests.mine, inbox.address, "", replyStore.get), counts: countInbox(liveRequests.requests, liveRequests.mine), ...native };
		try {
			const { mine, requests } = await readInboxRequests(NO_JOB, ctx.cwd, inbox.address);
			return { address: inbox.address, text: trustedInbox(requests, mine, inbox.address, "", replyStore.get), counts: countInbox(requests, mine), ...native };
		} catch (error) { return { address: inbox.address, failed: messageOf(error), code: error instanceof KataError ? error.code : undefined, ...native }; }
	}
	const agentHooks = (ctx: HostContext, harness: string) => readAgentHooks(args => kata.run(NO_JOB, args, ctx.cwd, { timeout: LIMITS.agentHookMs }), harness);
	const agentHook = async (ctx: HostContext, harness: string) => (await agentHooks(ctx, harness)).contract;

	// What Kata's hook supplies for `harness`; a loaded adapter the host knows of settles a `none` or `unknown` read.
	async function suppliedBy(ctx: HostContext, harness: string, adapterLoaded?: boolean): Promise<AgentHook> {
		const hook = await agentHook(ctx, harness);
		return adapterLoaded && hook.kind !== "hook" ? { kind: "loaded" } : hook;
	}

	const executableSetting = () => options.executableSetting ?? options.executableVars.join(" or ");

	// Kata's answer to the first call of a session, classified; undefined when it answers (or answers for a folder with no project).
	async function startupProblem(cwd: string): Promise<StartupProblem | undefined> {
		if (state.scope === "workspace" || state.scope === "unbound" || state.scope === "bound") return undefined;
		try { await kata.run(NO_JOB, ["list", "--limit", "1"], cwd, { timeout: LIMITS.probeMs }); return undefined; }
		catch (error) {
			if (isUnusable(error)) return { kind: outageKindOf(error), detail: messageOf(error) };
			if (isKataCode(error, "unsupported_version")) { const { version, meets } = kata.release() ?? {}; return { kind: meets === false ? "below" : "unproven", version }; }
			if (!isKataCode(error, "project_not_initialized")) debug(error);
			return undefined;
		}
	}

	async function sessionView(ctx: HostContext, opts: ViewOptions = {}): Promise<SessionView> {
		await pingKata(ctx.cwd);
		// Read once, before the awaits: the actor and the project describe the same plan.
		const parent = state.plan.parent, down = state.scope === "down";
		const identity: { who?: string; error?: string } = down ? { error: state.outage } : await actor(NO_JOB, ctx.cwd).then(who => ({ who, error: undefined }), error => ({ who: undefined, error: messageOf(error) }));
		const read = down || opts.nativeInbox ? undefined : await sessionInbox(ctx);
		const inbox = inboxAddress();
		if (inbox.address && opts.nativeInbox) inbox.delivery = "kata";
		if (read?.failed !== undefined) { inbox.delivery = "failed"; inbox.code = read.code; }
		const reads = leadReads.get(leadKey(sid(ctx))), contract = reads?.contract, contractSource = contractSourceSetting();
		// Kata's hook is only asked about what the plugin leaves to it: the contract, and with the live inbox off, the inbox.
		// With `attention`, the same read also tells who writes session attention, unless the session start decided it (the decision's own read is shown).
		let hook: AgentHook | undefined, attentionHook: AgentHook | undefined = attentionRead;
		if (opts.harness && opts.attention && !attentionRead) {
			const read: AgentHooks = await agentHooks(ctx, opts.harness);
			attentionHook = read.attention;
			if (opts.context === false || opts.nativeInbox) hook = opts.adapterLoaded && read.contract.kind !== "hook" ? { kind: "loaded" } : read.contract;
		} else if (opts.harness && (opts.context === false || opts.nativeInbox)) hook = await suppliedBy(ctx, opts.harness, opts.adapterLoaded);
		const release = kata.release();
		return { hook, attention: opts.attention ? attention.enabled && !attention.hookOwnsRef ? "plugin" : attentionHook : undefined, attentionSplit: opts.attention && attention.enabled && attention.hookOwnsRef, hookHarness: opts.harness, versions: { plugin: opts.plugin, kata: release, host: opts.host, ...opts.hostBelow ? { hostBelow: opts.hostBelow } : {} },
			workspace: path.resolve(ctx.cwd), scope: state.scope, outage: state.outage, outageKind: state.scope === "down" ? state.outageKind : undefined, project: parent ? projectOf(parent) : candidate(ctx.cwd).project ?? await workspaceProject(ctx.cwd),
			actor: identity.who, actorError: identity.error, actorLocal: identity.who !== undefined && actorConfirmed.get(currentId) !== identity.who, teammate: ownTeammate(), inbox, refs: candidateRefs(), counts: read?.counts,
			contract: opts.context === false ? "off" : contract ? new TextEncoder().encode(contract).length : "not-fetched",
			contractError: opts.context === false || contract ? undefined : reads?.contractError, contractSource: opts.context === false ? undefined : contractSource,
			settings: { executable: options.executable, executableSetting: executableSetting(), refGuard: refGuardOn(), liveInbox: !!host.liveInbox, debug: !!debugFileOf(options.debugFile), contractSource, ...options.settingsReport?.() } };
	}

	const completion = createTicketCompletion(kata, () => ({ session: currentId, cwd: workingDir(), defaultProject: setting("KATA_DEFAULT_PROJECT") }), debug, platform);

	return {
		shell,
		session: {
			refreshPlan: (ctx: HostContext) => reloadPlan(ctx, "always") ?? Promise.resolve(false),
			view: sessionView,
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
				const text = startupText(found, executableSetting());
				const outage = found.kind === "notRun" || found.kind === "unreachable";
				// The session changed while Kata was asked. An outage is told per session, and the new session meets it itself; a release or hook problem
				// holds for the whole process, so the session now in front is told.
				const changed = (starting ?? currentId ?? id) !== id;
				if (changed && outage) return undefined;
				if (outage) { if (warnedFor === id) return text; warnedFor = id; }
				uiOf(changed && currentCtx ? currentCtx : ctx)?.notify?.(text, "warning");
				return text;
			},
			inbox: sessionInbox,
			// Whether Kata's own hook supplies the contract for `harness` in this session's folder; a failed read is `unknown`.
			agentHook,
			// The same read, for a host that also decides session attention from it: `contract` as `agentHook` gives it, `attention` for `claude`.
			agentHooks,
			// The session began or switched: bind the plan, follow the inbox live when the host can, start attention.
			// `after` is host work (a delegate's assignment retry) the first context read waits for.
			// `child`: the workspace of a pi child still to join its parent; when Kata does not answer there, nothing starts and the result is undefined: the host runs the session as a main session and starts it again.
			// `forked`: this session is a fork that replaces its source in this process (pi's /fork); it inherits the source's tasks.
			// `live`: ids of the delegates whose runs are still going (a host that loads the plugin again under running children): a resumed lead takes their records back unexited, with nothing settled for them.
			// `attention`: who writes this session's attention, decided from a status read that runs beside the start (`harness`: the one Kata's hook is told, undefined: the plugin writes none; `read`: what the status said, for /kata status); no attention starts before it settles.
			// `wait`: how long the start waits for the bind (default 250 ms; an explicit ref on a host with an attention harness waits for the attention start instead, unless Kata's hook writes that ref's attention).
			async start(ctx: HostContext, begin: { after?: Promise<unknown>; child?: string; forked?: boolean; wait?: number; attention?: Promise<AttentionDecision>; live?: ReadonlySet<string> } = {}): Promise<Lead | undefined> {
				if (!main(ctx)) {
					if (begin.child !== undefined && !await probe(NO_JOB, begin.child)) return undefined;
					see(ctx);
					void Promise.resolve(begin.after).then(() => prefetch(ctx)).catch(debug);
					return lead();
				}
				see(ctx);
				const explicit = configuredRef(), id = sid(ctx);
				// The previous session's address must not be read while the new one binds (the prefetch below, a delegate's core, a hand-back).
				if (derived && derived.sid !== id) { derived = undefined; signals.derived = undefined; }
				stopFollower();
				for (const other of [...leadReads.keys()]) if (other !== leadKey(id)) leadReads.delete(other);
				const address = liveAddress(id);
				prefetch(ctx);
				if (address) startFollower(ctx, address);
				starting = id;
				const switching = serial(job => enterSession(job, ctx, begin));
				void switching.catch(debug).finally(() => { if (starting === id) starting = undefined; });
				deriveThenReconcile(ctx);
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
			async branch(ctx: HostContext) { const lead = await rebind(ctx); if (main(ctx)) { reconcileFollower(ctx); deriveThenReconcile(ctx); } return lead; },
			// The address this session reads, explicit or derived; undefined when it has none.
			address: sessionAddress,
			// The address the plugin derived for the bound session (not an explicit `KATA_INBOX_USER`), or undefined.
			derivedAddress: (): string | undefined => derived && derived.sid === currentId && options.sessionInbox?.() && !setting("KATA_INBOX_USER") ? derived.address : undefined,
			// Resolves once a derive in flight has ended (at most the `whoami` wait): a child about to be started names the lead's address then.
			inboxReady: (): Promise<void> => derivePending ? bounded(derivePending, LIMITS.whoamiMs + 250).then(() => undefined) : Promise.resolve(),
			stopInbox: stopFollower,
			// A move within the session may leave the messages a live request was delivered in behind.
			tree: (ctx: HostContext) => { follower?.forgetTold(); return rebind(ctx); },
			// The model no longer holds what it was told (a compaction): the inbox section carries the delivered requests again.
			forgetTold() { follower?.forgetTold(); },
			input() { reminders = 0; },
			// Whether the session still owes Kata closes: a pending close, a delegate still to settle, or an automatic parent's close the
			// last audit still means to make. A parent it left open on purpose (flagged for a person) is not owed.
			owes: owing,
			// The lead's turn ended: exited delegates are handed back and due closes retried, with the wait `stop` has. For a host
			// that wants no reminder: none is built, and none is counted.
			async settle(ctx: HostContext, signal?: AbortSignal): Promise<void> {
				see(ctx);
				await settleTurn(ctx, signal);
			},
			// `reminded`: the reminders already given this session, for a host that runs each hook in a process of its own and keeps the count itself.
			stop(ctx: HostContext, messages: any[], signal?: AbortSignal, plain = false, waiting = false, reminded?: number): Promise<string | undefined> {
				see(ctx);
				if (reminded !== undefined) reminders = reminded;
				return remind(messages, ctx, signal, plain, waiting);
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
				const read = prompt.plan !== false && !options.native ? reloadPlan(ctx, "delegated")?.then(ok => { fresh = ok; }) : undefined;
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
					if (contract) warnContract(ctx, entry);
					const inbox = main(ctx) && liveInbox !== undefined ? liveInbox : entry.inbox;
					if (turnReads.showsInbox && wantsInbox) sections.inbox = turnReads.inboxEligible ? inbox : "";
					if (main(ctx) && follower && liveRequests && liveRequests.told > 0) sections.inboxTold = true;
					if (sections.inbox) entry.delivered = sections.inbox;
				}
				const record = turnReads?.record ?? (!main(ctx) && !turnReads ? host.delegateStore.of(ctx) : undefined);
				const assigned = record ? delegates.assignment(ctx) : undefined;
				// Known once the inbox read resolved it; a read still running leaves the line out.
				const inboxAddress = record ? turnReads?.entry.address : undefined;
				const namedParent = record && (record.autoItem || isUntracked(record)) ? delegates.namedParent(record) : undefined;
				if (record && assigned) sections.assignment = delegateContext(options.executable, nameOf(record), assigned.ref, assigned.teammate, assigned.binding, { inbox: inboxAddress, citesHandle: record.citesHandle, context: record.contextRefs });
				else if (record && (isUntracked(record) || namedParent)) sections.assignment = untrackedDelegateContext(nameOf(record), { inbox: inboxAddress, parent: namedParent?.ref });
				if (options.native) {
					sections.todoRules = nativeTodoRules(main(ctx));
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
				if (!main(ctx) && !host.delegateStore.of(ctx)) return undefined;
				const { entry } = readsOf(ctx);
				if (inbox !== undefined) entry.delivered = inbox;
				return entry.delivered;
			},
			inbox(ctx: HostContext): string | undefined {
				kickVerdicts(ctx);
				if (main(ctx) && follower) return undefined;
				if (!main(ctx) && !host.delegateStore.of(ctx)) return undefined;
				const reads = readsOf(ctx), { entry, record } = reads;
				const inbox = entry.inbox ?? "";
				let notice: string | undefined;
				if (inbox !== (entry.delivered ?? "")) {
					entry.delivered = inbox;
					notice = tagged("inbox", inbox || "Kata inbox: empty now; the earlier requests need no action.");
				}
				const now = performance.now(), polled = entry.polledAt;
				const due = polled === undefined || (record && signals.following ? signals.due.has(record.id) || now - polled >= LIMITS.followedInboxPollMs : now - polled >= inboxIntervalMs());
				if (!entry.inboxPending && due) { if (record) signals.due.delete(record.id); void warm(ctx, reads, { contract: false }); }
				return notice;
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
				for (const note of state.claimNotes.values()) {
					const why = claimWhy(note);
					if (note.failed || why === "fixed" || why === "kept" || why === "pending" || state.toldClaims.has(note.ref) || namesPlanParent(state.plan.parent, state.aliases, note.ref) || inPlan(note.ref)) continue;
					const line = unboundClaimLine({ kind: "claim", ref: note.ref, parent: state.plan.parent, why, reason: note.reason }, wording);
					if (!line) return undefined;
					state.toldClaims.add(note.ref);
					return line;
				}
				return undefined;
			},
			// A tool is about to run: the text that refuses it for putting a Kata ref into the repository, or undefined (see `refGuard`). Not `todo.guard`, which checks a native todo call.
			refGuard,
			refs: (ctx: HostContext): Known => ({ refs: [...knownRefs(ctx)], projects: [...state.learnedProjects] }),
		},
		todo: {
			// `quiet`: for a call whose result no one reads (a host binding a session at its start): it leaves the lead's owed lines for a result that is shown.
			apply: (ctx: HostContext, op: string, params: any, within: Job, quiet = false) => execute({ ...params, op }, ctx, within, quiet),
			// Queues a one-time line for the lead's next todo result, as `tellLead` does for the core's own features: nothing for a delegate or another session.
			tell: (ctx: HostContext, key: string, line: string): void => tellLead(key, line, ctx),
			// What a Workflow call owes the lead: whether its agents are tracked. Undefined for a delegate or another session.
			workflowAdvice(ctx: HostContext): string | undefined {
				if (!main(ctx) || sid(ctx) !== currentId) return undefined;
				if (!options.trackDelegates?.()) return workflowOffLine;
				return state.plan.local ? workflowLocalLine : workflowTrackedLine(state.plan.parent);
			},
			// A Workflow agent Kata refused: told to the lead with the run's other refusals.
			refused(ctx: HostContext, spawn: { run: string; name: string; reason: string }): void {
				if (main(ctx) && sid(ctx) === currentId) state.refusedSpawns.push(spawn);
			},
			// The owed Workflow lines (untracked agents of a run, refused agents), taken once: for a host that tells them with the prompt.
			workflowLines: (ctx: HostContext): string[] => runNotices(ctx).map(noticeLine),
			// The lead launched a Workflow: the tasks it has in progress and leads wait on it until it ends.
			waitOn(ctx: HostContext, run: { call: string; task?: string; label: string }): void {
				if (!main(ctx) || sid(ctx) !== currentId) return;
				const refs = state.plan.tasks.filter(t => t.status === "in_progress" && leads(t)).map(t => t.ref);
				if (refs.length) state.waits.push({ ...run, refs });
			},
			// A Workflow ended, named by its call's or its task's id: the line telling the lead to review, or undefined when no task is left to review.
			waitEnded(ctx: HostContext, id: string, status?: string): string | undefined {
				if (!main(ctx) || sid(ctx) !== currentId) return undefined;
				const at = state.waits.findIndex(w => w.call === id || w.task === id);
				return at < 0 ? undefined : endedWait(state.waits.splice(at, 1)[0], status);
			},
			// No Workflow is running any more: every wait ends, and its line waits for the lead's next result.
			waitsEnded(ctx: HostContext): void {
				if (!main(ctx) || sid(ctx) !== currentId) return;
				// Each task is named once, by the first ended wait that held it.
				const named = new Set<string>();
				for (const w of state.waits.splice(0)) {
					const refs = w.refs.filter(ref => !named.has(ref) && state.plan.tasks.some(t => t.ref === ref && OPEN.has(t.status) && leads(t)));
					refs.forEach(ref => named.add(ref));
					if (refs.length) tellLead(`wait-ended:${w.call}`, waitEndedLine({ label: w.label, refs }), ctx);
				}
			},
			section: todoSection,
			// The `Kata:` line a refused done for the item named `content` carries, from the plan as last read; undefined when the shell ran nothing it could cite.
			seen: (content: string): string | undefined => {
				const task = state.plan.tasks.find(t => t.content === content && OPEN.has(t.status));
				return task ? state.seen.line(windowKey(task)) : undefined;
			},
			// Runs `fn` as one job of this session: the todo calls and delegate checks `fn` makes run in it one after another, share
			// its Kata reads until a write, and no delegate event, timer or other call runs between them. For a host whose one tool
			// call is several todo calls (OpenCode's todowrite).
			batch,
			command,
			mirror,
			mirrorFailed,
			notice: todoNotice,
			result: todoResult,
			view: viewNotice,
			// The web page of the plan item with this ref as the daemon last printed it, for a terminal link drawn now. Never saved: the address changes between runs.
			urlOf: (ref: string): string | undefined => [...state.plan.tasks, ...state.named].find(t => (t.ticket ?? t.ref) === ref)?.url,
			applyRefusal,
			guard,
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
		delegates: {
			// A delegate beginning arms the verdict cursor (see `./verdicts`), so a verdict on its comments is never missed.
			apply: (event: DelegateEvent, within: Job) => { if (event.type === "started") verdicts.arm(); return delegates.apply(event, within); },
			start: (...args: Parameters<typeof delegates.start>) => { verdicts.arm(); return delegates.start(...args); },
			assignment: delegates.assignment,
			offersTodo: delegates.offersTodo,
			check: delegates.check,
			release: delegates.release,
			reserve: delegates.reserve,
			holdOwnClose: delegates.holdOwnClose,
			untrackedAtSpawn: delegates.untrackedAtSpawn,
			toldAtSpawn: delegates.toldAtSpawn,
			used: delegates.used,
			retryAssignment: delegates.retryAssignment,
			woken: delegates.woken,
			join: piChild.join,
			// The `extraEnv` of a delegate's command that runs Kata: `KATA_AUTHOR` pinned to this session's actor, so no `USER=` or
			// `env -u` in the command moves its Kata calls to another actor. Kata's own order (KATA_AUTHOR, then USER) stands in when
			// Kata does not answer; with neither, this throws the refusal to show the delegate. `onlyWhenMoved`: a host that refuses a
			// changed call (Claude Code's auto mode) and keeps no variable between calls pins only a command that may move the actor.
			async pinnedEnv(command: string, cwd: string, ref?: string, { onlyWhenMoved = false } = {}): Promise<Record<string, string>> {
				if (!shell.commands(command).length || (onlyWhenMoved && !movesActor(command))) return {};
				try { return { KATA_AUTHOR: await actor(NO_JOB, cwd, ref) }; }
				catch (error) {
					const local = setting("KATA_AUTHOR") || setting("USER");
					if (local) return { KATA_AUTHOR: local };
					throw new Error(`Kata did not report the actor this subagent's Kata calls run as (${error instanceof Error ? error.message : String(error)}); run the command again.`);
				}
			},
		},
		offerTickets: completion.offer,
		suggestTickets: completion.suggest,
	};
}

export type { Job };
