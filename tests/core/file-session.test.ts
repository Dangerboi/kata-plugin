import { expect, spyOn, test } from "bun:test";
import * as fsp from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createOwed, fileStore, LockTimeout } from "../../core/file-session";
import { SESSION_KEEP_DAYS } from "../../core/limits";
import { LIMITS } from "../../core/limits";
import { assertIsolated } from "../support/isolation";
import { until } from "../support/kata-fixture";

assertIsolated();

const folder = () => mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "file-session-"));
const holdLock = (store: ReturnType<typeof fileStore>, id: string, owner: string) => {
  mkdirSync(store.lockOf(id), { recursive: true });
  writeFileSync(path.join(store.lockOf(id), "owner"), owner);
};

test("a lock whose owner is gone, or that is older than any hook runs, is reaped; a young live one is not", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    // The owner's process id is long gone.
    holdLock(store, "s", `2147483646:${Date.now()}:dead`);
    await (await store.acquire("s", 1_000)).release();
    expect(existsSync(store.lockOf("s"))).toBe(false);
    // A live process id that was reused: only the lock's age says it is stale.
    holdLock(store, "s", `${process.pid}:${Date.now() - 60_000}:reused`);
    await (await store.acquire("s", 1_000)).release();
    // A young lock of a live process keeps its place, and waiting for it ends in a timeout that names the session.
    holdLock(store, "s", `${process.pid}:${Date.now()}:live`);
    await expect(store.acquire("s", 200)).rejects.toBeInstanceOf(LockTimeout);
    expect(readFileSync(path.join(store.lockOf("s"), "owner"), "utf8")).toContain(":live");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Real timers on purpose: the lock is taken by processes racing on the file system, and the holder's pause is what lets another one overlap if the lock were not exclusive.
test("a lock is never visible without its owner, and holders under contention never overlap", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const counter = path.join(dir, "counter");
    writeFileSync(counter, "0");
    let ownerless = 0, running = true;
    const watch = (async () => { while (running) { try { if (!readdirSync(store.lockOf("s")).includes("owner")) ownerless++; } catch { /* no lock now, or it was released between looks */ } await new Promise(resolve => setTimeout(resolve, 0)); } })();
    await Promise.all(Array.from({ length: 12 }, () => store.locked("s", 20_000, async () => {
      const seen = Number(readFileSync(counter, "utf8"));
      await new Promise(resolve => setTimeout(resolve, 5));
      writeFileSync(counter, String(seen + 1));
    })));
    running = false;
    await watch;
    expect(Number(readFileSync(counter, "utf8"))).toBe(12);
    expect(ownerless).toBe(0);
    expect(readdirSync(dir).filter(name => /lock|\.new$|reaped|released/.test(name))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a write lands while its holder owns the lock and is dropped once another holder has it", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const lock = await store.acquire("s", 1_000);
    await lock.save(() => ({ marker: "mine" }));
    expect(JSON.parse(readFileSync(store.fileOf("s"), "utf8")).marker).toBe("mine");
    // Another holder took the lock (this one's was reaped): this holder's later write must not land.
    writeFileSync(path.join(store.lockOf("s"), "owner"), `${process.pid}:${Date.now()}:another`);
    await lock.save(() => ({ marker: "stale" }));
    expect(JSON.parse(readFileSync(store.fileOf("s"), "utf8")).marker).toBe("mine");
    expect(readdirSync(dir).filter(name => name.endsWith(".tmp"))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a file that is not a state object is moved aside and the session starts again; one that cannot be read is an error", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    expect(await store.load("missing")).toEqual({});
    writeFileSync(store.fileOf("s"), '{"entries": [');
    // A read that must change nothing finds none and leaves the file.
    expect(await store.load("s", { aside: false })).toEqual({});
    expect(readFileSync(store.fileOf("s"), "utf8")).toBe('{"entries": [');
    const loaded = await store.load("s");
    expect(loaded.value).toBeUndefined();
    expect(readFileSync(loaded.moved!, "utf8")).toBe('{"entries": [');
    expect(existsSync(store.fileOf("s"))).toBe(false);
    writeFileSync(store.fileOf("s"), "[1]");
    expect((await store.load("s")).moved).toBeDefined();
    // A directory where the file should be: unreadable, never a new session.
    mkdirSync(store.fileOf("dir"));
    await expect(store.load("dir")).rejects.toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a prune removes what has gone, never what is kept or held, and checks the age again before it removes", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const old = (Date.now() - 40 * 86_400_000) / 1000;
    for (const name of ["old.json", "own.json", "held.json", "recent.json"]) writeFileSync(path.join(dir, name), "{}");
    mkdirSync(path.join(dir, "old.json.lock"));
    for (const name of ["old.json", "old.json.lock", "own.json", "held.json"]) utimesSync(path.join(dir, name), old, old);
    const removed = await store.prune({ keep: name => name === "own.json", held: name => name === "held.json", expired: (_name, age) => age > 30 * 86_400_000 });
    expect(removed.sort()).toEqual(["old.json", "old.json.lock"]);
    expect(readdirSync(dir).sort()).toEqual(["held.json", "own.json", "recent.json"]);
    // A file written between the decision and the removal keeps its life.
    utimesSync(path.join(dir, "recent.json"), old, old);
    expect(await store.prune({ minAgeMs: 86_400_000, expired: async name => { utimesSync(path.join(dir, name), Date.now() / 1000, Date.now() / 1000); return true; } })).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an owed notice is kept once, at most ten, and told with the answer that carries it", () => {
  const owed = createOwed(undefined, () => 1);
  owed.owe("a"); owed.owe("a"); owed.owe("b", "warning");
  const due = owed.due();
  expect(due.messages).toEqual(["a", "b"]);
  // Taken, not yet marked: a hook cut off before its answer leaves them due.
  expect(owed.due().messages).toEqual(["a", "b"]);
  due.mark();
  expect(owed.due().messages).toEqual([]);
  // A message already told is not owed again while it is on the list.
  owed.owe("a");
  expect(owed.due().messages).toEqual([]);
  // A notice that is news each time it comes is told again once the earlier one went, and still waiting counts once.
  owed.owe("r", undefined, true); owed.owe("r", undefined, true);
  expect(owed.due().messages).toEqual(["r"]);
  owed.due().mark();
  owed.owe("r", undefined, true);
  expect(owed.due().messages).toEqual(["r"]);
  owed.due().mark();
  for (let i = 0; i < 12; i++) owed.owe(`n${i}`);
  expect(owed.saved()).toHaveLength(10);
  expect(owed.due().messages).toEqual(Array.from({ length: 10 }, (_, i) => `n${i + 2}`));
});

test("pruneSessions removes what the keep days outdated and spares the current session's file, lock and copies", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const old = (Date.now() - (SESSION_KEEP_DAYS + 1) * 86_400_000) / 1000;
    for (const name of ["a.json", "a.json.lock", "a.json.corrupt-1", "b.json", "b.json.lock"]) { writeFileSync(path.join(dir, name), "{}"); utimesSync(path.join(dir, name), old, old); }
    writeFileSync(path.join(dir, "fresh.json"), "{}");
    expect((await store.pruneSessions("a")).sort()).toEqual(["b.json", "b.json.lock"]);
    expect(readdirSync(dir).sort()).toEqual(["a.json", "a.json.corrupt-1", "a.json.lock", "fresh.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pruneSessions keeps a file that is young again when it comes to remove it", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    writeFileSync(path.join(dir, "resumed.json"), "{}");
    // The clock the first look judges by is ahead, so it finds the file outdated; the look before the removal finds it just written.
    expect(await store.pruneSessions("a", Date.now() + (SESSION_KEEP_DAYS + 1) * 86_400_000)).toEqual([]);
    expect(existsSync(path.join(dir, "resumed.json"))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const waiterMarkers = (dir: string) => readdirSync(dir).filter(name => name.includes(".lock.waiter-"));
const plant = (store: ReturnType<typeof fileStore>, dir: string, pid: number, stamp: number, tag = "planted") => {
  const file = path.join(dir, `${path.basename(store.lockOf("s"))}.waiter-${pid}-${tag}`);
  writeFileSync(file, String(stamp));
  return file;
};

test("a polite acquire waits out a fresh waiter marker of a live process", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    plant(store, dir, process.pid, Date.now());
    const began = Date.now();
    // Only the marker is in the way: the lock itself is free. The wait ends well inside the marker's 250 ms freshness window (a loaded machine may start the scan late).
    await expect(store.acquire("s", 60, { polite: true })).rejects.toBeInstanceOf(LockTimeout);
    expect(Date.now() - began).toBeGreaterThanOrEqual(50);
    expect(existsSync(store.lockOf("s"))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a polite acquire takes the lock past a stale marker, and deletes one that is over-age or whose process is dead", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const aged = plant(store, dir, process.pid, Date.now() - LIMITS.fileLockMaxAgeMs - 1_000), dead = plant(store, dir, 2147483646, Date.now());
    const stale = plant(store, dir, process.pid, Date.now() - 5_000, "stale");
    await (await store.acquire("s", 1_000, { polite: true })).release();
    expect(existsSync(aged)).toBe(false);
    expect(existsSync(stale)).toBe(true);
    expect(existsSync(dead)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a marker that cannot be read is neither fresh nor deleted while its process is alive", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const unreadable = path.join(dir, `${path.basename(store.lockOf("s"))}.waiter-${process.pid}-dir`);
    mkdirSync(unreadable);
    await (await store.acquire("s", 1_000, { polite: true })).release();
    expect(existsSync(unreadable)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a polite acquire does not honour the marker of a live process that stamps the future, and deletes one that reads empty", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const empty = plant(store, dir, process.pid, 0, "empty");
    writeFileSync(empty, "");
    const future = plant(store, dir, process.pid, Date.now() + 60_000, "future");
    await (await store.acquire("s", 1_000, { polite: true })).release();
    expect(existsSync(empty)).toBe(false);
    expect(existsSync(future)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a waiter's marker is replaced whole: a reader racing its rewrites never finds it missing or empty, and no temporary file is left", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const first = await store.acquire("s", 1_000);
    // A second holder that cannot get the lock rewrites its marker every 25 ms until the lock frees.
    const waiting = store.acquire("s", 5_000);
    const marker = () => waiterMarkers(dir)[0];
    for (let i = 0; i < 100 && !marker(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(marker()).toBeDefined();
    const file = path.join(dir, marker()!);
    let empty = 0;
    const end = Date.now() + 1_000;
    while (Date.now() < end) {
      let text = "";
      try { text = readFileSync(file, "utf8"); } catch { /* a replacement never leaves the path missing */ empty++; }
      if (text === "") empty++;
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(empty).toBe(0);
    await first.release();
    await (await waiting).release();
    expect(readdirSync(dir).filter(name => name.endsWith(".tmp"))).toEqual([]);
    expect(waiterMarkers(dir)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a waiter that found the lock held leaves no marker behind, after it acquires or after it times out, and an uncontended acquire writes none", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const first = await store.acquire("s", 1_000);
    expect(waiterMarkers(dir)).toEqual([]);
    const waiting = store.acquire("s", 5_000);
    await until(() => waiterMarkers(dir).length > 0);
    expect(waiterMarkers(dir)).toHaveLength(1);
    await first.release();
    await (await waiting).release();
    expect(waiterMarkers(dir)).toEqual([]);
    holdLock(store, "s", `${process.pid}:${Date.now()}:live`);
    await expect(store.acquire("s", 150)).rejects.toBeInstanceOf(LockTimeout);
    expect(waiterMarkers(dir)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a polite acquire waits for a polling waiter and the waiter wins the lock", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const first = await store.acquire("s", 1_000);
    const waiting = store.acquire("s", 5_000), polite = store.acquire("s", 5_000, { polite: true });
    expect(await until(() => waiterMarkers(dir).length > 0)).toBe(true);
    await first.release();
    const winner = await waiting;
    let took = false;
    polite.then(lock => { took = true; return lock.release(); }, () => undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(took).toBe(false);
    await winner.release();
    await polite;
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a save says whether it landed: one refused because the lock was given up does not", async () => {
  const dir = folder(), store = fileStore(dir);
  try {
    const lock = await store.acquire("s", 1_000);
    expect(await lock.save(() => ({}))).toBe(true);
    lock.freeze();
    expect(await lock.save(() => ({}))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a save whose rename is refused once, as Windows does over a file being read, is tried again", async () => {
  const dir = folder(), store = fileStore(dir);
  const real = fsp.rename;
  let refused = false;
  const renaming = spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (!refused && String(to) === store.fileOf("s")) { refused = true; throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }
    return real(from, to);
  });
  try {
    const lock = await store.acquire("s", 1_000);
    expect(await lock.save(() => ({ marker: "kept" }))).toBe(true);
    await lock.release();
    expect(refused).toBe(true);
    expect((await store.load<{ marker: string }>("s")).value?.marker).toBe("kept");
  } finally { renaming.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});
