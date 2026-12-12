import type { ToolEditor } from "./host-api";
import { diffTodoList, LIST_STATUSES, listOf, planTail, type ListItem, type ListOp } from "../core/list-diff";
import { applyList, planOf } from "../core/list-apply";
import { RULES } from "../core/wording";
import { PROOF_MIN } from "../core/model";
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

async function write(seam: Seam, planner: Planner, input: unknown) {
	const { todos, ref, workspace, takeover } = parseInput(input);
	return planner.batch(async job => {
		// This view only reads the plan the diff starts from: a refused list throws it away, so it leaves the owed lines for the result that is returned.
		const result = await planner.todo("view", {}, job, true);
		if (result.failed) throw new Error(result.text);
		const hasPlan = !!result.view?.parent || !!result.view?.local || planOf(result).length > 0;
		const accepted = new Set(await seam.storage.accepted(planner.id));
		const diff = diffTodoList(planOf(result), accepted, todos, WORDING, item => planner.seen(item.content));
		if ("refusal" in diff) throw new Error(diff.refusal);

		const written = await applyList({
			planner, job, items: todos, result, ops: diff.ops, accepted, init: hasPlan ? undefined : { ref, workspace },
			coreOp: (op, init) => coreOp(op, init, takeover),
			stay: {
				held: (task, held) => `"${task}" stays pending: its ticket ${held.ref} is held by your delegate ${held.delegate}. Once the delegate lets go, send the item pending, then in_progress, to start it.`,
				unstarted: task => `"${task}" stays pending: its ticket was held by your delegate, and the hand-back is for you to review. Send the item pending, then in_progress, to start it.`,
			},
			tail: planTail,
			accept: contents => seam.storage.accept(planner.id, contents),
		});
		if (!written.ok) throw new Error(written.message);
		return { content: written.text, metadata: { todos: listOf(planOf(written.result)), ...(written.result.view?.parent ? { parent: written.result.view?.parent } : {}) } };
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
