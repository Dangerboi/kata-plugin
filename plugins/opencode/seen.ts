// Generated from core/seen.ts; edit there.
// What the lead's shell ran that a refused `done` could have cited: passing test commands and commits, kept in memory for the session.
// Pure: no Kata, no host, no I/O. The core feeds it each successful shell result and asks it for the `Kata:` line a refusal for missing evidence carries.
import { LIMITS } from "./limits";
import { provenSegments } from "./shell";

export type SeenItem = { kind: "test" | "commit"; value: string; seq: number };
// `amends`: a commit that replaced one recorded by an earlier command, so the newest recorded commit goes.
export type SeenRun = Omit<SeenItem, "seq"> & { amends?: true };

// The test commands that count, as the words they start with (after env assignments and `time`/`env`-style prefixes). One table, a test per entry.
export const TEST_COMMANDS: readonly (readonly string[])[] = [
	["bun", "test"], ["npm", "test"], ["pnpm", "test"], ["yarn", "test"],
	["bun", "run", "test"], ["npm", "run", "test"], ["pnpm", "run", "test"], ["yarn", "run", "test"],
	["pytest"], ["python", "-m", "pytest"], ["python3", "-m", "pytest"],
	["go", "test"], ["cargo", "test"], ["cargo", "nextest"], ["vitest"], ["jest"],
];
// git's own line after a commit: `[main abc1234] subject`, `[main (root-commit) abc1234] subject`, `[detached HEAD abc1234] subject`.
const COMMIT_LINE = /^\[[^\]\n]*? ([0-9a-f]{7,40})\] /gm;
// Flags that make a test command build or list its tests without running them; `-c` only for `go test` (pytest's `-c` names a config file).
const NO_RUN_FLAGS = new Set([
	"--no-run", "--listTests", "--list-tests", "--collect-only", "--collectonly", "--co", "--list", "-list",
	"--help", "-h", "--version", "--fixtures", "--markers", "--setup-plan", "--showConfig",
]);
// Subcommands that list, describe, benchmark or maintain instead of running tests: `cargo nextest list`, `cargo nextest self update`, `vitest bench`.
const NO_RUN_SUBCOMMANDS: readonly (readonly string[])[] = [
	["cargo", "nextest", "list"], ["cargo", "nextest", "archive"], ["cargo", "nextest", "show-config"], ["cargo", "nextest", "self"], ["cargo", "nextest", "help"],
	["vitest", "list"], ["vitest", "bench"], ["vitest", "init"],
];
function runsNoTest(values: readonly string[]): boolean {
	if (values.some(word => NO_RUN_FLAGS.has(word) || word.startsWith("-list="))) return true;
	if (NO_RUN_SUBCOMMANDS.some(prefix => prefix.every((word, at) => values[at] === word))) return true;
	if (values[0] !== "go" || values[1] !== "test") return false;
	// `-c` builds the test binary; `-run ^$` matches no test, so `-bench .` alongside it runs only benchmarks.
	return values.includes("-c") || values.some((word, at) => word === "-run=^$" || word === "--run=^$" || ((word === "-run" || word === "--run") && values[at + 1] === "^$"));
}
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

// "commit" for a git commit, "amend" for one with `--amend` (it replaces the commit before it), "pick" for a cherry-pick or revert (it prints a line too), else false.
function isCommit(words: readonly string[]): "commit" | "amend" | "pick" | false {
	if (words[0] !== "git") return false;
	for (let at = 1; at < words.length; at++) {
		const word = words[at];
		if (GIT_VALUE_OPTIONS.has(word)) { at++; continue; }
		if (word.startsWith("-")) continue;
		if (word === "cherry-pick" || word === "revert") return "pick";
		return word === "commit" ? (words.slice(at + 1).includes("--amend") ? "amend" : "commit") : false;
	}
	return false;
}

