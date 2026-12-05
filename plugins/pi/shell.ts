// Generated from core/shell.ts; edit there.
import { closeEnv, type Platform } from "./platform";
import type { Binding } from "./model";
import { mcpVerb, type McpVerb } from "./mcp";
import { projectOf, QUALIFIED_REF_ONLY, SHORT_ID_ONLY } from "./refs";
import { ASSIGNMENT, assignedName, commandContext, commandSegments, loneCommand, quote, RESERVED, segmentFolders, type ShellWord } from "./shell-lex";

// Kata invocations inside a bash command, and the rewrite that pins a delegate's to its teammate.

type CommandContext = NonNullable<ReturnType<typeof commandContext>>;
type Invocation = { executable: ShellWord; words: ShellWord[]; assignments: ShellWord[]; directories: string[]; inject: { at: number; raw: boolean }; proven: boolean; dir: string | null | undefined };
type Edit = { start: number; end: number; value: string };
// A delegate call's folder context: where the shell starts, the project the `.kata.toml` of a folder (the parts `folders` gives) names, and
// the project the binding's own workspace names (the lead's folder, which keeps the pin when the binding is a ticket of another project).
export type Where = { cwd: string; projectAt: (folder: string[]) => string | undefined; workspaceProject?: string; resolve: (folder: string[]) => string; within: (dir: string, base: string) => boolean };
type Transcript = { env: Pick<Platform["env"], "get">; agent: string; id: string | undefined };

export const VALUE_OPTIONS = new Set(["--body", "--body-file", "--message", "-m", "--comment", "--evidence", "--test", "--commit", "--pr", "--reviewed", "--reason", "--idempotency-key", "--parent", "--related", "--blocked-by", "--blocks", "--meta", "--owner", "--label", "--priority", "--if-match", "--if-value", "--if-from", "--workspace", "--project", "--teammate", "--as", "--for", "--format", "--daemon", "--title", "--ttl", "--since", "--kind", "--thread", "--until", "--reply", "--refute", "--supersede", "--re", "--to", "--repeat", "--timezone", "--confirm", "--expect-owner", "--docbank", "--duplicate-of", "--superseded-by", "--refs-from", "--poll-interval", "--timeout", "--connector", "--external", "--use", "--adopt", "--version", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "-o", "--output"]);
export function shellOptions(words: ShellWord[]) {
	const options = new Map<string, ShellWord[]>(), occurrences = new Map<string, ShellWord[][]>(), args: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word.value === "--") { args.push(...words.slice(i + 1).map(w => w.value)); break; }
		const flag = word.value.split("=")[0];
		if (word.value.startsWith("-")) {
			if (VALUE_OPTIONS.has(flag) && !word.value.includes("=") && words[i + 1]) options.set(flag, [word, words[++i]]);
			else options.set(flag, [word]);
			occurrences.set(flag, [...(occurrences.get(flag) || []), options.get(flag)!]);
		} else args.push(word.value);
	}
	const value = (key: string) => { const pair = options.get(key); return pair?.[1]?.value ?? pair?.[0]?.value.slice(key.length + 1); };
	return { options, occurrences, args, value };
}

// Ref-bearing operands and options, as named by Kata's command forms.
export const REF_AFTER: Record<string, "one" | "all" | "move"> = Object.fromEntries([
	..."assign unassign claim close comment delete edit notify deadline schedule purge restore reopen status show".split(" ").map(key => [key, "one"]),
	["wait", "all"], ["move", "move"], ["comment edit", "one"],
	..."add rm".split(" ").map(op => [`label ${op}`, "one"]),
	..."get set unset".split(" ").map(op => [`meta ${op}`, "one"]),
	..."bind show reconcile pause resume resolve-field resolve-comment unbind".split(" ").map(op => [`bridge ${op}`, "one"]),
	..."acquire renew release force-release steal".split(" ").map(op => [`federation lease ${op}`, "one"]),
	..."link add get rm ls".split(" ").map(op => [`docbank attachments ${op}`, "one"]),
]);
const REF_OPTIONS = ["--parent", "--related", "--blocked-by", "--blocks", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "--duplicate-of", "--superseded-by"];
// The options a held close does not keep: Kata's global ones (the plugin pins them again), and the revision guard and idempotency key a retry sets itself.
const UNHELD_OPTIONS = new Set(["--teammate", "--workspace", "--project", "--as", "--daemon", "--format", "--json", "--agent", "-q", "--quiet", "--if-match", "--idempotency-key"]);

