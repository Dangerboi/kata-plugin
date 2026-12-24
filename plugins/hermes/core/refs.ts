// Generated from core/refs.ts; edit there.
// Kata's ref grammar: qualified refs, short ids, and the helpers every core module reads them with.
import { quoteIfNeeded } from "./shell-lex";

// One character of a Kata id: lowercase Crockford base32 (no i, l, o, u).
export const ID_CHAR = "[0-9a-hjkmnp-tv-z]";
// Kata's qualified ref `<project>#<short_id>`. In free text a project name is one token of letters, digits, underscores, dots and
// dashes. Kata allows any printable name: one this grammar cannot read is matched literally, by a reader that is given the names (`Names`).
// The lookarounds and the project token read Unicode letters and digits (a project name such as `café` is valid), so every
// RegExp built from these sources needs the `u` flag: without it `\p{L}` silently matches the text `p{L}`.
// The letter class covers scripts written with spaces between words (Latin, Greek, Cyrillic, Armenian, Georgian, Hebrew, Arabic,
// Hangul), digits and `_`; Han, kana, Thai, Devanagari and the like are boundaries, so a ref beside CJK or Thai text is still found.
// A combining mark extends the character before it, so one after a class letter stays in the word (NFD `u\u0308kata`) and one after
// any other character (a Thai word ending in a mark) is no part of the word. At most 8 marks count (the scan stays linear): a letter
// followed by 9 or more marks no longer extends the word.
const LETTERS = "\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Armenian}\\p{Script=Georgian}\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Hangul}\\p{N}_";
// What the ref grammar cannot read inside a project name.
export const UNREADABLE_IN_PROJECT = new RegExp(`[^${LETTERS}\\p{M}.-]+`, "gu");
const NOT_BEFORE = `(?<![${LETTERS}./#-]\\p{M}{0,8})`;
const NOT_AFTER = `(?![${LETTERS}\\p{M}-])`;
export const QUALIFIED_REF = `${NOT_BEFORE}[${LETTERS}]\\p{M}{0,8}(?:[${LETTERS}]\\p{M}{0,8}|[.-])*#${ID_CHAR}{4,26}${NOT_AFTER}`;
export const QUALIFIED_REF_ONLY = new RegExp(`^${QUALIFIED_REF}$`, "iu");
// An issue's short id on its own; a shell word that holds `$` or a glob is no ref.
export const SHORT_ID_ONLY = new RegExp(`^${ID_CHAR}{4,26}$`, "i");
// A ref that ends in an issue's full 26-character id, bare or after a project: a plan task's ref carries the short id, so Kata resolves this one.
export const FULL_ID_REF = new RegExp(`(?:^|#)${ID_CHAR}{26}$`, "i");

const readable = (name: string) => QUALIFIED_REF_ONLY.test(`${name}#0000`);
// Longest first, so a name that starts with another's wins.
const unreadable = (names: Iterable<string>) => [...names].filter(name => !readable(name)).sort((a, b) => b.length - a.length);

// Whether the whole of `value` is a qualified ref: the grammar's, or one of a project in `names`.
const AFTER_NAME = new RegExp(`^#${ID_CHAR}{4,26}$`, "iu");
export const isRefValue = (value: string, names: Iterable<string> = []): boolean => QUALIFIED_REF_ONLY.test(value) || [...names].some(name => value.startsWith(`${name}#`) && AFTER_NAME.test(value.slice(name.length)));

// The project names one core knows: `listed`, Kata's list as it last read it; `earlier`, also every name it listed this session or its plan holds.
export type Names = { listed: ReadonlySet<string>; earlier: ReadonlySet<string> };
export const NO_NAMES: Names = { listed: new Set(), earlier: new Set() };
// How far the names go: Kata's list, a list it could not give while it answers, or no Kata at all.
export type ListCheck = "read" | "failed" | "down";
// `refused`: the text is meant as this ticket and its project cannot be had; no issue is made for it.
// `unread`: Kata is down, so only a session-local plan may take the item; its replay reads it.
export type Reading = { ref: string; action: string; refused?: true; unread?: true };

