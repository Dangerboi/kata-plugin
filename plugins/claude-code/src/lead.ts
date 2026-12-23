import type { EngineInterface } from "claude-code";
import { PLUGIN_VERSION } from "../core/version";
import { debugTo } from "../core/platform";
import { LIMITS } from "../core/limits";
import { recordStore } from "../core/delegates";
import { describe, savedForm, type DelegateRecord, type StoredDelegate } from "../core/delegate-record";
import { encodeFinished, finishedEntry, savedSnapshot } from "../core/saved-state";
import type { SavedEntry } from "../core/host-types";
import type { AttentionDecision } from "../core/attention";
import { canonicalPath } from "../core/canonical-path";
import { createKataCore } from "../core/kata-core";
import { createWorkflowRuns } from "../core/workflow-runs";
import { contextOf, waitFor, type Entered, type Runtime } from "./context";
import { backgroundOf, execOf, platformOf, type RunContext, type Session } from "./host";
import { originOf, rememberOrigin } from "./origin";
import { cardQueue } from "./plan";
import { createTodoGone } from "./todo-gone";
import { liveInboxOf } from "./live-inbox";
import { loadSession, pruneSessions, sessionWriter } from "./saved";
import { NAMESPACE, readEnv, resolveSettings } from "./settings";

// One core serves the process's one lead session. A hot reload starts a fresh module and a fresh `session.start`; what must survive a restart is saved per session id (saved.ts).

let options: Record<string, unknown> | undefined;
let current: Runtime | undefined;
let chain: Promise<unknown> = Promise.resolve();

// A module is registered once per process, so registering starts from no runtime, as a reload does.
export const configure = (given: Record<string, unknown> | undefined) => {
	options = given;
	current = undefined;
	chain = Promise.resolve();
};
export const runtime = () => current;

async function create($: EngineInterface): Promise<Runtime> {
	const env = await readEnv($);
	const settings = resolveSettings(options, env);
	const state = { cwd: "" };
	const platform = platformOf($, env, state);
	const exec = execOf($, () => rt.latest);
	const planWrites = cardQueue();
	const debug = debugTo(settings.debugFile, platform.appendFile);
	const workflow = createWorkflowRuns({ trackItems: () => settings.on("workflowItems") });
	const letGo = async ({ id, writer }: Session) => {
		// A write queued while the last one landed (the session came back and was left again) is waited for as well.
		for (let landed; landed !== writer.settled();) await (landed = writer.settled());
		if (rt.open.get(id)?.writer === writer && rt.latest?.held.id !== id && rt.bound?.id !== id && !rt.left.has(id)) rt.open.delete(id);
	};
	// The core only calls back into `rt` once an event runs, after this literal is built.
	const rt: Runtime = {
		settings,
		workflow,
		platform,
		debug,
		state,
		spawning: new Set(),
		left: new Map(),
		open: new Map(),
		deciding: new Map(),
		backgrounded: new Map(),
		failures: new Map(),
		busy: false,
		todoGone: createTodoGone($, debug, planWrites),
		carriesContract: settings.on("contract"),
		rewrites: new Map(),
		cards: cardQueue(),
		planWrites,
		core: createKataCore(
			{
				platform,
				contextTimers: ctx => ctx?.timers,
				exec,
				background: backgroundOf($),
				appendEntry: (type, data) => rt.bound?.writer.append(type, data),
				// Runs inside the core's bind, before the new session's snapshot is restored: the leaving session's debts are read first, through `rt.bound`.
				switched: (ctx: RunContext) => {
					const owed = rt.core.session.owes();
					const before = rt.bound;
					// A session that was left and is resumed takes its running agents' records back, and is left no longer.
					const back = rt.left.get(ctx.held.id);
					rt.left.delete(ctx.held.id);
					for (const [id, record] of back?.records ?? []) if (running(record)) ctx.held.records.set(id, record);
					rt.bound = ctx.held;
					// A switch queued ahead of this one may have ended this session's record, through the writer it shares.
					ctx.held.writer.reopen();
					if (!before) return;
					// A left session whose agents have all settled has nothing more to take.
					for (const [id, session] of rt.left) if ([...session.records.values()].every(record => describe(record).settled)) {
						rt.left.delete(id);
						void letGo(session);
					}
					const unfinished = [...before.records.values()].some(record => !describe(record).settled);
					if (unfinished) rt.left.set(before.id, before);
					void before.writer.end(owed || unfinished).then(() => letGo(before)).catch(rt.debug);
				},
				// Before the core's first switch the records are those of the session the events belong to.
				delegateStore: recordStore(
					() => (rt.bound ?? rt.latest!.held).records,
					ctx => (ctx?.agent?.id ? homeRecord(rt, ctx.agent.id) : undefined),
					keep,
					() => [...rt.left.values()].flatMap(session => [...session.records.values()])
				),
				liveInbox: settings.on("liveInbox") ? liveInboxOf($, () => rt.busy) : undefined
			},
			{
				settings,
				pluginVersion: PLUGIN_VERSION,
				widget: view => view,
				workflow
			}
		)
	};
	// A record of a session that was left is written to that session's own saved record; any other is the live session's.
	function keep(record: StoredDelegate) {
		for (const session of rt.left.values()) {
			if (session.records.get(record.id) !== record) continue;
			session.writer.append(finishedEntry(NAMESPACE, record.id), encodeFinished(session.id, record.id, savedForm(record as DelegateRecord)[0]));
			return;
		}
		(rt.bound ?? rt.latest!.held).records.set(record.id, record);
	}
	return rt;
}

