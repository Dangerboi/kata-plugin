// Generated from core/verdicts.ts; edit there.
// Verdicts on a delegate's comments: a reply (confirm, refute, supersede or a plain reply) that someone wrote to a comment one of
// this lead's delegates left. Kata sends its notice to the delegate's address only, and a verifier usually closes its issue
// at once, which hides the notice; the event stream keeps the reply whatever its issue's state, so the lead reads that instead.
// Events are read from a cursor saved with the lead's snapshot, so a verdict is handed over once. What the reader keeps of a reply
// is keyed by its comment uid, not its event id: a daemon restored from an older database gives the ids past its head again.
import { verdictText } from "./inbox";
import { LIMITS } from "./limits";
import { asRecord, isExitNote, REPORT_HEADING } from "./model";
import { commentHandle, handleSuffix, qualify, sameRef, shortIdOf } from "./refs";

const KINDS = new Set(["confirm", "refute", "supersede", "reply"]);
// `id`: the reply's event id, which a daemon restored from an older database can give again; `uid`: its comment uid, which it never does.
export type Verdict = { id: number; uid: string; text: string };
export type VerdictDeps = {
	/** Milliseconds on a monotonic clock. */
	now(): number;
	/** How long a read waits after the last one started (`KATA_INBOX_POLL_SECONDS`). */
	intervalMs(): number;
	/** The id of the session the cursor belongs to; undefined when the core holds none. */
	session(): string | undefined;
	/** The newest event id of the store (every project): the cursor starts there, so earlier history is never read. */
	head(): Promise<number>;
	cursor: { get(): number | undefined; set(id: number): void };
	/** `head` is the store's newest event as a read found it: when the first delegate began, or a reset from a daemon restored from an older database.
	 *  Ids past it that the lead kept from earlier reads name events no read has seen yet. */
	freshHead(head: number): void;
	/** The raw output of `kata events --all --json --after <after> --limit <limit>` (every project); rejects when Kata cannot answer. */
	events(after: number, limit: number): Promise<string>;
	/** The raw output of `kata show <ref> --json`. */
	show(ref: string): Promise<string>;
	/** The lead's own actor: only replies it wrote count. */
	actor(): Promise<string>;
	/** This lead's delegates: teammate → the name a message calls the delegate. Empty while it has none. */
	delegates(): ReadonlyMap<string, string>;
	/** The issues this lead's delegates work on or comment on: only replies to comments on these (or to a saved finding) are looked at. */
	issues(): readonly string[];
	/** The teammate of the lead's delegate whose saved finding is the comment `uid`, when one is, and the handle Kata gave it: no `kata show` is needed to know whose comment it is or how to name it. */
	finding(uid: string): { teammate: string; handle?: string } | undefined;
	leadTeammate(): string;
	/** The session's timers (what `setTimer` returns goes to `clearTimer`): a read that failed or was cut short is read again from one, so a lead with a live follower is told without a prompt or tool result; elsewhere the re-read queues the verdict for the next todo result. */
	setTimer(fire: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
	/** Takes a verdict read by `poll`; `live` says a stream line or a re-read asked for the delivery. */
	deliver(verdict: Verdict, live: boolean): void;
	debug(error: unknown): void;
};

type Author = { author: string; teammate: string } | null;
const str = (value: unknown) => typeof value === "string" ? value : "";

type Reply = { id: number; actor: string; teammate: string; kind: string; body: string; replyUid: string; targetUid: string; targetShort: string; targetIssue: string; replyIssue: string };
function replyOf(value: unknown): Reply | undefined {
	const event = asRecord(value), payload = asRecord(event?.payload);
	if (!event || !payload || event.type !== "issue.commented" || typeof event.event_id !== "number") return undefined;
	const kind = str(payload.reply_kind), targetUid = str(payload.reply_to_uid), replyUid = str(payload.comment_uid);
	const reply = str(event.issue_short_id), target = str(event.related_issue_short_id), project = str(event.project_name) || undefined;
	if (!KINDS.has(kind) || !targetUid || !replyUid || !reply || !target) return undefined;
	return { id: event.event_id, actor: str(event.actor), teammate: str(payload.teammate), kind, body: str(payload.body), replyUid, targetUid, targetShort: target, targetIssue: qualify(target, project), replyIssue: qualify(reply, project) };
}

/** The pure rule: whether a reply to the comment of `target` is a verdict for the lead (whose own teammate is `lead`). */
export function isVerdict(reply: Pick<Reply, "kind" | "teammate" | "body">, target: { teammate: string }, lead: string): boolean {
	if (reply.body.startsWith(REPORT_HEADING) || isExitNote(reply.body)) return false;
	if (reply.kind !== "reply") return true;
	// A plain reply is a verdict only from a third party: not the author answering itself, not the lead's own words or the plugin's notes.
	// A reply with no teammate is a user's own, from a shell, but only while the lead has a teammate to tell its own replies by: a lead without one writes teammate-less replies too.
	if (!reply.teammate) return !!lead;
	return reply.teammate !== target.teammate && reply.teammate !== lead;
}

// A handle with nothing after its colon names no comment, so the uid's tail stands in for it.
const withSuffix = (handle: string | undefined) => handle && handleSuffix(handle) ? handle : undefined;

export function createVerdicts(deps: VerdictDeps) {
	// Who wrote each comment seen, by uid: one `kata show` of the target's issue fills every comment of it. `failures`: the failed lookups of each reply, by its uid.
	const authors = new Map<string, Author>(), handles = new Map<string, string>(), failures = new Map<string, number>();
	// `running` is the read in flight and the session it is for; `queued` the one forced read waiting behind it (a stream line asked for it, and the running read may have fetched its page before that event).
	// Verdicts handed over past a reply that is still being retried, by uid, with their event ids: the cursor stays before it, so a re-read meets them again.
	const handed = new Map<string, number>();
	let timer: unknown, misses = 0, epoch = 0;
	let polledAt: { at: number; session: string | undefined } | undefined, running: { session: string | undefined; done: Promise<void> } | undefined, queued: { session: string | undefined; live: boolean; done: Promise<void> } | undefined, head: { session: string | undefined; ready: Promise<void> } | undefined;

	// The cursor starts at the project head of the moment the first delegate began; a head that could not be read is asked for again.
	function arm(): void {
		const session = deps.session();
		if (deps.cursor.get() !== undefined || head?.session === session && head) return;
		const ready: Promise<void> = deps.head().then(id => {
			// A head that came back for another session is dropped, so arming again (the session came back) asks for it again.
			if (deps.session() === session) { if (deps.cursor.get() === undefined) { deps.cursor.set(id); deps.freshHead(id); } } else if (head?.ready === ready) head = undefined;
		}, error => { deps.debug(error); if (head?.ready === ready) head = undefined; });
		head = { session, ready };
	}

	// Kata's handle of a comment, from a `kata show` this reader already made for its author lookup (no read of its own: a lookup costs one show, a saved finding none); undefined when none was read.
	function keepHandles(shown: Record<string, unknown> | undefined) {
		for (const comment of Array.isArray(shown?.comments) ? shown.comments : []) {
			const c = asRecord(comment);
			if (c && str(c.uid) && str(c.handle)) handles.set(str(c.uid), str(c.handle));
		}
	}

	async function authorOf(reply: Reply): Promise<Author | undefined> {
		const known = deps.finding(reply.targetUid);
		if (known !== undefined) { if (known.handle) handles.set(reply.targetUid, known.handle); return { author: await deps.actor(), teammate: known.teammate }; }
		if (authors.has(reply.targetUid)) return authors.get(reply.targetUid);
		const shown = asRecord(JSON.parse(await deps.show(reply.targetIssue)));
		keepHandles(shown);
		for (const comment of Array.isArray(shown?.comments) ? shown.comments : []) {
			const c = asRecord(comment);
			if (c && str(c.uid)) authors.set(str(c.uid), { author: str(c.author), teammate: str(c.teammate) });
		}
		if (!authors.has(reply.targetUid)) authors.set(reply.targetUid, null);
		return authors.get(reply.targetUid);
	}

	// A read belongs to the session it started for: a switch to another session ends it at its next step, so it neither delivers into the new session nor moves its cursor.
	// Resolves to whether the read stopped short of the newest event for a reason a later read can mend (the lookup cap, a reply whose target could not be read).
	async function read(live: boolean, session: string | undefined): Promise<boolean> {
		const names = deps.delegates();
		if (!names.size) return false;
		arm();
		await head?.ready;
		if (deps.session() !== session) return false;
		let cursor = deps.cursor.get();
		if (cursor === undefined) return false;
		const mine = await deps.actor();
		if (deps.session() !== session) return false;
		let lookups = 0, again = false, pos = cursor;
		// The saved cursor stops before a reply that could not be looked up, so it is retried; the scan goes on past it, and the verdicts after it are handed over now.
		const advance = (id: number) => { if (!again && id > cursor!) { cursor = id; if (deps.session() === session) deps.cursor.set(id); } };
		for (;;) {
			const from = pos, raw = await deps.events(from, LIMITS.verdictPage);
			if (deps.session() !== session) return false;
			const page = asRecord(JSON.parse(raw));
			const events = Array.isArray(page?.events) ? page.events : [], next = page?.next_after_id;
			if (typeof next !== "number") throw new Error("kata events returned no page");
			// A cursor older than a purge gets only the marker: the gap is lost, and reading goes on after it.
			if (page?.reset_required === true) deps.debug(new Error(`kata events reset the verdict cursor to ${next}`));
			// A read past the head of a daemon restored from an older database (Kata after 0.24.0) gets that head: the ids past it will name
			// new events, and reading goes on from it. A cursor at or past it moves to it, and a reply it was held before is gone; one held
			// before an unread reply below the head stays, so the retry reads that reply again.
			if (page?.reset_required === true && next < from) {
				pos = next;
				if (next <= cursor!) { cursor = next; again = false; }
				if (deps.session() === session) { deps.cursor.set(cursor!); deps.freshHead(next); }
				continue;
			}
			for (const raw of events) {
				const reply = replyOf(raw);
				if (!reply) { const id = asRecord(raw)?.event_id; if (typeof id === "number") advance(id); continue; }
				// Events of every project are read: only a reply to a comment on a delegate's issue (or a saved finding) can be a verdict.
				const own = reply.actor === mine && !reply.body.startsWith(REPORT_HEADING) && (deps.finding(reply.targetUid) !== undefined || deps.issues().some(issue => sameRef(issue, reply.targetIssue)));
				if (own) {
					let target: Author | undefined;
					try {
						const asked = deps.finding(reply.targetUid) === undefined && !authors.has(reply.targetUid);
						if (asked && lookups >= LIMITS.verdictLookups) { again = true; return true; }
						if (asked) lookups++;
						target = await authorOf(reply);
					} catch (error) {
						deps.debug(error);
						// A reply whose target cannot be read is retried at the next read, and let go after a few.
						const tried = (failures.get(reply.replyUid) ?? 0) + 1;
						failures.set(reply.replyUid, tried);
						if (tried < LIMITS.verdictAttempts) { again = true; continue; }
						target = null;
					}
					if (deps.session() !== session) return false;
					const delegate = target && target.author === mine ? names.get(target.teammate) : undefined;
					if (delegate && !handed.has(reply.replyUid) && isVerdict(reply, target!, deps.leadTeammate())) {
						const targetHandle = commentHandle(shortIdOf(reply.targetIssue), reply.targetUid, withSuffix(handles.get(reply.targetUid))), replyHandle = commentHandle(shortIdOf(reply.replyIssue), reply.replyUid, withSuffix(handles.get(reply.replyUid)));
						const text = verdictText({ of: delegate, replier: reply.teammate ? `${reply.actor}/${reply.teammate}` : reply.actor, kind: reply.kind,
							targetHandle, targetIssue: reply.targetIssue, replyHandle, replyIssue: reply.replyIssue }, reply.body);
						if (again) handed.set(reply.replyUid, reply.id);
						deps.deliver({ id: reply.id, uid: reply.replyUid, text }, live);
					}
				}
				advance(reply.id);
			}
			advance(next);
			pos = next;
			if (next <= from || events.length < LIMITS.verdictPage && page?.reset_required !== true) break;
		}
		for (const [uid, id] of handed) if (id <= cursor) handed.delete(uid);
		return again;
	}

	function clear(): void {
		if (timer !== undefined) deps.clearTimer(timer);
		timer = undefined;
	}
	// Ends the reader's timers and the forced read waiting behind a running one: a read that fails after this arms none, and none starts.
	function stop(): void {
		epoch++;
		queued = undefined;
		clear();
	}

	// A read that failed or stopped short is read again after one interval, live, up to `verdictRetries` times in a row with no progress; one that moved the cursor starts the count over.
	function settle(again: boolean, progressed: boolean, session: string | undefined, born: number): void {
		misses = again && !progressed ? misses + 1 : 0;
		if (!again || misses > LIMITS.verdictRetries || deps.session() !== session || epoch !== born) return;
		timer = deps.setTimer(() => { timer = undefined; if (deps.session() === session) void poll({ live: true, force: true }, true); }, deps.intervalMs());
	}

	function start(live: boolean, session: string | undefined, retry = false): Promise<void> {
		clear();
		if (!retry) misses = 0;
		const born = epoch;
		polledAt = { at: deps.now(), session };
		const before = deps.cursor.get();
		const done = read(live, session).catch(error => { deps.debug(error); return true; }).then(again => settle(again, before !== undefined && deps.cursor.get() !== before, session, born));
		const current: { session: string | undefined; done: Promise<void> } = { session, done: done.finally(() => { if (running === current) running = undefined; }) };
		running = current;
		return current.done;
	}

	/**
	 * Reads the events after the cursor and hands over each verdict in them. Nothing while the lead has no delegate; reads are `intervalMs` apart unless `force`; one runs at a time.
	 * A forced read that finds one running waits for it and then reads again, live if any of the forced reads asked for it.
	 */
	function poll({ live = false, force = false }: { live?: boolean; force?: boolean } = {}, retry = false): Promise<void> {
		const session = deps.session();
		if (!deps.delegates().size) return Promise.resolve();
		const current = running, waiting = queued, last = polledAt;
		if (current && current.session === session) {
			if (!force) return current.done;
			if (waiting && waiting.session === session) { waiting.live ||= live; return waiting.done; }
			const born = epoch;
			const next: NonNullable<typeof queued> = { session, live, done: current.done.then(() => { if (queued === next) queued = undefined; return epoch === born ? start(next.live, session) : undefined; }) };
			return (queued = next).done;
		}
		if (!force && last && last.session === session && deps.now() - last.at < deps.intervalMs()) return Promise.resolve();
		return start(live, session, retry);
	}
	return { arm, poll, stop };
}
export type Verdicts = ReturnType<typeof createVerdicts>;
