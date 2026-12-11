import type { EngineInterface } from "claude-code";
import { mcpServers } from "../core/mcp";
import { debugTo, executableSettingOf } from "../core/platform";
import { LIMITS } from "../core/limits";
import { recordStore } from "../core/delegates";
import type { SavedEntry } from "../core/host-types";
import type { AttentionDecision } from "../core/attention";
import { canonicalPath, createKataCore } from "../core/kata-core";
import { contextOf, recentRows, resetTodoGone, waitFor, type Entered, type Runtime } from "./context";
import { backgroundOf, execOf, platformOf, type RunContext, type Session } from "./host";
import { originOf, rememberOrigin } from "./origin";
import { cardQueue } from "./plan";
import { liveInboxOf } from "./live-inbox";
import { loadSession, pruneSessions, sessionWriter } from "./saved";
import { EXECUTABLE_VARS, NAMESPACE, readEnv, resolveSettings } from "./settings";

// One core serves the process's one lead session. A hot reload starts a fresh module (and a fresh `session.start`), so
// nothing here has to survive one; what must survive a restart is saved per session id (saved.ts).

let options: Record<string, unknown> | undefined;
let current: Runtime | undefined;
let chain: Promise<unknown> = Promise.resolve();

export const configure = (given: Record<string, unknown> | undefined) => {
	options = given;
};
export const runtime = () => current;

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
		deciding: new Map(),
		backgrounded: new Map(),
		failures: new Map(),
		busy: false,
		todoGone: false,
		todoGoneUntold: false,
		todoGoneIds: new Set(),
		todoClears: 0,
		rewrites: new Map(),
		cards: cardQueue(),
		planWrites: cardQueue(),
		core: createKataCore(
			{
				platform,
				contextTimers: ctx => ctx?.timers,
				exec,
				background: backgroundOf($, env, () => rt.latest),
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
			{
				env: settings.env,
				namespace: NAMESPACE,
				executable: settings.executable,
				executableVars: EXECUTABLE_VARS,
				executableSetting: executableSettingOf("claude"),
				debugFile: settings.debugFile,
				settingsReport: () => ({ sources: settings.sources, warnings: settings.warnings }),
				widget: (_line, view) => view,
				sessionInbox: () => (settings.sessionInbox ? "cc" : undefined),
				trackDelegates: () => settings.workflowItems
			}
		)
	};
	return rt;
}

// With the `contract` option on, Kata's own contract hook (user or project scope) supplies the contract instead: the plugin then
// leaves the contract to it. A read that fails or finds no hook keeps the option's answer.
// The same read decides session attention, with one writer per ref: with no Kata attention hook the plugin writes it (harness `claude`);
// with Kata's hook, the hook writes it for KATA_REF and the plugin for every other ref it starts attention on (claims, /todo ref,
// restored parents); an unknown read leaves attention off.
async function standDown($: EngineInterface, rt: Runtime, ctx: RunContext): Promise<AttentionDecision> {
	const { settings } = rt;
	if (!settings.contractOption) return {};
	const read = await waitFor($, rt, rt.core.session.agentHooks(ctx, NAMESPACE), LIMITS.agentHookMs);
	settings.context = read?.contract.kind !== "hook";
	const attention = read?.attention ?? { kind: "unknown" as const, reason: "kata agent-hook status did not answer in time" };
	if (attention.kind === "none") return { harness: NAMESPACE, read: attention };
	if (attention.kind === "hook") return { harness: NAMESPACE, hookOwnsRef: true, read: attention };
	return { read: attention };
}

// Run beside the session start, so a slow Kata holds the first hook for `LIMITS.sessionReadyMs` in all, not for both waits one after the other.
// The start's attention waits for the read's answer.
// At the session's start the same wait also covers the startup notice: a Kata call still running when the hook returns is cancelled, so a late answer is dropped.
async function bindWith($: EngineInterface, rt: Runtime, ctx: RunContext, startup: boolean) {
	const stood = standDown($, rt, ctx);
	let open = startup;
	const noticed = startup ? waitFor($, rt, rt.core.session.startupNotice(ctx, { hook: rt.settings.contractOption ? undefined : NAMESPACE, live: () => open }), LIMITS.sessionReadyMs) : undefined;
	try {
		await rt.core.session.start(ctx, { wait: LIMITS.sessionReadyMs, attention: stood });
	} finally {
		await stood;
		await noticed;
		open = false;
	}
}

// A call that finds another session id (/clear, /resume, /branch, which fire no `session.start`) switches the core to it, as
// omp's session switch does. Calls queue, so parallel hooks bind once. The session a /branch leaves is marked by its
// `session.load` (`rt.branching`): the next other id binds as its fork.
// `startup`: this is the `session.start` hook, which alone shows the startup notice.
export function enter($: EngineInterface, startup = false): Promise<Entered> {
	const run = chain.then(() => attach($, startup));
	chain = run.catch(() => undefined);
	return run;
}

async function attach($: EngineInterface, startup: boolean): Promise<Entered> {
	const id = await $.session.id();
	const folder = await $.session.cwd();
	const rt = (current ??= await create($));
	const cwd = await canonicalPath(rt.platform, folder, folder);
	rt.state.cwd = cwd;
	const before = rt.latest?.held;
	if (before?.id === id) {
		const ctx = (rt.latest = contextOf($, rt, before));
		return { rt, ctx };
	}
	resetTodoGone($, rt);
	// Only rows written after the session attached to this process count for the refusal scan: a resumed transcript's older rows are another process's.
	const seeded = await recentRows($).catch(error => (rt.debug(error), [] as string[]));
	rt.todoGoneRow = seeded.at(-1);
	rt.todoGoneIds = new Set(seeded);
	const own = await loadSession($, id);
	// A fork's own record is empty: it starts from what its source saved (the core's bind reads the source's snapshot
	// through the header). In a running process the source is the session the process held. A new process (`--fork-session`)
	// finds it in the value its transcript kept, when it has no record of its own and the named session's record is still saved.
	const forked = before && rt.branching === before.id;
	rt.branching = undefined;
	let source: { id: string; entries?: readonly SavedEntry[] } | undefined = forked ? { id: before.id, entries: before.writer.entries } : undefined;
	if (!before && !own) {
		const named = await originOf($).catch(rt.debug);
		const saved = named && named !== id ? await loadSession($, named) : undefined;
		if (named && saved) source = { id: named, entries: saved.entries };
	}
	const session: Session = {
		id,
		header: source && { parentSession: source.id },
		writer: sessionWriter($, id, () => $.clock.now(), rt.debug, own, source?.entries),
		records: new Map(),
		autoMode: new Set(),
		kataServers: mcpServers()
	};
	const ctx = (rt.latest = contextOf($, rt, session));
	// The saved plan, pending closes and unfinished delegates of a resumed session are picked up by the core's bind.
	await bindWith($, rt, ctx, startup);
	await rememberOrigin($, id).catch(rt.debug);
	void $.clock.now().then(now => pruneSessions($, now, id)).catch(rt.debug);
	return { rt, ctx };
}

// For tests: forget the module's runtime, as a reload does.
export function reset() {
	current = undefined;
	chain = Promise.resolve();
}
