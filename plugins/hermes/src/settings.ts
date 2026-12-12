import { readSetting, settingByName, settingsReport, type Source } from "../core/platform";

// What the sidecar reads: the profile's `plugins.entries.kata.settings` (sent by the Python shim at hello), and the environment Hermes
// was started with, whose KATA_HERMES_* variables win for that launch.
export interface Settings {
	executable: string;
	debugFile?: string;
	// Whether a session of each surface is tracked.
	cron: boolean;
	gateway: boolean;
	kanban: boolean;
	sources: Partial<Record<string, Source>>;
	warnings: string[];
}

// The variable that names the executable: shell commands that call Kata through it are Kata invocations too.
export const EXECUTABLE_VARS = settingByName("executable")!.hosts.hermes!.vars!;
// The host's name: the namespace of its cores (their saved entries and Kata metadata keys).
export const NAMESPACE = "hermes";

export function resolveSettings(options: Record<string, unknown>, environment: Record<string, string | undefined> = process.env): Settings {
	const from = { options, variable: (name: string) => environment[name] };
	const read = (name: string) => readSetting(settingByName(name)!, "hermes", from).value;
	const { sources, warnings } = settingsReport("hermes", from);
	return {
		executable: String(read("executable")),
		debugFile: String(read("debugFile")) || undefined,
		cron: read("cron") === true,
		gateway: read("gateway") === true,
		kanban: read("kanban") === true,
		sources,
		warnings,
	};
}
