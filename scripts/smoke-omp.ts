// Smoke test: load the portable omp plugin into a real, headless omp against a
// real Kata daemon, and check what lands in a throwaway Kata store. omp's native
// todo runs with the plugin's `kata` todo backend selected (a --config overlay).
//
//   bun run smoke:omp [--scenario <name>] [--verbose]    (SMOKE_JOBS=<n> sets how many scenarios run at once)
//   bun run smoke:omp --live --model <provider/model> [--scenario <name>]    (one at a time unless SMOKE_JOBS says otherwise)
//
// Default runs use a scripted model provider (scripts/smoke-omp-provider.ts), so
// no credentials or network are needed: omp runs with a throwaway PI_CODING_AGENT_DIR.
// --live uses a real model instead, through your own omp agent directory and its
// logins (prefer a subscription), so omp may update it as in any run. KATA_HOME is
// a throwaway store either way; your live Kata store is never written.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROJECT, SCENARIOS, type Prompt, type Request, type ToolUse, type Scenario, type Session, type Store } from "./smoke-omp-scenarios";
import { buffered, cleanEnv, defer, FOREIGN_AGENT_ENV, flag, kataProject, lastLines, onInterrupt, option, out, pickScenarios, report, reportChecks, runToEnd, scratchRoot, startChild, syntheticHome, teardown, verdict, waitFor, type Check } from "./smoke-lib";
import { MODEL, PROVIDER } from "./smoke-provider";
import { linesIn, SMOKE_ENV } from "./smoke-records";

const root = path.resolve(import.meta.dirname, "..");
const live = flag("--live");
const liveModel = option("--model");
if (live && !liveModel) { console.error("--live needs --model <provider/model> for a provider you are logged into (prefer a subscription)."); process.exit(2); }
const scenarios = pickScenarios(SCENARIOS);

const TIMEOUT_MS = live ? 600_000 : 120_000;
const LONGEST_FIRST = ["workers-slow-kata", "inbox", "workers"];
for (const name of LONGEST_FIRST) if (!SCENARIOS.some(s => s.name === name)) throw new Error(`LONGEST_FIRST names an unknown scenario: ${name}`);
const tmp = scratchRoot("omp-kata-smoke-");
const base = cleanEnv(), isolatedBase = cleanEnv(FOREIGN_AGENT_ENV);

