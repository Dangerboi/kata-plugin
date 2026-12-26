import { execFile, spawn, type ChildProcess } from "node:child_process";
import { realpathSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach } from "bun:test";
import { eventually, realKata, unique } from "../support/kata-fixture";
import { assertIsolated, throwawayHome } from "../support/isolation";
import { register } from "../../plugins/claude-code/src/register";
import { runtime } from "../../plugins/claude-code/src/lead";
import { decideNow } from "../../plugins/claude-code/src/delegates";
import { STATUS_POINTER } from "../../core/session-status";
import { delegateKeys, sessionParentKeys } from "../../core/model";
import { savedSnapshot } from "../../core/saved-state";

const PLUGIN = JSON.parse(readFileSync(path.join(import.meta.dir, "../../plugins/claude-code/.claude-plugin/plugin.json"), "utf8")).name as string;

export const PROJECT = "claudetest";

/**
 * Starts a hook and resolves, with the hook's pending result, once it has entered the session chain: the latest event's
 * context is replaced, and a switch has queued its job in the core in the same step. What the hook goes on to run is
 * queued in the core ahead of anything started after this returns.
 */
export async function entering<T>(start: () => Promise<T>): Promise<{ result: Promise<T> }> {
	const before = runtime()?.latest;
	const result = start();
	await eventually(async () => runtime()?.latest !== before, true);
	return { result };
}

/** A clock that moves only when the test says: `fireNext` runs the earliest timer the host armed and moves `elapsed` to its time. */
export function pausedClock($: any) {
	const begun = Date.now();
	const due: { at: number; fire: () => void }[] = [];
	let at = 0;
	$.clock.now = async () => begun + at;
	$.clock.after = (ms: number, fire: () => void) => {
		const timer = { at: at + ms, fire };
		due.push(timer);
		return {
			cancel: () => {
				const i = due.indexOf(timer);
				if (i >= 0) due.splice(i, 1);
			}
		};
	};
	return {
		elapsed: () => at,
		get pending() {
			return due.length;
		},
		fireNext() {
			due.sort((a, b) => a.at - b.at);
			const timer = due.shift();
			if (!timer) return false;
			at = Math.max(at, timer.at);
			timer.fire();
			return true;
		}
	};
}

const AUTHOR = "claude-builder";

type Hook = { event: string; matcher?: any; fn: (...args: any[]) => any };
const matches = (matcher: any, value: any): boolean =>
	matcher === undefined
		? true
		: matcher instanceof RegExp
			? typeof value === "string" && matcher.test(value)
			: Array.isArray(matcher)
				? matcher.some(m => matches(m, value))
				: matcher && typeof matcher === "object"
					? Object.entries(matcher).every(([k, v]) => matches(v, value?.[k]))
					: matcher === value;

/**
 * A hand-made `$` and event chain for the Claude mod: the nouns the plugin uses, backed by this process (real Kata through
 * execFile, real realpath, a Map for `$.store`), and `fire(event, input)` running the registered hooks the way the engine
 * does: each one gets `next` for the rest of the chain, and the engine's own answer sits at the end.
 * A hook that throws is skipped, as in the engine.
 */
