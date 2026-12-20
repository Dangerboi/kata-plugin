// Generated from core/actor-record.ts; edit there.
// What each actor of a session (the lead, every delegate) ran and wrote, kept in memory so a done close that cites a test command can be checked against it. One record is
// shared by the lead's core and its delegates' cores. Pure: no Kata, no host, no I/O. The key is "" for the lead and the delegate's id for a delegate.
// The record says something only while it is complete: it holds every command the actor ran in this process, nothing was trimmed, and the session was not resumed
// (a resume, a restart or a trim means "since start" is unknown, and an unknown record is silent, never "ran nothing").
import { LIMITS } from "./limits";
import type { KataShell } from "./shell";
import { provenSegments } from "./shell-lex";
import { TEST_COMMANDS } from "./seen";

export const LEAD_ACTOR = "";

// Extensions of files no test exercises: prose, plain data and media. Work that wrote only these fits `external:` and `reviewed-paths:` evidence.
const NO_TEST_EXTENSIONS = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "csv", "tsv", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf"]);
export function exercisedByNoTest(place: string): boolean {
	const name = place.split(/[\\/]/).pop() ?? "";
	const dot = name.lastIndexOf(".");
	return dot > 0 && NO_TEST_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const normal = (text: string) => text.trim().replace(/\s+/g, " ");

// The simple commands a passing shell command proves ran, whitespace-normalised: a segment counts when the command's own exit proves it (the last of its chain, or only `&&` after it,
// nothing but `&&` before it from a `|` or `||`), never one behind `;`, `||` or a pipe, and never a `kata` command. Each once, without its leading variable assignments.
export function provenRuns(shell: Pick<KataShell, "commands">, command: string, cwd?: string): string[] {
	const kata = shell.commands(command, cwd).map(invocation => invocation.executable.start);
	const found = new Set<string>();
	const add = (text: string) => { const one = normal(text); if (one && one.length <= LIMITS.ranTextMax) found.add(one); };
	for (const { words, context, proven } of provenSegments(command, cwd)) {
		if (!proven || !words.length) continue;
		const first = words[0].start, last = words[words.length - 1].end;
		if (kata.some(at => at >= first && at < last)) continue;
		// Once, without its leading variable assignments: a cited command is reduced the same way when it is matched.
		const own = words.slice(context.index);
		if (own.length) add(command.slice(own[0].start, own[own.length - 1].end));
	}
	return [...found];
}

// The commands that read or run tests only. A segment whose program is not one of these, or that redirects its output into a file, may write files.
const READ_ONLY = new Set(["ls", "cat", "pwd", "echo", "printf", "grep", "rg", "head", "tail", "wc", "stat", "file", "sort", "uniq", "diff", "cut", "tr", "which", "true", "false", "cd", "test", "[", "basename", "dirname", "realpath", "readlink", "date", "tree", "du", "nl", "jq", "kata", "export", "unset", "set", "sleep"]);
const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "blame", "ls-files", "rev-parse", "describe", "grep"]);
const HARMLESS_REDIRECT = /\d*>&\d+|&?\d*>\s*\/dev\/null/g;
// Whether a shell command may write files: a redirect into one, or any program not known to only read (`tee`, `sed -i`, `git apply`, `mv`, `cp`, `dd`, a formatter, any script).
export function mayWrite(command: string): boolean {
	if (command.replace(HARMLESS_REDIRECT, "").includes(">")) return true;
	for (const { words, context } of provenSegments(command)) {
		const own = words.slice(context.index).map(word => word.value);
		if (!own.length) continue;
		const program = own[0].split("/").pop()!;
		if (TEST_COMMANDS.some(prefix => prefix.every((word, at) => own[at] === word))) continue;
		if (program === "git") { if (READ_ONLY_GIT.has(own.find((word, at) => at > 0 && !word.startsWith("-")) ?? "")) continue; return true; }
		if (program === "sed" || program === "perl") { if (own.some(word => /^-[a-zA-Z]*i/.test(word) || word === "--in-place")) return true; if (program === "sed") continue; return true; }
		if (program === "find") { if (own.some(word => ["-exec", "-execdir", "-ok", "-delete", "-fprint", "-fprintf", "-fls"].includes(word))) return true; continue; }
		if (!READ_ONLY.has(program)) return true;
	}
	return false;
}

// `unknownPast`: the actor ran or wrote things before this record began (its session was resumed, or it was dropped for room), so what the record lacks proves nothing.
type Own = { runs: string[]; trimmed: boolean; unknownPast: boolean; wrote: Set<string>; unknownWrites: boolean };