export function callRefs(words: ShellWord[]): string[] {
	const refs = new Set<string>();
	const add = (value: string, qualifiedOnly = false) => { for (const part of value.split(",")) { const ref = part.trim(); if (QUALIFIED_REF_ONLY.test(ref) || (!qualifiedOnly && SHORT_ID_ONLY.test(ref))) refs.add(ref); } };
	for (const word of words) add(word.value.replace(/^--[^=]+=([^]*)$/, "$1"), true);
	const parsed = shellOptions(words);
	for (const option of REF_OPTIONS) for (const pair of parsed.occurrences.get(option) ?? []) add(pair[1]?.value ?? pair[0].value.slice(option.length + 1));
	const key = Object.keys(REF_AFTER).sort((a, b) => b.length - a.length).find(key => key.split(" ").every((part, index) => parsed.args[index] === part));
	if (key) { const operands = parsed.args.slice(key.split(" ").length), arity = REF_AFTER[key]; for (const value of arity === "one" ? operands.slice(0, 1) : arity === "move" ? operands.slice(0, -1) : operands) add(value); }
	return [...refs];
}

// A Kata call's facts. `folder`: the parts the folder the call runs in resolves from (the call's cwd, the directories its prefix
// commands set, and `--workspace`), or undefined when a `cd` left it unknown. `project`: an explicit `--project`. `target`: the issue
// a `claim`, or a `meta set work.attention ok`, names. `closes`: the issue a `close` names. `as`: the call passes `--as`.
export type KataCall = { kind: string | undefined; refs: string[]; target: string | undefined; project: string | undefined; folder: string[] | undefined; proven: boolean; as: boolean; closes: string | undefined };

// Applies edits from the end, so offsets stay valid. A removed range can hold a Kata call of its own; that call's edits go with the text they would change.
function splice(command: string, edits: readonly Edit[]): string {
	const cuts = edits.filter(edit => edit.end > edit.start);
	const kept = edits.filter(edit => !cuts.some(cut => cut !== edit && cut.start <= edit.start && edit.start < cut.end && edit.end <= cut.end));
	for (const edit of kept.sort((a, b) => b.start - a.start)) command = command.slice(0, edit.start) + edit.value + command.slice(edit.end);
	return command;
}

// Each command of `command` as its words and where it starts (`commandContext`), the folder it runs in, and whether its success is
// proven by the command's: it is last in its chain, or only `&&` follows it, and no `|`, `||` or `!` comes before it.
// `true` after `;` or `||` hides the exit status, so `bun test; true` proves nothing about the test.
export type ProvenSegment = { words: ShellWord[]; context: CommandContext; proven: boolean; dir: string | null | undefined };
export function provenSegments(command: string, callFolder?: string): ProvenSegment[] {
	const segments = commandSegments(command);
	const places = segmentFolders(segments, callFolder);
	const suffix: boolean[] = [];
	let next: boolean | undefined;
	for (let index = segments.length - 1; index >= 0; index--) {
		const part = segments[index];
		if (part.depth > 0) continue;
		if (next === undefined && !part.words.length && !part.holdsRedirection && ["", ";", "\n"].includes(part.end)) continue;
		next = part.end === "(" ? next ?? true : next === undefined ? ["", ";", "\n"].includes(part.end) : part.end === "&&" && next;
		suffix[index] = next;
	}
	const found: ProvenSegment[] = [];
	for (let index = 0; index < segments.length; index++) {
		const { words, depth } = segments[index];
		const context = commandContext(words);
		if (!context) continue;
		const { dir, before } = places[index];
		const proven = !depth && !["||", "|", "|&"].includes(before)
			&& !words.slice(0, context.index).some(w => w.value === "!") && suffix[index];
		found.push({ words, context, proven: !!proven, dir });
	}
	return found;
}

// The variables Kata reads for who a call is attributed to and whose inbox it reads; a delegate's plugin sets them, so a delegate may not.
const IDENTITY_VARS = new Set(["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"]);
const FOLDER_COMMANDS = new Set(["init", "doctor"]);
const OWN_STORE = new Set(["KATA_HOME", "KATA_SERVER", "KATA_DSN"]);
// Prefixes that start a program: the builtin is no program, so behind one of these `mcp__kata_<verb>` is not found.
const PROGRAM_PREFIXES = new Set(["env", "/usr/bin/env", "nohup", "exec", "timeout"]);
const SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
// The variables Kata takes its actor from, in its order.
const ACTOR_VARS = new Set(["KATA_AUTHOR", "USER"]);

