import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileStore, LockTimeout, type FileStore } from "../core/file-session";
import { projectOfToml } from "../core/kata-toml";
import { isQualifiedRef, qualify, sameRef } from "../core/refs";
import { quote } from "../core/shell-lex";

// The session attention the plugin started, one file per session in the data folder's `attention` folder: what an end needs when it runs later, in another hook process or
// another session's hook, whatever the environment says by then. An entry is written before its start call, which may write and still time out; a SessionEnd marks it `ending`,
// and it is deleted only when Kata took the end or refused it, so an end Kata could not take stays owed.
export type AttentionEntry = {
  ref: string;
  cwd: string;
  generation: string;
  startedAt: number;
  ending?: { at: number; attempts: number };
};
export type AttentionRecord = { session: string; entries: AttentionEntry[] };

// An end is tried this many times in all, or until it is this old.
export const END_ATTEMPTS = 3;
export const END_KEEP_MS = 7 * 86_400_000;
// A SessionStart retries at most this many owed ends of other sessions (and its own).
export const SWEEP_ENDS = 2;
// A session whose hooks have been silent this long, with no SessionEnd, is taken as gone (killed, crashed, terminal closed): its entries then owe their end. Covers a weekend away.
export const IDLE_MS = 72 * 3_600_000;
// A SessionStart looks at most this many records with an owed end, oldest first, and tells of at most `SWEEP_SAYS` dropped ends itself; the commands of the rest wait as notices.
export const SWEEP_RECORDS = 5;
const SWEEP_SAYS = 3;
// How long a hook waits for a record's lock: a record is changed in a moment, except while a retry holds it across its Kata call, which another hook then skips or waits out.
const LOCK_WAIT_MS = 1_000;
const SWEEP_WAIT_MS = 250;
// The least a call is given: less than this and Kata cannot answer, so the end waits for a hook with more time.
export const MIN_CALL_MS = 500;

export const attentionStore = (root: string): FileStore => fileStore(path.join(root, "attention"));

const valid = (entry: unknown): entry is AttentionEntry => {
  const e = entry as Partial<AttentionEntry> | undefined;
  return typeof e?.ref === "string" && !!e.ref && typeof e.cwd === "string" && typeof e.generation === "string" && typeof e.startedAt === "number";
};

const endedFile = (root: string, session: string) => attentionStore(root).fileOf(session).replace(/\.json$/, ".ended");

// The project the folder's `.kata.toml` (the nearest one up the tree) names: a bare ref in that folder is an issue of it.
async function projectOfFolder(folder: string): Promise<string | undefined> {
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    const text = await readFile(path.join(dir, ".kata.toml"), "utf8").catch(() => undefined);
    if (text !== undefined) return projectOfToml(text);
    if (path.dirname(dir) === dir) return undefined;
  }
}
// Two refs name one issue when they are equal once each is qualified with the project of its own folder: a first start holds `KATA_REF` as written, a resume the qualified parent it was kept on,
// and a bare id resolved in another project's folder is that project's issue.
export async function sameIssue(a: { ref: string; cwd: string }, b: { ref: string; cwd: string }): Promise<boolean> {
  const qualified = async (e: { ref: string; cwd: string }) => isQualifiedRef(e.ref) ? e.ref : qualify(e.ref, await projectOfFolder(e.cwd));
  return sameRef(await qualified(a), await qualified(b));
}

type Held = { record: AttentionRecord; save(): Promise<void> };
// The session's SessionEnd ran (the marker file is written without the lock): every entry of the session owes its end, whether or not the record could be marked.
const endedAt = async (root: string, session: string): Promise<number | undefined> => {
  try { return Number((await readFile(endedFile(root, session), "utf8")).trim()) || Date.now(); } catch { return undefined; }
};
// Runs `change` holding the record's lock, on the record as the file has it now; `save` writes it, or removes the file (and the SessionEnd marker) when no entry is left.
async function locked<T>(root: string, session: string, wait: number, polite: boolean, change: (held: Held) => Promise<T>): Promise<T> {
  const store = attentionStore(root);
  return store.locked(session, wait, async lock => {
    const loaded = await store.load<AttentionRecord>(session, { aside: false });
    const record: AttentionRecord = { session: typeof loaded.value?.session === "string" ? loaded.value.session : session, entries: Array.isArray(loaded.value?.entries) ? loaded.value.entries.filter(valid) : [] };
    const ended = await endedAt(root, session);
    if (ended !== undefined) for (const entry of record.entries) entry.ending ??= { at: ended, attempts: 0 };
    const save = async () => { if (record.entries.length) await lock.save(() => record); else await Promise.all([rm(store.fileOf(session), { force: true }), rm(endedFile(root, session), { force: true })]); };
    return change({ record, save });
  }, { polite });
}

