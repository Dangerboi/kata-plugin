// Generated from core/todo-tool.ts; edit there.
// The `todo` tool as a host lists it: its ops, the `/todo` subcommands, its input schema and the check of an input against it.
import { isRecord } from "./status";
import { listAndItemsLine, TODO_PARAMS } from "./wording";

export const TODO_OPS = ["init", "start", "done", "rm", "drop", "block", "unblock", "append", "step", "tick", "view"] as const;
export const TODO_COMMANDS = ["start", "done", "drop", "rm", "append", "block", "unblock", "takeover", "ref", "workspace"] as const;
// The subcommands that act on the session's plan as a whole, not on a task.
export const PLAN_COMMANDS = ["ref", "workspace"] as const;
export const TODO_COMMAND_HELP: Record<(typeof TODO_COMMANDS)[number], string> = {
	start: "Mark a task in progress",
	done: "Mark a task done, closing its issue with your attestation as the evidence",
	drop: "Drop a task and close its issue as wontfix",
	rm: "Remove a task and close its issue as wontfix",
	append: "Add a task to the plan",
	block: "Mark a task blocked: [task] [-- reason]",
	unblock: "Put a blocked task back to pending",
	takeover: "Take over a task another session started",
	ref: "Make a Kata issue this plan's parent (only for the session's first plan)",
	workspace: "Plan in the Kata project a folder's .kata.toml names (only for the session's first plan)",
};
// The `/todo` subcommands a native host routes to `todo.command`; its own `/todo` handles the rest.
export const NATIVE_TODO_COMMANDS = ["takeover", "ref", "workspace"] as const;

const strings = (description?: string) => ({ type: "array", items: { type: "string" }, ...(description ? { description } : {}) });
/** The `todo` tool's input as one JSON Schema object; every host that takes ops passes it on as it is. */
export const TODO_SCHEMA = {
	type: "object",
	properties: {
		op: { type: "string", enum: [...TODO_OPS] },
		list: {
			type: "array",
			description: TODO_PARAMS.list,
			items: { type: "object", properties: { phase: { type: "string" }, items: { ...strings(), minItems: 1 } }, required: ["phase", "items"] },
		},
		task: { type: "string", description: TODO_PARAMS.task },
		phase: { type: "string" },
		items: strings(TODO_PARAMS.items),
		reason: { type: "string", description: TODO_PARAMS.reason },
		ref: { type: "string", description: TODO_PARAMS.ref },
		workspace: { type: "string", description: TODO_PARAMS.workspace },
		replace: { type: "boolean", description: TODO_PARAMS.replace },
		takeover: { type: "boolean", description: TODO_PARAMS.takeover },
		message: { type: "string", description: TODO_PARAMS.message },
		body: { type: "string", description: TODO_PARAMS.body },
		evidence: strings(TODO_PARAMS.evidence),
	},
	required: ["op"],
};

export type Shape = { type: string; description?: string; enum?: readonly unknown[]; minItems?: number; items?: Shape; required?: readonly string[]; properties?: Record<string, Shape> };
const typeName = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "an array" : typeof value === "object" ? "an object" : `a ${typeof value}`;

/** The first place `value` breaks `schema` (the subset of JSON Schema a tool of this plugin uses: type, enum, items, properties, required), worded for the model; undefined when it fits. `root`: what the whole input is called. */
export function schemaProblem(value: unknown, schema: Shape, path = "", root = "todo input"): string | undefined {
	const name = path || root;
	const isObject = isRecord(value);
	const typeOk = schema.type === "array" ? Array.isArray(value) : schema.type === "object" ? isObject : typeof value === schema.type;
	if (!typeOk) return `${name} must be ${/^[aeiou]/.test(schema.type) ? "an" : "a"} ${schema.type}, not ${typeName(value)}.`;
	if (schema.enum && !schema.enum.includes(value)) return `${name} must be one of ${schema.enum.join(", ")}.`;
	if (Array.isArray(value)) {
		if (schema.minItems && value.length < schema.minItems) return `${name} needs at least ${schema.minItems} item${schema.minItems > 1 ? "s" : ""}.`;
		for (const [i, item] of value.entries()) {
			const problem = schema.items && schemaProblem(item, schema.items, `${path}[${i}]`);
			if (problem) return problem;
		}
	}
	if (isObject) {
		const fields = value as Record<string, unknown>;
		for (const key of schema.required ?? []) if (fields[key] === undefined) return `${path ? `${path}.` : ""}${key} is required.`;
		for (const [key, sub] of Object.entries(schema.properties ?? {})) {
			if (fields[key] === undefined) continue;
			const problem = schemaProblem(fields[key], sub, `${path ? `${path}.` : ""}${key}`);
			if (problem) return problem;
		}
	}
	return undefined;
}

/** What refuses a `todo` input before anything runs: the tool's input is checked here for every host, as some pass a plugin tool's input on unchecked. Undefined when it fits. */
export function todoInputProblem(input: unknown): string | undefined {
	const problem = schemaProblem(input, TODO_SCHEMA);
	if (problem) return `${problem} Nothing changed; send it as the tool schema describes.`;
	// Neither wins: an init or append that fills both is refused, an empty one counts as absent.
	const { op, list, items } = input as { op: string; list?: unknown[]; items?: unknown[] };
	return (op === "init" || op === "append") && list?.length && items?.length ? listAndItemsLine(op) : undefined;
}
