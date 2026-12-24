import path from "node:path";
import type { GuardCall, GuardChange } from "../core/ref-guard";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// The folder a `bash` call names: its `workdir`, set against `here`, the folder dsh has the session in now.
export function shellFolder(input: unknown, here: string): string | undefined {
	const workdir = text((input as { workdir?: unknown } | null | undefined)?.workdir);
	return workdir === undefined ? undefined : path.resolve(here, workdir);
}

// `folder`: the one a `bash` call names (`shellFolder`).
export function guardCall(tool: string, input: unknown, folder?: string): GuardCall | undefined {
	const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const file = text(args.path) ?? text(args.file_path);
	switch (tool) {
		case "bash": return typeof args.command === "string" ? { shell: { command: args.command, cwd: folder } } : undefined;
		case "write": return typeof args.content === "string" ? { changes: [{ file, text: args.content }] } : undefined;
		case "edit": return typeof args.new_string === "string" ? { changes: [{ file, text: args.new_string, old: text(args.old_string) }] } : undefined;
		case "str_replace_editor": {
			const added: GuardChange[] = [text(args.file_text), text(args.insert_text)].flatMap(whole => whole === undefined ? [] : [{ file, text: whole }]);
			if (typeof args.new_str === "string") added.push({ file, text: args.new_str, old: text(args.old_str) });
			return { changes: added };
		}
		default: return undefined;
	}
}
