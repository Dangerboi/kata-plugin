import type { GuardCall } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// OpenCode's `shell`, `write`, `edit`, `patch` and `apply_patch` calls in the core's one call shape; any other tool adds no text to a file.
export function guardCall(tool: string, input: unknown): GuardCall | undefined {
	const call = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const file = text(call.filePath);
	switch (tool) {
		case "shell": return typeof call.command === "string" ? { shell: { command: call.command, cwd: text(call.cwd) || text(call.workdir) } } : undefined;
		case "write": return typeof call.content === "string" ? { changes: [{ file, text: call.content }] } : undefined;
		case "edit": return typeof call.newString === "string" ? { changes: [{ file, text: call.newString, old: text(call.oldString) }] } : undefined;
		case "patch": case "apply_patch": return { changes: [call.patchText, call.patch, call.input].flatMap(patch => typeof patch === "string" ? [{ patch }] : []) };
		default: return undefined;
	}
}
