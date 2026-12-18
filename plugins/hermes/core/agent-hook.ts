// Generated from core/agent-hook.ts; edit there.
import { messageOf } from "./platform";
import { factsOf, settingByName, type HostId } from "./settings";

// Whether Kata's own agent hook supplies the contract, as `kata agent-hook status <harness> --json` reports it offline.
export type AgentHook =
	| { kind: "hook"; scope: "user" | "project" }
	// Kata's hook is installed without the contract (`kata agent-hook install <harness> --contract=false`): it writes session attention only.
	| { kind: "attention"; scope: "user" | "project" }
	// Kata's hook has a contract or attention-start entry that Kata no longer counts as configured (one written before Kata 0.27.0 skips forked sessions).
	| { kind: "outdated"; scope: "user" | "project" }
	// A host that has its own adapter loaded for the folder, whatever the offline status says.
	| { kind: "loaded" }
	| { kind: "none" }
	| { kind: "unknown"; reason: string };

const reasonOf = (text: string): string => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";

/** What `kata agent-hook status` says of one harness: who supplies the contract and, for a harness whose host facts say where Kata keeps session attention (`HOST_FACTS`), who writes it (`attention` is read only there). */
// `writes`: Kata's harness can write session attention at all (both directions, `capabilities`), whatever is installed; false for a status that lists no such harness, undefined when the status could not be read.
export type AgentHooks = { contract: AgentHook; attention?: AgentHook; writes?: boolean };

/**
 * Reads Kata's agent-hook status for `harness` through `read` (which runs the Kata command with `--json` in the session's folder).
 * User scope is `harnesses[].configured.contract`. Project scope is the workspace's Claude settings for `claude`, and for any other
 * harness a second read with `--scope project`. One order serves both rows: a working hook at either scope (user first), then a failed project read (`unknown`), then an entry Kata no longer counts (`outdated`).
 * The contract row then reads a hook installed without the contract (attention only) by that order, so a working attention hook outranks a stale one. Where the status keeps attention in the workspace's entries (`workspace-entries`, Claude) the same read answers it: a hook when either direction
 * (`attention_start`, `attention_end`) is configured at user scope or the project settings hold an attention entry, so a half-installed one never gets a second writer.
 * Where it keeps it in the status rows (`status-rows`, Codex) attention at a scope is outdated when its start entry no longer counts, else a hook when either direction is configured; the scopes then follow the order above.
 * A failed read or an output without the harness is `unknown`, never `none`.
 */
