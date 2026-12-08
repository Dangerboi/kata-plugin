import type { EngineInterface, Hook } from "claude-code";
import { enter, runtime } from "./lead";

// The `meta.name` of each Workflow script the lead launched, by the call's id: the label a wait and a plan phase show.
export const workflowNames = new Map<string, string>();

const META_NAME = /export\s+const\s+meta\s*=\s*\{[\s\S]*?\bname\s*:\s*(["'`])([^"'`]+)\1/;

type Launched = { status?: string; error?: string; runId?: string; workflowName?: string; scriptPath?: string; taskId?: string };

async function scriptAt($: EngineInterface, path: string | undefined): Promise<string | undefined> {
	if (!path) return undefined;
	try {
		const read = await $.fs.read(path);
		return typeof read === "string" ? read : new TextDecoder().decode(read);
	} catch (error) {
		runtime()?.debug(error);
		return undefined;
	}
}

// Every string value in the arguments, so a quoted title is read as written and not as JSON escapes it.
function stringsOf(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(stringsOf);
	if (value && typeof value === "object") return Object.values(value).flatMap(stringsOf);
	return [];
}

// The lead's Workflow call. The script's agents are tracked only when their prompts name plan items, so the lead is told when
// none does; while the run is in flight the tasks the lead had in progress are waited on rather than reminded of.
export const onWorkflowCall: Hook<"tool.call"> = async ($, e, next) => {
	if (e.agentId !== undefined) return next(e);
	// The session the call came from, taken before the run's own wait: a /resume during it must not name another.
	let entered: Awaited<ReturnType<typeof enter>> | undefined;
	try {
		entered = await enter($);
	} catch (error) {
		runtime()?.debug(error);
	}
	// `scriptPath` takes precedence over an inline `script`.
	let script = (await scriptAt($, typeof e.scriptPath === "string" ? e.scriptPath : undefined)) ?? (typeof e.script === "string" ? e.script : undefined);
	const name = script?.match(META_NAME)?.[2];
	if (name) workflowNames.set(e.tool_use_id, name);
	const done = await next(e);
	if (done.deny !== undefined || done.isError || !entered) return done;
	const out = done.result as Launched | undefined;
	try {
		script ??= await scriptAt($, out?.scriptPath);
		const label = out?.workflowName ?? name ?? out?.runId ?? "run";
		if (!name && out?.workflowName) workflowNames.set(e.tool_use_id, out.workflowName);
		const { rt, ctx } = entered;
		// A named workflow's prompts may come from its arguments: each string is read as a prompt of its own, as an agent would get it.
		const advice = rt.core.todo.workflowAdvice(ctx, script);
		const line = advice && script !== undefined && stringsOf(e.args).some(text => rt.core.todo.workflowAdvice(ctx, text) === undefined) ? undefined : advice;
		// A run that failed to launch, or runs remotely, never ends in this session's task list.
		if (!out?.error && out?.status !== "remote_launched") rt.core.todo.waitOn(ctx, { call: e.tool_use_id, task: out?.taskId, label });
		if (line) return { ...done, context: [...(done.context ?? []), line] };
	} catch (error) {
		runtime()?.debug(error);
	}
	return done;
};
