// Generated from core/verdicts.ts; edit there.
// Verdicts on a delegate's comments: a reply (confirm, refute, supersede or a plain reply) that someone wrote to a comment one of
// this lead's delegates left. Kata sends its notice to the delegate's address only, and a verifier usually closes its issue
// at once, which hides the notice; the event stream keeps the reply whatever its issue's state, so the lead reads that instead.
// Events are read from a cursor saved with the lead's snapshot, so a verdict is handed over once, by event id.
import { verdictText } from "./inbox";
import { LIMITS } from "./limits";
import { REPORT_HEADING } from "./model";
import { qualify, shortIdOf } from "./refs";

const KINDS = new Set(["confirm", "refute", "supersede", "reply"]);
// Events one `kata events` read returns, and how often a failing lookup of one reply is tried before the reply is let go.
const PAGE = 500, ATTEMPTS = 3;

export type Verdict = { id: number; text: string };
export type VerdictDeps = {
	/** Milliseconds on a monotonic clock. */
	now(): number;
	/** How long a read waits after the last one started (`KATA_INBOX_POLL_SECONDS`). */
	intervalMs(): number;
	/** The id of the session the cursor belongs to; undefined when the core holds none. */
	session(): string | undefined;
	/** The newest event id of the project: the cursor starts there, so earlier history is never read. */
	head(): Promise<number>;
	cursor: { get(): number | undefined; set(id: number): void };
	/** The raw output of `kata events --json --after <after> --limit <limit>`; rejects when Kata cannot answer. */
	events(after: number, limit: number): Promise<string>;
	/** The raw output of `kata show <ref> --json`. */
	show(ref: string): Promise<string>;
	/** The lead's own actor: only replies it wrote count. */
	actor(): Promise<string>;
	/** This lead's delegates: teammate → the name a message calls the delegate. Empty while it has none. */
	delegates(): ReadonlyMap<string, string>;
	/** The teammate of the lead's delegate whose saved finding is the comment `uid`, when one is: no `kata show` is needed to know whose comment it is. */
	finding(uid: string): string | undefined;
	leadTeammate(): string;
	/** Takes a verdict read by `poll`; `live` says a stream line asked for the read. */
	deliver(verdict: Verdict, live: boolean): void;
	debug(error: unknown): void;
};

type Author = { author: string; teammate: string } | null;
const asRecord = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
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
	if (reply.body.startsWith(REPORT_HEADING)) return false;
	if (reply.kind !== "reply") return true;
	// A plain reply is a verdict only from a third party: not the author answering itself, not the lead's own words or the plugin's notes.
	return !!reply.teammate && reply.teammate !== target.teammate && reply.teammate !== lead;
}

const handleOf = (issue: string, uid: string) => `${shortIdOf(issue)}:${uid.toLowerCase().slice(-6)}`;

export function createVerdicts(deps: VerdictDeps) {
	// Who wrote each comment seen, by uid: one `kata show` of the target's issue fills every comment of it.
	const authors = new Map<string, Author>(), failures = new Map<number, number>();
	let polledAt: number | undefined, inflight: Promise<void> | undefined, head: { session: string | undefined; ready: Promise<void> } | undefined;

	// The cursor starts at the project head of the moment the first delegate began; a head that could not be read is asked for again.
	function arm(): void {
		const session = deps.session();
		if (deps.cursor.get() !== undefined || head?.session === session && head) return;
		const ready = deps.head().then(id => { if (deps.session() === session && deps.cursor.get() === undefined) deps.cursor.set(id); }, error => { deps.debug(error); if (head?.ready === ready) head = undefined; });
		head = { session, ready };
	}

	async function authorOf(reply: Reply): Promise<Author | undefined> {
		const known = deps.finding(reply.targetUid);
		if (known !== undefined) return { author: await deps.actor(), teammate: known };
		if (authors.has(reply.targetUid)) return authors.get(reply.targetUid);
		const shown = asRecord(JSON.parse(await deps.show(reply.targetShort)));
		for (const comment of Array.isArray(shown?.comments) ? shown.comments : []) {
			const c = asRecord(comment);
			if (c && str(c.uid)) authors.set(str(c.uid), { author: str(c.author), teammate: str(c.teammate) });
		}
		if (!authors.has(reply.targetUid)) authors.set(reply.targetUid, null);
		return authors.get(reply.targetUid);
	}

	async function read(live: boolean): Promise<void> {
		const names = deps.delegates();
		if (!names.size) return;
		arm();
		await head?.ready;
		let cursor = deps.cursor.get();
		if (cursor === undefined) return;
		const mine = await deps.actor(), session = deps.session();
		let lookups = 0;
		const advance = (id: number) => { if (id > cursor!) { cursor = id; if (deps.session() === session) deps.cursor.set(id); } };
		for (;;) {
			const from = cursor, page = asRecord(JSON.parse(await deps.events(from, PAGE)));
			const events = Array.isArray(page?.events) ? page.events : [], next = page?.next_after_id;
			if (typeof next !== "number") throw new Error("kata events returned no page");
			// A cursor older than a purge gets only the marker: the gap is lost, and reading goes on after it.
			if (page?.reset_required === true) deps.debug(new Error(`kata events reset the verdict cursor to ${next}`));
			for (const raw of events) {
				const reply = replyOf(raw);
				if (!reply) { const id = asRecord(raw)?.event_id; if (typeof id === "number") advance(id); continue; }
				if (reply.actor === mine && !reply.body.startsWith(REPORT_HEADING)) {
					let target: Author | undefined;
					try {
						const asked = deps.finding(reply.targetUid) === undefined && !authors.has(reply.targetUid);
						if (asked && lookups >= LIMITS.verdictLookups) return;
						if (asked) lookups++;
						target = await authorOf(reply);
					} catch (error) {
						deps.debug(error);
						// A reply whose target cannot be read is retried at the next read, and let go after a few.
						const tried = (failures.get(reply.id) ?? 0) + 1;
						failures.set(reply.id, tried);
						if (tried < ATTEMPTS) return;
						target = null;
					}
					const delegate = target && target.author === mine ? names.get(target.teammate) : undefined;
					if (delegate && isVerdict(reply, target!, deps.leadTeammate())) {
						const text = verdictText({ of: delegate, replier: reply.teammate ? `${reply.actor}/${reply.teammate}` : reply.actor, kind: reply.kind,
							targetHandle: handleOf(reply.targetIssue, reply.targetUid), targetIssue: reply.targetIssue, replyHandle: handleOf(reply.replyIssue, reply.replyUid), replyIssue: reply.replyIssue }, reply.body);
						deps.deliver({ id: reply.id, text }, live);
					}
				}
				advance(reply.id);
			}
			advance(next);
			if (next <= from || events.length < PAGE && page?.reset_required !== true) return;
		}
	}

	/** Reads the events after the cursor and hands over each verdict in them. Nothing while the lead has no delegate; reads are `intervalMs` apart unless `force`; one runs at a time. */
	function poll({ live = false, force = false }: { live?: boolean; force?: boolean } = {}): Promise<void> {
		if (inflight) return inflight;
		if (!deps.delegates().size || !force && polledAt !== undefined && deps.now() - polledAt < deps.intervalMs()) return Promise.resolve();
		polledAt = deps.now();
		const running: Promise<void> = read(live).catch(deps.debug).finally(() => { if (inflight === running) inflight = undefined; });
		return inflight = running;
	}
	return { arm, poll };
}
export type Verdicts = ReturnType<typeof createVerdicts>;
