// Generated from core/plan-ops.ts; edit there.
// The plan primitives the engine (`kata-core.ts`) and the native mirror (`native-mirror.ts`) both run: the keys and comments of a ticket item, the plan parent
// (made, found, moved) and the types of what they take. `createPlanOps` holds the ones whose body depends only on the session's state and the engine's reads;
// `EnginePlanOps` names the ones the engine itself defines (reading the plan, a status change, an op) with their signatures, so the mirror calls all of them through one object.
import { decidePlanParent, isExplicitParent, namesPlanParent, type ParentSources } from "./plan-parent";
import type { Call, Memory, SessionState } from "./engine-state";
import { ClosePending } from "./engine-state";
import { sessionIdOf, type HostContext } from "./host-types";
import { OwnershipRefused, type IssueGuard } from "./issue-guard";
import { isKataCode, isUnusable, type Job, type Kata } from "./kata-cli";
import { findKataToml, projectOfToml } from "./kata-toml";
import { waitRecord, digest, SESSION_ENDED, endedParentAttention, hasLabel, META, NEEDS_REVIEW, NO_PROOF_REASONS, OLD_FALLBACK_TITLE, oursToChange, SESSION_PARENT_LABEL, sessionParentKeys, standingQuestion, waitFlag, wroteMarks, TITLE_MAX, clip, type Binding, type Change, type KataIssue, type OwnedOptions, type Task, type Wait, type Who } from "./model";
import { messageOf, type PathOps, type Platform } from "./platform";
import { hasRef, projectOf, type Reading } from "./refs";
import { WORKING, type Status } from "./status";
import type { TODO_OPS } from "./todo-tool";
import { BODY_NO_AUTO_PARENT, explicitParentKeepsLine, INIT_REF_AND_WORKSPACE, movedLeftFailedLine, movedPlanClose, noKataTomlLine, noSessionIdLine, parentQuestionLine, planParentBody, replacedByPlanMessage, blockNoteBody, questionStandsLine, replacedNoteBody, WORKSPACE_NEEDS_FOLDER, WORKSPACE_NEEDS_KATA, workspaceFixedLine, workspaceMissingLine, workspaceNotFolderLine, type Lookalike } from "./wording";

// What one `todo` op takes: the tool's input (`TODO_SCHEMA`), checked before it gets here.
export type PlanParams = {
	// `park` comes from a host's list (`TodoApi.park`), never from the tool.
	op: (typeof TODO_OPS)[number] | "park";
	task?: string; phase?: string; items?: string[]; list?: { phase: string; items: string[] }[];
	reason?: string; ref?: string; workspace?: string; replace?: boolean; takeover?: boolean; message?: string; body?: string; evidence?: string[];
};
// What establishing the plan parent reads of a call: the init's or append's own fields, or, with `list` naming only phases, a caller that makes the parent for items it has yet to add.
// `delegated`: a delegate is about to need a parent. `claimed`: an issue the lead's shell claimed may become it.
// `list`, `items`, `task`: the first plan task titles a parent that gets no message.
export type ParentRequest = Pick<PlanParams, "ref" | "body" | "message" | "workspace" | "items" | "task"> & { list?: { phase: string; items?: string[] }[]; delegated?: boolean; claimed?: boolean; replayed?: boolean; /** Runs once an explicit parent is checked, before the plan takes it. */ beforeBind?: () => Promise<void> };
export type PlanFolder = { folder: string; project: string };
// A daemon older than 0.28.0 sends none of the fields after `uid`.
export type Candidate = { short_id: string; qualified_id: string; title: string; uid: string; exact_title?: boolean; status?: "open" | "closed"; labels?: KataIssue["labels"]; metadata?: Record<string, unknown> };
// Picks, of the issues Kata found alike, those the lead is to hear of.
export type LookalikeFilter = (candidates: Candidate[]) => Promise<Lookalike[]>;
// `adopted`: the issue is one a create refused with `idempotency_mismatch`, and carries the labels `show` lists.
// `alike`: the look-alikes picked when the create was made (a replay answers by key before Kata looks for any).
// `replayed`: Kata answered with the key's first create (`original_event`), so this call wrote nothing.
// `fresh`: the create made the issue and nothing has written to it since, so `issue` is the issue as it stands.
export type Created = { ref: string; issue: KataIssue; adopted?: true; replayed?: true; fresh?: true; alike?: Lookalike[] };

