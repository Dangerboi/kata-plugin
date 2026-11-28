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
export async function loadPluginSettings(cwd: string): Promise<StoredSettings> {
	try {
		const { getPluginSettings } = await import("@oh-my-pi/pi-coding-agent/extensibility/plugins");
		const value = await getPluginSettings(PLUGIN_NAME, cwd);
		return value && typeof value === "object" && !Array.isArray(value) ? value as StoredSettings : {};
	} catch { return {}; }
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
