import { readAgentHook } from "../core/agent-hook";
import { createKata, isKataCode, isUnusable, KataError, NO_JOB } from "../core/kata-cli";
import { LIMITS } from "../core/limits";
import { nodePlatform } from "../core/node-host";
import { messageOf } from "../core/platform";
import { executableSettingOf } from "../core/settings";
import { createProbeExec } from "./spawn";
import { startupProblemText, type StartupProblem } from "../core/session-status";
import { NAMESPACE, type Settings } from "./settings";
import { installFailed, type CheckAnswer, type InstallAnswer } from "./tui-rpc";

// An install writes the user's OpenCode configuration and may meet a cold Kata: `agentHookMs` is a read's limit, too short for it.
const INSTALL_MS = LIMITS.probeMs;

// What the TUI asks at launch, answered where the plugin's settings and Kata live: the server. Never shown in a session's transcript.
export function launchChecker(settings: Settings, debug: (error: unknown) => void) {
	const exec = createProbeExec(settings);
	const kata = createKata({
		exec,
		path: nodePlatform.path,
		executable: settings.executable,
		teammate: () => undefined,
		ctx: () => undefined,
		session: () => undefined,
		debug,
	});
	const read = (directory: string) => (args: string[]) => kata.run(NO_JOB, args, directory, { timeout: LIMITS.agentHookMs });
	const setting = executableSettingOf("opencode");
	const withoutPointer = (problem: StartupProblem) => startupProblemText(problem, setting);

	return {
		// The first problem, in the order of the startup notice: Kata cannot run, its version is refused, its daemon is unreachable, then its hook is missing.
		async check(directory: string): Promise<CheckAnswer> {
			// A cold daemon takes longer than a hook read: this probe has the budget the startup notice gives it.
			try { await kata.run(NO_JOB, ["list", "--limit", "1"], directory, { timeout: LIMITS.probeMs }); }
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
			// A hook that writes attention only leaves the model without the contract, as a missing one does.
			if (hook.kind === "unknown") return { hook: "unknown" };
			return hook.kind === "none" || hook.kind === "attention" ? { problem: "hook", hook: hook.kind, text: withoutPointer({ kind: "hook", hook, harness: NAMESPACE }) } : {};
		},
		async installHook(directory: string): Promise<InstallAnswer> {
			try {
				// `--api v2` skips Kata's own probe of `opencode --version`, which the server's PATH may not reach.
				await kata.run(NO_JOB, ["agent-hook", "install", NAMESPACE, "--api", "v2"], directory, { workspace: false, timeout: INSTALL_MS });
				return { text: "Kata's hook for OpenCode is installed. Restart OpenCode to load it." };
			} catch (error) {
				debug(error);
				return { text: installFailed(messageOf(error)) };
			}
		},
	};
}
