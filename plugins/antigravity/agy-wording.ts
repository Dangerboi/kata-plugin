import { CLAIM_SHAPE, closeCommand, NATIVE_WORDING, RULES, type ToolWording } from "./core/wording";

// Antigravity's plan is a task.md checklist the lead edits as a file: a line is `[ ]`, `[/]` or `[x]`, and there is no done, drop, block
// or ref operation. So the core's advice names Kata commands for what a file cannot carry: a close, a wontfix, a wait.
const WONTFIX = "kata close <ref> --wontfix --message '<why>'";
const KEEP_OR_WONTFIX = `Keep them in task.md, or close each with \`${WONTFIX}\` first, then write task.md again.`;

export const WORDING: ToolWording = {
	...NATIVE_WORDING,
	tool: "task.md",
	refresh: "Read task.md again.",
	plan: "Write the plan as a task.md checklist.",
	planFirst: "Write the task.md checklist first.",
	list: "the task.md checklist",
	leftOut: "Keep them in task.md, or close each with kata close first, then write task.md again.",
	retryTakeover: "ask the user to take the issue over, then write task.md again",
	takeOverFirst: "ask the user to take the issue over before delegating it",
	bind: ref => `the bare \`kata claim ${ref}\``,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then mark the task.md item [x] again.",
		unresolved: `Keep the item in task.md or replace it with an open ticket of yours; close an existing issue with \`${WONTFIX}\` before rewording it.`,
		reminderNext: `Continue working, keep the items in task.md, close with ${closeCommand("<ref>")}, or close with \`${WONTFIX}\`. To record a wait, comment on the issue with kata comment <ref> --body-stdin.`,
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in task.md unticked and stop.",
		tasks: "task.md items",
		nextCall: "task.md write",
	},
};

// What task.md does in Kata, which agy cannot say itself: the rules nothing refuses and the commands a file cannot carry. It is injected once
// per conversation. A subagent's task.md is not mirrored: it gets the rules of a delegate.
export const todoRules = (lead: boolean) => [
	"Your task.md checklist is mirrored into Kata: each task is a Kata issue under one parent issue.",
	`- Close before done: run ${closeCommand("<ref>")}, then mark its task.md item [x] (refused while the task is open in Kata). A subagent closes the task you delegated to it. An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${lead ? `is different: mark an earlier item [x] once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.` : "works the same for the ticket you were assigned: its last open item needs the ticket closed first. For another ticket, mark the item [x] once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report."}`,
	`- ${RULES.openPr("leave the task and its issue open")}`,
	`- Remove an item from task.md only once its issue is closed: run \`${WONTFIX}\` for one you drop; a ticket item only gets a comment.`,
	`- ${RULES.contract("a task", "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
	...(lead ? [`- Plan parent: ${RULES.parent(`before the first task.md, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`)}`] : []),
	`- ${RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" })}`,
	"- There is no blocked status. To record a wait, run `kata comment <ref> --body-stdin <<'EOF'`, then what you wait for, then a line holding only `EOF`; leave the task as it is.",
	RULES.refusal,
].join("\n");
