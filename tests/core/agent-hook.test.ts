import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readAgentHook, readAgentHooks } from "../../core/agent-hook";
import { realKata } from "../support/kata-fixture";

// Kata's `agent-hook status <harness> --json`, read against a real Kata in a throwaway HOME: user scope from
// `harnesses[].configured.contract`, project scope from the workspace's Claude settings.
const store = realKata({ prefix: "agent-hook", author: "claude-builder" });
const { scratch, run } = store;

let counter = 0;
/** A throwaway HOME and a Git folder, with `kata` runs that see both. */
function area() {
	const home = path.join(scratch, `home-${++counter}`), folder = path.join(scratch, `folder-${counter}`);
	mkdirSync(home, { recursive: true });
	mkdirSync(folder, { recursive: true });
	expect(Bun.spawnSync(["git", "init", "-q", folder]).exitCode).toBe(0);
	// Kata finds user-scope hook files through HOME, and CI's isolated environment also points pi's and the XDG directories elsewhere: all follow this area.
	const env = { HOME: home, PI_CODING_AGENT_DIR: path.join(home, "pi"), XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data") };
	const kata = async (args: string[]) => {
		const out = await run([...args, "--workspace", folder], folder, undefined, env);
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
	await kata(["agent-hook", "install", "opencode", "--api", "v2", "--contract-only"]);
	expect(await read("opencode")).toEqual({ kind: "hook", scope: "user" });
});

test("a project-scope Claude hook in the session's folder reads as a project hook", async () => {
	const { kata, read } = area();
	await kata(["agent-hook", "install", "claude", "--scope", "project", "--contract-only"]);
	expect(await read("claude")).toEqual({ kind: "hook", scope: "project" });
});

test("a project-scope pi or OpenCode hook in the session's folder reads as a project hook, and only for its own harness", async () => {
	const { kata, read } = area();
	await kata(["agent-hook", "install", "pi", "--scope", "project", "--contract-only"]);
	await kata(["agent-hook", "install", "opencode", "--api", "v2", "--local", "--contract-only"]);
	expect(await read("pi")).toEqual({ kind: "hook", scope: "project" });
	expect(await read("opencode")).toEqual({ kind: "hook", scope: "project" });
	expect(await read("claude")).toEqual({ kind: "none" });
});

test("a failed project-scope read for a non-Claude harness is unknown, never none", async () => {
	const status = (extra: string[]) => JSON.stringify({ harnesses: [{ harness: "pi", configured: { contract: false } }], extra });
	expect(await readAgentHook(async args => { if (args.includes("--scope")) throw new Error("boom"); return status([]); }, "pi")).toMatchObject({ kind: "unknown" });
});

test("a failed read or an output that does not name the harness is unknown, never none", async () => {
	expect(await readAgentHook(async () => { throw new Error("kata agent-hook status failed: boom\nmore"); }, "claude")).toEqual({ kind: "unknown", reason: "kata agent-hook status failed: boom more" });
	expect(await readAgentHook(async () => "not json", "claude")).toMatchObject({ kind: "unknown" });
	expect(await readAgentHook(async () => JSON.stringify({ harnesses: [] }), "claude")).toMatchObject({ kind: "unknown" });
});

test("Claude's attention reads from the same status as the contract: either direction at user scope, or a project attention entry", async () => {
	const { kata, read } = area();
	const attention = async () => (await readAgentHooks(kata, "claude")).attention;
	expect(await attention()).toEqual({ kind: "none" });
	await kata(["agent-hook", "install", "claude", "--scope", "project", "--contract-only"]);
	expect(await attention()).toEqual({ kind: "none" });
	await kata(["agent-hook", "install", "claude", "--scope", "project"]);
	expect(await attention()).toEqual({ kind: "hook", scope: "project" });
	const user = area();
	await user.kata(["agent-hook", "install", "claude"]);
	expect((await readAgentHooks(user.kata, "claude")).attention).toEqual({ kind: "hook", scope: "user" });
	expect(await read("claude")).toEqual({ kind: "hook", scope: "project" });
});

test("Codex's attention reads from the same status rows as its contract: either direction at user scope, else a project row", async () => {
	const status = (configured: Record<string, boolean>) => async () => JSON.stringify({ harnesses: [{ harness: "codex", configured }] });
	const both = (user: Record<string, boolean>, project: Record<string, boolean>) => async (args: string[]) => status(args.includes("--scope") ? project : user)();
	const hooks = (user: Record<string, boolean>, project: Record<string, boolean> = {}) => readAgentHooks(both(user, project), "codex");
	expect(await hooks({})).toMatchObject({ contract: { kind: "none" }, attention: { kind: "none" } });
	expect(await hooks({ contract: true })).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "none" } });
	expect(await hooks({ contract: true, attention_end: true })).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "user" } });
	expect((await hooks({ attention_start: true })).attention).toEqual({ kind: "hook", scope: "user" });
	expect(await hooks({}, { contract: true, attention_start: true })).toMatchObject({ contract: { kind: "hook", scope: "project" }, attention: { kind: "hook", scope: "project" } });
	expect(await hooks({ contract: true }, { attention_end: true })).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "project" } });
	expect((await readAgentHooks(async args => { if (args.includes("--scope")) throw new Error("boom"); return status({ contract: true })(); }, "codex")).attention).toMatchObject({ kind: "unknown" });
	expect((await readAgentHooks(async () => "not json", "codex")).attention).toMatchObject({ kind: "unknown" });
});

