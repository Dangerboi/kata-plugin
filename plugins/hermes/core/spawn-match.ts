// Generated from core/spawn-match.ts; edit there.
import { heldMessage, type Plan, type Task } from "./model";
import { OPEN } from "./status";
import { taskMarker, taskMarkers } from "./delegate-text";
import type { Refused, Resemblance } from "./delegate-record";
import { takeoverClause, type ToolWording } from "./wording";
import { escapeRegExp, FULL_ID_REF, citesIssue, issuePattern, projectOf, qualifiedRefs, sameRef, shortIdOf, wholeRef, itemPrefix, ticketAction } from "./refs";

// What a spawn's text works in a plan: the one decision of which task or ticket it names, the refusals, and the resemblance advice for a text that names none.

export const itemTitle = (t: Pick<Task, "content" | "ticket">): string => t.ticket ? ticketAction(t.content) : t.content;
// Straight, curly, guillemet (either way round) and CJK quote marks.
const OPENING = "[\"'`\u201c\u2018\u201e\u201a\u00ab\u2039\u00bb\u203a\u300c\u300e\u300a\u3008\uff02]";
const CLOSING = "[\"'`\u201d\u2019\u201c\u2018\u00bb\u203a\u00ab\u2039\u300d\u300f\u300b\u3009\uff02]";
const quotesTitle = (text: string, title: string): boolean =>
	new RegExp(`${OPENING}\\s*${escapeRegExp(title.trim())}\\s*${CLOSING}`, "i").test(text);
// A spawn's text keeps its parts apart, so each can be compared whole: `PART` between a task's own fields, `CONTEXT_PART` before the context it shares, which ranks below them.
export const PART = "\n\u001e\n", CONTEXT_PART = "\n\u001d\n";
// Whether the text marks what `pattern` matches as the work: right after `task` or `plan item` with a required `:` or `=`; markdown emphasis or code marks may wrap the marker and the ref.
export const marks = (text: string, pattern: string): boolean => new RegExp(`(?<![a-z0-9])(?:task|plan item)(?![a-z0-9])[*_\`]*\\s*[:=][*_\`\\s]*${pattern}`, "iu").test(text);
const marksRef = (text: string, ref: string): boolean => marks(text, wholeRef(ref).source);
const marksIssue = (text: string, ref: string): boolean => marks(text, issuePattern(ref));
// Whether the text puts `ref` in the task's position: marked as the task, or the ticket prefix of the first line.
export function taskPosition(text: string, ref: string): boolean {
	if (marksIssue(text, ref)) return true;
	const first = text.split("\n").find(line => line.trim());
	const lead = first === undefined ? undefined : itemPrefix(first);
	return !!lead && sameRef(lead, ref);
}
// Whether `ref` and `key` are one issue written two ways: one with the full 26-character id, the other with its short id, the tail of it.
const namesIssue = (ref: string, key: string): boolean => {
	if (projectOf(ref) !== projectOf(key)) return false;
	const [full, short] = FULL_ID_REF.test(ref) ? [ref, key] : [key, ref];
	return FULL_ID_REF.test(full) && shortIdOf(full).toLowerCase().endsWith(shortIdOf(short).toLowerCase());
};
export const isIssue = (ref: string, key: string): boolean => ref === key || namesIssue(ref, key);
export const isParent = (ref: string | undefined, parent: string | undefined): boolean => !!ref && !!parent && isIssue(ref, parent);
const namesShortId = (text: string, t: Task): boolean =>
	new RegExp(`(?:\\b(?:issue|kata|ref|task)\\b\\s*[:=]?\\s*|(?<![\\w.-])#)${escapeRegExp(shortIdOf(t.ref))}(?![\\w-])`, "i").test(text);

// Whether the text names the title: it is the whole text, or quoted in it, or (three or more words) stands in it whole.
export function namesTitle(text: string, title: string): boolean {
	const phrase = escapeRegExp(title.trim());
	if (text.trim().toLowerCase() === title.trim().toLowerCase()) return true;
	if (quotesTitle(text, title)) return true;
	return title.trim().split(/\s+/).length >= 3 && new RegExp(`(?<![\\w])${phrase}(?![\\w])`, "i").test(text);
}

