// Generated from core/delegate-text.ts; edit there.
import { clip } from "./model";
import { escapeRegExp } from "./refs";

// The words a delegate's lifecycle reads and writes: what a lead puts in a spawn's text, what a hand back leaves on the issue, the assignment line.

// The `work.attention` values Kata accepts on a write; an older Kata stored any string.
export const ATTENTION_VALUES: readonly string[] = ["ok", "needs-human", "stuck"];

// What a delegate is told about an issue whose report lists work that remains: it is the lead's to close once that work is done. Instruction only; the plugin never reopens a closed issue.
export const REMAINING_LEAVES_OPEN = "If your report lists work that remains, leave the issue open for the lead.";

// The heading of the comment the plugin posts with a delegate's report for it, and the test of a body for it.
export const REPORT_HEADING = "Report from subagent";
export const isReport = (body: string | undefined) => (body ?? "").startsWith(REPORT_HEADING);

// The plugin's note that a delegate exited without closing its issue; it carries no teammate, so the body is how it is told from a user's own reply.
export const exitNoteBody = (name: string, outcome: string) => `Subagent ${name} ${outcome} without closing its Kata issue. Review the work and supply evidence before closing.`;
export const isExitNote = (body: string) => /^Subagent .+ without closing its Kata issue\. Review the work/.test(body);

// What a lead writes in a delegate's task text to close the issue itself: the delegate then exits with it open and hands it back quietly.
// The phrase is refused by a negation (`not`, `never`, `cannot`, a word ending in `n't`) directly before it, with only spaces, tabs, emphasis marks, backticks,
// quotes, an opening bracket, an optional `to` and an optional `ever` (in either order) between. A comma, colon or dash may sit only between the negation and `ever`
// ("Never, ever leave"). Any other word, a line break, or punctuation right before the phrase ends the negation, so "Do not merge it, leave…",
// "Don't forget to leave…" and "If not, leave…" still ask. "every", "any" and "all (of) (the)" count like "the", and the plural like the singular. A refusal wins over a request (see the spawn checks in delegates.ts).
export const LEAVE_OPEN = "leave the Kata issue open";
const PHRASE = escapeRegExp(LEAVE_OPEN).replace("the Kata issue", "(?:the|every|any|all(?: of)?(?: the)?) Kata issues?").replace(/ /g, "\\s+"), SOFT = "[ \\t*_~`\"'\u201c\u201d\u2018\u2019\u00ab\u00bb(\\[{<]+", HARD = "[ \\t*_~`\"'\u201c\u201d\u2018\u2019\u00ab\u00bb(\\[{<,:\\-\u2013\u2014]+";
const NEGATION = `(?:\\b\\w*n['\u2019]t|\\bnot|\\bnever|\\bcannot)(?:(?:${HARD}ever[)\\]}>]*)?(?:${SOFT}to)?|${SOFT}to${SOFT}ever[)\\]}>]*)${SOFT}`;
// The phrase asks only as an instruction: not as `if`, `when`, `unless` or `should` with a subject (`if you leave…`, `if you need to leave…`), and not in a sentence that ends in a question mark.
const CONDITION = `\\b(?:if|when|unless|should)[ \\t]+(?:you|we|they)(?:[ \\t]+(?:do|must|(?:need|have|want)[ \\t]+to))?${SOFT}`;
const QUESTION = "(?=(?:[^.!?\\n]|[.!?](?![\\s\"')\\]]|$))*\\?(?:[\\s\"')\\]]|$))";
const LEAVE_OPEN_ASKED = new RegExp(`(?<!${NEGATION})(?<!${CONDITION})${PHRASE}(?!${QUESTION})`, "i"), LEAVE_OPEN_REFUSED = new RegExp(`(?<=${NEGATION})${PHRASE}`, "i");
export const asksLeaveOpen = (text: string) => LEAVE_OPEN_ASKED.test(text);
export const refusesLeaveOpen = (text: string) => LEAVE_OPEN_REFUSED.test(text);
// The two sentences a hand-back leaves on an issue the delegate did not close: `work.attention_msg` beside needs-human, and the `kata notify` to the lead.
// A later close finds what the plugin wrote by matching them, so each matcher is built from its sentence.
// The name is cut so the whole sentence stays inside LIMITS.attentionMessage: a message cut there would no longer match, and a later close would not recognise it.
const NAME_CAP = 200;
export const handBackAttention = (name: string, exited: string) => `Subagent ${clip(name, NAME_CAP)} ${exited} without closing its issue; review its report and verification.`;
export const handBackNotice = (name: string, exited: string, ref: string) => `Subagent ${name} ${exited} without closing ${ref}; review it, then close or reassign it.`;
// The `kata notify` to the lead when a delegate finished and left the issue for the lead to close: nothing went wrong, so no attention flag goes with it.
export const leftOpenNotice = (name: string, exited: string, ref: string) => `Subagent ${name} ${exited} its work on ${ref} and left it open for you; check the work, then close it.`;
const sentenceMatcher = (build: (name: string, exited: string, ref: string) => string) => {
	const text = escapeRegExp(build("\u0001n", "\u0001e", "\u0001r"));
	return new RegExp(`^${text.replace("\u0001n", "(.+)").replace("\u0001e", "\\w+").replace("\u0001r", "\\S+")}$`);
};
const HAND_BACK_ATTENTION = sentenceMatcher(handBackAttention), HAND_BACK_NOTICE = sentenceMatcher(handBackNotice), LEFT_OPEN_NOTICE = sentenceMatcher(leftOpenNotice);
export const isHandBackAttention = (text: unknown) => typeof text === "string" && HAND_BACK_ATTENTION.test(text);
export const handedBackBy = (text: unknown) => typeof text === "string" ? HAND_BACK_ATTENTION.exec(text)?.[1] : undefined;
export const isHandBackNotice = (text: unknown) => typeof text === "string" && (HAND_BACK_NOTICE.test(text) || LEFT_OPEN_NOTICE.test(text));
// Told to a delegate that runs a close of the issue its lead closes. The whole command is refused, so the rest of it is to be sent again.
export const leadClosesLine = (ref: string) => `Kata: ${ref} is the lead's to close, so nothing of this call ran. Comment your report on it (what changed, the commit, the tests, what remains), leave it open and finish. Send again whatever else the call held, without the close.`;
// The `stuck` messages the plugin leaves on a Workflow agent's item (see core/workflow-runs.ts).
const STRANDED = "'s item has open child issues no agent of its run closes (";
export const isStrandedAttention = (text: unknown) => typeof text === "string" && text.includes(STRANDED);
export const strandedAttention = (name: string, refs: readonly string[]) => `${name}${STRANDED}${refs.join(", ")}), so the plugin did not close it.`;
export const failedRunAttention = (name: string, reason: string) => `${name} failed: ${reason}`;
export const endedRunAttention = (name: string) => `${name} ended with the session`;
export const stoppedRunAttention = (name: string, reason?: string) => `${name} was stopped${reason ? `: ${reason}` : ""}`;
// Whether the plugin wrote this flag message itself: a hand back's sentence or one of those above. A run's sentences read like anyone's words, so they are
// recognised only with the name of the agent they are about. The stranded one is matched by its start: its list of refs may be cut.
export function isPluginAttention(text: unknown, name?: string): boolean {
	if (typeof text !== "string") return false;
	if (isHandBackAttention(text) || text.includes(STRANDED)) return true;
	return !!name && (text === endedRunAttention(name) || text === stoppedRunAttention(name) || text.startsWith(`${stoppedRunAttention(name)}: `) || text.startsWith(failedRunAttention(name, "")));
}