export interface ActorRecord {
	// A passing shell command's proven segments (see `provenRuns`).
	record(actor: string, runs: readonly string[]): void;
	wrote(actor: string, places: readonly string[]): void;
	// The actor wrote something the record cannot name: a shell command that may write files, or a write call that names no file.
	wroteUnknown(actor: string): void;
	// Whether the record can say what the actor ran: something recorded, nothing trimmed, not a resumed session.
	known(actor: string): boolean;
	// Whether `cited` is one of the actor's recorded segments exactly, or a chain every part of which (a `cd` aside) is.
	ran(actor: string, cited: string): boolean;
	// The most recent distinct commands the actor ran, newest first.
	recent(actor: string, count?: number): string[];
	// True when the actor wrote files, all by the write tools, and every one is prose, data or media.
	docsOnly(actor: string): boolean;
	// How many written paths the record holds for the actor: none once it cannot name them all.
	heldWrites(actor: string): number;
	// A note owed to a delegate, delivered with its next tool result; a delegate's own core and the lead's read the same list.
	advise(actor: string, line: string): void;
	take(actor: string): string | undefined;
	// A new session of the lead starts: everything goes. `resumed`: the session had an earlier life in another process, so the lead's record is incomplete; a delegate that starts after it is recorded whole.
	reset(resumed: boolean): void;
	// The session that `reset(true)` marked turned out to start fresh: the lead's record is complete again, if nothing of it was recorded meanwhile.
	fresh(): void;
}

export function createActorRecord(enabled = true): ActorRecord {
	const actors = new Map<string, Own>();
	const notes = new Map<string, string[]>();
	// Actors dropped for room, and the lead of a resumed session: each has an unknown past when it is recorded again.
	const lost = new Set<string>();
	const own = (actor: string): Own => {
		let found = actors.get(actor);
		if (found) { actors.delete(actor); actors.set(actor, found); }
		else {
			if (actors.size >= LIMITS.ranActorsMax) {
				const oldest = actors.keys().next().value!;
				actors.delete(oldest);
				lost.add(oldest);
				if (lost.size > 4 * LIMITS.ranActorsMax) lost.delete(lost.values().next().value!);
			}
			found = { runs: [], trimmed: false, unknownPast: lost.has(actor), wrote: new Set(), unknownWrites: false };
			actors.set(actor, found);
		}
		return found;
	};
	const none = !enabled;
	return {
		record(actor, runs) {
			if (none || !runs.length) return;
			const mine = own(actor);
			for (const text of runs) {
				const at = mine.runs.indexOf(text);
				if (at >= 0) mine.runs.splice(at, 1);
				mine.runs.push(text);
			}
			if (mine.runs.length > LIMITS.ranMax) { mine.runs.splice(0, mine.runs.length - LIMITS.ranMax); mine.trimmed = true; }
		},
		wrote(actor, places) {
			if (none || !places.length) return;
			const mine = own(actor);
			if (mine.unknownWrites) return;
			for (const place of places) mine.wrote.add(place);
			if (mine.wrote.size > LIMITS.ranPathsMax) { mine.unknownWrites = true; mine.wrote.clear(); }
		},
		wroteUnknown(actor) { if (none) return; const mine = own(actor); mine.unknownWrites = true; mine.wrote.clear(); },
		known: actor => { const mine = actors.get(actor); return !none && !!mine?.runs.length && !mine.trimmed && !mine.unknownPast; },
		ran(actor, cited) {
			const runs = actors.get(actor)?.runs ?? [], text = normal(cited);
			if (!text || runs.includes(text)) return !!text;
			const parts: string[] = [];
			for (const { words, context } of provenSegments(cited)) {
				const mine = words.slice(context.index);
				if (mine.length && mine[0].value !== "cd") parts.push(normal(cited.slice(mine[0].start, mine[mine.length - 1].end)));
			}
			return parts.length > 0 && parts.every(part => runs.includes(part));
		},
		recent: (actor, count = LIMITS.seenShown) => [...actors.get(actor)?.runs ?? []].reverse().slice(0, count),
		docsOnly(actor) {
			const mine = actors.get(actor);
			return !none && !!mine && !mine.unknownPast && !mine.unknownWrites && mine.wrote.size > 0 && [...mine.wrote].every(exercisedByNoTest);
		},
		heldWrites: actor => actors.get(actor)?.wrote.size ?? 0,
		advise(actor, line) {
			if (none) return;
			const list = notes.get(actor) ?? [];
			if (list.includes(line)) return;
			notes.delete(actor); notes.set(actor, [...list, line]);
			if (notes.size > LIMITS.ranActorsMax) notes.delete(notes.keys().next().value!);
		},
		take(actor) {
			const list = notes.get(actor);
			if (!list) return undefined;
			notes.delete(actor);
			return list.join("\n");
		},
		reset(resumed) {
			// A delegate that outlives the session (omp's keep running after `/new`) has runs this reset drops, so it stays recorded as incomplete, and keeps the notes it is owed.
			const live = new Set([...actors.keys()].filter(actor => actor !== LEAD_ACTOR));
			for (const actor of live) lost.add(actor);
			actors.clear();
			for (const actor of [...notes.keys()]) if (actor === LEAD_ACTOR) notes.delete(actor);
			lost.delete(LEAD_ACTOR);
			if (resumed) lost.add(LEAD_ACTOR);
			// Over the cap, the actors with no record go first: a live delegate is never forgotten.
			for (const actor of [...lost]) { if (lost.size <= 4 * LIMITS.ranActorsMax) break; if (!live.has(actor) && actor !== LEAD_ACTOR) lost.delete(actor); }
		},
		fresh() { if (!actors.has(LEAD_ACTOR)) lost.delete(LEAD_ACTOR); },
	};
}
