// Generated from core/shell.ts; edit there.
import { closeEnv, type PathOps, type Platform } from "./kata-cli";
import { projectOf, QUALIFIED_REF_ONLY, SHORT_ID_ONLY, type Binding } from "./model";

// Kata invocations inside a bash command, and the rewrite that pins a delegate's to its teammate.

export function quote(value: string): string { return `'${value.replace(/'/g, "'\\''")}'`; }
// `value` as is when it matches `plain` (a pattern of safe shell words), else quoted.
export const quoteIfNeeded = (value: string, plain: RegExp) => plain.test(value) ? value : quote(value);
// `env NAME='value' ... ` in front of a command; empty for no variables.
export function envPrefix(vars: Record<string, string>): string {
	const assignments = Object.entries(vars).map(([name, value]) => `${name}=${quote(value)}`);
	return assignments.length ? `env ${assignments.join(" ")} ` : "";
}

type ShellWord = { value: string; start: number; end: number };
// One Kata invocation: its executable, the words after it, and the `NAME=value` assignments before it.
type Invocation = { executable: ShellWord; words: ShellWord[]; assignments: ShellWord[]; directories: string[]; inject: { at: number; raw: boolean }; proven: boolean; dir?: string };
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
// The variable an assignment word names (`NAME=v` and `NAME+=v` alike).
const assignedName = (word: string) => word.slice(0, word.indexOf("=")).replace(/\+$/, "");
// The words of one simple command, and the bodies of the heredocs fed to it.
type Segment = { words: ShellWord[]; bodies: string[]; end: string; depth: number; unsafe?: boolean };
const RESERVED = new Set(["if", "then", "elif", "do", "else", "while", "until", "!", "{"]);
const PREFIXES = new Set(["command", "env", "time", "nohup", "exec", "timeout"]);
const PREFIX_VALUES: Record<string, Set<string>> = {
	env: new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "--env0-from"]), exec: new Set(["-a"]),
	timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
};

