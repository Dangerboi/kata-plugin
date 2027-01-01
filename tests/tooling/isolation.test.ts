import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CORE_ENV, TRANSCRIPT_ENV } from "../../core/platform";
import { HOSTS, INTERNAL_ENV, SETTINGS, varsOf } from "../../core/settings";
import { claudeEnv, cleanEnv, linkClaudeCredentials, teardown } from "../../scripts/smoke-lib";
import { SCRUBBED_ENV } from "../../scripts/scrubbed-env";
import { assertIsolated, FIXTURE_ACTORS, FIXTURE_PROJECT, ROOT_MARKER, snapshot, assertUnchanged } from "../support/isolation";
assertIsolated();
// Scratch directories live under the run's root, which the runner removes.
const scratch = (prefix: string) => mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, prefix));

test("isolation rejects defaults, remote routing, unmarked stores and escaped homes", () => {
  const root = scratch("omp-kata-guard-");
  const env = { KATA_TEST_ROOT: root, KATA_HOME: path.join(root, "home") };
  mkdirSync(env.KATA_HOME);
  expect(() => assertIsolated(env)).toThrow(/marked throwaway test root/);
  writeFileSync(path.join(root, ROOT_MARKER), "throwaway\n");
  expect(() => assertIsolated(env)).not.toThrow();
  const rejected: [Record<string, string>, RegExp][] = [
    [{ KATA_HOME: path.join(os.homedir(), ".kata") }, /marked throwaway test root/],
    [{ KATA_HOME: root + "-escape" }, /marked throwaway test root/],
    [{ KATA_SERVER: "localhost" }, /explicit throwaway KATA_HOME/],
    [{ KATA_DAEMON: "default" }, /explicit throwaway KATA_HOME/],
    [{ KATA_DSN: "postgres://elsewhere" }, /explicit throwaway KATA_HOME/],
    [{ KATA_DB: "/home/user/.kata/kata.db" }, /explicit throwaway KATA_HOME/],
  ];
  for (const [override, message] of rejected) expect(() => assertIsolated({ ...env, ...override })).toThrow(message);
});

