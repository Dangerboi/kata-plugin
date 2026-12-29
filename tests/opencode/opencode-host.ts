// A fake OpenCode 2.2.7 host for the Promise plugin API (`@opencode/plugin`, `{ id, setup(ctx) }`).
// Shapes follow the published types (package/dist/promise/*.d.ts) and the v2.2.7 source:
//   packages/core/src/plugin/host.ts        ctx wiring, storage namespace, session/tool/event domains
//   packages/core/src/plugin/hooks.ts       hooks run sequentially in registration order, in place on one event object
//   packages/plugin/src/promise/adapter.ts  Promise ctx, `toolError`, cleanup run when the scope closes
//   packages/core/src/tool.ts               execute.before -> execute -> execute.after, `Tool.Error` handling
//   packages/core/src/tool/runtime.ts       `effectiveName`, `normalizeContent`
// Deviations are listed next to the code that makes them.

import type { Plugin } from "@opencode/plugin";
import type { Plugin as TuiPlugin } from "@opencode/plugin/tui";

type Json = unknown;

export interface OpenCodePlugin {
	readonly id: string;
	readonly setup: (ctx: Plugin.Context) => Promise<(() => Promise<void> | void) | void> | (() => Promise<void> | void) | void;
}

type ToolExecute = (input: any, context: any) => any;

interface OpenCodeHostOptions {
	plugin: OpenCodePlugin;
	/** `ctx.options`. */
	options?: Record<string, unknown>;
	/** `ctx.location.directory`. */
	directory?: string;
	/** `ctx.app.version`. */
	version?: string | null;
	/** Registers, before the plugin's `setup`, a `context` hook that adds the agent-hook block of a Kata before 0.27 (contract and lead inbox) to every session's system. */
	nativeContext?: true;
	/** The event stream ignores its abort signal, as a host iterator may: it ends only when the host shuts down. */
	ignoreAbort?: true;
}

export interface FakeSession {
	id: string;
	parentID?: string;
	/** What `session.get` reports of the session this one was forked from. */
	fork?: { sessionID: string };
	title?: string;
	location: { directory: string };
	messages: any[];
	created: number;
	/** When the session was archived (`time.archived` of `session.get`); a test sets and clears it. */
	archived?: number;
	/** `session.get` of this session rejects with an error that is not `Session.NotFoundError`, as a failing server would. */
	getFails?: boolean;
	/** Called at each `session.get` of this session; the answer waits for the promise it returns, as a slow server's would. */
	getHold?: () => Promise<void> | undefined;
}

interface CreateSessionInput {
	id?: string;
	parentID?: string;
	fork?: { sessionID: string };
	title?: string;
	messages?: any[];
}

interface ToolCallOptions {
	/** Executor for this call only; takes precedence over the registered tool. */
	execute?: ToolExecute;
}

export interface ToolCallResult {
	status: "completed" | "error";
	/** Text content of the result, or the error message. */
	text: string;
	/** What the tool returned as `metadata`, after `execute.after` hooks. */
	metadata?: unknown;
	/** The input the tool ran with (after `execute.before` hooks), or was refused with. */
	input: any;
	/** Whether the tool's execute ran. */
	executed: boolean;
}

// What the adapter reads of `ctx`, as the published types have it. The fake's `ctx` must have exactly these members, each of the shape
// the types give (`Loose` relaxes only what a fake cannot match: function signatures and branded strings), so a renamed or invented
// member fails `bun run typecheck`.
type Used = {
	app: Pick<Plugin.Context["app"], "version">;
	command: Pick<Plugin.Context["command"], "transform">;
	location: Pick<Plugin.Context["location"], "directory" | "project">;
	options: Plugin.Context["options"];
	rpc: Pick<Plugin.Context["rpc"], "register">;
	storage: Plugin.Context["storage"];
	tool: Pick<Plugin.Context["tool"], "transform" | "hook">;
	session: Pick<Plugin.Context["session"], "hook" | "get" | "synthetic" | "context">;
	event: Plugin.Context["event"];
};
type Loose<T> = { [K in keyof T]: T[K] extends (...a: never[]) => unknown ? (...a: never[]) => unknown : T[K] extends string ? string : T[K] extends object ? Loose<T[K]> : T[K] };

