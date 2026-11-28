// Generated from core/model.ts; edit there.
import { qualifiedRef, qualifiedRefs, QUALIFIED_REF, QUALIFIED_REF_ONLY, SHORT_ID_ONLY } from "./refs";
import { sha256Hex } from "./sha256";

// The plan vocabulary every core module shares: tasks, plan parents, Kata's issue shape, metadata keys, evidence and the assignment.

export type Status = "pending" | "in_progress" | "completed" | "abandoned" | "blocked";
export const OPEN: ReadonlySet<Status> = new Set(["pending", "in_progress", "blocked"]);
export const WORKING: ReadonlySet<Status> = new Set(["in_progress", "blocked"]);
const openTaskStatus = (value: unknown): Status => value === "in_progress" || value === "blocked" ? value : "pending";
export const closedTaskStatus = (closedReason?: string): "completed" | "abandoned" => closedReason === "wontfix" ? "abandoned" : "completed";
// `released`: started in Kata but marked by no session (its session released it).
// `holder`: another lead session that started this plan task and has not released it (see heldBySession).
export type Task = { ref: string; content: string; phase: string; status: Status; ticket?: string; at?: number; blocker?: string; delegated?: boolean; holder?: string; released?: boolean; review?: boolean; revision?: number; proof?: { message?: string; evidence?: string[] } };
export type Binding = { parent: string; workspace: string; sessionId?: string; auto?: boolean; label?: string };
export type Plan = Partial<Binding> & { workspace: string; tasks: Task[]; local?: boolean; error?: string };
export type Change = { message?: string; evidence?: string[]; reason?: string; remove?: boolean };
// What Kata's close as done needs: evidence, and a message of PROOF_MIN characters (whitespace runs count as one).
export const PROOF_MIN = 40;
// What Kata's close as wontfix needs: a message of WONTFIX_MIN characters.
export const WONTFIX_MIN = 60;
// What `change` lacks of that, as the clause that finishes "cannot be completed without"; undefined when it has proof.
export function proofProblem(change: { message?: string; evidence?: string[] }): string | undefined {
	const message = (change.message || "").replace(/\s+/g, " ").trim().length < PROOF_MIN;
	const evidence = !change.evidence?.some(e => e.trim());
	if (message && evidence) return `a message (${PROOF_MIN}+ characters saying what changed and how it was verified) and evidence`;
	if (message) return `a message of ${PROOF_MIN}+ characters saying what changed and how it was verified`;
	if (evidence) return "evidence";
}
// The message Kata's claim-expiry sweep writes to `work.attention_msg` beside `work.attention: needs-human`.
export const CLAIM_EXPIRED = "claim expired without hand-off";
// An issue carrying the sweep's mark, owned or not; claimed again, it is still marked until recovered.
export const sweepMarked = (issue: KataIssue) => issue.metadata?.[META.attention] === "needs-human" && issue.metadata?.[META.attentionMsg] === CLAIM_EXPIRED;
export const swept = (issue: KataIssue) => !issue.owner && sweepMarked(issue);
// The longest issue title the plugin writes (automatic parents, missions).
export const TITLE_MAX = 120;
// The `work.attention` values Kata 0.24 accepts on a write; an older Kata stored any string.
export const ATTENTION_VALUES: readonly string[] = ["ok", "needs-human", "stuck"];

// An issue as `kata show --json` prints it, and each of its children; only the fields the plugin reads.
// `qualified_id` is printed on children, not on the shown issue itself. Labels are strings (Kata 0.21); the object form is older output.
export type KataIssue = {
	uid: string; short_id: string; qualified_id?: string; project_id: number; title: string;
	status: "open" | "closed"; closed_reason?: string; closed_at?: string; created_at: string;
	revision: number; owner?: string; assignment_expires_on?: string | null; labels?: (string | { label: string })[]; metadata?: Record<string, unknown>;
};
// The teammate an issue carries in its metadata: a string, "" when it has none or holds anything else. Self-contained: a detached end's script embeds its source.
export function teammateOf(issue: { metadata?: Record<string, unknown> }): string {
	const teammate = issue.metadata?.teammate;
	return typeof teammate === "string" ? teammate : "";
}
// Who an ownership check runs for. `teammate` absent: the session's own. `takeover`: the caller takes a plan task over from the
// session holding it. `ticket`: the issue is a ticket item's ticket, which keeps the actor and teammate rule alone.
export type Who = { teammate?: string; delegate?: boolean; takeover?: boolean; ticket?: boolean };

