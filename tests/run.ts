import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertIsolated, assertUnchanged, ROOT_MARKER, ROOT_PREFIX, snapshot, TEST_DEFAULTS, throwawayHome } from "./support/isolation";
import { selectAffected } from "./support/affected";
import { testArguments } from "./support/run-args";
import { describeLeftover, FILE_VAR, fileTag, inRoot } from "./support/leftovers";
import { SCRUBBED_ENV } from "../scripts/scrubbed-env";

// The adapter suites load the vendored copies in plugins/*, not core/: refuse to test a stale copy.
if (Bun.spawnSync([process.execPath, "scripts/vendor-core.ts", "--check"], { stdout: "ignore", stderr: "inherit" }).exitCode !== 0) process.exit(1);
const binary = process.env.KATA_TEST_EXECUTABLE ?? "";
if (!binary || !path.isAbsolute(binary)) {
  console.error('Set KATA_TEST_EXECUTABLE to the absolute Kata binary, e.g. KATA_TEST_EXECUTABLE="$(readlink -f "$(command -v kata)")" bun run test.');
  process.exit(1);
}

const root = mkdtempSync(path.join(os.tmpdir(), ROOT_PREFIX));
// The runner's pid tells a later run whether this root's runner is still alive.
writeFileSync(path.join(root, ROOT_MARKER), `throwaway\npid=${process.pid}\n`);
const env: NodeJS.ProcessEnv & { KATA_TEST_ROOT: string; KATA_HOME: string } = { ...process.env, KATA_TEST_ROOT: root, KATA_HOME: path.join(root, "home") };
mkdirSync(env.KATA_HOME);
// Every `kata` a test or the plugin under test runs from PATH is the binary under test, whatever `kata` the caller's PATH has.
const bin = path.join(root, "bin");
mkdirSync(bin);
symlinkSync(binary, path.join(bin, "kata"));
env.PATH = `${bin}${path.delimiter}${env.PATH ?? ""}`;
// The tests' own user home (HOME, the XDG directories, pi's agent directory). A Kata daemon turns on search by meaning when the user home records that choice
// (~/.kenn/embeddings/search-by-meaning), and then embeds every issue a test writes through the shared embeddings
// server: on a developer machine that took about two CPUs per test file. The developer's other user settings in HOME
// stay out too. A `kata` that lost KATA_HOME writes under this home's `.kata`, which the end of the run refuses.
const userHome = throwawayHome(path.join(root, "user-home"));
Object.assign(env, userHome);
// Go runs a program on as many CPUs as the machine has, and a short `kata` call then spends much of its CPU in the
// runtime's own threads. With one, the suite took 85 s instead of 108 s on 12 CPUs (2026-12-01). The test daemons the
// calls start inherit it as well. A value already set is kept.
env.GOMAXPROCS ??= "1";
// Parallel workers each get their own Kata home beside the run's KATA_HOME, so no two processes share a store.
// The default takes what the machine can give now: the CPUs this process may use less those busy over the half second
// before the run (a load average would still count a check that just ended, such as the gate's suite before its
// compat-min), but at least a quarter of them and two, so a loaded machine still runs in parallel. On Linux it also
// takes no more workers than the available memory holds at WORKER_BYTES each (a `bun test` and its Kata daemon measured
// about 210 MB; host subprocesses add to some files), within a cgroup's memory limit; elsewhere no figure is reliable
// (macOS reports only its few free pages), so memory sets no bound. CI runners (2 to 4 CPUs) and a shared developer
// machine get fewer workers; a large idle one gets one per CPU: on 32 idle CPUs the suite took 161 s with 32 workers
// and 214 s with 12 (2026-12-10). KATA_TEST_JOBS overrides it.
const WORKER_BYTES = 512 * 1024 * 1024;
const readText = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };
function availableMemory(): number {
  // MemAvailable counts the page cache the kernel can drop; MemFree does not, and reads low on a busy host.
  const kb = /^MemAvailable:\s+(\d+) kB$/m.exec(readText("/proc/meminfo") ?? "")?.[1];
  if (!kb) return Infinity;
  // A cgroup v2 limit (a container, a systemd scope or slice) caps what this process tree may use, whatever the host has
  // free: the tightest limit on the way from this process's cgroup up to the root, less what it uses beyond page cache.
  let free = Number(kb) * 1024;
  const own = /^0::(\/.*)$/m.exec(readText("/proc/self/cgroup") ?? "")?.[1];
  for (let dir = own; dir !== undefined; dir = dir === "/" ? undefined : path.posix.dirname(dir)) {
    const base = path.posix.join("/sys/fs/cgroup", dir);
    const max = Number(readText(`${base}/memory.max`)), used = Number(readText(`${base}/memory.current`));
    const cache = Number(/^inactive_file (\d+)$/m.exec(readText(`${base}/memory.stat`) ?? "")?.[1] ?? 0);
    if (Number.isFinite(max) && Number.isFinite(used)) free = Math.min(free, max - (used - cache));
  }
  return free;
}
// The share of the host's CPU time spent busy over `ms`, from two readings of every CPU's counters.
function busyShare(ms: number): number {
  const sum = () => os.cpus().reduce((acc, cpu) => { const t = cpu.times; acc.idle += t.idle; acc.all += t.user + t.nice + t.sys + t.irq + t.idle; return acc; }, { idle: 0, all: 0 });
  const before = sum();
  Bun.sleepSync(ms);
  const after = sum(), all = after.all - before.all;
  return all > 0 ? 1 - (after.idle - before.idle) / all : 0;
}
// Measured only when a pool will run and KATA_TEST_JOBS does not set it: the sample costs half a second.
function defaultJobs(): number {
  const cpus = os.availableParallelism();
  // The host-wide busy share applies to the CPUs this process may use (a quota or affinity gives fewer than the host has).
  const idleCpus = Math.max(Math.min(cpus, 2), Math.ceil(cpus / 4), cpus - Math.round(busyShare(500) * cpus));
  return Math.max(1, Math.min(idleCpus, Math.floor(availableMemory() / WORKER_BYTES)));
}
let jobs: number | undefined;
const poolSize = () => jobs ??= Math.floor(Number(process.env.KATA_TEST_JOBS)) >= 1 ? Math.floor(Number(process.env.KATA_TEST_JOBS)) : defaultJobs();
for (const key of SCRUBBED_ENV) delete env[key];
Object.assign(env, TEST_DEFAULTS);
assertIsolated(env);
console.log(`Isolated test root: ${root}`);

