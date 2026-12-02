import type { Hook } from "claude-code";
import { contextOf } from "./context";
import { runtime } from "./lead";

// The Claude Code tools the core's guard has a rule for (`tools.refGuard`): the core also names `apply_patch`, `patch` and
// `ast_edit`, which only other hosts have. The matcher also keeps `claude plugin validate` from refusing a second unmatched
// `tool.call` hook.
export const GUARDED_TOOLS = /^(?:Write|Edit|MultiEdit|NotebookEdit|Bash|(?:[A-Za-z0-9.]+\.)?kata(?:\.|__)(?:claim|close|create|comment|show|search|list|next|edit|edit_comment|set_label|set_metadata)|mcp__kata__(?:claim|close|create|comment|show|search|list|next|edit|edit_comment|set_label|set_metadata))$/;

// A lead's or a delegate's call alike; a call before the session is bound runs unchecked.
export const onWriteGuard: Hook<"tool.call"> = async ($, e, next) => {
	const rt = runtime();
	const held = rt?.latest?.held;
	if (!rt || !held) return next(e);
	try {
		const reason = await rt.core.tools.refGuard(contextOf($, rt, held, e.agentId), { tool: String(e.tool), input: e });
		if (reason) return { deny: reason };
	} catch (error) {
		rt.debug(error);
	}
	return next(e);
};
