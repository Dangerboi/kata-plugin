// omp-kata: the adapter between oh-my-pi's extension API and the Kata core. What it does is described in docs/reference/oh-my-pi.md.

import type { SavedClaims } from "../core/claim-ledger";
import { createAsides } from "../core/asides";
import { createKataCore } from "../core/kata-core";
import { entrySession, isCoreEntry } from "../core/saved-state";
import { hasConversation } from "../core/host-session";
import { left } from "./left-state";
import { NATIVE_TODO_COMMANDS } from "../core/todo-tool";
import { delegateEffortOffLine, effortText, itemRow, NATIVE_WORDING, REWRITTEN_NOTE, spawnResolvedLine, spawnResultLine, TODO_WORDING } from "../core/wording";
import { taskMarker } from "../core/delegate-text";
import { itemPrefix } from "../core/refs";
import { guardCall } from "./guard-call";
import { execKata, nodePlatform, spawnDetached, spawnEvents } from "../core/node-host";
import { exportTranscript, hostExec, listedSchema, startMain, toolResultOf } from "../core/pi-host";
import { registerKataCommand } from "../core/kata-command";
import { exportedTranscript, headerOf, lastMessages, sessionKey } from "./session-file";
import { meetsMinimum } from "../core/kata-cli";
import { debugTo, waitAtMost } from "../core/platform";
import { PLUGIN_VERSION } from "../core/version";
import { LIMITS } from "../core/limits";
import path from "node:path";
import { existsSync } from "node:fs";
import { recordStore, spawnText, type AgentView } from "../core/delegates";
import { describe } from "../core/delegate-record";
import { archiveId } from "../core/settings";
import { textOf } from "../core/model";
import { forkSourceOf, sessionIdOf as sessionId } from "../core/host-types";
import { loadPluginSettings, NAMESPACE, resolveSettings, type StoredSettings } from "./settings";
import { kataCommand, MAIN_ONLY, PICK_KATA_BACKEND } from "../core/session-status";
import { effortEnabled, selectedBackend, watchBackend } from "./backend-setting";
import { promptReplay } from "./prompt-replay";
import { guardedCall, nativeChange } from "./todo-call";
import * as bus from "./worker-bus";
import { JOB_CHANNEL, jobEvent, remoteSession, runsRemotely } from "./remote";
import type { DelegateOutcome, StoredDelegate } from "../core/delegate-record";
import type { ToolResult } from "../core/ref-learning";
import type { PendingSpawn } from "../core/delegates";
import type { KeptAttention } from "../core/attention";

const BACKEND_ID = "kata";
// The first omp that asks a todo backend's `apply`; an older one never refuses the lead's todo calls (see `oldNotice`).
const OMP_MINIMUM = "19.3.0";
const TODO = TODO_WORDING.tool;

// How a finished task job or lifecycle status ends its delegate; a status not listed is still running.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", failed: "failed", aborted: "aborted", cancelled: "aborted" };

// The texts of a task call's spawns, for the delegates it starts. The entry lasts as long as the core keeps what the spawns reserved (see Delegates.check): until the call's result, or for an async call until its background jobs (`jobs`) end.
// `context`: the text a batch shares among its tasks, read only for a request to leave the issue open (it names no plan item the tasks bind to).
// `spawns`: what each spawn works and the effort the plugin or the call requested, for the Kata line of the call's result. `label`: the item's name, or its position when it has none.
type SpawnInfo = { label: string; work: string; effort?: string };
// A spawn whose resolved model and effort omp has not reported: `seen` is what a frame carried before the result was read; `open` once the result went out without them, so the frame that brings them is told to the lead.
type Unreported = { lead?: string; label: string; model?: string; level?: string; open?: boolean; ended?: boolean };
// `started`: the spawns whose delegate has started. `ids`: the agent each spawn of an async call runs as, by spawn position.
// `items`: each spawn's `task`, `name` and `description` as written. `order`: the places of the spawns omp runs, by the number omp gives them: omp-supervisor takes the ones it runs on another host out of the call.
type SpawnItem = { task?: unknown; name?: unknown; description?: unknown };
type TaskCall = { texts: string[]; items?: SpawnItem[]; order?: number[]; context?: string; jobs?: Set<string>; spawns?: SpawnInfo[]; started: Set<number>; ids?: Map<string, number> };
const EFFORTS = new Set(["lo", "med", "hi"]);
// What an instance a /reload replaces leaves for the next one: the attention the session attends, the task calls whose spawns may not have started and what they reserve,
// the tool results whose claim step it has not finished (`claims`), its claim ledger (`marks`), and the settings it read.
type HandOver = { at: number; stale?: true; attended?: KeptAttention; stored: StoredSettings; pending: PendingSpawn[]; claims(): ToolResult[]; marks(): SavedClaims | undefined; taskCalls: Map<string, TaskCall>; awaiting: Map<string, Unreported>; callsLead: string | undefined };
// Where a session stands between the instances of one process, on the bus. Without an entry it is the running instance's. Once another instance has it (`by`), the one a reload shut down
// hands nothing over and changes nothing.
type SessionState =
	| { kind: "handed"; by: symbol; handOver: HandOver }
	// `handOver`: what was handed over, until the start of `by` has taken the attention: a quit before that ends it from there.
	| { kind: "taken"; by: symbol; handOver?: HandOver }
	// Final for `by`: it starts and reloads nothing more, and keeps the end while it works on it. `startDue`: the time of a reload whose next instance is still to be sent `session_start`, which starts nothing.
	| { kind: "ended"; by: symbol; startDue?: number };
// omp starts the next instance within the reload. One left longer had no successor (the plugin was removed or turned off): a later start of the plugin takes only its attention, to end it with the session.
const HANDOVER_MS = 120_000;
// How long a take-over's session start waits for the bind before it compares the session with omp's subagents (with an explicit ref the core's own wait for attention applies).
const TAKEOVER_BIND_MS = 10_000;

// A yield's report, or undefined for none. A yield whose `type` is a non-empty list is one section of an incremental result, not the whole report; a string
// or null (strict-mode providers) type is terminal.
function yieldText(args: any): string | undefined {
	if (Array.isArray(args?.type) && args.type.length > 0) return undefined;
	// Data wins: backends fill the optional `error` with "" or a placeholder beside real data.
	const { data, error } = args ?? {};
	return data !== undefined && data !== null ? (typeof data === "string" ? data : JSON.stringify(data, null, 2))
		: typeof error === "string" && error.trim() ? `Failed: ${error.trim()}` : undefined;
}

type Kind = "main" | "sub" | "none";
const kindOf = (ctx: any): Kind => ctx?.agent?.kind === "main" ? "main" : ctx?.agent?.kind === "sub" ? "sub" : "none";

