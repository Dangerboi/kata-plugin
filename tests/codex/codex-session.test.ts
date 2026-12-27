import { expect, test } from "bun:test";
import { LIMITS } from "../../plugins/codex/core/limits";
import { schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { PLUGIN_VERSION } from "../../plugins/codex/core/version";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { E, CONFIGURED_HOME, planFixture, bunlessLauncher, hookStatus, contextOf, hookEnv } from "./codex-host";

// Session files, saved state, startup warnings and hooks that read or answer unusual input.

test("hooks.json's timeouts leave room for the hook's own budgets", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of Object.keys(hooks)) {
    const budget = event === "SessionEnd" ? LIMITS.fileHookCodexEndMs : LIMITS.fileHookCodexMs;
    expect(budget, event).toBeLessThan(hooks[event][0].hooks[0].timeout * 1000);
  }
});

test("a lead's SessionStart removes session files and lock folders older than the keep limit, never a recent one or its own", () => {
  const f = planFixture("prune-lead");
  try {
    const dir = path.join(f.root, "session"), old = (Date.now() - 365 * 86_400_000) / 1000;
    const age = (name: string, mtime: number) => { utimesSync(path.join(dir, name), mtime, mtime); };
    writeFileSync(path.join(dir, "old.json"), "{}");
    mkdirSync(path.join(dir, "old.json.lock"));
    writeFileSync(path.join(dir, "recent.json"), "{}");
    for (const name of ["old.json", "old.json.lock", "prune-lead.json"]) age(name, old);
    expect(f.run(E.start()).status).toBe(0);
    expect(existsSync(path.join(dir, "old.json"))).toBe(false);
    expect(existsSync(path.join(dir, "old.json.lock"))).toBe(false);
    expect(existsSync(path.join(dir, "recent.json"))).toBe(true);
    expect(existsSync(path.join(dir, "prune-lead.json"))).toBe(true);
    // A delegate's start prunes nothing.
    writeFileSync(path.join(dir, "old2.json"), "{}");
    age("old2.json", old);
    f.run(E.subStart({ agent_id: "child-x", transcript_path: "/nope" }));
    expect(existsSync(path.join(dir, "old2.json"))).toBe(true);
  } finally { f.close(); }
});

test("a session started while Kata cannot be run tells the user so in the hook's system message, once", { timeout: 30000 }, () => {
  const f = planFixture("outage-lead", false);
  try {
    f.env.KATA_CODEX_EXECUTABLE = path.join(f.root, "no-such-kata");
    const first = f.run(E.start());
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout).systemMessage).toContain("Kata cannot be started");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).not.toContain("Kata cannot be started");
  } finally { f.close(); }
});

test("a session started with a Kata below the minimum names the found version and the minimum in the hook's system message", { timeout: 30000 }, () => {
  const f = planFixture("old-kata-lead", false);
  try {
    writeFileSync(path.join(f.root, "version"), "0.27.9");
    expect(JSON.parse(f.run(E.start()).stdout).systemMessage).toContain("Kata 0.27.9 is below the minimum 0.28.0");
  } finally { f.close(); }
});

