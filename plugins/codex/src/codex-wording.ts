import { CLAIM_SHAPE, closeCommand, NATIVE_WORDING, RULES, type ToolWording } from "../core/wording";

// Codex's own `update_plan`: the whole list, items `{step, status}` with pending, in_progress and completed, and no other
// parameter. So the core's advice names Kata commands for what the tool cannot carry: a close, a drop, a takeover.
const KEEP_OR_WONTFIX = "Keep the steps in the list, or close their issues with kata close --wontfix and a reason. Rewording a step means closing the old issue as wontfix.";

export const WORDING: ToolWording = {
	...NATIVE_WORDING,
	tool: "update_plan",
	plan: "Use update_plan.",
	planFirst: "Call update_plan first.",
	list: "Codex's update_plan list",
	refresh: "Send the whole update_plan list again to refresh.",
	leftOut: "Resend the complete update_plan list with omitted work restored.",
	retryTakeover: "ask the user to take over the issue, then resend the update_plan list",
	takeOverFirst: "ask the user to take over the issue before delegating it",
	planUnder: ticket => `create each one with kata create --parent ${ticket}`,
	bind: ref => `the bare kata claim ${ref}`,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then call update_plan again.",
		unresolved: "Keep the step in the list or replace it with an open ticket of yours; close an existing issue with kata close --wontfix and a reason before rewording it.",
		reminderNext: "Continue working, keep the steps in the list, close with kata close and evidence, or close with kata close --wontfix and a reason.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining steps in the list and stop.",
		tasks: "plan steps",
		nextCall: "update_plan call",
	},
};

// Codex encrypts the spawn's message, so only its task_name can name a plan item, or name a new one.
const DELEGATE = "- Delegate: put the work in the list and set the spawn's `task_name` to its item's ref with every character other than a lowercase letter or digit written as `_` (`kata-plugin#ab12` becomes `kata_plugin_ab12`). Any other `task_name` becomes a new plan item of that name for the subagent. The spawn's message is encrypted and never read.";

// What update_plan does in Kata, which Codex's own description of the tool cannot say: the rules nothing refuses, and the commands the
// tool cannot carry (it has no done, drop or ref). It goes into the prompt after Kata's contract. A subagent's list is the lead's: it has none.
export const todoRules = (lead: boolean) => [
	"Your update_plan list is mirrored into Kata: each step is a Kata issue under one parent issue.",
	`- Close before completed: run ${closeCommand("<ref>")}, then send the step completed (refused while its issue is open in Kata). A subagent closes the step you delegated to it. A step for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${lead ? `is different: mark it completed once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.` : "works the same for the ticket you were assigned: its last open step needs the ticket closed first. For another ticket, mark the step completed once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report."}`,
	`- ${RULES.openPr("leave the step and its issue open")}`,
	"- Remove a step from update_plan only after closing its issue as wontfix with kata close; a ticket step only gets a comment.",
	`- ${RULES.contract("a step", "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
	...(lead ? [`- Plan parent: ${RULES.parent(`before the first update_plan, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`)}`] : []),
	DELEGATE,
	"- There is no blocked status. To record a wait, run `kata comment <ref> --body-stdin <<'EOF'`, then what you wait for, then a line holding only `EOF`; leave the step as it is.",
	RULES.refusal,
].join("\n");
