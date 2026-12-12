// Generated from core/model.ts; edit there.
import { escapeRegExp, qualifiedRef, qualifiedRefs, QUALIFIED_REF, QUALIFIED_REF_ONLY, SHORT_ID_ONLY } from "./refs";
import { sha256Hex } from "./sha256";

// The plan vocabulary every core module shares: tasks, plan parents, Kata's issue shape, metadata keys, evidence and the assignment, and the record guards `isRecord` and `asRecord`.

export type Status = "pending" | "in_progress" | "completed" | "abandoned" | "blocked";
export const OPEN: ReadonlySet<Status> = new Set(["pending", "in_progress", "blocked"]);
export const WORKING: ReadonlySet<Status> = new Set(["in_progress", "blocked"]);
const openTaskStatus = (value: unknown): Status => value === "in_progress" || value === "blocked" ? value : "pending";
// The close reasons that claim no work was done: a task closed under one was abandoned, not completed, and proves no change.
export const NO_PROOF_REASONS: ReadonlySet<string> = new Set(["wontfix", "duplicate", "superseded"]);
export const closedTaskStatus = (closedReason?: string): "completed" | "abandoned" => NO_PROOF_REASONS.has(closedReason ?? "") ? "abandoned" : "completed";
// `released`: started in Kata but marked by no session (its session released it).
// `holder`: another lead session that started this plan task and has not released it (see heldBySession).
export type Task = { ref: string; content: string; phase: string; status: Status; ticket?: string; url?: string; at?: number; blocker?: string; delegated?: boolean; holder?: string; released?: boolean; review?: boolean; handedBack?: string; revision?: number; proof?: { message?: string; evidence?: string[] }; pr?: string; /** The https `work.pr_url` of an open task: the PR its work waits on. */ prUrl?: string; /** Parked on the merge of its `prUrl`: marked done in the list, its issue open. */ waiting?: true };
export type Binding = { parent: string; workspace: string; sessionId?: string; auto?: boolean; label?: string };
export type Plan = Partial<Binding> & { workspace: string; tasks: Task[]; local?: boolean; error?: string };
// `linked`: the Docbank selector each `attachment:<id>` in `evidence` came from (a `docbank:` value the plugin linked before the close), kept so the record can show both.
export type Change = { message?: string; evidence?: string[]; reason?: string; remove?: boolean; linked?: Record<string, string>; pr?: string };
// What Kata's close as done needs: evidence, and a message of PROOF_MIN characters (whitespace runs count as one).
// A short message is not refused for its length alone: the plugin appends the evidence (proofMessage), and the length is checked on what Kata receives.
export const PROOF_MIN = 40;
// What Kata's close as wontfix needs: a message of WONTFIX_MIN characters.
export const WONTFIX_MIN = 60;
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
// The agent's message as recorded: as written from PROOF_MIN characters, else its words followed by the evidence it cites.
export function proofMessage(change: { message?: string; evidence?: string[] }): string {
	const said = squeeze(change.message || "");
	if (said.length >= PROOF_MIN) return change.message!;
	const cited = (change.evidence ?? []).filter(e => e.trim()).map(squeeze);
	return cited.length ? `${said}; verified by ${cited.join(", ")}` : said;
}
// What `change` lacks of that, as the clause that finishes "cannot be completed without"; undefined when it has proof.
// `tail`: the text the plugin sends after the message (the task wrapper); given, the message as sent must reach PROOF_MIN. Kata counts bytes, this counts UTF-16 units, so the plugin is never looser.
export function proofProblem(change: { message?: string; evidence?: string[] }, tail?: string): string | undefined {
	const blank = !squeeze(change.message || "");
	const evidence = !change.evidence?.some(e => e.trim());
	if (blank && evidence) return `a message (saying what changed and how it was verified) and evidence`;
	if (blank) return "a message saying what changed and how it was verified";
	if (evidence) return "evidence";
	if (tail !== undefined && squeeze(`${proofMessage(change)} ${tail}`).length < PROOF_MIN) return `a message that, with the evidence and task the plugin adds, reaches ${PROOF_MIN} characters`;
}
// The message Kata's claim-expiry sweep writes to `work.attention_msg` beside `work.attention: needs-human`.
export const CLAIM_EXPIRED = "claim expired without hand-off";
// An issue carrying the sweep's mark, owned or not; claimed again, it is still marked until recovered.
export const sweepMarked = (issue: KataIssue) => issue.metadata?.[META.attention] === "needs-human" && issue.metadata?.[META.attentionMsg] === CLAIM_EXPIRED;
export const swept = (issue: KataIssue) => !issue.owner && sweepMarked(issue);
export const TITLE_MAX = 120;
// The title of an automatic parent nothing named; its body then lists the delegates, and the first two name it (see delegatesTitle).
export const NAMELESS_PLAN_TITLE = "Todo plan: tasks";
const oneLine = (text: string | undefined, max: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
// What names a delegate in its parent's title: what the lead asked of it, else its name.
export const delegateLabel = (d: { name?: string; description?: string }) => oneLine(d.description, TITLE_MAX) || oneLine(d.name, TITLE_MAX);
// A delegate's line in its automatic parent's body.
export function delegateEntry(d: { name?: string; description?: string }): string | undefined {
	const name = oneLine(d.name, 80), description = oneLine(d.description, 200);
	const text = name && description && name !== description ? `${name}: ${description}` : name || description;
	return text ? `- ${text}` : undefined;
}
// The title once a second delegate joins: the words the two labels start with in common (two or more), else the first label with the count.
export function delegatesTitle(first: string, second: string, count: number): string {
	const a = first.split(" "), b = second.split(" ");
	let shared = 0;
	while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
	const prefix = a.slice(0, shared).join(" ").replace(/[\s:,;.\u2014-]+$/, "");
	return shared >= 2 && prefix ? prefix : `${first.slice(0, TITLE_MAX - 20)} (${count} delegates)`;
}
// The `work.attention` values Kata 0.24 accepts on a write; an older Kata stored any string.
export const ATTENTION_VALUES: readonly string[] = ["ok", "needs-human", "stuck"];

// An issue as `kata show --json` prints it, and each of its children; only the fields the plugin reads.
// `qualified_id` is printed on children, not on the shown issue itself. Labels are strings (Kata 0.21); the object form is older output.
export type KataIssue = {
	uid: string; short_id: string; qualified_id?: string; project_id: number; title: string;
	status: "open" | "closed"; closed_reason?: string; closed_at?: string; created_at: string;
	body?: string; web_url?: string; revision: number; owner?: string; assignment_expires_on?: string | null; blocked_by?: { qualified_id?: string; short_id?: string; status?: string }[] | null; labels?: (string | { label: string })[]; metadata?: Record<string, unknown>;
};
// The issue's `web_url` as a link target: an `http` or `https` URL with no whitespace or control character (C0, DEL, C1), else undefined.
// Kata prints it only when its web UI is served. Self-contained checks only: the value reaches a terminal's hyperlink.
export function webUrl(value: unknown): string | undefined {
	return typeof value === "string" && /^https?:\/\/[^\s\u0000-\u001f\u007f-\u009f]+$/i.test(value) ? value : undefined;
}
// The teammate an issue carries in its metadata: a string, "" when it has none or holds anything else. Self-contained: a detached end's script embeds its source.
export function teammateOf(issue: { metadata?: Record<string, unknown> }): string {
	const teammate = issue.metadata?.teammate;
	return typeof teammate === "string" ? teammate : "";
}
// Whether an issue is still the one an end was guarded against: its owner is the guard's and its teammate is one of the guard's. One rule for the awaited end and the
// detached script, which embeds its source and `teammateOf`'s: it uses nothing else.
export function ownedBy(issue: { owner?: string; metadata?: Record<string, unknown> }, guard: { owner: string; teammates: readonly string[] }): boolean {
	return (issue.owner ?? "") === guard.owner && guard.teammates.includes(teammateOf(issue));
}
// Who an ownership check runs for. `teammate` absent: the session's own. `takeover`: the caller takes a plan task over from the
// session holding it. `ticket`: the issue is a ticket item's ticket, which keeps the actor and teammate rule alone.
export type Who = { teammate?: string; delegate?: boolean; takeover?: boolean; ticket?: boolean };

// What an ownership check may do. `mayClaim`: claim an unowned issue (`true`), or only accept it unowned (`"check"`). `allowClosed`: a closed
// issue passes. `revision`: the issue must still be at it. `known`: the issue as the caller already read it (a row of the parent's children), checked in place of a `kata show`; the first guarded write after it catches a change since. `who`: see Who.
export type OwnedOptions = { mayClaim?: boolean | "check"; allowClosed?: boolean; revision?: number; who?: Who; known?: KataIssue };

// The revision an issue read at `read` has after one write of ours: every write bumps it by one.
export const nextRevision = (read: Pick<KataIssue, "revision">) => read.revision + 1;
// Whether `after`, a write's output, shows that write alone changed the issue read as `read`: still `owner`'s, revision one higher.
export const ownWriteLanded = (after: KataIssue, owner: string, read: KataIssue) => after.owner === owner && after.revision === nextRevision(read);

// `uid` and `handle` (`c:<suffix>`, valid only on the comment's own issue) are what Kata answers for a comment read back with `show`.
type KataComment = { body: string; teammate?: string; uid?: string; handle?: string };
// What a delegate's report comment starts with, whether on its own issue or, for an untracked run, on the plan parent.
export const REPORT_HEADING = "Report from subagent";
// The plugin's note that a delegate exited without closing its issue; it carries no teammate, so the body is how it is told from a user's own reply.
export const exitNoteBody = (name: string, outcome: string) => `Subagent ${name} ${outcome} without closing its Kata issue. Review the work and supply evidence before closing.`;
export const isExitNote = (body: string) => /^Subagent .+ without closing its Kata issue\. Review the work/.test(body);
// `web_url` sits at the top level: the shown issue itself carries none (its children each do).
export type KataShow = { issue: KataIssue; web_url?: string; labels?: { label: string }[]; children?: KataIssue[]; comments?: KataComment[]; comments_truncated?: boolean };

// The plan task metadata key naming the lead session that created the task, then the one that last started or blocked it.
export const SESSION_KEY = "todo.session";
// The Kata metadata keys the plugin reads and writes on plan tasks, delegates and parents (`teammateOf` above spells the key `teammate` itself: a detached end embeds its source, with `ownedBy`'s).
export const META = { phase: "todo.phase", status: "todo.status", removed: "todo.removed", attention: "work.attention", attentionMsg: "work.attention_msg", prUrl: "work.pr_url", teammate: "teammate" } as const;
// The label every plan task carries, so a ready queue read with `--no-label kata-plan` leaves a lead's plan tasks out.
export const PLAN_LABEL = "kata-plan";
// `<actor>/<teammate>` with both parts non-empty is a session inbox; anything else is a person's.
export const isSessionAddress = (address: string) => /^[^/]+\/[^/]/.test(address);
// The label that marks an issue for a person to review: a handed-back task, a dropped close, a flagged parent.
export const NEEDS_REVIEW = "needs-review";
// What a lead writes in a delegate's task text to close the issue itself: the delegate then exits with it open and hands it back quietly.
// The phrase is refused by a negation (`not`, `never`, `cannot`, a word ending in `n't`) directly before it, with only spaces, tabs, emphasis marks, backticks,
// quotes, an opening bracket, an optional `to` and an optional `ever` (in either order) between. A comma, colon or dash may sit only between the negation and `ever`
// ("Never, ever leave"). Any other word, a line break, or punctuation right before the phrase ends the negation, so "Do not merge it, leave…",
// "Don't forget to leave…" and "If not, leave…" still ask. The plural "leave the Kata issues open" counts the same as the singular. A refusal wins over a request (see the spawn checks in delegates.ts).
export const LEAVE_OPEN = "leave the Kata issue open";
const PHRASE = escapeRegExp(LEAVE_OPEN).replace("issue", "issues?").replace(/ /g, "\\s+"), SOFT = "[ \\t*_~`\"'\u201c\u201d\u2018\u2019\u00ab\u00bb(\\[{<]+", HARD = "[ \\t*_~`\"'\u201c\u201d\u2018\u2019\u00ab\u00bb(\\[{<,:\\-\u2013\u2014]+";
const NEGATION = `(?:\\b\\w*n['\u2019]t|\\bnot|\\bnever|\\bcannot)(?:(?:${HARD}ever[)\\]}>]*)?(?:${SOFT}to)?|${SOFT}to${SOFT}ever[)\\]}>]*)${SOFT}`;
const LEAVE_OPEN_ASKED = new RegExp(`(?<!${NEGATION})${PHRASE}`, "i"), LEAVE_OPEN_REFUSED = new RegExp(`(?<=${NEGATION})${PHRASE}`, "i");
export const asksLeaveOpen = (text: string) => LEAVE_OPEN_ASKED.test(text);
export const refusesLeaveOpen = (text: string) => LEAVE_OPEN_REFUSED.test(text);
// The two sentences a hand-back leaves on an issue the delegate did not close: `work.attention_msg` beside needs-human, and the `kata notify` to the lead.
// A later close finds what the plugin wrote by matching them, so each matcher is built from its sentence.
export const handBackAttention = (name: string, exited: string) => `Subagent ${name} ${exited} without closing its issue; review its report and verification.`;
export const handBackNotice = (name: string, exited: string, ref: string) => `Subagent ${name} ${exited} without closing ${ref}; review it, then close or reassign it.`;
const sentenceMatcher = (build: (name: string, exited: string, ref: string) => string) => {
	const text = escapeRegExp(build("\u0001n", "\u0001e", "\u0001r"));
	return new RegExp(`^${text.replace("\u0001n", "(.+)").replace("\u0001e", "\\w+").replace("\u0001r", "\\S+")}$`);
};
const HAND_BACK_ATTENTION = sentenceMatcher(handBackAttention), HAND_BACK_NOTICE = sentenceMatcher(handBackNotice);
export const isHandBackAttention = (text: unknown) => typeof text === "string" && HAND_BACK_ATTENTION.test(text);
// The delegate a hand-back's attention message names.
export const handedBackBy = (text: unknown) => typeof text === "string" ? HAND_BACK_ATTENTION.exec(text)?.[1] : undefined;
export const isHandBackNotice = (text: unknown) => typeof text === "string" && HAND_BACK_NOTICE.test(text);
export const reviewLabelArgs = (ref: string, on = true) => ["label", on ? "add" : "rm", ref, NEEDS_REVIEW];
// The session holding an open, started or blocked plan task, when it is none of `own` (this session and the sessions it was
// forked from). Pending and closed tasks, tasks without the key and other issues are held by no session. No `own`: unknown.
export function heldBySession(issue: Pick<KataIssue, "status" | "metadata">, own: readonly string[]): string | undefined {
	const meta = issue.metadata, session = meta?.[SESSION_KEY];
	if (!own.length || issue.status !== "open" || typeof meta?.[META.phase] !== "string" || typeof session !== "string" || !session) return undefined;
	return WORKING.has(openTaskStatus(meta[META.status])) && !own.includes(session) ? session : undefined;
}
export const heldMessage = (ref: string, holder: string) => `Plan task ${ref} was started by another session (${holder}), which has not released it`;

// Whether an issue carries `label`; Kata lists labels as strings or as `{ label }` objects.
export const hasLabel = (issue: Pick<KataIssue, "labels">, label: string) => (issue.labels ?? []).some(l => (typeof l === "string" ? l : l?.label) === label);

// The PR a plan task is parked on: its issue says it waits for review (`needs-human`) and names the PR. A `work.pr_url` alone, which the agent's own `kata meta set` may have written, parks nothing.
const parkedOn = (meta: Record<string, unknown>): string | undefined => {
	const url = meta[META.prUrl];
	return meta[META.attention] === "needs-human" && typeof url === "string" && url ? url : undefined;
};
// What a block's `evidence` names as the PR the task waits on: the one `pr:<https URL>` entry (a space after `pr:` is dropped), undefined when there is none; other kinds are ignored.
// More than one entry, or a value that is not an `https` URL, is refused.
const HTTPS_URL = /^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/;
const httpsUrl = (value: unknown): string | undefined => typeof value === "string" && HTTPS_URL.test(value) ? value : undefined;
export function parkedPr(evidence?: readonly string[]): string | undefined {
	const cited = (evidence ?? []).map(e => e.trim()).filter(e => e.startsWith("pr:")).map(e => e.slice("pr:".length).trim());
	if (!cited.length) return undefined;
	if (cited.length !== 1 || !HTTPS_URL.test(cited[0])) throw new Error(`block takes at most one pr:<https URL> in evidence (got ${cited.map(c => `pr:${c}`).join(", ")}); nothing changed.`);
	return cited[0];
}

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
				url: webUrl(c.web_url),
				content: c.title,
				phase: typeof phase === "string" ? phase : "",
				revision: c.revision,
				at: Date.parse(c.created_at),
				delegated: rule.delegated(c),
				holder: rule.holder(c),
				released: status === "in_progress" && !meta[SESSION_KEY] ? true : undefined,
				review: hasLabel(c, NEEDS_REVIEW),
				handedBack: status === "pending" && hasLabel(c, NEEDS_REVIEW) ? handedBackBy(meta[META.attentionMsg]) : undefined,
				status,
				blocker: status === "blocked" ? meta[META.attentionMsg] as string | undefined : undefined,
				pr: status === "blocked" ? parkedOn(meta) : undefined,
				prUrl: c.status === "closed" ? undefined : httpsUrl(meta[META.prUrl]),
				waiting: c.status !== "closed" && meta[META.status] === "completed" && httpsUrl(meta[META.prUrl]) ? true as const : undefined,
			};
		});
}

