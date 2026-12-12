import type { KataExec } from "../core/plan-lead";
import { execKata } from "../core/node-host";
import type { HostSettings } from "../core/settings";

// A Kata call the plugin runs carries the configured author and teammate. The server hosts every session, so a close's transcript pair
// (set by the core on the call) goes in this call's environment, never in process.env.
export function createKataExec(settings: HostSettings): KataExec {
	return (file, args, options) => execKata(file, args, { ...options, env: { ...settings.kataEnv, ...options.env } });
}