// Records an attention start before its call. An entry for the same issue and generation is replaced, so an end still owed for it goes: the new start owns that attention, and the old end would close it.
export async function recordStart(root: string, session: string, entry: Omit<AttentionEntry, "startedAt">, now = Date.now()): Promise<void> {
  await locked(root, session, LOCK_WAIT_MS, false, async ({ record, save }) => {
    const kept: AttentionEntry[] = [];
    for (const e of record.entries) if (e.generation !== entry.generation || !await sameIssue(e, entry)) kept.push(e);
    record.entries = [...kept, { ...entry, startedAt: now }];
    // The session runs again: its earlier SessionEnd is now carried by the entries that stay, which were marked on loading.
    await rm(endedFile(root, session), { force: true });
    await save();
  });
}

// The session's SessionEnd: every entry of the session now owes its end. Runs before the session's own lock is taken, so a hook cut off waiting for that lock has still recorded the end. The marker file is
// written first and without a lock: a record another hook holds through a slow end call cannot keep the end from being owed. Nothing is made for a session with no record.
export async function markEnding(root: string, session: string, wait: number = LOCK_WAIT_MS, now = Date.now()): Promise<void> {
  const store = attentionStore(root);
  if (!existsSync(store.fileOf(session))) return;
  await writeFile(endedFile(root, session), String(now));
  try {
    await locked(root, session, wait, false, async ({ record, save }) => {
      // Entries already carry the marker's `ending` from loading; saving makes it the record's own.
      for (const entry of record.entries) entry.ending ??= { at: now, attempts: 0 };
      await save();
    });
  } catch (error) { if (!(error instanceof LockTimeout)) throw error; }
}

// Things the user is owed once, kept without a lock (a file each) for the next lead SessionStart: an end Kata refused at a SessionEnd, whose hook has no answer to carry it.
export async function addNotice(root: string, text: string): Promise<void> {
  await attentionStore(root).write(`notice-${Date.now()}-${Math.random().toString(36).slice(2)}.notice`, text);
}
export async function pendingNotices(root: string): Promise<{ file: string; text: string }[]> {
  const dir = attentionStore(root).dir;
  const found: { file: string; text: string }[] = [];
  for (const name of (await readdir(dir).catch(() => [] as string[])).filter(n => n.endsWith(".notice")).sort()) {
    const text = await readFile(path.join(dir, name), "utf8").catch(() => undefined);
    if (text) found.push({ file: path.join(dir, name), text });
  }
  return found;
}
// Delivered: each is removed as it is taken, so two hooks do not both tell it.
export async function takeNotices(root: string): Promise<string[]> {
  const told: string[] = [];
  for (const { file, text } of await pendingNotices(root)) if (await rm(file).then(() => true, () => false)) told.push(text);
  return told;
}

export const manualEnd = (entry: AttentionEntry, session: string, harness: string): string =>
  `cd ${quote(entry.cwd)} && KATA_SESSION_ID=${quote(entry.generation)} kata agent-hook attention-native ${harness} end --session ${quote(session)} --ref ${quote(entry.ref)}`;

export type Settling = {
  root: string;
  harness: string;
  // The sessions to try; absent: every session with a record, `first`'s first.
  sessions?: string[];
  first?: string;
  // A session whose entries are left alone whole.
  except?: string;
  // An entry this says no to is left alone (the caller is about to replace it).
  skip?: (entry: AttentionEntry) => boolean | Promise<boolean>;
  // How many end calls to make at most.
  limit: number;
  // The call, given the longest it may take: Kata took it ("done", "skipped"), could not be reached ("failed"), or refused it ("refused").
  end(entry: AttentionEntry, session: string, waitMs: number): Promise<"done" | "skipped" | "failed" | "refused">;
  // How long the hook can still give a call. A drop needs no call and happens whatever this says; a call is made only when it is at least `MIN_CALL_MS`, and is cut off at it.
  room(): number;
  // What the user is told of an end that is dropped; awaited, so a caller that keeps it (a notice file) has it written before the sweep goes on.
  say(text: string): void | Promise<void>;
  // A held record is skipped, not waited for.
  polite: boolean;
  now?: number;
};

