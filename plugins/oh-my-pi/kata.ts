// omp-kata: the adapter between oh-my-pi's extension API and the Kata core. This file only wires them:
//   - `registerTodoBackend` mirrors omp's saved todo list into Kata once `todo.backend` is `kata` (/settings → Tools → Todos);
//     with another backend selected the plugin leaves todos alone and says so once per session;
//   - the `tool_call` handler dispatches per tool: the ref guard, the todo guard, task-spawn reservations, delegate bash;
//   - `/todo takeover` and `/todo ref` are intercepted on `input`; every other `/todo` is omp's, and `/kata` is registered;
//   - task lifecycle and event streams map to delegate records (worker-bus.ts keeps them across threads);
//   - the prompt update is replayed from the session branch (prompt-replay.ts).
// What the plan, the parent closure and the replay do lives in the core and docs/reference/oh-my-pi.md.

import { closeSync, openSync, readSync } from "node:fs";
import { createKataCore, NATIVE_TODO_COMMANDS, snapshotEntry } from "./kata-core";
import { execKata, exportTranscriptSession, nodePlatform, sessionKey, spawnDetached, spawnEvents } from "./node-host";
import { NO_JOB } from "./kata-cli";
import { closeEnv, debugTo } from "./platform";
import { kataShell } from "./shell";
import { isUntracked, recordStore, spawnText, teammateFor } from "./delegates";
import { textOf } from "./model";
import { loadPluginSettings, resolveSettings } from "./settings";
import { answerKataCommand, KATA_DESCRIPTION, kataCommand, MAIN_ONLY } from "./session-status";
import { selectedBackend, watchBackend } from "./backend-setting";
import { promptReplay } from "./prompt-replay";
import * as bus from "./worker-bus";
import type { DelegateOutcome, DelegateRecord } from "./delegates";

const NAMESPACE = "omp";
const BACKEND_ID = "kata";
const EXECUTABLE = process.env.KATA_OMP_EXECUTABLE || "kata";
const EXECUTABLE_VARS = ["KATA_OMP_EXECUTABLE"];
const shell = kataShell({ basename: file => nodePlatform.path.basename(file), executable: EXECUTABLE, vars: EXECUTABLE_VARS });

// How a finished task job or lifecycle status ends its delegate; a status not listed is still running.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", failed: "failed", aborted: "aborted", cancelled: "aborted" };

// The texts of a task call's spawns, for the delegates it starts. The entry lasts as long as the core keeps what the spawns
// reserved (see Delegates.check): until the call is over, which is its result for a call that ran its spawns inside it, and
// the end of its background jobs for an async one (`jobs` holds their ids), whose spawns may start after the result.
type TaskCall = { texts: string[]; jobs?: Set<string> };

// A context's agent: the lead ("main"), a delegate ("sub"), or none (a command's context may carry no agent).
type Kind = "main" | "sub" | "none";
const kindOf = (ctx: any): Kind => ctx?.agent?.kind === "main" ? "main" : ctx?.agent?.kind === "sub" ? "sub" : "none";

