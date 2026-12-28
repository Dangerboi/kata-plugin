// Generated from core/shell.ts; edit there.
import { closeEnv, KATA_STORE_ENV, type Platform } from "./platform";
import type { Binding } from "./model";
import { asksTtl, ttlSecondsOf, EXTENDED_VERBS, MCP_WRITES, mcpVerb, schemaDeclaresTeammate, type McpVerb } from "./mcp";
import { isRefValue, projectOf, SHORT_ID_ONLY } from "./refs";
import { ASSIGNMENT, assignedName, commandContext, commandSegments, isReserved, loneCommand, oneOf, provenSegments, quote, type ShellWord } from "./shell-lex";

type Invocation = { executable: ShellWord; words: ShellWord[]; assignments: ShellWord[]; directories: string[]; inject: { at: number; raw: boolean }; proven: boolean; dir: string | null | undefined };
type Edit = { start: number; end: number; value: string };
// A delegate call's folder context: where the shell starts, the project the `.kata.toml` of a folder (the parts `folders` gives) names, and
// the project the binding's own workspace names (the lead's folder, which keeps the pin when the binding is a ticket of another project).
export type Where = { cwd: string; projectAt: (folder: string[]) => string | undefined; workspaceProject?: string; resolve: (folder: string[]) => string; within: (dir: string, base: string) => boolean };
type Transcript = { env: Pick<Platform["env"], "get">; agent: string; id: string | undefined };

export const VALUE_OPTIONS = new Set(["--comments", "--sort", "--lookalikes", "--lookalike-exclude-label", "--expected-content-revision", "--dimension", "--model", "--server", "--body", "--confirmed", "--refuted", "--file", "--follow-up", "--body-file", "--message", "-m", "--comment", "--evidence", "--test", "--commit", "--pr", "--reviewed", "--reason", "--idempotency-key", "--parent", "--related", "--blocked-by", "--blocks", "--meta", "--owner", "--label", "--priority", "--if-match", "--if-value", "--if-from", "--workspace", "--project", "--project-id", "--teammate", "--as", "--for", "--format", "--daemon", "--title", "--ttl", "--since", "--kind", "--thread", "--until", "--reply", "--refute", "--supersede", "--re", "--to", "--repeat", "--timezone", "--confirm", "--expect-owner", "--docbank", "--duplicate-of", "--superseded-by", "--refs-from", "--poll-interval", "--timeout", "--connector", "--external", "--use", "--adopt", "--version", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "-o", "--output"]);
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

// The seconds of a Go duration, as `--ttl` takes it (`90s`, `1h30m`, `1.5h`); undefined for one the shell still has to expand, or none.
const UNIT_SECONDS: Record<string, number> = { h: 3600, m: 60, s: 1, ms: 1e-3, us: 1e-6, "µs": 1e-6, "μs": 1e-6, ns: 1e-9 };
const DURATION_PART = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|h|m|s)/g;
function durationSeconds(text: string | undefined): number | undefined {
	const duration = text?.trim().replace(/^\+/, "");
	if (!duration || duration.replace(DURATION_PART, "")) return;
	return [...duration.matchAll(DURATION_PART)].reduce((sum, [, n, unit]) => sum + Number(n) * UNIT_SECONDS[unit!]!, 0);
}

// `--dry-run`, or its hidden alias `--dry`: the call changes nothing. Off for every value Go's `strconv.ParseBool` reads as false.
export const DRY_FLAGS = new Set(["--dry-run", "--dry"]);
const flagOn = ({ options, value }: ReturnType<typeof shellOptions>, flag: string) => options.has(flag) && !/^(?:0|f|F|false|FALSE|False)$/.test(value(flag)!);
const claimsNext = (parsed: ReturnType<typeof shellOptions>) => parsed.args[0] === "next" && flagOn(parsed, "--claim");
export const isDryRun = (parsed: ReturnType<typeof shellOptions>) => [...DRY_FLAGS].some(flag => flagOn(parsed, flag));
// A read across projects, or of a project named by id: Kata refuses `--project` or `--workspace` beside it.
// `wait --all` means every ref and `cron export --all` every job of the project, not every project.
const spansProjects = (parsed: ReturnType<typeof shellOptions>) => parsed.options.has("--project-id")
	|| (flagOn(parsed, "--all") && parsed.args[0] !== "wait" && !(parsed.args[0] === "cron" && parsed.args[1] === "export"));

