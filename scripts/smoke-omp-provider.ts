// Smoke-only omp extension: registers a scripted model provider. Each model call
// answers with the next scripted turn of the agent it belongs to (`pickTurn`), so
// the provider keeps no state of its own. It also records each agent's system
// prompt as the plugin left it and each finished tool call, from the thread the
// agent runs on, in live runs too.
import { appendFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
// omp resolves its own packages for the extensions it loads; the repo does not install this one.
// @ts-expect-error
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai";
import { REMOTE_COMMIT, SCENARIOS, type Prompt } from "./smoke-omp-scenarios";
import { linesIn, SMOKE_ENV } from "./smoke-records";
import { MODEL, PROVIDER, pickTurn, registerSmokeProvider, requestOf, type Message } from "./smoke-provider";

type Sink = "record" | "prompts" | "tools";
const fileOf = (key: Sink) => process.env[SMOKE_ENV[key]];
const record = (key: Sink, value: unknown) => { const file = fileOf(key); if (file) appendFileSync(file, JSON.stringify(value) + "\n"); };

const textOf = (message: any): string => typeof message.content === "string" ? message.content
	: (message.content ?? []).map((part: any) => part.text ?? (part.type === "toolCall" ? JSON.stringify(part.arguments) : "")).join("\n");

// Set when a session shuts down for a `/reload`, read by the instance omp loads next: the state outlives the module.
const RELOADING = Symbol.for("kata-smoke:reloading");

export default async function (pi: any) {
	const scenario = SCENARIOS.find(s => s.name === process.env[SMOKE_ENV.scenario]);
	if (!scenario) throw new Error(`Unknown ${SMOKE_ENV.scenario} ${process.env[SMOKE_ENV.scenario]}`);
	const runtime = globalThis as { [RELOADING]?: boolean };
	// Loaded after the plugin, so this sees the system prompt with the plugin's sections.
	pi.on("before_agent_start", (event: any, ctx: any) => {
		record("prompts", { agent: ctx?.agent?.id ?? "", system: [event.systemPrompt].flat().filter(Boolean).join("\n"), mainThread: isMainThread });
	});
	pi.on("tool_result", (event: any, ctx: any) => {
		record("tools", { agent: ctx?.agent?.id ?? "", tool: event.toolName, op: event.toolName === "todo" ? event.input?.op : undefined, isError: !!event.isError, mainThread: isMainThread });
	});
	registerSmokeProvider(pi, AssistantMessageEventStream, (context: any) => {
		const messages: Message[] = (context.messages ?? []).map((m: any) => ({ role: m.role, text: textOf(m), ...(m.role === "toolResult" ? { tool: m.toolName ?? "", error: !!m.isError } : {}) }));
		const system = [context.systemPrompt].flat().filter(Boolean).join("\n");
		const { agent, blocks } = pickTurn(scenario.scripts, messages);
		record("record", requestOf(agent, system, messages));
		return blocks({ texts: messages.map(m => m.text), system, prompts: () => linesIn<Prompt>(fileOf("prompts")) });
	}, PROVIDER, MODEL);
	if (scenario.remoteTool) pi.registerTool({
		name: "smoke_remote", label: "Remote job", description: "Start a job on another host", approval: "read",
		parameters: { type: "object", properties: { name: { type: "string" }, task: { type: "string" } }, required: ["name", "task"] },
		async execute(_id: string, { name, task }: { name: string; task: string }, _signal: unknown, _update: unknown, ctx: any) {
			const jobId = `sub_${name}`, job = { jobId, machine: "win" }, ended = Promise.withResolvers<void>();
			// As omp-supervisor's `runAgent`: `started` first thing in the run, `ended` before the run returns.
			await ctx.startAgent({ name, agent: "supervisor", description: `Remote job ${jobId} on win`, task }, async ({ id, append }: { id: string; append(messages: unknown[]): void }) => {
				pi.events.emit("supervisor:job", { state: "started", agentId: id, ...job, task });
				await Bun.sleep(50);
				append([{ role: "assistant", content: [{ type: "text", text: "Done on the other host." }], timestamp: Date.now() }]);
				pi.events.emit("supervisor:job", { state: "ended", agentId: id, ...job, status: "done", work: { state: "landed", commit: REMOTE_COMMIT, branch: "main", verified: true } });
				ended.resolve();
				return "Done on the other host.";
			});
			await ended.promise;
			// The next todo result is to find the job settled.
			await Bun.sleep(3_000);
			return { content: [{ type: "text", text: `${name} ran on win.` }] };
		},
	});
	if (!scenario.reloadGap) return;
	pi.on("session_shutdown", (event: any) => { if (event.reason === "reload") runtime[RELOADING] = true; });
	if (!runtime[RELOADING]) return;
	runtime[RELOADING] = false;
	await scenario.reloadGap(pi.events);
}
