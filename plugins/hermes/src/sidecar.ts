import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { KataCore } from "../core/core-api";
import { randomUUID } from "node:crypto";
import { LIMITS } from "../core/limits";
import { fileCore, fileStore, type FileCore, type FileState } from "../core/file-session";
import type { HostContext } from "../core/host-types";
import { findKataToml } from "../core/kata-toml";
import type { GuardCall } from "../core/ref-guard";
import { isRecord } from "../core/status";
import { mcpVerb, MCP_TOOL_PATTERN } from "../core/mcp";
import { nodePlatform, processAlive, spawnDetached } from "../core/node-host";
import { inboxSection, PLAN_CLEARED, type Unsent } from "../core/session-ledger";
import { cutPlan, INBOX_EMPTY } from "../core/wording";
import { spawnText } from "../core/delegates";
import { describe } from "../core/delegate-record";
import { debugTo, waitAtMost } from "../core/platform";
import { hostSettings } from "../core/settings";
import type { AgentHook } from "../core/agent-hook";
import type { AttentionDecision } from "../core/attention";
import { answerKataCommand, kataCommand, MAIN_ONLY } from "../core/session-status";
import { WORDING } from "./host-wording";
import { PLUGIN_VERSION } from "../core/version";
import { applyWrite, coerced, headingsOf, phasesOf, renamesOf, resultList, titlesOf, type HermesList, mergeOf, replacedBy } from "./todo";

// One sidecar serves one Hermes plugin instance (one profile home): every session of that Hermes process, lead or child. A lead is a root with its own core;
// its children's events run on that core's delegate cores. A root's events run in order, roots side by side, and its state is saved after each event so a restarted sidecar resumes it.

type Surface = "local" | "gateway" | "cron" | "kanban";
// `oneshot`: the session is a finite run (`hermes -z`, `chat -q`), which may end without a finalize.
// `waitMs`: how long the shim waits for this request's answer; an answer ready later is dropped, so it is not given.
export type Extra = { cwd: string; surface: Surface; oneshot?: boolean; waitMs?: number };
// `kataHooks`: Kata's own hermes hooks Hermes runs (installed and approved); `hookCwd`: the folder they run in, Hermes's own.
// `onStopBind`: called each time a child's stop starts a bind of the lead's session (a test counts them).
// `start`: a random id the Hermes process made as it began; a shim from a release before sends none.
// `onBeat`: given this process's beat refresh, which a timer also calls (a test calls it instead of waiting).
export type Init = { pid: number; start?: string; dataDir: string; options: Record<string, unknown>; kataHooks: KataHooks; hookCwd?: string; onStopBind?: () => void; onBeat?: (beat: () => void) => void };
type KataHooks = { contract: boolean; attention: boolean };
const NO_HOOKS: KataHooks = { contract: false, attention: false };
type Data = Record<string, unknown>;

// What a root saves beside the shared file-backed state: `compacted` (history compressed, so the next prompt repeats the contract), `ended` (the last event was its end, so the CLI's `/new` finalize-then-reset ends once),
// `lists` (each todo_list as Hermes last returned it, under "lead" or the child's subagent id), `ran` (a tool of the lead ran since its
// last prompt), `remind` (a reminder is due: its text is built by the prompt that carries it).
type Saved = FileState & { surface: Surface; compacted: boolean; ended: boolean; lists: Record<string, HermesList>; /** By subagent id, the start id of the Hermes process that runs it. */ runs?: Record<string, string>; ran?: true; remind?: true };
// One per session id while it has events, so all share one queue. An ended root leaves memory once nothing waits behind its end; loaded again, it has no core until the resuming prompt builds one in `files` (a halted core cannot run again).
// `cwd`: the lead's latest event's folder, where an end Hermes gives no folder for (the drain at exit) runs. `oneshot`: a finite run, so its exit ends the session. `stored`: false after a failed write.
type Root = { id: string; /** The lead's first prompt in this core said Hermes had no earlier turns in the session (`is_first_turn`): a session started here, not resumed. */ fresh?: boolean; files: FileCore; core: KataCore; started: Set<string>; stopBound: boolean; queue: Promise<unknown>; saved: Saved; cwd: string; oneshot: boolean; stored: boolean; hooks: KataHooks; /** The session file's time as this process last wrote it, and when another last did. */ wrote?: number; written?: number; /** A prompt's `stop` that is still running. */ reminding?: Promise<{ text?: string }> };
// `surface`: a child's lead's, as its start found it: a child's own events report its own context (no kanban card, no cron id).
// `at`: when it was written, for a route whose root left no file to age by (a session its surface setting leaves untracked).
type Route = { root: string; child?: string; surface?: Surface; at?: number };

// What a prompt may carry in all: Hermes spills a context past 10,000 characters to a file.
const PROMPT_BUDGET = 9_000;
// What the shim's wait leaves for the pipe: a prompt or a todo_list result ready after `waitMs` less this is dropped and marks nothing as told.
const REPLY_MARGIN_MS = 1_000;
// What a prompt's waits for the reminder and the plan leave for the reads that follow them.
const PROMPT_RESERVE_MS = 2_000;
const deadlineOf = (extra: Extra) => extra.waitMs === undefined ? Infinity : Date.now() + extra.waitMs - REPLY_MARGIN_MS;
// `pruneMs`: how long an ended session's file and routes outlive its last write (a background child outlives its lead's end and must still find it); `staleMs`: the same for a session that never ended (a crashed Hermes).
const DAY = 24 * 3_600_000;
const SIDECAR_LIMITS: Record<"drainMs" | "shutdownMs" | "pruneMs" | "staleMs" | "pruneEveryMs" | "beatMs" | "goneMs", number> = { drainMs: 5_000, shutdownMs: 10_000, pruneMs: 7 * DAY, staleMs: 30 * DAY, pruneEveryMs: DAY, beatMs: 30_000, goneMs: 5 * 60_000 };
// A payload field as text: Hermes sends ids, names and results as strings; anything else reads as none.
const str = (value: unknown) => typeof value === "string" ? value : "";
const block = (message: string) => ({ action: "block", message });
// The tools the shim sends in full (the sidecar reads their arguments and results) or asks about before they run, besides Kata's MCP tools; any other tool is reported by who ran it only. The hello reply tells the shim.
const FULL_RESULT_TOOLS = ["terminal", "delegate_task", "todo_list"] as const;
const CHECKED_TOOLS = ["todo_list", "delegate_task", "terminal", "write_file", "patch"] as const;
export const shimFacts = () => ({ mcp: MCP_TOOL_PATTERN, checked: CHECKED_TOOLS, full: FULL_RESULT_TOOLS });
const isChecked = (tool: string) => (CHECKED_TOOLS as readonly string[]).includes(tool);
const NAMESPACE = "hermes";
const EMPTY: HermesList = { items: [], revision: 0, titles: {} };

