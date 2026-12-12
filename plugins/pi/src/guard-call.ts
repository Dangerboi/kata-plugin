import type { GuardCall, GuardChange } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// pi's `bash`, `write` and `edit` calls in the core's one call shape; any other tool adds no text to a file.
export function guardCall(tool: string, input: unknown): GuardCall | undefined {
	const call = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const file = text(call.path);
	switch (tool) {
		case "bash": return typeof call.command === "string" ? { shell: { command: call.command, cwd: text(call.cwd) } } : undefined;
		case "write": return typeof call.content === "string" ? { changes: [{ file, text: call.content }] } : undefined;
		case "edit": {
			const changes: GuardChange[] = [];
			for (const edit of [call, ...(Array.isArray(call.edits) ? call.edits : [])]) {
				const added = text(edit?.newText);
				if (added !== undefined) changes.push({ file, text: added, old: text(edit.oldText) });
			}
			return { changes };
		}
		default: return undefined;
	}
}
