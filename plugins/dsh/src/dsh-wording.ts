import { closeCommand, RULES, wontfixCommand, type ToolWording } from "../core/wording";

// dsh's own `todo_write`: the whole list, items `{content, status}` with pending, in_progress and completed, and no other
// parameter. So the core's advice names Kata commands for what the tool cannot carry: a ref, a takeover, a drop.
const KEEP_OR_WONTFIX = "Keep the items in the list, or close their issues with kata close --wontfix and a reason first, then send the whole list again.";

export const WORDING: ToolWording = {
	tool: "todo_write",
	refresh: "Send the list with todo_write to refresh.",
	plan: "Send the list with todo_write.",
	planFirst: "Send the list with todo_write first.",
	leftOut: "Send the list again with these items in it; to drop one, close its issue as wontfix in your shell first.",
	retryTakeover: "ask the user to free the task's claim in Kata, then send the list again",
	takeOverFirst: "ask the user to free the task's claim in Kata",
	ownItem: `give this work its own item with a "Kata task: <title>" line`,
	// The lead's `kata claim` in its shell is not read as the plan parent here: KATA_REF names it.
	feedsClaims: false,
	planUnder: ticket => `start a dsh session with KATA_REF=${ticket}`,
	planIn: folder => `start the next dsh session in ${folder}`,
	// todo_write has no done, block or drop: an item is closed in the shell first, or kept in the list.
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then send the list with todo_write again.",
		unresolved: "Keep the item in the list or replace it with an open ticket of yours; close an existing issue with kata close --wontfix and a reason before rewording it.",
		reminderNext: "Continue working, keep the items in the list, close with kata close and evidence, or close with kata close --wontfix and a reason; record a wait with kata comment <ref> --body-stdin.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in the list and stop.",
		tasks: "todo_write items",
		nextCall: "todo_write call",
	},
};

// What todo_write does in Kata, which dsh's own description of the tool cannot say: the rules nothing refuses, and the commands the
// tool cannot carry. It goes into the system prompt with the Kata contract. A subagent's list plans under the issue it was assigned.
export const todoRules = (lead: boolean) => [
	lead
		? "Your todo_write list is mirrored into Kata: each item is a Kata issue under one parent issue. With no KATA_REF, that is the session's parent, or a new one the first list makes; when the session has KATA_REF (set in dsh's environment or by the plugin's `ref` option), KATA_REF wins and the list plans under that issue."
		: "Your todo_write list is mirrored into Kata: each item is a Kata issue under the issue you were assigned.",
	`- Close before completed: run ${closeCommand("<ref>")}, then send the item completed (refused while its issue is open).${lead ? " A subagent closes the item you delegated to it." : ""}`,
	`- To drop an item, run ${wontfixCommand("<ref>")}, then send the list without it.`,
	`- ${RULES.openPr("keep the item in_progress and its issue open")}`,
	`- ${RULES.contract("an item of your list", "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
	"- Ticket item: always start it with `<project>#<short_id>: <action>`; a bare id is plain text. It is completed once its ticket is closed.",
	...(lead ? [`- ${RULES.delegate({ list: "list", where: "the subagent's prompt", title: "text", agent: "subagent" })}`] : []),
	"- To record a wait, run `kata comment <ref> --body-stdin <<'EOF'`, then what you wait for, then a line holding only `EOF`; leave the item as it is.",
	RULES.refusal,
].join("\n");
