import { rm } from "node:fs/promises";
import path from "node:path";
import { fileStore, LockTimeout, type FileStore } from "../core/file-session";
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
// How long a hook waits for a record's lock: a record is changed in a moment, except while a retry holds it across its Kata call, which another hook then skips or waits out.
const LOCK_WAIT_MS = 1_000;
const SWEEP_WAIT_MS = 250;

export const attentionStore = (root: string): FileStore => fileStore(path.join(root, "attention"));

const valid = (entry: unknown): entry is AttentionEntry => {
  const e = entry as Partial<AttentionEntry> | undefined;
  return typeof e?.ref === "string" && !!e.ref && typeof e.cwd === "string" && typeof e.generation === "string" && typeof e.startedAt === "number";
};

type Held = { record: AttentionRecord; save(): Promise<void> };
// Runs `change` holding the record's lock, on the record as the file has it now; `save` writes it, or removes the file when no entry is left.
async function locked<T>(root: string, session: string, wait: number, polite: boolean, change: (held: Held) => Promise<T>): Promise<T> {
  const store = attentionStore(root);
  return store.locked(session, wait, async lock => {
    const loaded = await store.load<AttentionRecord>(session, { aside: false });
    const record: AttentionRecord = { session: typeof loaded.value?.session === "string" ? loaded.value.session : session, entries: Array.isArray(loaded.value?.entries) ? loaded.value.entries.filter(valid) : [] };
    const save = async () => { if (record.entries.length) await lock.save(() => record); else await rm(store.fileOf(session), { force: true }); };
    return change({ record, save });
  }, { polite });
}

// Records an attention start before its call. A start with the same ref and generation replaces the entry, so an end still owed for it goes: the new start owns that attention, and the old end would close it.
export async function recordStart(root: string, session: string, entry: Omit<AttentionEntry, "startedAt">, now = Date.now()): Promise<void> {
  await locked(root, session, LOCK_WAIT_MS, false, async ({ record, save }) => {
    record.entries = [...record.entries.filter(e => e.ref !== entry.ref || e.generation !== entry.generation), { ...entry, startedAt: now }];
    await save();
  });
}

// The session's SessionEnd: every entry of the session now owes its end. Runs before the session's own lock is taken, so a hook cut off waiting for that lock has still recorded the end.
export async function markEnding(root: string, session: string, now = Date.now()): Promise<void> {
  await locked(root, session, LOCK_WAIT_MS, false, async ({ record, save }) => {
    let changed = false;
    for (const entry of record.entries) if (!entry.ending) { entry.ending = { at: now, attempts: 0 }; changed = true; }
    if (changed) await save();
  });
}

export const manualEnd = (entry: AttentionEntry, session: string, harness: string): string =>
  `cd ${quote(entry.cwd)} && KATA_SESSION_ID=${quote(entry.generation)} kata agent-hook attention-native ${harness} end --session ${quote(session)} --ref ${quote(entry.ref)}`;

export type Settling = {
  root: string;
  harness: string;
  // The sessions to try; absent: every session with a record, `first`'s first.
  sessions?: string[];
  first?: string;
  // How many end calls to make at most.
  limit: number;
  // The call: Kata took it ("done", "skipped"), could not be reached ("failed"), or refused it ("refused").
  end(entry: AttentionEntry, session: string): Promise<"done" | "skipped" | "failed" | "refused">;
  // False when the hook has no time for another call.
  ready(): boolean;
  // What the user is told of an end that is dropped.
  say(text: string): void;
  // A held record is skipped, not waited for.
  polite: boolean;
  now?: number;
};

// Tries each owed end under its record's lock, which the call holds, so another hook that finds the record busy skips it (a retry) or waits (the session's own end) and then re-reads it.
// The attempt is counted and saved before the call: a hook cut off during it still used the attempt. A Kata that took or refused the end clears it (a refusal said once, with the command
// to end it by hand); one it could not be reached for stays owed until the attempts or the days run out.
export async function settleEnds(settling: Settling): Promise<void> {
  const { root, harness, limit } = settling;
  const now = settling.now ?? Date.now();
  const store = attentionStore(root);
  const own = settling.first === undefined ? undefined : path.basename(store.fileOf(settling.first), ".json");
  const sessions = settling.sessions ?? (await store.sessions()).sort((a, b) => Number(b === own) - Number(a === own));
  let calls = 0;
  for (const session of sessions) {
    if (calls >= limit || !settling.ready()) return;
    try {
      await locked(root, session, settling.polite ? SWEEP_WAIT_MS : LOCK_WAIT_MS, settling.polite, async ({ record, save }) => {
        const id = record.session;
        for (const entry of record.entries) {
          const ending = entry.ending;
          if (!ending) continue;
          const drop = (why: string) => { record.entries = record.entries.filter(e => e !== entry); settling.say(`Kata: the session attention of ${entry.ref} (session ${id}) is still not ended: ${why}. To end it, run: ${manualEnd(entry, id, harness)}`); };
          if (ending.attempts >= END_ATTEMPTS || now - ending.at > END_KEEP_MS) { drop(`it was not ended in ${END_ATTEMPTS} attempts or ${END_KEEP_MS / 86_400_000} days`); await save(); continue; }
          if (calls >= limit || !settling.ready()) break;
          ending.attempts++;
          calls++;
          await save();
          const result = await settling.end(entry, id);
          if (result === "failed") { if (ending.attempts >= END_ATTEMPTS) drop(`Kata could not be reached in ${END_ATTEMPTS} attempts`); }
          else {
            record.entries = record.entries.filter(e => e !== entry);
            if (result === "refused") settling.say(`Kata: Kata refused to end the session attention of ${entry.ref} (session ${id}), so it is not retried. To end it, run: ${manualEnd(entry, id, harness)}`);
          }
          await save();
        }
      });
    } catch (error) { if (!(error instanceof LockTimeout)) throw error; }
  }
}

// Every end still owed in the folder, for the status script.
export async function owedEnds(root: string): Promise<{ session: string; entry: AttentionEntry }[]> {
  const store = attentionStore(root);
  const found: { session: string; entry: AttentionEntry }[] = [];
  for (const session of await store.sessions()) {
    try {
      const loaded = await store.load<AttentionRecord>(session, { aside: false });
      for (const entry of Array.isArray(loaded.value?.entries) ? loaded.value.entries : []) if (valid(entry) && entry.ending) found.push({ session: typeof loaded.value?.session === "string" ? loaded.value.session : session, entry });
    } catch { /* unreadable: the next hook that touches it says so */ }
  }
  return found.sort((a, b) => (a.entry.ending!.at - b.entry.ending!.at));
}

// A record older than the sessions' own retention goes, whatever it holds: a start whose session never ended leaves nothing the plugin can still act on.
export const pruneRecords = (root: string, current: string) => attentionStore(root).pruneSessions(current);
