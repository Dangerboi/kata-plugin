// Generated from core/agent-hook.ts; edit there.
import { messageOf } from "./platform";

// Whether Kata's own agent hook supplies the contract, as `kata agent-hook status <harness> --json` reports it offline.
export type AgentHook =
	| { kind: "hook"; scope: "user" | "project" }
	// A host that has its own adapter loaded for the folder, whatever the offline status says.
	| { kind: "loaded" }
	| { kind: "none" }
	| { kind: "unknown"; reason: string };

const reasonOf = (text: string): string => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";

/**
 * Reads Kata's agent-hook status for `harness` through `read` (which runs the Kata command with `--json` in the session's folder).
 * User scope is `harnesses[].configured.contract`. Project scope is the workspace's Claude settings for `claude`, and for any other
 * harness a second read with `--scope project`.
 * A failed read or an output without the harness is `unknown`, never `none`.
 */
export async function readAgentHook(read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHook> {
	const status = await readStatus(read, harness);
	if ("unknown" in status) return status.unknown;
	const own = status.json.harnesses.find((h: any) => h?.harness === harness);
	if (!own) return { kind: "unknown", reason: `kata agent-hook status reports no ${harness} hook` };
	if (own.configured?.contract === true) return { kind: "hook", scope: "user" };
	if (harness === "claude") {
		const entries = status.json.workspace?.claude?.entries;
		return Array.isArray(entries) && entries.some((e: any) => e?.kind === "contract") ? { kind: "hook", scope: "project" } : { kind: "none" };
	}
	const project = await readStatus(read, harness, ["--scope", "project"]);
	if ("unknown" in project) return project.unknown;
	return project.json.harnesses.some((h: any) => h?.harness === harness && h.configured?.contract === true) ? { kind: "hook", scope: "project" } : { kind: "none" };
}

async function readStatus(read: (args: string[]) => Promise<string>, harness: string, extra: string[] = []): Promise<{ json: { harnesses: any[]; workspace?: any } } | { unknown: AgentHook }> {
	let json: any;
	try { json = JSON.parse(await read(["agent-hook", "status", harness, ...extra, "--json"])); }
	catch (error) { return { unknown: { kind: "unknown", reason: reasonOf(error instanceof SyntaxError ? "unreadable output from kata agent-hook status" : messageOf(error)) } }; }
	return { json: { ...json, harnesses: Array.isArray(json?.harnesses) ? json.harnesses : [] } };
}

// The command that installs Kata's hook for a harness.
const hookInstall = (harness: string) => harness === "claude" ? "kata agent setup claude" : `kata agent-hook install ${harness}`;

/** What `/kata status` shows for what Kata's hook supplies (the contract, or the inbox). */
export function hookText(hook: AgentHook, harness: string): string {
	return hook.kind === "hook" ? `kata hook (${hook.scope})` : hook.kind === "loaded" ? "kata adapter (loaded)" : hook.kind === "none" ? `none — run ${hookInstall(harness)}` : `unknown — ${hook.reason}`;
}
