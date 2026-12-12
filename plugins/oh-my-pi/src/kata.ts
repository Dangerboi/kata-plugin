// omp-kata: the adapter between oh-my-pi's extension API and the Kata core. What it does is described in docs/reference/oh-my-pi.md.

import { closeSync, openSync, readSync } from "node:fs";
import { createAsides } from "../core/asides";
import { createKataCore, isFinishedEntry, NATIVE_TODO_COMMANDS, snapshotEntry } from "../core/kata-core";
import { itemRow } from "../core/wording";
import { mcpCarriesTeammate, mcpDelegateInput } from "../core/mcp";
import { delegateWhere } from "../core/kata-toml";
import { execKata, exportedTranscript, exportTranscriptSession, nodePlatform, sessionKey, spawnDetached, spawnEvents } from "../core/node-host";
import { NO_JOB } from "../core/kata-cli";
import { closeEnv, debugTo, executableSettingOf, readSetting, settingByName, waitAtMost } from "../core/platform";
import { LIMITS } from "../core/limits";
import path from "node:path";
import { isUntracked, recordStore, spawnText, teammateFor } from "../core/delegates";
import { archiveId, delegateKeys, textOf } from "../core/model";
import { forkSourceOf, sessionIdOf as sessionId } from "../core/host-types";
import { loadPluginSettings, resolveSettings } from "./settings";
import { answerKataCommand, completions, KATA_DESCRIPTION, KATA_SUBCOMMAND_HELP, kataCommand, MAIN_ONLY } from "../core/session-status";
import { selectedBackend, watchBackend } from "./backend-setting";
import { promptReplay } from "./prompt-replay";
import * as bus from "./worker-bus";
import type { DelegateOutcome, DelegateRecord } from "../core/delegates";

const NAMESPACE = "omp";
const BACKEND_ID = "kata";
const ompSetting = (name: string) => readSetting(settingByName(name)!, "omp", { variable: variable => process.env[variable] }).value as string;
const EXECUTABLE = ompSetting("executable");
const EXECUTABLE_VARS = settingByName("executable")!.hosts.omp!.vars!;
// The first omp that asks a todo backend's `apply`; an older one never refuses the lead's todo calls (see `oldNotice`).
const OMP_MINIMUM = "19.3.0";
// The version `/kata status` reports; the package manifest's, which tests/tooling/packaging.test.ts keeps equal.
const PLUGIN_VERSION = "5.8.0";
const ompOlder = (version: string): boolean => {
	const found = (text: string) => /^\D*(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number);
	const have = found(version), need = found(OMP_MINIMUM)!;
	if (!have) return false;
	for (const [i, n] of need.entries()) if (have[i] !== n) return have[i]! < n;
	return false;
};

// How a finished task job or lifecycle status ends its delegate; a status not listed is still running.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", failed: "failed", aborted: "aborted", cancelled: "aborted" };

// The texts of a task call's spawns, for the delegates it starts. The entry lasts as long as the core keeps what the spawns
// reserved (see Delegates.check): until the call is over, which is its result for a call that ran its spawns inside it, and
// the end of its background jobs for an async one (`jobs` holds their ids), whose spawns may start after the result.
// `context`: the text a batch shares among its tasks, read only for a request to leave the issue open (it names no plan item the tasks bind to).
type TaskCall = { texts: string[]; context?: string; jobs?: Set<string> };

type Kind = "main" | "sub" | "none";
const kindOf = (ctx: any): Kind => ctx?.agent?.kind === "main" ? "main" : ctx?.agent?.kind === "sub" ? "sub" : "none";