interface RpcHandlers { [method: string]: (input: unknown, context: { signal: AbortSignal; error: unknown }) => Promise<unknown> }

interface Shared {
	sessions: Map<string, FakeSession>;
	/** One KV for every plugin and location, like `KV.Service`; survives `restart()`. Values are JSON strings. */
	kv: Map<string, string>;
	counter: { next: number };
}

export interface OpenCodeInstance {
	readonly ctx: any;
	/** Every text posted with `ctx.session.synthetic`, in order, across commands. */
	readonly posted: string[];
	readonly sessions: Map<string, FakeSession>;
	/** Registration errors the tool editor reported (invalid definitions are skipped, like OpenCode). */
	readonly registrationErrors: { name: string; message: string }[];
	/** The session ids `ctx.session.get` was asked for, in order. */
	readonly gets: string[];
	/** Registered tools after the plugin's transforms, keyed by effective name. */
	tools(): Map<string, any>;
	tool(name: string): any | undefined;
	/** Runs the slash command a plugin registered (`ctx.command.transform`) on a session; returns what it posted with `ctx.session.synthetic`. */
	command(name: string, sessionID: string, text?: string): Promise<string[]>;
	createSession(input?: CreateSessionInput): FakeSession;
	addMessage(sessionID: string, message: any): void;
	/** Appends an assistant message whose content is one text part. */
	addAssistantText(sessionID: string, text: string): void;
	callTool(sessionID: string, toolName: string, input: unknown, options?: ToolCallOptions): Promise<ToolCallResult>;
	/** Runs the `context` hooks; returns the system text parts they left. */
	context(sessionID: string): Promise<{ system: string[] }>;
	/**
	 * A TUI's call of a plugin RPC (`context.client.rpc(definition).<method>(input, { location, signal })`). Rejects with the client's
	 * plain `{ type, message }` object: `rpc.unavailable` for an unregistered id or method and for a call that names no location of
	 * this instance (a call without one goes to the server's working directory), `rpc.internal` for a handler that throws.
	 */
	rpc(id: string, method: string, input: unknown, options?: { location?: { directory: string }; signal?: AbortSignal }): Promise<unknown>;
	/** Pushes one event to every matching `ctx.event.subscribe` stream and lets consumers run. `created`: when OpenCode made the event; default now. */
	emit(type: string, data?: Record<string, unknown>, created?: number): Promise<void>;
	/** Settles once the events emitted so far are handled and the work they started in each lead's core has finished. */
	idle(): Promise<void>;
	/** Runs the plugin's cleanup, ends event streams and drops its hooks and tools. Idempotent. */
	shutdown(): Promise<void>;
	/** A server restart: shuts this instance down, then runs `setup` again on the same storage and sessions. */
	restart(): Promise<OpenCodeInstance>;
}

function assistantMessage(text: string) {
	return { type: "assistant", agent: "build", model: { providerID: "fake", id: "fake" }, content: [{ type: "text", text }], time: { created: 0 } };
}

export function userMessage(text: string) {
	return { type: "user", text };
}

/** The first message OpenCode's `subagent` tool gives its child session: this fixed line, then the call's prompt. Written out here so a change of the plugin's own constant cannot follow it unnoticed. */
export const subagentMessage = (prompt: string) => userMessage(`You are a subagent spawned by another session.\n${prompt}`);

/**
 * The `context` hook's `messages`: the request window OpenCode builds from the stored messages (core `session/history.ts`, then
 * `toLLMMessages`). History starts at the last completed compaction, which becomes a user checkpoint; an assistant's tool part
 * becomes a `tool-call` part, and a finished one also a `role: "tool"` message with its `tool-result`.
 */
