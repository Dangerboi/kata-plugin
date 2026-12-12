import { CLAIM_SHAPE, closeCommand, listRules, OWN_LIST_WORDING, RULES, wontfixCommand, type ToolWording } from "../core/wording";

// Antigravity's plan is a task.md checklist the lead edits as a file: a line is `[ ]`, `[/]` or `[x]`, and there is no done, drop, block
// or ref operation. So the core's advice names Kata commands for what a file cannot carry: a close, a wontfix, a wait.
const KEEP_OR_WONTFIX = `Keep them in task.md, or close each with \`${wontfixCommand("<ref>")}\` first, then write task.md again.`;

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "task.md",
	refresh: "Read task.md again.",
	plan: "Write the plan as a task.md checklist.",
	planFirst: "Write the task.md checklist first.",
	list: "the task.md checklist",
	leftOut: KEEP_OR_WONTFIX,
	retryTakeover: "ask the user to take the issue over, then write task.md again",
	takeOverFirst: "ask the user to take the issue over before delegating it",
	bind: ref => `the bare \`kata claim ${ref}\``,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then mark the task.md item [x] again.",
		unresolved: `Keep the item in task.md or replace it with an open ticket of yours; close an existing issue with \`${wontfixCommand("<ref>")}\` before rewording it.`,
		reminderNext: `Continue working, keep the items in task.md, close with ${closeCommand("<ref>")}, or close with \`${wontfixCommand("<ref>")}\`. To record a wait, comment on the issue with kata comment <ref> --body-stdin.`,
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in task.md unticked and stop.",
		tasks: "task.md items",
		nextCall: "task.md write",
	},
	// What task.md does in Kata, which agy cannot say itself: the rules nothing refuses and the commands a file cannot carry. It is injected
	// once per conversation, to the lead only: a subagent's own task.md is not mirrored, and its assignment says what it needs.
	todoRules: lead => listRules({
		list: "task.md checklist", item: "task", done: "done", tick: "mark its task.md item [x]",
		hold: "leave the task and its issue open",
		drop: `Remove an item from task.md only once its issue is closed: run \`${wontfixCommand("<ref>")}\` for one you drop; a ticket item only gets a comment.`,
		parent: `before the first task.md, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`,
		delegate: () => RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" }),
	}, lead),
};
