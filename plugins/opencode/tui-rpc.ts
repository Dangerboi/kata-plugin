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
			// `hook`: what Kata's hook supplies, when `problem` is `hook` (a missing hook, or one that writes attention only); `unknown` with no `problem`: the hook state could not be read, so nothing is known about it.
			output: object({ problem: { enum: ["run", "version", "daemon", "hook"] }, text: { type: "string" }, hook: { enum: ["none", "attention", "unknown"] } }, []),
		},
		// A failure of the TUI's own side of the launch check, for the server's diagnostics: the TUI has no sink of its own.
		report: { input: object({ message: { type: "string", maxLength: 2000 } }, ["message"]), output: object({}, []) },
		// `kata agent-hook install opencode`, on the machine the server runs on.
		installHook: { input: object({}, []), output: object({ ok: { type: "boolean" }, text: { type: "string" } }, ["ok", "text"]) },
	},
} as const;

export type LaunchProblem = "run" | "version" | "daemon" | "hook";
// What the methods answer; the definition's schemas are JSON Schema, which the types do not read.
export type StatusAnswer = { text: string };
export type CheckAnswer = { problem?: LaunchProblem; text?: string; hook?: "none" | "attention" | "unknown" };
export type InstallAnswer = { ok: boolean; text: string };

// Delays between retries of a call the server answered `rpc.unavailable` (a location's plugins may still be loading); the last repeats until the call's own signal fires.
export const RPC_RETRY_MS = [250, 750, 1500] as const;
