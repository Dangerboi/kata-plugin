import type { Hook, MatchedHook } from "claude-code";
import type { PlanView } from "../core/core-api";
import { todoFailed, TODO_TOOL_NAME, type Runtime } from "./context";
import { TODO_GONE_BAND } from "./todo-gone";
import { enter, runtime } from "./lead";
import { NAMESPACE } from "./settings";
import { cardOf, planOf } from "./plan";
import { answerKataCommand, kataCommand, parseKataCommand, USAGE } from "../core/session-status";

// Render hooks draw from `$.state` (plan.ts) and never run Kata.

type Render<C extends string> = MatchedHook<"ui.render", { readonly component: C }>;

type Task = PlanView["phases"][number]["tasks"][number];
const GLYPHS: Record<Task["status"], string> = { pending: "☐", in_progress: "▶", blocked: "⏸", completed: "✔", abandoned: "✗" };
const closed = (task: Task) => task.status === "completed" || task.status === "abandoned";
const doneCount = (tasks: Task[]) => tasks.filter(task => task.status === "completed").length;
const clip = (text: string, width: number) => (text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text);

export const onBand: Render<"AbovePrompt"> = async ($, e, next) => {
	if (e.props.hasSurvey) return next(e);
	const { value: shown } = await planOf($);
	if (runtime()?.todoGone.refused) {
		const { Text } = $.ui.resolve(e);
		return <Text dimColor>{clip(TODO_GONE_BAND, e.props.bodyColumns)}</Text>;
	}
	if (!shown) return next(e);
	const { Progress, Text } = $.ui.resolve(e);
	if (shown.error) return <Text dimColor>{clip(`Kata: ${shown.error.split("\n")[0]}`, e.props.bodyColumns)}</Text>;
	const tasks = shown.phases.flatMap(phase => phase.tasks);
	// A finished plan (or an empty one) takes no row: the checklist cards already show how its items ended.
	if (tasks.every(closed)) return next(e);
	const done = doneCount(tasks);
	const blocked = tasks.filter(task => task.status === "blocked").length;
	const active = tasks.find(task => task.status === "in_progress");
	const head = `Kata plan ${done}/${tasks.length}${blocked ? ` · ${blocked} blocked` : ""}`;
	const label = active ? `${head} · ▶ ${clip(active.content, Math.max(12, e.props.bodyColumns - head.length - 24))}` : head;
	return <Progress label={label} value={done} max={tasks.length} valueText={`${done} of ${tasks.length}`} />;
};

function callTitle(input: unknown): string {
	const args = (input ?? {}) as { op?: unknown; task?: unknown; phase?: unknown; items?: unknown; list?: unknown };
	const parts = [typeof args.op === "string" ? args.op : "update"];
	for (const name of [args.task, args.phase]) if (typeof name === "string" && name) parts.push(name);
	const items = Array.isArray(args.list)
		? args.list.reduce((n: number, phase: { items?: unknown[] }) => n + (Array.isArray(phase?.items) ? phase.items.length : 0), 0)
		: Array.isArray(args.items)
			? args.items.length
			: 0;
	if (items) parts.push(`${items} item${items === 1 ? "" : "s"}`);
	return parts.join(" ");
}

export const onTodoUse: Render<"ToolUse"> = async ($, e, next) => {
	if (e.props.tool !== TODO_TOOL_NAME) return next(e);
	const { Box, Text } = $.ui.resolve(e);
	return (
		<Box>
			<Text bold color={e.props.isErrored ? "error" : undefined}>
				{"Todo "}
			</Text>
			<Text dimColor>{callTitle(e.props.input)}</Text>
		</Box>
	);
};

