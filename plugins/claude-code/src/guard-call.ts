import type { GuardCall, GuardChange } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// Claude Code's `Bash`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls (the event's own fields) in the core's one call shape.
export function guardCall(tool: string, input: Record<string, unknown>): GuardCall | undefined {
	const file = text(input.file_path) ?? text(input.notebook_path);
	switch (tool) {
		case "Bash": return typeof input.command === "string" ? { shell: { command: input.command } } : undefined;
		case "Write": return typeof input.content === "string" ? { changes: [{ file, text: input.content }] } : undefined;
		case "Edit": return typeof input.new_string === "string" ? { changes: [{ file, text: input.new_string, old: text(input.old_string) }] } : undefined;
		case "MultiEdit": {
			const changes: GuardChange[] = (Array.isArray(input.edits) ? input.edits : []).flatMap((edit: Record<string, unknown> | null) => typeof edit?.new_string === "string" ? [{ file, text: edit.new_string, old: text(edit.old_string) }] : []);
			return { changes };
		}
		case "NotebookEdit": return typeof input.new_source === "string" ? { changes: [{ file, text: input.new_source }] } : undefined;
		default: return undefined;
	}
}
