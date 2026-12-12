// Generated from core/asides.ts; edit there.
// Messages a host sends into the session without waiting for the model. The host gives no answer when it takes one: the message is told only
// once it is a committed entry of the session branch, after the point it was sent from and after the last compaction or reset (what came before
// may be gone from the model's context). Until then it is pending, and the caller keeps the request out of the section. It is given up when the
// send's promise rejects, when a turn start after its turn finds it missing (see `deliver`), and when the session changes, the branch moves or
// the context is compacted or cleared (`drop`).

export type Asides = {
	/**
	 * Sends `text` through `send`; `at` is where the session's branch ends now, so only entries after it can be this message. `working`: the agent
	 * was running a turn when it was sent, so it is committed by the next turn start or it is gone (the host clears its queues, pi on Esc); a message
	 * sent while idle starts a turn of its own and gets one more turn start. `done(true)` runs in the `settle` that finds it committed, `done(false)`
	 * in the one that gives it up, when `send`'s promise rejects, or in `drop`.
	 */
	deliver(send: () => void | Promise<unknown>, text: string, at: number, working: boolean, done: (committed: boolean) => void): void;
	/** A turn is starting: reports, synchronously, every pending message the branch now holds, and gives up on those past their turn. */
	settle(branch: unknown): void;
	/** What was sent may be gone from the model's context (a compaction, a reset, a branch move, a session change): nothing pending can be told any more. */
	drop(): void;
};

const BOUNDARIES: ReadonlySet<string> = new Set(["compaction", "reset_boundary"]);

export function createAsides(): Asides {
	let pending: { text: string; at: number; grace: number; done(committed: boolean): void }[] = [];
	return {
		deliver(send, text, at, working, done) {
			const entry = { text, at, grace: working ? 0 : 1, done };
			pending.push(entry);
			const dropped = () => { const kept = pending.indexOf(entry); if (kept >= 0) { pending.splice(kept, 1); done(false); } };
			let sent: void | Promise<unknown>;
			try { sent = send(); } catch (error) { dropped(); throw error; }
			if (sent && typeof (sent as Promise<unknown>).then === "function") (sent as Promise<unknown>).then(undefined, dropped);
		},
		settle(branch) {
			if (!pending.length) return;
			const entries = Array.isArray(branch) ? branch : [];
			let boundary = -1;
			entries.forEach((entry, i) => { if (BOUNDARIES.has(entry?.type)) boundary = i; });
			const waiting = pending;
			pending = [];
			for (const p of waiting) {
				if (branchHasText(entries, p.text, Math.max(p.at, boundary + 1))) p.done(true);
				else if (p.grace > 0) { p.grace--; pending.push(p); }
				else p.done(false);
			}
		},
		drop() {
			const turn = pending;
			pending = [];
			for (const p of turn) p.done(false);
		},
	};
}

/** Whether a message with exactly this text was committed to the branch after its first `from` entries: a user message (content a string or text parts) or a custom message. */
export function branchHasText(branch: unknown, text: string, from = 0): boolean {
	if (!Array.isArray(branch)) return false;
	const wanted = text.trim();
	for (const entry of branch.slice(from)) {
		const message = entry?.type === "message" ? entry.message : entry;
		const content = message?.content;
		const body = typeof content === "string" ? content
			: Array.isArray(content) ? content.map((part: { text?: unknown }) => typeof part?.text === "string" ? part.text : "").join("") : "";
		if (body.trim() === wanted) return true;
	}
	return false;
}