// Ref-bearing operands and options, as named by Kata's command forms.
export const REF_AFTER: Record<string, "one" | "all" | "move"> = Object.fromEntries([
	..."assign unassign brief claim close comment delete edit notify deadline schedule purge restore reopen status show".split(" ").map(key => [key, "one"]),
	["wait", "all"], ["move", "move"], ["comment edit", "one"],
	..."add rm".split(" ").map(op => [`label ${op}`, "one"]),
	..."get set unset".split(" ").map(op => [`meta ${op}`, "one"]),
	..."bind show reconcile pause resume resolve-field resolve-comment unbind".split(" ").map(op => [`bridge ${op}`, "one"]),
	..."acquire renew release force-release steal".split(" ").map(op => [`federation lease ${op}`, "one"]),
	..."link add get rm ls".split(" ").map(op => [`docbank attachments ${op}`, "one"]),
]);
const REF_OPTIONS = ["--parent", "--related", "--blocked-by", "--blocks", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "--duplicate-of", "--superseded-by"];
// The options a held close does not keep: Kata's global ones (the plugin pins them again), and the revision guard and idempotency key a retry sets itself.
export const UNHELD_OPTIONS = new Set(["--teammate", "--workspace", "--project", "--as", "--daemon", "--format", "--json", "--agent", "-q", "--quiet", "--if-match", "--idempotency-key"]);

export function callRefs(words: ShellWord[], names: Iterable<string> = []): string[] {
	const refs = new Set<string>();
	const add = (value: string, qualifiedOnly = false) => { for (const part of value.split(",")) { const ref = part.trim(); if (isRefValue(ref, names) || (!qualifiedOnly && SHORT_ID_ONLY.test(ref))) refs.add(ref); } };
	for (const word of words) add(word.value.replace(/^--[^=]+=([^]*)$/, "$1"), true);
	const parsed = shellOptions(words);
	for (const option of REF_OPTIONS) for (const pair of parsed.occurrences.get(option) ?? []) add(pair[1]?.value ?? pair[0].value.slice(option.length + 1));
	const key = Object.keys(REF_AFTER).sort((a, b) => b.length - a.length).find(key => key.split(" ").every((part, index) => parsed.args[index] === part));
	if (key) { const operands = parsed.args.slice(key.split(" ").length), arity = REF_AFTER[key]; for (const value of arity === "one" ? operands.slice(0, 1) : arity === "move" ? operands.slice(0, -1) : operands) add(value); }
	return [...refs];
}

// A Kata call's facts. `folder`: the parts the folder the call runs in resolves from (the call's cwd, the directories its prefix
// commands set, and `--workspace`), or undefined when a `cd` left it unknown. `project`: an explicit `--project`. `target`: the issue
// a `claim`, or a `meta set work.attention ok`, names. `closes`: the issue a `close` other than a dry run names. `as`: the call passes `--as`.
// `projects`: the call makes, renames or merges a project.
// `flagged`: what a `meta set` of `work.attention` or its message writes; empty for a `meta unset`.
// `word`: what a claim named before its output told the ref (`kata claim "$ref"`).
export type KataCall = { kind: string | undefined; refs: string[]; target: string | undefined; project: string | undefined; folder: string[] | undefined; proven: boolean; as: boolean; closes: string | undefined; released?: string; reply?: string; projects?: true; ttl?: boolean; /** The seconds of `ttl`, when the command spells them. */ ttlSeconds?: number; /** `next --claim`: Kata chose the issue, so only the output names it. */ takesNext?: true; flagged?: { ref: string; key: "attention" | "message"; value: string }; word?: string };

// A removed range can hold a Kata call of its own; that call's edits go with the text they would change.
function splice(command: string, edits: readonly Edit[]): string {
	const cuts = edits.filter(edit => edit.end > edit.start);
	const kept = edits.filter(edit => !cuts.some(cut => cut !== edit && cut.start <= edit.start && edit.start < cut.end && edit.end <= cut.end));
	for (const edit of kept.sort((a, b) => b.start - a.start)) command = command.slice(0, edit.start) + edit.value + command.slice(edit.end);
	return command;
}

