import { readAgentHook, hookText } from "./agent-hook";
import { createKata, isKataCode, isUnusable, KataError, NO_JOB } from "./kata-cli";
import { LIMITS } from "./limits";
import { nodePlatform } from "./node-host";
import { messageOf } from "./platform";
import { createKataExec } from "./spawn";
import { STATUS_POINTER, startupText, type StartupProblem } from "./session-status";
import { EXECUTABLE_VARS, NAMESPACE, type Settings } from "./settings";
import type { LaunchProblem } from "./tui-rpc";

// What the TUI asks at launch, answered where the plugin's settings and Kata live: the server. Never shown in a session's transcript.
export function launchChecker(settings: Settings, debug: (error: unknown) => void) {
	const exec = createKataExec(settings);
	const kata = createKata({
		exec: (file, args, { cwd, timeout }) => exec("", file, args, { cwd, timeout }),
		path: nodePlatform.path,
		executable: settings.executable,
		teammate: () => undefined,
		ctx: () => undefined,
		session: () => undefined,
		debug,
	});
	const read = (directory: string) => (args: string[]) => kata.run(NO_JOB, args, directory, { timeout: LIMITS.agentHookMs });
	const setting = EXECUTABLE_VARS.join(" or ");
	const withoutPointer = (problem: StartupProblem) => startupText(problem, setting).slice(0, -STATUS_POINTER.length).trimEnd();

	return {
		// The first problem, in the order of the startup notice: Kata cannot run, its version is refused, its daemon is unreachable, then its hook is missing.
		async check(directory: string): Promise<{ problem?: LaunchProblem; text?: string }> {
			try { await kata.run(NO_JOB, ["list", "--limit", "1"], directory, { timeout: LIMITS.agentHookMs }); }
			catch (error) {
				if (isUnusable(error)) {
					const notRun = error instanceof KataError && error.info.notRun && error.code !== "abandoned";
					return { problem: notRun ? "run" : "daemon", text: withoutPointer({ kind: notRun ? "notRun" : "unreachable", detail: messageOf(error) }) };
				}
				if (isKataCode(error, "unsupported_version")) {
					const { version, meets } = kata.release() ?? {};
					return { problem: "version", text: withoutPointer({ kind: meets === false ? "below" : "unproven", version }) };
				}
				// A folder with no Kata project is not a launch problem, and neither is any other failure of this probe.
				if (!isKataCode(error, "project_not_initialized")) debug(error);
			}
			const hook = await readAgentHook(read(directory), NAMESPACE);
			return hook.kind === "none" ? { problem: "hook", text: hookText(hook, NAMESPACE) } : {};
		},
		async installHook(directory: string): Promise<{ ok: boolean; text: string }> {
			try {
				// `--api v2` skips Kata's own probe of `opencode --version`, which the server's PATH may not reach.
				await kata.run(NO_JOB, ["agent-hook", "install", NAMESPACE, "--api", "v2"], directory, { workspace: false });
				return { ok: true, text: "Kata's hook for OpenCode is installed. Restart OpenCode to load it." };
			} catch (error) {
				debug(error);
				return { ok: false, text: messageOf(error) };
			}
		},
	};
}