// Runs omp as a long-lived RPC process and hands the scenario a Session. `restart` is the generic kill point: it waits until
// the persisted session file (under the throwaway PI_CODING_AGENT_DIR) contains `saved`, SIGKILLs omp (no shutdown hook runs),
// and starts a new process on that same session file with `--resume <file>`.
async function drive(scenario: Scenario, args: string[], env: NodeJS.ProcessEnv, work: string, kata: Session["kata"], issues: Session["issues"]) {
	let sequence = 0;
	const output = { text: "" };
	const waiting = new Map<string, { resolve(frame: any): void; reject(error: Error): void }>();
	let child!: ReturnType<typeof startChild>, ready!: Promise<void>;
	const start = (extra: string[]) => {
		let buffer = "", up!: () => void, fail!: (error: Error) => void;
		ready = new Promise<void>((resolve, reject) => { up = resolve; fail = reject; });
		ready.catch(() => {});
		child = startChild("omp", ["--mode", "rpc", ...args, ...extra], {
			env, cwd: work, timeout: TIMEOUT_MS, stdin: true, output,
			onStdout(chunk) {
				buffer += chunk;
				for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
					const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
					let frame: any;
					try { frame = JSON.parse(line); } catch { continue; }
					if (frame.type === "ready") up();
					if (frame.type === "response" && frame.command === "fork") waiting.get(frame.id)?.resolve(frame);
					if (frame.type === "prompt_result") waiting.get(frame.id)?.resolve(frame);
					// A prompt that finishes locally never gets a prompt_result.
					if (frame.type === "response" && frame.command === "prompt" && frame.data?.agentInvoked === false) waiting.get(frame.id)?.resolve(frame);
				}
			},
		});
		// Only an omp frame settles `ready` and each reply, so an omp that dies first must fail them.
		void child.closed.then(code => {
			const error = new Error(`omp exited (${code}) before it answered`);
			fail(error);
			for (const waiter of waiting.values()) waiter.reject(error);
			waiting.clear();
		});
	};
	start([]);
	const send = (id: string, message: object) => {
		const done = new Promise<any>((resolve, reject) => waiting.set(id, { resolve, reject }));
		child.proc.stdin!.write(JSON.stringify({ id, ...message }) + "\n");
		return done;
	};
	const session: Session = {
		kata, issues,
		requests: () => linesIn<Request>(env[SMOKE_ENV.record]),
		tools: () => linesIn<ToolUse>(env[SMOKE_ENV.tools]),
		async fork() {
			const frame = await send(`f${++sequence}`, { type: "fork" });
			if (!frame.success || frame.data?.cancelled) throw new Error(`fork failed: ${JSON.stringify(frame)}`);
		},
		async prompt(text) {
			const frame = await send(`p${++sequence}`, { type: "prompt", message: text });
			if (frame.status === "error") throw new Error(`prompt failed: ${JSON.stringify(frame.error)}`);
		},
		async restart(saved) {
			const sessions = path.join(env.PI_CODING_AGENT_DIR!, "sessions");
			let file: string | undefined;
			const found = await waitFor(() => {
				try {
					file = (readdirSync(sessions, { recursive: true, withFileTypes: true }) as Dirent[])
						.filter(e => e.isFile() && e.name.endsWith(".jsonl")).map(e => path.join(e.parentPath, e.name))
						.find(candidate => readFileSync(candidate, "utf8").includes(saved));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
				return !!file;
			}, 30_000);
			if (!found) throw new Error(`no session file contains ${saved}`);
			child.proc.kill("SIGKILL");
			await child.closed;
			start(["--resume", file!]);
			await ready;
		},
	};
	let checks: Check[] = [];
	try {
		await ready;
		checks = await scenario.drive!(session);
	} catch (error) {
		checks = [{ name: "drive the session", ok: false, detail: `${String(error)}\n${lastLines(output.text)}` }];
	}
	child.proc.stdin!.end();
	const code = await child.closed;
	if (flag("--verbose")) out(output.text);
	return { code, output: output.text, checks };
}

