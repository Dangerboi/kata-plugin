import { expect, test } from "bun:test";
import { updatePlanEnabled } from "../../plugins/codex/src/codex-config";
import { MCP_VERBS, MCP_WRITES } from "../../plugins/codex/core/mcp";
import { payload, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { E, CONFIGURED_HOME, hook, planFixture, bunlessLauncher, contextOf, mcpCall, COMMENT } from "./codex-host";

// The launcher without a usable Bun, and how update_plan and project trust are read from Codex config.

// A bun stand-in that reports `version` for --version and, for anything else, exits 0 printing nothing.
const shim = (file: string, version: string) => { writeFileSync(file, `#!/bin/sh\n[ "$1" = "--version" ] && echo ${version}\nexit 0\n`); chmodSync(file, 0o755); };

test("the launcher without Bun says so at SessionStart, denies guarded tools and a subagent's Kata writes, and stays silent elsewhere", { timeout: 60000 }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-launcher-"));
  try {
    const launcher = bunlessLauncher(dir);
    const start = launcher.hook(E.start());
    expect(start.status).toBe(0);
    const message = JSON.parse(start.stdout);
    expect(validate(schemaOf("session-start.command.output.schema.json"), message)).toEqual([]);
    expect(message.systemMessage).toContain("Bun 1.4 or later (not found)");
    const denial = (event: Record<string, unknown>) => {
      const denied = launcher.hook(event);
      expect(denied.status).toBe(0);
      const output = JSON.parse(denied.stdout);
      expect(validate(schemaOf("pre-tool-use.command.output.schema.json"), output)).toEqual([]);
      return output.hookSpecificOutput;
    };
    for (const pre of [E.bashPre(), E.patchPre(), E.planPre()]) expect(denial(pre)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/Bun 1\.4.*every Bash/i) });
    // A subagent's Kata write goes under its own teammate, which only the hook can add; the lead's call runs as it is.
    for (const verb of MCP_VERBS) {
      const child = mcpCall(`mcp__kata__kata_${verb}`, COMMENT, { agent_id: "child-a" });
      if (MCP_WRITES.includes(verb)) expect(denial(child), verb).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Bun 1.4") });
      else expect(launcher.hook(child), verb).toMatchObject({ status: 0, stdout: "" });
      expect(launcher.hook(mcpCall(`mcp__kata__kata_${verb}`, COMMENT)), verb).toMatchObject({ status: 0, stdout: "" });
    }
    for (const quiet of [payload("post-tool-use-bash.json"), E.spawnPre(), E.stop(), E.end()]) expect(launcher.hook(quiet)).toMatchObject({ status: 0, stdout: "" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the launcher names the Bun version it found when that is older than 1.4, and runs a new enough one", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-launcher-"));
  try {
    const launcher = bunlessLauncher(dir), bun = path.join(launcher.bin, "bun");
    shim(bun, "1.3.0");
    expect(JSON.parse(launcher.hook(E.start()).stdout).systemMessage).toContain("Bun 1.4 or later (found 1.3.0)");
    shim(bun, "1.3.9");
    expect(JSON.parse(launcher.hook(E.bashPre()).stdout).hookSpecificOutput.permissionDecisionReason).toContain("found 1.3.9");
    // A stand-in 1.4 Bun is run on the hook script, with stdin passed through.
    shim(bun, "1.4.0");
    expect(launcher.hook(E.start()).stdout).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the launcher runs the first Bun that is new enough, so an old Bun on the PATH does not hide a good one in an install folder", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-order-"));
  try {
    const launcher = bunlessLauncher(dir), install = path.join(dir, "install", "bin"), data = path.join(dir, "data");
    mkdirSync(install, { recursive: true });
    shim(path.join(launcher.bin, "bun"), "1.2.0");
    symlinkSync(process.execPath, path.join(install, "bun"));
    const run = (event: Record<string, unknown>) => launcher.hook(event, { BUN_INSTALL: path.join(dir, "install"), PLUGIN_DATA: data, CODEX_HOME: CONFIGURED_HOME });
    const ran = run(E.bashPre({ cwd: dir }));
    expect(ran.status).toBe(0);
    // The hook ran (it records its event) instead of the launcher refusing for the old Bun first on the PATH.
    expect(ran.stdout).not.toContain("needs Bun");
    expect(JSON.parse(readFileSync(path.join(data, "last-hook.json"), "utf8"))).toMatchObject({ event: "PreToolUse" });
    // None new enough: the message names the first Bun seen, the PATH's.
    rmSync(path.join(install, "bun"));
    shim(path.join(install, "bun"), "1.3.0");
    expect(JSON.parse(run(E.start()).stdout).systemMessage).toContain("(found 1.2.0)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the config reading of update_plan follows the table, dotted, inline and profile forms", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-config-"));
  try {
    // What update_plan reads as for a user config of this text.
    const reading = async (text: string) => { writeFileSync(path.join(dir, "config.toml"), text); return (await updatePlanEnabled({ CODEX_HOME: dir })).enabled; };
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toEqual({ enabled: "no", file: path.join(dir, "config.toml") });
    expect(await reading("")).toBe("no");
    expect(await reading('model = "x"\n[tools]\nweb = true\n')).toBe("no");
    expect(await reading("[tools.update_plan]\nenabled = false\n")).toBe("no");
    expect(await reading("[tools.update_plan]\nenabled = true # on\n")).toBe("yes");
    expect(await reading('[a]\nx = 1\n[b]\ny = "[tools.update_plan]"\n[ tools . "update_plan" ] # plan\nenabled = true\n[c]\nenabled = false\n')).toBe("yes");
    expect(await reading("tools.update_plan.enabled = true\n")).toBe("yes");
    expect(await reading("[tools]\nupdate_plan = { enabled = true }\n")).toBe("yes");
    // `enabled = true` of another table is not update_plan's.
    expect(await reading("[features]\nenabled = true\n")).toBe("no");
    // A profile may turn it on without the config's own table saying so.
    expect(await reading("[profiles.work.tools.update_plan]\nenabled = true\n")).toBe("unknown");
    // Text inside a multiline string, in either quoting style, is not a setting.
    for (const q of ['"""', "'''"]) {
      expect(await reading(`tools.update_plan.enabled = true\ndeveloper_instructions = ${q}\n[tools.update_plan]\nenabled = false\n${q}\n`)).toBe("yes");
      expect(await reading(`tools.update_plan.enabled = false\ndeveloper_instructions = ${q}\n[tools.update_plan]\nenabled = true\n${q}\n`)).toBe("no");
      expect(await reading(`developer_instructions = ${q}\nprofiles.x.update_plan\n${q}\n[tools.update_plan]\nenabled = true\n`)).toBe("yes");
    }
    // A quote inside the string, an escaped delimiter and a comment's quotes do not end or start it early.
    expect(await reading('x = """\\"""\n[tools.update_plan]\nenabled = false\n"""\ntools.update_plan.enabled = true\n')).toBe("yes");
    expect(await reading('# """\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading('x = """a"""\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading("x = '''a'''\n[tools.update_plan]\nenabled = true\n")).toBe("yes");
    // A line of a multiline array that looks like a header is not one.
    expect(await reading("[tools.update_plan]\nlist = [\n  [1, 2],\n  [3, 4]\n]\nenabled = true\n")).toBe("yes");
    expect(await reading("[tools.update_plan]\nlist = [\n  [1, 2],\n  [3]\n]\nenabled = true\n")).toBe("yes");
    expect(await reading('[tools.update_plan]\nlist = [\n  ["x"], # row\n  ["a]b"]\n]\nenabled = true\n')).toBe("yes");
    // A multiline string may end in one or two quotes before its delimiter; the line's own brackets still close.
    expect(await reading('list = ["""a""""]\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading("list = ['''a''''']\n[tools.update_plan]\nenabled = true\n")).toBe("yes");
    rmSync(path.join(dir, "config.toml"));
    mkdirSync(path.join(dir, "config.toml"));
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toEqual({ enabled: "unknown", file: path.join(dir, "config.toml") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A folder Codex takes for a repository: its `.git` holds a HEAD.
const gitRepo = (folder: string) => { mkdirSync(path.join(folder, ".git"), { recursive: true }); writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n"); };
const trusting = (folder: string, rest = "") => `${rest}[projects."${folder}"]\ntrust_level = "trusted"\n`;

test("the update_plan notice stays quiet when a trusted project's own config enables it, names the file that decided, and ignores an untrusted project", { timeout: 60000 }, () => {
  const f = planFixture("project-config-lead");
  try {
    const home = path.join(f.root, "codex-home"), userConfig = path.join(home, "config.toml");
    mkdirSync(home);
    const env = { ...f.env, CODEX_HOME: home };
    const notice = (cwd: string, session: string) => contextOf(hook(f.root, env, { ...E.start(), session_id: session, cwd }).stdout);
    const sub = path.join(f.root, "pkg", "deep"), project = path.join(f.root, ".codex", "config.toml");
    mkdirSync(sub, { recursive: true });
    gitRepo(f.root);
    mkdirSync(path.join(f.root, ".codex"));
    writeFileSync(project, "[tools.update_plan]\nenabled = true\n");
    // Not trusted: Codex skips the project's layers, so its `enabled = true` does not count and the user's config is the file to change.
    expect(notice(sub, "pc-1")).toContain(`update_plan is not enabled in ${userConfig};`);
    writeFileSync(userConfig, trusting(f.root));
    expect(notice(sub, "pc-2")).not.toContain("update_plan is not enabled");
    // The project says no: it is the file to change.
    writeFileSync(project, "[tools.update_plan]\nenabled = false\n");
    expect(notice(sub, "pc-3")).toContain(`update_plan is not enabled in ${project};`);
    rmSync(path.join(f.root, ".codex"), { recursive: true });
    expect(notice(sub, "pc-4")).toContain(`update_plan is not enabled in ${userConfig};`);
  } finally { f.close(); }
});

test("a trust example inside a multiline string of the user config does not trust the project", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-layers-"));
  try {
    mkdirSync(path.join(dir, ".codex"));
    mkdirSync(path.join(dir, "home"));
    gitRepo(dir);
    const env = { CODEX_HOME: path.join(dir, "home") }, user = path.join(dir, "home", "config.toml");
    writeFileSync(path.join(dir, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
    for (const q of ['"""', "'''"]) {
      writeFileSync(user, `developer_instructions = ${q}\n${trusting(dir)}${q}\n`);
      expect(await updatePlanEnabled(env, dir)).toEqual({ enabled: "no", file: user });
    }
    writeFileSync(user, trusting(dir));
    expect(await updatePlanEnabled(env, dir)).toEqual({ enabled: "yes", file: path.join(dir, ".codex", "config.toml") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a project config that enables update_plan reads as yes and one that cannot be read as unknown", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-layers-"));
  try {
    const sub = path.join(dir, "a", "b");
    mkdirSync(sub, { recursive: true });
    gitRepo(dir);
    mkdirSync(path.join(dir, "a", ".codex"));
    mkdirSync(path.join(dir, "home"));
    const env = { CODEX_HOME: path.join(dir, "home") }, user = path.join(dir, "home", "config.toml"), layer = path.join(dir, "a", ".codex", "config.toml");
    writeFileSync(user, trusting(dir));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
    writeFileSync(layer, "[tools.update_plan]\nenabled = true\n");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: layer });
    writeFileSync(layer, "[profiles.x.tools.update_plan]\nenabled = true\n");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "unknown", file: layer });
    // Untrusted: the layer is not read at all.
    writeFileSync(user, 'model = "x"\n');
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
    writeFileSync(layer, "[tools.update_plan]\nenabled = true\n");
    writeFileSync(user, `[projects."${dir}"]\ntrust_level = "untrusted"\n`);
    expect((await updatePlanEnabled(env, sub)).enabled).toBe("no");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the nearest config layer that sets update_plan wins over outer layers and the user's, in a trusted project", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-precedence-"));
  try {
    const sub = path.join(dir, "a", "b");
    mkdirSync(sub, { recursive: true });
    gitRepo(dir);
    mkdirSync(path.join(dir, ".codex"));
    mkdirSync(path.join(dir, "a", "b", ".codex"));
    mkdirSync(path.join(dir, "home"));
    const env = { CODEX_HOME: path.join(dir, "home") };
    const on = "[tools.update_plan]\nenabled = true\n", off = "[tools.update_plan]\nenabled = false\n";
    const user = path.join(dir, "home", "config.toml"), outer = path.join(dir, ".codex", "config.toml"), inner = path.join(dir, "a", "b", ".codex", "config.toml");
    // The trust table sits in the user config after the setting, as `codex` writes it.
    writeFileSync(user, trusting(dir, on + "\n"));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: user });
    writeFileSync(outer, off);
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: outer });
    writeFileSync(inner, on);
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: inner });
    writeFileSync(user, trusting(dir, off + "\n"));
    writeFileSync(outer, "");
    writeFileSync(inner, "");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the user's project trust is read by exact path from the table, dotted and inline spellings, and a later entry replaces an earlier one", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-spelling-"));
  try {
    // Whether a repository whose own layer enables update_plan counts that layer under this user config.
    const trusted = async (name: string, config: (folder: string) => string) => {
      const folder = path.join(dir, name), home = path.join(dir, `home of ${name}`);
      gitRepo(folder);
      mkdirSync(path.join(folder, ".codex"));
      writeFileSync(path.join(folder, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
      mkdirSync(home);
      writeFileSync(path.join(home, "config.toml"), config(folder));
      return (await updatePlanEnabled({ CODEX_HOME: home }, folder)).enabled === "yes";
    };
    expect(await trusted("a b", folder => `[projects."${folder}"]\ntrust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("c", folder => `[projects.'${folder}']\ntrust_level = "untrusted"\n`)).toBe(false);
    expect(await trusted("d", folder => `[projects]\n"${folder}" = { trust_level = "trusted" }\n`)).toBe(true);
    expect(await trusted("e", folder => `[projects]\n"${folder}".trust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("f", folder => `projects."${folder}".trust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("g", () => `[other]\ntrust_level = "trusted"\n`)).toBe(false);
    expect(await trusted("h", folder => `[projects."${folder}"]\ntrust_level = "trusted"\ntrust_level = "untrusted"\n`)).toBe(false);
    expect(await trusted("i", () => "")).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Codex's project trust is exact: a trusted parent does not trust a project, a trusted subfolder loads only its own layer, and a linked worktree follows its main repository", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-"));
  try {
    const on = "[tools.update_plan]\nenabled = true\n", off = "[tools.update_plan]\nenabled = false\n";
    const env = { CODEX_HOME: path.join(dir, "home") };
    mkdirSync(env.CODEX_HOME);
    const user = path.join(env.CODEX_HOME, "config.toml");
    const layer = (folder: string, text: string) => { mkdirSync(path.join(folder, ".codex"), { recursive: true }); writeFileSync(path.join(folder, ".codex", "config.toml"), text); return path.join(folder, ".codex", "config.toml"); };
    // A trusted parent folder is not a trusted project.
    const app = path.join(dir, "Code", "app");
    gitRepo(app);
    layer(app, on);
    writeFileSync(user, trusting(path.join(dir, "Code")));
    expect(await updatePlanEnabled(env, app)).toEqual({ enabled: "no", file: user });
    writeFileSync(user, trusting(app));
    expect((await updatePlanEnabled(env, app)).enabled).toBe("yes");
    // A trusted subfolder under a root that is not trusted loads its own layer only.
    const sub = path.join(app, "pkg");
    layer(app, off);
    const subLayer = layer(sub, on);
    writeFileSync(user, trusting(sub));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: subLayer });
    writeFileSync(user, trusting(sub, `[projects."${app}"]\ntrust_level = "untrusted"\n`));
    expect((await updatePlanEnabled(env, sub)).file).toBe(subLayer);
    // A linked worktree of a trusted repository loads its layers; the worktree's own path need not be listed.
    const main = path.join(dir, "main"), tree = path.join(dir, "tree");
    mkdirSync(main);
    const git = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" }).status).toBe(0);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", tree);
    const treeLayer = layer(tree, on);
    writeFileSync(user, 'model = "x"\n');
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "no", file: user });
    // Git writes the physical main path into the worktree's pointer (a tmp folder can be an alias, as /tmp is on macOS), so the entry names the physical path.
    writeFileSync(user, trusting(realpathSync(main)));
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "yes", file: treeLayer });
    // A worktree of a repository whose git folder lives apart (`--separate-git-dir`, its `.git` a file): the main checkout's file is read to find it.
    const apart = path.join(dir, "apart"), apartTree = path.join(dir, "apart-tree");
    mkdirSync(apart);
    expect(spawnSync("git", ["init", "-q", `--separate-git-dir=${path.join(apart, ".gitdata")}`, apart], { encoding: "utf8" }).status).toBe(0);
    const inApart = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: apart, encoding: "utf8" }).status).toBe(0);
    inApart("commit", "-q", "--allow-empty", "-m", "x");
    inApart("worktree", "add", "-q", apartTree);
    const apartLayer = layer(apartTree, on);
    expect((await updatePlanEnabled(env, apartTree)).enabled).toBe("no");
    writeFileSync(user, trusting(realpathSync(apart)));
    expect(await updatePlanEnabled(env, apartTree)).toEqual({ enabled: "yes", file: apartLayer });
    // The main checkout's `.git` file may name its git folder through a link: Codex follows it.
    const viaLink = path.join(dir, "via-link"), viaLinkTree = path.join(dir, "via-link-tree");
    mkdirSync(viaLink);
    expect(spawnSync("git", ["init", "-q", `--separate-git-dir=${path.join(viaLink, ".gitdata")}`, viaLink], { encoding: "utf8" }).status).toBe(0);
    const inLink = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: viaLink, encoding: "utf8" }).status).toBe(0);
    inLink("commit", "-q", "--allow-empty", "-m", "x");
    inLink("worktree", "add", "-q", viaLinkTree);
    symlinkSync(path.join(viaLink, ".gitdata"), path.join(viaLink, "gitlink"));
    writeFileSync(path.join(viaLink, ".git"), "gitdir: gitlink\n");
    const viaLinkLayer = layer(viaLinkTree, on);
    writeFileSync(user, trusting(realpathSync(viaLink)));
    expect(await updatePlanEnabled(env, viaLinkTree)).toEqual({ enabled: "yes", file: viaLinkLayer });
    // A `.git` folder without a HEAD is no project root: the outer repository is, and the layers run down from it.
    const outer = path.join(dir, "outer"), inner = path.join(outer, "app");
    mkdirSync(path.join(outer, ".git"), { recursive: true });
    writeFileSync(path.join(outer, ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(path.join(inner, ".git"), { recursive: true });
    const outerLayer = layer(outer, on);
    writeFileSync(user, trusting(outer));
    expect(await updatePlanEnabled(env, inner)).toEqual({ enabled: "yes", file: outerLayer });
    // A `.git` file that is a link is refused, as a worktree's pointer.
    const linked = path.join(dir, "linked");
    mkdirSync(linked);
    symlinkSync(path.join(tree, ".git"), path.join(linked, ".git"));
    layer(linked, on);
    writeFileSync(user, trusting(realpathSync(main)));
    expect((await updatePlanEnabled(env, linked)).enabled).toBe("no");
    // A checkout that only claims to be a worktree of it is not.
    const fake = path.join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(path.join(fake, ".git"), `gitdir: ${path.join(main, ".git")}\n`);
    layer(fake, on);
    expect((await updatePlanEnabled(env, fake)).enabled).toBe("no");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the plugin's own exact-path match: an alias spelling of the main checkout trusts nothing (this pins the plugin, not Codex)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-alias-"));
  try {
    const env = { CODEX_HOME: path.join(dir, "home") };
    mkdirSync(env.CODEX_HOME);
    const user = path.join(env.CODEX_HOME, "config.toml");
    const main = path.join(dir, "main"), tree = path.join(dir, "tree");
    mkdirSync(main);
    const git = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" }).status).toBe(0);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", tree);
    mkdirSync(path.join(tree, ".codex"));
    writeFileSync(path.join(tree, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
    const alias = path.join(dir, "main-alias");
    symlinkSync(main, alias);
    writeFileSync(user, trusting(alias));
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "no", file: user });
    writeFileSync(user, trusting(realpathSync(main)));
    expect((await updatePlanEnabled(env, tree)).enabled).toBe("yes");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
