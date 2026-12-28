// Generated from core/settlement.ts; edit there.
import { isKataCode, isUnusable, KataError, type Job, type Kata } from "./kata-cli";
import { digest, editedSince, endedParentAttention, EVIDENCE, evidenceArgs, evidenceValue, hasLabel, renameRefs, isAutomaticParent, META, NEEDS_REVIEW, NO_PROOF_REASONS, oursToChange, reviewLabelArgs, SESSION_KEY, sessionParentKeys, type Binding, type Change, type KataIssue, type KataShow, type OwnedOptions, type Task } from "./model";
import { type Status } from "./status";
import { openChildren, type Cleared, type HeldClose, type HeldCloses } from "./held-close";
import { isReport } from "./delegate-text";
import { LapsedRefused } from "./issue-guard";
import { LIMITS } from "./limits";
import { projectOf, qualifiedRef, sameRef } from "./refs";
import { endedEmptyParent, endedParentComment } from "./wording";

// Settlement: the closes the plugin still owes a session. Throttled task closes,
// ticket closes waiting on plan items, held closes waiting on children (see held-close.ts) and the automatic
// parent's close are retried by one drain, woken by one timer, and saved in one snapshot.

export const MAX_FAILURES = 3;
const EDITED = "its title or body changed";

// `label`: the lead asked for this close, so the session that closes it (now or on a later drain) is labelled with the ticket.
// `cleared`: the attention the first attempt cleared from the ticket just before its close; the retry clears it again only while the ticket still holds it (see `performTicket`).
// `comment`: the item's done comment, written with the close. `contentRevision`: the ticket's `content_revision` the evidence was given on.
// `done`: the todo item the close is owed for and the key its comment is posted under should the close never land.
export type CloseRequest = { key: string; message: string; evidence: string[]; comment?: string; done?: { item: string; key: string }; contentRevision?: number; label?: true; cleared?: Cleared };
export type PendingClose = CloseRequest & { cwd: string };
// `parent`: the plan parent of a plan task's close; none for a ticket item's.
export type TaskClose = { task: Task; to: Status; change: Change; cwd: string; at: number; parent?: string };
export type SettlementSnapshot = {
	autoParents: Binding[];
	retries: [string, TaskClose][];
	pendingCloses?: [string, PendingClose][];
	held?: [string, HeldClose][];
	// Refs Kata's sibling throttle refused: how many times in a row and when the next try may run, so a restart keeps the backoff.
	throttled?: [string, { count: number; until: number }][];
	// Failed attempts of each owed close, so a restart does not start the count towards `MAX_FAILURES` over.
	failures?: [string, number][];
};

interface SettlementDeps {
	namespace: string;
	held: HeldCloses;
	kata: Pick<Kata, "run" | "show" | "projects" | "fresh">;
	// The parent as it may be closed; undefined: it stays open (see `releaseToClose` in plan-ops).
	releaseToClose(job: Job, ref: string, cwd: string, shown: KataIssue, options: OwnedOptions): Promise<KataIssue | undefined>;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	work(job: Job, ref: string, key: string, value: string | boolean | undefined, cwd: string, expected: KataIssue): Promise<KataIssue>;
	clock(): number;
	timer(fire: () => void, ms: number): () => void;
	due(): void;
	delegatesRunning(): boolean;
	itemsOpen(ticket: string): boolean;
	performTask(job: Job, pending: TaskClose): Promise<void>;
	performTicket(job: Job, ticket: string, request: PendingClose): Promise<void>;
	performHeld(job: Job, ref: string, held: HeldClose): Promise<void>;
	// A close the lead was promised was dropped because the issue moved on: the lead is told.
	dropped(ref: string, reason: string): void;
	// An owed ticket close will not be made: its done comment is posted now, its item opens again, and the lead is told why.
	// It throws while the comment cannot be posted; on the `last` try only an outage does.
	ticketDropped(job: Job, ticket: string, pending: PendingClose, reason: string, last?: boolean): Promise<void>;
	// A close was dropped: label the issue needs-review and comment with Kata's error code.
	flag(job: Job, ref: string, cwd: string, error: unknown): Promise<void>;
	// A spawn has reserved the item and its subagent has not started: an owed close waits, and the wait is no failed attempt.
	reserved(task: Task): boolean;
	debug(error: unknown): void;
	// The session this core runs now.
	session(): string | undefined;
	// Whether the timed claim of `ref` lapsed (see `IssueGuard.gone`): nothing owed under it is carried out.
	gone?(job: Job, ref: string, cwd: string, issue: KataIssue): Promise<boolean>;
	// Where the closes a lapse dropped are remembered (see `Settlement.restore`).
	droppedCloses?: { drop(id: string): void; undrop(id: string): void; wasDropped(id: string): boolean };
}

