import { CLAIM_SHAPE, closeCommand, NATIVE_WORDING, RULES, type ToolWording } from "../core/wording";

// Hermes's plan is its own `todo_list` tool: items `{id, content, status, parent?}` with pending, in_progress, completed and cancelled,
// written whole or merged by id. It has no ref, block or evidence, so the core's advice names Kata commands for a close and a wait,
// and `cancelled` for a drop (the mirror closes a cancelled item as wontfix).
const KEEP_OR_CANCEL = "Keep them in the todo_list, or mark each cancelled (it closes as wontfix), then write the todo_list again.";

export const WORDING: ToolWording = {
	...NATIVE_WORDING,
	tool: "todo_list",
	refresh: "Call todo_list with no todos to read the list.",
	plan: "Write the plan with todo_list.",
	planFirst: "Write the todo_list first.",
	list: "the todo_list",
	leftOut: KEEP_OR_CANCEL,
	retryTakeover: "ask the user to take the issue over, then write the todo_list again",
	takeOverFirst: "ask the user to take the issue over before delegating it",
	bind: ref => `the bare \`kata claim ${ref}\``,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		dropFirst: KEEP_OR_CANCEL,
		appendFirst: KEEP_OR_CANCEL,
		doneAgain: "Then mark the item completed again.",
		unresolved: "Keep the item in the todo_list or replace it with an open ticket of yours; mark an item cancelled before rewording it into another issue.",
		reminderNext: `Continue working, keep the items in the todo_list, close with ${closeCommand("<ref>")}, or mark an item cancelled. To record a wait, comment on the issue with kata comment <ref> --body-stdin.`,
		reminderStop: "If the user asked you to stop or pause, keep the remaining items pending and stop.",
		tasks: "todo_list items",
		nextCall: "todo_list call",
	},
};

// What todo_list does in Kata, which Hermes's own description of the tool cannot say: the rules nothing refuses and the commands the tool
// cannot carry. It goes to the lead's prompt once; a subagent's assignment says what it needs.
export const todoRules = () => [
	"Your todo_list is mirrored into Kata: each item that no other item names as its parent is a Kata issue under one parent issue; an item other items name as parent is a phase heading, not an issue, so give subtasks to a heading item, never to an open task.",
	`- Close before done: run ${closeCommand("<ref>")}, then mark its item completed (refused while the task is open in Kata). A subagent closes the task you delegated to it, even though delegate_task says children cannot close tracked work. An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and is different: mark an earlier item completed once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}: close the ticket with evidence before marking its last item completed.`,
	`- ${RULES.openPr("leave the task and its issue open")}`,
	"- Mark an item cancelled to drop it: cancelled closes the issue as wontfix; a ticket item only gets a comment. Removing an item from the todo_list is refused while its issue is open.",
	`- ${RULES.contract("a task", "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
	`- Plan parent: ${RULES.parent(`before the first todo_list, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`)}`,
	`- ${RULES.delegate({ list: "todo_list", where: "the delegate_task goal", title: "content", agent: "subagent" })}`,
	"- There is no blocked status. To record a wait, run `kata comment <ref> --body-stdin <<'EOF'`, then what you wait for, then a line holding only `EOF`; leave the item as it is.",
	RULES.refusal,
].join("\n");
