import { hostSettings, type HostId } from "../core/settings";
import manifest from "../package.json" with { type: "json" };

const PLUGIN_NAME = manifest.name;
export const NAMESPACE: HostId = "omp";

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
/** omp's settings: the options omp stored for this plugin, copied once (a function is asked at each read, so a reload replaces them), and the live environment. */
export function resolveSettings(stored: StoredSettings | (() => StoredSettings), env: Record<string, string | undefined> = process.env) {
	const options = typeof stored === "function" ? stored : (copy => () => copy)({ ...stored });
	return hostSettings(NAMESPACE, { get options() { return options(); }, variable: name => env[name] });
}
