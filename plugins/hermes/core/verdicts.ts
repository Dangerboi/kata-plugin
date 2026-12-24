// Generated from core/verdicts.ts; edit there.
// Verdicts on a delegate's comments: a reply (confirm, refute, supersede or a plain reply) that someone wrote to a comment one of
// this lead's delegates left. Kata sends its notice to the delegate's address only, and a verifier usually closes its issue
// at once, which hides the notice; the event stream keeps the reply whatever its issue's state, so the lead reads that instead.
// Events are read from a cursor saved with the lead's snapshot, so a verdict is handed over once. What the reader keeps of a reply
// is keyed by its comment uid, not its event id: a daemon restored from an older database gives the ids past its head again.
import { verdictText } from "./inbox";
import { LIMITS } from "./limits";
import { isExitNote, isReport } from "./delegate-text";
import { asRecord } from "./status";
import { commentHandle, handleSuffix, qualify, sameRef, shortIdOf } from "./refs";

const KINDS = new Set(["confirm", "refute", "supersede", "reply"]);
// `uid`: the reply's comment uid, which a daemon restored from an older database never gives again.
export type Verdict = { uid: string; text: string };
export type VerdictDeps = {
	/** Milliseconds on a monotonic clock. */
	now(): number;
	/** How long a read waits after the last one started (`KATA_INBOX_POLL_SECONDS`). */
	intervalMs(): number;
	session(): string | undefined;
	/** The newest event id of the store (every project): the cursor starts there, so earlier history is never read. */
	head(): Promise<number>;
	cursor: { get(): number | undefined; set(id: number): void };
	/** The raw output of `kata events --all --json --after <after> --limit <limit>` (every project); rejects when Kata cannot answer. */
	events(after: number, limit: number): Promise<string>;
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

type Reply = { id: number; actor: string; teammate: string; attributed: string; kind: string; body: string; at?: number; replyUid: string; targetUid: string; targetShort: string; targetIssue: string; replyIssue: string };
function replyOf(value: unknown): Reply | undefined {
	const event = asRecord(value), payload = asRecord(event?.payload);
	if (!event || !payload || event.type !== "issue.commented" || typeof event.event_id !== "number") return undefined;
	const kind = str(payload.reply_kind), targetUid = str(payload.reply_to_uid), replyUid = str(payload.comment_uid);
	const reply = str(event.issue_short_id), target = str(event.related_issue_short_id), project = str(event.project_name) || undefined;
	if (!KINDS.has(kind) || !targetUid || !replyUid || !reply || !target) return undefined;
	const made = typeof event.hlc_physical_ms === "number" ? event.hlc_physical_ms : Date.parse(str(event.created_at));
	return { id: event.event_id, at: Number.isFinite(made) ? made : undefined, actor: str(event.actor), teammate: str(payload.teammate), attributed: str(event.attributed_teammate) || str(payload.attributed_teammate), kind, body: str(payload.body), replyUid, targetUid, targetShort: target, targetIssue: qualify(target, project), replyIssue: qualify(reply, project) };
}

/** The pure rule: whether a reply to the comment of `target` is a verdict for the lead (whose own teammate is `lead`). */
function isVerdict(reply: Pick<Reply, "kind" | "teammate" | "body">, target: { teammate: string }, lead: string): boolean {
	if (isReport(reply.body) || isExitNote(reply.body)) return false;
	if (reply.kind !== "reply") return true;
	// A plain reply is a verdict only from a third party: not the author answering itself, not the lead's own words or the plugin's notes.
	// A reply with no teammate is a user's own, from a shell, but only while the lead has a teammate to tell its own replies by: a lead without one writes teammate-less replies too.
	if (!reply.teammate) return !!lead;
	return reply.teammate !== target.teammate && reply.teammate !== lead;
}

// A handle with nothing after its colon names no comment, so the uid's tail stands in for it.
const withSuffix = (handle: string | undefined) => handle && handleSuffix(handle) ? handle : undefined;

export function createVerdicts(deps: VerdictDeps) {
	const authors = new Map<string, Author>(), handles = new Map<string, string>(), failures = new Map<string, number>();
	// `queued` is a forced read waiting behind the running one: a stream line asked for it, and the running read may have fetched its page before that event.
	// Verdicts handed over past a reply that is still being retried, by uid, with their event ids: the cursor stays before it, so a re-read meets them again.
	const handed = new Map<string, number>();
	// The lead's own shell replies (`kata comment --reply <ref>`): the reply Kata reports carries no teammate, as a user's own does, and is not a verdict.
	// One record per invocation, made before the command runs: the reference it typed, the time, and the command. A record hides the first teammate-less reply to its target written after that time, and one reply only.
	// `hidden` holds the reply uids already known to be the lead's own, from the command's output or from a record: they stay hidden when an event is read again, until the same expiry.
	const ownReplies: { target: string; run: string; at: number }[] = [], hidden = new Map<string, number>();
	let timer: unknown, misses = 0, epoch = 0;
	let polledAt: { at: number; session: string | undefined } | undefined, running: { session: string | undefined; done: Promise<void> } | undefined, queued: { session: string | undefined; live: boolean; done: Promise<void> } | undefined, head: { session: string | undefined; ready: Promise<void> } | undefined;

	// The cursor starts at the project head of the moment the first delegate began; a head that could not be read is asked for again.
	function arm(): void {
		const session = deps.session();
		if (deps.cursor.get() !== undefined || head?.session === session && head) return;
		// A head read later would skip what is written meanwhile, and Kata gives no head by time: a failed lookup is tried again at once.
		const lookup = (tries: number): Promise<number> => deps.head().catch(error => tries < LIMITS.verdictAttempts ? lookup(tries + 1) : Promise.reject(error));
		const ready: Promise<void> = lookup(1).then(id => {
			// A head that came back for another session is dropped, so arming again (the session came back) asks for it again.
			if (deps.session() === session) { if (deps.cursor.get() === undefined) deps.cursor.set(id); } else if (head?.ready === ready) head = undefined;
		}, error => { deps.debug(error); if (head?.ready === ready) head = undefined; });
		head = { session, ready };
	}

	function expire(): void {
		const now = deps.now();
		for (let i = ownReplies.length - 1; i >= 0; i--) if (now - ownReplies[i].at > LIMITS.ownReplyMs) ownReplies.splice(i, 1);
		for (const [uid, at] of hidden) if (now - at > LIMITS.ownReplyMs) hidden.delete(uid);
	}
	// The lead's shell is about to run `run`, which replies to the comment `target` names.
	function ownReply(target: string, run: string): void {
		expire();
		ownReplies.push({ target: target.trim(), run, at: deps.now() });
	}
	// The command's result: the comment uids its output named are the lead's own and replace the command's records; each reply in `refused` (the target it typed) is one Kata provably refused, so its record goes;
	// any other result keeps the records until they expire.
	function settleOwnReplies(run: string, outcome: { uids: readonly string[]; refused: readonly string[] }): void {
		expire();
		const now = deps.now();
		for (const uid of outcome.uids) hidden.set(uid, now);
		for (const target of outcome.refused) {
			const at = ownReplies.findIndex(record => record.run === run && record.target === target.trim());
			if (at >= 0) ownReplies.splice(at, 1);
		}
		let drop = outcome.uids.length;
		for (let i = 0; i < ownReplies.length && drop > 0; i++) if (ownReplies[i].run === run) { ownReplies.splice(i, 1); i--; drop--; }
	}
	// Whether the lead's shell wrote `reply`: its uid is known, or it is the first teammate-less reply to a comment a pending record names, written after the record.
	function ownMade(reply: Reply): boolean {
		if (reply.kind !== "reply" || reply.teammate) return false;
		expire();
		if (hidden.has(reply.replyUid)) return true;
		if (!ownReplies.length) return false;
		const uid = reply.targetUid.toLowerCase(), handle = handles.get(reply.targetUid);
		const at = ownReplies.findIndex(({ target, at }) => {
			if (reply.at !== undefined && reply.at < at) return false;
			const tail = target.toLowerCase().split(":").pop()!;
			return target === handle || (tail.length >= 4 && uid.endsWith(tail)) || uid === tail || target === reply.targetShort;
		});
		if (at < 0) return false;
		ownReplies.splice(at, 1);
		hidden.set(reply.replyUid, deps.now());
		return true;
	}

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
				if (deps.session() === session) deps.cursor.set(cursor!);
				continue;
			}
			for (const raw of events) {
				const reply = replyOf(raw);
				if (!reply) { const id = asRecord(raw)?.event_id; if (typeof id === "number") advance(id); continue; }
				const own = reply.actor === mine && !isReport(reply.body) && (deps.finding(reply.targetUid) !== undefined || deps.issues().some(issue => sameRef(issue, reply.targetIssue)));
				if (own) {
					let target: Author | undefined;
					try {
						const asked = deps.finding(reply.targetUid) === undefined && !authors.has(reply.targetUid);
						if (asked && lookups >= LIMITS.verdictLookups) { again = true; return true; }
						if (asked) lookups++;
						target = await authorOf(reply);
					} catch (error) {
						deps.debug(error);
						const tried = (failures.get(reply.replyUid) ?? 0) + 1;
						failures.set(reply.replyUid, tried);
						if (tried < LIMITS.verdictAttempts) { again = true; continue; }
						target = null;
					}
					if (deps.session() !== session) return false;
					const delegate = target && target.author === mine ? names.get(target.teammate) : undefined;
					if (delegate && !handed.has(reply.replyUid) && !ownMade(reply) && isVerdict(reply, target!, deps.leadTeammate())) {
						const targetHandle = commentHandle(shortIdOf(reply.targetIssue), reply.targetUid, withSuffix(handles.get(reply.targetUid))), replyHandle = commentHandle(shortIdOf(reply.replyIssue), reply.replyUid, withSuffix(handles.get(reply.replyUid)));
						const text = verdictText({ of: delegate, replier: reply.teammate ? `${reply.actor}/${reply.teammate}` : reply.actor, teammate: reply.teammate, attributed: reply.attributed, kind: reply.kind,
							targetHandle, targetIssue: reply.targetIssue, replyHandle, replyIssue: reply.replyIssue }, reply.body);
						if (again) handed.set(reply.replyUid, reply.id);
						deps.deliver({ uid: reply.replyUid, text }, live);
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
	function stop(): void {
		epoch++;
		queued = undefined;
		clear();
	}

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

	// A forced read that finds one running waits for it and then reads again, live if any of the forced reads asked for it.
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
	// Settles once the head read, the read running and the one queued behind it have all ended.
	async function idle(): Promise<void> {
		for (let pending = [head?.ready, running?.done, queued?.done].filter(Boolean); pending.length; pending = [running?.done, queued?.done].filter(Boolean)) await Promise.all(pending);
	}
	return { arm, poll, stop, idle, ownReply, settleOwnReplies };
}
export type Verdicts = ReturnType<typeof createVerdicts>;