// The last hook of the session: the latest of its state file's change (a hook saves it when it finishes), its state lock's (a hook holds it from its start, so a hook still running or one that just
// began counts), and, when the state file is gone, the record's own. 0 when none exists.
const activityOf = async (root: string, session: string): Promise<number> => {
  const mtime = async (file: string) => (await stat(file).catch(() => undefined))?.mtimeMs;
  const state = path.join(root, "session", `${session}.json`);
  return Math.max(await mtime(state) ?? await mtime(attentionStore(root).fileOf(session)) ?? 0, await mtime(`${state}.lock`) ?? 0);
};
// When the entry went idle: the later of its start and the session's last hook. It owes its end once that is `IDLE_MS` ago.
const idleSince = (entry: AttentionEntry, activity: number) => Math.max(entry.startedAt, activity);

// The records a SessionStart goes through, read without a lock: each record's oldest owed end (an `ending`, the SessionEnd marker, or idleness when `idle` allows it). A record that is
// unreadable or holds no owed entry is left out, so only the records that owe something are ever locked.
async function owingSince(root: string, session: string, now: number, idle: boolean): Promise<number | undefined> {
  const store = attentionStore(root);
  try {
    const loaded = await store.load<AttentionRecord>(session, { aside: false });
    const ended = await endedAt(root, session);
    const activity = idle ? await activityOf(root, session) : 0;
    let oldest: number | undefined;
    for (const entry of Array.isArray(loaded.value?.entries) ? loaded.value.entries : []) {
      if (!valid(entry)) continue;
      const since = entry.ending?.at ?? ended ?? (idle && now - idleSince(entry, activity) > IDLE_MS ? idleSince(entry, activity) : undefined);
      if (since !== undefined && (oldest === undefined || since < oldest)) oldest = since;
    }
    return oldest;
  } catch { return undefined; }
}