interface Settlement {
	// Runs a `kata close` argv (the ref is its second element). A ref Kata's sibling throttle refused before is probed with `--dry`
	// first and closed for real only when the probe passes; one still inside its backoff is refused without a call. A refusal throws
	// the `sibling_throttle` error and doubles that ref's wait.
	close(job: Job, args: string[], cwd: string): Promise<string>;
	pendTaskClose(task: Task, to: Status, change: Change, cwd: string, parent?: string): string;
	cancelTaskClose(ref: string): void;
	// Drops every close still owed for `ref`, held ones included, with nothing written: its claim lapsed. `ticket`: the ticket close that was among them.
	dropLapsed(ref: string): { dropped: boolean; ticket?: PendingClose };
	hasTaskClose(ref: string): boolean;
	// A pending close of `ref` our own writes moved by at most `bumps` revisions (a link write bumps both ends)
	// is guarded by `revision` from now on. A larger move is someone else's change, and the drain still drops the close.
	rebaseTaskClose(ref: string, revision: number, bumps: number): void;
	cancelRemoval(ref: string): void;
	// Whether the close owed for `ref` is a removal (an rm, or an init that leaves the task out).
	owesRemoval(ref: string): boolean;
	// The lead's close of `ref` waits for the plan items under it to close (see `drain`); a later one of the same ref replaces it.
	pendTicketClose(ref: string, request: CloseRequest, cwd: string): void;
	addAutoParent(binding: Binding): void;
	dropAutoParent(parent: string): void;
	// The plan parent was deleted: drop its automatic parent's close and its plan tasks' pending closes.
	dropPlan(parent: string): void;
	hasPlanCloses(parent: string): boolean;
	// The plan parent moved: its automatic parent's close and its plan tasks' pending closes follow it.
	renamePlan(moved: (ref: string) => string): void;
	// The core's local plan retries on this timer too.
	schedule(): void;
	halt(): void;
	// `parents: false` leaves the automatic parents open (the host closes them when the session ends). A function is asked after the pending closes ran.
	// `ending`: the session is ending, so a parent that holds only untracked runs' reports, or nothing at all, may close too, and one with open tasks is marked for review; mid-session it stays open for a plan to come.
	drain(job: Job, options?: { parents?: boolean | (() => boolean); ending?: boolean }): Promise<void>;
	snapshot(): SettlementSnapshot;
	// Whether closes are still owed: a pending close (a task's or a ticket's), or an automatic parent whose close the last
	// audit still means to make, not one it left open on purpose (flagged needs-review, closed, or no longer this session's).
	// A parent not yet audited is owed.
	owes(): boolean;
	// A close of a task or ticket is still owed or held.
	owesClose(): boolean;
	// `arm: false` takes the state back and starts no retry timer, for a restore that asks Kata nothing.
	// Answers the ticket closes `saved` held that a lapse had dropped, which stay dropped.
	restore(saved: SettlementSnapshot | undefined, options?: { arm?: boolean }): PendingClose[];
}

// Kata takes these evidence kinds only under their own close reason, never under the parent's `--done`.
const OWN_REASON_EVIDENCE: ReadonlySet<string> = new Set(["duplicate-of", "superseded-by", "no-change-audit"]);
// The evidence types the audit knows how to carry over. A type Kata added since is cited as external evidence on its child instead of stopping the parent's close.
const KNOWN_EVIDENCE: ReadonlySet<string> = new Set(["attachment", "file", ...EVIDENCE.map(spec => spec.kind)]);

// The work an automatic parent's closed children show: those that prove a change (a close without proof, as wontfix, duplicate or superseded, proves none).
const provenWork = (children: readonly KataIssue[]): KataIssue[] => children.filter(c => !NO_PROOF_REASONS.has(c.closed_reason ?? ""));

// The parent a plan moved to from this automatic parent (`todo init` with `workspace`), when it records one.
const movedTo = (namespace: string, issue: KataIssue): string | undefined => {
	const value = issue.metadata?.[sessionParentKeys(namespace).moved];
	return typeof value === "string" && value ? value : undefined;
};

// What the settlement audit does with this automatic parent: "closed" when it already closed it, "closes" when it will once delegated work settles
// (every child is closed, with some work of its own or a plan that moved elsewhere), undefined otherwise. A parent whose children are all wontfix gets a review label instead, unless its plan moved.
export function autoParentCloses(namespace: string, view: KataShow, binding: Pick<Binding, "sessionId" | "auto">): "closed" | "closes" | undefined {
	if (!isAutomaticParent(namespace, view.issue, binding.sessionId, binding.auto)) return undefined;
	if (view.issue.status === "closed") return "closed";
	const children = view.children ?? [];
	if (!children.length || children.some(c => c.status !== "closed")) return undefined;
	return provenWork(children).length > 0 || movedTo(namespace, view.issue) ? "closes" : undefined;
}

