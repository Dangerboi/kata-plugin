import { expect, test } from "bun:test";
import { fileStore } from "../../plugins/codex/core/file-session";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { E, hook, suppliedLead, recordOf, runAs, statusOf, endCalls, flag, idleFor } from "./codex-host";

// Attention ends that are still owed: retries, saved values, and entries of idle sessions.

test("an attention end Kata could not be asked stays owed, and a replayed SessionEnd makes it again until Kata takes it", () => {
  const f = suppliedLead("owed-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    expect(f.run(E.end()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "owed-end").entries).toMatchObject([{ ref: "demo#par1", generation: "codex-owed-end", ending: { attempts: 1 } }]);
    flag(f.root, "end-down", false);
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "owed-end")).toBeUndefined();
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
  } finally { f.close(); }
});

test("an attention end Kata refuses is dropped at once and said once, with the command that ends it by hand", () => {
  const f = suppliedLead("refused-end");
  try {
    f.run(E.start());
    flag(f.root, "end-refused", true);
    const refused = f.run(E.end());
    // SessionEnd has no answer to carry it: it is kept for the next lead's SessionStart, and the status script shows it meanwhile.
    expect(refused.stderr).toBe("");
    expect(statusOf(f)).toContain("attention notice");
    const told = JSON.parse(runAs(f, "refused-next", E.start()).stdout).systemMessage;
    expect(told).toContain("Kata refused to end the session attention of demo#par1 (session refused-end)");
    expect(told).toContain("kata agent-hook attention-native codex end --session 'refused-end' --ref 'demo#par1'");
    expect(recordOf(f.root, "refused-end")).toBeUndefined();
    expect(statusOf(f)).not.toContain("attention notice");
    expect(String(JSON.parse(runAs(f, "refused-third", E.start()).stdout).systemMessage ?? "")).not.toContain("refused");
    expect(endCalls(f.root)).toHaveLength(1);
  } finally { f.close(); }
});

test("an attention end is tried three times in all, then dropped and said, and a pending end older than a week is dropped without a call", () => {
  const f = suppliedLead("tries-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    expect(f.run(E.end()).stderr).toBe("");
    expect(f.run(E.end()).stderr).toBe("");
    expect(f.run(E.end()).stderr).toBe("");
    // The last attempt is shown as one that will be dropped, not retried.
    expect(recordOf(f.root, "tries-end")).toBeUndefined();
    expect(JSON.parse(runAs(f, "tries-next", E.start()).stdout).systemMessage).toContain("Kata could not be reached in 3 attempts");
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(3);
    // An end owed for more than seven days is dropped by the next lead's SessionStart, with no call.
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "week-old.json"), JSON.stringify({ version: 1, session: "week-old", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-week-old", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }] }));
    flag(f.root, "end-down", false);
    const start = runAs(f, "next-lead", E.start());
    expect(JSON.parse(start.stdout).systemMessage).toContain("Kata: the session attention of demo#par1 (session week-old) is still not ended: it was not ended in 3 attempts or 7 days");
    expect(recordOf(f.root, "week-old")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(3);
  } finally { f.close(); }
});

test("an attention end uses the ref, folder and generation the start saved, whatever KATA_REF, KATA_SESSION_ID and the event's folder say by then", () => {
  const f = suppliedLead("saved-end");
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), "kata-codex-elsewhere-"));
  try {
    f.run(E.start());
    Object.assign(f.env, { KATA_REF: "demo#zz99", KATA_SESSION_ID: "launcher-9" });
    expect(hook(f.root, f.env, { ...E.end(), session_id: "saved-end", cwd: elsewhere }).status).toBe(0);
    expect(endCalls(f.root)).toEqual(["KATA_SESSION_ID=codex-saved-end agent-hook attention-native codex end --session saved-end --ref demo#par1 --json --workspace " + f.root]);
    expect(readFileSync(path.join(f.root, "attention-cwd"), "utf8").split("\n").filter(Boolean).at(-1)).toBe(realpathSync(f.root));
  } finally { rmSync(elsewhere, { recursive: true, force: true }); f.close(); }
});

test("a start with the same ref, generation and session takes over a pending end, and the session's own end then ends it", () => {
  const f = suppliedLead("superseded-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.run(E.resume());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "superseded-end").entries[0].ending).toBeUndefined();
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "superseded-end")).toBeUndefined();
  } finally { f.close(); }
});

