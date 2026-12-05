import { resolveSettings, type DshSettings } from "./settings";
import { createTodoGate, type KataResult, type TodoGate } from "./todo-gate";
import type { PlanItem } from "./plan-copies";
import { qualify, wholeRef } from "./refs";
import type { InboxCounts } from "./inbox";
import { assignedName, commandContext, commandSegments } from "./shell-lex";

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
	agents?: { get?: (id: string) => any };
	system?: { add?: (text: string) => unknown; section?: (text: string) => unknown };
}

type SessionState = { plan: PlanItem[]; planReadFailed?: boolean; planRead?: Promise<void>; accepted: Set<string>; pending: PendingDelegate[]; delegates: Map<string, Delegate>; loaded: boolean; saved?: Promise<void>; inbox?: { at: number; pending?: Promise<string>; view?: InboxCounts } };
type PendingDelegate = { content: string; ref?: string; key?: string; childKey?: string; createdAt: number };
type Delegate = PendingDelegate & { id: string; runId?: string; parent: string; teammate: string };

const states = new Map<string, SessionState>();
const sessionTeammates = new Map<string, string>();
const stateFor = (id: string) => {
	const existing = states.get(id);
	if (existing) return existing;
	const created: SessionState = { plan: [], accepted: new Set(), pending: [], delegates: new Map(), loaded: false };
	states.set(id, created);
	return created;
};

async function restoreState(ctx: DshContext, id: string) {
	const state = stateFor(id);
	if (state.loaded) return;
	state.loaded = true;
	const storage = ctx.storageDomain;
	try {
		const domain = typeof storage?.open === "function" ? await storage.open({ name: "kata-dsh" }) : typeof storage === "function" ? storage("kata-dsh") : storage;
		const table = domain?.table?.("sessions") ?? domain?.table?.("state");
		const raw = await (table?.get?.(id) ?? domain?.get?.(id));
		if (!raw || typeof raw !== "object") return;
		if (Array.isArray(raw.plan)) state.plan = raw.plan.filter((task: any) => task && typeof task.content === "string");
		if (Array.isArray(raw.accepted)) state.accepted = new Set(raw.accepted.filter((value: unknown): value is string => typeof value === "string"));
		if (Array.isArray(raw.pending)) state.pending = raw.pending.filter((item: any) => item && typeof item.content === "string").map((item: any) => ({ ...item, createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now() }));
		if (Array.isArray(raw.delegates)) {
			state.delegates = new Map(raw.delegates.filter((item: any) => item && typeof item.id === "string").map((item: any) => [item.id, item]));
			for (const delegate of state.delegates.values()) sessionTeammates.set(delegate.id, delegate.teammate);
		}
	} catch { /* storage is optional in lightweight dsh profiles */ }
}

async function persistState(ctx: DshContext, id: string) {
	const storage = ctx.storageDomain;
	if (!storage) return;
	const state = stateFor(id);
	const value = { plan: state.plan.map(task => ({ ...task })), accepted: [...state.accepted], pending: state.pending.map(item => ({ ...item })), delegates: [...state.delegates.values()].map(delegate => ({ ...delegate })) };
	const write = async () => {
		try {
			const domain = typeof storage?.open === "function" ? await storage.open({ name: "kata-dsh" }) : typeof storage === "function" ? storage("kata-dsh") : storage;
			const table = domain?.table?.("sessions") ?? domain?.table?.("state");
			if (table?.put) await table.put(id, value);
			else await domain?.set?.(id, value);
		} catch { /* a failed optional persistence layer must not stop the agent */ }
	};
	state.saved = (state.saved ?? Promise.resolve()).then(write, write);
	await state.saved;
}

const resultText = (result: KataResult) => typeof result.stdout === "string" ? result.stdout : result.stdout ? String(result.stdout) : "";
const sessionIdOf = (event: any) => String(event?.agent?.session?.id ?? event?.sessionId ?? event?.sessionID ?? event?.id ?? "default");
const eventArguments = (event: any) => event?.arguments ?? event?.input ?? event?.args ?? {};
const eventText = (event: any) => {
	const args = eventArguments(event);
	if (typeof args === "string") return args;
	if (args && typeof args === "object") return [JSON.stringify(args), args.command, args.CommandLine, args.cmd].filter(value => typeof value === "string").join("\n");
	return JSON.stringify(args ?? "");
};
const toolName = (event: any) => String(event?.name ?? event?.tool ?? event?.toolName ?? "");