const running = (record: StoredDelegate) => { const { ended, settled } = describe(record); return !ended && !settled; };

// An agent's record by its id: the live session's, else that of a session left while the agent ran.
export function homeSession(rt: Runtime, id: string): Session | undefined {
	for (const session of [rt.bound ?? rt.latest?.held, ...rt.left.values()]) if (session?.records.has(id)) return session;
}
export const homeRecord = (rt: Runtime, id: string): StoredDelegate | undefined => homeSession(rt, id)?.records.get(id);

// With the `contract` option on, Kata's own contract hook (user or project scope) supplies the contract instead; a read that fails or finds no hook keeps the option's answer.
// The same read decides session attention, one writer per ref: without Kata's attention hook the plugin writes it (harness `claude`); with it, the hook writes it for KATA_REF and
// the plugin for every other ref (claims, /todo ref, restored parents); an unknown read leaves attention off.
async function standDown($: EngineInterface, rt: Runtime, ctx: RunContext): Promise<AttentionDecision> {
	const { settings } = rt;
	if (!settings.on("contract")) return {};
	const read = await waitFor($, rt, rt.core.session.agentHooks(ctx, NAMESPACE), LIMITS.agentHookMs);
	rt.carriesContract = read?.contract.kind !== "hook";
	const attention = read?.attention ?? { kind: "unknown" as const, reason: "kata agent-hook status did not answer in time" };
	if (attention.kind === "none") return { harness: NAMESPACE, read: attention };
	if (attention.kind === "hook") return { harness: NAMESPACE, hookOwnsRef: true, read: attention };
	return { read: attention };
}

// Run beside the session start, so a slow Kata holds the first hook for `LIMITS.sessionReadyMs` in all; the start's attention waits for the read's answer.
// `resumed` is the conversation read at the session's start (see `startedWithRows`), asked beside the others; the start waits only for what is left of the time.
// At the session's start the same wait also covers the startup notice: a Kata call still running when the hook returns is cancelled, so a late answer is dropped.
async function bindWith($: EngineInterface, rt: Runtime, ctx: RunContext, startup: boolean, resumed: Promise<boolean | undefined>, id: string) {
	const began = Date.now();
	const stood = standDown($, rt, ctx);
	let open = startup;
	const noticed = startup ? waitFor($, rt, rt.core.session.startupNotice(ctx, { hook: rt.settings.on("contract") ? undefined : NAMESPACE, live: () => open }), LIMITS.sessionReadyMs) : undefined;
	try {
		const known = await resumed;
		rt.unsaid = known === undefined ? id : undefined;
		await rt.core.session.start(ctx, { wait: Math.max(0, LIMITS.sessionReadyMs - (Date.now() - began)), attention: stood, resumed: known });
	} finally {
		await stood;
		await noticed;
		open = false;
	}
}

