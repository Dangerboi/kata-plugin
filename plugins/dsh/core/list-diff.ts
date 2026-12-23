// Generated from core/list-diff.ts; edit there.
// A whole todo list against the Kata plan, as OpenCode's `todowrite` and dsh's `todo_write` send it: pure, no Kata, no host, no I/O.
import { itemTicket, proofProblem } from "./model";
import { QUALIFIED_REF_ONLY } from "./refs";
import { OPEN, type Status } from "./status";
import { LIST_BLANK_ITEM, listBackToPending, listCancelNeedsReason, listCompleteNeedsProof, listItemAlreadyClosed, listItemMissing, listItemReopened, listItemUnissued, listNewItemCancelled, listPlanTail, listRefusal, listRepeatedItem, listSharedTicketItem, type ToolWording, somebodyElseLine } from "./wording";
import { groupsOf, representative, type PlanItem } from "./plan-copies";

export const LIST_STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];
export type ListItem = { content: string; status: ListStatus; message?: string; evidence?: string[]; reason?: string; blocker?: string };
export type ListOp =
	| { op: "append"; items: string[] }
	| { op: "start"; task: string }
	| { op: "done"; task: string; message: string; evidence: string[] }
	| { op: "drop"; task: string; message: string; evidence?: string[] }
	| { op: "block"; task: string; reason: string; evidence?: string[] }
	| { op: "unblock"; task: string };
type ListView = { content: string; status: ListStatus; blocker?: string };

const LISTED: Record<Status, ListStatus> = { pending: "pending", in_progress: "in_progress", blocked: "in_progress", completed: "completed", abandoned: "cancelled" };

export function listOf(plan: readonly PlanItem[]): ListView[] {
	return [...groupsOf(plan).values()].map(representative).map(t => t.status === "blocked" ? { content: t.content, status: "in_progress", blocker: t.blocker || "blocked" } : { content: t.content, status: LISTED[t.status] });
}
// `shape`: how a host spells an item of its own list, when its tool takes fewer fields or statuses than the shared list.
export const planTail = (plan: readonly PlanItem[], shape: (item: ListView) => unknown = item => item) => listPlanTail(JSON.stringify({ todos: listOf(plan).map(shape) }));

// `cited`: the `Kata:` line naming what the shell ran that the item could cite; it goes under a refusal for missing evidence, never for a message alone.
const proofMissing = (item: ListItem, cited?: (item: ListItem) => string | undefined): string | undefined => {
	const problem = proofProblem(item);
	if (!problem) return;
	return listCompleteNeedsProof(item.content, problem, item.evidence?.some(e => e.trim()) ? undefined : cited?.(item));
};