// Find the executable without losing the original words' offsets. Prefix options belong to their own command,
// and timeout also consumes a duration. Inspection and split-string modes, and lookup-changing forms we cannot rewrite, are left unseen.
export function commandContext(words: ShellWord[]): { index: number; assignments: ShellWord[]; directories: string[]; inject: { at: number; raw: boolean } } | undefined {
	let at = 0;
	const assignments = new Map<string, ShellWord>(), directories: string[] = [];
	// Where bare `NAME=value` words reach Kata: after the last `env`'s options and assignments (past any clearing option),
	// else before the first prefix other than `time` (nothing in the chain clears them), else `env NAME=value` right before the executable.
	let chainStart: number | undefined, envSlot: number | undefined, afterEnv = false;
	while (at < words.length) {
		const word = words[at].value;
		if (ASSIGNMENT.test(word)) { assignments.set(assignedName(word), words[at++]); continue; }
		if (RESERVED.has(word)) { at++; continue; }
		if (afterEnv) { envSlot = words[at].start; afterEnv = false; }
		if (!PREFIXES.has(word) && word !== "/usr/bin/env") {
			const slot = envSlot ?? chainStart;
			return { index: at, assignments: [...assignments.values()], directories, inject: slot !== undefined ? { at: slot, raw: true } : { at: words[at].start, raw: false } };
		}
		const prefix = word === "/usr/bin/env" ? "env" : word;
		if (prefix !== "time") chainStart ??= words[at].start;
		if (prefix === "env") afterEnv = true;
		let directory: string | undefined;
		at++;
		while (at < words.length && words[at].value.startsWith("-") && (words[at].value !== "-" || prefix === "env")) {
			const option = words[at++].value;
			if (option === "--") break;
			if (option === "-") { assignments.clear(); continue; }
			if (option.startsWith("--")) {
				const [flag, ...parts] = option.split("="), attached = parts.length ? parts.join("=") : undefined;
				if (prefix === "env" && flag === "--split-string") return undefined;
				if (prefix === "env" && (flag === "--ignore-environment" || flag === "--env0-from")) assignments.clear();
				if (PREFIX_VALUES[prefix]?.has(flag)) {
					const value = attached ?? words[at++]?.value;
					if (value === undefined) return undefined;
					if (prefix === "env" && flag === "--unset") assignments.delete(value);
					if (prefix === "env" && flag === "--chdir") directory = value;
				}
				continue;
			}
			for (let n = 1; n < option.length; n++) {
				const flag = `-${option[n]}`;
				if ((prefix === "command" && (flag === "-v" || flag === "-V")) || (prefix === "env" && (flag === "-S" || flag === "-P")) || (prefix === "exec" && flag === "-c")) return undefined;
				if (prefix === "env" && flag === "-i") assignments.clear();
				if (PREFIX_VALUES[prefix]?.has(flag)) {
					const value = option.slice(n + 1) || words[at++]?.value;
					if (value === undefined) return undefined;
					if (prefix === "env" && flag === "-u") assignments.delete(value);
					if (prefix === "env" && flag === "-C") directory = value;
					break;
				}
			}
		}
		if (directory !== undefined) directories.push(directory);
		if (prefix === "timeout") at++;
	}
	return undefined;
}
// Splits a command at `;`, `&`, `|`, parentheses and newlines. Quoted arguments and heredoc bodies are data (a body belongs to the
// command whose line holds its `<<`); this lexer never infers whether a test/commit command proves completion.
export function commandSegments(command: string): Segment[] {
	const segments: Segment[] = [{ words: [], bodies: [], end: "", depth: 0 }];
	let depth = 0;
	const split = (operator: string) => { if (operator !== "\n") segments.at(-1)!.unsafe = true; segments.at(-1)!.end = operator; segments.push({ words: [], bodies: [], end: "", depth }); };
	const arithmetic: { end: number; substAt: number }[] = [];
	let i = 0, backtick = false, heredoc: string | undefined, dashed = false, owner: Segment | undefined, wantDelimiter = false, wantDash = false, hereString = false, heredocQuoted = false;
	const continued = (at: number) => command.slice(at, at + 2) === "\\\n" ? 2 : 0;
	while (i < command.length) {
		if (command[i] === "\n" && heredoc) {
			// The body ends at a line that is the delimiter; `<<-` also allows leading tabs before it and strips them from the body.
			const lines: string[] = [];
			let lineStart = i + 1, terminated = false;
			while (lineStart <= command.length) {
				const lineEnd = command.indexOf("\n", lineStart), stop = lineEnd < 0 ? command.length : lineEnd;
				const line = command.slice(lineStart, stop), text = dashed ? line.replace(/^\t+/, "") : line;
				if (text === heredoc) { terminated = true; i = lineEnd; break; }
				if (lineEnd < 0) break;
				lines.push(text);
				lineStart = lineEnd + 1;
			}
			// An unterminated heredoc ends the lexer early: the status after it is unknown, so nothing before it is proven.
			if (!terminated) { segments.at(-1)!.end = "<<"; break; }
			const body = lines.join("\n");
			owner!.bodies.push(body);
			if (!heredocQuoted && /`|\$\(/.test(body)) owner!.unsafe = true;
			if (i < 0) break;
			heredoc = undefined;
		}
		if (continued(i)) { i += 2; continue; }
		if (/\s/.test(command[i])) {
			// A newline ends the command it follows, also after a closing parenthesis or backtick (a subshell or substitution as the last word).
			if (command[i] === "\n" && (segments.at(-1)!.words.length || segments.at(-2)?.end === ")")) split("\n");
			i++; continue;
		}
		if (command[i] === "#") { const end = command.indexOf("\n", i); if (end < 0) break; i = end; continue; }
		let arith = arithmetic.at(-1);
		if (command[i] === "`") {
			backtick = !backtick;
			if (backtick) { depth++; if (arith && !arith.substAt) arith.substAt = depth; }
			else { depth = Math.max(0, depth - 1); if (arith?.substAt && depth < arith.substAt) arith.substAt = 0; }
			split(backtick ? "(" : ")"); i++; continue;
		}
		if (i === arith?.end) { i += 2; arithmetic.pop(); continue; }
		if ((!arith || arith.substAt) && command.slice(i, i + 2) === "((") {
			// A double opening parenthesis can also start nested subshells. Skip only a complete arithmetic command.
			let at = i + 2, nested = 0;
			while (at < command.length) {
				if (command[at] === "(") nested++;
				else if (command[at] === ")") {
					if (nested) nested--;
					else break;
				}
				at++;
			}
			if (command.slice(at, at + 2) === "))") { arithmetic.push({ end: at, substAt: 0 }); i += 2; continue; }
		}
		if ((!arith || arith.substAt) && command[i] === "&" && command[i + 1] === ">") { i++; continue; }

		if (";&|()".includes(command[i]) && (!arith || arith.substAt || "()".includes(command[i]))) {
			const char = command[i], operator = (char === "&" && command[i + 1] === "&") || (char === "|" && "|&".includes(command[i + 1] || "\0")) ? char + command[i + 1] : char;
			if (char === "(") { depth++; if (arith && !arith.substAt && command[i - 1] === "$") arith.substAt = depth; }
			if (char === ")") { depth = Math.max(0, depth - 1); if (arith?.substAt && depth < arith.substAt) arith.substAt = 0; }
			split(operator); i += operator.length; continue;
		}
		if ((!arith || arith.substAt) && command.slice(i, i + 3) === "<<<") { segments.at(-1)!.unsafe = true; i += 3; hereString = true; continue; }
		if ((!arith || arith.substAt) && command.slice(i, i + 2) === "<<") { wantDash = command[i + 2] === "-"; i += wantDash ? 3 : 2; wantDelimiter = true; continue; }
		const start = i;
		let value = "", open = "", redirectAt = -1, dollarAt = -1, ansi = false;
		while (i < command.length) {
			const char = command[i];
			if (open !== "'" && continued(i)) { i += 2; continue; }
			if (!open && (char === "&" || char === "|") && redirectAt === i - 1) { value += char; i++; continue; }
			if (!open && (/[\s()`]/.test(char) || (char === "<" && command[i + 1] === "<" && (!arith || arith.substAt)) || (";&|".includes(char) && (!arith || arith.substAt)))) break;
			if (char === "\\" && (open !== "'" || ansi)) { value += command[i + 1] || ""; i += 2; continue; }
			if (char === open) { open = ""; ansi = false; i++; continue; }
			if (!open && (char === "'" || char === '"')) { open = char; ansi = char === "'" && dollarAt >= 0 && dollarAt === i - 1; i++; continue; }
			if (!open && char === "$") dollarAt = i;
			if (open !== "'" && (char === "`" || (char === "$" && command[i + 1] === "("))) segments.at(-1)!.unsafe = true;
			if (!open && (char === "<" || char === ">")) { redirectAt = i; segments.at(-1)!.unsafe = true; }
			value += char; i++;
		}
		// A here-string is the next word, fed to the command as its input.
		if (hereString) { segments.at(-1)!.bodies.push(value); hereString = false; continue; }
		if (wantDelimiter) { heredoc = value; dashed = wantDash; heredocQuoted = /['"\\]/.test(command.slice(start, i)); owner = segments.at(-1); wantDelimiter = false; continue; }
		segments.at(-1)!.words.push({ value, start, end: i });
	}
	return segments;
}

export const foldDir = (base: string | undefined, dir: string) => dir.startsWith("/") || dir.startsWith("~") || !base ? dir : `${base.replace(/\/+$/, "")}/${dir}`;

// True when the lexer found one command without shell control, redirects or substitutions.
export function loneCommand(command: string): boolean {
	const segments = commandSegments(command);
	return segments.filter(segment => segment.words.length).length === 1 && segments.every(segment => !segment.unsafe);
}

// Inspect command positions only.
export function kataCommands(path: Pick<PathOps, "basename">, command: string, configuredExecutable = "kata", executableVars: readonly string[] = [], callFolder?: string): Invocation[] {
	const commands: Invocation[] = [];
	const segments = commandSegments(command);
	const folders: (string | undefined)[] = [callFolder];
	const suffix: boolean[] = [];
	let next: boolean | undefined;
	for (let index = segments.length - 1; index >= 0; index--) {
		const part = segments[index];
		if (part.depth > 0) continue;
		if (next === undefined && !part.words.length && ["", ";", "\n"].includes(part.end)) continue;
		next = part.end === "(" ? next ?? true : next === undefined ? ["", ";", "\n"].includes(part.end) : part.end === "&&" && next;
		suffix[index] = next;
	}
	for (let index = 0; index < segments.length; index++) {
		const { words: segment, depth } = segments[index];
		const before = index ? segments[index - 1].end : "";
		const context = commandContext(segment);
		if (!context) continue;
		const j = context.index;
		const executable = segment[j];
		// A `cd` in a subshell or substitution ends with it: each depth keeps its own folder, starting from its parent's.
		if (depth > folders.length - 1) while (folders.length <= depth) folders.push(folders.at(-1));
		else folders.length = depth + 1;
		if (executable?.value === "cd" && segment[j + 1] && !segment[j + 1].value.startsWith("-")) folders[depth] = foldDir(folders[depth], segment[j + 1].value);
		const dir = folders[depth];
		const proven = !depth && !["||", "|", "|&"].includes(before)
			&& !segment.slice(0, j).some(word => word.value === "!") && suffix[index];
		if (executable && (path.basename(executable.value) === "kata" || executable.value === configuredExecutable || executableVars.some(name => executable.value === `$${name}` || executable.value === `\${${name}}`))) commands.push({ executable, words: segment.slice(j + 1), assignments: context.assignments, directories: context.directories, inject: context.inject, proven, dir });
	}
	return commands;
}

export const VALUE_OPTIONS = new Set(["--body", "--body-file", "--message", "-m", "--comment", "--evidence", "--test", "--commit", "--pr", "--reviewed", "--reason", "--idempotency-key", "--parent", "--related", "--blocked-by", "--blocks", "--meta", "--owner", "--label", "--priority", "--if-match", "--if-value", "--workspace", "--project", "--teammate", "--as", "--for", "--format", "--daemon", "--title", "--ttl", "--since", "--kind", "--thread", "--until", "--reply", "--refute", "--supersede", "--re", "--to", "--repeat", "--timezone", "--confirm", "--expect-owner", "--docbank", "--duplicate-of", "--superseded-by", "--refs-from", "--poll-interval", "--timeout", "--connector", "--external", "--use", "--adopt", "--version", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "-o", "--output"]);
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

// Whose session a close records: `id` under `agent`, with the recording switch read from `env` (see `closeEnv`).
type Transcript = { env: Pick<Platform["env"], "get">; agent: string; id: string | undefined };

export function inject(invocation: Invocation, vars: Record<string, string>): { at: number; text: string } {
	const text = invocation.inject.raw ? Object.entries(vars).map(([name, value]) => `${name}=${quote(value)}`).join(" ") : envPrefix(vars).trimEnd();
	return { at: invocation.inject.at, text: text ? `${text} ` : "" };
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
export function transcriptCommand(path: Pick<PathOps, "basename">, command: string, executable: string, executableVars: readonly string[], transcript: Transcript): string {
	for (const invocation of kataCommands(path, command, executable, executableVars).reverse()) {
		const owed = owedPair(invocation, shellOptions(invocation.words).args, transcript);
		if (owed) { const edit = inject(invocation, owed); command = command.slice(0, edit.at) + edit.text + command.slice(edit.at); }
	}
	return command;
}

// The variables Kata reads for who a call is attributed to and whose inbox it reads; a delegate's plugin sets them, so a delegate may not.
const IDENTITY_VARS = new Set(["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"]);
const SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
// The identity variable `command` sets for a Kata call (as prefix words or behind `env`, unless `env -u`/`-i` clears it) or for
// the shell that runs it past the segment: a bare assignment-only segment or an export/declare/typeset/readonly/local naming it.
// Prefix assignments on any other command stay with that command and are not looked at.
function identityAssignment(path: Pick<PathOps, "basename">, command: string, executable: string, executableVars: readonly string[]): string | undefined {
	const identity = (word: ShellWord) => ASSIGNMENT.test(word.value) && IDENTITY_VARS.has(assignedName(word.value)) ? assignedName(word.value) : undefined;
	for (const invocation of kataCommands(path, command, executable, executableVars)) {
		for (const word of invocation.assignments) { const name = identity(word); if (name) return name; }
	}
	const segments = commandSegments(command);
	for (const [index, segment] of segments.entries()) {
		const words = segment.words.filter(word => !RESERVED.has(word.value));
		const first = words.findIndex(word => !ASSIGNMENT.test(word.value));
		// Bare assignments persist; behind a setter builtin, its operands do. Anything else keeps them with that command.
		const set = first < 0 ? (segment.end === "(" ? [] : words) : SETTERS.has(words[first].value) ? words.slice(first + 1) : [];
		for (const word of set) { const name = identity(word); if (name) return name; }
		// The lexer splits a word at a substitution (`NAME=$(...)`, ``NAME=`...` ``): the command that the assignment belongs to
		// continues in the segment after the substitution closes.
		const last = words.at(-1), name = segment.end === "(" && last ? identity(last) : undefined;
		if (!name) continue;
		let resume = index + 1;
		while (resume < segments.length && segments[resume].depth > segment.depth) resume++;
		const joined = [...words, ...(segments[resume]?.words ?? [])];
		const context = commandContext(joined);
		if (!context) return name;
		const program = joined[context.index].value;
		if (SETTERS.has(program) || path.basename(program) === "kata" || program === executable || executableVars.some(variable => program === `$${variable}` || program === `\${${variable}}`)) {
			if (context.assignments.some(word => identity(word))) return name;
		}
	}
	return undefined;
}

// Whether every Kata invocation of `command` already carries what `delegateCommand` would add (exactly the teammate, with a
// binding `--workspace` and `--project`, and a close's transcript pair) and none uses `--as`, which it refuses. Kept beside
// `delegateCommand`: what it adds must be checked here too.
export function delegateRouted(path: Pick<PathOps, "basename">, command: string, executable: string, executableVars: readonly string[], teammate: string, binding?: Binding, transcript?: Transcript): boolean {
	if (identityAssignment(path, command, executable, executableVars)) return false;
	return kataCommands(path, command, executable, executableVars).every(invocation => {
		const parsed = shellOptions(invocation.words);
		return !parsed.options.has("--as") && (parsed.occurrences.get("--teammate")?.length ?? 0) === 1 && parsed.value("--teammate") === teammate
			&& (!binding || (parsed.options.has("--workspace") && parsed.options.has("--project")))
			&& !owedPair(invocation, parsed.args, transcript);
	});
}

export function delegateCommand(path: Pick<PathOps, "basename">, command: string, executable: string, executableVars: readonly string[], teammate: string, binding?: Binding, transcript?: Transcript, extraEnv: Record<string, string> = {}): string {
	const assigned = identityAssignment(path, command, executable, executableVars);
	if (assigned) throw new Error(`Kata subagents keep the current actor, and the plugin sets your identity. Do not assign ${assigned}; KATA_AUTHOR, KATA_TEAMMATE and KATA_INBOX_USER are not permitted.`);
	const edits: { start: number; end: number; value: string }[] = [];
	for (const invocation of kataCommands(path, command, executable, executableVars)) {
		const parsed = shellOptions(invocation.words);
		if (parsed.options.has("--as")) throw new Error("Kata subagents keep the current actor. Use your assigned --teammate; --as is not permitted.");
		for (const previous of parsed.occurrences.get("--teammate") ?? []) edits.push({ start: previous[0].start, end: previous.at(-1)!.end, value: "" });
		let flags = ` --teammate ${quote(teammate)}`;
		if (binding) {
			if (!parsed.options.has("--workspace")) flags += ` --workspace ${quote(binding.workspace)}`;
			if (!parsed.options.has("--project")) flags += ` --project ${quote(projectOf(binding.parent))}`;
		}
		edits.push({ start: invocation.executable.end, end: invocation.executable.end, value: flags });
		// The session the host names for the delegate: its own where it has one, else the lead's that holds its transcript.
		// Without it a close would record whatever pair the process carries.
		const prefix = inject(invocation, { ...owedPair(invocation, parsed.args, transcript), ...extraEnv });
		if (prefix.text) edits.push({ start: prefix.at, end: prefix.at, value: prefix.text });
	}
	for (const edit of edits.sort((a, b) => b.start - a.start)) command = command.slice(0, edit.start) + edit.value + command.slice(edit.end);
	return command;
}
