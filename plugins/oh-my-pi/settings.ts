import { coreSetting, resolveCoreSetting, switchValue } from "./platform";

export const PLUGIN_NAME = "@dangerboi/kata-omp";
export const REF_GUARD_VALUES = ["block", "off"] as const;

export const KEYS = {
	defaultProject: { env: "KATA_DEFAULT_PROJECT", default: "" },
	liveInbox: { env: "KATA_OMP_LIVE_INBOX", default: true },
	refGuard: { env: "KATA_REF_GUARD", default: "block" },
	contractSource: { env: "KATA_CONTRACT_SOURCE", default: "" },
} as const;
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
// A key resolves as variable, then setting, then default; a value that cannot be read is skipped for the next source.
export function resolveSettings(stored: StoredSettings, env: Record<string, string | undefined> = process.env) {
	const kept = { ...stored };
	return {
		get liveInbox() { return [env[KEYS.liveInbox.env], kept.liveInbox].map(switchValue).find(value => value !== undefined) ?? KEYS.liveInbox.default; },
		env: (name: string): string | undefined => {
			const setting = coreSetting(name);
			const key = setting?.option as keyof typeof KEYS | undefined;
			if (!setting || !key || !(key in KEYS)) return undefined;
			for (const source of [env[name], kept[key], KEYS[key].default]) {
				const value = resolveCoreSetting(setting, source === "block" ? true : source);
				if (value !== undefined) return value;
			}
		},
	};
}