// The variables Kata reads for who a call is attributed to and whose inbox it reads; a delegate's plugin sets them, so a delegate may not.
const IDENTITY_VARS = new Set(["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"]);
const FOLDER_COMMANDS = new Set(["init", "doctor"]);
const OWN_STORE = new Set<string>(KATA_STORE_ENV);
// Prefixes that start a program: the builtin is no program, so behind one of these `mcp__kata_<verb>` is not found.
const isProgramPrefix = oneOf("env", "/usr/bin/env", "nohup", "exec", "timeout");
const isSetter = oneOf("export", "declare", "typeset", "readonly", "local");
// The variables Kata takes its actor from, in its order.
const ACTOR_VARS = new Set(["KATA_AUTHOR", "USER"]);

export function movesActor(command: string): boolean {
	const actorAssignment = (word: ShellWord) => ASSIGNMENT.test(word.value) && ACTOR_VARS.has(assignedName(word.value));
	return commandSegments(command).some(({ words }) => {
		const context = commandContext(words);
		if (!context) return words.some(actorAssignment);
		const head = words.slice(0, context.index), verb = words[context.index].value;
		return context.assignments.some(actorAssignment)
			|| head.some((word, i) => (word.value === "env" || word.value === "/usr/bin/env") && head[i + 1]?.value.startsWith("-") === true)
			|| verb === "unset" || verb === "source" || verb === "."
			|| (isSetter(verb) && words.slice(context.index + 1).some(actorAssignment));
	});
}

// The value an assignment word gives `name` with a plain `=`, or undefined (another name, or an append `+=`, which keeps what is set).
const plainValue = (word: ShellWord, name: string) => word.value.startsWith(`${name}=`) ? word.value.slice(name.length + 1) : undefined;

