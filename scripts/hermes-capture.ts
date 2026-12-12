// Captures what Hermes passes its plugin hooks, for the Kata plugin's tests: `bun scripts/hermes-capture.ts [scenario...]`.
// Each scenario runs the pinned Hermes (scripts/hermes-lib.ts) once, on a fresh HERMES_HOME with the recording plugin in
// scripts/hermes-capture enabled, against the scripted provider, and writes tests/hermes/fixtures/<version>/<scenario>.jsonl.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HERMES_VERSION, hermesHome, installHermes, runHermes } from "./hermes-lib";
import { lastLines, scratchRoot, teardown } from "./smoke-lib";
import { startProvider, type Turn } from "./smoke-opencode-provider";

const root = path.resolve(import.meta.dirname, "..");
const OUT = path.join(root, "tests/hermes/fixtures", HERMES_VERSION);

const todo = (todos: unknown[], merge?: boolean) => ({ tool: "todo_list", args: merge === undefined ? { todos } : { todos, merge } });
const ok = (text: string): Turn => [text];

type Scenario = { name: string; args: (prompt: string) => string[]; prompt: string; scripts: Record<string, Turn[]>; config?: Record<string, unknown> };

// `hermes -z` answers once and exits without finalizing the session; `chat -q` on a non-TTY answers once and finalizes it.
// Both join children inside the delegate call: only an interactive chat or the gateway runs them in the background.
const oneShot = (prompt: string) => ["-z", prompt];
const SCENARIOS: Scenario[] = [
	{
		name: "todo", args: oneShot, prompt: "kata-hermes-capture-todo: plan the work.",
		scripts: {
			"kata-hermes-capture-todo": [
				// Replace: nested items under a heading, and two items with the same content and different ids.
				[todo([
					{ id: "1", content: "Write alpha", status: "pending" },
					{ id: "h", content: "Docs", status: "pending" },
					{ id: "2", content: "Write the guide", status: "pending", parent: "h" },
					{ id: "3", content: "Write alpha", status: "pending" },
				])],
				// Merge: one status change.
				[todo([{ id: "1", status: "in_progress" }], true)],
				// Merge: a rename by id.
				[todo([{ id: "2", content: "Write the user guide" }], true)],
				// Replace that drops an item and cancels another.
				[todo([
					{ id: "1", content: "Write alpha", status: "completed" },
					{ id: "h", content: "Docs", status: "pending" },
					{ id: "2", content: "Write the user guide", status: "cancelled", parent: "h" },
				])],
				// A read.
				[{ tool: "todo_list", args: {} }],
				// A replace whose in_progress item Hermes moves ahead of an earlier pending one with the same content.
				[todo([{ id: "p", content: "Plain", status: "pending" }, { id: "q", content: "Plain", status: "in_progress" }])],
				// A merge whose arguments came as text, as small models send them.
				[{ tool: "todo_list", args: { todos: JSON.stringify([{ id: "p", status: "completed" }]), merge: "true" } }],
				// A replace with a parent cycle and a parent naming no item.
				[todo([{ id: "a", content: "Loop A", status: "pending", parent: "b" }, { id: "b", content: "Loop B", status: "pending", parent: "a" }, { id: "c", content: "Orphan", status: "pending", parent: "zz" }])],
				ok("Planned."),
			],
		},
	},
	{
		// A one-shot run may spawn 2 children by default (delegation.oneshot_max_children); this one spawns 3.
		name: "delegate-joined", args: oneShot, prompt: "kata-hermes-capture-delegate-joined: delegate the work.", config: { delegation: { oneshot_max_children: 8 } },
		scripts: {
			"kata-hermes-capture-delegate-joined": [
				[{ tool: "delegate_task", args: { tasks: [{ goal: "kata-hermes-child-a: write alpha.txt", context: "Use the terminal." }, { goal: "kata-hermes-child-b: write beta.txt" }] } }],
				[{ tool: "delegate_task", args: { goal: "kata-hermes-child-c: write gamma.txt", context: "Alone." } }],
				[{ tool: "delegate_task", args: { action: "list" } }],
				ok("Delegated."),
			],
			"kata-hermes-child-a": [[{ tool: "terminal", args: { command: "echo a > alpha.txt" } }], ok("Wrote alpha.txt.")],
			"kata-hermes-child-b": [[{ tool: "terminal", args: { command: "echo b > beta.txt" } }], ok("Wrote beta.txt.")],
			"kata-hermes-child-c": [[todo([{ id: "1", content: "Write gamma", status: "in_progress" }])], ok("Wrote gamma.txt.")],
		},
	},
	{
		name: "terminal", args: oneShot, prompt: "kata-hermes-capture-terminal: run commands.",
		scripts: {
			"kata-hermes-capture-terminal": [
				[{ tool: "terminal", args: { command: "echo hi" } }],
				[{ tool: "terminal", args: { command: "exit 3" } }],
				[{ tool: "terminal", args: { command: "sleep 1", background: true } }],
				ok("Ran."),
			],
		},
	},
	{
		name: "write", args: prompt => ["chat", "-q", prompt], prompt: "kata-hermes-capture-write: write files.",
		scripts: {
			"kata-hermes-capture-write": [
				[{ tool: "write_file", args: { path: "notes.txt", content: "one\n" } }],
				[{ tool: "patch", args: { path: "notes.txt", old_string: "one", new_string: "two" } }],
				ok("Wrote."),
			],
		},
	},
];

const wanted = process.argv.slice(2);
const hermes = installHermes();
const scratch = scratchRoot("kata-hermes-capture-");
mkdirSync(OUT, { recursive: true });
let failed = false;
try {
	for (const scenario of SCENARIOS.filter(s => !wanted.length || wanted.includes(s.name))) {
		const dir = path.join(scratch, scenario.name), home = path.join(dir, "hermes-home"), cwd = path.join(dir, "work"), capture = path.join(dir, "capture.jsonl");
		mkdirSync(cwd, { recursive: true });
		const provider = await startProvider(scenario.scripts);
		try {
			hermesHome(home, { providerUrl: provider.url, plugins: ["hermes-capture"], extra: scenario.config });
			cpSync(path.join(root, "scripts/hermes-capture"), path.join(home, "plugins/hermes-capture"), { recursive: true });
			const result = await runHermes(hermes, scenario.args(scenario.prompt), { home, scratchHome: path.join(dir, "home"), cwd, env: { KATA_HERMES_CAPTURE: capture } });
			const lines = existsSync(capture) ? readFileSync(capture, "utf8").replaceAll(dir, "<scratch>") : "";
			const unscripted = provider.requests.filter(r => !r.agent).length;
			console.log(`${scenario.name}: exit ${result.code}, ${lines.split("\n").filter(Boolean).length} hook calls, ${provider.requests.length} model requests (${unscripted} unscripted)`);
			if (result.code !== 0 || !lines) { failed = true; console.log(lastLines(result.output, 40)); continue; }
			writeFileSync(path.join(OUT, `${scenario.name}.jsonl`), lines);
		} finally { provider.stop(); }
	}
} finally { teardown(); rmSync(scratch, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
