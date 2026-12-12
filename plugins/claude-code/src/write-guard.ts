import type { Hook } from "claude-code";
import { contextOf } from "./context";
import { guardCall } from "./guard-call";
import { runtime } from "./lead";

// The Claude Code tools `guardCall` maps for the core's guard (`tools.refGuard`). The matcher also keeps `claude plugin validate` from refusing a second unmatched
// `tool.call` hook.
export const GUARDED_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|Bash)$/;

// A lead's or a delegate's call alike; a call before the session is bound runs unchecked.
export const onWriteGuard: Hook<"tool.call"> = async ($, e, next) => {
	const rt = runtime();
	const held = rt?.latest?.held;
	if (!rt || !held) return next(e);
	try {
		const call = guardCall(String(e.tool), e);
		const reason = call && await rt.core.tools.refGuard(contextOf($, rt, held, e.agentId), call);
		if (reason) return { deny: reason };
	} catch (error) {
		rt.debug(error);
	}
	return next(e);
};
