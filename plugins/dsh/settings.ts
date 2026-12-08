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
		contract: options?.contract !== false,
		liveInbox: switchValue(options?.liveInbox) ?? switchValue(environment.KATA_DSH_LIVE_INBOX) ?? true,
		env: name => forCore[name],
		kataEnv: Object.fromEntries(CORE_SETTINGS.flatMap(setting => "kataReads" in setting && setting.kataReads && forCore[setting.env] ? [[setting.env, forCore[setting.env]]] : [])),
	};
}
