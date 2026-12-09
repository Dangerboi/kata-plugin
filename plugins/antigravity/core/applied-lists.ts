// Generated from core/applied-lists.ts; edit there.
// What the lead's todo results know of the mirror passes (omp): per session, the newest list a pass applied and how it ended, and the outcome of each
// list a pass covered. A result waits here for its own list to be covered, and never starts a pass of its own. A list is covered by the pass that applied
// it, by the pass of a newer list that took its place in the queue, and by any pass that arrived after the result began (omp's queue holds one waiting list,
// so a list a newer one replaced never reaches the core: only the newer list's pass answers for it).

import { LIMITS } from "./limits";
import type { Timers } from "./platform";

export type Waiting = {
	/** true: a pass covering the list took all of it; false: one covered it and left a failure; undefined: the wait ran out. */
	done: Promise<boolean | undefined>;
	/** Whether a timer ran: false when the list was covered already or the time given was none. */
	ran: boolean;
	cancel(): void;
};

type Entry = { latest?: { digest: string; ok: boolean; seq: number }; outcomes: Map<string, boolean>; skipped: Set<string>; waiters: Set<() => void> };

/** The list as omp sends it to a backend and shows in a result: phase names and each task's text and status, whatever else the objects hold. */
export const listDigest = (phases: readonly { name?: unknown; tasks?: readonly { content?: unknown; status?: unknown }[] }[]): string =>
	JSON.stringify(phases.map(p => [p.name, (p.tasks ?? []).map(t => [t.content, t.status])]));

export function createAppliedLists(timers: Timers) {
	const sessions = new Map<string, Entry>();
	const entryOf = (session: string): Entry => {
		let entry = sessions.get(session);
		if (!entry) sessions.set(session, entry = { outcomes: new Map(), skipped: new Set(), waiters: new Set() });
		return entry;
	};
	// `fresh`: only a pass that arrived after `since` answers (a retry must not read back the failure it retries).
	const outcomeIn = (entry: Entry | undefined, digest: string, since: number, fresh = false): boolean | undefined =>
		entry?.outcomes.get(digest) ?? (entry?.latest && (fresh ? entry.latest.seq > since : entry.latest.digest === digest || entry.latest.seq > since) ? entry.latest.ok : undefined);
	let arrivals = 0;

	return {
		/** A list reached the core (or a pass for it began): the number orders it against the results that began before it. */
		arrive: (): number => ++arrivals,
		/** Where the arrivals stand: a result that begins now is covered by a pass that arrives after this. */
		mark: (): number => arrivals,
		/** A pass for `digest` did not run because a newer list of the session took its place: that list's pass answers for it. */
		skipped(session: string, digest: string): void { entryOf(session).skipped.add(digest); },
		/** A pass for `digest` ended: it covers every list it replaced, and a result waiting for any of them wakes. */
		applied(session: string, digest: string, ok: boolean, seq: number): void {
			const entry = entryOf(session);
			if (entry.latest && entry.latest.seq > seq) return;
			entry.latest = { digest, ok, seq };
			for (const covered of [...entry.skipped, digest]) { entry.outcomes.delete(covered); entry.outcomes.set(covered, ok); }
			entry.skipped.clear();
			while (entry.outcomes.size > LIMITS.appliedListsKept) entry.outcomes.delete(entry.outcomes.keys().next().value!);
			for (const wake of [...entry.waiters]) wake();
		},
		/** The outcome of the pass that covered `digest`, or undefined while none has. The newest list stays covered: omp sends no replace for an unchanged one. */
		outcome: (session: string, digest: string, since: number): boolean | undefined => outcomeIn(sessions.get(session), digest, since),
		/** Waits at most `ms` for `digest` to be covered; returns at once when it is, and with no time given only looks. */
		wait(session: string, digest: string, since: number, ms: number, fresh = false): Waiting {
			const first = outcomeIn(sessions.get(session), digest, since, fresh);
			if (first !== undefined || ms <= 0) return { done: Promise.resolve(first), ran: false, cancel() {} };
			const entry = entryOf(session);
			let finish!: (outcome: boolean | undefined) => void;
			const done = new Promise<boolean | undefined>(resolve => { finish = resolve; });
			const wake = () => { const outcome = outcomeIn(entry, digest, since, fresh); if (outcome !== undefined) end(outcome); };
			const timer = timers.setTimer(() => end(undefined), ms);
			function end(outcome: boolean | undefined) { timers.clearTimer(timer); entry.waiters.delete(wake); finish(outcome); }
			entry.waiters.add(wake);
			return { done, ran: true, cancel: () => end(undefined) };
		},
		/** A result has used the outcome of its own list: an older list of the same text must not be taken for a newer one. */
		take(session: string, digest: string): void { sessions.get(session)?.outcomes.delete(digest); },
		forget(session: string): void { sessions.delete(session); },
	};
}