function proofArgs(items: any[]): string[] {
	const values = new Set<string>();
	for (const item of items) {
		if (item.type === "attachment") {
			if (typeof item.attachment_id !== "string" || !item.attachment_id.trim()) throw new Error("Malformed Kata evidence");
			values.add(evidenceValue("attachment", item.attachment_id));
			continue;
		}
		if (OWN_REASON_EVIDENCE.has(item.type)) continue;
		const value = item[EVIDENCE.find(spec => spec.kind === item.type)?.field ?? ""];
		if (typeof value === "string" && value.trim()) values.add(evidenceValue(item.type, value));
		else if (item.type === "reviewed-paths" && Array.isArray(item.paths) && item.paths.length) for (const file of item.paths) { if (typeof file !== "string" || !file.trim()) throw new Error("Malformed Kata evidence"); values.add(evidenceValue("reviewed-paths", file)); }
		else throw new Error("Malformed Kata evidence");
	}
	return evidenceArgs(values);
}

// The issue's part of a ref, which a rename of its project leaves alone: what was dropped is still known in a point saved before it.
const shortRef = (ref: string) => ref.slice(ref.lastIndexOf("#") + 1);
export const heldId = (ref: string, held: HeldClose) => `held\0${shortRef(ref)}\0${JSON.stringify([held.args.map(arg => arg === ref ? shortRef(ref) : arg), held.mark, held.holder])}`;