function claudeHost(options: {
	cwd: string;
	binary: string;
	session?: string;
	store?: Map<string, unknown>;
	/** The engine's `$.state` values, kept per session across a reload: pass the previous host's `held` to start one over it. */
	held?: Map<string, unknown>;
	env?: Record<string, string>;
	options?: Record<string, unknown>;
	/** Runs before a Kata call (`holdKata(…).before`): the call waits for it, and an answer it returns stands in for Kata's. */
	before?: (argv: string[], init: any) => Promise<unknown> | undefined;
	/** The reason the host drops a prompt a plugin submits (the person pressed Stop): none, and the prompt goes through. */
	dropSubmit?: () => string | undefined;
	/** The engine's own permission decision at `tool.check` (a query has no `tool_use_id`): rules, mode and PreToolUse hooks; default: ask. */
	rules?: (e: { tool: string; input: any; tool_use_id?: string }) => { decision: "allow" | "ask" | "deny"; reason?: string; hook?: string };
	/** The bytes of stdout `$.process.run` keeps, as the engine's 4 MiB: a test lowers it to reach the cut with less data. */
	stdoutLimit?: number;
}) {
	const state = { session: options.session ?? crypto.randomUUID(), cwd: options.cwd };
	const store = options.store ?? new Map<string, unknown>();
	const held = options.held ?? new Map<string, unknown>();
	const versions = new Map<string, number>();
	// The values a restart of the process (a resume or a fork) brings back: the last write of each carried `lasts: "transcript"`.
	const keptKeys = new Set<string>();
	const writes: { key: string; value: unknown; lasts?: string }[] = [];
	const stateKey = (ref: any) => (ref.id === undefined ? ref.key : `${ref.key}#${ref.id}`);
	const hooks: Hook[] = [];
	const calls: { argv: readonly string[]; init: any }[] = [];
	// The argv of each gh or agentsview run the mod started on `$.process.spawn`, not on a hook's own `$.process.run`.
	const background: (readonly string[])[] = [];
	const timers = new Set<ReturnType<typeof setTimeout>>();
	// Set when the test is over: nothing may start after it (a stream that ends schedules its own restart).
	let over = false;
	const streams: ChildProcess[] = [];
	const spawned: any[] = [],
		submitted: any[] = [],
		appended: any[] = [];
	const env = { ...options.env };
	// Kata and the hosts find user-scope files through more than HOME: a host given a HOME runs its children under a whole throwaway home.
	const userHome = env.HOME ? throwawayHome(env.HOME) : {};
	// What `$.agent.list()` answers: a test sets the rows (`id`, `status`, `cwd`).
	const agents: { id: string; status: string; cwd: string }[] = [];
	// The id of the turn each loop started last: the engine's `turn.complete` carries the one its `turn.start` did.
	const turnIds = new Map<string, string>();
	// While set, `$.agent.list()` answers its rows (as they were when asked) only once this settles.
	let listHold: Promise<void> | undefined;
	// What `$.session.messages` answers: a test sets the newest rows; `$.ui` records its toasts and invalidations.
	const thread: any[] = [];
	const toasts: string[] = [];
	const invalidated: string[] = [];
	const rules = options.rules ?? (() => ({ decision: "ask" as const }));
	const $: any = {
		plugin: { name: PLUGIN, root: "/plugin" },
		env: { get: async (name: string) => env[name] ?? process.env[name], set: async () => ({}) },
		agent: {
			list: async () => {
				const rows = structuredClone(agents);
				await listHold;
				return rows;
			}
		},
		// A query runs the tool.check chain as the engine does (the asking hook finds no rewrite for the command it asks about).
		tool: { check: (input: { tool: string; input: unknown }) => fire("tool.check", input, rules) },
		session: {
			id: async () => state.session,
			cwd: async () => state.cwd,
			version: async () => ({ version: "2.1.334", base: "2.1.334" }),
			messages: async (args: { last?: number; after?: string }) => {
				if (args.after === undefined) return structuredClone(thread.slice(-(args.last ?? thread.length)));
				const at = thread.findIndex(row => row.uuid === args.after);
				return at < 0 ? { deny: "after is gone" } : structuredClone(thread.slice(at + 1));
			},
			append: async (args: any) => {
				appended.push(args);
				return { message: args.message, uuid: crypto.randomUUID() };
			}
		},
		ui: {
			toast: (text: string) => { if (!text.endsWith(STATUS_POINTER)) toasts.push(text); },
			invalidate: (event: string) => void invalidated.push(event)
		},
		prompt: {
			submit: async (args: any) => {
				submitted.push(args);
				const drop = options.dropSubmit?.();
				if (drop) return { drop };
				return { text: args.text, origin: { kind: "plugin", name: PLUGIN } };
			}
		},
		fs: {
			stat: async (p: string, o?: any) => {
				let info;
				try { info = statSync(p); } catch { return { kind: "other", size: 0, mtimeMs: 0, isLink: false }; }
				return { kind: info.isFile() ? "file" : info.isDirectory() ? "dir" : "other", size: info.size, mtimeMs: info.mtimeMs, isLink: false, ...(o?.resolve ? { realPath: realpathSync(p) } : {}) };
			},
			read: async (p: string) => readFileSync(p, "utf8"),
			write: async (p: string, text: string) => writeFileSync(p, text)
		},
		state: {
			get: async (ref: any) => ({ value: structuredClone(held.get(stateKey(ref))), version: versions.get(stateKey(ref)) ?? 0 }),
			// A write bumps the value's version; one given `ifVersion` lands only while the value stands at it.
			set: async (ref: any, value: unknown, o?: { ifVersion?: number; lasts?: string }) => {
				const key = stateKey(ref);
				writes.push({ key, value: structuredClone(value), lasts: o?.lasts });
				if (o?.lasts === "transcript") keptKeys.add(key);
				else keptKeys.delete(key);
				const version = versions.get(key) ?? 0;
				if (o?.ifVersion !== undefined && o.ifVersion !== version) return { isSet: false, version };
				held.set(key, structuredClone(value));
				versions.set(key, version + 1);
				return { isSet: true, version: version + 1 };
			}
		},
		store: {
			get: async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : undefined),
			set: async (k: string, v: unknown) => {
				store.set(k, structuredClone(v));
			},
			delete: async (k: string) => {
				store.delete(k);
			},
			keys: async () => [...store.keys()]
		},
		clock: {
			now: async () => Date.now(),
			after: (ms: number, fn: () => void) => {
				const t = setTimeout(() => {
					if (!over) fn();
				}, ms);
				timers.add(t);
				return {
					cancel: () => {
						clearTimeout(t);
						timers.delete(t);
					}
				};
			}
		},
		process: {
			// Like the engine: a child by argv with no shell; pieces as they come, then `{ code, signal }` as the return value.
			// `return()` kills the child, also while a `next()` is pending: the loop is the child's life.
			spawn: (request: any) => {
				if (over) throw new Error("the test is over");
				// The mod runs gh and agentsview here (work that outlives a hook): a test's `before` answers them as it does a `run`.
				if (options.before && ["gh", "agentsview"].includes(request.argv[0])) {
					const answer: Promise<any> = Promise.resolve(options.before(request.argv, request)).then(out => out ?? Promise.reject(new Error(`no fake answer for ${request.argv[0]}`)));
					const queue: any[] = [];
					let loaded = false, outcome: any;
					const load = async () => {
						if (loaded) return;
						const out = await answer;
						if (out.stdout) queue.push({ stream: "stdout", text: out.stdout });
						if (out.stderr) queue.push({ stream: "stderr", text: out.stderr });
						outcome ??= { code: out.exitCode, signal: null };
						loaded = true;
					};
					const it: any = {
						async next() {
							await load();
							return queue.length ? { done: false, value: queue.shift() } : { done: true, value: outcome };
						},
						async return() {
							outcome ??= { code: null, signal: "SIGKILL" };
							loaded = true;
							queue.length = 0;
							return { done: true, value: outcome };
						},
						[Symbol.asyncIterator]() {
							return it;
						}
					};
					background.push(request.argv);
					return it;
				}
				spawned.push(request);
				const child = spawn(request.argv[0], request.argv.slice(1), {
					cwd: request.cwd ?? state.cwd,
					env: { ...process.env, ...userHome, ...request.env },
					stdio: ["ignore", "pipe", "ignore"]
				});
				streams.push(child);
				const queue: any[] = [];
				let outcome: any, wake: (() => void) | undefined, failure: unknown;
				const ring = () => {
					const w = wake;
					wake = undefined;
					w?.();
				};
				child.stdout!.setEncoding("utf8");
				child.stdout!.on("data", (text: string) => {
					queue.push({ stream: "stdout", text });
					ring();
				});
				child.on("error", error => {
					failure = error;
					ring();
				});
				child.on("close", (code, signal) => {
					outcome ??= { code, signal };
					ring();
				});
				const it: any = {
					async next() {
						for (;;) {
							if (queue.length) return { done: false, value: queue.shift() };
							if (failure) throw failure;
							if (outcome) return { done: true, value: outcome };
							await new Promise<void>(resolve => {
								wake = resolve;
							});
						}
					},
					async return() {
						child.kill("SIGKILL");
						outcome ??= { code: null, signal: "SIGKILL" };
						ring();
						return { done: true, value: outcome };
					},
					[Symbol.asyncIterator]() {
						return it;
					}
				};
				return it;
			},
			// Like the engine: no shell, env merged over the process's, a timeout kills the child and rejects, any exit code resolves.
			run: async (argv: string[], init: any = {}) => {
				assertIsolated();
				const answered = await options.before?.(argv, init);
				if (answered !== undefined) return answered;
				return new Promise((resolve, reject) => {
					calls.push({ argv, init });
					const child = execFile(
						argv[0]!,
						argv.slice(1),
						{ cwd: init.cwd, env: { ...process.env, ...userHome, ...init.env }, timeout: init.timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
						(error: any, whole, stderr) => {
							const limit = options.stdoutLimit ?? 4 * 1024 * 1024, bytes = Buffer.from(whole);
							// Like the engine, a character the cut splits is dropped.
							const isStdoutTruncated = bytes.length > limit, stdout = isStdoutTruncated ? bytes.subarray(0, limit).toString().replace(/\uFFFD$/, "") : whole;
							if (!error) return resolve({ exitCode: 0, stdout, stderr, isStdoutTruncated, isStderrTruncated: false });
							if (typeof error.code === "number") return resolve({ exitCode: error.code, stdout, stderr, isStdoutTruncated, isStderrTruncated: false });
							reject(error);
						}
					);
					child.stdin?.on("error", () => {});
					child.stdin?.end(init.stdin ?? "");
				});
			}
		}
	};
	const on = (event: string, ...rest: any[]) => {
		hooks.push({ event, matcher: rest.length > 1 ? rest[0] : undefined, fn: rest[rest.length - 1] });
	};
	register(on as any, (options.options ?? { kataExecutable: options.binary }) as any);

	/** Runs the chain for an event; `terminal` is the engine's own answer when every hook calls `next`. */
	async function fire(event: string, input: any = {}, terminal: (e: any) => any = e => e, extra: Record<string, unknown> = {}) {
		const chain = hooks.filter(h => h.event === event && matches(h.matcher, input));
		const run = async (i: number, e: any): Promise<any> => {
			const hook = chain[i];
			if (!hook) return terminal(e);
			const next: any = (n: any) => run(i + 1, n);
			next.signal = new AbortController().signal;
			// The engine's own budgets: 10 s for a hook, 1.5 s for the whole chain of `session.end`.
			next.budget = { remainingMs: event === "session.end" ? 1500 : 10_000 };
			Object.assign(next, extra);
			try {
				return await hook.fn($, e, next);
			} catch {
				return run(i + 1, e);
			}
		};
		return run(0, input);
	}
	const base = [
		{ name: "Bash" },
		{ name: "TaskCreate" },
		{ name: "TaskGet" },
		{ name: "TaskList" },
		{ name: "TaskUpdate" },
		{ name: "TodoWrite" },
		{ name: "TaskStop" }
	].map(t => ({ ...t, description: "", mcp: false }));
	const api = {
		$,
		state,
		store,
		held,
		/** Every `$.state.set`, in order. */
		writes,
		/** The rows `$.agent.list()` answers. A Workflow's agents get none, as in the engine. */
		agents,
		/** Holds the next `$.agent.list()` reads; the returned function lets them answer. */
		holdList: () => {
			let release = () => {};
			listHold = new Promise<void>(resolve => { release = resolve; });
			return () => {
				listHold = undefined;
				release();
			};
		},
		/** The `$.state` values a new process of this session (a resume or a fork) starts with: pass it as `held`. */
		kept: () => new Map([...held].filter(([key]) => keptKeys.has(key)).map(([key, value]) => [key, structuredClone(value)])),
		calls,
		background,
		/** Waits for the core's queued work (the todo writes and settles a call leaves behind) to finish, as `tools.idle`; do not call it while a Kata call is held. */
		idle: (ms = 10_000) => runtime()!.core.tools.idle(ms),
		thread,
		toasts,
		invalidated,
		spawned,
		submitted,
		appended,
		streams,
		fire,
		start: () => fire("session.start", { cwd: state.cwd, surface: null, isInteractive: false }),
		toolList: () => fire("tool.list", {}, () => ({ value: base })),
		/** The engine's `tool.offer` for `tool`, asked for a loop's first request: the main conversation's, or the subagent's with `agentId`. Resolves to `isOffered`. */
		offer: async (tool: string, agentId?: string, engine = true): Promise<boolean> =>
			(await fire("tool.offer", { tool, provider: { plugin: "engine", tier: "core" }, for: "list", ...(agentId ? { agentId } : {}) }, () => ({ isOffered: engine }))).isOffered,
		/** A `todo` call; `agentId` makes it a subagent's, `callId` names the row its card is drawn for, `extra` is put on `next` (`signal`: an interrupted call). */
		todo: (params: Record<string, unknown>, agentId?: string, callId = `t-${unique()}`, extra: Record<string, unknown> = {}) =>
			fire(
				"tool.call",
				{ tool: "todo", tool_use_id: callId, ...(agentId ? { agentId } : {}), ...params },
				() => {
					throw new Error("the engine ran todo");
				},
				extra
			),
		prompt: (text = "hello", origin = "composer") => fire("prompt.submit", { text, wait: true, origin: { kind: origin } }),
		/** An `agent.spawn`; the engine's own answer starts the agent as `agentId` and keeps the prompt it was given. */
		spawn: (
			input: Record<string, unknown>,
			agentId: string | undefined = `agent-${unique()}`,
			answer: (e: any) => any = e => {
				// The engine lists a local agent from the moment it is spawned; a test of a remote one gives its own `answer`.
				if (agentId && !e.workflow && !agents.some(a => a.id === agentId)) agents.push({ id: agentId, status: "running", cwd: e.cwd ?? state.cwd });
				return { model: "haiku", ...(agentId ? { agentId } : {}), prompt: e.prompt };
			}
		) =>
			fire(
				"agent.spawn",
				{
					tool_use_id: `toolu_${unique()}`,
					prompt: "",
					description: "",
					subagentType: "general-purpose",
					provider: { plugin: "engine", tier: "core" },
					parentModel: "sonnet",
					background: true,
					fork: false,
					...input
				},
				answer
			),
		/**
		 * A tool call of a subagent; the engine's own answer is the call as it would run (a test reads the rewritten input from it), with the result Kata's server
		 * gives a create or a comment (as `kata mcp serve` returns them) when the tool is one.
		 */
		agentCall: (agentId: string, tool: string, input: Record<string, unknown> = {}, terminal: (e: any) => any = e => (/kata_(create|comment)$/.test(e.tool) ? { ...e, result: KATA_ANSWERS[e.tool.endsWith("comment") ? "comment" : "create"] } : e)) =>
			fire("tool.call", { tool, tool_use_id: `toolu_${unique()}`, agentId, ...input }, terminal),
		check: (command: string, agentId?: string) =>
			fire("tool.check", { tool: "Bash", input: { command }, tool_use_id: `toolu_${unique()}`, ...(agentId ? { agentId } : {}) }, rules),
		/** A subagent's turn end. A turn that may be a wait is decided after a short window (`agentSettleMs`): here the window is over by the time this returns, unless `hold` is set (then `settled()` ends it). */
		agentTurn: async (agentId: string, answer: string, extra: Record<string, unknown> = {}) => {
			const { hold, ...event } = extra;
			const done = await fire("turn.complete", { answer, durationMs: 1, isAborted: false, turnId: turnIds.get(agentId) ?? `turn-${unique()}`, reason: "answer", agentId, ...event });
			if (!hold) await decideNow();
			return done;
		},
		/** Ends the window of every subagent turn end held with `hold`. */
		settled: () => decideNow(),
		turnStart: (agentId?: string) => {
			const turnId = `turn-${unique()}`;
			if (agentId) turnIds.set(agentId, turnId);
			return fire("turn.start", { text: "", turnId, ...(agentId ? { agentId } : {}) });
		},
		turnComplete: (agentId?: string) =>
			fire("turn.complete", { answer: "ok", durationMs: 1, isAborted: false, turnId: (agentId && turnIds.get(agentId)) || "t", reason: "answer", ...(agentId ? { agentId } : {}) }),
		stop: (last = "Done for now.") => fire("classic.Stop", { stop_hook_active: false, last_assistant_message: last }),
		end: (reason = "other") => fire("session.end", { reason, sessionId: state.session, resume: { id: state.session } }),
		cancelTimers: () => {
			over = true;
			for (const t of timers) clearTimeout(t);
			for (const stream of streams) stream.kill("SIGKILL");
		}
	};
	return api;
}

