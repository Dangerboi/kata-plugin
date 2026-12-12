import type { ToolEditor } from "./host-api";
import { diffTodoList, LIST_STATUSES, listOf, planTail, type ListItem, type ListOp } from "../core/list-diff";
import { RULES } from "../core/wording";
import { PROOF_MIN } from "../core/model";
import type { PlanItem } from "../core/plan-copies";
import type { TodoResult } from "../core/core-api";
import type { Planner } from "../core/plan-lead";
import type { Seam } from "./seam";
import { WORDING } from "./host-wording";

// What an item with an open PR does, in the words of the tool's description and of its `evidence` parameter.
const OPEN_PR_HOLD = RULES.openPrBlock("keep the item in_progress and set `blocker`");

type Schema = { type?: string; enum?: readonly string[]; properties?: Record<string, Schema>; required?: readonly string[]; items?: Schema; description?: string };

export const SCHEMA: Schema = {
	type: "object",
	properties: {
		todos: {
			type: "array",
			description: "The whole todo list.",
			items: {
				type: "object",
				properties: {
					content: { type: "string", description: "Exact task text; also the item's identity." },
					status: { type: "string", enum: LIST_STATUSES },
					message: { type: "string", description: `completed: what changed and how it was verified (${PROOF_MIN}+ characters).` },
					evidence: { type: "array", items: { type: "string" }, description: `completed: ${RULES.evidence}. ${OPEN_PR_HOLD}` },
					reason: { type: "string", description: "cancelled: why." },
					blocker: { type: "string", description: "in_progress: what the item is waiting on; with `evidence` [\"pr:<url>\"] it is the review of that PR." },
				},
				required: ["content", "status"],
			},
		},
		ref: { type: "string", description: "First call: the existing Kata issue this plan serves." },
		workspace: { type: "string", description: "First call: another repo's folder the work is in; the plan goes in its Kata project." },
		takeover: { type: "boolean", description: "Take over the items this call changes from a crashed or killed session." },
	},
	required: ["todos"],
};

export const DESCRIPTION = `${RULES.summary} Send the WHOLE list on every call: todos [{content, status}] (status: pending, in_progress, completed, cancelled). An item is identified by its exact content; send back items you did not write.
Create the list before work with 3+ steps or several requests, one item per request, and ${RULES.parent("on the first call pass `ref` for")} A call that disagrees with the Kata plan is refused and changes nothing.
- completed closes the item's issue. It needs \`evidence\` (an array: ${RULES.evidence}) and ${RULES.proof}. ${RULES.hold("keep the item in_progress and set `blocker` to the reason; remove it to resume")}
- cancelled closes the issue as wontfix (a ticket item: only a comment) and needs \`reason\`.
- ${RULES.contract("an item")}
- ${RULES.ticketItem("completed")}
- ${RULES.delegate({ list: "list", where: "the \`subagent\` prompt", title: "content", agent: "delegate" })}
${RULES.refusal} It carries the current list.`;

function check(schema: Schema, value: unknown, where: string): void {
	if (schema.enum) {
		if (!schema.enum.includes(value as string)) throw new Error(`${where} must be one of ${schema.enum.join(", ")}.`);
	} else if (schema.type === "array") {
		if (!Array.isArray(value)) throw new Error(`${where} must be an array.`);
		value.forEach((item, index) => check(schema.items!, item, `${where}[${index}]`));
	} else if (schema.type === "object") {
		if (!value || typeof value !== "object") throw new Error(`${where} must be an object.`);
		for (const [key, field] of Object.entries(schema.properties ?? {})) {
			const present = (value as Record<string, unknown>)[key];
			if (present !== undefined || schema.required?.includes(key)) check(field, present, where ? `${where}.${key}` : key);
		}
	} else if (typeof value !== schema.type) throw new Error(`${where} must be a ${schema.type}.`);
}

function parseInput(input: unknown): { todos: ListItem[]; ref?: string; workspace?: string; takeover: boolean } {
	if (!input || typeof input !== "object") throw new Error("todowrite needs todos: [{content, status}], the whole list.");
	check(SCHEMA, input, "");
	const { todos, ref, workspace, takeover } = input as { todos: ListItem[]; ref?: string; workspace?: string; takeover?: boolean };
	return { todos, ref: ref?.trim() || undefined, workspace: workspace?.trim() || undefined, takeover: takeover === true };
}

const planOf = (result: TodoResult): PlanItem[] => (result.view?.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref, pr }) => ({ content, status, blocker, ref, pr })));
// The items whose ticket one of this session's delegates holds, by content and by ref, with the ticket and the delegate: no start while it does, it starts once the delegate lets go.
const heldOf = (result: TodoResult): Map<string, { ref: string; delegate: string }> => new Map((result.view?.phases ?? []).flatMap(phase => phase.tasks.filter(t => t.held).flatMap(t => [[t.content, { ref: t.ref, delegate: t.held! }], [t.ref, { ref: t.ref, delegate: t.held! }]] as const)));

