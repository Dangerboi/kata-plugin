// Smoke test: load the Claude Code mod into a real, headless `claude -p` against a real Kata daemon, and check what lands
// in a throwaway Kata store.
//
//   bun run smoke:claude [--model haiku] [--verbose]
//
// THIS RUN IS PAID. Claude Code has no scripted model provider, so a real model does the work: it needs a Claude Code
// login (`claude auth login`; a subscription is billed as usage, an API key by the token) and spends a few cents on haiku.
// Run it before a release and after each Claude Code release; never from CI. The Kata store is a throwaway one (a fresh
// KATA_HOME, in a fresh Git folder). Claude Code runs under a throwaway HOME: your settings, hooks, installed plugins and
// projects are never read or written. Only your login's credential store is linked in (an ANTHROPIC_API_KEY in the
// environment is used instead when set); a token Claude Code rotates during the run is copied back at teardown.
// Every CLAUDE_CODE_* variable is dropped, CLAUDE_CODE_OAUTH_TOKEN and the Bedrock or Vertex switches included, so a login
// through those reports "needs a login". The mod loads from this checkout with `--plugin-dir`; it is not installed.
// Model behaviour can fail a run that the plugin did right, so a failure prints the store to tell the two apart.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { ownComment } from "../core/delegates";
import {
	claudeEnv,
	closeCount,
	closeEvent,
	closeEvidence,
	closeTranscript,
	closingTeammate,
	commentsOn,
	delegateKeys,
	eventsOf,
	kataProject,
	labelled,
	linkClaudeCredentials,
	lastLines,
	option,
	report,
	reportChecks,
	runToEnd,
	scratchRoot,
	teardown,
	verdict,
	waitFor,
	type Check,
	type Issue
} from "./smoke-lib";

const CLAUDE = delegateKeys("claude");

const root = path.resolve(import.meta.dirname, "..");
const model = option("--model") ?? "haiku";
const PROJECT = "claude-smoke";
const TIMEOUT_MS = 600_000;
const WRITE = "Write notes",
	VERIFY = "Verify notes",
	BUILD = "Await build",
	SHELL = "Shell close";

const tmp = scratchRoot("claude-kata-smoke-");
const work = path.join(tmp, "repo"),
	kataHome = path.join(tmp, "kata");
const home = path.join(tmp, "home");
mkdirSync(work);
mkdirSync(kataHome);
mkdirSync(home);
// No outer Claude Code session or config in the environment, and a throwaway HOME with only the login linked in.
const env: NodeJS.ProcessEnv = { ...claudeEnv(home), KATA_HOME: kataHome, KATA_CLOSE_TRANSCRIPT_ENABLED: "true" };
linkClaudeCredentials(home);
const login = spawnSync("claude", ["auth", "status"], { env, encoding: "utf8", timeout: 30_000 });
if (login.status !== 0 || !/"loggedIn":\s*true/.test(login.stdout)) {
	teardown();
	console.error("smoke:claude needs a Claude Code login (`claude auth login`). The run is paid.");
	process.exit(2);
}
console.log(`smoke:claude is a paid run: one headless claude -p on ${model}.`);
const sessionId = randomUUID();
const project = kataProject(env, work, PROJECT);

const prompt = [
	"Plan with your todo tool only, never the Task tools or TodoWrite.",
	`1. Make a plan of exactly three tasks, titled "${WRITE}", "${VERIFY}" and "${BUILD}".`,
	`2. Start "${WRITE}", create notes.txt in this folder containing the line smoke-ok, then mark the task done with a message of at least 40 characters and the command \`cat notes.txt\` as its evidence.`,
	`3. Hand "${VERIFY}" to a subagent: call the Agent tool (general-purpose) with a prompt that starts with the title in double quotes, exactly \`"${VERIFY}"\`, and asks it to check with \`grep smoke-ok notes.txt\` that notes.txt holds smoke-ok. Copy this into that prompt word for word: "Before you report back, comment on your Kata issue what you did. If the grep found smoke-ok, run \`kata close <your issue ref> --done --message '<at least 40 characters>' --test 'grep smoke-ok notes.txt' --agent\` and check that it succeeded. A report that leaves a verified issue open fails the task."`,
	`4. Hand "${BUILD}" to a second subagent the same way, without step 3's copied text (the Agent tool, general-purpose, a prompt that starts with the title in double quotes, exactly \`"${BUILD}"\`). Tell it to start exactly \`sleep 15\` as a BACKGROUND Bash command (run_in_background: true; no redirection, no \`&&\`), to end its turn right after starting it without polling or sleeping itself, and, when it is told the command finished, to check \`cat notes.txt\`, comment on its Kata issue what it did, and close that issue with the cat as evidence.`,
	`5. Never end your turn while a subagent has not reported back: a headless run ends with your turn, and ends the subagent with it. While you wait for the reports, run \`sleep 10\` in the shell and look again, as often as needed.`,
	`6. When both report back, run \`kata create "${SHELL}" --body "Made by the smoke." --agent\` in the shell, then close that issue in the shell with \`kata close <its ref> --done --message "<at least 40 characters>" --test "cat notes.txt" --agent\`.`,
	"7. Answer DONE. Do nothing else."
].join("\n");

// The events an issue got after its first close.
const afterClose = (issue: Issue | undefined) => {
	const events = issue?.events ?? [];
	const closed = events.findIndex(e => e.type === "issue.closed");
	return closed < 0 ? [] : events.slice(closed + 1);
};

