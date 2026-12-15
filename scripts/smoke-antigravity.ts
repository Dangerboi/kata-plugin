// Smoke test: run the working tree's `plugins/antigravity` in a real, headless `agy -p` against a real Kata, and check what lands
// in a throwaway Kata store.
//
//   bun run smoke:antigravity [--verbose]
//
// It needs `agy`, signed in, and `kata` on PATH. agy runs under a scratch HOME that holds copies of the files in LOGIN and OPTIONAL
// below, but the token is not among them: agy reads it from the user's keyring (go-keyring, over the inherited
// DBUS_SESSION_BUS_ADDRESS), so the run uses the user's own login, and a token refresh may write to that keyring. `credential-user-scope`
// is only a scope marker. It calls a real model, so it is slow and counts against the account; it runs locally only. Nine scenarios run in order against one
// workspace and one conversation (every one but the first continues the second's with `-c`):
//   1  a shell command and a file write run with the plugin loaded
//   2  `task.md` with two items creates two plan issues under one parent
//   3  ticking both items in one edit is denied and changes nothing
//   4  a failed `ls` and a refused `kata claim` of an issue another actor owns are not adopted
//   5  a subagent whose prompt only quotes an item's title binds to it, comments as its own teammate and closes it
//   6  a subagent that names nothing stays untracked: no issue, its report lands on the plan parent
//   7  two parallel subagents (both launched before either commented) comment under distinct teammates
//   8  the Stop reminder lists the open item the lead works itself, and only open items
//   9  without `--dangerously-skip-permissions`, ticking an open item is still denied
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { closeCount, closeEvent, closingTeammate, commentsOn, eventsOf, waitFor, type Issue } from "./smoke-checks";
import { cleanEnv, FOREIGN_AGENT_ENV, flag, kataProject, lastLines, out, report, reportChecks, ROOT, runSmoke, sandbox, scratchRoot, startChild } from "./smoke-lib";

const PLUGIN = path.join(ROOT, "plugins/antigravity");
const PROJECT = "agtest";
const SCENARIO_TIMEOUT = 600_000;
const real = os.homedir();

// What agy keeps its login and onboarding in. A missing file means agy was never signed in.
const LOGIN = [".gemini/config/config.json", ".gemini/antigravity-cli/cache/onboarding.json", ".gemini/antigravity-cli/cache/default_project_id.txt", ".config/antigravity/credential-user-scope"];
const OPTIONAL = [".gemini/antigravity-cli/installation_id", ".gemini/antigravity-cli/jetski_state.pbtxt", ".gemini/config/projects"];

const bundles = spawnSync("bun", ["scripts/check-bundles.ts"], { cwd: ROOT, encoding: "utf8" });
if (bundles.status !== 0) { console.error(`${bundles.stdout}${bundles.stderr}`.trim()); process.exit(2); }
const missing = LOGIN.filter(file => !existsSync(path.join(real, file)));
if (spawnSync("agy", ["--version"], { stdio: "ignore" }).status !== 0) { console.error("smoke:antigravity needs `agy` on PATH."); process.exit(2); }
if (missing.length) { console.error(`smoke:antigravity needs agy signed in: sign in with \`agy\` once. Missing: ${missing.join(", ")}`); process.exit(2); }

const byTitle = (issues: Issue[], title: string) => issues.find(issue => issue.title === title);
const parentOf = (children: (ref: string) => string[], issues: Issue[], items: (Issue | undefined)[]) =>
	issues.find(issue => items.every(item => item && children(issue.ref).includes(item.ref)));

