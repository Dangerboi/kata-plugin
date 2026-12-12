import { listRules, OWN_LIST_WORDING, RULES, wontfixCommand, type ToolWording } from "../core/wording";

// dsh's own `todo_write`: the whole list, items `{content, status}` with pending, in_progress and completed, and no other
// parameter. So the core's advice names Kata commands for what the tool cannot carry: a ref, a takeover, a drop.
const KEEP_OR_WONTFIX = `Keep the items in the list, or close their issues with ${wontfixCommand("<ref>")} first, then send the whole list again.`;

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "todo_write",
	refresh: "Send the list with todo_write to refresh.",
	plan: "Send the list with todo_write.",
	planFirst: "Send the list with todo_write first.",
	leftOut: "Send the list again with these items in it; to drop one, close its issue as wontfix in your shell first.",
	retryTakeover: "ask the user to free the task's claim in Kata, then send the list again",
	takeOverFirst: "ask the user to free the task's claim in Kata",
	list: "the todo_write list",
	// The lead's `kata claim` in its shell is not read as the plan parent here: KATA_REF names it.
	feedsClaims: false,
	planUnder: ticket => `start a dsh session with KATA_REF=${ticket}`,
	planIn: folder => `start the next dsh session in ${folder}`,
	// todo_write has no done, block or drop: an item is closed in the shell first, or kept in the list.
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then send the list with todo_write again.",
		unresolved: `Keep the item in the list or replace it with an open ticket of yours; close an existing issue with ${wontfixCommand("<ref>")} before rewording it.`,
		reminderNext: `Continue working, keep the items in the list, close with kata close and evidence, or close with ${wontfixCommand("<ref>")}; record a wait with kata comment <ref> --body-stdin.`,
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in the list and stop.",
		tasks: "todo_write items",
		nextCall: "todo_write call",
	},
	// What todo_write does in Kata, which dsh's own description of the tool cannot say: the rules nothing refuses, and the commands the
	// tool cannot carry. It goes into the system prompt with the Kata contract. A subagent's list plans under the issue it was assigned.
	todoRules: lead => listRules({
		list: "todo_write list", item: "item", done: "completed", tick: "send the item completed",
		intro: lead => lead
			? "Your todo_write list is mirrored into Kata: each item is a Kata issue under one parent issue. With no KATA_REF, that is the session's parent, or a new one the first list makes; when the session has KATA_REF (set in dsh's environment or by the plugin's `ref` option), KATA_REF wins and the list plans under that issue."
			: "Your todo_write list is mirrored into Kata: each item is a Kata issue under the issue you were assigned.",
		// dsh's list carries no evidence: a ticket item is completed once its ticket is closed.
		ticket: () => "is completed once its ticket is closed.",
		hold: "keep the item in_progress and its issue open",
		drop: `To drop an item, run ${wontfixCommand("<ref>")}, then send the list without it.`,
		delegate: lead => lead ? RULES.delegate({ list: "list", where: "the subagent's prompt", title: "text", agent: "subagent" }) : undefined,
	}, lead),
};
