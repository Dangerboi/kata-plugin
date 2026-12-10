// omp loads the scenario file, and so this module, inside its own process: nothing here may read argv or install a handler at load.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { slotKey } from "../core/inbox";
import { delegateKeys as coreDelegateKeys, sessionParentKeys } from "../core/model";
import { SCRUBBED_ENV } from "./scrubbed-env";

export type Issue = {
	ref: string; title: string; status: string; owner?: string;
	/** Kata stores JSON values: most are strings, `omp.auto_parent` is a boolean. */
	metadata: Record<string, unknown>;
	events: { type: string; payload: any }[];
};
export type Check = { name: string; ok: boolean; detail?: string };

/** The metadata keys a plugin namespace writes: the core's delegate keys beside the session keys. */
export const delegateKeys = (namespace: string) => ({ ...coreDelegateKeys(namespace), ...sessionParentKeys(namespace) });
/** Every inbox request an issue carries is a metadata key with this prefix. */
export const NOTIFY_PREFIX = slotKey("");

export const eventsOf = (i: Issue | undefined, type: string) => i?.events.filter(e => e.type === type) ?? [];
export const closeCount = (i?: Issue) => eventsOf(i, "issue.closed").length;
export const commentsOn = (i?: Issue) => eventsOf(i, "issue.commented").map(e => String(e.payload?.body ?? ""));
export const labelled = (i?: Issue) => !!i?.events.some(e => /label/.test(e.type) && JSON.stringify(e.payload).includes("needs-review"));
/** True only when the last needs-review label event on the issue added it: a hand-back the agent cleared before closing does not count. */
export const stillHandedBack = (i?: Issue) => (i?.events ?? []).reduce((on, e) => /label/.test(e.type) && JSON.stringify(e.payload).includes("needs-review") ? !e.type.includes("unlabel") : on, false);
export const closeEvent = (i?: Issue) => eventsOf(i, "issue.closed")[0]?.payload;
export const closeEvidence = (i?: Issue): { type?: string; command?: string }[] => closeEvent(i)?.evidence ?? [];
/** The teammate an issue carried when it first closed, replayed from its creation and metadata events. */
export const closingTeammate = (i?: Issue) => {
	let teammate = "";
	for (const e of i?.events ?? []) {
		if (e.type === "issue.closed") return teammate;
		if (e.type === "issue.created") teammate = e.payload?.metadata?.teammate ?? "";
		else if (e.payload?.diff?.teammate) teammate = e.payload.diff.teammate.to ?? "";
	}
	return teammate;
};
export const closeTranscript = (i?: Issue): { agent?: string; session_id?: string } | undefined => closeEvent(i)?.transcript;

// ---- Command line ----
export const flag = (name: string) => process.argv.includes(name);
export const option = (name: string) => flag(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
/** The scenarios `--scenario <name>` picks, all of them without it. An unknown name ends the process; `own` names the scenarios the caller runs outside `all`. */
export function pickScenarios<S extends { name: string }>(all: S[], own: string[] = []): S[] {
	const picked = option("--scenario");
	if (!picked) return all;
	const scenarios = all.filter(s => s.name === picked);
	if (!scenarios.length && !own.includes(picked)) { console.error(`Unknown scenario ${picked}. Known: ${[...all.map(s => s.name), ...own].join(", ")}`); process.exit(2); }
	return scenarios;
}

// ---- Environment and teardown ----
// Inherited routing would point the child at someone else's Kata, an inherited transcript session would hide whether the
// plugin exports its own, and an inherited identity would decide the teammate and actor a scenario sees.
/** The other agents' configuration variables and the XDG directories; a run on a synthetic home drops them with `cleanEnv(FOREIGN_AGENT_ENV)`. */
export const FOREIGN_AGENT_ENV = /^(CODEX_HOME|CLAUDE_CONFIG_DIR|OMP_AGENT_DIR|OPENCODE_.*|XDG_.*)$/;
/** This process's environment without the variables Kata and the plugins read, and without the ones `also` matches. */
export const cleanEnv = (also?: RegExp): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env)
	.filter(([key]) => key !== "KATA_HOME" && !SCRUBBED_ENV.includes(key) && !also?.test(key)));

const cleanups: (() => void)[] = [];
/** Undoes everything still registered, newest first; a failed undo does not skip the rest and is reported at the end. */
export function teardown() {
	const errors: unknown[] = [];
	for (let undo = cleanups.pop(); undo; undo = cleanups.pop()) { try { undo(); } catch (error) { errors.push(error); } }
	for (const error of errors) console.error(`teardown: ${String(error)}`);
}
/** Registers `undo` for the teardown. The returned function runs it now instead, once. */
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
/** Registers `hook` to run when the run is interrupted (SIGINT or SIGTERM), before the teardown: output a run holds back goes here. */
export const onInterrupt = (hook: () => void) => void interrupts.push(hook);
/** Makes the run's throwaway root. The teardown removes it last, and from here on an interrupt tears the run down before it exits. */
export function scratchRoot(prefix: string): string {
	const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
	defer(() => rmSync(root, { recursive: true, force: true }));
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { for (const hook of interrupts) { try { hook(); } catch (error) { console.error(`interrupt: ${String(error)}`); } } teardown(); process.exit(130); });
	return root;
}

