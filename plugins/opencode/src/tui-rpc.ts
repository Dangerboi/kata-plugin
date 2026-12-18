// The server plugin's RPC, called by the TUI part (tui.ts). Shared by both and imports nothing, so the TUI loads no more than it needs.
// The TUI never runs Kata: the server has the plugin options, the executable and the machine the sessions run on.

const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false }) as const;

// `unclear`: the `contract` option is on and whether Kata's adapter supplies the contract cannot be told, so the plugin supplies none.
const LAUNCH_PROBLEMS = ["run", "version", "daemon", "hook", "unclear"] as const;
const HOOK_STATES = ["none", "attention", "unknown"] as const;
type LaunchProblem = (typeof LAUNCH_PROBLEMS)[number];
type HookState = (typeof HOOK_STATES)[number];

// What the methods answer; the definition's schemas below are JSON Schema, which the types do not read.
export type StatusAnswer = { text: string };
export type CheckAnswer = { problem?: LaunchProblem; text?: string; hook?: HookState };
export type InstallAnswer = { text: string };

// The text of an install that failed, on the server (Kata refused) and in the TUI (the call itself failed).
export const installFailed = (detail: string) => `Could not install the hook: ${detail}`;

export const KATA_RPC = {
	id: "kata",
	// OpenCode refuses a definition without `events`.
	events: {},
	methods: {
		status: { input: object({ sessionID: { type: "string" } }, ["sessionID"]), output: object({ text: { type: "string" } }, ["text"]) },
		// The launch check: what keeps Kata from serving this folder's sessions, if anything. `text` is the notice without its pointer to `/kata:status`.
		check: {
			input: object({}, []),
			// `hook`: what Kata's hook supplies, when `problem` is `hook` (a missing hook, or one that writes attention only); `unknown` with no `problem`: the hook state could not be read, so nothing is known about it.
			output: object({ problem: { enum: LAUNCH_PROBLEMS }, text: { type: "string" }, hook: { enum: HOOK_STATES } }, []),
		},
		// A failure of the TUI's own side of the launch check, for the server's diagnostics: the TUI has no sink of its own.
		report: { input: object({ message: { type: "string", maxLength: 2000 } }, ["message"]), output: object({}, []) },
		// `kata agent-hook install opencode`, on the machine the server runs on.
		installHook: { input: object({}, []), output: object({ text: { type: "string" } }, ["text"]) },
	},
} as const;
