import { CORE_SETTINGS, hostSetting, switchValue, trimmed } from "./platform";

// What the adapter reads from the host: the plugin row's `config` in the profile's cordis.patch.yml first, then the
// environment dsh was started with. dsh hands every agent's shell a scrubbed copy of that environment (no name containing
// KEY, PASSWORD, SECRET or TOKEN), so the options here apply to the plugin's own Kata calls, not to the model's shell.
export interface Settings {
	executable: string;
	debugFile?: string;
	// The contract as a system-prompt section; off when another extension supplies Kata's contract.
	contract: boolean;
	liveInbox: boolean;
	env(name: string): string | undefined;
	// Added to the environment of every Kata process the plugin runs: the settings Kata itself reads.
	kataEnv: Record<string, string>;
	// What the plugin row got wrong: an unknown key, a value of the wrong kind. Each is shown once at start and by `/kata status`.
	warnings: string[];
}

const SETTINGS = {
	executable: ["executable", "KATA_DSH_EXECUTABLE"],
	debugFile: ["debugFile", "KATA_DSH_DEBUG"],
} as const;
// The variable that names the executable: shell commands that call Kata through it are Kata invocations too.
export const EXECUTABLE_VARS = [SETTINGS.executable[1]];
// The host's name: the namespace of its cores (their saved entries and Kata metadata keys).
export const NAMESPACE = "dsh";
// The harness Kata's `agent-hook attention-native` is told. Kata has no dsh target and refuses a name it does not know; with
// `--session` given, the name only selects the payload parsing and feeds the owner hash, so pi's, the closest, stands in, as for omp.
export const ATTENTION_HARNESS = "pi";

// Every key the plugin row's `config` reads: the settings above, the core's host options (CORE_SETTINGS), and the tool names.
const TEXT_OPTIONS = ["executable", "debugFile", "todoTool", "subagentTool", ...CORE_SETTINGS.filter(setting => setting.kind === "text" && !("hostOption" in setting && !setting.hostOption)).map(setting => setting.option)];
const SWITCH_OPTIONS = ["contract", "liveInbox", ...CORE_SETTINGS.filter(setting => setting.kind === "switch" && !("hostOption" in setting && !setting.hostOption)).map(setting => setting.option)];
export const OPTIONS: readonly string[] = [...TEXT_OPTIONS, ...SWITCH_OPTIONS];

const shown = (value: unknown) => { const text = JSON.stringify(value) ?? String(value); return text.length > 40 ? `${text.slice(0, 37)}...` : text; };
function optionWarnings(options: Record<string, unknown>): string[] {
	const warnings: string[] = [];
	for (const [key, value] of Object.entries(options)) {
		const known = OPTIONS.find(option => option === key);
		if (!known) {
			const near = OPTIONS.find(option => option.toLowerCase() === key.toLowerCase());
			warnings.push(`${key} is not an option${near ? `; did you mean ${near}?` : ""}`);
		} else if (value === undefined || value === null) continue;
		else if (TEXT_OPTIONS.includes(key) && typeof value !== "string") warnings.push(`${key} must be text, not ${shown(value)}; it is ignored`);
		else if (SWITCH_OPTIONS.includes(key) && switchValue(value) === undefined) warnings.push(`${key}: ${shown(value)} is not on or off; the default stays`);
	}
	return warnings;
}

export function resolveSettings(options: Record<string, unknown> | undefined, environment: Record<string, string | undefined> = process.env): Settings {
	const read = (key: keyof typeof SETTINGS) => {
		const [option, variable] = SETTINGS[key];
		return trimmed(options?.[option]) ?? trimmed(environment[variable]);
	};
	// Each core setting from its option, else its variable (see `hostSetting`). A setting with no host option is left to the core's own read of its variable.
	const forCore: Record<string, string> = {};
	for (const setting of CORE_SETTINGS) {
		if ("hostOption" in setting && !setting.hostOption) continue;
		const found = hostSetting(setting, options?.[setting.option], environment[setting.env]);
		if (found !== undefined) forCore[setting.env] = found;
	}
	return {
		executable: read("executable") ?? "kata",
		debugFile: read("debugFile"),
		contract: switchValue(options?.contract) ?? true,
		liveInbox: switchValue(options?.liveInbox) ?? switchValue(environment.KATA_DSH_LIVE_INBOX) ?? true,
		env: name => forCore[name],
		warnings: optionWarnings(options ?? {}),
		kataEnv: Object.fromEntries(CORE_SETTINGS.flatMap(setting => "kataReads" in setting && setting.kataReads && forCore[setting.env] ? [[setting.env, forCore[setting.env]]] : [])),
	};
}
