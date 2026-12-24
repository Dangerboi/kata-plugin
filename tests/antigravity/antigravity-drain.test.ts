import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { fileStore } from "../../core/file-session";
import { drain } from "../../plugins/antigravity/src/hook";
import { poll } from "../support/kata-fixture";
import { internalFailure } from "../support/kata-errors";
import { antigravityHost, data, stop, COUNT_FILES, firstTurn, occurrences } from "./antigravity-host";

// A child's Stop that could not bind the lead: the saved report and the detached drain that posts it.

const { cwd, commentsOf, conversation, parentOf, planned, spawning, wrapKata, withKata, hung, lockOf, endHungWork, savedOf, reported, stoppedDown } = antigravityHost();

test("a child's Stop saves its exit and answers within its budget when Kata is too slow for the lead's bind", async () => {
	const { lead, child } = await reported("alpha printed");
	// Every `kata show` hangs: the bind's read of the plan parent never answers.
  const hold = hung("stop-bind", "show");
  child.limit.budgetMs = 6_000;
  const started = Date.now();
  try {
    expect(await withKata(hold.path, () => child.event("Stop", stop()))).toEqual({});
    expect(Date.now() - started).toBeLessThan(6_000);
    // The exit is saved.
    expect(savedOf(lead).delegates.find(record => record.id === child.id)?.exited).toBe("ended");
    expect(existsSync(lockOf(lead))).toBe(false);
  } finally { child.limit.budgetMs = undefined; }
  expect(await endHungWork(hold, lockOf(lead))).toBe(true);
}, 40_000);

test("a tracked child's Stop does not bind the lead's session; an untracked child's does", async () => {
  const lead = await planned("- [ ] Count files\n");
  const parent = (await parentOf(lead.id))!;
  const child = conversation(lead.id);
  await (await spawning(lead, COUNT_FILES)).bind(child);
  await child.event("SessionStart");
  await child.tool("send_message", { Message: "five", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  const watch = wrapKata("stop-tracked");
  await withKata(watch.path, () => child.event("Stop", stop()));
  expect(watch.kataCalls().length).toBeGreaterThan(0);
  expect(watch.kataCalls().filter(call => call.includes(parent))).toEqual([]);
  const { lead: other, child: untracked } = await reported("alpha printed");
  watch.forgetCalls();
  await withKata(watch.path, () => untracked.event("Stop", stop()));
  const otherParent = (await parentOf(other.id))!;
  expect(watch.kataCalls().filter(call => call.startsWith(`show ${otherParent}`)).length).toBeGreaterThan(0);
});

test("a child's Stop that could not bind the lead hands the report to a detached drain, which posts it", async () => {
  const { lead, drains, parent } = await stoppedDown();
  expect(drains).toEqual([[lead.id, cwd]]);
  await drain(lead.id, cwd);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
  expect(existsSync(lockOf(lead))).toBe(false);
});

test("a detached drain and the lead's own event together post the report once", async () => {
  const { lead, parent } = await stoppedDown();
  await Promise.all([drain(lead.id, cwd), firstTurn(lead)]);
  await drain(lead.id, cwd);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
});

test("a detached drain that finds Kata down leaves the report saved for the lead's next event", async () => {
  const { lead, parent } = await stoppedDown();
  const down = wrapKata("drain-down");
  down.refuse("show *", internalFailure("show failed"));
  await withKata(down.path, () => drain(lead.id, cwd));
  expect((await commentsOf(parent)).join("\n")).not.toContain("alpha printed");
  expect(existsSync(lockOf(lead))).toBe(false);
  await firstTurn(lead);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
});

test("a lock its owner died holding does not keep a drain from posting the report", async () => {
  const { lead, parent } = await stoppedDown();
  const owner = Bun.spawn(["sleep", "300"]);
  try {
    const lock = lockOf(lead);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, "owner"), `${owner.pid}:${Date.now()}:dead`);
    owner.kill("SIGKILL");
    await owner.exited;
    await drain(lead.id, cwd);
  } finally { owner.kill("SIGKILL"); await owner.exited; }
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
  expect(existsSync(lockOf(lead))).toBe(false);
}, 60_000);

