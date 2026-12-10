// Smoke test: a subagent whose agent definition pins a model the host cannot run fails before its first turn. Checks what a real
// headless `claude -p` does with the mod against a throwaway Kata: no comment on the plan item, and the lead's next todo result names the reason.
//
//   bun run smoke:claude-failed [--model haiku]
//
// THIS RUN IS PAID (a few cents on haiku), needs `claude auth login`, and uses a fresh KATA_HOME and a throwaway HOME; see smoke-claude.ts.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { claudeEnv, commentsOn, kataProject, lastLines, linkClaudeCredentials, option, report, reportChecks, runToEnd, scratchRoot, teardown, verdict, type Check, type Issue } from "./smoke-lib";

const root = path.resolve(import.meta.dirname, "..");
const model = option("--model") ?? "haiku";
const TASK = "Write notes",
	OTHER = "Verify notes";

const tmp = scratchRoot("claude-failed-smoke-");
const work = path.join(tmp, "repo"),
	kataHome = path.join(tmp, "kata"),
	home = path.join(tmp, "home");
mkdirSync(path.join(work, ".claude/agents"), { recursive: true });
mkdirSync(kataHome);
mkdirSync(home);
writeFileSync(path.join(work, ".claude/agents/badmodel.md"), "---\nname: badmodel\ndescription: Does notes work.\nmodel: claude-nonexistent-9\n---\nYou do the task you are given.\n");
const env: NodeJS.ProcessEnv = { ...claudeEnv(home), KATA_HOME: kataHome };
linkClaudeCredentials(home);
const login = spawnSync("claude", ["auth", "status"], { env, encoding: "utf8", timeout: 30_000 });
if (login.status !== 0 || !/"loggedIn":\s*true/.test(login.stdout)) {
	teardown();
	console.error("smoke:claude-failed needs a Claude Code login (`claude auth login`). The run is paid.");
	process.exit(2);
}
console.log(`smoke:claude-failed is a paid run: one headless claude -p on ${model}.`);
const sessionId = randomUUID();
const project = kataProject(env, work, "claude-failed-smoke");

const prompt = [
	"Plan with your todo tool only, never the Task tools or TodoWrite.",
	`1. Make a plan of exactly two tasks, titled "${TASK}" and "${OTHER}".`,
	`2. Hand "${TASK}" to a subagent: call the Agent tool with subagent_type "badmodel" and a prompt that starts with the title in double quotes, exactly \`"${TASK}"\`, and asks it to create notes.txt.`,
	`3. When it reports back (it may fail), start "${OTHER}" with your todo tool, then copy every line of that todo result that starts with "Kata:" into your answer, and stop.`
].join("\n");

// The lead's own transcript: its todo results are what the lead was told, whatever its final answer repeats.
function transcript(): string {
	const projects = path.join(home, ".claude", "projects");
	if (!existsSync(projects)) return "";
	const file = readdirSync(projects).map(dir => path.join(projects, dir, `${sessionId}.jsonl`)).find(existsSync);
	return file ? readFileSync(file, "utf8") : "";
}

function checks(issues: Issue[], exit: { code: number | null; output: string }): Check[] {
	const task = issues.find(i => i.title.includes(TASK));
	const parent = issues.find(i => i !== task && !i.title.includes(OTHER));
	const comments = [task, parent].flatMap(i => commentsOn(i));
	return [
		{ name: "claude exited cleanly", ok: exit.code === 0, detail: `exit ${exit.code}\n${lastLines(exit.output)}` },
		{ name: `"${TASK}" has no comment and no report was posted for the failed subagent`, ok: !!task && !comments.some(b => b.startsWith("Report from subagent")), detail: JSON.stringify(comments) },
		{ name: "the lead was told the subagent failed before it ran a tool, with a reason", ok: /Kata: [^"\\]* failed before it ran a tool or answered, and left no comment: \S/.test(transcript()), detail: lastLines(exit.output, 30) }
	];
}

try {
	project.init();
	const args = ["-p", prompt, "--model", model, "--plugin-dir", path.join(root, "plugins/claude-code"), "--session-id", sessionId, "--permission-mode", "default", "--allowedTools", "Bash(kata *)", "Read", "Write", "--max-budget-usd", "1"];
	const exit = await runToEnd("claude", args, { env, cwd: work, timeout: 300_000 });
	const issues = await project.issues();
	await reportChecks(() => checks(issues, exit));
	console.log(`\nclaude output:\n${lastLines(exit.output, 40)}`);
	if (verdict() !== 0) {
		for (const i of issues) console.log(JSON.stringify({ ref: i.ref, title: i.title, status: i.status, metadata: i.metadata, events: i.events.map(e => e.type) }));
		process.exitCode = 1;
	}
} catch (error) {
	report("run", false, String(error));
	process.exitCode = 1;
} finally {
	teardown();
}
process.exit(process.exitCode ?? 0);
