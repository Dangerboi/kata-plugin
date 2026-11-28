import { refGuardOff, switchValue } from "./kata-cli";

export const PLUGIN_NAME = "@dangerboi/kata-omp";
export const REF_GUARD_VALUES = ["block", "off"] as const;

type Parser<T> = (value: unknown) => T | undefined;
const text: Parser<string> = value => typeof value === "string" ? value : undefined;
const boolean: Parser<boolean> = switchValue;
const refGuard: Parser<typeof REF_GUARD_VALUES[number]> = value => {
	if (typeof value !== "string") return undefined;
	if (refGuardOff(value)) return "off";
	return ["block", "1", "true", "on", "yes"].includes(value.trim().toLowerCase()) ? "block" : undefined;
};
export const KEYS = {
	defaultProject: { env: "KATA_DEFAULT_PROJECT", default: "", parse: text },
	liveInbox: { env: "KATA_OMP_LIVE_INBOX", default: true, parse: boolean },
	refGuard: { env: "KATA_REF_GUARD", default: "block", parse: refGuard },
	contractSource: { env: "KATA_CONTRACT_SOURCE", default: "", parse: text },
} as const;
export type StoredSettings = Record<string, unknown>;
export async function loadPluginSettings(cwd: string): Promise<StoredSettings> {
	try {
		const { getPluginSettings } = await import("@oh-my-pi/pi-coding-agent/extensibility/plugins");
		const value = await getPluginSettings(PLUGIN_NAME, cwd);
		return value && typeof value === "object" && !Array.isArray(value) ? value as StoredSettings : {};
	} catch { return {}; }
}
export function resolveSettings(stored: StoredSettings, env: Record<string, string | undefined> = process.env) {
	type Value<K extends keyof typeof KEYS> = NonNullable<ReturnType<typeof KEYS[K]["parse"]>>;
	const resolved = {} as { [K in keyof typeof KEYS]: Value<K> };
	const read = <K extends keyof typeof KEYS>(name: K, source: unknown) => KEYS[name].parse(source) as Value<K> | undefined;
	for (const name of Object.keys(KEYS) as (keyof typeof KEYS)[]) (resolved as any)[name] = read(name, stored[name]) ?? KEYS[name].default;
	return {
		get liveInbox() { return read("liveInbox", env[KEYS.liveInbox.env]) ?? resolved.liveInbox; },
		env: (name: string): string | undefined => {
			for (const setting of ["defaultProject", "refGuard", "contractSource"] as const) if (KEYS[setting].env === name) return read(setting, env[name]) ?? resolved[setting];
			return undefined;
		},
	};
}
