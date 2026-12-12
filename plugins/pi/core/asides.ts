// Generated from core/asides.ts; edit there.
// Messages a host sends into the session without waiting for the model. The host gives no answer when it takes one: the message counts only
// once it is a committed entry of the session branch, after the point it was sent from and after the last compaction or reset (what came before
// may be gone from the model's context).

/** What the asides read from the host: the branch of the session and whether the host reports itself idle (undefined: it does not say). */
export type AsideHost = { branch(): readonly unknown[] | undefined; idle(): boolean | undefined };

export type Asides = {
	/** Sends `text` and calls `done` once with whether it was committed to the branch. */
	deliver(send: () => void | Promise<unknown>, text: string, done: (committed: boolean) => void): void;
	/**
	 * A turn of the main session starting: judges the messages sent so far against `branch`, runs the turn's `setup`, and from its end counts the turn as running.
	 * A message sent while `setup` runs (other handlers, the plugin's own setup) is not in the run that is starting, so it is judged one turn start later.
	 */
	turn<T>(branch: readonly unknown[] | undefined, setup: () => Promise<T>): Promise<T>;
	turnEnded(): void;
	/** The branch moved or the conversation was compacted, cleared or shut down: what was sent from the old one is no longer waited for. */
	contextLost(): void;
};

const BOUNDARIES: ReadonlySet<string> = new Set(["compaction", "reset_boundary"]);

export function createAsides(host: AsideHost): Asides {
	let pending: { text: string; at: number; grace: number; done(committed: boolean): void }[] = [];
	// A message sent during a turn is judged by the next turn start, or it is gone (the host clears its queues, pi on Esc); one sent while idle starts a turn of its
	// own and gets one more. The host's own idle flag is no help alone: it is false during a turn start's setup.
	let running = false;
	function settle(branch: readonly unknown[] | undefined) {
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
	}
	return {
		deliver(send, text, done) {
			const entry = { text, at: host.branch()?.length ?? 0, grace: running && host.idle() !== true ? 0 : 1, done };
			pending.push(entry);
			const dropped = () => { const kept = pending.indexOf(entry); if (kept >= 0) { pending.splice(kept, 1); done(false); } };
			let sent: void | Promise<unknown>;
			try { sent = send(); } catch (error) { dropped(); throw error; }
			if (sent && typeof (sent as Promise<unknown>).then === "function") (sent as Promise<unknown>).then(undefined, dropped);
		},
		async turn(branch, setup) {
			settle(branch);
			const prepared = await setup();
			running = true;
			return prepared;
		},
		turnEnded() { running = false; },
		contextLost() {
			const turn = pending;
			pending = [];
			for (const p of turn) p.done(false);
		},
	};
}

// A message is a user message (content a string or text parts) or a custom message.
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
