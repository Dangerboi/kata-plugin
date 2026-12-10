// The server plugin's RPC, called by the TUI part (tui.ts). Shared by both and imports nothing, so the TUI loads no more than it needs.
// The TUI never runs Kata: the server has the plugin options, the executable and the machine the sessions run on.

const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false }) as const;

export const KATA_RPC = {
	id: "kata",
	// OpenCode refuses a definition without `events`.
	events: {},
	methods: {
		// `/kata status` for one session.
		status: { input: object({ sessionID: { type: "string" } }, ["sessionID"]), output: object({ text: { type: "string" } }, ["text"]) },
		// The launch check: what keeps Kata from serving this folder's sessions, if anything. `text` is the notice without its pointer to `/kata:status`.
		check: {
			input: object({}, []),
			output: object({ problem: { enum: ["run", "version", "daemon", "hook"] }, text: { type: "string" } }, []),
		},
		// `kata agent-hook install opencode`, on the machine the server runs on.
		installHook: { input: object({}, []), output: object({ ok: { type: "boolean" }, text: { type: "string" } }, ["ok", "text"]) },
	},
} as const;

export type LaunchProblem = "run" | "version" | "daemon" | "hook";
// What the methods answer; the definition's schemas are JSON Schema, which the types do not read.
export type StatusAnswer = { text: string };
export type CheckAnswer = { problem?: LaunchProblem; text?: string };
export type InstallAnswer = { ok: boolean; text: string };

// Delays before each retry of a call the server answered `rpc.unavailable`: a location's plugins may still be loading.
export const RPC_RETRY_MS = [250, 750, 1500] as const;