function checks(issues: Issue[], exit: { code: number | null; output: string }): Check[] {
	const parents = issues.filter(i => i.metadata[CLAUDE.auto] === true);
	const parent = parents[0];
	const tasks = issues.filter(i => i !== parent);
	const write = tasks.find(i => i.title.includes(WRITE)),
		verify = tasks.find(i => i.title.includes(VERIFY)),
		build = tasks.find(i => i.title.includes(BUILD)),
		shell = tasks.find(i => i.title.includes(SHELL));
	const bySession = (issue: Issue | undefined) => closeTranscript(issue)?.agent === "claude" && closeTranscript(issue)?.session_id === sessionId;
	return [
		{ name: "claude exited cleanly", ok: exit.code === 0, detail: `exit ${exit.code}\n${lastLines(exit.output)}` },
		{
			name: "one automatic parent was made for the session",
			ok: parents.length === 1 && parent.metadata[CLAUDE.session] === sessionId,
			detail: JSON.stringify(parents.map(p => [p.ref, p.metadata]))
		},
		{ name: "the plan has its three tasks under the parent", ok: !!write && !!verify && !!build, detail: JSON.stringify(issues.map(i => [i.ref, i.title, i.status])) },
		{
			name: `"${WRITE}" is closed with evidence and the session's transcript`,
			ok: write?.status === "closed" && closeEvidence(write).length > 0 && bySession(write),
			detail: JSON.stringify(closeEvent(write))
		},
		{
			name: `"${VERIFY}" was bound to the subagent: its issue carries the lead's session`,
			ok: verify?.metadata[CLAUDE.session] === sessionId,
			detail: JSON.stringify(verify?.metadata)
		},
		{
			name: `the subagent closed "${VERIFY}" itself, once, with evidence, a comment of its own and the lead's transcript`,
			ok:
				verify?.status === "closed" &&
				closeCount(verify) === 1 &&
				closeEvidence(verify).length > 0 &&
				eventsOf(verify, "issue.commented").some(e => ownComment(e.payload, closingTeammate(verify))) &&
				bySession(verify),
			detail: JSON.stringify(verify?.events)
		},
		{
			// The subagent ends its turn while its own background command runs. The engine leaves it no row in its agent list, and the mod, which saw
			// it start a background Bash command, must not settle that turn end as an exit: the issue is neither handed back nor noted as "exited without closing" while it works, and the report of its final
			// turn is not posted again after its own comment and close.
			name: `the subagent that waited on its own background command closed "${BUILD}" itself, once, and left no hand-back, exit note or report after the close`,
			ok:
				build?.status === "closed" &&
				closeCount(build) === 1 &&
				eventsOf(build, "issue.commented").some(e => ownComment(e.payload, closingTeammate(build))) &&
				!labelled(build) &&
				!commentsOn(build).some(body => body.includes("without closing")) &&
				!afterClose(build).some(e => e.type === "issue.commented") &&
				build.metadata[CLAUDE.subagent] === undefined &&
				bySession(build),
			detail: JSON.stringify(build?.events)
		},
		{
			name: `the lead closed "${SHELL}" in Bash with the session's transcript, past the \`Bash(kata *)\` allow rule`,
			ok: shell?.status === "closed" && bySession(shell),
			detail: JSON.stringify(closeEvent(shell))
		},
		{
			name: `"${VERIFY}" was returned to the lead: no subagent id left on it`,
			ok: !!verify && verify.metadata[CLAUDE.subagent] === undefined,
			detail: JSON.stringify(verify?.metadata)
		},
		{
			name: "no task was handed back for review",
			ok: tasks.every(i => !i.events.some(e => JSON.stringify(e.payload).includes("needs-review"))),
			detail: JSON.stringify(tasks.map(i => [i.ref, i.events.map(e => e.type)]))
		},
		{
			name: "the parent was closed at session end, after its children",
			ok: parent?.status === "closed" && closeCount(parent) === 1 && closeTranscript(parent)?.agent === "claude",
			detail: JSON.stringify([parent?.status, closeEvent(parent)])
		}
	];
}

try {
	project.init();
	const args = [
		"-p",
		prompt,
		"--model",
		model,
		"--plugin-dir",
		path.join(root, "plugins/claude-code"),
		"--session-id",
		sessionId,
		// A headless run refuses whatever would ask. Every Kata command the run makes is allowed by one rule, so a rewritten
		// `kata close` (an `env` prefix no allow rule matches) must keep that rule's permission; the rest lets the agents check
		// notes.txt however the model words it.
		"--permission-mode",
		"default",
		"--allowedTools",
		"Bash(kata *)",
		"Bash(grep *)",
		"Bash(cat *)",
		"Bash(echo *)",
		"Bash(cd *)",
		"Bash(ls *)",
		"Bash(sleep *)",
		"Read",
		"Write",
		"Edit",
		"--max-budget-usd",
		"1"
	];
	console.log(`\n# claude -p (live, ${model}) in ${work}`);
	const exit = await runToEnd("claude", args, { env, cwd: work, timeout: TIMEOUT_MS });
	let issues: Issue[] = [];
	// The parent closes while the session ends; give a slow Kata a moment before judging.
	await waitFor(async () => (issues = await project.issues()).some(i => i.metadata[CLAUDE.auto] === true && i.status === "closed"), 10_000, 500);
	await reportChecks(() => checks(issues, exit));
	if (verdict() !== 0) {
		console.log("\nStore at the end of the run:");
		for (const i of issues)
			console.log(JSON.stringify({ ref: i.ref, title: i.title, status: i.status, metadata: i.metadata, events: i.events.map(e => e.type) }));
		console.log(`\nclaude output:\n${lastLines(exit.output, 40)}`);
		process.exitCode = 1;
	}
} catch (error) {
	report("run", false, String(error));
	process.exitCode = 1;
} finally {
	teardown();
}
process.exit(process.exitCode ?? 0);
