import { createHash } from "node:crypto";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KATA_STORE_ENV } from "../../core/platform";

/** The file that marks a directory as the test runner's throwaway root, and the prefix of the root's name. */
export const ROOT_MARKER = ".omp-kata-test", ROOT_PREFIX = "omp-kata-tests-";
export function assertIsolated(env: NodeJS.ProcessEnv = process.env) {
  const root = env.KATA_TEST_ROOT;
  const home = env.KATA_HOME;
  if (!root || !home || KATA_STORE_ENV.some(name => name !== "KATA_HOME" && env[name])) throw new Error("Tests require an explicit throwaway KATA_HOME and no other Kata store or routing variable. Use bun run test.");
  const resolvedRoot = realpathSync(root);
  const resolvedHome = existsSync(home) ? realpathSync(home) : path.join(realpathSync(path.dirname(home)), path.basename(home));
  const tmp = realpathSync(os.tmpdir());
  if (!resolvedRoot.startsWith(tmp + path.sep) || !resolvedHome.startsWith(resolvedRoot + path.sep) || !existsSync(path.join(resolvedRoot, ROOT_MARKER)) || resolvedHome === path.join(os.homedir(), ".kata")) throw new Error("KATA_HOME is not inside the marked throwaway test root.");
}

/** What every test process starts with besides the scrubbed variables, set by the runner and again before each test of `realKata`: no test reaches an `agentsview`, real or recorded, unless it turns labels on with its own stand-in. */
export const TEST_DEFAULTS: Readonly<Record<string, string>> = { KATA_AGENTSVIEW_LABELS: "off" };

/**
 * A user home of its own: `dir` made, and the variables Kata and the hosts find user-scope files through (HOME, the XDG
 * directories, pi's agent directory), all pointing under it. Merge the result into an environment, or into `process.env`
 * for a process-level read. The runner and every fixture that needs a home of its own build it here.
 */
export function throwawayHome(dir: string): { HOME: string; XDG_CONFIG_HOME: string; XDG_DATA_HOME: string; XDG_STATE_HOME: string; XDG_CACHE_HOME: string; PI_CODING_AGENT_DIR: string } {
  mkdirSync(dir, { recursive: true });
  return { HOME: dir, XDG_CONFIG_HOME: path.join(dir, "config"), XDG_DATA_HOME: path.join(dir, "data"), XDG_STATE_HOME: path.join(dir, "state"), XDG_CACHE_HOME: path.join(dir, "cache"), PI_CODING_AGENT_DIR: path.join(dir, "pi") };
}

// The actors and projects the test files name literally (isolation.test.ts scans them for it, so a new one cannot be
// missed). A project a fixture infers from a repo's name (takeover.test.ts) is not listed: its events carry a listed
// actor. Only actors and project names count: real sessions write to the default store during a run, and their free
// text (task titles, comments) can name any fixture.
export const FIXTURE_ACTORS = new Set(["actor-a", "actor-b", "lead-actor", "mallory", "someone-else", "token-actor", "v2-builder", "revision-a", "revision-b", "pi-builder", "opencode-builder", "dsh-builder", "claude-builder", "codex-builder", "antigravity-builder", "hermes-builder", "configured-author"]);
export const FIXTURE_PROJECT = /^(?:authenticated-fixture|omptest|ompshell|omparchive|v2test|v2other|v2alpha|v2evidence|v2moved[0-9]+x?|é[0-9]+|pitest|pialpha|pimoved|pi-port-(?:inferred|labeled)|pi-short-replay|pi-replay-no-start|pi-replay-body|pi-replay-cite|pi-local-pr|pi-docbank-local|claudetest|opencodetest|codextest|agytest|hermestest|dsh(?:test|child|other|moved|remote|ran|goneparent|shell(?:first|moved)[a-z0-9_-]*)|Late App|Renamed App|Claim App|Replay App|Replay Source|revision-conformance|omp-v2-[a-z0-9_-]+|delegates-test|delegates\+test|settlement-test|settlement-purge|reliability-test|local-reliability|shared-name|caf-plan|quiet-name|resumed-stand|local(?:gone|taken|mono|flaky|bound|web|afar|del)|takeover-home|takeinit|contractrepo)$/i;
type Snapshot = { present: boolean; schema?: string; projects: string[]; forbidden: string[] };

function stamp(file: string): string {
  try { const s = statSync(file, { bigint: true }); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; }
  catch (error: any) { if (error.code === "ENOENT") return "missing"; throw error; }
}

export function snapshot(root = path.join(os.homedir(), ".kata")): string {
  const source = path.join(root, "kata.db");
  if (stamp(source) === "missing") return JSON.stringify({ present: false, projects: [], forbidden: [] });
  const copy = mkdtempSync(path.join(os.tmpdir(), "omp-kata-canary-copy-"));
  const target = path.join(copy, "kata.db");
  try {
    // Never open the live DB through SQLite (even readonly can write its SHM).
    // Copy the DB and WAL during a stable interval, then rebuild SHM only in
    // the disposable copy. A racing checkpoint retries, never silently passes.
    let stable = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = [stamp(source), stamp(source + "-wal")];
      try {
        copyFileSync(source, target);
        rmSync(target + "-wal", { force: true });
        if (before[1] !== "missing") copyFileSync(source + "-wal", target + "-wal");
      } catch (error) {
        if (before.join() === [stamp(source), stamp(source + "-wal")].join()) throw error;
        continue;
      }
      if (before.join() === [stamp(source), stamp(source + "-wal")].join()) { stable = true; break; }
    }
    if (!stable) throw new Error("Could not obtain a stable default Kata DB copy.");
    const db = new Database(target, { readonly: true });
    try {
      const check = db.query("PRAGMA integrity_check").all() as any[];
      if (check.length !== 1 || check[0].integrity_check !== "ok") throw new Error("Default Kata DB copy failed integrity check.");
      const schema = (db.query("SELECT value FROM meta WHERE key='schema_version'").get() as any)?.value;
      if (!/^\d+$/.test(String(schema))) throw new Error("Default Kata DB has no valid schema version.");
      const projects = (db.query("SELECT uid, name FROM projects").all() as any[]).map(p => JSON.stringify([p.uid, p.name])).sort();
      const forbidden = (db.query("SELECT uid, actor, project_name FROM events").all() as any[])
        .filter(e => FIXTURE_ACTORS.has(e.actor) || FIXTURE_PROJECT.test(e.project_name))
        .map(e => createHash("sha256").update(JSON.stringify(e)).digest("hex")).sort();
      return JSON.stringify({ present: true, schema: String(schema), projects, forbidden });
    } finally { db.close(); }
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

export function assertUnchanged(before: string, root?: string) {
  const previous: Snapshot = JSON.parse(before), current: Snapshot = JSON.parse(snapshot(root));
  if (previous.present !== current.present || previous.schema !== current.schema) throw new Error("Default Kata canary failed: database/schema version changed.");
  if (current.projects.some(p => !previous.projects.includes(p))) throw new Error("Default Kata canary failed: new projects detected.");
  if (current.forbidden.some(e => !previous.forbidden.includes(e))) throw new Error("Default Kata canary failed: events from test actors or test projects detected.");
}
