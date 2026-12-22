import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { drain } from "../../plugins/antigravity/src/hook";
import { until } from "../support/kata-fixture";
import { antigravityHost } from "./antigravity-host";

// How long a detached drain holds the session lock while Kata hangs. These tests time the lock, so the file holds only them.

const { cwd, withKata, hung, lockOf, stoppedDown } = antigravityHost();

test("a detached drain whose bind hangs lets go of the session lock well before a lead event gives up waiting for it", async () => {
  const { lead } = await stoppedDown();
  const hold = hung("drain-hung", "show");
  const began = Date.now();
  let freed: number | undefined;
  try {
    const run = withKata(hold.path, () => drain(lead.id, cwd));
    // The lock appears with the drain's attempt and goes again between its attempts.
    let seen = false;
    await until(() => {
      const held = existsSync(lockOf(lead));
      if (held) seen = true;
      else if (seen) freed = Date.now() - began;
      return freed !== undefined;
    }, 20_000);
    hold.releaseCalls();
    await run;
  } finally { hold.releaseCalls(); }
  expect(freed).toBeDefined();
  // A lead event waits 16 s for the lock; the drain's first hold ends in about 10.
  expect(freed!).toBeLessThan(12_000);
}, 60_000);

test("the session lock is free for a lead event's poll between one drain's last attempt and the next drain's first", async () => {
  const { lead } = await stoppedDown();
  // Kata is slow: every attempt of both drains holds the lock for its whole hold.
  const hold = hung("drain-two", "show");
  const runs: Promise<void>[] = [];
  // Each free stretch of the lock as a waiter polling every 25 ms (as a lead event does) sees it: [length ms] after each hold.
  const gaps: number[] = [];
  let held = false, freeSince = 0;
  try {
    runs.push(withKata(hold.path, () => drain(lead.id, cwd)));
    // The second child's Stop comes during the first drain's second attempt: it waits for the first to end and still has time for an attempt of its own.
    setTimeout(() => runs.push(withKata(hold.path, () => drain(lead.id, cwd))), 10_000);
    // The first drain makes three attempts and the second one: four holds, so three gaps.
    await until(() => {
      const now = existsSync(lockOf(lead));
      if (now && !held) { if (freeSince) gaps.push(Date.now() - freeSince); }
      else if (!now && held) freeSince = Date.now();
      held = now;
      return gaps.length === 3;
    }, 60_000);
  } finally { hold.releaseCalls(); }
  await Promise.all(runs);
  // Every gap, the boundary between the drains included: a lead event waits 16 s, and the holds either side take up to 10 s each.
  expect(gaps).toHaveLength(3);
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(300);
}, 120_000);

test("a drain attempt whose bind outruns its wait starts no Kata call once it let go of the session lock, and one already running finishes alone", async () => {
  const { lead } = await stoppedDown();
  const hold = hung("drain-outrun", "show");
  let run: Promise<void> | undefined;
  try {
    run = withKata(hold.path, () => drain(lead.id, cwd));
    let seen = false;
    await until(() => { const held = existsSync(lockOf(lead)); if (held) seen = true; return seen && !held; }, 20_000);
    const calls = hold.kataCalls().length;
    hold.releaseCalls();
    // The held call finishes while the lock is free; the next attempt takes the lock again after a 500 ms pause. What the old attempt did after its call finished, it did before that: the log is read in between.
    let between = -1;
    const resumed = await until(() => {
      const held = existsSync(lockOf(lead));
      if (!held && hold.landedCalls().length) between = hold.kataCalls().length;
      return held && between >= 0;
    }, 20_000);
    expect(resumed).toBe(true);
    expect(between).toBe(calls);
  } finally { hold.releaseCalls(); }
  await run;
}, 60_000);
