// The scripted provider of smoke-omp-attention.ts, loaded by pi and omp through a generated wrapper that supplies the host's
// stream class: the lead's first turn runs the attention driver in the host's bash tool, the child (`ATTENTION_ENV.child`) and every later turn just answer.
import { registerSmokeProvider } from "./smoke-provider";

// The model the provider registers (`<provider>/<model>`) and the pi flags every run of it takes; the smoke and its driver build their command lines from these.
export const ATTENTION_PROVIDER = "probe", ATTENTION_MODEL = "dummy";
export const ATTENTION_MODEL_ID = `${ATTENTION_PROVIDER}/${ATTENTION_MODEL}`;
// The environment variables the smoke hands its driver and the host processes (`ATTENTION_ENV.providerFile` holds the path of the provider wrapper, not `ATTENTION_PROVIDER`'s id).
export const ATTENTION_ENV = {
	driver: "ATTENTION_DRIVER", pi: "ATTENTION_PI", native: "ATTENTION_NATIVE", providerFile: "ATTENTION_PROVIDER_FILE", results: "ATTENTION_RESULTS",
	childAgent: "ATTENTION_CHILD_AGENT", otherRef: "ATTENTION_OTHER_REF", host: "ATTENTION_HOST", child: "ATTENTION_CHILD",
} as const;
export const PI_FLAGS = ["--no-extensions", "--no-skills", "--no-prompt-templates", "--no-session"];

export function attentionProvider(api: unknown, Stream: new () => unknown) {
	registerSmokeProvider(api, Stream, (context: { messages: { role: string }[] }) =>
		!process.env[ATTENTION_ENV.child] && !context.messages.some(m => m.role === "assistant")
			? [{ tool: "bash", args: { command: `bun '${process.env[ATTENTION_ENV.driver]!.replaceAll("'", "'\\''")}'` } }]
			: ["done"], ATTENTION_PROVIDER, ATTENTION_MODEL);
}
