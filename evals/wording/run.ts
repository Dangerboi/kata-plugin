// Runner of the `wording` ratchet flow: each (case, rep) is one real headless session of a host (omp, pi or Claude Code)
// with this checkout's plugin, in a fresh git folder and a throwaway Kata store, graded by ./grade.ts from what it left.
//
//   bun evals/wording/run.ts --variant <name> --out <dir> [--reps 2] [--only id,id] [--jobs 4] [--all-traces]
//
// Writes <out>/results.jsonl (one row per scored slot), <out>/errors.jsonl (slots that never produced a scorable session)
// and <out>/traces/<id>_rep<k>.json for train cases only (every case with --all-traces, for a pilot outside the flow).
// Resumable: a slot already in results.jsonl is skipped. Every row carries `wording_tokens`, the weighted session total of
// `bun run measure:wording` for the text as it is now: the flow's target.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { waitFor } from "../../scripts/smoke-checks";
import { claudeArgs, cleanEnv, flag, kataProject, ompArgs, option, runToEnd, sandbox, writeOmpConfig } from "../../scripts/smoke-lib";
import { grade, isAutoParent, type Case } from "./grade";
import { sessionTokens } from "./measure";

const root = path.resolve(import.meta.dirname, "../..");
// The model under test; `--model` overrides it only for a pre-flight check (an unknown model must land in errors.jsonl).
const MODEL = option("--model") ?? "claude-sonnet-5-5";
const TIMEOUT_MS = 10 * 60_000;
const RETRIES = 2;
// Every session folder lives under this root. pi reads a project's .pi/settings.json (where each session installs the plugin,
// so a child `pi` the lead starts loads it too) only in a trusted folder: ~/.pi/agent/trust.json must trust this root.
const SCRATCH = "/tmp/kata-wording-eval";
const trust = path.join(os.homedir(), ".pi/agent/trust.json");

const out = path.resolve(option("--out") ?? die("--out <dir> is required"));
const variant = option("--variant") ?? die("--variant <name> is required");
const reps = Number(option("--reps") ?? 2);
const jobs = Number(option("--jobs") ?? 4);
const only = option("--only")?.split(",");
const allTraces = flag("--all-traces");

function die(message: string): never { console.error(message); process.exit(2); }

