import { diffTodoList, planTail as planTailOf, type ListItem, type ListOp } from "../core/list-diff";
import { representative, groupsOf, type PlanItem } from "../core/plan-copies";
import { closeCommand, wontfixCommand } from "../core/wording";
import { itemTicket } from "../core/model";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { OPEN } from "../core/status";
import type { TodoResult } from "../core/core-api";
import type { Planner } from "./lead";
import { WORDING } from "./host-wording";

// dsh's `todo_write` is checked against the Kata plan before the native tool runs (`tools/pre-execute`, changing nothing); its
// changes are made in Kata once the tool has stored the list (`tools/post-execute`).
// dsh items carry no evidence, so an item is completed in Kata first (`kata close` in the shell, with its evidence) and only then sent completed.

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

const planOf = (result: TodoResult): PlanItem[] => (result.view?.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref, pr }) => ({ content, status, blocker, ref, pr })));
const heldOf = (result: TodoResult): Map<string, { ref: string; delegate: string }> => new Map((result.view?.phases ?? []).flatMap(phase => phase.tasks.filter(t => t.held).map(t => [t.content, { ref: t.ref, delegate: t.held! }] as const)));
// dsh has no cancelled status and no blocker: a dropped task reads as completed.
const planTail = (plan: readonly PlanItem[]) => planTailOf(plan, ({ content, status }) => ({ content, status: status === "cancelled" ? "completed" : status }));

function coreOp(op: ListOp, init: boolean): [string, Record<string, unknown>] {
	switch (op.op) {
		case "append": return [init ? "init" : "append", { items: op.items }];
		case "start": return ["start", { task: op.task }];
		case "unblock": return ["unblock", { task: op.task }];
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

// What a dsh list asks of the plan that the core's refusal and the shared diff do not read: a ticket item completed while its ticket is open
// (the list carries no evidence to close it with), an item sent back to pending once it was started in Kata, what a plan only this session has
// (Kata is unreachable) cannot take, and, once the core refused nothing, an open task left out that the core lets a list leave out (one a subagent
// holds, a ticket item). Each is a refusal line naming the Kata command that does it instead.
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
		if (item.status === "pending" && (task.status === "in_progress" || task.status === "blocked")) problems.push(`"${item.content}" is already started in Kata: keep it in_progress and record the wait with kata comment ${task.ref ?? "<ref>"}`);
		else if (item.status === "completed" && OPEN.has(task.status) && local) problems.push(`"${item.content}" cannot be completed while Kata is unreachable: keep it in_progress, and once Kata is back close its issue and send it completed`);
		else if (item.status === "completed" && OPEN.has(task.status) && itemTicket(item.content)) problems.push(`"${item.content}" is open in Kata${task.ref ? ` as ${task.ref}` : ""}. Close it first, in your shell: ${closeCommand(task.ref ?? "<ref>")}`);
	}
	const told = new Set<string>();
	if (!refusedByCore) for (const task of plan) {
		if (listed.has(task.content) || told.has(task.content) || !OPEN.has(task.status)) continue;
		told.add(task.content);
		problems.push(accepted.has(task.content)
			? `"${task.content}" is missing from the list: keep it, or drop it in your shell first: ${wontfixCommand(task.ref ?? "<ref>")}`
			: `"${task.content}" was added to the Kata plan outside this session and is requested work: send it back unchanged`);
	}
	return problems;
}

// The shared diff's items: dsh's completed item is cancelled when Kata dropped its task (dsh has no cancelled status), so it changes nothing.
function asListItems(plan: readonly PlanItem[], items: readonly Item[]): ListItem[] {
	const groups = groupsOf(plan);
	return items.map(item => {
		const group = groups.get(item.content), task = group && representative(group);
		return item.status === "completed" && task?.status === "abandoned" ? { content: item.content, status: "cancelled" } : item.status === "in_progress" && task?.status === "blocked" ? { ...item, blocker: task.blocker || "blocked" } : item;
	});
}

// `stage`: where Kata stopped it. `read`: the plan could not be read (`cause`, and `outage` when Kata was out of reach); `check`: the list
// disagrees with the plan; `write`: Kata refused a change after earlier ones may have landed.
export type Refusal = { refusal: string; stage: "read" | "check" | "write"; cause?: string; outage?: true };
export const firstLine = (text: string) => text.split("\n", 1)[0]!.trim();