function requestWindow(messages: any[]): any[] {
	const start = messages.findLastIndex(m => m?.type === "compaction" && m.status === "completed");
	return messages.slice(Math.max(start, 0)).flatMap((m: any) => {
		if (m?.type === "compaction") return m.status === "completed" ? [{ id: m.id, role: "user", content: [{ type: "text", text: `<conversation-checkpoint>\n<summary>\n${m.summary ?? ""}\n</summary>\n</conversation-checkpoint>` }] }] : [];
		if (m?.type !== "assistant") return typeof m?.text === "string" ? [{ id: m.id, role: "user", content: [{ type: "text", text: m.text }] }] : [];
		const parts: any[] = Array.isArray(m.content) ? m.content : [];
		const results = parts.filter(p => p?.type === "tool" && (p.state?.status === "completed" || p.state?.status === "error")).map(p => ({
			type: "tool-result", id: p.id, name: p.name,
			result: p.state.status === "error" ? { type: "error", value: p.state.error } : { type: "text", value: (p.state.content ?? []).map((c: any) => c?.text ?? "").join("\n") },
		}));
		const content = parts.map(p => p?.type === "tool" ? { type: "tool-call", id: p.id, name: p.name, input: p.state?.input ?? {} } : p);
		return [{ id: m.id, role: "assistant", content }, ...results.length ? [{ role: "tool", content: results }] : []];
	});
}

/** Loads the plugin against a fresh fake host and runs its `setup`. */
export async function openCodeHost(options: OpenCodeHostOptions): Promise<OpenCodeInstance> {
	return start(options, { sessions: new Map(), kv: new Map(), counter: { next: 1 } });
}

const clone = <T>(value: T): T => (value === undefined ? value : structuredClone(value));
const json = (value: unknown) => JSON.stringify(value);
const stringify = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)));

// tool/runtime.ts `effectiveName` (normalizedName is not applied: it only matters for names with unusual characters).
const effectiveName = (tool: { name: string; options?: { namespace?: string } }) =>
	tool.options?.namespace === undefined ? tool.name : `${tool.options.namespace.replaceAll(".", "_")}_${tool.name}`;

// tool/runtime.ts `normalizeContent`
const normalizeContent = (value: unknown, output?: unknown): { type: string; text?: string }[] => {
	if (typeof value === "string") return [{ type: "text", text: value }];
	if (Array.isArray(value) && value.length > 0) return [...value];
	return [{ type: "text", text: stringify(output) }];
};

// plugin/src/promise/adapter.ts `toolError`
const toolError = (error: any) => ({ message: error instanceof Error ? error.message : String(error), error });

const IDLE_MS = 10_000;

const unsupported = (name: string) => {
	throw new Error(`fake OpenCode host does not provide ctx.${name}`);
};

