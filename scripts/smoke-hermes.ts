// Smoke test: run the pinned Hermes (scripts/hermes-lib.ts) with the working tree's plugin against a real Kata and a scripted
// provider, and check what lands in a throwaway Kata store.
//
//   bun run smoke:hermes [--verbose]
//
// Three runs of one scripted session: with Kata's own hermes hooks installed and accepted and the gateway in the session's Kata
// workspace (the contract is Kata's), with the hooks and the gateway outside any workspace (Kata's hook gives none, so the plugin
// does), and without the hooks (the plugin's). Each run gets a fresh Git folder, KATA_HOME, HOME and HERMES_HOME. No credentials or network are needed
// once Hermes is installed.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseAssignment } from "../core/delegate-text";
import { hermesEnv, hermesHome, installHermes, runHermes } from "./hermes-lib";
import { HERMES_VERSION } from "./hermes-version";
import { closeCount, closeEvent, closingTeammate, waitFor } from "./smoke-checks";
import { startProvider, type Turn } from "./smoke-chat-provider";
import { flag, kataProject, lastLines, out, report, reportChecks, runSmoke, runToEnd, sandbox, scratchRoot, startChild, type Child } from "./smoke-lib";

const root = path.resolve(import.meta.dirname, "..");
const ITEMS = ["Write alpha.txt", "Write beta.txt"];
// A phrase the contract holds once in every supported Kata.
const CONTRACT = "distinctive words";
const MESSAGE = (file: string) => `Wrote ${file} with the requested content and checked that it exists.`;

// A child gets its issue ref from the assignment in the sidecar's prompt context.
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

// A `-z` run's session runs in a Hermes gateway process. The smoke starts that gateway itself, in the folder Kata's hooks should
// read: Hermes runs shell hooks in its own folder, and Kata's contract hook gives the contract only inside a Kata workspace.
// With `--idle-exit` the gateway exits once idle this long, and the session ends with it.
const IDLE_EXIT = 10;
// The plugin's own contract, through KATA_CONTRACT_SOURCE: it tells the plugin's contract from Kata's hook's.
const PLUGIN_CONTRACT = "kata-hermes-smoke: the plugin's contract.";

