import { coreValue, readSetting, settingByEnv, settingByName, settingsReport } from "../core/platform";

export const PLUGIN_NAME = "@dangerboi/kata-omp";
export const REF_GUARD_VALUES = ["block", "off"] as const;

export type StoredSettings = Record<string, unknown>;
const moduleMissing = (error: unknown) => (error as { code?: unknown } | null)?.code === "ERR_MODULE_NOT_FOUND" || /Cannot find (module|package)/.test(String((error as Error | null)?.message));
/** The settings omp stored for this plugin; none outside omp (its module is absent there). Any other failure goes to `debug`. */
export async function loadPluginSettings(cwd: string, debug: (error: unknown) => void): Promise<StoredSettings> {
	let load: typeof import("@oh-my-pi/pi-coding-agent/extensibility/plugins").getPluginSettings;
	try {
		// The module resolves only inside omp.
		({ getPluginSettings: load } = await import("@oh-my-pi/pi-coding-agent/extensibility/plugins"));
	} catch (error) {
		if (!moduleMissing(error)) debug(error);
		return {};
	}
	try {
		const value = await load(PLUGIN_NAME, cwd);
		return value && typeof value === "object" && !Array.isArray(value) ? value as StoredSettings : {};
	} catch (error) { debug(error); return {}; }
}
export function resolveSettings(settings: StoredSettings, env: Record<string, string | undefined> = process.env) {
	// The stored values are read once; the environment stays live.
	const from = { options: { ...settings }, variable: (name: string) => env[name] };
	const read = (name: string) => readSetting(settingByName(name)!, "omp", from);
	return {
		get liveInbox() { return read("liveInbox").value === true; },
		get sessionInbox() { return read("sessionInbox").value === true; },
		env: (name: string): string | undefined => {
			const setting = settingByEnv(name);
			return setting?.hosts.omp?.option ? coreValue(setting, read(setting.name)) : undefined;
		},
		report: () => settingsReport("omp", from),
	};
}
