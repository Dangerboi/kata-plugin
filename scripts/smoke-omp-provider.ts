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
import { SCENARIOS, type Prompt, type Request } from "./smoke-omp-scenarios";
import { linesIn, SMOKE_ENV } from "./smoke-records";
import { MODEL, PROVIDER, pickTurn, registerSmokeProvider } from "./smoke-provider";

type Sink = "record" | "prompts" | "tools";
const fileOf = (key: Sink) => process.env[SMOKE_ENV[key]];
const record = (key: Sink, value: unknown) => { const file = fileOf(key); if (file) appendFileSync(file, JSON.stringify(value) + "\n"); };

const textOf = (message: any): string => typeof message.content === "string" ? message.content
	: (message.content ?? []).map((part: any) => part.text ?? (part.type === "toolCall" ? JSON.stringify(part.arguments) : "")).join("\n");

export default function (pi: any) {
	const scenario = SCENARIOS.find(s => s.name === process.env[SMOKE_ENV.scenario]);
	if (!scenario) throw new Error(`Unknown ${SMOKE_ENV.scenario} ${process.env[SMOKE_ENV.scenario]}`);
	// Loaded after the plugin, so this sees the system prompt with the plugin's sections.
	pi.on("before_agent_start", (event: any, ctx: any) => {
		record("prompts", { agent: ctx?.agent?.id ?? "", system: [event.systemPrompt].flat().filter(Boolean).join("\n"), mainThread: isMainThread });
	});
	pi.on("tool_result", (event: any, ctx: any) => {
		record("tools", { agent: ctx?.agent?.id ?? "", tool: event.toolName, op: event.toolName === "todo" ? event.input?.op : undefined, isError: !!event.isError, mainThread: isMainThread });
	});
	registerSmokeProvider(pi, AssistantMessageEventStream, (context: any) => {
		const messages: { role: string; text: string }[] = (context.messages ?? []).map((m: { role: string }) => ({ role: m.role, text: textOf(m) }));
		const system = [context.systemPrompt].flat().filter(Boolean).join("\n");
		const { agent, blocks } = pickTurn(scenario.scripts, messages);
		const request: Request = { agent, system, users: messages.filter(m => m.role === "user").map(m => m.text), roles: messages.map(m => m.role), messages, results: messages.filter(m => m.role === "toolResult").map(m => m.text) };
		record("record", request);
		return blocks({ texts: messages.map(m => m.text), system, prompts: () => linesIn<Prompt>(fileOf("prompts")) });
	}, PROVIDER, MODEL);
}