function register(ctx: DshContext, event: string, handler: (...args: any[]) => unknown) {
	if (ctx.on) ctx.on(event, handler);
	else if (event === "tools/pre-execute") ctx.tools?.before?.(handler as any);
	else if (event === "tools/post-execute") ctx.tools?.after?.(handler as any);
}

function parsePlan(result: KataResult, project?: string): PlanItem[] | undefined {
	if (result.code !== 0) return undefined;
	if (!resultText(result).trim()) return undefined;
	let value: any;
	try { value = JSON.parse(resultText(result)); } catch { return undefined; }
	const source = value?.plan ?? value?.todos ?? value?.tasks ?? value?.issue?.plan ?? value;
	const candidates = Array.isArray(source) ? source : Array.isArray(source?.tasks) ? source.tasks : undefined;
	if (!candidates) return undefined;
	const parsed: PlanItem[] = [];
	for (const task of candidates) {
		if (!task || typeof task !== "object" || typeof task.content !== "string" || !task.content.trim()) return undefined;
		if (task.status !== undefined && !["completed", "abandoned", "blocked", "in_progress", "pending"].includes(task.status)) return undefined;
		const status = task.status ?? "pending";
		const rawRef = task.ref ?? task.qualified_id ?? task.issue_ref;
		parsed.push({ content: task.content, status, blocker: typeof task.blocker === "string" ? task.blocker : undefined, ref: typeof rawRef === "string" && rawRef.trim() ? qualify(rawRef.trim(), project) : undefined });
	}
	return parsed;
}

function runFor(ctx: DshContext, settings: DshSettings, sessionId: string, cwd?: string) {
	return async (args: string[]): Promise<KataResult> => {
		const env = {
			...(settings.author ? { KATA_AUTHOR: settings.author } : {}),
			...((sessionTeammates.get(sessionId) ?? settings.teammate) ? { KATA_TEAMMATE: sessionTeammates.get(sessionId) ?? settings.teammate } : {}),
			...(settings.defaultProject ? { KATA_DEFAULT_PROJECT: settings.defaultProject } : {}),
			KATA_TRANSCRIPT_AGENT: "dsh",
			KATA_TRANSCRIPT_SESSION_ID: sessionId,
		};
		if (!ctx.subprocess?.run) return { code: 1, stdout: "" };
		return ctx.subprocess.run(settings.executable, args, { cwd: cwd ?? ctx.cwd, env });
	};
}

const attentionArgs = (mode: "start" | "end", settings: DshSettings, id: string) =>
	["agent-hook", "attention-native", "dsh", mode, "--session", id, "--host-pid", String(process.pid), "--ref", settings.ref ?? ""];

async function readInbox(ctx: DshContext, settings: DshSettings, id: string, cwd?: string): Promise<string> {
	const state = stateFor(id), now = Date.now();
	if (state.inbox?.pending) return state.inbox.pending;
	if (state.inbox && now - state.inbox.at < 500) return "";
	const pending = runFor(ctx, settings, id, cwd)(["inbox", "read", "--json"]).then(result => resultText(result).trim()).catch(() => "");
	state.inbox = { at: now, pending };
	const text = await pending;
	state.inbox = { at: Date.now() };
	return text;
}

async function assignDelegate(ctx: DshContext, settings: DshSettings, delegate: Delegate, cwd?: string) {
	if (!delegate.ref) return true;
	const run = runFor(ctx, settings, delegate.parent, cwd);
	const teammate = delegate.teammate;
	try {
		const claimed = await run(["claim", delegate.ref, "--if-unowned", "--teammate", teammate]);
		if (claimed.code !== 0) return false;
		for (const args of [
			["meta", "set", delegate.ref, "teammate", teammate],
			["meta", "set", delegate.ref, "dsh.subagent_id", delegate.id],
			["meta", "set", delegate.ref, "dsh.parent_agent_id", delegate.parent],
			["meta", "set", delegate.ref, "dsh.status", "running"],
			["meta", "set", delegate.ref, "todo.status", "in_progress"],
		]) {
			const written = await run(args);
			if (written.code !== 0) return false;
		}
		return true;
	} catch {
		return false;
	}
}

