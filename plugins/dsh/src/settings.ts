import { hostSettings, type HostId, type HostSettings } from "../core/settings";

// dsh's settings come from the plugin row's `config` in the profile's cordis.patch.yml first, then the environment dsh was
// started with. dsh hands every agent's shell a scrubbed copy of that environment (no name containing KEY, PASSWORD, SECRET or
// TOKEN), so the options here apply to the plugin's own Kata calls, not to the model's shell.
export type Settings = HostSettings;
export const NAMESPACE: HostId = "dsh";

export const resolveSettings = (options: Record<string, unknown> | undefined, environment: Record<string, string | undefined> = process.env): Settings =>
	hostSettings(NAMESPACE, { options, variable: name => environment[name] });
