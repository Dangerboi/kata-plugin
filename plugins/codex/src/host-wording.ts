import { CLAIM_SHAPE, listRules, OWN_LIST_WORDING, prException, wontfixCommand, type ToolWording } from "../core/wording";
import { shellRef } from "../core/refs";

// `update_plan` takes the whole list, items `{step, status}`, and no other parameter, so the advice names Kata commands for a close, a drop, a takeover.
const KEEP_OR_WONTFIX = `Keep the steps in the list, or close their issues with ${wontfixCommand("<ref>")} first. Rewording a step means closing the old issue as wontfix.`;

// Codex encrypts the spawn's message, so only its task_name can name a plan item, or name a new one (`trackFree`: whether it does).
const delegate = (trackFree: boolean) => `Delegate: put the work in the list. If the spawn tool has \`task_name\`, set it to the item's ref with every character other than a lowercase letter or digit written as \`_\` (\`kata-plugin#ab12\` becomes \`kata_plugin_ab12\`); ${trackFree ? "any other name becomes a new plan item. Without `task_name` the delegate" : "a delegate under any other name, or without `task_name`,"} has no issue: you keep it, get its answer, and its report is posted on the plan parent too. The message is encrypted.`;

// A regular step whose work is done and only review or merge remains: the PR URL is saved first, then the step is sent completed; the issue stays open until the merge.
const PR_EXCEPTION = prException("step", "send the step completed");

export const wordingFor = (trackFree: () => boolean): ToolWording => ({
	...OWN_LIST_WORDING,
	ownItem: undefined,
	tool: "update_plan",
	plan: "Use update_plan.",
	planFirst: "Call update_plan first.",
	list: "Codex's update_plan list",
	refresh: "Send the whole update_plan list again to refresh.",
	leftOut: "Resend the complete update_plan list with omitted work restored.",
	retryTakeover: "ask the user to run `kata meta unset <ref> todo.session`, then resend the update_plan list",
	takeOverFirst: "ask the user to run `kata meta unset <ref> todo.session`, then resend the update_plan list",
	bind: ref => `the bare kata claim ${shellRef(ref)}`,
	planIn: folder => `start the next session in ${folder}`,
	advice: {
		prException: PR_EXCEPTION,
		prUrlSaved: "PR URL saved; if only review or merge remains, send the step completed (its issue stays open until the PR merges).",
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		doneAgain: "Then call update_plan again.",
		unresolved: "Keep or reword the step, or name an open ticket of yours in it.",
		closeFirst: `This step has its own issue: close it with ${wontfixCommand("<ref>")} before rewording it.`,
		reminderNext: `Continue working, keep the steps in the list, close with kata close and evidence, or close with ${wontfixCommand("<ref>")}.`,
		reminderTicket: "Ticket action: finish it and send its step completed; the ticket stays open for its review, so do not close it.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining steps in the list and stop.",
		tasks: "plan steps",
		nextCall: "update_plan call",
		spawnName: "`task_name`",
	},
	// What update_plan does in Kata, which Codex's description cannot say. It goes into the prompt after Kata's contract; a subagent's list is the lead's, so it has none.
	todoRules: lead => listRules({
		list: "update_plan list", item: "step", done: "completed", tick: "send the step completed",
		hold: "leave the step and its issue open",
		holdNote: lead => lead ? " Only a regular step where just review or merge remains is the exception: after work.pr_url is set, send it completed; its issue stays open until the PR merges; close it then." : "",
		closeNote: lead => lead ? ", except a regular step with work.pr_url set, below" : "",
		drop: `Remove a step from update_plan only after closing its issue as wontfix (${wontfixCommand("<ref>")}); a ticket step only gets a comment.`,
		parent: `before the first update_plan, run \`kata claim <ref>\` (${CLAIM_SHAPE}) for`,
		delegate: () => delegate(trackFree()),
	}, lead),
});

// The default wording, which `KATA_CODEX_DELEGATES` unset gives.
export const WORDING: ToolWording = wordingFor(() => true);
