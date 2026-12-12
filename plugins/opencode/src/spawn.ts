import type { ExecResult } from "../core/platform";
import { execKata } from "../core/node-host";
import type { Settings } from "./settings";

export type KataExec = (file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string>; input?: string }) => Promise<ExecResult>;

// A Kata call the plugin runs carries the configured author and teammate. The server hosts every session, so a close's transcript pair
// (set by the core on the call) goes in this call's environment, never in process.env.
export function createKataExec(settings: Settings): KataExec {
	return (file, args, options) => execKata(file, args, { ...options, env: { ...settings.kataEnv, ...options.env } });
}

// A Kata call with no session behind it, such as the launch check's probes: the configured environment only.
export function createProbeExec(settings: Settings) {
	return (file: string, args: string[], options: { cwd: string; timeout: number; input?: string }) => execKata(file, args, { ...options, env: settings.kataEnv });
}
