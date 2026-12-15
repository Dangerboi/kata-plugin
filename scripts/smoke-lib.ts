// The runner half of the smoke tests: environments, sandboxes, Kata, child processes and the report. The scenario file omp loads
// into its own process imports smoke-checks.ts, never this module.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SCRUBBED_ENV } from "./scrubbed-env";
import type { Check, Issue } from "./smoke-checks";

export const ROOT = path.resolve(import.meta.dirname, "..");

export const flag = (name: string) => process.argv.includes(name);
export const option = (name: string) => flag(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
/** The scenarios `--scenario <name>` picks, all of them without it. An unknown name ends the process: call it before `runSmoke`, which would skip its teardown. */
export function pickScenarios<S extends { name: string }>(all: S[]): S[] {
	const picked = option("--scenario");
	if (!picked) return all;
	const scenarios = all.filter(s => s.name === picked);
	if (!scenarios.length) { console.error(`Unknown scenario ${picked}. Known: ${all.map(s => s.name).join(", ")}`); process.exit(2); }
	return scenarios;
}

// Inherited routing would point the child at someone else's Kata, an inherited transcript session would hide whether the
// plugin exports its own, and an inherited identity would decide the teammate and actor a scenario sees.
export const FOREIGN_AGENT_ENV = /^(CODEX_HOME|CLAUDE_CONFIG_DIR|PI_CODING_AGENT_DIR|OPENCODE_.*|XDG_.*)$/;
export const cleanEnv = (also?: RegExp): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env)
	.filter(([key]) => key !== "KATA_HOME" && !SCRUBBED_ENV.includes(key) && !also?.test(key)));

const cleanups: (() => void)[] = [];
export function teardown() {
	const errors: unknown[] = [];
	for (let undo = cleanups.pop(); undo; undo = cleanups.pop()) { try { undo(); } catch (error) { errors.push(error); } }
	for (const error of errors) console.error(`teardown: ${String(error)}`);
}
export function defer(undo: () => void): () => void {
	cleanups.push(undo);
	return () => {
		const at = cleanups.indexOf(undo);
		if (at < 0) return;
		cleanups.splice(at, 1);
		undo();
	};
}
const interrupts: (() => void)[] = [];
export const onInterrupt = (hook: () => void) => void interrupts.push(hook);
export function scratchRoot(prefix: string): string {
	const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
	defer(() => rmSync(root, { recursive: true, force: true }));
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { for (const hook of interrupts) { try { hook(); } catch (error) { console.error(`interrupt: ${String(error)}`); } } teardown(); process.exit(130); });
	return root;
}

const syntheticHome = (dir: string) => ({
	HOME: dir,
	XDG_CONFIG_HOME: path.join(dir, "config"), XDG_DATA_HOME: path.join(dir, "data"), XDG_CACHE_HOME: path.join(dir, "cache"), XDG_STATE_HOME: path.join(dir, "state"),
});

export function sandbox(dir: string, { env = cleanEnv(), isolatedHome = false, closeTranscript = true, extra = {} }: { env?: NodeJS.ProcessEnv | ((home: string) => NodeJS.ProcessEnv); isolatedHome?: boolean; closeTranscript?: boolean; extra?: NodeJS.ProcessEnv } = {}) {
	const work = path.join(dir, "repo"), kataHome = path.join(dir, "kata"), home = path.join(dir, "home");
	for (const d of [work, kataHome, home]) mkdirSync(d, { recursive: true });
	return {
		dir, work, kataHome, home,
		env: { ...(typeof env === "function" ? env(home) : env), ...(isolatedHome ? syntheticHome(home) : {}), ...extra, KATA_HOME: kataHome, ...(closeTranscript ? { KATA_CLOSE_TRANSCRIPT_ENABLED: "true" } : {}) } as NodeJS.ProcessEnv,
	};
}

/** The variables an outer Claude Code session exports to its children. */
const CLAUDE_SESSION_ENV = /^(CLAUDE_CODE_.*|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT)$/;
/** The environment of a Claude smoke: no outer Claude session, no caller HOME or CLAUDE_CONFIG_DIR (Claude Code then uses `<home>/.claude`), and no auto-update into the throwaway home. */
export const claudeEnv = (home: string): NodeJS.ProcessEnv => ({
	...cleanEnv(new RegExp(`${FOREIGN_AGENT_ENV.source}|${CLAUDE_SESSION_ENV.source}`)),
	...syntheticHome(home),
	DISABLE_AUTOUPDATER: "1",
});
/**
 * Linux reads the credential file from CLAUDE_CONFIG_DIR when set. macOS keeps the login in the keychain, keyed by
 * config dir, so a link to `Library/Keychains` is the best this does there. A token Claude Code rotates by atomic rename
 * replaces the link inside the throwaway home; the teardown writes its `claudeAiOauth` block into the real file when its
 * `expiresAt` is later, so the rotated refresh token is not lost.
 */
