import { CORE_SETTINGS, resolveCoreSetting } from "./platform";

// What the adapter reads from the host: plugin options (`ctx.options`, from opencode.json globally or per project) first,
// then the server's environment. A shell variable reaches the plugin only when the server was started from that shell
// (`opencode --standalone`): put a setting in opencode.json to make it hold for every server.
export interface Settings {
	executable: string;
	debugFile?: string;
	env(name: string): string | undefined;
	// Added to the environment of every Kata process: the settings Kata itself reads.
	kataEnv: Record<string, string>;
}

const SETTINGS = {
	executable: ["executable", "KATA_OPENCODE_EXECUTABLE"],
	debugFile: ["debugFile", "KATA_OPENCODE_DEBUG"],
} as const;
// The variable that names the executable: shell commands that call Kata through it are Kata invocations too.
export const EXECUTABLE_VARS = [SETTINGS.executable[1]];
// The host's name: the namespace of its cores (their saved entries and Kata metadata keys) and the agent a close's transcript is for.
export const NAMESPACE = "opencode";

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

export function resolveSettings(options: Record<string, unknown> | undefined): Settings {
	const environment = process.env;
	const read = (key: keyof typeof SETTINGS) => {
		const [option, variable] = SETTINGS[key];
		return text(options?.[option]) ?? text(environment[variable]);
	};
	// What the core's `env` lookup gets: each core setting from its option, else its variable. A setting with no host option is left to the core's own read of its variable.
	const forCore: Record<string, string> = {};
	for (const setting of CORE_SETTINGS) {
		if ("hostOption" in setting && !setting.hostOption) continue;
		for (const [fromOption, value] of [[true, options?.[setting.option]], [false, environment[setting.env]]] as const) {
			const found = resolveCoreSetting(setting, setting.kind === "text" ? text(value) : value);
			// A switch option only turns the setting off, so a variable that turns it off is not overridden by an option that leaves it on.
			if (found === undefined || (fromOption && setting.kind === "switch" && found !== "off")) continue;
			forCore[setting.env] = found;
			break;
		}
	}
	return {
		executable: read("executable") ?? "kata",
		debugFile: read("debugFile"),
		env: name => forCore[name],
		kataEnv: Object.fromEntries(CORE_SETTINGS.flatMap(setting => "kataReads" in setting && setting.kataReads && forCore[setting.env] ? [[setting.env, forCore[setting.env]]] : [])),
	};
}
