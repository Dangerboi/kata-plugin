import type { EngineInterface, Hook } from "claude-code";
import { TODO_COMMANDS } from "../core/kata-core";
import { KATA_DESCRIPTION, KATA_SUBCOMMANDS } from "../core/session-status";
import { contextOf, waitFor } from "./context";
import { decideNow } from "./delegates";
import { enter, runtime } from "./lead";

async function registerCommands($: EngineInterface) {
	try {
		await $.command.register({
			name: "todo",
			description: "Show or change the Kata plan",
			argumentHint: `[${TODO_COMMANDS.join("|")}] [task]`
		});
		await $.command.register({ name: "kata", description: KATA_DESCRIPTION, argumentHint: `[${KATA_SUBCOMMANDS.join("|")}]` });
	} catch (error) {
		runtime()?.debug(error);
	}
}

export const onStart: Hook<"session.start"> = async ($, e, next) => {
	try {
		await enter($, true);
	} catch (error) {
		runtime()?.debug(error);
	}
	await registerCommands($);
	return next(e);
};

// Every swap of this process's conversation (/resume, /clear, /branch, /btw, /rewind, a plan's) raises `session.load`, also
// where a managed-settings guard skips the mod's classic hooks, and `next` resolves once the new session is bound: the switch
// happens here, not at the next hook. A load under no id that keeps rows of the running conversation is a /branch: the session
// it leaves is marked, so the new id binds as its fork. A plan's load, whose rows are its own text (no `handle`), starts fresh
// like a /clear; a rewind keeps the session's id, so nothing switches. A `--fork-session` process raises no load: its first
// hook finds its source in the value its transcript kept.
export const onSessionLoad: Hook<"session.load"> = async ($, e, next) => {
	const rt = runtime();
	const branch = e.id === undefined && (e.messages ?? []).some(row => row.handle !== undefined || row.role !== "user");
	// The engine's own id of the session the branch leaves: a switch the plugin has not bound yet must not seed the fork.
	const leaving = rt && branch ? await $.session.id() : undefined;
	if (rt && leaving) rt.branching = leaving;
	try {
		const result = await next(e);
		if (result.id !== undefined) await enter($).catch(error => runtime()?.debug(error));
		return result;
	} finally {
		// Bound by now, or the swap did not happen: the mark must not make a later switch a fork.
		if (rt && rt.branching === leaving) rt.branching = undefined;
	}
};

// The whole chain of session.end hooks has 1.5 s. The core's shutdown gets at most SHUTDOWN_MS of what the chain has left,
// less SAVE_RESERVE_MS kept for saving the record; what it did not finish stays in the record, and the session's resume finishes it.
const SHUTDOWN_MS = 1200;
const SAVE_RESERVE_MS = 300;
const DECIDE_MS = 150;

// A /clear or /resume goes on in the same process, so the core's next switch ends the session it leaves.
export const onEnd: Hook<"session.end"> = async ($, e, next) => {
	const rt = runtime();
	if (!rt) return next(e);
	if (e.reason === "clear" || e.reason === "resume") {
		// A turn end still waiting for its decision belongs to the session this switch leaves: decided before the records change.
		await waitFor($, rt, decideNow(), DECIDE_MS);
		await rt.bound?.writer.settled();
		return next(e);
	}
	const latest = rt.latest;
	if (latest) {
		// A subagent's turn end still waiting for its decision is decided now, so the shutdown settles it.
		const begun = await $.clock.now();
		await waitFor($, rt, decideNow(), DECIDE_MS);
		const spent = (await $.clock.now()) - begun;
		const budget = Math.min(SHUTDOWN_MS - spent, Math.max(0, next.budget.remainingMs - SAVE_RESERVE_MS));
		await waitFor($, rt, rt.core.session.shutdown(contextOf($, rt, latest.held)), budget);
		// Read after the shutdown: a switch still queued ahead of it moves `bound` (and ends the session it leaves). The core's
		// debts are its bound session's; the latest session, when the core never switched to it, owes nothing the core knows of.
		const bound = rt.bound;
		if (bound) await bound.writer.end(rt.core.session.owes()).catch(rt.debug);
		if (latest.held !== bound) await latest.held.writer.end(false).catch(rt.debug);
	}
	return next(e);
};