// A legacy mission issue: the closed issue an earlier version made, under the plan parent, to record the run of a delegate that had no issue of
// its own. Sessions saved before then still hold them; the plugin reads them (they add no evidence to their parent's close) and
// no longer makes one.
export const missionKey = (namespace: string) => `${namespace}.mission`;
export const isMission = (namespace: string, issue: Pick<KataIssue, "metadata">) => issue.metadata?.[missionKey(namespace)] === "true";
// The close of a legacy mission issue its delegate's settle never closed, by the automatic parent's audit: as wontfix, which claims no work was
// done. The message names the mission: with Kata's close throttle on, a close that repeats a sibling's message is refused (`duplicate_message`).
export const missionCloseArgs = (ref: string) => ["close", ref, "--wontfix", "--message", `${ref} recorded the run of a subagent that had no Kata issue of its own, in an earlier version of the plugin; its report is in the comments. Closed without a claim that any work was completed.`];

// What marks a session's automatic parent, the issue the plugin makes for a plan that serves no existing one: its metadata
// keys (the flag, the session that owns it, the workspace it was made from, the parent a plan moved to from it) and its label.
export const sessionParentKeys = (namespace: string) => ({ auto: `${namespace}.auto_parent`, session: `${namespace}.session_id`, title: `${namespace}.parent_title`, titled: `${namespace}.parent_title_from_delegates`, workspace: `${namespace}.workspace`, moved: `${namespace}.moved_to`, label: `${namespace}-session` });
// The metadata a delegate's issue carries under the host's namespace: the subagent that holds it, the id its own session has in AgentsView and, for a host that observes its delegates, their run state and parent agent. Hosts name keys of another namespace through it too.
export const delegateKeys = (namespace: string) => ({
	subagent: `${namespace}.subagent_id`, archive: `${namespace}.delegate_session_id`,
	status: `${namespace}.status`, parentAgent: `${namespace}.parent_agent_id`,
	name: `${namespace}.subagent_name`, run: `${namespace}.workflow_run`, runAgent: `${namespace}.workflow_agent`, workflowName: `${namespace}.workflow_name`,
});
// The id AgentsView lists a delegate's session under: the host's own session id behind the prefix AgentsView gives that host's sessions.
const ARCHIVE_PREFIX: Record<string, string> = { claude: "agent-", omp: "omp:", pi: "pi:", opencode: "opencode:" };
export const archiveId = (namespace: string, sessionId: string): string | undefined => namespace in ARCHIVE_PREFIX ? `${ARCHIVE_PREFIX[namespace]}${sessionId}` : undefined;
// The id AgentsView lists a lead's session under: Claude Code's own session id as it is, the other hosts' behind their prefix.
export const leadArchiveId = (namespace: string, sessionId: string): string | undefined => namespace === "claude" ? sessionId : archiveId(namespace, sessionId);

