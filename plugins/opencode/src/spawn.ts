import { closeEnv, type ExecResult } from "../core/platform";
import { execKata, nodePlatform } from "../core/node-host";
import { NAMESPACE, type Settings } from "./settings";

export type KataExec = (sessionID: string, file: string, args: string[], options: { cwd: string; timeout: number; input?: string }) => Promise<ExecResult>;

// The environment of a Kata call the plugin runs for `sessionID`: the configured author and teammate, and for a close the
// session's transcript pair. The server hosts every session, so the pair goes in this call's environment, never in process.env.
export const kataEnvFor = (settings: Settings, args: string[], sessionID: string): Record<string, string> =>
	({ ...settings.kataEnv, ...closeEnv(nodePlatform.env, args, NAMESPACE, sessionID) });

export function createKataExec(settings: Settings): KataExec {
	return (sessionID, file, args, options) => execKata(file, args, { ...options, env: kataEnvFor(settings, args, sessionID) });
}
