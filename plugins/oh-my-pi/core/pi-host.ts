// Generated from core/pi-host.ts; edit there.
import { mcpVerb } from "./mcp";
import type { ToolResult } from "./ref-learning";
import { transcriptEnv, type CoreEnvName, type Exec, type ExecResult, type Platform } from "./platform";
import type { KataCore } from "./core-api";

// What omp's and pi's adapters both build on: the two hosts take the same extension API, so their way of running Kata, finding a Kata MCP tool and starting a session is one.

// A call that carries an environment or stdin runs through `kata` (the host's own exec spawns with the environment it captured at startup and takes neither), any other through the host's.
// `base`: the environment every call of this instance carries beneath its own.
export function hostExec(
	run: (file: string, args: string[], options: { cwd: string; timeout: number }) => Promise<ExecResult>,
	kata: (file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string>; input?: string }) => Promise<ExecResult>,
	base?: () => Record<string, string>,
): Exec {
	return (file, args, { ctx: _ctx, env, ...options }) => {
		const extra = base ? { ...base(), ...env } : env;
		return (extra && Object.keys(extra).length) || options.input !== undefined ? kata(file, args, { ...options, env: extra }) : run(file, args, options);
	};
}

// The input schema the host lists for `tool`, for `mcp.route`: undefined for a tool the host does not list or a host without `getAllTools`, which leaves the name and input to decide.
export function listedSchema(host: { getAllTools?(): { name: string; parameters?: unknown }[] }, tool: string): unknown {
	const listed = typeof host.getAllTools === "function" ? host.getAllTools().find(one => one.name === tool) : undefined;
	return listed && (listed.parameters ?? null);
}

// A tool result as omp and pi report it, in the shape `tools.result` takes: their `bash` tool's call is a shell call, a Kata MCP tool's is that tool's.
export function toolResultOf(event: { toolName: string; input?: any; content?: unknown; isError?: boolean; details?: any; structuredContent?: unknown; result?: unknown }): ToolResult {
	const { input, toolName } = event;
	const call = toolName === "bash" && typeof input?.command === "string" ? { shell: { command: input.command as string, cwd: input.cwd, background: !!input.run_in_background } } : mcpVerb(toolName) ? { mcp: toolName, input } : {};
	return { ...call, content: event.content, isError: event.isError, details: event.details, structuredContent: event.structuredContent, result: event.result };
}

// Every later close from this process and what it spawns (the bash tool, delegates, harnesses launched from bash) then records this session.
export function exportTranscript(env: Platform["env"], agent: string, sessionId: string | undefined): void {
	if (!sessionId) return;
	for (const [name, value] of Object.entries(transcriptEnv(env, agent, sessionId))) env.set(name as CoreEnvName, value);
}

// The start of a main session: its transcript pair exported before the core starts, the startup notice (detached, so the start is not delayed) and the
// ticket offer after it. `startup` and `ui` are asked once the start is over, since what the start found decides them; `ui` is the host's editor, when it has one that may be offered tickets.
export async function startMain<T>(core: Pick<KataCore, "offerTickets"> & { session: Pick<KataCore["session"], "startupNotice"> }, ctx: any, options: {
	transcript(): void; start(): Promise<T>; startup(): boolean; ui(): Parameters<KataCore["offerTickets"]>[0] | undefined; debug(error: unknown): void;
}): Promise<T> {
	options.transcript();
	const started = await options.start();
	if (options.startup()) void core.session.startupNotice(ctx).catch(options.debug);
	const ui = options.ui();
	if (ui) core.offerTickets(ui);
	return started;
}
