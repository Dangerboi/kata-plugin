import { isRecord } from "../core/status";
import { clip } from "../core/model";
import { itemPrefix, sameRef } from "../core/refs";
import type { NativePhase, NativeRename, NativeStatus } from "../core/native-mirror";

// Hermes's `todo_list` (tools/todo_tool.py) against the Kata plan: pure, no Kata and no I/O. An item is keyed by its id, Kata's mirror by
// title; an item's title is its content, made unique with its id when an earlier item already holds that content.

type HermesStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type HermesItem = { id: string; content: string; status: HermesStatus; parent?: string };
// The list as Hermes last returned it, its revision, and the title each item's id has in Kata.
// `retired`: titles a rename left behind, with the id that left them; no item takes one again, as Kata keys a task's issue by its first title.
export type HermesList = { items: HermesItem[]; revision: number; titles: Record<string, string>; retired?: Record<string, string>; headings?: Record<string, string> };

const STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed", "cancelled"]);
// Hermes's caps (tools/todo_tool.py): items past the 256th are dropped, content past 4,000 characters is cut with a marker.
const MAX_ITEMS = 256, MAX_CONTENT = 4000, CUT = "… [truncated]";
const capped = (content: string) => content.length > MAX_CONTENT ? clip(content, MAX_CONTENT - CUT.length) + CUT : content;
const text = (value: unknown) => value === undefined || value === null ? "" : String(value).trim();
const statusOf = (value: unknown): HermesStatus => { const status = text(value).toLowerCase(); return (STATUSES.has(status) ? status : "pending") as HermesStatus; };

// One item as Hermes validates it; undefined for one Hermes rejects (empty content), which rejects the whole write.
function validated(item: unknown): HermesItem | undefined {
	if (!isRecord(item)) return { id: "?", content: "(invalid item)", status: "pending" };
	const id = text(item.id) || "?", content = capped(text(item.content));
	if (!content) return undefined;
	const parent = text(item.parent);
	return { id, content, status: statusOf(item.status), ...parent && parent !== id ? { parent } : {} };
}

const json = (value: string): unknown => { try { return JSON.parse(value); } catch { return undefined; } };
// What Hermes's argument coercion (tools/arg_coercion.py) makes of an argument before the tool runs. An array: elements that are JSON text of an object are parsed, JSON text of an array is parsed,
// any other non-null value is wrapped as a one-item list. A boolean: "true" and "false".
export function coerced(value: unknown, kind: "array" | "boolean"): unknown {
	if (kind === "boolean") return typeof value === "string" ? ({ true: true, false: false } as Record<string, boolean>)[value.trim().toLowerCase()] ?? value : value;
	if (value === undefined || value === null) return value;
	if (Array.isArray(value)) return value.map(element => { const parsed = typeof element === "string" ? json(element) : undefined; return isRecord(parsed) ? parsed : element; });
	return typeof value === "string" && Array.isArray(json(value)) ? json(value) : [value];
}
// Python's truth of a value, as Hermes's `if merge:` reads it.
const truthy = (value: unknown) => Array.isArray(value) ? value.length > 0 : isRecord(value) ? Object.keys(value).length > 0 : !!value;

// What Hermes's store does to a list after every write, in its order: a list with no parents moves its in_progress item ahead of the first
// pending one before it, then items past the cap are dropped, a parent naming no item is dropped and a cycle is cut where it closes.
function settled(list: HermesItem[]): HermesItem[] {
	const items = ordered(list).slice(0, MAX_ITEMS);
	const byId = new Map(items.map(item => [item.id, item]));
	for (const item of items) if (item.parent && !byId.has(item.parent)) delete item.parent;
	for (const item of items) {
		const walked = new Map([[item.id, item]]);
		for (let node = item; node.parent;) {
			const at = walked.get(node.parent);
			if (at) { delete at.parent; break; }
			node = byId.get(node.parent)!;
			walked.set(node.id, node);
		}
	}
	return items;
}
function ordered(items: HermesItem[]): HermesItem[] {
	const active = items.findIndex(item => item.status === "in_progress"), pending = items.findIndex(item => item.status === "pending");
	if (items.some(item => item.parent) || active < 0 || pending < 0 || pending > active) return items;
	const moved = [...items];
	moved.splice(pending, 0, moved.splice(active, 1)[0]);
	return moved;
}