// The open tasks a text names: title (case-insensitive, whole words; a one- or
// two-word title only quoted or as the whole text), qualified ref, short id
// after a marker, since a bare id can be an ordinary word ("test"), or for a
// ticket item its ticket's qualified ref, unless that ticket is the plan
// `parent`, which is no work target. A title inside a longer title the text
// names yields to the longer one, unless it is quoted on its own or also named by its own ref or short id; a task named only by a ref shadows nothing.
export function namedTasks(tasks: Task[], text: string, parent?: string, former?: ReadonlySet<string>): Task[] {
	const titled = (title: string) => namesTitle(text, title);
	const cited = (ref: string) => citesIssue(text, ref);
	const named = tasks.filter(t => OPEN.has(t.status) && !isParent(t.ticket, parent) && !(t.ticket && former?.has(t.ticket)) && (titled(t.content) || (!!t.ticket && quotesTitle(text, itemTitle(t))) || cited(t.ref) || (!!t.ticket && cited(t.ticket)) ||
		namesShortId(text, t)));
	const byTitle = named.filter(t => titled(t.content));
	return named.filter(t => quotesTitle(text, t.content) || cited(t.ref) || namesShortId(text, t) || !byTitle.some(other => other !== t && other.content.length > t.content.length && other.content.toLowerCase().includes(t.content.toLowerCase())));
}

// Everything a delegation prompt names: plan tasks, and qualified refs that are
// no plan item (the plan parent itself is no work target). Only refs of the
// registered `projects` are tickets; any other look-alike is text.
export function namedTargets(tasks: Task[], text: string, projects: ReadonlySet<string>, parent?: string, former?: ReadonlySet<string>): { tasks: Task[]; tickets: string[] } {
	return { tasks: namedTasks(tasks, text, parent, former), tickets: qualifiedRefs(text, projects).filter(ref => !isParent(ref, parent) && !former?.has(ref) && !tasks.some(t => isIssue(ref, t.ref) || (OPEN.has(t.status) && !!t.ticket && isIssue(ref, t.ticket)))) };
}

// Why a spawn cannot be delegated as it is. `targets`: the tickets and plan items it named, when it named more than one. `taken`: the item another agent already has.
export class Refusal extends Error {
	constructor(message: string, readonly targets?: string[], readonly missing?: string, readonly taken?: string) { super(message); }
}
// What a refused delegate's record keeps of why, which says where its report goes.
// None for a refusal that names no item to report on: that run is an untracked one, which reports on the plan parent.
export const refusedOf = ({ targets, taken }: Refusal): Refused | undefined => taken ? { targets: [taken], taken: true } : targets && { targets };

