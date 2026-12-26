// A fake dsh 0.2.3-alpha.4 host for the Cordis plugin in plugins/dsh. Shapes follow the published packages and a capture of
// what dsh hands a plugin in five `dsh headless` runs (todo_write, a failing bash, write and edit, one subagent, two at once):
//   @deepseek-ai/dsh-tools         `tools/pre-execute`, `tools/execute` and `tools/post-execute` waterfalls, `PreToolDecision`, `PostToolDecision`, `exec.definition`.
//                                  A call refused, or cancelled while it is prepared or dispatched, has no tool body run and still reaches `tools/post-execute`;
//                                  one cancelled before that, or whose `tools/pre-execute` or `tools/execute` listener throws, ends as an error with only `tools/result`
//   @deepseek-ai/dsh-agent         `agent/created` (awaited), `agent/pre-step` waterfall (`enter`/`reject`), `agent/turn-stopping`, `agent/disposed`
//   @deepseek-ai/dsh-subagent      `subagent/start` and `subagent/end` (`SubagentRunInfo`: no call id), the `subagent/catalog` session event
//   @deepseek-ai/dsh-subprocess    `spawn({argv, cwd, stdio, graceMs, signal, env})`, `handle.done`, collected output
//   @deepseek-ai/dsh-storage-domain `open(spec)`: every stored record is parsed with its table's schema; a closed domain refuses use
//   @deepseek-ai/dsh-system-prompt `section({name, order, text})`, text resolved per session at assembly
//   @deepseek-ai/dsh-commands      `register({name, description, input: {hint}, handler})`; a missing hint throws
// A spawned subagent's events come in the order the capture shows: `pre-execute` of the lead's `subagent` call, the child's
// `agent/created`, `subagent/start`, the catalog event on the lead's session, then `post-execute` of the call.
import { spawn } from "node:child_process";
import path from "node:path";
import type { Context, Events } from "@deepseek-ai/cordis";
import type { Agent as DshAgent, PreStepDecision, SessionStartSource } from "@deepseek-ai/dsh-agent";
import type { CommandDefinition, CommandInvocation } from "@deepseek-ai/dsh-commands";
import type { UserMessage } from "@deepseek-ai/dsh-llm";
import type { SessionOrigin } from "@deepseek-ai/dsh-session";
import type { DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import type { SubagentRunEndInfo, SubagentRunInfo } from "@deepseek-ai/dsh-subagent";
import type { SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess";
import type { PostToolDecision, PreToolDecision } from "@deepseek-ai/dsh-tools";

type Listener = (...args: any[]) => any;
// The agent the plugin reads: dsh's own `Agent` narrowed to the members it touches, with the session header the fake fills in.
type Agent = Pick<DshAgent, "id" | "steer" | "followup"> & { options: Record<string, unknown>; session: { id: string; header: { cwd: string; parentSession?: string; origin?: SessionOrigin; delegationDepth?: number } } };
type PreStepPayload = Parameters<Events["agent/pre-step"]>[0];

export interface ToolRun {
	denied?: string;
	// The model-visible text of the result after `tools/post-execute`.
	text: string;
	executed: boolean;
}

// What a tool returns in the fake: its value and text, or a failure.
type ToolOutcome = { value: unknown; text: string } | { error: string; info?: { name: string; code: string } };
export type ToolBody = (args: any) => ToolOutcome | Promise<ToolOutcome>;
// The result of a call that ended without one of the tool's own.
type Failure = { isError: true; error: { message: string; info?: { name: string; code: string } }; content: { type: string; text: string }[] };

// The packages brand their ids; the fake builds them from plain strings, and `satisfies` keeps every payload to dsh's own shape.
const brand = <T>(value: string) => value as unknown as T;
const SENSITIVE = /KEY|PASSWORD|SECRET|TOKEN/i;
let calls = 0;

export function dshHost(options: { config?: Record<string, unknown>; cwd: string; storage?: Map<string, Map<string, unknown>> }) {
	const listeners = new Map<string, Listener[]>();
	const disposers: (() => unknown)[] = [];
	const sections: { name: string; order: number; text: (context: { session?: { id: string } }) => string }[] = [];
	// Agents dsh no longer lists: `agents.list()` is the live ones.
	const gone = new Set<string>();
	const commands = new Map<string, CommandDefinition>();
	const storage = options.storage ?? new Map<string, Map<string, unknown>>();
	const agents = new Map<string, Agent>();
	// The names `ctx.tools.get` finds for every agent: a preset's tools, or `run_code` alone in dsh's program mode.
	let offered = ["todo_write", "bash", "subagent"];
	// The definition each tool name resolves to: one object until dsh loads the tool again.
	const definitions = new Map<string, object>();
	// Names that resolve to no definition: hidden from the agent, though the model may still call them.
	const hidden = new Set<string>();
	// The folder dsh moved a session to, by session id.
	const moved = new Map<string, string>();
	let listed = Promise.withResolvers<void>();
	const sessionEvents: { session: string; type: string; data: unknown }[] = [];
	// What the native todo tool recorded per agent: the `todo/write` events.
	const todoWrites = new Map<string, unknown[]>();
	const errors: unknown[] = [];
	const followups: { agent: string; message: UserMessage }[] = [];
	const steers: { agent: string; message: UserMessage }[] = [];
	let preDecision: "allow" | "ask" | "deny" = "allow";
	// What dsh's approval seam answers an `ask` decision with.
	let approval: "allowed" | "denied" = "allowed";
	// While set, dsh's approval seam has not answered an `ask` yet; `reached` resolves when a call first waits on it.
	let approvalHold: Promise<void> | undefined;
	let approvalReached = () => {};
	// What the process reports no one handled: dsh treats an orphaned rejection as a fatal load failure, so a plugin that leaks one
	// ends the user's turn. The listeners live from `start` to `shutdown`.
	const orphan = (reason: unknown) => { errors.push(reason); };

	const on = (name: string, listener: Listener) => { listeners.set(name, [...listeners.get(name) ?? [], listener]); };
	const emit = async (name: string, ...args: unknown[]) => { for (const listener of listeners.get(name) ?? []) await listener(...args); };
	// A waterfall: the first listener runs first and calls `next` for the rest; the last `next` gives the base value.
	const waterfall = <T>(name: string, args: unknown[], base: () => Promise<T>): Promise<T> => {
		const chain = listeners.get(name) ?? [];
		const run = (index: number): Promise<T> => index < chain.length ? Promise.resolve(chain[index](...args, () => run(index + 1))) : base();
		return run(0);
	};

	const subprocess = {
		spawn(spec: SubprocessSpawnSpec) {
			if (!Array.isArray(spec.argv) || typeof spec.cwd !== "string" || !(spec.graceMs > 0) || !spec.stdio) throw new Error("subprocess: the spawn spec must be fully specified");
			const env: Record<string, string> = {};
			for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !SENSITIVE.test(key) && !key.startsWith("DSH_")) env[key] = value;
			for (const [key, value] of Object.entries(spec.env ?? {})) if (value === undefined) delete env[key]; else env[key] = value;
			const out: Buffer[] = [], err: Buffer[] = [];
			const child = spawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd, env, stdio: [typeof spec.stdio.stdin === "object" ? "pipe" : "ignore", "pipe", "pipe"] as ["pipe" | "ignore", "pipe", "pipe"], signal: spec.signal });
			if (typeof spec.stdio.stdin === "object") { child.stdin!.on("error", () => {}); child.stdin!.end(spec.stdio.stdin.data); }
			child.stdout!.on("data", chunk => out.push(chunk));
			child.stderr!.on("data", chunk => err.push(chunk));
			const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve, reject) => {
				child.on("error", error => (error as NodeJS.ErrnoException).name === "AbortError" ? resolve({ exitCode: null, signal: "SIGTERM" }) : reject(error));
				child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
			});
			const reader = (chunks: Buffer[]) => ({ readFrom: (from: number) => ({ text: Buffer.concat(chunks).toString("utf8").slice(from), nextOffset: 0, lossy: false }) });
			return { done, collected: { stdout: reader(out), stderr: reader(err) } };
		},
	};

	const storageDomain = {
		async open(spec: DomainSpec) {
			if (!/^[a-z][a-z0-9_]*$/.test(spec.name) || !Number.isInteger(spec.version)) throw new Error("invalid domain spec");
			const tables = new Map<string, Map<string, unknown>>();
			for (const [table, tableSpec] of Object.entries(spec.tables)) {
				const key = `${spec.name}/${table}`;
				const stored = storage.get(key) ?? new Map<string, unknown>();
				storage.set(key, stored);
				for (const raw of stored.values()) tableSpec.valueSchema.parse(structuredClone(raw));
				tables.set(table, stored);
			}
			let closed = false;
			const check = () => { if (closed) throw new Error(`domain '${spec.name}' is closed`); };
			return {
				table(name: string) {
					const stored = tables.get(name)!;
					return {
						get: (id: string) => { check(); const value = stored.get(id); return value === undefined ? undefined : structuredClone(value); },
						keys: () => { check(); return stored.keys(); },
						put: async (id: string, value: unknown) => { check(); stored.set(id, structuredClone(value)); },
						delete: async (id: string) => { check(); return stored.delete(id); },
					};
				},
				async close() { closed = true; },
			};
		},
	};

	// The fiber tree dsh runs the plugin in: the plugin's fiber under the app's root. UNLOADING is cordis's state 5.
	const UNLOADING = 5;
	const root: { state: number; parent: { fiber: unknown } } = { state: 2, parent: { fiber: undefined } };
	root.parent.fiber = root;
	const fiber = { state: 2, parent: { fiber: root } };
	const ctx = {
		on,
		effect(fn: () => () => unknown) { disposers.push(fn()); },
		subprocess,
		storageDomain,
		systemPrompt: { section(section: any) { sections.push(section); return () => {}; } },
		commands: {
			register(definition: CommandDefinition) {
				if (typeof definition?.input?.hint !== "string") throw new Error(`command "${definition?.name}" needs input.hint`);
				commands.set(definition.name, definition);
				return () => commands.delete(definition.name);
			},
		},
		get: (service: string) => service === "workingDirectory" ? { get: (session: Agent["session"]) => moved.get(session.id) ?? session.header.cwd } : undefined,
		tools: { get: (name: string, scope?: { id: string }) => scope && agents.has(scope.id) && offered.includes(name) ? { name } : undefined },
		fiber,
		agents: { list: () => { listed.resolve(); return [...agents.values()].filter(live => !gone.has(live.id)); } },
	};

	// `origin`: a subagent's unless told; `none` is a fork of an older dsh, which names its source and has no origin (dsh stores its depth as 0).
	function agent(id: string, parent?: string, origin: SessionOrigin | "none" = "subagent"): Agent {
		const lineage = parent ? { parentSession: parent, ...(origin === "none" ? {} : { origin }), delegationDepth: origin === "subagent" ? 1 : 0 } : {};
		gone.delete(id);
		const made: Agent = { id: brand<DshAgent["id"]>(id), steer: message => { steers.push({ agent: id, message }); }, followup: message => { followups.push({ agent: id, message }); }, options: parent ? { subagentDepth: 1 } : {}, session: { id, header: { cwd: options.cwd, ...lineage } } };
		agents.set(id, made);
		return made;
	}
	const agentOf = (id: string) => { const found = agents.get(id); if (!found) throw new Error(`no agent ${id}`); return found; };

	// `target`: the machine dsh runs the call on, under the field name of its version. `cancel`: the caller's cancellation; aborted before the call, it never runs,
	// and aborted by its body, the call ends as an error.
	async function callTool(agentId: string, name: string, args: unknown, body?: ToolBody, target: { host?: unknown; environment?: unknown; cancel?: AbortController } = {}): Promise<ToolRun> {
		const { cancel = new AbortController(), ...machine } = target;
		const definition = hidden.has(name) ? undefined : definitions.get(name) ?? { name };
		if (definition) definitions.set(name, definition);
		const exec = { ...machine, callId: `call_${++calls}`, rootCallId: `call_${calls}`, name, definition, arguments: Object.freeze(structuredClone(args)), agent: agentOf(agentId), signal: cancel.signal };
		// The model's call is in the session log before any plugin sees it.
		await emit("session/event", { id: agentId }, { type: "tool/call", seq: sessionEvents.length, time: Date.now(), data: { callId: exec.callId, name } });
		const failure = (message: string, info?: { name: string; code: string }): Failure => ({ isError: true, error: { message, ...(info ? { info } : {}) }, content: [{ type: "text", text: message }] });
		const aborted = (code: string) => failure("The call was aborted.", { name: "AbortError", code });
		let executed = false;
		const dispatch = async () => {
			// A cancellation that lands while a `tools/execute` listener holds the call still stops the body.
			if (exec.signal.aborted) return aborted("ABORTED_BEFORE_DISPATCH");
			if (!definition) return failure(`Unknown tool: ${name}`, { name: "ToolNotFoundError", code: "UNKNOWN_TOOL" });
			executed = true;
			// A tool body that throws ends as an error result, which reaches `tools/post-execute` like any other.
			let ran: ToolOutcome;
			try { ran = await (body ?? defaultBody(agentId, name))(args); }
			catch (error) { ran = { error: error instanceof Error ? error.message : String(error) }; }
			if (exec.signal.aborted) return aborted("ABORTED");
			return "error" in ran ? failure(ran.error, ran.info) : { isError: false as const, value: ran.value, content: [{ type: "text", text: ran.text }] };
		};
		// A result that ends the call where it is: no `tools/post-execute`.
		const final = async (result: Failure): Promise<ToolRun> => {
			await emit("tools/result", exec, result);
			return { text: result.content[0].text, executed };
		};
		if (exec.signal.aborted) return final(aborted("ABORTED_BEFORE_DISPATCH"));
		let refused: string | undefined, result;
		try {
			const decision: PreToolDecision = await waterfall("tools/pre-execute", [exec], async () => (preDecision === "deny" ? { kind: "deny", reason: "dsh refused this call" } : { kind: preDecision }) satisfies PreToolDecision);
			if (decision.kind === "ask") { if (approvalHold) approvalReached(); await approvalHold; }
			refused = decision.kind === "deny" ? decision.reason : decision.kind === "ask" && approval === "denied" ? "The user denied this call." : undefined;
			result = refused !== undefined ? failure(refused)
				: exec.signal.aborted ? aborted("ABORTED_BEFORE_DISPATCH")
				: await waterfall("tools/execute", [exec], dispatch);
		} catch (error) {
			errors.push(error);
			return final(failure(error instanceof Error ? error.message : String(error)));
		}
		const post: any = await waterfall("tools/post-execute", [exec, result], async () => ({ kind: "accept" }) satisfies PostToolDecision);
		const content = post.kind === "accept" && post.content ? post.content : result.content;
		await emit("tools/result", exec, { ...result, content });
		return { ...(refused !== undefined ? { denied: refused } : {}), text: content.map((block: any) => block.text).join("\n"), executed };
	}

	// dsh's own tools as the capture shows their results.
	function defaultBody(agentId: string, name: string): ToolBody {
		if (name === "todo_write") return args => {
			const todos = args.todos.map((item: any) => ({ content: item.content.trim(), status: item.status }));
			todoWrites.set(agentId, [...todoWrites.get(agentId) ?? [], todos]);
			return { value: { todos }, text: `Updated todo list: ${todos.length} items.` };
		};
		if (name === "bash") return args => ({ value: { kind: "foreground", cwd: path.resolve(moved.get(agentId) ?? options.cwd, args.workdir ?? ""), exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: { text: "" }, stderr: { text: "" } }, text: "(no output)" });
		if (name === "send_message") return () => ({ value: { messageId: "m" }, text: "message delivered to agent lead" });
		return () => ({ value: {}, text: "ok" });
	}

	const host = {
		ctx, sections, commands, storage, todoWrites, errors, followups, steers,
		/** Resolves at the next `agents.list()` call: the plugin's teardown makes it right after it marks itself closed. */
		nextAgentsList(): Promise<void> { listed = Promise.withResolvers<void>(); return listed.promise; },
		setPreDecision(value: "allow" | "ask" | "deny") { preDecision = value; },
		setApproval(value: "allowed" | "denied") { approval = value; },
		/** Holds the answer of the approval seam until `release` is called; `reached` resolves once a call waits for it. */
		holdApproval(): { release(): void; reached: Promise<void> } {
			const reached = new Promise<void>(resolve => { approvalReached = resolve; });
			let release!: () => void;
			approvalHold = new Promise<void>(resolve => { release = () => { approvalHold = undefined; resolve(); }; });
			return { release, reached };
		},
		/** A session that is live in dsh before the plugin loads: no `agent/created` reaches the plugin for it. */
		live(id: string, parent?: string, origin?: SessionOrigin | "none") { agent(id, parent, origin); },
		/** dsh moves a session to another folder; its header keeps the first one. */
		moveTo(id: string, folder: string) { moved.set(id, folder); },
		/** The tools dsh offers its agents from now on. */
		offers(...names: string[]) { offered = names; },
		/** dsh loads a tool again (an edit of its plugin's config): its calls resolve to another definition. */
		reloadTool(name: string) { definitions.delete(name); },
		/** A plugin hides a tool from the agents (`tools.restrict`), or shows it again: the same definition comes back. */
		hideTool(name: string, hide = true) { if (hide) hidden.add(name); else hidden.delete(name); },
		async start(plugin: { apply(ctx: Context, config: Record<string, unknown> | undefined): unknown }) {
			process.on("unhandledRejection", orphan);
			process.on("uncaughtException", orphan);
			await plugin.apply(ctx as unknown as Context, options.config ?? {});
		},
		/** A lead session starts (`agent/created`, awaited before its first turn). */
		async createLead(id: string, source: SessionStartSource = "startup") { await emit("agent/created", { agent: agent(id), source }); },
		/** A session made from `parent`: one that takes its place after a rewind, a side conversation, or a fork of an older dsh. */
		async createFrom(id: string, parent: string, origin: "rewind" | "side" | "none", source: SessionStartSource = "startup") { await emit("agent/created", { agent: agent(id, parent, origin), source }); },
		/** The system-prompt text dsh assembles for a session from the registered sections. */
		system: (sessionId: string) => [...sections].sort((a, b) => a.order - b.order).map(section => section.text({ session: { id: sessionId } })).filter(Boolean).join("\n\n"),
		/** One proposed step; returns the messages that enter it. */
		/** `admit: false`: dsh drops the step after the plugins' hooks, so its messages never reach the session log. */
		async step(agentId: string, step = 1, turn = 1, admit = true): Promise<string[]> {
			const decision: any = await waterfall("agent/pre-step", [{ agent: agentOf(agentId), messages: [], turn, step, signal: new AbortController().signal } satisfies Omit<PreStepPayload, "agent" | "modelSelection"> & { agent: Agent }], async () => ({ kind: "enter", messages: [] }) satisfies PreStepDecision);
			const entered: UserMessage[] = decision.kind === "enter" ? decision.messages : [];
			if (admit) for (const message of entered) await emit("session/event", { id: agentId }, { type: "user/message", seq: sessionEvents.length, time: Date.now(), data: message });
			return entered.map(message => message.content.map(block => "text" in block ? block.text : "").join(""));
		},
		callTool,
		/** The lead's `subagent` call, in the capture's order. Returns the child's id, or the refusal. */
		async spawnSubagent(leadId: string, args: { prompt: string; description: string; name?: string }, childId = `child-${++calls}`): Promise<{ childId?: string; denied?: string }> {
			const childName = args.name ?? "agent-1";
			const run = await callTool(leadId, "subagent", args, async () => {
				await host.childStarts(leadId, childId, childName);
				return { value: { kind: "activation", name: args.name ?? "agent-1" }, text: `started subagent ${args.name ?? "agent-1"}` };
			});
			return run.denied ? { denied: run.denied } : { childId };
		},
		/** What dsh emits between a `subagent` call's pre-execute and its post-execute; call it from a tool body. */
		async childStarts(leadId: string, childId: string, childName: string, local = true) {
			await emit("agent/created", { agent: agent(childId, leadId), source: "startup" });
			await emit("subagent/start", { runId: brand<SubagentRunInfo["runId"]>(`run-${childId}`), provider: "spawn", parentSessionId: brand<SubagentRunInfo["parentSessionId"]>(leadId), id: brand<SubagentRunInfo["id"]>(childId), local } satisfies SubagentRunInfo);
			const event = { type: "subagent/catalog", seq: sessionEvents.length, time: Date.now(), data: { version: 3, childId, childCreatedAt: Date.now(), mode: "continuable", label: childName, name: childName } };
			sessionEvents.push({ session: leadId, type: event.type, data: event.data });
			await emit("session/event", { id: leadId }, event);
		},
		/** dsh starts an existing child again for a message of the lead: `subagent/start` with no spawn call and no catalog event. */
		async continueChild(leadId: string, childId: string) {
			await emit("agent/created", { agent: agent(childId, leadId), source: "resume" });
			await emit("subagent/start", { runId: brand<SubagentRunInfo["runId"]>(`run-${childId}-again`), provider: "spawn", parentSessionId: brand<SubagentRunInfo["parentSessionId"]>(leadId), id: brand<SubagentRunInfo["id"]>(childId), local: true } satisfies SubagentRunInfo);
		},
		async endSubagent(leadId: string, childId: string, stopReason: SubagentRunEndInfo["stopReason"], text?: string) {
			await emit("subagent/end", { runId: brand<SubagentRunInfo["runId"]>(`run-${childId}`), provider: "spawn", parentSessionId: brand<SubagentRunInfo["parentSessionId"]>(leadId), id: brand<SubagentRunInfo["id"]>(childId), local: true, stopReason, ...(text ? { lastAssistantMessage: [{ type: "text", text }] } : {}) } satisfies SubagentRunEndInfo);
		},
		/** dsh compacted the session's history: the `compaction/end` event its compaction appends, with `error` when the compaction failed. */
		async compact(sessionId: string, error?: unknown) { await emit("session/event", { id: sessionId }, { type: "compaction/end", seq: sessionEvents.length, time: Date.now(), data: { compactionId: "c", ...(error === undefined ? {} : { error }) } }); },
		/** dsh appends the model's answer to the session. */
		async says(agentId: string, text: string) { await emit("session/event", { id: agentId }, { type: "assistant/message", seq: sessionEvents.length, time: Date.now(), data: { turn: 1, step: 1, message: { role: "assistant", content: [{ type: "text", text }] } } }); },
		async turnStopping(agentId: string) { await emit("agent/turn-stopping", { agent: agentOf(agentId), turn: 1, signal: new AbortController().signal }); },
		/** `agent/disposed` is not awaited by dsh; the plugin's own teardown is. */
		dispose(agentId: string) { gone.add(agentId); void emit("agent/disposed", { agent: agentOf(agentId) }).catch(error => errors.push(error)); },
		async runCommand(agentId: string, name: string, rawInput: string) {
			const command = commands.get(name)!;
			return command.handler({ commandId: brand<CommandInvocation["commandId"]>("c"), agent: agentOf(agentId) as unknown as DshAgent, rawInput, attachments: [], signal: new AbortController().signal } satisfies CommandInvocation);
		},
		/** dsh exits: the app's root fiber unloads, its children in parallel, and agents are still listed when the plugin's teardown runs. */
		async shutdown() {
			root.state = UNLOADING;
			await host.reload();
		},
		/** The plugin is unloaded and loaded again while dsh keeps its agents running: only its own fiber unloads. */
		async reload() {
			fiber.state = UNLOADING;
			// cordis drops a fiber's listeners within a microtask of its unloading: what dsh emits from here on reaches no instance of the plugin.
			await Promise.resolve();
			listeners.clear();
			for (const dispose of disposers.splice(0).reverse()) await dispose();
			// A rejection the teardown leaves unhandled is reported by the process after the microtasks drain: the listeners outlive the disposers by one timer turn.
			await new Promise(resolve => setTimeout(resolve, 0));
			process.off("unhandledRejection", orphan);
			process.off("uncaughtException", orphan);
		},
	};
	return host;
}

export type DshHost = ReturnType<typeof dshHost>;

/** What the fake storage holds of the plugin's saved sessions (the plugin's `leads` table). */
export const savedLeads = (storage: Map<string, Map<string, unknown>>): Map<string, unknown> => storage.get("kata_dsh/leads") ?? new Map();