test("a later lead's SessionStart retries the ends other sessions still owe, two at most each time, and the plugin's own start is not held up by them", () => {
  const f = suppliedLead("sweep-a");
  try {
    for (const id of ["sweep-a", "sweep-b", "sweep-c"]) runAs(f, id, E.start());
    flag(f.root, "end-down", true);
    for (const id of ["sweep-a", "sweep-b", "sweep-c"]) runAs(f, id, E.end());
    expect(endCalls(f.root)).toHaveLength(3);
    flag(f.root, "end-down", false);
    const start = runAs(f, "sweep-d", E.start());
    expect(start.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(5);
    expect(["sweep-a", "sweep-b", "sweep-c"].filter(id => recordOf(f.root, id))).toHaveLength(1);
    runAs(f, "sweep-e", E.start());
    expect(endCalls(f.root)).toHaveLength(6);
    expect(["sweep-a", "sweep-b", "sweep-c"].filter(id => recordOf(f.root, id))).toHaveLength(0);
  } finally { f.close(); }
});

test("an attention entry of a session that exited without SessionEnd is ended once the session has been idle for 72 hours, and one idle for less is left alone", () => {
  const f = suppliedLead("idle-a");
  try {
    for (const id of ["idle-a", "idle-b", "idle-c"]) runAs(f, id, E.start());
    idleFor(f.root, "idle-a", 73);
    idleFor(f.root, "idle-b", 71);
    runAs(f, "idle-d", E.start());
    expect(endCalls(f.root)).toEqual(["KATA_SESSION_ID=codex-idle-a agent-hook attention-native codex end --session idle-a --ref demo#par1 --json --workspace " + f.root]);
    expect(recordOf(f.root, "idle-a")).toBeUndefined();
    for (const id of ["idle-b", "idle-c"]) expect(recordOf(f.root, id).entries[0].ending).toBeUndefined();
    // Idle ones are ended no matter how long ago; a later hook of the session before that keeps it live.
    idleFor(f.root, "idle-b", 80);
    runAs(f, "idle-e", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "idle-b")).toBeUndefined();
  } finally { f.close(); }
});

