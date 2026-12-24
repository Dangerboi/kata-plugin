// Generated from core/plan-ops.ts; edit there.
// The plan primitives the engine (`kata-core.ts`) and the native mirror (`native-mirror.ts`) both run: the keys and comments of a ticket item, the plan parent
// (made, found, moved) and the types of what they take. `createPlanOps` holds the ones whose body depends only on the session's state and the engine's reads;
// `EnginePlanOps` names the ones the engine itself defines (reading the plan, a status change, an op) with their signatures, so the mirror calls all of them through one object.
import { decidePlanParent, isExplicitParent, namesPlanParent, type ParentSources } from "./plan-parent";
import type { Call, Memory, SessionState } from "./engine-state";
import { ClosePending } from "./engine-state";
import { sessionIdOf, type HostContext } from "./host-types";
import type { IssueGuard } from "./issue-guard";
import { isKataCode, isUnusable, type Job, type Kata } from "./kata-cli";
import { findKataToml, projectOfToml } from "./kata-toml";
import { digest, hasLabel, META, NEEDS_REVIEW, NO_PROOF_REASONS, OLD_FALLBACK_TITLE, SESSION_PARENT_LABEL, sessionParentKeys, TITLE_MAX, type Binding, type Change, type KataIssue, type Task, type Who } from "./model";
import { messageOf, type PathOps, type Platform } from "./platform";
import { hasRef, projectOf, type Reading } from "./refs";
import { WORKING, type Status } from "./status";
import type { TODO_OPS } from "./todo-tool";
import { BODY_NO_AUTO_PARENT, endedParentAttention, explicitParentKeepsLine, INIT_REF_AND_WORKSPACE, movedLeftFailedLine, movedPlanClose, noKataTomlLine, noSessionIdLine, planParentBody, replacedByPlanMessage, WORKSPACE_NEEDS_FOLDER, WORKSPACE_NEEDS_KATA, workspaceFixedLine } from "./wording";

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
export type ParentRequest = Pick<PlanParams, "ref" | "body" | "message" | "workspace" | "items" | "task"> & { list?: { phase: string; items?: string[] }[]; delegated?: boolean; claimed?: boolean };
export type PlanFolder = { folder: string; project: string };
export type Candidate = { short_id: string; qualified_id: string; title: string; uid: string };
// `adopted`: the issue is one a create refused with `idempotency_mismatch`, and carries the labels `show` lists.
// `candidates`: the issues Kata found alike when the create was made (a plan task's; a replay answers by key before Kata looks for look-alikes).
// `replayed`: Kata answered with the key's first create (`original_event`), so this call wrote nothing.
export type Created = { ref: string; issue: KataIssue; adopted?: true; replayed?: true; candidates?: Candidate[] };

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
	clearAttention(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue>;
	settleTicket(job: Job, task: Task, cwd: string, keepAttention?: boolean): Promise<void>;
	parentSources(ctx: HostContext, initRef?: string, assigned?: ParentSources["assigned"]): ParentSources;
	parentTitle(job: Job, request: ParentRequest, sessionId: string, sessionName?: string): string;
	createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, body?: string, delegated?: boolean, scope?: string): Promise<Created>;
	markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention?: boolean, request?: ParentRequest): Promise<void>;
	ensureParent(job: Job, request: ParentRequest, ctx: HostContext): Promise<string | undefined>;
	newAutomaticParent(job: Job, ctx: HostContext, request: ParentRequest, moved?: PlanFolder, beforeBind?: (ref: string) => Promise<void>): Promise<string | undefined>;
	planFolder(params: Pick<PlanParams, "workspace" | "ref">, ctx: HostContext): Promise<PlanFolder & { moves: boolean }>;
	movePlan(job: Job, ctx: HostContext, request: ParentRequest, to: PlanFolder, left?: Task[]): Promise<string | undefined>;
}

// The primitives the engine defines itself, as it hands them to the mirror.
export interface EnginePlanOps {
	// The result is the plan as text.
	apply(job: Job, params: PlanParams, ctx: HostContext, call?: Call): Promise<string>;
	transition(job: Job, task: Task, to: Status, change: Change, cwd: string): Promise<void>;
	load(job: Job, cwd: string): Promise<KataIssue[]>;
	enterPlan(job: Job, ctx: HostContext, options?: { replay?: boolean }): Promise<void>;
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
	issues: Pick<IssueGuard, "owned" | "work">;
	tellLead(key: string, line: string): void;
	wentDown(error: unknown): void;
	workspaceProject(cwd: string): Promise<string | undefined>;
	dropAutoParent(ref: string): void;
	probedSession(job: Job, ctx: HostContext): Promise<Binding | "down" | undefined>;
	adopt(job: Job, ref: string, ctx: HostContext): Promise<void>;
	adoptClaimed(job: Job, ctx: HostContext): Promise<boolean>;
	goLocal(ctx: HostContext): void;
	setParent(binding: Binding): void;
	orForgotten(error: unknown, ref: string): void;
	destination(job: Job, cwd: string): Promise<{ project?: string; label?: string; register?: boolean }>;
	keyedCreate(job: Job, key: string, args: string[], cwd: string, lookalikes?: boolean, bare?: boolean): Promise<Created | { deleted: string; error: unknown }>;
	remove(job: Job, task: Task, change: Change, cwd: string): Promise<void>;
	load(job: Job, cwd: string): Promise<KataIssue[]>;
}