function keepRotatedLogin(scratch: string, real: string) {
	try {
		const next = JSON.parse(readFileSync(scratch, "utf8")), current = JSON.parse(readFileSync(real, "utf8"));
		if (!(next.claudeAiOauth?.expiresAt > current.claudeAiOauth?.expiresAt)) return;
		writeFileSync(real, `${JSON.stringify({ ...current, claudeAiOauth: next.claudeAiOauth })}\n`, { mode: 0o600 });
	} catch (error) { console.error(`teardown: the rotated Claude login was not copied back: ${String(error)}`); }
}
export function linkClaudeCredentials(home: string, { realHome = os.homedir(), platform = process.platform, apiKey = process.env.ANTHROPIC_API_KEY, configDir = process.env.CLAUDE_CONFIG_DIR } = {}) {
	if (apiKey) return;
	const [from, to] = platform === "darwin"
		? [path.join(realHome, "Library/Keychains"), path.join(home, "Library/Keychains")]
		: [path.join(configDir || path.join(realHome, ".claude"), ".credentials.json"), path.join(home, ".claude/.credentials.json")];
	if (!existsSync(from)) return;
	mkdirSync(path.dirname(to), { recursive: true });
	symlinkSync(from, to);
	defer(() => {
		// A token Claude Code rotated by atomic rename replaced the link with a regular file: carry its OAuth block over, or the real refresh token is lost.
		if (lstatSync(to, { throwIfNoEntry: false })?.isFile()) keepRotatedLogin(to, from);
		rmSync(to, { force: true });
	});
}

type Listed = { uid: string; short_id: string; title: string; status: string; owner?: string; metadata?: Record<string, unknown> };
type Logged = { issue_uid: string; type: string; actor?: string; attributed_teammate?: string | null; payload: unknown; created_at?: string };
/** Kata 0.27 and later stamp a teammate's events with `attributed_teammate`; the version is `kata version --json`'s `version`, e.g. `v0.26.0-3-gabc`. */
const kataAttributes = (kata: (args: string[]) => string): boolean => {
	const [major = 0, minor = 0] = /^v?(\d+)\.(\d+)/.exec(JSON.parse(kata(["version", "--json"])).version ?? "")?.slice(1).map(Number) ?? [];
	return major > 0 || minor >= 27;
};
/**
 * A daemon follows the search-by-meaning choice recorded in the HOME it starts in (~/.kenn/embeddings) and then embeds every
 * issue, so one started under the developer's real HOME costs seconds per scenario: a run that keeps the real HOME passes
 * `daemonHome` to start it elsewhere. Later `kata` calls under any HOME attach to it by KATA_HOME.
 */
export function kataProject(env: NodeJS.ProcessEnv, cwd: string, name: string, daemonHome?: string) {
	const kata = (args: string[], extra: NodeJS.ProcessEnv = {}): string => {
		const out = spawnSync("kata", args, { env: { ...env, ...extra }, cwd, encoding: "utf8", timeout: 15_000 });
		if (out.status !== 0) throw new Error(`kata ${args.join(" ")}: ${out.stderr || out.error}`);
		return out.stdout;
	};
	let attributed: boolean | undefined;
	return {
		kata,
		init() {
			if (daemonHome) {
				mkdirSync(daemonHome, { recursive: true });
				kata(["daemon", "start"], { HOME: daemonHome });
			}
			spawnSync("git", ["init", "-q", "."], { cwd });
			kata(["init", "--project", name]);
		},
		create: (title: string): string => JSON.parse(kata(["create", title, "--force-new", "--json"])).issue.short_id,
		children(ref: string): string[] {
			const children: Listed[] = JSON.parse(kata(["show", ref, "--json"])).children ?? [];
			return children.map(c => c.short_id);
		},
		async issues(): Promise<Issue[]> {
			const listed: Listed[] = JSON.parse(kata(["list", "--status", "all", "--limit", "0", "--json"])).issues;
			const events: Logged[] = JSON.parse(kata(["events", "--project", name, "--after", "0", "--limit", "10000", "--json"])).events;
			attributed ??= kataAttributes(kata);
			return listed.map(i => ({
				attributed,
				ref: i.short_id, title: i.title, status: i.status, owner: i.owner, metadata: i.metadata ?? {},
				events: events.filter(e => e.issue_uid === i.uid).map(e => ({ type: e.type, payload: e.payload, at: e.created_at, actor: e.actor, ..."attributed_teammate" in e ? { attributed_teammate: e.attributed_teammate } : {} })),
			}));
		},
		stopDaemon: defer(() => void spawnSync("kata", ["daemon", "stop"], { env, cwd, stdio: "ignore", timeout: 15_000 })),
	};
}

