import type { EngineInterface, Hook } from "claude-code";
import { enter, runtime } from "./lead";

// The `meta.name` of each Workflow script the lead launched, by the call's id: the label a wait and a plan phase show.
export const workflowNames = new Map<string, string>();

const META_NAME = /export\s+const\s+meta\s*=\s*\{[\s\S]*?\bname\s*:\s*(["'`])([^"'`]+)\1/;

type Launched = { runId?: string; workflowName?: string; scriptPath?: string; taskId?: string };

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

// The lead's Workflow call. The script's agents are tracked only when their prompts name plan items, so the lead is told when
// none does; while the run is in flight the tasks the lead had in progress are waited on rather than reminded of.
export const onWorkflowCall: Hook<"tool.call"> = async ($, e, next) => {
	if (e.agentId !== undefined) return next(e);
	let script = typeof e.script === "string" ? e.script : await scriptAt($, typeof e.scriptPath === "string" ? e.scriptPath : undefined);
	const name = script?.match(META_NAME)?.[2];
	if (name) workflowNames.set(e.tool_use_id, name);
	const done = await next(e);
	if (done.deny !== undefined || done.isError) return done;
	const out = done.result as Launched | undefined;
	try {
		script ??= await scriptAt($, out?.scriptPath);
		const label = out?.workflowName ?? name ?? out?.runId ?? "run";
		if (!name && out?.workflowName) workflowNames.set(e.tool_use_id, out.workflowName);
		const { rt, ctx } = await enter($);
		const line = rt.core.todo.workflowAdvice(ctx, script);
		rt.core.todo.waitOn(ctx, { call: e.tool_use_id, task: out?.taskId, label });
		if (line) return { ...done, context: [...(done.context ?? []), line] };
	} catch (error) {
		runtime()?.debug(error);
	}
	return done;
};
