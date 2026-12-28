import type { EngineInterface } from "claude-code";
import { CORE_ENV, type CoreEnvName } from "../core/platform";
import { hostSettings, readSetting, settingByName, type HostId, type HostSettings } from "../core/settings";

// The host's name: the core's namespace (what it writes to Kata and to the saved entries) and the agent a close's transcript is for.
export const NAMESPACE: HostId = "claude";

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
		KATA_CONTRACT_SOURCE: await $.env.get("KATA_CONTRACT_SOURCE"),
		KATA_AGENTSVIEW_LABELS: await $.env.get("KATA_AGENTSVIEW_LABELS"),
		KATA_KEEP_CLAIM_EXPIRY: await $.env.get("KATA_KEEP_CLAIM_EXPIRY"),
		KATA_HTTP_TIMEOUT: await $.env.get("KATA_HTTP_TIMEOUT"),
		KATA_SESSION_ID: await $.env.get("KATA_SESSION_ID")
	};
	for (const name of CORE_ENV) {
		// An empty close switch is kept: Kata reads it as "let the config decide", which the plugin must pass through.
		if (name === "KATA_CLOSE_TRANSCRIPT_ENABLED" && core[name] !== undefined) found.set(name, core[name]);
		else note(name, core[name]);
	}
	note("HOME", await $.env.get("HOME"));
	note("USERPROFILE", await $.env.get("USERPROFILE"));
	note("KATA_CLAUDE_EXECUTABLE", await $.env.get("KATA_CLAUDE_EXECUTABLE"));
	note("KATA_CLAUDE_DEBUG", await $.env.get("KATA_CLAUDE_DEBUG"));
	note("KATA_CLAUDE_LIVE_INBOX", await $.env.get("KATA_CLAUDE_LIVE_INBOX"));
	note("KATA_CLAUDE_SESSION_INBOX", await $.env.get("KATA_CLAUDE_SESSION_INBOX"));
	note("KATA_CLAUDE_REF_LINKS", await $.env.get("KATA_CLAUDE_REF_LINKS"));
	note("KATA_CLAUDE_WORKFLOW_ITEMS", await $.env.get("KATA_CLAUDE_WORKFLOW_ITEMS"));
	return found;
}

// Plugin options first (plugin.json userConfig), then the environment.
export function resolveSettings(options: Record<string, unknown> | undefined, env: Map<string, string>): HostSettings {
	const from = { options, variable: (name: string) => env.get(name) };
	const note = () => readSetting(settingByName("contractSource")!, NAMESPACE, from).source === "option" && !settings.on("contract") ? ["the contractSource option is set but the contract option is off; nothing reads it"] : [];
	const settings = hostSettings(NAMESPACE, from, note);
	return settings;
}
