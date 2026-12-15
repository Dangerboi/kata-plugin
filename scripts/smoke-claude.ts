// Smoke test: load the Claude Code mod into a real, headless `claude -p` against a real Kata daemon, and check what lands
// in a throwaway Kata store.
//
//   bun run smoke:claude [--model haiku] [--verbose]
//   bun run smoke:claude-failed [--model haiku]    (the second case below)
//
// THIS RUN IS PAID. Claude Code has no scripted model provider, so a real model does the work: it needs a Claude Code
// login (`claude auth login`; a subscription is billed as usage, an API key by the token) and spends a few cents on haiku.
// Run it before a release and after each Claude Code release; never from CI. Claude Code runs under a throwaway HOME: your settings, hooks, installed plugins and
// projects are never read or written. Only your login's credential store is linked in (an ANTHROPIC_API_KEY in the
// environment is used instead when set); a token Claude Code rotates during the run is copied back at teardown.
// Every CLAUDE_CODE_* variable is dropped, CLAUDE_CODE_OAUTH_TOKEN and the Bedrock or Vertex switches included, so a login
// through those reports "needs a login". The mod loads from this checkout with `--plugin-dir`; it is not installed.
// Model behaviour can fail a run that the plugin did right, so a failure prints the store to tell the two apart.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownComment } from "../core/delegates";
import { isReport, REPORT_HEADING } from "../core/delegate-text";
import { todoNoticeLine } from "../core/wording";
import {
	closeCount,
	closeEvent,
	closeEvidence,
	closeTranscript,
	closingTeammate,
	commentsOn,
	delegateKeys,
	eventsOf,
	labelled,
	waitFor,
	type Check,
	type Issue
} from "./smoke-checks";
import { claudeArgs, claudeEnv, failed, kataProject, lastLines, linkClaudeCredentials, option, reportChecks, runSmoke, runToEnd, sandbox, scratchRoot, teardown } from "./smoke-lib";

type Exit = { code: number | null; output: string };
type Run = { sessionId: string; home: string };
type Case = {
	name: string;
	project: string;
	prompt: string;
	allowedTools: string[];
	timeout: number;
	seed?: Record<string, string>;
	settle(project: ReturnType<typeof kataProject>): Promise<Issue[]>;
	checks(issues: Issue[], exit: Exit, run: Run): Check[];
	showOutput?: boolean;
};

const CLAUDE = delegateKeys("claude");
const model = option("--model") ?? "haiku";
const WRITE = "Write notes",
	VERIFY = "Verify notes",
	BUILD = "Await build",
	SHELL = "Shell close";
const TASK = "Write notes",
	OTHER = "Verify notes";

const livePrompt = [
	"Plan with your todo tool only, never the Task tools or TodoWrite.",
	`1. Make a plan of exactly three tasks, titled "${WRITE}", "${VERIFY}" and "${BUILD}".`,
	`2. Start "${WRITE}", create notes.txt in this folder containing the line smoke-ok, then mark the task done with a message of at least 40 characters and the command \`cat notes.txt\` as its evidence.`,
	`3. Hand "${VERIFY}" to a subagent: call the Agent tool (general-purpose) with a prompt that starts with the title in double quotes, exactly \`"${VERIFY}"\`, and asks it to check with \`grep smoke-ok notes.txt\` that notes.txt holds smoke-ok. Copy this into that prompt word for word: "Before you report back, comment on your Kata issue what you did. If the grep found smoke-ok, run \`kata close <your issue ref> --done --message '<at least 40 characters>' --test 'grep smoke-ok notes.txt' --agent\` and check that it succeeded. A report that leaves a verified issue open fails the task."`,
	`4. Hand "${BUILD}" to a second subagent the same way, without step 3's copied text (the Agent tool, general-purpose, a prompt that starts with the title in double quotes, exactly \`"${BUILD}"\`). Tell it to start exactly \`sleep 15\` as a BACKGROUND Bash command (run_in_background: true; no redirection, no \`&&\`), to end its turn right after starting it without polling or sleeping itself, and, when it is told the command finished, to check \`cat notes.txt\`, comment on its Kata issue what it did, and close that issue with the cat as evidence.`,
	`5. A reply of yours with no tool call ends this headless run, and ends every subagent still working with it (so "I am still waiting" as plain text ends it too). Until both subagents' issues are closed, every reply of yours must be a tool call: in the shell \`sleep 10\`, then \`kata list --status open --agent\`, and repeat, at most 12 times in all; after the 12th poll go on to step 6 whatever is still open. A subagent's report can come before its issue is closed: the "${BUILD}" subagent reports once it has only started its background command, and Claude Code never wakes it when that command finishes. So after that report, run \`sleep 10\` twice and then \`kata list --status open --agent\`; only if the "${BUILD}" issue is still listed open, call SendMessage to that subagent (its agent id is in the Agent result) with the text "the command finished". If it is already closed, send nothing.`,
	`6. When both issues are closed (or after the 12th poll), run \`kata create "${SHELL}" --body "Made by the smoke." --agent\` in the shell, then close that issue in the shell with \`kata close <its ref> --done --message "<at least 40 characters>" --test "cat notes.txt" --agent\`.`,
	"7. Answer DONE. Do nothing else."
].join("\n");

