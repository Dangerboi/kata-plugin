// Generated from core/shell-lex.ts; edit there.
export function quote(value: string): string { return `'${value.replace(/'/g, "'\\''")}'`; }
export const quoteIfNeeded = (value: string, plain: RegExp) => plain.test(value) ? value : quote(value);


// `literal`: the word starts with a quote or a backslash (not one that continues the line), so the shell expands no `~` in it.
export type ShellWord = { value: string; start: number; end: number; literal?: boolean };
// A redirection of a segment: its leading fd (`""` when none), operator (`>`, `>>`, `>|`, `<`, ...) and target word. `literal`: the target is not tilde-expanded.
type Redirect = { fd: string; op: string; target: string; literal: boolean };
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
export const assignedName = (word: string) => word.slice(0, word.indexOf("=")).replace(/\+$/, "");
// `bodies`: the heredocs and here-strings on stdin (those for another fd are left out, and `leftOut` marks a segment whose heredoc body was). `unclosed`: a quote, or a `(` or backtick, never closed.
type Segment = { words: ShellWord[]; bodies: string[]; end: string; depth: number; unsafe?: boolean; fresh?: boolean; holdsRedirection?: boolean; redirects?: Redirect[]; unclosed?: boolean; leftOut?: boolean };
// The fd a redirection starts with: digits, or a `{name}` the shell fills in.
const FD_TEXT = String.raw`\d+|\{[A-Za-z_]\w*\}`;
const FD = new RegExp(`^(?:${FD_TEXT})$`);
const REDIRECT_PARTS = new RegExp(`^(${FD_TEXT})?([<>][<>|&]*)([^]*)$`);
const isRedirect = (word: string) => { const parts = REDIRECT_PARTS.exec(word); return !!parts && !parts[3]; };
const LITERAL_START = /^\$?["'\\]/;
// `text` is the start of a word; a backslash before a newline joins lines and is no part of it.
const literalStart = (text: string) => LITERAL_START.test(text.replace(/\\\n/g, ""));
const ANSI_ESCAPES: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
// The text of the `$'…'` escape at `at` (a backslash) and where it ends; an unknown or out-of-range escape keeps its backslash, as the
// shell does (`\U110000` stays as written; the shell's bytes for it depend on the locale), and a NUL (`\0`, `\x00`, `\c@`) is returned
// as "\0" for the caller to cut the string at. Escapes written as UTF-16 halves (`\uD83D\uDE00`) join into one character here, where
// the shell writes each half as its own bytes.
function ansiEscape(text: string, at: number): [string, number] {
	const next = text[at + 1] ?? "";
	if (next in ANSI_ESCAPES) return [ANSI_ESCAPES[next], at + 2];
	if (next === "c") {
		// `\c` before the closing quote or at the end stands for itself. A backslash after it gives 0x1c, and the character after that
		// is taken literally, a quote included; `\c\\` is one escape, and `\c?` gives 0x7f. A character past ASCII gives its first UTF-8
		// byte masked to the low five bits followed by the rest of its bytes; a masked byte of 0 (U+0800-U+0FFF) is a NUL and ends the string.
		const control = text.codePointAt(at + 2);
		if (control === undefined || control === 39) return ["\\c", at + 2];
		if (control === 92) { const literal = text[at + 3] ?? ""; return ["\x1c" + (literal === "\\" ? "" : literal), at + 4]; }
		const bytes = new TextEncoder().encode(String.fromCodePoint(control)), first = control === 63 ? 127 : bytes[0] & 0x1f;
		return [first ? String.fromCharCode(first, ...bytes.slice(1)) : "\0", at + 2 + (control > 0xffff ? 2 : 1)];
	}
	const coded = (pattern: RegExp) => pattern.exec(text.slice(at + 1, at + 10));
	const hex = next === "x" ? coded(/^x([0-9a-fA-F]{1,2})/) : next === "u" ? coded(/^u([0-9a-fA-F]{1,4})/) : next === "U" ? coded(/^U([0-9a-fA-F]{1,8})/) : null;
	if (hex) { const code = parseInt(hex[1], 16); return code <= 0x10ffff ? [String.fromCodePoint(code), at + 1 + hex[0].length] : ["\\" + next, at + 2]; }
	const octal = coded(/^[0-7]{1,3}/);
	if (octal) return [String.fromCharCode(parseInt(octal[0], 8) & 0xff), at + 1 + octal[0].length];
	return ["\\" + next, at + 2];
}
// Whether a word is one of `names`. A Set lookup hashes the whole string, and a word holding nested substitutions is as long as its text: longer words skip it.
export function oneOf(...names: string[]): (word: string | undefined) => boolean {
	const set = new Set(names), longest = Math.max(...names.map(name => name.length));
	return word => word !== undefined && word.length <= longest && set.has(word);
}
export const isReserved = oneOf("if", "then", "elif", "do", "else", "while", "until", "!", "{");
const isPrefix = oneOf("command", "env", "time", "nohup", "exec", "timeout");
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
		if (isReserved(word)) { at++; continue; }
		if (afterEnv) { envSlot = words[at].start; afterEnv = false; }
		if (!isPrefix(word) && word !== "/usr/bin/env") {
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
type CaseState = "head" | "pattern" | "body";
type Frame = { kind: "group" | "paren" | "backtick"; owner: Segment; word?: ShellWord; at: number; cases?: CaseState[] };
// Most segments hold no heredoc; they share one empty list rather than each allocating its own.
const NO_BODIES: string[] = [];
// Only a heredoc or here-string on fd 0 is stdin; one for another fd (`3<<<x`) is no body.
const stdinFd = (fd: string) => fd === "" || fd === "0";
const addBody = (segment: Segment, body: string) => { if (segment.bodies === NO_BODIES) segment.bodies = []; segment.bodies.push(body); };
const NO_WORDS: ShellWord[] = [];
const addWord = (segment: Segment, word: ShellWord) => { if (segment.words === NO_WORDS) segment.words = []; segment.words.push(word); };
// Splits a command at `;`, `&`, `|`, parentheses and newlines. A segment's words leave out redirections and their targets (a segment
// with one is `holdsRedirection`, also when it holds nothing else). Quoted arguments are data, except a substitution inside double
// quotes, and so are heredoc bodies (a body belongs to the command whose line holds its `<<`); this lexer never infers whether a
// test/commit command proves completion. A substitution (`$( )`, backticks, `$(( ))`), quoted or not, stays inside the word it
// sits in, which continues after it; its commands are segments at depth + 1, listed after the segment of that word. A segment
// that opens a subshell or substitution is `fresh`.
export function commandSegments(command: string): Segment[] {
	const segments: Segment[] = [{ words: NO_WORDS, bodies: NO_BODIES, end: "", depth: 0 }];
	let cur = segments[0], lastSplit = "";
	let depth = 0;
	const open = (fresh: boolean) => { cur = { words: NO_WORDS, bodies: NO_BODIES, end: "", depth, fresh }; segments.push(cur); };
	const split = (operator: string) => { if (operator !== "\n") cur.unsafe = true; cur.end = operator; lastSplit = operator; open(operator === "("); };
	const arithmetic: { end: number; substAt: number; frame?: Frame }[] = [];
	const frames: Frame[] = [], rootCases: CaseState[] = [];
	// Segments that hold a word other than a reserved one: a `case` or `esac` is a command only before any.
	const started = new Set<Segment>();
	// The `case` statements open in the innermost frame: awaiting `in` (head), reading patterns, or in a body. A pattern's `)` is not a frame's.
	// A frame's `case` list exists once it holds one; reads of a frame without one see this empty list.
	const NO_CASES: CaseState[] = [];
	const caseStack = () => { const frame = frames.at(-1); return frame ? frame.cases ?? NO_CASES : rootCases; };
	const openCases = () => { const frame = frames.at(-1); return frame ? frame.cases ??= [] : rootCases; };
	const caseWord = (value: string) => {
		const cases = caseStack(), first = !started.has(cur);
		if (!isReserved(value)) started.add(cur);
		if (first && value === "case") openCases().push("head");
		else if (value === "esac" && (first || cases.at(-1) === "pattern")) cases.pop();
		else if (!first && value === "in" && cases.at(-1) === "head") cases[cases.length - 1] = "pattern";
	};
	// Where the `((` at `open` closes when it is an arithmetic command or expansion: the matching `)` of the second parenthesis.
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
	const pieces = new Map<ShellWord, { parts: string[]; joined?: string; raw: boolean; end: number }>();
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
	const close = (frame: Frame, end: number) => {
		cur.unsafe = true; cur.end = ")";
		cur = frame.owner;
		const word = frame.word!;
		append(word, frame.at, end); word.end = end;
		lastWord = joinable = word;
	};
	const wordAt = (at: number) => {
		if (lastWord?.end === at) return lastWord;
		const word = { value: "", start: at, end: at };
		if (awaitingTarget === cur) awaitingTarget = undefined;
		else { addWord(cur, word); started.add(cur); }
		return word;
	};
	let i = 0, backtick = false, heredoc: string | undefined, dashed = false, owner: Segment | undefined, wantDelimiter = false, wantDash = false, hereString = false, heredocQuoted = false, hereFd = "", heredocFd = "", stringFd = "";
	const continued = (at: number) => command.slice(at, at + 2) === "\\\n" ? 2 : 0;
	// What a word cut by a substitution goes on with: inside its double quote, and the `${` depth it was left in.
	const resume = new Map<ShellWord, { inQuote: boolean; brace: number }>();
	// A segment's words leave out redirections; the word after a bare redirection operator is its target and is left out too.
	let awaitingTarget: Segment | undefined, processAt = -1, pending: { fd: string; op: string } | undefined;
	const addRedirect = (fd: string, op: string, target: string, literal: boolean) => (cur.redirects ??= []).push({ fd, op, target, literal });
	const pendingHereStrings = new Set<ShellWord>();
	// The fd of a here-string whose word waits for the rest of its quote, which a substitution inside may have interrupted.
	const stringFds = new Map<ShellWord, string>();
	const readWord = () => {
		const arith = arithmetic.at(-1);
		const resumed = joinable?.end === i ? joinable : undefined;
		joinable = undefined;
		const start = resumed?.start ?? i;
		const live = !arith || !!arith.substAt;
		const resuming = resumed && resume.get(resumed);
		if (resumed) resume.delete(resumed);
		let value = resumed?.value ?? "", quote = resuming?.inQuote ? '"' : "", redirectAt = -1, dollarAt = -1, ansi = false, stopped = false, redirection = false, quoted = false, brace = resuming?.brace ?? 0;
		while (i < command.length) {
			const char = command[i];
			if (quote !== "'" && continued(i)) { i += 2; continue; }
			if (!quote && (char === "&" || char === "|") && redirectAt === i - 1) { value += char; i++; continue; }
			if (!quote && (/[\s()`]/.test(char) || (char === "<" && command[i + 1] === "<" && live) || (";&|".includes(char) && live))) break;
			if (char === "\\" && (quote !== "'" || ansi)) {
				if (ansi) { const [text, next] = ansiEscape(command, i); i = next; if (text === "\0") { while (i < command.length && command[i] !== "'") i += command[i] === "\\" ? 2 : 1; } else value += text; } else { value += command[i + 1] || ""; i += 2; }
				continue;
			}
			if (char === quote) { quote = ""; ansi = false; i++; continue; }
			if (!quote && (char === "'" || char === '"')) { quote = char; quoted = true; const expanded = dollarAt >= 0 && dollarAt === i - 1; ansi = char === "'" && expanded; if (expanded) value = value.slice(0, -1); i++; continue; }
			if (!quote && char === "$" && command[i + 1] === "{") { brace++; value += "${"; i += 2; dollarAt = -1; continue; }
			if (!quote && char === "$") {
				if (command[i + 1] === "$" && command[i + 2] !== "(") { value += "$$"; i += 2; dollarAt = -1; continue; }
				dollarAt = i;
			}
			if (quote !== "'" && (char === "`" || (char === "$" && command[i + 1] === "("))) cur.unsafe = true;
			// A substitution in double quotes runs as code, as an unquoted one does (a heredoc delimiter stays text).
			if (quote === '"' && !wantDelimiter && (char === "`" || (char === "$" && command[i + 1] === "("))) {
				if (char === "$") { value += char; i++; }
				stopped = true; break;
			}
			if (!quote && char === "}" && brace) brace--;
			if (!quote && (char === "<" || char === ">")) {
				const redirecting = live && !brace;
				if (redirecting && redirectAt < 0 && (value !== "" || quoted) && !FD.test(command.slice(start, i))) break;
				redirectAt = i; cur.unsafe = true;
				if (redirecting) redirection = true;
			}
			value += char; i++;
		}
		if (quote && !stopped) segments[0].unclosed = true;
		if (wantDelimiter) { heredoc = value; heredocFd = hereFd; hereFd = ""; dashed = wantDash; heredocQuoted = /['"\\]/.test(command.slice(start, i)); owner = cur; wantDelimiter = false; return; }
		if (hereString || (resumed && pendingHereStrings.has(resumed))) {
			hereString = false;
			const word = resumed ?? { value, start, end: i };
			if (resumed) { resumed.value = value; resumed.end = i; }
			const fd = stringFds.get(word) ?? stringFd;
			if (stopped) { pendingHereStrings.add(word); stringFds.set(word, fd); resume.set(word, { inQuote: true, brace }); lastWord = word; }
			else { pendingHereStrings.delete(word); stringFds.delete(word); if (stdinFd(fd)) addBody(cur, value); }
			return;
		}
		if (resumed) { resumed.value = value; resumed.end = i; lastWord = resumed; }
		else if (redirection || (live && value !== "" && command[i] === "<" && command[i + 1] === "<" && FD.test(command.slice(start, i)))) {
			// A redirection operator, with its leading fd. A `<(…)` that starts a word is an argument, as is one after an fd (`2>(cmd)`);
			// right after an operator it is that operator's target, and written after the target's text (`>log<(x)`) it is part of it.
			lastWord = { value, start, end: i };
			if (command[i] === "<" && command[i + 1] === "<" && FD.test(value)) hereFd = value;
			const waiting = awaitingTarget === cur, substituting = command[i] === "(" && /[<>]$/.test(value);
			if (substituting) processAt = i;
			if (substituting && !waiting && isRedirect(value)) { caseWord(value); addWord(cur, lastWord); }
			else {
				cur.holdsRedirection = true;
				if (substituting) awaitingTarget = undefined;
				else if (command[i] !== "`" && isRedirect(value)) { awaitingTarget = cur; const [, fd, op] = REDIRECT_PARTS.exec(value)!; pending = { fd: fd ?? "", op }; }
				else if (command[i] !== "`") {
					// An attached target is literal when the text after the operator starts with a quote (`>"~/m"`).
					const attached = REDIRECT_PARTS.exec(value);
					if (attached?.[3]) addRedirect(attached[1] ?? "", attached[2], attached[3], literalStart(REDIRECT_PARTS.exec(command.slice(start, i))?.[3] ?? ""));
				}
			}
		} else if (awaitingTarget === cur) { awaitingTarget = undefined; lastWord = { value, start, end: i }; if (pending) addRedirect(pending.fd, pending.op, value, LITERAL_START.test(command.slice(start, start + 2))); }
		else {
			caseWord(value); lastWord = { value, start, end: i };
			if (LITERAL_START.test(command.slice(start, start + 2))) lastWord.literal = true;
			addWord(cur, lastWord);
		}
		if (stopped || brace) resume.set(lastWord!, { inQuote: stopped, brace });
	};
	while (i < command.length) {
		if (joinable && joinable.end !== i) joinable = undefined;
		// A double-quoted word that stopped at a substitution goes on inside its quote, whatever character comes next.
		if (joinable && resume.get(joinable)?.inQuote) { readWord(); continue; }
		if (command[i] === "\n" && heredoc) {
			// The body ends at a line that is the delimiter; `<<-` also allows leading tabs before it and strips them from the body.
			const lines: string[] = [];
			let lineStart = i + 1, terminated = false;
			while (lineStart <= command.length) {
				const lineEnd = command.indexOf("\n", lineStart), stop = lineEnd < 0 ? command.length : lineEnd;
				const line = command.slice(lineStart, stop), text = dashed ? line.replace(/^\t+/, "") : line;
				if (text === heredoc) { terminated = true; i = lineEnd < 0 ? command.length : lineEnd; break; }
				if (lineEnd < 0) break;
				lines.push(text);
				lineStart = lineEnd + 1;
			}
			// An unterminated heredoc ends the lexer early: the status after it is unknown, so nothing before it is proven.
			if (!terminated) { cur.end = "<<"; break; }
			const body = lines.join("\n");
			if (stdinFd(heredocFd)) addBody(owner!, body); else owner!.leftOut = true;
			if (!heredocQuoted && /`|\$\(/.test(body)) owner!.unsafe = true;
			if (i >= command.length) break;
			heredoc = undefined;
		}
		if (continued(i)) { i += 2; continue; }
		if (/\s/.test(command[i])) {
			// A newline ends the command it follows, also after a closing parenthesis (a subshell as the last word).
			if (command[i] === "\n" && (cur.words.length || cur.holdsRedirection || lastSplit === ")")) split("\n");
			i++; continue;
		}
		if (command[i] === "#" && joinable?.end !== i) { const end = command.indexOf("\n", i); if (end < 0) break; i = end; continue; }
		const arith = arithmetic.at(-1), live = !arith || !!arith.substAt;
		if (command[i] === "`") {
			backtick = !backtick;
			if (backtick) {
				depth++; if (arith && !arith.substAt) arith.substAt = depth;
				frames.push({ kind: "backtick", owner: cur, word: wordAt(i), at: i });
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
		if (live && command.slice(i, i + 2) === "((") {
			// A double opening parenthesis can also start nested subshells. Skip only a complete arithmetic command.
			const match = matchOf(i + 1), at = match < 0 ? command.length : match;
			if (command.slice(at, at + 2) === "))") {
				// `$(( ))` inside a word: its text joins the word, and what it holds is a nested segment of its own.
				if (command[i - 1] === "$" && lastWord?.end === i) {
					depth++;
					const frame: Frame = { kind: "paren", owner: cur, word: lastWord, at: i };
					cur.unsafe = true; open(true);
					arithmetic.push({ end: at, substAt: 0, frame });
				} else arithmetic.push({ end: at, substAt: 0 });
				i += 2; continue;
			}
		}
		if (live && command[i] === "&" && command[i + 1] === ">") { i++; continue; }

		if (";&|()".includes(command[i]) && (!arith || arith.substAt || "()".includes(command[i]))) {
			const char = command[i], cases = caseStack();
			let operator = (char === "&" && command[i + 1] === "&") || (char === "|" && "|&".includes(command[i + 1] || "\0")) ? char + command[i + 1] : char;
			if (char === ";" && cases.at(-1) === "body" && ";&".includes(command[i + 1] || "\0")) { operator = command.slice(i, i + (command.slice(i, i + 3) === ";;&" ? 3 : 2)); cases[cases.length - 1] = "pattern"; }
			const nested = char === "(" && ((command[i - 1] === "$" && lastWord?.end === i) || processAt === i);
			if (char === "(" && cases.at(-1) === "pattern" && !nested) { i++; continue; }
			if (char === "(") {
				depth++; if (arith && !arith.substAt && command[i - 1] === "$") arith.substAt = depth;
				if (nested) {
					frames.push({ kind: "paren", owner: cur, word: lastWord, at: i });
					cur.unsafe = true; open(true);
					i++; continue;
				}
				frames.push({ kind: "group", owner: cur, at: i });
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
		if (live && command.slice(i, i + 3) === "<<<") { cur.unsafe = true; cur.holdsRedirection = true; i += 3; hereString = true; stringFd = hereFd; hereFd = ""; continue; }
		if (live && command.slice(i, i + 2) === "<<") { cur.holdsRedirection = true; wantDash = command[i + 2] === "-"; i += wantDash ? 3 : 2; wantDelimiter = true; continue; }
		readWord();
	}
	if (frames.length || (joinable && resume.get(joinable)?.inQuote)) segments[0].unclosed = true;
	return segments;
}

type Folder = string | null | undefined;
// `dir` below `base`: an absolute or home path as is, a path under an unknown folder unknown (`null`), else joined onto `base`.
export const foldDir = (base: Folder, dir: string): Folder => dir.startsWith("/") || dir.startsWith("~") || /^[A-Za-z]:[\\/]/.test(dir) ? dir : base === null ? null : !base ? dir : `${base.replace(/\/+$/, "")}/${dir}`;
export const foldDirs = (base: Folder, dirs: readonly string[]): Folder => dirs.reduce(foldDir, base);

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

const detached = (end: string) => ["|", "|&", "&"].includes(end);

const exits = (segment: Segment) => {
	const context = commandContext(segment.words), program = context && segment.words[context.index]?.value;
	return (program === "exit" || program === "return") && !detached(segment.end);
};

export function links(segments: Segment[]) {
	const next = new Int32Array(segments.length).fill(-1), previous = new Int32Array(segments.length).fill(-1), closer = new Map<number, number>();
	const last: number[] = [], open: (number[] | undefined)[] = [];
	for (const [index, segment] of segments.entries()) {
		const { depth } = segment;
		last.length = Math.min(last.length, depth + 1);
		const before = last[depth];
		if (before !== undefined) { next[before] = index; previous[index] = before; }
		last[depth] = index;
		if (segment.fresh) open[depth] = undefined;
		if (segment.words[0]?.value === "}") { const from = open[depth]?.pop(); if (from !== undefined) closer.set(from, index); }
		for (let n = 0; segment.words[n]?.value === "{"; n++) (open[depth] ??= []).push(index);
	}
	return { next, previous, closer };
}

// The folder each segment runs in, and the operator before it in its own pipeline or list. A cd, pushd or popd moves the folder of
// what follows it in its own shell: a subshell or substitution gets a copy that ends with it, and a command on either side of
// `|`, `|&` or that ends with `&` is a shell of its own, as is a whole and-or list ending with `&` and a `{ }` group in a pipeline or
// followed by `&`. The folder is unknown (`null`) after `cd -`, a bare `cd`, `pushd`, `popd`, a cd the text does not show, a cd
// that runs only when the command before it fails or whose own failure the list tolerates (`cd a || cd b`; not `cd a || exit 1`,
// after which the rest runs only when the cd worked), and, once its list ends or at a `||`, a cd after `&&` that follows a command other than a cd.
export function segmentFolders(segments: Segment[], callFolder?: Folder): { dir: Folder; before: string }[] {
	const folders: Folder[] = [callFolder], ends: string[] = [""], starts: Folder[] = [callFolder], groups: ({ saved: Folder; start: Folder; piped: boolean; conditional: boolean; outerConditional: boolean }[] | undefined)[] = [];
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
	let previous: { dir: Folder; before: string } | undefined;
	return segments.map((segment, index) => {
		const { depth } = segment;
		folders.length = Math.min(folders.length, segment.fresh ? depth : depth + 1);
		if (segment.fresh) { ends[depth] = ""; groups[depth] = undefined; conditional[depth] = false; afterCd[depth] = false; }
		while (folders.length <= depth) folders.push(folders.at(-1));
		const before = ends[depth] ?? "";
		ends[depth] = segment.end;
		const pipedIn = ["|", "|&"].includes(before), chained = ["&&", "||"].includes(before);
		if (conditional[depth] && (before === "||" || (!chained && !pipedIn))) { folders[depth] = null; conditional[depth] = false; }
		const dir = folders[depth];
		// An and-or list starts after anything but `&&`, `||` and `|`; its folder at that point is where a trailing `&` returns to.
		if (!pipedIn && !chained) starts[depth] = dir;
		let opened = 0;
		for (; segment.words[opened]?.value === "{"; opened++) { (groups[depth] ??= []).push({ saved: dir, start: starts[depth], piped: pipedIn, conditional: chained, outerConditional: conditional[depth] }); conditional[depth] = false; afterCd[depth] = false; }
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
		const group = segment.words[0]?.value === "}" ? groups[depth]?.pop() : undefined;
		if (group) { starts[depth] = group.start; conditional[depth] = group.outerConditional; afterCd[depth] = false; }
		if (segment.end === "&") { folders[depth] = starts[depth]; conditional[depth] = false; }
		if (group && segment.end !== "&" && (group.piped || ["|", "|&"].includes(segment.end))) folders[depth] = group.saved;
		else if (group?.conditional && segment.end !== "&" && folders[depth] !== group.saved) {
			// A cd in a group that may not have run: unknown at once before `||`, else once the outer list ends.
			if (segment.end === "||") folders[depth] = null; else conditional[depth] = true;
		}
		if (previous && previous.dir === dir && previous.before === before) return previous;
		return previous = { dir, before };
	});
}

export function loneCommand(command: string): boolean {
	const segments = commandSegments(command);
	return segments.filter(segment => segment.words.length).length === 1 && segments.every(segment => !segment.unsafe);
}

type CommandContext = NonNullable<ReturnType<typeof commandContext>>;

// Each command of `command` as its words and where it starts (`commandContext`), the folder it runs in, and whether its success is
// proven by the command's: it is last in its chain, or only `&&` follows it, and no `|`, `||` or `!` comes before it.
// `true` after `;` or `||` hides the exit status, so `bun test; true` proves nothing about the test.
// A command inside `( … )` counts as proven only with `subshells`: then it is when its chain inside and the subshell's own place both prove it. The readers
// of claims and closes leave it off.
type ProvenSegment = { words: ShellWord[]; context: CommandContext; proven: boolean; dir: string | null | undefined };
export function provenSegments(command: string, callFolder?: string, subshells = false): ProvenSegment[] {
	const segments = commandSegments(command);
	const places = segmentFolders(segments, callFolder);
	const suffix: boolean[] = [];
	// Per depth: whether the rest of the list keeps this segment's status. A subshell's list ends with its `)`.
	const next: (boolean | undefined)[] = [];
	for (let index = segments.length - 1; index >= 0; index--) {
		const part = segments[index], { depth } = part;
		if (depth > 0 && !subshells) continue;
		if (next.length > depth + 1) next.length = depth + 1;
		const last = part.end === "" || part.end === ";" || part.end === "\n" || (depth > 0 && part.end === ")");
		if (next[depth] === undefined && !part.words.length && !part.holdsRedirection && last) continue;
		next[depth] = part.end === "(" ? next[depth] ?? true : next[depth] === undefined ? last : part.end === "&&" && next[depth];
		suffix[index] = next[depth]!;
	}
	const found: ProvenSegment[] = [];
	// With `subshells`: per depth, whether the subshell open there is proven. A substitution's commands never are.
	const inside: boolean[] = [true];
	for (let index = 0; index < segments.length; index++) {
		const { words, depth, end } = segments[index];
		const { dir, before } = places[index];
		const own = !["||", "|", "|&"].includes(before) && suffix[index];
		if (subshells) {
			if (inside.length > depth + 1) inside.length = depth + 1;
			// A `(` after anything but words like `time` starts an array or a function, and one right after `)` a function's body.
			if (end === "(") inside[depth + 1] = !!(inside[depth] && own && before !== "(" && words.every(w => w.value === "time" || (w.value !== "!" && isReserved(w.value))));
		}
		const context = commandContext(words);
		if (!context) continue;
		const proven = (depth ? subshells && inside[depth] : true) && own && !words.slice(0, context.index).some(w => w.value === "!");
		found.push({ words, context, proven: !!proven, dir });
	}
	return found;
}

// Git's global options that take a value, which `git -C dir commit` puts before the subcommand.
export const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
