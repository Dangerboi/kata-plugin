// Generated from core/node-host.ts; edit there.
import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createInterface } from "node:readline";
import type { InboxStream } from "./inbox";
import { appendFileSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { constants } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import path from "node:path";
import { ownedBy, teammateOf } from "./model";
import { type ExecResult, type OwnerGuard, type Platform } from "./platform";

// The Node implementations of what the core takes from its host. Only adapters that run on Node import this module:
// the core itself never does.

export const nodePlatform: Platform = {
	env: { get: name => process.env[name], set(name, value) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } },
	cwd: () => process.cwd(),
	path,
	pid: process.pid,
	setTimer(fire, ms) { const handle = setTimeout(fire, ms); handle.unref?.(); return handle; },
	clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
	realpath: async file => realpathSync(file),
	appendFile: appendFileSync,
	readFile: file => readFile(file, "utf8"),
	async readRegularFile(file, maxBytes) {
		// Look before opening: opening a pipe frees a writer waiting on it and loses its data, and opening a serial device resets it.
		const before = await stat(file);
		if (!before.isFile()) return "";
		const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
		try {
			const info = await handle.stat();
			if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino) return "";
			// To the end of the file, one byte past the cap showing a file too large (or one that grew since the stat).
			const chunks: Buffer[] = [];
			let length = 0;
			while (length <= maxBytes) {
				const chunk = Buffer.alloc(Math.min(65536, maxBytes + 1 - length)), { bytesRead } = await handle.read(chunk, 0, chunk.length, length);
				if (!bytesRead) break;
				chunks.push(chunk.subarray(0, bytesRead)); length += bytesRead;
			}
			return length > maxBytes ? "" : Buffer.concat(chunks).toString("utf8");
		} finally { await handle.close(); }
	},
	home: homedir(),
};

// Whether a process with this id exists. A process this user may not signal (EPERM) still exists.
export function processAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

// The host process a subagent runs in, as recorded to tell later whether it is gone: its pid, its start time and pid namespace where /proc gives them, and the machine.
export type HostRun = { pid: number; start?: string; ns?: string; host: string };
export type ProcessInfo = { ppid: number; command: string; start?: string; ended?: true };
export type ProcessTable = (pid: number) => ProcessInfo | undefined;

// `/proc/<pid>/stat`: `pid (command) state ppid …`, the command holding any character; the start time is the 22nd field. A zombie (`Z`) or dead (`X`) process has ended.
export function statRow(stat: string): ProcessInfo {
	const end = stat.lastIndexOf(")"), fields = stat.slice(end + 2).split(" ");
	return { command: stat.slice(stat.indexOf("(") + 1, end), ppid: Number(fields[1]), start: fields[19], ...fields[0] === "Z" || fields[0] === "X" ? { ended: true as const } : {} };
}

// /proc on Linux; one `ps` call for the whole table elsewhere on POSIX; nothing on Windows.
function processTable(): ProcessTable {
	if (process.platform === "linux") return pid => {
		try { return statRow(readFileSync(`/proc/${pid}/stat`, "utf8")); }
		catch { return undefined; }
	};
	if (process.platform === "win32") return () => undefined;
	const rows = new Map<number, ProcessInfo>();
	try {
		// `-ww`: without a terminal `ps` may cut each line, and with it the path its command name is read from.
		for (const line of execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,comm="], { encoding: "utf8", timeout: 1_000 }).split("\n")) {
			const row = /^\s*(\d+)\s+(\d+)\s+(.*\S)/.exec(line);
			if (row) rows.set(Number(row[1]), { ppid: Number(row[2]), command: path.basename(row[3]) });
		}
	} catch { /* no table: nothing is found */ }
	return pid => rows.get(pid);
}

// The pid namespace this process's pids are numbered in; undefined off Linux.
function pidNamespace(): string | undefined {
	try { return readlinkSync("/proc/self/ns/pid"); } catch { return undefined; }
}

// What the process lookups read: a test replaces these, so it judges no real process.
export const processes = { platform: process.platform as string, hostname, namespace: pidNamespace, parent: () => process.ppid, table: processTable, alive: processAlive };

// The nearest of `from` and its ancestors whose command is `command`, at most `steps` of them: a host may run its hooks through a shell, so the direct parent is not taken for it.
export function ancestorNamed(command: string, from: number, table: ProcessTable, steps = 4): { pid: number; start?: string } | undefined {
	for (let pid = from, step = 0; pid > 1 && step < steps; step++) {
		const info = table(pid);
		if (!info) return undefined;
		if (info.command === command) return { pid, ...info.start ? { start: info.start } : {} };
		pid = info.ppid;
	}
	return undefined;
}

// The host process this hook runs under.
export function hostRun(command: string): HostRun | undefined {
	if (processes.platform === "win32") return undefined;
	const found = ancestorNamed(command, processes.parent(), processes.table()), ns = processes.namespace();
	return found && { ...found, ...ns ? { ns } : {}, host: processes.hostname() };
}

// Notes where `id` runs now. A host process that cannot be found drops what was noted, so the run is never judged by an old one.
export function recordRun(state: { runs?: Record<string, HostRun> }, id: string, command: string): void {
	const run = hostRun(command);
	if (run) (state.runs ??= {})[id] = run;
	else delete state.runs?.[id];
}

export const sameRun = (a: HostRun | undefined, b: HostRun): boolean => !!a && a.pid === b.pid && a.start === b.start && a.ns === b.ns && a.host === b.host;

