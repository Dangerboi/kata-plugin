// Generated from core/asides.ts; edit there.
// Messages a host sends into the session without waiting for the model: the host gives no answer, and may drop one it queued (omp clears its
// queue when the person presses Esc). So a message counts as delivered only once it is a committed entry of the session, which the host's
// next turn start can read; a turn that starts without it says it was dropped.

export type Asides = {
	/** Sends `text` through `send`; `at` is where the session's branch ends now, so only entries after it can be this message. `done(true)` runs in the `settle` that finds it committed, `done(false)` in the one that does not (or in `drop`). */
	deliver(send: () => void, text: string, at: number, done: (committed: boolean) => void): void;
	/** A turn is starting: reports every message sent so far, synchronously, by whether `committed(text, at)` finds it. */
	settle(committed: (text: string, at: number) => boolean): void;
	/** The session ended: what is pending was never confirmed. */
	drop(): void;
};

export function createAsides(): Asides {
	let pending: { text: string; at: number; done(committed: boolean): void }[] = [];
	return {
		deliver(send, text, at, done) {
			const entry = { text, at, done };
			pending.push(entry);
			try { send(); } catch (error) { pending = pending.filter(p => p !== entry); done(false); throw error; }
		},
		settle(committed) {
			const turn = pending;
			pending = [];
			for (const p of turn) p.done(committed(p.text, p.at));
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
