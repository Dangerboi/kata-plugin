import { coreValue, readSetting, settingByName, settingsOf, settingsReport, SETTINGS, type Source } from "../core/platform";

// What the adapter reads from the host: the plugin row's `config` in the profile's cordis.patch.yml first, then the
// environment dsh was started with. dsh hands every agent's shell a scrubbed copy of that environment (no name containing
// KEY, PASSWORD, SECRET or TOKEN), so the options here apply to the plugin's own Kata calls, not to the model's shell.
export interface Settings {
	executable: string;
	debugFile?: string;
	// The contract as a system-prompt section; off when another extension supplies Kata's contract.
	contract: boolean;
	liveInbox: boolean;
	// The names of the todo and subagent tools the plugin watches.
	todoTool: string;
	subagentTool: string;
	env(name: string): string | undefined;
	// Added to the environment of every Kata process the plugin runs: the settings Kata itself reads.
	kataEnv: Record<string, string>;
	// Where each non-default value came from, and what the plugin row or its sources got wrong: an unknown key, a value of the wrong kind or one that is not on or off. Each is shown once at start and by `/kata status`.
	sources: Partial<Record<string, Source>>;
	warnings: string[];
}

// The variable that names the executable: shell commands that call Kata through it are Kata invocations too.
export const EXECUTABLE_VARS = settingByName("executable")!.hosts.dsh!.vars!;
// The host's name: the namespace of its cores (their saved entries and Kata metadata keys).
export const NAMESPACE = "dsh";
// The harness Kata's `agent-hook attention-native` is told. Kata has no dsh target and refuses a name it does not know; with
// `--session` given, the name only selects the payload parsing and feeds the owner hash, so pi's, the closest, stands in, as for omp.
export const ATTENTION_HARNESS = "pi";

// Every key the plugin row's `config` reads: the registry's dsh options.
export const OPTIONS: readonly string[] = settingsOf("dsh").flatMap(setting => setting.hosts.dsh?.option ?? []);

// An option the plugin row has that dsh does not read, with the nearest real one when the case is the only difference. The values themselves are checked by `readSetting`.
function optionWarnings(options: Record<string, unknown>): string[] {
	return Object.keys(options).filter(key => !OPTIONS.includes(key)).map(key => {
		const near = OPTIONS.find(option => option.toLowerCase() === key.toLowerCase());
		return `${key} is not an option${near ? `; did you mean ${near}?` : ""}`;
	});
}

export function resolveSettings(options: Record<string, unknown> | undefined, environment: Record<string, string | undefined> = process.env): Settings {
	const from = { options, variable: (name: string) => environment[name] };
	const read = (name: string) => readSetting(settingByName(name)!, "dsh", from);
	// Each setting this host has an option for, as `readSetting` reads it. A setting with no host option is left to the core's own read of its variable.
	const forCore: Record<string, string> = {};
	for (const setting of SETTINGS) {
		const found = setting.env && setting.hosts.dsh?.option ? coreValue(setting, readSetting(setting, "dsh", from)) : undefined;
		if (found !== undefined) forCore[setting.env!] = found;
	}
	const report = settingsReport("dsh", from);
	return {
		executable: String(read("executable").value),
		debugFile: String(read("debugFile").value) || undefined,
		contract: read("contract").value === true,
		liveInbox: read("liveInbox").value === true,
		todoTool: String(read("todoTool").value),
		subagentTool: String(read("subagentTool").value),
		env: name => forCore[name],
		sources: report.sources,
		warnings: [...optionWarnings(options ?? {}), ...report.warnings],
		kataEnv: Object.fromEntries(SETTINGS.flatMap(setting => setting.kataReads && forCore[setting.env!] ? [[setting.env!, forCore[setting.env!]]] : [])),
	};
}
