import { diffTodoList, planTail as planTailOf, type ListItem, type ListOp } from "../core/list-diff";
import { applyList, planOf } from "../core/list-apply";
import { representative, groupsOf, type PlanItem } from "../core/plan-copies";
import { closeCommand, listItemMissing, listItemReopenedClose, listRefusal, listStays, wontfixCommand } from "../core/wording";
import { shellRef } from "../core/refs";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { OPEN } from "../core/status";
import type { TodoResult } from "../core/core-api";
import type { Planner } from "./lead";
import { WORDING } from "./host-wording";

// dsh's `todo_write` is checked against the Kata plan before the native tool runs (`tools/pre-execute`, changing nothing); its
// changes are made in Kata once the tool has stored the list (`tools/post-execute`).
// dsh items carry no evidence, so an item is completed in Kata first (`kata close` in the shell, with its evidence) and only then sent completed.
// One whose PR is not merged yet (`work.pr_url`) is sent completed as it is, and waits on the merge.

const STATUSES = new Set(["pending", "in_progress", "completed"]);
type Item = { content: string; status: "pending" | "in_progress" | "completed" };

// The list as dsh's tool will store it (content trimmed), or undefined when the tool will reject the call itself: nothing is
// written to Kata for a list dsh refuses (a malformed item, blank or repeated content).
export function listOfCall(args: unknown): Item[] | undefined {
	const todos = (args as { todos?: unknown } | null)?.todos;
	if (!Array.isArray(todos)) return undefined;
	const items: Item[] = [], seen = new Set<string>();
	for (const raw of todos) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => key !== "content" && key !== "status")) return undefined;
		const { content, status } = (raw ?? {}) as { content?: unknown; status?: unknown };
		if (typeof content !== "string" || typeof status !== "string" || !STATUSES.has(status)) return undefined;
		const trimmed = content.trim();
		if (!trimmed || seen.has(trimmed)) return undefined;
		seen.add(trimmed);
		items.push({ content: trimmed, status: status as Item["status"] });
	}
	return items;
}

// Parked on its PR's merge: done here, so dsh lists it as completed.
const parked = (task: PlanItem) => !!task.waits && task.status !== "blocked";

// dsh has no cancelled status and no blocker: a dropped task reads as completed.
const planTail = (plan: readonly PlanItem[]) => {
	const done = new Set([...groupsOf(plan).values()].map(representative).filter(parked).map(t => t.content));
	return planTailOf(plan, ({ content, status }) => ({ content, status: status === "cancelled" || done.has(content) ? "completed" : status }));
};

function coreOp(op: ListOp, init: boolean): [string, Record<string, unknown>] {
	switch (op.op) {
		case "append": return [init ? "init" : "append", { items: op.items }];
		case "start": return ["start", { task: op.task }];
		case "unblock": return ["unblock", { task: op.task }];
		case "park": return ["park", { task: op.task }];
		// dsh's list carries no evidence, reason or blocker: the diff below never asks for a close, drop or block.
		default: throw new Error(`todo_write cannot ${op.op} "${op.task}"`);
	}
}

// The plan and the list as the core's list refusal reads them: one phase each.
const NATIVE: Record<PlanItem["status"], NativeStatus> = { pending: "pending", in_progress: "in_progress", blocked: "in_progress", completed: "completed", abandoned: "abandoned" };
function phasesOf(plan: readonly PlanItem[], items: readonly Item[]): { previous: NativePhase[]; next: NativePhase[] } {
	const held = [...groupsOf(plan).values()].map(representative);
	return {
		previous: [{ name: "Plan", tasks: held.map(task => ({ content: task.content, status: NATIVE[task.status] })) }],
		next: [{ name: "Plan", tasks: items.map(item => ({ content: item.content, status: item.status })) }],
	};
}