export default function ompKata(pi: any, runtime = { execKata, spawnDetached }) {
	const debug = debugTo(process.env.KATA_OMP_DEBUG, nodePlatform.appendFile);
	const main = (ctx: any) => kindOf(ctx) === "main";
	const sessionId = (ctx: any): string | undefined => ctx?.sessionManager?.getSessionId?.();
	// A delegate's correlation key: its session file, resolved against its cwd.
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
		() => bus.records.of(leadSession()),
		ctx => {
			const key = sessionKeyOf(ctx);
			const record = key ? bus.records.at(key) : undefined;
			return record?.id === ctx.agent?.id ? record : undefined;
		},
		bus.records.put,
	);
	let resolved = resolveSettings({});
	const reload = async (ctx: any) => { resolved = resolveSettings(await loadPluginSettings(ctx.cwd, debug)); };
	const core = createKataCore({
		platform: nodePlatform,
		detached: (file, args, opts) => runtime.spawnDetached(file, args, opts, error => debug(`Kata attention skipped: ${String(error)}`)),
		// omp's timers, contained in the session and cleared at its shutdown.
		contextTimers: ctx => typeof ctx?.setTimeout === "function" && typeof ctx.clearTimer === "function" ? { setTimer: (fire, ms) => ctx.setTimeout(fire, ms), clearTimer: handle => ctx.clearTimer(handle) } : undefined,
		// omp's exec spawns with the environment it captured at startup and ignores an env option, so
		// a close that must carry the transcript identity is spawned here, without a shell or an env program.
		// A delegate runs in the lead's process: its closes carry its own session, never the lead's.
		exec: (file, args, { ctx, ...options }) => {
			const pair = transcriptPairOf(ctx);
			const env = options.env ?? (pair && closeEnv(nodePlatform.env, args, pair.agent, pair.id));
			return env ? runtime.execKata(file, args, { ...options, env }) : pi.exec(file, args, options);
		},
		appendEntry: (type, data) => {
			// A snapshot the core writes for a session that is no longer omp's live main session would land in the live
			// session's file. Skip it: the core re-derives its state from the branch on resume.
			const session = (data as { sessionId?: string } | undefined)?.sessionId;
			const live = leadSession();
			if (type === snapshotEntry(NAMESPACE) && live && session !== live) { debug(`skipped snapshot for ${session}: live session is ${live}`); return; }
			pi.appendEntry(type, data);
		},
		getSessionName: () => pi.getSessionName?.(),
		isMain: main,
		delegateStore: store,
		get liveInbox() {
			if (!resolved.liveInbox || typeof pi.sendUserMessage !== "function") return undefined;
			return { spawn: spawnEvents, deliver: (text: string) => pi.sendUserMessage(text, { deliverAs: "aside", attribution: "agent" }) };
		},
	}, { env: name => resolved.env(name), namespace: NAMESPACE, executable: EXECUTABLE, executableVars: EXECUTABLE_VARS, debugFile: process.env.KATA_OMP_DEBUG, attentionHarness: "pi", prefetch: true,
		native: true, delegateHost: { parentAgent: "omp.parent_agent_id", status: "omp.status" } });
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

	// omp's own `todo` tool runs; Kata mirrors its list through this backend after omp has saved it. A throw only
	// reports an extension error, so nothing here rejects.
	pi.registerTodoBackend({
		id: BACKEND_ID,
		label: "Kata",
		description: "Mirrors the todo list into Kata issues",
		async replace(phases: any, ctx: any) {
			// Read before the first await: a later /new changes what the session manager answers.
			const id = sessionId(ctx);
			const sm = ctx?.sessionManager;
			const captured = {
				branch: [...(sm?.getBranch?.() ?? [])] as unknown[],
				header: sm?.getHeader?.() as Header,
			};
			try {
				await enter(ctx);
				await core.todo.mirror(boundContext(ctx, id, captured), phases);
			} catch (error) { debug(error); }
		},
	});

	let noticeFor: string | undefined;
	const kataBackend = () => selectedBackend(pi.pi.settings, debug);
	function offNotice(ctx: any, backend: string | undefined) {
		if (!main(ctx) || backend === undefined || backend === BACKEND_ID) return;
		const id = sessionId(ctx);
		if (!id || noticeFor === id) return;
		noticeFor = id;
		ctx.ui?.notify?.(`Kata is not tracking your todo list: omp's todo backend is "${backend}". Pick Kata under /settings → Tools → Todos → Todo Backend.`, "warning");
	}
	function offWatcher(next: string) { if (seen) offNotice(seen, next); }
	// Only a main session shows the off-notice; sub-agent instances never watch.
	let unwatch: (() => void) | undefined;

	// /todo is built in and omp reserves its name; intercept the Kata subcommands before its dispatcher. Every other /todo is omp's.
	on("input", async (event, ctx) => {
		if (!main(ctx)) return;
		const text = event.text.trim();
		const match = /^\/todo\s+(\S+)(?:\s+([\s\S]*))?$/.exec(text);
		if (match && (NATIVE_TODO_COMMANDS as readonly string[]).includes(match[1]!)) {
			if (await kataBackend() === BACKEND_ID) {
				ctx.ui?.notify?.(await core.todo.command(ctx, `${match[1]} ${match[2] ?? ""}`.trim()), "info");
				return { handled: true };
			}
		}
	});

	// /kata is not built in. omp's command context may carry no agent: only the person types a command, so it answers for
	// the main session the latest event came from.
	pi.registerCommand?.("kata", {
		description: KATA_DESCRIPTION,
		async handler(args: string, ctx: any) {
			await enter(ctx);
			const at = main(ctx) ? ctx : !ctx?.agent && seen && main(seen) ? seen : undefined;
			const { text, error } = await answerKataCommand(async () => at ? kataCommand(core.session, at, args) : MAIN_ONLY);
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

	const leadOf = (ctx: any): { id: string; delegates?: bus.DelegateEvents } | undefined => {
		if (main(ctx)) {
			const id = sessionId(ctx);
			if (id) {
				bus.registerLead(id, core.delegates, () => { try { return core.tools.refs(seen); } catch (error) { debug(error); return undefined; } });
				return { id, delegates: core.delegates };
			}
			return undefined;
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
			const index = event.index ?? 0;
			void lead.delegates.start({
				id: event.id, sessionId: event.sessionFile ? sessionKey(event.sessionFile, ctx.cwd) : `${lead.id}:${event.id}`, leadSessionId: lead.id,
				text: spawnText({ prompt: taskCalls.get(event.parentToolCallId)?.texts[index], description: event.description }),
				agent: typeof event.agent === "string" && event.agent ? event.agent : undefined, parentAgentId: ctx.agent?.id, call: event.parentToolCallId, index,
			}, NO_JOB);
		} else if (OUTCOME[event.status]) {
			void lead.delegates.apply({ type: "exited", id: event.id, outcome: OUTCOME[event.status]! }, NO_JOB);
		}
	});

	// Every event of a delegate's session, worker threads included, reaches the main thread here. Its report is its last
	// assistant text, or what it yielded; streaming events are dropped first, since they arrive per token.
	pi.events?.on("task:subagent:event", (payload: any) => {
		const event = payload?.event, type = event?.type;
		if (type !== "message_end" && type !== "tool_execution_start") return;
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
		}
	});

	async function todoCall(event: any, ctx: any, record: DelegateRecord | undefined) {
		if (await kataBackend() !== BACKEND_ID) return;
		const owner = main(ctx) ? core : record && !isUntracked(record) ? core.delegate(record.id) : undefined;
		// A delegate's guard waits for its queued next use, inside the guard's own time bound.
		const reason = await owner?.todo.guard(ctx, event.input, !main(ctx) ? nextUseOf(ctx) : undefined);
		if (reason) return { block: true, reason };
	}

	async function taskCall(event: any, ctx: any) {
		if (!main(ctx) || !event.toolCallId) return;
		const items: any[] = Array.isArray(event.input?.tasks) ? event.input.tasks : [event.input];
		const texts = items.map(item => spawnText({ prompt: item?.task, description: item?.description, name: item?.name }));
		forLead(leadSession());
		taskCalls.set(event.toolCallId, { texts });
		// A spawn Kata could not be asked about runs unreserved: its delegate decides from its text when it starts.
		const reason = await core.delegates.reserve(texts, event.toolCallId, NO_JOB);
		if (!reason) return;
		over(event.toolCallId);
		return { block: true, reason };
	}

	// Every delegate bash call goes through delegateCommand: omp keeps one shell per session, so an identity variable set without
	// a Kata call in the command still reaches the Kata calls after it.
	function delegateBash(event: any, ctx: any, record: DelegateRecord | undefined) {
		if (kindOf(ctx) !== "sub" || typeof event.input?.command !== "string") return;
		const teammate = record?.teammate || teammateFor(ctx.agent.id, leadSession());
		const pair = transcriptPairOf(ctx);
		try {
			const command = shell.delegate(event.input.command, teammate, record?.binding, pair && { env: nodePlatform.env, ...pair });
			return command === event.input.command ? undefined : { input: { ...event.input, command } };
		}
		catch (error) { return { block: true, reason: String(error) }; }
	}

	// The session a close made in `ctx` records. A delegate runs in the lead's process, so its closes carry its own session,
	// never the lead's: its id is unknown until its session file has a header, and until then `id` is undefined (its closes
	// record nothing). Undefined for the lead before session start exported its pair: its closes go as omp spawns them.
	function transcriptPairOf(ctx: any): { agent: string; id: string | undefined } | undefined {
		if (!ctx || main(ctx)) {
			const { KATA_TRANSCRIPT_AGENT: agent, KATA_TRANSCRIPT_SESSION_ID: id } = process.env;
			return agent && id ? { agent, id } : undefined;
		}
		return childSession(store.of(ctx)?.sessionId) ?? { agent: NAMESPACE, id: undefined };
	}

	// A delegate's session file starts with a header carrying its own session id, the one AgentsView lists it under.
	const childSessions = new Map<string, string>();
	function childSession(file?: string) {
		if (!file) return undefined;
		if (!childSessions.has(file)) {
			let id = "";
			try {
				const fd = openSync(file, "r"), buffer = Buffer.alloc(4096);
				let length: number;
				try { length = readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
				for (const line of buffer.toString("utf8", 0, length).split("\n")) {
					const header = line.startsWith('{"type":"session"') ? JSON.parse(line) : undefined;
					if (header) { id = typeof header.id === "string" ? header.id : ""; break; }
				}
			} catch (error) {
				// The file may not be flushed yet; try again on the next close.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error);
			}
			if (!id) return undefined;
			childSessions.set(file, id);
		}
		return { agent: NAMESPACE, id: childSessions.get(file)! };
	}

	on("tool_result", async (event, ctx) => {
		// A call that ran its spawns inside it is over at its result, and so is one that failed (it spawned nothing). An async
		// call's background jobs may start their spawns after this result: it stays until they stop running.
		const call = event.toolName === "task" ? taskCalls.get(event.toolCallId) : undefined;
		if (call && !event.isError && event.details?.async) {
			call.jobs = new Set([event.details.async.jobId, ...(event.details.progress ?? []).map((spawn: any) => spawn?.id)].filter((id): id is string => typeof id === "string"));
			await syncJobs(ctx);
		} else if (call) over(event.toolCallId);
		await core.tools.result(ctx, event);
		// A delegate's todo list is not mirrored by omp (backends are main-session only), so its result carries the list here.
		if (event.toolName === "todo" && !event.isError && kindOf(ctx) === "sub" && event.details?.op !== "view" && Array.isArray(event.details?.phases) && await kataBackend() === BACKEND_ID) {
			const record = await recordOf(ctx);
			if (record && !isUntracked(record)) {
				await nextUseOf(ctx);
				await core.delegate(record.id).todo.mirror(ctx, event.details.phases);
			}
		}
		// The main session gets its requests from the host (live aside, or tern-kata's own delivery), so only a delegate checks here.
		if (main(ctx) || event.toolName === "task" || event.parentToolCallId) return;
		const notice = core.tools.inbox(ctx);
		if (notice) {
			replay.shown(ctx, core.tools.delivered(ctx));
			return { content: [...event.content, { type: "text", text: notice }] };
		}
	});
	// omp's own todo tracker does the reminding; the mirror keeps Kata in step with it.
	on("session_stop", (event, ctx) => core.session.settle(ctx, event.signal));

	const replay = promptReplay(core.tools);
	// omp discards the result of a revive and nothing needs the work.
	on("before_agent_start", async (event, ctx) => {
		const { sections } = await core.session.beforePrompt(ctx, { after: !main(ctx) ? nextUseOf(ctx) : undefined });
		const backend = await kataBackend();
		offNotice(ctx, backend);
		return replay.build(event, ctx, sections, main(ctx) && backend === BACKEND_ID);
	}, { skip: event => event.reason === "revive" });

	async function begin(ctx: any) {
		await reload(ctx);
		if (!main(ctx)) { await core.session.start(ctx, { after: nextUseOf(ctx) }); return; }
		unwatch ??= watchBackend(offWatcher);
		core.offerTickets(ctx.ui);
		exportTranscriptSession(NAMESPACE, sessionId(ctx));
		const backend = await kataBackend();
		await core.session.start(ctx);
		offNotice(ctx, backend);
	}

	on("session_start", (_event, ctx) => begin(ctx));
	on("session_switch", (_event, ctx) => begin(ctx));
	on("session_branch", async (_event, ctx) => { await reload(ctx); await core.session.branch(ctx); });
	on("session_tree", (_event, ctx) => core.session.tree(ctx));
	// The transcript pair is left for the next session_start to overwrite: clearing after a slow cleanup could delete the pair of an instance omp already started in this process.
	// A main session's shutdown runs the job sync beside the core's shutdown, which omp gives only a short budget.
	on("session_shutdown", async (_event, ctx) => {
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
				const id = sessionId(ctx);
				if (id) bus.releaseLead(id);
			}
		}
	}, { jobs: false });
}
