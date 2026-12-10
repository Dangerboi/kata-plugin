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

// The lead's Workflow call. The lead is told whether the script's agents are tracked; while the run is in flight the tasks the lead had in progress are waited on rather than reminded of.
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
	const script = (await scriptAt($, typeof e.scriptPath === "string" ? e.scriptPath : undefined)) ?? (typeof e.script === "string" ? e.script : undefined);
	const name = script?.match(META_NAME)?.[2];
	if (name) workflowNames.set(e.tool_use_id, name);
	const done = await next(e);
	if (done.deny !== undefined || done.isError || !entered) return done;
	const out = done.result as Launched | undefined;
	try {
		const label = out?.workflowName ?? name ?? out?.runId ?? "run";
		if (!name && out?.workflowName) workflowNames.set(e.tool_use_id, out.workflowName);
		const { rt, ctx } = entered;
		const line = rt.core.todo.workflowAdvice(ctx);
		// A run that failed to launch, or runs remotely, never ends in this session's task list.
		if (!out?.error && out?.status !== "remote_launched") rt.core.todo.waitOn(ctx, { call: e.tool_use_id, task: out?.taskId, label });
		if (line) return { ...done, context: [...(done.context ?? []), line] };
	} catch (error) {
		runtime()?.debug(error);
	}
	return done;
};
