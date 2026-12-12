import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createAsides } from "../core/asides";
import { createKataCore, entryName, PROMPT_TAGS, TODO_COMMAND_HELP, TODO_COMMANDS, TODO_SCHEMA, type Lead, type ShutdownReason } from "../core/kata-core";
import { mcpCarriesTeammate } from "../core/mcp";
import { delegateWhere } from "../core/kata-toml";
import { DESCRIPTION, TODO_WORDING } from "../core/wording";
import type { ChildParent } from "../core/pi-child";
import { NO_JOB } from "../core/kata-cli";
import { debugTo, executableSettingOf, readSetting, settingByName, settingsReport, transcriptEnv, type CoreEnvName, type Platform } from "../core/platform";
import { execKata, exportTranscriptSession, nodePlatform, spawnEvents } from "../core/node-host";
import { recordStore, spawnText, type DelegateRecord } from "../core/delegates";
import { delegateKeys, isRecord, isSessionAddress, lastText } from "../core/model";
import { quote } from "../core/shell-lex";
import { answerKataCommand, completions, KATA_DESCRIPTION, KATA_SUBCOMMAND_HELP, kataCommand, MAIN_ONLY } from "../core/session-status";

const NAMESPACE = "pi";
// A pi child's `Kata task:` line makes no item (its core reads the lead's plan, not its own), so a refusal offers no such line.
const PI_WORDING = { ...TODO_WORDING, ownItem: undefined };
// The version `/kata status` reports; the package manifest's, which tests/tooling/packaging.test.ts keeps equal.
const PLUGIN_VERSION = "3.8.0";
const DELEGATE_ENTRY = entryName(NAMESPACE, "delegate");
const SELF = fileURLToPath(import.meta.url);

// A setting as pi reads it (variables only; the executable and the debug file also take omp's names), live per access: tests and users change the environment while pi runs.
export const piSetting = (name: string, env: Record<string, string | undefined> = process.env) => readSetting(settingByName(name)!, "pi", { variable: variable => env[variable] });

// Match the native adapter's capability/scope selection, including a project
// root boundary. Recheck at prompt time: either factory can load first.
function nativeContractActive(cwd: string): boolean {
	const registry = (globalThis as any)[Symbol.for("kata.pi.native.v1")];
	for (const adapter of registry?.adapters?.values?.() ?? []) {
		const options = adapter?.options;
		if (!options?.contract) continue;
		if (options.scope === "user") return true;
		if (options.scope !== "project" || typeof options.workspace !== "string") continue;
		const relative = path.relative(options.workspace, path.resolve(cwd));
		if (relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) return true;
	}
	return false;
}

type PiParent = ChildParent & { pid: number; provider?: string; model?: string; thinking?: string };

// The marker a main session exports to the children it starts; a child accepts one that names another process.
const PARENT_VAR = "KATA_PI_PARENT";
const buildParent = (parent: PiParent): string => JSON.stringify(parent);
function validMarker(marker: any): marker is PiParent {
	return !!marker && Number.isInteger(marker.pid) && typeof marker.sessionId === "string" && typeof marker.workspace === "string" && typeof marker.teammate === "string";
}
function parseParent(raw: string | undefined): PiParent | undefined {
	try {
		const marker = JSON.parse(raw || "null");
		if (validMarker(marker) && marker.pid !== process.pid) return marker;
	} catch { /* An invalid marker grants no parent binding. */ }
	return undefined;
}

// The marker a pi-subagents lead hands this session through `options.extensionBindings`: the session is a child whatever process it runs in.
const BINDING = "kata-pi/1";
function boundParent(): PiParent | undefined {
	try { const marker = JSON.parse(process.env.PI_SUBAGENT_EXTENSION_BINDINGS || "null")?.[BINDING]; return validMarker(marker) ? marker : undefined; }
	catch { return undefined; }
}