async function finishDelegate(ctx: DshContext, settings: DshSettings, delegate: Delegate, outcome: string, cwd?: string) {
	if (!delegate.ref) return;
	const run = runFor(ctx, settings, delegate.parent, cwd);
	await run(["meta", "set", delegate.ref, "dsh.status", outcome]);
	await run(["meta", "unset", delegate.ref, "dsh.subagent_id"]);
	await run(["meta", "unset", delegate.ref, "dsh.parent_agent_id"]);
}

async function readPlan(ctx: DshContext, settings: DshSettings, id: string, cwd?: string) {
	const state = stateFor(id);
	if (state.planRead) { await state.planRead; return { plan: state.plan, accepted: [...state.accepted] }; }
	state.planRead = (async () => {
		try {
			const result = await runFor(ctx, settings, id, cwd)(["todo", "view", "--json"]);
			const plan = parsePlan(result, settings.defaultProject);
			if (plan) { state.plan = plan; state.loaded = true; state.planReadFailed = false; }
			else { state.plan = []; state.planReadFailed = true; }
		} catch {
			state.plan = [];
			state.planReadFailed = true;
		}
	})();
	try { await state.planRead; }
	finally { state.planRead = undefined; }
	return { plan: state.plan, accepted: [...state.accepted] };
}

const writeTools = new Set(["write", "edit", "tool-write", "tool-edit", "apply_patch", "str_replace_editor"]);
const shellTools = new Set(["bash", "shell", "pwsh", "powershell", "tool-bash", "tool-pwsh"]);
const kataExecutable = (word: string, settings: DshSettings) => word === "kata" || word === settings.executable || word.endsWith("/kata") || word === "$KATA_EXECUTABLE";
const optionValues = (words: string[], name: string): string[] => {
	const values: string[] = [];
	for (let index = 0; index < words.length; index++) {
		const word = words[index]!;
		if (word.startsWith(`${name}=`)) values.push(word.slice(name.length + 1));
		if (word === name && words[index + 1] !== undefined) values.push(words[index + 1]!);
	}
 return values;
};
function shellKataCalls(text: string, settings: DshSettings) {
	try {
		return commandSegments(text).flatMap(segment => {
			const context = commandContext(segment.words), executable = context && segment.words[context.index]?.value;
			if (!context || !executable || !kataExecutable(executable, settings)) return [];
			return [{ assignments: context.assignments.map(word => word.value), args: segment.words.slice(context.index + 1).map(word => word.value) }];
		});
	} catch {
		return [];
	}
}
function guardRef(settings: DshSettings, state: SessionState, event: any, sessionId: string) {
	if (!settings.refGuard) return undefined;
	const name = toolName(event).toLowerCase();
	const text = eventText(event);
	if (state.planReadFailed && (writeTools.has(name) || shellTools.has(name))) return "Refused: Kata plan could not be read; retry after Kata is available.";
	const known = state.plan.flatMap(task => task.ref ? [task.ref, task.ref.split("#").at(-1)!] : []);
	const project = settings.defaultProject?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const qualified = project ? new RegExp(`(?<![\\w./#-])${project}#[0-9a-hjkmnp-tv-z]{4,26}(?![\\w-])`, "i").test(text) : false;
	const hasKnownRef = qualified || known.some(ref => wholeRef(ref, "i").test(text));
	if (writeTools.has(name) && hasKnownRef) return "Refused: do not add or rewrite Kata refs in files; use the Kata issue command instead.";
	if (shellTools.has(name) && /\bgit\s+(?:commit|merge|tag|notes)\b/i.test(text) && hasKnownRef) return "Refused: do not add or rewrite Kata refs in files or git history; use the Kata issue command instead.";
	if (shellTools.has(name)) {
		const calls = shellKataCalls(text, settings);
		if (calls.length) {
			const teammate = sessionTeammates.get(sessionId) ?? settings.teammate ?? `dsh-${sessionId}`;
			for (const call of calls) {
				if (state.planReadFailed) return "Refused: Kata plan could not be read; retry after Kata is available.";
				if (call.args.some(arg => arg === "--as" || arg.startsWith("--as="))) return "Refused: do not use --as. Run the command with the session teammate identity.";
				const assignedTeammates = call.assignments.filter(word => assignedName(word) === "KATA_TEAMMATE").map(word => word.slice(word.indexOf("=") + 1));
				const optionTeammates = optionValues(call.args, "--teammate");
				if (call.assignments.some(value => value.startsWith("KATA_TEAMMATE+=")) || (assignedTeammates.length === 0 && optionTeammates.length === 0) || assignedTeammates.some(value => value !== teammate) || optionTeammates.some(value => value !== teammate) || (assignedTeammates.length > 0 && optionTeammates.length > 0 && assignedTeammates.at(-1) !== optionTeammates.at(-1))) {
					return `Refused: run Kata with --teammate ${teammate} so the work is attributed to this dsh session.`;
				}
			}
		}
	}
	return undefined;
}