// A call that finds another session id (/clear, /resume, /branch, which fire no `session.start`) switches the core to it; calls queue, so parallel hooks bind once.
// The session a /branch leaves is marked by its `session.load` (`rt.branching`): the next other id binds as its fork.
// `startup`: this is the `session.start` hook, which alone shows the startup notice; the session is then fresh only while its conversation is empty (`claude --resume` and `--continue` start with rows).
// `resumed`: the `session.load` that swapped the session says whether it was a resume. A session any other hook finds first is taken as resumed: the core stays quiet about what it never saw.
export function enter($: EngineInterface, how: { startup?: boolean; resumed?: boolean } = {}): Promise<Entered> {
	const run = chain.then(() => attach($, how));
	chain = run.catch(() => undefined);
	return run;
}

// Whether the conversation has rows at the session's start: `claude --resume` and `--continue` start with them (a `--continue` is assumed to show its rows by then). Unknown when the read does not answer in time.
async function startedWithRows($: EngineInterface, rt: Runtime): Promise<boolean | undefined> {
	const rows = await waitFor($, rt, $.session.messages({ last: 1 }).catch(() => undefined), LIMITS.sessionReadyMs);
	return Array.isArray(rows) ? rows.length > 0 : undefined;
}

async function attach($: EngineInterface, { startup = false, resumed }: { startup?: boolean; resumed?: boolean }): Promise<Entered> {
	const id = await $.session.id();
	const folder = await $.session.cwd();
	const rt = (current ??= await create($));
	const cwd = await canonicalPath(rt.platform, folder, folder);
	rt.state.cwd = cwd;
	const before = rt.latest?.held;
	if (before?.id === id) {
		const ctx = (rt.latest = contextOf($, rt, before));
		// A hook that bound this session before its start hook did not know whether it was a resume: an empty conversation at the start says it was not.
		if (startup && rt.unsaid === id) {
			rt.unsaid = undefined;
			if (await startedWithRows($, rt) === false) await rt.core.session.fresh(ctx).catch(rt.debug);
		}
		return { rt, ctx };
	}
	rt.todoGone.reset();
	await rt.todoGone.seed();
	// A session keeps its one writer while that is in use (see `open`), so a settle or an end still writing to it is not overwritten.
	const kept = rt.open.get(id);
	await kept?.writer.settled();
	const own = kept ? undefined : await loadSession($, id);
	// A fork's own record is empty: it starts from what its source saved (the core's bind reads the source's snapshot through the header). In a running process the source is the session the process held;
	// a new process (`--fork-session`) finds it in the value its transcript kept, when it has no record of its own and the named session's record is still saved.
	const forked = before && rt.branching === before.id;
	rt.branching = undefined;
	let source: { id: string; entries?: readonly SavedEntry[] } | undefined = forked ? { id: before.id, entries: before.writer.entries } : undefined;
	if (!before && !own && !kept) {
		const named = await originOf($).catch(rt.debug);
		const saved = named && named !== id ? await loadSession($, named) : undefined;
		if (named && saved) source = { id: named, entries: saved.entries };
	}
	const session: Session = {
		id,
		// A fork reads its source only until it has a snapshot of its own: after that a return to it is no new fork.
		header: kept ? (savedSnapshot(kept.writer.entries, NAMESPACE) ? undefined : kept.header) : source && { parentSession: source.id },
		writer: kept?.writer ?? sessionWriter($, id, () => $.clock.now(), rt.debug, own, source?.entries),
		records: new Map(),
		workflowNames: kept?.workflowNames ?? new Map(),
		autoMode: kept?.autoMode ?? new Set(),
	};
	rt.open.set(id, session);
	const ctx = (rt.latest = contextOf($, rt, session));
	await bindWith($, rt, ctx, startup, resumed !== undefined ? Promise.resolve(resumed) : startup ? startedWithRows($, rt) : Promise.resolve(undefined), id);
	await rememberOrigin($, id).catch(rt.debug);
	void $.clock.now().then(now => pruneSessions($, now, key => rt.open.has(key))).catch(rt.debug);
	return { rt, ctx };
}

