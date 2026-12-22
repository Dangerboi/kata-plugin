// CI's pass records (.github/ci/leg.sh), run against a scratch repository and a bare one standing in for GitHub.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(import.meta.dir, "../../.github/ci/leg.sh");
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const OLD = "2020-01-01T00:00:00Z";
let dir: string, client: string, origin: string, bin: string;
let env: Record<string, string>;

const run = (command: string[], extra: Record<string, string> = {}) => {
  const done = Bun.spawnSync(command, { cwd: client, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe", timeout: 20_000 });
  return { code: done.exitCode, out: done.stdout.toString(), err: done.stderr.toString() };
};
const git = (cwd: string, args: string[], extra?: Record<string, string>) => {
  const done = run(["git", "-C", cwd, ...args], extra);
  if (done.code !== 0) throw new Error(`git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
};
// The step outputs go to a file, as on a runner.
const leg = (args: string[], extra?: Record<string, string>) => {
  const output = path.join(dir, "output");
  writeFileSync(output, "");
  const done = run(["sh", ".github/ci/leg.sh", ...args], { GITHUB_OUTPUT: output, ...extra });
  return { ...done, out: done.out + readFileSync(output, "utf8") };
};
const passes = () => git(origin, ["for-each-ref", "--format=%(refname)", "refs/ci/ok/"]).split("\n").filter(Boolean);
const dated = (date: string, message: string) => git(origin, ["commit-tree", "-m", message, EMPTY_TREE], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
const program = (file: string, body: string) => {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
};

// leg.sh bounds its calls with GNU timeout, which runners have and Windows and a stock macOS lack.
const timeout = Bun.which("timeout");

// Cuts the bound of the calls that hang (a shell case pattern) to a second and leaves the others 20, so a slow machine cuts
// off no call that would answer. Returns what the script asked for.
const shortTimeouts = (hanging: string) => {
  const log = path.join(dir, "bounds");
  program(path.join(bin, "timeout"), `echo "$1" >>"${log}"\nshift\ncase " $* " in ${hanging}) bound=1 ;; *) bound=20 ;; esac\nexec "${timeout}" "$bound" "$@"`);
  return () => readFileSync(log, "utf8").split("\n").filter(Boolean);
};

describe.skipIf(process.platform === "win32" || !timeout)("CI pass records", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "ci-legs-"));
    client = path.join(dir, "client");
    origin = path.join(dir, "origin.git");
    bin = path.join(dir, "bin");
    env = {
      PATH: `${bin}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
      GITHUB_SERVER_URL: dir, GITHUB_REPOSITORY: "origin"
    };
    mkdirSync(bin);
    mkdirSync(path.join(client, ".github/ci"), { recursive: true });
    git(client, ["init", "--quiet", "--bare", origin]);
    git(origin, ["config", "uploadpack.allowFilter", "true"]);
    git(origin, ["mktree"]);
    git(client, ["init", "--quiet"]);
    copyFileSync(SCRIPT, path.join(client, ".github/ci/leg.sh"));
    git(client, ["add", "."]);
    git(client, ["commit", "--quiet", "-m", "old"], { GIT_COMMITTER_DATE: OLD, GIT_AUTHOR_DATE: OLD });
    git(client, ["remote", "add", "origin", origin]);
    // Waits between retries are counted, not waited.
    program(path.join(bin, "sleep"), `echo "$1" >>"${path.join(dir, "sleeps")}"`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a pass is an empty commit dated when recorded, so one for an old commit survives prune", () => {
    expect(leg(["mark", "static"]).code).toBe(0);
    const [ref] = passes();
    expect(git(origin, ["log", "-1", "--format=%T|%P|%cn", ref!])).toBe(`${EMPTY_TREE}||github-actions[bot]`);
    expect(Date.now() / 1000 - Number(git(origin, ["log", "-1", "--format=%ct", ref!]))).toBeLessThan(120);
    git(origin, ["update-ref", "refs/ci/ok/x/y/old", dated(OLD, "old pass")]);
    expect(leg(["prune"])).toMatchObject({ code: 0 });
    expect(passes()).toEqual([ref!]);
    expect(leg(["hit", "static"]).out).toContain("hit=true");
  });

  test("a pass of the affected files counts for a pull request on the same base only", () => {
    const pull = { CI_MODES: "1", GITHUB_EVENT_NAME: "pull_request", CI_BASE_SHA: "0123456789abcdef" };
    expect(leg(["mark", "compat-1/7", "affected"], pull).code).toBe(0);
    expect(leg(["hit", "compat-1/7"], pull).out).toContain("hit=true");
    expect(leg(["hit", "compat-1/7"], { ...pull, CI_BASE_SHA: "fedcba9876543210" }).out).toContain("hit=false");
    expect(leg(["hit", "compat-1/7"], { CI_MODES: "1", GITHUB_EVENT_NAME: "push" }).out).toContain("hit=false");
  });

  test("a pass is not found after a source change, nor after a change under .github", () => {
    expect(leg(["mark", "static"]).code).toBe(0);
    expect(leg(["hit", "static"]).out).toContain("hit=true");
    for (const file of ["source.ts", ".github/workflow.yml"]) {
      git(client, ["reset", "--quiet", "--hard", "HEAD"]);
      writeFileSync(path.join(client, file), "changed");
      git(client, ["add", "."]);
      git(client, ["commit", "--quiet", "-m", file]);
      expect(leg(["hit", "static"]).out).toContain("hit=false");
      git(client, ["reset", "--quiet", "--hard", "HEAD~1"]);
    }
  });

  test("prune deletes a pass recorded 31 days ago and keeps one recorded 29 days ago", () => {
    for (const days of [29, 31]) git(origin, ["update-ref", `refs/ci/ok/x/y/${days}`, dated(new Date(Date.now() - days * 86_400_000).toISOString(), "pass")]);
    expect(leg(["prune"])).toMatchObject({ code: 0 });
    expect(passes()).toEqual(["refs/ci/ok/x/y/29"]);
  });

  test("a mode other than full or affected records nothing and fails the step", () => {
    for (const mode of [[], [""], ["Full"], ["full affected"]]) {
      const marked = leg(["mark", "compat-1/7", ...mode], { CI_MODES: "1" });
      expect(marked.code).toBe(1);
      expect(marked.err).toContain("nothing recorded");
    }
    expect(passes()).toEqual([]);
  });

  test("only a selection file that says full makes a pull request's slice full", () => {
    copyFileSync(path.resolve(SCRIPT, "../selection-mode.sh"), path.join(client, "selection-mode.sh"));
    const file = path.join(dir, "selection");
    const mode = (event: string) => run(["sh", "selection-mode.sh"], { GITHUB_EVENT_NAME: event, KATA_TEST_SELECTION_FILE: file }).out.trim();
    expect(mode("pull_request")).toBe("affected");
    for (const [text, expected] of [["full", "full"], ["affected", "affected"], ["", "affected"], ["fullx", "affected"], ["full\naffected", "affected"]] as const) {
      writeFileSync(file, text);
      expect([text, mode("pull_request")]).toEqual([text, expected]);
    }
    rmSync(file);
    expect(mode("push")).toBe("full");
    for (const event of ["workflow_dispatch", "schedule", "merge_group", ""]) expect([event, mode(event)]).toEqual([event, "affected"]);
  });

  test("a connection that stalls answers no pass, and a mark over it warns", () => {
    // Accepts connections (the kernel does, while this thread waits) and never answers.
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      const url = `http://127.0.0.1:${server.port}`;
      git(client, ["remote", "set-url", "origin", `${url}/origin.git`]);
      const stalled = { GITHUB_SERVER_URL: url };
      shortTimeouts("*");
      expect(leg(["hit", "static"], stalled).out).toContain("hit=false");
      const marked = leg(["mark", "static"], stalled);
      expect(marked.code).toBe(0);
      expect(marked.out).toContain("::warning::Could not record");
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("a call that never returns is cut off, so hit answers no pass, mark warns and prune fails", () => {
    git(origin, ["update-ref", "refs/ci/ok/x/y/old", dated(OLD, "old pass")]);
    const real = Bun.which("git")!;
    let bounds = shortTimeouts("*");
    const hang = (calls: string) => {
      bounds = shortTimeouts(calls);
      program(path.join(bin, "git"), `case " $* " in ${calls}) exec /bin/sleep 100 ;; esac\nexec "${real}" "$@"`);
    };
    hang('*" ls-remote "*|*" push "*|*" fetch "*');
    expect(leg(["hit", "static"]).out).toContain("hit=false");
    const marked = leg(["mark", "static"]);
    expect(marked.code).toBe(0);
    expect(marked.out).toContain("::warning::Could not record");
    expect(bounds()).toEqual(["60", "60", "60", "60"]);
    // What prune calls up to each hang, and how it ends: each call is cut off, not left to the test's own limit.
    for (const [call, code, asked] of [['*" fetch "*', 124, ["60", "300"]], ['*" push "*', 1, ["60", "300", "300", "60"]]] as const) {
      hang(call);
      rmSync(path.join(dir, "bounds"));
      expect([call, leg(["prune"]).code]).toEqual([call, code]);
      expect([call, bounds()]).toEqual([call, [...asked]]);
    }
  }, 30_000);

  test("a mark that keeps failing warns and leaves the job green", () => {
    const marked = leg(["mark", "static"], { GITHUB_REPOSITORY: "nowhere" });
    expect(marked.code).toBe(0);
    expect(marked.out).toContain("::warning::Could not record");
    expect(readFileSync(path.join(dir, "sleeps"), "utf8").split("\n").filter(Boolean)).toHaveLength(2);
  });

  test("a lookup that fails answers no pass", () => {
    git(client, ["remote", "set-url", "origin", path.join(dir, "nowhere")]);
    const hit = leg(["hit", "static"]);
    expect(hit.code).toBe(0);
    expect(hit.out).toContain("hit=false");
  });

  test("prune keeps a pass recorded again while it runs, and deletes the other old ones", () => {
    const old = dated(OLD, "old pass");
    for (const name of ["again", "stale"]) git(origin, ["update-ref", `refs/ci/ok/x/y/${name}`, old]);
    const fresh = dated(new Date().toISOString(), "new pass");
    const real = Bun.which("git")!;
    // Records the first pass again between prune's read and its delete.
    program(path.join(bin, "git"), `for a; do [ "$a" != push ] || "${real}" -C "${origin}" update-ref refs/ci/ok/x/y/again ${fresh}; done\nexec "${real}" "$@"`);
    const pruned = leg(["prune"]);
    rmSync(path.join(bin, "git"));
    expect(pruned).toMatchObject({ code: 0 });
    expect(passes()).toEqual(["refs/ci/ok/x/y/again"]);
    expect(git(origin, ["rev-parse", "refs/ci/ok/x/y/again"])).toBe(fresh);
    expect(pruned.out).toContain("Deleted 1 of 2 pass refs");
  });

  test("prune fails when the remote refuses a deletion", () => {
    git(origin, ["update-ref", "refs/ci/ok/x/y/stale", dated(OLD, "old pass")]);
    program(path.join(origin, "hooks/pre-receive"), "exit 1");
    const pruned = leg(["prune"]);
    expect(pruned.code).toBe(1);
    expect(pruned.err).toContain("could not delete 1 old pass refs");
  });
});