// The Kata verbs Kata documents as pure reads.
export const READ_VERBS: ReadonlySet<string> = new Set(["show", "list", "search", "next", "ready", "brief", "status", "whoami", "labels", "inbox", "digest", "events", "audit", "wait", "health", "version", "help", "quickstart", "cli"]);
// The only other programs a command that names Kata may run and still surely write nothing to it: readers and builtins, by their bare names, and the words that only close or head a shell construct.
const READERS = new Set(["cd", "pwd", "ls", "cat", "grep", "rg", "head", "tail", "wc", "sort", "sed", "jq", "echo", "printf", "test", "[", "[[", "true", "false", "which", "git", "cut", "tr", "uniq", "diff", "stat", "sleep", "read", "for", "fi", "done", "}", "esac"]);
const GIT_READS = new Set(["status", "log", "diff", "show", "ls-files", "grep", "blame", "rev-parse", "branch"]);
// The `git branch` options that only list; `BRANCH_VALUES` take a value, after `=` or as the next word.
const BRANCH_FLAGS = /^(?:-[arvil]+|--(?:all|remotes|list|verbose|show-current|ignore-case|omit-empty|color|no-color|column|no-column|abbrev|no-abbrev)(?:=.*)?)$/;
const BRANCH_VALUES = /^--(?:contains|no-contains|merged|no-merged|points-at|sort|format)(=|$)/;
// Whether `git branch` with `args` only lists: an operand makes a branch, unless `--list` makes it a pattern.
function branchLists(args: ShellWord[]): boolean {
	const patterns = args.some(({ value }) => /^(?:--list|-[arvi]*l[arvil]*)$/.test(value));
	for (let n = 0; n < args.length; n++) {
		const { value } = args[n], valued = BRANCH_VALUES.exec(value);
		if (valued) { if (!valued[1]) n++; }
		else if (!BRANCH_FLAGS.test(value) && !(patterns && !value.startsWith("-"))) return false;
	}
	return true;
}
// Whether `uniq` with `args` names one operand at most: a second one is the file it writes.
function uniqReads(args: ShellWord[]): boolean {
	let operands = 0;
	for (let n = 0; n < args.length; n++) {
		const { value } = args[n];
		if (value === "--") return operands + args.length - n - 1 <= 1;
		if (/^(?:-[cdDiuz]*[fsw]|--skip-fields|--skip-chars|--check-chars)$/.test(value)) n++;
		else if (value === "-" || !value.startsWith("-")) operands++;
	}
	return operands <= 1;
}
// Quoted and escaped text of a word as written; what is left of it after `expands` drops them is what the shell reads.
const QUOTED = /\\[^]|\$'(?:\\[^]|[^'\\])*'|'[^']*'|"(?:\\[^]|[^"\\])*"/g;
// Whether the shell expands a variable or a substitution in `source`: outside single quotes and escapes.
const expands = (source: string) => /`|\$[\w{(@*]/.test(source.replace(QUOTED, part => part[0] === '"' ? part.replace(/\\[^]/g, "") : ""));
// Variables that change what a reader runs.
const EXEC_VARS = /^(?:PATH|GIT_\w*|LD_\w*|BASH_ENV|RIPGREP_CONFIG_PATH)$/;
// A variable a builtin is told to set: one of those, or a name the shell evaluates (`a[$(…)]`).
const unsafeName = (name: string) => /[[$`]/.test(name) || EXEC_VARS.test(name);
// A word an expansion fills may be any option, one that runs a program included, unless its literal text starts as none does (`src/$dir`, taken for the one word it nearly always is).
const PLAIN_START = /^["']?[^-"'`${\\]/, BRACES = /(?:^|[^$])\{/;
const filledOption = (args: ShellWord[], command: string) => args.some(({ start, end }) => {
	const word = command.slice(start, end);
	return expands(word) && (!PLAIN_START.test(word) || BRACES.test(word));
});
// A `sed` command that only prints, deletes, quits or substitutes (no `e` or `w`, as a command or a flag), behind at most an address or a range.
const SED_ADDRESS = String.raw`(?:\d+|\$|\/(?:\\.|[^\\\/])*\/)`;
const SED_READS = new RegExp(String.raw`^\s*(?:${SED_ADDRESS}(?:,${SED_ADDRESS})?\s*!?\s*)?(?:[pdq=]|s([\/|#,:])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1[gpiI0-9]*)?\s*$`);
// A script the shell fills in (`"$p"`) is not the text read here, so it is never a read.
function sedReads(args: ShellWord[], command: string): boolean {
	const scripts: ShellWord[] = [];
	let script: ShellWord | undefined, explicit = false;
	for (let n = 0; n < args.length; n++) {
		const { value } = args[n];
		if (/^-[nErsuz]*e$/.test(value)) { explicit = true; if (args[++n]) scripts.push(args[n]); }
		else if (/^(?:-[nErsuz]+|--quiet|--silent|--regexp-extended)$/.test(value)) continue;
		else if (value.startsWith("-") && value !== "-") return false;
		else script ??= args[n];
	}
	if (!explicit && script) scripts.push(script);
	return scripts.every(({ value, start, end }) => !expands(command.slice(start, end)) && value.split(/[;\n]/).every(part => SED_READS.test(part)));
}
// Whether one of the allowed programs, run with `args` (words of `command`), only reads.
function readerRuns(program: string, args: ShellWord[], command: string): boolean {
	if (!READERS.has(program)) return false;
	if (/^(?:sed|rg|sort|diff)$/.test(program) && filledOption(args, command)) return false;
	if (program === "sed") return sedReads(args, command);
	if (program === "rg") return !args.some(arg => /^--(?:pre|hostname-bin)(?:=|$)/.test(arg.value));
	// `sort` takes any shortening of `--compress-program`.
	if (program === "sort") return !args.some(arg => arg.value.startsWith("--co"));
	if (program === "uniq") return uniqReads(args);
	// `-l`, `--paginate`: runs `pr`.
	if (program === "diff") return !args.some(arg => /^(?:-[^-]*l|--pag)/.test(arg.value));
	if (program === "read") return !args.some(arg => unsafeName(arg.value.replace(/^-[ers]*a/, "")));
	if (program === "for") return !unsafeName(args[0]?.value ?? "");
	if (program === "printf") {
		if (filledOption(args.slice(0, 1), command)) return false;
		const flag = args[0]?.value;
		return !flag?.startsWith("-v") || !unsafeName(flag === "-v" ? args[1]?.value ?? "" : flag.slice(2));
	}
	if (program !== "git") return true;
	let at = 0;
	while (args[at]?.value === "-C" || args[at]?.value === "--no-pager") at += args[at].value === "-C" ? 2 : 1;
	const verb = args[at]?.value;
	if (!GIT_READS.has(verb)) return false;
	if (verb === "branch") return branchLists(args.slice(at + 1));
	// `-O`, `--open-files-in-pager` and `--textconv` run a program.
	if (verb !== "grep") return true;
	const rest = args.slice(at + 1);
	return !filledOption(rest, command) && !rest.some(arg => /^(?:-[^-]*O|--op|--textc)/.test(arg.value));
}

const PRINTERS = new Set(["which", "realpath", "readlink", "echo"]);
const MAX_NESTING = 32;
// A command word longer than this names none of the programs that print a path; `basename` would read all of it.
const MAX_PROGRAM = 256;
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
export function kataShell({ basename, executable, vars, names }: { basename: (path: string) => string; executable: string; vars: readonly string[]; names?: () => Iterable<string> }) {
	const isKata = (word: string) => (word.endsWith("kata") && basename(word) === "kata") || word === executable || vars.some(name => word === `$${name}` || word === `\${${name}}`);

	function commands(command: string, callFolder?: string): Invocation[] {
		const found: Invocation[] = [];
		for (const { words: segment, context, proven, dir } of provenSegments(command, callFolder)) {
			const word = segment[context.index];
			if (word && isKata(word.value)) found.push({ executable: word, words: segment.slice(context.index + 1), assignments: context.assignments, directories: context.directories, inject: context.inject, proven, dir });
		}
		return found;
	}

	function folders(command: string, cwd: string): string[][] {
		return commands(command, cwd).flatMap(invocation => { const folder = folderOf(invocation, shellOptions(invocation.words), cwd); return folder ? [folder] : []; });
	}

	function call(command: string, cwd: string): { calls: KataCall[]; lone: boolean } {
		const calls = commands(command, cwd).map(invocation => {
			const parsed = shellOptions(invocation.words), [verb, first, second, third, fourth] = parsed.args;
			const takesNext = claimsNext(parsed), kind = takesNext ? "claim" : verb;
			// A project the shell expands (`"$P"`) names none yet: the issue Kata picked keeps its bare id, which is looked up in the call's folder.
			const projectWord = takesNext ? parsed.options.get("--project")?.at(-1) : undefined;
			const unknownProject = !!projectWord && expands(command.slice(projectWord.start, projectWord.end));
			const attention = kind === "meta" && first === "set" && third === "work.attention" && fourth === "ok";
			const key = kind === "meta" && (first === "set" || first === "unset") ? third === "work.attention" ? "attention" as const : third === "work.attention_msg" ? "message" as const : undefined : undefined;
			const written = first === "unset" ? "" : fourth;
			return {
				...(key && second && written !== undefined ? { flagged: { ref: second, key, value: written } } : {}),
				kind, refs: callRefs(invocation.words, names?.()), project: unknownProject ? undefined : parsed.value("--project"), proven: invocation.proven, as: parsed.options.has("--as"),
				...(kind === "init" || (kind === "projects" && (first === "create" || first === "rename" || first === "merge")) ? { projects: true as const } : {}),
				...(takesNext ? { takesNext } : {}),
				target: verb === "claim" ? first : attention ? second : undefined, closes: kind === "close" && !isDryRun(parsed) ? first : undefined, released: kind === "unassign" || kind === "assign" ? first : undefined, reply: kind === "comment" ? parsed.value("--reply") : undefined,
				folder: folderOf(invocation, parsed, cwd),
				ttl: kind === "claim" && parsed.options.has("--ttl"),
				...(kind === "claim" && parsed.options.has("--ttl") ? { ttlSeconds: durationSeconds(parsed.value("--ttl")) } : {}),
			};
		});
		return { calls, lone: loneCommand(command) };
	}

	// Whether a command that names Kata surely writes nothing to it: the lexer reads it whole, every Kata call in it is a read, and every other
	// program is a plain reader (`readerRuns`). Anything else (an interpreter, a runner, a function, an unreadable command word) may hide a write.
	function readsOnly(command: string): boolean {
		const segments = commandSegments(command);
		if (segments[0].unclosed) return false;
		return segments.every(({ words, bodies, end, leftOut }) => {
			// A substitution in a heredoc or here-string runs, and the lexer lists no command for it; one it left out cannot be looked at.
			if (end === "<<" || leftOut || bodies.some(body => body.includes("$(") || body.includes("`"))) return false;
			const context = commandContext(words);
			if (words.slice(0, context?.index ?? words.length).some(word => ASSIGNMENT.test(word.value) && EXEC_VARS.test(assignedName(word.value)))) return false;
			if (!context) {
				// `command -v` only looks a name up; `env -S` and `exec -c` leave no command to read.
				const plain = words.filter(word => !isReserved(word.value) && !ASSIGNMENT.test(word.value));
				return (plain[0]?.value === "command" && /^-[vV]$/.test(plain[1]?.value ?? "")) || !plain.some(word => word.value.startsWith("-"));
			}
			const word = words[context.index].value, args = words.slice(context.index + 1);
			if (!isKata(word)) return readerRuns(word, args, command);
			const parsed = shellOptions(args), verb = parsed.args[0];
			return verb === undefined || (READ_VERBS.has(verb) && !claimsNext(parsed));
		});
	}

	// The variable a command runs as its command word (`$K`, `"$K"`, `${K}`, `"${K[@]}"`, `${K:-kata}`) after the command itself set it to a Kata
	// command (`K="kata ..."`, also behind `export`, `declare` and the like, or on an earlier line; `K=$(command -v kata)`, `K=\`which kata\``;
	// an array `K=(kata ...)`), or where the word's own default (`:-`, `-`, `:=`, `=`) is Kata. A host's allow rule for `kata *` does not match any of these.
	function variableCommand(command: string): string | undefined {
		const set = new Map<string, boolean>(), segments = commandSegments(command), { children, lastWords, next } = substitutionLayout(segments), cursor = new Int32Array(segments.length);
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
		// The lexer lists the bodies of a segment's substitutions after it, in word order, so a cursor per segment finds each in turn.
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
		const namesKata = (text: string | undefined, at: number, word: ShellWord, level = 0): boolean => {
			if (text === undefined || level > MAX_NESTING) return false;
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
				let close = closeAt(body, ticks);
				if (close < 0) return false;
				const quotes = () => { while (command[close + 1] === '"' || command[close + 1] === "'") close++; };
				quotes();
				for (let n = 0; n < opens; n++) { if (command[++close] !== "}") return false; quotes(); }
				return close + 1 >= word.end || /\s/.test(command[close + 1]);
			}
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
			const setter = isSetter(words[0]?.value);
			if (context && !setter) {
				const word = words[context.index], plain = /^\$(?:(\w+)|\{(\w+)(?:\[[@*0-9]+\])?\})$/.exec(word.value);
				const name = plain ? plain[1] ?? plain[2] : /^\$\{(\w+):?[-=]/.exec(word.value)?.[1];
				if (name && (plain ? set.get(name) : closesAtEnd(command.slice(word.start, word.end)) && (set.get(name) || namesKata(word.value, at, word)))) return name;
				continue;
			}
			for (const word of words) if (ASSIGNMENT.test(word.value)) set.set(assignedName(word.value), namesKata(word.value.slice(word.value.indexOf("=") + 1), at, word));
			const last = words.at(-1)?.value, element = segments[at + 1]?.words[0];
			if (end === "(" && last && /^[A-Za-z_]\w*=$/.test(last)) set.set(assignedName(last), segments[at + 1]?.fresh === true && element !== undefined && namesKata(element.value, at + 1, element));
		}
		return undefined;
	}

	function builtinVerb(words: ShellWord[], index: number): McpVerb | undefined {
		const name = words[index].value;
		return /^mcp__/.test(name) && !words.slice(0, index).some(word => isProgramPrefix(word.value)) ? mcpVerb(name) : undefined;
	}

	// omp's bash form of a Kata MCP tool: `mcp__kata_<verb> <ref> --flag v` or `-j '{...}'`/`@FILE`. omp runs the builtin wherever a command
	// word stands, so assignments, `!`, `time`, `command` and reserved words (`if`, `for`, `{`, `(`) in front do not hide it; `env`, `nohup`, `exec` and `timeout` start a program, which does not find it. `words`: every
	// word the command could name the issue by (operands, `--ref`, `ref` of `-j` JSON); empty behind `@FILE`, whose content is not read.
	function mcpCommands(command: string): { verb: McpVerb; words: string[]; proven: boolean; ttl: boolean; ttlSeconds?: number }[] {
		const found: { verb: McpVerb; words: string[]; proven: boolean; ttl: boolean; ttlSeconds?: number }[] = [];
		for (const { words, context, proven } of provenSegments(command)) {
			const verb = builtinVerb(words, context.index);
			if (!verb) continue;
			const rest = words.slice(context.index + 1), parsed = shellOptions(rest), named = [...parsed.args.filter(arg => !arg.startsWith("@")), parsed.value("--ref") ?? ""];
			let ttl = parsed.options.has("--ttl-seconds"), ttlSeconds = Number(parsed.value("--ttl-seconds")) || undefined;
			for (const word of rest) { try { const input = JSON.parse(word.value); if (typeof input?.ref === "string") named.push(input.ref); ttl ||= asksTtl(input); ttlSeconds ??= ttlSecondsOf(input); } catch { /* not JSON */ } }
			found.push({ verb, words: verb === "create" || verb === "next" ? [] : named.filter(Boolean), proven, ttl, ...(ttlSeconds === undefined ? {} : { ttlSeconds }) });
		}
		return found;
	}

	// Exactly one `--teammate` on a delegate's omp bash-form `mcp__kata_create`, `comment` or `notify`, and on the other issue writes when `schema` (the listed input schema of the same tool; undefined when the host lists none) declares `teammate` (the builtin takes the field as a flag); the reads carry none.
	function mcpDelegate(command: string, teammate: string, schema?: (tool: string) => unknown): string {
		const edits: Edit[] = [];
		for (const { words, context } of provenSegments(command)) {
			const word = words[context.index], verb = builtinVerb(words, context.index);
			if (!verb || !MCP_WRITES.includes(verb)) continue;
			if (EXTENDED_VERBS.includes(verb) && !schemaDeclaresTeammate(schema?.(word.value))) continue;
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

	// A close whose own assignments already set the pair needs none: the last assignment of a name is the one Kata gets.
	function owedPair(invocation: Invocation, args: readonly string[], transcript: Transcript | undefined): Record<string, string> | undefined {
		const pair = transcript && closeEnv(transcript.env, args, transcript.agent, transcript.id);
		if (!pair) return undefined;
		const set = new Map(invocation.assignments.map(word => [assignedName(word.value), word.value.slice(word.value.indexOf("=") + 1)]));
		return Object.entries(pair).every(([name, value]) => set.get(name) === value) ? undefined : pair;
	}

	// `inbox`: the session's own inbox address, set in front of each `kata inbox`, unless the command mentions `KATA_INBOX_USER` anywhere (an export, `env`, an assignment): it chose its own.
	function withTranscript(command: string, transcript: Transcript | undefined, extraEnv: Record<string, string> = {}, inbox?: string): string {
		return splice(command, commands(command).flatMap(invocation => {
			const args = shellOptions(invocation.words).args;
			const own: Record<string, string> = inbox && args[0] === "inbox" && !command.includes("KATA_INBOX_USER") ? { KATA_INBOX_USER: inbox } : {};
			return prefixEdit(invocation, { ...owedPair(invocation, args, transcript), ...own, ...extraEnv });
		}));
	}

	// Prefix assignments on any other command stay with that command. An assignment of exactly the value `pinned` gives the name is no change (a command the plugin rewrote, run again).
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
			const words = segment.words.filter(word => !isReserved(word.value));
			const first = words.findIndex(word => !ASSIGNMENT.test(word.value));
			// Bare assignments persist; behind a setter builtin, its operands do. Anything else keeps them with that command.
			const set = first < 0 ? words : isSetter(words[first].value) ? words.slice(first + 1) : [];
			for (const word of set) { const name = identity(word); if (name) return name; }
		}
		return undefined;
	}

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
		if (FOLDER_COMMANDS.has(parsed.args[0]) || parsed.options.has("--daemon") || spansProjects(parsed)) return false;
		if (invocation.assignments.some(word => OWN_STORE.has(assignedName(word.value)))) return false;
		if (key && [...inited].some(made => where!.within(key, made))) return false;
		const project = folder && where!.projectAt(folder);
		return !project || project === projectOf(binding.parent) || project === where!.workspaceProject;
	}

	// Each word of an option pair goes on its own, so a redirection between them stays; words separated only by blanks go as one cut.
	function cutOptions(command: string, found: readonly ShellWord[][]): Edit[] {
		const edits: Edit[] = [];
		for (const previous of found) {
			let start = previous[0].start, end = previous[0].end;
			for (const word of previous.slice(1)) {
				if (command.slice(end, word.start).trim()) { edits.push({ start, end, value: "" }); start = word.start; }
				end = word.end;
			}
			edits.push({ start, end, value: "" });
		}
		return edits;
	}

	function teammateEdits(command: string, parsed: ReturnType<typeof shellOptions>, teammate: string): { edits: Edit[]; flag: string } {
		const own = parsed.occurrences.get("--teammate") ?? [];
		if (own.length === 1 && parsed.value("--teammate") === teammate) return { edits: [], flag: "" };
		return { edits: cutOptions(command, own), flag: ` --teammate ${quote(teammate)}` };
	}

	// The plan's own pins as the delegate typed them (its assignment prints them), cut where Kata refuses them. Any other value is the delegate's choice.
	function planPinCuts(command: string, parsed: ReturnType<typeof shellOptions>, binding: Binding): Edit[] {
		const own = [["--workspace", binding.workspace], ["--project", projectOf(binding.parent)]];
		return cutOptions(command, own.flatMap(([flag, value]) => (parsed.occurrences.get(flag) ?? []).filter(pair => (pair[1]?.value ?? pair[0].value.slice(flag.length + 1)) === value)));
	}

	// A `kata inbox` that names no address: Kata would read the one `KATA_INBOX_USER` gives, which a delegate inherits from its lead.
	const readsInbox = (parsed: ReturnType<typeof shellOptions>) => parsed.args[0] === "inbox" && !parsed.options.has("--for");

	function delegateEdits(command: string, teammate: string, binding: Binding | undefined, transcript: Transcript | undefined, extraEnv: Record<string, string>, where?: Where, inbox?: string): Edit[] {
		const assigned = identityAssignment(command, extraEnv);
		if (assigned) throw new Error(`Kata subagents keep the current actor, and the plugin sets your identity. Do not assign ${assigned}; KATA_AUTHOR, KATA_TEAMMATE and KATA_INBOX_USER are not permitted.`);
		const edits: Edit[] = [], inited = new Set<string>();
		for (const invocation of commands(command, where?.cwd)) {
			const parsed = shellOptions(invocation.words);
			if (parsed.options.has("--as")) throw new Error("Kata subagents keep the current actor. Use your assigned --teammate; --as is not permitted.");
			const pin = teammateEdits(command, parsed, teammate);
			edits.push(...pin.edits);
			if (binding && spansProjects(parsed)) edits.push(...planPinCuts(command, parsed, binding));
			let flags = pin.flag;
			if (binding && pinsToPlan(invocation, parsed, binding, where, inited)) {
				if (!parsed.options.has("--workspace")) flags += ` --workspace ${quote(binding.workspace)}`;
				if (!parsed.options.has("--project")) flags += ` --project ${quote(projectOf(binding.parent))}`;
			}
			if (inbox && readsInbox(parsed)) flags += ` --for ${quote(inbox)}`;
			if (flags) edits.push({ start: invocation.executable.end, end: invocation.executable.end, value: flags });
			const owed = Object.fromEntries(Object.entries(extraEnv).filter(([name, value]) => !invocation.assignments.some(word => plainValue(word, name) === value)));
			edits.push(...prefixEdit(invocation, { ...owedPair(invocation, parsed.args, transcript), ...owed }));
		}
		return edits;
	}

	return {
		commands, variableCommand, call, readsOnly, folders, withTranscript, mcpCommands, mcpDelegate,
		readsOwnInbox: (command: string) => commands(command).some(invocation => readsInbox(shellOptions(invocation.words))),
		delegate: (command: string, teammate: string, binding?: Binding, transcript?: Transcript, extraEnv: Record<string, string> = {}, where?: Where, inbox?: string) => splice(command, delegateEdits(command, teammate, binding, transcript, extraEnv, where, inbox)),
	};
}

export type KataShell = ReturnType<typeof kataShell>;