// Gone only when recorded on this machine, in this pid namespace, and that process has ended, or its pid now names a process started at another time. Data folders may be
// shared between machines and containers, and Windows shares its name with its WSL, where it records nothing and judges nothing.
export function hostRunGone(run: HostRun): boolean {
	const { platform } = processes;
	if (platform === "win32" || run.host !== processes.hostname() || run.ns !== processes.namespace() || (platform === "linux" && !run.ns)) return false;
	if (!processes.alive(run.pid)) return true;
	if (!run.start) return false;
	const now = processes.table()(run.pid);
	return !!now && (!!now.ended || (!!now.start && now.start !== run.start));
}

// A finished delegate's run is judged no more.
export function dropFinishedRuns(delegates: { agent(id: string): { finished: boolean } | undefined }, state: { runs?: Record<string, HostRun> }): void {
	for (const id in state.runs) if (delegates.agent(id)?.finished) delete state.runs[id];
}

// Loses the runs `gone` answers for; true when one was, for the caller to settle.
export function loseHostRuns(delegates: { loseRuns(gone: (id: string) => boolean): void }, state: { runs?: Record<string, HostRun> }, gone: (run: HostRun, id: string) => boolean): boolean {
	let lost = false;
	delegates.loseRuns(id => {
		const run = state.runs?.[id];
		if (!run || !gone(run, id)) return false;
		delete state.runs![id];
		return lost = true;
	});
	return lost;
}

// What a Kata call may print: an issue's `show` holds every comment, long delegate reports included (pi's own exec keeps as much).
const MAX_OUTPUT = 256 * 1024 * 1024;

// Runs Kata without a shell, for an adapter whose host cannot put an environment on the call. Like pi.exec, a non-zero exit
// or any spawn failure other than a missing executable is a result, a timeout or abort reports `killed`, and ENOENT rejects.
export function execKata(file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string>; input?: string }): Promise<Required<ExecResult>> {
	return new Promise((resolve, reject) => {
		const child = execFile(file, args, { cwd: options.cwd, timeout: options.timeout, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT, env: { ...process.env, ...options.env } },
			(error, stdout, stderr) => {
				if (!error) return resolve({ code: 0, stdout, stderr, killed: false });
				const failure = error as NodeJS.ErrnoException & { killed?: boolean };
				if (failure.code === "ENOENT") return reject(error);
				resolve({ code: typeof failure.code === "number" ? failure.code : 1, stdout, stderr, killed: failure.name === "AbortError" || !!failure.killed });
			});
		if (options.input !== undefined) {
			// A Kata that exits before reading its stdin must not crash the host: its exit code reports the failure.
			child.stdin?.on("error", () => {});
			child.stdin?.end(options.input);
		}
	});
}

// Run by the host's own runtime when an end has a guard: the end follows only while the issue still has the owner and one of the teammates the guard names (see `ownedBy`).
// A failed read ends nothing, as a failed awaited end would not. A compiled Bun host (omp) runs a script only with BUN_BE_BUN.
const GUARDED = `const { execFileSync } = require("node:child_process");
${teammateOf}
${ownedBy}
const [file, guard, args] = process.argv.slice(1).map((value, index) => index ? JSON.parse(value) : value);
delete process.env.BUN_BE_BUN;
try {
	const { issue } = JSON.parse(execFileSync(file, guard.show, { encoding: "utf8", timeout: 5000, maxBuffer: ${MAX_OUTPUT} }));
	if (ownedBy(issue, guard)) execFileSync(file, args, { stdio: "ignore", timeout: 5000 });
} catch {}`;

function spawnArgs(file: string, args: string[], { cwd, env, guard }: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }): [string, string[], SpawnOptions] {
	const spawned: SpawnOptions = { cwd, env: { ...process.env, ...env }, detached: true, stdio: "ignore", windowsHide: true };
	return guard ? [process.execPath, ["-e", GUARDED, file, JSON.stringify(guard), JSON.stringify(args)], { ...spawned, env: { ...spawned.env, BUN_BE_BUN: "1" } }] : [file, args, spawned];
}

// A shutdown hook must survive the host exiting and must never keep it alive.
export function spawnDetached(file: string, args: string[], options: { cwd: string; env?: Record<string, string>; guard?: OwnerGuard }, onError?: (error: unknown) => void): void {
	const report = (error: unknown) => { try { onError?.(error); } catch { /* Shutdown must not throw. */ } };
	try {
		const child = spawn(...spawnArgs(file, args, options));
		child.on("error", report);
		child.unref();
	} catch (error) { report(error); }
}

// A follower writes only when an event comes, so it would not notice a host that exited without its owner's stop: it is killed when the host process exits (not when an
// unhandled signal kills it). One set and one listener per process, however many copies of this module a reload imports.
const followers: Set<ChildProcess> = ((globalThis as Record<symbol, unknown>)[Symbol.for("kata.followers.v1")] ??= (() => {
	const all = new Set<ChildProcess>();
	process.once("exit", () => { for (const child of all) child.kill("SIGKILL"); });
	return all;
})()) as Set<ChildProcess>;
export function spawnEvents([file, ...args]: string[], cwd: string): InboxStream {
	const proc = spawn(file, args, { cwd, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
	followers.add(proc);
	const exited = new Promise<void>(resolve => { proc.on("error", () => resolve()); proc.on("close", () => resolve()); }).finally(() => followers.delete(proc));
	proc.unref();
	if ("unref" in proc.stdout! && typeof proc.stdout.unref === "function") proc.stdout.unref();
	return { lines: createInterface({ input: proc.stdout! }), exited, kill: () => { proc.kill("SIGKILL"); } };
}
