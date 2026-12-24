// Generated from core/list-apply.ts; edit there.
// The write half of a whole-list todo tool (OpenCode's `todowrite`, dsh's `todo_write`): the ops of an accepted diff run against the core one by one.
// What a host decides is the core op each list op becomes and its wording; the order, the held-start rule and what is returned are here.
import type { Job } from "./kata-cli";
import type { TodoResult } from "./core-api";
import type { ListOp } from "./list-diff";
import type { PlanItem } from "./plan-copies";
import type { Planner } from "./plan-lead";
import { earlierChangesLine, stayedOpenLine } from "./wording";

export const planOf = (result: TodoResult): PlanItem[] => (result.view?.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref, pr, reopened, owner, waits, ticket }) => ({ content, status, blocker, ref, pr, reopened, owner, waits, ticket })));
// The items whose ticket one of this session's delegates holds, by content and by ref, with the ticket and the delegate: no start while it does, it starts once the delegate lets go.
const heldOf = (result: TodoResult): Map<string, { ref: string; delegate: string }> => new Map((result.view?.phases ?? []).flatMap(phase => phase.tasks.filter(t => t.held).flatMap(t => [[t.content, { ref: t.ref, delegate: t.held! }], [t.ref, { ref: t.ref, delegate: t.held! }]] as const)));

export interface ListWrite<I> {
	planner: Planner;
	job: Job;
	// The list as sent, the plan it was read against and the diff's ops.
	items: readonly { content: string; status: string }[];
	result: TodoResult;
	ops: readonly ListOp[];
	// The contents Kata took from this session's last list, plus any this call appends; stored on a failure and at the end.
	accepted: Set<string>;
	// What the first op, when the plan has none yet, starts it with (a host's own value: `coreOp` reads it); undefined: the plan exists.
	init: I | undefined;
	coreOp(op: ListOp, init: I | undefined): [string, Record<string, unknown>];
	// What the result says of a start that did not run: a delegate holds the item's ticket, or held it and its hand-back is for the lead to review.
	stay: { held(task: string, held: { ref: string; delegate: string }): string; unstarted(task: string): string };
	// The current plan in the host's list shape, appended to a failure.
	tail(plan: readonly PlanItem[]): string;
	accept(contents: string[]): Promise<void>;
}

export type ListWritten = { ok: true; result: TodoResult; text: string } | { ok: false; message: string };

// A start held back for a delegate's ticket is remembered in `planner.unstarted`: a resent in_progress does not start the item (and clear the hand-back's flag) until a list sends it pending.
export async function applyList<I>(write: ListWrite<I>): Promise<ListWritten> {
	const { planner, job, accepted, items } = write;
	let { result, init } = write;
	const stayed: string[] = [], told: string[] = [], seen = new Set<string>();
	let ran = false;
	for (const item of items) if (item.status !== "in_progress") planner.unstarted.delete(item.content);
	for (const op of write.ops) {
		const held = op.op === "start" ? heldOf(result).get(op.task) : undefined;
		if (op.op === "start" && held) { planner.unstarted.add(op.task); stayed.push(write.stay.held(op.task, held)); continue; }
		if (op.op === "start" && planner.unstarted.has(op.task)) { stayed.push(write.stay.unstarted(op.task)); continue; }
		const [name, params] = write.coreOp(op, init);
		init = undefined;
		// A call of several core ops shows only the last result, so the told lines of the earlier ones are carried along.
		told.push(...result.told.filter(line => !seen.has(line)));
		for (const line of told) seen.add(line);
		result = await planner.todo(name, params, job);
		ran = true;
		if (op.op === "append" && !result.failed) for (const item of op.items) accepted.add(item);
		if (result.failed) {
			await write.accept([...accepted]);
			const first = result.notice || result.text;
			return { ok: false, message: [first, ...[...told, ...stayed].filter(line => !first.includes(line)), `${earlierChangesLine} ${write.tail(planOf(result))}`].join("\n") };
		}
	}
	await write.accept(items.map(item => item.content));
	const listed = new Set(items.map(item => item.content));
	// Each waiting task is told once, whether or not an earlier list held it.
	const waiting = planOf(write.result).filter(t => t.waits && !t.owner && !listed.has(t.content) && planner.once(`left-waiting:${t.ref}`));
	if (waiting.length) stayed.push(stayedOpenLine(waiting.map(t => `${t.ref} ("${t.content}")`)));
	// A list that ran no core op (it changes nothing, or its only ops were starts held back) returns a view, which carries the owed lines.
	if (!ran) result = await planner.todo("view", {}, job);
	// The earlier results' lines go before the last result's own, as the core orders them within one result.
	const earlier = told.filter(line => !result.told.includes(line));
	return { ok: true, result, text: [result.body, ...earlier, ...result.told, ...stayed].filter(Boolean).join("\n") };
}