function dedupe(todos: unknown[]): unknown[] {
	const last = new Map<string, number>();
	todos.forEach((item, at) => last.set(isRecord(item) ? text(item.id) || "?" : `__invalid_${at}`, at));
	return [...last.values()].sort((a, b) => a - b).map(at => todos[at]);
}

// Whether a `todo_list` call merges by id; otherwise it replaces the list.
export const mergeOf = (args: { merge?: unknown }): boolean => truthy(coerced(args.merge, "boolean"));

// The list a `todo_list` call leaves, as Hermes's TodoStore.write builds it: undefined for a read (no `todos`) or a write Hermes rejects.
// It skips Hermes's dangling-parent drop and in_progress reorder: the mirror reads the list Hermes returns, so this serves only the checks before the call.
export function applyWrite(previous: readonly HermesItem[], args: { todos?: unknown; merge?: unknown }): HermesItem[] | undefined {
	const given = coerced(args.todos, "array");
	if (!Array.isArray(given)) return undefined;
	const todos = dedupe(given);
	if (!mergeOf(args)) {
		const items = todos.map(validated);
		return items.some(item => !item) ? undefined : settled(items as HermesItem[]);
	}
	const items = previous.map(item => ({ ...item }));
	for (const todo of todos) {
		// Hermes's merge fails on an element that is no object (it calls `.get` on it): the call is an error, but the elements before it
		// stay applied to its list, unordered and unsettled, and the next result shows them.
		if (!isRecord(todo)) return items;
		const id = text(todo.id);
		if (!id) continue;
		const current = items.find(item => item.id === id);
		if (!current) {
			const added = validated(todo);
			if (!added) return undefined;
			items.push(added);
			continue;
		}
		const fields = todo as Record<string, unknown>;
		if (text(fields.content)) current.content = capped(text(fields.content));
		if (STATUSES.has(text(fields.status).toLowerCase())) current.status = statusOf(fields.status);
		// A merge takes any parent, its own id included; the settle after it cuts that loop.
		if ("parent" in fields) { const parent = text(fields.parent); if (parent) current.parent = parent; else delete current.parent; }
	}
	// Hermes rebuilds a merged list keeping each item's first place, then orders and settles it.
	return settled(items);
}

// The list in a `todo_list` result (`{"todos": [...], "revision": N, ...}`); undefined for an error or anything else.
export function resultList(result: unknown): { items: HermesItem[]; revision: number } | undefined {
	let parsed: unknown;
	try { parsed = typeof result === "string" ? JSON.parse(result) : result; } catch { return undefined; }
	if (!isRecord(parsed) || !Array.isArray(parsed.todos)) return undefined;
	const items = parsed.todos.flatMap(item => { const valid = validated(item); return valid ? [valid] : []; });
	return { items, revision: typeof parsed.revision === "number" ? parsed.revision : 0 };
}

// Each item's title: its content, or `<content> (<id>)` (then `(<id> 2)`, …) when an earlier item or a retired title already holds it.
// An item whose id and content are unchanged keeps the title it had, so a title never moves to another item.
export function titlesOf(items: readonly HermesItem[], previous: readonly HermesItem[] = [], previousTitles: Readonly<Record<string, string>> = {}, retired: Readonly<Record<string, string>> = {}): Record<string, string> {
	// Ids and titles are any text, `constructor` included: no prototype to read through.
	const titles: Record<string, string> = Object.create(null), taken = new Set<string>();
	// The id that left a title may take it back while its item is still listed: an older list restored means the same item.
	const free = (title: string, id: string) => !taken.has(title) && (!Object.hasOwn(retired, title) || (retired[title] === id && Object.hasOwn(previousTitles, id)));
	const before = new Map(previous.map(item => [item.id, item.content]));
	for (const item of items) {
		const kept = before.get(item.id) === item.content ? previousTitles[item.id] : undefined;
		if (kept && free(kept, item.id)) { titles[item.id] = kept; taken.add(kept); }
	}
	for (const item of items) {
		if (titles[item.id]) continue;
		let title = item.content;
		for (let n = 1; !free(title, item.id); n++) title = `${item.content} (${item.id}${n > 1 ? ` ${n}` : ""})`;
		titles[item.id] = title;
		taken.add(title);
	}
	return titles;
}

