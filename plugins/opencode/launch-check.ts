import { readAgentHook } from "./agent-hook";
import { createKata, isKataCode, isUnusable, KataError, NO_JOB } from "./kata-cli";
import { LIMITS } from "./limits";
import { nodePlatform } from "./node-host";
import { executableSettingOf, messageOf } from "./platform";
import { createKataExec } from "./spawn";
import { STATUS_POINTER, startupText, type StartupProblem } from "./session-status";
import { NAMESPACE, type Settings } from "./settings";
import type { LaunchProblem } from "./tui-rpc";

// The check's budget on the server: the probe, then the two hook reads of `readAgentHook` (tui.ts sizes its call to fit, with a margin).
export const CHECK_BUDGET_MS = LIMITS.probeMs + 2 * LIMITS.agentHookMs;
// An install writes the user's OpenCode configuration and may meet a cold Kata: `agentHookMs` (3 s) is a read's limit, too short for it.
const INSTALL_MS = LIMITS.probeMs;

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
	const setting = executableSettingOf("opencode");
	const withoutPointer = (problem: StartupProblem) => startupText(problem, setting).slice(0, -STATUS_POINTER.length).trimEnd();

	return {
		// The first problem, in the order of the startup notice: Kata cannot run, its version is refused, its daemon is unreachable, then its hook is missing.
		async check(directory: string): Promise<{ problem?: LaunchProblem; text?: string; hook?: "none" | "attention" }> {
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
			return hook.kind === "none" || hook.kind === "attention" ? { problem: "hook", hook: hook.kind, text: withoutPointer({ kind: "hook", hook, harness: NAMESPACE }) } : {};
		},
		async installHook(directory: string): Promise<{ ok: boolean; text: string }> {
			try {
				// `--api v2` skips Kata's own probe of `opencode --version`, which the server's PATH may not reach.
				await kata.run(NO_JOB, ["agent-hook", "install", NAMESPACE, "--api", "v2"], directory, { workspace: false, timeout: INSTALL_MS });
				return { ok: true, text: "Kata's hook for OpenCode is installed. Restart OpenCode to load it." };
			} catch (error) {
				debug(error);
				return { ok: false, text: `Could not install the hook: ${messageOf(error)}` };
			}
		},
	};
}