function coreOp(op: ListOp, init: { ref?: string; workspace?: string } | undefined, takeover: boolean): [string, Record<string, unknown>] {
	const taken = takeover ? { takeover: true } : {};
	switch (op.op) {
		case "append": return init ? ["init", { items: op.items, ...(init.ref ? { ref: init.ref } : {}), ...(init.workspace ? { workspace: init.workspace } : {}) }] : ["append", { items: op.items }];
		case "start": return ["start", { task: op.task, ...taken }];
		case "done": return ["done", { task: op.task, message: op.message, evidence: op.evidence, ...taken }];
		case "drop": return ["drop", { task: op.task, message: op.message, evidence: op.evidence, ...taken }];
		case "block": return ["block", { task: op.task, reason: op.reason, ...(op.evidence ? { evidence: op.evidence } : {}), ...taken }];
		case "unblock": return ["unblock", { task: op.task, ...taken }];
	}
}

// The items a start was skipped for because a delegate held their ticket, by planner: a resent in_progress does not start them (and clear the hand-back's flag) until the list sends them pending.
const unstartedOf = new Map<string, Set<string>>();

// The earlier results' lines go before the last result's own trailing `Kata:` lines, as the core orders them within one result.
function withEarlier(text: string, earlier: string[]): string {
	const extra = earlier.filter(line => !text.includes(line));
	if (!extra.length) return text;
	const lines = text.split("\n");
	let at = lines.length;
	while (at > 0 && lines[at - 1].startsWith("Kata: ")) at--;
	lines.splice(at, 0, ...extra);
	return lines.join("\n");
}

async function write(seam: Seam, planner: Planner, input: unknown) {
	const { todos, ref, workspace, takeover } = parseInput(input);
	return planner.batch(async job => {
		// This view only reads the plan the diff starts from: a refused list throws it away, so it leaves the owed lines for the result that is returned.
		let result = await planner.todo("view", {}, job, true);
		if (result.failed) throw new Error(result.text);
		const hasPlan = !!result.view?.parent || !!result.view?.local || planOf(result).length > 0;
		const accepted = new Set(await seam.storage.accepted(planner.id));
		const diff = diffTodoList(planOf(result), accepted, todos, WORDING, item => planner.seen(item.content));
		if ("refusal" in diff) throw new Error(diff.refusal);

		let init = hasPlan ? undefined : { ref, workspace };
		const stayed: string[] = [];
		let ran = false;
		// The Kata lines of the results before the last one, which is the only one whose text this call returns.
		const told: string[] = [], seen = new Set<string>();
		const unstarted = unstartedOf.get(planner.id) ?? new Set<string>();
		unstartedOf.set(planner.id, unstarted);
		for (const item of todos) if (item.status !== "in_progress") unstarted.delete(item.content);
		for (const op of diff.ops) {
			const held = op.op === "start" ? heldOf(result).get(op.task) : undefined;
			if (op.op === "start" && held) { unstarted.add(op.task); stayed.push(`"${op.task}" stays pending: its ticket ${held.ref} is held by your delegate ${held.delegate}. Once the delegate lets go, send the item pending, then in_progress, to start it.`); continue; }
			if (op.op === "start" && unstarted.has(op.task)) { stayed.push(`"${op.task}" stays pending: its ticket was held by your delegate, and the hand-back is for you to review. Send the item pending, then in_progress, to start it.`); continue; }
			const [name, params] = coreOp(op, init, takeover);
			init = undefined;
			// A call of several core ops shows only the last result, so the Kata lines of the earlier ones are carried along.
			told.push(...result.text.split("\n").filter(line => line.startsWith("Kata: ") && !seen.has(line)));
			for (const line of told) seen.add(line);
			result = await planner.todo(name, params, job);
			ran = true;
			if (op.op === "append" && !result.failed) for (const item of op.items) accepted.add(item);
			if (result.failed) {
				await seam.storage.accept(planner.id, [...accepted]);
				const first = result.notice || result.text;
				throw new Error([first, ...[...told, ...stayed].filter(line => !first.includes(line)), `Earlier changes of this call may have been applied. ${planTail(planOf(result))}`].join("\n"));
			}
		}
		await seam.storage.accept(planner.id, todos.map(item => item.content));
		// A list that ran no core op (it changes nothing, or its only ops were starts held back) returns a view, which carries the owed lines.
		if (!ran) result = await planner.todo("view", {}, job);
		return { content: [withEarlier(result.text, told), ...stayed].join("\n"), metadata: { todos: listOf(planOf(result)), ...(result.view?.parent ? { parent: result.view?.parent } : {}) } };
	});
}

export function install(seam: Seam): Promise<unknown> {
	return seam.ctx.tool.transform((editor: ToolEditor) => editor.add({
		name: WORDING.tool,
		description: DESCRIPTION,
		input: SCHEMA,
		options: { codemode: false },
		async execute(input: unknown, context: { sessionID: string }) {
			const role = await seam.roleOf(context.sessionID);
			if (role.kind === "lead") return write(seam, role.lead, input);
			if (role.kind === "other") throw new Error("todowrite could not read this session from OpenCode, so it changed nothing. Send the list again.");
			// A delegate bound to an issue plans under it, through its own core; one that is not bound has no plan, and the lead tracks its work.
			if (!role.tracked) throw new Error("todowrite is for the lead session: a delegate reports its work in its reply, and the lead tracks it.");
			return write(seam, role.lead.delegatePlan(context.sessionID), input);
		},
	}));
}