// pi-subagents' API for loading this file into the children a session starts. Found next to kata-pi, else in pi's package folder; none when pi-subagents is not installed.
async function requiredChildApi(): Promise<((input: { sessionId: string; extensions: { id: string; path: string }[] }) => { dispose(): void }) | undefined> {
	const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
	for (const from of [import.meta.url, path.join(agentDir, "npm", "package.json")]) {
		// The specifier resolves at run time from either folder, so a static import cannot name it.
		try { return (await import(pathToFileURL(createRequire(from).resolve("pi-subagents/required-child-extensions")).href)).registerRequiredChildExtensions; }
		catch { /* not installed there */ }
	}
	return undefined;
}

// A pi session is the main session, a child of one, or a child whose lead Kata does not answer for: that one is main now
// but still holds the lead's inbox address, so it never follows or reads it.
type Role = { kind: "main" } | { kind: "child"; parent: PiParent } | { kind: "fell-back" };

// OMP also discovers legacy pi manifests and hands their extensions a host with `zod`, which pi's does not have.
const runsInOmp = (pi: ExtensionAPI): boolean => !!(pi as any).zod;

// A child pi started without its own model flags runs on the parent's model,
// not on the configured default (which may have no working login).
function inheritsModel(argv: string[]): { model: boolean; thinking: boolean } {
	return { model: !argv.some(a => /^--(?:model|models|provider)(?:=|$)/.test(a)), thinking: !argv.some(a => /^--thinking(?:=|$)/.test(a)) };
}

// A command that runs pi (by name or path) in command position, after any
// env/nohup-style prefixes and assignments, or at the start of a quoted script
// (`bash -c "pi -p ..."`), may launch a child that needs the lead's parent.
// Arguments such as `grep pi` or `which pi` do not.
const PI_LAUNCH = /(?:^|[;&|(`\n]|\$\(|\b(?:ba|z|da|k)?sh\s+(?:-[a-z]+\s+)*-[a-z]*c\s+['"])\s*(?:(?:env|nohup|exec|command|time|setsid|caffeinate)\s+|[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s;&|]*)\s+)*(?:[^\s;&|()'"`]*\/)?pi(?=$|[\s;&|)])/;
export const launchesPi = (command: string) => PI_LAUNCH.test(command);

// pi 1.2+ also starts a run from a custom message.
function startingText(event: BeforeAgentStartEvent): string {
	if ("prompt" in event && typeof event.prompt === "string") return event.prompt;
	const content = "message" in event ? event.message?.content : undefined;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.filter((part) => part?.type === "text").map((part) => part.text).join("\n");
	return "";
}