// Something posted on the item before its close: the plugin's report for the ended turn, or the subagent's own comment (the plugin posts no report when it commented
// before the turn ended). A subagent that waited inside its turn posts nothing before the close.
const postedBeforeClose = (issue: Issue | undefined) => {
	const events = issue?.events ?? [];
	const closed = events.findIndex(e => e.type === "issue.closed");
	return events.slice(0, closed < 0 ? 0 : closed).some(e => e.type === "issue.commented" && (isReport(String(e.payload?.body ?? "")) || ownComment(e.payload, closingTeammate(issue))));
};

const afterClose = (issue: Issue | undefined) => {
	const events = issue?.events ?? [];
	const closed = events.findIndex(e => e.type === "issue.closed");
	return closed < 0 ? [] : events.slice(closed + 1);
};

function liveChecks(issues: Issue[], exit: Exit, { sessionId }: Run): Check[] {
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
			// The subagent ends its turn while its own background command runs. The engine leaves it no row in its agent list, and the mod,
			// which saw it start a background Bash command, must not settle that turn end as an exit.
			name: `the subagent that waited on its own background command closed "${BUILD}" itself, once, and left no hand-back, exit note or report after the close`,
			ok:
				build?.status === "closed" &&
				closeCount(build) === 1 &&
				postedBeforeClose(build) &&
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


const failedPrompt = [
	"Plan with your todo tool only, never the Task tools or TodoWrite.",
	`1. Make a plan of exactly two tasks, titled "${TASK}" and "${OTHER}".`,
	`2. Hand "${TASK}" to a subagent: call the Agent tool with subagent_type "badmodel" and a prompt that starts with the title in double quotes, exactly \`"${TASK}"\`, and asks it to create notes.txt.`,
	`3. When it reports back (it may fail), start "${OTHER}" with your todo tool, then copy every line of that todo result that starts with "Kata:" into your answer, and stop.`
].join("\n");

// The lead's own transcript: its todo results are what the lead was told, whatever its final answer repeats.
function transcript({ home, sessionId }: Run): string {
	const projects = path.join(home, ".claude", "projects");
	if (!existsSync(projects)) return "";
	const file = readdirSync(projects).map(dir => path.join(projects, dir, `${sessionId}.jsonl`)).find(existsSync);
	return file ? readFileSync(file, "utf8") : "";
}

// The lead's notice of a delegate that failed before it ran a tool, from the core's own wording: any name, a reason.
const failedNotice = new RegExp(todoNoticeLine({ kind: "delegate-failed", name: "\u0000", reason: "\u0001" }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\u0000", '[^"\\\\]*').replace("\u0001", "\\S"));

function failedChecks(issues: Issue[], exit: Exit, run: Run): Check[] {
	const task = issues.find(i => i.title.includes(TASK));
	const parent = issues.find(i => i !== task && !i.title.includes(OTHER));
	const comments = [task, parent].flatMap(i => commentsOn(i));
	return [
		{ name: "claude exited cleanly", ok: exit.code === 0, detail: `exit ${exit.code}\n${lastLines(exit.output)}` },
		{ name: `"${TASK}" has no comment and no report was posted for the failed subagent`, ok: !!task && !comments.some(b => b.startsWith(REPORT_HEADING)), detail: JSON.stringify(comments) },
		{ name: "the lead was told the subagent failed before it ran a tool, with a reason", ok: failedNotice.test(transcript(run)), detail: lastLines(exit.output, 30) }
	];
}


const SHELL_KATA = ["Bash(kata *)"];
const CASES: Record<string, Case> = {
	claude: {
		name: "claude",
		project: "claude-smoke",
		prompt: livePrompt,
		// A headless run refuses whatever would ask. Every Kata command the run makes is allowed by one rule, so a rewritten
		// `kata close` (an `env` prefix no allow rule matches) must keep that rule's permission; the rest lets the agents check
		// notes.txt however the model words it.
		allowedTools: [...SHELL_KATA, "Bash(grep *)", "Bash(cat *)", "Bash(echo *)", "Bash(cd *)", "Bash(ls *)", "Bash(sleep *)", "SendMessage", "Read", "Write", "Edit"],
		timeout: 600_000,
		// The parent closes while the session ends; give a slow Kata a moment before judging.
		async settle(project) {
			let issues: Issue[] = [];
			await waitFor(async () => (issues = await project.issues()).some(i => i.metadata[CLAUDE.auto] === true && i.status === "closed"), 10_000, 500);
			return issues;
		},
		checks: liveChecks,
	},
	"claude-failed": {
		name: "claude-failed",
		project: "claude-failed-smoke",
		prompt: failedPrompt,
		allowedTools: [...SHELL_KATA, "Read", "Write"],
		timeout: 300_000,
		seed: { ".claude/agents/badmodel.md": "---\nname: badmodel\ndescription: Does notes work.\nmodel: claude-nonexistent-9\n---\nYou do the task you are given.\n" },
		settle: project => project.issues(),
		checks: failedChecks,
		showOutput: true,
	},
};

const selected = option("--case") ?? "claude";
const smoke = CASES[selected];
if (!smoke) { console.error(`Unknown --case ${selected}. Known: ${Object.keys(CASES).join(", ")}`); process.exit(2); }

await runSmoke(async () => {
	const tmp = scratchRoot(`${smoke.name}-smoke-`);
	const { work, home, env } = sandbox(tmp, { env: claudeEnv });
	for (const [file, body] of Object.entries(smoke.seed ?? {})) {
		mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
		writeFileSync(path.join(work, file), body);
	}
	linkClaudeCredentials(home);
	const login = spawnSync("claude", ["auth", "status"], { env, encoding: "utf8", timeout: 30_000 });
	if (login.status !== 0 || !/"loggedIn":\s*true/.test(login.stdout)) {
		teardown();
		console.error(`smoke:${smoke.name} needs a Claude Code login (\`claude auth login\`). The run is paid.`);
		process.exit(2);
	}
	console.log(`smoke:${smoke.name} is a paid run: one headless claude -p on ${model}.`);
	const run: Run = { sessionId: randomUUID(), home };
	const project = kataProject(env, work, smoke.project);
	project.init();
	console.log(`\n# claude -p (live, ${model}) in ${work}`);
	const exit = await runToEnd("claude", claudeArgs({ prompt: smoke.prompt, model, sessionId: run.sessionId, allowedTools: smoke.allowedTools }), { env, cwd: work, timeout: smoke.timeout });
	const issues = await smoke.settle(project);
	await reportChecks(() => smoke.checks(issues, exit, run));
	if (smoke.showOutput || failed()) console.log(`\nclaude output:\n${lastLines(exit.output, 40)}`);
	if (failed()) {
		console.log("\nStore at the end of the run:");
		for (const i of issues) console.log(JSON.stringify({ ref: i.ref, title: i.title, status: i.status, metadata: i.metadata, events: i.events.map(e => e.type) }));
	}
});
