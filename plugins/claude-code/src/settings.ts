import type { EngineInterface } from "claude-code";
import { coreValue, CORE_ENV, readSetting, settingByEnv, settingByName, settingsReport, type CoreEnvName, type Source } from "../core/platform";

// The host's name: the core's namespace (what it writes to Kata and to the saved entries) and the agent a close's transcript is for.
export const NAMESPACE = "claude";

// The version `/kata status` reports; the plugin manifest's, which tests/tooling/packaging.test.ts keeps equal.
export const PLUGIN_VERSION = "3.7.0";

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
		KATA_CONTRACT_SOURCE: await $.env.get("KATA_CONTRACT_SOURCE"),
		KATA_AGENTSVIEW_LABELS: await $.env.get("KATA_AGENTSVIEW_LABELS"),
		KATA_HTTP_TIMEOUT: await $.env.get("KATA_HTTP_TIMEOUT")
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
	note("KATA_CLAUDE_SESSION_INBOX", await $.env.get("KATA_CLAUDE_SESSION_INBOX"));
	note("KATA_CLAUDE_REF_LINKS", await $.env.get("KATA_CLAUDE_REF_LINKS"));
	note("KATA_CLAUDE_WORKFLOW_ITEMS", await $.env.get("KATA_CLAUDE_WORKFLOW_ITEMS"));
	return found;
}

export interface Settings {
	executable: string;
	debugFile?: string;
	// The `contract` option as given.
	contractOption: boolean;
	// Whether the plugin adds the contract section to prompts: the `contract` option, unless Kata's own contract hook is
	// configured for the session (a session start sets it, `standDown` in lead.ts): `kata agent setup claude` owns it then.
	// The inbox section is always the plugin's.
	context: boolean;
	liveInbox: boolean;
	// Whether a session with no KATA_INBOX_USER gets an inbox address of its own (the `sessionInbox` option, KATA_CLAUDE_SESSION_INBOX): either one turns it off.
	sessionInbox: boolean;
	// Whether the todo card links each task's ref to its issue's web page (the `refLinks` option, KATA_CLAUDE_REF_LINKS): either one turns it off.
	refLinks: boolean;
	// Whether a Workflow agent whose prompt names no item gets one from its label (the `workflowItems` option, KATA_CLAUDE_WORKFLOW_ITEMS): either one turns it off.
	workflowItems: boolean;
	// The core's lookup for its settings (`SETTINGS` in the core's platform.ts): the options plugin.json declares (`refGuard`, `contractSource`) and the variables, read by the registry's rules.
	env(name: string): string | undefined;
	// For `/kata status`: where each non-default value came from, and what was wrong with the sources.
	sources: Partial<Record<string, Source>>;
	warnings: string[];
}

export const EXECUTABLE_VARS = settingByName("executable")!.hosts.claude!.vars!;

export function resolveSettings(options: Record<string, unknown> | undefined, env: Map<string, string>): Settings {
	const from = { options, variable: (name: string) => env.get(name) };
	const read = (name: string) => readSetting(settingByName(name)!, "claude", from);
	const context = read("contract").value === true;
	const report = settingsReport("claude", from, read("contractSource").source === "option" && !context ? ["the contractSource option is set but the contract option is off; nothing reads it"] : []);
	return {
		executable: String(read("executable").value),
		debugFile: String(read("debugFile").value) || undefined,
		contractOption: context,
		context,
		liveInbox: read("liveInbox").value === true,
		sessionInbox: read("sessionInbox").value === true,
		refLinks: read("refLinks").value === true,
		workflowItems: read("workflowItems").value === true,
		env: name => {
			const setting = settingByEnv(name);
			return setting?.hosts.claude?.option ? coreValue(setting, readSetting(setting, "claude", from)) : undefined;
		},
		sources: report.sources,
		warnings: report.warnings
	};
}