const ITEM = new RegExp(`^([^\\n]*?)#(${ID_CHAR}{4,26}):\\s+(\\S[\\s\\S]*)$`, "u");
const TRACKER_PREFIX = /^(?:pr|gh|issue|pull|mr)$/i;
// Nothing but a name stands before the `#`: a few words and no sentence punctuation.
const certain = (name: string) => !!name && name === name.trim() && name.split(/\s+/).length <= 4 && !/[,;:!?()[\]{}<>"`*]|\.(?:\s|$)/.test(name);

// How a plan item's text reads: `<project>#<short_id>: <action>` names a ticket, anything else is a plain step. A listed project, or a
// name the ref grammar reads, is a ticket (Kata answers for it). `PR#1234` is a tracker's number unless a project has that name. Any
// other name Kata does not list is prose, except one that was a project before, or has the form of a ref with an id that is not all
// digits and cannot be checked; with Kata down no other name can be told. An item the plan holds keeps the reading it was saved with.
export function readItem(content: string, names: Names = NO_NAMES, check: ListCheck = "read"): Reading | undefined {
	const match = ITEM.exec(content.trim());
	if (!match) return undefined;
	const name = match[1]!, found = { ref: `${name}#${match[2]}`, action: match[3]! };
	if (names.listed.has(name) || (!TRACKER_PREFIX.test(name) && readable(name))) return found;
	if (check === "down") return { ...found, unread: true };
	const had = names.earlier.has(name);
	if (!had && !certain(name)) return undefined;
	// Never listed, an all-digit id is more likely a tracker's number than a ticket.
	const refused = had ? check === "failed" || !TRACKER_PREFIX.test(name) : check === "failed" && !/^\d+$/.test(match[2]!);
	return refused ? { ...found, refused: true } : undefined;
}
export function itemTicket(content: string, names?: Names): Reading | undefined {
	const reading = readItem(content, names);
	return reading?.refused || reading?.unread ? undefined : reading;
}

// The `<project>#<short_id>` an item's text starts with in the form of a ticket item, whatever its name.
const PREFIXED = new RegExp(`^([^\\n]*?#${ID_CHAR}{4,26}):\\s`, "u");
export const itemPrefix = (content: string): string | undefined => PREFIXED.exec(content.trim())?.[1];
// Whether only Kata's project list can tell that `name` is a project. One that ends in a space is prose (`See issue #4567`).
export const asksList = (name: string): boolean => name === name.trim() && (!readable(name) || TRACKER_PREFIX.test(name));
// What a ticket item says after its ref, whatever its project is called now.
export const ticketAction = (content: string): string => content.trim().replace(new RegExp(`^[^\\n]*?#${ID_CHAR}{4,26}:\\s+`, "u"), "");
// The shape of a qualified ref in Kata's own structured output, where no prose can look like one.
const STRUCTURED = new RegExp(`^[^\\n]+#${ID_CHAR}{4,26}$`, "iu");
export const isStructuredRef = (value: string): boolean => STRUCTURED.test(value);

// A ref or project name as one shell word; a `<placeholder>` stays as written.
export const shellRef = (ref: string) => quoteIfNeeded(ref, /^(?:<[\w-]+>|(?![#~-])[\p{L}\p{M}\p{N}_.#:-]+)$/u);

// A project name may hold `#`; a short id never does.
export const projectOf = (ref: string) => ref.includes("#") ? ref.slice(0, ref.lastIndexOf("#")) : ref;
export const shortIdOf = (ref: string) => ref.slice(ref.lastIndexOf("#") + 1);
export const isQualifiedRef = (ref: string) => ref.includes("#");
export const qualify = (ref: string, project?: string) => ref.includes("#") || !project ? ref : `${project}#${ref}`;
export const qualifiedRef = (issue: { qualified_id?: string; short_id: string }, parent: string) => issue.qualified_id || qualify(issue.short_id, projectOf(parent));

// A shell `kata close` names a bare short id.
export const sameRef = (a: string, b: string) => a.includes("#") && b.includes("#") ? a === b : shortIdOf(a) === shortIdOf(b);

export const hasRef = (ref: string, target: string) => ref === target || shortIdOf(ref) === target;

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const wholeRef = (id: string, flags = "") => new RegExp(`${NOT_BEFORE}${escapeRegExp(id)}${NOT_AFTER}`, flags.includes("u") ? flags : `${flags}u`);
// A short id written `#<id>` on its own; `<project>#<id>` and a URL's fragment are not it.
export const hashRef = (id: string) => new RegExp(`${NOT_BEFORE}#${escapeRegExp(id)}${NOT_AFTER}`, "u");

// The short id is the tail of the full 26-character id. The project text is matched literally, so a project name the ref grammar cannot read still counts. Match with the `i` and `u` flags.
export const issuePattern = (ref: string): string => {
	const at = ref.lastIndexOf("#"), short = ref.slice(at + 1);
	if (at < 0 || short.length > 26) return wholeRef(ref).source;
	return `${NOT_BEFORE}${escapeRegExp(ref.slice(0, at))}#(?:${ID_CHAR}{${26 - short.length}})?${escapeRegExp(short)}${NOT_AFTER}`;
};
// The match is case-insensitive, the project name included, so two projects that differ only in case are not told apart.
export const citesIssue = (text: string, ref: string): boolean => new RegExp(issuePattern(ref), "iu").test(text);

// Prose holds look-alikes (`README.md#tasks`), so with `projects` only refs of those projects count.
export function qualifiedRefs(text: string, projects?: ReadonlySet<string>): string[] {
	const spaced = unreadable(projects ?? []).map(escapeRegExp).join("|");
	const pattern = spaced ? `${NOT_BEFORE}(?:${spaced})#${ID_CHAR}{4,26}${NOT_AFTER}|${QUALIFIED_REF}` : QUALIFIED_REF;
	const refs = [...new Set([...text.matchAll(new RegExp(pattern, "gu"))].map(match => match[0]))];
	return projects ? refs.filter(ref => projects.has(projectOf(ref))) : refs;
}

export const handleSuffix = (handle: string) => handle.slice(handle.lastIndexOf(":") + 1);
/** What Kata's handle suffix is made of when `kata show` did not give the handle: the last 6 characters of the comment's uid. */
export const uidSuffix = (uid: string) => uid.toLowerCase().slice(-6);
/** Kata's handle of a comment, `<issue>:<suffix>` (`issue` as given, not shortened): its own suffix when `kata show` carried a handle (lengthened until unique in the project), else the uid's last 6 characters (an event carries no handle). */
export const commentHandle = (issue: string, uid: string, handle?: string) => `${issue}:${handle ? handleSuffix(handle) : uidSuffix(uid)}`;
