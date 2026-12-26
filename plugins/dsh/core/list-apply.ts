// Generated from core/list-apply.ts; edit there.
// The write half of a whole-list todo tool (OpenCode's `todowrite`, dsh's `todo_write`): the ops of an accepted diff run against the core one by one.
// What a host decides is the core op each list op becomes and its wording; the order, the held-start rule and what is returned are here.
import type { Job } from "./kata-cli";
import type { TodoResult } from "./core-api";
import type { ListOp } from "./list-diff";
import { groupsOf, representative, type PlanItem } from "./plan-copies";
import { OPEN } from "./status";
import type { Planner } from "./plan-lead";
import { earlierChangesLine, listItemGone, nothingChangedLine, stayedOpenLine } from "./wording";

export const planOf = (result: TodoResult): PlanItem[] => (result.view?.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref, pr, prs, reopened, owner, waits, ticket, handedBack, prUrl, delegated, reserved, delegate }) => ({ content, status, blocker, ref, pr, prs, reopened, owner, waits, ticket, handedBack, prUrl, delegated, reserved, delegate })));
// The items whose ticket one of this session's delegates holds, by content and by ref, with the ticket and the delegate: no start while it does, it starts once the delegate lets go.
const heldOf = (result: TodoResult): Map<string, { ref: string; delegate: string }> => new Map((result.view?.phases ?? []).flatMap(phase => phase.tasks.filter(t => t.held).flatMap(t => [[t.content, { ref: t.ref, delegate: t.held! }], [t.ref, { ref: t.ref, delegate: t.held! }]] as const)));

export interface ListWrite<I> {
	planner: Planner;
	job: Job;
	// The list as sent, the plan it was read against and the diff's ops.
	items: readonly { content: string; status: string }[];
	result: TodoResult;
	ops: readonly ListOp[];
	// The diff's items whose issue left the plan.
	gone?: readonly string[];
	// The contents Kata took from this session's last list, plus any this call appends; stored on a failure and at the end.
	accepted: Set<string>;
	// What the first op, when the plan has none yet, starts it with (a host's own value: `coreOp` reads it); undefined: the plan exists.
	init: I | undefined;
	coreOp(op: ListOp, init: I | undefined): [string, Record<string, unknown>];
	// What the result says of a start that did not run (a delegate holds the item's ticket, or handed the item back for the lead to review),
	// and of items left out because their ticket cannot be worked.
	stay: { held(task: string, held: { ref: string; delegate: string }): string; unstarted(task: string): string; skipped(wrote: boolean): string };
	// The current plan in the host's list shape, appended to a failure.
	tail(plan: readonly PlanItem[]): string;
	accept(contents: string[]): Promise<void>;
}

// `unchanged`: the list failed before anything was written to Kata.
export type ListWritten = { ok: true; result: TodoResult; text: string } | { ok: false; message: string; unchanged?: true };

