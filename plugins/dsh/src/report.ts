import { isUnusable } from "../core/kata-cli";
import { debugTo, messageOf } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { startupProblemText, type SessionView, type StartupProblem } from "../core/session-status";
import { executableSettingOf } from "../core/settings";
import type { Settings } from "./settings";
import { firstLine } from "./todo";

// Where the plugin tells the person what it cannot do. dsh shows a plugin's stderr; the model's context never gets these lines.
const PREFIX = "[kata] ";

export interface Reporter {
	// Every error goes to `debugFile`, when one is set, unchanged.
	debug(error: unknown): void;
	// A line for the person: stderr, and `debugFile` when one is set.
	log(line: string): void;
	// The sink of one kind of step (the todo gate, a delegate bind, a settle): `debug`, plus one stderr line per kind per process.
	// An unreachable Kata is not reported here: the start line and `/kata status` say so.
	step(kind: string): (error: unknown) => void;
}

export function createReporter(settings: Settings, write: (line: string) => void = line => console.error(line)): Reporter {
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	const told = new Set<string>();
	return {
		debug,
		log(line) {
			debug(`${PREFIX}${line}`);
			try { write(`${PREFIX}${line}`); } catch { /* Ignored: a closed stderr must not stop the plugin. */ }
		},
		step(kind) {
			return error => {
				debug(error);
				if (isUnusable(error) || told.has(kind)) return;
				told.add(kind);
				try { write(`${PREFIX}${kind}: ${firstLine(messageOf(error))}`); } catch { /* Ignored: see above. */ }
			};
		},
	};
}

// The one line a lead's first start writes: the first problem with its fix (the core's startup wording), or that Kata is ready. Kata's own text is cut to its first line, and nothing of the session's plan or prompt goes in.
export function startLine(view: SessionView, settings: Settings): string {
	const kata = view.versions.kata;
	const setting = executableSettingOf(settings.host);
	const problem: StartupProblem | undefined = view.scope === "down" && /could not run/.test(view.outage) && kata?.version === undefined ? { kind: "notRun", detail: view.outage }
		: kata?.meets === false ? { kind: "below", version: kata.version }
		: kata && kata.meets === undefined && kata.version !== undefined ? { kind: "unproven", version: kata.version }
		: view.scope === "down" ? { kind: "unreachable", detail: view.outage }
		: undefined;
	if (problem) return startupProblemText(problem, setting);
	if (settings.on("contract") && view.contract === "not-fetched" && view.contractError) return `Kata's contract was not fetched (${firstLine(view.contractError)}): run \`kata doctor\``;
	const where = view.scope === "unbound" ? "not a Kata workspace" : `project ${view.project ?? "unknown"}`;
	return `ready: workspace ${view.workspace} (${where}), kata ${kata?.version?.replace(/^v/, "") ?? "unknown"}`;
}
