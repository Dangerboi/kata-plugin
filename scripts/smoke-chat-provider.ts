// Scripted OpenAI-compatible chat-completions server, shared by the hosts that talk to a provider over HTTP: the OpenCode
// smoke (scripts/smoke-opencode.ts), the Hermes smoke and the Hermes capture. A host sends `POST /v1/chat/completions` with
// `stream: true` (SSE, `stream_options.include_usage`). Requests without `tools` are auxiliary calls (a session title) and
// get a fixed answer. Every other request belongs to an agent and gets that agent's next scripted turn (`pickTurn`; an
// OpenCode subagent's first message is its subagent preamble followed by its prompt), so the server keeps no per-conversation state.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { answerOf, pickTurn, requestOf, type Message, type Request, type SmokeContext, type SmokeTurn } from "./smoke-provider";

export type Turn = SmokeTurn<SmokeContext>;
type ChatMessage = { role: string; tool_call_id?: string; content?: string | { text?: string }[]; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] };
type ChatRequest = { model: string; messages?: ChatMessage[]; tools?: { function?: { name?: string } }[] };

const TITLE = "Kata smoke session";

const textOf = (message: ChatMessage): string => {
	const content = typeof message.content === "string" ? message.content
		: Array.isArray(message.content) ? message.content.map(part => part.text ?? "").join("\n") : "";
	const calls = (message.tool_calls ?? []).map(call => `${call.function?.name}(${call.function?.arguments})`);
	return [content, ...calls].filter(Boolean).join("\n");
};

/** A local server for one model endpoint: `answer` turns a request's body into its SSE stream, or into undefined to never answer (`{ hang: true }`: the call stays pending until the run is killed). */
export async function serveModel(endpoint: string, answer: (body: any) => string | undefined): Promise<{ origin: string; stop(): void }> {
	const reply = async (req: IncomingMessage, res: ServerResponse) => {
		try {
			if (!new URL(req.url ?? "", "http://localhost").pathname.endsWith(endpoint)) { res.writeHead(404).end("not found"); return; }
			req.setEncoding("utf8");
			let body = "";
			for await (const chunk of req) body += chunk;
			const stream = answer(JSON.parse(body));
			if (stream === undefined) return;
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }).end(stream);
		} catch (error) {
			res.writeHead(500).end(String(error));
		}
	};
	const server = createServer((req, res) => void reply(req, res));
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop() { server.closeAllConnections(); server.close(); } };
}

type Provider = { url: string; requests: Request[]; stop(): void };

export async function startProvider(scripts: Record<string, Turn[]>): Promise<Provider> {
	const requests: Request[] = [];
	let counter = 0;
	const answer = (body: ChatRequest): unknown[] | undefined => {
		const base = { id: `chatcmpl-smoke-${++counter}`, object: "chat.completion.chunk", created: 0, model: body.model };
		const delta = (d: unknown, finish: string | null = null) => ({ ...base, choices: [{ index: 0, delta: d, finish_reason: finish }] });
		const usage = { ...base, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
		if (!body.tools?.length) return [delta({ role: "assistant", content: "" }), delta({ content: TITLE }), delta({}, "stop"), usage];

		const names = new Map((body.messages ?? []).flatMap(m => (m.tool_calls ?? []).map(c => [c.id, c.function?.name ?? ""] as const)));
		// A tool-role message answers a call by `tool_call_id`; OpenCode marks a tool that threw as `{"error":{"type":"tool.execution",…}}`.
		const messages: Message[] = (body.messages ?? []).map(m => {
			const text = textOf(m);
			if (m.role !== "tool") return { role: m.role, text };
			let error = false;
			try { error = JSON.parse(text)?.error?.type === "tool.execution"; } catch {}
			return { role: m.role, text, tool: names.get(m.tool_call_id) ?? "", error };
		});
		const system = messages.filter(m => m.role === "system").map(m => m.text).join("\n");
		const { agent, blocks } = pickTurn(scripts, messages);
		requests.push(requestOf(agent, system, messages, body.tools.map(t => t.function?.name ?? "")));
		const turn = answerOf(blocks({ texts: messages.map(m => m.text), system }));
		if (!turn) return undefined;
		const chunks: unknown[] = [delta({ role: "assistant", content: "" })];
		let tools = 0;
		for (const block of turn) {
			if (typeof block === "string") chunks.push(delta({ content: block }));
			else chunks.push(delta({ tool_calls: [{ index: tools++, id: `call_smoke_${++counter}`, type: "function", function: { name: block.tool, arguments: JSON.stringify(block.args) } }] }));
		}
		return [...chunks, delta({}, tools ? "tool_calls" : "stop"), usage];
	};
	const { origin, stop } = await serveModel("/chat/completions", (body: ChatRequest) => {
		const chunks = answer(body);
		return chunks && chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
	});
	return { url: `${origin}/v1`, requests, stop };
}
