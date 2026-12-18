import path from "node:path";
import type { AgentHook } from "../core/agent-hook";

// Kata's own OpenCode adapter (`kata agent-hook install opencode`) registers itself on this process-wide registry when OpenCode loads it, from whatever file that was, and leaves it when
// unloaded: `enabled.contract` once its context hook (the contract and the lead's inbox) is registered, `enabled.attention` once its prompt hook (the attention start) is.
const REGISTRY = Symbol.for("kata.opencode.native.plugins.v1");

// Whether a loaded Kata adapter supplies `capability` for sessions in `cwd`, by the selection Kata's adapter makes itself: a project adapter whose workspace holds the folder, else a user one.
// Read at each use, never at setup: OpenCode may load Kata's adapter after this plugin. "unknown": a registry this plugin cannot read.
export function adapterSupplies(cwd: string, capability: "contract" | "attention"): boolean | "unknown" {
	const registry = (globalThis as Record<symbol, any>)[REGISTRY];
	if (registry === undefined) return false;
	if (typeof registry?.adapters?.values !== "function") return "unknown";
	const folder = path.resolve(cwd);
	for (const adapter of registry.adapters.values()) {
		if (!adapter?.enabled?.[capability] || (adapter.route && adapter.route !== folder)) continue;
		const options = adapter.options;
		if (options?.scope === "user") return true;
		if (options?.scope !== "project" || typeof options.workspace !== "string") continue;
		const relative = path.relative(options.workspace, folder);
		if (relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) return true;
	}
	return false;
}

// The same answer as what Kata's agent hook would report, for the status rows: a loaded adapter, none, or an unreadable registry.
export function adapterHook(cwd: string, capability: "contract" | "attention"): AgentHook {
	const supplies = adapterSupplies(cwd, capability);
	return supplies === "unknown" ? { kind: "unknown", reason: "Kata's OpenCode adapter registry is unreadable" } : supplies ? { kind: "loaded" } : { kind: "none" };
}