function fixture() {
  const root = scratch("omp-kata-canary-");
  const db = new Database(path.join(root, "kata.db"));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta VALUES ('schema_version', '26');
    CREATE TABLE projects (uid TEXT, name TEXT);
    INSERT INTO projects VALUES ('user-project', 'personal');
    CREATE TABLE events (id INTEGER PRIMARY KEY, uid TEXT, actor TEXT, project_name TEXT, payload TEXT);`);
  return { root, db };
}

test("semantic canary ignores normal sync, fixture names in real sessions' text and WAL/checkpoint changes without modifying source", () => {
  const { root, db } = fixture();
  try {
    const before = snapshot(root);
    db.exec(`INSERT INTO events VALUES (1, 'normal', 'user', 'personal', '{}')`);
    // A real session working during the run whose task text names fixtures and fixture refs.
    db.exec(`INSERT INTO events VALUES (2, 'mission', 'user', 'personal', '{"title":"Run the fixture suite against omptest#abcd"}')`);
    expect(() => assertUnchanged(before, root)).not.toThrow();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(() => assertUnchanged(before, root)).not.toThrow();
  } finally { db.close(); }
});

for (const [name, sql] of [
  ["schema migration", "UPDATE meta SET value='27'"],
  ["new project", "INSERT INTO projects VALUES ('new', 'new-project')"],
  ["test actor", "INSERT INTO events VALUES (1, 'leak', 'v2-builder', 'personal', '{}')"],
  ["test project name", "INSERT INTO events VALUES (1, 'leak', 'user', 'v2test', '{}')"],
  ["unreadable schema", "DROP TABLE events"],
]) test(`semantic canary rejects ${name}, including changes still in WAL`, () => {
  const { root, db } = fixture();
  try { const before = snapshot(root); db.exec(sql); expect(() => assertUnchanged(before, root)).toThrow(); }
  finally { db.close(); }
});

test("semantic canary fails closed on invalid databases and missing schema versions", () => {
  const root = scratch("omp-kata-canary-");
  writeFileSync(path.join(root, "kata.db"), "not a database");
  expect(() => snapshot(root)).toThrow();
  const f = fixture();
  try { f.db.exec("DELETE FROM meta"); expect(() => snapshot(f.root)).toThrow(); }
  finally { f.db.close(); }
});

// Every test source under tests/ and the plugins' own tests, found by walking the folders.
function testSources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return name === "node_modules" ? [] : testSources(file);
    return /\.tsx?$/.test(name) && name !== "isolation.test.ts" ? [file] : [];
  });
}

test("every actor and project the test files name literally is in the canary lists", () => {
  const root = path.resolve(import.meta.dir, "../..");
  const folders = [path.join(root, "tests"), ...readdirSync(path.join(root, "plugins")).map(name => path.join(root, "plugins", name, "tests")).filter(dir => { try { return statSync(dir).isDirectory(); } catch { return false; } })];
  const actors = new Set<string>(), projects = new Set<string>();
  for (const file of folders.flatMap(testSources)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bauthor: "([^"]+)"|\bAUTHOR = "([^"]+)"/g)) actors.add(match[1] ?? match[2]);
    for (const match of source.matchAll(/\bproject: "([^"]+)"|\bPROJECT = "([^"]+)"|"--project", "([^"]+)"|"projects", "create", "([^"]+)"/g)) projects.add(match[1] ?? match[2] ?? match[3] ?? match[4]);
  }
  expect(actors.size).toBeGreaterThan(0);
  expect(projects.size).toBeGreaterThan(0);
  expect([...actors].filter(actor => !FIXTURE_ACTORS.has(actor))).toEqual([]);
  expect([...projects].filter(project => !FIXTURE_PROJECT.test(project))).toEqual([]);
});

// USER and KATA_HOME are not scrubbed: the runner and `cleanEnv` set or drop them by name.
test("the scrubbed variables include every variable the core reads, every registry variable of every host and the ones a plugin sets for its children", () => {
  const registry = SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : []));
  expect(registry.length).toBeGreaterThan(0);
  const wanted = [...CORE_ENV.filter(name => name !== "USER" && name !== "KATA_HOME"), ...TRANSCRIPT_ENV, ...INTERNAL_ENV, ...registry];
  expect(wanted.filter(name => !SCRUBBED_ENV.includes(name))).toEqual([]);
  for (const name of ["KATA_DSH_EXECUTABLE", "KATA_CODEX_DELEGATES", "KATA_CLAUDE_REF_LINKS", "KATA_EXECUTABLE", "OMP_SUPERVISOR_REMOTE"]) expect(SCRUBBED_ENV, name).toContain(name);
});

test("the smoke runners drop every scrubbed variable and KATA_HOME a developer's shell sets, and keep the rest", () => {
  const names = [...SCRUBBED_ENV, "KATA_HOME", "KEEP_ME"];
  const saved = names.map(name => [name, process.env[name]] as const);
  try {
    for (const name of names) process.env[name] = "x";
    expect(Object.keys(cleanEnv()).filter(name => names.includes(name))).toEqual(["KEEP_ME"]);
  } finally {
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test("the Claude smoke environment is a throwaway home with no outer Claude session in it", () => {
  const names = ["CLAUDE_CODE_FOO", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "KEEP_ME"];
  const saved = names.map(name => [name, process.env[name]] as const);
  try {
    for (const name of names) process.env[name] = "x";
    const env = claudeEnv("/scratch/home");
    expect(env.HOME).toBe("/scratch/home");
    expect(env.XDG_CONFIG_HOME).toBe("/scratch/home/config");
    for (const name of ["CLAUDE_CODE_FOO", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CONFIG_DIR"]) expect(env[name], name).toBeUndefined();
    expect(env.KEEP_ME).toBe("x");
  } finally {
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test("linking the Claude login links only the credential file, never with an API key, and the teardown removes it", () => {
  const real = scratch("claude-real-"), home = scratch("claude-home-");
  mkdirSync(path.join(real, ".claude"));
  writeFileSync(path.join(real, ".claude/.credentials.json"), "{}");
  linkClaudeCredentials(home, { realHome: real, platform: "linux", apiKey: "sk" });
  expect(readdirSync(home)).toEqual([]);
  linkClaudeCredentials(home, { realHome: real, platform: "linux", apiKey: undefined });
  expect(readdirSync(path.join(home, ".claude"))).toEqual([".credentials.json"]);
  expect(lstatSync(path.join(home, ".claude/.credentials.json")).isSymbolicLink()).toBe(true);
  teardown();
  expect(readdirSync(path.join(home, ".claude"))).toEqual([]);
  expect(existsSync(path.join(real, ".claude/.credentials.json"))).toBe(true);
});

test("the Claude login is read from CLAUDE_CONFIG_DIR when set, and a rotated OAuth block is merged back without touching other keys", () => {
  const real = scratch("claude-cfg-"), home = scratch("claude-home2-");
  const creds = path.join(real, ".credentials.json");
  writeFileSync(creds, JSON.stringify({ claudeAiOauth: { accessToken: "a", expiresAt: 1 }, other: "keep" }), { mode: 0o600 });
  linkClaudeCredentials(home, { realHome: "/nonexistent", platform: "linux", apiKey: undefined, configDir: real });
  const link = path.join(home, ".claude/.credentials.json");
  expect(readlinkSync(link)).toBe(creds);
  // Claude Code refreshes by renaming a new file over the link.
  writeFileSync(link + ".tmp", JSON.stringify({ claudeAiOauth: { accessToken: "b", expiresAt: 2 }, other: "scratch" }));
  renameSync(link + ".tmp", link);
  teardown();
  expect(JSON.parse(readFileSync(creds, "utf8"))).toEqual({ claudeAiOauth: { accessToken: "b", expiresAt: 2 }, other: "keep" });
  expect(statSync(creds).mode & 0o777).toBe(0o600);
  expect(existsSync(link)).toBe(false);
});

test("a scratch login that expires no later than the real one is not copied back", () => {
  const real = scratch("claude-cfg2-"), home = scratch("claude-home3-");
  const creds = path.join(real, ".credentials.json");
  const original = JSON.stringify({ claudeAiOauth: { accessToken: "a", expiresAt: 5 } });
  writeFileSync(creds, original);
  linkClaudeCredentials(home, { realHome: "/nonexistent", platform: "linux", apiKey: undefined, configDir: real });
  const link = path.join(home, ".claude/.credentials.json");
  writeFileSync(link + ".tmp", JSON.stringify({ claudeAiOauth: { accessToken: "old", expiresAt: 3 } }));
  renameSync(link + ".tmp", link);
  teardown();
  expect(readFileSync(creds, "utf8")).toBe(original);
});