const cases: Case[] = readFileSync(path.join(import.meta.dirname, "cases.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter((c: Case) => !only || only.includes(c.id));
if (cases.some(c => c.host === "pi") && (!existsSync(trust) || JSON.parse(readFileSync(trust, "utf8"))[SCRATCH] !== true)) die(`pi does not trust ${SCRATCH}: add "${SCRATCH}": true to ${trust}`);
mkdirSync(SCRATCH, { recursive: true });
const stateFile = path.join(root, ".omp/ratchet/wording/_state.json");
const trainIds = new Set<string>(existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")).train_ids ?? [] : []);
const traced = (id: string) => allTraces || trainIds.has(id);

mkdirSync(path.join(out, "traces"), { recursive: true });
const resultsFile = path.join(out, "results.jsonl"), errorsFile = path.join(out, "errors.jsonl");
const scored = new Set(existsSync(resultsFile) ? readFileSync(resultsFile, "utf8").split("\n").filter(Boolean).map(l => { const r = JSON.parse(l); return `${r.prompt_id}#${r.rep}`; }) : []);

// The plugin copies the hosts load, rebuilt from core/ as the variant left it, and the target measured on that text.
const vendor = spawnSync("bun", ["scripts/vendor-core.ts"], { cwd: root, encoding: "utf8" });
if (vendor.status !== 0) die(`vendor-core failed: ${vendor.stderr}`);
const measured = sessionTokens();
if (Number.isNaN(measured.tokens)) die(`measure-wording failed: ${measured.error}`);
const wordingTokens = measured.tokens;

type Trace = { role: "system" | "user" | "assistant" | "tool_call" | "tool_result"; content: string; thinking?: string; name?: string }[];
type Session = { trace: Trace; model?: string; usage: { input: number; output: number; cacheRead: number; cacheWrite: number }; cost: number; answered: boolean };

const text = (v: unknown) => typeof v === "string" ? v : JSON.stringify(v);

// omp and pi print the same JSON event stream; agent_end carries the whole conversation.
function piFamily(stdout: string): Session {
	const events = stdout.split("\n").filter(l => l.startsWith("{")).map(l => { try { return JSON.parse(l); } catch { return undefined; } }).filter(Boolean);
	const end = events.filter((e: any) => e.type === "agent_end").at(-1);
	const messages: any[] = end?.messages ?? events.filter((e: any) => e.type === "message_end").map((e: any) => e.message);
	const s: Session = { trace: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0, answered: false };
	for (const m of messages) {
		const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content ?? [];
		if (m.role === "user") s.trace.push({ role: "user", content: parts.map((p: any) => p.text ?? "").join("\n") });
		else if (m.role === "toolResult") s.trace.push({ role: "tool_result", name: m.toolName, content: parts.map((p: any) => p.text ?? text(p)).join("\n") });
		else if (m.role === "assistant") {
			s.answered = true;
			s.model = m.model ?? s.model;
			const u = m.usage ?? {};
			s.usage.input += u.input ?? 0; s.usage.output += u.output ?? 0; s.usage.cacheRead += u.cacheRead ?? 0; s.usage.cacheWrite += u.cacheWrite ?? 0;
			s.cost += u.cost?.total ?? 0;
			const thinking = parts.filter((p: any) => p.type === "thinking").map((p: any) => p.thinking ?? p.text ?? "").join("\n");
			const said = parts.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
			if (said || thinking) s.trace.push({ role: "assistant", content: said, ...(thinking ? { thinking } : {}) });
			for (const p of parts.filter((p: any) => p.type === "toolCall")) s.trace.push({ role: "tool_call", name: p.name, content: text(p.arguments) });
		}
	}
	return s;
}

function claude(stdout: string): Session {
	const s: Session = { trace: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0, answered: false };
	for (const line of stdout.split("\n").filter(l => l.startsWith("{"))) {
		let e: any;
		try { e = JSON.parse(line); } catch { continue; }
		// Subagent messages carry a parent_tool_use_id; the lead's transcript is the trace.
		if (e.parent_tool_use_id) continue;
		if (e.type === "assistant") {
			s.answered = true;
			s.model = e.message?.model ?? s.model;
			for (const b of e.message?.content ?? []) {
				if (b.type === "text") s.trace.push({ role: "assistant", content: b.text });
				else if (b.type === "thinking") s.trace.push({ role: "assistant", content: "", thinking: b.thinking });
				else if (b.type === "tool_use") s.trace.push({ role: "tool_call", name: b.name, content: text(b.input) });
			}
		} else if (e.type === "user") {
			for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
				if (b.type === "tool_result") s.trace.push({ role: "tool_result", content: Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? "").join("\n") : text(b.content) });
			}
		} else if (e.type === "result") {
			const u = e.usage ?? {};
			s.usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
			s.cost = e.total_cost_usd ?? 0;
		}
	}
	return s;
}

function hostCommand(c: Case, prompt: string, dir: string, work: string, env: NodeJS.ProcessEnv): { file: string; args: string[]; parse: (stdout: string) => Session } {
	switch (c.host) {
		case "omp": {
			return {
				file: "omp", parse: piFamily,
				args: ["-p", "--wait-async", "--mode", "json", ...ompArgs([path.join(root, "plugins/oh-my-pi/src/kata.ts")], { config: writeOmpConfig(dir) }), "--model", `anthropic/${MODEL}`, prompt],
			};
		}
		case "pi": {
			// A project-local install, so a child `pi` the lead starts from its shell loads the plugin too.
			const install = spawnSync("pi", ["install", "-l", path.join(root, "plugins/pi")], { cwd: work, env, encoding: "utf8", timeout: 60_000 });
			if (install.status !== 0) throw new Error(`pi install: ${install.stderr}`);
			return { file: "pi", parse: piFamily, args: ["-p", "--mode", "json", "--no-session", "--model", `anthropic/${MODEL}`, prompt] };
		}
		case "claude-code":
			return {
				file: "claude", parse: claude,
				args: claudeArgs({
					prompt, model: MODEL, sessionId: randomUUID(), budget: 3, extra: ["--output-format", "stream-json", "--verbose"],
					allowedTools: ["Bash(kata *)", "Bash(cat *)", "Bash(sh *)", "Bash(ls *)", "Bash(find *)", "Bash(echo *)", "Bash(grep *)", "Bash(test *)", "Bash(chmod *)", "Read", "Write", "Edit", "Glob", "Grep"],
				}),
			};
	}
}

type Outcome = { row?: Record<string, unknown>; error?: Record<string, unknown> };

async function attempt(c: Case, rep: number): Promise<Outcome & { retry?: boolean }> {
	const dir = mkdtempSync(path.join(SCRATCH, `${c.id}-`));
	// The host keeps the developer's real HOME (its config and logins), so the daemon starts under a HOME of its own.
	const { work, env } = sandbox(dir, { env: cleanEnv(/^CLAUDE_CODE_SESSION_ID$/), closeTranscript: false, extra: { PI_NO_TITLE: "1" } });
	const project = kataProject(env, work, "demo", path.join(dir, "kata-user-home"));
	const started = performance.now();
	try {
		project.init();
		for (const [file, body] of Object.entries(c.seed.files ?? {})) { mkdirSync(path.dirname(path.join(work, file)), { recursive: true }); writeFileSync(path.join(work, file), body); }
		const seeded = c.seed.ticket ? { ticket: project.create(c.seed.ticket) } : {};
		const prompt = c.prompt.replaceAll("{ticket}", seeded.ticket ? `demo#${seeded.ticket}` : "");
		const host = hostCommand(c, prompt, dir, work, env);
		const run = await runToEnd(host.file, host.args, { env, cwd: work, timeout: TIMEOUT_MS });
		const latency = (performance.now() - started) / 1000;
		const session = host.parse(run.output);
		if (!session.answered) return { retry: true, error: { prompt_id: c.id, rep, class: "no_answer", detail: run.output.slice(-2000), exit: run.code } };
		if (session.model && !session.model.includes(MODEL)) return { error: { prompt_id: c.id, rep, class: "served_model_mismatch", detail: session.model } };
		// A delegate's settle and the automatic parent's close finish as the host exits; give Kata a moment.
		const isParent = isAutoParent(c.host);
		let issues = await project.issues();
		await waitFor(async () => (issues = await project.issues()).some(i => isParent(i) && i.status === "closed"), 10_000, 500);
		const graded = grade(c, issues, work, seeded, session.trace);
		// The pi-family stream starts with the user's prompt; Claude Code's does not, so only a leading user entry is replaced.
		if (traced(c.id)) writeFileSync(path.join(out, "traces", `${c.id}_rep${rep}.json`), JSON.stringify([{ role: "user", content: prompt }, ...(session.trace[0]?.role === "user" ? session.trace.slice(1) : session.trace)], null, 1));
		return {
			row: {
				prompt_id: c.id, rep, prompt, tags: c.tags, grade: graded.grade, explanation: graded.explanation, checks: graded.checks,
				status: latency * 1000 >= TIMEOUT_MS - 1000 ? "truncated" : "ok", model: session.model, usage: session.usage, cost_usd: session.cost, latency_s: latency,
				wording_tokens: wordingTokens, host: c.host, exit: run.code,
			},
		};
	} catch (error) {
		return { retry: true, error: { prompt_id: c.id, rep, class: "harness", detail: String(error).slice(0, 2000) } };
	} finally {
		project.stopDaemon();
		rmSync(dir, { recursive: true, force: true });
	}
}

async function slot(c: Case, rep: number): Promise<void> {
	let outcome: Outcome & { retry?: boolean } = {};
	for (let tries = 0; tries <= RETRIES; tries++) {
		outcome = await attempt(c, rep);
		if (!outcome.retry || outcome.row) break;
		if (tries < RETRIES) await sleep(5000 * (tries + 1) + Math.random() * 5000);
	}
	if (outcome.row) {
		appendFileSync(resultsFile, JSON.stringify(outcome.row) + "\n");
		console.log(`${c.id}#${rep} compliance=${(outcome.row.grade as any).compliance.toFixed(2)} done=${(outcome.row.grade as any).done} ${(outcome.row.latency_s as number).toFixed(0)}s`);
	} else {
		appendFileSync(errorsFile, JSON.stringify({ ...outcome.error, retries: RETRIES }) + "\n");
		console.log(`${c.id}#${rep} ERROR ${outcome.error?.class}`);
	}
}

const todo = cases.flatMap(c => Array.from({ length: reps }, (_, rep) => ({ c, rep }))).filter(({ c, rep }) => !scored.has(`${c.id}#${rep}`));
console.log(`variant ${variant}: wording_tokens=${wordingTokens}, ${todo.length} slots to run (${scored.size} already scored), ${jobs} at a time`);
let next = 0;
await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, async () => {
	while (next < todo.length) { const { c, rep } = todo[next++]; await slot(c, rep); }
}));
console.log("done");
