import type { EngineInterface, Hook } from "claude-code";
import { TODO_SCHEMA } from "../core/kata-core";
import { DESCRIPTION } from "../core/wording";
import { NO_JOB } from "../core/kata-cli";
import { delegateOffered, delegateTodo } from "./delegates";
import { contextOf, todoAnswer, todoFailed, TODO_TOOL_NAME } from "./context";
import { enter, runtime } from "./lead";
import { rememberCard } from "./plan";
import { remember } from "./sent";

// The task tools Claude Code offers are replaced by one Kata-backed `todo`. TaskStop stays: it stops background tasks.
const REPLACED = new Set(["TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TodoWrite"]);

const TODO_TOOL = {
	name: TODO_TOOL_NAME,
	description: DESCRIPTION,
	mcp: false,
	inputSchema: TODO_SCHEMA,
};

export const onToolList: Hook<"tool.list"> = async ($, e, next) => {
	const listed = await next(e);
	if (listed.value === undefined) return listed;
	return { value: [...listed.value.filter(tool => !REPLACED.has(tool.name) && tool.name !== TODO_TOOL.name), TODO_TOOL] };
};

// `todo` stays in the lead's loop, and in a tracked delegate's: an untracked subagent is only ever refused it, so its model is not shown it.
export const onToolOffer: Hook<"tool.offer"> = async ($, e, next) => {
	if (e.tool !== TODO_TOOL_NAME || e.agentId === undefined) return next(e);
	return { isOffered: await delegateOffered($, e.agentId) };
};

const failure = (text: string) => ({ isError: true as const, result: text });

// Answered here, with no permission prompt. A result that is not an error also leaves its checklist card, which the transcript's result row draws.
export async function onTodoCall($: EngineInterface, e: Record<string, unknown> & { agentId?: string }) {
	const {
		tool: _tool,
		tool_use_id: callId,
		agentId,
		requestMeta: _meta,
		...params
	} = e as Record<string, unknown> & { agentId?: string; tool_use_id?: string };
	const op = String(params.op);
	// A subagent shares the tool pool but not the lead's plan: its call reaches the core of its own issue.
	if (agentId !== undefined) {
		const { text, isError } = await delegateTodo($, agentId, op, params);
		return isError ? failure(text) : { result: text };
	}
	try {
		const { rt, ctx } = await enter($);
		const out = await rt.core.todo.apply(ctx, op, params, NO_JOB);
		const { text, isError } = todoAnswer(out);
		await rt.core.tools.result(ctx, { toolName: TODO_TOOL_NAME, isError });
		// The result is the whole plan, the text the next prompt's plan section would carry: the model holds it now.
		const section = rt.core.todo.section();
		if (section && out.details.kata && "phases" in out.details.kata) await remember($, { todo: section }).catch(rt.debug);
		if (isError) return failure(text);
		await rememberCard($, rt.cards, String(callId), text, out.details.kata).catch(rt.debug);
		return { result: text };
	} catch (error) {
		return failure(todoFailed(error));
	}
}

export const onToolCall: Hook<"tool.call"> = async ($, e, next) => {
	const done = await next(e);
	const rt = runtime();
	const latest = rt?.latest;
	// A subagent's calls are its own: they never adopt an issue as the lead's plan parent or count as the lead's progress.
	if (!rt?.bound || !latest || e.agentId !== undefined) return done;
	try {
		await rt.core.tools.result(contextOf($, rt, latest.held), {
			toolName: String(e.tool).toLowerCase(),
			isError: done?.isError === true || done?.deny !== undefined,
			input: e,
			content: typeof done?.result === "string" ? done.result : (done?.result as { stdout?: string } | undefined)?.stdout,
		});
	} catch (error) {
		rt.debug(error);
	}
	return done;
};
