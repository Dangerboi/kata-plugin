import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { KataError } from "../../core/kata-cli";
import { hookText, readAgentHook, readAgentHooks, supplierOf } from "../../core/agent-hook";
import { realKata } from "../support/kata-fixture";

// Kata's `agent-hook status <harness> --json`, read against a real Kata in a throwaway HOME: user scope from
// `harnesses[].configured.contract`, project scope from the workspace's Claude settings.
const store = realKata({ prefix: "agent-hook", author: "claude-builder" });
const { scratch, run } = store;

let counter = 0;
/** A throwaway HOME and a Git folder, with `kata` runs that see both. */
function area() {
	const folder = path.join(scratch, `folder-${++counter}`);
	mkdirSync(folder, { recursive: true });
	expect(Bun.spawnSync(["git", "init", "-q", folder]).exitCode).toBe(0);
	const env = store.userHome(`home-${counter}`);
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

const ATTENDS = { attention_start: true, attention_end: true };

test("Codex's attention reads from the same status rows as its contract: either direction at user scope, else a project row", async () => {
	const status = (configured: Record<string, boolean>) => async () => JSON.stringify({ harnesses: [{ harness: "codex", configured }] });
	const both = (user: Record<string, boolean>, project: Record<string, boolean>) => async (args: string[]) => status(args.includes("--scope") ? project : user)();
	const hooks = (user: Record<string, boolean>, project: Record<string, boolean> = {}) => readAgentHooks(both(user, project), "codex");
	expect(await hooks({})).toEqual({ writes: false, contract: { kind: "none" }, attention: { kind: "none" } });
	expect(await hooks({ contract: true })).toEqual({ writes: false, contract: { kind: "hook", scope: "user" }, attention: { kind: "none" } });
	expect(await hooks({ contract: true, attention_start: true, attention_end: true })).toEqual({ writes: false, contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "user" } });
	expect(await hooks({}, { contract: true, ...ATTENDS })).toEqual({ writes: false, contract: { kind: "hook", scope: "project" }, attention: { kind: "hook", scope: "project" } });
	expect((await readAgentHooks(async args => { if (args.includes("--scope")) throw new Error("boom"); return status({ contract: true })(); }, "codex")).attention).toMatchObject({ kind: "unknown" });
	expect((await readAgentHooks(async () => "not json", "codex")).attention).toMatchObject({ kind: "unknown" });
});

test("a Codex attention hook missing a direction reads as partial, naming what is missing and where the present half is, and unions the directions across scopes", async () => {
	const status = (configured: Record<string, boolean>) => JSON.stringify({ harnesses: [{ harness: "codex", configured }] });
	const hooks = (user: Record<string, boolean>, project: Record<string, boolean> = {}) => readAgentHooks(async args => status(args.includes("--scope") ? project : user), "codex");
	expect((await hooks({ contract: true, attention_start: true })).attention).toEqual({ kind: "partial", scope: "user", missing: ["end"] });
	expect((await hooks({ contract: true, attention_end: true })).attention).toEqual({ kind: "partial", scope: "user", missing: ["start"] });
	expect((await hooks({}, { attention_start: true })).attention).toEqual({ kind: "partial", scope: "project", missing: ["end"] });
	// The contract row keeps its own reading of a half install.
	expect((await hooks({ attention_start: true })).contract).toEqual({ kind: "attention", scope: "user" });
	// Start at one scope, end at the other: complete, whichever way round.
	expect((await hooks({ attention_start: true }, { attention_end: true })).attention).toEqual({ kind: "hook", scope: "user" });
	expect((await hooks({ attention_end: true }, { attention_start: true })).attention).toEqual({ kind: "hook", scope: "project" });
	// A user scope that lacks a direction reads project scope even when it holds the contract; a failed project read then leaves attention unknown, never complete.
	expect((await readAgentHooks(async args => { if (args.includes("--scope")) throw new Error("boom"); return status({ contract: true, attention_start: true }); }, "codex"))).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "unknown" } });
	expect(hookText({ kind: "partial", scope: "user", missing: ["end"] }, "codex")).toBe("kata hook (user), end missing — run kata agent-hook install codex, then trust it in /hooks");
	expect(hookText({ kind: "partial", scope: "project", missing: ["start"] }, "codex")).toBe("kata hook (project), start missing — run kata agent-hook install codex --scope project, then trust it in /hooks");
	expect(supplierOf({ kind: "partial", scope: "user", missing: ["end"] }, "attention")).toBe("unclear");
});