export const onTodoCard: Render<"ToolResult"> = async ($, e, next) => {
	if (e.props.tool !== TODO_TOOL_NAME || e.props.isErrored) return next(e);
	const { value: card } = await cardOf($, e.props.tool_use_id);
	const view = card?.view;
	if (!view) return next(e);
	const { Box, Text, Link } = $.ui.resolve(e);
	// Links are drawn on the terminal only, and only while the `refLinks` setting is on; the engine draws the hyperlink (a Text takes no escape sequence).
	const linked = e.surface === "terminal" && runtime()?.settings.on("refLinks") !== false;
	// A ticket item's text starts with its ref (`<project>#<id>: action`): the ref is drawn once, in its place.
	const named = (task: Task) => task.content.startsWith(`${task.ref}: `);
	// The saved card holds no address (the daemon's changes between runs): the live plan supplies the current one, and a ref it has none for stays plain.
	const refOf = (task: Task) => {
		const url = linked ? runtime()?.core.todo.urlOf(task.ref) : undefined;
		return url ? <Link href={url}>{task.ref}</Link> : <Text dimColor>{task.ref}</Text>;
	};
	const phases = view.phases.filter(phase => phase.tasks.length > 0);
	const tasks = phases.flatMap(phase => phase.tasks);
	return (
		<Box flexDirection="column">
			<Box>
				<Text bold>
					Todo {doneCount(tasks)}/{tasks.length}{" "}
				</Text>
				<Text dimColor>{view.local ? "session-local" : (view.parent ?? "tickets")}</Text>
			</Box>
			{card?.notice && <Text color="warning">{card.notice}</Text>}
			{phases.map((phase, p) => (
				<Box key={`p${p}`} flexDirection="column">
					{phases.length > 1 && <Text dimColor>{phase.name}</Text>}
					{phase.tasks.map((task, t) => (
						<Box key={`p${p}.${t}`} flexDirection="column">
							<Box>
								<Text
									color={task.status === "completed" ? "success" : task.status === "blocked" ? "warning" : task.status === "in_progress" ? "claude" : undefined}
									dimColor={task.status === "pending" || task.status === "abandoned"}
								>
									{GLYPHS[task.status]}{" "}
								</Text>
								{named(task) && refOf(task)}
								<Text dimColor={closed(task)} strikethrough={task.status === "abandoned"}>
									{named(task) ? task.content.slice(task.ref.length) : task.content}
								</Text>
								{!named(task) && <Text dimColor>{" "}</Text>}
								{!named(task) && refOf(task)}
							</Box>
							{task.blocker && <Text color="warning"> ↳ {task.blocker}</Text>}
						</Box>
					))}
				</Box>
			))}
		</Box>
	);
};

// Typing is never held by Kata: the core's ticket lists answer from its cache, and the wait for a session's first fill runs
// beside the plugins beneath, not after them. An unreachable or failing Kata adds no rows.
async function ticketRows(
	rt: Runtime,
	e: { text: string; cursor: number },
	signal: AbortSignal
): Promise<{ text: string; label: string; description?: string }[]> {
	if (!rt.bound) return [];
	try {
		const line = e.text.slice(0, e.cursor).split("\n").pop() ?? "";
		const found = await rt.core.suggestTickets(line, signal);
		return (found?.items ?? []).map(item => ({ text: `${item.value} `, label: item.value, ...(item.description ? { description: item.description } : {}) }));
	} catch (error) {
		rt.debug(error);
		return [];
	}
}

export const onTickets: Hook<"prompt.autocomplete"> = async ($, e, next) => {
	const rt = runtime();
	const [beneath, ours] = await Promise.all([next(e), rt ? ticketRows(rt, e, next.signal) : []]);
	return ours.length ? { suggestions: [...beneath.suggestions, ...ours] } : beneath;
};

// The omp subcommands, answered by the core: the plan with no subcommand, takeover included. The text is for the person; the model's plan goes with the next prompt.
export const onTodoCommand: Hook<"command.run"> = async ($, e) => {
	try {
		const { rt, ctx } = await enter($);
		return { text: (await rt.core.todo.command(ctx, e.args)).text, isTextDisplayOnly: true };
	} catch (error) {
		return { text: todoFailed(error), isTextDisplayOnly: true };
	}
};

// /kata, for the person only: the text never reaches the model.
export const onKataCommand: Hook<"command.run"> = async ($, e) => {
	if (!parseKataCommand(e.args)) return { text: USAGE, isTextDisplayOnly: true };
	const { text, markdown } = await answerKataCommand(async () => {
		const { rt, ctx } = await enter($);
		const host = await $.session.version().then(v => `claude ${v.version}`, () => undefined);
		return kataCommand(rt.core.session, ctx, e.args, { attention: true, context: rt.carriesContract, harness: NAMESPACE, host });
	});
	return { text: markdown ?? text, isTextDisplayOnly: true };
};
