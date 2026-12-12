// Generated from core/applied-lists.ts; edit there.
// What the lead's todo results know of the mirror passes (omp). A result waits here for its own list to be covered and never starts a pass of its own.
// omp's queue holds one waiting list, so a list a newer one replaced never reaches the core: only the newer list's pass answers for it.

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
	const outcomeIn = (entry: Entry | undefined, digest: string, since: number, fresh = false): boolean | undefined =>
		entry?.outcomes.get(digest) ?? (entry?.latest && (fresh ? entry.latest.seq > since : entry.latest.digest === digest || entry.latest.seq > since) ? entry.latest.ok : undefined);
	let arrivals = 0;

	return {
		arrive: (): number => ++arrivals,
		mark: (): number => arrivals,
		skipped(session: string, digest: string): void { entryOf(session).skipped.add(digest); },
		applied(session: string, digest: string, ok: boolean, seq: number): void {
			const entry = entryOf(session);
			if (entry.latest && entry.latest.seq > seq) return;
			entry.latest = { digest, ok, seq };
			for (const covered of [...entry.skipped, digest]) { entry.outcomes.delete(covered); entry.outcomes.set(covered, ok); }
			entry.skipped.clear();
			while (entry.outcomes.size > LIMITS.appliedListsKept) entry.outcomes.delete(entry.outcomes.keys().next().value!);
			for (const wake of [...entry.waiters]) wake();
		},
		// The newest list stays covered: omp sends no replace for an unchanged one.
		outcome: (session: string, digest: string, since: number): boolean | undefined => outcomeIn(sessions.get(session), digest, since),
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
		take(session: string, digest: string): void { sessions.get(session)?.outcomes.delete(digest); },
		forget(session: string): void { sessions.delete(session); },
	};
}
