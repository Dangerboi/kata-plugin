import { diffTodoList, listOf, type ListItem } from "./list-diff";
import type { PlanItem } from "./plan-copies";

export interface KataResult { code: number; stdout?: string; stderr?: string }
export interface KataRunner { (args: string[]): Promise<KataResult> }
export interface TodoGate {
	plan: PlanItem[];
	accepted: Set<string>;
	check(input: unknown): Promise<{ allow: true } | { allow: false; reason: string }>;
}

const wording = { tool: "todo_write" } as const;
const statuses = new Set(["pending", "in_progress", "completed"]);

function parse(input: unknown): ListItem[] {
	if (!input || typeof input !== "object" || !Array.isArray((input as { todos?: unknown }).todos)) {
		throw new Error("todo_write needs the whole todos list");
	}
	const todos = (input as { todos: unknown[] }).todos;
	const seen = new Set<string>();
	return todos.map((raw, index) => {
		if (!raw || typeof raw !== "object") throw new Error(`todo_write item ${index + 1} is not an object`);
		const item = raw as Record<string, unknown>;
		for (const key of Object.keys(item)) if (key !== "content" && key !== "status") throw new Error(`todo_write item ${index + 1} has an unknown field: ${key}`);
		if (typeof item.content !== "string" || !item.content.trim()) throw new Error(`todo_write item ${index + 1} needs content`);
		if (typeof item.status !== "string" || !statuses.has(item.status)) throw new Error(`todo_write item ${index + 1} has an invalid status`);
		const content = item.content.trim();
		if (seen.has(content)) throw new Error(`"${content}" appears more than once`);
		seen.add(content);
		return { content, status: item.status as ListItem["status"] };
	});
}

const textOf = (result: KataResult) => (result.stderr || result.stdout || "").trim();
const issueIsClosed = (result: KataResult) => {
	if (result.code !== 0) return false;
	try {
		const parsed = JSON.parse(result.stdout || "") as { issue?: { status?: string }; status?: string };
		return parsed.issue?.status === "closed" || parsed.status === "closed";
	} catch { return /\bclosed\b/i.test(result.stdout || ""); }
};

export function createTodoGate(
	readPlan: () => Promise<{ plan: PlanItem[]; accepted?: string[] }>,
	run: KataRunner,
	options: { allowParallelInProgress?: boolean } = {},
): TodoGate {
	let tail = Promise.resolve();
	const check = async (input: unknown): Promise<{ allow: true } | { allow: false; reason: string }> => {
		let incoming: ListItem[];
		try { incoming = parse(input); } catch (error) { return { allow: false, reason: `Refused: ${error instanceof Error ? error.message : String(error)}` }; }
		if (options.allowParallelInProgress === false && incoming.filter(item => item.status === "in_progress").length > 1) return { allow: false, reason: "Refused: todo_write allows only one in_progress item in this dsh profile." };
		const current = await readPlan();
		gate.plan = current.plan;
		gate.accepted = new Set(current.accepted ?? []);
		for (const item of incoming.filter(item => item.status === "completed")) {
			const task = gate.plan.find(candidate => candidate.content === item.content);
			if (!task?.ref) return { allow: false, reason: `Refused: the Kata issue for "${item.content}" is unknown. Close its issue with kata close <ref> --done --message "..." --test "..." before marking it completed.` };
			const shown = await run(["show", task.ref, "--json"]);
			if (!issueIsClosed(shown)) return { allow: false, reason: `Refused: ${task.ref} is still open. Close it with kata close ${task.ref} --done --message "..." --test "...", then mark "${item.content}" completed.` };
		}
		const checked = incoming.map(item => item.status === "completed"
			? { ...item, message: "Completed after the Kata issue was closed and verified by dsh.", evidence: ["kata show --json"] }
			: item);
		const result = diffTodoList(gate.plan, gate.accepted, checked, wording);
		if ("refusal" in result) return { allow: false, reason: result.refusal };
		for (const op of result.ops) {
			const args = op.op === "append"
				? ["todo", gate.plan.length ? "append" : "init", "--items", ...op.items]
				: op.op === "start" ? ["todo", "start", op.task]
				: op.op === "done" ? ["todo", "done", op.task, "--message", op.message, ...op.evidence.flatMap(evidence => ["--evidence", evidence])]
				: op.op === "drop" ? ["todo", "drop", op.task, "--message", op.message]
				: op.op === "block" ? ["todo", "block", op.task, "--reason", op.reason]
				: ["todo", "unblock", op.task];
			if (!args.length) continue;
			const written = await run(args);
			if (written.code !== 0) return { allow: false, reason: textOf(written) || "Kata rejected the plan change" };
		}
		gate.accepted = new Set([...gate.accepted, ...incoming.map(item => item.content)]);
		return { allow: true };
	};
	const gate: TodoGate = {
		plan: [],
		accepted: new Set(),
		check(input) {
			const safe = () => check(input).catch(error => ({ allow: false as const, reason: `Refused: ${error instanceof Error ? error.message : String(error)}` }));
			const current = tail.then(safe, safe);
			tail = current.then(() => undefined, () => undefined);
			return current;
		},
	};
	return gate;
}

export const currentTodoList = (plan: PlanItem[]) => listOf(plan);