/** One run. `kataHooks`: Kata's own hermes hooks installed and approved; `inWorkspace`: the gateway runs in the session's Kata workspace. */
async function run(scratch: string, hermes: string, name: string, kataHooks: boolean, inWorkspace: boolean) {
	out(`\n# run ${name}`);
	const { dir, work: cwd, home: user, kataHome } = sandbox(path.join(scratch, name));
	const home = path.join(dir, "hermes-home");
	const debugFile = path.join(dir, "sidecar-debug.log"), contractFile = path.join(dir, "contract.md");
	writeFileSync(contractFile, `${PLUGIN_CONTRACT}\n`);
	const kataEnv = { KATA_HOME: kataHome, KATA_AUTHOR: "hermes-smoke", KATA_HERMES_DEBUG: debugFile, KATA_CONTRACT_SOURCE: contractFile };
	const env = hermesEnv(home, user, kataEnv);
	const store = kataProject(env, cwd, "hermestest", user);
	store.init();
	const provider = await startProvider(SCRIPTS);
	let gateway: Child | undefined;
	try {
		hermesHome(home, { providerUrl: provider.url, plugins: ["kata"], acceptHooks: kataHooks, extra: { delegation: { oneshot_max_children: 4 }, gateway: { unmanaged_idle_exit_seconds: IDLE_EXIT } } });
		// The working tree's plugin, as `hermes plugins install` lays it out (CI checks that install, which clones committed files only).
		const hermesPlugin = path.join(root, "plugins/hermes");
		cpSync(hermesPlugin, path.join(home, "plugins/kata"), { recursive: true, filter: file => { const parts = path.relative(hermesPlugin, file).split(path.sep); return !parts.includes("__pycache__") && parts[0] !== "src" && parts[0] !== "core"; } });
		if (kataHooks) store.kata(["agent-hook", "install", "hermes", "--config", path.join(home, "config.yaml")]);
		const validate = await runToEnd(hermes, ["plugins", "validate", path.join(root, "plugins/hermes")], { env, cwd, timeout: 120_000 });
		report("hermes plugins validate passes", validate.code === 0, lastLines(validate.output, 10));
		gateway = startChild(hermes, ["gateway", "run", "--quiet", "--idle-exit"], { env, cwd: inWorkspace ? cwd : dir, timeout: 300_000 });
		// A socket path too long for the system gets a pointer file instead.
		const ready = await waitFor(() => existsSync(path.join(home, "gateway.sock")) || existsSync(path.join(home, "gateway.sock.path")), 60_000, 200);
		report("the gateway started", ready, lastLines(gateway.output.text));
		const result = await runHermes(hermes, ["-z", "kata-hermes-smoke: write both files."], { home, scratchHome: user, cwd, env: kataEnv });
		report("hermes -z exited cleanly", result.code === 0, lastLines(result.output, 30));
		const exited = await Promise.race([gateway.closed.then(() => true), new Promise<false>(resolve => setTimeout(resolve, (IDLE_EXIT + 60) * 1000, false))]);
		report("the gateway exited once idle", exited, lastLines(gateway.output.text));
		// The sidecar settles the session after its gateway exits.
		const parentClosed = await waitFor(async () => (await store.issues()).some(issue => issue.status === "closed" && store.children(issue.ref).length === 2), 20_000, 500);
		if (flag("--verbose")) out(`${lastLines(gateway.output.text, 60)}\n--- sidecar debug ---\n${existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "(none)"}\n--- first lead request ---\n${provider.requests.find(r => r.agent === "kata-hermes-smoke")?.users.join("\n---\n")}`);
		await reportChecks(async () => {
			const issues = await store.issues();
			const byTitle = (title: string) => issues.find(issue => issue.title === title);
			const items = ITEMS.map(byTitle);
			const parent = issues.find(issue => items.every(item => item && store.children(issue.ref).includes(item.ref)));
			const first = (provider.requests.find(request => request.agent === "kata-hermes-smoke")?.users ?? []).join("\n");
			const count = (part: string) => first.split(part).length - 1;
			const teammates = items.map(item => closingTeammate(item));
			return [
				{ name: "the plan parent holds both items", ok: !!parent && items.every(Boolean), detail: issues.map(i => i.title).join(", ") },
				{ name: "each item closed done by its child", ok: items.every(item => item?.status === "closed" && closeCount(item) === 1 && (closeEvent(item)?.reason ?? "done") === "done") },
				{ name: "each close under its own child's teammate", ok: teammates.every(Boolean) && new Set(teammates).size === 2, detail: teammates.join(", ") },
				{ name: "the plan parent is closed once the session's gateway exits", ok: parentClosed && parent?.status === "closed", detail: parent?.status },
				kataHooks && inWorkspace
					? { name: "the first lead request holds Kata's hook's contract once, and not the plugin's", ok: count(CONTRACT) === 1 && count(PLUGIN_CONTRACT) === 0, detail: `${count(CONTRACT)} and ${count(PLUGIN_CONTRACT)} times` }
					: { name: "the first lead request holds the plugin's contract once", ok: count(PLUGIN_CONTRACT) === 1 && count(CONTRACT) === 0, detail: `${count(PLUGIN_CONTRACT)} and ${count(CONTRACT)} times` },
			];
		});
	} finally {
		if (gateway && gateway.proc.exitCode === null && gateway.proc.signalCode === null) { gateway.proc.kill("SIGTERM"); await Promise.race([gateway.closed, new Promise(resolve => setTimeout(resolve, 15_000))]); }
		provider.stop();
		store.stopDaemon();
	}
}

await runSmoke(async () => {
	const scratch = scratchRoot("kata-hermes-smoke-");
	const hermes = installHermes();
	out(`Hermes ${HERMES_VERSION}: ${hermes}`);
	await run(scratch, hermes, "kata-hooks", true, true);
	await run(scratch, hermes, "kata-hooks-outside", true, false);
	await run(scratch, hermes, "plugin-only", false, false);
});
