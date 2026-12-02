// Generated from core/kata-toml.ts; edit there.
import type { Platform } from "./platform";
import type { Where } from "./shell";

// The project a `.kata.toml` names, when it is one Kata reads (`version = 1` before its first table, a quoted `[project] name`).
export function projectOfToml(text: string): string | undefined {
	const version = /^[ \t]*version\s*=\s*1\s*(?:#.*)?$/m.test(text.split(/^[ \t]*\[/m, 1)[0]);
	const section = /^[ \t]*\[project\][ \t]*(?:#.*)?$(?:\r?\n)([\s\S]*?)(?=^[ \t]*\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
	const match = /^[ \t]*name\s*=\s*(["'])([A-Za-z0-9_][\w.-]*)\1\s*(?:#.*)?$/m.exec(section);
	return version ? match?.[2] : undefined;
}

// The `.kata.toml` Kata reads for a folder: the nearest one above it, up to the git root, found without starting the daemon.
export async function readKataToml(host: Pick<Platform, "path" | "readFile" | "realpath">, origin: string): Promise<string | undefined> {
	const { path } = host;
	let dir = origin;
	for (;;) {
		try { return await host.readFile(path.join(dir, ".kata.toml")); } catch { /* no config here */ }
		try { await host.realpath(path.join(dir, ".git")); return undefined; } catch { /* keep walking */ }
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

// A delegate call's folder context: the projects named by the `.kata.toml` of each folder `command`'s Kata calls run in, read ahead
// so `shell.delegate` can look one up synchronously.
export async function delegateWhere(host: Pick<Platform, "path" | "readFile" | "realpath">, shell: { folders(command: string, cwd: string): string[][] }, command: string, cwd: string): Promise<Where> {
	const found = new Map<string, string | undefined>();
	for (const parts of shell.folders(command, cwd)) {
		const dir = host.path.resolve(...parts);
		if (found.has(dir)) continue;
		const text = await readKataToml(host, dir);
		found.set(dir, text === undefined ? undefined : projectOfToml(text));
	}
	return { cwd, projectAt: parts => found.get(host.path.resolve(...parts)) };
}