// Every evidence type Kata's `close` takes. `field`: where the type's value sits on a recorded evidence item (a list for paths).
// `flag`, `hint`, `note`: the types the model is told to supply, by close flag, by `<kind>:<value>` form and by what limits them.
type EvidenceSpec = { kind: string; field: string; flag?: string; hint?: string; note?: string };
export const EVIDENCE: readonly EvidenceSpec[] = [
	{ kind: "commit", field: "sha", flag: "--commit", hint: "<sha>" },
	{ kind: "test", field: "command", flag: "--test", hint: "<cmd>" },
	{ kind: "pr", field: "url", flag: "--pr", hint: "<url>", note: "a merged PR only" },
	{ kind: "reviewed-paths", field: "paths", flag: "--reviewed", hint: "<path>" },
	{ kind: "external", field: "account", hint: "<where the work was done>" },
	{ kind: "no-change-audit", field: "rationale" },
	{ kind: "duplicate-of", field: "issue_ref" },
	{ kind: "superseded-by", field: "issue_ref" },
];
export const evidenceValue = (kind: string, value: string) => `${kind}:${value}`;
// Each value once: two selectors naming one file link to one attachment, which a close cites once.
export const evidenceArgs = (values: Iterable<string>) => [...new Set(values)].flatMap(value => ["--evidence", value]);
// A `docbank:<node id | absolute path>` evidence value: the plugin links the file to the issue the close targets and cites it as an attachment.
export const DOCBANK = "docbank:";
// The selector of a `docbank:` value ("" when empty); undefined for any other evidence.
export const docbankSelector = (value: string): string | undefined => { const text = value.trim(); return text.startsWith(DOCBANK) ? text.slice(DOCBANK.length).trim() : undefined; };
export const attachmentEvidence = (id: string) => `attachment:${id}`;
// The evidence as a person reads it in a record: a linked attachment beside the Docbank selector it came from.
export const shownEvidence = (change: Pick<Change, "evidence" | "linked">): string[] =>
	(change.evidence ?? []).map(value => { const id = value.startsWith("attachment:") ? value.slice("attachment:".length) : undefined, selector = id ? change.linked?.[id] : undefined; return selector ? `${DOCBANK}${selector} (${value})` : value; });