// A stopped daemon may take this long to exit (`kata daemon stop` returns once its runtime record is gone, before its teardown ends).
const EXIT_GRACE_MS = 5000;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error: any) { return error.code === "EPERM"; } };

// Fixture daemons are detached, so they outlive the tests. Stops the daemon of every store under `dir`
// whose runtime record names a running process. Returns how many it stopped.
async function stopDaemons(dir: string, testRoot = dir, only?: (pid: number) => boolean): Promise<number> {
  const stores = new Set<string>();
  let entries: string[];
  try { entries = readdirSync(dir, { recursive: true }) as string[]; } catch { return 0; }
  for (const relative of entries) {
    const record = /(?:^|[/\\])runtime[/\\][^/\\]+[/\\]daemon\.(\d+)\.json$/.exec(relative);
    if (record && alive(Number(record[1])) && (!only || only(Number(record[1])))) stores.add(path.dirname(path.dirname(path.dirname(path.join(dir, relative)))));
  }
  for (const home of stores) {
    const cleanupEnv = { ...env, KATA_TEST_ROOT: testRoot, KATA_HOME: home };
    assertIsolated(cleanupEnv);
    await Bun.spawn([binary, "daemon", "stop"], { env: cleanupEnv, stdout: "ignore", stderr: "ignore" }).exited;
  }
  return stores.size;
}

// Each as "<pid> <command line>", followed by " (started during <test file>)" when the process's environment names its file,
// or " (test file unknown)" when only a `ps` listing was available.
// With `file`, only the processes tagged with exactly that file (found through /proc only: a `ps` listing carries no tags).
function leftoverProcesses(file?: string): string[] {
  if (file !== undefined && !existsSync("/proc/self/environ")) return [];
  if (existsSync("/proc/self/environ")) {
    return readdirSync("/proc").filter(pid => /^\d+$/.test(pid) && Number(pid) !== process.pid).flatMap(pid => {
      try {
        const vars = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        if (!inRoot(vars, root) || (file !== undefined && !vars.includes(`${FILE_VAR}=${file}`))) return [];
        return [describeLeftover(pid, readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim(), vars)];
      } catch { return []; }
    });
  }
  if (!Bun.which("ps")) return [];
  return Bun.spawnSync(["ps", "-Ao", "pid=,args="]).stdout.toString().split("\n").map(line => line.trim()).filter(line => line.includes(root)).map(line => {
    const [pid, ...command] = line.split(" ");
    return describeLeftover(pid, command.join(" "));
  });
}

