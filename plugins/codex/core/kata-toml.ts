// Generated from core/kata-toml.ts; edit there.
import { WORD_CLASS } from "./refs";
import type { Platform } from "./platform";
import type { Where } from "./shell";

// The project a `.kata.toml` names, when it is one Kata reads (`version = 1` before its first table, a quoted `[project] name`).
export function projectOfToml(text: string): string | undefined {
	const version = /^[ \t]*version\s*=\s*1\s*(?:#.*)?$/m.test(text.split(/^[ \t]*\[/m, 1)[0]);
	const section = /^[ \t]*\[project\][ \t]*(?:#.*)?$(?:\r?\n)([\s\S]*?)(?=^[ \t]*\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
	const match = new RegExp(`^[ \\t]*name\\s*=\\s*(["'])([${WORD_CLASS}][${WORD_CLASS}.-]*)\\1\\s*(?:#.*)?$`, "mu").exec(section);
	return version ? match?.[2] : undefined;
}

// The `.kata.toml` Kata reads for a folder: the nearest one above it, up to the git root, found without starting the daemon.
export async function readKataToml(host: Pick<Platform, "path" | "readFile" | "realpath">, origin: string): Promise<string | undefined> {
	return (await findKataToml(host, origin))?.text;
}

// The same, with the folder that holds it.
export async function findKataToml(host: Pick<Platform, "path" | "readFile" | "realpath">, origin: string): Promise<{ folder: string; text: string } | undefined> {
	const { path } = host;
	let dir = origin;
	for (;;) {
		try { return { folder: dir, text: await host.readFile(path.join(dir, ".kata.toml")) }; } catch { /* no config here */ }
		try { await host.realpath(path.join(dir, ".git")); return undefined; } catch { /* keep walking */ }
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

// A path with a leading `~` pointing at the user's home folder, as the shell expands it; other paths unchanged.
export const expandHome = (host: Pick<Platform, "path" | "home">, dir: string) => host.home && (dir === "~" || dir.startsWith("~/")) ? host.path.join(host.home, dir.slice(1)) : dir;

// A delegate call's folder context: the projects named by the `.kata.toml` of each folder `command`'s Kata calls run in, and of the
// binding's `workspace`, read ahead so `shell.delegate` can look one up synchronously.
export async function delegateWhere(host: Pick<Platform, "path" | "readFile" | "realpath" | "home">, shell: { folders(command: string, cwd: string): string[][] }, command: string, cwd: string, workspace?: string): Promise<Where> {
	const found = new Map<string, string | undefined>();
	const dirOf = (parts: string[]) => host.path.resolve(...parts.map(part => expandHome(host, part)));
	const read = async (dir: string) => {
		if (found.has(dir)) return;
		const text = await readKataToml(host, dir);
		found.set(dir, text === undefined ? undefined : projectOfToml(text));
	};
	for (const parts of shell.folders(command, cwd)) await read(dirOf(parts));
	if (workspace) await read(dirOf([workspace]));
	const within = (dir: string, base: string) => { const rel = host.path.relative(base, dir); return rel === "" || !(rel === ".." || /^\.\.[\\/]/.test(rel) || /^([a-zA-Z]:)?[\\/]/.test(rel)); };
	return { cwd, resolve: dirOf, within, projectAt: parts => found.get(dirOf(parts)), ...(workspace ? { workspaceProject: found.get(dirOf([workspace])) } : {}) };
}
