import type { Hook } from "claude-code";
import { PROMPT_SECTIONS, tagged, type PromptSections } from "../core/kata-core";
import { TODO_GONE_HINT } from "./context";
import { enter, runtime } from "./lead";
import { digest, forget, remember, sentOf, type Held } from "./sent";

type Section = readonly [(typeof PROMPT_SECTIONS)[number], string];

function unsent(sent: Held["value"], sections: PromptSections): Section[] {
	return PROMPT_SECTIONS.flatMap(name => {
		const text = sections[name];
		return text && sent[name] !== digest(text) ? [[name, text] as const] : [];
	});
}

// A section counts as sent once the prompt that carries it went through: a dropped prompt leaves it for the next.
export const onPrompt: Hook<"prompt.submit"> = async ($, e, next) => {
	let carried: Section[] = [];
	let held: Held | undefined;
	// Lines about Workflow runs: a wait that ended (its notification names the call or the task), then the run lines owed.
	const runLines: { key: string; line: string }[] = [];
	let entered: Awaited<ReturnType<typeof enter>> | undefined;
	try {
		const { rt, ctx } = entered = await enter($);
		if (e.origin.kind === "composer" && !e.isMeta) rt.core.session.input();
		const { sections } = await rt.core.session.beforePrompt(ctx, { contract: rt.settings.context });
		held = await sentOf($);
		carried = unsent(held.value, sections);
		if (e.origin.kind === "task-notification") {
			const status = /<status>([^<]+)<\/status>/.exec(e.text)?.[1].trim();
			for (const tag of ["tool-use-id", "task-id"]) {
				const id = new RegExp(`<${tag}>([^<\\s]+)</${tag}>`).exec(e.text)?.[1];
				const ended = id ? rt.core.todo.waitEnded(ctx, id, status) : undefined;
				if (ended) { runLines.push({ key: `wait-ended:${id}`, line: ended }); break; }
			}
		}
		const stamp = await $.clock.now();
		runLines.push(...rt.core.todo.workflowLines(ctx).map((line, i) => ({ key: `run-line:${stamp}:${i}`, line })));
	} catch (error) {
		runtime()?.debug(error);
	}
	const context = [...carried.map(([name, text]) => tagged(name, text)), ...runLines.map(r => r.line)];
	const rt = runtime();
	const hinted = rt?.todoGone === true && rt.todoGoneUntold;
	if (hinted) context.push(TODO_GONE_HINT);
	const done = await next(context.length ? { ...e, context: [...(e.context ?? []), ...context] } : e);
	// A dropped prompt never reached the model: the lines it was to carry wait in the lead's queue for the next result.
	if (entered && runLines.length && "drop" in done && done.drop) for (const r of runLines) entered.rt.core.todo.tell(entered.ctx, r.key, r.line);
	if (hinted && rt && !("drop" in done && done.drop)) rt.todoGoneUntold = false;
	// On a version miss this prompt's own sections go unrecorded and are sent again with the next prompt, which costs tokens only.
	if (held && carried.length && !("drop" in done && done.drop)) await remember($, held, Object.fromEntries(carried)).catch(runtime()?.debug);
	return done;
};

// Only the main conversation's compaction that installs makes the model lose what it holds. A subagent's or fork's compaction
// (`agentId`) leaves the lead's context alone. A `precompute` installs nothing: the compaction that later installs its result
// is dispatched on its own (`manual`, `auto` or `plugin`; core answers it from the kept result), so it is seen and resets then.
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
			if (tasks && !tasks.some(t => t.type === "workflow")) rt.core.todo.waitsEnded(ctx);
			// A Workflow, a subagent or a shell that is running or pending holds the reminder back. A monitor can outlive every piece of work, so it alone does not.
			const busy = (tasks ?? []).some(t => (t.type === "workflow" || t.type === "subagent" || t.type === "shell") && (t.status === "running" || t.status === "pending"));
			const reminder = await rt.core.session.stop(ctx, [{ role: "assistant", content: e.last_assistant_message ?? "" }], next.signal, true, busy);
			if (reminder) return { block: reminder };
		} catch (error) {
			runtime()?.debug(error);
		}
	}
	return next(e);
};