// Whether `command` may change the variables Kata takes its actor from, judged at each segment's command position: it assigns one (as a
// prefix word, behind `env` or a setter builtin, or in an assignment-only segment), clears variables (`env` with an option, `unset`) or
// sources a file. A `.` or `unset` that is only an argument (`git add .`) does not count.
export function movesActor(command: string): boolean {
	const actorAssignment = (word: ShellWord) => ASSIGNMENT.test(word.value) && ACTOR_VARS.has(assignedName(word.value));
	return commandSegments(command).some(({ words }) => {
		const context = commandContext(words);
		if (!context) return words.some(actorAssignment);
		const head = words.slice(0, context.index), verb = words[context.index].value;
		return context.assignments.some(actorAssignment)
			|| head.some((word, i) => (word.value === "env" || word.value === "/usr/bin/env") && head[i + 1]?.value.startsWith("-") === true)
			|| verb === "unset" || verb === "source" || verb === "."
			|| (SETTERS.has(verb) && words.slice(context.index + 1).some(actorAssignment));
	});
}

// The value an assignment word gives `name` with a plain `=`, or undefined (another name, or an append `+=`, which keeps what is set).
const plainValue = (word: ShellWord, name: string) => word.value.startsWith(`${name}=`) ? word.value.slice(name.length + 1) : undefined;