// A root whose runner is gone: killed before it could stop its daemons. A marker written before
// markers carried a pid counts once the root is an hour old, so a run of an older checkout is left alone.
function abandoned(dir: string): boolean {
  try {
    const pid = /^pid=(\d+)$/m.exec(readFileSync(path.join(dir, ROOT_MARKER), "utf8"))?.[1];
    return pid ? !alive(Number(pid)) : Date.now() - statSync(dir).mtimeMs > 3_600_000;
  } catch { return false; }
}

let stale = 0;
for (const entry of readdirSync(os.tmpdir(), { withFileTypes: true })) {
  const dir = path.join(os.tmpdir(), entry.name);
  if (!entry.isDirectory() || !entry.name.startsWith(ROOT_PREFIX) || !abandoned(dir)) continue;
  stale += await stopDaemons(dir);
  rmSync(dir, { recursive: true, force: true });
}
if (stale) console.log(`Stopped ${stale} Kata daemon(s) left by earlier test runs that never finished.`);

// Bun skips `finally` on a signal it doesn't handle: stop the tests, then fall through to the cleanup below.
// A second signal kills the tests outright.
const children = new Set<Bun.Subprocess>();
let signalled: number | undefined;
for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  process.on(signal, () => {
    const again = signalled !== undefined;
    signalled = status;
    for (const child of children) child.kill(again ? "SIGKILL" : signal);
  });
}

async function runOne(command: string[]): Promise<number> {
  if (signalled) return signalled;
  const tag = fileTag(command);
  const child = Bun.spawn(command, { env: tag ? { ...env, [FILE_VAR]: tag } : env, stdout: "inherit", stderr: "inherit" });
  children.add(child);
  const code = await child.exited;
  children.delete(child);
  return code;
}