// What a drop or rm may cite to close its task as something other than wontfix: the evidence kind, Kata's close flag and the reason it records.
const CITED_CLOSES: Record<string, { flag: string; reason: string }> = {
	"superseded-by": { flag: "--superseded-by", reason: "superseded" },
	"duplicate-of": { flag: "--duplicate-of", reason: "duplicate" },
};
// The `superseded-by:<ref>` or `duplicate-of:<ref>` a drop or rm cites, as Kata's close flag, its ref and the reason it records; undefined when it cites neither.
export function citedClose(evidence?: readonly string[]): { flag: string; ref: string; reason: string } | undefined {
	const found = (evidence ?? []).flatMap(e => { const at = e.indexOf(":"), spec = at > 0 ? CITED_CLOSES[e.slice(0, at).trim()] : undefined, ref = e.slice(at + 1).trim(); return spec && ref ? [{ ...spec, ref }] : []; });
	if (found.length > 1) throw new Error("A drop or rm cites one of superseded-by:<ref> or duplicate-of:<ref>, not several; nothing changed.");
	return found[0];
}
// What Kata's close as done takes: the revision it must still be at, the message, an optional idempotency key and comment, and the evidence.
// A `no-change-audit:<rationale>` evidence makes it an audit that found nothing to change, which Kata takes under its own reason.
export const doneCloseArgs = (ref: string, revision: number, message: string, evidence: readonly string[], extra: { key?: string; comment?: string } = {}) =>
	["close", ref, evidence.some(e => e.startsWith("no-change-audit:")) ? "--audit-no-change" : "--done", "--if-match", String(revision), ...(extra.key ? ["--idempotency-key", extra.key] : []), "--message", message, ...(extra.comment ? ["--comment", extra.comment] : []), ...evidenceArgs(evidence)];