const PRINTERS = new Set(["which", "realpath", "readlink", "echo"]);
// A substitution nested deeper than this inside a variable's value is not read.
const MAX_NESTING = 32;
// A command word longer than this (in source characters) names none of the programs that print a path; `basename` would read all of it.
const MAX_PROGRAM = 256;
// Whether the `${` at the start of `source` (a word as written, outer quotes dropped) closes at its end: nested `${…}` counted, a `}` in quotes,
// behind a backslash or inside `$( )` not.
function closesAtEnd(source: string): boolean {
	const text = /^(["']).*\1$/s.test(source) ? source.slice(1, -1) : source;
	if (!text.startsWith("${")) return false;
	let depth = 0, parens = 0;
	for (let n = 0; n < text.length; n++) {
		const char = text[n];
		if (char === "\\") n++;
		else if (char === "'") { n = text.indexOf("'", n + 1); if (n < 0) return false; }
		else if (char === '"') { for (n++; n < text.length && text[n] !== '"'; n++) if (text[n] === "\\") n++; }
		else if (char === "$" && text[n + 1] === "(") { parens++; n++; }
		else if (parens) { if (char === "(") parens++; else if (char === ")") parens--; }
		else if (char === "$" && text[n + 1] === "{") { depth++; n++; }
		else if (char === "}" && --depth === 0) return n === text.length - 1;
	}
	return false;
}
// What the lexer's nested segments say about substitutions, found in one pass: for each segment the first segment of each body listed after it
// (`children`: the bodies of the substitutions its words hold, and any subshell, which no word's range holds), for the first segment of a body its
// last segment that holds a word (`lastWords`), and for each segment the next one of its depth (`next`, -1 if none).
function substitutionLayout(segments: ReturnType<typeof commandSegments>) {
	const children = new Map<number, number[]>(), lastWords = new Map<number, number>(), next = new Int32Array(segments.length).fill(-1);
	const latest: number[] = [], start: number[] = [], tail: number[] = [], pending: number[] = [];
	segments.forEach(({ depth, fresh, end, words }, at) => {
		while (pending.length && segments[pending[pending.length - 1]].depth > depth) pending.pop();
		if (pending.length && segments[pending[pending.length - 1]].depth === depth) next[pending.pop()!] = at;
		pending.push(at);
		if (fresh && depth > 0) {
			start[depth] = at; delete tail[depth];
			const owner = latest[depth - 1];
			if (owner !== undefined) { const list = children.get(owner); if (list) list.push(at); else children.set(owner, [at]); }
		}
		if (words.length) tail[depth] = at;
		if (end === ")" && depth > 0 && start[depth] !== undefined && tail[depth] !== undefined) lastWords.set(start[depth], tail[depth]);
		latest[depth] = at;
	});
	return { children, lastWords, next };
}

// `executable` and `vars` (names without `$`) are the spellings of Kata besides a path ending in `kata`, which `basename` tells.
export function kataShell({ basename, executable, vars }: { basename: (path: string) => string; executable: string; vars: readonly string[] }) {
	const isKata = (word: string) => (word.endsWith("kata") && basename(word) === "kata") || word === executable || vars.some(name => word === `$${name}` || word === `\${${name}}`);

	function commands(command: string, callFolder?: string): Invocation[] {
		const found: Invocation[] = [];
		for (const { words: segment, context, proven, dir } of provenSegments(command, callFolder)) {
			const word = segment[context.index];
			if (word && isKata(word.value)) found.push({ executable: word, words: segment.slice(context.index + 1), assignments: context.assignments, directories: context.directories, inject: context.inject, proven, dir });
		}
		return found;
	}

	// The folder each Kata call in `command` runs in, for a host to look up the project each names before `delegate`.
	function folders(command: string, cwd: string): string[][] {
		return commands(command, cwd).flatMap(invocation => { const folder = folderOf(invocation, shellOptions(invocation.words), cwd); return folder ? [folder] : []; });
	}

	function call(command: string, cwd: string): { calls: KataCall[]; lone: boolean } {
		const calls = commands(command, cwd).map(invocation => {
			const parsed = shellOptions(invocation.words), [kind, first, second, third, fourth] = parsed.args;
			const attention = kind === "meta" && first === "set" && third === "work.attention" && fourth === "ok";
			return {
				kind, refs: callRefs(invocation.words), project: parsed.value("--project"), proven: invocation.proven, as: parsed.options.has("--as"),
				target: kind === "claim" ? first : attention ? second : undefined, closes: kind === "close" ? first : undefined,
				folder: folderOf(invocation, parsed, cwd),
			};
		});
		return { calls, lone: loneCommand(command) };
	}

	// The variable a command runs as its command word (`$K`, `"$K"`, `${K}`, `"${K[@]}"`, `${K:-kata}`) after the command itself set it to a Kata
	// command (`K="kata ..."`, also behind `export`, `declare` and the like, or on an earlier line; `K=$(command -v kata)`, `K=\`which kata\``;
	// an array `K=(kata ...)`), or where the word's own default (`:-`, `-`, `:=`, `=`) is Kata. A host's allow rule for `kata *` does not match any of these.
	function variableCommand(command: string): string | undefined {
		const set = new Map<string, boolean>(), segments = commandSegments(command), { children, lastWords, next } = substitutionLayout(segments), cursor = new Int32Array(segments.length);
		// Where the `)` (or backtick) that closes the substitution body starting at segment `first` stands in `command`, or -1.
		const closeAt = (first: number, ticks: boolean): number => {
			const end = segments[lastWords.get(first) ?? -1]?.words.at(-1)?.end;
			return end === undefined ? -1 : command.indexOf(ticks ? "`" : ")", end);
		};
		// Whether the substitution body starting at segment `first` prints Kata as its first word: `command -v kata`, `which kata`, `type -p kata`,
		// or `realpath`/`readlink`/`echo` of an operand that names it, then only `| head …`/`| tail …` after it, or `|| <command that names Kata too>`.
		const printsKata = (first: number, level: number): boolean => {
			let at = first, filter = false;
			for (;;) {
				const { words, end } = segments[at];
				const program = words[0] && words[0].end - words[0].start <= MAX_PROGRAM ? basename(words[0].value) : undefined;
				if (!program) return false;
				if (filter) { if (program !== "head" && program !== "tail") return false; }
				else {
					const flags: string[] = [];
					let n = 1;
					while (words[n] && (program === "echo" ? /^-[neE]+$/ : /^-/).test(words[n].value)) { flags.push(words[n++].value); if (flags.at(-1) === "--") break; }
					const listed = program === "command" ? flags.includes("-v") : program === "type" ? flags.some(flag => /^-a*[pP][apP]*$/.test(flag)) : PRINTERS.has(program);
					if (!listed || !words[n] || !namesKata(words[n].value, at, words[n], level + 1)) return false;
				}
				if (end === "|") filter = true;
				else if (end === "||") filter = false;
				else return end === "" || end === ")" || end === "\n" && next[at] >= 0 && segments[next[at]].words.length === 0 && segments[next[at]].end === ")";
				at = next[at];
				if (at < 0) return false;
			}
		};
		// The first segment of the body of the substitution `word` (of segment `at`) starts with, or undefined: the lexer lists the bodies of a segment's
		// substitutions after it, in word order, so a cursor per segment finds each in turn.
		const bodyOf = (at: number, word: ShellWord): number | undefined => {
			const list = children.get(at);
			if (!list) return undefined;
			let n = cursor[at];
			while (n < list.length && (segments[list[n]].words[0]?.start ?? -1) < word.start) n++;
			cursor[at] = n;
			const start = n < list.length ? segments[list[n]].words[0]?.start : undefined;
			return start !== undefined && start < word.end ? list[n] : undefined;
		};
		// Whether `text` (a word's value, or the text after `NAME=`) starts with the program Kata: `kata`, a substitution that prints it, or a default that
		// names it (`${KATA:-kata}`, `${K:=$(which kata)}`, `${K:-${J:-kata}}`, `${KATA:-kata --teammate t}`), each followed by a boundary, not by more word (`$(which kata)-x`).
		// `at` is the segment and `word` the word holding `text`.
		const namesKata = (text: string | undefined, at: number, word: ShellWord, level = 0): boolean => {
			if (text === undefined || level > MAX_NESTING) return false;
			// A variable's own default `${NAME:-` (also `-`, `:=`, `=`).
			const defaults = /\$\{\w+:?[-=]/y;
			let pos = text.length - text.trimStart().length, opens = 0;
			for (;;) {
				defaults.lastIndex = pos;
				if (!defaults.test(text)) break;
				pos = defaults.lastIndex; opens++;
			}
			if (text.startsWith("$(", pos) || text[pos] === "`") {
				const ticks = text[pos] === "`", body = bodyOf(at, word);
				if (body === undefined || !printsKata(body, level)) return false;
				// What follows the substitution in the source: closing quotes, the `}` of each default, then the end of the word or whitespace.
				let close = closeAt(body, ticks);
				if (close < 0) return false;
				const quotes = () => { while (command[close + 1] === '"' || command[close + 1] === "'") close++; };
				quotes();
				for (let n = 0; n < opens; n++) { if (command[++close] !== "}") return false; quotes(); }
				return close + 1 >= word.end || /\s/.test(command[close + 1]);
			}
			// A plain word: its first word is where whitespace ends it, and a default ends at its own `}` (a `${…}` inside it does not).
			let end = pos, depth = 0, first = -1;
			for (; end < text.length; end++) {
				const char = text[end];
				if (char === "$" && text[end + 1] === "{") { depth++; end++; }
				else if (char === "}") { if (depth) depth--; else if (opens) break; }
				else if (depth === 0 && first < 0 && /\s/.test(char)) { first = end; if (!opens) break; }
			}
			if (!isKata(text.slice(pos, first < 0 ? end : first))) return false;
			if (!opens) return true;
			for (let n = 0; n < opens; n++) if (text[end + n] !== "}") return false;
			return text[end + opens] === undefined || /\s/.test(text[end + opens]);
		};
		for (let at = 0; at < segments.length; at++) {
			const { words, end } = segments[at];
			const context = commandContext(words);
			const setter = SETTERS.has(words[0]?.value);
			if (context && !setter) {
				const word = words[context.index], plain = /^\$(?:(\w+)|\{(\w+)(?:\[[@*0-9]+\])?\})$/.exec(word.value);
				const name = plain ? plain[1] ?? plain[2] : /^\$\{(\w+):?[-=]/.exec(word.value)?.[1];
				if (name && (plain ? set.get(name) : closesAtEnd(command.slice(word.start, word.end)) && (set.get(name) || namesKata(word.value, at, word)))) return name;
				continue;
			}
			for (const word of words) if (ASSIGNMENT.test(word.value)) set.set(assignedName(word.value), namesKata(word.value.slice(word.value.indexOf("=") + 1), at, word));
			// An array assignment `K=(kata ...)`: its elements are the segment after the `(`.
			const last = words.at(-1)?.value, element = segments[at + 1]?.words[0];
			if (end === "(" && last && /^[A-Za-z_]\w*=$/.test(last)) set.set(assignedName(last), segments[at + 1]?.fresh === true && element !== undefined && namesKata(element.value, at + 1, element));
		}
		return undefined;
	}

	function builtinVerb(words: ShellWord[], index: number): McpVerb | undefined {
		const name = words[index].value;
		return /^mcp__/.test(name) && !words.slice(0, index).some(word => PROGRAM_PREFIXES.has(word.value)) ? mcpVerb(name) : undefined;
	}

	// omp's bash form of a Kata MCP tool: `mcp__kata_<verb> <ref> --flag v` or `-j '{...}'`/`@FILE`. omp runs the builtin wherever a command
	// word stands, so assignments, `!`, `time`, `command` and reserved words (`if`, `for`, `{`, `(`) in front do not hide it; `env`, `nohup`, `exec` and `timeout` start a program, which does not find it. `words`: every
	// word the command could name the issue by (operands, `--ref`, `ref` of `-j` JSON); empty behind `@FILE`, whose content is not read.
	function mcpCommands(command: string): { verb: McpVerb; words: string[]; proven: boolean }[] {
		const found: { verb: McpVerb; words: string[]; proven: boolean }[] = [];
		for (const { words, context, proven } of provenSegments(command)) {
			const verb = builtinVerb(words, context.index);
			if (!verb) continue;
			const rest = words.slice(context.index + 1), parsed = shellOptions(rest), named = [...parsed.args.filter(arg => !arg.startsWith("@")), parsed.value("--ref") ?? ""];
			for (const word of rest) { try { const input = JSON.parse(word.value); if (typeof input?.ref === "string") named.push(input.ref); } catch { /* not JSON */ } }
			// Only a verb that takes an issue names one: a create's title or `-j` JSON, or a next's operands, are no ref.
			found.push({ verb, words: verb === "create" || verb === "next" ? [] : named.filter(Boolean), proven });
		}
		return found;
	}

	// A delegate's omp bash-form `mcp__kata_create` / `mcp__kata_comment` / `mcp__kata_notify` under its teammate: exactly one `--teammate` (the builtin takes the field
	// as a flag). Claim and close take none, and the other verbs write nothing. The builtin is found behind the prefixes `mcpCommands` names.
	function mcpDelegate(command: string, teammate: string): string {
		const edits: Edit[] = [];
		for (const { words, context } of provenSegments(command)) {
			const word = words[context.index], verb = builtinVerb(words, context.index);
			if (verb !== "create" && verb !== "comment" && verb !== "notify") continue;
			const pin = teammateEdits(command, shellOptions(words.slice(context.index + 1)), teammate);
			edits.push(...pin.edits);
			if (pin.flag) edits.push({ start: word.end, end: word.end, value: pin.flag });
		}
		return splice(command, edits);
	}

	function prefixEdit(invocation: Invocation, vars: Record<string, string>): Edit[] {
		const assignments = Object.entries(vars).map(([name, value]) => `${name}=${quote(value)}`).join(" ");
		if (!assignments) return [];
		const { at, raw } = invocation.inject;
		return [{ start: at, end: at, value: `${raw ? assignments : `env ${assignments}`} ` }];
	}

	// The pair `transcript` gives a close, or nothing for any other command and for a close whose own assignments already set
	// that pair (the last assignment of a name is the one Kata gets).
	function owedPair(invocation: Invocation, args: readonly string[], transcript: Transcript | undefined): Record<string, string> | undefined {
		const pair = transcript && closeEnv(transcript.env, args, transcript.agent, transcript.id);
		if (!pair) return undefined;
		const set = new Map(invocation.assignments.map(word => [assignedName(word.value), word.value.slice(word.value.indexOf("=") + 1)]));
		return Object.entries(pair).every(([name, value]) => set.get(name) === value) ? undefined : pair;
	}

	// A lead's command with its transcript pair in front of each Kata close that does not carry it yet; the rest as written.
	// `extraEnv` goes in front of every Kata command.
	// `inbox`: the session's own inbox address, set in front of each `kata inbox`, unless the command mentions `KATA_INBOX_USER` anywhere (an export, `env`, an assignment): it chose its own.
	function withTranscript(command: string, transcript: Transcript, extraEnv: Record<string, string> = {}, inbox?: string): string {
		return splice(command, commands(command).flatMap(invocation => {
			const args = shellOptions(invocation.words).args;
			const own: Record<string, string> = inbox && args[0] === "inbox" && !command.includes("KATA_INBOX_USER") ? { KATA_INBOX_USER: inbox } : {};
			return prefixEdit(invocation, { ...owedPair(invocation, args, transcript), ...own, ...extraEnv });
		}));
	}

	// The identity variable `command` sets for a Kata call (as prefix words or behind `env`, unless `env -u`/`-i` clears it) or for
	// the shell that runs it past the segment: a bare assignment-only segment or an export/declare/typeset/readonly/local naming it.
	// Prefix assignments on any other command stay with that command and are not looked at. An assignment of exactly the value
	// `pinned` gives the name is no change (a command the plugin rewrote, run again).
	function identityAssignment(command: string, pinned: Record<string, string> = {}): string | undefined {
		const identity = (word: ShellWord) => {
			if (!ASSIGNMENT.test(word.value)) return undefined;
			const name = assignedName(word.value);
			return IDENTITY_VARS.has(name) && (pinned[name] === undefined || plainValue(word, name) !== pinned[name]) ? name : undefined;
		};
		for (const invocation of commands(command)) {
			for (const word of invocation.assignments) { const name = identity(word); if (name) return name; }
		}
		for (const segment of commandSegments(command)) {
			const words = segment.words.filter(word => !RESERVED.has(word.value));
			const first = words.findIndex(word => !ASSIGNMENT.test(word.value));
			// Bare assignments persist; behind a setter builtin, its operands do. Anything else keeps them with that command.
			const set = first < 0 ? words : SETTERS.has(words[first].value) ? words.slice(first + 1) : [];
			for (const word of set) { const name = identity(word); if (name) return name; }
		}
		return undefined;
	}

	// The folder parts a call runs in, or undefined when a `cd` left it unknown.
	function folderOf(invocation: Invocation, parsed: ReturnType<typeof shellOptions>, cwd: string): string[] | undefined {
		return invocation.dir === null ? undefined : [invocation.dir || cwd, ...invocation.directories, parsed.value("--workspace") || "."];
	}

	// Whether a call's target is the plan's. Not when the command is about its folder (`init`, `doctor`), when it names its own
	// daemon or store, when an `init` earlier in the command made its folder a project of its own, or when its folder's `.kata.toml`
	// names a project that is neither the binding's nor the one its workspace names; a folder without one keeps the pin.
	// `inited`: the folders an `init` earlier in the command ran in.
	function pinsToPlan(invocation: Invocation, parsed: ReturnType<typeof shellOptions>, binding: Binding, where: Where | undefined, inited: Set<string>): boolean {
		const folder = where && folderOf(invocation, parsed, where.cwd), key = folder && where!.resolve(folder);
		if (key && parsed.args[0] === "init") inited.add(key);
		if (FOLDER_COMMANDS.has(parsed.args[0]) || parsed.options.has("--daemon")) return false;
		if (invocation.assignments.some(word => OWN_STORE.has(assignedName(word.value)))) return false;
		if (key && [...inited].some(made => where!.within(key, made))) return false;
		const project = folder && where!.projectAt(folder);
		return !project || project === projectOf(binding.parent) || project === where!.workspaceProject;
	}

	// Exactly one `--teammate <teammate>` on a call: the edits that remove every other `--teammate` the call carries, and the flag to
	// add after its command word (empty when the call already has exactly that one).
	function teammateEdits(command: string, parsed: ReturnType<typeof shellOptions>, teammate: string): { edits: Edit[]; flag: string } {
		const own = parsed.occurrences.get("--teammate") ?? [], edits: Edit[] = [];
		if (own.length === 1 && parsed.value("--teammate") === teammate) return { edits, flag: "" };
		// Each word of the pair goes on its own, so a redirection between them stays; words separated only by blanks go as one cut.
		for (const previous of own) {
			let start = previous[0].start, end = previous[0].end;
			for (const word of previous.slice(1)) {
				if (command.slice(end, word.start).trim()) { edits.push({ start, end, value: "" }); start = word.start; }
				end = word.end;
			}
			edits.push({ start, end, value: "" });
		}
		return { edits, flag: ` --teammate ${quote(teammate)}` };
	}

	// What pins a delegate's Kata calls to its teammate: exactly one `--teammate`, `--workspace` and `--project` when it has a binding and the call's
	// target is the plan's (`pinsToPlan`), a close's transcript pair, and `extraEnv`. Refuses `--as` and an identity assignment.
	function delegateEdits(command: string, teammate: string, binding: Binding | undefined, transcript: Transcript | undefined, extraEnv: Record<string, string>, where?: Where): Edit[] {
		const assigned = identityAssignment(command, extraEnv);
		if (assigned) throw new Error(`Kata subagents keep the current actor, and the plugin sets your identity. Do not assign ${assigned}; KATA_AUTHOR, KATA_TEAMMATE and KATA_INBOX_USER are not permitted.`);
		const edits: Edit[] = [], inited = new Set<string>();
		for (const invocation of commands(command, where?.cwd)) {
			const parsed = shellOptions(invocation.words);
			if (parsed.options.has("--as")) throw new Error("Kata subagents keep the current actor. Use your assigned --teammate; --as is not permitted.");
			const pin = teammateEdits(command, parsed, teammate);
			edits.push(...pin.edits);
			let flags = pin.flag;
			if (binding && pinsToPlan(invocation, parsed, binding, where, inited)) {
				if (!parsed.options.has("--workspace")) flags += ` --workspace ${quote(binding.workspace)}`;
				if (!parsed.options.has("--project")) flags += ` --project ${quote(projectOf(binding.parent))}`;
			}
			if (flags) edits.push({ start: invocation.executable.end, end: invocation.executable.end, value: flags });
			// The session the host names for the delegate: its own where it has one, else the lead's that holds its transcript.
			// Without it a close would record whatever pair the process carries.
			// `extraEnv` a call's own assignments already give it is not written twice.
			const owed = Object.fromEntries(Object.entries(extraEnv).filter(([name, value]) => !invocation.assignments.some(word => plainValue(word, name) === value)));
			edits.push(...prefixEdit(invocation, { ...owedPair(invocation, parsed.args, transcript), ...owed }));
		}
		return edits;
	}

	// The `kata close <ref> --done` (or `--audit-no-change`, or `--reason` of either) that is the whole of `command`, as the agent wrote it: every option it gave, with its value (`--docbank`, `--test`, `--commit`,
	// `--comment`, …), but not Kata's global ones, nor the revision guard and idempotency key a retry sets itself. Nothing for a command with anything else in it (what ran before or after a close in a chain
	// says nothing of whether the close ran; a message written with a `$(…)` substitution or a heredoc is no lone command either, and a close written so is not held) and nothing for a `--dry` close, which changes nothing.
	function doneCloses(written: string, cwd: string): { ref: string; args: string[] }[] {
		// A trailing `2>&1` only sends the close's errors where its output goes: the close ran as written either way. It is the one redirection a held close allows.
		const command = written.replace(/\s+2>&1\s*$/, "");
		if (!loneCommand(command)) return [];
		return commands(command, cwd).flatMap(invocation => {
			const parsed = shellOptions(invocation.words), [kind, ref] = parsed.args;
			const on = (flag: string) => parsed.options.has(flag) && parsed.value(flag) !== "false";
			const done = on("--done") || on("--audit-no-change") || ["done", "audit-no-change"].includes(parsed.value("--reason") ?? "");
			if (kind !== "close" || !ref || !done || on("--dry")) return [];
			const args = ["close", ref];
			let positional = 0;
			for (let i = 0; i < invocation.words.length; i++) {
				const word = invocation.words[i].value, flag = word.split("=")[0];
				if (!word.startsWith("-") || word === "--") { if (word !== "--" && positional++ >= 2) args.push(word); continue; }
				const pair = VALUE_OPTIONS.has(flag) && !word.includes("=");
				if (!UNHELD_OPTIONS.has(flag)) { args.push(word); if (pair && invocation.words[i + 1]) args.push(invocation.words[i + 1].value); }
				if (pair) i++;
			}
			return [{ ref, args }];
		});
	}

	return {
		commands, variableCommand, call, folders, withTranscript, identityAssignment, mcpCommands, mcpDelegate,
		delegate: (command: string, teammate: string, binding?: Binding, transcript?: Transcript, extraEnv: Record<string, string> = {}, where?: Where) => splice(command, delegateEdits(command, teammate, binding, transcript, extraEnv, where)),
		// Each bare `kata` word that runs Kata, as the configured executable.
		useExecutable: (command: string) => executable === "kata" ? command : splice(command, commands(command).filter(invocation => invocation.executable.value === "kata").map(invocation => ({ start: invocation.executable.start, end: invocation.executable.end, value: quote(executable) }))),
	};
}

export type KataShell = ReturnType<typeof kataShell>;
