import { readAgentHook, unclearText } from "../core/agent-hook";
import { adapterHook, adapterSupplies } from "./native-adapter";
import { createKata, isKataCode, NO_JOB } from "../core/kata-cli";
import { OPENCODE_KATA_MINIMUM } from "./minimum";
import { LIMITS } from "../core/limits";
import { nodePlatform } from "../core/node-host";
import { messageOf } from "../core/platform";
import { executableSettingOf, type HostSettings } from "../core/settings";
import { createKataExec } from "./spawn";
import { startupProblemOfError, startupProblemText, type StartupProblem } from "../core/session-status";
import { installFailed, type CheckAnswer, type InstallAnswer } from "./tui-rpc";

// An install writes the user's OpenCode configuration and may meet a cold Kata: `agentHookMs` is a read's limit, too short for it.
const INSTALL_MS = LIMITS.probeMs;

// What the TUI asks at launch, answered where the plugin's settings and Kata live: the server. Never shown in a session's transcript.
export function launchChecker(settings: HostSettings, debug: (error: unknown) => void) {
	const exec = createKataExec(settings), NAMESPACE = settings.host;
	const kata = createKata({
		exec,
		path: nodePlatform.path,
		executable: settings.executable,
		teammate: () => undefined,
		ctx: () => undefined,
		session: () => undefined,
		debug,
		minimum: OPENCODE_KATA_MINIMUM,
	});
	const read = (directory: string) => (args: string[]) => kata.run(NO_JOB, args, directory, { timeout: LIMITS.agentHookMs });
	const setting = executableSettingOf("opencode");
	const withoutPointer = (problem: StartupProblem) => startupProblemText(problem, setting);

	return {
		// The first problem, in the order of the startup notice: Kata cannot run or its daemon is unreachable, its version is refused, then its hook is missing.
		async check(directory: string): Promise<CheckAnswer> {
			// A cold daemon takes longer than a hook read: this probe has the budget the startup notice gives it.
			try { await kata.run(NO_JOB, ["list", "--limit", "1"], directory, { timeout: LIMITS.probeMs }); }
			catch (error) {
				const found = startupProblemOfError(error, kata.release(), kata.minimum);
				if (found) return { problem: found.kind === "notRun" ? "run" : found.kind === "unreachable" ? "daemon" : "version", text: withoutPointer(found) };
				// A folder with no Kata project is not a launch problem, and neither is any other failure of this probe.
				if (!isKataCode(error, "project_not_initialized")) debug(error);
			}
			// Kata's adapter loaded in this server, from whatever file, supplies the contract whatever the offline status says. With the `contract` option on the plugin supplies what it does not,
			// so only a registry it cannot read is a problem.
			const loaded = adapterSupplies(directory, "contract");
			if (loaded === true) return {};
			if (settings.on("contract")) return loaded === "unknown" ? { problem: "unclear", text: unclearText(adapterHook(directory, "contract"), "contract", NAMESPACE) } : {};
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
