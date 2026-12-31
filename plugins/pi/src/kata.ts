import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createAsides } from "../core/asides";
import { createKataCore } from "../core/kata-core";
import type { KeptAttention } from "../core/attention";
import type { Lead, Leaving, ShutdownReason, TodoResult } from "../core/core-api";
import { entryName } from "../core/saved-state";
import { hasConversation } from "../core/host-session";
import { PROMPT_TAGS } from "../core/wording";
import { TODO_COMMAND_HELP, TODO_COMMANDS, TODO_SCHEMA } from "../core/todo-tool";
import { forkSourceOf } from "../core/host-types";
import { CHILD_UNBOUND } from "../core/mcp";
import { exportTranscript, hostExec, listedSchema, startMain, toolResultOf } from "../core/pi-host";
import { registerKataCommand } from "../core/kata-command";
import { guardCall } from "./guard-call";
import { DESCRIPTION, TODO_WORDING } from "../core/wording";
import { childEnd, createPiChild, endDealtWith, endRecorded, refusedEnd, type ChildEnd, type ChildParent } from "../core/pi-child";
import { isUnusable, NO_JOB } from "../core/kata-cli";
import { debugTo, transcriptEnv, waitAtMost, type Platform } from "../core/platform";
import { LIMITS, SESSION_KEEP_DAYS } from "../core/limits";
import { hostSettings, INTERNAL_ENV, type HostId } from "../core/settings";
import { PLUGIN_VERSION } from "../core/version";
import { execKata, nodePlatform, processAlive, spawnEvents } from "../core/node-host";
import { recordStore, spawnText } from "../core/delegates";
import { describe, type StoredDelegate, type Entry } from "../core/delegate-record";
import { delegateKeys, isSessionAddress, lastText, textOf } from "../core/model";
import { isRecord } from "../core/status";
import { provenSegments, quote } from "../core/shell-lex";
import { completions, kataCommand, MAIN_ONLY } from "../core/session-status";
import { unclearText, type AgentHook } from "../core/agent-hook";
import type { AttentionDecision } from "../core/attention";

const NAMESPACE: HostId = "pi";
const TODO = TODO_WORDING.tool;
// A pi child's `Kata task:` line makes no item (its core reads the lead's plan, not its own), so a refusal offers no such line.
const PI_WORDING = { ...TODO_WORDING, ownItem: undefined };
const DELEGATE_ENTRY = entryName(NAMESPACE, "delegate");
// A `/kata` answer with Markdown: pi draws a custom entry in the transcript and never sends it to the model.
const CARD_ENTRY = entryName(NAMESPACE, "card");
const SELF = fileURLToPath(import.meta.url);
// The attention a /reload or /fork left open, for the instance pi starts next in this process.
const keptAttention = ((globalThis as Record<symbol, unknown>)[Symbol.for("kata.pi.attention")] ??= {}) as { value?: KeptAttention };
// The tasks a /fork's source instance left for the fork, by source session id: pi starts the fork in a new instance of this plugin in the same process.
const forkSources = ((globalThis as Record<symbol, unknown>)[Symbol.for("kata.pi.forkSources")] ??= new Map<string, Leaving>()) as Map<string, Leaving>;

// pi's settings are variables only (the executable and the debug file also take omp's names), read live: tests and users change the environment while pi runs.
const settings = hostSettings(NAMESPACE, { variable: variable => process.env[variable] });

// Match the native adapter's capability/scope selection, including a project root boundary. The registry is the adapter's own, whatever file it was loaded from.
// Recheck at prompt time: either factory can load first. "unknown": a registry this plugin cannot read, which says nothing of what the adapter supplies.
function nativeActive(cwd: string, capability: "contract" | "attention"): boolean | "unknown" {
	const registry = (globalThis as Record<symbol, any>)[Symbol.for("kata.pi.native.v1")];
	if (registry === undefined) return false;
	if (typeof registry?.adapters?.values !== "function") return "unknown";
	for (const adapter of registry.adapters.values()) {
		const options = adapter?.options;
		if (!options?.[capability]) continue;
		if (options.scope === "user") return true;
		if (options.scope !== "project" || typeof options.workspace !== "string") continue;
		const relative = path.relative(options.workspace, path.resolve(cwd));
		if (relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) return true;
	}
	return false;
}

// `ends`: the lead session that reads the ends saved by a child of this child, which no one else does.
type PiParent = ChildParent & { pid: number; ends?: string; sessionFile?: string; provider?: string; model?: string; thinking?: string };

const agentDir = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
// Where a child leaves an end Kata has not recorded, for its lead session.
const endsDir = (leadSession: string) => path.join(agentDir(), "kata-ends", encodeURIComponent(leadSession));
// Removes this child's older files beside `current` whose answers it has posted since, or has handed to the lead as refused: the lead
// would post them a second time. `current`, this run's file, goes only once its end is recorded.
function dropCarried(current: string, record: StoredDelegate, refused: readonly Entry[], debug: (error: unknown) => void) {
	try {
		const dir = path.dirname(current), prefix = `${encodeURIComponent(record.id)}.`;
		for (const name of readdirSync(dir)) {
			// A notice's name holds more than an end id, so it is never taken for one.
			if (name === path.basename(current) || !name.startsWith(prefix) || !name.endsWith(".json")) continue;
			if (endDealtWith(record, name.slice(prefix.length, -".json".length), refused)) rmSync(path.join(dir, name), { force: true });
		}
	} catch (error) { debug(error); }
}
// Drops the ends, half-written files and folders no lead has read for `SESSION_KEEP_DAYS`, and `own`'s folder once empty.
function pruneEnds(own: string) {
	const root = path.dirname(endsDir(own)), before = Date.now() - SESSION_KEEP_DAYS * 86_400_000;
	let folders: string[];
	try { folders = readdirSync(root); } catch { return; }
	for (const folder of folders) {
		const dir = path.join(root, folder);
		try {
			const idle = statSync(dir).mtimeMs < before;
			for (const name of readdirSync(dir)) if (statSync(path.join(dir, name)).mtimeMs < before) rmSync(path.join(dir, name), { force: true });
			// Fails while the folder holds anything.
			if (idle || dir === endsDir(own)) rmdirSync(dir);
		} catch { /* not empty, or removed by another process first */ }
	}
}