async function start(options: OpenCodeHostOptions, shared: Shared): Promise<OpenCodeInstance> {
	const { plugin } = options;
	const directory = options.directory ?? "/fake/workspace";
	const registrationErrors: { name: string; message: string }[] = [];
	const hooks = { before: [] as ((event: any) => any)[], after: [] as ((event: any) => any)[], context: [] as ((event: any) => any)[] };
	const subscribers = new Set<{ types?: readonly string[]; push: (event: any) => void; end: () => void; idle: () => Promise<void> }>();
	let registry = new Map<string, any>();
	const commands = new Map<string, any>();
	let posted: string[] = [];
	const allPosted: string[] = [];
	const rpcs = new Map<string, RpcHandlers>();
	const gets: string[] = [];
	let stopped = false, cleanup: ((() => Promise<void> | void) & { eventsHandled?(): Promise<void>; idle?(ms: number): Promise<void> }) | undefined;

	// Tool.Service state. Deviation: a transform runs once, when the plugin registers it; OpenCode replays transforms on
	// reload and config changes, which no test can observe through a registry keyed by name.
	const transform = (callback: (editor: any) => void) => {
		const tools = registry;
		const editor = {
			add: (tool: any) => {
				const id = effectiveName(tool);
				if (tool.options?.codemode === false && id === "execute")
					return void registrationErrors.push({ name: id, message: 'Tool name "execute" is reserved for CodeMode' });
				if ((typeof tool.input !== "object" && typeof tool.input !== "function") || tool.input === null)
					return void registrationErrors.push({ name: id, message: `Invalid tool definition ${id}: input must be a schema` });
				tools.set(id, { ...tool, id, options: tool.options && { ...tool.options } });
			},
		};
		callback(editor);
	};

	const encodeSession = (session: FakeSession) => ({
		id: session.id,
		...(session.parentID === undefined ? {} : { parentID: session.parentID }),
		time: { created: session.created, updated: session.created, ...(session.archived === undefined ? {} : { archived: session.archived }) },
		...(session.title === undefined ? {} : { title: session.title }),
		...(session.fork === undefined ? {} : { fork: session.fork }),
		location: { directory: session.location.directory },
	});

	const requireSession = (sessionID: string) => {
		const session = shared.sessions.get(sessionID);
		// The real host (OpenCode 2.2.7) rejects with an Error whose own keys are `_tag` and `sessionID`, `name` equals `_tag` and `message` is empty.
		if (!session) throw Object.assign(new Error(""), { name: "Session.NotFoundError", _tag: "Session.NotFoundError", sessionID });
		return session;
	};

	// host.ts `storage()`: one namespace per plugin id, hex-encoded, in a KV shared by every location.
	const namespace = `plugin:${plugin.id.split("").map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:`;
	const storage = {
		get: async (key: string) => {
			const value = shared.kv.get(namespace + key);
			return value === undefined ? undefined : JSON.parse(value);
		},
		set: async (key: string, value: Json) => void shared.kv.set(namespace + key, json(value)),
		remove: async (key: string) => void shared.kv.delete(namespace + key),
		scan: async (scan: { prefix: string; after?: string; limit?: number }) => {
			const limit = Number.isNaN(scan.limit) ? 100 : Math.min(Math.max(Math.floor(scan.limit ?? 100), 1), 1000);
			const rows = [...shared.kv.keys()]
				.filter((key) => key.startsWith(namespace + scan.prefix) && (scan.after === undefined || key > namespace + scan.after))
				.sort()
				.map((key) => ({ key: key.slice(namespace.length), value: JSON.parse(shared.kv.get(key)!) }));
			const entries = rows.slice(0, limit);
			return rows.length <= limit ? { entries } : { entries, next: entries[entries.length - 1]!.key };
		},
	};

	// Deviation: registering returns no dispose handle; no plugin of ours keeps one.
	const register = <T>(list: T[], item: T) => {
		list.push(item);
		return Promise.resolve();
	};

	const rpcRegister = async (definition: { id: string }, handlers: RpcHandlers) => {
		rpcs.set(definition.id, handlers);
		return { dispose: async () => void rpcs.delete(definition.id), events: { emit: async () => {} } };
	};

	const ctx = {
		app: options.version === null ? ({} as { version: string }) : { version: options.version ?? "2.2.7" },
		command: {
			// Like tools, a transform runs once, when the plugin registers it.
			transform: async (callback: (editor: any) => void) => callback({ add: (command: any) => void commands.set(command.name, command) }),
		},
		location: { directory, project: { id: "prj_fake", directory, canonical: directory } },
		options: options.options ?? {},
		rpc: { register: rpcRegister },
		storage,
		tool: {
			transform: async (callback: (editor: any) => void) => transform(callback),
			hook: (name: string, callback: (event: any) => any) => {
				if (name === "execute.before") return register(hooks.before, callback);
				if (name === "execute.after") return register(hooks.after, callback);
				throw new Error(`fake OpenCode host does not provide tool hook ${name}`);
			},
		},
		session: {
			hook: (name: string, callback: (event: any) => any) => {
				if (name !== "context") throw new Error(`fake OpenCode host does not provide session hook ${name}`);
				return register(hooks.context, callback);
			},
			get: async (input: { sessionID: string }) => {
				gets.push(input.sessionID);
				const session = shared.sessions.get(input.sessionID);
				const hold = session?.getHold?.();
				if (hold) await hold;
				if (session?.getFails) throw new Error("fake OpenCode host: session.get failed");
				return encodeSession(requireSession(input.sessionID));
			},
			// OpenCode runs the session on a synthetic message unless `resume` is false: a reply meant for the person must not.
			synthetic: async (input: { sessionID: string; text: string; description?: string; resume?: boolean }) => {
				if (input.resume !== false) throw new Error("synthetic message would resume the session (pass resume: false)");
				// The TUI draws only the description.
				if (input.description !== input.text) throw new Error("synthetic message would show no text in the TUI (pass it as the description too)");
				posted.push(input.text);
				allPosted.push(input.text);
			},
			// SessionDomain.context: the session's messages (SessionMessage.Info[]), the only message read the Promise ctx offers.
			context: async (input: { sessionID: string }) => clone(requireSession(input.sessionID).messages),
		},
		event: {
			// host.ts `event.subscribe`: only the requested types arrive; `types` omitted means every public event.
			// The abort signal ends the stream. No `server.connected` is injected: the host bus never sends it.
			subscribe: (subscribe?: { types?: readonly string[]; signal?: AbortSignal }) => ({
				[Symbol.asyncIterator]() {
					const queue: any[] = [], waiting: ((result: IteratorResult<any>) => void)[] = [], idleWaiters: (() => void)[] = [];
					let done = false;
					// Idle: the consumer has finished its earlier events and asked for the next one (or its stream ended).
					const isIdle = () => done || (waiting.length > 0 && queue.length === 0);
					const wakeIdle = () => { if (isIdle()) for (const wake of idleWaiters.splice(0)) wake(); };
					const end = () => {
						done = true;
						subscribers.delete(entry);
						for (const wake of waiting.splice(0)) wake({ value: undefined, done: true });
						wakeIdle();
					};
					const entry = {
						types: subscribe?.types?.length ? subscribe.types : undefined,
						push: (event: any) => {
							const wake = waiting.shift();
							if (wake) wake({ value: event, done: false });
							else queue.push(event);
						},
						end,
						idle: () => {
							if (isIdle()) return Promise.resolve();
							const { promise, resolve } = Promise.withResolvers<void>();
							idleWaiters.push(resolve);
							return promise;
						},
					};
					if (stopped || subscribe?.signal?.aborted) done = true;
					else {
						subscribers.add(entry);
						if (!options.ignoreAbort) subscribe?.signal?.addEventListener("abort", end, { once: true });
					}
					return {
						next: () => {
							if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
							if (done) return Promise.resolve({ value: undefined, done: true });
							const { promise, resolve } = Promise.withResolvers<IteratorResult<any>>();
							waiting.push(resolve);
							wakeIdle();
							return promise;
						},
						return: async () => (end(), { value: undefined, done: true }),
					};
				},
			}),
		},
	} satisfies Loose<Used>;

	// Domains the fake does not model fail loudly instead of returning undefined.
	const guarded = new Proxy(ctx as Record<PropertyKey, unknown>, {
		get: (target, key) => (key in target || typeof key === "symbol" || key === "then" || key === "toJSON" ? target[key] : unsupported(String(key))),
	}) as unknown as Plugin.Context;

	const nextID = (prefix: string) => `${prefix}_${String(shared.counter.next++).padStart(4, "0")}`;

	// Hooks run one after another on the same event object (hooks.ts `trigger`).
	const trigger = async (list: ((event: any) => any)[], event: any) => {
		for (const hook of [...list]) await hook(event);
		return event;
	};

	const run = async (sessionID: string, name: string, rawInput: unknown, opts: ToolCallOptions = {}): Promise<ToolCallResult> => {
		requireSession(sessionID);
		const id = nextID("call");
		const base = { sessionID, agent: "build", messageID: nextID("msg"), id };
		const before = { tool: name, ...base, input: clone(rawInput) as any };
		const fail = (error: { message: string }, input: unknown, executed: boolean): ToolCallResult =>
			({ status: "error", text: error.message, input, executed });

		// A throw in execute.before ends the call as an error: neither the tool nor execute.after runs (tool.ts `run`).
		try {
			await trigger(hooks.before, before);
		} catch (error) {
			return fail(toolError(error), before.input, false);
		}
		const input = before.input;
		const tool = opts.execute ? { execute: opts.execute } : registry.get(name);
		if (!tool) throw new Error(`fake OpenCode host has no tool ${name}: register it with a plugin or pass execute`);

		// Deviation: the registered input schema is not validated (OpenCode decodes and may fail with a Tool.Error).
		const toolContext = { ...base, signal: new AbortController().signal };
		let failure: { message: string; error?: unknown } | undefined, result: any;
		try {
			const value = (await tool.execute(clone(input), toolContext)) ?? {};
			// Deviation: a bare string return is accepted as content (the real API requires { content }).
			const raw = typeof value === "string" ? { content: value } : value;
			result = { ...("output" in raw ? { output: raw.output } : {}), content: normalizeContent(raw.content, raw.output), ...(raw.metadata === undefined ? {} : { metadata: raw.metadata }) };
		} catch (error) {
			failure = toolError(error);
		}

		// execute.after runs for both outcomes and may edit `result` or `error`. A throw in it is a defect in OpenCode
		// (`Effect.promise`); here the rejection propagates out of callTool.
		const after: any = failure ? { tool: name, ...base, input, status: "error", error: failure } : { tool: name, ...base, input, status: "completed", result };
		await trigger(hooks.after, after);
		if (after.status === "error") return fail(after.error, input, true);
		const text = normalizeContent(after.result.content, after.result.output).map((part) => part.text ?? "").join("\n");
		return { status: "completed", text, ...(after.result.metadata === undefined ? {} : { metadata: after.result.metadata }), input, executed: true };
	};

	const self: OpenCodeInstance = {
		ctx: guarded,
		posted: allPosted,
		async rpc(id, method, input, rpcOptions = {}) {
			const handler = rpcs.get(id)?.[method];
			if (!handler || rpcOptions.location?.directory !== directory) throw { type: "rpc.unavailable", message: `RPC is unavailable: ${id}` };
			const signal = rpcOptions.signal ?? new AbortController().signal;
			const aborted = new Promise<never>((_, reject) => {
				const stop = () => reject({ type: "rpc.aborted", message: "The RPC call was aborted" });
				if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
			});
			const answer = handler(clone(input), { signal, error: (type: string, message: string) => ({ type, message }) }).then(
				value => clone(value),
				error => { throw typeof error?.type === "string" ? error : { type: "rpc.internal", message: error instanceof Error ? error.message : String(error) }; });
			// The abort rejects first when the signal fires; the handler's own outcome is then dropped, as a client that stopped waiting drops it.
			answer.catch(() => {});
			return Promise.race([answer, aborted]);
		},
		sessions: shared.sessions,
		registrationErrors,
		gets,
		tools: () => new Map(registry),
		tool: (name: string) => registry.get(name),
		async command(name: string, sessionID: string, text = "") {
			const command = commands.get(name);
			if (!command) throw new Error(`fake OpenCode host has no command ${name}`);
			posted = [];
			await command.execute({ sessionID, prompt: { text }, delivery: "steer" });
			return posted;
		},
		createSession(input: CreateSessionInput = {}) {
			const session: FakeSession = {
				id: input.id ?? nextID("ses"),
				...(input.parentID === undefined ? {} : { parentID: input.parentID }),
				...(input.fork === undefined ? {} : { fork: input.fork }),
				...(input.title === undefined ? {} : { title: input.title }),
				location: { directory },
				messages: clone(input.messages ?? []),
				created: Date.now(),
			};
			shared.sessions.set(session.id, session);
			return session;
		},
		addMessage: (sessionID: string, message: any) => void requireSession(sessionID).messages.push({ id: nextID("msg"), ...clone(message) }),
		addAssistantText(sessionID: string, text: string) {
			self.addMessage(sessionID, assistantMessage(text));
		},
		callTool: run,
		async context(sessionID: string) {
			const session = requireSession(sessionID);
			const event: any = {
				sessionID,
				agent: "build",
				model: { providerID: "fake", id: "fake" },
				tools: {},
				options: {},
				system: [],
				messages: requestWindow(clone(session.messages)),
			};
			await trigger(hooks.context, event);
			// system parts are { type: "text", text }; bare strings are tolerated.
			return { system: event.system.map((part: any) => (typeof part === "string" ? part : part.text)) };
		},
		async emit(type: string, data: Record<string, unknown> = {}, created = Date.now()) {
			const event = { id: nextID("evt"), type, created, data: clone(data) };
			const receivers = [...subscribers].filter((subscriber) => !subscriber.types || subscriber.types.includes(type));
			for (const subscriber of receivers) subscriber.push(clone(event));
			// Resolves once every receiving consumer has asked for its next event (or its stream ended) and the plugin says it
			// has handled what it took, so a test can assert on what the plugin's handlers did. A plugin that never gets there
			// has a defect.
			const stuck = Symbol("stuck");
			const timer = Promise.withResolvers<typeof stuck>();
			const handle = setTimeout(() => timer.resolve(stuck), 10_000);
			const handled = Promise.all(receivers.map((subscriber) => subscriber.idle())).then(() => cleanup?.eventsHandled?.());
			const outcome = await Promise.race([handled, timer.promise]);
			clearTimeout(handle);
			if (outcome === stuck) throw new Error(`fake OpenCode host: the plugin did not finish handling ${type} within 10 s`);
			await cleanup?.idle?.(IDLE_MS);
		},
		async idle() { await cleanup?.idle?.(IDLE_MS); },
		async shutdown() {
			if (stopped) return;
			stopped = true;
			try {
				await cleanup?.();
			} finally {
				for (const subscriber of [...subscribers]) subscriber.end();
				hooks.before.length = hooks.after.length = hooks.context.length = 0;
				rpcs.clear();
				registry = new Map();
			}
		},
		async restart() {
			await self.shutdown();
			return start(options, shared);
		},
	};

	// setup may return a cleanup function (adapter.ts acquireRelease). A plugin whose consumer takes the next event before it has handled the last may give it an `eventsHandled()` that settles once the events emitted so far are handled; `emit` waits for it.
	if (options.nativeContext) hooks.context.push(async (event: any) => {
		event.system.push({ type: "text", text: "<kata_contract>\nKATA CONTRACT\n</kata_contract>\n\n<kata_inbox>\nLEAD INBOX\n</kata_inbox>" });
	});
	const result = await plugin.setup(guarded);
	if (typeof result === "function") cleanup = result as typeof cleanup;
	return self;
}

