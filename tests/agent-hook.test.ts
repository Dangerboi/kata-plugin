import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readAgentHook } from "../core/agent-hook";
import { realKata } from "./kata-fixture";

// Kata's `agent-hook status <harness> --json`, read against a real Kata in a throwaway HOME: user scope from
// `harnesses[].configured.contract`, project scope from the workspace's Claude settings.
const store = realKata({ prefix: "agent-hook", author: "claudetest-builder" });
const { scratch, run } = store;

let counter = 0;
/** A throwaway HOME and a Git folder, with `kata` runs that see both. */
function area() {
	const home = path.join(scratch, `home-${++counter}`), folder = path.join(scratch, `folder-${counter}`);
	mkdirSync(home, { recursive: true });
	mkdirSync(folder, { recursive: true });
	expect(Bun.spawnSync(["git", "init", "-q", folder]).exitCode).toBe(0);
	const kata = async (args: string[]) => {
		const out = await run([...args, "--workspace", folder], folder, undefined, { HOME: home });
		if (out.code) throw new Error(`kata ${args.join(" ")}: ${out.stderr}`);
		return out.stdout;
	};
	return { kata, read: (harness: string) => readAgentHook(kata, harness) };
}

test("with no hook installed, Kata's status reads as none for every harness", async () => {
	const { read } = area();
	for (const harness of ["claude", "pi", "opencode"]) expect(await read(harness), harness).toEqual({ kind: "none" });
});

test("a user-scope contract hook reads as a hook for the harness it was installed for only", async () => {
	const { kata, read } = area();
	await kata(["agent-hook", "install", "claude", "--contract-only"]);
	expect(await read("claude")).toEqual({ kind: "hook", scope: "user" });
	expect(await read("pi")).toEqual({ kind: "none" });
	await kata(["agent-hook", "install", "opencode", "--contract-only"]);
	expect(await read("opencode")).toEqual({ kind: "hook", scope: "user" });
});

test("a project-scope Claude hook in the session's folder reads as a project hook", async () => {
	const { kata, read } = area();
	await kata(["agent-hook", "install", "claude", "--scope", "project", "--contract-only"]);
	expect(await read("claude")).toEqual({ kind: "hook", scope: "project" });
});

test("a failed read or an output that does not name the harness is unknown, never none", async () => {
	expect(await readAgentHook(async () => { throw new Error("kata agent-hook status failed: boom\nmore"); }, "claude")).toEqual({ kind: "unknown", reason: "kata agent-hook status failed: boom more" });
	expect(await readAgentHook(async () => "not json", "claude")).toMatchObject({ kind: "unknown" });
	expect(await readAgentHook(async () => JSON.stringify({ harnesses: [] }), "claude")).toMatchObject({ kind: "unknown" });
});