// Tries each owed end under its record's lock, which the call holds, so another hook that finds the record busy skips it (a retry) or waits (the session's own end) and then re-reads it.
// The attempt is counted and saved before the call: a hook cut off during it still used the attempt. A Kata that took or refused the end clears it (a refusal said once, with the command
// to end it by hand); one it could not be reached for stays owed until the attempts or the days run out.
// With no `sessions` (a sweep) the records are first scanned without a lock; at most `SWEEP_RECORDS` that owe an end are locked, the oldest first (`first`'s before them), and an entry of another
// session that has been idle for `IDLE_MS` is promoted to owed (`ending.at` is then), since a session that exits without SessionEnd never marks it.
export async function settleEnds(settling: Settling): Promise<void> {
  const { root, harness, limit } = settling;
  const now = settling.now ?? Date.now();
  const store = attentionStore(root);
  const own = settling.first === undefined ? undefined : path.basename(store.fileOf(settling.first), ".json");
  const left = settling.except === undefined ? undefined : path.basename(store.fileOf(settling.except), ".json");
  const sweep = settling.sessions === undefined;
  let sessions = settling.sessions ?? (await store.sessions()).filter(s => s !== left);
  if (sweep) {
    const owing: { session: string; since: number }[] = [];
    for (const session of sessions) {
      const since = await owingSince(root, session, now, session !== own);
      if (since !== undefined) owing.push({ session, since });
    }
    sessions = owing.sort((a, b) => Number(b.session === own) - Number(a.session === own) || a.since - b.since).slice(0, SWEEP_RECORDS).map(o => o.session);
  }
  // What the user is told of a dropped end, as soon as the drop is saved. A sweep of other sessions tells `SWEEP_SAYS` of them and keeps the command of each later one as a notice, which the next
  // lead's SessionStart tells: a dropped end is gone from its record, so its command must reach the user some other way.
  let told = 0, kept = 0;
  const tell = async (text: string) => {
    if (!sweep || told++ < SWEEP_SAYS) await settling.say(text);
    else { kept++; await addNotice(root, text); }
  };
  let calls = 0;
  for (const session of sessions) {
    // Nothing to settle, and the lock would make the folder: a session that never had a record gets none.
    if (!existsSync(store.fileOf(session))) continue;
    try {
      await locked(root, session, settling.polite ? SWEEP_WAIT_MS : LOCK_WAIT_MS, settling.polite, async ({ record, save }) => {
        const id = record.session;
        // Checked again under the lock: a session that woke meanwhile has a newer state file or lock, or a replaced entry.
        if (sweep && session !== own) {
          const activity = await activityOf(root, session);
          let promoted = false;
          for (const entry of record.entries) if (!entry.ending && now - idleSince(entry, activity) > IDLE_MS) { entry.ending = { at: now, attempts: 0 }; promoted = true; }
          if (promoted) await save();
        }
        for (const entry of record.entries) {
          const ending = entry.ending;
          if (!ending || await settling.skip?.(entry)) continue;
          const dropped = (why: string) => { record.entries = record.entries.filter(e => e !== entry); return `Kata: the session attention of ${entry.ref} (session ${id}) is still not ended: ${why}. To end it, run: ${manualEnd(entry, id, harness)}`; };
          if (ending.attempts >= END_ATTEMPTS || now - ending.at > END_KEEP_MS) { const text = dropped(`it was not ended in ${END_ATTEMPTS} attempts or ${END_KEEP_MS / 86_400_000} days`); await save(); await tell(text); continue; }
          const room = settling.room();
          if (calls >= limit || room < MIN_CALL_MS) continue;
          ending.attempts++;
          calls++;
          await save();
          const result = await settling.end(entry, id, room);
          let text: string | undefined;
          if (result === "failed") { if (ending.attempts >= END_ATTEMPTS) text = dropped(`Kata could not be reached in ${END_ATTEMPTS} attempts`); }
          else {
            record.entries = record.entries.filter(e => e !== entry);
            if (result === "refused") text = `Kata: Kata refused to end the session attention of ${entry.ref} (session ${id}), so it is not retried. To end it, run: ${manualEnd(entry, id, harness)}`;
          }
          await save();
          if (text) await tell(text);
        }
      });
    } catch (error) { if (!(error instanceof LockTimeout)) throw error; }
  }
  if (kept) await settling.say(`Kata: and ${kept} more ${kept === 1 ? "session attention is" : "session attentions are"} still not ended; the next lead SessionStart tells ${kept === 1 ? "its" : "each one's"} command.`);
}

// Every end still owed in the folder, for the status script: an entry with an end owed, or `idleMs` set when it is idle and will be ended by the next lead SessionStart.
export async function owedEnds(root: string, now = Date.now()): Promise<{ session: string; entry: AttentionEntry; idleMs?: number }[]> {
  const store = attentionStore(root);
  const found: { session: string; entry: AttentionEntry; idleMs?: number; since: number }[] = [];
  for (const session of await store.sessions()) {
    try {
      const loaded = await store.load<AttentionRecord>(session, { aside: false });
      const ended = await endedAt(root, session);
      const activity = await activityOf(root, session);
      const id = typeof loaded.value?.session === "string" ? loaded.value.session : session;
      for (const entry of Array.isArray(loaded.value?.entries) ? loaded.value.entries : []) {
        if (!valid(entry)) continue;
        if (!entry.ending && ended !== undefined) entry.ending = { at: ended, attempts: 0 };
        if (entry.ending) found.push({ session: id, entry, since: entry.ending.at });
        else if (now - idleSince(entry, activity) > IDLE_MS) found.push({ session: id, entry, idleMs: now - idleSince(entry, activity), since: idleSince(entry, activity) });
      }
    } catch { /* unreadable: the next hook that touches it says so */ }
  }
  return found.sort((a, b) => a.since - b.since).map(({ since: _, ...rest }) => rest);
}

// A record older than the sessions' own retention goes, whatever it holds: a start whose session never ended leaves nothing the plugin can still act on.
export const pruneRecords = (root: string, current: string) => attentionStore(root).pruneSessions(current);