// The TUI context a plugin's TUI part gets (`@opencode/plugin/tui`), reduced to what plugins/opencode/src/tui.ts reads, and its answers scripted.
type UsedTui = {
	location: { directory: string } | undefined;
	keymap: Pick<TuiPlugin.Context["keymap"], "layer">;
	storage: Pick<TuiPlugin.Context["storage"], "memory" | "store">;
	data: { session: Pick<TuiPlugin.Context["data"]["session"], "get"> };
	client: Pick<TuiPlugin.Context["client"], "rpc">;
	ui: {
		dialog: Pick<TuiPlugin.Context["ui"]["dialog"], "alert" | "confirm">;
		router: Pick<TuiPlugin.Context["ui"]["router"], "current">;
	};
};

export interface OpenCodeTuiOptions {
	/** The route the TUI shows; default the home screen. */
	route?: { type: "home" } | { type: "session"; sessionID: string };
	/** `storage.memory`'s state, shared by every TUI context made with the same object (a reload gets a fresh context on the same store). */
	storage?: Record<string, object>;
	/** The answer of each `ui.dialog.confirm`; default declined. */
	confirm?: boolean | undefined;
	/** Rejections the next calls of a method get, in order, before any reaches the host. */
	rpcErrors?: Record<string, unknown[]>;
	/** `location` of the TUI; default the host's folder. `null`: the TUI reports none. */
	directory?: string | null;
	/** The folder `data.session.get` reports for a session (default: none reported, so the TUI's own location is used). */
	sessionDirectories?: Record<string, string>;
	/** The durable `storage.store` state (a decline survives a TUI restart): pass the same object to the next TUI. */
	durable?: Record<string, object>;
}