test("a real Kata's Codex hook reads as contract and attention at user scope once installed", async () => {
	const { kata } = area();
	const read = async () => readAgentHooks(kata, "codex");
	expect(await read()).toMatchObject({ contract: { kind: "none" }, attention: { kind: "none" } });
	await kata(["agent-hook", "install", "codex"]);
	expect(await read()).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "user" } });
});

test("a failed status read leaves Claude's attention unknown, and other harnesses have none to read", async () => {
	expect((await readAgentHooks(async () => "not json", "claude")).attention).toMatchObject({ kind: "unknown" });
	expect((await readAgentHooks(async () => JSON.stringify({ harnesses: [{ harness: "pi", configured: { contract: true } }] }), "pi")).attention).toBeUndefined();
});

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips these.
const attentionOnly = (await store.run(["agent-hook", "install", "--help"], scratch)).stdout.includes("attention only");

test.skipIf(!attentionOnly)("Kata's hook installed without the contract reads as attention only, at the scope that has it", async () => {
	const claude = area();
	await claude.kata(["agent-hook", "install", "claude", "--contract=false"]);
	expect(await readAgentHooks(claude.kata, "claude")).toMatchObject({ contract: { kind: "attention", scope: "user" }, attention: { kind: "hook", scope: "user" } });
	const opencode = area();
	await opencode.kata(["agent-hook", "install", "opencode", "--api", "v2", "--contract=false"]);
	expect(await opencode.read("opencode")).toEqual({ kind: "attention", scope: "user" });
	const pi = area();
	await pi.kata(["agent-hook", "install", "pi", "--scope", "project", "--contract=false"]);
	expect(await pi.read("pi")).toEqual({ kind: "attention", scope: "project" });
	await pi.kata(["agent-hook", "install", "pi", "--contract-only"]);
	expect(await pi.read("pi")).toEqual({ kind: "hook", scope: "user" });
});

test.skipIf(!attentionOnly)("a contract hook at either scope wins over an attention-only one, a user attention-only hook over a project one, and Claude's project attention entry alone reads as attention only", async () => {
	const opencode = area();
	await opencode.kata(["agent-hook", "install", "opencode", "--api", "v2", "--contract=false"]);
	await opencode.kata(["agent-hook", "install", "opencode", "--api", "v2", "--local", "--contract-only"]);
	expect(await opencode.read("opencode")).toEqual({ kind: "hook", scope: "project" });
	const claude = area();
	await claude.kata(["agent-hook", "install", "claude", "--scope", "project", "--contract=false"]);
	expect(await readAgentHooks(claude.kata, "claude")).toMatchObject({ contract: { kind: "attention", scope: "project" }, attention: { kind: "hook", scope: "project" } });
	const pi = area();
	await pi.kata(["agent-hook", "install", "pi", "--scope", "project", "--contract=false"]);
	await pi.kata(["agent-hook", "install", "pi", "--contract=false"]);
	expect(await pi.read("pi")).toEqual({ kind: "attention", scope: "user" });
	const both = area();
	await both.kata(["agent-hook", "install", "claude", "--contract=false"]);
	await both.kata(["agent-hook", "install", "claude", "--scope", "project", "--contract-only"]);
	expect(await both.read("claude")).toEqual({ kind: "hook", scope: "project" });
});
