import { createHash } from "node:crypto";
import path from "node:path";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import { digest } from "../../core/model";
import { sha256Hex } from "../../core/sha256";
import * as posix from "../../core/posix-path";
import { canonicalPath } from "../../core/canonical-path";
import { kataShell } from "../../core/shell";
import { explicitParent } from "../../core/plan-parent";
import { slotKey } from "../../core/inbox";
import { CORE_ENV, debugTo, KATA_STORE_ENV, TRANSCRIPT_ENV, waitAtMost, type Timers } from "../../core/platform";
import { HOSTS, INTERNAL_ENV, SETTINGS, varsOf } from "../../core/settings";
import { readEnv } from "../../plugins/claude-code/src/settings";
import { spawnDetached } from "../../core/node-host";
import { entryLog } from "../../core/host-session";

test("an entry log writes the entries one core save appends at once in one save, and an append made while a save runs in the next", async () => {
  const saves: string[][] = [];
  let hold: Promise<void> | undefined;
  const log = entryLog({ save: async entries => { saves.push(entries.map(e => e.customType)); await hold; }, debug: error => { throw error; } });
  log.append("state", 1); log.append("finished.a", 2); log.append("state", 3);
  await log.settled();
  expect(saves).toEqual([["finished.a", "state"]]);
  const gate = Promise.withResolvers<void>();
  hold = gate.promise;
  log.append("finished.b", 4);
  while (saves.length < 2) await Promise.resolve();
  log.append("state", 5);
  gate.resolve();
  await log.settled();
  expect(saves.slice(1)).toEqual([["finished.a", "state", "finished.b"], ["finished.a", "finished.b", "state"]]);
});

test("the pure SHA-256 matches the published vectors", () => {
  expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
});

