import type { ToolWording } from "../core/wording";

export const WORDING: ToolWording = {
	tool: "todowrite",
	refresh: "Send the list with todowrite to refresh.",
	plan: "Send the list with todowrite.",
	planFirst: "Send the list with todowrite first.",
	leftOut: "Send the list again with these items in it; to drop one, cancel it with a reason in a later call.",
	retryTakeover: "send the list again with takeover: true",
	takeOverFirst: "send the list with takeover: true",
	ownItem: `give this work its own item with a "Kata task: <title>" line`,
	// A claim the agent runs in its shell does not reach the plugin here.
	feedsClaims: false,
	// todowrite takes `ref` and `workspace` only on a session's first call, so the way out of a shared ticket, or of a plan in another project, is a fresh session.
	planUnder: ticket => `start a session whose first todowrite passes ref ${ticket}`,
	planIn: folder => `start the next session in ${folder}, or pass workspace: "${folder}" on a session's first todowrite call`,
};
