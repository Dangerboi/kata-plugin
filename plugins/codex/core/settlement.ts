// Generated from core/settlement.ts; edit there.
import { isKataCode, isUnusable, KataError, type Job, type Kata } from "./kata-cli";
import { delegateKeys, EVIDENCE, evidenceArgs, evidenceValue, isAutomaticParent, isMission, META, missionCloseArgs, NO_PROOF_REASONS, REPORT_HEADING, reviewLabelArgs, sessionParentKeys, teammateOf, type Binding, type Change, type KataIssue, type KataShow, type OwnedOptions, type Status, type Task } from "./model";
import { LIMITS } from "./limits";
import { projectOf, qualifiedRef } from "./refs";

// The timer fires this long after the earliest close is due, so the throttle window has passed.
const TIMER_MARGIN_MS = 100;

// Settlement: the closes the plugin still owes a session. Throttled task closes,
// ticket closes waiting on open children, and the automatic parent's close (with
// any earlier-version mission its delegate's settle left open) are retried by one drain, woken by
// one timer, and saved in one snapshot.

// A pending close that keeps failing for a reason other than the throttle is dropped after this many drains.
export const MAX_FAILURES = 3;

// `label`: the lead asked for this close, so the session that closes it (now or on a later drain) is labelled with the ticket.
export type CloseRequest = { key: string; message: string; evidence: string[]; label?: true };
// A plain task's (or ticket's) close held for its children: `args` is the close as it was written (`close <ref> --done --message …`, see `doneCloses`), without the revision guard and the idempotency key, and its retry sends it whole.
// `mark`: what the item should look like in Kata for the close to land (see `heldMark`): for an agent's close, the item as its assignment left it; for the lead's, as Kata showed it when the close was held. The drain lands the close only while the item still looks so.
// `holder`: whose close it is, the delegate record's id or `LEAD`: only that holder's own exit hands the item back quietly, and any other agent taking the item up drops the hold.
// `run`: the Workflow run of the holder; a child issue that carries it in Kata is the run's own.
export type HeldMark = { status: string; teammate: string; agent: string };
export const LEAD = "lead";
export type TaskHold = { key: string; args: string[]; holder: string; run?: string; mark?: HeldMark };
export type PendingClose = ((CloseRequest & { args?: undefined }) | TaskHold) & { cwd: string };
// `parent`: the plan parent of a plan task's close; none for a ticket item's.
export type TaskClose = { task: Task; to: Status; change: Change; cwd: string; at: number; parent?: string };
export type SettlementSnapshot = {
	autoParents: Binding[];
	retries: [string, TaskClose][];
	pendingCloses?: [string, PendingClose][];
	// Refs Kata's sibling throttle refused: how many times in a row and when the next try may run, so a restart keeps the backoff.
	throttled?: [string, { count: number; until: number }][];
};

export interface SettlementDeps {
	namespace: string;
	kata: Pick<Kata, "run" | "show" | "projects" | "fresh">;
	owned(job: Job, ref: string, cwd: string, options?: OwnedOptions): Promise<KataIssue>;
	clock(): number;
	timer(fire: () => void, ms: number): () => void;
	due(): void;
	delegatesRunning(): boolean;
	itemsOpen(ticket: string): boolean;
	// A held close was dropped because its item changed in Kata since the hold (`reason` says how): the lead is told.
	heldDropped(ref: string, reason: string): void;
	// Whether `ref` is a child issue made for an agent of the run, by the plugin's records: its close the held close waits for. Another open child is nobody's to close here.
	isRunChild(ref: string): boolean;
	// An agent's held close waits on open children that no agent of the run will close: the hold is dropped, the item flagged needs-review and the lead told.
	heldStuck(job: Job, ref: string, cwd: string, others: string[]): Promise<void>;
	// Whether an agent still holds the issue: its close waits for the agent to hand it back.
	heldByAgent(ref: string): boolean;
	performTask(job: Job, pending: TaskClose): Promise<void>;
	performTicket(job: Job, ticket: string, request: PendingClose): Promise<void>;
	// A close was dropped: label the issue needs-review and comment with Kata's error code.
	flag(job: Job, ref: string, cwd: string, error: unknown): Promise<void>;
	debug(error: unknown): void;
}

