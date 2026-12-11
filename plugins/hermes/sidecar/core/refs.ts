// Generated from core/refs.ts; edit there.
// Kata's ref grammar: qualified refs, short ids, and the helpers every core module reads them with.

// One character of a Kata id: lowercase Crockford base32 (no i, l, o, u).
export const ID_CHAR = "[0-9a-hjkmnp-tv-z]";
// Kata's qualified ref `<project>#<short_id>`. A short_id is 4 to 26 id
// characters; a project name is one token of letters, digits, underscores, dots and
// dashes (Kata allows more, but a token that can be told apart in prose
// needs no spaces). The source is anchored by lookarounds only, so the one
// source parses a strict prefix (`itemTicket`) and scans text for
// whole-token refs (`qualifiedRefs`).
// The lookarounds and the project token read Unicode letters and digits (a project name such as `café` is valid), so every
// RegExp built from these sources needs the `u` flag: without it `\p{L}` silently matches the text `p{L}`.
// The letter class covers scripts written with spaces between words (Latin, Greek, Cyrillic, Armenian, Georgian, Hebrew, Arabic,
// Hangul), digits and `_`; Han, kana, Thai, Devanagari and the like are boundaries, so a ref beside CJK or Thai text is still found.
// A combining mark extends the character before it, so one after a class letter stays in the word (NFD `u\u0308kata`) and one after
// any other character (a Thai word ending in a mark) is no part of the word. At most 8 marks count (the scan stays linear): a letter
// followed by 9 or more marks no longer extends the word.
const LETTERS = "\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Armenian}\\p{Script=Georgian}\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Hangul}\\p{N}_";
const NOT_BEFORE = `(?<![${LETTERS}./#-]\\p{M}{0,8})`;
const NOT_AFTER = `(?![${LETTERS}\\p{M}-])`;
export const QUALIFIED_REF = `${NOT_BEFORE}[${LETTERS}]\\p{M}{0,8}(?:[${LETTERS}]\\p{M}{0,8}|[.-])*#${ID_CHAR}{4,26}${NOT_AFTER}`;
export const QUALIFIED_REF_ONLY = new RegExp(`^${QUALIFIED_REF}$`, "iu");
// An issue's short id on its own; a shell word that holds `$` or a glob is no ref.
export const SHORT_ID_ONLY = new RegExp(`^${ID_CHAR}{4,26}$`, "i");
// A ref that ends in an issue's full 26-character id, bare or after a project: a plan task's ref carries the short id, so Kata resolves this one.
export const FULL_ID_REF = new RegExp(`(?:^|#)${ID_CHAR}{26}$`, "i");

export const projectOf = (ref: string) => ref.split("#")[0];
export const shortIdOf = (ref: string) => ref.slice(ref.lastIndexOf("#") + 1);
export const isQualifiedRef = (ref: string) => ref.includes("#");
export const qualify = (ref: string, project?: string) => ref.includes("#") || !project ? ref : `${project}#${ref}`;
export const qualifiedRef = (issue: { qualified_id?: string; short_id: string }, parent: string) => issue.qualified_id || qualify(issue.short_id, projectOf(parent));

// Whether two refs name one issue: exactly when both are qualified, else by short id (a shell `kata close` names a bare short id).
export const sameRef = (a: string, b: string) => a.includes("#") && b.includes("#") ? a === b : shortIdOf(a) === shortIdOf(b);

export const hasRef = (ref: string, target: string) => ref === target || shortIdOf(ref) === target;

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// `id` as a whole token: not inside a longer word, path, ref or hashline tag.
export const wholeRef = (id: string, flags = "") => new RegExp(`${NOT_BEFORE}${escapeRegExp(id)}${NOT_AFTER}`, flags.includes("u") ? flags : `${flags}u`);

// The pattern source for the issue `ref` as a whole token: itself, or with its full 26-character id (the short id is its tail). The project text is matched literally, so a project name the ref grammar cannot read still counts. Match it with the `i` and `u` flags.
export const issuePattern = (ref: string): string => {
	const at = ref.lastIndexOf("#"), short = ref.slice(at + 1);
	if (at < 0 || short.length > 26) return wholeRef(ref).source;
	return `${NOT_BEFORE}${escapeRegExp(ref.slice(0, at))}#(?:${ID_CHAR}{${26 - short.length}})?${escapeRegExp(short)}${NOT_AFTER}`;
};
// Whether the text cites the issue `ref` as a whole token, by `issuePattern`. The match is case-insensitive, the project name included, so two projects that differ only in case are not told apart.
export const citesIssue = (text: string, ref: string): boolean => new RegExp(issuePattern(ref), "iu").test(text);

// Distinct qualified refs in order of appearance. Prose holds look-alikes
// (`README.md#tasks`), so with `projects` only refs of those projects count.
export function qualifiedRefs(text: string, projects?: ReadonlySet<string>): string[] {
	const refs = [...new Set([...text.matchAll(new RegExp(QUALIFIED_REF, "gu"))].map(match => match[0]))];
	return projects ? refs.filter(ref => projects.has(projectOf(ref))) : refs;
}

/** The part of a comment handle after its last colon. */
export const handleSuffix = (handle: string) => handle.slice(handle.lastIndexOf(":") + 1);
/** What Kata's handle suffix is made of when `kata show` did not give the handle: the last 6 characters of the comment's uid. */
export const uidSuffix = (uid: string) => uid.toLowerCase().slice(-6);
/** Kata's handle of a comment, `<issue>:<suffix>` (`issue` as given, not shortened): its own suffix when `kata show` carried a handle (lengthened until unique in the project), else the uid's last 6 characters (an event carries no handle). */
export const commentHandle = (issue: string, uid: string, handle?: string) => `${issue}:${handle ? handleSuffix(handle) : uidSuffix(uid)}`;
