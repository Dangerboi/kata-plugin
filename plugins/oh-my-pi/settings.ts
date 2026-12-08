import { coreSetting, resolveCoreSetting, switchValue } from "./platform";

export const PLUGIN_NAME = "@dangerboi/kata-omp";
export const REF_GUARD_VALUES = ["block", "off"] as const;

// `read` turns a stored or variable value into the core's vocabulary; the omp-only `block` is the switch's "on".
type Key = { env: string; default: unknown; read?: (value: unknown) => unknown };
export const KEYS = {
	defaultProject: { env: "KATA_DEFAULT_PROJECT", default: "" },
	liveInbox: { env: "KATA_OMP_LIVE_INBOX", default: true },
	sessionInbox: { env: "KATA_OMP_SESSION_INBOX", default: true },
	refGuard: { env: "KATA_REF_GUARD", default: REF_GUARD_VALUES[0], read: (value: unknown) => typeof value === "string" && value.trim().toLowerCase() === REF_GUARD_VALUES[0] ? true : value },
	contractSource: { env: "KATA_CONTRACT_SOURCE", default: "" },
} as const satisfies Record<string, Key>;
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
	const stored = { ...settings };
	return {
		get liveInbox() { return [env[KEYS.liveInbox.env], stored.liveInbox].map(switchValue).find(value => value !== undefined) ?? KEYS.liveInbox.default; },
		get sessionInbox() { return [env[KEYS.sessionInbox.env], stored.sessionInbox].map(switchValue).find(value => value !== undefined) ?? KEYS.sessionInbox.default; },
		env: (name: string): string | undefined => {
			const setting = coreSetting(name);
			const key = setting?.option as keyof typeof KEYS | undefined;
			if (!setting || !key || !(key in KEYS)) return undefined;
			const entry: Key = KEYS[key];
			for (const source of [env[name], stored[key], entry.default]) {
				const value = resolveCoreSetting(setting, entry.read ? entry.read(source) : source);
				if (value !== undefined) return value;
			}
		},
	};
}
