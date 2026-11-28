import type { EngineInterface } from "claude-code";
import { coreSetting, CORE_ENV, resolveCoreSetting, switchValue, type CoreEnvName } from "../core/platform";

// The host's name: the core's namespace (what it writes to Kata and to the saved entries) and the agent a close's transcript is for.
export const NAMESPACE = "claude";

// What the adapter reads from the host: plugin options first (plugin.json userConfig), then the environment.
// `$.env.get` takes literal names only, so every variable the core or the adapter reads is spelled out here once; the
// values are read when the runtime starts and live in an in-memory map the core's Platform reads synchronously.
export async function readEnv($: EngineInterface): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	const note = (name: string, value: string | undefined) => {
		if (value !== undefined && value !== "") found.set(name, value);
	};
	const core: Record<CoreEnvName, string | undefined> = {
		KATA_REF: await $.env.get("KATA_REF"),
		KATA_TEAMMATE: await $.env.get("KATA_TEAMMATE"),
		KATA_AUTHOR: await $.env.get("KATA_AUTHOR"),
		USER: await $.env.get("USER"),
		KATA_DEFAULT_PROJECT: await $.env.get("KATA_DEFAULT_PROJECT"),
		KATA_INBOX_USER: await $.env.get("KATA_INBOX_USER"),
		KATA_INBOX_POLL_SECONDS: await $.env.get("KATA_INBOX_POLL_SECONDS"),
		KATA_HOME: await $.env.get("KATA_HOME"),
		KATA_ATTENTION_HOST: await $.env.get("KATA_ATTENTION_HOST"),
		KATA_CLOSE_TRANSCRIPT_ENABLED: await $.env.get("KATA_CLOSE_TRANSCRIPT_ENABLED"),
		KATA_REF_GUARD: await $.env.get("KATA_REF_GUARD"),
		KATA_CONTRACT_SOURCE: await $.env.get("KATA_CONTRACT_SOURCE")
	};
	for (const name of CORE_ENV) {
		// An empty close switch is kept: Kata reads it as "let the config decide", which the plugin must pass through.
		if (name === "KATA_CLOSE_TRANSCRIPT_ENABLED" && core[name] !== undefined) found.set(name, core[name]);
		else note(name, core[name]);
	}
	note("HOME", await $.env.get("HOME"));
	note("KATA_CLAUDE_EXECUTABLE", await $.env.get("KATA_CLAUDE_EXECUTABLE"));
	note("KATA_CLAUDE_DEBUG", await $.env.get("KATA_CLAUDE_DEBUG"));
	note("KATA_CLAUDE_LIVE_INBOX", await $.env.get("KATA_CLAUDE_LIVE_INBOX"));
	return found;
}

export interface Settings {
	executable: string;
	debugFile?: string;
	// Whether the plugin adds the contract and inbox sections to prompts (the `contract` option): `kata agent-hook install claude` owns them otherwise.
	context: boolean;
	// With the contract and the live inbox both off, Kata's agent hook reads the inbox into each prompt, unfiltered.
	nativeInbox: boolean;
	liveInbox: boolean;
	// The core's lookup for its settings (`CORE_SETTINGS`), from the options plugin.json declares (`refGuard`, `contractSource`):
	// a text option wins over the variable, a switch option only turns the setting off; anything else is left to the core's environment.
	env(name: string): string | undefined;
}

export const EXECUTABLE_VARS = ["KATA_CLAUDE_EXECUTABLE"];

export function resolveSettings(options: Record<string, unknown> | undefined, env: Map<string, string>): Settings {
	const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
	const context = options?.contract === true;
	const liveInbox = options?.liveInbox !== false && switchValue(env.get("KATA_CLAUDE_LIVE_INBOX")) !== false;
	return {
		executable: text(options?.kataExecutable) ?? env.get("KATA_CLAUDE_EXECUTABLE") ?? "kata",
		debugFile: text(options?.debugFile) ?? env.get("KATA_CLAUDE_DEBUG"),
		context,
		nativeInbox: !context && !liveInbox,
		liveInbox,
		env: name => {
			const setting = coreSetting(name);
			if (!setting) return undefined;
			const value = options?.[setting.option];
			const found = resolveCoreSetting(setting, setting.kind === "text" ? text(value) : value);
			return setting.kind === "switch" && found !== "off" ? undefined : found;
		}
	};
}
