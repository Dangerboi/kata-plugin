// Scripted Anthropic Messages server, for a host whose model adapter speaks that format: the dsh smoke (scripts/smoke-dsh.ts), whose
// DeepSeek adapter sends `POST <base>/v1/messages` with SSE. The scripts, and how a request picks its agent's next turn, are those of
// scripts/smoke-provider.ts. A request without `tools` is an auxiliary call and gets a fixed answer.
import { serveModel, type Turn } from "./smoke-chat-provider";
import { answerOf, pickTurn, requestOf, type Message, type Request } from "./smoke-provider";

type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: string | Block[]; is_error?: boolean };
type MessagesRequest = { model: string; system?: string | Block[]; messages: { role: string; content: string | Block[] }[]; tools?: { name?: string }[] };

const textOf = (content: string | Block[] | undefined): string => typeof content === "string" ? content
	: (content ?? []).map(block => block.type === "tool_use" ? `${block.name}(${JSON.stringify(block.input)})` : block.type === "tool_result" ? textOf(block.content) : block.text ?? "").filter(Boolean).join("\n");

export async function startMessagesProvider(scripts: Record<string, Turn[]>): Promise<{ url: string; requests: Request[]; stop(): void }> {
	const requests: Request[] = [];
	let counter = 0;
	const { origin, stop } = await serveModel("/messages", (body: MessagesRequest) => {
		let blocks: ReturnType<typeof answerOf> = ["Kata smoke session"];
		if (body.tools?.length) {
			const names = new Map(body.messages.flatMap(m => typeof m.content === "string" ? [] : m.content.filter(b => b.type === "tool_use").map(b => [b.id, b.name ?? ""] as const)));
			// A tool's result is a block of a user message; it is kept apart, so that it is not taken for something the user said.
			const messages = body.messages.flatMap((m): Message[] => {
				const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
				const results = content.filter(b => b.type === "tool_result"), rest = textOf(content.filter(b => b.type !== "tool_result"));
				return [...results.map(b => ({ role: "tool", text: textOf(b.content), tool: names.get(b.tool_use_id) ?? "", error: !!b.is_error })), ...(rest ? [{ role: m.role, text: rest }] : [])];
			});
			const system = textOf(body.system), { agent, blocks: turn } = pickTurn(scripts, messages);
			requests.push(requestOf(agent, system, messages, body.tools.map(t => t.name ?? "")));
			blocks = answerOf(turn({ texts: messages.map(m => m.text), system }));
		}
		if (!blocks) return undefined;
		const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
		const content = blocks.map((block, index) => typeof block === "string"
			? event("content_block_start", { index, content_block: { type: "text", text: "" } }) + event("content_block_delta", { index, delta: { type: "text_delta", text: block } })
			: event("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_smoke_${++counter}`, name: block.tool, input: {} } }) + event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.args) } }))
			.map((block, index) => block + event("content_block_stop", { index }));
		return event("message_start", { message: { id: `msg_smoke_${++counter}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
			+ content.join("") + event("message_delta", { delta: { stop_reason: blocks.some(block => typeof block !== "string") ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } }) + event("message_stop", {});
	});
	return { url: origin, requests, stop };
}
