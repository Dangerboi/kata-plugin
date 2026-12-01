import { diffTodoList, LIST_STATUSES, listOf, planTail, type ListItem, type ListOp } from "./list-diff";
import { RULES } from "./wording";
import { PROOF_MIN } from "./model";
import type { PlanItem } from "./plan-copies";
import type { Planner, TodoResult } from "./lead";
import type { Seam } from "./seam";
import { WORDING } from "./host-wording";

// What an item with an open PR does, in the words of the tool's description and of its `evidence` parameter.
const OPEN_PR_HOLD = RULES.openPr("keep the item in_progress and set `blocker`");

type Schema = { type?: string; enum?: readonly string[]; properties?: Record<string, Schema>; required?: readonly string[]; items?: Schema; description?: string };

const SCHEMA: Schema = {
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
					blocker: { type: "string", description: "in_progress: what the item is waiting on." },
				},
				required: ["content", "status"],
			},
		},
		ref: { type: "string", description: "First call: the existing Kata issue this plan serves." },
		takeover: { type: "boolean", description: "Take over the items this call changes from another session that started them and crashed or was killed; recorded on each issue." },
	},
	required: ["todos"],
};

const DESCRIPTION = `${RULES.summary} Send the WHOLE list on every call: todos [{content, status}] with status pending, in_progress, completed or cancelled. Items are identified by exact content: keep the wording of an item stable between calls. Create the list before work for 3+ steps or several user requests, one item per request; mark an item in_progress when you start it and completed right after it is verified. Nothing starts on its own, and several items may be in progress.
Every call is compared with the Kata plan. A call that disagrees with it is refused and changes nothing; the error carries the current list: send it again with your changes on top. The exception is an item you send in_progress whose ticket one of your delegates holds: it stays pending and the result says so. Once the delegate lets go, the item starts only when you send it pending in one call and in_progress in a later one; resending it in_progress does not start it, so the hand-back's flag stays for you to review.
- completed needs \`message\` (${PROOF_MIN}+ characters: what changed and how it was verified) and \`evidence\` (an array: ${RULES.evidence}). Unverified work: do not complete it; pause it instead. ${OPEN_PR_HOLD}
- cancelled needs \`reason\`. A new item cannot be cancelled: leave it out.
- To pause an item (waiting on the user, an agent or a service), keep it in_progress and set \`blocker\` to the reason; remove the blocker to resume. A started item cannot go back to pending.
- An open item missing from your list is refused: keep it, or cancel it with a reason. Items added to the plan outside this session (by the user or a teammate) are requested work: send them back unchanged.
- An item Kata has closed (a delegate closed its own issue, or the user did) stays completed or cancelled: resend it with that status and no message, evidence or reason.
- ${RULES.ticketItem}. It creates no issue: starting it claims the ticket, completing it comments on it, and the last completed item of a ticket closes it with that item's evidence. ${RULES.ticketError}
- Every other item becomes a child issue of one parent issue. On the first call pass \`ref\` with the Kata issue this plan serves (${RULES.search}); without it the session gets its own parent issue.
- ${RULES.heldClaims("the first call's `ref` or KATA_REF", WORDING)}
- The tool does the Kata bookkeeping for its items (claims, attention, closes). ${RULES.bookkeeping("an item")}
- ${RULES.delegate} A \`subagent\` call is bound to an item ${RULES.named("prompt", "content")} A prompt that names neither ${RULES.untracked}, and you complete the item yourself. A bound delegate closes ${RULES.ownClose("prompt")}; the item then shows completed. ${RULES.leaveOpen("delegate", "the prompt")}
- An item another session started stays that session's until it ends: a call that changes it is refused. ${RULES.takeover("send the list again")}
- Contents are kept as written (spaces and newlines included); send them back exactly as the list shows them. When the plan has the same content twice (in two phases), the list shows it once and a change to it applies to every open copy. The exception is copies that name the same ticket: todowrite cannot change them, so ask the user to remove the duplicate item. If the copies were closed both ways (some completed, some cancelled), the item may be sent as either.`;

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

function parseInput(input: unknown): { todos: ListItem[]; ref?: string; takeover: boolean } {
	if (!input || typeof input !== "object") throw new Error("todowrite needs todos: [{content, status}], the whole list.");
	check(SCHEMA, input, "");
	const { todos, ref, takeover } = input as { todos: ListItem[]; ref?: string; takeover?: boolean };
	return { todos, ref: ref?.trim() || undefined, takeover: takeover === true };
}

