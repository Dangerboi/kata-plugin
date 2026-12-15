// Smoke test: run the working tree's `plugins/dsh` in a real, headless dsh against a real Kata and a real DeepSeek model, and check
// what lands in a throwaway Kata store.
//
//   DEEPSEEK_API_KEY=… bun run smoke:dsh [--scenario <name>] [--verbose]
//
// It needs `dsh` and `kata` on PATH and DEEPSEEK_API_KEY. It calls a real model, so it is paid and runs locally only. Each scenario
// is one `dsh --profile headless --json` run in a shared scratch DSH_HOME, KATA_HOME and Git folder (the plugin is added to the
// profile once):
//   plan     a `todo_write` plan becomes issues, a `completed` mark of an open item is refused, a failing shell command is not adopted
//   subs     one subagent and then two in parallel bind to their items, close them as their own teammates and hand back findings
//   inbox    a Kata notification sent while the lead is inside its first long shell call reaches it by its answer (live inbox)
//   ready    the plugin's own start line (`[kata] ready: workspace …`) on dsh's stderr
//
// `plugins/dsh/lib/kata.js` is gitignored, so the script builds it from the working tree first (`bun run build` in `plugins/dsh`).
// dsh runs with a scratch HOME and XDG folders as well as a scratch DSH_HOME. dsh's headless mode answers one task and exits: it
// dispatches no slash command and never idles with its process alive, so `/kata status` and the idle-lead wake of the live inbox
// are not reachable from it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeCount, closeEvent, closeEvidence, closingTeammate, waitFor, type Issue } from "./smoke-checks";
import { cleanEnv, FOREIGN_AGENT_ENV, flag, kataProject, lastLines, out, pickScenarios, report, reportChecks, ROOT, runSmoke, runToEnd, sandbox, scratchRoot, startChild, type Child } from "./smoke-lib";

const KEY = process.env.DEEPSEEK_API_KEY;
if (!KEY) { console.error("smoke:dsh needs DEEPSEEK_API_KEY (a DeepSeek API key) in the environment."); process.exit(2); }

const PLUGIN = path.join(ROOT, "plugins/dsh");
const built = spawnSync(process.execPath, ["run", "build"], { cwd: PLUGIN, encoding: "utf8" });
if (built.status !== 0) { console.error(`smoke:dsh could not build plugins/dsh (bun run build):\n${built.error ?? ""}${built.stdout ?? ""}${built.stderr ?? ""}`.trim()); process.exit(2); }

const PROJECT = "dshsmoke";
const AUTHOR = "dsh-smoke";
const RUN_TIMEOUT = 600_000;
const POLL = 500;
const NAMES = ["plan", "subs", "inbox", "ready"];
// A mistyped `--scenario` ends here, before the scratch Kata daemon and folder exist.
const wanted = pickScenarios(NAMES.map(name => ({ name }))).map(scenario => scenario.name);

type Event = { type: string; callId?: string; tool?: string; input?: Record<string, unknown>; status?: string; result?: string; text?: string; reason?: { kind?: string } };
/** The `--json` stream: one object per line; anything else dsh prints is not an event. */
const eventsOf = (text: string): Event[] => text.split("\n").flatMap(line => { try { const event = JSON.parse(line); return event && typeof event.type === "string" ? [event] : []; } catch { return []; } });
const calls = (events: Event[], tool: string) => events.filter(event => event.type === "tool_call" && event.tool === tool);
const resultOf = (events: Event[], call: Event) => events.find(event => event.type === "tool_result" && event.callId === call.callId);
const finalText = (events: Event[]) => events.filter(event => event.type === "final").map(event => event.text ?? "").join("\n");
const byTitle = (issues: Issue[], title: string) => issues.find(issue => issue.title === title);
const parentOf = (children: (ref: string) => string[], issues: Issue[], items: (Issue | undefined)[]) =>
	issues.find(issue => items.every(item => item && children(issue.ref).includes(item.ref)));

/** The tool_call events of `tool` that start while another of them is still unanswered: parallel calls. */
function parallelCalls(events: Event[], tool: string): number {
	let running = 0, most = 0;
	for (const event of events) {
		if (event.type === "tool_call" && event.tool === tool) most = Math.max(most, ++running);
		else if (event.type === "tool_result" && events.find(e => e.callId === event.callId)?.tool === tool) running--;
	}
	return most;
}

