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

/** What `kata agent-hook status` says of one harness: who supplies the contract and, for `claude` and `codex`, who writes session attention (`attention` is read only there). */
export type AgentHooks = { contract: AgentHook; attention?: AgentHook };

/**
 * Reads Kata's agent-hook status for `harness` through `read` (which runs the Kata command with `--json` in the session's folder).
 * User scope is `harnesses[].configured.contract`. Project scope is the workspace's Claude settings for `claude`, and for any other
 * harness a second read with `--scope project`. A hook installed without the contract (attention only) is `attention` at the scope
 * that has it, the contract at either scope winning. For `claude` the same read answers attention: a hook when either direction
 * (`attention_start`, `attention_end`) is configured at user scope or the project settings hold an attention entry, so a half-installed one never gets a second writer.
 * For `codex` attention reads the same way from the status rows: either direction at user scope, else a project-scope row with either.
 * A failed read or an output without the harness is `unknown`, never `none`.
 */
export async function readAgentHooks(read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHooks> {
	const status = await readStatus(read, harness);
	const reads = harness === "codex", readsAttention = reads || harness === "claude";
	if ("unknown" in status) return { contract: status.unknown, attention: readsAttention ? status.unknown : undefined };
	const own = status.json.harnesses.find((h: any) => h?.harness === harness);
	if (!own) { const unknown: AgentHook = { kind: "unknown", reason: `kata agent-hook status reports no ${harness} hook` }; return { contract: unknown, attention: readsAttention ? unknown : undefined }; }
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
	// Codex reads its attention from the same status rows as its contract, at user scope and then project scope.
	const userContract = own.configured?.contract === true, userAttention = own.configured?.attention_start === true || own.configured?.attention_end === true;
	if (userContract && (!reads || userAttention)) return { contract: { kind: "hook", scope: "user" }, ...(reads ? { attention: { kind: "hook", scope: "user" } as AgentHook } : {}) };
	const project = await readStatus(read, harness, ["--scope", "project"]);
	const row = "unknown" in project ? undefined : project.json.harnesses.find((h: any) => h?.harness === harness)?.configured;
	const contract: AgentHook = userContract ? { kind: "hook", scope: "user" } : "unknown" in project ? project.unknown : row?.contract === true ? { kind: "hook", scope: "project" }
		: userAttention ? { kind: "attention", scope: "user" } : attends(row) ? { kind: "attention", scope: "project" } : { kind: "none" };
	if (!reads) return { contract };
	const attention: AgentHook = userAttention ? { kind: "hook", scope: "user" } : "unknown" in project ? project.unknown : attends(row) ? { kind: "hook", scope: "project" } : { kind: "none" };
	return { contract, attention };
}

/** The contract half of `readAgentHooks`. */
export const readAgentHook = async (read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHook> => (await readAgentHooks(read, harness)).contract;

async function readStatus(read: (args: string[]) => Promise<string>, harness: string, extra: string[] = []): Promise<{ json: { harnesses: any[]; workspace?: any } } | { unknown: AgentHook }> {
	let json: any;
	try { json = JSON.parse(await read(["agent-hook", "status", harness, ...extra, "--json"])); }
	catch (error) { return { unknown: { kind: "unknown", reason: reasonOf(error instanceof SyntaxError ? "unreadable output from kata agent-hook status" : messageOf(error)) } }; }
	return { json: { ...json, harnesses: Array.isArray(json?.harnesses) ? json.harnesses : [] } };
}

/** The fix for a hook read that does not supply what the plugin leaves to it; undefined when nothing is missing or unknown. */
export function hookFix(hook: AgentHook, harness: string): string | undefined {
	const install = `kata agent-hook install ${harness}`;
	if (hook.kind === "attention") return harness === "claude" ? `turn on the plugin's contract option, or run ${install}` : `run ${install}`;
	return hook.kind === "none" ? `run ${install}` : undefined;
}

/**
 * What `/kata status` shows for what Kata's hook supplies (the contract, the inbox or session attention). The fix it names is
 * `kata agent-hook install`, never `kata agent setup`, which keeps a recorded `contract = false` and so would not add the contract.
 */
export function hookText(hook: AgentHook, harness: string): string {
	const fix = hookFix(hook, harness);
	if (hook.kind === "attention") return `attention only (${hook.scope}) — ${fix}`;
	return hook.kind === "hook" ? `kata hook (${hook.scope})` : hook.kind === "loaded" ? "kata adapter (loaded)" : hook.kind === "none" ? `none — ${fix}` : `unknown — ${hook.reason}`;
}