const planOf = (result: TodoResult): PlanItem[] => (result.kata.phases ?? []).flatMap(phase => phase.tasks.map(({ content, status, blocker, ref }) => ({ content, status, blocker, ref })));
// The items whose ticket one of this session's delegates holds, by content and by ref, with the ticket and the delegate: no start while it does, it starts once the delegate lets go.
const heldOf = (result: TodoResult): Map<string, { ref: string; delegate: string }> => new Map((result.kata.phases ?? []).flatMap(phase => phase.tasks.filter(t => t.held).flatMap(t => [[t.content, { ref: t.ref, delegate: t.held! }], [t.ref, { ref: t.ref, delegate: t.held! }]] as const)));

function coreOp(op: ListOp, init: { ref?: string } | undefined, takeover: boolean): [string, Record<string, unknown>] {
	const taken = takeover ? { takeover: true } : {};
	switch (op.op) {
		case "append": return init ? ["init", { items: op.items, ...(init.ref ? { ref: init.ref } : {}) }] : ["append", { items: op.items }];
		case "start": return ["start", { task: op.task, ...taken }];
		case "done": return ["done", { task: op.task, message: op.message, evidence: op.evidence, ...taken }];
		case "drop": return ["drop", { task: op.task, message: op.message, ...taken }];
		case "block": return ["block", { task: op.task, reason: op.reason, ...taken }];
		case "unblock": return ["unblock", { task: op.task, ...taken }];
	}
}

// The items a start was skipped for because a delegate held their ticket, by planner: a resent in_progress does not start them (and clear the hand-back's flag) until the list sends them pending.
const unstartedOf = new Map<string, Set<string>>();

async function write(seam: Seam, planner: Planner, input: unknown) {
	const { todos, ref, takeover } = parseInput(input);
	return planner.batch(async job => {
		let result = await planner.todo("view", {}, job);
		if (result.isError) throw new Error(result.text);
		const hasPlan = !!result.kata.parent || !!result.kata.local || planOf(result).length > 0;
		const accepted = new Set(await seam.storage.accepted(planner.id));
		const diff = diffTodoList(planOf(result), accepted, todos, WORDING);
		if ("refusal" in diff) throw new Error(diff.refusal);

		let init = hasPlan ? undefined : { ref };
		const stayed: string[] = [];
		const unstarted = unstartedOf.get(planner.id) ?? new Set<string>();
		unstartedOf.set(planner.id, unstarted);
		for (const item of todos) if (item.status !== "in_progress") unstarted.delete(item.content);
		for (const op of diff.ops) {
			const held = op.op === "start" ? heldOf(result).get(op.task) : undefined;
			if (op.op === "start" && held) { unstarted.add(op.task); stayed.push(`"${op.task}" stays pending: its ticket ${held.ref} is held by your delegate ${held.delegate}. Once the delegate lets go, send the item pending, then in_progress, to start it.`); continue; }
			if (op.op === "start" && unstarted.has(op.task)) { stayed.push(`"${op.task}" stays pending: its ticket was held by your delegate, and the hand-back is for you to review. Send the item pending, then in_progress, to start it.`); continue; }
			const [name, params] = coreOp(op, init, takeover);
			init = undefined;
			result = await planner.todo(name, params, job);
			if (op.op === "append" && !result.isError) for (const item of op.items) accepted.add(item);
			if (result.isError) {
				await seam.storage.accept(planner.id, [...accepted]);
				throw new Error(`${result.kata.notice || result.text}\nEarlier changes of this call may have been applied. ${planTail(planOf(result))}`);
			}
		}
		await seam.storage.accept(planner.id, todos.map(item => item.content));
		return { content: [result.text, ...stayed].join("\n"), metadata: { todos: listOf(planOf(result)), ...(result.kata.parent ? { parent: result.kata.parent } : {}) } };
	});
}

export function install(seam: Seam): Promise<unknown> {
	return seam.ctx.tool.transform((editor: any) => editor.add({
		name: WORDING.tool,
		description: DESCRIPTION,
		input: SCHEMA,
		options: { codemode: false },
		async execute(input: unknown, context: { sessionID: string }) {
			const role = await seam.roleOf(context.sessionID);
			if (role.kind === "lead") return write(seam, role.lead, input);
			if (role.kind === "other") throw new Error("todowrite could not read this session from OpenCode, so it changed nothing. Send the list again.");
			// A delegate bound to an issue plans under it, through its own core; one that is not bound has no plan, and the lead tracks its work.
			if (!role.record) throw new Error("todowrite is for the lead session: a delegate reports its work in its reply, and the lead tracks it.");
			return write(seam, role.lead.delegatePlan(context.sessionID), input);
		},
	}));
}
