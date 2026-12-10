// Generated from core/kata-toml.ts; edit there.
import type { Platform } from "./platform";
import type { Where } from "./shell";

// The project a `.kata.toml` names, when it is one Kata reads (`version = 1` before its first table, a quoted `[project] name`,
// or, when the name is missing or blank, the last `/`- or `:`-separated segment of the legacy `identity`, as Kata's ReadProjectConfig does).
export function projectOfToml(text: string): string | undefined {
	const version = /^[ \t]*version\s*=\s*1\s*(?:#.*)?$/m.test(text.split(/^[ \t]*\[/m, 1)[0]);
	const section = /^[ \t]*\[project\][ \t]*(?:#.*)?$(?:\r?\n)([\s\S]*?)(?=^[ \t]*\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
	const name = tomlString(section, "name");
	const identity = tomlString(section, "identity");
	// Kata fails to decode the whole file when either value is malformed. It reads a multi-line string, which this reader
	// doesn't: such a name leaves the project unknown, and such an identity only when there is no name.
	if (name === null || identity === null || name === MULTILINE) return undefined;
	// Kata's ReadProjectConfig trims (Go's TrimSpace), then checks ValidateProjectName: non-empty, and only printable characters
	// (Go's IsPrint: letters, marks, numbers, punctuation, symbols and the ASCII space, so no control or format character and no other space).
	const own = (name ?? "").replace(GO_SPACE_EDGES, "");
	if (!own && identity === MULTILINE) return undefined;
	const legacy = typeof identity === "string" ? identity.replace(GO_SPACE_EDGES, "") : "";
	const project = own || (legacy && lastSegment(legacy));
	return version && project.replace(GO_SPACE_EDGES, "") !== "" && /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u.test(project) ? project : undefined;
}

// The text after the last `/` or `:` of an identity, or all of it when it has neither; not trimmed again.
const lastSegment = (identity: string) => identity.slice(Math.max(identity.lastIndexOf("/"), identity.lastIndexOf(":")) + 1);

const MULTILINE = Symbol("multi-line string");

// The string a `[project]` key holds: undefined when the section has no such key, null when it has one that is not a TOML string,
// MULTILINE when it opens a multi-line string.
function tomlString(section: string, key: "name" | "identity"): string | null | undefined | typeof MULTILINE {
	// Up to the line's end only: a raw U+2028 or U+2029 inside a string is a character of it, where `.` would stop.
	const line = new RegExp(`^[ \\t]*${key}\\s*=([^\\r\\n]*)`, "m").exec(section);
	if (!line) return undefined;
	if (/^\s*("""|''')/.test(line[1])) return MULTILINE;
	const match = /^\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'([^'\r\n]*)')\s*(?:#[^\r\n]*)?$/.exec(line[1]);
	if (!match) return null;
	// A basic (double-quoted) string holds TOML escapes; a literal (single-quoted) one holds none.
	return match[1] === undefined ? match[2] : unescapeToml(match[1]) ?? null;
}

// Go's unicode.IsSpace at either end of a string, as strings.TrimSpace removes it (JS's trim differs: it removes U+FEFF and keeps U+0085).
const GO_SPACE_EDGES = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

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

const TOML_ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };
// The text of a TOML basic string: \xHH, \uXXXX, \UXXXXXXXX and the one-letter escapes; an escape TOML does not define leaves the text unreadable.
function unescapeToml(text: string): string | undefined {
	let bad = false;
	const out = text.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(.))/gs, (_, x2, u4, u8, one) => {
		const code = x2 ?? u4 ?? u8;
		if (code !== undefined) { const point = parseInt(code, 16); if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) bad = true; else return String.fromCodePoint(point); }
		else if (one in TOML_ESCAPES) return TOML_ESCAPES[one];
		else bad = true;
		return "";
	});
	return bad ? undefined : out;
}