// tests/timings.json records each test file's seconds on a CI runner (4 workers per job), keyed as `tests/<folder>/<name>.test.ts`.
// The pool starts the longest files first, so its last jobs are short, and a slice is dealt by the same times. A file without a
// recorded time counts as the median; a recorded name with no file behind it is ignored.
const { quiet: quietFiles = [], ...recorded }: { quiet?: string[] } & Record<string, any> = (() => { try { return JSON.parse(readFileSync(path.join(import.meta.dir, "timings.json"), "utf8")); } catch { return {}; } })();
const quiet = new Set<string>(quietFiles.map(file => "./" + file));
const medianSeconds = (() => { const v = Object.values(recorded).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 1; })();
const secondsOf = (file: string) => recorded[file.replace(/^\.\//, "")] ?? medianSeconds;
const slowFirst = (files: string[]) => [...files].sort((a, b) => secondsOf(b) - secondsOf(a) || (a < b ? -1 : 1));

// KATA_TEST_SHARD=<i>/<n> keeps slice i of n of the test files: longest first, each file goes to the slice with the least
// recorded seconds so far (the lower slice number on a tie), so every file lands in exactly one slice. CI runs one slice per job.
// The files under "quiet" in timings.json time races against a busy CPU: they are dealt like any other file, but run one at a
// time after the pool of their slice has drained, and weigh four times their seconds in the deal.
const shardSpec = process.env.KATA_TEST_SHARD || undefined;
const shardMatch = shardSpec?.match(/^(\d+)\/(\d+)$/);
const [SHARD, SHARDS] = shardMatch ? [Number(shardMatch[1]), Number(shardMatch[2])] : [1, 1];
if (shardSpec && !(shardMatch && SHARD >= 1 && SHARD <= SHARDS)) throw new Error(`KATA_TEST_SHARD must be <i>/<n> with 1 <= i <= n, got ${shardSpec}.`);

// One `bun test` per file in a pool of poolSize() workers, each with its own KATA_HOME under the root.
// A file's output is printed whole when it ends, so parallel files never interleave.
async function runPool(files: string[], bunTest: string[], size = poolSize()): Promise<number> {
  const queue = slowFirst(files);
  const started = Date.now();
  let passed = 0, failed = 0;
  const failures: string[] = [];
  const worker = async (n: number) => {
    const home = path.join(root, `home-${n}`);
    mkdirSync(home, { recursive: true });
    const workerEnv = { ...env, KATA_HOME: home };
    assertIsolated(workerEnv);
    for (let file = queue.shift(); file && !signalled; file = queue.shift()) {
      const t0 = Date.now();
      const child = Bun.spawn([...bunTest, file], { env: { ...workerEnv, [FILE_VAR]: file }, stdout: "pipe", stderr: "pipe" });
      children.add(child);
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      children.delete(child);
      process.stdout.write(`\n=== ${file} (${code === 0 ? "pass" : `FAIL, exit ${code}`}, ${((Date.now() - t0) / 1000).toFixed(1)} s) ===\n${out}${err}`);
      const left = await leftBy(file, home);
      if (left.length) console.error(`${file} left ${left.length} process(es) running after it ended; stopped now:\n${left.join("\n")}`);
      if (code === 0 && !left.length) passed++; else { failed++; failures.push(file); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, (_, n) => worker(n)));
  console.log(`\n${files.length} test files: ${passed} passed, ${failed} failed${signalled ? ", interrupted" : ""}, ${((Date.now() - started) / 1000).toFixed(1)} s with ${size} workers.`);
  for (const file of failures) console.log(`  FAILED ${file}`);
  return failed ? 1 : 0;
}

// A file's own processes still alive once it ended are its leftovers: they carry its tag, whatever other files run beside it,
// so a file still running is never judged. Daemons in the worker's home, and in any store under the root whose daemon carries the
// file's tag, are stopped cleanly first; a process just stopped gets EXIT_GRACE_MS to exit. Returns them as described, already
// signalled; an interrupted run reports nothing, as at the end of the run.
async function leftBy(file: string, home: string): Promise<string[]> {
  if (signalled) return [];
  let left = leftoverProcesses(file);
  // Clean files cost nothing: the stores are scanned only once a tagged process is still alive.
  if (left.length) {
    await stopDaemons(home, root);
    const tagged = (pid: number) => { try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`${FILE_VAR}=${file}`); } catch { return false; } };
    await stopDaemons(root, root, tagged);
    left = leftoverProcesses(file);
  }
  for (const until = Date.now() + EXIT_GRACE_MS; left.length && !signalled && Date.now() < until; left = leftoverProcesses(file)) await Bun.sleep(100);
  for (const line of left) { try { process.kill(Number(line.split(" ")[0]), "SIGKILL"); } catch { /* already gone */ } }
  return signalled ? [] : left;
}

const before = snapshot();
try {
  const args = process.argv.slice(2);
  // Sorted: readdir order follows the filesystem, so two CI machines could list the files differently and their shards
  // would then miss or repeat files.
  // Test files live in one folder per subject (tests/<host>, tests/core, tests/tooling); the helpers in tests/support and the recorded fixtures are no test sources.
  const allTests = (readdirSync("tests", { recursive: true }) as string[]).map(file => file.split(path.sep).join("/")).filter(file => file.endsWith(".test.ts") && !/(^|\/)(support|fixtures)\//.test(file)).sort().map(file => "./tests/" + file);
  // KATA_TEST_AFFECTED_SINCE=<ref> makes `all` run only the test files a change since the merge base with <ref> can
  // affect (see tests/support/affected.ts). Whenever the selection cannot be trusted, everything runs.
  const since = args[0] === "all" ? process.env.KATA_TEST_AFFECTED_SINCE || undefined : undefined;
  let testPool = allTests;
  if (since) {
    const diff = Bun.spawnSync(["git", "diff", "--name-only", "--no-renames", `${since}...HEAD`], { stdout: "pipe", stderr: "pipe" });
    if (diff.exitCode !== 0) {
      console.log(`Running all test files: git diff ${since}...HEAD failed (${diff.stderr.toString().trim() || `exit ${diff.exitCode}`}).`);
    } else {
      const changedFiles = diff.stdout.toString().split("\n").filter(Boolean);
      const repoFile = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };
      const selection = selectAffected(changedFiles, allTests.map(file => file.slice(2)), repoFile);
      if ("all" in selection) console.log(`Running all test files: ${selection.all}.`);
      else {
        const picked = new Set(selection.selected.map(file => "./" + file));
        testPool = allTests.filter(file => picked.has(file));
        console.log(`Affected since ${since}: ${testPool.length} of ${allTests.length} test files.`);
      }
    }
  }
  // Tells CI whether this run covered every test file or only the affected ones (a pass is recorded under that name).
  if (process.env.KATA_TEST_SELECTION_FILE) writeFileSync(process.env.KATA_TEST_SELECTION_FILE, testPool === allTests ? "full" : "affected");
  // A quiet file keeps the whole runner to itself: it holds its slice for about the seconds it took beside three other files,
  // where a pooled file holds a quarter of that, so it is dealt four times as heavy. A file counts at least one second (its process
  // start), so the files recorded as instant spread over the slices.
  const dealtSeconds = (file: string) => Math.max(secondsOf(file), 1) * (quiet.has(file) ? 4 : 1);
  const load = new Array<number>(SHARDS).fill(0);
  const shardTests = [...testPool].sort((a, b) => dealtSeconds(b) - dealtSeconds(a) || (a < b ? -1 : 1)).filter(file => {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest] += dealtSeconds(file);
    return lightest === SHARD - 1;
  });
  if (SHARDS > 1) console.log(`Shard ${SHARD}/${SHARDS}: ${shardTests.length} of ${testPool.length} test files.`);
  const bunTest = [process.execPath, "test", "--timeout", "15000"];
  // `changed [ref]` keeps only the test files whose imports reach a file git sees as changed
  // (staged, unstaged, untracked, or since ref). It misses files read from disk and a changed Kata binary.
  const changed = args[0] === "changed" ? [args[1] ? `--changed=${args[1]}` : "--changed"] : [];
  const everything = !args.length || args[0] === "all";
  // A test folder stands for its test files, so `./tests/core ./tests/pi` runs in the pool too: one `bun test` for a
  // folder runs its files one after another (tests/core alone takes minutes that way).
  const named = changed.length || everything ? args : testArguments(args, allTests, process.cwd());
  // Two or more test files run in the pool; a name list with `bun test` flags such as `-t` keeps one `bun test` for all
  // of them, so the flags apply as written.
  const pooled = !everything && !changed.length && named.length > 1 && named.every(arg => arg.endsWith(".test.ts"));
  // `bun test` with no file names would run every test file under the directory, so an empty slice runs nothing at all.
  const suites: (() => Promise<number>)[] = everything && !shardTests.length ? []
    : everything && poolSize() > 1 ? [
      () => runPool(shardTests.filter(file => !quiet.has(file)), bunTest),
      () => runPool(shardTests.filter(file => quiet.has(file)), bunTest, 1)
    ]
    : pooled && poolSize() > 1 ? [() => runPool(named, bunTest)]
    : [() => runOne([...bunTest, ...changed, ...(changed.length ? allTests : everything ? shardTests : named)])];
  if (everything && !shardTests.length) console.log("No test files in this slice.");
  for (const suite of suites) {
    const code = await suite();
    if (code !== 0) { process.exitCode = code; break; }
  }
} finally {
  // A timed-out hook can outlive a fixture's afterAll and restart its daemon.
  // Once the test process exits, stop any remaining daemon in this runner's root.
  await stopDaemons(root);
  // A process a test started that outlived its file (an events follower whose host never stopped it, a daemon the stop
  // missed) inherited KATA_TEST_ROOT: stop it, and fail the run. A daemon names the root nowhere else; without /proc
  // (macOS) only a process whose arguments name a path under the root is found.
  let leftovers = leftoverProcesses();
  // `kata daemon stop` returns once the daemon removed its runtime record, before its teardown ends: a stopped daemon
  // gets EXIT_GRACE_MS to exit before it counts as left over. An interrupted run stops what is left at once, and reports nothing:
  // the tests it cut short could not stop their processes.
  for (const until = Date.now() + EXIT_GRACE_MS; leftovers.length && !signalled && Date.now() < until; leftovers = leftoverProcesses()) await Bun.sleep(100);
  for (const line of leftovers) { try { process.kill(Number(line.split(" ")[0]), "SIGKILL"); } catch { /* already gone */ } }
  if (leftovers.length && !signalled) {
    console.error(`${leftovers.length} process(es) outlived their run; stopped now (the file named is the one running when the process started; a list means it started during one of them):\n${leftovers.join("\n")}`);
    process.exitCode ||= 1;
  }
  if (signalled) process.exitCode = signalled;
  // The canary reads the runner's own home; a `kata` that lost KATA_HOME wrote to the tests' one instead.
  if (existsSync(path.join(userHome.HOME, ".kata"))) {
    console.error(`A kata call ran without KATA_HOME: it wrote a store at ${path.join(userHome.HOME, ".kata")}.`);
    process.exitCode ||= 1;
  }
  assertUnchanged(before);
  if (!process.exitCode) rmSync(root, { recursive: true, force: true });
  console.log(`Default Kata home canary unchanged. ${process.exitCode ? `Isolated test root kept for inspection: ${root}` : "Isolated test root removed."}`);
}
