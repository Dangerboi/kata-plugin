import { CLAIM_SHAPE, listRules, OWN_LIST_WORDING, wontfixCommand, type ToolWording } from "../core/wording";

// Codex's own `update_plan`: the whole list, items `{step, status}` with pending, in_progress and completed, and no other
// parameter. So the core's advice names Kata commands for what the tool cannot carry: a close, a drop, a takeover.
const KEEP_OR_WONTFIX = `Keep the steps in the list, or close their issues with ${wontfixCommand("<ref>")} first. Rewording a step means closing the old issue as wontfix.`;

// Codex encrypts the spawn's message, so only its task_name can name a plan item, or name a new one.
const DELEGATE = "Delegate: put the work in the list and set the spawn's `task_name` to its item's ref with every character other than a lowercase letter or digit written as `_` (`kata-plugin#ab12` becomes `kata_plugin_ab12`). Any other `task_name` becomes a new plan item of that name for the subagent. The spawn's message is encrypted and never read.";

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	ownItem: undefined,
	tool: "update_plan",
	plan: "Use update_plan.",
	planFirst: "Call update_plan first.",
	list: "Codex's update_plan list",
	refresh: "Send the whole update_plan list again to refresh.",
	leftOut: "Resend the complete update_plan list with omitted work restored.",
	retryTakeover: "ask the user to take over the issue, then resend the update_plan list",
	takeOverFirst: "ask the user to take over the issue before delegating it",
	bind: ref => `the bare kata claim ${ref}`,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then call update_plan again.",
		unresolved: `Keep the step in the list or replace it with an open ticket of yours; close an existing issue with ${wontfixCommand("<ref>")} before rewording it.`,
		reminderNext: `Continue working, keep the steps in the list, close with kata close and evidence, or close with ${wontfixCommand("<ref>")}.`,
		reminderStop: "If the user asked you to stop or pause, keep the remaining steps in the list and stop.",
		tasks: "plan steps",
		nextCall: "update_plan call",
	},
	// What update_plan does in Kata, which Codex's own description of the tool cannot say: the rules nothing refuses, and the commands the
	// tool cannot carry (it has no done, drop or ref). It goes into the prompt after Kata's contract. A subagent's list is the lead's: it has none.
	todoRules: lead => listRules({
		list: "update_plan list", item: "step", done: "completed", tick: "send the step completed",
		hold: "leave the step and its issue open",
		drop: `Remove a step from update_plan only after closing its issue as wontfix (${wontfixCommand("<ref>")}); a ticket step only gets a comment.`,
		parent: `before the first update_plan, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`,
		delegate: () => DELEGATE,
	}, lead),
};