// The marker a main session exports to the children it starts; a child accepts one that names another process.
const [PARENT_VAR] = INTERNAL_ENV;
function validMarker(marker: any): marker is PiParent {
	return !!marker && Number.isInteger(marker.pid) && typeof marker.sessionId === "string" && typeof marker.workspace === "string" && typeof marker.teammate === "string";
}
function readParent(raw: string | undefined): PiParent | undefined {
	try {
		const marker = JSON.parse(raw || "null");
		if (validMarker(marker)) return marker;
	} catch { /* An invalid marker grants no parent binding. */ }
	return undefined;
}
function parseParent(raw: string | undefined): PiParent | undefined {
	const marker = readParent(raw);
	return marker?.pid === process.pid ? undefined : marker;
}
// A foreground child of a lead's `subagent_workflow` runs in the lead's process with no binding, so the marker it inherits names its own process. pi-subagents
// starts it as a new session ("startup") under the lead's session file; the lead's own /new, /reload, /fork and resume start for another reason.
// The marker names that file: its name need not hold the session id (`--session` on a new file).
function hostedBy(reason: string | undefined, parentSession: unknown): PiParent | undefined {
	const marker = reason === "startup" ? readParent(process.env[PARENT_VAR]) : undefined;
	return marker?.pid === process.pid && !!marker.sessionFile && marker.sessionFile === parentSession ? marker : undefined;
}

// The marker a pi-subagents lead hands this session through `options.extensionBindings`: the session is a child whatever process it runs in.
const BINDING = "kata-pi/1";
const UNBOUND_LEAD = "Kata has not bound this session's plan parent yet, so a child started now would get a parent of its own. Nothing was launched: retry the launch.";
function boundParent(): PiParent | undefined {
	try { const marker = JSON.parse(process.env.PI_SUBAGENT_EXTENSION_BINDINGS || "null")?.[BINDING]; return validMarker(marker) ? marker : undefined; }
	catch { return undefined; }
}

