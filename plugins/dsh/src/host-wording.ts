import { listRules, OWN_LIST_WORDING, prException, RULES, wontfixCommand, type ToolWording } from "../core/wording";
import { shellRef } from "../core/refs";

// `todo_write` takes the whole list, items `{content, status}`, and no other parameter, so the advice names Kata commands for a ref, a takeover, a drop.
const KEEP_OR_WONTFIX = `Keep the items in the list, or close their issues with ${wontfixCommand("<ref>")} first, then send the whole list again.`;

export const WORDING: ToolWording = {
	...OWN_LIST_WORDING,
	tool: "todo_write",
	refresh: "Send the list with todo_write to refresh.",
	plan: "Send the list with todo_write.",
	planFirst: "Send the list with todo_write first.",
	leftOut: "Send the list again with these items in it; to drop one, close its issue as wontfix in your shell first.",
	retryTakeover: "ask the user to run `kata meta unset <ref> todo.session`, then send the list again",
	takeOverFirst: "ask the user to run `kata meta unset <ref> todo.session`, then send the list again",
	list: "the todo_write list",
	// The lead's `kata claim` in its shell is not read as the plan parent here: KATA_REF names it.
	feedsClaims: false,
	planUnder: ticket => `start a dsh session with KATA_REF=${ticket}`,
	planIn: folder => `start the next dsh session in ${folder}`,
	// todo_write has no done, block or drop: an item is closed in the shell first, or kept in the list.
	advice: {
		prException: prException("item", "send the item completed"),
		dropFirst: KEEP_OR_WONTFIX,
		appendFirst: KEEP_OR_WONTFIX,
		// dsh items carry no evidence, so the confirmed close is made in the shell and the list sent after it.
		mergedConfirmed: (ref, urls) => `Close it in your shell with kata close ${shellRef(ref)} --done --message '<what changed and how it was verified>' ${urls.map(url => `--pr ${url}`).join(" ")} --confirmed c:<claim>, then send the list with todo_write again.`,
		doneAgain: "Then send the list with todo_write again.",
		unresolved: "Keep or reword the item, or name an open ticket of yours in it.",
		closeFirst: `This item has its own issue: close it with ${wontfixCommand("<ref>")} before rewording it.`,
		reminderNext: `Continue working, keep the items in the list, close with kata close and evidence, or close with ${wontfixCommand("<ref>")}; record a wait with kata comment <ref> --body-stdin.`,
		reminderTicket: "Ticket action: finish that action and leave the ticket for its review: send its item completed only once the ticket is closed, and record the wait with kata comment <ref> --body-stdin.",
		reminderStop: "If the user asked you to stop or pause, keep the remaining items in the list and stop.",
		tasks: "todo_write items",
		nextCall: "todo_write call",
	},
	// What todo_write does in Kata, which dsh's description cannot say. It goes into the system prompt with the Kata contract; a subagent's list plans under its assigned issue.
	todoRules: lead => listRules({
		list: "todo_write list", item: "item", done: "completed", tick: "send the item completed",
		intro: lead => lead
			? "Your todo_write list is mirrored into Kata: each item is a Kata issue under one parent issue. With no KATA_REF, that is the session's parent, or a new one the first list makes; when the session has KATA_REF (set in dsh's environment or by the plugin's `ref` option), KATA_REF wins and the list plans under that issue."
			: "Your todo_write list is mirrored into Kata: each item is a Kata issue under the issue you were assigned.",
		// dsh's list carries no evidence: a ticket item is completed once its ticket is closed.
		ticket: () => "is completed once its ticket is closed.",
		hold: "keep the item in_progress and its issue open", holdNote: lead => lead ? " With work.pr_url set, a regular item may be sent completed; it stays open until the PR merges; close it then." : "",
		drop: `To drop an item, run ${wontfixCommand("<ref>")}, then send the list without it.`,
		delegate: lead => lead ? RULES.delegate({ list: "list", where: "the subagent's prompt", title: "text", agent: "subagent" }) : undefined,
	}, lead),
};
