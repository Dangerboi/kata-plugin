import { hostSettings, type HostId, type HostSettings } from "../core/settings";

// OpenCode's settings come from the plugin options (`ctx.options`, from opencode.json globally or per project) first, then the
// server's environment. A shell variable reaches the plugin only when the server was started from that shell
// (`opencode --standalone`): put a setting in opencode.json to make it hold for every server.
export type Settings = HostSettings;
export const NAMESPACE: HostId = "opencode";

export const resolveSettings = (options: Record<string, unknown> | undefined, environment: Record<string, string | undefined> = process.env): Settings =>
	hostSettings(NAMESPACE, { options, variable: name => environment[name] });