export default async function piKata(pi: ExtensionAPI, runtime: { execKata: typeof execKata } = { execKata }) {
	// OMP loads this manifest too. Do not register a second todo tool there, or even ask its loader to resolve pi's TypeBox dependency.
	if (runsInOmp(pi)) return;
	const bound = boundParent();
	const initial = bound ?? parseParent(process.env[PARENT_VAR]);
	// A process that hosts other sessions too (a pi-subagents foreground child in its lead's process, or a background runner) is not this session's to write.
	const shared = bound !== undefined || process.env.PI_SUBAGENT_RUNNER_PID === String(process.pid);
	const overlay = new Map<string, string | undefined>();
	const instanceEnv: Platform["env"] = shared
		? { get: name => overlay.has(name) ? overlay.get(name) : process.env[name], set: (name, value) => { overlay.set(name, value); } }
		: nodePlatform.env;
	const platform: Platform = { ...nodePlatform, env: instanceEnv };
	let role: Role = initial ? { kind: "child", parent: initial } : { kind: "main" };
	const childParent = () => role.kind === "child" ? role.parent : undefined;
	// Kata's native adapter may supply the contract and the inbox here; a child never defers to it.
	const nativeSupplies = (cwd: string) => role.kind !== "child" && nativeContractActive(cwd);
	const explicit = initial ? undefined : process.env.KATA_REF;
	// An inherited lead ref is not the child's assigned issue. Keep this binding
	// isolation separate from the native adapter's session-attention ownership.
	if (initial) instanceEnv.set("KATA_REF", undefined);
	const debug = debugTo(String(piSetting("debugFile").value), nodePlatform.appendFile);
	let current: DelegateRecord | undefined;
	function savedOf(ctx: ExtensionContext): { record: DelegateRecord; marker?: PiParent } | undefined {
		const data = (ctx.sessionManager.getBranch() as any[]).filter(e => e.type === "custom" && e.customType === DELEGATE_ENTRY && e.data?.id === ctx.sessionManager.getSessionId()).at(-1)?.data;
		if (!data) return undefined;
		const { parentMarker: marker, ...record } = data;
		return { record, marker };
	}
	const store = recordStore(
		() => new Map<string, DelegateRecord>(current ? [[current.id, current]] : []),
		ctx => {
			if (current?.sessionId !== ctx.sessionManager.getSessionId()) current = savedOf(ctx)?.record ?? current;
			return current?.sessionId === ctx.sessionManager.getSessionId() ? current : undefined;
		},
		record => { current = record; pi.appendEntry(DELEGATE_ENTRY, { ...record, parentMarker: childParent() }); },
	);
	const { Type } = await import("typebox");
	const piVersion = await import("@earendil-works/pi-coding-agent").then(host => host.VERSION, () => undefined);
	const EXECUTABLE_VARS = settingByName("executable")!.hosts.pi!.vars!;
	const executable = String(piSetting("executable").value);
	// The folder of a main session that may follow the live inbox, set at session start.
	let liveCwd: string | undefined, liveCtx: ExtensionContext | undefined;
	// A turn is running between the end of our `before_agent_start` and `agent_end`. pi reports itself busy during a turn start's setup too, where a message is queued into the run that is starting and so cannot be judged by that same turn start.
	let running = false;
	const asides = createAsides();
	let ownMarker: PiParent | undefined;
	let childLoading: { dispose(): void } | undefined;
	const core = createKataCore({
		platform,
		get liveInbox() {
			const cwd = liveCwd;
			if (cwd === undefined || piSetting("liveInbox").value === false) return undefined;
			// pi gives no answer for a message (and no signal when it drops one, as on Esc, which clears its queues): a request counts as delivered once the message is on the session branch (see `before_agent_start`); one sent during a turn must be there by the next turn start, one sent otherwise by the turn start after its own.
			return { spawn: spawnEvents, deliver: (text: string, done: (committed: boolean) => void) => {
				if (nativeSupplies(cwd)) return done(false);
				asides.deliver(() => { pi.sendMessage({ customType: "kata.inbox", content: text, display: true }, { triggerTurn: true, deliverAs: "steer" }); }, text, liveCtx?.sessionManager.getBranch().length ?? 0, running && liveCtx?.isIdle?.() !== true, done);
			} };
		},
		exec: (file, args, { ctx: _ctx, env, ...options }) => {
			const extra = shared ? { ...Object.fromEntries([...overlay].map(([name, value]) => [name, value ?? ""])), ...env } : env;
			return (extra && Object.keys(extra).length) || options.input !== undefined ? runtime.execKata(file, args, { ...options, env: extra }) : pi.exec(file, args, options);
		},
		appendEntry: (...args) => pi.appendEntry(...args),
		getSessionName: () => pi.getSessionName(),
		allowUI: ctx => ctx.hasUI === true,
		isMain: () => role.kind !== "child",
		delegateStore: store,
	}, { namespace: NAMESPACE, executable, executableVars: EXECUTABLE_VARS, executableSetting: executableSettingOf("pi"), wording: PI_WORDING, explicitRef: () => childParent() ? undefined : explicit, debugFile: String(piSetting("debugFile").value), settingsReport: () => settingsReport("pi", { variable: name => process.env[name] }), delegateHost: { alsoHeldBy: [delegateKeys("omp").subagent] },
		sessionInbox: () => role.kind === "main" && !shared && piSetting("sessionInbox").value !== false ? "pi" : undefined });

	let lead: Lead = { workspace: path.resolve(process.cwd()) };
	// pi diffs the `kata_todo` section against the last one the conversation holds and appends a changed one. `placed`: the text
	// last given to pi (null: none, undefined: not known since the conversation changed). `held`: the plan section text of the lead's
	// last `todo` result, which the model already read.
	let placed: string | null | undefined, held: string | undefined;
	const forgetTodo = () => { placed = held = undefined; };
	function follow(next: Lead, ctx: ExtensionContext) {
		if (role.kind !== "child") { lead = next; exportParent(ctx); }
	}
	function parentMarker(ctx: ExtensionContext): PiParent {
		const child = childParent();
		if (child && !current?.ref) return { ...child, via: instanceEnv.get("KATA_TEAMMATE") };
		return { pid: process.pid, sessionId: ctx.sessionManager.getSessionId(),
			ref: child ? current?.ref : lead.parent || explicit,
			workspace: child ? current?.binding?.workspace || child.workspace : lead.workspace || path.resolve(ctx.cwd),
			label: child ? current?.binding?.label || child.label : lead.label,
			teammate: instanceEnv.get("KATA_TEAMMATE") || "",
			inbox: isSessionAddress(instanceEnv.get("KATA_INBOX_USER") || "") ? instanceEnv.get("KATA_INBOX_USER") : core.session.address(),
			...(ctx.model ? { provider: ctx.model.provider, model: ctx.model.id, thinking: pi.getThinkingLevel?.() } : {}) };
	}
	function exportParent(ctx: ExtensionContext) {
		ownMarker = parentMarker(ctx);
		if (!shared) process.env[PARENT_VAR] = buildParent(ownMarker);
	}

	function sharedPrefix(ctx: ExtensionContext): string {
		const set = (name: string, value: string | undefined) => value ? `export ${name}=${quote(value)}; ` : `unset ${name}; `;
		const pair = transcriptEnv(instanceEnv, NAMESPACE, ctx.sessionManager.getSessionId());
		return `unset PI_SUBAGENT_EXTENSION_BINDINGS; unset KATA_REF; ${set("KATA_TEAMMATE", instanceEnv.get("KATA_TEAMMATE"))}${set("KATA_INBOX_USER", instanceEnv.get("KATA_INBOX_USER"))}${Object.entries(pair).map(([name, value]) => set(name, value)).join("")}${set(PARENT_VAR, buildParent(ownMarker ?? parentMarker(ctx)))}`;
	}

	// pi-subagents reads a call's fields from `args` unless the call names a top-level `workflow` (`subagent_launch` has no `args`).
	const fieldsOf = (input: Record<string, unknown>): Record<string, unknown> => input.workflow === undefined && isRecord(input.args) ? input.args : input;
	// The `subagent` calls whose tasks are reserved, so the nested launches of a parallel workflow do not conflict with their own call's reservation.
	const reservedCalls = new Set<string>();
	async function subagentCall(event: { toolName: string; toolCallId: string; parentToolCallId?: string; input: Record<string, unknown> }, ctx: ExtensionContext) {
		const main = role.kind !== "child";
		const reserve = async (texts: string[]) => {
			if (!main || !texts.length) return undefined;
			const reason = await core.delegates.reserve(texts, event.toolCallId, NO_JOB);
			return reason ? { block: true as const, reason } : undefined;
		};
		if (event.toolName === "subagent_launch") {
			if (event.parentToolCallId && reservedCalls.has(event.parentToolCallId)) return undefined;
			const input = event.input;
			return typeof input.task === "string" ? reserve([spawnText({ prompt: input.task, name: typeof input.agent === "string" ? input.agent : undefined })]) : undefined;
		}
		const p = fieldsOf(event.input);
		if (p.action !== undefined) return undefined;
		const options = isRecord(p.options) ? p.options : (p.options = {});
		const bindings = isRecord(options.extensionBindings) ? options.extensionBindings : (options.extensionBindings = {});
		// pi-subagents takes plain JSON only: a field the marker leaves undefined (`inbox`, `via`, `model`) is refused, so it goes through JSON.
		// A derive still in flight names the lead's address a moment from now: the children this call starts are handed it, not none.
		if (main) { await core.session.inboxReady(); if (!ownMarker?.inbox) exportParent(ctx); }
		bindings[BINDING] = JSON.parse(buildParent(ownMarker ?? parentMarker(ctx)));
		const texts: string[] = [];
		if (typeof p.agent === "string" && typeof p.task === "string") texts.push(spawnText({ prompt: p.task, description: typeof p.label === "string" ? p.label : undefined, name: p.agent }));
		else if (event.input.workflow === "parallel" && isRecord(event.input.args) && Array.isArray(event.input.args.tasks)) {
			for (const task of event.input.args.tasks) if (isRecord(task) && typeof task.task === "string") texts.push(spawnText({ prompt: task.task, description: typeof task.label === "string" ? task.label : undefined, name: typeof task.agent === "string" ? task.agent : undefined }));
		}
		const refused = await reserve(texts);
		if (!refused && main && texts.length) reservedCalls.add(event.toolCallId);
		return refused;
	}

	pi.registerTool({
		name: "todo",
		label: "Todo (Kata)",
		description: DESCRIPTION,
		executionMode: "sequential",
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		parameters: Type.Unsafe<any>(TODO_SCHEMA),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (childParent() && current) await core.delegates.apply({ type: "nextUse", id: current.id }, NO_JOB);
			const result = await core.todo.apply(ctx, params.op, params, NO_JOB);
			if (role.kind !== "child") {
				const plan = result.details.kata as Partial<Lead>;
				if (plan.workspace) lead = { parent: plan.parent, workspace: plan.workspace, label: plan.label };
				exportParent(ctx);
				if ((result.details.kata as { phases?: unknown }).phases) held = core.todo.section();
			}
			return result;
		},
	});

	pi.registerCommand("todo", {
		description: `View or update the Kata plan: ${TODO_COMMANDS.join(", ")}`,
		getArgumentCompletions: prefix => completions(TODO_COMMAND_HELP, prefix),
		async handler(args, ctx) {
			const { text, changed } = await core.todo.command(ctx, args);
			// A custom message reaches the model, so a view answers the person through notify, as /kata does. A change the person made is
			// what the model should hear of, and the plan section that message carried counts as delivered.
			if (!changed) { ctx.ui.notify(text, "info"); return; }
			pi.sendMessage({ customType: "kata.todo.command", content: text, display: true }, { triggerTurn: false });
			if (role.kind !== "child") held = core.todo.section();
		},
	});
	// /kata answers the person through notify: sendMessage would hand the text to the model as a user message.
	pi.registerCommand("kata", {
		description: KATA_DESCRIPTION,
		getArgumentCompletions: prefix => completions(KATA_SUBCOMMAND_HELP, prefix),
		async handler(args, ctx) {
			const { text, error } = await answerKataCommand(async () => {
				if (role.kind === "child") return MAIN_ONLY;
				// Kata's native pi adapter, when active here, supplies the contract and the inbox (unfiltered).
				const native = nativeSupplies(ctx.cwd);
				return kataCommand(core.session, ctx, args, { context: !native, nativeInbox: native, harness: NAMESPACE, adapterLoaded: native, plugin: PLUGIN_VERSION, host: piVersion ? `pi ${piVersion}` : undefined });
			});
			ctx.ui.notify(text, error === undefined ? "info" : "warning");
		},
	});
	pi.on("input", async (event) => {
		if (event.source === "interactive" && !event.text.trim().startsWith("/")) core.session.input();
	});

	pi.on("tool_call", async (event, ctx) => {
		if (childParent() && current) void core.delegates.used(current.id, NO_JOB);
		const refused = await core.tools.refGuard(ctx, { tool: event.toolName, input: event.input });
		if (refused) return { block: true, reason: refused };
		// The name and input decide first; only a candidate asks pi for the tool list. A listed tool's own input schema tells Kata's server from a
		// look-alike; a tool pi does not list, or a pi without `getAllTools`, gives none, and the name and input decide.
		const candidate = childParent() && mcpCarriesTeammate(event.toolName, event.input);
		const listed = candidate && typeof pi.getAllTools === "function" ? pi.getAllTools().find(tool => tool.name === event.toolName) : undefined;
		const schema = listed ? (listed.parameters ?? null) : undefined;
		if (candidate && mcpCarriesTeammate(event.toolName, event.input, { schema })) {
			if (!current) return { block: true, reason: "Kata child binding is unavailable; retry after parent startup." };
			(event.input as Record<string, unknown>).teammate = current.teammate;
		}
		const bash = event.toolName === "bash" && typeof event.input.command === "string";
		const subagent = event.toolName === "subagent" || event.toolName === "subagent_launch";
		const launches = subagent && (event.toolName === "subagent_launch" || fieldsOf(event.input).action === undefined);
		const next = await core.tools.call(ctx, { startsChild: role.kind !== "child" && ((bash && launchesPi(event.input.command as string)) || launches) });
		follow(next, ctx);
		if (subagent) { const refused = await subagentCall(event, ctx); if (refused) return refused; }
		if (!bash) return;
		let command = event.input.command as string;
		if (childParent()) {
			if (!current) return { block: true, reason: "Kata child binding is unavailable; retry after parent startup." };
			try {
				const transcript = shared ? { env: instanceEnv, agent: NAMESPACE, id: ctx.sessionManager.getSessionId() } : undefined;
				const extra: Record<string, string> = { ...await core.delegates.pinnedEnv(command, ctx.cwd, current.binding?.parent), ...(shared ? { KATA_INBOX_USER: instanceEnv.get("KATA_INBOX_USER") ?? "" } : {}) };
				command = core.shell.delegate(command, current.teammate, current.binding, transcript, extra, current.binding ? await delegateWhere(nodePlatform, core.shell, command, ctx.cwd, current.binding.workspace) : undefined);
				// Any process this command starts inherits the lead's environment: give it this child's identity, not the lead's.
				if (shared) command = `${sharedPrefix(ctx)}${command}`;
			}
			catch (error) { return { block: true, reason: String(error) }; }
		}
		command = core.shell.useExecutable(command);
		event.input.command = command;
	});
	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName === "subagent" || event.toolName === "subagent_launch") { core.delegates.release(event.toolCallId); reservedCalls.delete(event.toolCallId); }
		const next = await core.tools.result(ctx, { ...event, details: undefined });
		if (role.kind !== "child") lead = next;
		// Under Kata's native adapter the inbox is Kata's to deliver.
		if (event.parentToolCallId || role.kind === "fell-back" || nativeSupplies(ctx.cwd)) return;
		const notice = core.tools.inbox(ctx);
		if (notice) return { content: [...event.content, { type: "text", text: notice }], structuredContent: event.structuredContent };
	});

	// An untracked child is only ever refused `todo`: leave it out of the tools pi declares to the model, and put it back, only when this
	// plugin removed it, if the child's record later says otherwise. A pi without the active-tools API keeps the tool, and its refusal answers.
	let removedTodo = false;
	function syncTodoTool(ctx: ExtensionContext) {
		try {
			if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
			const active = pi.getActiveTools();
			const has = active.includes("todo");
			const offer = core.delegates.offersTodo(ctx);
			if (has && !offer) { pi.setActiveTools(active.filter(name => name !== "todo")); removedTodo = true; }
			else if (!has && offer && removedTodo) { pi.setActiveTools([...active, "todo"]); removedTodo = false; }
		}
		catch (error) { debug(`Kata could not change the active tools: ${String(error)}`); }
	}

	pi.on("before_agent_start", async (event, ctx) => {
		const child = childParent();
		if (child) {
			await core.delegates.join(ctx, child, startingText(event));
			syncTodoTool(ctx);
		}
		exportParent(ctx);
		const native = nativeSupplies(ctx.cwd);
		if (native) core.session.stopInbox();
		if (role.kind !== "child") asides.settle(ctx.sessionManager.getBranch());
		const { sections: text, lead: next } = await core.session.beforePrompt(ctx, { contract: !native, inbox: !native });
		if (role.kind !== "child") lead = next;
		const sections = event.systemPromptOptions.sections;
		if (text.contract) sections[PROMPT_TAGS.contract] = text.contract;
		if (text.inbox) sections[PROMPT_TAGS.inbox] = text.inbox;
		if (role.kind === "child") {
			// Kata's own pi adapter, when it ran first, gave this session the contract and the lead's inbox: a child has its assignment and its own inbox.
			delete sections[PROMPT_TAGS.contract];
			if (!text.inbox) delete sections[PROMPT_TAGS.inbox];
			const forced = event.systemPromptOptions.forceSystemPrompt;
			if (typeof forced === "string") event.systemPromptOptions.forceSystemPrompt = forced
				.replace(/\n\n<kata_contract>\n[\s\S]*?\n<\/kata_contract>/g, "")
				.replace(/\n\n<kata_inbox>\n[\s\S]*?\n<\/kata_inbox>/g, "");
		}
		if (text.assignment) sections[PROMPT_TAGS.assignment] = text.assignment;
		// A plan the model's own `todo` call just returned is already in the conversation: hand pi the text it holds (none, when it
		// holds no section), so it adds nothing. Any other change reaches pi as it is.
		if (text.todo && text.todo === held && placed !== undefined && role.kind !== "child") {
			if (placed === null) delete sections[PROMPT_TAGS.todo];
			else sections[PROMPT_TAGS.todo] = placed;
		} else {
			// A section placed now is what the conversation holds from here on: the `todo` result's text no longer is.
			held = undefined;
			if (text.todo) sections[PROMPT_TAGS.todo] = placed = text.todo;
			else { delete sections[PROMPT_TAGS.todo]; placed = null; }
		}
		if (role.kind !== "child") running = true;
	});
	pi.on("agent_end", () => { running = false; });

	pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome !== "completed") return;
		const content = await core.session.stop(ctx, event.context.contextMessages);
		if (!content) return;
		return {
			entries: [...event.entries, { type: "custom_message" as const, customType: "kata.todo.reminder", content, display: false }],
			continue: true,
		};
	});

	pi.on("session_start", async (event, ctx) => {
		forgetTodo();
		asides.drop();
		// A child replaces the session its lead exported.
		if (shared) { for (const [name, value] of Object.entries(transcriptEnv(instanceEnv, NAMESPACE, ctx.sessionManager.getSessionId()))) instanceEnv.set(name as CoreEnvName, value); }
		else exportTranscriptSession(NAMESPACE, ctx.sessionManager.getSessionId());
		// A child that fell back to main is a main session again in a session that replaces it.
		if (role.kind === "fell-back") role = { kind: "main" };
		const saved = savedOf(ctx);
		if (saved?.marker && (!explicit || role.kind === "child")) {
			role = { kind: "child", parent: saved.marker };
			current = saved.record;
			instanceEnv.set("KATA_TEAMMATE", current.teammate);
			instanceEnv.set("KATA_REF", undefined);
		}
		// A /fork replaces the source session in this process: the fork takes the tasks the source holds.
		const forked = event?.reason === "fork";
		liveCwd = role.kind === "main" && (ctx.mode === "tui" || ctx.mode === "rpc") && !nativeSupplies(ctx.cwd) ? ctx.cwd : undefined;
		liveCtx = ctx;
		const started = childParent();
		let next = await core.session.start(ctx, { child: started && !started.ref ? started.workspace : undefined, forked });
		if (!next) { // Kata does not answer from the child's workspace: this is a main session now, but KATA_INBOX_USER is still the lead's address. Dropping it keeps this process's follower, tool results, prompts and /kata inbox, and a session that replaces this one here, off the lead's inbox. Its own children set theirs when they join.
			role = { kind: "fell-back" };
			instanceEnv.set("KATA_INBOX_USER", undefined);
			next = await core.session.start(ctx, { forked }) as Lead;
		}
		// One notice per process, from the startup of an interactive main session; detached, so the start is not delayed.
		if (role.kind === "main" && ctx.hasUI && event?.reason === "startup") void core.session.startupNotice(ctx).catch(debug);
		const parent = childParent();
		if (parent?.provider && parent.model) {
			const inherit = inheritsModel(process.argv);
			const model = inherit.model ? ctx.modelRegistry?.find(parent.provider, parent.model) : undefined;
			const same = !!model && ctx.model?.provider === model.provider && ctx.model?.id === model.id;
			const switched = same || (!!model && await pi.setModel(model).catch(error => { debug(`Kata could not switch to the parent model: ${String(error)}`); return false; }));
			// The parent's thinking level only fits the parent's model.
			if (switched && inherit.thinking && parent.thinking) pi.setThinkingLevel(parent.thinking as any);
		}
		// Only the interactive main session has an editor; session_start fires again per session.
		if (role.kind !== "child" && ctx.hasUI) core.offerTickets(ctx.ui);
		follow(next, ctx);
		if (role.kind === "main" && !shared) {
			childLoading?.dispose(); childLoading = undefined;
			const register = await requiredChildApi();
			if (register) {
				try { childLoading = register({ sessionId: ctx.sessionManager.getSessionId(), extensions: [{ id: "kata-pi", path: SELF }] }); }
				catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					if (ctx.hasUI) ctx.ui.notify(`Kata could not load into pi-subagents children (${message}): their Kata calls run as this session's, and a foreground child gets no Kata issue.`, "warning");
					debug(error);
				}
			}
		}
	});
	// A compaction or another branch changes what the conversation holds: the plan is handed to pi as it is next time.
	// The requests the live inbox delivered are in that conversation too: after a compaction the section carries them again.
	pi.on("session_compact", () => { forgetTodo(); asides.drop(); core.session.forgetTold(); });
	pi.on("session_tree", async (_event, ctx) => {
		forgetTodo();
		asides.drop();
		follow(await core.session.tree(ctx), ctx);
	});
	// A child's shutdown is its last act; give its own issue cleanup time to finish.
	// A reload continues the same session, so it is not an ending; neither is a fork, which goes on with the source's tasks.
	pi.on("session_shutdown", async (event, ctx) => {
		asides.drop();
		childLoading?.dispose(); childLoading = undefined;
		// The transcript pair is not cleared here: pi fires this on the old instance for reload/new/resume/fork, then the new instance's session_start in the same process, and a slow cleanup would delete the new pair. session_start overwrites it and process exit ends the rest.
		const record = childParent() ? current : undefined;
		// A fork into a saved session gets the source's tasks at its start (its header names the source); an in-memory one cannot, so they are released.
		const closing: ShutdownReason = event?.reason === "reload" ? { kind: "reload" } : event?.reason === "fork" && !!event.targetSessionFile ? { kind: "fork" } : { kind: "end" };
		const assistant = (ctx.sessionManager.getBranch() as any[]).filter(e => e.type === "message" && e.message?.role === "assistant");
		await core.session.shutdown(ctx, record ? { kind: "delegate", id: record.id, ended: event?.reason !== "reload", report: lastText(assistant.map(e => e.message.content)) } : closing);
	});
}