export async function readAgentHooks(read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHooks> {
	const status = await readStatus(read, harness);
	const hooks = await hooksOf(read, harness, status);
	const own = "unknown" in status ? undefined : status.json.harnesses.find((h: any) => h?.harness === harness);
	return "unknown" in status ? hooks : { ...hooks, writes: own?.capabilities?.attention_start === true && own.capabilities.attention_end === true };
}

async function hooksOf(read: (args: string[]) => Promise<string>, harness: string, status: Awaited<ReturnType<typeof readStatus>>): Promise<AgentHooks> {
	const facts = factsOf(harness)?.agentHook;
	const reads = facts?.attention === "status-rows", readsAttention = facts?.attention !== undefined;
	if ("unknown" in status) return { contract: status.unknown, attention: readsAttention ? status.unknown : undefined };
	const own = status.json.harnesses.find((h: any) => h?.harness === harness);
	if (!own) { const unknown: AgentHook = { kind: "unknown", reason: `kata agent-hook status reports no ${harness} hook` }; return { contract: unknown, attention: readsAttention ? unknown : undefined }; }
	const attends = (configured: any) => configured?.attention_start === true || configured?.attention_end === true;
	if (facts?.attention === "workspace-entries") {
		const entries = status.json.workspace?.claude?.entries;
		const project = (kind: string) => Array.isArray(entries) && entries.some((e: any) => e?.kind === kind);
		const user = own.configured;
		return {
			contract: user?.contract === true ? { kind: "hook", scope: "user" } : project("contract") ? { kind: "hook", scope: "project" }
				: attends(user) ? { kind: "attention", scope: "user" } : project("attention") ? { kind: "attention", scope: "project" } : { kind: "none" },
			attention: attends(user) ? { kind: "hook", scope: "user" } : project("attention") ? { kind: "hook", scope: "project" } : { kind: "none" }
		};
	}
	const user = scopeOf(own);
	if (user.contract === "hook" && (!reads || user.attention === "hook")) return { contract: { kind: "hook", scope: "user" }, ...(reads ? { attention: { kind: "hook", scope: "user" } as AgentHook } : {}) };
	const project = await readStatus(read, harness, ["--scope", "project"]);
	const proj = "unknown" in project ? undefined : scopeOf(project.json.harnesses.find((h: any) => h?.harness === harness));
	// One precedence for every row: a working hook in either scope (user first) wins over an outdated one in the other, then outdated; the contract row then falls back to attention only by the same order.
	const pick = (states: [HookState | undefined, "user" | "project"][], want: "hook" | "outdated", kind: AgentHook["kind"] = want): AgentHook | undefined => {
		const at = states.find(([st]) => st === want);
		return at ? { kind, scope: at[1] } as AgentHook : undefined;
	};
	const contractStates: [HookState | undefined, "user" | "project"][] = [[user.contract, "user"], [proj?.contract, "project"]];
	const attentionStates: [HookState | undefined, "user" | "project"][] = [[user.attention, "user"], [proj?.attention, "project"]];
	const contract: AgentHook = pick(contractStates, "hook") ?? ("unknown" in project ? project.unknown : undefined) ?? pick(contractStates, "outdated")
		?? pick(attentionStates, "hook", "attention") ?? pick(attentionStates, "outdated", "attention") ?? { kind: "none" };
	if (!reads) return { contract };
	const attention: AgentHook = pick(attentionStates, "hook") ?? ("unknown" in project ? project.unknown : undefined) ?? pick(attentionStates, "outdated") ?? { kind: "none" };
	return { contract, attention };
}

type HookState = "hook" | "outdated" | "none";
/** What one scope's status row says of Kata's hook. Kata prints an entry's kind as "contract" or "attention" only, so the start direction is the attention entry on SessionStart.
 * An entry Kata no longer counts as configured is `outdated`; the SessionEnd direction is not checked. */
function scopeOf(h: any): { contract: HookState; attention: HookState } {
	const configured = h?.configured, entries = entriesOf(h);
	const has = (test: (e: any) => boolean) => entries.some(test);
	const attends = configured?.attention_start === true || configured?.attention_end === true;
	const startStale = configured?.attention_start !== true && has(e => e?.kind === "attention" && e?.event === "SessionStart");
	return {
		contract: configured?.contract === true ? "hook" : has(e => e?.kind === "contract") ? "outdated" : "none",
		attention: startStale ? "outdated" : attends ? "hook" : "none"
	};
}

const entriesOf = (h: any): any[] => Array.isArray(h?.user?.entries) ? h.user.entries : Array.isArray(h?.config?.entries) ? h.config.entries : [];

export const readAgentHook = async (read: (args: string[]) => Promise<string>, harness: string): Promise<AgentHook> => (await readAgentHooks(read, harness)).contract;

async function readStatus(read: (args: string[]) => Promise<string>, harness: string, extra: string[] = []): Promise<{ json: { harnesses: any[]; workspace?: any } } | { unknown: AgentHook }> {
	let json: any;
	try { json = JSON.parse(await read(["agent-hook", "status", harness, ...extra, "--json"])); }
	catch (error) { return { unknown: { kind: "unknown", reason: reasonOf(error instanceof SyntaxError ? "unreadable output from kata agent-hook status" : messageOf(error)) } }; }
	return { json: { ...json, harnesses: Array.isArray(json?.harnesses) ? json.harnesses : [] } };
}

export function hookFix(hook: AgentHook, harness: string): string | undefined {
	const install = `kata agent-hook install ${harness}`;
	if (hook.kind === "attention") {
		const own = settingByName("contract")?.hosts[harness as HostId];
		return own?.option ? `turn on the plugin's contract option, or run ${install}` : own?.vars?.[0] ? `set ${own.vars[0]}=on, or run ${install}` : `run ${install}`;
	}
	return hook.kind === "none" || hook.kind === "outdated" ? `run ${install}` : undefined;
}

// Who supplies one feature on a host whose opt-in switch lets the plugin supply what Kata's own hook or adapter does not: Kata's (`hook`, `loaded`), the plugin's (Kata's supplies none; for the
// contract, also a hook installed for attention only), or nobody's when Kata's answer is unclear (`unknown`, `outdated`): the plugin then supplies nothing and says so.
export type Supplier = "kata" | "plugin" | "unclear";
export function supplierOf(hook: AgentHook | undefined, feature: "contract" | "attention"): Supplier {
	if (!hook) return "unclear";
	if (hook.kind === "hook" || hook.kind === "loaded") return "kata";
	return hook.kind === "none" || (feature === "contract" && hook.kind === "attention") ? "plugin" : "unclear";
}
// The status row of a feature under the opt-in switch.
export function supplierText(hook: AgentHook | undefined, feature: "contract" | "attention", harness: string): string {
	const by = supplierOf(hook, feature);
	if (by === "plugin") return "plugin";
	if (!hook) return "unknown — the plugin supplies none";
	return by === "kata" ? hookText(hook, harness) : `${hookText(hook, harness)}; the plugin supplies none`;
}
// The warning a session gets once when the switch is on and Kata's answer for a feature is unclear.
export function unclearText(hook: AgentHook | undefined, feature: "contract" | "attention", harness: string): string {
	const what = feature === "contract" ? "the Kata contract" : "session attention";
	return `Kata: it is unclear whether Kata's ${harness} hook supplies ${what} (${hook ? hookText(hook, harness) : "unknown"}), so this plugin supplies none.`;
}

// The fix is `kata agent-hook install`, never `kata agent setup`, which keeps a recorded `contract = false` and so would not add the contract.
export function hookText(hook: AgentHook, harness: string): string {
	const fix = hookFix(hook, harness);
	if (hook.kind === "attention") return `attention only (${hook.scope}) — ${fix}`;
	if (hook.kind === "outdated") return `kata hook (${hook.scope}), outdated — ${fix}`;
	return hook.kind === "hook" ? `kata hook (${hook.scope})` : hook.kind === "loaded" ? "kata adapter (loaded)" : hook.kind === "none" ? `none — ${fix}` : `unknown — ${hook.reason}`;
}