// What an ownership check may do. `mayClaim`: claim an unowned issue (`true`), or only accept it unowned (`"check"`). `allowClosed`: a closed
// issue passes. `revision`: the issue must still be at it. `who`: see Who.
export type OwnedOptions = { mayClaim?: boolean | "check"; allowClosed?: boolean; revision?: number; who?: Who };

// The revision an issue read at `read` has after one write of ours: every write bumps it by one.
export const nextRevision = (read: Pick<KataIssue, "revision">) => read.revision + 1;
// Whether `after`, a write's output, shows that write alone changed the issue read as `read`: still `owner`'s, revision one higher.
export const ownWriteLanded = (after: KataIssue, owner: string, read: KataIssue) => after.owner === owner && after.revision === nextRevision(read);

type KataComment = { body: string; teammate?: string };
export type KataShow = { issue: KataIssue; children?: KataIssue[]; comments?: KataComment[] };

// The plan task metadata key naming the lead session that created the task, then the one that last started or blocked it.
export const SESSION_KEY = "todo.session";
// The Kata metadata keys the plugin reads and writes on plan tasks, delegates and parents (`teammateOf` below keeps its own literal: a detached end embeds its source).
export const META = { phase: "todo.phase", status: "todo.status", removed: "todo.removed", attention: "work.attention", attentionMsg: "work.attention_msg", teammate: "teammate" } as const;
// The session holding an open, started or blocked plan task, when it is none of `own` (this session and the sessions it was
// forked from). Pending and closed tasks, tasks without the key and other issues are held by no session. No `own`: unknown.
export function heldBySession(issue: Pick<KataIssue, "status" | "metadata">, own: readonly string[]): string | undefined {
	const meta = issue.metadata, session = meta?.[SESSION_KEY];
	if (!own.length || issue.status !== "open" || typeof meta?.[META.phase] !== "string" || typeof session !== "string" || !session) return undefined;
	return WORKING.has(openTaskStatus(meta[META.status])) && !own.includes(session) ? session : undefined;
}
// The start of every refusal for a plan task another session holds.
export const heldMessage = (ref: string, holder: string) => `Plan task ${ref} was started by another session (${holder}), which has not released it`;

// Whether an issue carries `label`; Kata lists labels as strings or as `{ label }` objects.
export const hasLabel = (issue: Pick<KataIssue, "labels">, label: string) => (issue.labels ?? []).some(l => (typeof l === "string" ? l : l?.label) === label);

// Kata children as plan tasks, oldest first. Which children are plan tasks is the caller's choice (a lead's plan holds those with
// a phase; a pi child may also name any other open child). What only the asker knows is its own: whether a delegate of another
// teammate holds a task, and which session started it.
export function tasksOf(children: readonly KataIssue[], parent: string, rule: { delegated(issue: KataIssue): boolean; holder(issue: KataIssue): string | undefined }): Task[] {
	return [...children]
		.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
		.map(c => {
			const meta = c.metadata ?? {}, phase = meta[META.phase];
			let status: Status;
			if (c.status === "closed") status = meta[META.status] === "abandoned" ? "abandoned" : closedTaskStatus(c.closed_reason);
			else status = openTaskStatus(meta[META.status]);
			return {
				ref: qualifiedRef(c, parent),
				content: c.title,
				phase: typeof phase === "string" ? phase : "",
				revision: c.revision,
				at: Date.parse(c.created_at),
				delegated: rule.delegated(c),
				holder: rule.holder(c),
				released: status === "in_progress" && !meta[SESSION_KEY] ? true : undefined,
				review: hasLabel(c, "needs-review"),
				status,
				blocker: status === "blocked" ? meta[META.attentionMsg] as string | undefined : undefined,
			};
		});
}