export type ClaudeHost = ReturnType<typeof claudeHost>;

/** A real Kata for Claude adapter tests; hosts a test starts have their timers cleared after it. `store.sh` runs a Bash call's command in the store's workspace, as the engine's Bash would. */
export function claudeKata(prefix: string) {
	const store = realKata({ prefix, author: AUTHOR, project: PROJECT, adopt: true });
	const hosts: ClaudeHost[] = [];
	afterEach(() => {
		for (const h of hosts.splice(0)) h.cancelTimers();
	});
	// Kata reads its agent-hook configuration from HOME: a throwaway one keeps the machine's own hooks out of the tests, and `kata agent-hook install` can set one up in it.
	const home = store.userHome("user-home").HOME;
	const host = (extra: Partial<Parameters<typeof claudeHost>[0]> = {}) => {
		const h = claudeHost({ cwd: store.cwd, binary: store.binary, ...extra, env: { HOME: home, ...extra.env } });
		hosts.push(h);
		return h;
	};
	return { ...store, author: AUTHOR, home, host };
}

/** What `kata mcp serve` answers a create and a comment with (trimmed to the fields that name the issue, its project and the comment). */
const KATA_ANSWERS = {
	create: { content: [], structuredContent: { changed: true, event: { type: "issue.created" }, issue: { qualified_ref: "claudetest#3c9a", ref: "3c9a", status: "open", title: "t" }, project: { id: 2, name: "claudetest" } } },
	comment: { content: [], structuredContent: { changed: true, comment: { author: "claude-builder", body: "b" }, event: { type: "issue.commented" }, issue: { qualified_ref: "claudetest#m5df", ref: "m5df", status: "open", title: "t" } } }
};

