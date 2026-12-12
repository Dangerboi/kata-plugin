import { hostSettings, type HostId, type HostSettings } from "../core/settings";

// Hermes's settings come from the profile's `plugins.entries.kata.settings` (sent by the Python shim at hello) and the environment
// Hermes was started with, whose KATA_HERMES_* variables win for that launch.
export type Settings = HostSettings;
export const NAMESPACE: HostId = "hermes";

export const resolveSettings = (options: Record<string, unknown>, environment: Record<string, string | undefined> = process.env): Settings =>
	hostSettings(NAMESPACE, { options, variable: name => environment[name] });
