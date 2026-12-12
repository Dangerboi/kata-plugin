import { readFileSync } from "node:fs";
import path from "node:path";
import { HERMES_VERSION } from "../../scripts/hermes-version";

// What the pinned Hermes (`HERMES_VERSION`) passed its plugin hooks, as scripts/hermes-capture.ts recorded it (tests/hermes/fixtures/README.md).
const DIR = path.join(import.meta.dir, "fixtures", HERMES_VERSION);
type Call = { hook: string; kwargs: Record<string, unknown> };
const cache = new Map<string, Call[]>();
const calls = (scenario: string): Call[] => {
	let known = cache.get(scenario);
	if (!known) cache.set(scenario, known = readFileSync(path.join(DIR, `${scenario}.jsonl`), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)));
	return known;
};

/** The kwargs of the `index`th `hook` call of `scenario` (counting only calls `where` accepts), with `overrides` merged in. */
export function fixture(scenario: string, hook: string, index = 0, overrides: Record<string, unknown> = {}, where: (kwargs: Record<string, unknown>) => boolean = () => true): Record<string, unknown> {
	const found = calls(scenario).filter(call => call.hook === hook && where(call.kwargs))[index];
	if (!found) throw new Error(`${scenario} has no ${hook} call #${index}`);
	return { ...structuredClone(found.kwargs), ...overrides };
}

export type TodoItem = { id: string; content: string; status: string; parent?: string };
type Write = { todos?: Array<Partial<TodoItem>>; merge?: boolean };

/** What Hermes's todo_list keeps after a plain write: a replacement, or a merge by id. Written from the captured calls in fixtures/1.0.2/todo.jsonl (hermes-todo.test.ts checks it against them), not from the sidecar's reading of a write. */
export function hermesTodo(items: TodoItem[], args: Write): TodoItem[] {
	if (!args.todos) return items;
	const made = (todo: Partial<TodoItem>): TodoItem => ({ id: String(todo.id), content: todo.content ?? "", status: todo.status ?? "pending", ...todo.parent ? { parent: todo.parent } : {} });
	if (!args.merge) return args.todos.map(made);
	const next = items.map(item => ({ ...item }));
	for (const todo of args.todos) {
		const held = next.find(item => item.id === String(todo.id));
		if (held) Object.assign(held, todo, { id: held.id });
		else next.push(made(todo));
	}
	return next;
}