test("digest keeps the idempotency keys it produced, and the pure SHA-256 agrees with Node's over the padding boundaries", () => {
  expect(digest("abc")).toBe("ba7816bf8f01cfea414140de");
  expect(digest("plan", "phase", "content")).toBe("5883c3ce1dcaeef4892daea7");
  expect(digest("a", "b")).toBe("59b271ae1bbcb1d31d419298");
  for (const text of ["é日本語😀", "x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(119) + "\u0000y"]) {
    expect(sha256Hex(text)).toBe(createHash("sha256").update(text).digest("hex"));
  }
});

test("posix-path agrees with node:path on the inputs the core uses", () => {
  const cases: [string, string][] = [["/a/b", "."], ["/a/b/", "c"], ["/a/b", "../c"], ["/a", "/x/y"], ["/a/b", "./"], ["/", ".."], ["/a//b", "c/../d"]];
  for (const [base, rel] of cases) expect(posix.resolve(base, rel)).toBe(path.posix.resolve(base, rel));
  for (const p of ["/a/b/c.txt", "/a/b/", "/a", "/", "a/b", "c"]) {
    expect(posix.basename(p)).toBe(path.posix.basename(p));
    expect(posix.dirname(p)).toBe(path.posix.dirname(p));
  }
  expect(posix.join("/a/b", "c.txt")).toBe(path.posix.join("/a/b", "c.txt"));
  expect(posix.join("/a/b/..", "c")).toBe("/a/c");
});

test("canonicalPath resolves symlinks through the host's realpath, and a missing file through its folder", async () => {
  const real = async (p: string) => { if (p === "/link/dir") return "/real/dir"; throw new Error("ENOENT"); };
  const host = { path: posix.posixPath, realpath: real };
  expect(await canonicalPath(host, "s.jsonl", "/link/dir")).toBe("/real/dir/s.jsonl");
  expect(await canonicalPath(host, "/nowhere/s.jsonl", "/link/dir")).toBe("/nowhere/s.jsonl");
});

test("a Node host keeps node:path's results, Windows included", async () => {
  const win = { path: path.win32, realpath: async (p: string) => { if (p === "C:\\work\\link") return "D:\\real"; throw new Error("ENOENT"); } };
  expect(await canonicalPath(win, "s.jsonl", "C:\\work\\link")).toBe(path.win32.join("D:\\real", "s.jsonl"));
  expect(await canonicalPath(win, "..\\other\\s.jsonl", "C:\\work\\link")).toBe(path.win32.resolve("C:\\work\\link", "..\\other\\s.jsonl"));
  expect(kataShell({ basename: path.win32.basename, executable: "kata", vars: [] }).commands("'C:\\tools\\kata' list").map(c => c.words.map(w => w.value))).toEqual([["list"]]);
  expect(kataShell({ basename: posix.posixPath.basename, executable: "kata", vars: [] }).commands("'C:\\tools\\kata' list")).toEqual([]);
  expect(explicitParent({ path: path.win32, cwd: "C:\\work\\..\\app", explicit: "p#1" })?.workspace).toBe("C:\\app");
});

test("slotKey is unpadded base64url of the address bytes", () => {
  expect(slotKey("")).toBe("notify.");
  expect(slotKey("lead/worker")).toBe("notify.bGVhZC93b3JrZXI");
  expect(slotKey("ü/日?>")).toBe("notify.w7wv5pelPz4");
  expect([slotKey("a"), slotKey("aa"), slotKey("aaa"), slotKey("aaaa")]).toEqual(["notify.YQ", "notify.YWE", "notify.YWFh", "notify.YWFhYQ"]);
  const long = "x".repeat(300_000);
  expect(Buffer.from(slotKey(long).slice("notify.".length), "base64url").toString()).toBe(long);
});

test("waitAtMost gives up when its timer fires, hands a rejection to the sink and cancels the timer it armed", async () => {
  const armed: { fire: () => void; cancelled: boolean }[] = [];
  const timers: Timers = { setTimer: fire => { const timer = { fire, cancelled: false }; armed.push(timer); return timer; }, clearTimer: handle => { (handle as { cancelled: boolean }).cancelled = true; } };
  const errors: unknown[] = [];

  const waiting = waitAtMost(new Promise<string>(() => {}), 250, e => errors.push(e), timers);
  armed[0].fire();
  expect(await waiting).toBeUndefined();

  expect(await waitAtMost(Promise.resolve("done"), 250, e => errors.push(e), timers)).toBe("done");
  expect(armed[1].cancelled).toBe(true);

  const boom = new Error("boom");
  expect(await waitAtMost(Promise.reject(boom), 250, e => errors.push(e), timers)).toBeUndefined();
  expect(errors).toEqual([boom]);
});

test("debugTo writes the error to its file, and nothing without one", () => {
  const written: [string, string][] = [];
  debugTo("/log", (file, text) => written.push([file, text]))(new Error("boom"));
  expect(written).toHaveLength(1);
  expect(written[0][0]).toBe("/log");
  expect(written[0][1]).toContain("Error: boom");
  debugTo(undefined, (file, text) => written.push([file, text]))("quiet");
  expect(written).toHaveLength(1);
});

test("off, 0, false and no as the debug file turn the file off instead of naming one", () => {
  const written: [string, string][] = [];
  for (const off of ["off", "0", "No", " false "]) debugTo(off, (file, text) => written.push([file, text]))("quiet");
  expect(written).toEqual([]);
  debugTo("/log", (file, text) => written.push([file, text]))("loud");
  expect(written).toHaveLength(1);
});

test("detached spawn reports asynchronous and synchronous failures without throwing", async () => {
  const errors: unknown[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  const reportsReached = (count: number) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (errors.length >= count) resolve(); else waiting.push({ count, resolve });
    return promise;
  };
  const debug = debugTo("/log", (_file, line) => { errors.push(line); for (const w of waiting) if (errors.length >= w.count) w.resolve(); });
  expect(() => spawnDetached("/no-such-kata-executable", [], { cwd: process.cwd() }, debug)).not.toThrow();
  await reportsReached(1);
  expect(String(errors[0])).toContain("ENOENT");
  expect(() => spawnDetached("bad\0file", [], { cwd: process.cwd() }, debug)).not.toThrow();
  await reportsReached(2);
});

test("a guarded detached end reads an issue whose show prints megabytes of comments, and runs", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "guarded-")), marker = path.join(dir, "ran"), shown = path.join(dir, "show.json"), file = path.join(dir, "kata");
  try {
    writeFileSync(shown, JSON.stringify({ issue: { owner: "lead", metadata: {} }, comments: [{ body: "x".repeat(3 * 1024 * 1024) }] }));
    writeFileSync(file, `#!/bin/sh\nif [ "$1" = show ]; then cat "${shown}"; else touch "${marker}"; fi\n`);
    chmodSync(file, 0o755);
    spawnDetached(file, ["agent-hook", "attention-native", "end"], { cwd: dir, guard: { show: ["show", "proj#a1"], owner: "lead", teammates: [""] } });
    const deadline = Date.now() + 8_000;
    while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(50);
    expect(existsSync(marker)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// What a host-neutral core may not reach: any import that is not a relative one, and the Node/Bun globals below.
// Comments and string contents are not code, so the text is checked after Bun's transpiler has stripped them.
// The Node host modules: what the core takes from Node (node-host) and the saved state of a host that keeps its sessions in files (file-session).
const NODE_MODULES = ["node-host.ts", "file-session.ts"];
test("core/ imports nothing from Node, except the Node host modules", () => {
  const transpiler = new Bun.Transpiler({ loader: "ts", minifyWhitespace: true });
  const coreDir = path.resolve(import.meta.dir, "../../core");
  const files = readdirSync(coreDir).filter(name => name.endsWith(".ts") && !NODE_MODULES.includes(name));
  expect(files.length).toBeGreaterThan(10);
  const offenders: string[] = [];
  for (const name of files) {
    const source = readFileSync(path.join(coreDir, name), "utf8");
    for (const imported of transpiler.scanImports(source)) if (!imported.path.startsWith(".")) offenders.push(`${name}: imports ${imported.path}`);
    const code = transpiler.transformSync(source).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
    for (const use of code.match(/\b(?:process|Buffer|setTimeout|clearTimeout|setInterval|clearInterval|__dirname|__filename)\b|\brequire\(|\bBun\.|\bimport\.meta/g) ?? []) offenders.push(`${name}: uses ${use}`);
  }
  expect(offenders).toEqual([]);
});

test("the Claude Code adapter asks its host for every variable the core reads", async () => {
  const asked: string[] = [];
  await readEnv({ env: { get: async (name: string) => { asked.push(name); return undefined; } } } as any);
  expect(CORE_ENV.length).toBeGreaterThan(0);
  for (const name of CORE_ENV) expect(asked).toContain(name);
});

// The store variables are named only to recognise them in a shell command's text (core/shell.ts OWN_STORE) and to scrub them from test runs; the core never reads them from its environment.
const NAMED_IN_COMMANDS: readonly string[] = KATA_STORE_ENV;

// The registry names the host variables (platform.ts, one of the core files), so they are known by it.
const internal = new Set<string>(INTERNAL_ENV);
const registered = new Set(SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : [])));

test("CORE_ENV lists every KATA_ variable the core names, except the transcript variables it only sets and the store variables it only spots in commands", () => {
  const coreDir = path.resolve(import.meta.dir, "../../core");
  const named = new Set<string>();
  for (const name of readdirSync(coreDir).filter(n => n.endsWith(".ts"))) {
    for (const match of readFileSync(path.join(coreDir, name), "utf8").matchAll(/"(KATA_[A-Z_]+)"/g)) named.add(match[1]);
  }
  expect([...named].filter(name => !(CORE_ENV as readonly string[]).includes(name) && !registered.has(name) && !internal.has(name) && !(TRANSCRIPT_ENV as readonly string[]).includes(name) && !NAMED_IN_COMMANDS.includes(name))).toEqual([]);
});