// pi-subagents' API for loading this file into the children a session starts. Found next to kata-pi, else in pi's package folder; none when pi-subagents is not installed.
async function requiredChildApi(): Promise<((input: { sessionId: string; extensions: { id: string; path: string }[] }) => { dispose(): void }) | undefined> {
	for (const from of [import.meta.url, path.join(agentDir(), "npm", "package.json")]) {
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
	// Everything after `--` is the prompt.
	const end = argv.indexOf("--"), flags = end < 0 ? argv : argv.slice(0, end);
	return { model: !flags.some(a => /^--(?:model|models|provider)(?:=|$)/.test(a)), thinking: !flags.some(a => /^--thinking(?:=|$)/.test(a)) };
}

// A command that runs pi (by name or path) in command position, behind any prefix the shell lexer skips (`env`, `nohup`, `timeout 5`, assignments),
// or inside a quoted script (`bash -c "pi -p ..."`), may launch a child that needs the lead's parent. Arguments such as `grep pi` or `which pi` do not.
// Subcommands and flags of pi that start no agent.
const NOT_A_RUN = new Set(["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"]);
// Flags pi scans for among all its arguments up to `--` (everything after it is the prompt); each ends in an action that starts no agent.
const NO_AGENT_FLAGS = new Set(["--version", "-v", "--help", "-h", "--list-models", "--export"]);
const SHELL = /^(?:ba|z|da|k)?sh$/, SCRIPT_FLAG = /^-[a-z]*c$/;
const flagArgs = <T extends { value: string }>(args: T[]): T[] => { const end = args.findIndex(word => word.value === "--"); return end < 0 ? args : args.slice(0, end); };
export function launchesPi(command: string, nested = 0): boolean {
	return provenSegments(command).some(({ words, context }) => {
		const program = words[context.index]?.value.split("/").at(-1);
		if (program === "pi") return !NOT_A_RUN.has(words[context.index + 1]?.value ?? "") && !flagArgs(words.slice(context.index + 1)).some(word => NO_AGENT_FLAGS.has(word.value) || word.value.startsWith("--export=") || word.value.startsWith("--list-models="));
		const flag = program && SHELL.test(program) && nested < 2 ? words.findIndex((word, i) => i > context.index && SCRIPT_FLAG.test(word.value)) : -1;
		const script = flag > 0 ? words[flag + 1]?.value : undefined;
		return !!script && launchesPi(script, nested + 1);
	});
}

// pi 1.2+ also starts a run from a custom message.
function startingText(event: BeforeAgentStartEvent): string {
	if ("prompt" in event && typeof event.prompt === "string") return event.prompt;
	return textOf("message" in event ? event.message?.content : undefined);
}

// `track`: background work the plugin starts (the startup notice), handed to a host that waits for it to end.
export default async function piKata(pi: ExtensionAPI, runtime: { execKata: typeof execKata; track?: (work: Promise<unknown>) => void } = { execKata }) {
	// OMP loads this manifest too. Do not register a second todo tool there, or even ask its loader to resolve pi's packages. omp refuses a file that names pi-tui at all, a dynamic import included.
	if (runsInOmp(pi)) return;
	const bound = boundParent();
	let initial = bound ?? parseParent(process.env[PARENT_VAR]);
	// A process that hosts other sessions too (a pi-subagents foreground child in its lead's process, or a background runner) is not this session's to write.
	// `hostedBy` finds one more such child once its session starts.
	let shared = bound !== undefined || process.env.PI_SUBAGENT_RUNNER_PID === String(process.pid);
	const overlay = new Map<string, string | undefined>();
	const overlaid: Platform["env"] = {
		get: name => overlay.has(name) ? overlay.get(name) : nodePlatform.env.get(name),
		set: (name, value) => { overlay.set(name, value); },
	};
	// Node's own `env` object until the session is shared: the core keys what the sessions of one process hand each other by it.
	const platform: Platform = { ...nodePlatform, get env() { return shared ? overlaid : nodePlatform.env; } };
	let role: Role = initial ? { kind: "child", parent: initial } : { kind: "main" };
	const childParent = () => role.kind === "child" ? role.parent : undefined;
	// Kata's native adapter may supply the contract and the inbox here; a child never defers to it.
	const nativeSupplies = (cwd: string) => role.kind !== "child" && nativeActive(cwd, "contract") === true;
	// With KATA_PI_ATTENTION on, a main session's attention is the plugin's unless Kata's adapter attends the folder; then the adapter keeps KATA_REF and the plugin attends the refs the
	// adapter never does (claims, /todo ref, a restored parent). A registry it cannot read leaves attention to nobody, and the session is told.
	const attentionFor = (ctx: ExtensionContext): Promise<AttentionDecision> | undefined => {
		if (!settings.on("attention") || role.kind === "child") return undefined;
		const active = nativeActive(ctx.cwd, "attention");
		if (active === "unknown") {
			const read: AgentHook = { kind: "unknown", reason: "Kata's pi adapter registry is unreadable" };
			if (ctx.hasUI) ctx.ui.notify(unclearText(read, "attention", NAMESPACE), "warning");
			return Promise.resolve({ read });
		}
		return Promise.resolve(active ? { harness: NAMESPACE, hookOwnsRef: true, read: { kind: "loaded" } } : { harness: NAMESPACE, read: { kind: "none" } });
	};
	let explicit = initial ? undefined : process.env.KATA_REF;
	// An inherited lead ref is not the child's assigned issue. Keep this binding
	// isolation separate from the native adapter's session-attention ownership.
	if (initial) platform.env.set("KATA_REF", undefined);
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	let current: StoredDelegate | undefined;
	const agent = () => current && core.delegates.agent(current.id);
	function savedOf(ctx: ExtensionContext): { record: StoredDelegate; marker?: PiParent } | undefined {
		const data = (ctx.sessionManager.getBranch() as any[]).filter(e => e.type === "custom" && e.customType === DELEGATE_ENTRY && e.data?.id === ctx.sessionManager.getSessionId()).at(-1)?.data;
		if (!data) return undefined;
		const { parentMarker: marker, ...record } = data;
		return { record, marker };
	}
	// A lead's: the records of the ends its children left for it.
	const left = new Map<string, StoredDelegate>();
	const store = recordStore(
		() => role.kind === "child" ? new Map<string, StoredDelegate>(current ? [[current.id, current]] : []) : left,
		ctx => {
			const session = ctx.sessionManager.getSessionId();
			if (!current || describe(current).sessionId !== session) current = savedOf(ctx)?.record ?? current;
			return current && describe(current).sessionId === session ? current : undefined;
		},
		record => {
			if (role.kind !== "child") { left.set(record.id, record); return; }
			current = record; pi.appendEntry(DELEGATE_ENTRY, { ...record, parentMarker: childParent() });
		},
	);
	const { Type } = await import("typebox");
	const piVersion = await import("@earendil-works/pi-coding-agent").then(host => host.VERSION, () => undefined);
	// The folder of a main session that may follow the live inbox, set at session start.
	let liveCwd: string | undefined, liveCtx: ExtensionContext | undefined;
	const asides = createAsides({ branch: () => liveCtx?.sessionManager.getBranch(), idle: () => liveCtx?.isIdle?.() });
	let ownMarker: PiParent | undefined;
	let childLoading: { dispose(): void } | undefined;
	const core = createKataCore({
		platform,
		get liveInbox() {
			const cwd = liveCwd;
			if (cwd === undefined || !settings.on("liveInbox")) return undefined;
			// pi gives no answer for a message (and no signal when it drops one, as on Esc, which clears its queues): a request counts as delivered once the message is on the session branch (see `before_agent_start`); one sent during a turn must be there by the next turn start, one sent otherwise by the turn start after its own.
			return { spawn: spawnEvents, deliver: (text: string, done: (committed: boolean) => void) => {
				if (nativeSupplies(cwd)) return done(false);
				asides.deliver(() => { pi.sendMessage({ customType: "kata.inbox", content: text, display: true }, { triggerTurn: true, deliverAs: "steer" }); }, text, done);
			} };
		},
		exec: hostExec((file, args, options) => pi.exec(file, args, options), (file, args, options) => runtime.execKata(file, args, options),
			// Empty outside a shared process, which writes its own environment.
			() => Object.fromEntries([...overlay].map(([name, value]) => [name, value ?? ""]))),
		appendEntry: (...args) => pi.appendEntry(...args),
		getSessionName: () => pi.getSessionName(),
		allowUI: ctx => ctx.hasUI === true,
		isMain: () => role.kind !== "child",
		delegateStore: store,
	}, { settings, pluginVersion: PLUGIN_VERSION, wording: PI_WORDING, delegateHost: { alsoHeldBy: [delegateKeys("omp").subagent], childrenUnlisted: true, endsUntold: true },
		sessionInbox: () => role.kind === "main" && !shared });

	const piChild = createPiChild({ namespace: NAMESPACE, core, sessionName: () => pi.getSessionName(), chosenTeammate: () => platform.env.get("KATA_TEAMMATE"), debug });

	// What started a child whose join has not succeeded, to join with at its next tool call.
	let unjoined: string | undefined, joining: { text: string; done: Promise<void> } | undefined;
	// Set once the child's session ends: a join still in flight then makes no assignment.
	let ending = false;
	// A prompt started a run in this instance. Without one, a child whose record is settled has no end to save: its last text is an earlier run's report.
	let ran = false;
	// A join that succeeded only at a tool call: the assignment goes with that call's result.
	let untold = false;
	// One join at a time. A prompt that arrives while one runs is joined with after it, not taken for joined by it.
	function join(ctx: ExtensionContext): Promise<void> {
		const text = unjoined!;
		if (joining?.text === text) return joining.done;
		const before = joining?.done.catch(() => undefined);
		const attempt = async () => {
			await before;
			// A join that waited behind another may find the session ended.
			if (ending) return;
			const child = childParent()!;
			// The child's teammate and inbox go to every later Kata call (bash included) before its record is applied and its session binds.
			const joined = await piChild.join(ctx, child, text);
			if (ending) return;
			platform.env.set("KATA_TEAMMATE", joined.teammate);
			platform.env.set("KATA_INBOX_USER", joined.inbox);
			if (joined.parent) { child.ref = joined.parent.ref; child.label ??= joined.parent.label; }
			await joined.begin();
			if (unjoined === text) unjoined = undefined;
			syncTodoTool(ctx);
		};
		const entry: NonNullable<typeof joining> = { text, done: attempt().finally(() => { if (joining === entry) joining = undefined; }) };
		joining = entry;
		return entry.done;
	}
	const rejoin = async (ctx: ExtensionContext) => {
		if (!childParent() || unjoined === undefined) return;
		try { await join(ctx); exportParent(ctx); untold = true; }
		catch (error) { debug(error); }
	};

	// The child's end goes to a file before the settle is tried, so that neither an outage nor a killed process loses it. A notice of
	// refused answers is a file of its own beside it, so neither replaces the other.
	function saveEnd(leadSession: string, saved: ChildEnd): string | undefined {
		const file = path.join(endsDir(leadSession), `${encodeURIComponent(saved.record.id)}.${saved.end.end}${saved.end.recorded ? ".refused" : ""}.json`);
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, ...saved }));
			renameSync(`${file}.tmp`, file);
			return file;
		} catch (error) { debug(error); return undefined; }
	}
	// The end files, by name, that this process has handed to the core.
	const takenEnds = new Set<string>();
	// `all`: the lead is shutting down, so it also takes the end of a child still exiting: a file is complete once it has its name.
	function recordEnds(ctx: ExtensionContext, all = false) {
		if (role.kind === "child" || shared) return;
		const dir = endsDir(ctx.sessionManager.getSessionId());
		let names: string[];
		try { names = readdirSync(dir).filter(name => name.endsWith(".json")); }
		catch { return; }
		for (const name of names) {
			const file = path.join(dir, name);
			try {
				const { pid, record, end }: ChildEnd & { pid: number } = JSON.parse(readFileSync(file, "utf8"));
				// A child still running is still settling it.
				if (takenEnds.has(name) || !all && pid !== process.pid && processAlive(pid)) continue;
				takenEnds.add(name);
				core.delegates.restore([record], NO_JOB, undefined, [{ ...end, done: () => rmSync(file, { force: true }) }]);
			} catch (error) { debug(error); }
		}
	}

	let lead: Lead = { workspace: path.resolve(process.cwd()) };
	// pi diffs the `kata_todo` section against the last one the conversation holds and appends a changed one. `placed`: the text last given to pi (null: none, undefined: not known since the conversation changed).
	// `held`: the plan section text of the lead's last `todo` result, which the model already read.
	let placed: string | null | undefined, held: string | undefined;
	const forgetTodo = () => { placed = held = undefined; };
	function follow(next: Lead, ctx: ExtensionContext) {
		if (role.kind !== "child") { lead = next; exportParent(ctx); }
	}
	function parentMarker(ctx: ExtensionContext): PiParent {
		const child = childParent();
		const own = agent();
		if (child && !own?.ref) return { ...child, via: platform.env.get("KATA_TEAMMATE") };
		return { pid: process.pid, sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile?.(),
			...(child ? { ends: child.ends ?? child.sessionId } : shared && initial ? { ends: initial.ends ?? initial.sessionId } : {}),
			ref: child ? own?.ref : lead.parent || explicit,
			workspace: child ? own?.binding?.workspace || child.workspace : lead.workspace || path.resolve(ctx.cwd),
			label: child ? own?.binding?.label || child.label : lead.label,
			teammate: platform.env.get("KATA_TEAMMATE") || core.session.teammate(),
			...(pi.getSessionName() ? { sessionName: pi.getSessionName() } : {}),
			...(core.session.teammateImplicit() ? { implicit: true } : {}),
			inbox: isSessionAddress(platform.env.get("KATA_INBOX_USER") || "") ? platform.env.get("KATA_INBOX_USER") : core.session.address(),
			...(ctx.model ? { provider: ctx.model.provider, model: ctx.model.id, thinking: pi.getThinkingLevel?.() } : {}) };
	}
	function exportParent(ctx: ExtensionContext) {
		ownMarker = parentMarker(ctx);
		if (!shared) process.env[PARENT_VAR] = JSON.stringify(ownMarker);
	}

	function sharedPrefix(ctx: ExtensionContext): string {
		const set = (name: string, value: string | undefined) => value ? `export ${name}=${quote(value)}; ` : `unset ${name}; `;
		const pair = transcriptEnv(platform.env, NAMESPACE, ctx.sessionManager.getSessionId());
		return `unset PI_SUBAGENT_EXTENSION_BINDINGS; unset KATA_REF; ${set("KATA_TEAMMATE", platform.env.get("KATA_TEAMMATE"))}${set("KATA_INBOX_USER", platform.env.get("KATA_INBOX_USER"))}${Object.entries(pair).map(([name, value]) => set(name, value)).join("")}${set(PARENT_VAR, JSON.stringify(ownMarker ?? parentMarker(ctx)))}`;
	}

	// pi-subagents reads a call's fields from `args` unless the call names a top-level `workflow` (`subagent_launch` has no `args`).
	const fieldsOf = (input: Record<string, unknown>): Record<string, unknown> => input.workflow === undefined && isRecord(input.args) ? input.args : input;
	// The pi-subagents calls that start children: `subagent`, `subagent_launch` (each child of a workflow) and, from 0.91.0, `subagent_workflow`.
	const SUBAGENT_TOOLS = new Set(["subagent", "subagent_launch", "subagent_workflow"]);
	const startsChildren = ({ toolName, input }: { toolName: string; input: Record<string, unknown> }): boolean =>
		toolName === "subagent_launch" || (toolName === "subagent_workflow" ? input.validate !== true : toolName === "subagent" && fieldsOf(input).action === undefined);
	// The `subagent` calls whose tasks are reserved, so the nested launches of a parallel workflow do not conflict with their own call's reservation.
	const reservedCalls = new Set<string>();
	// The sessions whose first child launch was refused for an unsettled bind.
	const unboundRefused = new Set<string>();
	async function subagentCall(event: { toolName: string; toolCallId: string; parentToolCallId?: string; input: Record<string, unknown> }, ctx: ExtensionContext) {
		const main = role.kind !== "child";
		const reserve = async (texts: string[]) => {
			if (!main || !texts.length) return undefined;
			const reason = await core.delegates.reserve(texts, event.toolCallId);
			return reason ? { block: true as const, reason } : undefined;
		};
		if (event.toolName === "subagent_launch") {
			if (event.parentToolCallId && reservedCalls.has(event.parentToolCallId)) return undefined;
			const input = event.input;
			// `agent` is the agent's type, which names no item.
			return typeof input.task === "string" ? reserve([spawnText({ prompt: input.task })]) : undefined;
		}
		const workflow = event.toolName === "subagent_workflow";
		const p = workflow ? event.input : fieldsOf(event.input);
		// A workflow's children inherit this process's marker (one that runs in this process finds it through `hostedBy`). Only a session that shares its
		// process, whose marker is not in the environment, hands it over in the call: pi-subagents refuses to resume a child inside a workflow that carries a binding.
		if (workflow && !shared) { await core.session.inboxReady(); if (!ownMarker?.inbox) exportParent(ctx); return undefined; }
		const options = isRecord(p.options) ? p.options : (p.options = {});
		const bindings = isRecord(options.extensionBindings) ? options.extensionBindings : (options.extensionBindings = {});
		// pi-subagents takes plain JSON only: a field the marker leaves undefined (`inbox`, `via`, `model`) is refused, so it goes through JSON.
		// A derive still in flight names the lead's address a moment from now: the children this call starts are handed it, not none.
		if (main) { await core.session.inboxReady(); if (!ownMarker?.inbox) exportParent(ctx); }
		bindings[BINDING] = JSON.parse(JSON.stringify(ownMarker ?? parentMarker(ctx)));
		const texts: string[] = [];
		// The child matches its prompt alone, so nothing else (a label) may reserve.
		if (typeof p.agent === "string" && typeof p.task === "string") texts.push(spawnText({ prompt: p.task }));
		else {
			// pi-subagents 0.90.0 takes several tasks as its `parallel` workflow's `args.tasks`, 0.91.0 as `tasks`.
			const tasks = event.input.workflow === "parallel" && isRecord(event.input.args) ? event.input.args.tasks : p.tasks;
			if (Array.isArray(tasks)) for (const task of tasks) if (isRecord(task) && typeof task.task === "string") texts.push(spawnText({ prompt: task.task }));
		}
		const refused = await reserve(texts);
		if (!refused && main && texts.length) reservedCalls.add(event.toolCallId);
		return refused;
	}

	// The core's answer in pi's tool-result shape. The plan sits under `kata`, not a top-level `phases`: a host that tracks its own todo list reads that
	// key from any result named `todo` and would take the plan for its list.
	const toolResult = (op: string, { text, notice, failed, outage, view }: TodoResult) => ({
		content: [{ type: "text" as const, text }],
		details: { op, kata: view ? { ...view, ...(notice ? { notice } : {}), ...(outage ? { outage: true as const } : {}) } : { notice } },
		...(failed ? { isError: true as const } : {}),
	});

	pi.registerTool({
		name: TODO,
		label: "Todo (Kata)",
		description: DESCRIPTION,
		executionMode: "sequential",
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		parameters: Type.Unsafe<any>(TODO_SCHEMA),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (childParent() && current) await core.delegates.retryAssignment(current.id, { wake: false });
			const result = await core.todo.apply(ctx, params.op, params, { force: params.op === "view" });
			if (role.kind !== "child") {
				const plan = result.view;
				if (plan?.workspace) lead = { parent: plan.parent, workspace: plan.workspace, label: plan.label };
				exportParent(ctx);
				if (plan) held = core.todo.section();
			}
			return toolResult(params.op, result);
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
	// /kata answers the person through notify, or an entry pi draws: sendMessage would hand the text to the model as a user message.
	const { CustomMessageComponent, getMarkdownTheme } = await import("@earendil-works/pi-coding-agent");
	pi.registerEntryRenderer<{ markdown: string }>(CARD_ENTRY, ({ data, timestamp }) => data
		&& new CustomMessageComponent({ role: "custom", customType: "kata", content: data.markdown, display: true, timestamp: Date.parse(timestamp) }, undefined, getMarkdownTheme()));
	registerKataCommand(pi, {
		debug,
		card: (markdown, ctx) => {
			if (ctx.mode !== "tui") return false;
			pi.appendEntry(CARD_ENTRY, { markdown });
			return true;
		},
		answer: async (args, ctx) => {
			if (role.kind === "child") return { text: MAIN_ONLY, failed: false };
			// Kata's native pi adapter, when active here, supplies the contract and the inbox (unfiltered).
			const native = nativeSupplies(ctx.cwd);
			return kataCommand(core.session, ctx, args, { context: !native, nativeInbox: native, harness: NAMESPACE, adapterLoaded: native, attention: settings.on("attention"), host: piVersion ? `pi ${piVersion}` : undefined });
		},
	});
	pi.on("input", async (event) => {
		if (event.source === "interactive" && !event.text.trim().startsWith("/")) core.session.input(event.text);
	});

	pi.on("tool_call", async (event, ctx) => {
		await waitAtMost(rejoin(ctx), LIMITS.unmarkWaitMs, debug, platform);
		if (childParent() && current) await core.delegates.used(current.id);
		const guarded = guardCall(event.toolName, event.input);
		const refused = guarded && await core.tools.refGuard(ctx, guarded);
		if (refused) return { block: true, reason: refused };
		if (childParent()) {
			const routed = core.mcp.route(ctx, event.toolName, event.input, { delegate: current?.id ?? null, schema: () => listedSchema(pi, event.toolName) });
			if (routed && "refused" in routed) return { block: true, reason: routed.refused };
			if (routed) Object.assign(event.input, { teammate: routed.input.teammate });
		}
		const bash = event.toolName === "bash" && typeof event.input.command === "string";
		const launches = startsChildren(event);
		const startsChild = role.kind !== "child" && ((bash && launchesPi(event.input.command as string)) || launches);
		const next = await core.tools.call(ctx, { startsChild });
		follow(next, ctx);
		// A lead whose bind has not settled, has no parent and had one stored (and no explicit KATA_REF) would hand its child a parent made on the spot, which the stored parent then orphans: the first launch of a session is refused so a retry meets the bound parent.
		if (startsChild && next.settled === false && !next.parent && next.restoring && !explicit && !unboundRefused.has(ctx.sessionManager.getSessionId())) {
			unboundRefused.add(ctx.sessionManager.getSessionId());
			return { block: true, reason: UNBOUND_LEAD };
		}
		if (launches) { const refused = await subagentCall(event, ctx); if (refused) return refused; }
		if (!bash || !childParent()) return;
		const own = agent();
		if (!own) {
			// The join keeps failing: work that needs no Kata goes on untracked, and each later call tries the join again.
			if (core.shell.runsKata(event.input.command as string)) return { block: true, reason: CHILD_UNBOUND };
			if (shared) event.input.command = `${sharedPrefix(ctx)}${event.input.command}`;
			return;
		}
		try {
			const command = await core.shell.route(ctx, event.input.command as string, { delegate: own.id, ...(shared ? { env: { KATA_INBOX_USER: platform.env.get("KATA_INBOX_USER") ?? "" } } : {}) });
			// Any process this command starts inherits the lead's environment: give it this child's identity, not the lead's.
			event.input.command = shared ? `${sharedPrefix(ctx)}${command}` : command;
		}
		catch (error) { return { block: true, reason: String(error) }; }
	});
	// A call another extension blocked or the user aborted ends with no `tool_result`: what it reserved is freed when its execution ends.
	const released = (event: { toolName: string; toolCallId: string }) => {
		if (SUBAGENT_TOOLS.has(event.toolName)) { core.delegates.release(event.toolCallId); reservedCalls.delete(event.toolCallId); }
	};
	pi.on("tool_execution_end", released);
	pi.on("tool_result", async (event, ctx) => {
		released(event);
		// pi-subagents 0.91.0 waits for runs and reads them with tools of their own, so an end a child left is taken up there too.
		if (SUBAGENT_TOOLS.has(event.toolName) || event.toolName === "subagent_wait" || event.toolName === "subagent_status") recordEnds(ctx);
		if (childParent() && current) core.mcp.learn(event.toolName, toolResultOf(event), { ctx, delegate: current.id });
		const next = await core.tools.result(ctx, { ...toolResultOf(event), details: undefined });
		if (role.kind !== "child") lead = next;
		// A claim the plan keeps its parent against is told with the claim's own result, before the next plan write.
		const kept = role.kind === "child" || event.parentToolCallId || event.toolName === TODO ? undefined : await core.tools.keptClaim(ctx);
		// Under Kata's native adapter the inbox is Kata's to deliver.
		const notice = event.parentToolCallId || role.kind === "fell-back" || nativeSupplies(ctx.cwd) ? undefined : core.tools.inbox(ctx);
		const assignment = untold ? (await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.assignment : undefined;
		untold = false;
		const added = [assignment, kept, notice].filter((text): text is string => !!text);
		if (added.length) return { content: [...event.content, ...added.map(text => ({ type: "text" as const, text }))], structuredContent: event.structuredContent };
	});

	// An untracked child is only ever refused `todo`: leave it out of the tools pi declares to the model, and put it back, only when this
	// plugin removed it, if the child's record later says otherwise. A pi without the active-tools API keeps the tool, and its refusal answers.
	let removedTodo = false;
	function syncTodoTool(ctx: ExtensionContext) {
		try {
			if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
			const active = pi.getActiveTools();
			const has = active.includes(TODO);
			const offer = core.delegates.offersTodo(ctx);
			if (has && !offer) { pi.setActiveTools(active.filter(name => name !== TODO)); removedTodo = true; }
			else if (!has && offer && removedTodo) { pi.setActiveTools([...active, TODO]); removedTodo = false; }
		}
		catch (error) { debug(`Kata could not change the active tools: ${String(error)}`); }
	}

	const STRIPPED = [PROMPT_TAGS.contract, PROMPT_TAGS.inbox].map(tag => new RegExp(`\\n\\n<${tag}>\\n[\\s\\S]*?\\n</${tag}>`, "g"));
	pi.on("before_agent_start", async (event, ctx) => {
		const prepare = async () => {
			const child = childParent();
			if (child) {
				ran = true;
				unjoined = startingText(event);
				untold = false;
				await join(ctx).catch(error => { if (!isUnusable(error)) throw error; debug(error); });
			}
			exportParent(ctx);
			const native = nativeSupplies(ctx.cwd);
			if (native) core.session.stopInbox();
			const { sections: text, lead: next } = await core.session.beforePrompt(ctx, { contract: !native, inbox: !native });
			if (role.kind !== "child") lead = next;
			recordEnds(ctx);
			const sections = event.systemPromptOptions.sections;
			if (text.contract) sections[PROMPT_TAGS.contract] = text.contract;
			if (text.inbox) sections[PROMPT_TAGS.inbox] = text.inbox;
			if (role.kind === "child") {
				// Kata's own pi adapter, when it ran first, gave this session the contract and the lead's inbox: a child has its assignment and its own inbox.
				delete sections[PROMPT_TAGS.contract];
				if (!text.inbox) delete sections[PROMPT_TAGS.inbox];
				const forced = event.systemPromptOptions.forceSystemPrompt;
				if (typeof forced === "string") event.systemPromptOptions.forceSystemPrompt = STRIPPED.reduce((prompt, tag) => prompt.replace(tag, ""), forced);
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
		};
		if (role.kind === "child") await prepare();
		else await asides.turn(ctx.sessionManager.getBranch(), prepare);
	});
	pi.on("agent_end", () => { asides.turnEnded(); });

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
		asides.contextLost();
		// A child that fell back to main is a main session again in a session that replaces it.
		if (role.kind === "fell-back") role = { kind: "main" };
		const hosted = initial ? undefined : hostedBy(event?.reason, ctx.sessionManager.getHeader?.()?.parentSession);
		if (hosted) {
			initial = hosted;
			shared = true;
			explicit = undefined;
			platform.env.set("KATA_REF", undefined);
			role = { kind: "child", parent: hosted };
		}
		const saved = savedOf(ctx);
		if (saved?.marker && (!explicit || role.kind === "child")) {
			role = { kind: "child", parent: saved.marker };
			current = saved.record;
			platform.env.set("KATA_TEAMMATE", agent()!.teammate);
			platform.env.set("KATA_REF", undefined);
		}
		// A /fork replaces the source session in this process: the fork takes the tasks the source holds.
		const forked = event?.reason === "fork";
		const forkOf = forked ? forkSourceOf(ctx.sessionManager.getHeader()?.parentSession) : undefined;
		const source = forkOf ? forkSources.get(forkOf) : undefined;
		if (forkOf) forkSources.delete(forkOf);
		liveCwd = role.kind === "main" && (ctx.mode === "tui" || ctx.mode === "rpc") && !nativeSupplies(ctx.cwd) ? ctx.cwd : undefined;
		liveCtx = ctx;
		const attended = event?.reason === "reload" || forked ? keptAttention.value : undefined;
		if (attended) keptAttention.value = undefined;
		const started = childParent();
		// Only a /new, or a startup on a session with no conversation yet, begins empty; a resume, a fork, a reload and `--continue` carry runs this process never saw.
		const resumed = !(event?.reason === "new" || event?.reason === "startup" && !hasConversation(ctx.sessionManager.getBranch()));
		const next = await startMain({ offerTickets: core.offerTickets, session: { startupNotice: context => { const work = core.session.startupNotice(context); runtime.track?.(work); return work; } } }, ctx, {
			// A child replaces the session its lead exported.
			transcript: () => exportTranscript(platform.env, NAMESPACE, ctx.sessionManager.getSessionId()),
			async start() {
				const first = await core.session.start(ctx, { child: started && !started.ref ? started.workspace : undefined, forked, source, attended, resumed, attention: attentionFor(ctx) });
				if (first) return first;
				// Kata does not answer from the child's workspace: this is a main session now, but KATA_INBOX_USER is still the lead's address; dropping it keeps this process off the lead's inbox. Its own children set theirs when they join.
				role = { kind: "fell-back" };
				platform.env.set("KATA_INBOX_USER", undefined);
				return await core.session.start(ctx, { forked, source, attended, resumed, attention: attentionFor(ctx) }) as Lead;
			},
			// One notice per process, from the startup of an interactive main session.
			startup: () => role.kind === "main" && ctx.hasUI && event?.reason === "startup",
			// Only the interactive main session has an editor; session_start fires again per session.
			ui: () => role.kind !== "child" && ctx.hasUI ? ctx.ui : undefined,
			debug,
		});
		const parent = childParent();
		// pi-subagents chooses the model of a session it shares its process with, the lead's when nothing names another.
		if (!shared && parent?.provider && parent.model) {
			const inherit = inheritsModel(process.argv);
			const model = inherit.model ? ctx.modelRegistry?.find(parent.provider, parent.model) : undefined;
			const same = !!model && ctx.model?.provider === model.provider && ctx.model?.id === model.id;
			const switched = same || (!!model && await pi.setModel(model).catch(error => { debug(`Kata could not switch to the parent model: ${String(error)}`); return false; }));
			// The parent's thinking level only fits the parent's model.
			if (switched && inherit.thinking && parent.thinking) pi.setThinkingLevel(parent.thinking as any);
		}
		follow(next, ctx);
		recordEnds(ctx);
		if (role.kind !== "child" && !shared) pruneEnds(ctx.sessionManager.getSessionId());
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
	pi.on("session_compact", () => { forgetTodo(); asides.contextLost(); core.session.forgetTold(); });
	pi.on("session_tree", async (_event, ctx) => {
		forgetTodo();
		asides.contextLost();
		follow(await core.session.tree(ctx), ctx);
	});
	// A child's shutdown is its last act; give its own issue cleanup time to finish.
	// A reload continues the same session, so it is not an ending; neither is a fork, which goes on with the source's tasks.
	pi.on("session_shutdown", async (event, ctx) => {
		asides.contextLost();
		childLoading?.dispose(); childLoading = undefined;
		// The transcript pair is not cleared here: pi fires this on the old instance for reload/new/resume/fork, then the new instance's session_start in the same process, and a slow cleanup would delete the new pair. session_start overwrites it and process exit ends the rest.
		const reloading = event?.reason === "reload";
		const assistant = (ctx.sessionManager.getBranch() as any[]).filter(e => e.type === "message" && e.message?.role === "assistant");
		const report = lastText(assistant.map(e => e.message.content));
		// The end is on disk before anything asks Kata. A child that never joined is not joined now: the lead places its report.
		const child = reloading ? undefined : childParent();
		const end = randomUUID();
		let file: string | undefined;
		if (child) {
			ending = true;
			const ended = current ?? (unjoined !== undefined && report ? piChild.unjoined(ctx, child) : undefined);
			if (ended && (ran || !describe(ended).settled)) file = saveEnd(child.ends ?? child.sessionId, childEnd(ended, report, end));
		} else if (!reloading) recordEnds(ctx, true);
		const record = childParent() ? current : undefined;
		// A fork into a saved session gets the source's tasks at its start (its header names the source); an in-memory one cannot, so they are released.
		const closing: ShutdownReason = event?.reason === "reload" ? { kind: "reload" } : event?.reason === "fork" && !!event.targetSessionFile ? { kind: "fork", leave: tasks => { forkSources.set(tasks.session, tasks); } } : { kind: "end" };
		// A reload continues the same session: the child reports what it has said and has not exited.
		const settle = async () => {
			if (reloading) { if (report) await core.delegates.apply({ type: "reported", id: record!.id, text: report }); }
			else await core.delegates.exit(record!.id, { outcome: "ended", report, end });
		};
		// pi goes on with both in this process, so neither ends the attention; a fork it cannot hand tasks to keeps it too.
		if (event?.reason === "reload" || event?.reason === "fork") closing.keepAttention = kept => { keptAttention.value = kept; };
		await core.session.shutdown(ctx, record ? { kind: "end", delegate: { settle } } : closing);
		// Only whoever recorded this very end removes it; a child that never joined recorded nothing.
		if (file && record && unjoined === undefined) {
			const recorded = endRecorded(record, end), reader = child!.ends ?? child!.sessionId;
			// Read after the shutdown's wait; with the end not recorded by then, nothing is handed over and the refusals stay on the child.
			// The notice is written first, then the files go, then the record gives the entries up: a process that ends in between tells the lead twice, never not at all.
			core.delegates.takeRefused(record.id, refused => {
				const owed = recorded ? refused : [];
				const stored = !owed.length || !!saveEnd(reader, refusedEnd(record, reader, owed, end));
				dropCarried(file, record, stored ? owed : [], debug);
				if (recorded && stored) rmSync(file, { force: true });
				return stored && !!owed.length;
			});
		}
		if (!childParent() && !reloading && !shared) pruneEnds(ctx.sessionManager.getSessionId());
	});
}
