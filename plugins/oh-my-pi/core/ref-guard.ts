// Generated from core/ref-guard.ts; edit there.
import { commandContext, commandSegments, foldDir, foldDirs, isShellTool, links, segmentFolders } from "./shell-lex";
import { projectOf, qualifiedRefs, shortIdOf, wholeRef } from "./refs";

// Kata refs resolve only in the local tracker, so a write or commit that puts one into the repository is refused. This module is the
// pure part: which refs a tool call would add, never ones the text it replaces, or the file it changes, already holds.

// Text a call adds. `files` are the places it goes: undefined means anywhere, and files that lie outside the workspace make it no
// repository content. `old` is the text it replaces; the call's refs are held by that and by what the files already say. `role`: "message" when the
// files are the folder a git message is placed in, not files written. `messageFiles`: files Git reads the message from, each below the folder
// the command runs in.
type Added = { files?: string[]; text: string; old?: string; role?: "message"; messageFiles?: string[] };

const asString = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const fields = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(fields) : [];
const INTERNAL_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

// A patch's rows, per target file. Every row but the headers that name a target is candidate text, with a leading `+`, `-` or space marker
// stripped: whatever a format calls its actions, new text sits in some row. Search text, context and removed rows are in the file already, whose
// refs the caller holds, so counting them is harmless. The format is chosen as omp chooses it, and only its own headers name targets. After a BOM,
// blank rows and any `*** Begin Patch` rows, the first row decides:
// - `[path#tag]`: hashline, whose headers are those rows;
// - `*** Edit File` (a colon, whitespace or the end of the row after it), `*** Find`, or `*** Update File:` when some row, trimmed, is a sloppy action and no row is an
//   `@@` hunk header: sloppy. Its targets are `*** Edit File` rows, which may continue the current file with an empty path or `all`, and the
//   first-row `*** Update File:`; its other `***` rows are text;
// - anything else: apply_patch, with `*** Add|Update|Delete File:` and `*** Move to:` (naming a second place for the file).
// `*** Begin|End Patch` rows at the top level are skipped in every format. A syntax this does not parse is read as apply_patch and may be missed:
// the guard is a hygiene check that lets a call through when it cannot read it.
const HASHLINE = /^\[(.+)#[^#\]]+\]\s*$/, SLOPPY_ACTION = /^\*{3}\s+(?:Find|Replace|Insert|Cut|Paste)\b/i;
const SLOPPY_FILE = /^\s*\*{3}\s+Edit\s+File(?![^\s:])\s*:?(.*)$/i, SLOPPY_FIRST = /^\s*\*{3}\s+Update\s+File(?::(.*)|\s*)$/i;
const APPLY_FILE = /^\s*\*{3}\s+(?:Add|Update|Delete)\s+File:(.*)$/i, MOVE_HEADER = /^\s*\*{3}\s+Move\s+to:\s*(.+?)\s*$/i, ENVELOPE = /^\s*\*{3}\s+(?:Begin|End)\s+Patch\s*$/i;

function patchRows(patch: string): Added[] {
	const lines = patch.replace(/^\uFEFF/, "").split("\n").map(line => line.replace(/\r$/, ""));
	let start = lines.findIndex(line => line.trim());
	while (start >= 0 && /^\s*\*{3}\s+Begin\s+Patch\s*$/i.test(lines[start])) start = lines.findIndex((line, at) => at > start && line.trim());
	const first = start >= 0 ? lines[start] : "";
	const rest = lines.slice(start + 1).map(line => line.trim());
	const sloppy = SLOPPY_FILE.test(first) || /^\*{3}\s+Find\b/i.test(first) || (SLOPPY_FIRST.test(first) && rest.some(row => SLOPPY_ACTION.test(row)) && !rest.some(row => row.startsWith("@@")));
	const format = HASHLINE.test(first) ? "hashline" : sloppy ? "sloppy" : "apply";
	let last = lines.length - 1;
	while (last > 0 && !lines[last].trim()) last--;
	const groups: { files: string[]; rows: string[] }[] = [];
	let group: { files: string[]; rows: string[] } | undefined;
	for (const [at, line] of lines.entries()) {
		const hashline = format === "hashline" && HASHLINE.exec(line);
		const sloppy = format === "sloppy" && (SLOPPY_FILE.exec(line) ?? (at === start ? SLOPPY_FIRST.exec(line) : null));
		const apply = format === "apply" && APPLY_FILE.exec(line);
		if (hashline || sloppy || apply) {
			// Sloppy: an optional path, then an optional ` all`; without a path the patch goes on with the current file.
			let name = hashline ? hashline[1] : sloppy ? (sloppy[1] ?? "").trim().replace(/(?:^|\s)all$/i, "").trim() : apply ? apply[1].trim() : "";
			if (name.startsWith('"')) try { name = JSON.parse(name); } catch { /* as written */ }
			if (name) { group = { files: [name], rows: [] }; groups.push(group); }
			continue;
		}
		const moved = format === "apply" && MOVE_HEADER.exec(line);
		if (moved) { group?.files.push(moved[1]); continue; }
		if (ENVELOPE.test(line) && (!group || at === last)) continue;
		group?.rows.push(/^[-+ ]/.test(line) ? line.slice(1) : line);
	}
	return groups.filter(g => g.rows.length).map(g => ({ files: g.files, text: g.rows.join("\n") }));
}

const addedRows = (diff: string, file: string | undefined): Added => ({ files: file ? [file] : undefined, text: diff.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n") });

// Git global options that take a value, which `git -C dir commit` puts before the subcommand.
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
// Value-taking short flags before `m` consume the rest of a cluster, rather than introducing a message.
const GIT_MESSAGE_OPTIONS = new Map<string, { values: RegExp; trailer?: boolean }>([
  ["commit", { values: /[CctSu]/, trailer: true }], ["merge", { values: /[sXS]/ }],
  ["tag", { values: /[u]/, trailer: true }], ["notes", { values: /[Cc]/ }],
]);

// Where a message file or redirection target `value` lies below `place`: a Windows drive or UNC path is absolute, and a quoted `~` is no home.
const DRIVE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const foldFile = (place: string | null | undefined, word: { value: string; literal?: boolean }) => DRIVE.test(word.value) ? word.value : foldDir(place, word.literal && word.value.startsWith("~") ? `./${word.value}` : word.value);
// A path without `.`, empty and resolvable `..` parts, so that two spellings of one file compare equal.
function sameFile(file: string): string {
	const out: string[] = [];
	for (const part of file.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === ".." && out.length && out.at(-1) !== "..") out.pop(); else out.push(part);
	}
	return (file.startsWith("/") ? "/" : "") + out.join("/");
}
// A stdin path: a hyphen, or what a Linux process reads as its own stdin.
const STDIN = new Set(["-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0", "/proc/thread-self/fd/0"]);
// Another descriptor of this or any process (`/dev/fd/3`, `/proc/self/fd/3`, `/proc/123/fd/3`): never read.
const OTHER_FD = /^\/(?:dev\/fd|proc\/(?:self|thread-self|\d+)\/fd)\/\d+$/;
// The `-F`/`--file` option under its own name: `--fil` and `--file` (`--fi` is also `--fixup`).
const FILE_OPTION = /^--fil(?:e)?$/;

// Messages and trailers supplied to Git, including heredocs and here-strings read from stdin, and the files `-F`/`--file` name. Other words
// such as --author and pathspecs are not messages. `cwd`: the folder the call names to run in, set against `folder`, the session's folder, with `resolve`; a call that names none runs in `folder`.
// A file an earlier command of the same call writes (a redirection, `tee`) is not read: shell file writes are not checked.
function gitMessages(command: string, cwd: string | undefined, folder: string | undefined, resolve: Resolve): Added[] {
	const added: Added[] = [];
	// Where each command runs: the call's folder, moved by a `cd` before it in its own shell, then by `git -C` values in order (absolute replaces, relative appends).
	const segments = commandSegments(command), folders = segmentFolders(segments, cwd === undefined || folder === undefined ? cwd ?? folder : resolve(folder, cwd));
	// The nearest segment before each at its own depth: a substitution's inner segments come after their word's segment, so the one just before may belong to it.
	const { previous } = links(segments);
	// Stdin is the heredoc or here-string of this command, or the heredoc of the command piped into it (`cat <<EOF | git commit -F -`).
	const stdinOf = (index: number) => {
		if (segments[index].bodies.length) return segments[index].bodies;
		const piped = segments[previous[index]];
		return piped && ["|", "|&"].includes(piped.end) ? piped.bodies : [];
	};
	// The files the segment writes: output redirection targets and `tee` operands.
	const written: (Set<string> | undefined)[] = [];
	const writes = (index: number): Set<string> => written[index] ??= (() => {
		const { words, redirects } = segments[index], out = new Set<string>();
		for (const { op, target, literal } of redirects ?? []) {
			if (!op.includes(">") || (op.endsWith("&") && /^(?:\d+|-)$/.test(target))) continue;
			const file = foldFile(folders[index].dir, { value: target, literal });
			if (file != null) out.add(sameFile(file));
		}
		const context = commandContext(words);
		if (context && /(^|\/)tee$/.test(words[context.index]?.value ?? "")) {
			let operands = false;
			for (const word of words.slice(context.index + 1)) {
				if (!operands && word.value === "--") { operands = true; continue; }
				if (!operands && word.value.startsWith("-")) continue;
				const file = foldFile(foldDirs(folders[index].dir, context.directories), word);
				if (file != null) out.add(sameFile(file));
			}
		}
		return out;
	})();
	// Reads `file` for the command at `index` unless an earlier command of the call writes it.
	const source = (index: number, file: string, files: string[]) => {
		const wanted = sameFile(file);
		for (let before = 0; before < index; before++) if (writes(before).has(wanted)) return;
		files.push(file);
	};
	for (const [index, { words, redirects }] of segments.entries()) {
		const context = commandContext(words);
		if (!context) continue;
		let at = context.index;
		if (!/(^|\/)git$/.test(words[at]?.value ?? "")) continue;
		let place = foldDirs(folders[index].dir, context.directories);
		for (at++; at < words.length && words[at].value.startsWith("-"); at += GIT_VALUE_OPTIONS.has(words[at].value) ? 2 : 1) if (words[at].value === "-C" && words[at + 1]) place = foldDir(place, words[at + 1].value);
		const subcommand = words[at]?.value, options = GIT_MESSAGE_OPTIONS.get(subcommand);
		if (!options) continue;
		if (subcommand === "notes") {
			for (at++; words[at]?.value.startsWith("-"); at += words[at].value === "--ref" ? 2 : 1) { /* notes options precede its action */ }
			if (!["add", "append"].includes(words[at]?.value)) continue;
		}
		const rest = words.slice(at + 1), parts: string[] = [], messageFiles: string[] = [], named: { value: string; literal?: boolean }[] = [];
		for (let n = 0; n < rest.length; n++) {
			const word = rest[n].value;
			if (word === "--") break;
			if (subcommand === "commit" && word === "--author") { n++; continue; }
			const cluster = /^-([a-zA-Z]*?)([mF])([\s\S]*)$/.exec(word);
			const long = /^(--[a-z-]+)(?:=([\s\S]*))?$/.exec(word);
			const flag = cluster && !options.values.test(cluster[1]) ? cluster[2] : long && FILE_OPTION.test(long[1]) ? "--file" : long?.[1];
			if (flag !== "m" && flag !== "F" && flag !== "--message" && flag !== "--file" && !(flag === "--trailer" && options.trailer)) continue;
			const attached = cluster ? cluster[3] || undefined : long?.[2];
			const value = attached ?? rest[++n]?.value;
			if (value === undefined) continue;
			// Only a word-initial `~` is home: after `-F` or `--file=` it is a folder name.
			if (flag === "F" || flag === "--file") named.push({ value, literal: attached !== undefined || rest[n].literal });
			else parts.push(value);
		}
		// Git takes the last `-F` of a commit or tag; `git merge` and `git notes add` join them all.
		for (const file of subcommand === "commit" || subcommand === "tag" ? named.slice(-1) : named) {
			// `git merge -F -` names a file called `-`.
			if (STDIN.has(file.value) && !(subcommand === "merge" && file.value === "-")) {
				const input = redirects?.filter(redirect => redirect.op === "<" && (redirect.fd === "" || redirect.fd === "0")).at(-1);
				const from = input && foldFile(folders[index].dir, { value: input.target, literal: input.literal });
				if (from != null) source(index, from, messageFiles);
				else if (!input) parts.push(...stdinOf(index));
			} else if (!OTHER_FD.test(file.value)) { const from = foldFile(place, file); if (from != null) source(index, from, messageFiles); }
		}
		added.push({ files: place == null ? undefined : [place], text: parts.join("\n"), role: "message", messageFiles });
	}
	return added;
}

// Where `dir` lies when set against the folder `base`, by the host's path rules.
export type Resolve = (base: string, dir: string) => string;
const joinFolder: Resolve = (base, dir) => foldDir(base, dir) as string;

function addedBy(tool: string, input: unknown, folder: string | undefined, resolve: Resolve): Added[] {
	const call = fields(input), file = asString(call.path) ?? asString(call.file_path) ?? asString(call.notebook_path);
	const files = file ? [file] : undefined;
	const whole = (value: unknown): Added[] => typeof value === "string" ? [{ files, text: value }] : [];
	// A replacement: its new text, and the text it replaces (any of the spellings the hosts use).
	const replaced = (edit: Record<string, unknown>): Added[] => {
		const added = asString(edit.newText) ?? asString(edit.new_string) ?? asString(edit.newString) ?? asString(edit.new_text) ?? asString(edit.new_str);
		return added === undefined ? [] : [{ files, text: added, old: asString(edit.oldText) ?? asString(edit.old_string) ?? asString(edit.oldString) ?? asString(edit.old_text) ?? asString(edit.old_str) }];
	};
	if (isShellTool(tool)) return typeof call.command === "string" ? gitMessages(call.command, asString(call.cwd) || asString(call.workdir), folder, resolve) : [];
	switch (tool.toLowerCase()) {
		case "write": return whole(call.content);
		case "edit": case "multiedit": case "str_replace_editor": {
			const added = [...asString(call.input) ? patchRows(call.input as string) : [], ...whole(call.file_text), ...whole(call.insert_text), ...replaced(call)];
			for (const edit of records(call.edits)) {
				added.push(...replaced(edit));
				const diff = asString(edit.diff);
				// A created file's diff is its whole body; any other diff marks what it adds with `+`.
				if (diff !== undefined) added.push(edit.op === "create" ? { files, text: diff } : addedRows(diff, file));
			}
			return added;
		}
		case "notebookedit": return whole(call.new_source);
		case "apply_patch": case "patch": return [call.input, call.patchText, call.patch].flatMap(patch => typeof patch === "string" ? patchRows(patch) : []);
		case "ast_edit": {
			const paths = (Array.isArray(call.paths) ? call.paths : [call.paths ?? call.path]).filter((p): p is string => typeof p === "string");
			return records(call.ops).flatMap(op => typeof op.out === "string" ? [{ files: paths.length ? paths : ["."], text: op.out }] : []);
		}
		default: return [];
	}
}

// The files a write tool's call changes, as the call names them (relative ones against the session's folder); none for a shell call or any other tool.
export function writtenFiles(tool: string, input: unknown): string[] {
	if (isShellTool(tool)) return [];
	return [...new Set(addedBy(tool, input, undefined, joinFolder).flatMap(added => added.files ?? []).filter(file => !INTERNAL_URL.test(file)))];
}

export interface RefGuardCall {
	// The session's folder: where a shell command runs when the call names no folder, and what a relative message file is read from.
	folder?: string;
	// A folder the call names, set against another by the host's path rules (drive letters and UNC paths included); by default `/` rules.
	resolve?: Resolve;
	tool: string;
	input: unknown;
	// The canonical path of a file or folder as the call wrote it, when it lies in the session's workspace; undefined outside it, and for a
	// file inside a `.git` directory, which is not repository content. `role: "message"`: the path is where a git message is placed, so a `.git` one still counts.
	locate(file: string, role?: "message"): Promise<string | undefined>;
	// A file's current text, by the canonical path `locate` gave; rejects when it cannot be read, which counts as empty.
	read(file: string): Promise<string>;
	// A message file's text, as `messageFiles` names it (below `folder`, or starting with `~`): empty unless it is a regular file of at most `LIMITS.messageFileBytes`
	// (never a device or pipe, opened without blocking); rejects when it cannot be read, which counts as empty.
	message(file: string): Promise<string>;
	// The qualified refs the session knows; a bare short id counts when it is the id of one of these. Asked only when the call adds text (message
	// files read first, an empty or unreadable one adds none), so a host that has to wait for them (a delegate on another thread) never does for a call that adds none.
	known(): Promise<ReadonlySet<string>>;
	projects?(): Promise<Iterable<string>>;
}

// The known refs `body` names: a qualified ref of a known project (`README.md#tasks` and a hashline tag look the same but name none),
// or a known short id on its own (the `namedTasks` boundary).
function refsIn(body: string, projects: ReadonlySet<string>, shortIds: readonly string[]): string[] {
	const found = qualifiedRefs(body, projects);
	for (const id of shortIds) if (wholeRef(id).test(body)) found.push(id);
	return found;
}

// The refs a call would add to repository content, in order of appearance; empty when it adds none. Files outside the workspace, files
// inside a `.git` directory and internal URLs are not repository content.
export async function offendingRefs(call: RefGuardCall): Promise<string[]> {
	const adds = (await Promise.all(addedBy(call.tool, call.input, call.folder, call.resolve ?? joinFolder).map(async added => {
		// A message file that cannot be read adds nothing.
		const fromFiles = await Promise.all((added.messageFiles ?? []).map(file => call.message(file).catch(() => "")));
		return { ...added, text: [added.text, ...fromFiles].filter(Boolean).join("\n") };
	}))).filter(added => added.text);
	if (!adds.length) return [];
	const known = [...await call.known()];
	const shortIds = [...new Set(known.map(shortIdOf))];
	const projects = new Set(known.filter(ref => ref.includes("#")).map(ref => projectOf(ref)));
	for (const project of await call.projects?.() ?? []) projects.add(project);
	if (!shortIds.length && !projects.size) return [];
	const found = new Set<string>();
	for (const added of adds) {
		const candidates = refsIn(added.text, projects, shortIds);
		if (!candidates.length) continue;
		const located: string[] = [];
		if (added.files) {
			for (const file of added.files.filter(name => !INTERNAL_URL.test(name))) { const place = await call.locate(file, added.role); if (place) located.push(place); }
			if (!located.length) continue;
		}
		// Held: what the call replaces and what the files it changes already say.
		const before = [added.old ?? "", ...await Promise.all(located.map(file => call.read(file).catch(() => "")))].join("\n");
		const held = new Set(refsIn(before, projects, shortIds));
		for (const ref of candidates) if (!held.has(ref)) found.add(ref);
	}
	return [...found];
}
