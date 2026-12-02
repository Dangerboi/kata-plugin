// Generated from core/agent-hook.ts; edit there.
import { messageOf } from "./platform";

// Whether Kata's own agent hook supplies the contract, as `kata agent-hook status <harness> --json` reports it offline.
export type AgentHook =
	| { kind: "hook"; scope: "user" | "project" }
	| { kind: "none" }
	| { kind: "unknown"; reason: string };

const reasonOf = (text: string): string => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";

/**
 * Reads Kata's agent-hook status for `harness` through `read` (which runs the Kata command with `--json` in the session's folder).
 * User scope is `harnesses[].configured.contract`; project scope is the workspace's Claude settings, the only one Kata reports.
 * A failed read or an output without the harness is `unknown`, never `none`.
 */
export async function readAgentHook(read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHook> {
	let status: any;
	try { status = JSON.parse(await read(["agent-hook", "status", harness, "--json"])); }
	catch (error) { return { kind: "unknown", reason: reasonOf(error instanceof SyntaxError ? "unreadable output from kata agent-hook status" : messageOf(error)) }; }
	const own = Array.isArray(status?.harnesses) ? status.harnesses.find((h: any) => h?.harness === harness) : undefined;
	if (!own) return { kind: "unknown", reason: `kata agent-hook status reports no ${harness} hook` };
	if (own.configured?.contract === true) return { kind: "hook", scope: "user" };
	const project = harness === "claude" && Array.isArray(status.workspace?.claude?.entries) && status.workspace.claude.entries.some((e: any) => e?.kind === "contract");
	return project ? { kind: "hook", scope: "project" } : { kind: "none" };
}

// The command that installs Kata's hook for a harness.
export const hookInstall = (harness: string) => harness === "claude" ? "kata agent setup claude" : `kata agent-hook install ${harness}`;

/** What `/kata status` shows for what Kata's hook supplies (the contract, or the inbox). */
export function hookText(hook: AgentHook, harness: string): string {
	return hook.kind === "hook" ? `kata hook (${hook.scope})` : hook.kind === "none" ? `none — run ${hookInstall(harness)}` : `unknown — ${hook.reason}`;
}