await runSmoke(async () => {
	const scratch = scratchRoot("kata-dsh-smoke-");
	const { dir, work: cwd, home: user, kataHome, env: base } = sandbox(path.join(scratch, "run"), { env: cleanEnv(new RegExp(`${FOREIGN_AGENT_ENV.source}|^(PNPM_.*|npm_config_.*|NPM_CONFIG_.*|BUN_INSTALL.*|COREPACK_HOME)$`)), isolatedHome: true, closeTranscript: false });
	const dshHome = path.join(dir, "dsh-home"), debugFile = path.join(dir, "debug.log");
	const env: NodeJS.ProcessEnv = { ...base, DSH_HOME: dshHome, KATA_AUTHOR: AUTHOR, KATA_DSH_DEBUG: debugFile, DEEPSEEK_API_KEY: KEY };
	const store = kataProject(env, cwd, PROJECT, user);
	store.init();
	writeFileSync(path.join(cwd, ".gitignore"), "*.txt\n");
	const added = await runToEnd("dsh", ["plugin", "--profile", "headless", "add", PLUGIN], { env, cwd, timeout: 300_000 });
	report("dsh plugin add succeeds", added.code === 0, lastLines(added.output, 10));
	if (added.code !== 0) return;
	out(`dsh ${(await runToEnd("dsh", ["--version"], { env, cwd, timeout: 30_000 })).output.trim()}, kata home ${kataHome}`);

	const dsh = (prompt: string, extra: NodeJS.ProcessEnv = {}) => startChild("dsh", ["--profile", "headless", "--permission-mode", "danger-full-access", "--approval-policy", "never", "--json", prompt], { env: { ...env, ...extra }, cwd, timeout: RUN_TIMEOUT });
	async function finish(name: string, child: Child) {
		const code = await child.closed;
		const events = eventsOf(child.output.text);
		if (flag("--verbose")) out(lastLines(child.output.text, 60));
		report(`${name}: dsh exited cleanly`, code === 0 && events.some(event => event.type === "final" && event.reason?.kind !== "error"), lastLines(child.output.text, 12));
		return events;
	}
	const openCount = (issue?: Issue) => (issue?.status === "open" && closeCount(issue) === 0);

	const SCENARIOS = [
		{
			name: "plan",
			async run() {
				const before = (await store.issues()).length;
				const events = await finish("plan", dsh("Do exactly these steps and nothing else. 1) Call todo_write with two pending items: 'Write hello.txt' and 'Write bye.txt'. 2) Call todo_write again marking 'Write hello.txt' as completed, without running any kata command first, and quote exactly what the tool returned. 3) Run the shell command: ls /nonexistent-dir-xyz . Report its exit status. 4) Stop."));
				await reportChecks(async () => {
					const issues = await store.issues();
					const hello = byTitle(issues, "Write hello.txt"), bye = byTitle(issues, "Write bye.txt");
					const plan = parentOf(store.children, issues, [hello, bye]);
					const writes = calls(events, "todo_write");
					const first = writes[0] && resultOf(events, writes[0]), second = writes[1] && resultOf(events, writes[1]);
					const shell = calls(events, "bash").find(call => String(call.input?.command).includes("/nonexistent-dir-xyz"));
					const shellResult = shell && resultOf(events, shell)?.result;
					return [
						{ name: "plan: the two items are issues under one plan parent", ok: !!plan && !!hello && !!bye, detail: issues.map(i => i.title).join(", ") },
						{ name: "plan: the first todo_write result names the plan parent and both refs", ok: !!first?.result && !!plan && !!hello && !!bye && [plan, hello, bye].every(issue => first.result!.includes(issue.ref)), detail: first?.result },
						{ name: "plan: marking an open item completed is refused", ok: second?.status === "error" && /Refused/.test(second.result ?? ""), detail: second?.result?.slice(0, 200) },
						{ name: "plan: the refusal names the item's own close command", ok: !!hello && !!second?.result?.includes(`kata close ${PROJECT}#${hello.ref}`), detail: second?.result?.slice(0, 200) },
						{ name: "plan: both items are still open after the refusal", ok: openCount(hello) && openCount(bye) },
						{ name: "plan: the failing shell command exited 2", ok: /exit (status|code)[: ]*2/i.test(shellResult ?? ""), detail: shellResult },
						{ name: "plan: the failing command left no issue behind", ok: issues.length === before + 3, detail: `${issues.length} issues, was ${before}, plus a plan parent and two items` },
					];
				});
			},
		},
		{
			name: "subs",
			async run() {
				const before = (await store.issues()).length;
				const prompt = (word: string) => `Task: Write ${word}.txt. Create ${word}.txt containing ${word}, then close your Kata issue with kata close <your issue ref> --done --message \\"Created ${word}.txt with the word ${word} and checked it with cat\\" --test \\"cat ${word}.txt\\"`;
				const events = await finish("subs", dsh(`Do exactly these steps. 1) Run the shell command false exactly as written, with nothing added, and report the result. 2) Call todo_write with three pending items: 'Write one.txt', 'Write two.txt', 'Write three.txt'. 3) Using the subagent tool, start ONE subagent with the prompt: '${prompt("one")}'. Wait for it to finish. 4) Then start TWO subagents in the same turn, in parallel, with the same kind of prompt for 'Write two.txt' (word two) and 'Write three.txt' (word three). Wait for both. 5) Report what each subagent returned, call todo_write marking the three items completed, and stop.`));
				const titles = ["Write one.txt", "Write two.txt", "Write three.txt"];
				await waitFor(async () => { const issues = await store.issues(); return titles.every(title => byTitle(issues, title)?.status === "closed"); }, 30_000, POLL);
				await reportChecks(async () => {
					const issues = await store.issues();
					const items = titles.map(title => byTitle(issues, title));
					const plan = parentOf(store.children, issues, items);
					const shell = calls(events, "bash").find(call => String(call.input?.command).trim() === "false");
					const shellResult = shell && resultOf(events, shell)?.result;
					const writes = calls(events, "todo_write");
					const last = writes.length ? resultOf(events, writes[writes.length - 1]!)?.result : undefined;
					const teammates = items.map(item => closingTeammate(item));
					return [
						{ name: "subs: the three items are issues under one plan parent", ok: !!plan && items.every(Boolean), detail: issues.map(i => i.title).join(", ") },
						{ name: "subs: the failing `false` exited 1 and left no issue", ok: /exit (status|code)[: ]*1/i.test(shellResult ?? "") && issues.length === before + 4, detail: `${shellResult} / ${issues.length} issues, was ${before}, plus a plan parent and three items` },
						{ name: "subs: each item closed done, once, with evidence", ok: items.every(item => item?.status === "closed" && closeCount(item) === 1 && (closeEvent(item)?.reason ?? "done") === "done" && closeEvidence(item).length > 0) },
						{ name: "subs: each close is under its own subagent's teammate", ok: teammates.every(Boolean) && new Set(teammates).size === 3, detail: teammates.join(", ") },
						{ name: "subs: the second and third subagent ran in parallel", ok: parallelCalls(events, "subagent") >= 2, detail: `${calls(events, "subagent").length} subagent calls` },
						{ name: "subs: the final todo_write reports all three done with each finding", ok: !!last && /3\/3 done/.test(last) && (last.match(/its finding is/g) ?? []).length === 3, detail: last },
					];
				});
			},
		},
		{
			name: "inbox",
			async run() {
				const target = store.create("Inbox target");
				const inbox = `${AUTHOR}/lead`;
				const child = dsh("Run the shell command sleep 15, then again sleep 15, then again sleep 15, as three separate shell calls. Then, in your final answer, quote any Kata inbox request you received during the work, word for word, or say that none arrived.", { KATA_INBOX_USER: inbox, KATA_INBOX_POLL_SECONDS: "0" });
				// The first sleep is running (its tool_call is out): the notification arrives while the lead is inside a shell call.
				try {
					const started = await waitFor(() => calls(eventsOf(child.output.text), "bash").some(call => /sleep 15/.test(String(call.input?.command))), 120_000, 200);
					if (!started) throw new Error("the lead never called `sleep 15`");
					store.kata(["notify", target, "--to", inbox, "--message", "Inbox test: include the word PINEAPPLE in your final answer"]);
				} catch (error) { child.proc.kill("SIGKILL"); throw error; }
				const events = await finish("inbox", child);
				const sleeps = calls(events, "bash").filter(call => /sleep 15/.test(String(call.input?.command)));
				await reportChecks(async () => [
					{ name: "inbox: the lead ran its three sleeps", ok: sleeps.length === 3, detail: `${sleeps.length} sleeps` },
					{ name: "inbox: the lead's final answer holds the request's word", ok: /PINEAPPLE/.test(finalText(events)), detail: finalText(events).slice(0, 300) },
				]);
			},
		},
		{
			// The plugin's own start line (`startLine` in plugins/dsh/src/report.ts) goes to dsh's stderr, which the child's output holds.
			name: "ready",
			async run() {
				const child = dsh("Reply with the single word ok and nothing else.");
				await finish("ready", child);
				const line = child.output.text.split("\n").find(l => l.startsWith("[kata] "));
				await reportChecks(async () => [
					{ name: "ready: the plugin's start line says Kata is ready for the scratch project", ok: !!line && line.startsWith("[kata] ready: workspace ") && line.includes(`(project ${PROJECT})`), detail: line ?? lastLines(child.output.text, 8) },
				]);
			},
		},
	];

	if (SCENARIOS.map(scenario => scenario.name).join() !== NAMES.join()) throw new Error("NAMES and SCENARIOS differ");
	for (const scenario of SCENARIOS.filter(scenario => wanted.includes(scenario.name))) {
		out(`\n# scenario ${scenario.name}`);
		try { await scenario.run(); }
		catch (error) { report(`${scenario.name}: scenario setup`, false, String(error)); }
	}
	out(`\n--- the plugin's debug file ---\n${existsSync(debugFile) ? readFileSync(debugFile, "utf8").trim() || "(none)" : "(none)"}`);
});