export interface Settlement {
	// Runs a `kata close` argv (the ref is its second element). A ref Kata's sibling throttle refused before is probed with `--dry`
	// first and closed for real only when the probe passes; one still inside its backoff is refused without a call. A refusal throws
	// the `sibling_throttle` error and doubles that ref's wait.
	close(job: Job, args: string[], cwd: string): Promise<string>;
	pendTaskClose(task: Task, to: Status, change: Change, cwd: string, parent?: string): string;
	cancelTaskClose(ref: string): void;
	hasTaskClose(ref: string): boolean;
	// A pending close of `ref` our own writes moved by at most `bumps` revisions (a link write bumps both ends on Kata after 0.24)
	// is guarded by `revision` from now on. A larger move is someone else's change, and the drain still drops the close.
	rebaseTaskClose(ref: string, revision: number, bumps: number): void;
	// Drop the task's pending removal and its failure count; a pending completion stays.
	cancelRemoval(ref: string): void;
	// Holds the close of `ref` until its open children close (see `drain`); a later hold of the same ref replaces it.
	holdClose(ref: string, request: CloseRequest | TaskHold, cwd: string): void;
	hasHeldClose(ref: string): boolean;
	// Whose held close `ref` carries (`LEAD` or a delegate record's id), or undefined when it carries none.
	heldBy(ref: string): string | undefined;
	// Drops the held close of a plain task or ticket whose agent did not finish (a ticket's close that is not an agent's stays: its items decide it). True when it dropped one.
	cancelHeldClose(ref: string): boolean;
	// The plugin itself handed the held item back: the hold now stands on the status and teammate that hand back wrote (the identity of the agent that took it up stays what it was).
	rebaseHeldClose(ref: string, written: { status?: string; teammate?: string }): void;
	addAutoParent(binding: Binding): void;
	dropAutoParent(parent: string): void;
	// The plan parent was deleted: drop its automatic parent's close and its plan tasks' pending closes.
	dropPlan(parent: string): void;
	hasPlanCloses(parent: string): boolean;
	// The plan parent moved: its automatic parent's close and its plan tasks' pending closes follow it.
	renamePlan(old: string, current: string): void;
	// Arm the timer (the core's local plan retries on it too).
	schedule(): void;
	// The instance is going away: the timer is cleared and nothing arms it again, so no drain starts on its own afterwards.
	halt(): void;
	// `parents: false` leaves the automatic parents open (the host closes them when the session ends). A function is asked after the pending closes ran.
	// `ending`: the session is ending, so a parent that holds only untracked runs' reports may close too; mid-session it stays open for a plan to come.
	drain(job: Job, options?: { parents?: boolean | (() => boolean); ending?: boolean }): Promise<void>;
	snapshot(): SettlementSnapshot;
	// Whether closes are still owed: a pending close (a task's or a ticket's), or an automatic parent whose close the last
	// audit still means to make, not one it left open on purpose (flagged needs-review, closed, or no longer this session's).
	// A parent not yet audited is owed.
	owes(): boolean;
	restore(saved: SettlementSnapshot | undefined): void;
}

export const openChildren = (view: KataShow, ticket: string): string[] => (view.children ?? []).filter(c => c.status !== "closed").map(c => qualifiedRef(c, ticket));

// What a held close stands on: the item's work status and teammate in Kata, and the identity of the last agent that took it up (its name, and the Workflow run and place
// it has). A block, a restart, another agent taking the item up, or any other write that moves one of them means the item is no longer the finished one the close was made for.
export function heldMark(namespace: string, issue: KataIssue): HeldMark {
	const keys = delegateKeys(namespace), meta = issue.metadata;
	return { status: String(meta?.[META.status] ?? ""), teammate: teammateOf(issue), agent: [keys.name, keys.run, keys.runAgent, keys.workflowName].map(key => String(meta?.[key] ?? "")).join("\u0000") };
}
function heldChange(namespace: string, issue: KataIssue, mark: HeldMark | undefined): string | undefined {
	if (!mark) return undefined;
	const now = heldMark(namespace, issue);
	// A mark saved by a version before `workflowName` has one part fewer: only the parts it has are compared.
	const saved = mark.agent.split("\u0000");
	if (now.agent.split("\u0000").slice(0, saved.length).join("\u0000") !== mark.agent) return "another agent took the item up";
	if (now.status !== mark.status) return `its status is now ${now.status || "unset"} in Kata, not ${mark.status || "unset"}`;
	if (now.teammate !== mark.teammate) return "its teammate changed in Kata";
	return undefined;
}

