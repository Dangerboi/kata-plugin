import type { EngineInterface } from "claude-code";
import { isRead } from "../core/kata-cli";
import { closeEnv, type ExecResult, type Platform, type Timers } from "../core/platform";
import type { DelegateRecord } from "../core/delegates";
import { sessionIdOf, type HostContext } from "../core/host-types";
import type { McpServers } from "../core/mcp";
import { posixPath } from "../core/posix-path";
import type { sessionWriter } from "./saved";
import { NAMESPACE } from "./settings";

export interface Session {
	id: string;
	header?: { parentSession: string };
	writer: ReturnType<typeof sessionWriter>;
	records: Map<string, DelegateRecord>;
	// Delegates whose spawn arrived under auto mode, which refuses a hook's rewrite of a tool call (see `runRewritten`).
	autoMode: Set<string>;
	// What the session's `kata_create` and `kata_comment` results (`kata_notify` carries the teammate but teaches nothing) show of their MCP servers (see `mcpLearn`); in memory, for this session.
	kataServers: McpServers;
}

// The context the core gets with each event: the core's HostContext plus the event's own `$.process.run`, so a call made
// for an event runs under that event's `$`.
export interface RunContext extends HostContext {
	held: Session;
	run: (
		argv: readonly string[],
		init: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }
	) => Promise<{ exitCode: number; stdout: string; stderr: string; isStdoutTruncated?: boolean }>;
	timers: Timers;
}

export function timersOf($: EngineInterface): Timers {
	return {
		setTimer: (fire, ms) => $.clock.after(ms, fire),
		clearTimer: handle => (handle as { cancel(): void }).cancel()
	};
}

// The core's Platform. Timers use the clock of the `$` the runtime started under; a context with its own timers wins.
// There is no process environment: `env` is the map the runtime read at start, and what the core sets stays in it.
export function platformOf($: EngineInterface, env: Map<string, string>, state: { cwd: string }): Platform {
	let appended: Promise<unknown> = Promise.resolve();
	return {
		env: {
			get: name => env.get(name),
			set(name, value) {
				if (value === undefined) env.delete(name);
				else env.set(name, value);
			}
		},
		cwd: () => state.cwd,
		path: posixPath,
		pid: 0,
		...timersOf($),
		// `realPath` is absent when the path leads nowhere: reject, as realpath does for a missing path.
		realpath: async file => {
			const found = (await $.fs.stat(file, { resolve: true })).realPath;
			if (!found) throw new Error(`${file} does not exist`);
			return found;
		},
		readFile: async file => {
			const read = await $.fs.read(file);
			return typeof read === "string" ? read : new TextDecoder().decode(read);
		},
		// `$.fs` has no handle: the file is statted (a missing one has no `realPath`), then read whole, so a file that changes in between is read as it is then. A larger one is dropped after the read.
		readRegularFile: async (file, maxBytes) => {
			const info = await $.fs.stat(file, { resolve: true });
			if (!info.realPath) throw new Error(`${file} does not exist`);
			if (info.kind !== "file" || info.size > maxBytes) return "";
			const read = await $.fs.read(file);
			const bytes = typeof read === "string" ? new TextEncoder().encode(read) : read;
			return bytes.length > maxBytes ? "" : typeof read === "string" ? read : new TextDecoder().decode(bytes);
		},
		home: env.get("HOME"),
		// `$.fs.write` replaces a file, so an append reads the old text first; one at a time.
		appendFile(file, text) {
			appended = appended
				.then(async () => {
					const before = await $.fs.read(file).catch(() => "");
					await $.fs.write(file, (typeof before === "string" ? before.slice(-1_000_000) : "") + text);
				})
				.catch(() => undefined);
		}
	};
}