// A handle of a comment as Kata prints it: `c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`. The suffix is six or more characters (Kata starts at 6 and lengthens a handle until it is unique in the project) of Kata's
// id alphabet (Crockford base32, lowercase: no i, l, o or u; the tail of the comment's ULID) and an issue is four or more of them, so an evidence form
// (`commit:abc1234`, `sha256:e3b0c44298fc1c`, `head:a1b2c3d`, `attachment:01hx7k9m2q`, `test:vitest`) and a status word are not read as one; the evidence kinds
// that are themselves spelled in the alphabet are named. Neither end touches a word character, a path or URL separator, or a `#`.
const HANDLE = /(?<![\w/.:#@-])(?:[\w.-]+#)?(?:c|(?!(?:test|docbank|sha256|head|attachment):)[0-9a-hjkmnp-tv-z]{4,}):[0-9a-hjkmnp-tv-z]{6,}(?![\w-])/;
export const namesHandle = (text: string | undefined) => !!text && HANDLE.test(text);
// Told to a delegate whose task names a comment handle: answer it with a typed reply, which links the two and notifies its author.
export const HANDLE_REPLY = "Your task names a comment. Answer it with a typed reply on your own issue (comment <your ref> --confirm|--refute <handle> --body-stdin, with at least 40 characters of evidence; --supersede <handle> replaces it) instead of a plain comment. A bare c:<suffix> reads only on its own issue: qualify it with that issue as <issue>:<suffix>.";

export const assignmentText = (ref: string, teammate: string) => `Your Kata issue is ${ref}; your teammate is ${teammate}.`;
export function parseAssignment(text: string): { ref: string; teammate: string } | undefined {
	const match = /Your Kata issue is ([^;\s]+); your teammate is (\S+?)\.(?:\s|$)/.exec(text);
	return match ? { ref: match[1], teammate: match[2] } : undefined;
}

// A `Kata: untracked` line in a spawn's text: the agent is left out of tracking.
export const untrackedMarker = (text: string): boolean => /^[ \t]*Kata: untracked[ \t]*\r?$/m.test(text);

// The title a spawn's text asks to be made a plan item and worked: its `Kata task: <title>` line.
const TASK_LINE = /^[ \t]*Kata task:[ \t]*(\S[^\r\n]*?)[ \t]*\r?$/m;
export function taskMarker(text: string): string | undefined {
	return TASK_LINE.exec(text)?.[1];
}
export const taskMarkers = (text: string): string[] => [...text.matchAll(new RegExp(TASK_LINE, "gm"))].map(match => match[1]);
