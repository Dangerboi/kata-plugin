// The scripted provider of smoke-omp-attention.ts, loaded by pi and omp through a generated wrapper that supplies the host's
// stream class: the lead's first turn runs the attention driver in the host's bash tool, the child (ATTENTION_CHILD) and every later turn just answer.
import { registerSmokeProvider } from "./smoke-provider";

export function attentionProvider(api: unknown, Stream: new () => unknown) {
	registerSmokeProvider(api, Stream, (context: { messages: { role: string }[] }) =>
		!process.env.ATTENTION_CHILD && !context.messages.some(m => m.role === "assistant")
			? [{ tool: "bash", args: { command: `bun '${process.env.ATTENTION_DRIVER!.replaceAll("'", "'\\''")}'` } }]
			: ["done"], "probe", "dummy");
}