// The warning's command is run as the user would paste it, from a plugin folder whose path holds spaces.
const spacedPlugin = (f: { root: string; env: NodeJS.ProcessEnv }) => {
  const plugin = path.join(f.root, "plugin folder", "kata codex");
  mkdirSync(path.dirname(plugin), { recursive: true });
  cpSync(path.resolve(import.meta.dir, "../../plugins/codex"), plugin, { recursive: true });
  const run = spawnSync("sh", [path.join(plugin, "src/run.sh"), "hook"], { cwd: f.root, input: JSON.stringify({ ...E.start(), session_id: "spaced-lead", cwd: f.root }), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
  const message: string = JSON.parse(run.stdout).systemMessage;
  expect(message).not.toContain("/kata status");
  expect(message).toContain("contract hook is not set up");
  expect(message).toEndWith(`For more, run sh '${realpathSync(plugin)}/src/run.sh' status --data '${f.root}'`);
  const command = message.slice(message.indexOf("For more, run ") + "For more, run ".length);
  expect(command).toContain(` --data '${f.root}'`);
  // Run as pasted: no PLUGIN_DATA, and a newer data folder of another install in the Codex home, which must not be picked.
  const home = path.join(f.root, "codex-home");
  mkdirSync(path.join(home, "plugins", "data", "kata-codex-other"), { recursive: true });
  const { PLUGIN_DATA: _dropped, ...pasted } = hookEnv();
  const status = spawnSync("sh", ["-c", command], { cwd: f.root, encoding: "utf8", env: { ...pasted, CODEX_HOME: home, KATA_CODEX_EXECUTABLE: f.env.KATA_CODEX_EXECUTABLE } });
  expect(status.stdout).toMatch(new RegExp(`^state +${f.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m"));
  expect(status.stdout).toContain(`kata-codex ${PLUGIN_VERSION}`);
};

test("the startup warning for a missing contract hook names a status command that runs from a plugin path with spaces", { timeout: 30000 }, () => {
  const f = planFixture("spaced-hook", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    spacedPlugin(f);
  } finally { f.close(); }
});

test("without PLUGIN_DATA the startup warning's status command names the data folder the hook writes", { timeout: 30000 }, () => {
  const f = planFixture("unset-data", false);
  try {
    writeFileSync(path.join(f.root, "daemon-down"), "");
    const state = path.join(f.root, "xdg state");
    f.env.PLUGIN_DATA = "";
    f.env.XDG_STATE_HOME = state;
    const result = f.run(E.start());
    expect(JSON.parse(result.stdout).systemMessage).toEndWith(` status --data '${path.join(state, "kata-codex")}'`);
  } finally { f.close(); }
});

test("a saved state that is not valid is moved aside, not overwritten, and the session starts again", { timeout: 30000 }, () => {
  const f = planFixture("corrupt-lead", false);
  try {
    const file = path.join(f.root, "session", "corrupt-lead.json");
    writeFileSync(file, '{"entries": [');
    const result = f.run(E.prompt({ prompt: "Continue" }));
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("moved to");
    const kept = readdirSync(path.join(f.root, "session")).filter(name => name.startsWith("corrupt-lead.json.corrupt-"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(f.root, "session", kept[0]!), "utf8")).toBe('{"entries": [');
    expect(() => JSON.parse(readFileSync(file, "utf8"))).not.toThrow();
  } finally { f.close(); }
});

test("a saved state that cannot be read is an error, never an empty session that overwrites it", { timeout: 30000 }, () => {
  const f = planFixture("unreadable-lead");
  try {
    // The state's name holds a folder, which cannot be read whoever runs the test.
    const file = path.join(f.root, "session", "unreadable-lead.json");
    rmSync(file);
    mkdirSync(file);
    const result = f.run(E.prompt({ prompt: "Continue" }));
    expect(result.stderr).toContain("EISDIR");
    expect(readdirSync(file)).toEqual([]);
  } finally { f.close(); }
});

test("the launcher's status run without Bun prints the Bun message and exits though its stdin never closes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-status-sh-"));
  const launcher = bunlessLauncher(dir);
  // A hook's stdin is closed; a status run's may never be, and a launcher that read it would never exit (the test would time out).
  const child = spawn(path.join(launcher.bin, "sh"), [launcher.script, "status"], { env: launcher.env, stdio: ["pipe", "pipe", "ignore"] });
  try {
    let stdout = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    const { promise: exited, resolve } = Promise.withResolvers<number | null>();
    child.on("exit", resolve);
    expect(await exited).toBe(0);
    expect(stdout).toContain("kata-codex needs Bun 1.4 or later (not found)");
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

test("after a compaction the rules, plan and assignment go out again, for the lead and for a subagent alone", { timeout: 40000 }, () => {
  const f = planFixture("compact-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    expect(contextOf(f.run(E.start()).stdout)).toContain("update_plan list is mirrored");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    const compacted = f.run(E.compact());
    expect(compacted.status).toBe(0);
    expect(compacted.stdout).toBe("");
    const again = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
    expect(again).toContain("update_plan list is mirrored");
    expect(again).toContain("Count the files (demo#ab12)");
    // A subagent's compaction resets only its own context.
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go" })).stdout).toBe("");
    expect(f.run(E.compact({ agent_id: "child-a", agent_type: "default" })).stdout).toBe("");
    expect(contextOf(f.run(E.prompt({ agent_id: "child-a", prompt: "Go" })).stdout)).toContain("demo#ab12");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
  } finally { f.close(); }
});

test("only the hooks that can carry context get a context limit, and a compaction hook is registered", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "SubagentStart"]) expect(hooks[event][0].hooks[0].additionalContextLimit, event).toBeGreaterThan(2500);
  for (const event of ["PreToolUse", "Stop", "SubagentStop", "SessionEnd", "PostCompact"]) expect(hooks[event][0].hooks[0].additionalContextLimit, event).toBeUndefined();
  expect(hooks.PostCompact[0].hooks[0].command).toBe('sh "$PLUGIN_ROOT/src/run.sh" hook');
});

test("every Codex hook says in a few words what it does", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks as Record<string, { hooks: { statusMessage?: string }[] }[]>;
  for (const [event, groups] of Object.entries(hooks)) for (const hook of groups.flatMap(group => group.hooks)) {
    expect(hook.statusMessage, event).toContain("Kata");
    expect(hook.statusMessage!.split(" ").length, event).toBeLessThanOrEqual(5);
  }
});

test("an answer larger than a pipe buffer arrives whole", { timeout: 40000 }, () => {
  const marker = "END-OF-TITLE";
  const f = planFixture("large-lead", true, ["A".repeat(150_000) + marker, "Write the docs"]);
  try {
    const result = f.run(E.start());
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(150_000);
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext as string;
    expect(context).toContain(marker);
  } finally { f.close(); }
});

test("input that is not JSON still refuses a guarded tool it can name, and does nothing for the rest", { timeout: 30000 }, () => {
  const f = planFixture("garbled-lead");
  try {
    const run = (text: string) => spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], { cwd: path.resolve(import.meta.dir, "../.."), input: text, encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
    const denied = run('{"hook_event_name":"PreToolUse","session_id":"x","tool_name":"Bash","tool_input":{"command":"kata li');
    expect(denied.status).toBe(0);
    expect(validate(schemaOf("pre-tool-use.command.output.schema.json"), JSON.parse(denied.stdout))).toEqual([]);
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(denied.stderr).toContain("could not be read as JSON");
    const quiet = run('{"hook_event_name":"Stop","last_assistant_message":"Do');
    expect(quiet).toMatchObject({ status: 0, stdout: "" });
    expect(run("not json at all")).toMatchObject({ status: 0, stdout: "" });
  } finally { f.close(); }
});