export default function ompKata(pi: any, runtime = { execKata, spawnDetached }) {
	let stored: StoredSettings = {};
	const settings = resolveSettings(() => stored);
	if (runsRemotely()) return remoteSession(pi, settings.executable);
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	const main = (ctx: any) => kindOf(ctx) === "main";
	// This instance, among those of one process; and the session a /reload shut it down for.
	const instance = Symbol("kata-omp");
	let reloaded: string | undefined;
	const stateOf = (id: string | undefined) => bus.sessionState(id) as SessionState | undefined;
	const superseded = () => reloaded !== undefined && stateOf(reloaded)?.by !== instance;
	// An end another instance saw, with no start due to this one, is of an earlier run of the session.
	const sessionOver = (id: string | undefined) => { const state = stateOf(id); return state?.kind === "ended" && state.by === instance; };
	const sessionKeyOf = (ctx: { cwd: string; sessionManager?: { getSessionFile?(): string | undefined } } | undefined): string | undefined => {
		const file = ctx?.sessionManager?.getSessionFile?.();
		return file ? sessionKey(file, ctx!.cwd) : undefined;
	};
	// The context of the latest event: the lifecycle bus carries none. A sub identity that reaches a main-session handler (omp's advisor) never replaces the main one.
	let seen: any;
	// Set from `session_before_switch` until the switch lands (`session_switch`) or is known not to have (the main session's next turn): omp emits the former before it aborts the leaving session, whose own events must not publish it again.
	let switching = false;
	const see = (ctx: any) => { if (main(ctx) || !seen || !main(seen)) seen = ctx; if (main(ctx)) { if (!switching) bus.publishLive(sessionId(ctx)); left.attach(leadSession, debug); } };
	const leadSession = () => seen && main(seen) ? sessionId(seen) : undefined;
	bus.joinBus(debug);
	bus.observePuts(left.put);
	const store = {
		...recordStore(
			lead => bus.records.of(lead ?? leadSession()),
			ctx => {
				const key = sessionKeyOf(ctx);
				const record = key ? bus.records.at(key) : undefined;
				return record?.id === ctx.agent?.id ? record : undefined;
			},
			bus.records.put,
		),
		flagSet: bus.records.flagSet,
	};
	const reload = async (ctx: any) => { stored = await loadPluginSettings(ctx.cwd, debug); };
	const asides = createAsides({ branch: () => seen?.sessionManager?.getBranch?.(), idle: () => seen?.isIdle?.() });
	const core = createKataCore({
		platform: nodePlatform,
		detached: (file, args, opts) => runtime.spawnDetached(file, args, opts, error => debug(`Kata attention skipped: ${String(error)}`)),
		contextTimers: ctx => typeof ctx?.setTimeout === "function" && typeof ctx.clearTimer === "function" ? { setTimer: (fire, ms) => ctx.setTimeout(fire, ms), clearTimer: handle => ctx.clearTimer(handle) } : undefined,
		// omp's exec ignores an env option: a close's transcript pair is spawned by `execKata`, without a shell or an env program.
		exec: hostExec((file, args, options) => pi.exec(file, args, options), (file, args, options) => runtime.execKata(file, args, options)),
		// The lead's is the pair its session start exported: a switch keeps the leaving session's until its audit has ended. A delegate runs in the lead's
		// process: its closes carry its own session, never the lead's. Its id is unknown until its session file has a header, and until then its closes record nothing.
		transcript: ctx => !ctx || main(ctx) ? exportedTranscript()?.id : childSession(store.of(ctx) && describe(store.of(ctx)!).sessionId)?.id,
		superseded,
		appendEntry: (type, data) => {
			if (superseded()) return;
			// A snapshot or finished-delegate entry the core writes for a session that is no longer omp's live main session would land in
			// the live session's file. Skip it: the core re-derives its state from the branch on resume.
			const session = entrySession(data);
			const live = leadSession();
			if (isCoreEntry(NAMESPACE, type) && live && session !== live) { debug(`skipped ${type} for ${session}: live session is ${live}`); return; }
			pi.appendEntry(type, data);
			// A core entry of the session: its sidecar's point moves on, and what the sidecar held is in the session's own state now.
			if (isCoreEntry(NAMESPACE, type)) { left.wrote(session, () => seen?.sessionManager?.getBranch?.()); left.saved(session); }
		},
		leftBehind: left.recall,
		getSessionName: () => pi.getSessionName?.(),
		isMain: main,
		delegateStore: store,
		get liveInbox() {
			if (!settings.on("liveInbox") || typeof pi.sendUserMessage !== "function") return undefined;
			// omp gives no answer when it takes an aside (it keeps a queued one through Esc, but drops one it cannot queue, which rejects the send): a request counts as delivered once the aside is on the session branch (see `before_agent_start`).
			return { spawn: spawnEvents, deliver: (text: string, done: (committed: boolean) => void) => asides.deliver(() => pi.sendUserMessage(text, { deliverAs: "aside", attribution: "agent" }), text, done) };
		},
	}, { settings, pluginVersion: PLUGIN_VERSION, prefetch: true,
		mirror: true, wording: NATIVE_WORDING, delegateHost: { observes: true } });
	const taskCalls = new Map<string, TaskCall>();
	const awaiting = new Map<string, Unreported>();
	let callsLead: string | undefined;
	// omp-supervisor takes its jobs up again at a session's start, which can be ahead of this plugin's own: what the bus says until then is heard once the session has started.
	const early: Array<() => unknown> = [];
	const subscribe = (channel: string, hear: (event: any) => unknown) => pi.events?.on(channel, (event: unknown) => { if (seen && !early.length) return hear(event); early.push(() => hear(event)); });
	const over = (call: string) => { taskCalls.delete(call); core.delegates.release(call); };
	// The place in the call as the lead wrote it of the spawn omp numbers `index`.
	const placeOf = (known: TaskCall | undefined, index: number) => known?.order?.[index] ?? index;
	const forLead = (id: string | undefined) => {
		if (callsLead === id) return;
		taskCalls.clear();
		awaiting.clear();
		core.delegates.releaseAll();
		callsLead = id;
	};

	// Delegates whose end the lifecycle events missed: the async-job snapshot says they finished. Read in memory before every session or tool event.
	// `bus.ends` holds the rule for every path below (see there); the live session is the one the lead's main instance published, so a same-thread subagent instance decides as the lead does.
	// A reused job id is a new job: the row is told apart by its start time.
	async function syncJobs(ctx: any) {
		const snapshot = ctx?.getAsyncJobSnapshot?.();
		if (!snapshot) return;
		const live = bus.liveLead(), running: any[] = snapshot.running ?? [], records = bus.records.allInLifecycle().filter(record => main(ctx) || describe(record).leadSessionId === leadOf(ctx)?.id);
		for (const [call, { jobs }] of taskCalls) {
			if (jobs && !running.some(job => jobs.has(job.id))) over(call);
		}
		// A running row holds a record's end when it is the settled row's own id, or a job of the record's agent that is not another session's: a twin's job of the same agent name (suffixed job id) is the twin's.
		const holds = (r: any, job: any, record: { id: string }) => {
			if (r.id === job.id) return true;
			if (r.agentId !== record.id) return false;
			const owners = bus.jobOwners(r), lead = describe(record as any).leadSessionId;
			return !owners || owners.has(lead);
		};
		// Record ids already ended in this pass: omp gives a second job of one agent a suffixed id, so the job id alone does not tell a row's records were handled.
		const handled = new Set<string>();
		for (const job of snapshot.recent ?? []) {
			const outcome = job.type === "task" ? OUTCOME[job.status] : undefined;
			if (!outcome) continue;
			// A completed or failed row whose id a lead session's own task call returned is that session's: it ends no other lead's record. A row nobody started to the adapter's knowledge (before the plugin loaded, after a restart, another kind of job) may end any lead's record, as `bus.ends` allows.
			// A cancelled row is never judged by who started it: the cancels omp issues at a switch are every owner's, so `bus.ends` judges it by the live-since time.
			const owners = job.status === "cancelled" ? undefined : bus.jobOwners(job);
			// Only when exactly one record between its lifecycle start and exit has the id: with several, the job cannot say whose it is.
			const matching = records.filter(record => (record.id === job.id || record.id === job.agentId) && (!owners || owners.has(describe(record).leadSessionId))), named = matching.filter(record => !handled.has(record.id));
			if (matching.length && !named.length) continue;
			if (named.length > 1) {
				// With several, one job cannot say whose it is; as many distinct ended jobs of the id as records leave none of them running, whichever job was whose.
				const mine = (snapshot.recent ?? []).filter((j: any) => j.type === "task" && OUTCOME[j.status] && (j.id === job.id || j.agentId === job.agentId || j.id === job.agentId || j.agentId === job.id));
				const ended = mine.filter((j: any) => named.every(record => bus.ends(j, record, live)));
				if (ended.length < named.length || named.some(record => running.some(r => holds(r, job, record)))) { debug(`async job end for ${job.id} held: ${ended.length} ended jobs for ${named.length} records between lifecycle start and exit`); continue; }
				for (const record of named) handled.add(record.id);
				const outcomes = ended.map((j: any) => OUTCOME[j.status]!), shared = outcomes.every((o: DelegateOutcome) => o === outcomes[0]) ? outcomes[0]! : "ended";
				for (const record of named) {
					recoverReport(core.delegates, record);
					bus.exited(record.id, describe(record).sessionId);
					void core.delegates.apply({ type: "exited", id: record.id, outcome: shared, record });
				}
				continue;
			}
			const [record] = named;
			if (record) {
				if (!bus.ends(job, record, live)) continue;
				if (running.some(r => holds(r, job, record))) continue;
				handled.add(record.id);
				recoverReport(core.delegates, record);
				bus.exited(record.id, describe(record).sessionId);
				void core.delegates.apply({ type: "exited", id: record.id, outcome, record });
				continue;
			}
			// No record between its lifecycle start and exit (none seen in this process, e.g. records restored on resume): the live lead's own unfinished record with the id, as before, unless the row is another session's.
			const lead = leadOf(ctx)?.id;
			if (owners && (lead === undefined || !owners.has(lead))) continue;
			// `ended` stays false for an idle teammate, so the row id is remembered per record: a row that stays listed exits it once, not on every later sync.
			const own = bus.records.allOf(lead).find(r => !describe(r).ended && !handled.has(r.id) && (r.id === job.id || r.id === job.agentId) && !bus.rowExited(describe(r).sessionId, bus.jobKey(job)));
			if (!own || !bus.ends(job, own, live) || running.some(r => holds(r, job, own))) continue;
			handled.add(own.id);
			bus.noteRowExit(describe(own).sessionId, bus.jobKey(job));
			recoverReport(core.delegates, own);
			void core.delegates.apply({ type: "exited", id: own.id, outcome });
		}
		if (main(ctx)) { bus.pruneLive(); }
	}
	// Every handler runs `enter` first, so `seen`, `leadSession()` and the lead's records are right when it reads them.
	const enter = async (ctx: any) => { see(ctx); await syncJobs(ctx); };
	// `before` runs after `see` and ahead of the leading job sync, for what that sync must already know.
	const on = (name: string, handler: (event: any, ctx: any) => unknown, before?: (event: any, ctx: any) => void) => {
		pi.on(name, async (event: any, ctx: any) => { see(ctx); before?.(event, ctx); await syncJobs(ctx); return handler(event, ctx); });
	};

	// omp's context and session manager are class instances with private fields, so the view is a plain object (never Object.create or a spread): a method only works called on the original.
	// The caller captures the branch and header before its first await, as the originals answer for omp's CURRENT session and leaf; the view answers from those copies, except `getEntries`, the one live read.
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
	// omp's own `todo` tool runs. `apply` refuses a main-session call Kata's rules forbid by returning `{ block, reason }` before omp commits it (a delegate's call is guarded in `tool_call`).
	// A throw from `apply` is an extension error that fails the call, not a refusal, so `listRefusal` never rejects; a throw in `replace` (the mirror after omp saved) only reports an extension error.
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
			const reason = await core.todo.listRefusal(bound, change.previous, change.next, { op: change.op });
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
		ctx.ui?.notify?.(`Kata is not tracking your todo list: omp's todo backend is "${backend}". ${PICK_KATA_BACKEND}`, "warning");
	}
	// An omp before 19.3.0 never asks a backend's `apply`, so the lead's todo calls would go unchecked with nothing said: the user is told once per session.
	// A version omp does not report counts as new enough.
	let oldFor: string | undefined;
	function oldNotice(ctx: any, backend: string | undefined) {
		const version = pi.pi?.VERSION;
		if (!main(ctx) || backend !== BACKEND_ID || typeof version !== "string" || meetsMinimum(version, OMP_MINIMUM) !== false) return;
		const id = sessionId(ctx);
		if (!id || oldFor === id) return;
		oldFor = id;
		ctx.ui?.notify?.(`Kata cannot refuse your todo calls: omp ${version} does not ask the todo backend before it commits a call, and the plugin needs omp ${OMP_MINIMUM} or later. The list is still mirrored into Kata. Update omp.`, "warning");
	}
	function offWatcher(next: string) { backendNow = next; if (seen) offNotice(seen, next); }
	// Only a main session shows the off-notice; sub-agent instances never watch.
	let unwatch: (() => void) | undefined;

	// omp 19.4.0+ asks a transcript presenter how to draw its stop-time todo reminder card (when `extensionRenderers.transcriptPresenters` is on). With Kata as the backend the card names the plan parent and each open item's Kata ref; other blocks are left to omp.
	// omp asks again on every refresh, so a card keeps the answer it was first drawn with (an `undefined` too), by block id, until the session changes.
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
					const row = ref ? itemRow(todo.content, ref, plan.tickets.has(todo.content)) : { ref: undefined, text: todo.content };
					return [row.ref, row.text, `(${todo.status.replace("_", " ")})`].filter(Boolean).join(" ");
				});
				return { compact: { label: plan.parent ? `Kata plan ${plan.parent}` : "Kata", rows } };
			})();
			cards.set(block.id, answer);
			return answer;
		});
	}

	// omp's own stop-time reminder names the open items by text only, and its text cannot be reworded. With Kata as the backend the plugin steers a hidden message
	// with the Kata ref of each open item into the turn the reminder continues, so the model closes the issue by ref without searching Kata for it. A pending item that waits on an open issue gets no ref.
	on("todo_reminder", async (event, ctx) => {
		if (!main(ctx) || await kataBackend() !== BACKEND_ID || typeof pi.sendMessage !== "function" || !Array.isArray(event.todos)) return;
		const content = await core.todo.remind(ctx, event.todos);
		if (content) pi.sendMessage({ customType: "kata-reminder", content, display: false, attribution: "agent" }, { deliverAs: "steer" });
	});

	// /todo is built in and omp reserves its name; intercept the Kata subcommands before its dispatcher. Every other /todo is omp's.
	on("input", async (event, ctx) => {
		if (!main(ctx)) return;
		const text = event.text.trim();
		if (event.source !== "extension" && !text.startsWith("/")) core.session.input(text);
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
	registerKataCommand(pi, {
		enter,
		debug,
		// omp draws a custom message as a card with its text as Markdown. During a run it would appear only once the run ends, so the notice answers then.
		card: (markdown, ctx) => {
			if (ctx?.mode !== "tui" || !ctx.isIdle?.()) return false;
			pi.sendMessage({ customType: "kata", content: markdown, display: true, excludeFromContext: true, attribution: "user" }, { triggerTurn: false });
			return true;
		},
		answer: async (args, ctx) => {
			const at = main(ctx) ? ctx : !ctx?.agent && seen && main(seen) ? seen : undefined;
			if (!at) return { text: MAIN_ONLY, failed: false };
			const version: string | undefined = typeof pi.pi?.VERSION === "string" ? pi.pi.VERSION : undefined;
			const hostBelow = version !== undefined && meetsMinimum(version, OMP_MINIMUM) === false ? OMP_MINIMUM : undefined;
			return kataCommand(core.session, at, args, { host: version === undefined ? undefined : `omp ${version}`, hostBelow, todoBackend: await kataBackend() });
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

	const leadRefsNow = () => { try { return core.tools.refs(seen); } catch (error) { debug(error); return undefined; } };
	const registerLead = (id: string) => bus.registerLead(id, core.delegates, leadRefsNow, instance);
	const leadOf = (ctx: any): { id: string; delegates?: bus.DelegateEvents } | undefined => {
		if (main(ctx)) {
			const id = sessionId(ctx);
			if (id && !bus.hasShutDown(id)) registerLead(id);
			return id ? { id, delegates: core.delegates } : undefined;
		}
		const owner = store.of(ctx);
		if (!owner) return undefined;
		const { leadSessionId } = describe(owner);
		return { id: leadSessionId, delegates: bus.leadDelegates(leadSessionId) };
	};

	// Exits of one id that came without a session file are placed on no record until every record still between its start and exit has one (see `settleUnplacedExits`).
	function settleUnplaced(id: string, delegates: bus.DelegateEvents): Promise<void> | undefined {
		const settled = bus.settleUnplacedExits(id);
		if (!settled) return undefined;
		return Promise.all(settled.records.map(record => {
			recoverReport(delegates, record);
			bus.exited(id, describe(record).sessionId);
			return delegates.apply({ type: "exited", id, outcome: settled.outcome, record });
		})).then(() => undefined);
	}

	// The handler settles once the lifecycle event's own work has: a start when the delegate's assignment has been written, an exit once the live session's drain ended. An exit of another lead session's delegate is recorded on its own record at once; the handler does not wait for it, and its settle happens once that session is live. omp's bus does not wait for the handler.
	subscribe("task:subagent:lifecycle", (event: any): Promise<void> | undefined => {
		const ctx = seen;
		if (!ctx || !event?.id) return;
		const lead = leadOf(ctx);
		if (!lead?.delegates) return;
		if (event.status === "started") {
			const owner = { id: lead.id, delegates: lead.delegates };
			// A run that goes on has its record, which says what it works.
			if (event.parentToolCallId || (event.sessionFile && bus.records.at(sessionKey(event.sessionFile, ctx.cwd)))) return startDelegate(ctx, owner, event);
			// An agent an extension runs elsewhere: its start says nothing of its task, and the progress frame omp emits in the same step does.
			const { promise, resolve } = Promise.withResolvers<void>();
			const begin = (task?: string) => { taskless.delete(event.id); resolve(startDelegate(ctx, owner, event, undefined, task)); };
			taskless.set(event.id, begin);
			queueMicrotask(() => { if (taskless.get(event.id) === begin) begin(); });
			return promise;
		} else if (OUTCOME[event.status]) {
			taskless.get(event.id)?.();
			const at = `${event.parentToolCallId}:${placeOf(taskCalls.get(event.parentToolCallId), event.index ?? 0)}`, waiting = awaiting.get(at);
			if (waiting?.open) awaiting.delete(at); else if (waiting) waiting.ended = true;
			noteArchive(lead, event.id, event.sessionFile);
			// Without a session file the record is the one in the lifecycle set with the id; with several the event cannot say whose it is, so none is exited yet: the exit is counted, and once as many exits came as records are left, all of them have exited.
			const named = event.sessionFile ? [] : bus.records.inLifecycle(event.id);
			if (named.length > 1) {
				debug(`lifecycle exit for ${event.id} without a session file held: ${named.length} records between lifecycle start and exit`);
				bus.noteUnplacedExit(event.id, OUTCOME[event.status]!);
				return settleUnplaced(event.id, lead.delegates);
			}
			const [only] = named;
			const ended = event.sessionFile ? bus.records.at(sessionKey(event.sessionFile, ctx.cwd)) : only;
			if (ended && describe(ended).id === event.id) recoverReport(lead.delegates, ended);
			bus.exited(event.id, event.sessionFile ? sessionKey(event.sessionFile, ctx.cwd) : only ? describe(only).sessionId : `${lead.id}:${event.id}`, { keepHeld: true });
			// The record the lifecycle event names, found by its session file: after the lead's /new it is not in the live session's store.
			const held = event.sessionFile ? bus.records.at(sessionKey(event.sessionFile, ctx.cwd)) : only;
			const exit = lead.delegates.apply({ type: "exited", id: event.id, outcome: OUTCOME[event.status]!, ...(held && describe(held).id === event.id ? { record: held } : {}) });
			// This exit may have left only records whose exits were already counted.
			return Promise.all([exit, settleUnplaced(event.id, lead.delegates)]).then(() => undefined);
		}
		return undefined;
	});

	// The starts whose task is not known yet, by agent id.
	const taskless = new Map<string, (task?: string) => void>();
	// The spawn of a `task` call still being checked that `task` is, which omp-supervisor moved to another host: that agent works what the call reserved for it.
	// Of several with the same task, the one whose name the agent's id is made of. A call omp runs (`order`) has none left to move.
	function movedSpawn(id: string, task: string | undefined): { call: string; index: number } | undefined {
		if (task === undefined) return undefined;
		for (const [call, { items, order, started }] of taskCalls) {
			const same = order ? [] : (items ?? []).flatMap((item, i) => item.task === task && !started.has(i) ? [i] : []);
			const index = same.find(i => { const name = items![i]!.name; return typeof name === "string" && (id === name || id.startsWith(`${name}-`)); }) ?? same[0];
			if (index === undefined) continue;
			awaiting.delete(`${call}:${index}`);
			return { call, index };
		}
	}
	// omp reports a call as started with the arguments it runs, after every handler that may have changed them.
	on("tool_execution_start", event => {
		const known = event.toolName === "task" ? taskCalls.get(event.toolCallId) : undefined;
		if (!known?.items) return;
		const run: SpawnItem[] = Array.isArray(event.args?.tasks) ? event.args.tasks : [event.args];
		if (run.length === known.items.length) { known.order = run.map((_, i) => i); return; }
		let from = 0;
		const order = run.map(item => {
			const at = known.items!.findIndex((given, i) => i >= from && !known.started.has(i) && given.task === item?.task && given.name === item?.name && given.description === item?.description);
			if (at >= 0) from = at + 1;
			return at;
		});
		if (!order.includes(-1)) known.order = order;
		else debug(`task call ${event.toolCallId} runs spawns the plugin did not see: its items are matched by omp's numbers`);
	});

	// omp-supervisor's word that an agent stands for a job on another host, and later where that job's work went.
	const jobRecords = new Map<string, StoredDelegate>();
	subscribe(JOB_CHANNEL, (payload: unknown): Promise<void> | undefined => {
		const event = jobEvent(payload), delegates = event && seen ? leadOf(seen)?.delegates : undefined;
		if (!event || !delegates) return;
		if (event.state === "ended") {
			const record = jobRecords.get(event.jobId);
			jobRecords.delete(event.jobId);
			return delegates.remoteEnded(record ?? event.agentId, event.jobId, event.end);
		}
		taskless.get(event.agentId)?.(event.task);
		const running = bus.records.inLifecycle(event.agentId), record = running.length === 1 ? running[0] : undefined;
		if (record) jobRecords.set(event.jobId, record);
		delegates.remoteStarted(record ?? event.agentId, event);
		if (record) bus.owe(describe(record).sessionId);
	});

	// `task`: what the agent of an extension was given, which its start does not say.
	function startDelegate(ctx: any, lead: { id: string; delegates: bus.DelegateEvents }, event: any, since?: number, task?: string): Promise<void> {
		forLead(lead.id);
		const moved = event.parentToolCallId ? undefined : movedSpawn(event.id, task);
		const call = moved?.call ?? event.parentToolCallId, index = moved?.index ?? placeOf(taskCalls.get(event.parentToolCallId), event.index ?? 0);
		const sessionId = event.sessionFile ? sessionKey(event.sessionFile, ctx.cwd) : `${lead.id}:${event.id}`;
		// A start for a session file another lead session's record holds goes on that record while it is unfinished, not a new one of this session's; a finished one has nothing to resume, and the live lead starts it.
		const held = event.sessionFile ? bus.records.at(sessionId) : undefined;
		const owner = held && describe(held).id === event.id && describe(held).leadSessionId !== lead.id && !describe(held).settled ? held : undefined;
		bus.releaseOthers(lead.id);
		bus.started(event.id, sessionId, since);
		taskCalls.get(call)?.started.add(index);
		// omp tells no messages of an agent an extension runs: its report is read from its transcript when it ends.
		if (task !== undefined && event.sessionFile) bus.owe(sessionId);
		return lead.delegates.start({
			id: event.id, sessionId, archiveId: archiveOf(sessionId), leadSessionId: owner ? describe(owner).leadSessionId : lead.id, ...(owner ? { record: owner } : {}),
			text: spawnText({ prompt: taskCalls.get(call)?.texts[index] ?? task, description: event.description }), context: taskCalls.get(call)?.context,
			description: typeof event.description === "string" && event.description ? event.description : undefined,
			parentAgentId: ctx.agent?.id, call, index,
		});
	}

	// Every event of a delegate's session, worker threads included, reaches the main thread here. Its report is its last
	// assistant text, or what it yielded; streaming events are dropped first, since they arrive per token.
	pi.events?.on("task:subagent:event", (payload: any) => {
		const event = payload?.event, type = event?.type;
		if (type !== "message_end" && type !== "tool_execution_start") return;
		if (typeof payload.id === "string") taskless.get(payload.id)?.();
		if (seen && typeof payload.id === "string") { const lead = leadOf(seen); if (lead) noteArchive(lead, payload.id, payload.sessionFile); }
		let text: string | undefined;
		if (type === "message_end" && event.message?.role === "assistant") text = textOf(event.message.content);
		else if (type === "tool_execution_start" && event.toolName === "yield") text = yieldText(event.args);
		if (!text?.trim() || !seen || typeof payload.id !== "string") return;
		const record = runningRecord(payload.id, payload.sessionFile);
		if (!record) return;
		bus.takeOwed(describe(record).sessionId);
		void leadOf(seen)?.delegates?.apply({ type: "reported", id: payload.id, text, record });
	});

	on("tool_call", async (event, ctx) => {
		await core.tools.call(ctx);
		const record = kindOf(ctx) === "sub" ? await recordOf(ctx) : undefined;
		if (record) await bus.ranTool(record);
		const agent = record && core.delegates.agentOf(ctx);
		const key = bus.onWorker && kindOf(ctx) === "sub" ? sessionKeyOf(ctx) : undefined;
		const guarded = guardCall(event.toolName, event.input);
		const refused = guarded && await core.tools.refGuard(ctx, guarded, () => key ? bus.askRefs(key) : undefined);
		if (refused) return { block: true, reason: refused };
		switch (event.toolName) {
			case TODO: return todoCall(event, ctx, agent);
			case "task": return taskCall(event, ctx);
			case "bash": return delegateBash(event, ctx, agent);
			default:
				if (main(ctx)) core.tools.advise(ctx, { mcp: { tool: event.toolName, input: event.input } });
				return delegateMcp(event, ctx, agent);
		}
	});

	async function todoCall(event: any, ctx: any, agent: AgentView | undefined) {
		if (await kataBackend() !== BACKEND_ID) return;
		// omp asks a backend's `apply` about the main session's calls only; a tracked delegate's call is guarded here, and the guard waits for
		// the delegate's queued next use, inside its own time bound.
		if (main(ctx) || !agent?.offersTodo) return;
		if (!guardedCall(event.input)) return;
		const todo = core.delegate(agent.id).todo;
		const held = await todo.listed(ctx, nextUseOf(ctx));
		const change = held && nativeChange(held.list, held.plan, event.input);
		if (!change) return;
		const reason = await todo.listRefusal(ctx, change.previous, change.next, { op: change.op });
		if (reason) return { block: true, reason };
	}

	async function taskCall(event: any, ctx: any) {
		if (!main(ctx) || !event.toolCallId) return;
		const call = event.toolCallId as string;
		const items: any[] = Array.isArray(event.input?.tasks) ? event.input.tasks : [event.input];
		const texts = items.map(item => spawnText({ prompt: item?.task, description: item?.description, name: item?.name }));
		forLead(leadSession());
		taskCalls.set(call, { texts, items: items.map(item => ({ task: item?.task, name: item?.name, description: item?.description })), context: typeof event.input?.context === "string" ? event.input.context : undefined, started: new Set() });
		// Registered at tool_call: a short subagent's frames can arrive between this handler and the call's tool_result, which reads them.
		const labels = items.map((item, i) => typeof item?.name === "string" && item.name ? item.name : `spawn ${i + 1}`);
		labels.forEach((label, i) => awaiting.set(`${call}:${i}`, { label, lead: leadSession() }));
		// A spawn Kata could not be asked about runs unreserved: its delegate decides from its text when it starts.
		const reason = await core.delegates.reserve(texts, call);
		if (reason) {
			over(call);
			labels.forEach((_, i) => awaiting.delete(`${call}:${i}`));
			return { block: true, reason };
		}
		const reserved = core.delegates.reservedFor(call);
		const bound = items.map((_, i) => { const r = reserved?.[i]; return !!r && (!!r.ref || !!r.shares || (!r.blocked && !r.wait && core.delegates.markerBinds(texts[i]))); });
		const level = effortSetting();
		const enabled = level && bound.includes(true) ? await effortEnabled(pi.pi?.settings, debug) : undefined;
		if (level && enabled === false) core.todo.tell(ctx, "delegate-effort:unavailable", delegateEffortOffLine(level));
		const given = items.map((item, i) => enabled && bound[i] && item && typeof item === "object" && item.effort === undefined ? { ...item, effort: level } : item);
		const known = taskCalls.get(call);
		if (known) known.spawns = items.map((item, i) => {
			const r = reserved?.[i];
			const work = !r ? "binding decided when it starts"
				: r.ref ? `works ${r.ref}${r.title ? ` ("${r.title}")` : ""}`
				: r.shares ? `works a new issue under ${r.shares}`
				: r.blocked ? `untracked (${r.blocked.ref} stays blocked)`
				: r.wait ? "binding decided once the local plan reaches Kata"
				: !bound[i] ? "untracked"
				// A title in the form of a ticket is read, and may be refused, when the item is made.
				: itemPrefix(taskMarker(texts[i])!) ? "binding decided when it starts" : `works a new item ("${taskMarker(texts[i])}")`;
			return { label: labels[i], work, ...(typeof given[i]?.effort === "string" ? { effort: given[i].effort } : {}) };
		});
		if (given.some((item, i) => item !== items[i])) return { input: Array.isArray(event.input?.tasks) ? { ...event.input, tasks: given } : given[0] };
	}

	// `delegateEffort`: lo, med or hi; anything else (off, a typo) leaves effort to omp.
	const effortSetting = () => { const value = String(settings.value("delegateEffort")).trim().toLowerCase(); return EFFORTS.has(value) ? value : undefined; };
	const resolvedLevel = (value: unknown) => typeof value === "string" && value && value !== "auto" ? value : undefined;
	const named = (value: unknown) => typeof value === "string" && value ? value : undefined;
	subscribe("task:subagent:progress", (payload: any) => {
		if (typeof payload?.progress?.id === "string") taskless.get(payload.progress.id)?.(typeof payload.task === "string" ? payload.task : undefined);
		const key = `${payload?.parentToolCallId}:${placeOf(taskCalls.get(payload?.parentToolCallId), payload?.index)}`, wait = awaiting.get(key), level = resolvedLevel(payload?.progress?.resolvedThinkingLevel);
		// A frame of a call another lead session made is that session's: its notice would reach this one.
		if (!wait || !level || wait.lead !== leadSession()) return;
		wait.level = level; wait.model = named(payload.progress.resolvedModel) ?? wait.model;
		if (!wait.open || !seen || !main(seen)) return;
		awaiting.delete(key);
		core.todo.tell(seen, `spawn-resolved:${key}`, spawnResolvedLine(named(payload.progress.id) ?? wait.label, wait.model ?? "pending", level));
	});
	// One line per spawn that ran. A blocking call's results carry the resolved model and effort; a background call's progress rows may not yet, and then what a frame brought before this result is used, or the line says so and a later frame is told to the lead.
	function spawnResult(call: TaskCall | undefined, event: any): string | undefined {
		const background = !!event.details?.async, results: any[] | undefined = Array.isArray(event.details?.results) ? event.details.results : undefined;
		if (!call?.spawns?.length || (!background && !results)) return undefined;
		const rows: any[] = background ? Array.isArray(event.details?.progress) ? event.details.progress : [] : results!;
		const lines: string[] = [];
		for (const [i, spawn] of call.spawns.entries()) {
			// One that runs on another host is not of this result.
			if (call.order && !call.order.includes(i)) continue;
			const key = `${event.toolCallId}:${i}`, wait = awaiting.get(key), row = rows.find(r => typeof r?.index === "number" && placeOf(call, r.index) === i);
			if (!background) { awaiting.delete(key); if (!row) continue; }
			const level = resolvedLevel(row?.resolvedThinkingLevel) ?? wait?.level, model = named(row?.resolvedModel) ?? wait?.model;
			if (wait && background) { if (level || wait.ended) awaiting.delete(key); else wait.open = true; }
			lines.push(spawnResultLine(named(row?.id) ?? spawn.label, spawn.work, model ?? "not reported yet", effortText(spawn.effort, level)));
		}
		return lines.length ? lines.join("\n") : undefined;
	}

	// Every delegate bash call goes through the delegate rewrite: omp keeps one shell per session, so an identity variable set without
	// a Kata call in the command still reaches the Kata calls after it. omp writes the rewrite into the delegate's own call, so the
	// result of its first rewritten call (failed ones too) carries a note saying whose the additions are.
	const rewrittenCalls = new Map<string, string>(), noted = new Set<string>();
	async function delegateBash(event: any, ctx: any, agent: AgentView | undefined) {
		if (kindOf(ctx) !== "sub" || typeof event.input?.command !== "string") return;
		const id = agent?.id ?? ctx.agent.id;
		try {
			const command = await core.shell.route(ctx, event.input.command, { delegate: id, lead: leadSession(), schema: tool => listedSchema(pi, tool) });
			if (command === event.input.command) return;
			if (!noted.has(id)) rewrittenCalls.set(event.toolCallId, id);
			return { input: { ...event.input, command } };
		}
		catch (error) { return { block: true, reason: String(error) }; }
	}

	// A delegate's direct Kata MCP create, comment or message-carrying notify carries its teammate (the bash form is rewritten with the rest of the command, in `delegateBash`).
	function delegateMcp(event: any, ctx: any, agent: AgentView | undefined) {
		if (kindOf(ctx) !== "sub") return;
		const routed = core.mcp.route(ctx, event.toolName, event.input, { delegate: agent?.id ?? ctx.agent.id, lead: leadSession(), schema: () => listedSchema(pi, event.toolName) });
		return routed && ("refused" in routed ? { block: true, reason: routed.refused } : { input: routed.input });
	}

	// A delegate's session file starts with a header carrying its own session id, the one AgentsView lists it under.
	const childSessions = new Map<string, string>();
	function childSession(file?: string) {
		if (!file) return undefined;
		if (!childSessions.has(file)) {
			const id = headerOf(file, debug)?.id;
			if (typeof id !== "string" || !id) return undefined;
			childSessions.set(file, id);
		}
		return { agent: NAMESPACE, id: childSessions.get(file)! };
	}

	// The id AgentsView lists a delegate's session under: its header's id, known once the session file has one.
	const archiveOf = (file?: string) => { const id = childSession(file)?.id; return id ? archiveId(NAMESPACE, id) : undefined; };
	// The report `task:subagent:event` would have carried last in the run going on since `since`, from the session file: an assistant turn's yield, else its text.
	// The run also ends, going back, at the message that opened it. `yielded`: that report is a terminal yield, after which omp ends the run.
	function lastReport(file: string, since = 0): { text: string; yielded: boolean; at?: number } | undefined {
		for (const message of lastMessages(file, debug)) {
			if (message.role === "user" || message.at !== undefined && message.at <= since) return undefined;
			if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
			const call = [...message.content].reverse().find((part: any) => part?.type === "toolCall" && part.name === "yield") as { arguments?: unknown } | undefined;
			const given = call && yieldText(call.arguments), text = given ?? textOf(message.content);
			if (text?.trim()) return { text, yielded: !!given, at: message.at };
		}
		return undefined;
	}
	// What the session file says of a run begun after `since`, by its newest assistant turn: its text, and how the run ended if it did; undefined when it shows none.
	// As omp judges a turn: a yield completes it, `aborted` aborts it and `error` fails it. omp may be retrying an error turn that had begun an answer
	// (it records an empty one only once it gave up), so that one ends nothing.
	function runAfter(file: string, since: number): { text?: string; outcome?: DelegateOutcome } | undefined {
		for (const message of lastMessages(file, debug)) {
			if (message.at === undefined || message.at <= since) return undefined;
			// A message not answered yet: a run is going, whatever the turn before it ended with.
			if (message.role === "user") return {};
			if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
			const call = [...message.content].reverse().find((part: any) => part?.type === "toolCall" && part.name === "yield") as { arguments?: unknown } | undefined;
			const given = call && yieldText(call.arguments);
			// No part with anything in it: what omp counts as an empty turn.
			const empty = () => (message.content as { type?: string; text?: string; thinking?: string; thinkingSignature?: string }[])
				.every(part => part.type === "text" ? !part.text?.trim() : part.type === "thinking" && !part.thinking?.trim() && !part.thinkingSignature);
			const outcome: DelegateOutcome | undefined = given ? "completed" : message.stopReason === "aborted" ? "aborted"
				: message.stopReason === "error" ? (empty() ? "failed" : undefined)
				: message.stopReason === "toolUse" ? undefined : "completed";
			return { text: given ?? (textOf(message.content)?.trim() || undefined), outcome };
		}
		return undefined;
	}
	// From when a record's session file is read for the report of its run: its last exit. The start stamped for a run is its job's (see `catchUp`), which omp
	// may register only after the report, so it counts only for a record with no exit seen.
	// The messages of one on another host carry that host's times, which say nothing here: it is read past the last message a report was taken from, by that
	// host's own time, as a run's new message need not be there when it ends.
	const readFrom = (record: StoredDelegate) => { const { id, sessionId: key, remote } = describe(record); return remote ? bus.records.takenUpTo(key) ?? 0 : bus.records.exitedAt(id, key) ?? bus.records.startedAt(id, key) ?? 0; };
	const took = (record: StoredDelegate, at: number | undefined) => { const { sessionId: key, remote } = describe(record); if (remote && at !== undefined) bus.records.took(key, at); };
	// Before the exit of a run that was going across a hand-over: the report nobody may have heard. Call it while the record is still in the lifecycle set.
	function recoverReport(delegates: bus.DelegateEvents, record: StoredDelegate) {
		const { id, sessionId: key } = describe(record);
		if (!bus.takeOwed(key)) return;
		const report = lastReport(key, readFrom(record));
		if (!report) return;
		took(record, report.at);
		void delegates.apply({ type: "reported", id, text: report.text, record });
	}

	// Goes on with a session an earlier instance handed over. Synchronous, before anything this instance hears is acted on.
	function takeOver(replaced: HandOver, from: symbol): ToolResult[] {
		core.session.adoptTimedClaims(replaced.marks());
		// What may have gone unheard: the report of every run going on now, whatever the replaced instance heard of it.
		bus.oweReports();
		for (const [call, spawns] of replaced.taskCalls) taskCalls.set(call, spawns);
		for (const [key, spawn] of replaced.awaiting) awaiting.set(key, spawn);
		callsLead = replaced.callsLead;
		// A spawn that started holds its item itself: only the others are reserved again.
		core.delegates.restorePending(replaced.pending.map(pending => ({ ...pending, texts: pending.texts.map((text, i) => replaced.taskCalls.get(pending.call)?.started.has(i) ? "" : text) })), Number.POSITIVE_INFINITY);
		bus.moveLeads(from, core.delegates, leadRefsNow, instance);
		return replaced.claims();
	}

	// What happened to the lead's subagents between the last event the replaced instance heard and the first this one does, read from omp's jobs and their session files.
	// `calls`: the task calls as handed over, since a job sync may have closed one by now. A run started or woken here is stamped with its job's start, which tells its job rows from older ones.
	async function catchUp(ctx: any, calls: [string, TaskCall][]) {
		const lead = sessionId(ctx);
		if (!lead) return;
		await core.delegates.replay();
		// A quit meanwhile has ended the session.
		if (sessionOver(lead)) return;
		const snapshot = ctx.getAsyncJobSnapshot?.();
		const file: string | undefined = ctx.sessionManager?.getSessionFile?.();
		const own = file?.endsWith(".jsonl") ? file.slice(0, -".jsonl".length) : undefined;
		const mine = (job: any) => { const owners = bus.jobOwners(job); return job.type === "task" && (!owners || owners.has(lead)); };
		const running: any[] = (snapshot?.running ?? []).filter(mine), settled: any[] = (snapshot?.recent ?? []).filter((job: any) => mine(job) && OUTCOME[job.status]);
		const delegates = { id: lead, delegates: core.delegates };
		// Starts the run that went unheard on the record of `event.sessionFile`, and answers that record.
		const start = (event: { id: string; sessionFile: string; parentToolCallId?: string; index: number }, since: number) => {
			void startDelegate(ctx, delegates, event, since);
			return bus.records.at(sessionKey(event.sessionFile, ctx.cwd));
		};
		const end = (record: StoredDelegate, outcome: DelegateOutcome, text: string | undefined) => {
			const { id, sessionId: key } = describe(record);
			bus.takeOwed(key);
			bus.exited(id, key);
			if (text) void core.delegates.apply({ type: "reported", id, text, record });
			void core.delegates.apply({ type: "exited", id, outcome, record });
		};
		// A spawn that started unheard: its agent has a session file and no record. A queued one has no file yet, and its start is still to come.
		if (own) for (const [call, { jobs, ids }] of calls) {
			for (const job of [...running, ...settled]) {
				const id = job.agentId ?? job.id, sessionFile = path.join(own, `${id}.jsonl`);
				if (!jobs?.has(job.id) || !existsSync(sessionFile) || bus.records.at(sessionKey(sessionFile, ctx.cwd))) continue;
				const record = start({ id, sessionFile, parentToolCallId: call, index: ids?.get(id) ?? 0 }, job.startTime);
				if (!record) continue;
				if (running.includes(job)) bus.owe(describe(record).sessionId);
				else {
					// The record is this start's own: whatever its file holds is this run's, however omp's times for it fall.
					const report = lastReport(describe(record).sessionId);
					took(record, report?.at);
					end(record, OUTCOME[job.status]!, report?.text);
				}
			}
		}
		for (const record of bus.records.allOf(lead)) {
			const { id, sessionId: key } = describe(record), of = (job: any) => (job.agentId ?? job.id) === id;
			if (bus.records.startedAt(id, key) === undefined) {
				// Woken unheard. Its job, when omp made one, says so; a turn another agent or the user woke has none, and then its session file does, against the last exit.
				const exitedAt = bus.records.exitedAt(id, key);
				const job = running.find(job => of(job) && (exitedAt === undefined || job.startTime > exitedAt));
				const done = exitedAt === undefined || job ? undefined : settled.find(job => of(job) && job.startTime > exitedAt);
				const run = exitedAt === undefined || job ? undefined : runAfter(key, exitedAt);
				if (!job && !done && !run) continue;
				const next = start({ id, sessionFile: key, index: 0 }, job?.startTime ?? exitedAt!);
				if (!next) continue;
				// How the run ended, omp's job first; its text, if it left any, second.
				const outcome = done ? OUTCOME[done.status] : run?.outcome;
				if (outcome) end(next, outcome, run?.text);
				else bus.owe(key);
				continue;
			}
			// Settled and already dropped from omp's short list of recent jobs: a terminal yield in the session file of a subagent of this session says it ended.
			// Without one the record is kept, for the next thing omp says of it.
			if (!snapshot || !own || !bus.isOwed(key) || key !== sessionKey(path.join(own, `${id}.jsonl`), ctx.cwd) || [...running, ...snapshot.recent ?? []].some(of)) continue;
			const report = lastReport(key, readFrom(record));
			if (report?.yielded) { took(record, report.at); end(record, "completed", report.text); }
		}
		// Work the replaced instance had queued and not started: an assignment still open, a follow-up's marks, an exit still to settle. A run that is going is not ended.
		for (const record of bus.records.allOf(lead)) {
			const { id, sessionId: key, ended, settled: done } = describe(record);
			if (ended && !done && bus.records.startedAt(id, key) === undefined) void core.delegates.apply({ type: "exited", id, outcome: "ended", record });
			else if (!done) void core.delegates.retryAssignment(record, { wake: false });
		}
		await syncJobs(ctx);
	}

	// What an earlier instance left for the lead session. Left too long, it is marked stale: only its attention is taken up, to end with this session.
	function aged(id: string, handOver: HandOver): HandOver {
		if (Date.now() - handOver.at <= HANDOVER_MS) return handOver;
		bus.forgetLead(id);
		return { ...handOver, stale: true };
	}
	// The record a subagent event is for, whichever lead session is live: the one its session file names when omp gives one, else the one record with the id between its lifecycle start and exit. Several: no record. None (no lifecycle start seen, e.g. records restored on resume): the live lead's own record with the id.
	function runningRecord(id: string, file?: unknown) {
		const found = bus.records.inLifecycle(id, typeof file === "string" && file ? sessionKey(file, seen?.cwd) : undefined);
		if (found.length === 0) {
			// The live lead's own records with the id: one is the record, several leave none (`of` would keep the last put).
			const own = seen ? bus.records.allOf(leadOf(seen)?.id).filter(record => record.id === id) : [];
			if (own.length > 1) debug(`subagent event for ${id} dropped: ${own.length} records of the live lead with the id`);
			return own.length === 1 ? own[0] : undefined;
		}
		if (found.length > 1) debug(`subagent event for ${id} dropped: ${found.length} records between lifecycle start and exit`);
		return found.length === 1 ? found[0] : undefined;
	}
	// A delegate whose session header was unreadable at its start tells its lead's core the id once it is; it is looked at until the id is known or can never be (no session file), so the work stays small.
	// Keyed by the lead's session too: a later session in this process may reuse a delegate id.
	const archiveSettled = new Set<string>();
	function noteArchive(lead: { id: string; delegates?: bus.DelegateEvents }, id: string, file?: string) {
		const record = runningRecord(id, file);
		if (!record || !lead.delegates) return;
		const { sessionId, leadSessionId } = describe(record);
		const settled = `${leadSessionId}:${id}`;
		if (archiveSettled.has(settled)) return;
		if (sessionId === `${leadSessionId}:${id}`) { archiveSettled.add(settled); return; }
		const archive = archiveOf(sessionId);
		if (!archive) return;
		archiveSettled.add(settled);
		void lead.delegates.apply({ type: "archived", id, archiveId: archive, record });
	}

	// A mixed call (one spawn failed inline, `isError`) still returns the async ids of the jobs it started. The evidence of whose job a row is: this session's task call returned these job ids (never the progress ids, which are agent names; see `jobOwners`). Read from the result, not from `call`: a session's first call can have lost its `taskCalls` entry to the lead change its subagent's start makes.
	// The identity (id and start time) is the row omp registered: omp registers a job before its call returns, so the snapshot lists it (running, or among the newest settled). An id it does not list was never registered (a mixed call's `asyncSpawns[0].agentId` when every async spawn failed to register) and is not recorded.
	// Run before the result's leading sync: a job that settled while the call ran would otherwise be judged a job nobody started.
	const asyncJobIds = (event: any) => event.toolName === "task" && event.details?.async
		? new Set<string>([event.details.async.jobId, ...Array.isArray(event.details.async.jobIds) ? event.details.async.jobIds : []].filter((id): id is string => typeof id === "string")) : undefined;
	const noteTaskJobs = (event: any, ctx: any) => {
		const started = asyncJobIds(event);
		if (!started) return;
		// A row another session already recorded is not this call's: a job registered by this call is new to everyone, so a returned id that only matches such a row was never registered by it.
		const snapshot = ctx?.getAsyncJobSnapshot?.(), lead = leadOf(ctx)?.id, rows: any[] = [...snapshot?.running ?? [], ...snapshot?.recent ?? []].filter(job => { const owners = bus.jobOwners(job); return !owners || (lead !== undefined && owners.has(lead)); }), keys = new Set<string>();
		for (const id of started) {
			const row = rows.find(job => job.id === id);
			if (row) keys.add(bus.jobKey(row));
		}
		bus.noteJobs(lead, keys);
	};

	// A `task` call another extension or the approval gate refused runs nothing, so omp sends no `tool_result` for it: this is what frees what its check reserved.
	// A mixed call (one spawn failed inline, `isError`) is left to its jobs: its `tool_result` recorded them, and their spawns may still be waiting to start.
	on("tool_execution_end", event => { if (event.toolName === "task" && event.isError && !taskCalls.get(event.toolCallId)?.jobs && !event.result?.details?.async) over(event.toolCallId); });
	on("tool_result", async (event, ctx) => {
		// A todo call's list gets the Kata lines of what its mirror did. The context is read before the first await, as `captureContext` says.
		const isTodoList = event.toolName === TODO && !event.isError && event.details?.op !== "view" && Array.isArray(event.details?.phases);
		const captured = isTodoList ? captureContext(ctx) : undefined;
		const viewed = event.toolName === TODO && !event.isError && event.details?.op === "view" ? captureContext(ctx) : undefined;
		// A call that ran its spawns inside it is over at its result, and so is one that failed (it spawned nothing). An async
		// call's background jobs may start their spawns after this result: it stays until they stop running.
		const call = event.toolName === "task" ? taskCalls.get(event.toolCallId) : undefined;
		const started = asyncJobIds(event);
		if (call && started) {
			call.jobs = started;
			const progress: any[] = Array.isArray(event.details?.progress) ? event.details.progress : [];
			call.ids = new Map(progress.flatMap((row, i) => typeof row?.id === "string" ? [[row.id, typeof row.index === "number" ? row.index : i] as const] : []));
			await syncJobs(ctx);
		} else if (call) over(event.toolCallId);
		if (kindOf(ctx) === "sub") core.mcp.learn(event.toolName, toolResultOf(event), { ctx, delegate: core.delegates.agentOf(ctx)?.id ?? ctx.agent.id });
		await core.tools.result(ctx, toolResultOf(event));
		// The Kata lines for a todo call: what the mirror did for the tasks it dropped or removed, which the model cannot otherwise see.
		let kataText: string | undefined, planText: string | undefined;
		// A delegate's todo list is not mirrored by omp (backends are main-session only), so its result carries the list here.
		if (captured && kindOf(ctx) === "sub" && await kataBackend() === BACKEND_ID) {
			await recordOf(ctx);
			const agent = core.delegates.agentOf(ctx);
			if (agent?.offersTodo) {
				await nextUseOf(ctx);
				kataText = (await core.delegate(agent.id).todo.result(ctx, event.details.phases, { applies: true })).notice;
			}
		} else if (captured && main(ctx) && await kataBackend() === BACKEND_ID) {
			// The plan goes out with the list once a pass covering it took the whole list, unless the model already read that text: it then holds the plan and the next prompt skips it.
			({ notice: kataText, plan: planText } = await core.todo.result(captured, event.details.phases, { plan: true, read: replay.planRead(captured) }));
			if (planText) replay.planShown(ctx, planText, event.toolCallId);
		} else if (viewed && main(ctx) && await kataBackend() === BACKEND_ID) {
			// A view takes no mirror pass or plan: it carries the owed one-time lines (a finding, an untracked delegate, a queued line) and uses them up.
			kataText = await core.todo.view(viewed, { force: true }) || undefined;
		}
		const rewrittenBy = rewrittenCalls.get(event.toolCallId);
		rewrittenCalls.delete(event.toolCallId);
		const note = rewrittenBy !== undefined && !noted.has(rewrittenBy) ? (noted.add(rewrittenBy), [{ type: "text", text: REWRITTEN_NOTE }]) : [];
		// Right after the list (the Kata lines, then the plan), before anything else the result carries.
		// A claim the plan keeps its parent against is told with the claim's own result, before the next plan write; the todo call's own result carries the todo lines instead.
		const kept = event.toolName !== TODO && event.toolName !== "task" && main(ctx) ? await core.tools.keptClaim(ctx) : undefined;
		const spawned = call && await kataBackend() === BACKEND_ID ? spawnResult(call, event) : undefined;
		const content = kataText || planText || kept || note.length || spawned ? [...event.content ?? [], ...kataText ? [{ type: "text", text: kataText }] : [], ...planText ? [{ type: "text", text: planText }] : [], ...kept ? [{ type: "text", text: kept }] : [], ...note, ...spawned ? [{ type: "text", text: spawned }] : []] : event.content;
		// The main session gets its requests from the host (live aside, or tern-kata's own delivery), so only a delegate checks here.
		if (main(ctx) || event.toolName === "task" || event.parentToolCallId) return content !== event.content ? { content } : undefined;
		const notice = core.tools.inbox(ctx);
		if (notice) {
			replay.shown(ctx, core.tools.delivered(ctx));
			return { content: [...content, { type: "text", text: notice }] };
		}
		if (content !== event.content) return { content };
	}, noteTaskJobs);
	// omp's own todo tracker does the reminding; the mirror keeps Kata in step with it.
	on("session_stop", (event, ctx) => core.session.settle(ctx, event.signal));

	const replay = promptReplay(core.tools, (type, data) => pi.appendEntry(type, data));
	// omp discards the result of a revive and nothing needs the work.
	pi.on("before_agent_start", async (event: any, ctx: any) => {
		if (event.reason === "revive") return;
		if (main(ctx)) switching = false;
		await enter(ctx);
		if (main(ctx)) left.stayed(sessionId(ctx));
		const prepare = async () => {
			const { sections } = await core.session.beforePrompt(ctx, { after: !main(ctx) ? nextUseOf(ctx) : undefined });
			const backend = await kataBackend();
			offNotice(ctx, backend);
			oldNotice(ctx, backend);
			return replay.build(event, ctx, sections, main(ctx) && backend === BACKEND_ID);
		};
		return main(ctx) ? asides.turn(ctx.sessionManager?.getBranch?.(), prepare) : prepare();
	});

	// `fresh`: the host says the session starts empty (a `/new`); omp's `session_start` names no reason, so the process's first session is fresh only while it holds no conversation.
	async function begin(ctx: any, startup = false, fresh = false, attended?: KeptAttention, wait?: number) {
		if (main(ctx)) { cards.clear(); replay.forget(ctx); }
		await reload(ctx);
		if (!main(ctx)) { await core.session.start(ctx, { after: nextUseOf(ctx) }); return; }
		const id = sessionId(ctx);
		if (id) registerLead(id);
		unwatch ??= watchBackend(offWatcher);
		const backend = await kataBackend();
		// A quit during the reads above has ended the session.
		if (sessionOver(id)) return;
		// `start` takes the attention before it waits for anything, so a quit from then on finds it in the core.
		const start = () => {
			const state = stateOf(id);
			if (state?.kind === "taken") delete state.handOver;
			return core.session.start(ctx, { resumed: !fresh, attended, wait });
		};
		await startMain(core, ctx, { transcript: () => exportTranscript(nodePlatform.env, NAMESPACE, id), start, startup: () => startup, ui: () => ctx.ui, debug });
		offNotice(ctx, backend);
		oldNotice(ctx, backend);
	}

	// omp names no reason on `session_start`: a /reload is known by what the instance it replaced left (see `session_shutdown`).
	// Registered without `on`: after a reload the job sync waits for the session to be bound.
	pi.on("session_start", async (_event: any, ctx: any) => {
		try { return await startSession(ctx); }
		// A subagent's instance hears its lead's bus too: what that said before is the lead's instance's.
		finally { for (const hear of early.splice(0)) if (main(ctx)) void hear(); }
	});
	async function startSession(ctx: any) {
		const id = main(ctx) ? sessionId(ctx) : undefined, state = stateOf(id);
		// The session ended during the reload that started this instance: omp sends it `session_start` all the same. It does nothing, and uses the start up;
		// the end stays with the instance that saw it, which may still be at work on it.
		if (state?.kind === "ended" && state.startDue !== undefined && Date.now() - state.startDue <= HANDOVER_MS) { bus.setSessionState(id, { kind: "ended", by: state.by }); return; }
		if (sessionOver(id)) return;
		see(ctx);
		const replaced = state?.kind === "handed" ? aged(id!, state.handOver) : undefined;
		bus.setSessionState(id, replaced ? { kind: "taken", by: instance, handOver: replaced } : undefined);
		if (!replaced || replaced.stale) {
			await syncJobs(ctx);
			left.prune(sessionId(ctx));
			return begin(ctx, true, !hasConversation(ctx.sessionManager?.getBranch?.() ?? []), replaced?.attended);
		}
		const calls = [...replaced.taskCalls], claims = takeOver(replaced, state!.by);
		await begin(ctx, false, false, replaced.attended, TAKEOVER_BIND_MS);
		// A claim step the replaced instance had queued and not finished is this one's to make.
		for (const event of claims) {
			if (sessionOver(id)) return;
			await core.tools.result(ctx, event);
		}
		if (sessionOver(id)) return;
		await catchUp(ctx, calls);
	}
	// The audit of the session a switch leaves, until it has ended: `begin` waits for it, so the new session's settings, records and transcript never replace the leaving session's while a Kata call is still to run.
	let leaving: Promise<void> | undefined;
	// Registered without `on`: its `enter` would move the latest context to the new session before the wait.
	pi.on("session_switch", async (_event: any, ctx: any) => {
		if (main(ctx)) { switching = false; bus.publishLive(sessionId(ctx)); asides.contextLost(); awaiting.clear(); }
		// A switch starts the session: what an earlier run of it left on the bus is past.
		if (main(ctx) && !sessionOver(sessionId(ctx))) bus.setSessionState(sessionId(ctx), undefined);
		const audit = leaving;
		if (audit) { await waitAtMost(audit, LIMITS.switchAuditMs, debug, nodePlatform); if (leaving === audit) leaving = undefined; }
		await enter(ctx);
		left.switched();
		return begin(ctx, false, _event?.reason === "new");
	});
	// omp emits no shutdown for the session `/new` or `/resume` leaves; this runs while it is still live (omp awaits it), so the audit of its automatic parents reads its own context, settings, records and transcript.
	// Not for a fork, nor a resume of the session itself or of a fork of it, which keep the plan. A `/new` that omp makes a fork (`parentSession`) says so nowhere in this event: it is audited like a quit.
	const leave = async (event: any, ctx: any) => {
		if (!main(ctx) || event.reason === "fork") return;
		if (event.reason === "resume" && typeof event.targetSessionFile === "string") {
			const current = ctx.sessionManager?.getSessionFile?.(), id = sessionId(ctx);
			if (current && path.resolve(event.targetSessionFile) === path.resolve(current)) return;
			const source = forkSourceOf(headerOf(event.targetSessionFile, debug)?.parentSession);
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
	};
	// Whether a switch cancels the session's jobs: `/new`, a resume of another session file; not a fork, nor a resume of the session's own file.
	const cancelsJobs = (event: any, ctx: any) => {
		if (event.reason === "new") return true;
		if (event.reason !== "resume") return false;
		const current = ctx.sessionManager?.getSessionFile?.();
		return !(current && typeof event.targetSessionFile === "string" && path.resolve(event.targetSessionFile) === path.resolve(current));
	};
	// An entry fork or branch, and `/btw`, cancel the jobs too and emit this event instead of the switch events, with `reason` "fork", "branch" or "btw"; one that fails or is vetoed stamps like a failed switch.
	on("session_before_branch", (_event, ctx) => { if (main(ctx)) bus.markLeaving(sessionId(ctx)); });
	// The lead's own writes to the session it leaves are done here; omp then aborts its subagents, whose changes can still write core entries until the switch has retargeted the session.
	// The sidecar's point is fixed by `left.switched`, after that.
	pi.on("session_before_switch", async (event: any, ctx: any) => {
		// A vetoed or failed switch leaves the session unpublished until its next turn: publish it again, or this sync (and a second attempt's) would end nothing for the leaving session.
		if (main(ctx)) bus.publishLive(sessionId(ctx));
		await enter(ctx);
		// omp cancels the leaving session's jobs next and emits `session_switch` after this returns; `see` publishes the session again at the next turn (`before_agent_start` clears `switching`) if the switch does not happen.
		if (main(ctx)) { switching = true; bus.publishLive(undefined); if (cancelsJobs(event, ctx)) bus.markLeaving(sessionId(ctx)); }
		try { await leave(event, ctx); }
		finally { if (main(ctx)) left.leave(sessionId(ctx), ctx.sessionManager?.getBranch?.()); }
	});
	// A branch move leaves the branch the asides were sent from.
	on("session_branch", async (_event, ctx) => { if (main(ctx)) asides.contextLost(); await reload(ctx); await core.session.branch(ctx); });
	on("session_tree", (_event, ctx) => { if (main(ctx)) asides.contextLost(); return core.session.tree(ctx); });
	// The model no longer holds what was said to it before the compaction: the section carries the delivered requests again.
	// `/clear` resets the context in the same session: what was said before it is gone, as after a compaction.
	const forgetSaid = (_event: unknown, ctx: any) => { if (main(ctx)) { asides.contextLost(); core.session.forgetTold(); } };
	on("session_compact", forgetSaid);
	on("session_clear", forgetSaid);
	on("agent_end", (_event, ctx) => { if (main(ctx)) asides.turnEnded(); });
	// The transcript pair is left for the next session_start to overwrite: clearing after a slow cleanup could delete the pair of an instance omp already started in this process.
	// A main session's shutdown runs the job sync beside the core's shutdown, which omp gives only a short budget: it is registered without `on`, which would run the sync first.
	pi.on("session_shutdown", async (event: any, ctx: any) => {
		// A quit during a `/new` still under way has `switching` set, which only `see` reads: the session is published here anyway, so the sync below judges its delegates as the live lead's.
		see(ctx);
		// A quit after a vetoed switch has the session unpublished: the sync below still judges its delegates as the live lead's.
		if (main(ctx)) { asides.contextLost(); bus.publishLive(sessionId(ctx)); }
		if (!main(ctx)) {
			await syncJobs(ctx);
			await core.session.shutdown(ctx);
			replay.forget(ctx);
			return;
		}
		// omp 19.8.15+ /reload (`reason: "reload"`) replaces this instance while the session and its subagents go on: nothing is ended, and the next instance takes over what is left here.
		const id = sessionId(ctx), state = stateOf(id);
		if (event?.reason === "reload") {
			// A quit got here first (omp prepares a reload before it shuts the instance down): the session is over, and the next instance is told so.
			if (sessionOver(id)) { bus.setSessionState(id, { kind: "ended", by: instance, startDue: Date.now() }); return; }
			const handOver: HandOver = { at: Date.now(), stored, pending: core.delegates.pending(), claims: () => core.tools.unfinished(id), marks: () => core.session.timedClaims(), taskCalls, awaiting, callsLead };
			const handed: SessionState = { kind: "handed", by: instance, handOver };
			reloaded = id;
			bus.setSessionState(id, handed);
			// The job sync is the next instance's: what it would queue here may never start.
			try { await core.session.shutdown(ctx, { kind: "reload", session: id, taken: () => stateOf(id) !== handed, keepAttention: attended => { handOver.attended = attended; } }); }
			finally { unwatch?.(); unwatch = undefined; replay.forget(ctx); }
			return;
		}
		// A quit before a take-over was through (the next instance has not started, or the replaced one is shut down a second time): the attention is taken and ended
		// at once, since omp gives a quit little time; nothing is caught up first.
		const left = state?.kind === "handed" || state?.kind === "taken" ? state.handOver : undefined;
		const untaken = left && aged(id!, left);
		// From the replaced instance, omp still starts the next one: a quit sent twice keeps that.
		const startDue = state?.kind === "handed" ? state.handOver.at : state?.kind === "ended" ? state.startDue : undefined;
		bus.setSessionState(id, { kind: "ended", by: instance, startDue });
		// Shut down for a reload, and the quit came before another instance took the session up: it is this one's again, to end.
		if (state?.kind === "handed" && state.by === instance) reloaded = undefined;
		if (untaken && state?.kind === "handed") { stored = untaken.stored; core.session.adoptTimedClaims(untaken.marks()); bus.oweReports(); }
		const shutdown = core.session.shutdown(ctx, untaken ? { kind: "end", handedOver: { attended: untaken.attended } } : undefined);
		try { await syncJobs(ctx); }
		finally {
			try { await shutdown; } finally {
				unwatch?.();
				unwatch = undefined;
				replay.forget(ctx);
				if (id) bus.releaseLead(id);
			}
		}
	});
}