async function run(scenario: Scenario) {
	if (live && !scenario.livePrompt) { out(`\n# scenario ${scenario.name} skipped: scripted only`); return; }
	out(`\n# scenario ${scenario.name}${live ? " (live)" : " (scripted)"}`);
	const dir = path.join(tmp, scenario.name);
	const work = path.join(dir, "repo"), agentDir = path.join(dir, "agent"), kataHome = path.join(dir, "kata"), ompConfig = path.join(dir, "omp-config.yml");
	const records = path.join(dir, "requests.jsonl"), prompts = path.join(dir, "prompts.jsonl"), tools = path.join(dir, "tools.jsonl");
	mkdirSync(work, { recursive: true }); mkdirSync(agentDir); mkdirSync(kataHome);
	const env: NodeJS.ProcessEnv = { ...(scenario.isolated ? isolatedBase : base), ...scenario.env, ...(scenario.isolated ? syntheticHome(dir) : {}), KATA_HOME: kataHome, KATA_CLOSE_TRANSCRIPT_ENABLED: "true", PI_NO_TITLE: "1", [SMOKE_ENV.scenario]: scenario.name, [SMOKE_ENV.record]: records, [SMOKE_ENV.prompts]: prompts, [SMOKE_ENV.tools]: tools };
	const project = kataProject(env, work, PROJECT);
	const store: Store = { requests: () => linesIn<Request>(records), prompts: () => linesIn<Prompt>(prompts), tools: () => linesIn<ToolUse>(tools), live, issues: project.issues };
	try {
		// omp keeps the real HOME (its config and logins), so the daemon starts first under a HOME without the search-by-meaning choice; isolated scenarios already have one.
		if (!scenario.isolated) project.startDaemon(path.join(dir, "kata-user-home"));
		project.init();
		const vars = scenario.setup?.(project.create) ?? {};
		env[SMOKE_ENV.vars] = JSON.stringify(vars);
		// Scripted runs need no login, so omp gets a throwaway agent directory; live runs use yours (inherited PI_CODING_AGENT_DIR, else omp's default).
		if (!live) env.PI_CODING_AGENT_DIR = agentDir;
		// Async, so a slow `omp plugin` step does not freeze the timers of the scenarios running beside this one.
		const omp = async (...args: string[]) => {
			try {
				return await new Promise<string>((resolve, reject) => {
					const child = execFile("omp", args, { cwd: work, env, encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) => {
						release();
						if (error) reject(Object.assign(error, { stdout, stderr })); else resolve(stdout);
					});
					// Killed if the run is interrupted mid-install; EOF on stdin so a prompt does not wait out the timeout.
					const release = defer(() => void child.kill());
					child.stdin?.end();
				});
			}
			catch (error) {
				const failed = error as Error & { stdout?: string; stderr?: string };
				throw new Error(`omp ${args.join(" ")}: ${failed.stdout ?? ""} ${failed.stderr ?? ""} ${failed.message}`, { cause: error });
			}
		};
		const installed = await scenario.install?.({ omp, root, work, dir, env });
		const extension = installed?.extension ?? path.join(root, "plugins/oh-my-pi/src/kata.ts");
		// The plugin mirrors and guards omp's native todo only while the `kata` backend is selected, so every run selects it; the scenario's own settings follow.
		writeFileSync(ompConfig, `todo:\n  backend: kata\n${scenario.ompConfig ?? ""}`);
		// The smoke extension also records each agent's system prompt, so it loads after the plugin in live runs too.
		const args = ["--no-extensions", "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title", ...(scenario.persist ? [] : ["--no-session"]),
			"-e", extension, "-e", path.join(root, "scripts/smoke-omp-provider.ts"), "--config", ompConfig];
		args.push("--model", live ? liveModel! : `${PROVIDER}/${MODEL}`);
		const { code, output, checks } = scenario.drive ? await drive(scenario, args, env, work, project.kata, project.issues)
			: { ...await runToEnd("omp", ["-p", "--wait-async", ...(flag("--verbose") ? ["--mode", "json"] : []), ...args, live ? scenario.livePrompt!(vars) : scenario.prompt!], { env, cwd: work, timeout: TIMEOUT_MS }), checks: [] };
		report("omp exited cleanly", code === 0, `exit ${code}\n${lastLines(output)}`);
		await reportChecks(() => installed?.checks ?? [], "plugin installation");
		await reportChecks(() => checks, "drive the session");
		await reportChecks(() => scenario.check?.(store, vars) ?? []);
	} catch (error) {
		report("scenario setup", false, String(error));
	} finally {
		project.stopDaemon();
	}
}

// Scenarios share the checkout, and in a non-isolated run the real HOME that omp reads its config and logins from; each has its own directory,
// KATA_HOME and daemon, omp process and records, so they run side by side. A scenario's output is held until every one before it has printed,
// which keeps the log in scenario order. SMOKE_JOBS sets the pool size; --live runs one at a time, because they share the real agent directory and login.
const jobs = Math.max(1, Math.min(scenarios.length, Number(process.env.SMOKE_JOBS) || (live ? 1 : Math.min(os.availableParallelism(), 8))));
const rank = (s: Scenario) => { const at = LONGEST_FIRST.indexOf(s.name); return at < 0 ? LONGEST_FIRST.length : at; };
const queue = [...scenarios].sort((a, b) => rank(a) - rank(b) || scenarios.indexOf(a) - scenarios.indexOf(b));
const finished = new Map<Scenario, string[]>();
let printed = 0;
const flush = () => { for (let lines = finished.get(scenarios[printed]); lines; lines = finished.get(scenarios[printed])) { for (const line of lines) console.log(line); printed++; } };
// An interrupt prints what finished scenarios still hold, in scenario order, so a long run's results are not lost with it.
onInterrupt(() => {
	const held = scenarios.slice(printed).filter(s => finished.has(s));
	if (!held.length) return;
	console.log("\ninterrupted: output of finished scenarios follows");
	for (const s of held) for (const line of finished.get(s)!) console.log(line);
});
const worker = async () => {
	for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
		const current = scenario;
		// A scenario that throws is one failed check; the others run on.
		finished.set(current, await buffered(async () => {
			try { await run(current); }
			catch (error) { report("scenario setup", false, String(error)); }
		}));
		flush();
	}
};
try { await Promise.all(Array.from({ length: jobs }, worker)); }
finally { teardown(); }
process.exit(verdict());
