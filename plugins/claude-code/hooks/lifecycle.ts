import type { EngineInterface, Hook } from "claude-code";
import { TODO_COMMANDS } from "../core/kata-core";
import { KATA_DESCRIPTION, KATA_SUBCOMMANDS } from "../core/session-status";
import { contextOf, waitFor } from "./context";
import { enter, runtime } from "./lead";
import { forkSourceOf, rememberForkSource } from "./plan";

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
		const source = await forkSourceOf($).catch(error => {
			runtime()?.debug(error);
			return undefined;
		});
		await enter($, { source });
		if (source) await rememberForkSource($, { ...source, sessionId: await $.session.id() });
	} catch (error) {
		runtime()?.debug(error);
	}
	await registerCommands($);
	return next(e);
};

// /resume, /branch and /clear fire no `session.start`, but this settings event does (unless a managed-settings guard skips
// it: then the next hook finds the new session id, `enter`). A fork shares its source's plan.
export const onSessionSwitch: Hook<"classic.SessionStart"> = async ($, e, next) => {
	try {
		if (e.source === "fork" && !runtime()) return next(e);
		await enter($, { fork: e.source === "fork" });
	} catch (error) {
		runtime()?.debug(error);
	}
	return next(e);
};

// The whole chain of session.end hooks has 1.5 s. The core's shutdown gets at most SHUTDOWN_MS of what the chain has left,
// less SAVE_RESERVE_MS kept for saving the record; what it did not finish stays in the record, and the session's resume finishes it.
const SHUTDOWN_MS = 1200;
const SAVE_RESERVE_MS = 300;

// A /clear or /resume goes on in the same process, so the core's next switch ends the session it leaves.
export const onEnd: Hook<"session.end"> = async ($, e, next) => {
	const rt = runtime();
	if (!rt) return next(e);
	if (e.reason === "clear" || e.reason === "resume") {
		await rt.bound?.writer.settled();
		return next(e);
	}
	const latest = rt.latest;
	if (latest) {
		const budget = Math.min(SHUTDOWN_MS, Math.max(0, next.budget.remainingMs - SAVE_RESERVE_MS));
		await waitFor($, rt, rt.core.session.shutdown(contextOf($, rt, latest.held)), budget);
		// Read after the shutdown: a switch still queued ahead of it moves `bound` (and ends the session it leaves). The core's
		// debts are its bound session's; the latest session, when the core never switched to it, owes nothing the core knows of.
		const bound = rt.bound;
		if (bound) await bound.writer.end(rt.core.session.owes()).catch(rt.debug);
		if (latest.held !== bound) await latest.held.writer.end(false).catch(rt.debug);
	}
	return next(e);
};
