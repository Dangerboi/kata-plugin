// Smoke test: run the pinned Hermes (scripts/hermes-lib.ts) with the working tree's plugin against a real Kata and a scripted
// provider, and check what lands in a throwaway Kata store.
//
//   bun run smoke:hermes [--verbose]
//
// Two runs of one scripted session: one with Kata's own hermes hooks installed and accepted (the contract is Kata's), one without
// (the contract is the plugin's). Each run gets a fresh Git folder, KATA_HOME, HOME and HERMES_HOME. No credentials or network are needed
// once Hermes is installed.
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { parseAssignment } from "../core/model";
import { HERMES_VERSION, hermesEnv, hermesHome, installHermes, runHermes } from "./hermes-lib";
import { closeCount, closeEvent, closingTeammate, kataProject, lastLines, out, report, reportChecks, runToEnd, scratchRoot, teardown, verdict, waitFor } from "./smoke-lib";
import { startProvider, type Turn } from "./smoke-opencode-provider";

const root = path.resolve(import.meta.dirname, "..");
const ITEMS = ["Write alpha.txt", "Write beta.txt"];
const CONTRACT = "Use kata for requested changes";
const MESSAGE = (file: string) => `Wrote ${file} with the requested content and checked that it exists.`;

// A child's turns: write its file, close its issue with the ref its assignment names (the sidecar's prompt context), then answer.
const child = (file: string, letter: string): Turn[] => [
	[{ tool: "terminal", args: { command: `echo ${letter} > ${file}` } }],
	ctx => {
		const assignment = ctx.texts.map(text => parseAssignment(text)).find(Boolean);
		const ref = assignment?.ref ?? "no-assignment";
		return [{ tool: "terminal", args: { command: `kata close ${ref} --done --message '${MESSAGE(file)}' --test 'test -f ${file}'` } }];
	},
	[`Wrote ${file}.`],
];
const SCRIPTS: Record<string, Turn[]> = {
	"kata-hermes-smoke": [
		[{ tool: "todo_list", args: { todos: ITEMS.map((content, i) => ({ id: String(i + 1), content, status: "pending" })) } }],
		[{ tool: "delegate_task", args: { tasks: [{ goal: `kata-hermes-child-a: do "${ITEMS[0]}".` }, { goal: `kata-hermes-child-b: do "${ITEMS[1]}".` }] } }],
		[{ tool: "todo_list", args: { todos: ITEMS.map((_, i) => ({ id: String(i + 1), status: "completed" })), merge: true } }],
		["Both files are written and their issues closed."],
	],
	"kata-hermes-child-a": child("alpha.txt", "a"),
	"kata-hermes-child-b": child("beta.txt", "b"),
};

// A `-z` run's session lives in a gateway Hermes starts for it, which exits once idle this long: the session ends with it.
const IDLE_EXIT = 3;
const scratch = scratchRoot("kata-hermes-smoke-");
const hermes = installHermes();
out(`Hermes ${HERMES_VERSION}: ${hermes}`);

async function run(name: string, kataHooks: boolean) {
	out(`\n# run ${name}`);
	const dir = path.join(scratch, name), home = path.join(dir, "hermes-home"), user = path.join(dir, "home"), cwd = path.join(dir, "work");
	mkdirSync(cwd, { recursive: true });
	const debugFile = path.join(dir, "sidecar-debug.log");
	const env = { ...hermesEnv(home, user), KATA_HOME: path.join(dir, "kata-home"), KATA_AUTHOR: "hermes-smoke" };
	const store = kataProject(env, cwd, "hermestest");
	store.startDaemon(user);
	store.init();
	const provider = await startProvider(SCRIPTS);
	try {
		hermesHome(home, { providerUrl: provider.url, plugins: ["kata"], acceptHooks: kataHooks, extra: { delegation: { oneshot_max_children: 4 }, gateway: { unmanaged_idle_exit_seconds: IDLE_EXIT } } });
		cpSync(path.join(root, "plugins/hermes"), path.join(home, "plugins/kata"), { recursive: true, filter: file => !file.includes("__pycache__") && !file.includes(`${path.sep}sidecar${path.sep}`) });
		if (kataHooks) store.kata(["agent-hook", "install", "hermes", "--config", path.join(home, "config.yaml")]);
		const validate = await runToEnd(hermes, ["plugins", "validate", path.join(root, "plugins/hermes")], { env, cwd, timeout: 120_000 });
		report("hermes plugins validate passes", validate.code === 0, lastLines(validate.output, 10));
		const result = await runHermes(hermes, ["-z", "kata-hermes-smoke: write both files."], { home, scratchHome: user, cwd, env: { KATA_HOME: env.KATA_HOME, KATA_AUTHOR: "hermes-smoke", KATA_HERMES_DEBUG: debugFile } });
		if (process.argv.includes("--verbose")) out(`${lastLines(result.output, 60)}\n--- sidecar debug ---\n${(() => { try { return readFileSync(debugFile, "utf8"); } catch { return "(none)"; } })()}\n--- logs ---\n${spawnSync("sh", ["-c", `for f in $(find "${home}" -name '*.log'); do echo "== $f"; tail -40 "$f"; done`], { encoding: "utf8" }).stdout}\n--- first lead request ---\n${provider.requests.find(r => r.agent === "kata-hermes-smoke")?.users.join("\n---\n")}`);
		report("hermes exited cleanly", result.code === 0, lastLines(result.output, 30));
		// The plan parent closes when the gateway that ran the session exits.
		const parentClosed = await waitFor(async () => (await store.issues()).some(issue => issue.status === "closed" && store.children(issue.ref).length === 2), (IDLE_EXIT + 60) * 1000, 500);
		if (process.argv.includes("--verbose")) out(spawnSync("sh", ["-c", `cat "${home}/config.yaml"; grep -rh -i "shell_hook\\|hook " "${home}/logs" | tail -30`], { encoding: "utf8" }).stdout);
		await reportChecks(async () => {
			const issues = await store.issues();
			const byTitle = (title: string) => issues.find(issue => issue.title === title);
			const items = ITEMS.map(byTitle);
			const parent = issues.find(issue => items.every(item => item && store.children(issue.ref).includes(item.ref)));
			const first = provider.requests.find(request => request.agent === "kata-hermes-smoke");
			const told = (first?.users ?? []).join("\n").split(CONTRACT).length - 1;
			const teammates = items.map(item => closingTeammate(item));
			return [
				{ name: "the plan parent holds both items", ok: !!parent && items.every(Boolean), detail: issues.map(i => i.title).join(", ") },
				{ name: "each item closed done by its child", ok: items.every(item => item?.status === "closed" && closeCount(item) === 1 && (closeEvent(item)?.reason ?? "done") === "done") },
				{ name: "each close under its own child's teammate", ok: teammates.every(Boolean) && new Set(teammates).size === 2, detail: teammates.join(", ") },
				{ name: "the plan parent is closed once the session's gateway exits", ok: parentClosed && parent?.status === "closed", detail: parent?.status },
				{ name: "the first lead request holds the Kata contract once", ok: told === 1, detail: `${told} times` },
			];
		});
	} finally {
		provider.stop();
		store.stopDaemon();
	}
}

try {
	await run("kata-hooks", true);
	await run("plugin-only", false);
} finally { teardown(); }
process.exit(verdict());
