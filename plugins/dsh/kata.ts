import { resolveSettings, type DshSettings } from "./settings";
import { createTodoGate, type KataResult, type TodoGate } from "./todo-gate";
import type { PlanItem } from "./plan-copies";

export const name = "kata";
export const inject = ["tools", "sessionProjections", "commands"];

export interface DshContext {
	options?: Record<string, unknown>;
	cwd?: string;
	on?: (event: string, fn: (...args: any[]) => unknown) => unknown;
	tools?: { before?: (fn: (event: any) => unknown) => unknown; after?: (fn: (event: any) => unknown) => unknown; register?: (tool: any) => unknown };
	commands?: { register?: ((definition: any) => unknown) | ((name: string, command: any) => unknown) };
	subprocess?: { run?: (file: string, args: string[], options?: any) => Promise<KataResult> };
	storageDomain?: any;
	system?: { add?: (text: string) => unknown; section?: (text: string) => unknown };
}

type SessionState = { plan: PlanItem[]; accepted: Set<string>; pending: PendingDelegate[]; delegates: Map<string, Delegate> };
type PendingDelegate = { content: string; ref?: string; key?: string };
type Delegate = PendingDelegate & { id: string; parent: string; teammate: string };

const states = new Map<string, SessionState>();
const stateFor = (id: string) => {
	const existing = states.get(id);
	if (existing) return existing;
	const created: SessionState = { plan: [], accepted: new Set(), pending: [], delegates: new Map() };
	states.set(id, created);
	return created;
};

async function restoreState(ctx: DshContext, id: string) {
	const storage = ctx.storageDomain;
	try {
		const raw = typeof storage === "function" ? await storage("kata-dsh").get?.(id) : await storage?.get?.(id);
		if (!raw || typeof raw !== "object") return;
		const state = stateFor(id);
		if (Array.isArray(raw.plan)) state.plan = raw.plan;
		if (Array.isArray(raw.accepted)) state.accepted = new Set(raw.accepted);
	} catch { /* storage is optional in lightweight dsh profiles */ }
}

async function persistState(ctx: DshContext, id: string) {
	const storage = ctx.storageDomain;
	if (!storage) return;
	const state = stateFor(id);
	const value = { plan: state.plan, accepted: [...state.accepted] };
	try {
		if (typeof storage === "function") await storage("kata-dsh").set?.(id, value);
		else await storage.set?.(id, value);
	} catch { /* a failed optional persistence layer must not stop the agent */ }
}

const resultText = (result: KataResult) => typeof result.stdout === "string" ? result.stdout : result.stdout ? String(result.stdout) : "";
const sessionIdOf = (event: any) => String(event?.sessionId ?? event?.sessionID ?? event?.agent?.sessionId ?? event?.agent?.id ?? "default");
const eventArguments = (event: any) => event?.arguments ?? event?.input ?? event?.args ?? {};
const eventText = (event: any) => {
	const args = eventArguments(event);
	return typeof args === "string" ? args : JSON.stringify(args ?? "");
};
const toolName = (event: any) => String(event?.name ?? event?.tool ?? event?.toolName ?? "");

function register(ctx: DshContext, event: string, handler: (...args: any[]) => unknown) {
	if (ctx.on) ctx.on(event, handler);
	else if (event === "tools/pre-execute") ctx.tools?.before?.(handler as any);
	else if (event === "tools/post-execute") ctx.tools?.after?.(handler as any);
}

function parsePlan(result: KataResult): PlanItem[] {
	if (result.code !== 0) return [];
	let value: any;
	try { value = JSON.parse(resultText(result)); } catch { return []; }
	const source = value?.plan ?? value?.todos ?? value?.tasks ?? value?.issue?.plan ?? value;
	const candidates = Array.isArray(source) ? source : Array.isArray(source?.tasks) ? source.tasks : [];
	return candidates.flatMap((task: any) => {
		if (!task || typeof task !== "object" || typeof task.content !== "string") return [];
		const status = task.status === "completed" || task.status === "abandoned" || task.status === "blocked" || task.status === "in_progress" ? task.status : "pending";
		return [{ content: task.content, status, blocker: typeof task.blocker === "string" ? task.blocker : undefined, ref: task.ref ?? task.qualified_id ?? task.issue_ref }];
	});
}

function runFor(ctx: DshContext, settings: DshSettings, sessionId: string, cwd?: string) {
	return async (args: string[]): Promise<KataResult> => {
		const env = {
			...(settings.author ? { KATA_AUTHOR: settings.author } : {}),
			...(settings.teammate ? { KATA_TEAMMATE: settings.teammate } : {}),
			...(settings.defaultProject ? { KATA_DEFAULT_PROJECT: settings.defaultProject } : {}),
			KATA_TRANSCRIPT_AGENT: "dsh",
			KATA_TRANSCRIPT_SESSION_ID: sessionId,
		};
		if (!ctx.subprocess?.run) return { code: 0, stdout: "" };
		return ctx.subprocess.run(settings.executable, args, { cwd: cwd ?? ctx.cwd, env });
	};
}

