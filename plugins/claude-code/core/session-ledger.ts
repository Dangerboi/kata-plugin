// Generated from core/session-ledger.ts; edit there.
// What the model of a session already holds, kept by the core so a host does not: the prompt sections each recipient was told, the inbox
// marks of each recipient, and the stop reminders given. A host that keeps its session in a file (one process per event) or in its
// conversation (Claude Code's `$.state`) saves `saved()` where it saves the rest and gives it back with `load`; the core never saves it
// itself, because only the host knows what its saved copy lasts with.
import { digest } from "./model";
import { inboxAgain, INBOX_EMPTY, INBOX_SECTION_CLEARED } from "./wording";

// The recipient of the session's own prompts; a delegate's is its agent id.
export const LEAD_RECIPIENT = "lead";
const EMPTY = digest("");
// Held, but of unknown text (no digest matches it): a saved state that kept only the delivered mark.
const HELD = "?";
// Before the digest of a section whose text went cut to the budget: the recipient holds that version, not its full text.
const CUT = "cut:";
// What a recipient is told when a section it held becomes known to be empty.
export const PLAN_CLEARED = "The current Kata plan has been cleared; earlier plan messages no longer apply.";

// What each recipient holds, by section: the digest of the text it was last given.
export type Told = Record<string, Record<string, string>>;
// `at`: the address `delivered` is of; `""`: none was read.
type InboxMarks = { polledAt?: number; delivered?: string; at?: string };
export type SavedLedger = { reminders?: number; progressed?: false; told?: Told; inbox?: Record<string, InboxMarks>; opening?: string };
// Heading, list (with its task box) and quote marks at the start of a line (`#1234` and `-v` have none), and the line that opens or closes a code fence.
const LINE_MARKS = /^(?:#{1,6}\s+|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\](?:\s+|$))?|>\s*)+/, FENCE_LINE = /^(?:`{3,}[^`]*|~{3}.*)$/;
// Emphasis marks around a whole line; `**a** and **b**` or `**kwargs` alone are not wrapped.
const WRAPPED = /^(\*{1,3}|_{1,3})(?=\S)((?:(?!\1).)*\S)\1$/;
// The first line of a request with words in it, without its Markdown marks, slash commands skipped: what an automatic parent is titled
// from when nothing better names it. A request that is only a fenced block gives its first line of content.
export const openingLine = (text: string | undefined): string | undefined => {
	for (const raw of text?.split(/\r?\n/) ?? []) {
		const trimmed = raw.trim();
		if (trimmed.startsWith("/")) continue;
		const line = trimmed.replace(LINE_MARKS, "").replace(WRAPPED, "$2");
		if (!FENCE_LINE.test(line) && /[\p{L}\p{N}]/u.test(line)) return line;
	}
};

// `text` undefined: not known now, nothing is said. `""`: known empty, which clears what a recipient held of it when `cleared` says how.
// A part with no `name` is a line owed rather than a section (a notice): it is always sent, and `mark` says it went. `again`: sent in place
// of `text` to a recipient that holds an earlier non-empty one. `of`: the address the text is of (`""`: none is read): what the recipient
// holds of another one is neither replaced nor cleared.
// `cut`: the section in `limit` characters at most, sent when its text alone is over the budget; a section without it goes whole.
type Section = { name?: string; text: string | undefined; again?: string; cleared?: string; of?: string; mark?: () => void; cut?: (text: string, limit: number) => string };
// The inbox as a section, sent once per change and withdrawn once; an unread inbox says nothing. Requests the live inbox delivered as
// messages are not in the section and still stand. `wrap`: the host's markup around the text.
export const inboxSection = ({ inbox, inboxAt, inboxTold }: { inbox?: string; inboxAt?: string; inboxTold?: true }, wrap = (text: string) => text): Section =>
	({ name: "inbox", text: inbox && wrap(inbox), again: inbox && wrap(inboxAgain(inbox, inboxTold)), cleared: wrap(inboxTold ? INBOX_SECTION_CLEARED : INBOX_EMPTY), of: inboxAt });
// `text`: the parts joined; `mark`: said once the answer carrying them is set, after every wait, so a hook cut off before leaves them due.
export type Unsent = { text: string; parts: string[]; mark: () => void };

export interface Ledger {
	// The sections `recipient` does not hold yet, in order. With `budget`, those that no longer fit are left for a later prompt; the first part always goes,
	// cut to the budget when its section says how.
	unsent(recipient: string, sections: readonly Section[], budget?: number): Unsent;
	// Whether `recipient` has been given the section `name` (or marked as holding it) since it last forgot.
	holds(recipient: string, name: string): boolean;
	// `recipient` was given `text` for the section `name` some other way (a todo result carried the plan).
	mark(recipient: string, name: string, text: string): void;
	// The recipient's context was reset (a compaction, a clear, a thread starting): it holds nothing, and its inbox is told again. Omitted: every recipient.
	forget(recipient?: string): void;
	inbox(recipient: string): InboxMarks;
	// `recipient` was told the inbox `text`, read at `at`, outside a section of its own: by a poll or on a tool result. What it holds of the
	// inbox is that text at that address.
	toldInbox(recipient: string, text: string, at: string | undefined): void;
	// A poll or a delivery of the recipient's inbox: now, and the section text when one went out, with the address it is of.
	polled(recipient: string, delivered?: string, at?: string): void;
	// How many times `recipient` or the whole ledger was forgotten: a read of its inbox that spans a change of it knows a reset landed meanwhile.
	forgets(recipient: string): number;
	readonly reminders: number;
	readonly progressed: boolean;
	// A reminder was given: it counts, and no other is given before the session makes progress.
	reminded(): number;
	progress(): void;
	// The person spoke: the count starts again and the next stop may remind. `text`: their request, whose first line is kept the first time (`opening`).
	input(text?: string): void;
	// The first line of the session's first request, kept with the ledger so a host that saves it (one process per event) has it when the parent is made.
	readonly opening: string | undefined;
	saved(): SavedLedger | undefined;
	load(saved: SavedLedger | undefined): void;
	// The sections alone, for a host whose copy of them must last as long as its conversation does (Claude Code's `$.state` follows the transcript, so a rewind brings back
	// what the model held at that point) while the rest of the ledger lives with the session. `importTold` keeps what is well formed.
	exportTold(): Told;
	importTold(saved: unknown): void;
	reset(): void;
}

export function createLedger(now: () => number): Ledger {
	let reminders = 0, progressed = true, opening: string | undefined, forgotAll = 0, told: Told = {}, inbox: Record<string, InboxMarks> = {};
	const forgot = new Map<string, number>();
	const heldOf = (recipient: string) => told[recipient] ??= {};
	// The recipient holds `hash` for the section `name`; `of`: the address it is of, when the section has one.
	const record = (recipient: string, name: string, hash: string, of: string | undefined) => {
		const held = heldOf(recipient);
		held[name] = hash;
		if (of) held[`${name}At`] = digest(of);
		else if (of === "") delete held[`${name}At`];
	};
	const toldInbox = (recipient: string, text: string, at: string | undefined) => {
		const marks = inbox[recipient] ??= {};
		marks.delivered = text;
		if (at !== undefined) marks.at = at;
		record(recipient, "inbox", digest(text), at);
	};
	return {
		unsent(recipient, sections, budget) {
			const given: { text: string; mark: () => void }[] = [];
			let size = 0;
			const give = (text: string, mark: () => void) => {
				const added = text.length + (size ? 2 : 0);
				if (budget !== undefined && size && size + added > budget) return;
				given.push({ text, mark });
				size += added;
			};
			for (const { name, text, again, cleared, of, mark, cut } of sections) {
				if (text === undefined) continue;
				if (name === undefined) { if (text) give(text, mark ?? (() => undefined)); continue; }
				const at = told[recipient]?.[`${name}At`], moved = of !== undefined && (of === "" || (at !== undefined && at !== digest(of)));
				const held = moved ? undefined : told[recipient]?.[name], hash = digest(text);
				if (text && held !== hash) {
					const whole = held !== undefined && held !== EMPTY && again || text;
					const over = cut && budget !== undefined && whole.length > budget;
					// A cut text that is unchanged is not sent again.
					const sent = over ? CUT + hash : hash;
					if (held !== sent) give(over ? cut(whole, budget) : whole, () => record(recipient, name, sent, of));
				} else if (!text && held !== EMPTY) {
					if (cleared && held !== undefined) give(cleared, () => record(recipient, name, EMPTY, of));
					else given.push({ text: "", mark: () => record(recipient, name, EMPTY, of) });
				}
				// Nothing to send: the address is still the one the held text is of.
				else if (of && at === undefined) given.push({ text: "", mark: () => record(recipient, name, hash, of) });
			}
			const parts = given.map(part => part.text).filter(Boolean);
			return { text: parts.join("\n\n"), parts, mark: () => { for (const part of given) part.mark(); } };
		},
		holds: (recipient, name) => told[recipient]?.[name] !== undefined,
		mark(recipient, name, text) { heldOf(recipient)[name] = digest(text); },
		forget(recipient) {
			if (recipient === undefined) { forgotAll++; told = {}; for (const marks of Object.values(inbox)) delete marks.delivered; return; }
			forgot.set(recipient, (forgot.get(recipient) ?? 0) + 1);
			delete told[recipient];
			if (inbox[recipient]) delete inbox[recipient].delivered;
		},
		inbox: recipient => inbox[recipient] ??= {},
		toldInbox,
		polled(recipient, delivered, at) {
			(inbox[recipient] ??= {}).polledAt = now();
			// What a poll delivered counts for the prompt's inbox section too.
			if (delivered !== undefined) toldInbox(recipient, delivered, at);
		},
		forgets: recipient => forgotAll + (forgot.get(recipient) ?? 0),
		get reminders() { return reminders; },
		get progressed() { return progressed; },
		reminded() { progressed = false; return ++reminders; },
		progress() { progressed = true; },
		get opening() { return opening; },
		input(text) { reminders = 0; progressed = true; opening ??= openingLine(text); },
		saved() {
			const marks = Object.fromEntries(Object.entries(inbox).filter(([, value]) => value.polledAt !== undefined || value.delivered !== undefined));
			const held = Object.fromEntries(Object.entries(told).filter(([, value]) => Object.keys(value).length));
			if (!reminders && progressed && !opening && !Object.keys(held).length && !Object.keys(marks).length) return undefined;
			return { ...(opening ? { opening } : {}), ...(reminders ? { reminders } : {}), ...(progressed ? {} : { progressed: false as const }), ...(Object.keys(held).length ? { told: structuredClone(held) } : {}), ...(Object.keys(marks).length ? { inbox: structuredClone(marks) } : {}) };
		},
		load(saved) {
			reminders = typeof saved?.reminders === "number" ? saved.reminders : 0;
			progressed = saved?.progressed !== false;
			opening = typeof saved?.opening === "string" && saved.opening ? saved.opening : undefined;
			told = structuredClone(saved?.told ?? {});
			inbox = structuredClone(saved?.inbox ?? {});
			// A saved state with no address beside its delivered mark recorded no section either: the recipient holds that text. With one, a
			// mark without a section record was never sent.
			for (const [recipient, marks] of Object.entries(inbox)) if (marks.delivered && marks.at === undefined) heldOf(recipient).inbox ??= HELD;
		},
		exportTold: () => structuredClone(told),
		importTold(saved) {
			told = {};
			if (!saved || typeof saved !== "object") return;
			for (const [recipient, sections] of Object.entries(saved)) {
				if (!sections || typeof sections !== "object") continue;
				const held = Object.fromEntries(Object.entries(sections).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
				if (Object.keys(held).length) told[recipient] = held;
			}
		},
		reset() { reminders = 0; progressed = true; opening = undefined; told = {}; inbox = {}; },
	};
}
