// Generated from core/asides.ts; edit there.
// Messages a host sends into the session without waiting for the model. The host gives no answer when it takes one: the message is told only
// once it is a committed entry of the session branch, after the point it was sent from and after the last compaction or reset (what came before
// may be gone from the model's context). It is dropped only when the host says so (the send's promise rejects) or the session changes; until
// then it stays pending, and the caller keeps the request out of the section.

export type Asides = {
	/**
	 * Sends `text` through `send`; `at` is where the session's branch ends now, so only entries after it can be this message. `done(true)` runs in
	 * the `settle` that finds it committed, `done(false)` when `send`'s promise rejects, or in `drop`/`forget`.
	 */
	deliver(send: () => void | Promise<unknown>, text: string, at: number, done: (committed: boolean) => void): void;
	/** A turn is starting: reports, synchronously, every pending message the branch now holds; the others stay pending. */
	settle(branch: unknown): void;
	/** The model may no longer hold what was sent (a compaction, a reset): nothing pending can be told any more. */
	forget(): void;
	/** The session ended or changed: what is pending was never confirmed. */
	drop(): void;
};

const BOUNDARIES: ReadonlySet<string> = new Set(["compaction", "reset_boundary"]);

export function createAsides(): Asides {
	let pending: { text: string; at: number; done(committed: boolean): void }[] = [];
	const end = (committed: boolean) => {
		const turn = pending;
		pending = [];
		for (const p of turn) p.done(committed);
	};
	return {
		deliver(send, text, at, done) {
			const entry = { text, at, done };
			pending.push(entry);
			const dropped = () => { const kept = pending.indexOf(entry); if (kept >= 0) { pending.splice(kept, 1); done(false); } };
			let sent: void | Promise<unknown>;
			try { sent = send(); } catch (error) { dropped(); throw error; }
			if (sent && typeof (sent as Promise<unknown>).then === "function") (sent as Promise<unknown>).then(undefined, dropped);
		},
		settle(branch) {
			const entries = Array.isArray(branch) ? branch : [];
			let boundary = -1;
			entries.forEach((entry, i) => { if (BOUNDARIES.has(entry?.type)) boundary = i; });
			const waiting = pending;
			pending = [];
			for (const p of waiting) {
				if (branchHasText(entries, p.text, Math.max(p.at, boundary + 1))) p.done(true);
				else pending.push(p);
			}
		},
		forget: () => end(false),
		drop: () => end(false),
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