// A mission: the issue the plugin makes, under the plan parent, to record the run of a delegate that had no issue of its own
// (see delegates.ts). It is closed without proof of a change, so it adds no evidence to its parent's close.
export const missionKey = (namespace: string) => `${namespace}.mission`;
export const isMission = (namespace: string, issue: Pick<KataIssue, "metadata">) => issue.metadata?.[missionKey(namespace)] === "true";
// The close of a mission, by its delegate's settle or, when that settle could not close it (cut off, killed, a pi child's close
// throttled), by the automatic parent's audit. The message names the mission: with Kata's close throttle on, a close that
// repeats a sibling's message is refused (`duplicate_message`).
export const missionCloseArgs = (ref: string) => ["close", ref, "--audit-no-change", "--message", `${ref} records the run of a subagent that had no Kata issue of its own; its report is in the comments. The lead verifies any change the run made.`,
	"--evidence", evidenceValue("no-change-audit", "Records a subagent run, not a verified change; any change the run made is the lead's to verify.")];

// What marks a session's automatic parent, the issue the plugin makes for a plan that serves no existing one: its metadata
// keys (the flag, the session that owns it, the workspace it was made from) and its label.
export const sessionParentKeys = (namespace: string) => ({ auto: `${namespace}.auto_parent`, session: `${namespace}.session_id`, workspace: `${namespace}.workspace`, label: `${namespace}-session` });