// What a dsh list asks of the plan that neither the core's refusal nor the shared diff reads: a ticket item completed while its ticket is open, an item sent back to pending once started in Kata,
// what a plan only this session has (Kata is unreachable) cannot take, and an open task left out that the core lets a list leave out. Each is a refusal line naming the Kata command that does it instead.
function dshProblems(plan: readonly PlanItem[], accepted: ReadonlySet<string>, items: readonly Item[], local: boolean, refusedByCore: boolean): string[] {
	const problems: string[] = [];
	const groups = groupsOf(plan), listed = new Set(items.map(item => item.content));
	for (const item of items) {
		const group = groups.get(item.content);
		if (!group) {
			if (item.status === "completed" && local) problems.push(`"${item.content}" cannot be sent completed while Kata is unreachable: send it pending or in_progress`);
			continue;
		}
		const task = representative(group);
		// Somebody else's item: the shared refusal and diff say what may be done with it.
		if (task.owner) continue;
		if (item.status === "pending" && (task.status === "in_progress" || task.status === "blocked")) problems.push(`"${item.content}" is already started in Kata: keep it in_progress and record the wait with kata comment ${shellRef(task.ref ?? "<ref>")}`);
		else if (item.status === "completed" && OPEN.has(task.status) && local) problems.push(`"${item.content}" cannot be completed while Kata is unreachable: keep it in_progress, and once Kata is back close its issue and send it completed`);
		else if (item.status === "completed" && OPEN.has(task.status) && task.ticket) problems.push(`"${item.content}" is open in Kata${task.ref ? ` as ${task.ref}` : ""}. Close it first, in your shell: ${closeCommand(task.ref ?? "<ref>")}`);
	}
	const told = new Set<string>();
	if (!refusedByCore) for (const task of plan) {
		if (listed.has(task.content) || told.has(task.content) || !OPEN.has(task.status) || task.owner || task.waits) continue;
		told.add(task.content);
		problems.push(accepted.has(task.content)
			? `"${task.content}" is missing from the list: keep it, or drop it in your shell first: ${wontfixCommand(task.ref ?? "<ref>")}`
			: listItemMissing(task.content, false));
	}
	return problems;
}

// The list of a subagent whose lead closes the tickets: an open ticket's item it sends completed, or leaves out, stands as Kata has it, so it closes and asks nothing.
function leftToLead(plan: readonly PlanItem[], items: readonly Item[]): Item[] {
	const left = new Map([...groupsOf(plan).values()].map(representative).filter(task => OPEN.has(task.status) && task.ticket && !task.owner)
		.map(({ content, status }): [string, Item] => [content, { content, status: status === "pending" ? "pending" : "in_progress" }]));
	const sent = new Set(items.map(item => item.content));
	return [...items.map(item => (item.status === "completed" && left.get(item.content)) || item), ...[...left.values()].filter(item => !sent.has(item.content))];
}

// The shared diff's items: dsh's completed item is cancelled when Kata dropped its task (dsh has no cancelled status), so it changes nothing.
function asListItems(plan: readonly PlanItem[], items: readonly Item[]): ListItem[] {
	const groups = groupsOf(plan);
	return items.map(item => {
		const group = groups.get(item.content), task = group && representative(group);
		if (item.status === "completed" && task && OPEN.has(task.status) && !task.ticket) {
			if (parked(task)) return { content: item.content, status: "pending" };
			if (task.prUrl) return { content: item.content, status: "completed", onPr: true };
		}
		return item.status === "completed" && task?.status === "abandoned" ? { content: item.content, status: "cancelled" } : item.status === "in_progress" && task?.status === "blocked" ? { ...item, blocker: task.blocker || "blocked" } : item;
	});
}

// `stage`: where Kata stopped it. `read`: the plan could not be read (`cause`, and `outage` when Kata was out of reach); `check`: the list
// disagrees with the plan; `write`: Kata refused a change after earlier ones may have landed.
export type Refusal = { refusal: string; stage: "read" | "check" | "write"; cause?: string; outage?: true; unchanged?: true };
export const firstLine = (text: string) => text.split("\n", 1)[0]!.trim();