// The work an automatic parent's closed children show: those that prove a change (a close without proof, as wontfix, duplicate or superseded, proves none) and the legacy mission issues an earlier version made to record a delegate's run.
// Kata takes these kinds only under their own close reason, never under the parent's `--done`.
const OWN_REASON_EVIDENCE: ReadonlySet<string> = new Set(["duplicate-of", "superseded-by", "no-change-audit"]);
// The evidence types the audit knows how to carry over. A type Kata added since is cited as external evidence on its child instead of stopping the parent's close.
const KNOWN_EVIDENCE: ReadonlySet<string> = new Set(["attachment", ...EVIDENCE.map(spec => spec.kind)]);

function workOf(namespace: string, children: readonly KataIssue[]): { proven: KataIssue[]; missionCount: number } {
	const proven: KataIssue[] = [];
	let missionCount = 0;
	for (const c of children) if (isMission(namespace, c)) missionCount++; else if (!NO_PROOF_REASONS.has(c.closed_reason ?? "")) proven.push(c);
	return { proven, missionCount };
}

// The parent a plan moved to from this automatic parent (`todo init` with `workspace`), when it records one.
const movedTo = (namespace: string, issue: KataIssue): string | undefined => {
	const value = issue.metadata?.[sessionParentKeys(namespace).moved];
	return typeof value === "string" && value ? value : undefined;
};

