import type { Hook } from "claude-code";
import { PROMPT_SECTIONS, tagged } from "../core/wording";
import { enter, runtime } from "./lead";
import { inboxSection, LEAD_RECIPIENT, type Unsent } from "../core/session-ledger";
import { forget, remember, sentOf, type Held } from "./sent";

// A section counts as sent once the prompt that carries it went through: a dropped prompt leaves it for the next.
export const onPrompt: Hook<"prompt.submit"> = async ($, e, next) => {
	let carried: Unsent | undefined;
	let held: Held | undefined;
	// Lines about Workflow runs: a wait that ended (its notification names the call or the task), then the run lines owed.
	const runLines: { key: string; line: string }[] = [];
	let entered: Awaited<ReturnType<typeof enter>> | undefined;
	try {
		const { rt, ctx } = entered = await enter($);
		if (e.origin.kind === "composer" && !e.isMeta) rt.core.session.input(e.text);
		const { sections } = await rt.core.session.beforePrompt(ctx, { contract: rt.carriesContract });
		held = await sentOf($);
		const { ledger } = rt.core.session;
		ledger.importTold(held.value);
		carried = ledger.unsent(LEAD_RECIPIENT, PROMPT_SECTIONS.map(name => name === "inbox" ? inboxSection(sections, text => tagged(name, text)) : { name, text: sections[name] && tagged(name, sections[name]!) }));
		if (e.origin.kind === "task-notification") {
			const status = /<status>([^<]+)<\/status>/.exec(e.text)?.[1].trim();
			for (const tag of ["tool-use-id", "task-id"]) {
				const id = new RegExp(`<${tag}>([^<\\s]+)</${tag}>`).exec(e.text)?.[1];
				const ended = id ? rt.workflow.waitEnded(ctx, id, status) : undefined;
				if (ended) { runLines.push({ key: `wait-ended:${id}`, line: ended }); break; }
			}
		}
		const stamp = await $.clock.now();
		runLines.push(...rt.workflow.owed(ctx).map((line, i) => ({ key: `run-line:${stamp}:${i}`, line })));
	} catch (error) {
		runtime()?.debug(error);
	}
	const context = [...(carried?.parts ?? []), ...runLines.map(r => r.line)];
	const rt = runtime();
	const hint = rt?.todoGone.hint();
	if (hint) context.push(hint);
	const done = await next(context.length ? { ...e, context: [...(e.context ?? []), ...context] } : e);
	// A dropped prompt never reached the model: the lines it was to carry wait in the lead's queue for the next result.
	if (entered && runLines.length && "drop" in done && done.drop) for (const r of runLines) entered.rt.core.todo.tell(entered.ctx, r.key, r.line);
	if (hint && !("drop" in done && done.drop)) rt?.todoGone.told();
	// On a version miss this prompt's own sections go unrecorded and are sent again with the next prompt, which costs tokens only.
	// Marked with nothing to send too: a mark may only record the address what is held is of.
	if (held && entered && carried && !("drop" in done && done.drop)) {
		carried.mark();
		await remember($, held, entered.rt.core.session.ledger).catch(runtime()?.debug);
	}
	return done;
};

// Only the main conversation's compaction that installs makes the model lose what it holds; a subagent's or fork's (`agentId`) leaves the lead's context alone.
// A `precompute` installs nothing: the compaction that later installs its result is dispatched on its own (`manual`, `auto` or `plugin`; core answers it from the kept result).
export const onCompact: Hook<"session.compact"> = async ($, e, next) => {
	if (e.agentId !== undefined || e.trigger === "precompute") return next(e);
	const done = await next(e);
	if (done.skip === undefined) {
		// The requests the live inbox delivered went with the rest of the conversation: the inbox section carries them again.
		runtime()?.core.session.forgetTold();
		await forget($).catch(runtime()?.debug);
	}
	return done;
};

// The end-of-turn Stop of a settings hook: open tasks come back as a reminder that keeps the model working. Skipped by Claude
// Code where a managed-settings guard loads, as every classic hook is; the turn's settle above still runs there.
export const onStop: Hook<"classic.Stop"> = async ($, e, next) => {
	if (e.agent_id === undefined) {
		try {
			const { rt, ctx } = await enter($);
			const tasks = Array.isArray(e.background_tasks) ? e.background_tasks : undefined;
			// No Workflow in flight any more: the tasks waiting on one are the lead's again.
			if (tasks && !tasks.some(t => t.type === "workflow")) rt.workflow.waitsEnded(ctx);
			// This runs before the turn end's scan: a `todo` refused in this turn must already word the reminder.
			await rt.todoGone.scan(ctx.held.id).catch(rt.debug);
			// A Workflow, a subagent or a shell that is running or pending holds the reminder back. A monitor can outlive every piece of work, so it alone does not.
			const busy = (tasks ?? []).some(t => (t.type === "workflow" || t.type === "subagent" || t.type === "shell") && (t.status === "running" || t.status === "pending"));
			const reminder = await rt.core.session.stop(ctx, [{ role: "assistant", content: e.last_assistant_message ?? "" }], { signal: next.signal, plain: true, waiting: busy });
			if (reminder) return { block: reminder };
		} catch (error) {
			runtime()?.debug(error);
		}
	}
	return next(e);
};