export default function ompKata(pi: any, runtime = { execKata, spawnDetached }) {
	const debug = debugTo(ompSetting("debugFile"), nodePlatform.appendFile);
	const main = (ctx: any) => kindOf(ctx) === "main";
	const sessionKeyOf = (ctx: { cwd: string; sessionManager?: { getSessionFile?(): string | undefined } } | undefined): string | undefined => {
		const file = ctx?.sessionManager?.getSessionFile?.();
		return file ? sessionKey(file, ctx!.cwd) : undefined;
	};
	// The context of the latest event: the lifecycle bus carries none. A sub identity that reaches a main-session handler (omp's advisor) never replaces the main one.
	let seen: any;
	const see = (ctx: any) => { if (main(ctx) || !seen || !main(seen)) seen = ctx; };
	const leadSession = () => seen && main(seen) ? sessionId(seen) : undefined;
	bus.joinBus(debug);
	const store = recordStore(
		lead => bus.records.of(lead ?? leadSession()),
		ctx => {
			const key = sessionKeyOf(ctx);
			const record = key ? bus.records.at(key) : undefined;
			return record?.id === ctx.agent?.id ? record : undefined;
		},
		bus.records.put,
	);
	let resolved = resolveSettings({});
	const reload = async (ctx: any) => { resolved = resolveSettings(await loadPluginSettings(ctx.cwd, debug)); };
	const asides = createAsides();
	// A turn is running between the end of our `before_agent_start` and `agent_end`: an aside sent then is judged by the next turn start. One sent while a turn starts (other handlers, our own setup) or while idle starts a turn of its own, and is judged one turn start later. The host's own `isIdle` is no help: it is false during a turn start's setup.
	let running = false;
	const working = () => running && seen?.isIdle?.() !== true;
	const core = createKataCore({
		platform: nodePlatform,
		detached: (file, args, opts) => runtime.spawnDetached(file, args, opts, error => debug(`Kata attention skipped: ${String(error)}`)),
		contextTimers: ctx => typeof ctx?.setTimeout === "function" && typeof ctx.clearTimer === "function" ? { setTimer: (fire, ms) => ctx.setTimeout(fire, ms), clearTimer: handle => ctx.clearTimer(handle) } : undefined,
		// omp's exec spawns with the environment it captured at startup and ignores an env option, so
		// a close that must carry the transcript identity is spawned here, without a shell or an env program.
		// A delegate runs in the lead's process: its closes carry its own session, never the lead's.
		exec: (file, args, { ctx, ...options }) => {
			const pair = transcriptPairOf(ctx);
			const env = options.env ?? (pair && closeEnv(nodePlatform.env, args, pair.agent, pair.id));
			return env || options.input !== undefined ? runtime.execKata(file, args, { ...options, env }) : pi.exec(file, args, options);
		},
		appendEntry: (type, data) => {
			// A snapshot or finished-delegate entry the core writes for a session that is no longer omp's live main session would land in
			// the live session's file. Skip it: the core re-derives its state from the branch on resume.
			const session = (data as { sessionId?: string } | undefined)?.sessionId;
			const live = leadSession();
			if ((type === snapshotEntry(NAMESPACE) || isFinishedEntry(NAMESPACE, type)) && live && session !== live) { debug(`skipped ${type} for ${session}: live session is ${live}`); return; }
			pi.appendEntry(type, data);
		},
		getSessionName: () => pi.getSessionName?.(),
		isMain: main,
		delegateStore: store,
		get liveInbox() {
			if (!resolved.liveInbox || typeof pi.sendUserMessage !== "function") return undefined;
			// omp gives no answer when it takes an aside (it keeps a queued one through Esc, but drops one it cannot queue, which rejects the send): a request counts as delivered once the aside is on the session branch (see `before_agent_start`).
			return { spawn: spawnEvents, deliver: (text: string, done: (committed: boolean) => void) => asides.deliver(() => pi.sendUserMessage(text, { deliverAs: "aside", attribution: "agent" }), text, seen?.sessionManager?.getBranch?.()?.length ?? 0, working(), done) };
		},
	}, { env: name => resolved.env(name), namespace: NAMESPACE, executable: EXECUTABLE, executableVars: EXECUTABLE_VARS, executableSetting: executableSettingOf("omp"), debugFile: ompSetting("debugFile"), settingsReport: () => resolved.report(), attentionHarness: "pi", prefetch: true,
		native: true, delegateHost: { parentAgent: delegateKeys(NAMESPACE).parentAgent, status: delegateKeys(NAMESPACE).status },
		sessionInbox: () => resolved.sessionInbox ? "omp" : undefined });
	const taskCalls = new Map<string, TaskCall>();
	let callsLead: string | undefined;
	const over = (call: string) => { taskCalls.delete(call); core.delegates.release(call); };
	const forLead = (id: string | undefined) => {
		if (callsLead === id) return;
		for (const call of [...taskCalls.keys()]) over(call);
		callsLead = id;
	};

	// Delegates whose end the lifecycle events missed: the async-job snapshot says they finished. Read in memory before every session or tool event.
	async function syncJobs(ctx: any) {
		const snapshot = ctx?.getAsyncJobSnapshot?.();
		if (!snapshot) return;
		const running: any[] = snapshot.running ?? [], records = store.records();
		for (const [call, { jobs }] of taskCalls) {
			if (jobs && !running.some(job => jobs.has(job.id) || jobs.has(job.agentId))) over(call);
		}
		for (const job of snapshot.recent ?? []) {
			const outcome = job.type === "task" ? OUTCOME[job.status] : undefined;
			if (!outcome) continue;
			const record = records.find(r => r.id === job.id || r.id === job.agentId);
			if (!record || record.exited || running.some(r => r.id === job.id || r.agentId === record.id)) continue;
			void core.delegates.apply({ type: "exited", id: record.id, outcome }, NO_JOB);
		}
	}
	// Every handler runs `enter` first, so `seen`, `leadSession()` and the lead's records are right when it reads them.
	const enter = async (ctx: any) => { see(ctx); await syncJobs(ctx); };
	type Handler = (event: any, ctx: any) => unknown;
	// `skip` drops events nothing needs; `jobs: false` leaves the job sync to a handler that must not wait for it.
	const on = (name: string, handler: Handler, options: { skip?: (event: any) => boolean; jobs?: false } = {}) => {
		pi.on(name, async (event: any, ctx: any) => {
			if (options.skip?.(event)) return;
			if (options.jobs === false) see(ctx); else await enter(ctx);
			return handler(event, ctx);
		});
	};

	// omp's context and session manager are class instances with private fields: a method only works called on the
	// original, so the view is a plain object (never Object.create or a spread). The branch and header are captured
	// by the caller before its first await, since the originals answer for omp's CURRENT session and leaf (a /new, a resume or
	// a /tree move changes them); the view answers from those copies, except `getEntries`, the one live read.
	type Header = { parentSession?: unknown } | null | undefined;
	const boundContext = (ctx: any, id: string | undefined, captured: { branch: unknown[]; header: Header }) => {
		const bind = (owner: any, name: string) => typeof owner?.[name] === "function" ? owner[name].bind(owner) : undefined;
		return {
			cwd: ctx?.cwd, agent: ctx?.agent, ui: ctx?.ui,
			setTimeout: bind(ctx, "setTimeout"), clearTimer: bind(ctx, "clearTimer"),
			sessionManager: {
				getSessionId: () => id,
				getBranch: () => captured.branch,
				getHeader: () => captured.header,
				getEntries: bind(ctx?.sessionManager, "getEntries"),
			},
		};
	};

	// What a backend call works on, read before its first await: a later /new changes what the session manager answers.
	const captureContext = (ctx: any) => {
		const sm = ctx?.sessionManager;
		return boundContext(ctx, sessionId(ctx), { branch: [...(sm?.getBranch?.() ?? [])] as unknown[], header: sm?.getHeader?.() as Header });
	};
	// omp's own `todo` tool runs. `apply` refuses a main-session call Kata's rules forbid by returning `{ block, reason }`, before omp commits it
	// (omp asks it for the main session only; a delegate's call is guarded in `tool_call`). A throw from `apply` is an extension error that fails
	// the call, not a refusal, so the core's `applyRefusal` never rejects. Kata mirrors the list through `replace` after omp has saved it; a throw there
	// only reports an extension error, so nothing in it rejects.
	pi.registerTodoBackend({
		id: BACKEND_ID,
		label: "Kata",
		description: "Mirrors the todo list into Kata issues",
		async replace(phases: any, ctx: any) {
			const bound = captureContext(ctx);
			// A result waiting for this list must not wait for a pass that never starts: the core is told the list failed.
			try { await enter(ctx); }
			catch (error) { debug(error); core.todo.mirrorFailed(bound, phases); return; }
			await core.todo.mirror(bound, phases);
		},
		async apply(change: any, ctx: any) {
			const bound = captureContext(ctx);
			await enter(ctx);
			const reason = await core.todo.applyRefusal(bound, change);
			if (reason) return { block: true, reason };
		},
	});

	let noticeFor: string | undefined;
	// The last backend omp reported: a transcript presenter must answer at once, so it reads this instead of asking.
	let backendNow: string | undefined;
	const kataBackend = async () => backendNow = await selectedBackend(pi.pi.settings, debug);
	function offNotice(ctx: any, backend: string | undefined) {
		if (!main(ctx) || backend === undefined || backend === BACKEND_ID) return;
		const id = sessionId(ctx);
		if (!id || noticeFor === id) return;
		noticeFor = id;
		ctx.ui?.notify?.(`Kata is not tracking your todo list: omp's todo backend is "${backend}". Pick Kata under /settings → Tools → Todos → Todo Backend.`, "warning");
	}
	// An omp before 19.3.0 never asks a backend's `apply`, so the lead's todo calls would go unchecked with nothing said: the user is told once per session.
	// A version omp does not report counts as new enough.
	let oldFor: string | undefined;
	function oldNotice(ctx: any, backend: string | undefined) {
		const version = pi.pi?.VERSION;
		if (!main(ctx) || backend !== BACKEND_ID || typeof version !== "string" || !ompOlder(version)) return;
		const id = sessionId(ctx);
		if (!id || oldFor === id) return;
		oldFor = id;
		ctx.ui?.notify?.(`Kata cannot refuse your todo calls: omp ${version} does not ask the todo backend before it commits a call, and the plugin needs omp ${OMP_MINIMUM} or later. The list is still mirrored into Kata. Update omp.`, "warning");
	}
	function offWatcher(next: string) { backendNow = next; if (seen) offNotice(seen, next); }
	// Only a main session shows the off-notice; sub-agent instances never watch.
	let unwatch: (() => void) | undefined;

	// omp 19.4.0 and later ask a transcript presenter how to draw its stop-time todo reminder card (when the user turned
	// `extensionRenderers.transcriptPresenters` on). With Kata as the backend, the card names the plan parent and each open item's
	// Kata ref; any other block, and a reminder with no Kata ref in it, is left to omp. An older omp has no such registration.
	// omp asks again for every block whenever its presentation refreshes, so a card keeps the answer it was first drawn with (an
	// `undefined` too), by block id, until the session changes.
	const cards = new Map<string, OmpTranscriptPresentation>();
	if (typeof pi.registerTranscriptPresenter === "function") {
		pi.registerTranscriptPresenter((block: OmpTranscriptBlock): OmpTranscriptPresentation => {
			if (block?.type !== "event" || block.event?.type !== "todo_reminder" || !block.event.todos) return undefined;
			if (cards.has(block.id)) return cards.get(block.id);
			const answer = ((): OmpTranscriptPresentation => {
				if (backendNow !== BACKEND_ID || !seen || !main(seen)) return undefined;
				const plan = core.todo.reminder(seen);
				if (!plan) return undefined;
				const open = block.event.todos.filter(todo => todo.status === "pending" || todo.status === "in_progress");
				if (!open.some(todo => plan.refs.get(todo.content))) return undefined;
				// A ticket item's text already starts with its ticket's ref, so a row that prints a ref shows the action after it; a row with no ref shows the text as written.
				const rows = open.map(todo => {
					const ref = plan.refs.get(todo.content);
					const row = ref ? itemRow(todo.content, ref) : { ref: undefined, text: todo.content };
					return [row.ref, row.text, `(${todo.status.replace("_", " ")})`].filter(Boolean).join(" ");
				});
				return { compact: { label: plan.parent ? `Kata plan ${plan.parent}` : "Kata", rows } };
			})();
			cards.set(block.id, answer);
			return answer;
		});
	}

	// omp's own stop-time reminder names the open items by text only, and its text cannot be reworded. With Kata as the backend the plugin steers a hidden message
	// with the Kata ref of each open item into the turn the reminder continues, so the model closes the issue by ref without searching Kata for it.
	on("todo_reminder", async (event, ctx) => {
		if (!main(ctx) || await kataBackend() !== BACKEND_ID || typeof pi.sendMessage !== "function" || !Array.isArray(event.todos)) return;
		const content = await core.todo.remind(ctx, event.todos);
		if (content) pi.sendMessage({ customType: "kata-reminder", content, display: false, attribution: "agent" }, { deliverAs: "steer" });
	});

	// /todo is built in and omp reserves its name; intercept the Kata subcommands before its dispatcher. Every other /todo is omp's.
	on("input", async (event, ctx) => {
		if (!main(ctx)) return;
		const text = event.text.trim();
		const match = /^\/todo\s+(\S+)(?:\s+([\s\S]*))?$/.exec(text);
		if (match && (NATIVE_TODO_COMMANDS as readonly string[]).includes(match[1]!)) {
			if (await kataBackend() === BACKEND_ID) {
				ctx.ui?.notify?.((await core.todo.command(ctx, `${match[1]} ${match[2] ?? ""}`.trim())).text, "info");
				return { handled: true };
			}
		}
	});

	// /kata is not built in. omp's command context may carry no agent: only the person types a command, so it answers for
	// the main session the latest event came from.
	pi.registerCommand?.("kata", {
		description: KATA_DESCRIPTION,
		getArgumentCompletions: (prefix: string) => completions(KATA_SUBCOMMAND_HELP, prefix),
		async handler(args: string, ctx: any) {
			await enter(ctx);
			const at = main(ctx) ? ctx : !ctx?.agent && seen && main(seen) ? seen : undefined;
			const { text, error } = await answerKataCommand(async () => at ? kataCommand(core.session, at, args, { plugin: PLUGIN_VERSION, host: typeof pi.pi?.VERSION === "string" ? `omp ${pi.pi.VERSION}` : undefined }) : MAIN_ONLY);
			if (error !== undefined) debug(error);
			ctx?.ui?.notify?.(text, error === undefined ? "info" : "warning");
		},
	});

	const nextUseOf = (ctx: any): Promise<void> | undefined => {
		const key = kindOf(ctx) === "sub" ? sessionKeyOf(ctx) : undefined;
		return key ? bus.nextUse(key, ctx.agent.id) : undefined;
	};
	// A worker's copy holds a delegate's record only once the main thread answered: wait for an answer still on its way,
	// or a tool call made before it is neither reported nor attributed to the delegate's teammate.
	const recordOf = async (ctx: any) => {
		const key = bus.onWorker ? sessionKeyOf(ctx) : undefined;
		if (key) await bus.awaitAnswer(key);
		return store.of(ctx);
	};

	const registerLead = (id: string) => bus.registerLead(id, core.delegates, () => { try { return core.tools.refs(seen); } catch (error) { debug(error); return undefined; } });
	const leadOf = (ctx: any): { id: string; delegates?: bus.DelegateEvents } | undefined => {
		if (main(ctx)) {
			const id = sessionId(ctx);
			if (id && !bus.hasShutDown(id)) registerLead(id);
			return id ? { id, delegates: core.delegates } : undefined;
		}
		const owner = store.of(ctx);
		return owner ? { id: owner.leadSessionId, delegates: bus.leadDelegates(owner.leadSessionId) } : undefined;
	};

	pi.events?.on("task:subagent:lifecycle", (event: any) => {
		const ctx = seen;
		if (!ctx || !event?.id) return;
		const lead = leadOf(ctx);
		if (!lead?.delegates) return;
		if (event.status === "started") {
			forLead(lead.id);
			bus.releaseOthers(lead.id);
			const index = event.index ?? 0;
			const sessionId = event.sessionFile ? sessionKey(event.sessionFile, ctx.cwd) : `${lead.id}:${event.id}`;
			void lead.delegates.start({
				id: event.id, sessionId, archiveId: archiveOf(sessionId), leadSessionId: lead.id,
				text: spawnText({ prompt: taskCalls.get(event.parentToolCallId)?.texts[index], description: event.description }), context: taskCalls.get(event.parentToolCallId)?.context,
				description: typeof event.description === "string" && event.description ? event.description : undefined,
				agent: typeof event.agent === "string" && event.agent ? event.agent : undefined, parentAgentId: ctx.agent?.id, call: event.parentToolCallId, index,
			}, NO_JOB);
		} else if (OUTCOME[event.status]) {
			noteArchive(lead, event.id);
			void lead.delegates.apply({ type: "exited", id: event.id, outcome: OUTCOME[event.status]! }, NO_JOB);
		}
	});

	// Every event of a delegate's session, worker threads included, reaches the main thread here. Its report is its last
	// assistant text, or what it yielded; streaming events are dropped first, since they arrive per token.
	pi.events?.on("task:subagent:event", (payload: any) => {
		const event = payload?.event, type = event?.type;
		if (type !== "message_end" && type !== "tool_execution_start") return;
		if (seen && typeof payload.id === "string") { const lead = leadOf(seen); if (lead) noteArchive(lead, payload.id); }
		let text: string | undefined;
		if (type === "message_end" && event.message?.role === "assistant") text = textOf(event.message.content);
		// A yield whose `type` is a non-empty list is one section of an incremental result, not the whole report; a string
		// or null (strict-mode providers) type is terminal.
		else if (type === "tool_execution_start" && event.toolName === "yield" && !(Array.isArray(event.args?.type) && event.args.type.length > 0)) {
			// Data wins: backends fill the optional `error` with "" or a placeholder beside real data.
			const { data, error } = event.args ?? {};
			text = data !== undefined && data !== null ? (typeof data === "string" ? data : JSON.stringify(data, null, 2))
				: typeof error === "string" && error.trim() ? `Failed: ${error.trim()}` : undefined;
		}
		if (!text?.trim() || !seen || typeof payload.id !== "string") return;
		void leadOf(seen)?.delegates?.apply({ type: "reported", id: payload.id, text }, NO_JOB);
	});

	on("tool_call", async (event, ctx) => {
		await core.tools.call(ctx);
		const record = kindOf(ctx) === "sub" ? await recordOf(ctx) : undefined;
		if (record) bus.ranTool(record);
		const key = bus.onWorker && kindOf(ctx) === "sub" ? sessionKeyOf(ctx) : undefined;
		const refused = await core.tools.refGuard(ctx, { tool: event.toolName, input: event.input }, () => key ? bus.askRefs(key) : undefined);
		if (refused) return { block: true, reason: refused };
		switch (event.toolName) {
			case "todo": return todoCall(event, ctx, record);
			case "task": return taskCall(event, ctx);
			case "bash": return delegateBash(event, ctx, record);
			default: return delegateMcp(event, ctx, record);
		}
	});

	async function todoCall(event: any, ctx: any, record: DelegateRecord | undefined) {
		if (await kataBackend() !== BACKEND_ID) return;
		// omp asks a backend's `apply` about the main session's calls only; a tracked delegate's call is guarded here, and the guard waits for
		// the delegate's queued next use, inside its own time bound.
		if (main(ctx) || !record || isUntracked(record)) return;
		const reason = await core.delegate(record.id).todo.guard(ctx, event.input, nextUseOf(ctx));
		if (reason) return { block: true, reason };
	}

	async function taskCall(event: any, ctx: any) {
		if (!main(ctx) || !event.toolCallId) return;
		const items: any[] = Array.isArray(event.input?.tasks) ? event.input.tasks : [event.input];
		const texts = items.map(item => spawnText({ prompt: item?.task, description: item?.description, name: item?.name }));
		forLead(leadSession());
		taskCalls.set(event.toolCallId, { texts, context: typeof event.input?.context === "string" ? event.input.context : undefined });
		// A spawn Kata could not be asked about runs unreserved: its delegate decides from its text when it starts.
		const reason = await core.delegates.reserve(texts, event.toolCallId, NO_JOB);
		if (!reason) return;
		over(event.toolCallId);
		return { block: true, reason };
	}

	// Every delegate bash call goes through the delegate rewrite: omp keeps one shell per session, so an identity variable set without
	// a Kata call in the command still reaches the Kata calls after it.
	async function delegateBash(event: any, ctx: any, record: DelegateRecord | undefined) {
		if (kindOf(ctx) !== "sub" || typeof event.input?.command !== "string") return;
		const teammate = record?.teammate || teammateFor(ctx.agent.id, leadSession());
		const pair = transcriptPairOf(ctx);
		try {
			const where = record?.binding ? await delegateWhere(nodePlatform, core.shell, event.input.command, ctx.cwd, record.binding.workspace) : undefined;
			const pinned = await core.delegates.pinnedEnv(event.input.command, ctx.cwd, record?.binding?.parent);
			const command = core.shell.mcpDelegate(core.shell.delegate(event.input.command, teammate, record?.binding, pair && { env: nodePlatform.env, ...pair }, pinned, where), teammate);
			return command === event.input.command ? undefined : { input: { ...event.input, command } };
		}
		catch (error) { return { block: true, reason: String(error) }; }
	}

	// A delegate's direct Kata MCP create, comment or message-carrying notify carries its teammate (the bash form is rewritten with the rest of the command, in `delegateBash`).
	// The name and input decide first; only a candidate asks omp for the tool list. A listed tool's own input schema tells Kata's server from a
	// look-alike; a tool omp does not list, or an omp without `getAllTools`, gives none, and the name and input decide.
	function delegateMcp(event: any, ctx: any, record: DelegateRecord | undefined) {
		if (kindOf(ctx) !== "sub" || !mcpCarriesTeammate(event.toolName, event.input)) return;
		const listed: { name: string; parameters?: unknown } | undefined = typeof pi.getAllTools === "function" ? pi.getAllTools().find((tool: { name: string }) => tool.name === event.toolName) : undefined;
		const schema = listed && (listed.parameters ?? null);
		const input = mcpDelegateInput(event.toolName, event.input, record?.teammate || teammateFor(ctx.agent.id, leadSession()), { schema });
		return input && { input };
	}

	// The session a close made in `ctx` records. A delegate runs in the lead's process, so its closes carry its own session,
	// never the lead's: its id is unknown until its session file has a header, and until then `id` is undefined (its closes
	// record nothing). Undefined for the lead before session start exported its pair: its closes go as omp spawns them.
	function transcriptPairOf(ctx: any): { agent: string; id: string | undefined } | undefined {
		if (!ctx || main(ctx)) return exportedTranscript();
		return childSession(store.of(ctx)?.sessionId) ?? { agent: NAMESPACE, id: undefined };
	}

	// The header line of a session file, or undefined while the file is not readable or flushed.
	function headerOf(file: string): Record<string, unknown> | undefined {
		try {
			const fd = openSync(file, "r"), buffer = Buffer.alloc(4096);
			let length: number;
			try { length = readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
			for (const line of buffer.toString("utf8", 0, length).split("\n")) if (line.startsWith('{"type":"session"')) return JSON.parse(line);
		} catch (error) {
			// The file may not be flushed yet; try again on the next close.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error);
		}
		return undefined;
	}
	// A delegate's session file starts with a header carrying its own session id, the one AgentsView lists it under.
	const childSessions = new Map<string, string>();
	function childSession(file?: string) {
		if (!file) return undefined;
		if (!childSessions.has(file)) {
			const id = headerOf(file)?.id;
			if (typeof id !== "string" || !id) return undefined;
			childSessions.set(file, id);
		}
		return { agent: NAMESPACE, id: childSessions.get(file)! };
	}

	// The id AgentsView lists a delegate's session under: its header's id, known once the session file has one.
	const archiveOf = (file?: string) => { const id = childSession(file)?.id; return id ? archiveId(NAMESPACE, id) : undefined; };
	// A delegate whose session header was not readable at its start tells its lead's core the id once it is.
	// A delegate is looked at until its archive id is known or can never be (no session file): every event of every delegate asks first, so the work stays small.
	// Keyed by the lead's session too: a later session in this process may reuse a delegate id.
	const archiveSettled = new Set<string>();
	function noteArchive(lead: { id: string; delegates?: bus.DelegateEvents }, id: string) {
		const settled = `${lead.id}:${id}`;
		if (archiveSettled.has(settled)) return;
		const record = store.records(lead.id).find(r => r.id === id);
		if (!record || !lead.delegates) return;
		if (record.archiveId || record.sessionId === `${lead.id}:${id}`) { archiveSettled.add(settled); return; }
		const archive = archiveOf(record.sessionId);
		if (!archive) return;
		archiveSettled.add(settled);
		void lead.delegates.apply({ type: "archived", id, archiveId: archive }, NO_JOB);
	}

	on("tool_result", async (event, ctx) => {
		// A todo call's list gets the Kata lines of what its mirror did. The context is read before the first await, as `captureContext` says.
		const isTodoList = event.toolName === "todo" && !event.isError && event.details?.op !== "view" && Array.isArray(event.details?.phases);
		const captured = isTodoList ? captureContext(ctx) : undefined;
		const viewed = event.toolName === "todo" && !event.isError && event.details?.op === "view" ? captureContext(ctx) : undefined;
		// A call that ran its spawns inside it is over at its result, and so is one that failed (it spawned nothing). An async
		// call's background jobs may start their spawns after this result: it stays until they stop running.
		const call = event.toolName === "task" ? taskCalls.get(event.toolCallId) : undefined;
		if (call && !event.isError && event.details?.async) {
			call.jobs = new Set([event.details.async.jobId, ...(event.details.progress ?? []).map((spawn: any) => spawn?.id)].filter((id): id is string => typeof id === "string"));
			await syncJobs(ctx);
		} else if (call) over(event.toolCallId);
		await core.tools.result(ctx, event);
		// The Kata lines for a todo call: what the mirror did for the tasks it dropped or removed, which the model cannot otherwise see.
		let kataText: string | undefined, planText: string | undefined;
		// A delegate's todo list is not mirrored by omp (backends are main-session only), so its result carries the list here.
		if (captured && kindOf(ctx) === "sub" && await kataBackend() === BACKEND_ID) {
			const record = await recordOf(ctx);
			if (record && !isUntracked(record)) {
				await nextUseOf(ctx);
				kataText = await core.delegate(record.id).todo.notice(ctx, event.details.phases, { applies: true });
			}
		} else if (captured && main(ctx) && await kataBackend() === BACKEND_ID) {
			// The plan goes out with the list once a pass covering it took the whole list, unless the model already read that text: it then holds the plan and the next prompt skips it.
			({ notice: kataText, plan: planText } = await core.todo.result(captured, event.details.phases, { plan: true, read: replay.planRead(captured) }));
			if (planText) replay.planShown(ctx, planText, event.toolCallId);
		} else if (viewed && main(ctx) && await kataBackend() === BACKEND_ID) {
			// A view takes no mirror pass or plan: it carries the owed one-time lines (a finding, an untracked delegate, a queued line) and uses them up.
			kataText = await core.todo.view(viewed) || undefined;
		}
		// Right after the list (the Kata lines, then the plan), before anything else the result carries.
		const content = kataText || planText ? [...event.content, ...kataText ? [{ type: "text", text: kataText }] : [], ...planText ? [{ type: "text", text: planText }] : []] : event.content;
		// The main session gets its requests from the host (live aside, or tern-kata's own delivery), so only a delegate checks here.
		if (main(ctx) || event.toolName === "task" || event.parentToolCallId) return content !== event.content ? { content } : undefined;
		const notice = core.tools.inbox(ctx);
		if (notice) {
			replay.shown(ctx, core.tools.delivered(ctx));
			return { content: [...content, { type: "text", text: notice }] };
		}
		if (content !== event.content) return { content };
	});
	// omp's own todo tracker does the reminding; the mirror keeps Kata in step with it.
	on("session_stop", (event, ctx) => core.session.settle(ctx, event.signal));

	const replay = promptReplay(core.tools);
	// omp discards the result of a revive and nothing needs the work.
	on("before_agent_start", async (event, ctx) => {
		if (main(ctx)) asides.settle(ctx.sessionManager?.getBranch?.());
		const { sections } = await core.session.beforePrompt(ctx, { after: !main(ctx) ? nextUseOf(ctx) : undefined });
		const backend = await kataBackend();
		offNotice(ctx, backend);
		oldNotice(ctx, backend);
		const update = replay.build(event, ctx, sections, main(ctx) && backend === BACKEND_ID);
		if (main(ctx)) running = true;
		return update;
	}, { skip: event => event.reason === "revive" });

	async function begin(ctx: any, startup = false) {
		if (main(ctx)) { cards.clear(); replay.forget(ctx); }
		await reload(ctx);
		if (!main(ctx)) { await core.session.start(ctx, { after: nextUseOf(ctx) }); return; }
		const id = sessionId(ctx);
		if (id) registerLead(id);
		unwatch ??= watchBackend(offWatcher);
		core.offerTickets(ctx.ui);
		exportTranscriptSession(NAMESPACE, sessionId(ctx));
		const backend = await kataBackend();
		await core.session.start(ctx);
		// Detached: the start is not delayed; omp's own notices below stay as they are.
		if (startup) void core.session.startupNotice(ctx).catch(debug);
		offNotice(ctx, backend);
		oldNotice(ctx, backend);
	}

	on("session_start", (_event, ctx) => begin(ctx, true));
	// The audit of the session a switch leaves, until it has ended: `begin` waits for it, so the new session's settings, records and transcript
	// never replace the leaving session's while one of its Kata calls is still to run.
	let leaving: Promise<void> | undefined;
	// Registered without `on`: its `enter` would move the latest context to the new session before the wait.
	pi.on("session_switch", async (_event: any, ctx: any) => {
		if (main(ctx)) asides.drop();
		const audit = leaving;
		if (audit) { await waitAtMost(audit, LIMITS.switchAuditMs, debug, nodePlatform); if (leaving === audit) leaving = undefined; }
		await enter(ctx);
		return begin(ctx);
	});
	// omp emits no shutdown for the session `/new` or `/resume` leaves. This runs while it is still the live one (omp awaits it before the switch), so
	// the audit of its automatic parents reads its own context, settings, records and transcript. Not for a fork, nor a resume of the session itself
	// or of a fork of it, which keep the plan. A `/new` that omp makes a fork (`parentSession`) says so nowhere in this event: it is audited like a quit.
	on("session_before_switch", async (event, ctx) => {
		if (!main(ctx) || event.reason === "fork") return;
		if (event.reason === "resume" && typeof event.targetSessionFile === "string") {
			const current = ctx.sessionManager?.getSessionFile?.(), id = sessionId(ctx);
			if (current && path.resolve(event.targetSessionFile) === path.resolve(current)) return;
			const source = forkSourceOf(headerOf(event.targetSessionFile)?.parentSession);
			if (source && source === id) return;
		}
		const abandon = new AbortController();
		let start!: () => void;
		const began = new Promise<true>(resolve => { start = () => resolve(true); });
		const audit = core.session.leave(ctx, { abandon: abandon.signal, started: () => start() }).catch(debug);
		// Behind a Kata call of the session that is still running, the audit is not worth holding the switch for.
		if (!await waitAtMost(began, LIMITS.switchAuditStartMs, debug, nodePlatform)) { abandon.abort(); return; }
		leaving = audit;
		await waitAtMost(audit, LIMITS.shutdownMs, debug, nodePlatform);
	});
	// A branch move leaves the branch the asides were sent from.
	on("session_branch", async (_event, ctx) => { if (main(ctx)) asides.drop(); await reload(ctx); await core.session.branch(ctx); });
	on("session_tree", (_event, ctx) => { if (main(ctx)) asides.drop(); return core.session.tree(ctx); });
	// The model no longer holds what was said to it before the compaction: the section carries the delivered requests again.
	// `/clear` resets the context in the same session: what was said before it is gone, as after a compaction.
	const forgetSaid = (_event: unknown, ctx: any) => { if (main(ctx)) { asides.drop(); core.session.forgetTold(); } };
	on("session_compact", forgetSaid);
	on("session_clear", forgetSaid);
	on("agent_end", (_event, ctx) => { if (main(ctx)) running = false; });
	// The transcript pair is left for the next session_start to overwrite: clearing after a slow cleanup could delete the pair of an instance omp already started in this process.
	// A main session's shutdown runs the job sync beside the core's shutdown, which omp gives only a short budget.
	on("session_shutdown", async (_event, ctx) => {
		if (main(ctx)) asides.drop();
		if (!main(ctx)) {
			await syncJobs(ctx);
			await core.session.shutdown(ctx);
			replay.forget(ctx);
			return;
		}
		const shutdown = core.session.shutdown(ctx);
		try { await syncJobs(ctx); }
		finally {
			try { await shutdown; } finally {
				unwatch?.();
				unwatch = undefined;
				replay.forget(ctx);
				const id = sessionId(ctx);
				if (id) bus.releaseLead(id);
			}
		}
	}, { jobs: false });
}