// Every evidence type Kata's `close` takes. `field`: where the type's value sits on a recorded evidence item (a list for paths).
// `flag`, `hint`, `note`: the types the model is told to supply, by close flag, by `<kind>:<value>` form and by what limits them.
type EvidenceSpec = { kind: string; field: string; flag?: string; hint?: string; note?: string };
export const EVIDENCE: readonly EvidenceSpec[] = [
	{ kind: "commit", field: "sha", flag: "--commit", hint: "<sha>" },
	{ kind: "test", field: "command", flag: "--test", hint: "<cmd>" },
	{ kind: "pr", field: "url", flag: "--pr", hint: "<url>", note: "a merged PR only" },
	{ kind: "reviewed-paths", field: "paths", flag: "--reviewed", hint: "<path>" },
	{ kind: "external", field: "account" },
	{ kind: "no-change-audit", field: "rationale" },
	{ kind: "duplicate-of", field: "issue_ref" },
	{ kind: "superseded-by", field: "issue_ref" },
];
// An `--evidence` value.
export const evidenceValue = (kind: string, value: string) => `${kind}:${value}`;
// The evidence types as `--evidence` values, for the model to supply.
export const EVIDENCE_FORMS = EVIDENCE.filter(e => e.hint).map(e => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
// The evidence flags of `kata close` as the model reads them: the test form first, the rest as alternatives, the limited ones last.
export const CLOSE_EVIDENCE_FLAGS = (() => {
	const others = EVIDENCE.filter(e => e.flag && e.kind !== "test");
	const flags = [...others.filter(e => !e.note), ...others.filter(e => e.note)].map(e => e.note ? `${e.flag} for ${e.note}` : e.flag!);
	return `--test '<command>' (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
})();

// The sentence of a delegate's context that names its issue and teammate, and its reader.
export const assignmentText = (ref: string, teammate: string) => `Your Kata issue is ${ref}; your teammate is ${teammate}.`;
export function parseAssignment(text: string): { ref: string; teammate: string } | undefined {
	const match = /Your Kata issue is ([^;\s]+); your teammate is (\S+?)\.(?:\s|$)/.exec(text);
	return match ? { ref: match[1], teammate: match[2] } : undefined;
}

// Whether `issue` is the automatic parent of session `owner`: made for that session, and marked as automatic, or unmarked (the mark
// lands after the issue exists) while `saved` says an earlier bind or the audit's own list holds it as one. `saved: false` overrides the mark.
export function isAutomaticParent(namespace: string, issue: Pick<KataIssue, "metadata">, owner: string | undefined, saved?: boolean): boolean {
	const keys = sessionParentKeys(namespace), marker = issue.metadata?.[keys.auto];
	return saved !== false && (marker === true || (marker === undefined && saved === true)) && issue.metadata?.[keys.session] === owner;
}

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n") : "";
}
// A delegate's report out of its messages' contents, oldest first: the text of the last one that has any (a failed or cut-off
// turn can end on one without).
export const lastText = (contents: readonly unknown[]): string | undefined => contents.map(content => textOf(content).trim()).filter(Boolean).at(-1);

// How a host's todo tool is named and used, in the advice its model reads: every message of the core names the host's own tool.
export interface ToolWording {
	tool: string;
	// Sentences: how to load the plan again, how to make one, and the same as the step a call skipped.
	refresh: string;
	plan: string;
	planFirst: string;
	// What to do about open tasks a new plan leaves out.
	leftOut: string;
	// Clauses: how to repeat a refused call as a takeover, how to take a held task over before delegating it, and how to plan
	// work as child issues of `ticket`.
	retryTakeover: string;
	takeOverFirst: string;
	planUnder(ticket: string): string;
	// What the host calls its own todo list in the notes and comments the core writes when it mirrors that list; absent: "the todo list".
	list?: string;
	// Whether the host feeds the agent's own `kata claim` to the plugin (see RULES.heldClaims).
	feedsClaims: boolean;
}
// The `todo` tool of pi, which takes ops. (omp's own tool takes the same ops, but has no takeover or ref parameter: see NATIVE_WORDING.)
export const TODO_WORDING: ToolWording = {
	tool: "todo",
	refresh: "Use todo op=view to refresh.",
	plan: "Use todo op=init.",
	planFirst: "Call todo op=init first.",
	leftOut: "To replace them, call init again with replace: true.",
	retryTakeover: "repeat the call with takeover: true",
	takeOverFirst: "todo start with takeover: true",
	feedsClaims: true,
	planUnder: ticket => `todo init with ref ${ticket}`,
};

// omp's own todo tool, whose list is mirrored into Kata. It has no `replace`, `takeover` or `ref` parameter: a held task is taken over by
// the user's `/todo takeover`, and the plan parent is set by `kata claim` or `/todo ref`.
export const NATIVE_WORDING: ToolWording = {
	...TODO_WORDING,
	leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
	retryTakeover: "ask the user to run /todo takeover with the task's text",
	takeOverFirst: "ask the user to run /todo takeover with the task's text",
	// The plan already has its parent when this is read, and a parent never changes: work several items share is split into child issues of the ticket.
	planUnder: ticket => `create each one with kata create --parent ${ticket}`,
	list: "omp's todo list",
};

// Structured single-issue identities and qualified refs printed in output.
export function outputRefs(text: string): { lines: string[]; refs: string[] } {
	const lines: string[] = [];
	for (const row of text.split("\n")) {
		try { const issue = JSON.parse(row)?.issue; const ref = issue?.qualified_id || issue?.short_id; if (typeof ref === "string" && (QUALIFIED_REF_ONLY.test(ref) || SHORT_ID_ONLY.test(ref))) lines.push(ref); } catch { /* not JSON */ }
		const match = /^OK (?:show|create|next|claim) (?:issue=)?(\S+)/.exec(row.trim());
		if (match && (QUALIFIED_REF_ONLY.test(match[1]) || SHORT_ID_ONLY.test(match[1]))) lines.push(match[1]);
	}
	return { lines, refs: qualifiedRefs(text) };
}

// The ticket a todo item names: a strict `<project>#<short_id>: <action>` prefix.
// A bare short id, a ref inside the text, or a prefix with no action is no name.
export function itemTicket(content: string): { ref: string; action: string } | undefined {
	const match = new RegExp(`^(${QUALIFIED_REF}):\\s+(\\S[\\s\\S]*)$`).exec(content.trim());
	return match ? { ref: match[1], action: match[2] } : undefined;
}

// Valid for Kata labels and safe inside a project#id ref.
export function slug(text: string | undefined, keepCase = false): string | undefined {
	const value = (keepCase ? text ?? "" : (text ?? "").toLowerCase()).replace(keepCase ? /[^A-Za-z0-9._-]+/g : /[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 64).replace(/[-._]+$/, "");
	return value || undefined;
}

export function digest(...parts: string[]): string {
	return sha256Hex(parts.join("\u0000")).slice(0, 24);
}
