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
		await enter($);
	} catch (error) {
		runtime()?.debug(error);
	}
	await registerCommands($);
	return next(e);
};

// /resume, /branch and /clear fire no `session.start`, but this settings event does (unless a managed-settings guard skips
// it: then the next hook finds the new session id, `enter`). In Claude Code 2.1.334 only /clear's event already sees its new
// id; /resume's and /branch's still see the old one, and the switch happens at the next hook that finds the new id. A /branch
// passes the fork's own id (`session_id`), so only that id binds as a fork of its source; any other id drops such a hint. A fork
// in a process that holds no session yet (`--fork-session`) is left to the hook that binds first: the value its transcript
// kept names its source, and a bind here would be the fresh one that `session.start` then finds done.
export const onSessionSwitch: Hook<"classic.SessionStart"> = async ($, e, next) => {
	try {
		if (e.source !== "fork" || runtime()?.latest) await enter($, e.source === "fork" ? { fork: e.session_id } : undefined);
	} catch (error) {
		runtime()?.debug(error);
	}
	return next(e);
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
