import { isUnusable, MINIMUM_VERSION } from "./kata-cli";
import { debugTo, messageOf } from "./platform";
import { nodePlatform } from "./node-host";
import type { SessionView } from "./session-status";
import type { Settings } from "./settings";

// Where the plugin tells the person what it cannot do. dsh shows a plugin's stderr; the model's context never gets these lines.
const PREFIX = "[kata] ";
const firstLine = (text: string) => text.split("\n")[0]!.trim();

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

// The one line a lead's first start writes: the first problem with its fix, or that Kata is ready. Kata's own text is
// cut to its first line, and nothing of the session's plan or prompt goes in.
export function startLine(view: SessionView, settings: Settings): string {
	const kata = view.versions.kata;
	if (view.scope === "down" && /could not run/.test(view.outage) && kata?.version === undefined) {
		return `cannot run Kata (${firstLine(view.outage)}): check the plugin's \`executable\` option or KATA_DSH_EXECUTABLE (now \`${settings.executable}\`), and that the session folder still exists`;
	}
	if (kata?.meets === false) return `Kata ${kata.version?.replace(/^v/, "")} is below the minimum ${MINIMUM_VERSION}: upgrade Kata`;
	if (kata && kata.meets === undefined && kata.version !== undefined) return `Kata ${kata.version} does not prove its release (minimum ${MINIMUM_VERSION}): install a versioned Kata`;
	if (view.scope === "down") return `Kata is unreachable${view.outage ? ` (${firstLine(view.outage)})` : ""}: run \`kata doctor\``;
	if (settings.contract && view.contract === "not-fetched" && view.contractError) return `Kata's contract was not fetched (${firstLine(view.contractError)}): run \`kata doctor\``;
	const where = view.scope === "unbound" ? "not a Kata workspace" : `project ${view.project ?? "unknown"}`;
	return `ready: workspace ${view.workspace} (${where}), kata ${kata?.version?.replace(/^v/, "") ?? "unknown"}`;
}

// `/kata status` with the settings warnings as a row of its own, above the closing pointer; a status without warnings is unchanged.
export function withWarnings(status: string, warnings: readonly string[]): string {
	if (!warnings.length) return status;
	const lines = status.split("\n");
	const last = lines.pop()!;
	return [...lines, `${"warnings".padEnd(11)}${warnings.join(" · ")}`, last].join("\n");
}
