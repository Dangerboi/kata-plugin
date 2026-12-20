// Generated from core/actor-record.ts; edit there.
// What each actor of a session (the lead, every delegate) ran and wrote, kept in memory so a done close that cites a test command can be checked against it.
// Pure: no Kata, no host, no I/O. The key is "" for the lead and the delegate's id for a delegate; an actor nothing was recorded for is unknown, never "ran nothing".
import { LIMITS } from "./limits";
import { provenSegments } from "./shell-lex";

export const LEAD_ACTOR = "";

// Extensions of files no test exercises: prose, plain data and media. A work that wrote only these fits `external:` and `reviewed-paths:` evidence.
const NO_TEST_EXTENSIONS = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "csv", "tsv", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf"]);
export function exercisedByNoTest(place: string): boolean {
	const name = place.split(/[\\/]/).pop() ?? "";
	const dot = name.lastIndexOf(".");
	return dot > 0 && NO_TEST_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const normal = (text: string) => text.trim().replace(/\s+/g, " ");

// The texts a successful shell command proves ran: the command as a whole, and each simple command the shell's own success proves (an earlier link of an `&&` chain,
// the last of a `;` list), with and without its leading variable assignments. `upTo`: only the links that start before that offset of the command (what ran before a close in it), and not the whole.
export function ranTexts(command: string, upTo = Infinity): string[] {
	const found = new Set<string>();
	const add = (text: string) => { const one = normal(text); if (one && one.length <= LIMITS.ranTextMax) found.add(one); };
	if (upTo === Infinity) add(command);
	for (const { words, context, proven } of provenSegments(command)) {
		if (!proven || !words.length || words[0].start >= upTo) continue;
		const own = words.slice(context.index);
		if (own.length) add(command.slice(own[0].start, own[own.length - 1].end));
		add(command.slice(words[0].start, words[words.length - 1].end));
	}
	return [...found];
}

export interface ActorRecord {
	record(actor: string, command: string): void;
	wrote(actor: string, places: readonly string[]): void;
	// Whether anything was recorded for the actor: without it the record is incomplete (a restart, a host that reports no results) and says nothing.
	known(actor: string): boolean;
	// Whether `cited` is one of the actor's recorded runs, or part of a recorded command (a cited command a longer one contains), or one of `also` (the earlier links of the closing command itself).
	ran(actor: string, cited: string, also?: readonly string[]): boolean;
	// The most recent distinct commands the actor ran, newest first.
	recent(actor: string, count?: number): string[];
	// True when the actor wrote files and every one is prose, data or media; false when it wrote none (nothing known) or any other.
	docsOnly(actor: string): boolean;
}

export function createActorRecord(): ActorRecord {
	const runs = new Map<string, string[]>();
	const written = new Map<string, Set<string>>();
	const room = <T>(map: Map<string, T>, actor: string, make: () => T): T => {
		let own = map.get(actor);
		if (!own) {
			if (map.size >= LIMITS.ranActorsMax) map.delete(map.keys().next().value!);
			own = make();
		}
		// Re-inserted last: the actors dropped when there are too many are the ones touched longest ago.
		map.delete(actor); map.set(actor, own);
		return own;
	};
	return {
		record(actor, command) {
			const list = room(runs, actor, () => []);
			for (const text of ranTexts(command)) {
				const at = list.indexOf(text);
				if (at >= 0) list.splice(at, 1);
				list.push(text);
			}
			if (list.length > LIMITS.ranMax) list.splice(0, list.length - LIMITS.ranMax);
		},
		wrote(actor, places) {
			if (!places.length) return;
			const own = room(written, actor, () => new Set<string>());
			for (const place of places) {
				own.delete(place); own.add(place);
				if (own.size > LIMITS.ranPathsMax) own.delete(own.values().next().value!);
			}
		},
		known: actor => !!runs.get(actor)?.length,
		ran(actor, cited, also = []) {
			const text = normal(cited);
			if (!text) return true;
			const seen = [...runs.get(actor) ?? [], ...also];
			return seen.some(run => run === text || run.includes(text));
		},
		recent: (actor, count = LIMITS.seenShown) => [...runs.get(actor) ?? []].reverse().filter(text => !/ (&&|\|\||[;|]) /.test(text) && !/^(\S*\/)?kata( |$)/.test(text)).slice(0, count),
		docsOnly(actor) {
			const own = written.get(actor);
			return !!own?.size && [...own].every(exercisedByNoTest);
		},
	};
}