// The passing runs a successful command proves: each test command whose success its place in the command proves, and, when a commit does, the shas git printed.
export function passingRuns(command: string, output: string): SeenRun[] {
	const runs: SeenRun[] = [];
	const commits: ("commit" | "amend" | "pick")[] = [];
	let unproven = false;
	for (const { words, context, proven } of provenSegments(command)) {
		const own = words.slice(context.index);
		const values = own.map(word => word.value);
		const commit = isCommit(values);
		if (!proven) { if (commit) unproven = true; continue; }
		if (commit) { commits.push(commit); continue; }
		if (!TEST_COMMANDS.some(prefix => prefix.every((word, at) => values[at] === word)) || runsNoTest(values)) continue;
		const text = command.slice(own[0].start, own[own.length - 1].end).replace(/\s+/g, " ");
		if (text.length <= LIMITS.seenTextMax) runs.push({ kind: "test", value: text });
	}
	if (commits.length) {
		// The lines pair with the commands only when each command printed exactly one: as many lines as commands, none from a command whose success is
		// unproven. `-q` commits, a ranged cherry-pick and the like break that, and then every printed sha is recorded and no amend drops anything:
		// a sha an amend replaced may stay listed, but a surviving one is never lost.
		const shas = [...output.matchAll(COMMIT_LINE)].map(match => match[1]);
		const paired = !unproven && shas.length === commits.length;
		const replaced = new Set<number>();
		let amends = false;
		if (paired) commits.forEach((kind, at) => {
			if (kind !== "amend") return;
			// An amend replaced the line before it in this command, or, with none, a commit an earlier command recorded.
			if (at > 0) replaced.add(at - 1);
			else amends = true;
		});
		shas.forEach((sha, at) => {
			if (replaced.has(at)) return;
			runs.push(at === 0 && amends ? { kind: "commit", value: sha, amends: true } : { kind: "commit", value: sha });
		});
	}
	return runs;
}

export interface Seen {
	record(runs: readonly SeenRun[]): void;
	start(key: string): void;
	appear(keys: readonly string[]): void;
	carry(from: string, to: string): void;
	rebind(): void;
	line(key: string): string | undefined;
}

export function createSeen(): Seen {
	let seq = 0, bound = 0, loaded = false;
	const items: SeenItem[] = [];
	// A task's window: the sequence after which a call counts for it. Keyed by `windowKey`; a task not in it uses the bind sequence.
	const since = new Map<string, number>();
	return {
		// Each run becomes an entry with the next sequence number; the oldest go once the list is long.
		record(runs: readonly SeenRun[]): void {
			for (const { amends, ...run } of runs) {
				if (amends) for (let at = items.length - 1; at >= 0; at--) if (items[at].kind === "commit") { items.splice(at, 1); break; }
				items.push({ ...run, seq: ++seq });
			}
			if (items.length > LIMITS.seenItemsMax) items.splice(0, items.length - LIMITS.seenItemsMax);
		},
		// The task started: calls before this no longer count for it.
		start(key: string): void { since.set(key, seq); },
		// The tasks the plan holds now. The first plan read of a bind gives them the bind sequence; a task that shows up later was made after it.
		appear(keys: readonly string[]): void {
			for (const key of keys) if (!since.has(key)) since.set(key, loaded ? seq : bound);
			loaded = true;
		},
		// A task that moved to a new key (a local task replayed into Kata) keeps the window it had, else the bind's.
		carry(from: string, to: string): void { since.set(to, since.get(from) ?? bound); },
		// The session rebinds (`/tree`, a fork) and keeps the record: tasks not seen yet start from here.
		rebind(): void { bound = seq; loaded = false; },
		// The `Kata:` line naming the newest tests and commits since the task's window opened, or undefined when there are none.
		line(key: string): string | undefined {
			const from = since.get(key) ?? bound;
			const picked: Record<SeenItem["kind"], string[]> = { test: [], commit: [] };
			for (let at = items.length - 1; at >= 0 && items[at].seq > from; at--) {
				const { kind, value } = items[at];
				if (picked[kind].length < LIMITS.seenShown && !picked[kind].includes(value)) picked[kind].push(value);
			}
			const parts = [...picked.test.map(value => `test:${value} (exit 0)`), ...picked.commit.map(value => `commit:${value}`)];
			return parts.length ? `Kata: seen since this task started: ${parts.join(", ")}. Pass one as evidence if it proves the work.` : undefined;
		},
	};
}
