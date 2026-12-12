import type { GuardCall, GuardChange } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// The tools `guardCall` maps; the hook's matcher is built from this list, so a tool added to the switch below is guarded only once it is here.
export const GUARDED = ["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit"] as const;
export type GuardedTool = (typeof GUARDED)[number];

export function guardCall(tool: string, input: Record<string, unknown>): GuardCall | undefined {
	const file = text(input.file_path) ?? text(input.notebook_path);
	switch (tool as GuardedTool) {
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