// What the result says when Kata stopped a list dsh already stored: what Kata did, why, and that the next call reconciles it.
export const storedButNotApplied = (stopped: Refusal): string => stopped.stage === "read"
	? `dsh stored this list, but ${stopped.outage ? "Kata could not be reached" : "Kata could not read its plan"}, so nothing was written to Kata (${firstLine(stopped.cause ?? "")}). The next todo_write reconciles it.`
	: stopped.stage === "check"
		? `dsh stored this list, but Kata took none of it: the plan no longer agrees with it. The next todo_write reconciles it.\n${stopped.refusal.split("\n").slice(1).join("\n")}`
		: `dsh stored this list, but Kata may have applied only part of it. The next todo_write reconciles it. ${stopped.refusal}`;

export type GateResult = Refusal | { text: string };

type Checked = Refusal | { result: TodoResult; accepted: Set<string>; hasPlan: boolean; ops: ListOp[] };

// Reads the Kata plan and decides what the list asks of it, changing nothing.
async function check(planner: Planner, job: Parameters<Parameters<Planner["batch"]>[0]>[0], items: Item[]): Promise<Checked> {
	const result = await planner.todo("view", {}, job, true);
	if (result.failed) return { refusal: `Kata could not read the plan, so todo_write changed nothing. ${result.text}`, stage: "read", cause: result.notice || result.text, ...(result.outage ? { outage: true as const } : {}) };
	const plan = planOf(result);
	const hasPlan = !!result.view?.parent || plan.length > 0;
	const accepted = new Set(planner.accepted());
	const { previous, next } = phasesOf(plan, items);
	const refused = await planner.refusal(previous, next, job);
	const problems = [...dshProblems(plan, accepted, items, !!result.view?.local, !!refused), ...refused ? [refused] : []];
	if (problems.length) return { refusal: ["Refused: this list disagrees with the Kata plan. Nothing was changed.", ...problems.map(p => `- ${p}`), planTail(plan)].join("\n"), stage: "check" };
	const diff = diffTodoList(plan, accepted, asListItems(plan, items), WORDING);
	if ("refusal" in diff) return { refusal: ["Refused: this list disagrees with the Kata plan. Nothing was changed.", ...diff.problems.map(p => `- ${p}`), planTail(plan)].join("\n"), stage: "check" };
	return { result, accepted, hasPlan, ops: diff.ops };
}

// Checks one `todo_write` list against the Kata plan without changing anything (`tools/pre-execute`).
export function checkList(planner: Planner, items: Item[]): Promise<Refusal | undefined> {
	return planner.batch(async job => {
		const checked = await check(planner, job, items);
		return "refusal" in checked ? checked : undefined;
	});
}

// Checks one `todo_write` list and makes its changes in Kata (`tools/post-execute`, once dsh stored the list). A refusal changed nothing, or says what it did change before Kata refused.
export function gate(planner: Planner, items: Item[]): Promise<GateResult> {
	return planner.batch(async job => {
		const checked = await check(planner, job, items);
		if ("refusal" in checked) return checked;
		let { result, accepted, hasPlan } = checked;
		let init = !hasPlan, ran = false;
		const stayed: string[] = [];
		for (const op of checked.ops) {
			const held = op.op === "start" ? heldOf(result).get(op.task) : undefined;
			if (op.op === "start" && held) { stayed.push(`"${op.task}" stays pending in Kata: its ticket ${held.ref} is held by your subagent ${held.delegate}. Send it pending until the subagent lets go.`); continue; }
			const [name, params] = coreOp(op, init);
			init = false;
			if (op.op === "append") for (const item of op.items) accepted.add(item);
			result = await planner.todo(name, params, job);
			ran = true;
			if (result.failed) {
				await planner.accept([...accepted]);
				return { refusal: [result.notice || result.text, ...stayed, `Earlier changes of this call may have been applied. ${planTail(planOf(result))}`].join("\n"), stage: "write" };
			}
		}
		await planner.accept(items.map(item => item.content));
		if (!ran) result = await planner.todo("view", {}, job);
		return { text: [result.text, ...stayed].filter(Boolean).join("\n") };
	});
}