// Kata through `$.process.run`: no shell, the call's own environment (the attention hooks' launcher id) and the transcript pair of a close. Like pi.exec a
// non-zero exit is a result. A rejection is a timeout (the run kills the child) when it came after the limit, else the
// executable could not start (ENOENT, which the core reads as "Kata is missing"). A call with a context runs through that
// event's own `run`, which ends with the event.
export function execOf($: EngineInterface, env: Map<string, string>, latest: () => RunContext | undefined) {
	// `$.process.run` keeps 4 MiB of stdout; an issue holding long delegate reports prints more in `kata show --json`. Such a read
	// runs on `$.process.spawn`, which keeps all of it, within what is left of its time; the reads it was cut for go there from the
	// start after that. A write prints far less, so a cut one is reported, not repeated.
	const spawned = backgroundOf($, env, latest), large = new Set<string>();
	return async (file: string, args: string[], options: { cwd: string; timeout: number; ctx?: RunContext; env?: Record<string, string>; input?: string }): Promise<ExecResult> => {
		const ctx = options.ctx ?? latest();
		const child = { ...options.env, ...closeEnv({ get: name => env.get(name) }, args, NAMESPACE, sessionIdOf(ctx)) };
		const begun = await $.clock.now();
		const read = isRead(args) && options.input === undefined, key = [file, ...args].join("\0");
		const whole = async () => spawned(file, args, { cwd: options.cwd, timeout: Math.max(1, options.timeout - ((await $.clock.now()) - begun)), ctx, env: options.env });
		if (read && large.has(key)) return whole();
		try {
			const run = ctx?.run ?? ((argv, init) => $.process.run(argv, init));
			const out = await run([file, ...args], { cwd: options.cwd, timeoutMs: options.timeout, ...(Object.keys(child).length ? { env: child } : {}), ...(options.input !== undefined ? { stdin: options.input } : {}) });
			if (out.isStdoutTruncated) {
				if (!read) return { code: 1, stdout: "", stderr: `kata ${args[0]} printed more than Claude Code keeps of a command's output`, killed: false };
				if (large.size >= 256) large.clear();
				large.add(key);
				return await whole();
			}
			return { code: out.exitCode, stdout: out.stdout, stderr: out.stderr, killed: false };
		} catch (error) {
			if ((await $.clock.now()) - begun >= options.timeout * 0.9) return { code: 1, stdout: "", stderr: String(error), killed: true };
			throw Object.assign(new Error(String(error instanceof Error ? error.message : error)), { code: "ENOENT" });
		}
	};
}

// The core's `host.background`: work that must outlive the hook that started it (the AgentsView labels, the parked-PR `gh`
// check). `$` is one frozen object for the whole load, but a `$.process.run` in flight ends with the dispatch that made it.
// `$.process.spawn` is the one run documented to outlive a hook's return: the loop is the child's life, ended by `return()`
// on the stream or the module unloading. So the child runs on a spawn loop, its pieces collected here, a timeout by `return()`
// (the kill). Semantics as `execOf`: a non-zero exit is a result; a timeout is `killed`; a child that cannot start is ENOENT.
export function backgroundOf($: EngineInterface, env: Map<string, string>, latest: () => RunContext | undefined) {
	return async (file: string, args: string[], options: { cwd: string; timeout: number; ctx?: RunContext; env?: Record<string, string> }): Promise<ExecResult> => {
		const child = { ...options.env, ...closeEnv({ get: name => env.get(name) }, args, NAMESPACE, sessionIdOf(options.ctx ?? latest())) };
		const stream = $.process.spawn({ argv: [file, ...args], cwd: options.cwd, ...(Object.keys(child).length ? { env: child } : {}) });
		let timedOut = false;
		const timer = $.clock.after(options.timeout, () => {
			timedOut = true;
			void stream.return({ code: null, signal: "SIGKILL" }).catch(() => undefined);
		});
		let stdout = "", stderr = "";
		try {
			for (;;) {
				const step = await stream.next();
				if (step.done) {
					if (timedOut || step.value.code === null) return { code: 1, stdout, stderr, killed: timedOut };
					return { code: step.value.code, stdout, stderr, killed: false };
				}
				if (step.value.stream === "stdout") stdout += step.value.text;
				else stderr += step.value.text;
			}
		} catch (error) {
			if (timedOut) return { code: 1, stdout, stderr: String(error), killed: true };
			throw Object.assign(new Error(String(error instanceof Error ? error.message : error)), { code: "ENOENT" });
		} finally {
			timer.cancel();
		}
	};
}