test("a promoted idle entry owes its end from the sweep on, so a Kata outage counts attempts from then and not from the session's last hook", () => {
  const f = suppliedLead("promoted-a");
  try {
    runAs(f, "promoted-a", E.start());
    // Idle for twenty days: ended from the sweep's time, not dropped as older than a week.
    idleFor(f.root, "promoted-a", 24 * 20);
    flag(f.root, "end-down", true);
    const before = Date.now();
    runAs(f, "promoted-b", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    const ending = recordOf(f.root, "promoted-a").entries[0].ending;
    expect(ending.attempts).toBe(1);
    expect(ending.at).toBeGreaterThanOrEqual(before - 1000);
  } finally { f.close(); }
});

test("an idle session whose state file is gone is judged by its record's own age", () => {
  const f = suppliedLead("nostate-a");
  try {
    runAs(f, "nostate-a", E.start());
    runAs(f, "nostate-b", E.start());
    idleFor(f.root, "nostate-a", 100, { keepState: false });
    idleFor(f.root, "nostate-b", 100, { keepState: false });
    // The record of b is touched, as a hook of the session would: it is not idle.
    const touched = path.join(f.root, "attention", "nostate-b.json");
    writeFileSync(touched, JSON.stringify({ ...JSON.parse(readFileSync(touched, "utf8")), entries: JSON.parse(readFileSync(touched, "utf8")).entries.map((e: object) => ({ ...e, startedAt: Date.now() })) }));
    runAs(f, "nostate-c", E.start());
    expect(recordOf(f.root, "nostate-a")).toBeUndefined();
    expect(recordOf(f.root, "nostate-b")).toBeDefined();
  } finally { f.close(); }
});

test("an entry whose start is older than 72 hours but whose session saved its state lately is not ended", () => {
  const f = suppliedLead("recent-state");
  try {
    runAs(f, "recent-state", E.start());
    idleFor(f.root, "recent-state", 100);
    const now = new Date();
    utimesSync(path.join(f.root, "session", "recent-state.json"), now, now);
    runAs(f, "recent-next", E.start());
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "recent-state").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("with the state file gone, a record changed lately keeps an old entry alive: the record's own change decides", () => {
  const f = suppliedLead("rec-mtime");
  try {
    runAs(f, "rec-mtime", E.start());
    idleFor(f.root, "rec-mtime", 100, { keepState: false });
    const now = new Date();
    utimesSync(path.join(f.root, "attention", "rec-mtime.json"), now, now);
    runAs(f, "rec-next", E.start());
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "rec-mtime").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("a session that resumes after 72 hours idle never has its own entries ended as idle", () => {
  const f = suppliedLead("own-idle");
  try {
    runAs(f, "own-idle", E.start());
    idleFor(f.root, "own-idle", 100);
    // Resumed on another ticket: the old entry is not this start's to take over, and it is not idle for a session that is running now.
    const resumed = hook(f.root, { ...f.env, KATA_REF: "demo#par2" }, { ...E.resume(), session_id: "own-idle", cwd: f.root });
    expect(resumed.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "own-idle").entries.map((e: any) => [e.ref, e.ending])).toEqual([["demo#par1", undefined], ["demo#par2", undefined]]);
  } finally { f.close(); }
});

test("a session whose state lock was taken lately is not ended as idle even though its state file is old", async () => {
  const f = suppliedLead("waking");
  try {
    runAs(f, "waking", E.start());
    idleFor(f.root, "waking", 100);
    // A hook of the session is running: it holds the state lock and writes the file only when it finishes.
    const lock = await fileStore(path.join(f.root, "session")).acquire("waking", 1000);
    try {
      runAs(f, "waking-next", E.start());
      expect(endCalls(f.root)).toHaveLength(0);
      expect(recordOf(f.root, "waking").entries[0].ending).toBeUndefined();
    } finally { await lock.release(); }
  } finally { f.close(); }
}, 20_000);

test("the status script shows an idle entry that has not been ended yet, with how long its session has been silent", () => {
  const f = suppliedLead("status-idle");
  try {
    runAs(f, "status-idle", E.start());
    idleFor(f.root, "status-idle", 100);
    const row = statusOf(f).split("\n").find(line => line.startsWith("pending end"))!;
    expect(row).toContain("demo#par1 (session status-idle, no hook for 4 days)");
    expect(row).toContain("taken as ended, and ended by a lead SessionStart (at most five records and two Kata calls per sweep, as the hook's time allows)");
    expect(row).toContain("kata agent-hook attention-native codex end --session 'status-idle' --ref 'demo#par1'");
  } finally { f.close(); }
});

test("a SessionEnd tells every end its own session drops, with no cap", () => {
  const f = suppliedLead("own-many");
  try {
    runAs(f, "own-many", E.start());
    const file = path.join(f.root, "attention", "own-many.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries = Array.from({ length: 5 }, (_, i) => ({ ref: `demo#own${i}`, cwd: f.root, generation: `codex-own-${i}`, startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }));
    writeFileSync(file, JSON.stringify(record));
    runAs(f, "own-many", E.end());
    const message = JSON.parse(runAs(f, "own-many-next", E.start()).stdout).systemMessage as string;
    expect(message.match(/is still not ended/g)).toHaveLength(5);
    expect(message).not.toContain("more session attention");
  } finally { f.close(); }
});

test("a SessionEnd that is cut off while its own session ends still keeps the command of an end it dropped", () => {
  const f = suppliedLead("end-cut");
  try {
    runAs(f, "end-cut", E.start());
    const file = path.join(f.root, "attention", "end-cut.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries = [{ ref: "demo#old9", cwd: f.root, generation: "codex-old9", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }];
    writeFileSync(file, JSON.stringify(record));
    // Kata answers the session's own end slowly: the hook runs out of its time before that end returns.
    flag(f.root, "slow-show", true);
    const ended = hook(f.root, { ...f.env, KATA_CODEX_HOOK_BUDGET_MS: "1500" }, { ...E.end(), session_id: "end-cut", cwd: f.root });
    expect(ended.status).toBe(0);
    flag(f.root, "slow-show", false);
    expect(recordOf(f.root, "end-cut")).toBeUndefined();
    const message = JSON.parse(runAs(f, "end-cut-next", E.start()).stdout).systemMessage as string;
    expect(message).toContain("KATA_SESSION_ID='codex-old9' kata agent-hook attention-native codex end --session 'end-cut' --ref 'demo#old9'");
  } finally { f.close(); }
});

test("a record that cannot be read does not stop the sweep from ending the others", () => {
  const f = suppliedLead("bad-a");
  try {
    runAs(f, "bad-a", E.start());
    idleFor(f.root, "bad-a", 100);
    writeFileSync(path.join(f.root, "attention", "bad-newer.json"), JSON.stringify({ version: 99, session: "bad-newer", entries: [] }));
    writeFileSync(path.join(f.root, "attention", "bad-garbage.json"), "{not json");
    const start = runAs(f, "bad-b", E.start());
    expect(start.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "bad-a")).toBeUndefined();
  } finally { f.close(); }
});

test("a SessionStart locks at most five records that owe an end, oldest first, and tells of three dropped ends and how many more there were", () => {
  const f = suppliedLead("cap-a");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    // Eight records with an end owed for more than a week (dropped with no call), and a record with nothing owed.
    for (let i = 1; i <= 8; i++) writeFileSync(path.join(f.root, "attention", `cap-${i}.json`), JSON.stringify({ version: 1, session: `cap-${i}`, entries: [{ ref: "demo#par1", cwd: f.root, generation: `codex-cap-${i}`, startedAt: 1, ending: { at: Date.now() - (30 - i) * 86_400_000, attempts: 1 } }] }));
    writeFileSync(path.join(f.root, "attention", "cap-live.json"), JSON.stringify({ version: 1, session: "cap-live", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-cap-live", startedAt: Date.now() }] }));
    const message = JSON.parse(runAs(f, "cap-start", E.start()).stdout).systemMessage as string;
    // The oldest five (1 to 5) are gone, the rest wait.
    expect([1, 2, 3, 4, 5, 6, 7, 8].filter(i => recordOf(f.root, `cap-${i}`))).toEqual([6, 7, 8]);
    expect(recordOf(f.root, "cap-live")).toBeDefined();
    expect(message.match(/is still not ended/g)).toHaveLength(3);
    expect(message).toContain("and 2 more session attentions are still not ended");
    // The two dropped past the cap are not lost: the next lead's SessionStart tells each one's command, with its folder and generation.
    const later = JSON.parse(runAs(f, "cap-later", E.start()).stdout).systemMessage as string;
    for (const i of [4, 5]) expect(later).toContain(`cd '${f.root}' && KATA_SESSION_ID='codex-cap-${i}' kata agent-hook attention-native codex end --session 'cap-${i}' --ref 'demo#par1'`);
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
});