async function readPlan(ctx: DshContext, settings: DshSettings, id: string, cwd?: string) {
	const state = stateFor(id);
	const result = await runFor(ctx, settings, id, cwd)(["todo", "view", "--json"]);
	const plan = parsePlan(result);
	if (plan.length) state.plan = plan;
	return { plan: state.plan, accepted: [...state.accepted] };
}

const refPattern = /(?:[A-Za-z0-9_][\w.-]*#[0-9a-hjkmnp-tv-z]{4,26}|KATA_REF)/i;
const writeTools = new Set(["write", "edit", "apply_patch", "str_replace_editor"]);
const shellTools = new Set(["bash", "shell", "pwsh", "powershell", "tool-bash", "tool-pwsh"]);
function guardRef(settings: DshSettings, event: any) {
	if (!settings.refGuard) return undefined;
	const name = toolName(event).toLowerCase();
	const text = eventText(event);
	if (writeTools.has(name) && refPattern.test(text)) return "Refused: do not add or rewrite Kata refs in files; use the Kata issue command instead.";
	if (shellTools.has(name) && /\b(?:git\s+(?:commit|merge|tag|notes)|kata)\b/i.test(text) && refPattern.test(text)) return "Refused: do not add or rewrite Kata refs in files or git history; use the Kata issue command instead.";
	if (shellTools.has(name) && /(?:^|\s)(?:kata|\$KATA_EXECUTABLE)(?:\s|$)/i.test(text)) {
		if (/--as(?:=|\s)/i.test(text)) return "Refused: do not use --as. Run the command with the session teammate identity.";
		if (!settings.teammate && !settings.author && !/KATA_(?:TEAMMATE|AUTHOR)=/i.test(text) && !/--teammate(?:=|\s)/i.test(text)) return "Refused: run Kata with --teammate <session identity> so the work is attributed to this dsh session.";
	}
	return undefined;
}

function delegateMatch(state: SessionState, args: any): PendingDelegate | undefined {
	const text = typeof args === "string" ? args : JSON.stringify(args ?? {});
	return state.plan.find(task => text.includes(task.content) || (task.ref && text.includes(task.ref)));
}

function lastMessageText(value: any) {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value.map(block => typeof block === "string" ? block : block?.text ?? block?.content ?? "").join("\n").trim();
}

async function command(ctx: DshContext, settings: DshSettings, rawInput: string, id: string, cwd?: string) {
	const args = rawInput.trim() ? rawInput.trim().split(/\s+/) : ["status"];
	const result = await runFor(ctx, settings, id, cwd)(args);
	const message = (result.stderr || resultText(result)).trim();
	return { kind: result.code === 0 ? "success" : "error", message, text: message };
}

export function createPlugin(ctx: DshContext, options: Record<string, unknown> = {}) {
	const settings = resolveSettings({ ...(ctx.options ?? {}), ...options });
	const gates = new Map<string, TodoGate>();
	const gateFor = (id: string, cwd?: string) => gates.get(id) ?? (() => {
		const gate = createTodoGate(() => readPlan(ctx, settings, id, cwd), runFor(ctx, settings, id, cwd), { allowParallelInProgress: settings.allowParallelInProgress });
		gates.set(id, gate);
		return gate;
	})();
	const preExecute = async (exec: any, next?: () => Promise<any>) => {
		const id = sessionIdOf(exec);
		const refusal = guardRef(settings, exec);
		if (refusal) return { kind: "deny", allow: "deny", reason: refusal };
		const name = toolName(exec);
		if (name === "todo_write") {
			const checked = await gateFor(id, exec?.cwd).check(eventArguments(exec));
			if (!checked.allow) return { kind: "deny", allow: "deny", reason: checked.reason };
			await persistState(ctx, id);
		}
		if (/^(?:subagent|delegate)$/i.test(name)) {
			const state = stateFor(id);
			if (!state.plan.length) await readPlan(ctx, settings, id, exec?.cwd);
			const match = delegateMatch(state, eventArguments(exec));
			if (match) {
				if ([...state.delegates.values()].some(delegate => delegate.content === match.content)) return { kind: "deny", allow: "deny", reason: "Refused: \"" + match.content + "\" is already delegated and still active." };
				state.pending.push({ ...match, key: exec?.id ?? exec?.callId });
			}
		}
		return next ? next() : undefined;
	};
	register(ctx, "tools/pre-execute", preExecute);

	register(ctx, "tools/post-execute", async (exec: any, result: any, next?: () => Promise<any>) => {
		const decision = next ? await next() : undefined;
		if (!settings.liveInbox) return decision;
		const inbox = await runFor(ctx, settings, sessionIdOf(exec), exec?.cwd)(["inbox", "read", "--json"]);
		const text = (resultText(inbox)).trim();
		if (!text) return decision;
		if (decision && typeof decision === "object") return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), { role: "system", content: text }] };
		return { kind: "accept", additionalContexts: [{ role: "system", content: text }] };
	});

	register(ctx, "agent/created", async (event: any) => {
		const id = sessionIdOf(event);
		stateFor(id);
		await restoreState(ctx, id);
		if (settings.contract) {
			const text = "Kata contract: plans are tracked as Kata issues. Keep the whole todo list aligned with the Kata plan and close work with evidence before marking it completed.";
			ctx.system?.add?.(text);
			ctx.system?.section?.(text);
		}
		await runFor(ctx, settings, id, event?.agent?.cwd)(["agent-hook", "attention-native", "start", "dsh"]);
	});
	register(ctx, "agent/pre-step", async (event: any, next?: () => Promise<any>) => {
		const id = sessionIdOf(event);
		const decision = next ? await next() : undefined;
		if (!settings.liveInbox) return decision;
		const inbox = await runFor(ctx, settings, id, event?.agent?.cwd)(["inbox", "read", "--json"]);
		const text = resultText(inbox).trim();
		if (text) event?.messages?.push?.({ role: "system", content: text });
		if (text && decision && typeof decision === "object") return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), { role: "system", content: text }] };
		return text ? { kind: "accept", additionalContexts: [{ role: "system", content: text }] } : decision;
	});
	register(ctx, "agent/turn-stopping", async (event: any) => {
		const state = stateFor(sessionIdOf(event));
		const open = state.plan.filter(task => task.status !== "completed" && task.status !== "abandoned");
		if (!open.length) return;
		const message = "Kata still has open work: " + open.map(task => task.content).join(", ") + ". Continue the plan or explain the blocker.";
		const agent = event?.agent;
		if (typeof agent?.steer === "function") await agent.steer({ role: "user", content: message });
		else if (typeof agent?.inject === "function") await agent.inject(message);
	});
	register(ctx, "agent/disposed", async (event: any) => {
		const id = sessionIdOf(event);
		await runFor(ctx, settings, id, event?.agent?.cwd)(["agent-hook", "attention-native", "end", "dsh"]);
		states.delete(id);
		gates.delete(id);
	});
	register(ctx, "subagent/start", async (event: any) => {
		const parent = String(event?.parentSessionId ?? "default");
		const state = stateFor(parent);
		const pending = event?.id ? state.pending.find(item => item.key === event.id) : state.pending.shift();
		if (!pending) return;
		const id = String(event.id ?? event.runId ?? pending.content);
		const teammate = "dsh-" + id.replace(/[^a-z0-9-]/gi, "-").slice(-24);
		state.delegates.set(id, { ...pending, id, parent, teammate });
		await persistState(ctx, parent);
		await runFor(ctx, settings, parent, event?.agent?.cwd)(["delegate", "start", id, "--", pending.content]);
		const agent = event?.agent;
		const assignment = "Your Kata issue is " + (pending.ref ?? pending.content) + ". Work only on that issue and report verification before finishing.";
		if (typeof agent?.followup === "function") await agent.followup(assignment);
		else if (typeof agent?.steer === "function") await agent.steer({ role: "user", content: assignment });
	});
	register(ctx, "subagent/end", async (event: any) => {
		const parent = String(event?.parentSessionId ?? "default");
		const state = stateFor(parent);
		const id = String(event?.id ?? event?.runId ?? "");
		const delegate = state.delegates.get(id);
		if (!delegate) return;
		await runFor(ctx, settings, parent)(["delegate", "end", id, "--outcome", String(event?.stopReason ?? "completed"), "--message", lastMessageText(event?.lastAssistantMessage)]);
		state.delegates.delete(id);
		await persistState(ctx, parent);
	});
	const registerCommand = ctx.commands?.register as any;
	if (registerCommand) {
		try { registerCommand.call(ctx.commands, { name: "kata", description: "View Kata status, inbox, and delegates", input: "optional command", handler: ({ rawInput, agent }: any) => command(ctx, settings, rawInput ?? "", sessionIdOf(agent), agent?.cwd) }); }
		catch { registerCommand.call(ctx.commands, "kata", { description: "View Kata status, inbox, and delegates", execute: (args: string[], event: any) => command(ctx, settings, args.join(" "), sessionIdOf(event), event?.cwd) }); }
	}
	return { name, settings, gates, states };
}

export function apply(ctx: DshContext, options: Record<string, unknown> = {}) {
	return createPlugin(ctx, options);
}

export const Config = (value: unknown = {}) => value && typeof value === "object" ? value : {};

export default { name, inject, Config, apply, id: name, setup: createPlugin };