// A held item starts again only once a list sends it anything but in_progress (see `Planner.holds`): a resent in_progress would start work
// nobody reviewed and clear the hand-back's flag. A hold is its issue's, and ends once that closes or leaves the plan.
export async function applyList<I>(write: ListWrite<I>): Promise<ListWritten> {
	const { planner, job, accepted, items } = write;
	let { result, init } = write;
	const stayed: string[] = [], told: string[] = [], seen = new Set<string>(), skipped = new Set<string>();
	let ran = false;
	const before = planOf(result);
	const contents = new Map(before.map(t => [t.ref!, t.content]));
	const contentOf = (task: string) => contents.get(task) ?? task;
	// An op names its task by ref where copies share the content, else by content (see `diffTodoList`).
	const groups = groupsOf(before);
	const refOf = (task: string) => contents.has(task) ? task : groups.has(task) ? representative(groups.get(task)!).ref! : task;
	const handedBack = new Set(before.filter(t => t.handedBack).map(t => t.ref!));
	const prune = (from: TodoResult) => {
		// A local plan's rows carry no issue refs, and a failed read says nothing of what is left.
		if (from.failed || from.view?.local) return;
		const open = new Set(planOf(from).filter(t => OPEN.has(t.status)).map(t => t.ref));
		for (const ref of [...planner.holds.keys()]) if (!open.has(ref)) planner.hold(ref, undefined);
	};
	prune(result);
	// What releasing each held item waits for: the writes its own ops make.
	const releasing = new Map<string, number>();
	const sentPending = new Set(items.filter(i => i.status === "pending").map(i => i.content));
	// Ticket items share their issue's ref: any of their titles sent pending releases it, and what another title says later does not take that back.
	const release = (ref: string) => {
		const released = planner.holds.get(ref) === "released" || before.some(t => t.ref === ref && sentPending.has(t.content));
		planner.hold(ref, handedBack.has(ref) && released ? "released" : undefined);
	};
	for (const item of items) {
		if (item.status === "in_progress") continue;
		for (const { ref } of groups.get(item.content) ?? []) {
			const writes = write.ops.filter(op => op.op !== "append" && refOf(op.task) === ref).length;
			if (writes) releasing.set(ref!, writes);
			else release(ref!);
		}
	}
	const queue = [...write.ops];
	for (let op = queue.shift(); op; op = queue.shift()) {
		if (op.op !== "append" && skipped.has(contentOf(op.task))) continue;
		if (op.op === "start") {
			const content = contentOf(op.task), ref = refOf(op.task), held = heldOf(result).get(op.task), hold = planner.holds.get(ref);
			if (held || hold === "held" || (handedBack.has(ref) && hold !== "released")) {
				planner.hold(ref, "held");
				stayed.push(held ? write.stay.held(content, held) : write.stay.unstarted(content));
				continue;
			}
		}
		const [name, params] = write.coreOp(op, init);
		const first = init;
		init = undefined;
		// A call of several core ops shows only the last result, so the told lines of the earlier ones are carried along.
		told.push(...result.told.filter(line => !seen.has(line)));
		for (const line of told) seen.add(line);
		// Not taken until the append succeeds: one that fails part way makes the rest again with the next list, instead of reading them as gone.
		if (op.op === "append") {
			let taken = false;
			for (const item of op.items) taken = accepted.delete(item) || taken;
			// Stored before the writes, for a process killed during them.
			if (taken) await write.accept([...accepted]);
		}
		result = await planner.todo(name, params, job);
		// An item whose ticket cannot be worked is left out and named; the rest of the append runs again.
		if (op.op === "append" && result.failed && result.unresolved) {
			const unusable = new Set(result.unresolved.map(u => u.content));
			const left = op.items.filter(item => !unusable.has(item));
			if (left.length < op.items.length) {
				for (const content of unusable) skipped.add(content);
				stayed.push(result.notice);
				init = first;
				if (left.length) queue.unshift({ op: "append", items: left });
				continue;
			}
		}
		if (result.failed) {
			await write.accept([...accepted]);
			if (skipped.size) stayed.push(write.stay.skipped(false));
			const why = result.notice || result.text;
			const unchanged = !ran && result.unchanged;
			return { ok: false, message: [why, ...[...told, ...stayed].filter(line => !why.includes(line)), `${unchanged ? nothingChangedLine : earlierChangesLine} ${write.tail(planOf(result))}`].join("\n"), ...(unchanged ? { unchanged: true as const } : {}) };
		}
		ran = true;
		if (op.op === "append") for (const item of op.items) accepted.add(item);
		else {
			const ref = refOf(op.task);
			if (op.op === "start") planner.hold(ref, undefined);
			const left = releasing.get(ref);
			if (left === 1) release(ref);
			if (left) releasing.set(ref, left - 1);
		}
	}
	if (skipped.size) stayed.push(write.stay.skipped(ran));
	// An item left out for its ticket was not taken: sent again, it is tried again.
	await write.accept(items.map(item => item.content).filter(content => !skipped.has(content)));
	const listed = new Set(items.map(item => item.content));
	for (const content of write.gone ?? []) if (planner.once(`gone:${content}`)) stayed.push(listItemGone(content));
	// Each waiting task is told once, whether or not an earlier list held it.
	const waiting = planOf(write.result).filter(t => t.waits && !t.owner && !listed.has(t.content) && planner.once(`left-waiting:${t.ref}`));
	if (waiting.length) stayed.push(stayedOpenLine(waiting.map(t => `${t.ref} ("${t.content}")`)));
	// A list that ran no core op (it changes nothing, or its ops were starts held back and items left out) returns a view, which carries the owed lines.
	if (!ran) result = await planner.todo("view", {}, job);
	prune(result);
	// The earlier results' lines go before the last result's own, as the core orders them within one result.
	const earlier = told.filter(line => !result.told.includes(line));
	return { ok: true, result, text: [result.body, ...earlier, ...result.told, ...stayed].filter(Boolean).join("\n") };
}
