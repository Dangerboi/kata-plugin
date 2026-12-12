// Generated from core/node-host.ts; edit there.
import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createInterface } from "node:readline";
import type { InboxStream } from "./inbox";
import { appendFileSync, realpathSync } from "node:fs";
import { constants } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { ownedBy, teammateOf } from "./model";
import { TRANSCRIPT_ENV, transcriptEnv, type ExecResult, type OwnerGuard, type Platform } from "./platform";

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

// A session file's identity: resolved against `cwd` with symlinks resolved, a file that does not exist yet through its folder.
// Synchronous, for an adapter that keys records by it; the core's own comparison is `canonicalPath`.
export function sessionKey(file: string, cwd: string): string {
	const absolute = path.resolve(cwd, file);
	try { return realpathSync(absolute); }
	catch { try { return path.join(realpathSync(path.dirname(absolute)), path.basename(absolute)); } catch { return absolute; } }
}

// Every later close from this process and what it spawns (the bash tool, delegates, harnesses launched from bash) then records this session.
export function exportTranscriptSession(agent: string, sessionId: string | undefined): void {
	if (sessionId) Object.assign(process.env, transcriptEnv(nodePlatform.env, agent, sessionId));
}

// The pair `exportTranscriptSession` put in this process's environment, for the one adapter that reads it back.
export function exportedTranscript(): { agent: string; id: string } | undefined {
	const [agent, id] = TRANSCRIPT_ENV.map(name => process.env[name]);
	return agent && id ? { agent, id } : undefined;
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

// The follower never holds the host process open; its owner stops it on shutdown. A follower writes only when an event
// comes, so it would not notice a host that exited without that stop: it is killed when the host process exits (not
// when a signal the host does not handle kills it). One set and one listener per process, however many copies of this
// module a host loads (a reload imports the extension again).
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