// What a spawn works. No `ref`: nothing, so its delegate is untracked. `blocked`: the spawn named a blocked item, which is not claimed, started or moved,
// so its delegate is untracked and reports on that item's issue (its ticket for a ticket item); `workspace` is where that issue lives, set by whoever
// read the plan. `ticket`: `ref` is a ticket (one outside the plan, or
// a ticket item's), which its delegate closes whole. `title` names that work: the plan item's text without a ticket prefix,
// or the title of a ticket outside the plan.
// `context`: tickets the spawn's text cites without working them; its delegate is told to read them only.
// `shares`: the spawn names an item another agent of its own group holds (see `RunPlugin`), so it gets an issue of its own under that item (made when its delegate is decided); `title` is the item's.
// `run`: the group of the spawn that reserved `ref`, so a later spawn of that group can tell the holder is one of its own.
export type Reservation = { ref?: string; ticket?: boolean; title?: string; context?: string[]; blocked?: { ref: string; workspace?: string }; shares?: string; run?: string; wait?: true };
// What is held: each ref a delegate or a reservation works, with the group of its holder (none for an agent that is in none).
export type Held = ReadonlyMap<string, string | undefined>;
const ALREADY = (what: string, ref: string, wording: ToolWording) => `${what} ${ref} is already delegated. Wait for the agent that holds it, ${wording.ownItem ? `name another open item, or ${wording.ownItem}` : "or name another open item"}.`;
const AMBIGUOUS = (spawn: string, targets: string[]) => new Refusal(`${spawn} names more than one ticket or plan item (${targets.join(", ")}). Name one ticket per task and split the work across tasks. To work one and cite the others for reading, write "task: <ref>" for that one as the spawn's only "task:" or "Kata task:" line; every other title and ref is then context only.`, targets);
const keyOf = (t: Task): string => t.ticket ?? t.ref;
// Marks a marker's key that no open item or ticket stands behind: a title no open item has, or a closed item.
const UNBOUND = "\0";
// What a text's `Kata task:` lines and `task:` / `plan item:` refs point at, among the `open` items and, for a ref that is in no plan item, the tickets.
function markedKeys(text: string, open: Task[], tasks: readonly Task[], projects: ReadonlySet<string>, skip: (ref: string) => boolean): Set<string> {
	const keys = new Set<string>();
	const marksShort = (ref: string) => marks(text, `#?${escapeRegExp(shortIdOf(ref))}(?![\\w-])`);
	for (const t of open) if (marksIssue(text, t.ref) || marksShort(t.ref) || (!!t.ticket && (marksIssue(text, t.ticket) || marksShort(t.ticket)))) keys.add(keyOf(t));
	// A closed item's short id marks it as its qualified ref does: its ticket is still a ticket, a plain item binds nothing.
	for (const t of tasks) if (!OPEN.has(t.status)) {
		if (t.ticket && !skip(t.ticket) && marksShort(t.ticket)) keys.add(t.ticket);
		else if (!t.ticket && marksShort(t.ref)) keys.add(UNBOUND + t.ref);
	}
	for (const ref of qualifiedRefs(text, projects)) {
		if (!marksRef(text, ref) || skip(ref)) continue;
		const item = open.find(t => isIssue(ref, t.ref) || (!!t.ticket && isIssue(ref, t.ticket)));
		keys.add(item ? keyOf(item) : tasks.some(t => isIssue(ref, t.ref)) ? UNBOUND + ref : ref);
	}
	for (const value of taskMarkers(text)) {
		// A ref of a registered project was read above; any other look-alike starts a title.
		const start = value.replace(/^[*_`\s]+/, "");
		if (qualifiedRefs(value, projects).some(ref => start.startsWith(ref) && projects.has(projectOf(ref)))) continue;
		const wanted = value.replace(new RegExp(`^[*_\\s]*${OPENING}?|${CLOSING}?[*_\\s]*$`, "g"), "").trim().toLowerCase();
		const same = (s: string) => s.trim().toLowerCase() === wanted;
		const item = open.find(t => !t.ticket && same(itemTitle(t))) ?? open.find(t => same(t.content) || same(itemTitle(t)) || same(t.ref) || same(shortIdOf(t.ref)));
		keys.add(item ? keyOf(item) : UNBOUND + wanted);
	}
	return keys;
}
// `wait`: the spawn names a task of a local plan, which has no issue until the plan is replayed, so what it works is decided when its delegate starts.
export type Resolved = Reservation;

export const THE_TASK = "The task";

// What a `Kata task: <title>` line meets in the plan, the one decision for `makeItem` (which acts on it) and for a host that asks beforehand whether the spawn will get an item.
// `tasks` is the plan with parked items already done; `held` says whether a ref is reserved or worked by an agent. An open item of the title wins over a closed one: a blocked one stays blocked,
// a delegated, held or reserved one is held, else it is the item; a closed one is `waiting` (parked on its PR) or `closed`. No item of the title: `bind` makes one.
export type MarkerPick = { kind: "blocked" | "held" | "waiting" | "closed"; task: Task } | { kind: "bind"; task?: Task };
export function pickMarkerItem(title: string, tasks: readonly Task[], held: { has(ref: string): boolean }): MarkerPick {
	const wanted = title.trim().toLowerCase();
	const same = (t: Task) => !t.ticket && itemTitle(t).trim().toLowerCase() === wanted;
	const open = tasks.find(t => OPEN.has(t.status) && same(t));
	if (open) return open.status === "blocked" ? { kind: "blocked", task: open } : open.delegated || open.holder || held.has(open.ref) ? { kind: "held", task: open } : { kind: "bind", task: open };
	const closed = tasks.find(t => !OPEN.has(t.status) && same(t));
	return closed ? { kind: closed.waiting ? "waiting" : "closed", task: closed } : { kind: "bind" };
}

const CLAUSE_END = /[.!?;:,](?=\s|$)|[\n()\u3002\uff01\uff1f\uff1b\uff1a\uff0c\u3001]|\s[\u2013\u2014-]\s/;
// The plan items and tickets a spawn's text works. In order: one marker decides, and every other title and ref is context; else a part of the spawn that is exactly an item's
// title or ref, which the prompt (the first part) may not contradict; else what the text mentions. A text with a shared context is a goal and its context: the goal decides with
// all of these, plus a title that is a whole sentence or clause of it, and only when it names nothing does a marker in the context bind.
export function spawnTargets(text: string, plan: Pick<Plan, "tasks" | "parent"> & { former?: ReadonlySet<string> }, projects: ReadonlySet<string>, ignore: ReadonlySet<string> = new Set()): { tasks: Task[]; tickets: string[] } {
	const open = plan.tasks.filter(t => OPEN.has(t.status) && !isParent(t.ticket, plan.parent) && !(t.ticket && plan.former?.has(t.ticket)));
	const calledBy = (names: string[]) => open.filter(t => [t.content, itemTitle(t), t.ref, t.ticket].some(name => !!name && names.includes(name.trim().toLowerCase())));
	const read = (segment: string): { tasks: Task[]; tickets: string[] } => {
		let { tasks: named, tickets: others } = namedTargets(plan.tasks, segment, projects, plan.parent, plan.former);
		if (ignore.size) others = others.filter(ref => !ignore.has(ref));
		// An explicit target is an item quoted by its title or a ref marked as the work. With exactly one, a ref that is only cited is context.
		const explicit = new Set([
			...named.filter(t => quotesTitle(segment, t.content) || quotesTitle(segment, itemTitle(t)) || marksIssue(segment, t.ref) || (!!t.ticket && marksIssue(segment, t.ticket))).map(keyOf),
			...others.filter(ref => marksRef(segment, ref)),
		]);
		if (explicit.size === 1) {
			const [key] = explicit;
			named = named.filter(t => keyOf(t) === key || namesTitle(segment, t.content) || namesShortId(segment, t));
			others = others.filter(ref => ref === key);
		}
		return { tasks: named, tickets: others };
	};
	const [own, context] = text.split(CONTEXT_PART);
	const mentioned = (): { tasks: Task[]; tickets: string[] } => {
		const parts = own.split(PART).map(part => part.trim().toLowerCase());
		const exact = calledBy(parts);
		const prompt = calledBy(parts.slice(0, 1));
		if (prompt.length) return { tasks: exact, tickets: [] };
		const { tasks, tickets } = read(exact.length ? own.split(PART)[0] : own);
		const clauses = context === undefined ? [] : calledBy(own.split(CLAUSE_END).map(clause => clause.trim().toLowerCase()));
		return { tasks: [...new Set([...exact, ...tasks, ...clauses])], tickets };
	};
	const skip = (ref: string) => isParent(ref, plan.parent) || !!plan.former?.has(ref) || ignore.has(ref);
	const decided = (marked: Set<string>) => {
		const tickets = [...marked].filter(key => !key.startsWith(UNBOUND));
		return { tasks: open.filter(t => marked.has(keyOf(t))), tickets: tickets.filter(key => !open.some(t => keyOf(t) === key)) };
	};
	const marked = markedKeys(own, open, plan.tasks, projects, skip);
	// Two markers or more that bind are that many targets; titles no item has leave the decision to the mentions.
	if (marked.size === 1 || [...marked].filter(key => !key.startsWith(UNBOUND)).length > 1) return decided(marked);
	const named = mentioned();
	if (context === undefined || marked.size || named.tasks.length || named.tickets.length) return named;
	return decided(markedKeys(context, open, plan.tasks, projects, skip));
}

const TWICE = (what: string, ref: string) => `Two tasks of this call name ${what} ${ref}. Give an item to one task only: drop the other, or name another open item.`;

// The one decision of what a spawn's text works in a plan, for check() and for a delegate that starts with nothing reserved.
// `spawn` is how a refusal calls the spawn; its advice is in the words of the host's todo tool.
export function resolveSpawn(text: string, plan: Pick<Plan, "tasks" | "parent" | "local"> & { former?: ReadonlySet<string> }, taken: Held, projects: ReadonlySet<string>, spawn: string, wording: ToolWording, ignore: ReadonlySet<string> = new Set(), shares?: (ref: string) => boolean, sameCall?: ReadonlySet<string>): Resolved {
	const { tasks: named, tickets: others } = spawnTargets(text, plan, projects, ignore);
	const targets = [...new Set([...named.map(keyOf), ...others])];
	if (targets.length > 1) throw AMBIGUOUS(spawn, targets);
	const contextOf = (key: string): { context?: string[] } => {
		const context = qualifiedRefs(text, projects).filter(ref => !isIssue(ref, key) && !ignore.has(ref));
		return context.length ? { context } : {};
	};
	const ticket = others[0] ?? named[0]?.ticket;
	if (!ticket) {
		// At most one plain task is named here (two would be two targets).
		const task = named[0];
		// A `Kata task:` line may still make an item of its own, whose delegate is told the cited refs are context.
		if (!task) return taskMarker(text) === undefined ? {} : contextOf("");
		// An agent of the holder's own group works an issue of the item instead.
		// A blocked item takes no one: its agent runs untracked and reports on it.
		if (!task.holder && shares?.(task.ref)) return task.status === "blocked" ? (plan.local ? {} : { blocked: { ref: task.ref } }) : { shares: task.ref, title: task.content, ...contextOf(task.ref) };
		if (sameCall?.has(task.ref)) throw new Refusal(TWICE("plan task", task.ref));
		if (taken.has(task.ref) || task.delegated) throw new Refusal(ALREADY("Plan task", task.ref, wording), undefined, undefined, task.ref);
		if (task.holder) throw new Refusal(`${heldMessage(task.ref, task.holder)}; ${wording.takeOverFirst.includes("<ref>") ? `if that session crashed or was killed, ${takeoverClause(wording.takeOverFirst, task.ref)}` : `take it over first (${wording.takeOverFirst})`}. Then spawn again.`, undefined, undefined, task.ref);
		if (task.status === "blocked") return plan.local ? {} : { blocked: { ref: task.ref } };
		return plan.local ? { wait: true, ...contextOf(task.ref) } : { ref: task.ref, title: task.content, ...contextOf(task.ref) };
	}
	// Items naming one ticket share its ref, so the delegated one is the item whose text the prompt quotes,
	// or the one item named (by title or by the ticket's ref).
	const item = named.find(t => text.toLowerCase().includes(t.content.toLowerCase())) ?? (named.length === 1 ? named[0] : undefined);
	// A ticket item's second agent of the holder's own group works an issue of the ticket, which closes only itself; a ticket outside the plan is not shared.
	if (taken.has(ticket) && !others[0] && item && shares?.(ticket)) return item.status === "blocked" ? { blocked: { ref: ticket } } : { shares: ticket, title: itemTitle(item), ...contextOf(ticket) };
	if (sameCall?.has(ticket)) throw new Refusal(TWICE("ticket", ticket));
	if (taken.has(ticket)) throw new Refusal(ALREADY("Ticket", ticket, wording), undefined, undefined, ticket);
	// The delegate closes the whole ticket, which would strand the lead's other open items on it.
	const siblings = plan.tasks.filter(t => t !== item && t.ticket === ticket && OPEN.has(t.status));
	if (siblings.length) throw new Refusal(`${spawn} would delegate ${ticket}, but other open plan items name it (${siblings.map(t => `"${t.content}"`).join(", ")}). A delegate closes its whole ticket. Delegate the ticket only when no other open item names it, or plan the work as child issues (${wording.planUnder(ticket)}) and delegate one of those.`);
	if (item?.status === "blocked") return { blocked: { ref: ticket } };
	return { ref: ticket, ticket: true, title: item && itemTitle(item), ...contextOf(ticket) };
}

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

// The plan item a spawn's text most resembles, for the lead's advice when the text named none: each eligible open item scores the words (lowercase letters and digits,
// three or more) of its title that the text has. The best wins only with at least two such words, at least two thirds of its title's (a long prompt shares a couple of words with
// any short title by chance, and a wrong item is worse than none), and a score strictly above every other item's.
// `ref` is the ticket for a ticket item, else the task's own; none for a local plan, whose items have no issue yet. Advice only: nothing is bound to it.
export function resemblingItem(tasks: readonly Task[], text: string, { skip, local }: { skip?: (t: Task) => boolean; local?: boolean } = {}): Resemblance | undefined {
	const have = wordsOf(text);
	let best: { task: Task; score: number; size: number } | undefined, runnerUp = 0;
	for (const task of tasks) {
		if (!OPEN.has(task.status) || skip?.(task)) continue;
		const title = wordsOf(itemTitle(task));
		const score = [...title].filter(word => have.has(word)).length;
		if (!best || score > best.score) { if (best) runnerUp = best.score; best = { task, score, size: title.size }; }
		else if (score > runnerUp) runnerUp = score;
	}
	if (!best || best.score < 2 || best.score * 3 < best.size * 2 || best.score <= runnerUp) return undefined;
	return { title: itemTitle(best.task), ...(local ? {} : { ref: best.task.ticket ?? best.task.ref }) };
}
export const resemblanceOpen = (tasks: readonly Task[], match: Resemblance): boolean =>
	tasks.some(t => OPEN.has(t.status) && (match.ref ? (t.ticket ?? t.ref) === match.ref : itemTitle(t) === match.title));