// What the result says when Kata stopped a list dsh already stored: what Kata did, why, and that the next call reconciles it.
export const storedButNotApplied = (stopped: Refusal): string => stopped.stage === "read"
	? `dsh stored this list, but ${stopped.outage ? "Kata could not be reached" : "Kata could not read its plan"}, so nothing was written to Kata (${firstLine(stopped.cause ?? "")}). The next todo_write reconciles it.`
	: stopped.stage === "check"
		? `dsh stored this list, but Kata took none of it: the plan no longer agrees with it. The next todo_write reconciles it.\n${stopped.refusal.split("\n").slice(1).join("\n")}`
		: stopped.unchanged ? `dsh stored this list, but Kata took none of it. The next todo_write reconciles it. ${stopped.refusal}`
		: `dsh stored this list, but Kata may have applied only part of it. The next todo_write reconciles it. ${stopped.refusal}`;

type GateResult = Refusal | { text: string };

type Checked = Refusal | { result: TodoResult; accepted: Set<string>; hasPlan: boolean; ops: ListOp[]; gone?: string[] };

async function check(planner: Planner, job: Parameters<Parameters<Planner["batch"]>[0]>[0], sent: Item[]): Promise<Checked> {
	const result = await planner.todo("view", {}, job, true);
	if (result.failed) return { refusal: `Kata could not read the plan, so todo_write changed nothing. ${result.text}`, stage: "read", cause: result.notice || result.text, ...(result.outage ? { outage: true as const } : {}) };
	const plan = planOf(result), items = planner.leaves() ? leftToLead(plan, sent) : sent;
	const hasPlan = !!result.view?.parent || plan.length > 0;
	const accepted = new Set(planner.accepted());
	// A task somebody reopened and the list still sends completed (its spelling of a dropped one too): said first, and left out of the checks that would tell the agent to close it.
	const groups = groupsOf(plan);
	const reopened = new Map(items.flatMap(item => {
		const task = item.status === "completed" ? groups.get(item.content)?.find(t => OPEN.has(t.status) && t.reopened && !t.owner) : undefined;
		return task ? [[item.content, listItemReopenedClose(item.content, task.ref ?? "<ref>", task.reopened!)] as const] : [];
	}));
	const tracked = !!result.view?.parent && !result.view.local;
	// An item whose issue left the plan is no new item to the checks: the diff writes nothing for it.
	const gone = (content: string) => tracked && accepted.has(content) && !groups.has(content) && !planner.past().has(content);
	const checked = items.map(item => reopened.has(item.content) ? { ...item, status: "pending" as const } : item);
	const held = checked.filter(item => !gone(item.content));
	const { previous, next } = phasesOf(plan, held);
	const refused = await planner.refusal(previous, next, job);
	const problems = [...reopened.values(), ...dshProblems(plan, accepted, held, !!result.view?.local, !!refused), ...refused ? [refused] : []];
	if (problems.length) return { refusal: listRefusal(problems, planTail(plan)), stage: "check" };
	const diff = diffTodoList(plan, accepted, asListItems(plan, items), WORDING, undefined, planner.past(), tracked);
	if ("refusal" in diff) return { refusal: listRefusal(diff.problems, planTail(plan)), stage: "check" };
	return { result, accepted, hasPlan, ops: diff.ops, gone: diff.gone };
}

export function checkList(planner: Planner, items: Item[]): Promise<Refusal | undefined> {
	return planner.batch(async job => {
		const checked = await check(planner, job, items);
		return "refusal" in checked ? checked : undefined;
	});
}

// Makes the list's changes in Kata (`tools/post-execute`, once dsh stored the list). A refusal changed nothing, or says what it did change before Kata refused.
export function gate(planner: Planner, items: Item[]): Promise<GateResult> {
	return planner.batch(async job => {
		const checked = await check(planner, job, items);
		if ("refusal" in checked) return checked;
		const written = await applyList({
			planner, job, items, result: checked.result, ops: checked.ops, gone: checked.gone, accepted: checked.accepted, init: checked.hasPlan ? undefined : true as const,
			coreOp: (op, init) => coreOp(op, !!init),
			stay: listStays("subagent"),
			tail: planTail,
			accept: contents => planner.accept(contents),
		});
		return written.ok ? { text: written.text } : { refusal: written.message, stage: "write" as const, ...(written.unchanged ? { unchanged: true as const } : {}) };
	});
}
