import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { realKata } from "../support/kata-fixture";
import { ompHost, setPluginSettings } from "./omp-host";
import { loadPluginSettings, resolveSettings } from "../../plugins/oh-my-pi/src/settings";

const store = realKata({ prefix: "omp-settings", author: "actor-a", project: "omptest" });
const { cwd, run } = store;
afterEach(() => { setPluginSettings(() => ({})); });

test("a padded legacy guard variable overrides a stored block setting", async () => {
  setPluginSettings(() => ({ refGuard: "block" }));
  process.env.KATA_REF_GUARD = " OFF ";
  const app = ompHost({ cwd, run: args => run(args), sid: "settings-padded" });
  await app.event("session_start");
  const ref = await app.init(["Padded guard task"]);
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/padded.ts`, content: ref } })).toBeUndefined();
});

test("a padded, mixed-case block guard variable still blocks over a stored off setting", async () => {
  setPluginSettings(() => ({ refGuard: "off" }));
  process.env.KATA_REF_GUARD = " Block ";
  try {
    const app = ompHost({ cwd, run: args => run(args), sid: "settings-block-case" });
    await app.event("session_start");
    const ref = await app.init(["Block case task"]);
    expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/case.ts`, content: ref } })).toMatchObject({ block: true });
  } finally { delete process.env.KATA_REF_GUARD; }
});

test("an environment variable beats the stored setting, and an unrecognised one falls back to the stored setting", () => {
  const stored = { defaultProject: " Mixed Project ", liveInbox: "false", refGuard: "block" };
  expect(resolveSettings(stored, {}).env("KATA_DEFAULT_PROJECT")).toBe("Mixed Project");
  expect(resolveSettings(stored, { KATA_DEFAULT_PROJECT: "" }).env("KATA_DEFAULT_PROJECT")).toBe("");
  expect(resolveSettings(stored, { KATA_OMP_LIVE_INBOX: " ON " }).on("liveInbox")).toBe(true);
  expect(resolveSettings({ refGuard: "off" }, { KATA_REF_GUARD: " YES " }).env("KATA_REF_GUARD")).toBe("on");
  expect(resolveSettings(stored, { KATA_REF_GUARD: "0" }).env("KATA_REF_GUARD")).toBe("off");
  for (const spelling of ["false", "no", " FALSE ", "No"]) expect(resolveSettings(stored, { KATA_REF_GUARD: spelling }).env("KATA_REF_GUARD")).toBe("off");
  for (const spelling of ["1", "true", "on", "yes"]) expect(resolveSettings({ refGuard: "off" }, { KATA_REF_GUARD: spelling }).env("KATA_REF_GUARD")).toBe("on");
  expect(resolveSettings({ refGuard: "yes" }, {}).env("KATA_REF_GUARD")).toBe("on");
  expect(resolveSettings(stored, { KATA_OMP_LIVE_INBOX: "bad", KATA_REF_GUARD: "bogus" }).on("liveInbox")).toBe(false);
  expect(resolveSettings({ refGuard: "off" }, { KATA_REF_GUARD: "bogus" }).env("KATA_REF_GUARD")).toBe("off");
  expect(resolveSettings(stored, { KATA_REF_GUARD: "bogus" }).env("KATA_REF_GUARD")).toBe("on");
  expect(resolveSettings({}, {}).env("KATA_REF_GUARD")).toBeUndefined();
});

test("a stored or variable liveInbox is read by the switch spellings", () => {
  for (const [input, expected] of [["0", false], ["false", false], ["off", false], ["no", false], ["1", true], ["true", true], ["on", true], ["yes", true]] as const) {
    expect(resolveSettings({ liveInbox: input }, {}).on("liveInbox"), input).toBe(expected);
    expect(resolveSettings({ liveInbox: !expected }, { KATA_OMP_LIVE_INBOX: input }).on("liveInbox"), input).toBe(expected);
  }
});

test("stored settings are read once while environment values are read live", () => {
  const snapshot = { defaultProject: "initial", liveInbox: false, refGuard: "off" };
  const env: Record<string, string | undefined> = {};
  const resolved = resolveSettings(snapshot, env);
  snapshot.defaultProject = "changed"; snapshot.liveInbox = true; snapshot.refGuard = "block";
  expect(resolved.env("KATA_DEFAULT_PROJECT")).toBe("initial");
  expect(resolved.on("liveInbox")).toBe(false);
  expect(resolved.env("KATA_REF_GUARD")).toBe("off");
  env.KATA_DEFAULT_PROJECT = "environment"; env.KATA_OMP_LIVE_INBOX = "on"; env.KATA_REF_GUARD = "yes";
  expect(resolved.env("KATA_DEFAULT_PROJECT")).toBe("environment");
  expect(resolved.on("liveInbox")).toBe(true);
  expect(resolved.env("KATA_REF_GUARD")).toBe("on");
});

test("loader ignores malformed results and errors", async () => {
  for (const result of [null, "invalid", []]) { setPluginSettings(() => result); expect(await loadPluginSettings(cwd, () => {})).toEqual({}); }
  setPluginSettings(() => { throw new Error("unavailable"); });
  const reported: unknown[] = [];
  expect(await loadPluginSettings(cwd, error => reported.push(error))).toEqual({});
  expect(reported).toHaveLength(1);
});

