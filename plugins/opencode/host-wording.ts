import type { ToolWording } from "./wording";

export const WORDING: ToolWording = {
	tool: "todowrite",
	refresh: "Send the list with todowrite to refresh.",
	plan: "Send the list with todowrite.",
	planFirst: "Send the list with todowrite first.",
	leftOut: "Send the list again with these items in it; to drop one, cancel it with a reason in a later call.",
	retryTakeover: "send the list again with takeover: true",
	takeOverFirst: "send the list with takeover: true",
	// A claim the agent runs in its shell does not reach the plugin here.
	feedsClaims: false,
	// todowrite takes `ref` only on a session's first call, so the way out of a shared ticket is a fresh session.
	planUnder: ticket => `start a session whose first todowrite passes ref ${ticket}`,
};