export const itemKey = (item: { phase: string; content: string }) => `${item.phase}\u0000${item.content}`;
// Whether any of these items is a plain task, which an issue of the plan's own must hold (a ticket item names its issue, and a refused one gets none).
export const needsParent = (contents: string[], readingOf: (content: string) => Reading | undefined) => contents.some(content => { const reading = readingOf(content); return !reading || !!reading.unread; });
export const givenBody = (body: unknown): string | undefined => typeof body === "string" && body.trim() ? body.trim() : undefined;
// A ticket item's ticket keeps the actor and teammate rule alone: it is not this plan's task, whoever's plan holds it.
export const TICKET: Who = { ticket: true };

// The items a parent is asked for.
const requested = (request: ParentRequest): string[] => [...(request.list ?? []).flatMap(p => p.items ?? []), ...(request.items ?? [])];

// The first line of the request's first plan task that is no ticket item (a ticket item names its own issue).
export function firstTaskTitle(request: Pick<ParentRequest, "list" | "items" | "task">, readingOf: (content: string) => Reading | undefined): string | undefined {
	const contents = [...(request.list ?? []).flatMap(p => p.items ?? []), ...(request.items ?? []), ...(request.task ? [request.task] : [])];
	// A reading is of the whole item.
	const first = contents.find(content => content.trim() && !readingOf(content));
	return first?.split(/\r?\n/).map(line => line.trim()).find(Boolean);
}
// What an automatic parent is titled when nothing else names it: the host and a short id of the session.
export const sessionTitle = (namespace: string, sessionId: string) => `${namespace} session ${sessionId.replace(/[^a-z0-9]/gi, "").slice(-8) || sessionId}`;

// The primitives `createPlanOps` implements.
export interface OwnPlanOps {
	// The comment key of an item's done, and the idempotency key of its notes (`note`).
	flagKey(task: Task): string;
	noteKey(task: Task, verb: string): string;
	note(job: Job, task: Task, verb: string, body: string, cwd: string): Promise<string>;
	unflag(task: Task): void;
	inPlan(ref: string): boolean;
	localTask(phase: string, content: string): Task;
	// The one clear of the plugin's own flag and message, on the read that supplies the revision; anybody else's stay.
	clearAttention(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue>;
	// A wait that ends: the clear above, and its record.
	endWait(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue>;
	// The one write of a wait or a block: record, message, flag. `quiet`: what waits has been said, so no comment is added.
	writeWait(job: Job, ref: string, cwd: string, decision: KataIssue, wait: Wait, quiet?: boolean, status?: "blocked" | "completed"): Promise<KataIssue>;
	sayStands(ref: string, issue: Pick<KataIssue, "metadata">): void;
	// Answers the issue after its `todo.status` write; undefined when nothing was written.
	settleTicket(job: Job, task: Task, cwd: string, keepAttention?: boolean): Promise<KataIssue | undefined>;
	// A new pending step: an open ticket whose `todo.status` reads `completed` goes back to `pending`.
	reopenTicketStatus(job: Job, ticket: string, cwd: string): Promise<void>;
	releaseToClose(job: Job, ref: string, cwd: string, shown: KataIssue, options: OwnedOptions): Promise<KataIssue | undefined>;
	parentSources(ctx: HostContext, initRef?: string, assigned?: ParentSources["assigned"]): ParentSources;
	createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, body?: string, delegated?: boolean, scope?: string): Promise<Created>;
	markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention?: boolean, request?: ParentRequest): Promise<void>;
	ensureParent(job: Job, request: ParentRequest, ctx: HostContext): Promise<string | undefined>;
	newAutomaticParent(job: Job, ctx: HostContext, request: ParentRequest, moved?: PlanFolder, beforeBind?: (ref: string) => Promise<void>): Promise<string | undefined>;
	planFolder(params: Pick<PlanParams, "workspace" | "ref">, ctx: HostContext): Promise<PlanFolder & { moves: boolean }>;
	movePlan(job: Job, ctx: HostContext, request: ParentRequest, to: PlanFolder, left?: Task[]): Promise<string | undefined>;
	// Closes the automatic parent the plan left, when it holds no work.
	retireLeft(job: Job, old: string, workspace: string, by: string): Promise<void>;
}

// The primitives the engine defines itself, as it hands them to the mirror.
export interface EnginePlanOps {
	// The result is the plan as text.
	apply(job: Job, params: PlanParams, ctx: HostContext, call?: Call): Promise<string>;
	transition(job: Job, task: Task, to: Status, change: Change, cwd: string): Promise<void>;
	load(job: Job, cwd: string): Promise<KataIssue[]>;
	enterPlan(job: Job, ctx: HostContext, options?: { replay?: boolean; first?: boolean }): Promise<void>;
	replayLocal(job: Job, ctx: HostContext): Promise<void>;
	reopenParent(job: Job): Promise<KataIssue | undefined>;
}

