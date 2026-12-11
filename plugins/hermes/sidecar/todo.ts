import { isRecord } from "./core/model";
import type { NativePhase, NativeRename, NativeStatus } from "./core/native-mirror";

// Hermes's `todo_list` (tools/todo_tool.py) against the Kata plan: pure, no Kata and no I/O. An item is keyed by its id, Kata's mirror by
// title; an item's title is its content, made unique with its id when an earlier item already holds that content.

export type HermesStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type HermesItem = { id: string; content: string; status: HermesStatus; parent?: string };
// The list as Hermes last returned it, its revision, and the title each item's id has in Kata.
export type HermesList = { items: HermesItem[]; revision: number; titles: Record<string, string> };

const STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed", "cancelled"]);
const text = (value: unknown) => value === undefined || value === null ? "" : String(value).trim();
const statusOf = (value: unknown): HermesStatus => { const status = text(value).toLowerCase(); return (STATUSES.has(status) ? status : "pending") as HermesStatus; };

// One item as Hermes validates it; undefined for one Hermes rejects (empty content), which rejects the whole write.
function validated(item: unknown): HermesItem | undefined {
	if (!isRecord(item)) return { id: "?", content: "(invalid item)", status: "pending" };
	const id = text(item.id) || "?", content = text(item.content);
	if (!content) return undefined;
	const parent = text(item.parent);
	return { id, content, status: statusOf(item.status), ...parent && parent !== id ? { parent } : {} };
}

// Collapses repeated ids, the last one kept at its own position.
function dedupe(todos: unknown[]): unknown[] {
	const last = new Map<string, number>();
	todos.forEach((item, at) => last.set(isRecord(item) ? text(item.id) || "?" : `\0${at}`, at));
	return [...last.values()].sort((a, b) => a - b).map(at => todos[at]);
}

// The list a `todo_list` call leaves, as Hermes's TodoStore.write builds it: undefined for a read (no `todos`) or a write Hermes rejects.
// Hermes also drops a dangling parent and reorders an unparented list's in_progress item; the mirror reads the list Hermes returns, so
// this is for the checks made before the call runs.
export function applyWrite(previous: readonly HermesItem[], args: { todos?: unknown; merge?: unknown }): HermesItem[] | undefined {
	if (!Array.isArray(args.todos)) return undefined;
	const todos = dedupe(args.todos);
	if (args.merge !== true) {
		const items = todos.map(validated);
		return items.some(item => !item) ? undefined : items as HermesItem[];
	}
	const items = previous.map(item => ({ ...item }));
	for (const todo of todos) {
		const id = isRecord(todo) ? text(todo.id) : "";
		if (!id) continue;
		const current = items.find(item => item.id === id);
		if (!current) {
			const added = validated(todo);
			if (!added) return undefined;
			items.push(added);
			continue;
		}
		const fields = todo as Record<string, unknown>;
		if (text(fields.content)) current.content = text(fields.content);
		if (STATUSES.has(text(fields.status).toLowerCase())) current.status = statusOf(fields.status);
		if ("parent" in fields) { const parent = text(fields.parent); if (parent && parent !== id) current.parent = parent; else delete current.parent; }
	}
	return items;
}

// The list in a `todo_list` result (`{"todos": [...], "revision": N, ...}`); undefined for an error or anything else.
export function resultList(result: unknown): { items: HermesItem[]; revision: number } | undefined {
	let parsed: unknown;
	try { parsed = typeof result === "string" ? JSON.parse(result) : result; } catch { return undefined; }
	if (!isRecord(parsed) || !Array.isArray(parsed.todos)) return undefined;
	const items = parsed.todos.flatMap(item => { const valid = validated(item); return valid ? [valid] : []; });
	return { items, revision: typeof parsed.revision === "number" ? parsed.revision : 0 };
}

// Each item's title: its content, or `<content> (<id>)` when an earlier item already holds that content. An item whose id and content
// are unchanged keeps the title it had, so a title never moves to another item.
export function titlesOf(items: readonly HermesItem[], previous: readonly HermesItem[] = [], previousTitles: Readonly<Record<string, string>> = {}): Record<string, string> {
	const titles: Record<string, string> = {}, taken = new Set<string>();
	const before = new Map(previous.map(item => [item.id, item.content]));
	for (const item of items) {
		const kept = before.get(item.id) === item.content ? previousTitles[item.id] : undefined;
		if (kept && !taken.has(kept)) { titles[item.id] = kept; taken.add(kept); }
	}
	for (const item of items) {
		if (titles[item.id]) continue;
		const title = taken.has(item.content) ? `${item.content} (${item.id})` : item.content;
		titles[item.id] = title;
		taken.add(title);
	}
	return titles;
}

// The plan Kata mirrors: an item another item names as its parent is a phase heading, not a task; every other item is a task, under the
// content of its top-level ancestor (or "Plan"). Phases keep the order they first appear in.
export function phasesOf(items: readonly HermesItem[], titles: Readonly<Record<string, string>>): NativePhase[] {
	const byId = new Map(items.map(item => [item.id, item]));
	const headings = new Set(items.flatMap(item => item.parent && byId.has(item.parent) ? [item.parent] : []));
	const topOf = (item: HermesItem) => {
		const seen = new Set<string>();
		let node = item;
		while (node.parent && byId.has(node.parent) && !seen.has(node.parent)) { seen.add(node.id); node = byId.get(node.parent)!; }
		return node;
	};
	const phases: NativePhase[] = [];
	for (const item of items) {
		if (headings.has(item.id)) continue;
		const top = topOf(item), name = top === item ? "Plan" : top.content;
		let phase = phases.find(p => p.name === name);
		if (!phase) phases.push(phase = { name, tasks: [] });
		phase.tasks.push({ content: titles[item.id] ?? item.content, status: (item.status === "cancelled" ? "abandoned" : item.status) as NativeStatus });
	}
	return phases;
}

// The titles that changed for an id both lists hold (a missing id, `?`, names no item).
export function renamesOf(previous: Readonly<Record<string, string>>, next: Readonly<Record<string, string>>): NativeRename[] {
	return Object.entries(next).flatMap(([id, to]) => id !== "?" && previous[id] !== undefined && previous[id] !== to ? [{ from: previous[id], to }] : []);
}

// The ops a write is, in the core's terms, for its refusal checks: `init` when a replace takes an earlier list's place, then each of
// start, done and drop that moves some task to its status.
export function opsOf(previous: readonly NativePhase[], next: readonly NativePhase[], replace: boolean): string[] {
	const status = (phases: readonly NativePhase[]) => new Map(phases.flatMap(phase => phase.tasks.map(task => [task.content, task.status] as const)));
	const before = status(previous), after = status(next);
	const moved = (to: NativeStatus) => [...after].some(([content, now]) => now === to && before.get(content) !== to);
	return [
		...replace && before.size ? ["init"] : [],
		...moved("in_progress") ? ["start"] : [],
		...moved("completed") ? ["done"] : [],
		...moved("abandoned") ? ["drop"] : [],
	];
}

// The tasks an op aims at, as the core's `targetsOf` finds them.
export function targetsOf(previous: readonly NativePhase[], next: readonly NativePhase[], op: string): string[] {
	const status = (phases: readonly NativePhase[]) => new Map(phases.flatMap(phase => phase.tasks.map(task => [task.content, task.status] as const)));
	const before = status(previous), after = status(next);
	const to = ({ start: "in_progress", done: "completed", drop: "abandoned" } as Record<string, NativeStatus>)[op];
	return [...after].filter(([content, now]) => now === to && before.get(content) !== to).map(([content]) => content);
}