/** The sessions a host saved in its store: the one place that knows how Claude's store keys and records are laid out. */
export function savedSessions(store: Map<string, unknown>) {
	const record = (id: string) => store.get(`session/${id}`) as { entries?: any[]; endedAt?: number } | undefined;
	return {
		ids: () => [...store.keys()].filter(key => key.startsWith("session/")).map(key => key.slice("session/".length)),
		has: (id: string) => store.has(`session/${id}`),
		isEnded: (id: string) => (record(id)?.endedAt ?? 0) > 0,
		/** What a resumed host would be handed: the saved snapshot's fields (`plan`, `ownSessions`, `delegates`, …). */
		snapshot: (id: string) => savedSnapshot(record(id)?.entries ?? [], "claude") as any,
		hasText: (id: string, text: string) => JSON.stringify(record(id)?.entries ?? []).includes(text),
		forget: (id: string) => store.delete(`session/${id}`),
		/** The store key of a session: for a test that makes the store fail on it. */
		key: (id: string) => `session/${id}`,
		/** Saves a record the host did not write: for the store budget, which only a record of a size no plan reaches can test. */
		plant: (id: string, record: { entries: unknown[]; updatedAt: number; endedAt?: number }) => void store.set(`session/${id}`, record)
	};
}

/** The metadata keys of the Claude namespace, from the core that names them. */
export const KEYS = delegateKeys("claude");
export const SESSION_KEYS = sessionParentKeys("claude");