// What `createPlanOps` takes from the engine: its session state and the reads and writes its parent operations are made of.
export interface PlanOpsDeps {
	// The plan item's reading: the one it was saved with, else what the operation read.
	readingOf(job: Job, content: string): Reading | undefined;
	// Throws for an item the list was not read for, which no issue may be made for.
	refuseUnread(job: Job, contents: readonly string[]): void;
	namespace: string;
	state: SessionState;
	memory(): Memory;
	kata: Kata;
	debug(error: unknown): void;
	path: PathOps;
	platform: Platform;
	home(dir: string): string;
	nextStamp(): number;
	configuredRef(): string | undefined;
	currentId(): string | undefined;
	// The host's name for the session: the title of an automatic parent when the call gave none.
	sessionName(): string | undefined;
	// The first line of the session's first request: the title of a parent no message, name or task titles.
	firstRequest(): string | undefined;
	issues: Pick<IssueGuard, "localActor" | "owned" | "work">;
	tellLead(key: string, line: string): void;
	wentDown(error: unknown): void;
	workspaceProject(cwd: string): Promise<string | undefined>;
	dropAutoParent(ref: string): void;
	probedSession(job: Job, ctx: HostContext, local?: boolean, first?: boolean): Promise<Binding | "down" | undefined>;
	adopt(job: Job, ref: string, ctx: HostContext, workspace?: string, beforeBind?: () => Promise<void>): Promise<void>;
	adoptClaimed(job: Job, ctx: HostContext): Promise<boolean>;
	goLocal(ctx: HostContext, body?: string): void;
	setParent(binding: Binding): void;
	orForgotten(error: unknown, ref: string): void;
	destination(job: Job, cwd: string): Promise<{ project?: string; label?: string; register?: boolean }>;
	tellOldProject(job: Job, ctx: HostContext, cwd: string, planned: string): Promise<void>;
	keyedCreate(job: Job, key: string, args: string[], cwd: string, lookalikes?: LookalikeFilter, bare?: boolean): Promise<Created | { deleted: string; error: unknown }>;
	outsideLookalikes(job: Job, content: string, candidates: Candidate[], cwd: string, pool: Task[]): Promise<Lookalike[]>;
	tellLookalikes(made: { ref: string; content: string }, alike: Lookalike[], kind?: string): void;
	remove(job: Job, task: Task, change: Change, cwd: string): Promise<void>;
	load(job: Job, cwd: string): Promise<KataIssue[]>;
}

