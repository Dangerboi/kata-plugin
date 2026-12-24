import type { EngineInterface, Hook, Next } from "claude-code";
import { TODO_SCHEMA } from "../core/todo-tool";
import { DESCRIPTION, tagged } from "../core/wording";
import { LEAD_RECIPIENT } from "../core/session-ledger";
import { delegateOffered, delegateTodo, subagentContext } from "./delegates";
import { mcpVerb } from "../core/mcp";
import { contextOf, todoFailed, TODO_TOOL_NAME } from "./context";
import { enter, runtime } from "./lead";
import { rememberCard } from "./plan";
import { remember, sentOf } from "./sent";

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
// A call passes: a fork shares its parent's tool list and can call `todo` anyway, and `delegateTodo` says who updates the plan, which the engine's refusal does not.
export const onToolOffer: Hook<"tool.offer"> = async ($, e, next) => {
	if (e.agentId === undefined || e.for === "call") return next(e);
	return (await delegateOffered($, e.agentId)) ? next(e) : { isOffered: false };
};

const failure = (text: string) => ({ isError: true as const, result: text });

// Answered here, with no permission prompt. A result that is not an error also leaves its checklist card, which the transcript's result row draws.
export async function onTodoCall($: EngineInterface, e: Record<string, unknown> & { agentId?: string }, next: Pick<Next<"tool.call">, "signal">) {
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
		const held = await sentOf($);
		const out = await rt.core.todo.apply(ctx, op, params, { force: op === "view" });
		const { text } = out, isError = out.failed !== undefined;
		// Before the section is read below: the call reached the tool, so it is worded for `todo` again.
		rt.todoGone.clear();
		await rt.core.tools.result(ctx, { isError });
		// The result is the whole plan, the text the next prompt's plan section would carry: the model holds it now, unless the
		// call was interrupted (it never saw the result) or a compaction cleared what it held meanwhile (the write then misses).
		const section = rt.core.todo.section();
		if (section && out.view && !next.signal.aborted) {
			const { ledger } = rt.core.session;
			ledger.importTold(held.value);
			ledger.mark(LEAD_RECIPIENT, "todo", tagged("todo", section));
			await remember($, held, ledger).catch(rt.debug);
		}
		if (isError) return failure(text);
		await rememberCard($, rt.cards, String(callId), text, { ...out.view, ...(out.notice ? { notice: out.notice } : {}) }).catch(rt.debug);
		return { result: text };
	} catch (error) {
		const rt = runtime();
		rt?.todoGone.clear();
		return failure(todoFailed(error));
	}
}

export const onToolCall: Hook<"tool.call"> = async ($, e, next) => {
	const done = await next(e);
	const rt = runtime();
	const latest = rt?.latest;
	// Any caller's result, a subagent's too, shows what its server answers with; `text` is what the model reads of it.
	if (rt?.bound && done?.deny === undefined) rt.core.mcp.learn(String(e.tool), { result: done?.result, content: done?.text, isError: done?.isError });
	// A subagent's calls are its own: they never adopt an issue as the lead's plan parent or count as the lead's progress. Its shell results go to its own record of what ran.
	if (rt?.bound && latest && e.agentId !== undefined && e.tool === "Bash" && typeof e.command === "string" && done?.deny === undefined) {
		const content = typeof done?.result === "string" ? done.result : (done?.result as { stdout?: string } | undefined)?.stdout ?? done?.text;
		const exit = /^Exit code (\d+)/m.exec(typeof content === "string" ? content : "")?.[1];
		await rt.core.tools.learn(await subagentContext($, rt, latest.held, e.agentId), { shell: { command: e.command, background: e.run_in_background === true }, isError: done?.isError === true, content, ...(exit === undefined ? {} : { details: { exitCode: Number(exit) } }) }).catch(rt.debug);
	}
	if (!rt?.bound || !latest || e.agentId !== undefined) return done;
	try {
		const content = typeof done?.result === "string" ? done.result : (done?.result as { stdout?: string } | undefined)?.stdout ?? done?.text;
		// Claude Code reports a failed command in its output text: `Exit code <n>` first.
		const exit = /^Exit code (\d+)/m.exec(typeof content === "string" ? content : "")?.[1];
		await rt.core.tools.result(contextOf($, rt, latest.held), {
			...e.tool === "Bash" && typeof e.command === "string" ? { shell: { command: e.command, background: e.run_in_background === true } } : mcpVerb(String(e.tool)) ? { mcp: String(e.tool), input: e } : {},
			isError: done?.isError === true || done?.deny !== undefined,
			content,
			result: done?.result,
			...(exit === undefined ? {} : { details: { exitCode: Number(exit) } }),
		});
		const held = contextOf($, rt, latest.held);
		// A claim the plan keeps its parent against is told with the claim's own result, before the next plan write.
		const told = [rt.core.tools.unboundClaim(held), await rt.core.tools.keptClaim(held)].filter((line): line is string => !!line);
		// `context` is what the model reads after the result; `text` is only core's report of it.
		if (told.length && done && done.deny === undefined) return { ...done, context: [...done.context ?? [], ...told] };
	} catch (error) {
		rt.debug(error);
	}
	return done;
};
