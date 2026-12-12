import type { Hook } from "claude-code";
import { delegateTurn, delegateWoken } from "./delegates";
import { contextOf, findTodoRefusal, markTodoGone } from "./context";
import { enter, runtime } from "./lead";

// Whether the main loop is working (`Runtime.busy`): `turn.start` and `turn.complete` are the only signal there is, Claude Code
// has no event for "the session went idle". A subagent's turns never count.
export const onTurnStart: Hook<"turn.start"> = async ($, e, next) => {
	const rt = runtime();
	if (rt && e.agentId === undefined) rt.busy = true;
	else if (e.agentId !== undefined) await delegateWoken($, e.agentId);
	return next(e);
};

// A subagent's turn that the API refused: the engine words why here, and its `turn.complete` that follows carries only a code. The text waits
// for that turn end (`delegateTurn`), which reports it.
export const onStopFailure: Hook<"classic.StopFailure"> = async ($, e, next) => {
	const why = (e.last_assistant_message || e.error_details || "").trim();
	if (e.agent_id !== undefined && why) runtime()?.failures.set(e.agent_id, why);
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
	if (rt) {
		try {
			// A turn in a session this runtime has not seen yet (after /clear or /resume) switches the core first, which resets the mark.
			const { ctx } = await enter($);
			const id = ctx.held.id;
			const clears = rt.todoClears;
			const found = await findTodoRefusal($, rt.todoGoneRow, rt.todoGoneIds);
			// A /clear or /resume during the reads: the rows are another session's, and the new one has not attached yet.
			// A `todo` call that ran meanwhile cleared the mark: the scan's refusal is the older one.
			if ((await $.session.id()) === id && rt.todoClears === clears) {
				rt.todoGoneRow = found.newest;
				for (const row of found.ids) rt.todoGoneIds.add(row);
				while (rt.todoGoneIds.size > 400) rt.todoGoneIds.delete(rt.todoGoneIds.values().next().value!);
				if (found.refused) markTodoGone($, rt);
			}
		} catch (error) {
			rt.debug(error);
		}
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
