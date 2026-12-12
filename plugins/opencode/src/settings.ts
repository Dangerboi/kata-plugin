import { coreValue, readSetting, settingByName, settingsReport, SETTINGS, type Source } from "../core/platform";

// What the adapter reads from the host: plugin options (`ctx.options`, from opencode.json globally or per project) first,
// then the server's environment. A shell variable reaches the plugin only when the server was started from that shell
// (`opencode --standalone`): put a setting in opencode.json to make it hold for every server.
export interface Settings {
	executable: string;
	debugFile?: string;
	env(name: string): string | undefined;
	// Added to the environment of every Kata process: the settings Kata itself reads.
	kataEnv: Record<string, string>;
	// For `/kata status`: where each non-default value came from, and what was wrong with the sources.
	sources: Partial<Record<string, Source>>;
	warnings: string[];
}

// The variable that names the executable: shell commands that call Kata through it are Kata invocations too.
export const EXECUTABLE_VARS = settingByName("executable")!.hosts.opencode!.vars!;
// The host's name: the namespace of its cores (their saved entries and Kata metadata keys) and the agent a close's transcript is for.
export const NAMESPACE = "opencode";

export function resolveSettings(options: Record<string, unknown> | undefined, environment: Record<string, string | undefined> = process.env): Settings {
	const from = { options, variable: (name: string) => environment[name] };
	const read = (name: string) => readSetting(settingByName(name)!, "opencode", from);
	// What the core's `env` lookup gets: each setting this host has an option for, as `readSetting` reads it. A setting with no host option is left to the core's own read of its variable.
	const forCore: Record<string, string> = {};
	for (const setting of SETTINGS) {
		const found = setting.env && setting.hosts.opencode?.option ? coreValue(setting, readSetting(setting, "opencode", from)) : undefined;
		if (found !== undefined) forCore[setting.env!] = found;
	}
	const report = settingsReport("opencode", from);
	return {
		executable: String(read("executable").value),
		debugFile: String(read("debugFile").value) || undefined,
		env: name => forCore[name],
		kataEnv: Object.fromEntries(SETTINGS.flatMap(setting => setting.kataReads && forCore[setting.env!] ? [[setting.env!, forCore[setting.env!]]] : [])),
		sources: report.sources,
		warnings: report.warnings,
	};
}