export const syntheticHome = (dir: string) => ({
	HOME: dir,
	XDG_CONFIG_HOME: path.join(dir, "config"), XDG_DATA_HOME: path.join(dir, "data"), XDG_CACHE_HOME: path.join(dir, "cache"), XDG_STATE_HOME: path.join(dir, "state"),
});

/** The variables an outer Claude Code session exports to its children. `CLAUDE_CONFIG_DIR` and `XDG_*` go with `FOREIGN_AGENT_ENV`. */
export const CLAUDE_SESSION_ENV = /^(CLAUDE_CODE_.*|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT)$/;
/** The environment of a Claude smoke: no outer Claude session, no caller HOME or CLAUDE_CONFIG_DIR (Claude Code then uses `<home>/.claude`), and no auto-update into the throwaway home. */
export const claudeEnv = (home: string): NodeJS.ProcessEnv => ({
	...cleanEnv(new RegExp(`${FOREIGN_AGENT_ENV.source}|${CLAUDE_SESSION_ENV.source}`)),
	...syntheticHome(home),
	DISABLE_AUTOUPDATER: "1",
});
/**
 * Lets the developer's Claude login work under the throwaway `home` by linking only the credential store: nothing when
 * ANTHROPIC_API_KEY is set, `Library/Keychains` on macOS, `.claude/.credentials.json` elsewhere. The teardown removes the link.
 * Linux only: the credential file is read from CLAUDE_CONFIG_DIR when set. (macOS keeps the login in the keychain, keyed by
 * config dir, so a link to `Library/Keychains` is the best this does there.) A token Claude Code rotates by atomic rename
 * replaces the link inside the throwaway home; the teardown writes its `claudeAiOauth` block into the real file when its
 * `expiresAt` is later, keeping the real file's other keys, so the rotated refresh token is not lost.
 */
function keepRotatedLogin(scratch: string, real: string) {
	try {
		const next = JSON.parse(readFileSync(scratch, "utf8")), current = JSON.parse(readFileSync(real, "utf8"));
		if (!(next.claudeAiOauth?.expiresAt > current.claudeAiOauth?.expiresAt)) return;
		// Only the OAuth block moves; every other key of the real file stays, as does its mode.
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

export async function waitFor(condition: () => boolean | Promise<boolean>, ms: number, step = 100): Promise<boolean> {
	for (const end = Date.now() + ms; !(await condition());) {
		if (Date.now() >= end) return false;
		await sleep(step);
	}
	return true;
}

// ---- Kata ----
type Listed = { uid: string; short_id: string; title: string; status: string; owner?: string; metadata?: Record<string, unknown> };
type Logged = { issue_uid: string; type: string; payload: unknown };
/** Kata in one folder of the run, under `env`; `name` is the project `init` creates there. The teardown stops its daemon. */
export function kataProject(env: NodeJS.ProcessEnv, cwd: string, name: string) {
	const kata = (args: string[], extra: NodeJS.ProcessEnv = {}): string => {
		const out = spawnSync("kata", args, { env: { ...env, ...extra }, cwd, encoding: "utf8", timeout: 15_000 });
		if (out.status !== 0) throw new Error(`kata ${args.join(" ")}: ${out.stderr || out.error}`);
		return out.stdout;
	};
	return {
		kata,
		/** Starts this run's daemon under a HOME of its own. A daemon follows the search-by-meaning choice recorded in the HOME it starts in (~/.kenn/embeddings) and then embeds every issue, so one started under the developer's real HOME costs seconds per scenario. Later `kata` calls under any HOME attach to it by KATA_HOME. */
		startDaemon(home: string) {
			mkdirSync(home, { recursive: true });
			kata(["daemon", "start"], { HOME: home });
		},
		init() {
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
			return listed.map(i => ({
				ref: i.short_id, title: i.title, status: i.status, owner: i.owner, metadata: i.metadata ?? {},
				events: events.filter(e => e.issue_uid === i.uid).map(e => ({ type: e.type, payload: e.payload })),
			}));
		},
		stopDaemon: defer(() => void spawnSync("kata", ["daemon", "stop"], { env, cwd, stdio: "ignore", timeout: 15_000 })),
	};
}

// ---- Child processes ----
export const lastLines = (output: string, count = 20) => output.trim().split("\n").slice(-count).join("\n");
export type Child = { proc: ChildProcess; closed: Promise<number | null>; output: { text: string } };
/**
 * Starts a child that never outlives the run: the teardown kills it, and so does `timeout` ms. Its stdout and stderr go
 * to `output` (shared across restarts when given); `onStdout` sees each stdout chunk.
 */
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

// ---- Report ----
let failures = 0;
const sinks = new AsyncLocalStorage<string[]>();
/** Prints a line, or buffers it when called from inside `buffered`, so scenarios running side by side keep their output apart. */
export const out = (line: string) => { const sink = sinks.getStore(); if (sink) sink.push(line); else console.log(line); };
/** Runs `run` with every `out` and `report` line it (and what it awaits) makes collected, and returns them. */
export async function buffered(run: () => Promise<void>): Promise<string[]> {
	const lines: string[] = [];
	await sinks.run(lines, run);
	return lines;
}
export function report(name: string, ok: boolean, detail?: string) {
	if (!ok) failures++;
	out(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}
/** Reports the checks `run` returns; a `run` that throws is one failed check named `name`. */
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
