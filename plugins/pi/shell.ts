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
type Invocation = { executable: ShellWord; words: ShellWord[]; assignments: ShellWord[]; directories: string[]; inject: { at: number; raw: boolean }; proven: boolean; dir: string | null | undefined };
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
// The variable an assignment word names (`NAME=v` and `NAME+=v` alike).
const assignedName = (word: string) => word.slice(0, word.indexOf("=")).replace(/\+$/, "");
// The words of one simple command, and the bodies of the heredocs fed to it.
export type Segment = { words: ShellWord[]; bodies: string[]; end: string; depth: number; unsafe?: boolean; fresh?: boolean };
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
// Splits a command at `;`, `&`, `|`, parentheses and newlines. Quoted arguments are data, except a substitution inside double
// quotes, and so are heredoc bodies (a body belongs to the command whose line holds its `<<`); this lexer never infers whether a
// test/commit command proves completion. A substitution (`$( )`, backticks, `$(( ))`), quoted or not, stays inside the word it
// sits in, which continues after it; its commands are segments at depth + 1, listed after the segment of that word. A segment
// that opens a subshell or substitution is `fresh`.
// The state of one `case` statement: awaiting `in`, reading patterns, or in a body.
type CaseState = "head" | "pattern" | "body";
type Frame = { kind: "group" | "paren" | "backtick"; owner: Segment; word?: ShellWord; at: number; cases: CaseState[] };
export function commandSegments(command: string): Segment[] {
	const segments: Segment[] = [{ words: [], bodies: [], end: "", depth: 0 }];
	let cur = segments[0], lastSplit = "";
	let depth = 0;
	const open = (fresh: boolean) => { cur = { words: [], bodies: [], end: "", depth, fresh }; segments.push(cur); };
	const split = (operator: string) => { if (operator !== "\n") cur.unsafe = true; cur.end = operator; lastSplit = operator; open(operator === "("); };
	const arithmetic: { end: number; substAt: number; frame?: Frame }[] = [];
	const frames: Frame[] = [], rootCases: CaseState[] = [];
	// Segments that hold a word other than a reserved one: a `case` or `esac` is a command only before any.
	const started = new WeakSet<Segment>();
	// The `case` statements open in the innermost frame: awaiting `in` (head), reading patterns, or in a body. A pattern's `)` is not a frame's.
	const caseStack = () => frames.at(-1)?.cases ?? rootCases;
	const caseWord = (value: string) => {
		const cases = caseStack(), first = !started.has(cur);
		if (!RESERVED.has(value)) started.add(cur);
		if (first && value === "case") cases.push("head");
		else if (value === "esac" && (first || cases.at(-1) === "pattern")) cases.pop();
		else if (!first && value === "in" && cases.at(-1) === "head") cases[cases.length - 1] = "pattern";
	};
	// Where the `((` at `open` closes when it is an arithmetic command or expansion: the matching `)` of the second parenthesis, found for all of them in one pass.
	let matches: Int32Array | undefined;
	const matchOf = (open: number) => {
		if (!matches) {
			matches = new Int32Array(command.length).fill(-1);
			const stack: number[] = [];
			for (let n = 0; n < command.length; n++) {
				if (command[n] === "(") stack.push(n);
				else if (command[n] === ")") { const from = stack.pop(); if (from !== undefined) matches[from] = n; }
			}
		}
		return matches[open];
	};
	let lastWord: ShellWord | undefined, joinable: ShellWord | undefined;
	// A word that takes substitution text is, while that text is the source as written, a slice of the command taken when its value is
	// read; otherwise its pieces are joined then. Nested substitutions would otherwise copy their text into every enclosing word.
	const pieces = new WeakMap<ShellWord, { parts: string[]; joined?: string; raw: boolean; end: number }>();
	const append = (word: ShellWord, at: number, end: number) => {
		let state = pieces.get(word);
		if (!state) {
			const made: { parts: string[]; joined?: string; raw: boolean; end: number } = { parts: [word.value], raw: word.value === command.slice(word.start, at), end: at };
			state = made;
			pieces.set(word, made);
			Object.defineProperty(word, "value", {
				enumerable: true, configurable: true,
				get: () => made.joined ??= made.raw ? command.slice(word.start, made.end) : made.parts.join(""),
				set: (text: string) => { made.parts = [text]; made.joined = text; made.raw = false; },
			});
		}
		if (state.end !== at) state.raw = false;
		state.parts.push(command.slice(at, end));
		state.end = end;
		state.joined = undefined;
	};
	// The substitution `frame` ends at `end`: its word takes the text and the word's segment takes the next words again.
	const close = (frame: Frame, end: number) => {
		cur.unsafe = true; cur.end = ")";
		cur = frame.owner;
		const word = frame.word!;
		append(word, frame.at, end); word.end = end;
		lastWord = joinable = word;
	};
	// The word a substitution opening at `at` belongs to: the one that ends right there, else a new one.
	const wordAt = (at: number) => {
		if (lastWord?.end === at) return lastWord;
		const word = { value: "", start: at, end: at };
		cur.words.push(word);
		started.add(cur);
		return word;
	};
	let i = 0, backtick = false, heredoc: string | undefined, dashed = false, owner: Segment | undefined, wantDelimiter = false, wantDash = false, hereString = false, heredocQuoted = false;
	const continued = (at: number) => command.slice(at, at + 2) === "\\\n" ? 2 : 0;
	// Words stopped inside a double-quoted string at a substitution, so the substitution is lexed; each goes on inside its quote after it.
	const resumeInQuote = new WeakSet<ShellWord>();
	// Here-strings stopped that way: each becomes its command's input once it is whole.
	const pendingHereStrings = new WeakSet<ShellWord>();
	// Reads the word at `i`, or the rest of `joinable` when it ends at `i`.
	const readWord = () => {
		const arith = arithmetic.at(-1);
		const resumed = joinable?.end === i ? joinable : undefined;
		joinable = undefined;
		const start = resumed?.start ?? i;
		let value = resumed?.value ?? "", quote = resumed && resumeInQuote.delete(resumed) ? '"' : "", redirectAt = -1, dollarAt = -1, ansi = false, stopped = false;
		while (i < command.length) {
			const char = command[i];
			if (quote !== "'" && continued(i)) { i += 2; continue; }
			if (!quote && (char === "&" || char === "|") && redirectAt === i - 1) { value += char; i++; continue; }
			if (!quote && (/[\s()`]/.test(char) || (char === "<" && command[i + 1] === "<" && (!arith || arith.substAt)) || (";&|".includes(char) && (!arith || arith.substAt)))) break;
			if (char === "\\" && (quote !== "'" || ansi)) { value += command[i + 1] || ""; i += 2; continue; }
			if (char === quote) { quote = ""; ansi = false; i++; continue; }
			if (!quote && (char === "'" || char === '"')) { quote = char; ansi = char === "'" && dollarAt >= 0 && dollarAt === i - 1; i++; continue; }
			if (!quote && char === "$") dollarAt = i;
			if (quote !== "'" && (char === "`" || (char === "$" && command[i + 1] === "("))) cur.unsafe = true;
			// A substitution in double quotes runs as code, as an unquoted one does (a heredoc delimiter stays text).
			if (quote === '"' && !wantDelimiter && (char === "`" || (char === "$" && command[i + 1] === "("))) {
				if (char === "$") { value += char; i++; }
				stopped = true; break;
			}
			if (!quote && (char === "<" || char === ">")) { redirectAt = i; cur.unsafe = true; }
			value += char; i++;
		}
		if (wantDelimiter) { heredoc = value; dashed = wantDash; heredocQuoted = /['"\\]/.test(command.slice(start, i)); owner = cur; wantDelimiter = false; return; }
		// A here-string is the next word, fed to the command as its input.
		if (hereString || (resumed && pendingHereStrings.has(resumed))) {
			hereString = false;
			const word = resumed ?? { value, start, end: i };
			if (resumed) { resumed.value = value; resumed.end = i; }
			if (stopped) { pendingHereStrings.add(word); resumeInQuote.add(word); lastWord = word; }
			else { pendingHereStrings.delete(word); cur.bodies.push(value); }
			return;
		}
		if (resumed) { resumed.value = value; resumed.end = i; lastWord = resumed; }
		else { caseWord(value); lastWord = { value, start, end: i }; cur.words.push(lastWord); }
		if (stopped) resumeInQuote.add(lastWord);
	};
	while (i < command.length) {
		if (joinable && joinable.end !== i) joinable = undefined;
		// A double-quoted word that stopped at a substitution goes on inside its quote, whatever character comes next.
		if (joinable && resumeInQuote.has(joinable)) { readWord(); continue; }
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
			if (!terminated) { cur.end = "<<"; break; }
			const body = lines.join("\n");
			owner!.bodies.push(body);
			if (!heredocQuoted && /`|\$\(/.test(body)) owner!.unsafe = true;
			if (i < 0) break;
			heredoc = undefined;
		}
		if (continued(i)) { i += 2; continue; }
		if (/\s/.test(command[i])) {
			// A newline ends the command it follows, also after a closing parenthesis (a subshell as the last word).
			if (command[i] === "\n" && (cur.words.length || lastSplit === ")")) split("\n");
			i++; continue;
		}
		if (command[i] === "#" && joinable?.end !== i) { const end = command.indexOf("\n", i); if (end < 0) break; i = end; continue; }
		const arith = arithmetic.at(-1);
		if (command[i] === "`") {
			backtick = !backtick;
			if (backtick) {
				depth++; if (arith && !arith.substAt) arith.substAt = depth;
				frames.push({ kind: "backtick", owner: cur, word: wordAt(i), at: i, cases: [] });
				cur.unsafe = true; open(true);
			} else {
				depth = Math.max(0, depth - 1); if (arith?.substAt && depth < arith.substAt) arith.substAt = 0;
				if (frames.at(-1)?.kind === "backtick") close(frames.pop()!, i + 1); else split(")");
			}
			i++; continue;
		}
		if (i === arith?.end) {
			i += 2; arithmetic.pop();
			if (arith.frame) { depth = Math.max(0, depth - 1); close(arith.frame, i); }
			continue;
		}
		if ((!arith || arith.substAt) && command.slice(i, i + 2) === "((") {
			// A double opening parenthesis can also start nested subshells. Skip only a complete arithmetic command.
			const match = matchOf(i + 1), at = match < 0 ? command.length : match;
			if (command.slice(at, at + 2) === "))") {
				// `$(( ))` inside a word: its text joins the word, and what it holds is a nested segment of its own.
				if (command[i - 1] === "$" && lastWord?.end === i) {
					depth++;
					const frame: Frame = { kind: "paren", owner: cur, word: lastWord, at: i, cases: [] };
					cur.unsafe = true; open(true);
					arithmetic.push({ end: at, substAt: 0, frame });
				} else arithmetic.push({ end: at, substAt: 0 });
				i += 2; continue;
			}
		}
		if ((!arith || arith.substAt) && command[i] === "&" && command[i + 1] === ">") { i++; continue; }

		if (";&|()".includes(command[i]) && (!arith || arith.substAt || "()".includes(command[i]))) {
			const char = command[i], cases = caseStack();
			let operator = (char === "&" && command[i + 1] === "&") || (char === "|" && "|&".includes(command[i + 1] || "\0")) ? char + command[i + 1] : char;
			if (char === ";" && cases.at(-1) === "body" && ";&".includes(command[i + 1] || "\0")) { operator = command.slice(i, i + (command.slice(i, i + 3) === ";;&" ? 3 : 2)); cases[cases.length - 1] = "pattern"; }
			if (char === "(" && cases.at(-1) === "pattern" && !(command[i - 1] === "$" && lastWord?.end === i)) { i++; continue; }
			if (char === "(") {
				depth++; if (arith && !arith.substAt && command[i - 1] === "$") arith.substAt = depth;
				if (command[i - 1] === "$" && lastWord?.end === i) {
					frames.push({ kind: "paren", owner: cur, word: lastWord, at: i, cases: [] });
					cur.unsafe = true; open(true);
					i++; continue;
				}
				frames.push({ kind: "group", owner: cur, at: i, cases: [] });
			}
			if (char === ")" && cases.at(-1) === "pattern") { cases[cases.length - 1] = "body"; split(")"); i++; continue; }
			if (char === ")") {
				depth = Math.max(0, depth - 1); if (arith?.substAt && depth < arith.substAt) arith.substAt = 0;
				const top = frames.at(-1);
				if (top && top.kind !== "backtick") {
					frames.pop();
					if (top.word) { close(top, i + 1); i++; continue; }
				}
			}
			split(operator); i += operator.length; continue;
		}
		if ((!arith || arith.substAt) && command.slice(i, i + 3) === "<<<") { cur.unsafe = true; i += 3; hereString = true; continue; }
		if ((!arith || arith.substAt) && command.slice(i, i + 2) === "<<") { wantDash = command[i + 2] === "-"; i += wantDash ? 3 : 2; wantDelimiter = true; continue; }
		readWord();
	}
	return segments;
}

export type Folder = string | null | undefined;
// `dir` below `base`: an absolute or home path as is, a path under an unknown folder unknown (`null`), else joined onto `base`.
export const foldDir = (base: Folder, dir: string): Folder => dir.startsWith("/") || dir.startsWith("~") ? dir : base === null ? null : !base ? dir : `${base.replace(/\/+$/, "")}/${dir}`;

// Where `cd`'s operands lead from `base`; unchanged for an option we do not know, unknown (`null`) for what the text does not show:
// `cd -`, a bare `cd`, and an operand the shell expands (`$`, a substitution, a glob character).
function cdFolder(base: Folder, operands: ShellWord[]): Folder {
	let at = 0;
	while (operands[at] && /^-[PLe@]+$/.test(operands[at].value)) at++;
	const literal = operands[at]?.value === "--";
	if (literal) at++;
	const target = operands[at]?.value;
	if (target === undefined || target === "-" || operands.some(word => /[$`*?[]/.test(word.value))) return null;
	return target.startsWith("-") && !literal ? base : foldDir(base, target);
}

// Whether a segment's end makes it a shell of its own: a pipe on its right, or a trailing `&`.
const detached = (end: string) => ["|", "|&", "&"].includes(end);

// Whether the segment is an `exit` or `return` that ends its own shell.
const exits = (segment: Segment) => {
	const context = commandContext(segment.words), program = context && segment.words[context.index]?.value;
	return (program === "exit" || program === "return") && !detached(segment.end);
};

// The segments of one list, linked at their own depth and its brace groups paired, found for all of them in one pass.
export function links(segments: Segment[]) {
	const next = new Int32Array(segments.length).fill(-1), previous = new Int32Array(segments.length).fill(-1), closer = new Map<number, number>();
	const last: number[] = [], open: number[][] = [];
	for (const [index, segment] of segments.entries()) {
		const { depth } = segment;
		last.length = Math.min(last.length, depth + 1);
		const before = last[depth];
		if (before !== undefined) { next[before] = index; previous[index] = before; }
		last[depth] = index;
		if (segment.fresh) open[depth] = [];
		const stack = open[depth] ??= [];
		if (segment.words[0]?.value === "}") { const from = stack.pop(); if (from !== undefined) closer.set(from, index); }
		for (let n = 0; segment.words[n]?.value === "{"; n++) stack.push(index);
	}
	return { next, previous, closer };
}

// The folder each segment runs in, and the operator before it in its own pipeline or list. A cd, pushd or popd moves the folder of
// what follows it in its own shell: a subshell or substitution gets a copy that ends with it, and a command on either side of
// `|`, `|&` or that ends with `&` is a shell of its own, as is a whole and-or list ending with `&` and a `{ }` group in a pipeline or
// followed by `&`. The folder is unknown (`null`) after `cd -`, a bare `cd`, `pushd`, `popd`, a cd the text does not show, a cd
// that runs only when the command before it fails or whose own failure the list tolerates (`cd a || cd b`; not `cd a || exit 1`,
// after which the rest runs only when the cd worked), and, once its list ends or at a `||`, a cd after `&&` that follows a command other than a cd.
export function segmentFolders(segments: Segment[], callFolder?: string): { dir: Folder; before: string }[] {
	const folders: Folder[] = [callFolder], ends: string[] = [""], starts: Folder[] = [callFolder], groups: { saved: Folder; start: Folder; piped: boolean; conditional: boolean; outerConditional: boolean }[][] = [[]];
	// Per brace frame: whether the folder is a cd that may not have run, and whether the last command was a cd.
	const conditional: boolean[] = [], afterCd: boolean[] = [];
	let linked: ReturnType<typeof links> | undefined;
	// Whether every branch after the `||` that ends segment `index` exits or returns: a command, or a `{ }` group whose last command is one.
	const failureExits = (index: number) => {
		const { next, previous, closer } = linked ??= links(segments);
		for (let at = next[index], from = index; at >= 0; at = next[from]) {
			let last = at, ends = segments[at];
			if (segments[at].words[0]?.value === "{") {
				const close = closer.get(at);
				if (close === undefined || previous[close] < 0) return false;
				last = close; ends = segments[previous[close]];
			}
			if (!exits(ends) || detached(segments[last].end)) return false;
			if (segments[last].end !== "||") return true;
			from = last;
		}
		return false;
	};
	return segments.map((segment, index) => {
		const { depth } = segment;
		folders.length = Math.min(folders.length, segment.fresh ? depth : depth + 1);
		if (segment.fresh) { ends[depth] = ""; groups[depth] = []; conditional[depth] = false; afterCd[depth] = false; }
		while (folders.length <= depth) folders.push(folders.at(-1));
		const before = ends[depth] ?? "";
		ends[depth] = segment.end;
		const pipedIn = ["|", "|&"].includes(before), chained = ["&&", "||"].includes(before);
		// A cd that may not have run is unknown from the end of its list, or at a `||` after it.
		if (conditional[depth] && (before === "||" || (!chained && !pipedIn))) { folders[depth] = null; conditional[depth] = false; }
		const dir = folders[depth];
		// An and-or list starts after anything but `&&`, `||` and `|`; its folder at that point is where a trailing `&` returns to.
		if (!pipedIn && !chained) starts[depth] = dir;
		const stack = groups[depth] ??= [];
		let opened = 0;
		for (; segment.words[opened]?.value === "{"; opened++) { stack.push({ saved: dir, start: starts[depth], piped: pipedIn, conditional: chained, outerConditional: conditional[depth] }); conditional[depth] = false; afterCd[depth] = false; }
		const context = commandContext(segment.words);
		const program = context && segment.words[context.index]?.value;
		// A pipe before a `{` belongs to the group, so a cd right after the brace still moves what follows it inside.
		if (context && (!pipedIn || opened) && !detached(segment.end)) {
			if (program === "cd") {
				folders[depth] = before === "||" || (segment.end === "||" && !failureExits(index)) ? null : cdFolder(dir, segment.words.slice(context.index + 1));
				if (before === "&&" && !afterCd[depth] && !opened) conditional[depth] = true;
			} else if (program === "pushd" || program === "popd") folders[depth] = null;
		}
		afterCd[depth] = program === "cd";
		const group = segment.words[0]?.value === "}" ? stack.pop() : undefined;
		if (group) { starts[depth] = group.start; conditional[depth] = group.outerConditional; afterCd[depth] = false; }
		if (segment.end === "&") { folders[depth] = starts[depth]; conditional[depth] = false; }
		if (group && segment.end !== "&" && (group.piped || ["|", "|&"].includes(segment.end))) folders[depth] = group.saved;
		else if (group?.conditional && segment.end !== "&" && folders[depth] !== group.saved) {
			// A cd in a group that may not have run: unknown at once before `||`, else once the outer list ends.
			if (segment.end === "||") folders[depth] = null; else conditional[depth] = true;
		}
		return { dir, before };
	});
}

// True when the lexer found one command without shell control, redirects or substitutions.
export function loneCommand(command: string): boolean {
	const segments = commandSegments(command);
	return segments.filter(segment => segment.words.length).length === 1 && segments.every(segment => !segment.unsafe);
}

// Inspect command positions only.
export function kataCommands(path: Pick<PathOps, "basename">, command: string, configuredExecutable = "kata", executableVars: readonly string[] = [], callFolder?: string): Invocation[] {
	const commands: Invocation[] = [];
	const segments = commandSegments(command);
	const places = segmentFolders(segments, callFolder);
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
		const context = commandContext(segment);
		if (!context) continue;
		const j = context.index;
		const executable = segment[j];
		const { dir, before } = places[index];
		const proven = !depth && !["||", "|", "|&"].includes(before)
			&& !segment.slice(0, j).some(word => word.value === "!") && suffix[index];
		if (executable && ((executable.value.endsWith("kata") && path.basename(executable.value) === "kata") || executable.value === configuredExecutable || executableVars.some(name => executable.value === `$${name}` || executable.value === `\${${name}}`))) commands.push({ executable, words: segment.slice(j + 1), assignments: context.assignments, directories: context.directories, inject: context.inject, proven, dir });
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
	for (const segment of commandSegments(command)) {
		const words = segment.words.filter(word => !RESERVED.has(word.value));
		const first = words.findIndex(word => !ASSIGNMENT.test(word.value));
		// Bare assignments persist; behind a setter builtin, its operands do. Anything else keeps them with that command.
		const set = first < 0 ? words : SETTERS.has(words[first].value) ? words.slice(first + 1) : [];
		for (const word of set) { const name = identity(word); if (name) return name; }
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
	// A removed `--teammate` value can hold a Kata call of its own; that call's edits go with the text they would change.
	const cuts = edits.filter(edit => edit.end > edit.start);
	const kept = edits.filter(edit => !cuts.some(cut => cut !== edit && cut.start <= edit.start && edit.start < cut.end && edit.end <= cut.end));
	for (const edit of kept.sort((a, b) => b.start - a.start)) command = command.slice(0, edit.start) + edit.value + command.slice(edit.end);
	return command;
}