function delegateMatch(state: SessionState, args: any): PlanItem | undefined {
	const text = typeof args === "string" ? args : JSON.stringify(args ?? {});
	const lower = text.toLowerCase();
	const matches = state.plan.filter(task => {
		const content = task.content.trim(), title = content.toLowerCase(), escaped = content.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const titleNamed = lower.trim() === title || new RegExp(`["']\\s*${escaped}\\s*["']`, "i").test(text)
			|| content.split(/\s+/).length >= 3 && new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "i").test(text);
		return titleNamed || !!task.ref && wholeRef(task.ref, "i").test(text);
	});
	return matches.sort((a, b) => b.content.length - a.content.length)[0];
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
		const state = stateFor(id);
		const name = toolName(exec);
		if (name === "todo_write" || /^(?:subagent|subagent_fork|delegate)$/i.test(name) || shellTools.has(name.toLowerCase()) || writeTools.has(name.toLowerCase())) {
			await readPlan(ctx, settings, id, exec?.cwd);
		}
		const refusal = guardRef(settings, state, exec, id);
		if (refusal) return { kind: "deny", allow: "deny", reason: refusal };
		if (name === "todo_write") {
			if (state.planReadFailed) return { kind: "deny", allow: "deny", reason: "Kata plan could not be read; retry after Kata is available." };
			const gate = gateFor(id, exec?.cwd);
			const checked = await gate.check(eventArguments(exec));
			if (!checked.allow) return { kind: "deny", allow: "deny", reason: checked.reason };
			state.accepted = new Set(gate.accepted);
			await readPlan(ctx, settings, id, exec?.cwd);
			if (state.planReadFailed) return { kind: "deny", allow: "deny", reason: "Kata plan could not be read; retry after Kata is available." };
			await persistState(ctx, id);
		}
		if (/^(?:subagent|subagent_fork|delegate)$/i.test(name)) {
			const state = stateFor(id);
			const cutoff = Date.now() - 60_000;
			state.pending = state.pending.filter(item => item.createdAt >= cutoff);
			const key = exec?.id ?? exec?.callId ?? exec?.toolCallId ?? exec?.runId;
			const match = delegateMatch(state, eventArguments(exec));
			if (state.planReadFailed) return { kind: "deny", allow: "deny", reason: "Kata plan could not be read; retry after Kata is available." };
			if (match) {
				if (!key) return { kind: "deny", allow: "deny", reason: "Refused: delegate call has no correlation id." };
				if ([...state.delegates.values()].some(delegate => delegate.content === match.content) || state.pending.some(delegate => delegate.content === match.content)) return { kind: "deny", allow: "deny", reason: "Refused: \"" + match.content + "\" is already delegated and still active." };
				state.pending.push({ ...match, key, createdAt: Date.now() });
			}
		}
		return next ? next() : undefined;
	};
	register(ctx, "tools/pre-execute", preExecute);

	register(ctx, "tools/post-execute", async (exec: any, result: any, next?: () => Promise<any>) => {
		if (typeof result === "function" && !next) { next = result; result = undefined; }
		let decision: any;
		try {
			decision = next ? await next() : undefined;
		} finally {
		if (/^(?:subagent|subagent_fork|delegate)$/i.test(toolName(exec))) {
			const state = stateFor(sessionIdOf(exec));
			const failed = result?.error || result?.isError || result?.code > 0;
			const key = exec?.id ?? exec?.callId ?? exec?.toolCallId ?? exec?.runId;
			const childKey = result?.runId ?? result?.childRunId ?? result?.childSessionId ?? result?.sessionId;
			if (failed) {
				if (key) state.pending = state.pending.filter(item => item.key !== key);
				else if (state.pending.length === 1) state.pending = [];
			}
			else if (childKey && key) {
				const pending = key ? state.pending.find(item => item.key === key) : state.pending.length === 1 ? state.pending[0] : undefined;
				if (pending) pending.childKey = childKey;
			}
			await persistState(ctx, sessionIdOf(exec));
		}
		}
		if (!settings.liveInbox) return decision;
		const text = await readInbox(ctx, settings, sessionIdOf(exec), exec?.agent?.session?.cwd ?? exec?.cwd);
		if (!text) return decision;
		const message = { role: "user", content: [{ type: "text", text }], source: { kind: "plugin", plugin: "kata-dsh" } };
		if (decision && typeof decision === "object") return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), message] };
		return { kind: "accept", additionalContexts: [message] };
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
		await runFor(ctx, settings, id, event?.agent?.session?.cwd ?? event?.agent?.cwd)(attentionArgs("start", settings, id));
	});
	register(ctx, "agent/pre-step", async (event: any, next?: () => Promise<any>) => {
		const id = sessionIdOf(event);
		const decision = next ? await next() : undefined;
		if (!settings.liveInbox) return decision;
		const text = await readInbox(ctx, settings, id, event?.agent?.session?.cwd ?? event?.agent?.cwd);
		if (!text) return decision;
		const message = { role: "user", content: [{ type: "text", text }], source: { kind: "plugin", plugin: "kata-dsh" } };
		if (decision && typeof decision === "object") return { ...decision, messages: [...(decision.messages ?? event?.messages ?? []), message] };
		return { kind: "accept", messages: [...(event?.messages ?? []), message] };
	});
	register(ctx, "agent/turn-stopping", async (event: any) => {
		const id = sessionIdOf(event);
		const state = stateFor(id);
		await readPlan(ctx, settings, id, event?.agent?.cwd);
		if (state.planReadFailed) {
			const message = "Kata plan could not be read; retry before stopping.";
			if (typeof event?.agent?.steer === "function") await event.agent.steer({ role: "user", content: message });
			else if (typeof event?.agent?.inject === "function") await event.agent.inject(message);
			return;
		}
		const open = state.plan.filter(task => task.status !== "completed" && task.status !== "abandoned");
		if (!open.length) return;
		const message = "Kata still has open work: " + open.map(task => task.content).join(", ") + ". Continue the plan or explain the blocker.";
		const agent = event?.agent;
		if (typeof agent?.steer === "function") await agent.steer({ role: "user", content: message });
		else if (typeof agent?.inject === "function") await agent.inject(message);
	});
	register(ctx, "agent/disposed", async (event: any) => {
		const id = sessionIdOf(event);
		const state = stateFor(id);
		for (const delegate of state.delegates.values()) await finishDelegate(ctx, settings, delegate, "aborted", event?.agent?.session?.cwd ?? event?.agent?.cwd).catch(() => {});
		for (const delegate of state.delegates.values()) sessionTeammates.delete(delegate.id);
		sessionTeammates.delete(id);
		state.delegates.clear(); state.pending = [];
		await persistState(ctx, id);
		states.delete(id);
		gates.delete(id);
		await runFor(ctx, settings, id, event?.agent?.session?.cwd ?? event?.agent?.cwd)(attentionArgs("end", settings, id)).catch(() => {});
	});
	register(ctx, "subagent/start", async (event: any) => {
		const parent = String(event?.parentSessionId ?? "default");
		const state = stateFor(parent);
		const keys = [event?.callId, event?.toolCallId, event?.parentCallId, event?.runId].filter(Boolean).map(String);
		const index = keys.length ? state.pending.findIndex(item => keys.includes(item.key ?? "") || keys.includes(item.childKey ?? "")) : -1;
		if (index < 0) return;
		const [pending] = state.pending.splice(index, 1);
		if (!pending) return;
		const id = String(event.id);
		const teammate = "dsh-" + id.replace(/[^a-z0-9-]/gi, "-").slice(-24);
		const delegate = { ...pending, id, runId: String(event.runId ?? id), parent, teammate };
		if (!await assignDelegate(ctx, settings, delegate, event?.cwd ?? ctx.cwd)) {
			state.pending.unshift(pending);
			await persistState(ctx, parent);
			return;
		}
		sessionTeammates.set(id, teammate);
		state.delegates.set(id, delegate);
		await persistState(ctx, parent);
	});
	register(ctx, "subagent/end", async (event: any) => {
		const parent = String(event?.parentSessionId ?? "default");
		const state = stateFor(parent);
		const id = String(event?.id ?? "");
		const delegate = state.delegates.get(id);
		if (!delegate) return;
		await finishDelegate(ctx, settings, delegate, String(event?.stopReason ?? "completed"), event?.cwd ?? ctx.cwd);
		state.delegates.delete(id);
		sessionTeammates.delete(id);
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