test("a waiting lead event takes the lock a third party lets go just before the drain looks", async () => {
  const files = fileStore(data);
  // One round: the waiter has announced (its marker is there) before the third party lets go, a little before the drain's first look, which comes about DRAIN_PAUSE_MS after it starts.
  // Returns the oldest the waiter's marker got from its appearing to the end of the round (the drain's lock attempt included). A marker only keeps a drain off while it is younger than
  // WAITER_FRESH_MS, and each poll that renews it waits for several file operations, which a loaded machine can slow with no stall of the event loop: a round in which the marker
  // got that old says nothing about the drain, and is run again.
  // Mirrors WAITER_FRESH_MS (250, core/file-session.ts) minus the waiter's poll interval.
  const STALE_MARKER_MS = 225;
  const round = async (lead_ms: number) => {
    const { lead } = await stoppedDown();
    const hold = hung(`drain-race-${lead_ms}`, "show");
    const markerStart = `${path.basename(lockOf(lead))}.waiter-`;
    let third: Awaited<ReturnType<typeof files.acquire>> | undefined, waiter: Awaited<ReturnType<typeof files.acquire>> | undefined;
    let run: Promise<void> | undefined, watch: NodeJS.Timeout | undefined;
    let marker: string | undefined, stamp = 0, age = 0;
    // The marker holds the time of the waiter's last poll, which is what the drain reads. The gap between two stamps covers what passed between two samples.
    const sample = () => {
      let next: number;
      try { next = Number(readFileSync(path.join(data, marker!), "utf8")); } catch { return; }
      age = Math.max(age, Date.now() - next, stamp ? next - stamp : 0);
      stamp = next;
    };
    try {
      third = await files.acquire(lead.id, 1_000);
      const started = Date.now();
      run = withKata(hold.path, () => drain(lead.id, cwd));
      const waiting = files.acquire(lead.id, 2_500);
      waiting.catch(() => undefined);
      marker = await poll(async () => (await fsp.readdir(data)).find(name => name.startsWith(markerStart)), Boolean, 1_000);
      expect(marker).toBeDefined();
      sample();
      watch = setInterval(sample, 5);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, started + 500 - lead_ms - Date.now())));
      await third.release();
      waiter = await waiting.catch(error => { if (age < STALE_MARKER_MS) throw error; return undefined; });
    } finally {
      clearInterval(watch);
      hold.releaseCalls();
      await third?.release();
      await waiter?.release();
      await run?.catch(() => undefined);
    }
    return { took: !!waiter };
  };
  for (const lead_ms of [5, 15, 25, 35, 45, 55]) {
    let result = await round(lead_ms);
    for (let again = 0; !result.took && again < 3; again++) result = await round(lead_ms);
    expect(result.took).toBe(true);
  }
}, 120_000);

test("a drain does not take the session lock while a waiter's marker stays fresh, and posts once the marker stops", async () => {
  const { lead, parent } = await stoppedDown();
  const marker = path.join(data, `${lead.id}.json.lock.waiter-${process.pid}-slow`);
  // A waiter polling at 80 ms, well inside the 250 ms freshness; the lock itself is free.
  const beat = () => { const temporary = path.join(data, `.beat-${process.pid}.tmp`); writeFileSync(temporary, String(Date.now())); renameSync(temporary, marker); };
  beat();
  const timer = setInterval(beat, 80);
  let run: Promise<void> | undefined;
  try {
    run = drain(lead.id, cwd);
    await new Promise(resolve => setTimeout(resolve, 2_200));
    expect(existsSync(lockOf(lead))).toBe(false);
    expect((await commentsOf(parent)).join("\n")).not.toContain("alpha printed");
  } finally { clearInterval(timer); rmSync(marker, { force: true }); await run; }
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
}, 60_000);

test("a child's Stop whose report posted, or a drain with nothing owed, starts no bind", async () => {
  const { lead, child } = await reported("alpha printed");
  const drains: string[] = [];
  child.limit.spawnDrain = root => { drains.push(root); };
  await child.event("Stop", stop());
  expect(drains).toEqual([]);
  const watch = wrapKata("drain-idle");
  await withKata(watch.path, () => drain(lead.id, cwd));
  expect(watch.kataCalls()).toEqual([]);
});