export function createPlanOps(d: PlanOpsDeps): OwnPlanOps {
	const { namespace, state, kata, debug, path, memory, issues: { owned, work } } = d;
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

	async function clearAttention(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		decision = await work(job, ref, META.attention, "ok", cwd, decision);
		return work(job, ref, META.attentionMsg, undefined, cwd, decision);
	}

	// An unowned-by-us or closed ticket is left alone. `keepAttention`: a done leaves the ticket's attention as it is; a start or pause clears it.
	async function settleTicket(job: Job, task: Task, cwd: string, keepAttention = false): Promise<void> {
		const ticket = task.ticket!;
		if (state.named.some(other => other !== task && other.ticket === ticket && WORKING.has(other.status))) return;
		let decision: KataIssue;
		try { decision = await owned(job, ticket, cwd, { mayClaim: "check", who: TICKET }); }
		catch (error) { debug(error); return; }
		await work(job, ticket, META.status, "pending", cwd, keepAttention ? decision : await clearAttention(job, ticket, cwd, decision));
	}

	function parentSources(ctx: HostContext, initRef?: string, assigned: ParentSources["assigned"] = { ref: state.assignedRef, workspace: state.plan.workspace }): ParentSources {
		return { path, cwd: ctx.cwd, project: state.cwdProject, assigned, explicit: d.configuredRef(), initRef, stored: state.plan.parent ? { parent: state.plan.parent, workspace: state.plan.workspace } : undefined };
	}

	// The lead's message, the host's session name, the first plan task, the first line of the first request, then the host and a short id of the session; never `tasks`.
	const parentTitle = (job: Job, request: ParentRequest, sessionId: string, sessionName?: string) => {
		const first = firstTaskTitle(request, content => d.readingOf(job, content));
		return (request.message?.trim() || sessionName?.trim() || (first && `Todo plan: ${first}`) || d.firstRequest() || sessionTitle(namespace, sessionId)).slice(0, TITLE_MAX);
	};

	// Creates the session's automatic parent. When the key replays a parent that is closed or that a person deleted, the new parent
	// takes a key derived from that one, so a retry, the lead and its pi children all reach the same issue. `scope`: for a plan moved to another folder's project
	// (`todo init` with `workspace`), that project and the parent it left, so a retry reaches the same new parent and a later move into the same project makes another.
	async function createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, body?: string, delegated = false, scope?: string): Promise<Created> {
		const args = [...(where.project ? ["--project", where.project] : []), ...(where.label ? ["--label", where.label] : []), "--body", body ?? planParentBody(namespace, sessionId),
			"--meta", `${keys.session}=${sessionId}`, "--meta", `${keys.workspace}=${workspace}`, ...(delegated ? ["--meta", `${keys.title}=${title}`, ...(title === sessionTitle(namespace, sessionId) ? ["--meta", `${keys.titled}=true`] : [])] : []), "--label", keys.label, "--label", SESSION_PARENT_LABEL, "--", title];
		let key = `${namespace}-session:${sessionId}${scope ? `:in:${scope}` : ""}`;
		for (const spent = new Set<string>(); ;) {
			// A plan parent is made without a teammate: the plan's own items carry the session's.
			const created = await d.keyedCreate(job, key, args, workspace, false, true);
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
	// A parent an older plugin made is brought up to date as a live session touches it: it gets the common label and, when its title is the old fallback, the session's
	// own. The session that ended on the parent (`ended_by`) takes back the review marks the end put on it. The meta writes go first, as each moves the revision they are guarded by.
	async function markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention = true, request?: ParentRequest): Promise<void> {
		if (decision.metadata?.[keys.auto] === undefined) decision = await work(job, ref, keys.auto, true, cwd, decision);
		if (attention && decision.metadata?.[META.attention] === undefined) decision = await work(job, ref, META.attention, "ok", cwd, decision);
		if (attention && decision.metadata?.[keys.ended] !== undefined && decision.metadata[keys.ended] === d.currentId()) decision = await takeBackEnd(job, ref, cwd, decision);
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

	// The session that ended on the parent is live again: what the end put on it goes, and only what is still the plugin's: the label when the end added it,
	// the attention while its message is still the end's. The label goes first, so a failure leaves the record that names it for the next try.
	async function takeBackEnd(job: Job, ref: string, cwd: string, decision: KataIssue): Promise<KataIssue> {
		try {
			const marks = String(decision.metadata?.[keys.endedMarks] ?? "").split(",");
			if (marks.includes("label") && hasLabel(decision, NEEDS_REVIEW)) {
				await kata.run(job, ["label", "rm", ref, NEEDS_REVIEW], cwd);
				decision = (await kata.show(kata.fresh(job), ref, cwd)).issue;
			}
			if (marks.includes("attention") && decision.metadata?.[META.attention] === "needs-human" && decision.metadata?.[META.attentionMsg] === endedParentAttention) decision = await clearAttention(job, ref, cwd, decision);
			decision = await work(job, ref, keys.ended, undefined, cwd, decision);
			decision = await work(job, ref, keys.endedMarks, undefined, cwd, decision);
		} catch (error) { debug(error); }
		return decision;
	}

	// Establishes the plan parent and leaves a closed automatic parent closed: a caller that is about to create a child issue reopens it (`reopenForChild`).
	async function ensureParent(job: Job, request: ParentRequest, ctx: HostContext): Promise<string | undefined> {
		const choice = await decidePlanParent({
			...parentSources(ctx, request.ref),
			// A Pi child may establish the automatic parent before the lead uses todo.
			session: () => d.probedSession(job, ctx),
		});
		if (choice.parent && givenBody(request.body) !== undefined) throw new Error(BODY_NO_AUTO_PARENT);
		// Refused before the plan takes another parent and its own items are removed; a local plan takes the items as they are.
		if (choice.provenance !== "down") d.refuseUnread(job, requested(request));
		if (choice.parent && isExplicitParent(choice) && (choice.provenance === "init" || !namesPlanParent(state.plan.parent, state.aliases, choice.parent))) {
			state.requestedRef = choice.parent;
			try { await d.adopt(job, choice.parent, ctx); }
			catch (error) { state.bound = false; throw error; }
		}
		if (choice.provenance === "down") { d.goLocal(ctx); return; }
		if (!state.plan.parent && choice.provenance === "session") { d.setParent({ ...choice.saved!, parent: choice.parent!, workspace: choice.workspace }); await d.load(job, choice.workspace); }
		if (state.plan.parent) {
			const ref = state.plan.parent;
			let decision: KataIssue | undefined;
			try { decision = state.plan.auto ? await owned(job, ref, state.plan.workspace, { mayClaim: true, allowClosed: true }) : undefined; }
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
			created = await createAutomaticParent(job, sessionId, title, where, cwd, givenBody(request.body), !!request.delegated, moved && `${moved.project}${state.plan.parent ? `:from:${state.plan.parent}` : ""}`);
		} catch (error) {
			// A folder with no git ancestor is refused client-side, so the probe never reached the daemon.
			if (moved || !isUnusable(error)) throw error;
			d.wentDown(error);
			d.goLocal(ctx); return;
		}
		const { ref } = created;
		await markAutomaticParent(job, ref, cwd, await owned(job, ref, cwd, { mayClaim: true, revision: created.issue.revision, who: { parent: true } }));
		await beforeBind?.(ref);
		d.setParent({ parent: ref, workspace: cwd, sessionId, auto: true, label: where.label });
		return ref;
	}

	// The folder `todo init`'s `workspace` (or omp's `/todo workspace`) names and the project its `.kata.toml` names. `moves`: that project is not the plan's
	// (with no parent yet, not the project of the session's folder's `.kata.toml`), so the plan gets a new automatic parent there. Refused, changing nothing, when
	// a parent the plan must keep fixes it (KATA_REF, a delegate's assignment, an init `ref`, a parent named explicitly), when Kata is unreachable, or when no
	// `.kata.toml` names a project.
	async function planFolder(params: Pick<PlanParams, "workspace" | "ref">, ctx: HostContext): Promise<PlanFolder & { moves: boolean }> {
		const given = typeof params.workspace === "string" ? params.workspace.trim() : "";
		if (!given) throw new Error(WORKSPACE_NEEDS_FOLDER);
		if (params.ref) throw new Error(INIT_REF_AND_WORKSPACE);
		const configured = d.configuredRef();
		const fixed = state.assignedRef ? `Your assigned issue ${state.assignedRef}` : configured ? `KATA_REF (${configured})` : undefined;
		if (fixed) throw new Error(workspaceFixedLine(fixed));
		if (state.plan.local) throw new Error(WORKSPACE_NEEDS_KATA);
		const folder = path.resolve(ctx.cwd, d.home(given));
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
		const decision = await owned(job, old, workspace, { revision: shown.issue.revision, who: { parent: true } });
		await kata.run(job, ["close", old, "--if-match", String(decision.revision), "--wontfix", "--message", movedPlanClose(by)], workspace);
		d.dropAutoParent(old);
	}

	return { flagKey, noteKey, note, unflag, inPlan, localTask, clearAttention, settleTicket, parentSources, parentTitle, createAutomaticParent, markAutomaticParent, ensureParent, newAutomaticParent, planFolder, movePlan };
}

// Everything the mirror and the engine call a plan primitive through.
export interface PlanOps extends OwnPlanOps, EnginePlanOps {}