export interface FakeTui {
	/** What to give the plugin's `setup`. */
	readonly context: TuiPlugin.Context;
	/** The commands the plugin's keymap layers registered. */
	readonly commands: { id?: string; title?: string; group?: string; palette?: true; slash?: { name: string }; run: (input?: string) => unknown }[];
	readonly alerts: { title: string; message: string }[];
	readonly confirms: { title: string; message: string; label?: { confirm?: string; cancel?: string } }[];
	/** Every RPC call the plugin made, with the options it passed. */
	readonly rpcCalls: { id: string; method: string; input: unknown; options: unknown; /** The call has resolved or rejected. */ settled: boolean }[];
	/** Runs a command by id; returns once its `run` returned (the dialogs it opens settle later: wait with `until`). */
	run(id: string): void;
}

export function openCodeTui(host: OpenCodeInstance, options: OpenCodeTuiOptions = {}): FakeTui {
	const commands: FakeTui["commands"] = [];
	const alerts: FakeTui["alerts"] = [];
	const confirms: FakeTui["confirms"] = [];
	const rpcCalls: FakeTui["rpcCalls"] = [];
	const memory = options.storage ?? {};
	const errors = Object.fromEntries(Object.entries(options.rpcErrors ?? {}).map(([method, list]) => [method, [...list]]));
	const durable = options.durable ?? {};
	const directory = options.directory === null ? undefined : options.directory ?? host.ctx.location.directory;
	const context = {
		location: directory === undefined ? undefined : { directory },
		data: { session: { get: (sessionID: string) => options.sessionDirectories?.[sessionID] === undefined ? undefined : { id: sessionID, location: { directory: options.sessionDirectories[sessionID] } } } },
		keymap: { layer: (factory: () => { commands?: readonly unknown[] }) => void commands.push(...(factory().commands ?? []) as FakeTui["commands"]) },
		storage: {
			memory: (key: string, { initial }: { initial: object }) => {
				const store = (memory[key] ??= structuredClone(initial));
				return [store, (mutation: (draft: object) => void) => mutation(store)] as const;
			},
			store: (key: string, { initial }: { initial: object }) => {
				const store = (durable[key] ??= structuredClone(initial));
				return [store, async (mutation: (draft: object) => void) => mutation(store)] as const;
			},
		},
		client: {
			rpc: (definition: { id: string; methods: Record<string, unknown> }) => Object.fromEntries(Object.keys(definition.methods).map(method => [method, async (input: unknown, callOptions?: unknown) => {
				const entry = { id: definition.id, method, input, options: callOptions, settled: false };
				rpcCalls.push(entry);
				try {
					if (errors[method]?.length) throw errors[method].shift();
					return await host.rpc(definition.id, method, input, callOptions as Parameters<OpenCodeInstance["rpc"]>[3]);
				} finally { entry.settled = true; }
			}])),
		},
		ui: {
			dialog: {
				alert: async (alert: { title: string; message: string }) => void alerts.push({ ...alert }),
				confirm: async (confirm: FakeTui["confirms"][number]) => (confirms.push({ ...confirm, ...confirm.label ? { label: { ...confirm.label } } : {} }), options.confirm),
			},
			router: { current: () => options.route ?? { type: "home" } },
		},
	} satisfies Loose<UsedTui>;
	return {
		context: context as unknown as TuiPlugin.Context,
		commands, alerts, confirms, rpcCalls,
		run(id) {
			const command = commands.find(c => c.id === id);
			if (!command) throw new Error(`fake TUI has no command ${id}`);
			void command.run();
		},
	};
}

