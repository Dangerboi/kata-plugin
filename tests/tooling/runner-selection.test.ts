// What tests/run.ts tells CI and which files it runs alone, on a copy of the runner with test files of its own.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dir, "../..");
let dir: string;

const file = (name: string, text: string) => writeFileSync(path.join(dir, name), text);
const timings = (text: string) => file("tests/timings.json", text);
const testFile = (name: string, body: string) => file(`tests/x/${name}.test.ts`, `import { expect, test } from "bun:test";\nimport { appendFileSync, readFileSync } from "node:fs";\ntest("${name}", async () => {\n${body}\n}, 30_000);\n`);
function start(args: string[], extra: Record<string, string> = {}) {
  if (!process.env.KATA_TEST_EXECUTABLE) throw new Error("KATA_TEST_EXECUTABLE is not set; run this file through tests/run.ts");
  const env: Record<string, string | undefined> = { ...process.env, KATA_TEST_JOBS: "3" };
  delete env.KATA_TEST_SHARD;
  delete env.KATA_TEST_AFFECTED_SINCE;
  Object.assign(env, extra);
  return Bun.spawn([process.execPath, "tests/run.ts", ...args], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
}
async function run(args: string[], extra?: Record<string, string>) {
  const child = start(args, extra);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { out: out + err, code };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "runner-copy-"));
  for (const folder of ["tests/x", "scripts"]) mkdirSync(path.join(dir, folder), { recursive: true });
  copyFileSync(path.join(REPO, "tests/run.ts"), path.join(dir, "tests/run.ts"));
  cpSync(path.join(REPO, "tests/support"), path.join(dir, "tests/support"), { recursive: true });
  copyFileSync(path.join(REPO, "scripts/scrubbed-env.ts"), path.join(dir, "scripts/scrubbed-env.ts"));
  // The copy has no vendored plugins to check.
  file("scripts/vendor-core.ts", "");
  for (const folder of ["core", "node_modules"]) symlinkSync(path.join(REPO, folder), path.join(dir, folder));
  timings("{}");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("only an all run writes the selection file, and no test file sees the variable", async () => {
  testFile("env", "expect(process.env.KATA_TEST_SELECTION_FILE).toBeUndefined();");
  const all = path.join(dir, "all"), named = path.join(dir, "named");
  expect(await run(["all"], { KATA_TEST_SELECTION_FILE: all })).toMatchObject({ code: 0 });
  expect(readFileSync(all, "utf8")).toBe("full");
  expect(await run(["./tests/x/env.test.ts"], { KATA_TEST_SELECTION_FILE: named })).toMatchObject({ code: 0 });
  expect(existsSync(named)).toBe(false);
}, 60_000);

test("an all run of the files a change affects says affected", async () => {
  testFile("a", "");
  testFile("b", "");
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
    return done.stdout.toString().trim();
  };
  git("init", "--quiet");
  git("add", "tests");
  git("commit", "--quiet", "-m", "base");
  const base = git("rev-parse", "HEAD");
  testFile("a", "expect(1).toBe(1);");
  git("commit", "--quiet", "-am", "change a");
  const selection = path.join(dir, "selection");
  const done = await run(["all"], { KATA_TEST_SELECTION_FILE: selection, KATA_TEST_AFFECTED_SINCE: base });
  expect(done.code).toBe(0);
  expect(done.out).toContain("1 of 2 test files");
  expect(readFileSync(selection, "utf8")).toBe("affected");
}, 60_000);

test("two quiet files never run at once", async () => {
  const log = path.join(dir, "log");
  for (const name of ["one", "two"]) testFile(name, `appendFileSync(${JSON.stringify(log)}, "start ");\nawait Bun.sleep(1000);\nappendFileSync(${JSON.stringify(log)}, "end ");`);
  timings('{"quiet": ["tests/x/one.test.ts", "tests/x/two.test.ts"]}');
  for (const args of [["all"], ["./tests/x"]]) {
    rmSync(log, { force: true });
    expect(await run(args)).toMatchObject({ code: 0 });
    expect(readFileSync(log, "utf8")).toBe("start end start end ");
  }
}, 60_000);

test("a malformed timings.json, or a name in it without a test file, stops the run", async () => {
  testFile("a", "");
  for (const [text, why] of [
    ["{", "tests/timings.json is not JSON"],
    ['{"tests/x/a.test.ts": "3"}', "records no number of seconds for tests/x/a.test.ts"],
    ['{"tests/x/gone.test.ts": 1}', "names test files that do not exist: tests/x/gone.test.ts"],
    ['{"quiet": ["tests/x/moved.test.ts"]}', "names test files that do not exist: tests/x/moved.test.ts"]
  ] as const) {
    timings(text);
    const done = await run(["all"]);
    expect(done.code).not.toBe(0);
    expect(done.out).toContain(why);
    expect(done.out).not.toContain("=== ./tests/x/a.test.ts");
  }
}, 60_000);

test("a quiet file runs alone after the pool, named or not, and also when the pool failed", async () => {
  const log = path.join(dir, "log");
  testFile("busy", `await Bun.sleep(1000);\nappendFileSync(${JSON.stringify(log)}, "busy ended\\n");\nexpect("busy").toBe("failing");`);
  testFile("quiet", `expect(readFileSync(${JSON.stringify(log)}, "utf8")).toContain("busy ended");`);
  timings('{"quiet": ["tests/x/quiet.test.ts"]}');
  for (const args of [["all"], ["./tests/x/busy.test.ts", "./tests/x/quiet.test.ts"], ["./tests/x"]]) {
    rmSync(log, { force: true });
    const done = await run(args);
    expect(done.code).toBe(1);
    expect(done.out).toContain("=== ./tests/x/quiet.test.ts (pass");
    expect(done.out).toContain("FAILED ./tests/x/busy.test.ts");
  }
}, 60_000);

test("an interrupted pool exits with the signal's status and starts no quiet file", async () => {
  const started = path.join(dir, "started");
  testFile("busy", `appendFileSync(${JSON.stringify(started)}, "x");\nawait Bun.sleep(25_000);`);
  testFile("quiet", "");
  timings('{"quiet": ["tests/x/quiet.test.ts"]}');
  for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    rmSync(started, { force: true });
    const child = start(["all"]);
    const output = new Response(child.stdout).text();
    while (!existsSync(started)) await Bun.sleep(20);
    child.kill(signal);
    expect(await child.exited).toBe(status);
    expect(await output).not.toContain("=== ./tests/x/quiet.test.ts");
  }
}, 60_000);