test("the real settings loader returns no settings for a fresh home", () => {
  const home = path.join(store.scratch, "loader-home");
  mkdirSync(home, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"), XDG_CACHE_HOME: path.join(home, "cache") };
  delete env.CODEX_HOME; delete env.CLAUDE_CONFIG_DIR; delete env.PI_CODING_AGENT_DIR;
  const child = Bun.spawnSync([process.execPath, "-e", `
    const { loadPluginSettings } = await import("./plugins/oh-my-pi/src/settings.ts");
    console.log(JSON.stringify(await loadPluginSettings(${JSON.stringify(home)}, () => {})));
  `], { cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe" });
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toEqual({});
});

test("switch and branch reload settings, while tree keeps the current values", async () => {
  let guard = "off";
  setPluginSettings(() => ({ refGuard: guard }));
  const app = ompHost({ cwd, run: args => run(args), sid: "settings-switch" });
  await app.event("session_start");
  const ref = await app.init(["Settings refresh task"]);
  const write = () => app.event("tool_call", { toolName: "write", input: { path: `${cwd}/note.ts`, content: ref } });
  expect(await write()).toBeUndefined();
  guard = "block";
  await app.event("session_tree");
  expect(await write()).toBeUndefined();
  await app.event("session_branch", { reason: "fork" });
  expect(await write()).toMatchObject({ block: true });
  guard = "off";
  await app.switchSession("settings-next");
  const next = await app.init(["Settings next task"]);
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/note.ts`, content: next } })).toBeUndefined();
});

test("stored default project collects plans from an unregistered folder", async () => {
  const folder = path.join(store.scratch, "unregistered-settings-folder");
  mkdirSync(folder, { recursive: true });
  setPluginSettings(() => ({ defaultProject: "omptest" }));
  const app = ompHost({ cwd: folder, sid: "settings-project", run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input) });
  await app.event("session_start");
  await app.call({ op: "init", items: ["Stored project item"] });
  const found = await store.kata(["list", "--project", "omptest", "--status", "all", "--json"]);
  expect(found.issues.some((issue: any) => issue.title === "Stored project item")).toBe(true);
  await app.event("session_shutdown");
});

test("contractSource is a plugin setting the contract and /kata status follow, and the variable wins", async () => {
  writeFileSync(path.join(cwd, "stored-contract.md"), "Contract text from the stored setting");
  writeFileSync(path.join(cwd, "env-contract.md"), "Contract text from the variable");
  setPluginSettings(() => ({ contractSource: "stored-contract.md" }));
  const section = async (sid: string) => {
    const app = ompHost({ cwd, run: args => run(args), sid });
    app.ctx.ui.setStatus = () => {};
    await app.event("session_start");
    await app.contractReady;
    const prompt = (await app.event("before_agent_start", { systemPrompt: ["base"] })).systemPrompt.join("\n");
    await app.commands.get("kata").handler("", app.ctx);
    const status = app.notices.filter((notice: any[]) => notice[1] === "info").map((notice: any[]) => String(notice[0])).at(-1)!;
    return { prompt, status };
  };
  const stored = await section("settings-contract-stored");
  expect(stored.prompt).toContain("Contract text from the stored setting");
  expect(stored.status).toContain("contract   ");
  expect(stored.status).toContain("from stored-contract.md");
  expect(stored.status).toContain("contract source stored-contract.md");
  process.env.KATA_CONTRACT_SOURCE = "env-contract.md";
  const env = await section("settings-contract-env");
  expect(env.prompt).toContain("Contract text from the variable");
  expect(env.prompt).not.toContain("Contract text from the stored setting");
  expect(env.status).toContain("contract source env-contract.md");
});

test("a leading ~/ in the stored contractSource is read from the home folder", async () => {
  const file = path.join(cwd, "home-contract.md");
  writeFileSync(file, "Contract text from the home folder");
  // Spelled relative to the home folder so the test writes nothing there.
  setPluginSettings(() => ({ contractSource: `~/${path.relative(homedir(), file)}` }));
  const app = ompHost({ cwd, run: args => run(args), sid: "settings-contract-home" });
  await app.event("session_start");
  await app.contractReady;
  try {
    expect((await app.event("before_agent_start", { systemPrompt: ["base"] })).systemPrompt.join("\n")).toContain("Contract text from the home folder");
  } finally { await app.event("session_shutdown"); }
});

test("contractSource resolves as variable, then setting, then nothing", () => {
  expect(resolveSettings({ contractSource: "stored.md" }, {}).env("KATA_CONTRACT_SOURCE")).toBe("stored.md");
  expect(resolveSettings({ contractSource: "stored.md" }, { KATA_CONTRACT_SOURCE: "env.md" }).env("KATA_CONTRACT_SOURCE")).toBe("env.md");
  expect(resolveSettings({}, {}).env("KATA_CONTRACT_SOURCE")).toBeUndefined();
  expect(resolveSettings({ contractSource: 7 }, {}).env("KATA_CONTRACT_SOURCE")).toBeUndefined();
});