test("Antigravity needs only the start direction, whose end Kata's launcher writes", async () => {
	const row = (configured: Record<string, boolean>) => async () => JSON.stringify({ harnesses: [{ harness: "antigravity", configured }] });
	expect((await readAgentHooks(row({ contract: true, attention_start: true, attention_end: false }), "antigravity")).attention).toEqual({ kind: "hook", scope: "user" });
	expect((await readAgentHooks(row({ contract: true, attention_start: false, attention_end: true }), "antigravity")).attention).toEqual({ kind: "none" });
});

test("a Codex SessionEnd entry Kata no longer counts reads as outdated, not as end missing", async () => {
	const staleEnd = [entry("attention", "SessionEnd", ""), entry("attention", "SessionStart", "startup|resume|clear|fork")];
	const hooks = await readAgentHooks(async args => args.includes("project") ? projectStatus([], none) : userStatus(staleEnd, { contract: true, attention_start: true, attention_end: false }), "codex");
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "user" });
});

test("a real Kata's Codex hook reads as contract and attention at user scope once installed", async () => {
	const { kata } = area();
	const read = async () => readAgentHooks(kata, "codex");
	expect(await read()).toEqual({ contract: { kind: "none" }, attention: { kind: "none" }, writes: true });
	await kata(["agent-hook", "install", "codex"]);
	expect(await read()).toEqual({ contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "user" }, writes: true });
});

test("`writes` says whether Kata's harness can write attention in both directions, is false for a status without the harness, and is absent when the status could not be read", async () => {
	const row = (capabilities?: Record<string, boolean>) => async () => JSON.stringify({ harnesses: [{ harness: "codex", configured: {}, capabilities }] });
	expect((await readAgentHooks(row({ attention_start: true, attention_end: true }), "codex")).writes).toBe(true);
	expect((await readAgentHooks(row({ attention_start: true }), "codex")).writes).toBe(false);
	expect((await readAgentHooks(row(), "codex")).writes).toBe(false);
	expect((await readAgentHooks(async () => JSON.stringify({ harnesses: [] }), "codex")).writes).toBe(false);
	expect((await readAgentHooks(async () => "not json", "codex")).writes).toBeUndefined();
});

test("a failed status read leaves Claude's attention unknown, and other harnesses have none to read", async () => {
	expect((await readAgentHooks(async () => "not json", "claude")).attention).toMatchObject({ kind: "unknown" });
	expect((await readAgentHooks(async () => JSON.stringify({ harnesses: [{ harness: "pi", configured: { contract: true } }] }), "pi")).attention).toBeUndefined();
});

/** A status read as Kata prints it: `user` is the harness's user-scope row, `project` its `--scope project` row, `entries` Claude's workspace entries. */
const statusOf = (harness: string, rows: { user?: Record<string, boolean>; project?: Record<string, boolean>; entries?: { kind: string }[] }) => async (args: string[]) => {
	const configured = args.includes("--scope") ? rows.project ?? {} : rows.user ?? {};
	return JSON.stringify({ harnesses: [{ harness, configured, capabilities: { attention_start: true, attention_end: true } }], workspace: { claude: { entries: rows.entries ?? [] } } });
};

test("a hook without the contract reads as attention only, at the scope that has it", async () => {
	expect(await readAgentHooks(statusOf("claude", { user: ATTENDS }), "claude")).toEqual({ contract: { kind: "attention", scope: "user" }, attention: { kind: "hook", scope: "user" }, writes: true });
	expect(await readAgentHook(statusOf("opencode", { user: ATTENDS }), "opencode")).toEqual({ kind: "attention", scope: "user" });
	expect(await readAgentHook(statusOf("pi", { project: ATTENDS }), "pi")).toEqual({ kind: "attention", scope: "project" });
	expect(await readAgentHook(statusOf("pi", { user: { contract: true }, project: ATTENDS }), "pi")).toEqual({ kind: "hook", scope: "user" });
});

