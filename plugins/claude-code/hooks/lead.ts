import type { EngineInterface } from "claude-code";
import { debugTo } from "../core/platform";
import { LIMITS } from "../core/limits";
import { recordStore } from "../core/delegates";
import { canonicalPath, createKataCore, savedSnapshot } from "../core/kata-core";
import { contextOf, waitFor, type Entered, type Runtime } from "./context";
import { execOf, platformOf, type RunContext, type Session } from "./host";
import { cardQueue } from "./plan";
import { liveInboxOf } from "./live-inbox";
import { loadSession, pruneSessions, sessionWriter } from "./saved";
import { EXECUTABLE_VARS, NAMESPACE, readEnv, resolveSettings } from "./settings";

// One core serves the process's one lead session. A hot reload starts a fresh module (and a fresh `session.start`), so
// nothing here has to survive one; what must survive a restart is saved per session id (saved.ts).

const READY_MS = 5000;

let options: Record<string, unknown> | undefined;
let current: Runtime | undefined;
let chain: Promise<unknown> = Promise.resolve();

export const configure = (given: Record<string, unknown> | undefined) => {
	options = given;
};
export const runtime = () => current;

export type ForkSource = { sessionId: string; parent?: string; workspace?: string };

async function create($: EngineInterface): Promise<Runtime> {
	const env = await readEnv($);
	const settings = resolveSettings(options, env);
	const state = { cwd: "" };
	const platform = platformOf($, env, state);
	const exec = execOf($, env, () => rt.latest);
	// The core only calls back into `rt` once an event runs, after this literal is built.
	const rt: Runtime = {
		settings,
		platform,
		debug: debugTo(settings.debugFile, platform.appendFile),
		state,
		spawning: new Set(),
		busy: false,
		rewrites: new Map(),
		cards: cardQueue(),
		core: createKataCore(
			{
				platform,
				contextTimers: ctx => ctx?.timers,
				exec,
				appendEntry: (type, data) => rt.bound?.writer.append(type, data),
				// Runs inside the core's bind, before the new session's snapshot is restored. The leaving session's debts are read
				// first: its delegates' records are looked up through `rt.bound`.
				switched: (ctx: RunContext) => {
					const owed = rt.core.session.owes();
					const before = rt.bound;
					rt.bound = ctx.held;
					if (before) void before.writer.end(owed).catch(rt.debug);
				},
				isMain: ctx => ctx?.agent === undefined,
				// Before the core's first switch the records are those of the session the events belong to.
				delegateStore: recordStore(
					() => (rt.bound ?? rt.latest!.held).records,
					ctx => (ctx?.agent?.id ? (rt.bound ?? rt.latest!.held).records.get(ctx.agent.id) : undefined)
				),
				liveInbox: settings.liveInbox ? liveInboxOf($, () => rt.busy) : undefined
			},
			{ env: settings.env, namespace: NAMESPACE, executable: settings.executable, executableVars: EXECUTABLE_VARS, debugFile: settings.debugFile, widget: (_line, view) => view }
		)
	};
	return rt;
}

// With the `contract` option on, Kata's own contract hook (user or project scope) supplies the contract instead: the plugin then
// behaves as with the option off. A read that fails or finds no hook keeps the option's answer.
async function standDown($: EngineInterface, rt: Runtime, ctx: RunContext) {
	const { settings } = rt;
	if (!settings.contractOption) return;
	const hook = await waitFor($, rt, rt.core.session.agentHook(ctx, NAMESPACE), LIMITS.agentHookMs);
	settings.context = hook?.kind !== "hook";
	settings.nativeInbox = !settings.context && !settings.liveInbox;
}

// Run beside the session start, so a slow Kata holds the first hook for READY_MS in all, not for both waits one after the other.
async function bindWith($: EngineInterface, rt: Runtime, ctx: RunContext) {
	const stood = standDown($, rt, ctx);
	try {
		await rt.core.session.start(ctx, { wait: READY_MS });
	} finally {
		await stood;
	}
}

// A call that finds another session id (/clear, /resume, /branch, which fire no `session.start`) switches the core to it, as
// omp's session switch does. `fork`: the new session shares the plan of the one it replaces. Calls queue, so parallel hooks bind once.
export function enter($: EngineInterface, hint: { fork?: boolean; source?: ForkSource } = {}): Promise<Entered> {
	const run = chain.then(() => attach($, hint));
	chain = run.catch(() => undefined);
	return run;
}

async function attach($: EngineInterface, hint: { fork?: boolean; source?: ForkSource }): Promise<Entered> {
	const id = await $.session.id();
	const folder = await $.session.cwd();
	const rt = (current ??= await create($));
	const cwd = await canonicalPath(rt.platform, folder, folder);
	rt.state.cwd = cwd;
	const before = rt.latest?.held;
	const external = hint.source && hint.source.sessionId !== id ? await loadSession($, hint.source.sessionId) : undefined;
	const trustedExternal = hint.source?.parent && external && savedSnapshot(external.entries, NAMESPACE, hint.source.sessionId)?.plan.parent === hint.source.parent ? external : undefined;
	if (before?.id === id && hint.source && before.header?.parentSession) {
		const ctx = (rt.latest = contextOf($, rt, before));
		return { rt, ctx };
	}
	if (before?.id === id && !hint.source) {
		const ctx = (rt.latest = contextOf($, rt, before));
		return { rt, ctx };
	}
	// A fork's own record is empty: it starts from what its source saved (the core's bind reads the source's snapshot
	// through the header).
	const source = hint.fork ? before : undefined;
	const sourceId = source?.id ?? hint.source?.sessionId;
	const seed = source?.writer.entries ?? trustedExternal?.entries ?? (hint.source?.parent ? [{ type: "custom" as const, customType: "io.kata.claude.parent", data: { parent: hint.source.parent, workspace: hint.source.workspace, sessionId: hint.source.sessionId } }] : undefined);
	const saved = hint.source && before?.id === id ? undefined : await loadSession($, id);
	const session: Session = {
		id,
		header: sourceId ? { parentSession: sourceId } : undefined,
		writer: sessionWriter($, id, () => $.clock.now(), rt.debug, saved, seed),
		records: new Map(),
		autoMode: new Set()
	};
	const ctx = (rt.latest = contextOf($, rt, session));
	if (before?.id === id && hint.source) {
		rt.bound = session;
		await rt.core.session.branch(ctx);
		return { rt, ctx };
	}
	// The saved plan, pending closes and unfinished delegates of a resumed session are picked up by the core's bind.
	await bindWith($, rt, ctx);
	void $.clock.now().then(now => pruneSessions($, now, id)).catch(rt.debug);
	return { rt, ctx };
}

// For tests: forget the module's runtime, as a reload does.
export function reset() {
	current = undefined;
	chain = Promise.resolve();
}