// What the settlement audit does with this automatic parent: "closed" when it already closed it, "closes" when it will once delegated work settles
// (every child is closed, an open mission is closed by the audit, with some work of its own, a mission to show, or a plan that moved elsewhere),
// undefined otherwise. A parent whose children are all wontfix gets a review label instead, unless its plan moved.
export function autoParentCloses(namespace: string, view: KataShow, binding: Pick<Binding, "sessionId" | "auto">): "closed" | "closes" | undefined {
	if (!isAutomaticParent(namespace, view.issue, binding.sessionId, binding.auto)) return undefined;
	if (view.issue.status === "closed") return "closed";
	const children = view.children ?? [];
	if (!children.length || children.some(c => c.status !== "closed" && !isMission(namespace, c))) return undefined;
	const { proven, missionCount } = workOf(namespace, children);
	return proven.length > 0 || missionCount > 0 || movedTo(namespace, view.issue) ? "closes" : undefined;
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

export function createSettlement(deps: SettlementDeps): Settlement {
	const { namespace, kata, owned, clock, debug } = deps;
	const autoParents = new Map<string, Binding>();
	const retries = new Map<string, TaskClose>();
	const pendingCloses = new Map<string, PendingClose>();
	const failures = new Map<string, number>();
	// Audited and flagged at this revision with these children: not audited again until either changes.
	const flagged = new Map<string, string>();
	// Automatic parents the last audit finished with: nothing more to close; a parent not yet audited is owed.
	const parentDone = new Set<string>();
	const verdictKey = (view: KataShow, revision = view.issue.revision) => `${revision}|${(view.children ?? []).map(c => `${c.uid}:${c.revision}`).sort().join(",")}`;
	// A close's failure count lives under one key, whoever counts or clears it.
	const taskKey = (ref: string) => `task:${ref}`, ticketKey = (ticket: string) => `ticket:${ticket}`;
	let cancelTimer: (() => void) | undefined, armedFor = 0, halted = false;
	// Refs whose close Kata's sibling throttle refused: how many times in a row, and when the next try may run.
	const throttled = new Map<string, { count: number; until: number }>();
	// A backoff is kept only for a ref whose close is still owed: a close someone else made, or one nobody retries, leaves none behind.
	const owed = (ref: string) => retries.has(ref) || pendingCloses.has(ref) || autoParents.has(ref);
	const prune = () => { for (const ref of throttled.keys()) if (!owed(ref)) throttled.delete(ref); };
	const refused = (ref: string) => {
		const count = (throttled.get(ref)?.count ?? 0) + 1;
		throttled.set(ref, { count, until: clock() + Math.min(LIMITS.retryMs * 2 ** (count - 1), LIMITS.retryMaxMs) });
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

	// Armed for the earliest wait: a pending task close's due time, a throttled close's backoff end, or a retry interval after a drain that left a due one failing.
	// An armed timer that fires later than that wait is armed again for it.
	function schedule() {
		if (halted) return;
		const now = clock(), waits = [...retries.values()].map(pending => pending.at > now ? pending.at - now : LIMITS.retryMs);
		for (const [ref, { until }] of throttled) if (until > now && owed(ref)) waits.push(until - now);
		const at = now + (waits.length ? Math.min(...waits) : LIMITS.retryMs) + TIMER_MARGIN_MS;
		if (cancelTimer && armedFor <= at) return;
		cancelTimer?.();
		armedFor = at;
		cancelTimer = deps.timer(() => { cancelTimer = undefined; if (!halted) deps.due(); }, at - now);
	}
	function clearTimer() { cancelTimer?.(); cancelTimer = undefined; }
	function halt() { halted = true; clearTimer(); }

	// A failed close counts one drain; the third drops it and flags the issue. Kata being unreachable counts none.
	async function failed(job: Job, key: string, ref: string, cwd: string, error: unknown, drop: () => void) {
		debug(error);
		if (isUnusable(error)) return;
		const count = (failures.get(key) ?? 0) + 1;
		if (count < MAX_FAILURES) { failures.set(key, count); return; }
		failures.delete(key);
		drop();
		await deps.flag(job, ref, cwd, error).catch(debug);
	}

	// A pending close of a plain task: the lead's done, throttled. A held close is dropped by its own predicate (see `drainTickets`), never by a write of the task.
	function dropTask(ref: string) {
		retries.delete(ref); failures.delete(taskKey(ref)); throttled.delete(ref);
	}

	async function drainTasks(job: Job) {
		// Siblings share the throttle: after one refusal under a parent, its other children wait for the next drain.
		const refusedParents = new Set<string>();
		for (const [ref, pending] of retries) {
			if (pending.at > clock() || (pending.parent && refusedParents.has(pending.parent))) continue;
			try {
				const current: KataIssue = (await kata.show(job, ref, pending.cwd)).issue;
				if (pending.task.revision === undefined || current.status !== "open" || current.revision !== pending.task.revision) { dropTask(ref); continue; }
				await deps.performTask(job, pending);
				if (retries.get(ref) === pending) retries.delete(ref);
				failures.delete(taskKey(ref));
			} catch (error) {
				// A throttled close was pended anew by `performTask`: it is not a failure.
				if (retries.get(ref) !== pending) { if (pending.parent) refusedParents.add(pending.parent); continue; }
				await failed(job, taskKey(ref), pending.task.ref, pending.cwd, error, () => retries.delete(ref));
			}
		}
	}

	async function drainTickets(job: Job) {
		for (const [ticket, pending] of pendingCloses) {
			try {
				const view: KataShow = await kata.show(job, ticket, pending.cwd);
				if (view.issue.status !== "open" || (!pending.args && deps.itemsOpen(ticket))) { pendingCloses.delete(ticket); failures.delete(ticketKey(ticket)); throttled.delete(ticket); continue; }
				// An agent that holds the item again (the held close's own, resumed) is still at work: the item is read when it hands it back.
				if (pending.args && deps.heldByAgent(ticket)) continue;
				// A held close lands only on the item it was held for: unchanged in Kata since the hold, and its children all closed.
				const changed = pending.args ? heldChange(namespace, view.issue, pending.mark) : undefined;
				if (changed) { pendingCloses.delete(ticket); failures.delete(ticketKey(ticket)); throttled.delete(ticket); deps.heldDropped(ticket, changed); continue; }
				const open = openChildren(view, ticket);
				if (open.length) {
					const runKey = delegateKeys(namespace).run;
					const held = pending.args ? pending : undefined;
					const ours = new Set((view.children ?? []).filter(child => held?.run !== undefined && child.metadata?.[runKey] === held.run).map(child => qualifiedRef(child, ticket)));
					const others = held && held.holder !== LEAD ? open.filter(child => !ours.has(child) && !deps.isRunChild(child)) : [];
					if (!others.length) continue;
					await deps.heldStuck(job, ticket, pending.cwd, others);
					pendingCloses.delete(ticket); failures.delete(ticketKey(ticket)); throttled.delete(ticket);
					continue;
				}
				await deps.performTicket(job, ticket, pending);
				pendingCloses.delete(ticket); failures.delete(ticketKey(ticket));
			} catch (error) {
				if (isKataCode(error, "sibling_throttle")) { debug(error); schedule(); continue; }
				await failed(job, ticketKey(ticket), ticket, pending.cwd, error, () => pendingCloses.delete(ticket));
			}
		}
	}

	async function auditAutoParents(job: Job, ending: boolean) {
		parentDone.clear();
		for (const binding of autoParents.values()) {
			const { parent, workspace } = binding;
			let decision: KataIssue | undefined, initial: KataShow | undefined, revision = -1;
			try {
				if (deps.delegatesRunning()) return;
				initial = await kata.show(job, parent, workspace);
				if (initial.issue.status === "closed" || !isAutomaticParent(namespace, initial.issue, binding.sessionId, binding.auto)) { parentDone.add(parent); throttled.delete(parent); continue; }
				// A mission an earlier version left open (its delegate's settle was cut off at shutdown, killed, throttled) would hold the
				// parent open for good: the audit closes it once nothing else is open. No revision guard: the close decides nothing, and
				// one that lands after the delegate's own close (a pi child settling in its own process) changes nothing.
				const open = (initial.children ?? []).filter(c => c.status !== "closed");
				if (open.length && open.every(c => isMission(namespace, c))) {
					for (const c of open) await close(job, missionCloseArgs(qualifiedRef(c, parent)), workspace);
					initial = await kata.show(job, parent, workspace);
				}
				const children = initial.children ?? [];
				// A parent with no child that only holds untracked runs' reports (made for them, or left childless) held no proven work.
				const reportsOnly = ending && !children.length && (initial.comments ?? []).some(c => (c.body ?? "").startsWith(REPORT_HEADING));
				if ((!children.length && !reportsOnly) || children.some(c => c.status !== "closed")) { parentDone.add(parent); continue; }
				if (flagged.get(parent) === verdictKey(initial)) { parentDone.add(parent); continue; }
				// Tasks closed without proof and legacy mission issues add no evidence: a mission recorded a delegate's run, not proof of work.
				const { proven, missionCount } = workOf(namespace, children);
				// A parent of only legacy missions (and tasks closed without proof) closes as wontfix at the session's end: mid-session a plan may still come.
				if (!ending && !proven.length && missionCount) { parentDone.add(parent); continue; }
				decision = await owned(job, parent, workspace, { revision: initial.issue.revision });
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
					if (event?.event_id !== row.event_id || event.type !== "issue.closed" || event.issue_uid !== child.uid || Date.parse(event.payload?.closed_at) !== Date.parse(child.closed_at ?? "") || !Array.isArray(event.payload?.evidence) || !event.payload.evidence.length) throw new Error("Kata current child evidence unavailable");
					// Kata accepts attachment:<id> only when the closed issue carries attachment.<id>: copy the child's frozen descriptor
					// (origin included) to the parent; across projects, or with no descriptor, cite the document by name instead.
					for (const item of event.payload.evidence) {
						if (typeof item?.type === "string" && item.type.trim() && !KNOWN_EVIDENCE.has(item.type)) {
							const account = `${item.type} evidence on ${qualifiedRef(child, parent)}`;
							evidence.push({ type: "external", account });
							unknown.add(account);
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
				// A plan of only legacy missions (and tasks closed without proof) held no proven work: wontfix claims none was done.
				const runsPhrase = `${missionCount} recorded subagent run${missionCount === 1 ? "" : "s"}`;
				let verdict: string[], basis: string;
				if (reportsOnly) {
					verdict = ["--wontfix"];
					basis = "It held no proven work, only the reports of untracked subagent runs, so it is closed as wontfix, not as done.";
				} else if (!proven.length && missionCount) {
					verdict = ["--wontfix"];
					basis = `It held no proven work, only ${runsPhrase} and tasks closed without proof, so it is closed as wontfix, not as done.`;
				} else if (!proven.length && movedTo(namespace, initial.issue)) {
					verdict = ["--wontfix"];
					basis = `The plan moved to ${movedTo(namespace, initial.issue)} in another project, and this parent held no completed work, so it is closed as wontfix, not as done.`;
				} else if (proven.length && proven.every(c => c.closed_reason === "audit-no-change")) {
					// Kata takes only no-change-audit and reviewed-paths evidence with this reason: a hidden child, or evidence of an unknown type, is named, not cited.
					verdict = ["--audit-no-change", "--evidence", evidenceValue("no-change-audit", "every child issue was closed as an audit that found nothing to change"), ...proofArgs(evidence.filter(e => e.type !== "external"))];
					basis = "Every child was an audit that found nothing to change; their reviewed paths are carried over.";
					if (hidden.length) basis += ` The close events of ${hidden.join(", ")} are hidden by a purge in the project, so their reviewed paths are not carried over.`;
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
				await close(job, ["close", parent, "--if-match", String(final.issue.revision), "--idempotency-key", `${namespace}-parent-close:${parent}:${final.issue.revision}`, "--message", `${namespace.toUpperCase()} session ${binding.sessionId}: ${finalChildren.length ? `all ${finalChildren.length} child issues are closed in Kata` : "it has no child issues"} and delegated work has settled. ${basis}`, ...verdict], workspace);
				parentDone.add(parent);
			} catch (error) {
				debug(error);
				if (isKataCode(error, "sibling_throttle")) { schedule(); continue; }
				try {
					const live = await owned(kata.fresh(job), parent, workspace);
					// The audit's own writes (the attachment copies) moved the parent's revision on: compare against that one.
					if (decision && live.revision !== revision) { schedule(); continue; }
					await kata.run(job, reviewLabelArgs(parent), workspace);
					if (initial && !isUnusable(error)) {
						const current: KataShow = await kata.show(job, parent, workspace);
						flagged.set(parent, verdictKey(initial, current.issue.revision));
						// Left open on purpose, flagged for a person: not a close the audit still means to make.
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
		hasTaskClose: ref => retries.has(ref),
		rebaseTaskClose(ref, revision, bumps) {
			const pending = retries.get(ref);
			if (pending?.task.revision !== undefined && revision >= pending.task.revision && revision - pending.task.revision <= bumps) pending.task.revision = revision;
		},
		cancelRemoval(ref) { if (retries.get(ref)?.change.remove === true) dropTask(ref); },
		holdClose(ref, request, cwd) { pendingCloses.set(ref, { ...request, cwd }); failures.delete(ticketKey(ref)); },
		hasHeldClose: ref => pendingCloses.has(ref),
		heldBy: ref => { const held = pendingCloses.get(ref); return held?.args ? held.holder : undefined; },
		cancelHeldClose(ref) { if (!pendingCloses.get(ref)?.args) return false; pendingCloses.delete(ref); failures.delete(ticketKey(ref)); return true; },
		rebaseHeldClose(ref, written) { const held = pendingCloses.get(ref); if (held?.args && held.mark) held.mark = { ...held.mark, ...written }; },
		addAutoParent(binding) { autoParents.set(binding.parent, binding); parentDone.delete(binding.parent); },
		dropAutoParent(parent) { autoParents.delete(parent); },
		dropPlan(parent) {
			autoParents.delete(parent);
			for (const [ref, pending] of retries) if (pending.parent === parent) dropTask(ref);
		},
		hasPlanCloses: parent => [...retries.values()].some(pending => pending.parent === parent),
		renamePlan(old, current) {
			const marker = autoParents.get(old);
			autoParents.delete(old);
			if (marker) autoParents.set(current, { ...marker, parent: current });
			for (const pending of retries.values()) if (pending.parent === old) pending.parent = current;
		},
		schedule,
		// Never throws. A running delegate pauses only the automatic-parent audit.
		async drain(job, { parents = true, ending = false } = {}) {
			try {
				await drainTasks(job);
				await drainTickets(job);
				if (typeof parents === "function" ? parents() : parents) await auditAutoParents(job, ending);
			} catch (error) { debug(error); }
			prune();
			if (retries.size) schedule();
		},
		halt,
		snapshot: () => ({
			autoParents: [...autoParents.values()], retries: [...retries.entries()],
			...(pendingCloses.size ? { pendingCloses: [...pendingCloses.entries()] } : {}),
			...(owedBackoffs().length ? { throttled: owedBackoffs() } : {}),
		}),
		owes: () => retries.size > 0 || pendingCloses.size > 0 || [...autoParents.keys()].some(parent => !parentDone.has(parent)),
		restore(saved) {
			retries.clear(); autoParents.clear(); pendingCloses.clear(); failures.clear(); flagged.clear(); parentDone.clear(); throttled.clear();
			clearTimer();
			if (!saved) return;
			for (const binding of saved.autoParents ?? []) autoParents.set(binding.parent, binding);
			for (const [ref, pending] of saved.retries ?? []) retries.set(ref, pending);
			for (const [ticket, pending] of saved.pendingCloses ?? []) pendingCloses.set(ticket, pending);
			for (const [ref, backoff] of saved.throttled ?? []) throttled.set(ref, backoff);
			prune();
			if (retries.size || throttled.size) schedule();
		},
	};
}
