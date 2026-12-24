// The write half of a whole-list todo tool (OpenCode's `todowrite`, dsh's `todo_write`): the ops of an accepted diff run against the core one by one.
// What a host decides is the core op each list op becomes and its wording; the order, the held-start rule and what is returned are here.
import type { Job } from "./kata-cli";
import type { TodoResult } from "./core-api";
import type { ListOp } from "./list-diff";
import type { PlanItem } from "./plan-copies";
import type { Planner } from "./plan-lead";
import { earlierChangesLine, nothingChangedLine, stayedOpenLine } from "./wording";

export const planOf = (result: TodoResult): PlanItem[] => (result.view?.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref, pr, reopened, owner, waits, ticket, handedBack, prUrl }) => ({ content, status, blocker, ref, pr, reopened, owner, waits, ticket, handedBack, prUrl })));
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
	// What the result says of a start that did not run (a delegate holds the item's ticket, or handed the item back for the lead to review),
	// and of items left out because their ticket cannot be worked.
	stay: { held(task: string, held: { ref: string; delegate: string }): string; unstarted(task: string): string; skipped: string };
	// The current plan in the host's list shape, appended to a failure.
	tail(plan: readonly PlanItem[]): string;
	accept(contents: string[]): Promise<void>;
}

// `unchanged`: the list failed before anything was written to Kata.
export type ListWritten = { ok: true; result: TodoResult; text: string } | { ok: false; message: string; unchanged?: true };

// A held item starts again only once a list sends it anything but in_progress (see `Planner.holds`): a resent in_progress would start work
// nobody reviewed and clear the hand-back's flag.
export async function applyList<I>(write: ListWrite<I>): Promise<ListWritten> {
	const { planner, job, accepted, items } = write;
	let { result, init } = write;
	const stayed: string[] = [], told: string[] = [], seen = new Set<string>(), skipped = new Set<string>();
	let ran = false;
	const before = planOf(result);
	const contents = new Map(before.map(t => [t.ref, t.content]));
	const contentOf = (task: string) => contents.get(task) ?? task;
	const handedBack = new Set(before.filter(t => t.handedBack).map(t => t.content));
	// What releasing each held item waits for: the writes its own ops make.
	const releasing = new Map<string, number>();
	const release = (content: string) => planner.hold(content, handedBack.has(content) && items.some(i => i.content === content && i.status === "pending") ? "released" : undefined);
	for (const item of items) {
		if (item.status === "in_progress") continue;
		const writes = write.ops.filter(op => op.op !== "append" && contentOf(op.task) === item.content).length;
		if (writes) releasing.set(item.content, writes);
		else release(item.content);
	}
	const queue = [...write.ops];
	for (let op = queue.shift(); op; op = queue.shift()) {
		if (op.op !== "append" && skipped.has(contentOf(op.task))) continue;
		if (op.op === "start") {
			const content = contentOf(op.task), held = heldOf(result).get(op.task), hold = planner.holds.get(content);
			if (held || hold === "held" || (handedBack.has(content) && hold !== "released")) {
				planner.hold(content, "held");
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
		result = await planner.todo(name, params, job);
		// An item whose ticket cannot be worked is left out and named; the rest of the append runs again.
		if (op.op === "append" && result.failed && result.unresolved) {
			const unusable = new Set(result.unresolved.map(u => u.content));
			const left = op.items.filter(item => !unusable.has(item));
			if (left.length < op.items.length) {
				for (const content of unusable) skipped.add(content);
				stayed.push(result.notice, write.stay.skipped);
				init = first;
				if (left.length) queue.unshift({ op: "append", items: left });
				continue;
			}
		}
		if (result.failed) {
			await write.accept([...accepted]);
			const why = result.notice || result.text;
			const unchanged = !ran && result.unchanged;
			return { ok: false, message: [why, ...[...told, ...stayed].filter(line => !why.includes(line)), `${unchanged ? nothingChangedLine : earlierChangesLine} ${write.tail(planOf(result))}`].join("\n"), ...(unchanged ? { unchanged: true as const } : {}) };
		}
		ran = true;
		if (op.op === "append") for (const item of op.items) accepted.add(item);
		else {
			const content = contentOf(op.task);
			if (op.op === "start") planner.hold(content, undefined);
			const left = releasing.get(content);
			if (left === 1) release(content);
			if (left) releasing.set(content, left - 1);
		}
	}
	await write.accept(items.map(item => item.content));
	const listed = new Set(items.map(item => item.content));
	// Each waiting task is told once, whether or not an earlier list held it.
	const waiting = planOf(write.result).filter(t => t.waits && !t.owner && !listed.has(t.content) && planner.once(`left-waiting:${t.ref}`));
	if (waiting.length) stayed.push(stayedOpenLine(waiting.map(t => `${t.ref} ("${t.content}")`)));
	// A list that ran no core op (it changes nothing, or its ops were starts held back and items left out) returns a view, which carries the owed lines.
	if (!ran) result = await planner.todo("view", {}, job);
	// The earlier results' lines go before the last result's own, as the core orders them within one result.
	const earlier = told.filter(line => !result.told.includes(line));
	return { ok: true, result, text: [result.body, ...earlier, ...result.told, ...stayed].filter(Boolean).join("\n") };
}
