import type { GuardCall, GuardChange } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : [];

// omp's `bash`, `write`, `edit` (replace, patch, hashline, apply_patch and sloppy modes), `apply_patch` and `ast_edit` calls in the core's one call
// shape; any other tool adds no text to a file.
export function guardCall(tool: string, input: unknown): GuardCall | undefined {
	const call = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const file = text(call.path);
	switch (tool) {
		case "bash": return typeof call.command === "string" ? { shell: { command: call.command, cwd: text(call.cwd) } } : undefined;
		case "write": return typeof call.content === "string" ? { changes: [{ file, text: call.content }] } : undefined;
		case "edit": {
			const changes: GuardChange[] = [];
			if (typeof call.input === "string") changes.push({ patch: call.input });
			for (const edit of [call, ...records(call.edits)]) {
				const added = text(edit.newText) ?? text(edit.new_text) ?? text(edit.new_string);
				if (added !== undefined) changes.push({ file, text: added, old: text(edit.oldText) ?? text(edit.old_text) ?? text(edit.old_string) });
				const diff = text(edit.diff);
				// A created file's diff is its whole body; any other diff marks what it adds with `+`.
				if (diff !== undefined) changes.push(edit.op === "create" ? { file, text: diff } : { file, diff });
			}
			return { changes };
		}
		case "apply_patch": return { changes: [call.input, call.patchText, call.patch].flatMap(patch => typeof patch === "string" ? [{ patch }] : []) };
		case "ast_edit": {
			const paths = (Array.isArray(call.paths) ? call.paths : [call.paths ?? call.path]).filter((place): place is string => typeof place === "string");
			return { changes: records(call.ops).flatMap(op => typeof op.out === "string" ? [{ file: paths.length ? paths : ["."], text: op.out, below: true as const }] : []) };
		}
		default: return undefined;
	}
}