test("a contract hook at either scope wins over an attention-only one, a user attention-only hook over a project one, and Claude's project attention entry alone reads as attention only", async () => {
	expect(await readAgentHook(statusOf("opencode", { user: ATTENDS, project: { contract: true } }), "opencode")).toEqual({ kind: "hook", scope: "project" });
	expect(await readAgentHooks(statusOf("claude", { entries: [{ kind: "attention" }] }), "claude")).toEqual({ contract: { kind: "attention", scope: "project" }, attention: { kind: "hook", scope: "project" }, writes: true });
	expect(await readAgentHook(statusOf("pi", { user: ATTENDS, project: ATTENDS }), "pi")).toEqual({ kind: "attention", scope: "user" });
	expect(await readAgentHook(statusOf("claude", { user: ATTENDS, entries: [{ kind: "contract" }] }), "claude")).toEqual({ kind: "hook", scope: "project" });
});

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips this.
const attentionOnly = (await store.run(["agent-hook", "install", "--help"], scratch)).stdout.includes("attention only");

test.skipIf(!attentionOnly)("a real Kata's hook installed without the contract reads as attention only", async () => {
	const claude = area();
	await claude.kata(["agent-hook", "install", "claude", "--contract=false"]);
	expect(await readAgentHooks(claude.kata, "claude")).toEqual({ contract: { kind: "attention", scope: "user" }, attention: { kind: "hook", scope: "user" }, writes: true });
	const pi = area();
	await pi.kata(["agent-hook", "install", "pi", "--scope", "project", "--contract=false"]);
	expect(await pi.read("pi")).toEqual({ kind: "attention", scope: "project" });
});

// Statuses as Kata 0.27.0 prints them (`kata agent-hook status codex --json`) for a hook a 0.26.0 install wrote: the entries are there, `configured` no longer counts them.
// Kata prints an entry's kind as "contract" or "attention" only.
const entry = (kind: string, event: string, matcher: string) => ({ event, group_index: 0, handler_index: 0, matcher, command: `kata agent-hook ${kind} codex`, executable: "/bin/kata", executable_exists: true, kind });
const staleEntries = [entry("attention", "SessionEnd", ""), entry("contract", "SessionStart", "startup|resume|clear|compact"), entry("attention", "SessionStart", "startup|resume|clear")];
const capabilities = { name: "codex", contract: true, attention_start: true, attention_end: true, project_scope: true };
const userStatus = (entries: unknown[], configured: Record<string, boolean>) => JSON.stringify({ harnesses: [{ scope: "user", capabilities, configured, harness: "codex", user: { config_path: "/h/.codex/hooks.json", present: false, entries } }] });
const projectStatus = (entries: unknown[], configured: Record<string, boolean>) => JSON.stringify({ harnesses: [{ scope: "project", capabilities, configured, harness: "codex", config: { config_path: "/w/.codex/hooks.json", present: false, entries } }] });
const none = { contract: false, attention_start: false, attention_end: false };

test("a Codex hook written before Kata 0.27.0 reads as outdated, not as attention only", async () => {
	const hooks = await readAgentHooks(async () => userStatus(staleEntries, { contract: false, attention_start: false, attention_end: true }), "codex");
	expect(hooks.contract).toEqual({ kind: "outdated", scope: "user" });
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "user" });
	expect(hookText(hooks.contract, "codex")).toBe("kata hook (user), outdated — run kata agent-hook install codex");
});

test("a project-scope Codex hook Kata no longer counts reads as outdated at project scope", async () => {
	const hooks = await readAgentHooks(async args => args.includes("project") ? projectStatus(staleEntries, { contract: false, attention_start: false, attention_end: true }) : userStatus([], none), "codex");
	expect(hooks.contract).toEqual({ kind: "outdated", scope: "project" });
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "project" });
});