export function createSettlement(deps: SettlementDeps): Settlement {
	const { namespace, kata, owned, clock, debug } = deps;
	const autoParents = new Map<string, Binding>();
	// What tells one owed close from a later one of the same ref.
	const taskId = (ref: string, pending: TaskClose) => `task\0${shortRef(ref)}\0${pending.task.revision}\0${pending.at}`;
	const ticketId = (ref: string, pending: PendingClose) => `ticket\0${shortRef(ref)}\0${pending.key}`;
	const retries = new Map<string, TaskClose>();
	const pendingCloses = new Map<string, PendingClose>();
	const failures = new Map<string, number>();
	// Audited and flagged at this revision with these children: not audited again until either changes.
	const flagged = new Map<string, string>();
	// Automatic parents the last audit finished with: nothing more to close; a parent not yet audited is owed.
	const parentDone = new Set<string>();
	const verdictKey = (view: KataShow, revision = view.issue.revision) => `${revision}|${(view.children ?? []).map(c => `${c.uid}:${c.revision}`).sort().join(",")}`;
	const taskKey = (ref: string) => `task:${ref}`, ticketKey = (ticket: string) => `ticket:${ticket}`;
	let cancelTimer: (() => void) | undefined, armedFor = 0, halted = false;
	const throttled = new Map<string, { count: number; until: number }>();
	// A backoff is kept only for a ref whose close is still owed: a close someone else made, or one nobody retries, leaves none behind.
	const owed = (ref: string) => retries.has(ref) || pendingCloses.has(ref) || deps.held.has(ref) || autoParents.has(ref);
	const prune = () => { for (const ref of throttled.keys()) if (!owed(ref)) throttled.delete(ref); };
	const refused = (ref: string) => {
		const count = (throttled.get(ref)?.count ?? 0) + 1;
		throttled.set(ref, { count, until: clock() + Math.min(LIMITS.retryMs * 2 ** (count - 1), LIMITS.retryMaxMs) });
		schedule();
	};
	async function close(job: Job, args: string[], cwd: string): Promise<string> {
		const ref = args[1], seen = throttled.get(ref);
		if (seen && seen.until > clock()) throw new KataError("sibling-close throttle: still backing off", { exit: 1, code: "sibling_throttle" });
		try {
			if (seen) await kata.run(job, [...args, "--dry"], cwd);
			const out = await kata.run(job, args, cwd);
			throttled.delete(ref);
			return out;
		} catch (error) {
			if (isKataCode(error, "sibling_throttle")) refused(ref);
			throw error;
		}
	}

	function schedule() {
		if (halted) return;
		const now = clock(), waits = [...retries.values()].map(pending => pending.at > now ? pending.at - now : LIMITS.retryMs);
		for (const [ref, { until }] of throttled) if (until > now && owed(ref)) waits.push(until - now);
		const at = now + (waits.length ? Math.min(...waits) : LIMITS.retryMs) + LIMITS.timerMarginMs;
		if (cancelTimer && armedFor <= at) return;
		cancelTimer?.();
		armedFor = at;
		cancelTimer = deps.timer(() => { cancelTimer = undefined; if (!halted) deps.due(); }, at - now);
	}
	function clearTimer() { cancelTimer?.(); cancelTimer = undefined; }
	function halt() { halted = true; clearTimer(); }

	// Counts a failed attempt of an owed close, on `record` when the close keeps its own count (a held one: a new hold starts over).
	// The last one gives it up: a `drop` that throws leaves the close owed and its count, so the next failure drops it again.
	async function failed(job: Job, key: string, ref: string, cwd: string, error: unknown, drop: () => void | Promise<void>, record?: HeldClose) {
		debug(error);
		if (isUnusable(error) || error instanceof LapsedRefused) return;
		const count = ((record ? record.failures : failures.get(key)) ?? 0) + 1;
		if (count < MAX_FAILURES) {
			if (record) record.failures = count; else failures.set(key, count);
			return;
		}
		try { await drop(); }
		catch (dropError) { debug(dropError); return; }
		failures.delete(key);
		await deps.flag(job, ref, cwd, error).catch(debug);
	}

	function forgetTicket(ticket: string) {
		pendingCloses.delete(ticket); failures.delete(ticketKey(ticket)); throttled.delete(ticket);
	}

	// A pending close of a plain task: the lead's done, throttled. A held close is dropped by its own review (see `drainHeld`), never by a write of the task.
	function dropTask(ref: string) {
		retries.delete(ref); failures.delete(taskKey(ref)); throttled.delete(ref);
	}

	async function drainTasks(job: Job) {
		// Siblings share the throttle: after one refusal under a parent, its other children wait for the next drain.
		const refusedParents = new Set<string>();
		for (const [ref, pending] of retries) {
			if (pending.at > clock() || (pending.parent && refusedParents.has(pending.parent)) || deps.reserved(pending.task)) continue;
			try {
				const current: KataIssue = (await kata.show(job, ref, pending.cwd)).issue;
				if (await deps.gone?.(job, ref, pending.cwd, current)) { dropTask(ref); continue; }
				// Seen claimed again after an unseen expiry: the close went with the old claim.
				if (retries.get(ref) !== pending) continue;
				const edited = editedSince(current, pending.task.contentRevision);
				if (edited || pending.task.revision === undefined || current.status !== "open" || current.revision !== pending.task.revision) {
					dropTask(ref);
					// A closed issue has nothing left to promise.
					if (current.status === "open") deps.dropped(ref, edited ? EDITED : "it changed in Kata");
					continue;
				}
				await deps.performTask(job, pending);
				if (retries.get(ref) === pending) retries.delete(ref);
				failures.delete(taskKey(ref));
			} catch (error) {
				// A throttled close was pended anew by `performTask`: it is not a failure.
				if (retries.get(ref) !== pending) { if (pending.parent) refusedParents.add(pending.parent); continue; }
				await failed(job, taskKey(ref), pending.task.ref, pending.cwd, error, () => { retries.delete(ref); });
			}
		}
	}

	// A close still inside its throttle backoff is refused by `close` without asking Kata: the drain does not start the attempt (its park clear and restore) before then.
	const backingOff = (ref: string) => (throttled.get(ref)?.until ?? 0) > clock();

	// A ticket close the lead owes: it lands once no plan item of the ticket is open and the ticket has no open child.
	async function drainTickets(job: Job) {
		for (const [ticket, pending] of pendingCloses) {
			try {
				const view: KataShow = await kata.show(job, ticket, pending.cwd);
				if (await deps.gone?.(job, ticket, pending.cwd, view.issue)) { forgetTicket(ticket); continue; }
				if (pendingCloses.get(ticket) !== pending) continue;
				const reopened = deps.itemsOpen(ticket), edited = editedSince(view.issue, pending.contentRevision);
				const closed = view.issue.status !== "open";
				if (closed || reopened || edited) {
					// Forgotten only once the comment is on the ticket: a failed post is tried again.
					await deps.ticketDropped(job, ticket, pending, closed ? "the ticket was closed in Kata without it" : reopened ? "the ticket has an open todo item again" : EDITED);
					forgetTicket(ticket);
					continue;
				}
				if (openChildren(view, ticket).length || backingOff(ticket)) continue;
				await deps.performTicket(job, ticket, pending);
				pendingCloses.delete(ticket); failures.delete(ticketKey(ticket));
			} catch (error) {
				if (isKataCode(error, "sibling_throttle")) { debug(error); continue; }
				await failed(job, ticketKey(ticket), ticket, pending.cwd, error, async () => {
					await deps.ticketDropped(job, ticket, pending, "Kata kept refusing it", true);
					forgetTicket(ticket);
				});
			}
		}
	}

	// A held close lands only on the item it was held for, once its children are closed (see held-close.ts for what each answer means).
	async function drainHeld(job: Job) {
		for (const [ref, held] of deps.held.entries()) {
			try {
				const view = await kata.show(job, ref, held.cwd);
				if (await deps.gone?.(job, ref, held.cwd, view.issue)) { deps.held.cancel(ref); continue; }
				if (!deps.held.has(ref)) continue;
				const review = deps.held.review(view, ref, held);
				if (review.kind === "wait") continue;
				if (review.kind === "ready") {
					if (backingOff(ref)) continue;
					await deps.performHeld(job, ref, held);
					deps.held.cancel(ref);
					continue;
				}
				if (review.kind === "stuck") await deps.held.stuck(job, ref, held.cwd, review.others, held.holder);
				else if (review.kind === "dropped") deps.held.drop(ref, review.reason);
				else deps.held.cancel(ref);
				throttled.delete(ref);
			} catch (error) {
				if (isKataCode(error, "sibling_throttle")) { debug(error); continue; }
				await failed(job, ref, ref, held.cwd, error, () => { deps.held.cancel(ref); }, held);
			}
		}
	}

	// The session ends with tasks of this parent still open: the parent is labelled needs-review and flagged needs-human, with one comment naming the tasks.
	// The record of what the plugin is about to set (`ended_marks`, then `ended_by`) is written first, so an end a short budget cuts off at any point leaves nothing the next prompt of
	// the session does not take back (it removes only what the record names and what is still the plugin's: see `takeBackEnd`).
	async function markEnded(job: Job, binding: Binding, shown: KataShow, open: KataIssue[]): Promise<void> {
		const { parent, workspace, sessionId } = binding, keys = sessionParentKeys(namespace);
		if (!sessionId) return;
		let issue = await owned(job, parent, workspace, { revision: shown.issue.revision, silent: true, who: { parent: true } });
		const meta = issue.metadata ?? {};
		const again = meta[keys.ended] === sessionId;
		const marks = again ? String(meta[keys.endedMarks] ?? "").split(",").filter(Boolean) : [];
		const labelled = hasLabel(shown.issue, NEEDS_REVIEW);
		if (!again) {
			if (!labelled) marks.push("label");
			const attention = meta[META.attention];
			if ((attention === undefined || attention === "ok") && oursToChange(meta)) marks.push("attention");
		}
		issue = await deps.work(job, parent, keys.endedMarks, marks.join(",") || undefined, workspace, issue);
		issue = await deps.work(job, parent, keys.ended, sessionId, workspace, issue);
		if (!labelled) await kata.run(job, reviewLabelArgs(parent), workspace);
		if (marks.includes("attention")) issue = (await kata.show(kata.fresh(job), parent, workspace)).issue;
		const now = issue.metadata ?? {};
		if (marks.includes("attention") && oursToChange(now) && now[META.attention] !== "stuck" && !(now[META.attention] === "needs-human" && now[META.attentionMsg] === endedParentAttention)) {
			// The message first: a flag without it, left by a write cut short, would read as someone else's.
			issue = await deps.work(job, parent, META.attentionMsg, endedParentAttention, workspace, issue);
			issue = await deps.work(job, parent, META.attention, "needs-human", workspace, issue);
		}
		const names = open.map(c => ({ ref: qualifiedRef(c, parent), title: c.title }));
		await kata.run(job, ["comment", parent, "--idempotency-key", `${namespace}-session-end:${digest(shown.issue.uid, sessionId, ...names.map(n => n.ref).sort())}`, "--body", endedParentComment(namespace, sessionId, names)], workspace);
	}

	async function auditAutoParents(job: Job, ending: boolean) {
		parentDone.clear();
		for (const binding of autoParents.values()) {
			const { parent, workspace } = binding;
			let decision: KataIssue | undefined, initial: KataShow | undefined, revision = -1;
			try {
				const running = deps.delegatesRunning();
				if (running && !ending) return;
				initial = await kata.show(job, parent, workspace);
				if (initial.issue.status === "closed" || !isAutomaticParent(namespace, initial.issue, binding.sessionId, binding.auto)) { parentDone.add(parent); throttled.delete(parent); continue; }
				if (await deps.gone?.(job, parent, workspace, initial.issue)) { parentDone.add(parent); continue; }
				const children = initial.children ?? [];
				// The session ends with tasks open, delegates still running or not: they die with it, so the parent is marked for a person.
				const open = children.filter(c => c.status !== "closed");
				if (ending && open.length) {
					// A parent several sessions share is left unmarked while an open task carries another session's mark: a lead releases its own as it ends.
					if (open.some(c => { const holder = c.metadata?.[SESSION_KEY]; return typeof holder === "string" && !!holder && holder !== deps.session(); })) { parentDone.add(parent); continue; }
					try { await markEnded(job, binding, initial, open); parentDone.add(parent); }
					catch (error) { debug(error); if (!isUnusable(error)) parentDone.add(parent); }
					continue;
				}
				if (running) continue;
				// A parent with no child that only holds untracked runs' reports (made for them, or left childless) held no proven work.
				const reportsOnly = ending && !children.length && (initial.comments ?? []).some(c => isReport(c.body));
				// A parent that never got a task, and no report either, is retired at the session's end.
				const neverPlanned = ending && !children.length && !reportsOnly;
				if ((!children.length && !ending) || open.length) { parentDone.add(parent); continue; }
				if (flagged.get(parent) === verdictKey(initial)) { parentDone.add(parent); continue; }
				const proven = provenWork(children);
				decision = await deps.releaseToClose(job, parent, workspace, initial.issue, { silent: true, who: { parent: true } });
				if (!decision) { parentDone.add(parent); continue; }
				// Releasing it wrote on it: read it again.
				if (decision.revision !== initial.issue.revision) {
					initial = await kata.show(kata.fresh(job), parent, workspace);
					// Written meanwhile: the next audit reads it again.
					if (initial.issue.revision !== decision.revision) { schedule(); continue; }
				}
				revision = initial.issue.revision;
				const closedTimes = proven.map(c => Date.parse(c.closed_at ?? ""));
				if (closedTimes.some((time: number) => !Number.isFinite(time))) throw new Error("Kata child close time unavailable");
				const since = closedTimes.length ? new Date(Math.min(...closedTimes)).toISOString() : undefined;
				const evidence: any[] = [];
				const audits = new Map<string, any[]>();
				// Children whose close event a purge in their project hides from `kata events`: cited by ref and the audit's evidence types.
				const hidden: string[] = [];
				// Evidence of a type the plugin does not know, as `<type> evidence on <child-ref>`: cited as external evidence, or named where Kata takes none.
				const unknown = new Set<string>();
				const files = new Set<string>();
				let changed = false;
				for (const child of proven) {
					let project = child.qualified_id ? projectOf(child.qualified_id) : undefined;
					if (!project && child.project_id === initial.issue.project_id) project = projectOf(parent);
					project ??= (await kata.projects(job, workspace)).find(p => p.id === child.project_id)?.name;
					if (!project) throw new Error("Kata child project unavailable");
					if (!audits.has(project)) audits.set(project, JSON.parse(await kata.run(job, ["audit", "closes", "--project", project, "--since", since!], workspace)).rows);
					const rows = audits.get(project)!;
					const row = rows.filter((r: any) => r.issue === child.short_id).sort((a: any, b: any) => b.event_id - a.event_id)[0];
					if (!row?.event_id) throw new Error("Kata child close event unavailable");
					const page = JSON.parse(await kata.run(job, ["events", "--project", project, "--after", String(row.event_id - 1), "--limit", "1"], workspace));
					const event = page.events?.[0];
					if (page.reset_required === true) {
						if (!Array.isArray(row.evidence_types) || !row.evidence_types.length) throw new Error("Kata child close evidence hidden by a purge");
						const ref = qualifiedRef(child, parent);
						evidence.push({ type: "external", account: `${ref} closed ${row.reason} with ${row.evidence_types.join(", ")} evidence; Kata event ${row.event_id} is hidden by a purge in project ${project}` });
						hidden.push(ref);
						continue;
					}
					const matches = event?.event_id === row.event_id && event.type === "issue.closed" && event.issue_uid === child.uid && Date.parse(event.payload?.closed_at) === Date.parse(child.closed_at ?? "");
					if (!matches || !Array.isArray(event.payload?.evidence) || !event.payload.evidence.length) {
						// A done close with no evidence (Kata's web page and TUI take none) holds the parent: say which child and who closed it, once per close event.
						if (matches && row.reason === "done" && (event.payload.evidence === undefined || event.payload.evidence === null || (Array.isArray(event.payload.evidence) && !event.payload.evidence.length))) {
							const ref = qualifiedRef(child, parent), actor = String(event.actor || row.actor || "unknown");
							try { await kata.run(job, ["comment", parent, "--idempotency-key", `${namespace}-child-no-evidence:${digest(initial.issue.uid, child.uid, String(row.event_id))}`, "--body", `${namespace.toUpperCase()}: this automatic parent stays open because ${ref} was closed done by ${actor} with no evidence, so there is none to carry over. Reopen ${ref} and close it again with evidence, or close this parent by hand.`], workspace); }
							catch (error) { debug(error); }
						}
						throw new Error("Kata current child evidence unavailable");
					}
					// Kata accepts attachment:<id> only when the closed issue carries attachment.<id>: copy the child's frozen descriptor
					// (origin included) to the parent; across projects, or with no descriptor, cite the document by name instead.
					for (const item of event.payload.evidence) {
						if (typeof item?.type === "string" && item.type.trim() && !KNOWN_EVIDENCE.has(item.type)) {
							const account = `${item.type} evidence on ${qualifiedRef(child, parent)}`;
							evidence.push({ type: "external", account });
							unknown.add(account);
							continue;
						}
						// A confirmed item names a claim comment on the child (Kata records the comment's id); Kata refuses it on any other issue, so the parent cites it by name.
						if (item.type === "confirmed") {
							evidence.push({ type: "external", account: `confirmed evidence ${typeof item.comment === "string" ? `${item.comment} ` : ""}on ${qualifiedRef(child, parent)}` });
							continue;
						}
						// Kata re-reads a cited file at the parent's close and refuses the close when it is gone, renamed, too large or over the per-close file cap, so the parent names the file, with the hash the child's close froze, and never cites it as `file:`.
						if (item.type === "file") {
							const { source, path, sha256 } = item.file ?? {};
							if (typeof source !== "string" || !source.trim() || typeof path !== "string" || !path.trim()) throw new Error("Malformed Kata evidence");
							const account = `file ${source}:${path}${typeof sha256 === "string" && sha256 ? ` (sha256 ${sha256})` : ""} on ${qualifiedRef(child, parent)}`;
							evidence.push({ type: "external", account });
							files.add(account);
							continue;
						}
						if (item.type !== "attachment" || typeof item.attachment_id !== "string") { evidence.push(item); continue; }
						const descriptor = item.attachment;
						if (child.project_id === initial.issue.project_id && descriptor && typeof descriptor === "object") {
							try { revision = JSON.parse(await kata.run(job, ["meta", "set", parent, `attachment.${item.attachment_id}`, JSON.stringify(descriptor), "--json-value", "--if-absent", "--if-match", String(revision)], workspace)).issue.revision; }
							catch (error) {
								if (isKataCode(error, "revision_conflict")) { changed = true; break; }
								if (!isKataCode(error, "metadata_guard_failed")) throw error;
							}
							evidence.push(item);
						} else {
							const name = typeof descriptor?.name === "string" && descriptor.name.trim() ? ` (${descriptor.name.trim()})` : "";
							evidence.push({ type: "external", account: `attachment ${qualifiedRef(child, parent)}/${item.attachment_id}${name}` });
						}
					}
				}
				if (changed) { schedule(); continue; } // Someone else changed the parent since the audit read it.
				let verdict: string[], basis: string;
				if (neverPlanned) {
					verdict = ["--wontfix"];
					basis = "";
				} else if (reportsOnly) {
					verdict = ["--wontfix"];
					basis = "It held no proven work, only the reports of untracked subagent runs, so it is closed as wontfix, not as done.";
				} else if (!proven.length && movedTo(namespace, initial.issue)) {
					verdict = ["--wontfix"];
					basis = `The plan moved to ${movedTo(namespace, initial.issue)} in another project, and this parent held no completed work, so it is closed as wontfix, not as done.`;
				} else if (proven.length && proven.every(c => c.closed_reason === "audit-no-change")) {
					// Kata takes no external evidence with this reason, and a re-cited `file:` could be refused at this close: a hidden child, a cited file, or evidence of an unknown type, is named, not cited.
					verdict = ["--audit-no-change", "--evidence", evidenceValue("no-change-audit", "every child issue was closed as an audit that found nothing to change"), ...proofArgs(evidence.filter(e => e.type !== "external"))];
					basis = "Every child was an audit that found nothing to change; their reviewed paths are carried over.";
					if (hidden.length) basis += ` The close events of ${hidden.join(", ")} are hidden by a purge in the project, so their reviewed paths are not carried over.`;
					if (files.size) basis += ` Kata takes no external evidence with this reason, so the cited files are named here: ${[...files].join("; ")}.`;
					if (unknown.size) basis += ` The plugin does not know the evidence type of ${[...unknown].join(", ")}, so it is not carried over.`;
				} else {
					const proof = proofArgs(evidence);
					if (!proof.length) throw new Error("Kata child close evidence union is empty");
					verdict = ["--done", ...proof];
					basis = "Evidence is the union of their current Kata-recorded close events.";
					if (hidden.length) basis += ` A purge in the project hides the close events of ${hidden.join(", ")}; they are cited by ref with the evidence types Kata's close audit lists.`;
				}
				// Read again past the operation's earlier reads: the children may have changed while the evidence was gathered.
				const final: KataShow = await kata.show(kata.fresh(job), parent, workspace);
				const finalChildren = final.children ?? [];
				if (final.issue.status === "closed") { parentDone.add(parent); throttled.delete(parent); continue; }
				if (deps.delegatesRunning()) continue;
				if (final.issue.revision !== revision || finalChildren.length !== children.length || finalChildren.some(c => c.status !== "closed" || !children.some(old => old.uid === c.uid && old.revision === c.revision))) continue;
				await close(job, ["close", parent, "--if-match", String(final.issue.revision), "--idempotency-key", `${namespace}-parent-close:${parent}:${final.issue.revision}`, "--message", neverPlanned ? endedEmptyParent(namespace, binding.sessionId!) : `${namespace.toUpperCase()} session ${binding.sessionId}: ${finalChildren.length ? `all ${finalChildren.length} child issues are closed in Kata` : "it has no child issues"} and delegated work has settled. ${basis}`, ...verdict], workspace);
				parentDone.add(parent);
			} catch (error) {
				debug(error);
				if (isKataCode(error, "sibling_throttle")) continue;
				try {
					const live = await owned(kata.fresh(job), parent, workspace, { silent: true, who: { parent: true } });
					// The audit's own writes (the attachment copies) moved the parent's revision on: compare against that one.
					if (decision && live.revision !== revision) { schedule(); continue; }
					await kata.run(job, reviewLabelArgs(parent), workspace);
					if (initial && !isUnusable(error)) {
						const current: KataShow = await kata.show(job, parent, workspace);
						flagged.set(parent, verdictKey(initial, current.issue.revision));
						parentDone.add(parent);
					}
				} catch (error) { debug(error); }
			}
		}
	}

	const owedBackoffs = () => [...throttled.entries()].filter(([ref]) => owed(ref));
	return {
		close,
		pendTaskClose(task, to, change, cwd, parent) {
			retries.set(task.ref, { task: (({ url: _url, ...rest }) => rest)(task), to, change: { ...change }, cwd, at: throttled.get(task.ref)?.until ?? clock() + LIMITS.retryMs, ...(parent ? { parent } : {}) });
			failures.delete(taskKey(task.ref));
			schedule();
			return `Closing "${task.content}" is deferred under Kata's sibling throttle. It remains open, and the plugin retries until the throttle window clears.`;
		},
		cancelTaskClose: dropTask,
		dropLapsed(ref) {
			let dropped = false, ticket: PendingClose | undefined;
			const gone = deps.droppedCloses;
			for (const [key, pending] of [...retries]) if (sameRef(key, ref)) { gone?.drop(taskId(key, pending)); dropTask(key); dropped = true; }
			for (const [key, pending] of [...pendingCloses]) if (sameRef(key, ref)) { gone?.drop(ticketId(key, pending)); forgetTicket(key); ticket = pending; dropped = true; }
			for (const [key, held] of deps.held.entries()) if (sameRef(key, ref)) { gone?.drop(heldId(key, held)); deps.held.cancel(key); dropped = true; }
			return { dropped, ...(ticket ? { ticket } : {}) };
		},
		hasTaskClose: ref => retries.has(ref),
		rebaseTaskClose(ref, revision, bumps) {
			const pending = retries.get(ref);
			if (pending?.task.revision !== undefined && revision >= pending.task.revision && revision - pending.task.revision <= bumps) pending.task.revision = revision;
		},
		owesRemoval: ref => retries.get(ref)?.change.remove === true,
		cancelRemoval(ref) { if (retries.get(ref)?.change.remove === true) dropTask(ref); },
		pendTicketClose(ref, request, cwd) {
			const pending = { ...request, cwd };
			// Asked for again, a close a lapse dropped is a new one.
			deps.droppedCloses?.undrop(ticketId(ref, pending));
			pendingCloses.set(ref, pending); failures.delete(ticketKey(ref));
		},
		addAutoParent(binding) { autoParents.set(binding.parent, binding); parentDone.delete(binding.parent); },
		dropAutoParent(parent) { autoParents.delete(parent); },
		dropPlan(parent) {
			autoParents.delete(parent);
			for (const [ref, pending] of retries) if (pending.parent === parent) dropTask(ref);
		},
		hasPlanCloses: parent => [...retries.values()].some(pending => pending.parent === parent),
		renamePlan(moved) {
			const rekey = <V>(map: Map<string, V>) => {
				const entries = [...map];
				map.clear();
				for (const [ref, value] of entries) map.set(moved(ref), renameRefs(value, moved));
			};
			rekey(autoParents); rekey(retries); rekey(pendingCloses); rekey(throttled);
			deps.held.rename(moved);
			prune();
			if (retries.size || throttled.size) schedule();
		},
		schedule,
		// Never throws. A running delegate pauses only the automatic-parent audit.
		async drain(job, { parents = true, ending = false } = {}) {
			try {
				await drainTasks(job);
				await drainTickets(job);
				await drainHeld(job);
				if (typeof parents === "function" ? parents() : parents) await auditAutoParents(job, ending);
			} catch (error) { debug(error); }
			prune();
			if (retries.size || owedBackoffs().length) schedule();
		},
		halt,
		snapshot: () => ({
			autoParents: [...autoParents.values()], retries: [...retries.entries()],
			...(pendingCloses.size ? { pendingCloses: [...pendingCloses.entries()] } : {}),
			...(deps.held.entries().length ? { held: deps.held.entries() } : {}),
			...(owedBackoffs().length ? { throttled: owedBackoffs() } : {}),
			...(failures.size ? { failures: [...failures] } : {}),
		}),
		owesClose: () => retries.size > 0 || pendingCloses.size > 0 || deps.held.entries().length > 0,
		owes: () => retries.size > 0 || pendingCloses.size > 0 || deps.held.entries().length > 0 || [...autoParents.keys()].some(parent => !parentDone.has(parent)),
		restore(saved, { arm = true } = {}) {
			retries.clear(); autoParents.clear(); pendingCloses.clear(); failures.clear(); flagged.clear(); parentDone.clear(); throttled.clear();
			const gone = deps.droppedCloses, dropped: PendingClose[] = [];
			deps.held.restore(saved?.held?.filter(([ref, held]) => !gone?.wasDropped(heldId(ref, held))));
			clearTimer();
			if (!saved) return dropped;
			for (const binding of saved.autoParents ?? []) autoParents.set(binding.parent, binding);
			for (const [ref, pending] of saved.retries ?? []) if (!gone?.wasDropped(taskId(ref, pending))) retries.set(ref, pending);
			for (const [ticket, pending] of saved.pendingCloses ?? []) if (!gone?.wasDropped(ticketId(ticket, pending))) pendingCloses.set(ticket, pending); else dropped.push(pending);
			for (const [ref, backoff] of saved.throttled ?? []) throttled.set(ref, backoff);
			for (const [key, count] of saved.failures ?? []) failures.set(key, count);
			prune();
			if (arm && (retries.size || throttled.size)) schedule();
			return dropped;
		},
	};
}
