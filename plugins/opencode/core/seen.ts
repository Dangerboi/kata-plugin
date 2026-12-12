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
// Values of `-run` that match no test, the idiom for running only benchmarks beside `-bench`.
const MATCH_NOTHING = new Set(["^$", "XXX", "NONE", "none", "nothing", "-"]);
function runsNoTest(values: readonly string[]): boolean {
	if (values.some(word => NO_RUN_FLAGS.has(word) || word.startsWith("-list="))) return true;
	if (NO_RUN_SUBCOMMANDS.some(prefix => prefix.every((word, at) => values[at] === word))) return true;
	if (values[0] !== "go" || values[1] !== "test") return false;
	if (values.includes("-c")) return true;
	// `-run ^$` matches no test; with `-bench`, so do the other idioms, and only benchmarks run.
	const bench = values.some(word => /^--?bench(=|$)/.test(word));
	return values.some((word, at) => {
		const value = /^--?run=/.test(word) ? word.slice(word.indexOf("=") + 1) : word === "-run" || word === "--run" ? values[at + 1] : undefined;
		return value !== undefined && (value === "^$" || (bench && MATCH_NOTHING.has(value)));
	});
}
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

type GitCommit = { kind: "commit" | "amend" | "pick"; repo: string; plain: boolean };
// A git commit, with the repository it runs in (its `-C` and `--git-dir` words) and whether it prints exactly one `[<branch> <sha>]` line:
// "amend" for `--amend` (it replaces the commit before it), "pick" for a cherry-pick or revert (it makes commits and prints a line each). `-q`, `--dry-run`,
// a pick of several revisions or a range, and `-n` are not plain.
function isCommit(words: readonly string[]): GitCommit | false {
	if (words[0] !== "git") return false;
	const repo: string[] = [];
	for (let at = 1; at < words.length; at++) {
		const word = words[at];
		if (GIT_VALUE_OPTIONS.has(word)) { if (word !== "-c") repo.push(word, words[at + 1] ?? ""); at++; continue; }
		if (word.startsWith("-")) continue;
		const rest = words.slice(at + 1);
		if (word === "cherry-pick" || word === "revert") {
			const revisions = rest.filter(arg => !arg.startsWith("-"));
			return { kind: "pick", repo: repo.join("\0"), plain: revisions.length <= 1 && !revisions.some(arg => arg.includes("..")) && !rest.some(arg => arg === "-n" || arg === "--no-commit") };
		}
		if (word !== "commit") return false;
		return { kind: rest.includes("--amend") ? "amend" : "commit", repo: repo.join("\0"), plain: !rest.some(arg => arg === "--quiet" || arg === "--dry-run" || /^-[a-zA-Z]*q[a-zA-Z]*$/.test(arg)) };
	}
	return false;
}

// The passing runs a successful command proves: each test command whose success its place in the command proves, and, when a commit does, the shas git printed.
export function passingRuns(command: string, output: string): SeenRun[] {
	const runs: SeenRun[] = [];
	const commits: GitCommit[] = [];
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
		// A command that only cherry-picks or reverts proves no commit of the work: its lines are not listed.
		if (commits.every(commit => commit.kind === "pick")) return runs;
		// The lines pair with the commands only when each command printed exactly one: every command plain, as many lines as commands, none from a command
		// whose success is unproven. Otherwise every printed sha is recorded and no amend drops anything: a replaced sha may stay listed, a surviving one is never lost.
		const shas = [...output.matchAll(COMMIT_LINE)].map(match => match[1]);
		const paired = !unproven && shas.length === commits.length && commits.every(commit => commit.plain);
		const replaced = new Set<number>();
		let amends = false;
		if (paired) commits.forEach(({ kind, repo }, at) => {
			if (kind !== "amend") return;
			// An amend replaced the line before it in this command when that ran in the same repository, or, with none, a commit an earlier command recorded.
			if (at === 0) amends = true;
			else if (commits[at - 1].repo === repo) replaced.add(at - 1);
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
