import { CLAIM_SHAPE, closeCommand, listRules, OWN_LIST_WORDING, prException, RULES, wontfixCommand, type ToolWording } from "../core/wording";
import { shellRef } from "../core/refs";

// A task.md line is `[ ]`, `[/]` or `[x]`, with no done, drop, block or ref operation, so the advice names Kata commands for a close, a wontfix, a wait.
const KEEP_OR_WONTFIX = `Keep them in task.md, or close each with \`${wontfixCommand("<ref>")}\` first, then write task.md again.`;

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "task.md",
	refresh: "Read task.md again.",
	plan: "Write the plan as a task.md checklist.",
	planFirst: "Write the task.md checklist first.",
	list: "the task.md checklist",
	leftOut: KEEP_OR_WONTFIX,
	retryTakeover: "ask the user to run `kata meta unset <ref> todo.session`, then write task.md again",
	takeOverFirst: "ask the user to run `kata meta unset <ref> todo.session`, then write task.md again",
	bind: ref => `the bare \`kata claim ${shellRef(ref)}\``,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		prException: prException("item", "mark its task.md item [x]"),
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then mark the task.md item [x] again.",
		unresolved: "Keep or reword the item in task.md, or name an open ticket of yours in it.",
		closeFirst: `This item has its own issue: close it with \`${wontfixCommand("<ref>")}\` before rewording it.`,
		reminderNext: `Continue working, keep the items in task.md, close with ${closeCommand("<ref>")}, or close with \`${wontfixCommand("<ref>")}\`. To record a wait, comment on the issue with kata comment <ref> --body-stdin.`,
		reminderTicket: "Ticket action: finish it and mark its task.md item [x]; the ticket stays open for its review, so do not close it.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in task.md unticked and stop.",
		tasks: "task.md items",
		nextCall: "task.md write",
	},
	// Injected once per conversation, to the lead only: a subagent's own task.md is not mirrored.
	todoRules: lead => listRules({
		list: "task.md checklist", item: "task", done: "done", tick: "mark its task.md item [x]",
		hold: "leave the task and its issue open", holdNote: lead => lead ? " With work.pr_url set, a regular task may be ticked; it stays open until the PR merges; close it then." : "",
		drop: `Remove an item from task.md only once its issue is closed: run \`${wontfixCommand("<ref>")}\` for one you drop; a ticket item only gets a comment.`,
		parent: `before the first task.md, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`,
		delegate: () => RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" }),
	}, lead),
};
