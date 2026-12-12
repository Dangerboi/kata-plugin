import type { NativePhase, NativeStatus } from "../core/native-mirror";

// omp's `todo` call as a delegate's guard reads it: the list the call leaves, for the core's `listRefusal`. The call is read as omp reads it
// (the same inferred op, the same split of a `task` that names several), against the list omp held before it.
type Call = { op?: unknown; task?: unknown; phase?: unknown; items?: unknown; list?: unknown };
const GUARDED: readonly string[] = ["init", "start", "done", "drop", "rm"];
const STATUS: Record<string, NativeStatus> = { start: "in_progress", done: "completed", drop: "abandoned" };

// omp infers a missing `op` (inferTodoOp): a non-empty `list` is init, `items` with a phase is append, and `items` alone is init while omp's list has no phases.
function opOf(call: Call, listed: boolean): string | undefined {
	if (typeof call.op === "string") return call.op;
	if (Array.isArray(call.list) && call.list.length) return "init";
	if (Array.isArray(call.items) && call.items.length) {
		if (typeof call.phase === "string" && call.phase) return "append";
		if (!listed) return "init";
	}
	return undefined;
}

// Whether the guard checks this call at all: init, start, done, drop or rm. Conservative: a call with only `items` and no `phase` counts as init,
// since whether omp's list has phases is known only once the list is read.
export function guardedCall(input: unknown): boolean {
	if (!input || typeof input !== "object") return false;
	const op = opOf(input as Call, false);
	return !!op && GUARDED.includes(op);
}

const texts = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

// omp's `todo` tool takes a `task` that may name several tasks in one string; the same split it makes (packages/tui/src/tools/todo.ts
// `todoTaskTargets`, omp 19.1.1): a string naming a task verbatim is one target, else the first delimiter whose parts all name a task wins.
const TASK_LIST_DELIMITERS: readonly { pattern: RegExp; partial: boolean }[] = [
	{ pattern: /\r?\n/, partial: true },
	{ pattern: /;/, partial: true },
	{ pattern: /,/, partial: true },
	{ pattern: /\s+/, partial: false },
	{ pattern: /[\s,;]+/, partial: false },
];
const normalizeTaskPart = (part: string) => {
	const trimmed = part.trim();
	return /^(["'`])(.*)\1$/s.exec(trimmed)?.[2].trim() ?? trimmed;
};
export function nativeTargets(known: ReadonlySet<string>, task: string | readonly string[] | undefined): string[] {
	if (task === undefined || task === "") return [];
	return (typeof task === "string" ? [task] : task).flatMap(content => {
		if (known.has(content)) return [content];
		let partial: string[] | undefined;
		for (const delimiter of TASK_LIST_DELIMITERS) {
			const parts = content.split(delimiter.pattern).map(normalizeTaskPart).filter(part => part.length > 0);
			const named = parts.filter(part => known.has(part)).length;
			if (named > 0 && named === parts.length) return parts;
			if (!partial && delimiter.partial && named > 0 && parts.length > 1) partial = parts;
		}
		return partial ?? [content];
	});
}

// The op the call is and the lists it changes between, or undefined when there is nothing to check: an op the guard leaves to omp, or no list at all.
// `plan`: the open tasks of the Kata plan. A task of it that omp's list does not hold can still be named: it joins the lists, as it was before the call
// (`previous`) and as the call leaves it, so a finish of it is checked against Kata though omp would answer that its list lacks it.
export function nativeChange(list: NativePhase[], plan: readonly string[], input: unknown): { op: string; previous: NativePhase[]; next: NativePhase[] } | undefined {
	if (!input || typeof input !== "object") return undefined;
	const call = input as Call;
	const op = opOf(call, list.length > 0);
	if (!op || !GUARDED.includes(op)) return undefined;
	const held = list.flatMap(phase => phase.tasks.map(task => ({ ...task, phase: phase.name })));
	if (op === "init") {
		// No list and no items is no plan: omp refuses it itself. An empty list leaves every open task out.
		if (!Array.isArray(call.list) && !Array.isArray(call.items)) return undefined;
		const named = Array.isArray(call.list) && call.list.length ? call.list.flatMap((phase: unknown) => phase && typeof phase === "object" && "items" in phase ? texts(phase.items) : []) : texts(call.items);
		const was = new Map(held.map(task => [task.content, task.status] as const));
		return { op, previous: list, next: [{ name: "Tasks", tasks: named.map(content => ({ content, status: was.get(content) ?? "pending" })) }] };
	}
	const outside = plan.filter(content => !held.some(task => task.content === content));
	let targets = nativeTargets(new Set([...held.map(task => task.content), ...outside]), call.task as string | string[] | undefined);
	if (op !== "start" && !targets.length) targets = texts(call.items);
	// A `{phase}` target names omp's phase.
	if (op !== "start" && !targets.length && typeof call.phase === "string") targets = held.filter(task => task.phase === call.phase).map(task => task.content);
	const status = STATUS[op];
	// Kata's own tasks the call names, listed pending before it and with the op's status after it.
	const named = outside.filter(content => targets.includes(content));
	const extra = (to: NativeStatus | undefined): NativePhase[] => named.length && to ? [{ name: "Plan", tasks: named.map(content => ({ content, status: to })) }] : [];
	return {
		op,
		previous: [...list, ...extra("pending")],
		next: [...list.map(phase => ({
			name: phase.name,
			tasks: phase.tasks.flatMap(task => !targets.includes(task.content) ? [task] : status ? [{ ...task, status }] : []),
		})), ...extra(status)],
	};
}