// The phase headings of a list, id to content: each item another names as its parent, and each that was one in `before` under the same id and content, though its last child is gone.
export function headingsOf(items: readonly HermesItem[], before: Readonly<Record<string, string>> = {}): Record<string, string> {
	const parents = new Set(items.map(item => item.parent));
	return Object.fromEntries(items.flatMap(item => parents.has(item.id) || (Object.hasOwn(before, item.id) && before[item.id] === item.content) ? [[item.id, item.content] as const] : []));
}

// The plan Kata mirrors: a phase heading (see `headingsOf`) is not a task; every other item is a task, under the
// content of its top-level ancestor (or "Plan"). Phases keep the order they first appear in.
export function phasesOf(items: readonly HermesItem[], titles: Readonly<Record<string, string>>, headings = headingsOf(items)): NativePhase[] {
	const byId = new Map(items.map(item => [item.id, item]));
	const topOf = (item: HermesItem) => {
		const seen = new Set<string>();
		let node = item;
		while (node.parent && byId.has(node.parent) && !seen.has(node.parent)) { seen.add(node.id); node = byId.get(node.parent)!; }
		return node;
	};
	const phases: NativePhase[] = [];
	for (const item of items) {
		if (Object.hasOwn(headings, item.id)) continue;
		// An item with no heading above it is under no named phase: "Plan" is a placeholder, apart from a heading of that name.
		const top = topOf(item), unnamed = top === item, name = unnamed ? "Plan" : top.content;
		let phase = phases.find(p => p.name === name && !!p.unnamed === unnamed);
		if (!phase) phases.push(phase = { name, ...(unnamed ? { unnamed } : {}), tasks: [] });
		phase.tasks.push({ content: titles[item.id] ?? item.content, status: (item.status === "cancelled" ? "abandoned" : item.status) as NativeStatus });
	}
	return phases;
}

// The ticket each title names, by title (`core.todo.ticketRefs`).
type Tickets = ReadonlyMap<string, string>;
const COMMON = new Set("the and for with from into onto that this then than when via per its are was not but all any".split(" "));
const significant = (title: string) => new Set((title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(word => !COMMON.has(word)));
// Whether a title that changed under its id still means the same item. A ticket ref is the item's identity; other items are the same
// when the call merges by id, or when the two titles share at least half of their significant words (3 or more letters or digits).
function sameItem(from: string, to: string, merge: boolean, tickets: Tickets): boolean {
	// The same written ref is the same ticket, though a renamed project or a full id reads it otherwise.
	const written = itemPrefix(from);
	if (written && written === itemPrefix(to)) return true;
	const before = tickets.get(from), after = tickets.get(to);
	if (before || after) return !!before && !!after && sameRef(before, after);
	if (merge) return true;
	const a = significant(from), b = significant(to), shared = [...a].filter(word => b.has(word)).length;
	return shared > 0 && shared * 4 >= a.size + b.size;
}

// The titles renamed under an id both lists hold (a missing id, `?`, names no item). A title that still names an item of the new
// list, or that another item held before, is no rename: the list was renumbered, and each title keeps its issue. Neither is a title
// that no longer means the same item: the old one counts as left out. A title the id had before (`retired`) is still that item.
export function renamesOf(previous: Readonly<Record<string, string>>, next: Readonly<Record<string, string>>, merge: boolean, tickets: Tickets, retired: Readonly<Record<string, string>> = {}): (NativeRename & { id: string; to: string })[] {
	const now = new Set(Object.values(next)), before = new Set(Object.values(previous));
	return Object.entries(next).flatMap(([id, to]) => id !== "?" && Object.hasOwn(previous, id) && previous[id] !== to && !now.has(previous[id]) && !before.has(to) && (retired[to] === id || sameItem(previous[id], to, merge, tickets)) ? [{ id, from: previous[id], to }] : []);
}

// When a write gave some id to another item, every plain title it left out: the mirror closes none of their issues. Kata's check refuses
// such a write while an issue is open, so what gets this far was already closed or somebody else's, or Kata could not be read.
export function replacedBy(previous: Readonly<Record<string, string>>, next: Readonly<Record<string, string>>, renames: readonly NativeRename[], tickets: Tickets): string[] {
	const now = new Set(Object.values(next)), renamed = new Set(renames.map(rename => rename.from));
	const left = Object.entries(previous).filter(([, title]) => !now.has(title) && !renamed.has(title));
	return left.some(([id]) => id !== "?" && Object.hasOwn(next, id)) ? left.flatMap(([, title]) => tickets.has(title) ? [] : [title]) : [];
}