export function createPlanOps(d: PlanOpsDeps): OwnPlanOps {
	const { namespace, state, kata, debug, path, memory, issues: { localActor, owned, work } } = d;
	const keys = sessionParentKeys(namespace);

	const flagKey = (task: Task) => `${namespace}-done:${digest(task.ticket!, task.phase, task.content, String(task.again ?? task.at ?? 0))}`;
	const noteKey = (task: Task, verb: string) => `${namespace}-item:${digest(d.currentId() ?? "", task.ticket!, task.phase, task.content, String(task.again ?? task.at ?? 0))}:${verb}`;
	// The done note has one key per run of an item, and its body carries the evidence: a retry with other evidence answers `idempotency_mismatch`.
	// The item is already noted then, and the retry goes on.
	const note = (job: Job, task: Task, verb: string, body: string, cwd: string) => kata.run(job, ["comment", task.ticket!, "--idempotency-key", noteKey(task, verb), "--body", body], cwd)
		.catch(error => { if (verb === "done" && isKataCode(error, "idempotency_mismatch")) return ""; throw error; });
	// An item that starts or pauses again is done afresh the next time: its done and notice keys are cleared, so the second done takes the whole path
	// (its comment keeps its key unless the engine gives the item a new stamp, as it does where the comment carries evidence).
	function unflag(task: Task): void {
		const flag = flagKey(task), mem = memory();
		mem.flagged.delete(`${flag}:true`); mem.flagged.delete(`${flag}:false`);
		mem.toldDone.delete(noteKey(task, "native-done"));
	}
	const inPlan = (ref: string) => state.plan.tasks.some(t => hasRef(t.ref, ref) || (t.ticket !== undefined && hasRef(t.ticket, ref)));
	const localTask = (phase: string, content: string): Task => ({ phase, content, ref: `local-${digest(phase, content)}`, status: "pending", at: d.nextStamp() });

	async function commented(job: Job, ref: string, cwd: string, kind: string, text: string, body: string): Promise<KataIssue> {
		await kata.run(job, ["comment", ref, "--idempotency-key", `${namespace}-${kind}:${digest(ref, text)}`, "--body", body], cwd);
		return (await kata.show(kata.fresh(job), ref, cwd)).issue;
	}

	// A message the plugin did not write (a note beside `ok`, a blocked task's `stuck` text) is kept as a comment before it is replaced or
	// cleared, and read again after it, so that the write which follows is guarded by the revision of the read whose text was kept.
	async function keepText(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		for (let kept: unknown; ;) {
			const meta = decision.metadata ?? {}, message = meta[META.attentionMsg];
			if (typeof message !== "string" || message === kept || standingQuestion(meta) || wroteMarks(meta)) return decision;
			kept = message;
			decision = await commented(job, ref, cwd, "note", message, replacedNoteBody(message));
		}
	}

	async function clearAttention(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		if (!oursToChange(decision.metadata ?? {})) return decision;
		decision = await keepText(job, ref, cwd, decision);
		if (!oursToChange(decision.metadata ?? {})) return decision;
		decision = await work(job, ref, META.attention, "ok", cwd, decision);
		return work(job, ref, META.attentionMsg, undefined, cwd, decision);
	}

	// The record goes after the marks: it is what tells a half-cleared wait as the plugin's.
	async function endWait(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		return work(job, ref, META.wait, undefined, cwd, await clearAttention(job, ref, cwd, decision));
	}

	function sayStands(ref: string, issue: Pick<KataIssue, "metadata">, noted = false): void {
		const meta = issue.metadata ?? {};
		if (standingQuestion(meta)) d.tellLead(`question-stands:${ref}:${digest(String(meta[META.attentionMsg]))}`, questionStandsLine(ref, noted));
	}

	// The record first, then the status and the PR: a write cut short anywhere after the record is finished by the next plan read.
	// A wait written again from its record moves `work.pr_url` only from what that record replaced.
	async function writeWait(job: Job, ref: string, cwd: string, decision: KataIssue, { was, ...wait }: Wait, quiet = false, status?: "blocked" | "completed"): Promise<KataIssue> {
		const flag = waitFlag(wait.kind), record = (value: Wait) => work(job, ref, META.wait, JSON.stringify(value), cwd, decision);
		// The same block again, as a host's resent list asks for it: a text somebody wrote over it since stays.
		const written = waitRecord(decision.metadata ?? {});
		const shown = decision.metadata ?? {};
		if (status === "blocked" && written && !written.was && written.message === wait.message && shown[META.attention] === flag && typeof shown[META.attentionMsg] === "string" && !standingQuestion(shown)) return decision;
		decision = await keepText(job, ref, cwd, decision);
		const meta = decision.metadata ?? {}, held = meta[META.attention], message = meta[META.attentionMsg];
		const url = typeof meta[META.prUrl] === "string" ? meta[META.prUrl] as string : undefined;
		const place = async () => {
			if (status) decision = await work(job, ref, META.status, status, cwd, decision);
			// A saved record spells an absent URL `null`.
			if (wait.prs[0] && (!was || url === (was[2] ?? undefined))) decision = await work(job, ref, META.prUrl, wait.prs[0], cwd, decision);
		};
		if (standingQuestion(meta)) {
			// The record alone: the plan read that finds the question gone writes the rest.
			decision = await record({ ...wait, was: ["ok", null, url] });
			await place();
			if (!quiet) decision = await commented(job, ref, cwd, "block-note", wait.message, blockNoteBody(wait.message));
			sayStands(ref, decision, !quiet);
			return decision;
		}
		// What it replaces marks a record the issue does not show yet.
		if (held !== flag || message !== wait.message) decision = await record({ ...wait, was: [typeof held === "string" ? held : "ok", typeof message === "string" ? message : null, url] });
		await place();
		// The message before the flag: a flag without it would read as someone else's.
		decision = await work(job, ref, META.attentionMsg, wait.message, cwd, decision);
		decision = await work(job, ref, META.attention, flag, cwd, decision);
		decision = await record(wait);
		// An earlier release's copy of a PR block would tell the message apart from this one; that release reads this wait by its opening.
		return work(job, ref, META.prWait, undefined, cwd, decision);
	}

	// An unowned-by-us or closed ticket is left alone. `keepAttention`: a done leaves the ticket's attention as it is; a start or pause clears the plugin's own.
	async function settleTicket(job: Job, task: Task, cwd: string, keepAttention = false): Promise<KataIssue | undefined> {
		const ticket = task.ticket!;
		if (state.named.some(other => other !== task && other.ticket === ticket && WORKING.has(other.status))) return;
		let decision: KataIssue;
		try { decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }); }
		catch (error) { debug(error); return; }
		if (!keepAttention) decision = await endWait(job, ticket, cwd, decision);
		return work(job, ticket, META.status, "pending", cwd, decision);
	}

	async function reopenTicketStatus(job: Job, ticket: string, cwd: string): Promise<void> {
		const shown = (await kata.show(kata.fresh(job), ticket, cwd)).issue;
		if (shown.status !== "open" || shown.metadata?.[META.status] !== "completed") return;
		await work(job, ticket, META.status, "pending", cwd, await owned(kata.fresh(job), ticket, cwd, { mayClaim: "check", who: TICKET }));
	}

	// A parent the plugin is about to close: a question somebody else left on it holds it open (undefined), and the plugin's own end marks go first.
	async function releaseToClose(job: Job, ref: string, cwd: string, shown: KataIssue, options: OwnedOptions): Promise<KataIssue | undefined> {
		if (standingQuestion(shown.metadata ?? {})) {
			d.tellLead(`parent-question:${ref}:${digest(String(shown.metadata?.[META.attentionMsg]))}`, parentQuestionLine(ref));
			return undefined;
		}
		let decision = await owned(job, ref, cwd, { ...options, revision: shown.revision });
		// A clean-up that fails throws, so the close and its retry wait for it.
		if (decision.metadata?.[keys.ended] !== undefined) decision = await takeBackEnd(job, ref, cwd, decision);
		if (standingQuestion(decision.metadata ?? {})) return undefined;
		// Another session's end, of this plugin or of Kata's attention, leaves no record to take back.
		const message = decision.metadata?.[META.attentionMsg];
		return decision.metadata?.[META.attention] === "needs-human" && (message === SESSION_ENDED || message === endedParentAttention) ? clearAttention(job, ref, cwd, decision) : decision;
	}

	function parentSources(ctx: HostContext, initRef?: string, assigned: ParentSources["assigned"] = { ref: state.assignedRef, workspace: state.plan.workspace }): ParentSources {
		return { path, cwd: ctx.cwd, project: state.cwdProject, assigned, explicit: d.configuredRef(), initRef, stored: state.plan.parent ? { parent: state.plan.parent, workspace: state.plan.workspace } : undefined };
	}

	// The lead's message, the host's session name, the first plan task, the first line of the first request, then the host and a short id of the session; never `tasks`.
	const parentTitle = (job: Job, request: ParentRequest, sessionId: string, sessionName?: string) => {
		const first = firstTaskTitle(request, content => d.readingOf(job, content));
		return clip(request.message?.trim() || sessionName?.trim() || (first && `Todo plan: ${first}`) || d.firstRequest() || sessionTitle(namespace, sessionId), TITLE_MAX);
	};

	// Creates the session's automatic parent. When the key replays a parent that is closed or that a person deleted, the new parent
	// takes a key derived from that one, so a retry, the lead and its pi children all reach the same issue. `scope`: for a plan moved to another folder's project
	// (`todo init` with `workspace`), that project and the parent it left, so a retry reaches the same new parent and a later move into the same project makes another.
	// `attention`: the parent is the lead's own, so it is made with the `work.attention` a mark would otherwise write next.
	async function createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, body?: string, delegated = false, scope?: string, lookalikes?: LookalikeFilter, attention = false): Promise<Created> {
		// Owned from the start, so `kata next --claim` cannot take it before the plan does. With no name to give, it is made unowned and claimed next.
		const owner = localActor();
		const args = [...(where.project ? ["--project", where.project] : []), ...(where.label ? ["--label", where.label] : []), "--body", body ?? planParentBody(namespace, sessionId), ...(owner ? ["--owner", owner] : []),
			"--meta", `${keys.session}=${sessionId}`, "--meta", `${keys.workspace}=${workspace}`, ...(attention ? ["--meta", `${META.attention}=ok`] : []), ...(delegated ? ["--meta", `${keys.title}=${title}`, ...(title === sessionTitle(namespace, sessionId) ? ["--meta", `${keys.titled}=true`] : [])] : []), "--label", keys.label, "--label", SESSION_PARENT_LABEL, "--", title];
		let key = `${namespace}-session:${sessionId}${scope ? `:in:${scope}` : ""}`;
		for (const spent = new Set<string>(); ;) {
			// A plan parent is made without a teammate: the plan's own items carry the session's.
			const created = await d.keyedCreate(job, key, args, workspace, lookalikes, true);
			// A key that replays a closed parent, or a deleted one, hands over to the key derived from that parent, one hop at a time.
			const past = "deleted" in created ? created.deleted : created.issue.status === "closed" ? created.issue.uid : undefined;
			if (past === undefined) {
				const made = created as Created;
				const issue = await toAuthor(job, made.ref, made.issue, workspace);
				// A correction of the owner is a write with no revision guard, so what stands after it has to be read.
				if (made.replayed || made.adopted || issue !== made.issue) return { ...made, issue };
				// A create that made the issue answers with every field the plugin reads of `kata show`'s issue but the labels, which are the ones it was given.
				return { ...made, fresh: true, issue: { ...issue, labels: [...(where.label ? [where.label] : []), keys.label, SESSION_PARENT_LABEL] } };
			}
			if (spent.has(past)) { if ("deleted" in created) throw created.error; return created; }
			spent.add(past);
			key = `${namespace}-session:${sessionId}:after:${past}`;
		}
	}

	// A daemon that names the actor itself (token identity) writes as another name than the one the parent was made with: the parent goes to the author it recorded.
	// Only before the parent is marked, so nobody's later assignment is undone. A parent already right is returned as it is.
	async function toAuthor(job: Job, ref: string, issue: KataIssue, workspace: string): Promise<KataIssue> {
		if (!issue.owner || !issue.author || issue.author === issue.owner || issue.owner !== localActor() || issue.metadata?.[keys.auto] !== undefined) return issue;
		const out: { issue: KataIssue } = JSON.parse(await kata.run(job, ["assign", ref, issue.author], workspace, { bare: true }));
		return { ...issue, owner: out.issue.owner, revision: out.issue.revision };
	}

	// The plan's automatic parent, checked and claimed. One whose create was cut off before `toAuthor` gets it now.
	async function ownParent(job: Job, ref: string, workspace: string): Promise<KataIssue> {
		const check = () => owned(job, ref, workspace, { mayClaim: true, allowClosed: true });
		try { return await check(); }
		catch (error) {
			if (!(error instanceof OwnershipRefused)) throw error;
			const { issue } = await kata.show(kata.fresh(job), ref, workspace);
			if (await toAuthor(job, ref, issue, workspace) === issue) throw error;
			return check();
		}
	}

	// The one mark of a session's automatic parent, on an issue this actor owns: the flag, and for the lead `work.attention`.
	// A mark already in place is left, and each write is guarded by the issue's revision. A pi child marks the parent it
	// made for its lead and leaves the lead's work.* alone (`attention: false`).
	// A parent an older plugin made is brought up to date as a live session touches it: it gets the common label and, when its title is the old fallback, the session's
	// own. The session that ended on the parent (`ended_by`) takes back the review marks the end put on it. The meta writes go first, as each moves the revision they are guarded by.
	async function markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention = true, request?: ParentRequest): Promise<void> {
		if (decision.metadata?.[keys.auto] === undefined) decision = await work(job, ref, keys.auto, true, cwd, decision);
		if (attention && decision.metadata?.[META.attention] === undefined) decision = await work(job, ref, META.attention, "ok", cwd, decision);
		if (attention && decision.metadata?.[keys.ended] !== undefined && decision.metadata[keys.ended] === d.currentId()) decision = await takeBackEnd(job, ref, cwd, decision).catch(error => { debug(error); return decision; });
		// Labels and the title are tidying, never worth failing the call that touched the parent.
		try {
			if (!hasLabel(decision, SESSION_PARENT_LABEL)) await kata.run(job, ["label", "add", ref, SESSION_PARENT_LABEL], cwd);
			if (OLD_FALLBACK_TITLE.test(decision.title)) {
				const id = d.currentId();
				const better = id ? parentTitle(job, { ...request, list: [...(request?.list ?? []), { phase: "", items: state.plan.tasks.filter(t => !t.ticket).map(t => t.content) }], message: undefined }, id, d.sessionName()) : undefined;
				if (better && better !== decision.title) await kata.run(job, ["edit", ref, "--title", better], cwd);
			}
		} catch (error) { debug(error); }
	}

	// What the end put on the parent goes, and only what is still the plugin's: the attention while its message is still the end's, and the label the end
	// added only while that attention is still the plugin's too. The label goes first, so a failure leaves the record that names it for the next try.
	async function takeBackEnd(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		const marks = String(decision.metadata?.[keys.endedMarks] ?? "").split(",");
		const meta = decision.metadata ?? {}, message = meta[META.attentionMsg];
		// An end cut off before its attention write left nothing there.
		const still = marks.includes("attention") ? oursToChange(meta) && (message === undefined || message === endedParentAttention) : !standingQuestion(meta);
		if (still && marks.includes("label") && hasLabel(decision, NEEDS_REVIEW)) {
			await kata.run(job, ["label", "rm", ref, NEEDS_REVIEW], cwd);
			decision = (await kata.show(kata.fresh(job), ref, cwd)).issue;
		}
		if (marks.includes("attention") && decision.metadata?.[META.attentionMsg] === endedParentAttention) decision = await clearAttention(job, ref, cwd, decision);
		decision = await work(job, ref, keys.ended, undefined, cwd, decision);
		return work(job, ref, keys.endedMarks, undefined, cwd, decision);
	}

	// Establishes the plan parent and leaves a closed automatic parent closed: a caller that is about to create a child issue reopens it (`reopenForChild`).
	async function ensureParent(job: Job, request: ParentRequest, ctx: HostContext): Promise<string | undefined> {
		const choice = await decidePlanParent({
			...parentSources(ctx, request.ref),
			// A Pi child may establish the automatic parent before the lead uses todo.
			session: () => d.probedSession(job, ctx, false, true),
		});
		if (choice.parent && !request.replayed && givenBody(request.body) !== undefined) throw new Error(BODY_NO_AUTO_PARENT);
		// Refused before the plan takes another parent and its own items are removed; a local plan takes the items as they are.
		if (choice.provenance !== "down") d.refuseUnread(job, requested(request));
		if (choice.parent && isExplicitParent(choice) && (choice.provenance === "init" || !namesPlanParent(state.plan.parent, state.aliases, choice.parent))) {
			state.requestedRef = choice.parent;
			try { await d.adopt(job, choice.parent, ctx, undefined, request.beforeBind); }
			catch (error) { state.bound = false; throw error; }
		}
		if (choice.provenance === "down") { d.goLocal(ctx, givenBody(request.body)); return; }
		if (!state.plan.parent && choice.provenance === "session") { d.setParent({ ...choice.saved!, parent: choice.parent!, workspace: choice.workspace }); await d.load(job, choice.workspace); }
		if (state.plan.parent) {
			const ref = state.plan.parent;
			let decision: KataIssue | undefined;
			try { decision = state.plan.auto ? await ownParent(job, ref, state.plan.workspace) : undefined; }
			catch (error) { d.orForgotten(error, ref); }
			if (state.plan.parent) {
				if (decision && decision.status !== "closed") await markAutomaticParent(job, state.plan.parent, state.plan.workspace, decision, true, request);
				return state.plan.parent;
			}
		}
		if (request.claimed && await d.adoptClaimed(job, ctx)) return state.plan.parent;
		return newAutomaticParent(job, ctx, request);
	}

	// Creates the session's automatic parent and makes it the plan's: in the session's folder, or in `moved.folder`, the folder `todo init`'s
	// `workspace` named, whose project is `moved.project`.
	// `beforeBind`: runs once the parent exists and before the plan takes it, while the plan is still the one the session had.
	async function newAutomaticParent(job: Job, ctx: HostContext, request: ParentRequest, moved?: PlanFolder, beforeBind?: (ref: string) => Promise<void>): Promise<string | undefined> {
		d.refuseUnread(job, requested(request));
		const sessionId = sessionIdOf(ctx);
		if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error(noSessionIdLine());
		const title = parentTitle(job, request, sessionId, d.sessionName());
		const cwd = moved?.folder ?? path.resolve(ctx.cwd);
		let where: Awaited<ReturnType<PlanOpsDeps["destination"]>>, created: Created;
		try {
			// A moved plan's folder names its project in its `.kata.toml`, so Kata reads the project from it.
			where = moved ? {} : await d.destination(job, cwd);
			// Only a title the lead wrote can repeat an issue worth naming; a session's name or a generated one is made whatever it is like.
			const lookalikes: LookalikeFilter | undefined = !request.delegated && request.message?.trim() ? candidates => d.outsideLookalikes(job, title, candidates, cwd, []) : undefined;
			created = await createAutomaticParent(job, sessionId, title, where, cwd, givenBody(request.body), !!request.delegated, moved && `${moved.project}${state.plan.parent ? `:from:${state.plan.parent}` : ""}`, lookalikes, true);
		} catch (error) {
			// A folder with no git ancestor is refused client-side, so the probe never reached the daemon.
			if (moved || !isUnusable(error)) throw error;
			d.wentDown(error);
			d.goLocal(ctx, givenBody(request.body)); return;
		}
		const { ref } = created;
		// Only a parent this call made and nothing wrote to since is checked as the create answered it; any other is read.
		await markAutomaticParent(job, ref, cwd, await owned(job, ref, cwd, { mayClaim: true, revision: created.issue.revision, who: { parent: true }, known: created.fresh ? created.issue : undefined }));
		await beforeBind?.(ref);
		d.setParent({ parent: ref, workspace: cwd, sessionId, auto: true, label: where.label });
		await d.tellOldProject(job, ctx, cwd, projectOf(ref));
		if (created.alike) d.tellLookalikes({ ref, content: title }, created.alike, "new plan parent");
		return ref;
	}

	// The folder `todo init`'s `workspace` (or omp's `/todo workspace`) names and the project its `.kata.toml` names. `moves`: that project is not the plan's
	// (with no parent yet, not the project of the session's folder's `.kata.toml`), so the plan gets a new automatic parent there. Refused, changing nothing, when
	// a parent the plan must keep fixes it (KATA_REF, a delegate's assignment, an init `ref`, a parent named explicitly), when Kata is unreachable, or when no
	// `.kata.toml` names a project.
	async function planFolder(params: Pick<PlanParams, "workspace" | "ref">, ctx: HostContext): Promise<PlanFolder & { moves: boolean }> {
		// A path pasted with its quotes names the folder inside them.
		const given = typeof params.workspace === "string" ? params.workspace.trim().replace(/^(["'])(.*)\1$/s, "$2") : "";
		if (!given) throw new Error(WORKSPACE_NEEDS_FOLDER);
		if (params.ref) throw new Error(INIT_REF_AND_WORKSPACE);
		const configured = d.configuredRef();
		const fixed = state.assignedRef ? `Your assigned issue ${state.assignedRef}` : configured ? `KATA_REF (${configured})` : undefined;
		if (fixed) throw new Error(workspaceFixedLine(fixed));
		if (state.plan.local) throw new Error(WORKSPACE_NEEDS_KATA);
		const folder = path.resolve(ctx.cwd, d.home(given));
		// The walk up for a `.kata.toml` would pass a folder that is not there and find the current project's.
		await d.platform.realpath(folder).catch(() => { throw new Error(workspaceMissingLine(folder)); });
		// Only a file can be read; from one the walk would reach the current project's `.kata.toml` too.
		if (await d.platform.readFile(folder).then(() => true, () => false)) throw new Error(workspaceNotFolderLine(folder));
		const found = await findKataToml(d.platform, folder);
		const project = found && projectOfToml(found.text);
		if (!project) throw new Error(noKataTomlLine(folder));
		const here = state.plan.parent ? projectOf(state.plan.parent) : await d.workspaceProject(ctx.cwd);
		if (project === here) return { folder, project, moves: false };
		if (state.plan.parent && !state.plan.auto) throw new Error(explicitParentKeepsLine(state.plan.parent, project));
		return { folder, project, moves: true };
	}

	// The parent the plan leaves is closed as wontfix naming the new one when it holds no work (Kata takes `superseded-by` only in the issue's own project), else by the settlement audit.
	// `left`: the old plan's open tasks, closed as replaced once the new parent exists and before the plan takes it, so a close Kata defers retries under its own parent.
	async function movePlan(job: Job, ctx: HostContext, request: ParentRequest, to: PlanFolder, left: Task[] = []): Promise<string | undefined> {
		const old = state.plan.auto ? state.plan.parent : undefined, oldWorkspace = state.plan.workspace, oldParent = state.plan.parent;
		const failed: string[] = [];
		const ref = await newAutomaticParent(job, ctx, request, to, async made => {
			if (old) await kata.run(job, ["meta", "set", old, keys.moved, made], oldWorkspace).catch(debug);
			for (const task of left) {
				try { await d.remove(job, task, { message: replacedByPlanMessage({ project: to.project, parent: made }) }, oldWorkspace); }
				catch (error) {
					if (error instanceof ClosePending) { failed.push(error.message); continue; }
					debug(error);
					failed.push(movedLeftFailedLine(made, task.ref, task.content, messageOf(error)));
				}
			}
		});
		if (!ref) return ref;
		// A line queued about this project for the plan it left asks for what was just done.
		if (oldParent) memory().lead.told(`work-folder:${oldParent}:${to.project}`);
		for (const [i, line] of failed.entries()) d.tellLead(`moved-left:${ref}:${i}`, line);
		if (old) await retireLeft(job, old, oldWorkspace, ref).catch(debug);
		return ref;
	}

	async function retireLeft(job: Job, old: string, workspace: string, by: string): Promise<void> {
		const shown = await kata.show(job, old, workspace);
		if (shown.issue.status !== "open" || (shown.children ?? []).some(c => c.status !== "closed" || !NO_PROOF_REASONS.has(c.closed_reason ?? ""))) return;
		const decision = await releaseToClose(job, old, workspace, shown.issue, { who: { parent: true } });
		if (!decision) return;
		await kata.run(job, ["close", old, "--if-match", String(decision.revision), "--wontfix", "--message", movedPlanClose(by)], workspace);
		d.dropAutoParent(old);
	}

	return { flagKey, noteKey, note, unflag, inPlan, localTask, clearAttention, endWait, writeWait, sayStands, settleTicket, reopenTicketStatus, releaseToClose, parentSources, createAutomaticParent, markAutomaticParent, ensureParent, newAutomaticParent, planFolder, movePlan, retireLeft };
}

// Everything the mirror and the engine call a plan primitive through.
export interface PlanOps extends OwnPlanOps, EnginePlanOps {}
