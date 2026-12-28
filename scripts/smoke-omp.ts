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
import { readdirSync, readFileSync, type Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { PROJECT, SCENARIOS, type Prompt, type ToolUse, type Scenario, type Session, type Store } from "./smoke-omp-scenarios";
import { waitFor, type Check } from "./smoke-checks";
import { attempt, buffered, cleanEnv, defer, FOREIGN_AGENT_ENV, flag, kataProject, lastLines, onInterrupt, option, ompArgs, out, pickScenarios, report, reportChecks, ROOT as root, runSmoke, runToEnd, sandbox, scratchRoot, startChild, writeOmpConfig } from "./smoke-lib";
import { MODEL, PROVIDER, type Request } from "./smoke-provider";
import { linesIn, SMOKE_ENV } from "./smoke-records";

const live = flag("--live");
const liveModel = option("--model");
if (live && !liveModel) { console.error("--live needs --model <provider/model> for a provider you are logged into (prefer a subscription)."); process.exit(2); }
const scenarios = pickScenarios(SCENARIOS);

const TIMEOUT_MS = live ? 600_000 : 120_000;
const LONGEST_FIRST = ["workers-slow-kata", "inbox", "workers"];
for (const name of LONGEST_FIRST) if (!SCENARIOS.some(s => s.name === name)) throw new Error(`LONGEST_FIRST names an unknown scenario: ${name}`);
const tmp = scratchRoot("omp-kata-smoke-");
const base = cleanEnv(), isolatedBase = cleanEnv(FOREIGN_AGENT_ENV);

async function drive(scenario: Scenario, args: string[], env: NodeJS.ProcessEnv, work: string, store: Store, kata: Session["kata"]) {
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
		...store, kata, work,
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
	const box = sandbox(path.join(tmp, scenario.name), { env: scenario.isolated ? isolatedBase : base, isolatedHome: scenario.isolated, extra: { ...scenario.env, PI_NO_TITLE: "1" } });
	const { dir, work, env } = box;
	const agentDir = path.join(dir, "agent");
	const records = path.join(dir, "requests.jsonl"), prompts = path.join(dir, "prompts.jsonl"), tools = path.join(dir, "tools.jsonl");
	mkdirSync(agentDir);
	Object.assign(env, { [SMOKE_ENV.scenario]: scenario.name, [SMOKE_ENV.record]: records, [SMOKE_ENV.prompts]: prompts, [SMOKE_ENV.tools]: tools });
	// omp keeps the real HOME (its config and logins) unless isolated, so a non-isolated run starts its daemon under a HOME of its own.
	const project = kataProject(env, work, PROJECT, scenario.isolated ? undefined : path.join(dir, "kata-user-home"));
	const store: Store = { requests: () => linesIn<Request>(records), prompts: () => linesIn<Prompt>(prompts), tools: () => linesIn<ToolUse>(tools), live, issues: project.issues };
	try {
		project.init();
		const vars = scenario.setup?.(project.create) ?? {};
		env[SMOKE_ENV.vars] = JSON.stringify(vars);
		if (!live) env.PI_CODING_AGENT_DIR = agentDir;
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
		const installed = await scenario.install?.({ omp, root, work, home: box.home, env });
		const extension = installed?.extension ?? path.join(root, "plugins/oh-my-pi/src/kata.ts");
		// The smoke extension also records each agent's system prompt, so it loads after the plugin in live runs too; a scenario
		// with a reload gap needs it ahead of the plugin instead.
		const smoke = path.join(root, "scripts/smoke-omp-provider.ts");
		const args = [...ompArgs(scenario.reloadGap ? [smoke, extension] : [extension, smoke], { config: writeOmpConfig(dir, scenario.ompConfig), session: scenario.persist }),
			"--model", live ? liveModel! : `${PROVIDER}/${MODEL}`];
		const { code, output, checks } = scenario.drive ? await drive(scenario, args, env, work, store, project.kata)
			: { ...await runToEnd("omp", ["-p", "--wait-async", ...(flag("--verbose") ? ["--mode", "json"] : []), ...args, live ? scenario.livePrompt!(vars) : scenario.prompt!], { env, cwd: work, timeout: TIMEOUT_MS }), checks: [] };
		report("omp exited cleanly", code === 0, `exit ${code}\n${lastLines(output)}`);
		await reportChecks(() => installed?.checks ?? [], "plugin installation");
		await reportChecks(() => checks, "drive the session");
		await reportChecks(() => scenario.check?.(store, vars) ?? []);
	} finally {
		project.stopDaemon();
	}
}

// --live runs one at a time because the runs share the real agent directory and login.
const jobs = Math.max(1, Math.min(scenarios.length, Number(process.env.SMOKE_JOBS) || (live ? 1 : Math.min(os.availableParallelism(), 8))));
const rank = (s: Scenario) => { const at = LONGEST_FIRST.indexOf(s.name); return at < 0 ? LONGEST_FIRST.length : at; };
const queue = [...scenarios].sort((a, b) => rank(a) - rank(b) || scenarios.indexOf(a) - scenarios.indexOf(b));
const finished = new Map<Scenario, string[]>();
let printed = 0;
const flush = () => { for (let lines = finished.get(scenarios[printed]); lines; lines = finished.get(scenarios[printed])) { for (const line of lines) console.log(line); printed++; } };
onInterrupt(() => {
	const held = scenarios.slice(printed).filter(s => finished.has(s));
	if (!held.length) return;
	console.log("\ninterrupted: output of finished scenarios follows");
	for (const s of held) for (const line of finished.get(s)!) console.log(line);
});
const worker = async () => {
	for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
		const current = scenario;
				finished.set(current, await buffered(() => attempt(() => run(current))));
		flush();
	}
};
await runSmoke(async () => { await Promise.all(Array.from({ length: jobs }, worker)); });
