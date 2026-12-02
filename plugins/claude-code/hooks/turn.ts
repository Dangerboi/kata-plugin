import type { Hook } from "claude-code";
import { delegateTurn, delegateWoken } from "./delegates";
import { contextOf } from "./context";
import { runtime } from "./lead";

// Whether the main loop is working (`Runtime.busy`): `turn.start` and `turn.complete` are the only signal there is, Claude Code
// has no event for "the session went idle". A subagent's turns never count.
export const onTurnStart: Hook<"turn.start"> = async ($, e, next) => {
	const rt = runtime();
	if (rt && e.agentId === undefined) rt.busy = true;
	else if (e.agentId !== undefined) await delegateWoken($, e.agentId);
	return next(e);
};

// The loop is idle before the settle runs: a live inbox request that arrives meanwhile starts a turn instead of waiting.
export const onTurnComplete: Hook<"turn.complete"> = async ($, e, next) => {
	const rt = runtime();
	if (rt && e.agentId === undefined) rt.busy = false;
	const done = await next(e);
	if (e.agentId !== undefined) {
		await delegateTurn($, e);
		return done;
	}
	const latest = rt?.latest;
	if (rt?.bound && latest) {
		try {
			await rt.core.session.settle(contextOf($, rt, latest.held), next.signal);
		} catch (error) {
			rt.debug(error);
		}
	}
	return done;
};