// A handle of a comment as Kata prints it: `c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`. The suffix is six or more characters (Kata starts at 6 and lengthens a handle until it is unique in the project) of Kata's
// id alphabet (Crockford base32, lowercase: no i, l, o or u; the tail of the comment's ULID) and an issue is four or more of them, so an evidence form
// (`commit:abc1234`, `sha256:e3b0c44298fc1c`, `head:a1b2c3d`, `attachment:01hx7k9m2q`, `test:vitest`) and a status word are not read as one; the evidence kinds
// that are themselves spelled in the alphabet are named. Neither end touches a word character, a path or URL separator, or a `#`.
const HANDLE = /(?<![\w/.:#@-])(?:[\w.-]+#)?(?:c|(?!(?:test|docbank|sha256|head|attachment):)[0-9a-hjkmnp-tv-z]{4,}):[0-9a-hjkmnp-tv-z]{6,}(?![\w-])/;
export const namesHandle = (text: string | undefined) => !!text && HANDLE.test(text);
// Told to a delegate whose task names a comment handle: answer it with a typed reply, which links the two and notifies its author.
export const HANDLE_REPLY = "Your task names a comment. Answer it with a typed reply on your own issue (comment <your ref> --confirm|--refute <handle> --body-stdin, with at least 40 characters of evidence; --supersede <handle> replaces it) instead of a plain comment. A bare c:<suffix> reads only on its own issue: qualify it with that issue as <issue>:<suffix>.";

export const assignmentText = (ref: string, teammate: string) => `Your Kata issue is ${ref}; your teammate is ${teammate}.`;
export function parseAssignment(text: string): { ref: string; teammate: string } | undefined {
	const match = /Your Kata issue is ([^;\s]+); your teammate is (\S+?)\.(?:\s|$)/.exec(text);
	return match ? { ref: match[1], teammate: match[2] } : undefined;
}

// A `Kata: untracked` line in a spawn's text: the agent is left out of tracking.
export const untrackedMarker = (text: string): boolean => /^[ \t]*Kata: untracked[ \t]*\r?$/m.test(text);

// The title a spawn's text asks to be made a plan item and worked: its `Kata task: <title>` line.
export function taskMarker(text: string): string | undefined {
	return /^[ \t]*Kata task:[ \t]*(\S[^\r\n]*?)[ \t]*\r?$/m.exec(text)?.[1];
}

// Whether `issue` carries the automatic-parent mark of any host: a plan task's look-alike that the plugin made itself is not a duplicate of the work.
export const hasAutoParentMark = (issue: Pick<KataIssue, "metadata">): boolean => Object.keys(issue.metadata ?? {}).some(key => key.endsWith(".auto_parent"));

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
	const match = new RegExp(`^(${QUALIFIED_REF}):\\s+(\\S[\\s\\S]*)$`, "u").exec(content.trim());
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

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const asRecord = (value: unknown): Record<string, unknown> | undefined => isRecord(value) ? value : undefined;
