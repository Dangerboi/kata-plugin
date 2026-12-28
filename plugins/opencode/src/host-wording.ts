import { OWN_LIST_WORDING, type ToolWording } from "../core/wording";

// A subagent that may come from any of these calls: it is bound to no issue.
export const tiedSubagentsLine = (descriptions: string[]) => `Kata: could not tell apart the subagent calls ${descriptions.map(d => `"${d}"`).join(" and ")} (same prompt), so a subagent of theirs runs untracked with no issue. Give each call its own prompt, naming its item.`;

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "todowrite",
	refresh: "Send the list with todowrite to refresh.",
	plan: "Send the list with todowrite.",
	planFirst: "Send the list with todowrite first.",
	leftOut: "Send the list again with these items in it; to drop one, cancel it with a reason in a later call.",
	retryTakeover: "send the list again with takeover: true",
	takeOverFirst: "send the list with takeover: true",
	list: "the todowrite list",
	// The `parent-unowned` line does not tell the agent to claim the parent here, though its shell claims do reach the plugin (`shell-route.ts`).
	feedsClaims: false,
	// todowrite takes `ref` and `workspace` only on a session's first call, so the way out of a shared ticket, or of a plan in another project, is a fresh session.
	planUnder: ticket => `start a session whose first todowrite passes ref ${ticket}`,
	planIn: folder => `start the next session in ${folder}, or pass workspace: "${folder}" on a session's first todowrite call`,
	advice: {
		dropFirst: "Cancel them with a reason in an earlier todowrite call first, or keep them in the list.",
		appendFirst: "Keep them in the list; or add them with todowrite and then cancel them, in earlier calls.",
		doneAgain: "Then send the list with todowrite again.",
		mergedConfirmed: (_ref, urls, name) => `Then send "${name}" completed with todowrite, with evidence ${urls.map(url => `pr:${url}`).join(", ")} and confirmed:c:<claim>.`,
		unresolved: "Fix it by cancelling the item and adding one that names an open ticket of yours, or drop the ref to make it a plain plan item.",
		reminderNext: "Continue, or update the plan with todowrite: completed with a message and evidence, a blocker when waiting, or cancelled with a reason.",
		reminderTicket: "Ticket action: finish that action only and leave its ticket for review. completed on a ticket's last item closes it, so give that one a blocker until the work is reviewed and merged.",
		reminderStop: "If the user asked you to stop or pause, set a blocker on the remaining items and stop.",
		tasks: "todowrite items",
		nextCall: "todowrite call",
	},
	// The tool's own description carries the rules.
	todoRules: () => "",
};