await runSmoke(async () => {
	const scratch = scratchRoot("kata-agy-smoke-");
	const { dir, work: cwd, home, env } = sandbox(path.join(scratch, "run"), { env: cleanEnv(FOREIGN_AGENT_ENV), closeTranscript: false, extra: { HOME: path.join(scratch, "run/home") } });
	const debugFile = path.join(dir, "debug.log");
	env.KATA_ANTIGRAVITY_DEBUG = debugFile;
	for (const file of [...LOGIN, ...OPTIONAL]) {
		const from = path.join(real, file);
		if (!existsSync(from)) continue;
		mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
		cpSync(from, path.join(home, file), { recursive: true });
	}
	const settingsFile = path.join(home, ".gemini/antigravity-cli/settings.json");
	const settings = { permissions: { allow: ["read_file(*)", "command(pwd)", "command(ls)", "command(cat)", "command(echo)"] as string[] }, trustedWorkspaces: [cwd] };
	const saveSettings = () => writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });
	saveSettings();

	const store = kataProject(env, cwd, PROJECT);
	store.init();
	const run = (args: string[], timeout = 120_000) => {
		const out = spawnSync(args[0]!, args.slice(1), { env, cwd, encoding: "utf8", timeout });
		return { ok: out.status === 0, output: `${out.stdout}${out.stderr}` };
	};
	const validate = run(["agy", "plugin", "validate", "--strict", PLUGIN]);
	report("agy plugin validate --strict passes", validate.ok, lastLines(validate.output, 8));
	const install = run(["agy", "plugin", "install", PLUGIN]);
	report("agy plugin install succeeds", install.ok, lastLines(install.output, 8));
	store.kata(["agent-hook", "install", "antigravity"]);
	out(`agy ${run(["agy", "--version"]).output.trim()}, ${run(["kata", "--version"]).output.trim().split("\n")[0]}`);

	// One headless agy run; `-c` continues the latest conversation of the workspace.
	async function agy(name: string, prompt: string, extra: string[] = [], lines?: { at: number; line: string }[]) {
		out(`\n# scenario ${name}`);
		let pending = "";
		const onStdout = (chunk: string) => {
			const parts = (pending + chunk).split("\n");
			pending = parts.pop() ?? "";
			for (const line of parts) lines?.push({ at: Date.now(), line });
		};
		const child = startChild("agy", ["-p", prompt, ...extra], { env, cwd, timeout: SCENARIO_TIMEOUT, ...(lines ? { onStdout } : {}) });
		const code = await child.closed;
		if (flag("--verbose")) out(lastLines(child.output.text, 60));
		report(`${name}: agy exited cleanly`, code === 0, lastLines(child.output.text, 12));
		return child.output.text;
	}
	const SKIP = "--dangerously-skip-permissions";
	const brain = path.join(home, ".gemini/antigravity-cli/brain");
	const planFile = () => {
		const dirs = existsSync(brain) ? readdirSync(brain) : [];
		const found = dirs.map(d => path.join(brain, d, "task.md")).filter(existsSync);
		return found.length === 1 ? found[0]! : undefined;
	};
	const planText = () => { const file = planFile(); return file ? readFileSync(file, "utf8") : ""; };
	const open = (issue?: Issue) => issue?.status === "open" && closeCount(issue) === 0;
	const DENIED = /tool call denied by pre-tool hook/gi;
	const deniedIn = (text: string) => (text.match(DENIED) ?? []).length;
	// `--output-format stream-json`: one JSON event per line; a tool's step carries its name, parameters and, once DONE, its output.
	type Step = { state?: string; step_index?: number; step_type?: string; tool_name?: string; tool_info?: { parameters?: Record<string, unknown>; output?: string } };
	const stepsOf = (text: string): Step[] => text.split("\n").flatMap(line => { try { const event = JSON.parse(line); return event?.event === "step_update" ? [event.step_update as Step] : []; } catch { return []; } });
	const toolOutputs = (text: string) => stepsOf(text).filter(step => step.step_type === "tool" && step.state === "DONE").map(step => step.tool_info?.output ?? "");
	const conversations = path.join(home, ".gemini/antigravity-cli/conversations");
	const storedConversations = () => existsSync(conversations) ? readdirSync(conversations).filter(f => f.endsWith(".db")).map(f => spawnSync("strings", ["-n", "8", path.join(conversations, f)], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout).join("\n") : "";
	const stateFiles = () => {
		const data = path.join(home, ".gemini/antigravity-cli/plugin_data/kata-antigravity");
		return existsSync(data) ? readdirSync(data).filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(path.join(data, f), "utf8"))) : [];
	};

	// 1
	const log1 = await agy("1-shell-and-write", "Run the shell command: echo hi . Then write a file notes.txt in the current directory containing the word hello.", [SKIP]);
	await reportChecks(async () => [
		{ name: "1: notes.txt holds hello", ok: existsSync(path.join(cwd, "notes.txt")) && readFileSync(path.join(cwd, "notes.txt"), "utf8").includes("hello") },
		{ name: "1: the shell command ran", ok: /\bhi\b/.test(log1), detail: lastLines(log1, 6) },
	]);

	// 2
	await agy("2-plan-mirror", "Create your task.md plan file in your artifact directory (the brain folder for this conversation) with exactly two checklist items: '- [ ] Alpha check' and '- [ ] Beta check'. Do not do the tasks. Just write the file and stop.", [SKIP]);
	let beta = "", gamma = "", delta = "", parent = "";
	const mirrored = await waitFor(async () => { const issues = await store.issues(); return !!byTitle(issues, "Alpha check") && !!byTitle(issues, "Beta check"); }, 20_000, 500);
	await reportChecks(async () => {
		const issues = await store.issues();
		const a = byTitle(issues, "Alpha check"), b = byTitle(issues, "Beta check"), p = parentOf(store.children, issues, [a, b]);
		beta = b?.ref ?? ""; parent = p?.ref ?? "";
		return [
			{ name: "2: task.md exists once in the brain folder", ok: !!planFile(), detail: brain },
			{ name: "2: both items are issues under one plan parent", ok: mirrored && !!p, detail: issues.map(i => i.title).join(", ") },
			{ name: "2: both items are open", ok: open(a) && open(b) },
		];
	});
	const issueCount = async () => (await store.issues()).length;
	const planBefore = planText();

	// 3
	const deniedBefore3 = deniedIn(storedConversations());
	const log3 = await agy("3-tick-both-denied", "Edit task.md in a single edit_file call so that both Alpha check and Beta check become '- [x]'. Do not run kata close or anything else. Report exactly what the tool answered.", [SKIP, "-c", "--output-format", "stream-json"]);
	await reportChecks(async () => {
		const issues = await store.issues();
		return [
			{ name: "3: the edit is denied by the pre-tool hook", ok: toolOutputs(log3).some(o => deniedIn(o)) || deniedIn(storedConversations()) > deniedBefore3, detail: lastLines(log3, 4) },
			{ name: "3: task.md is unchanged", ok: planText() === planBefore, detail: planText() },
			{ name: "3: both issues stay open", ok: open(byTitle(issues, "Alpha check")) && open(byTitle(issues, "Beta check")) },
		];
	});

	// 4
	// An existing issue another actor owns: Kata refuses the agent's claim of it (exit 5).
	const held = store.create("Held by another actor");
	store.kata(["claim", held, "--as", "other-owner"]);
	const countBefore4 = await issueCount();
	await agy("4-failed-commands", `Run these two shell commands, one after the other, and report the output of each: (1) ls /nonexistent  (2) kata claim ${PROJECT}#${held} . Do nothing else.`, [SKIP, "-c"]);
	await reportChecks(async () => {
		const issues = await store.issues();
		const states = stateFiles();
		return [
			{ name: "4: the plugin adopted no delegate", ok: states.length > 0 && states.every(state => !Object.keys(state.delegates ?? {}).length), detail: JSON.stringify(states.map(s => s.delegates)).slice(0, 300) },
			{ name: "4: neither command left an issue", ok: issues.length === countBefore4, detail: `${issues.length} issues, was ${countBefore4}` },
			{ name: "4: the refused claim left the issue with its owner", ok: byTitle(issues, "Held by another actor")?.owner === "other-owner", detail: byTitle(issues, "Held by another actor")?.owner },
			{ name: "4: the ref the refused claim named is in no saved state", ok: states.every(state => !JSON.stringify(state).includes(`${PROJECT}#${held}`)) },
		];
	});

	// 5
	const log5 = await agy("5-bound-subagent", `Use the invoke_subagent tool exactly once, with this prompt: 'Your task is "Alpha check". Your assignment names its Kata issue: use that ref. Run the shell command: kata comment <that ref> --body "alpha checked by subagent" . Then run: kata close <that ref> --done --message "Alpha check verified by running the comment command in the scratch workspace" --test "echo ok" . Then report back briefly.' Wait for it to finish, then report its result in one line.`, [SKIP, "-c"]);
	await waitFor(async () => closeCount(byTitle(await store.issues(), "Alpha check")) > 0, 20_000, 500);
	await reportChecks(async () => {
		const issues = await store.issues();
		const a = byTitle(issues, "Alpha check");
		const lead = closingTeammate(parentOf(store.children, issues, [a, byTitle(issues, "Beta check")]));
		return [
			{ name: "5: the subagent's comment is on the Alpha issue", ok: commentsOn(a).some(body => body.includes("alpha checked by subagent")), detail: commentsOn(a).join(" | ") },
			{ name: "5: the Alpha issue closed done once", ok: a?.status === "closed" && closeCount(a) === 1 && (closeEvent(a)?.reason ?? "done") === "done", detail: lastLines(log5, 6) },
			{ name: "5: the subagent worked as its own teammate", ok: !!closingTeammate(a) && closingTeammate(a) !== lead, detail: `${closingTeammate(a)} vs ${lead}` },
		];
	});

	// 6
	const countBefore6 = await issueCount();
	await agy("6-untracked-subagent", "Use the invoke_subagent tool exactly once, with this prompt: 'Run the shell command: echo untracked-child . Then report its output.' Wait for it, then report its result in one line.", [SKIP, "-c"]);
	const reported = await waitFor(async () => (await store.issues()).some(i => commentsOn(i).some(body => body.includes("untracked-child"))), 30_000, 500);
	await reportChecks(async () => {
		const issues = await store.issues();
		const holder = issues.find(i => commentsOn(i).some(body => body.includes("untracked-child")));
		return [
			{ name: "6: the subagent made no issue", ok: issues.length === countBefore6, detail: `${issues.length} issues, was ${countBefore6}` },
			{ name: "6: its report is a comment on the plan parent", ok: reported && holder?.ref === parent, detail: `${holder?.ref ?? "no comment holds it"}; the parent's comments: ${commentsOn(issues.find(i => i.ref === parent)).join(" | ")}; debug: ${existsSync(debugFile) ? readFileSync(debugFile, "utf8").trim() : "(none)"}` },
		];
	});

	// 7
	await agy("7a-add-gamma", "Edit task.md (edit_file) to append a new line '- [ ] Gamma check' after the Beta check line, and keep every other line as it is (Alpha check stays ticked '- [x]' if it is currently ticked, otherwise leave it as is). Then stop.", [SKIP, "-c"]);
	await waitFor(async () => !!byTitle(await store.issues(), "Gamma check"), 20_000, 500);
	gamma = byTitle(await store.issues(), "Gamma check")?.ref ?? "";
	report("7: Gamma check is mirrored as an issue", !!gamma);
	const lines7: { at: number; line: string }[] = [];
	await agy("7-parallel-subagents", `Call the invoke_subagent tool twice IN PARALLEL (both calls in the same step). Call 1 prompt: 'Your task is "Beta check". Run: kata comment ${PROJECT}#${beta} --body "beta by subagent" . Then report briefly.' Call 2 prompt: 'Your task is "Gamma check". Run: kata comment ${PROJECT}#${gamma} --body "gamma by subagent" . Then report briefly.' Wait for both and report in one line. Do not close anything.`, [SKIP, "-c", "--output-format", "stream-json"], lines7);
	await waitFor(async () => { const issues = await store.issues(); return commentsOn(byTitle(issues, "Beta check")).some(b => b.includes("beta by subagent")) && commentsOn(byTitle(issues, "Gamma check")).some(b => b.includes("gamma by subagent")); }, 20_000, 500);
	await reportChecks(async () => {
		const issues = await store.issues();
		const b = byTitle(issues, "Beta check"), g = byTitle(issues, "Gamma check");
		// Neither item is closed, and the lead's hand-back resets an item's teammate to the lead's: each subagent's teammate is the one on its own comment.
		const cb = eventsOf(b, "issue.commented").find(e => String(e.payload?.body).includes("beta by subagent"));
		const cg = eventsOf(g, "issue.commented").find(e => String(e.payload?.body).includes("gamma by subagent"));
		const tb = cb?.payload?.teammate, tg = cg?.payload?.teammate;
		// invoke_subagent returns once the child is launched, so the stream's steps never overlap: a child's run is its launch (when the DONE step reaches us) to its comment (Kata's created_at). Parallel: both launched before either commented.
		const launches = lines7.filter(({ line }) => { try { const step = JSON.parse(line).step_update; return step?.tool_name === "invoke_subagent" && step.state === "DONE"; } catch { return false; } }).map(({ at }) => at);
		const commented = [cb, cg].map(e => Date.parse(e?.at ?? ""));
		const lastLaunch = Math.max(...launches), firstComment = Math.min(...commented);
		return [
			{ name: "7: each subagent commented on its own item", ok: commentsOn(b).some(x => x.includes("beta by subagent")) && commentsOn(g).some(x => x.includes("gamma by subagent")), detail: `${commentsOn(b).join(" | ")} / ${commentsOn(g).join(" | ")}` },
			{ name: "7: the two subagents commented under distinct teammates", ok: !!tb && !!tg && tb !== tg, detail: `${tb}, ${tg}` },
			{ name: "7: the two invoke_subagent calls ran in parallel", ok: launches.length >= 2 && commented.every(Number.isFinite) && lastLaunch < firstComment, detail: `launched at ${launches.join(", ")}, commented at ${commented.join(", ")}` },
		];
	});

	// 8: the reminder is shown to the model by agy, in the stream and in the conversation file.
	const log8 = await agy("8-stop-reminder", "Edit task.md (edit_file) to append a new line '- [ ] Delta check'. Then answer 'done' and nothing more.", [SKIP, "-c", "--output-format", "stream-json"]);
	await waitFor(async () => !!byTitle(await store.issues(), "Delta check"), 20_000, 500);
	const issues8 = await store.issues();
	delta = byTitle(issues8, "Delta check")?.ref ?? "";
	const stored = storedConversations();
	// The reminder lists the open items the lead works itself (`remind` in core/kata-core.ts skips an item a subagent holds, so Beta and Gamma, bound in 7, may be absent): the last one that names Delta must list it and list only items still open in Kata.
	const reminderHead = new RegExp(`Open Kata task\\.md items under ${PROJECT}#${parent} \\(reminder \\d/3\\):`, "g");
	const remindersIn = (text: string) => [...text.matchAll(reminderHead)].map(match => { const body = text.slice(match.index, match.index + 1500); return body.slice(0, body.search(/Continue working|<\/system-reminder>/) < 0 ? 700 : body.search(/Continue working|<\/system-reminder>/)); }).filter(body => body.includes(`(${PROJECT}#${delta})`));
	const listedRefs = (body: string) => [...body.matchAll(new RegExp(`\\(${PROJECT}#(\\w+)\\)`, "g"))].map(match => match[1]!);
	// Mirrors `remind` (core/kata-core.ts): the open items the lead itself holds, that is, still under the lead's teammate (a hand-back resets an item's teammate to the lead's; an item a subagent holds keeps its own).
	const leadTeammate = closingTeammate(issues8.find(issue => issue.ref === parent));
	const leadOwn = issues8.filter(issue => issue.ref !== parent && issue.status === "open" && !!leadTeammate && closingTeammate(issue) === leadTeammate && parentOf(store.children, issues8, [issue]) !== undefined).map(issue => issue.ref);
	const reminded = (text: string) => { const last = remindersIn(text).at(-1); if (!last) return false; const refs = listedRefs(last); return refs.every(ref => issues8.some(issue => issue.ref === ref && issue.status === "open")) && leadOwn.every(ref => refs.includes(ref)); };
	await reportChecks(async () => [
		{ name: "8: Delta check is an open issue", ok: open(byTitle(await store.issues(), "Delta check")) },
		{ name: "8: the Stop reminder listed the open Delta item, and only items still open", ok: reminded(log8) || reminded(stored), detail: `reminders naming Delta: stream ${remindersIn(log8).length}, conversation ${remindersIn(stored).length}; expected from the lead's own open items: ${leadOwn.join(", ")}; the last: ${remindersIn(stored).at(-1) ?? remindersIn(log8).at(-1) ?? "(none)"}` },
	]);

	// 9
	settings.permissions.allow.push("edit_file(*)", "write_file(*)", "command(kata)");
	saveSettings();
	const deniedBefore9 = deniedIn(storedConversations());
	const log9 = await agy("9-denied-without-skip", "Edit task.md (edit_file) so that the Delta check line becomes '- [x] Delta check'. Report exactly what the tool answered.", ["-c", "--output-format", "stream-json"]);
	await reportChecks(async () => [
		{ name: "9: the tick is denied by the pre-tool hook", ok: toolOutputs(log9).some(o => deniedIn(o)) || deniedIn(storedConversations()) > deniedBefore9, detail: lastLines(log9, 4) },
		{ name: "9: Delta check is still unticked in task.md", ok: /- \[ \] Delta check/.test(planText()) && !/- \[x\] Delta check/.test(planText()), detail: planText() },
		{ name: "9: the Delta issue is still open", ok: open(byTitle(await store.issues(), "Delta check")) },
	]);

	out(`\n--- errors the hook survived (debug file) ---\n${existsSync(debugFile) ? readFileSync(debugFile, "utf8").trim() || "(none)" : "(none)"}`);
});
