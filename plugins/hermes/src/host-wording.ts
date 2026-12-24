import { CLAIM_SHAPE, closeCommand, listRules, OWN_LIST_WORDING, prException, RULES, type ToolWording } from "../core/wording";
import { shellRef } from "../core/refs";

// Hermes's plan is its own `todo_list` tool: items `{id, content, status, parent?}` (pending, in_progress, completed, cancelled), written whole or merged by id.
// It has no ref, block or evidence, so the advice names Kata commands for a close and a wait, and `cancelled` for a drop (closed as wontfix).
const KEEP_OR_CANCEL = "Keep them in the todo_list, or mark each cancelled (it closes as wontfix), then write the todo_list again.";

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "todo_list",
	refresh: "Call todo_list with no todos to read the list.",
	plan: "Write the plan with todo_list.",
	planFirst: "Write the todo_list first.",
	list: "the todo_list",
	leftOut: KEEP_OR_CANCEL,
	retryTakeover: "ask the user to run `kata meta unset <ref> todo.session`, then write the todo_list again",
	takeOverFirst: "ask the user to run `kata meta unset <ref> todo.session`, then write the todo_list again",
	bind: ref => `the bare \`kata claim ${shellRef(ref)}\``,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		prException: prException("item", "mark the item completed"),
		dropFirst: KEEP_OR_CANCEL,
		appendFirst: KEEP_OR_CANCEL,
		doneAgain: "Then mark the item completed again.",
		unresolved: "Keep or reword the item in the todo_list, or name an open ticket of yours in it.",
		closeFirst: "This item has its own issue: mark it cancelled before rewording it into another one.",
		reminderNext: `Continue working, keep the items in the todo_list, close with ${closeCommand("<ref>")}, or mark an item cancelled. To record a wait, comment on the issue with kata comment <ref> --body-stdin.`,
		reminderTicket: "Ticket action: finish it and mark its item completed; the ticket stays open for its review, so do not close it.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining items pending and stop.",
		tasks: "todo_list items",
		nextCall: "todo_list call",
		dropAgain: "send it pending, then cancelled",
	},
	// What todo_list does in Kata, which Hermes's own description of the tool cannot say: the rules nothing refuses and the commands the tool
	// cannot carry. It goes to the lead's prompt once; a subagent's assignment says what it needs.
	todoRules: lead => listRules({
		list: "todo_list", item: "item", done: "completed", tick: "mark its item completed",
		intro: () => "Your todo_list is mirrored into Kata: each item that no other item names as its parent is a Kata issue under one parent issue; an item other items name as parent is a phase heading, not an issue, so give subtasks to a heading item, never to an open task.",
		delegateNote: ", even though delegate_task says children cannot close tracked work",
		hold: "leave the task and its issue open", holdNote: lead => lead ? " With work.pr_url set, a regular item may be marked completed; it stays open until the PR merges; close it then." : "",
		drop: "Mark an item cancelled to drop it: cancelled closes the issue as wontfix; a ticket item only gets a comment. Removing an item from the todo_list is refused while its issue is open.",
		parent: `before the first todo_list, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`,
		delegate: () => RULES.delegate({ list: "todo_list", where: "the delegate_task goal", title: "content", agent: "subagent" }),
	}, lead),
};
