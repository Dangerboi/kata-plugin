// Generated from core/agent-hook.ts; edit there.
import { messageOf } from "./platform";

// Whether Kata's own agent hook supplies the contract, as `kata agent-hook status <harness> --json` reports it offline.
export type AgentHook =
	| { kind: "hook"; scope: "user" | "project" }
	// Kata's hook is installed without the contract (`kata agent-hook install <harness> --contract=false`): it writes session attention only.
	| { kind: "attention"; scope: "user" | "project" }
	// A host that has its own adapter loaded for the folder, whatever the offline status says.
	| { kind: "loaded" }
	| { kind: "none" }
	| { kind: "unknown"; reason: string };

const reasonOf = (text: string): string => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";

/** What `kata agent-hook status` says of one harness: who supplies the contract and, for `claude`, who writes session attention (`attention` is read only there). */
export type AgentHooks = { contract: AgentHook; attention?: AgentHook };

/**
 * Reads Kata's agent-hook status for `harness` through `read` (which runs the Kata command with `--json` in the session's folder).
 * User scope is `harnesses[].configured.contract`. Project scope is the workspace's Claude settings for `claude`, and for any other
 * harness a second read with `--scope project`. A hook installed without the contract (attention only) is `attention` at the scope
 * that has it, the contract at either scope winning. For `claude` the same read answers attention: a hook when either direction
 * (`attention_start`, `attention_end`) is configured at user scope or the project settings hold an attention entry, so a half-installed one never gets a second writer.
 * A failed read or an output without the harness is `unknown`, never `none`.
 */
export async function readAgentHooks(read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHooks> {
	const status = await readStatus(read, harness);
	if ("unknown" in status) return { contract: status.unknown, attention: harness === "claude" ? status.unknown : undefined };
	const own = status.json.harnesses.find((h: any) => h?.harness === harness);
	if (!own) { const unknown: AgentHook = { kind: "unknown", reason: `kata agent-hook status reports no ${harness} hook` }; return { contract: unknown, attention: harness === "claude" ? unknown : undefined }; }
	const attends = (configured: any) => configured?.attention_start === true || configured?.attention_end === true;
	if (harness === "claude") {
		const entries = status.json.workspace?.claude?.entries;
		const project = (kind: string) => Array.isArray(entries) && entries.some((e: any) => e?.kind === kind);
		const user = own.configured;
		return {
			contract: user?.contract === true ? { kind: "hook", scope: "user" } : project("contract") ? { kind: "hook", scope: "project" }
				: attends(user) ? { kind: "attention", scope: "user" } : project("attention") ? { kind: "attention", scope: "project" } : { kind: "none" },
			attention: attends(user) ? { kind: "hook", scope: "user" } : project("attention") ? { kind: "hook", scope: "project" } : { kind: "none" }
		};
	}
	if (own.configured?.contract === true) return { contract: { kind: "hook", scope: "user" } };
	const project = await readStatus(read, harness, ["--scope", "project"]);
	if ("unknown" in project) return { contract: project.unknown };
	const projectOwn = project.json.harnesses.find((h: any) => h?.harness === harness)?.configured;
	return {
		contract: projectOwn?.contract === true ? { kind: "hook", scope: "project" }
			: attends(own.configured) ? { kind: "attention", scope: "user" } : attends(projectOwn) ? { kind: "attention", scope: "project" } : { kind: "none" }
	};
}

/** The contract half of `readAgentHooks`. */
export const readAgentHook = async (read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHook> => (await readAgentHooks(read, harness)).contract;

async function readStatus(read: (args: string[]) => Promise<string>, harness: string, extra: string[] = []): Promise<{ json: { harnesses: any[]; workspace?: any } } | { unknown: AgentHook }> {
	let json: any;
	try { json = JSON.parse(await read(["agent-hook", "status", harness, ...extra, "--json"])); }
	catch (error) { return { unknown: { kind: "unknown", reason: reasonOf(error instanceof SyntaxError ? "unreadable output from kata agent-hook status" : messageOf(error)) } }; }
	return { json: { ...json, harnesses: Array.isArray(json?.harnesses) ? json.harnesses : [] } };
}

// The command that installs Kata's hook for a harness. An attention-only hook needs `kata agent-hook install`: `kata agent setup` keeps a recorded `contract = false`.
const hookInstall = (harness: string) => harness === "claude" ? "kata agent setup claude" : `kata agent-hook install ${harness}`;

/** What `/kata status` shows for what Kata's hook supplies (the contract, the inbox or session attention). */
export function hookText(hook: AgentHook, harness: string): string {
	if (hook.kind === "attention") return `attention only (${hook.scope}) — ${harness === "claude" ? "turn on the plugin's contract option, or run kata agent-hook install claude" : `run kata agent-hook install ${harness}`}`;
	return hook.kind === "hook" ? `kata hook (${hook.scope})` : hook.kind === "loaded" ? "kata adapter (loaded)" : hook.kind === "none" ? `none — run ${hookInstall(harness)}` : `unknown — ${hook.reason}`;
}