test("a working hook in one scope wins over an outdated one in the other, on both rows", async () => {
	const good = [entry("attention", "SessionEnd", ""), entry("contract", "SessionStart", "startup|resume|clear|compact|fork"), entry("attention", "SessionStart", "startup|resume|clear|fork")];
	const all = { contract: true, attention_start: true, attention_end: true };
	const read = (userSide: string, projectSide: string) => readAgentHooks(async args => args.includes("project") ? projectSide : userSide, "codex");
	const staleUser = userStatus(staleEntries, { contract: false, attention_start: false, attention_end: true });
	const goodProject = projectStatus(good, all);
	expect(await read(staleUser, goodProject)).toMatchObject({ contract: { kind: "hook", scope: "project" }, attention: { kind: "hook", scope: "project" } });
	expect(await read(userStatus(good, all), projectStatus(staleEntries, { contract: false, attention_start: false, attention_end: true }))).toMatchObject({ contract: { kind: "hook", scope: "user" }, attention: { kind: "hook", scope: "user" } });
});

test("a 0.26.0 --contract=false install (stale start, no contract entry) reads as attention only on the contract row and outdated on the attention row", async () => {
	const stale = [staleEntries[0], staleEntries[2]];
	const hooks = await readAgentHooks(async args => args.includes("project") ? projectStatus([], none) : userStatus(stale, { contract: false, attention_start: false, attention_end: true }), "codex");
	expect(hooks.contract).toEqual({ kind: "attention", scope: "user" });
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "user" });
});

test("a user contract hook with a stale start entry still reads its attention row as outdated", async () => {
	const hooks = await readAgentHooks(async args => args.includes("project") ? projectStatus([], none) : userStatus(staleEntries, { contract: true, attention_start: false, attention_end: true }), "codex");
	expect(hooks.contract).toEqual({ kind: "hook", scope: "user" });
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "user" });
});

test("a working project attention-only hook beats a stale user one on both rows", async () => {
	const goodAttention = [staleEntries[0], entry("attention", "SessionStart", "startup|resume|clear|fork")];
	const hooks = await readAgentHooks(async args => args.includes("project")
		? projectStatus(goodAttention, { contract: false, attention_start: true, attention_end: true })
		: userStatus([staleEntries[0], staleEntries[2]], { contract: false, attention_start: false, attention_end: true }), "codex");
	expect(hooks.contract).toEqual({ kind: "attention", scope: "project" });
	expect(hooks.attention).toEqual({ kind: "hook", scope: "project" });
});

test("an attention entry on SessionEnd alone that Kata does not count reads as an outdated end", async () => {
	const hooks = await readAgentHooks(async () => userStatus([entry("attention", "SessionEnd", "")], { contract: false, attention_start: false, attention_end: false }), "codex");
	expect(hooks.attention).toEqual({ kind: "outdated", scope: "user" });
	expect(hooks.contract).toEqual({ kind: "none" });
});

test("a Codex hook with attention entries and no contract entry still reads as attention only", async () => {
	const hooks = await readAgentHooks(async () => userStatus([staleEntries[0], entry("attention", "SessionStart", "startup|resume|clear|fork")], { contract: false, attention_start: true, attention_end: true }), "codex");
	expect(hooks.contract).toEqual({ kind: "attention", scope: "user" });
	expect(hooks.attention).toEqual({ kind: "hook", scope: "user" });
});

test("an unknown hook gives Kata's own reason, not the plugin's words around it", async () => {
	const detail = "database /home/someone/.kata/kata.db is locked by another process (run kata daemon stop)";
	const read = async () => { throw new KataError(`kata agent-hook failed: ${detail}`, { exit: 1, detail }); };
	expect(await readAgentHook(read, "claude")).toEqual({ kind: "unknown", reason: detail });
});

test("a long reason from Kata keeps the variable to check", async () => {
	const check = ' (check KATA_TEAMMATE="a b")', detail = "teammate must be a name ".repeat(20);
	const read = async () => { throw new KataError(`kata agent-hook failed: ${detail}${check}`, { exit: 3, detail, check }); };
	const hook = await readAgentHook(read, "claude");
	expect(hook.kind === "unknown" && hook.reason).toEndWith(check);
});