export function diffTodoList(plan: readonly PlanItem[], accepted: ReadonlySet<string>, incoming: readonly ListItem[], wording: Pick<ToolWording, "tool">, cited?: (item: ListItem) => string | undefined, past: ReadonlyMap<string, boolean> = new Map()): { ops: ListOp[] } | { refusal: string; problems: string[] } {
	const problems: string[] = [];
	const known = groupsOf(plan);
	const seen = new Set<string>();
	const appended: string[] = [], closes: ListOp[] = [], unblocks: ListOp[] = [], blocks: ListOp[] = [], starts: ListOp[] = [];

	// Names the ops for these copies. Core cannot resolve a shared content, so each copy is named by its ref; copies sharing one ref
	// (ticket items expose the ticket's) cannot be told apart, so a list that needs an op for them is refused.
	const names = (item: ListItem, copies: readonly PlanItem[], all: readonly PlanItem[]): string[] => {
		if (all.length > 1 && copies.some(c => c.ref && all.filter(t => t.ref === c.ref).length > 1)) {
			const problem = listSharedTicketItem(item.content, wording.tool);
			if (!problems.includes(problem)) problems.push(problem);
			return [];
		}
		return [...new Set(copies.map(c => all.length > 1 && c.ref ? c.ref : c.content))];
	};
	const finish = (item: ListItem, copies: readonly PlanItem[], all: readonly PlanItem[]) => {
		const missing = proofMissing(item, cited);
		if (missing) problems.push(missing);
		else for (const task of names(item, copies, all)) closes.push({ op: "done", task, message: item.message!, evidence: item.evidence!.filter(e => e.trim()) });
	};
	const cancel = (item: ListItem, copies: readonly PlanItem[], all: readonly PlanItem[]) => {
		if (!item.reason?.trim()) problems.push(listCancelNeedsReason(item.content));
		else for (const task of names(item, copies, all)) closes.push({ op: "drop", task, message: item.reason, ...(item.evidence?.length ? { evidence: item.evidence } : {}) });
	};

	for (const item of incoming) {
		if (!item.content.trim()) { problems.push(LIST_BLANK_ITEM); continue; }
		if (seen.has(item.content)) { problems.push(listRepeatedItem(item.content)); continue; }
		seen.add(item.content);
		const blocker = item.blocker?.trim() ? item.blocker : undefined;
		// The evidence a blocked item carries (a `pr:<url>` parks it on that PR); the core reads only that kind of it.
		const cited = item.evidence?.filter(e => e.trim());
		const parked = cited?.length ? { evidence: cited } : {};
		const all = known.get(item.content);

		if (!all) {
			// Items of the parent the plan moved from; `true`: left open there, somebody else's. Repeated as pending it stays theirs; started, it is this session's own step.
			const left = past.get(item.content);
			if (left === undefined ? false : item.status === "cancelled" || item.status === (left ? "pending" : "completed")) continue;
			if (left && item.status === "completed") { problems.push(listItemUnissued(item.content)); continue; }
			if (item.status === "cancelled") { problems.push(listNewItemCancelled(item.content)); continue; }
			appended.push(item.content);
			const fresh = [{ content: item.content, status: "pending" as Status }];
			if (item.status === "completed") finish(item, fresh, fresh);
			else if (blocker) blocks.push({ op: "block", task: item.content, reason: blocker, ...parked });
			else if (item.status === "in_progress") starts.push({ op: "start", task: item.content });
			continue;
		}

		// The item is compared with the copy that stands for it (see representative); its ops reach every open copy, except
		// copies that share a ref, which todowrite cannot name (see names).
		const current = representative(all);
		// An item somebody else holds is theirs: closing, dropping or blocking it is refused, a new start gets the ownership check's refusal, and anything else leaves it as it is.
		if (OPEN.has(current.status) && current.owner) {
			if (item.status === "completed" || item.status === "cancelled" || (blocker && current.status !== "blocked")) problems.push(somebodyElseLine(item.content, current.ref, current.owner));
			else if (item.status === "in_progress" && current.status === "pending") starts.push({ op: "start", task: item.content });
			continue;
		}
		if (!OPEN.has(current.status)) {
			// Copies closed both ways read back as completed, but dropping an item with a completed copy leaves exactly that mix,
			// so either closed status is the same item.
			const mixed = all.some(t => t.status === "completed") && all.some(t => t.status === "abandoned");
			if (mixed && (item.status === "completed" || item.status === "cancelled")) continue;
			if (item.status !== LISTED[current.status]) {
				// A ticket item's ticket is never reopened from here, and a local plan's task has no issue to reopen.
				const ref = !itemTicket(item.content) && current.ref && QUALIFIED_REF_ONLY.test(current.ref) ? current.ref : undefined;
				problems.push(listItemAlreadyClosed(item.content, LISTED[current.status], item.status, ref));
			}
			continue;
		}
		const copies = all.filter(t => OPEN.has(t.status) && !t.owner);
		if (item.status === "completed") {
			// The proof resent with a reopened task is the one its earlier close already took.
			if (copies.some(t => t.reopened)) problems.push(listItemReopened(item.content));
			else finish(item, copies, all);
			continue;
		}
		if (item.status === "cancelled") { cancel(item, copies, all); continue; }

		const ofStatus = (...statuses: Status[]) => copies.filter(t => statuses.includes(t.status));
		if (current.status === "blocked") {
			if (item.status === "in_progress") {
				if (!blocker) {
					for (const task of names(item, ofStatus("blocked"), all)) unblocks.push({ op: "unblock", task });
					for (const task of names(item, ofStatus("blocked", "pending"), all)) starts.push({ op: "start", task });
				// A blocked item sent with a PR it is not parked on yet is parked on it now; the same blocker alone changes nothing.
				} else if (cited?.some(e => e.trim().startsWith("pr:")) && !cited.some(e => e.trim().startsWith("pr:") && e.trim().slice("pr:".length).trim() === current.pr)) {
					for (const task of names(item, ofStatus("blocked"), all)) blocks.push({ op: "block", task, reason: blocker, ...parked });
				}
			} else if (!blocker) for (const task of names(item, ofStatus("blocked"), all)) unblocks.push({ op: "unblock", task });
		} else if (blocker) {
			for (const task of names(item, ofStatus("pending", "in_progress"), all)) blocks.push({ op: "block", task, reason: blocker, ...parked });
		} else if (current.status === "pending") {
			if (item.status === "in_progress") for (const task of names(item, copies, all)) starts.push({ op: "start", task });
		} else if (item.status === "pending") {
			problems.push(listBackToPending(item.content));
		}
	}

	const reported = new Set<string>();
	for (const t of plan) {
		// One waiting on a PR may be left out: it stays open, and the result names it (see `applyList`).
		if (seen.has(t.content) || reported.has(t.content) || !OPEN.has(t.status) || t.owner || t.waits) continue;
		reported.add(t.content);
		problems.push(listItemMissing(t.content, accepted.has(t.content)));
	}

	if (problems.length) {
		return { refusal: listRefusal(problems, planTail(plan)), problems };
	}
	return { ops: [...(appended.length ? [{ op: "append", items: appended } as ListOp] : []), ...closes, ...unblocks, ...blocks, ...starts] };
}