export const lastLines = (output: string, count = 20) => output.trim().split("\n").slice(-count).join("\n");
export type Child = { proc: ChildProcess; closed: Promise<number | null>; output: { text: string } };
export function startChild(file: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeout?: number; stdin?: boolean; output?: { text: string }; onStdout?(chunk: string): void }): Child {
	const output = options.output ?? { text: "" };
	const proc = spawn(file, args, { env: options.env, cwd: options.cwd, stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
	proc.stdout!.on("data", d => { output.text += d; options.onStdout?.(String(d)); });
	proc.stderr!.on("data", d => output.text += d);
	// A command that cannot start reports an error and then closes. Unheard, the error would end the run before its teardown.
	proc.on("error", error => output.text += `${error}\n`);
	const kill = () => void proc.kill("SIGKILL");
	const release = defer(kill);
	const timer = options.timeout ? setTimeout(kill, options.timeout) : undefined;
	const closed = new Promise<number | null>(resolve => proc.on("close", code => { clearTimeout(timer); release(); resolve(code); }));
	return { proc, closed, output };
}
export async function runToEnd(file: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeout: number }): Promise<{ code: number | null; output: string }> {
	const child = startChild(file, args, options);
	const code = await child.closed;
	if (flag("--verbose")) out(child.output.text);
	return { code, output: child.output.text };
}

let failures = 0;
const sinks = new AsyncLocalStorage<string[]>();
export const out = (line: string) => { const sink = sinks.getStore(); if (sink) sink.push(line); else console.log(line); };
export async function buffered(run: () => Promise<void>): Promise<string[]> {
	const lines: string[] = [];
	await sinks.run(lines, run);
	return lines;
}
export function report(name: string, ok: boolean, detail?: string) {
	if (!ok) failures++;
	out(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}
export async function reportChecks(run: () => Check[] | Promise<Check[]>, name = "store readable") {
	let checks: Check[];
	try { checks = await run(); }
	catch (error) { checks = [{ name, ok: false, detail: String(error) }]; }
	for (const check of checks) report(check.name, check.ok, check.detail);
}
export function verdict(): number {
	out(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
	return failures ? 1 : 0;
}
export const failed = () => failures > 0;

export async function attempt(scenario: () => Promise<void>) {
	try { await scenario(); } catch (error) { report("scenario setup", false, String(error)); }
}

export async function runSmoke(main: () => Promise<void>): Promise<never> {
	const vendored = spawnSync("bun", ["scripts/vendor-core.ts", "--check"], { cwd: ROOT, encoding: "utf8" });
	if (vendored.status !== 0) { console.error(`${vendored.stdout}${vendored.stderr}`.trim()); process.exit(2); }
	try { await main(); }
	catch (error) { report("run", false, String(error)); }
	finally { teardown(); }
	process.exit(verdict());
}

/** The omp overlay every run selects: the plugin mirrors and guards omp's native todo only while the `kata` backend is on. */
const OMP_TODO_CONFIG = "todo:\n  backend: kata\n";
export function writeOmpConfig(dir: string, more = ""): string {
	const file = path.join(dir, "omp-config.yml");
	writeFileSync(file, `${OMP_TODO_CONFIG}${more}`);
	return file;
}
export const ompArgs = (extensions: string[], { config, session = false }: { config?: string; session?: boolean } = {}): string[] => [
	"--no-extensions", "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title", ...(session ? [] : ["--no-session"]),
	...extensions.flatMap(extension => ["-e", extension]), ...(config ? ["--config", config] : []),
];
/** The default permission mode refuses whatever would ask, so only `allowedTools` pass. */
export const claudeArgs = ({ prompt, model, sessionId, allowedTools, budget = 1, extra = [] }: { prompt: string; model: string; sessionId: string; allowedTools: string[]; budget?: number; extra?: string[] }): string[] => [
	"-p", prompt, "--model", model, "--plugin-dir", path.join(ROOT, "plugins/claude-code"), "--session-id", sessionId, ...extra,
	"--permission-mode", "default", "--allowedTools", ...allowedTools, "--max-budget-usd", String(budget),
];