export function createSidecar(init: Init) {
	// Hermes's settings come from the profile's `plugins.entries.kata.settings` (sent by the Python shim at hello) and the environment Hermes was started with, whose KATA_HERMES_* variables win for that launch.
	const settings = hostSettings(NAMESPACE, { options: init.options, variable: name => process.env[name] });
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	const store = fileStore(init.dataDir);
	const roots = new Map<string, Root>();
	// A lead's delegate_task spawn between its pre_tool_call and its result, by root: the call's id and each task's text, which its
	// children's starts take their items from. Memory only: a sidecar that starts again holds no reservation.
	const spawns = new Map<string, { call: string; texts: string[] }>();
	// Routes live in routes.json, written whole only when the sidecar sweeps the folder, and in routes.jsonl, where each change is
	// appended as it happens: no change waits, and two Hermes processes on one profile append side by side.
	const routesFile = path.join(init.dataDir, "routes.json"), routesLog = path.join(init.dataDir, "routes.jsonl");
	// A log moved aside by a sweep that died before writing routes.json is read too.
	const folds = () => { try { return readdirSync(init.dataDir).filter(name => /^routes\.jsonl\..+\.fold$/.test(name)).map(name => path.join(init.dataDir, name)); } catch (error) { debug(error); return []; } };
	const routes: Record<string, Route> = Object.assign({ ...readJson(routesFile) }, ...folds().map(readLog), readLog(routesLog));
	// Routes written before they carried a time age from now; the first sweep writes them with it.
	let unstamped = false;
	for (const route of Object.values(routes)) if (route.at === undefined) { route.at = Date.now(); unstamped = true; }

	function readJson(file: string): any {
		try { return JSON.parse(readFileSync(file, "utf8")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); return undefined; }
	}
	// The routes a log holds, later lines winning. Each record starts its own line, so one cut short by a crash is skipped alone.
	function readLog(file: string): Record<string, Route> {
		let text = "";
		try { text = readFileSync(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); }
		const read: Record<string, Route> = {};
		for (const line of text.split("\n")) { try { if (line) Object.assign(read, JSON.parse(line)); } catch { /* a record cut short */ } }
		return read;
	}
	// What a root saved, read for a session that is not in memory: none when there is no file or it cannot be read (a read changes nothing).
	function stored(id: string): Saved | undefined {
		try { return store.loadSync<Saved>(id, { aside: false }).value; } catch (error) { debug(error); return undefined; }
	}
	const fileName = (id: string) => path.basename(store.fileOf(id));
	function saveRoutes(changed: Record<string, Route>) {
		try { appendFileSync(routesLog, `\n${JSON.stringify(changed)}`); } catch (error) { debug(error); }
	}

	// The sweep: drops the file of each session that ended and was not written for `pruneMs` (any session, for `staleMs`), with every route to it, and each route older than `pruneMs` whose session left no file;
	// then folds routes.jsonl into routes.json. A session in memory keeps both.
	let pruned = 0, pruning: Promise<void> | undefined;
		function prune(): Promise<void> {
		pruned = Date.now();
		return pruning ??= sweep(pruned).catch(debug).finally(() => { pruning = undefined; });
	}
	async function sweep(now: number) {
		const held = () => new Set([...roots.keys()].map(fileName)), gone = new Set<string>();
		const aged = async (name: string, age: number): Promise<boolean> => {
			if (name.includes(".corrupt-")) return age >= SIDECAR_LIMITS.staleMs;
			if (age < SIDECAR_LIMITS.pruneMs) return false;
			return age >= SIDECAR_LIMITS.staleMs || (await store.read(name).then(text => JSON.parse(text ?? "{}")?.ended === true, () => false));
		};
		for (const name of await store.prune({ now, keep: name => !name.endsWith(".json") && !name.includes(".corrupt-") || name === "routes.json", held: name => held().has(name), minAgeMs: SIDECAR_LIMITS.pruneMs, expired: aged }).catch(error => { debug(error); return [] as string[]; })) gone.add(name);
		// A killed process leaves its beat file. A process that slept may own an old one, so it is removed only once judged gone (see `beat`).
		try {
			for (const name of readdirSync(init.dataDir)) {
				const start = /^runner-(.*)\.beat$/.exec(name)?.[1];
				if (start !== undefined && start !== init.start && now - statSync(path.join(init.dataDir, name)).mtimeMs >= DAY) old.add(start);
			}
		} catch (error) { debug(error); }
		// From here on synchronous. The log is moved aside first: what another process appends meanwhile starts a new one.
		try { renameSync(routesLog, `${routesLog}.${process.pid}.fold`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); }
		// This sweep's own log, and those of processes that died mid-sweep; a live process folds its own.
		const logs = folds().filter(log => { const pid = Number(/\.(\d+)\.fold$/.exec(log)?.[1]); return pid === process.pid || !processAlive(pid); });
		const table: Record<string, Route> = Object.assign({ ...readJson(routesFile) }, ...logs.map(readLog), routes);
		const kept = held();
		let changed = logs.length > 0 || unstamped;
		for (const [key, route] of Object.entries(table)) {
			const name = fileName(route.root);
			// A session in memory, or a route written since the sweep began (a session it dropped, resumed meanwhile), stays.
			if (kept.has(name) || (route.at ?? now) > now) { routes[key] = route; continue; }
			if (gone.has(name) || (now - (route.at ?? now) >= SIDECAR_LIMITS.pruneMs && !existsSync(path.join(init.dataDir, name)))) {
				delete table[key];
				delete routes[key];
				changed = true;
			} else routes[key] = route;
		}
		try {
			if (changed) store.writeSync("routes.json", JSON.stringify(table));
			unstamped = false;
			// A crash before this leaves the folded logs to be read again, so routes this sweep dropped come back until a later sweep drops them.
			for (const log of logs) { try { unlinkSync(log); } catch (error) { debug(error); } }
		} catch (error) { debug(error); }
	}
	void prune();
	function save(root: Root) {
		// A run that is over needs no runner.
		for (const id of Object.keys(root.saved.runs ?? {})) {
			const record = root.files?.records.get(id);
			if (root.files && (!record || describe(record).ended)) delete root.saved.runs![id];
		}
		seeWrite(root);
		try { store.saveSync(root.id, root.files ? root.files.capture() : root.saved); root.stored = true; root.wrote = writtenAt(root.id); } catch (error) { debug(error); root.stored = false; }
	}

	function writtenAt(id: string): number | undefined {
		try { return statSync(path.join(init.dataDir, fileName(id))).mtimeMs; }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); return undefined; }
	}

	// Takes note of a write of the session's file that was not this process's, before it is read over or written over.
	function seeWrite(root: Root) {
		const at = writtenAt(root.id);
		if (at !== undefined && at !== root.wrote) root.written = Math.max(at, root.written ?? 0);
	}

	const routeOf = (session: unknown, task?: unknown): Route => routes[str(session)] ?? routes[str(task)] ?? { root: str(session) };

	// A session of a surface its setting leaves untracked: every event of it and of its children does nothing, and nothing is saved.
	// The surface is the lead's, as its first event found it.
	const surfaceOf = (route: Route, extra: Extra): Surface => roots.get(route.root)?.saved.surface ?? stored(route.root)?.surface ?? route.surface ?? extra.surface;
	function off(route: Route, extra: Extra): boolean {
		const surface = surfaceOf(route, extra);
		return (surface === "cron" || surface === "gateway" || surface === "kanban") && !settings.on(surface);
	}
	// A kanban worker's session plans nothing of its own: without a KATA_REF its todo_list and delegate_task are left to Hermes, and its
	// children run untracked. Its contract, inbox and shell attribution stay.
	const unplanned = (root: Root) => root.saved.surface === "kanban" && !process.env.KATA_REF;

	// Whether Kata's hermes harness can write session attention (`agent-hook status`): read once it answers, a failed read retried by the next session. Undefined when it can; otherwise why not, for `/kata status`.
	let capability: Promise<AgentHook | undefined> | undefined;
	const capable = (root: Root, cwd: string) => capability ??= root.core.session.agentHooks(ctxOf(root, cwd), NAMESPACE).then(hooks => {
		if (hooks.writes === undefined) capability = undefined;
		return hooks.writes === undefined ? hooks.contract : hooks.writes ? undefined : { kind: "unknown" as const, reason: "this Kata's hermes harness writes no session attention" };
	});
	// The plugin writes a lead's attention unless Kata's own attention hooks are installed and approved; those end KATA_REF's only at Hermes's finalize, which cron and one-shot runs never fire, so there the plugin writes it too.
	async function attentionOf(root: Root, cwd: string): Promise<AttentionDecision> {
		if (root.saved.surface === "kanban") return { read: { kind: "unknown", reason: "a kanban worker's attention is its board's" } };
		const missing = await capable(root, cwd);
		if (missing) return { read: missing };
		return { harness: NAMESPACE, ...root.hooks.attention && !root.oneshot && root.saved.surface !== "cron" ? { hookOwnsRef: true } : {} };
	}

	// Whether the session ended: its events go nowhere, save the lead's next prompt, which resumes it.
	const ended = (id: string) => roots.get(id)?.saved.ended ?? stored(id)?.ended === true;

	function rootOf(id: string, extra: Extra): Root {
		const known = roots.get(id);
		if (known) { known.oneshot = extra.oneshot === true; return known; }
		const kept = stored(id);
		const saved: Saved = { entries: kept?.entries ?? [], delegates: kept?.delegates ?? [], ...(kept?.ledger ? { ledger: kept.ledger } : {}), ...(kept?.owed ? { owed: kept.owed } : {}), surface: kept?.surface ?? extra.surface, compacted: kept?.compacted ?? false, ended: kept?.ended === true, lists: kept?.lists ?? {}, ...(kept?.runs ? { runs: kept.runs } : {}), ...(kept?.ran ? { ran: kept.ran } : {}), ...(kept?.remind ? { remind: kept.remind } : {}) };
		const root = { id, queue: Promise.resolve(), saved, cwd: extra.cwd, oneshot: extra.oneshot === true, stored: kept !== undefined, hooks: NO_HOOKS } as Root;
		// An ended session gets its core only if a prompt resumes it.
		if (!saved.ended) build(root);
		roots.set(id, root);
		return root;
	}

	// The root's core, from what it saved: when a live session's root loads, and when a prompt resumes an ended one.
	function build(root: Root) {
		const files = fileCore({
			state: root.saved,
			save: async () => {},
			settings,
			platform: { ...nodePlatform, pid: init.pid },
			host: { detached: (file, args, options) => spawnDetached(file, args, options, debug) },
			options: { pluginVersion: PLUGIN_VERSION, mirror: true, wholeList: true, wording: WORDING, closeParent: "shutdown" },
		});
		Object.assign(root, { files, core: files.root, started: new Set(), stopBound: false, fresh: undefined });
		freeGone(root);
	}

	// Hermes runs its subagents in its own process. Each process's sidecar writes the time into a file of its own while it lives, and removes it as
	// Hermes exits. A run whose process left no file is gone with it. A file older than `goneMs` is judged only once this process has refreshed
	// its own since first seeing it so: after a sleep or a clock change the other has had the same time to refresh. While this process cannot
	// write its own, it judges nobody.
	const beatOf = (start: string) => path.join(init.dataDir, `runner-${start.replace(/[^\w-]/g, "_")}.beat`);
	let ownBeats = 0, canBeat = false;
	// Processes whose file the sweep found older than a day.
	const old = new Set<string>();
	const staleSeen = new Map<string, { seen: string; after: number }>();
	function beat() {
		try {
			mkdirSync(init.dataDir, { recursive: true });
			writeFileSync(beatOf(init.start!), String(Date.now()));
			ownBeats++;
			canBeat = true;
		} catch (error) { canBeat = false; debug(error); return; }
		for (const start of old) {
			if (beating(start)) continue;
			old.delete(start);
			try { rmSync(beatOf(start), { force: true }); } catch (error) { debug(error); }
		}
	}
	function beating(start: string): boolean {
		let seen: string, age: number;
		try {
			const { mtimeMs } = statSync(beatOf(start));
			age = Date.now() - mtimeMs;
			seen = `${mtimeMs} ${readFileSync(beatOf(start), "utf8")}`;
		} catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
		if (age < SIDECAR_LIMITS.goneMs) return true;
		const first = staleSeen.get(start);
		if (first?.seen !== seen) { staleSeen.set(start, { seen, after: ownBeats }); return true; }
		return ownBeats <= first.after;
	}
	let beats: ReturnType<typeof setInterval> | undefined;
	if (init.start) {
		beat();
		beats = setInterval(beat, SIDECAR_LIMITS.beatMs);
		beats.unref();
		init.onBeat?.(beat);
	}
	function freeGone(root: Root): boolean {
		// A shim from a release before names no process: nothing can be told apart, so nothing is freed.
		if (!init.start || !canBeat) return false;
		let lost = false;
		seeWrite(root);
		// A release before saved no runner, and its process may still run: its runs are gone once none but this process has written the session for `goneMs`.
		const quiet = Date.now() - (root.written ?? 0) >= SIDECAR_LIMITS.goneMs;
		root.core.delegates.loseRuns(id => {
			const start = root.saved.runs?.[id], gone = start ? start !== init.start && !beating(start) : quiet;
			lost ||= gone;
			return gone;
		});
		return lost;
	}
	// A child's event reached this process, so it runs here.
	const runsHere = (root: Root, child: string) => { if (init.start) (root.saved.runs ??= {})[child] = init.start; };

	const ctxOf = (root: Root, cwd: string, child?: string): HostContext => root.files.contextOf({ cwd, id: child ?? root.id, ...(child ? { delegate: child } : {}) });

	// Kata's hooks read their workspace from the folder Hermes runs them in, Hermes's own, not the session's: Hermes 1.0.2 and 1.1.2 run every
	// CLI and one-shot session in a gateway started in its own folder, usually outside any workspace. There the contract hook gives no
	// contract, and the attention hooks resolve only a KATA_REF that names its project.
	const hooksRead: Promise<KataHooks> = (init.hookCwd ? findKataToml(nodePlatform, init.hookCwd).then(found => !!found, () => false) : Promise.resolve(false))
		.then(inWorkspace => ({ contract: init.kataHooks.contract && inWorkspace, attention: init.kataHooks.attention && (inWorkspace || /#/.test(process.env.KATA_REF ?? "")) }));

	async function begin(root: Root, cwd: string, child?: string) {
		const ctx = ctxOf(root, cwd, child), core = child ? root.core.delegate(child) : root.core;
		if (!child) root.hooks = await hooksRead;
		const key = child ?? root.id;
		if (!root.started.has(key)) {
			root.started.add(key);
			await core.session.start(ctx, child ? { wait: LIMITS.fileStartWaitHermesMs } : { wait: LIMITS.fileStartWaitHermesMs, attention: attentionOf(root, cwd), ...root.fresh === undefined ? {} : { resumed: !root.fresh } }).catch(debug);
		}
		return { ctx, core };
	}

	// Runs `fn` after the root's earlier events, then saves the root. An event whose session has ended by its turn does nothing; with `resume` (the lead's own prompt), it takes the session up again instead.
	// `late`: the event of a child's stop; read at its turn in the queue, a session that has ended by then (not before: an end or a prompt may be queued ahead of it) gets a core of its own for the event and stays ended.
	// `fn` is told so (`carried`).
	function queued<T>(root: Root, fn: (carried: boolean) => Promise<T>, resume = false, late = false): Promise<T | null> {
		const run = async (): Promise<T | null> => {
			try {
				let carried = false;
				if (root.saved.ended) {
					// An end that never reached the root's file is saved again by every event that comes after it.
					if (!resume && !late) { if (!root.stored) save(root); return null; }
					build(root);
					if (resume) root.saved.ended = false; else carried = true;
				}
				try { return await fn(carried); }
				finally { await root.files.log.flush(); save(root); }
			} finally {
				if (root.stored && root.saved.ended && root.queue === tail && roots.get(root.id) === root) roots.delete(root.id);
			}
		};
		const result = root.queue.then(run, run);
		const tail = root.queue = result.catch(() => undefined);
		return result;
	}

	// The prompt's context, its parts marked as told; none when the answer comes too late for the shim, which has gone on without it.
	function given(sent: Unsent, deadline: number): { context: string } | null {
		if (Date.now() > deadline) return null;
		// Run with nothing to send too: a mark may only record the address what is held is of.
		sent.mark();
		return sent.text ? { context: sent.text } : null;
	}

	async function prompt(root: Root, data: Data, extra: Extra, deadline: number, child?: string, request?: string): Promise<unknown> {
		// The first prompt answers what an earlier event (a `/kata` command, a turn end) could not: a session Hermes has no earlier turns of started here.
		const first = !child && !root.started.has(root.id), late = !child && !first && root.fresh === undefined;
		if (first || late) root.fresh = data.is_first_turn === true;
		const { ctx, core } = await begin(root, extra.cwd, child);
		if (late && root.fresh) await core.session.fresh(ctx).catch(debug);
		const { ledger } = core.session;
		if (child) {
			runsHere(root, child);
			await root.core.delegates.woken(child);
			const { sections } = await core.session.beforePrompt(ctx, { contract: false, inbox: true });
			const answer = given(ledger.unsent(child, [{ name: "assignment", text: sections.assignment }, inboxSection(sections)], PROMPT_BUDGET), deadline);
			// The withdrawal this prompt carried is not repeated on a tool result.
			if (answer?.context.includes(INBOX_EMPTY)) core.tools.delivered(ctx, "");
			return answer;
		}
		release(root);
		// A Hermes process that went after this root was loaded leaves its runs to this prompt.
		if (freeGone(root)) await core.session.settle(ctx).catch(debug);
		delete root.saved.ran;
		const wait = () => Math.max(0, Math.min(LIMITS.sessionReadyMs, deadline - Date.now() - PROMPT_RESERVE_MS));
		// A `stop` an earlier prompt gave up on counts its reminder when it ends: it ends before this prompt counts anew, or this one asks for none.
		if (root.reminding) await waitAtMost(root.reminding, wait(), debug, nodePlatform);
		const busy = !!root.reminding;
		core.session.input(request);
		// Both read the plan from Kata again, so what was closed between turns is neither shown as open nor asked for.
		// Boxed: a `stop` that found nothing to remind of is told apart from one that did not answer in time.
		const asked = root.saved.remind && !unplanned(root);
		if (asked && !busy) root.reminding = core.session.stop(ctx, []).then(text => ({ text })).finally(() => { root.reminding = undefined; });
		const stopped = asked && !busy ? await waitAtMost(root.reminding!, wait(), debug, nodePlatform) : undefined;
		const reminder = stopped?.text;
		// Nothing to remind of in a plan that was read: none stays due.
		// A `stop` that ran out of time leaves none for a second read: the answer would come too late for the shim.
		if (!reminder && (stopped || !asked) && await waitAtMost(core.session.refreshPlan(ctx), wait(), debug, nodePlatform) && stopped) delete root.saved.remind;
		const { sections } = await core.session.beforePrompt(ctx, { contract: !root.hooks.contract || root.saved.compacted, inbox: true });
		// The startup check reports through `ui.notify`, which owes the line to this prompt.
		await core.session.startupNotice(ctx, {}).catch(debug);
		const view = await core.todo.view(ctx);
		// Reading the lines uses them up, so they wait with the owed notices until an answer carries them.
		if (view) root.files.owed.owe(view, undefined, true);
		const owed = root.files.owed.due();
		// A notice that did not go (the budget left it out, or the answer came too late) waits for the next prompt.
		const answer = given(ledger.unsent(root.id, [
			...owed.lines,
			{ text: reminder ?? "", mark: () => { delete root.saved.remind; } },
			{ name: "contract", text: sections.contract },
			{ name: "rules", text: unplanned(root) ? undefined : sections.todoRules },
			inboxSection(sections),
			{ name: "plan", text: sections.plan, cleared: PLAN_CLEARED, cut: (text, limit) => cutPlan(text, limit, WORDING) },
		], PROMPT_BUDGET), deadline);
		// After a compaction the contract stays due until Kata's own text has gone, not the stub for a failed read.
		if (answer && !sections.contractStub && ledger.holds(root.id, "contract")) root.saved.compacted = false;
		if (answer?.context.includes(INBOX_EMPTY)) core.tools.delivered(ctx, "");
		return answer;
	}

	// A tool ran: the inbox line owed to this session (no Kata call), which the shim adds to the tool's result, and Kata commands
	// the shell or Kata's MCP tools ran.
	function toolResult(data: Data, extra: Extra): Promise<unknown> | string | null {
		const route = routeOf(data.session_id, data.task_id), root = roots.get(route.root);
		if (!root || root.saved.ended) return null;
		if (data.tool_name === "todo_list") {
			const deadline = deadlineOf(extra);
			return queued(root, () => todoResult(root, data, extra, deadline, route.child));
		}
		// The call is over: what its spawns reserved and no child took is free again, after the children's starts queued before it.
		if (data.tool_name === "delegate_task" && !route.child) void queued(root, async () => release(root)).catch(debug);
		if (!route.child) root.cwd = extra.cwd;
		const tool = str(data.tool_name), args = (data.args ?? {}) as Record<string, unknown>;
		let event: Parameters<KataCore["tools"]["result"]>[1] | undefined;
		if (tool === "terminal" && typeof args.command === "string") {
			let output: unknown = data.result, exitCode: number | null = null;
			try { const parsed = JSON.parse(str(data.result)); output = parsed.output; exitCode = typeof parsed.exit_code === "number" ? parsed.exit_code : null; } catch { /* not JSON: no exit code */ }
			// Only the call's own folder: the terminal may have left the session's (the core reads that one from the context where it needs it).
			event = { shell: { command: args.command, cwd: str(args.workdir) }, content: output, details: { exitCode } };
		// Hermes reports an `isError` MCP result as `status: "error"`, with the server's text under `error` in the result.
		} else if (mcpVerb(tool)) event = { mcp: tool, input: args, content: data.result, isError: data.status === "error" };
		// Any other tool is still work done in the turn, which a stop reminder waits for.
		else event = {};
		// The core is picked where the job runs: an end and a resume queued ahead of it swap `root.core`, and a result learned into the discarded one would be lost.
		const pick = () => ({ ctx: ctxOf(root, extra.cwd, route.child), core: route.child ? root.core.delegate(route.child) : root.core });
		const learned = queued(root, async () => {
			const { ctx, core } = pick();
			if (!route.child) root.saved.ran = true;
			if (event && "mcp" in event) root.core.mcp.learn(tool, event, route.child ? { ctx, delegate: route.child } : undefined);
			await core.tools.result(ctx, event);
		}).catch(debug);
		// `appends: false`: the shim cannot add text to this result (it is not text), so the inbox line waits for another.
		if (data.appends === false) return null;
		// The result's own learning comes first, so a note it owes (a close that cites a test no one saw the session run) rides this result; a slow Kata call leaves it for the next.
		return waitAtMost(learned, LIMITS.boundMs, debug, nodePlatform).then(async () => {
			const { ctx, core } = pick();
			// What a claim did to the plan comes with the claim's own result.
			const claim = route.child ? undefined : await core.tools.keptClaim(ctx, deadlineOf(extra));
			// The inbox this result carries is told: the next prompt's inbox section repeats it only once it changed.
			return [core.tools.inbox(ctx, route.child ?? root.id), claim].filter(Boolean).join("\n\n") || null;
		});
	}

	// A todo_list result: the list Hermes keeps now goes to Kata (a title changed under its id renames its issue), and the result gets the plan and what the mirror did, marked as told only when the shim still waits.
	async function todoResult(root: Root, data: Data, extra: Extra, deadline: number, child?: string): Promise<string | null> {
		const { ctx, core } = await begin(root, extra.cwd, child);
		const parsed = resultList(data.result), key = child ?? "lead", list = root.saved.lists[key] ?? EMPTY;
		await core.tools.result(ctx, {});
		if (!child) root.saved.ran = true;
		let added: string[] = [];
		// A read, or the same result again, changes nothing. A lower revision is Hermes's store starting over (a restored session): it is mirrored.
		if (parsed && !unplanned(root) && !(parsed.revision === list.revision && JSON.stringify(parsed.items) === JSON.stringify(list.items))) {
			const titles = titlesOf(parsed.items, list.items, list.titles, list.retired);
			const headings = headingsOf(parsed.items, list.headings ?? headingsOf(list.items)), phases = phasesOf(parsed.items, titles, headings);
			const tickets = await core.todo.ticketRefs(ctx, [...Object.values(list.titles), ...Object.values(titles)]);
			const renames = renamesOf(list.titles, titles, mergeOf(isRecord(data.args) ? data.args : {}), tickets, list.retired);
			const replaced = replacedBy(list.titles, titles, renames, tickets);
			root.saved.lists[key] = { items: parsed.items, revision: parsed.revision, titles, headings, retired: { ...list.retired, ...Object.fromEntries(renames.map(rename => [rename.from, rename.id])) } };
			await core.todo.mirror(ctx, phases, { renames: [...renames, ...replaced.map(from => ({ from }))] });
			// A child's result waits for its own pass; the lead's waits for the plan that pass leaves.
			const { notice, plan } = await core.todo.result(ctx, phases, child ? { applies: true } : { plan: true });
			// Too late for this result: what the mirror did is owed to the lead's next prompt. A child has no such prompt section, so its lines are lost.
			if (Date.now() > deadline) { if (notice && !child) root.files.owed.owe(notice, undefined, true); return null; }
			// The result carries the plan: the next prompt need not.
			if (plan) core.session.ledger.mark(root.id, "plan", plan);
			added = [notice, plan].filter((part): part is string => !!part);
		}
		if (Date.now() > deadline) return null;
		const inbox = data.appends === false ? undefined : core.tools.inbox(ctx, child ?? root.id);
		return [...added, inbox].filter(Boolean).join("\n\n") || null;
	}

	async function preTool(root: Root, data: Data, extra: Extra, child?: string): Promise<unknown> {
		const { ctx, core } = await begin(root, extra.cwd, child);
		// A child running again after its stop (answered after a question) takes its record back.
		if (child) { runsHere(root, child); await root.core.delegates.retryAssignment(child); }
		const tool = str(data.tool_name), args = isRecord(data.args) ? data.args : {};
		if (!isChecked(tool) && !mcpVerb(tool)) return null;
		switch (tool) {
			case "todo_list": return unplanned(root) ? null : todoGate(root, ctx, core, args, child);
			case "delegate_task": return child || unplanned(root) ? null : spawnGate(root, ctx, core, data, args);
			case "terminal": {
				const command = str(args.command);
				if (!command) return null;
				const cwd = str(args.workdir) || extra.cwd;
				const refused = await core.tools.refGuard(ctx, { shell: { command, cwd } });
				if (refused) return block(refused);
				// The transcript Hermes keeps for the session is under its current id (a compaction may have rotated it).
				const session = str(data.session_id) || root.id;
				try {
					const routed = await core.shell.route(ctx, command, { cwd, session, ...(child ? { delegate: child, lead: root.id } : {}) });
					return routed === command ? null : { action: "modify", args: { command: routed } };
				} catch (error) { return block(error instanceof Error ? error.message : String(error)); }
			}
			case "write_file": {
				const refused = await core.tools.refGuard(ctx, { changes: [{ file: str(args.path), text: str(args.content) }] });
				return refused ? block(refused) : null;
			}
			case "patch": {
				// Hermes's patch takes a V4A body (`patch`) or one replacement (`old_string`, `new_string`).
				const call: GuardCall = typeof args.patch === "string" ? { changes: [{ patch: args.patch }] } : { changes: [{ file: str(args.path), text: str(args.new_string), old: str(args.old_string) }] };
				const refused = await core.tools.refGuard(ctx, call);
				return refused ? block(refused) : null;
			}
			default: {
				// A child's Kata MCP call goes under its teammate.
				if (!child || !mcpVerb(tool)) return null;
				const routed = root.core.mcp.route(ctx, tool, args, { delegate: child, lead: root.id });
				if (routed && "refused" in routed) return block(routed.refused);
				return routed ? { action: "modify", args: { teammate: routed.input.teammate } } : null;
			}
		}
	}

	// Frees a lead's spawn reservation: at the call's result, and at the lead's next turn or turn end, by when Hermes decided a call it never answered.
	function release(root: Root) {
		root.core.delegates.releaseAll();
		spawns.delete(root.id);
	}

	// A todo_list write, checked as the core checks a native list, by Kata's rules. A title changed under its id
	// is checked under the title Kata still has, as the mirror renames the issue before it compares the lists.
	async function todoGate(root: Root, ctx: HostContext, core: KataCore, args: Record<string, unknown>, child?: string): Promise<unknown> {
		const list = root.saved.lists[child ?? "lead"] ?? EMPTY;
		const next = applyWrite(list.items, args);
		if (!next) return null;
		const titles = titlesOf(next, list.items, list.titles, list.retired);
		const tickets = await core.todo.ticketRefs(ctx, [...Object.values(list.titles), ...Object.values(titles)]);
		const renames = renamesOf(list.titles, titles, mergeOf(args), tickets, list.retired);
		// Items that took another's id: a refusal that names the old title says how to do what was meant.
		const taken = Object.entries(titles).flatMap(([id, to]) => id !== "?" && Object.hasOwn(list.titles, id) && list.titles[id] !== to && !renames.some(rename => rename.id === id) && !Object.values(titles).includes(list.titles[id]) ? [{ from: list.titles[id], to }] : []);
		for (const { from, to } of renames) for (const id of Object.keys(titles)) if (titles[id] === to) titles[id] = from;
		const headings = list.headings ?? headingsOf(list.items);
		const previous = phasesOf(list.items, list.titles, headings), upcoming = phasesOf(next, titles, headingsOf(next, headings));
		// An open item that gets subtasks would become a heading, and its issue would close.
		const headed = next.find(item => item.status !== "completed" && item.status !== "cancelled" && next.some(other => other.parent === item.id) && !Object.hasOwn(headings, item.id) && list.items.some(old => old.id === item.id));
		if (headed) return block(`"${list.titles[headed.id] ?? headed.content}" is an open task: an item other items name as parent is a phase heading, and its issue would close. Put the subtasks under a new heading item, or complete or cancel it first.`);
		const refusal = await core.todo.listRefusal(ctx, previous, upcoming);
		if (!refusal) return null;
		const how = taken.flatMap(({ from, to }) => tickets.has(from) || !refusal.includes(`"${from}"`) ? []
			: tickets.has(to) ? [`"${from}" has its own issue, so its id cannot take a ticket. Keep it, or mark it cancelled (closes as wontfix) and add "${to}" under a new id.`]
			: [`To reword "${from}", write it under its id with merge: true.`]);
		return block([refusal, ...how].join("\n"));
	}

	// A lead's delegate_task spawn: refused when core refuses it (a task another session holds), else its tasks are reserved for its
	// children until the call's result.
	async function spawnGate(root: Root, ctx: HostContext, core: KataCore, data: Data, args: Record<string, unknown>): Promise<unknown> {
		if ((str(args.action) || "spawn") !== "spawn") return null;
		const part = (task: unknown) => isRecord(task) ? spawnText({ prompt: str(task.goal), context: str(task.context) }) : "";
		// Hermes takes `tasks` as JSON text too, and an empty `tasks` beside a `goal` as the single-goal form.
		const tasks = coerced(args.tasks, "array");
		const texts = Array.isArray(tasks) && tasks.length ? tasks.map(part) : [part(args)];
		if (!texts.some(Boolean)) return null;
		await core.tools.call(ctx, { startsChild: true });
		core.delegates.releaseAll();
		spawns.delete(root.id);
		const call = str(data.tool_call_id) || randomUUID();
		const refusal = await core.delegates.reserve(texts, call);
		if (refusal) return block(refusal);
		spawns.set(root.id, { call, texts });
		return null;
	}

	async function turnEnd(root: Root, data: Data, extra: Extra) {
		release(root);
		const { ctx, core } = await begin(root, extra.cwd);
		// A cron run is one turn of a session Hermes never finalizes: its end is the session's.
		if (root.saved.surface === "cron") return shutdown(root, extra.cwd);
		if (!data.completed || data.interrupted) { await core.session.settle(ctx); return; }
		const reminder = await core.session.stop(ctx, [{ role: "assistant", content: str(data.assistant_response) }]);
		// Only that it is due is kept: the next prompt builds the text from Kata as it is then.
		if (reminder && root.saved.ran) root.saved.remind = true;
	}

	// The session is over: its Kata work settles and its automatic parent closes. Once only: a second end queued behind the first finds it ended.
	async function shutdown(root: Root, cwd: string) {
		if (root.saved.ended) return;
		// A report an untracked child left for the lead's plan parent is posted now: the lead has no later event to bind for it.
		if (root.core.delegates.cleanupPending()) await bindLead(root, cwd);
		await root.core.session.shutdown(ctxOf(root, cwd), { kind: "end" });
		root.core.session.halt();
		root.saved.ended = true;
		if (Date.now() - pruned >= SIDECAR_LIMITS.pruneEveryMs) void prune();
	}

	// A child of a lead started: its events route to the lead's root from here on.
	function childStart(data: Data, extra: Extra) {
		// A grandchild's start reports its parent child's context: the surface is the one that child's route keeps.
		const parent = routeOf(data.parent_session_id), rootId = parent.root;
		if (ended(rootId)) return Promise.resolve();
		const id = str(data.child_subagent_id);
		const lead: Route = { root: rootId, child: id, surface: surfaceOf(parent, extra), at: Date.now() };
		routes[str(data.child_session_id)] = routes[id] = lead;
		saveRoutes({ [str(data.child_session_id)]: lead, [id]: lead });
		if (off(lead, extra)) return Promise.resolve();
		const root = rootOf(rootId, extra);
		return queued(root, async () => {
			runsHere(root, id);
			if (root.files.records.has(id)) return;
			// Hermes names a child by its subagent id, `sa-<task index>-<hex>`. A lead's spawn reserved its tasks; a child's own children run untracked.
			// Read here, in the queue: the spawn's check came before this start and its call's result, which releases it, after.
			const index = Number(/^sa-(\d+)-/.exec(id)?.[1] ?? 0);
			const spawn = data.parent_subagent_id || unplanned(root) ? undefined : spawns.get(root.id);
			await root.core.delegates.start({ id, sessionId: str(data.child_session_id), leadSessionId: root.id, text: spawn?.texts[index] ?? str(data.child_goal), index, ...spawn ? { call: spawn.call } : { untracked: true } });
		});
	}

	// Binds the lead's session for a report an untracked child left waiting (a child's stop, or the lead's end): bounded, once per core.
	// `stopBound`: an earlier bind already read the plan in this core and drained the replay (read in the queue, so a second child stopping at once waits for the first's bind and skips its own). A bind that leaves a report waiting (it failed, or runs past the wait) leaves it unset, so the next one tries again. It is not `started`: the lead's own first event still starts its session.
	async function bindLead(root: Root, cwd: string) {
		// Only a root the lead has not started in this sidecar, and not through `begin`: a bind that fails here must not use up the lead's own start, which its next event still makes.
		if (root.started.has(root.id) || root.stopBound) return;
		root.hooks = await hooksRead;
		init.onStopBind?.();
		const core = root.core;
		const lead = await core.session.start(ctxOf(root, cwd), { wait: LIMITS.fileStartWaitHermesMs, attention: attentionOf(root, cwd) }).catch(debug);
		// A core built again meanwhile (the session ended and resumed) is not the one this bind served.
		if (lead?.settled && root.core === core) root.stopBound = true;
	}

	function childStop(data: Data, extra: Extra) {
		const route = routes[str(data.child_session_id)];
		if (!route?.child || off(route, extra)) return Promise.resolve();
		const root = rootOf(route.root, extra), id = route.child;
		return queued(root, async carried => {
			if (!root.files.records.has(id)) return;
			const summary = str(data.child_summary);
			const status = str(data.child_status);
			const exit: { outcome: "completed" | "aborted" | "failed"; report: string; synthetic?: true; reason?: string } = status === "completed" ? { outcome: "completed", report: summary }
				: status === "interrupted" ? { outcome: "aborted", report: summary }
				: { outcome: "failed", report: summary, synthetic: true, reason: `the child ended with status ${status}` };
			// A sidecar restarted since the lead's last event (its root not started yet) has not seen the lead's context: an untracked child's report that needs the plan parent finds none, so its exit is recorded first, as on a stop that finds no parent (the report waits), and then the lead's session binds, whose drain posts the report once the plan is read. A bind that fails leaves the report waiting for the lead's next event, which binds again (this start is not the lead's own); one that runs past the wait goes on in the sidecar and posts the report when it ends. No settle is applied after it.
			const binds = root.core.delegates.reportsOnParent(id, summary, exit.outcome === "failed");
			await root.core.delegates.exit(id, exit);
			if (binds) await bindLead(root, extra.cwd);
			// The lead's session had ended: this core only carried the report, so the session ends again with it.
			if (carried) { await root.core.session.shutdown(ctxOf(root, extra.cwd), { kind: "end" }); root.core.session.halt(); }
		}, false, true);
	}

	async function command(data: Data, extra: Extra): Promise<string> {
		const route = routeOf(data.session_id);
		if (!route.root || route.child) return MAIN_ONLY;
		const over = "This session's Kata work has ended; its next prompt resumes it.";
		if (off(route, extra)) return "Kata tracking is off for this kind of session (the cron, gateway or kanban setting).";
		if (ended(route.root)) return over;
		const root = rootOf(route.root, extra);
		const answer = await queued(root, () => answerKataCommand(async () => {
			const { ctx, core } = await begin(root, extra.cwd);
			const args = str(data.args).trim();
			return kataCommand(core.session, ctx, args, { attention: true, harness: NAMESPACE, context: !root.hooks.contract, host: "hermes" });
		}));
		if (answer?.error !== undefined) debug(answer.error);
		return answer?.text ?? over;
	}

	return {
		async handle(type: string, data: Data, extra: Extra): Promise<unknown> {
			switch (type) {
				case "pre_llm_call": {
					const route = routeOf(data.session_id, data.task_id);
					// A child still running after its lead's session ended (a background delegation outlives `/new`) is left alone.
					if ((route.child && ended(route.root)) || off(route, extra)) return null;
					const root = rootOf(route.root, extra), deadline = deadlineOf(extra);
					if (!route.child) root.cwd = extra.cwd;
					// The lead's own prompt resumes a session that ended.
					return queued(root, () => prompt(root, data, extra, deadline, route.child, typeof data.user_message === "string" ? data.user_message : undefined), !route.child);
				}
				case "transform_tool_result": return toolResult(data, extra);
				case "pre_tool_call": {
					const route = routeOf(data.session_id, data.task_id);
					if (ended(route.root) || off(route, extra)) return null;
					const root = rootOf(route.root, extra);
					return queued(root, () => preTool(root, data, extra, route.child));
				}
				case "on_session_end": {
					const route = routeOf(data.session_id, data.task_id);
					if (route.child || ended(route.root) || off(route, extra)) return null;
					const root = rootOf(route.root, extra);
					root.cwd = extra.cwd;
					await queued(root, () => turnEnd(root, data, extra));
					return null;
				}
				case "on_session_finalize": case "on_session_reset": {
					// A compaction may have renamed the session: its end names the new id, which routes to the root.
					const route = routeOf(str(data.old_session_id) || str(data.session_id));
					// A session that never ran here is not loaded just to be ended.
					if (!route.root || route.child || (!roots.has(route.root) && (stored(route.root)?.ended ?? true))) return null;
					const root = rootOf(route.root, extra);
					await queued(root, () => shutdown(root, extra.cwd));
					return null;
				}
				case "post_compaction": {
					const old = str(data.old_session_id);
					// A cron lead's new id keeps the cron surface: it has no `cron_` prefix (the shim reports the old id's surface here). Only cron
					// comes from the id; a gateway's `/compress` runs outside a turn and reports `local`, and its later turns report `gateway` again.
					if (old) {
						const surface = routes[old] ? undefined : surfaceOf({ root: old }, extra);
						const route = routes[str(data.session_id)] = routes[old] ?? { root: old, ...surface === "cron" ? { surface } : {}, at: Date.now() };
						saveRoutes({ [str(data.session_id)]: route });
					}
					// The compacted history no longer holds what the session was told, the contract included. A session that never ran here has nothing to repeat: no root is made for it.
					const route = routeOf(data.session_id);
					if (ended(route.root) || off(route, extra) || (!roots.has(route.root) && !stored(route.root))) return null;
					const root = rootOf(route.root, extra);
					return queued(root, async () => {
						if (!route.child) root.saved.compacted = true;
						root.core.session.ledger.forget(route.child ?? root.id);
						return null;
					});
				}
				case "subagent_start": await childStart(data, extra); return null;
				case "subagent_stop": await childStop(data, extra); return null;
				case "command": return command(data, extra);
				default: return null;
			}
		},
		// stdin closed: Hermes is exiting. The queued Kata work finishes (bounded) and every root is saved. A finite run's session ends
		// here, as Hermes finalizes none for `-z`; any other session may be resumed, so it stays as it is.
		async drain(): Promise<void> {
			// An ended root is saved again only when its end never reached its file.
			await Promise.all([...roots.values()].filter(root => !root.saved.ended || !root.stored).map(async root => {
				if (!root.saved.ended) await waitAtMost(root.queue.then(() => root.oneshot ? shutdown(root, root.cwd) : root.core.tools.idle(SIDECAR_LIMITS.drainMs)), root.oneshot ? SIDECAR_LIMITS.shutdownMs : SIDECAR_LIMITS.drainMs, debug, nodePlatform);
				await root.files.log.flush();
				save(root);
			}));
			// Removed last: until then another process must not take these runs for gone.
			if (beats) {
				clearInterval(beats);
				beats = undefined;
				try { rmSync(beatOf(init.start!), { force: true }); } catch (error) { debug(error); }
			}
		},
	};
}

export type Sidecar = ReturnType<typeof createSidecar>;
