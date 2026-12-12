import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createKataCore, type KataCore } from "../core/kata-core";
import { randomUUID } from "node:crypto";
import { FINAL, recordStore, teammateFor, type DelegateRecord } from "../core/delegates";
import { entryLog, hostContext } from "../core/host-session";
import type { HostContext, SavedEntry } from "../core/host-types";
import { createKata, NO_JOB } from "../core/kata-cli";
import { delegateWhere, findKataToml } from "../core/kata-toml";
import { isRecord, itemTicket } from "../core/model";
import { sameRef } from "../core/refs";
import type { NativePhase } from "../core/native-mirror";
import { LIMITS } from "../core/limits";
import { mcpDelegateInput, mcpVerb } from "../core/mcp";
import { execKata, nodePlatform, spawnDetached } from "../core/node-host";
import { debugTo, executableSettingOf, waitAtMost } from "../core/platform";
import type { AgentHook } from "../core/agent-hook";
import type { AttentionDecision } from "../core/attention";
import { kataCommand, MAIN_ONLY, USAGE } from "../core/session-status";
import { closeCommand } from "../core/wording";
import { todoRules, WORDING } from "./hermes-wording";
import { EXECUTABLE_VARS, NAMESPACE, resolveSettings } from "./settings";
import { PLUGIN_VERSION } from "./version";
import { applyWrite, coerced, opsOf, phasesOf, renamesOf, resultList, targetsOf, titlesOf, type HermesList } from "./todo";

// One sidecar serves one Hermes plugin instance (one profile home): every session of that Hermes process, lead or child. A lead session
// is a root: it has a core of its own, and its children's events run on that core's delegate cores. Each root's events run one after
// another in the order they came; roots run side by side. What a root holds is saved under the plugin's data dir after each event, so a
// sidecar that starts again (Hermes restarted it, or Hermes itself restarted) takes the session back where it was.

export type Surface = "local" | "gateway" | "cron" | "kanban";
// `oneshot`: the session is a finite run (`hermes -z`, `chat -q`), which may end without a finalize.
export type Extra = { cwd: string; surface: Surface; oneshot?: boolean };
// `kataHooks`: Kata's own hermes hooks Hermes runs (installed and approved); `hookCwd`: the folder they run in, Hermes's own.
export type Init = { pid: number; dataDir: string; options: Record<string, unknown>; kataHooks: KataHooks; hookCwd?: string };
type KataHooks = { contract: boolean; attention: boolean };
const NO_HOOKS: KataHooks = { contract: false, attention: false };
type Data = Record<string, unknown>;

// `told`: each prompt section by `<session>:<section>`, as last given, so a section goes again only when it changed. `pending`: notices
// owed to the lead's next prompt. `compacted`: the lead's history was compressed, so the next prompt carries everything again.
// `ended`: the session's last event was its end, so a second end (the CLI's `/new` finalizes, then resets) has nothing to do.
// `lists`: each todo_list as Hermes last returned it, the lead's under "lead" and a child's under its subagent id.
type Saved = { version: 1; entries: SavedEntry[]; delegates: DelegateRecord[]; told: Record<string, string>; pending: string[]; reminders: number; surface: Surface; compacted: boolean; ended: boolean; lists: Record<string, HermesList> };
// One per session id while the session has events, so all of them share one queue. An ended root leaves memory once nothing waits
// behind its end; loaded again (its file says it ended), it has no core until the prompt that resumes the session builds one in it
// (`core`, `log`, `records`, `started`, `noticed`), as a halted core cannot run again.
// `cwd`: the folder of the lead's latest event (until one comes, of the event that loaded the root), where an end Hermes gives no
// folder for (the drain at its exit) runs.
// `oneshot`: this launch is a finite run (see Extra), so its exit ends the session. `stored`: the root's file holds its state as last
// saved (false after a failed write).
// `hooks`: what Kata's own hooks supply this session, read by its lead's events.
type Root = { id: string; core: KataCore; log: ReturnType<typeof entryLog>; records: Map<string, DelegateRecord>; queue: Promise<unknown>; saved: Saved; started: Set<string>; noticed: boolean; cwd: string; oneshot: boolean; stored: boolean; hooks: KataHooks };
// `surface`: a child's lead's, as its start found it: a child's own events report its own context (no kanban card, no cron id).
// `at`: when it was written, for a route whose root left no file to age by (a session its surface setting leaves untracked).
type Route = { root: string; child?: string; surface?: Surface; at?: number };

// What a prompt may carry in all: Hermes spills a context past 10,000 characters to a file.
const PROMPT_BUDGET = 9_000;
// `promptWaitMs`: the shim waits 10 s for a prompt's or a todo_list result's answer, so one ready later than this is dropped and marks nothing as told.
// `pruneMs`: how long an ended session's file and routes outlive its last write (a background child keeps running after its lead's
// end, and its route must find the lead); `staleMs`: the same for a session that never ended (a Hermes that crashed);
// `pruneEveryMs`: how often a long-running sidecar sweeps.
const DAY = 24 * 3_600_000;
export const SIDECAR_LIMITS = { promptWaitMs: 9_000, drainMs: 5_000, shutdownMs: 10_000, pruneMs: 7 * DAY, staleMs: 30 * DAY, pruneEveryMs: DAY };
// A payload field as text: Hermes sends ids, names and results as strings; anything else reads as none.
const str = (value: unknown) => typeof value === "string" ? value : "";
const block = (message: string) => ({ action: "block", message });
const EMPTY: HermesList = { items: [], revision: 0, titles: {} };
const fileName = (id: string) => `${id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown"}.json`;

export function createSidecar(init: Init) {
	const settings = resolveSettings(init.options);
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	mkdirSync(init.dataDir, { recursive: true });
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
	function writeJson(file: string, value: unknown) {
		const temporary = `${file}.${process.pid}.tmp`;
		writeFileSync(temporary, JSON.stringify(value));
		renameSync(temporary, file);
	}
	const rootFile = (id: string) => path.join(init.dataDir, fileName(id));
	function saveRoutes(changed: Record<string, Route>) {
		try { appendFileSync(routesLog, `\n${JSON.stringify(changed)}`); } catch (error) { debug(error); }
	}

	// The sweep: drops the file of each session that ended and was not written for `pruneMs` (any session, for `staleMs`), with every
	// route to it, and each route older than `pruneMs` whose session left no file; then folds routes.jsonl into routes.json. A session
	// in memory keeps both. It runs beside the sidecar's work, reading only the files old enough to go.
	let pruned = 0, pruning: Promise<void> | undefined;
	const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
	function prune(): Promise<void> {
		pruned = Date.now();
		return pruning ??= sweep(pruned).catch(debug).finally(() => { pruning = undefined; });
	}
	async function sweep(now: number) {
		const held = () => new Set([...roots.keys()].map(fileName)), gone = new Set<string>();
		for (const name of await readdir(init.dataDir).catch(error => { debug(error); return [] as string[]; })) {
			if (!name.endsWith(".json") || name === "routes.json") continue;
			const file = path.join(init.dataDir, name);
			try {
				const age = now - (await stat(file)).mtimeMs;
				if (age < SIDECAR_LIMITS.pruneMs || (age < SIDECAR_LIMITS.staleMs && JSON.parse(await readFile(file, "utf8"))?.ended !== true)) continue;
				// Checked again with no await before the delete: a session loaded or written meanwhile keeps its file.
				if (held().has(name) || now - statSync(file).mtimeMs < SIDECAR_LIMITS.pruneMs) continue;
				unlinkSync(file);
				gone.add(name);
			} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); }
		}
		// From here on synchronous. The log is moved aside first: what another process appends meanwhile starts a new one.
		try { renameSync(routesLog, `${routesLog}.${process.pid}.fold`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); }
		// This sweep's own log, and those of processes that died mid-sweep; a live process folds its own.
		const logs = folds().filter(log => { const pid = Number(/\.(\d+)\.fold$/.exec(log)?.[1]); return pid === process.pid || !alive(pid); });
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
			if (changed) writeJson(routesFile, table);
			unstamped = false;
			// A crash before this leaves the folded logs for the next start or sweep to read again, routes this sweep dropped
			// included: they come back until a later sweep drops them again.
			for (const log of logs) { try { unlinkSync(log); } catch (error) { debug(error); } }
		} catch (error) { debug(error); }
	}
	void prune();
	function save(root: Root) {
		root.saved.entries = root.log.entries;
		root.saved.delegates = [...root.records.values()];
		try { writeJson(rootFile(root.id), root.saved); root.stored = true; } catch (error) { debug(error); root.stored = false; }
	}

	const routeOf = (session: unknown, task?: unknown): Route => routes[str(session)] ?? routes[str(task)] ?? { root: str(session) };

	// A session of a surface its setting leaves untracked: every event of it and of its children does nothing, and nothing is saved.
	// The surface is the lead's, as its first event found it.
	const surfaceOf = (route: Route, extra: Extra): Surface => roots.get(route.root)?.saved.surface ?? readJson(rootFile(route.root))?.surface ?? route.surface ?? extra.surface;
	function off(route: Route, extra: Extra): boolean {
		const surface = surfaceOf(route, extra);
		return (surface === "cron" && !settings.cron) || (surface === "gateway" && !settings.gateway) || (surface === "kanban" && !settings.kanban);
	}
	// A kanban worker's session plans nothing of its own: without a KATA_REF its todo_list and delegate_task are left to Hermes, and its
	// children run untracked. Its contract, inbox and shell attribution stay.
	const unplanned = (root: Root) => root.saved.surface === "kanban" && !process.env.KATA_REF;

	// Whether Kata's hermes harness can write session attention (`agent-hook status`): read once it answers, a failed read tried again by
	// the next session. Undefined when it can; otherwise why not, for `/kata status`.
	let capability: Promise<AgentHook | undefined> | undefined;
	const capable = (cwd: string) => capability ??= execKata(settings.executable, ["agent-hook", "status", NAMESPACE, "--json"], { cwd, timeout: 5_000 }).then(result => {
		if (result.code !== 0) throw new Error(result.stderr.trim().split("\n")[0] || `kata agent-hook status exited with ${result.code}`);
		const status: { harnesses?: { harness?: string; capabilities?: { attention_start?: boolean; attention_end?: boolean } }[] } = JSON.parse(result.stdout);
		return status.harnesses?.some(h => h.harness === NAMESPACE && h.capabilities?.attention_start && h.capabilities.attention_end) ? undefined
			: { kind: "unknown" as const, reason: "this Kata's hermes harness writes no session attention" };
	}).catch((error: unknown) => { debug(error); capability = undefined; return { kind: "unknown" as const, reason: `kata agent-hook status failed: ${error instanceof Error ? error.message : String(error)}` }; });
	// Who writes a lead's attention. The plugin does, unless Kata's own attention hooks are installed and approved: they write KATA_REF's,
	// but end it only at Hermes's finalize, which a cron run and a one-shot run never fire, so there the plugin writes it too.
	async function attentionOf(root: Root, cwd: string): Promise<AttentionDecision> {
		if (root.saved.surface === "kanban") return { read: { kind: "unknown", reason: "a kanban worker's attention is its board's" } };
		const missing = await capable(cwd);
		if (missing) return { read: missing };
		return { harness: NAMESPACE, ...root.hooks.attention && !root.oneshot && root.saved.surface !== "cron" ? { hookOwnsRef: true } : {} };
	}

	// Whether the session ended: its events go nowhere, save the lead's next prompt, which resumes it.
	const ended = (id: string) => roots.get(id)?.saved.ended ?? readJson(rootFile(id))?.ended === true;

	function rootOf(id: string, extra: Extra): Root {
		const known = roots.get(id);
		if (known) { known.oneshot = extra.oneshot === true; return known; }
		const stored = readJson(rootFile(id));
		const saved: Saved = { version: 1, entries: stored?.entries ?? [], delegates: stored?.delegates ?? [], told: stored?.told ?? {}, pending: stored?.pending ?? [], reminders: stored?.reminders ?? 0, surface: stored?.surface ?? extra.surface, compacted: stored?.compacted ?? false, ended: stored?.ended === true, lists: stored?.lists ?? {} };
		const root = { id, queue: Promise.resolve(), saved, cwd: extra.cwd, oneshot: extra.oneshot === true, stored: stored !== undefined, hooks: NO_HOOKS } as Root;
		// An ended session gets its core only if a prompt resumes it.
		if (!saved.ended) build(root);
		roots.set(id, root);
		return root;
	}

	// The root's core, from what it saved: when a live session's root loads, and when a prompt resumes an ended one.
	function build(root: Root) {
		// Copies: a halted core still finishing its end must not write into the records of the core that resumes the session.
		const records = new Map(structuredClone(root.saved.delegates).map(record => [record.id, record]));
		const log = entryLog({ entries: root.saved.entries, save: async () => {}, debug });
		const core = createKataCore({
			platform: { ...nodePlatform, pid: init.pid },
			detached: (file, args, options) => spawnDetached(file, args, options, debug),
			exec: (file, args, options) => execKata(file, args, { cwd: options.cwd, timeout: options.timeout, env: options.env, input: options.input }),
			appendEntry: (type, data) => log.append(type, data),
			delegateStore: recordStore(() => records, ctx => ctx?.agent?.id ? records.get(ctx.agent.id) : undefined),
			isMain: ctx => !ctx?.agent,
		}, {
			namespace: NAMESPACE,
			executable: settings.executable,
			executableVars: EXECUTABLE_VARS,
			executableSetting: executableSettingOf("hermes"),
			debugFile: settings.debugFile,
			native: true,
			wording: WORDING,
			closeParent: "shutdown",
			sessionInbox: () => "hermes",
			settingsReport: () => ({ sources: settings.sources, warnings: settings.warnings }),
		});
		Object.assign(root, { core, log, records, started: new Set(), noticed: false });
	}

	function ctxOf(root: Root, cwd: string, child?: string): HostContext {
		const ctx = hostContext({ cwd, id: child ?? root.id, entries: () => root.log.entries, ...(child ? { delegate: child } : {}) });
		ctx.ui = { notify: message => void root.saved.pending.push(message) };
		return ctx;
	}

	// Kata's hooks read their workspace from the folder Hermes runs them in, Hermes's own, not the session's: Hermes 1.0.2 runs every
	// CLI and one-shot session in a gateway started in its own folder, usually outside any workspace. There the contract hook gives no
	// contract, and the attention hooks resolve only a KATA_REF that names its project.
	const hooksRead: Promise<KataHooks> = (init.hookCwd ? findKataToml(nodePlatform, init.hookCwd).then(found => !!found, () => false) : Promise.resolve(false))
		.then(inWorkspace => ({ contract: init.kataHooks.contract && inWorkspace, attention: init.kataHooks.attention && (inWorkspace || /#/.test(process.env.KATA_REF ?? "")) }));

	// The core for an event and its context, its session started once.
	async function begin(root: Root, cwd: string, child?: string) {
		const ctx = ctxOf(root, cwd, child), core = child ? root.core.delegate(child) : root.core;
		if (!child) root.hooks = await hooksRead;
		const key = child ?? root.id;
		if (!root.started.has(key)) {
			root.started.add(key);
			await core.session.start(ctx, child ? { wait: 2_000 } : { wait: 2_000, attention: attentionOf(root, cwd) }).catch(debug);
		}
		return { ctx, core };
	}

	// Runs `fn` after the root's earlier events, then saves the root. An event whose session has ended by its turn (before it came,
	// or while it waited behind the end) does nothing; with `resume` (the lead's own prompt), it takes the session up again instead.
	// An ended root with nothing queued behind leaves memory once its file says it ended; the next event loads it from there.
	function queued<T>(root: Root, fn: () => Promise<T>, resume = false): Promise<T | null> {
		const run = async (): Promise<T | null> => {
			try {
				if (root.saved.ended) {
					// An end that never reached the root's file is saved again by every event that comes after it.
					if (!resume) { if (!root.stored) save(root); return null; }
					build(root);
					root.saved.ended = false;
				}
				try { return await fn(); }
				finally { await root.log.flush(); save(root); }
			} finally {
				if (root.stored && root.saved.ended && root.queue === tail && roots.get(root.id) === root) roots.delete(root.id);
			}
		};
		const result = root.queue.then(run, run);
		const tail = root.queue = result.catch(() => undefined);
		return result;
	}

	type Part = { text: string; told: () => void };
	// `<session>:<name>` as last given: the text when it changed (marked given by `told` once it goes), undefined when it did not.
	const fresh = (root: Root, session: string, name: string, text: string | undefined): Part | undefined => text && root.saved.told[`${session}:${name}`] !== text ? { text, told: () => { root.saved.told[`${session}:${name}`] = text; } } : undefined;
	// The parts that fit the prompt's budget, in order; one left out is given at a later prompt. A part larger than the whole budget
	// goes alone (Hermes spills it to a file), so it is not held back for ever.
	function fit(parts: (Part | undefined)[]): Part[] {
		const taken: Part[] = [];
		let size = 0;
		for (const part of parts) {
			if (!part) continue;
			const added = part.text.length + (taken.length ? 2 : 0);
			if (size + added > PROMPT_BUDGET && taken.length) continue;
			taken.push(part);
			size += added;
		}
		return taken;
	}
	// The prompt's context, its parts marked as told; none when the answer comes too late for the shim, which has gone on without it.
	function given(taken: Part[], deadline: number): { context: string } | null {
		if (!taken.length || Date.now() > deadline) return null;
		for (const part of taken) part.told();
		return { context: taken.map(part => part.text).join("\n\n") };
	}

	async function prompt(root: Root, extra: Extra, deadline: number, child?: string): Promise<unknown> {
		const { ctx, core } = await begin(root, extra.cwd, child);
		if (child) {
			await root.core.delegates.woken(child, NO_JOB);
			const { sections } = await core.session.beforePrompt(ctx, { contract: false, inbox: true });
			return given(fit([fresh(root, child, "assignment", sections.assignment), fresh(root, child, "inbox", sections.inbox)]), deadline);
		}
		release(root);
		const { sections } = await core.session.beforePrompt(ctx, { contract: !root.hooks.contract || root.saved.compacted, inbox: true });
		// The startup check reports through `ui.notify`, which owes the line to this prompt.
		if (!root.noticed) { root.noticed = true; await core.session.startupNotice(ctx, {}).catch(debug); }
		const view = await core.todo.view(ctx);
		const pending = root.saved.pending.splice(0);
		const owed = pending.map(text => ({ text, told: () => { pending.splice(pending.indexOf(text), 1); } }));
		const answer = given(fit([
			...owed,
			fresh(root, root.id, "contract", sections.contract),
			fresh(root, root.id, "rules", unplanned(root) ? undefined : sections.todoRules && todoRules()),
			fresh(root, root.id, "inbox", sections.inbox),
			fresh(root, root.id, "plan", sections.plan),
			fresh(root, root.id, "notice", view),
		]), deadline);
		// A notice that did not go waits for the next prompt.
		root.saved.pending.unshift(...pending);
		if (answer) root.saved.compacted = false;
		return answer;
	}

	// A tool ran: the inbox line owed to this session (no Kata call), which the shim adds to the tool's result, and Kata commands
	// the shell or Kata's MCP tools ran.
	function toolResult(data: Data, extra: Extra): Promise<unknown> | string | null {
		const route = routeOf(data.session_id, data.task_id), root = roots.get(route.root);
		if (!root || root.saved.ended) return null;
		if (data.tool_name === "todo_list") {
			const deadline = Date.now() + SIDECAR_LIMITS.promptWaitMs;
			return queued(root, () => todoResult(root, data, extra, deadline, route.child));
		}
		// The call is over: what its spawns reserved and no child took is free again, after the children's starts queued before it.
		if (data.tool_name === "delegate_task" && !route.child) void queued(root, async () => release(root)).catch(debug);
		if (!route.child) root.cwd = extra.cwd;
		const ctx = ctxOf(root, extra.cwd, route.child), core = route.child ? root.core.delegate(route.child) : root.core;
		// `appends: false`: the shim cannot add text to this result (it is not text), so the inbox line waits for another.
		const notice = data.appends === false ? undefined : core.tools.inbox(ctx);
		// The inbox this result carries is told: the next prompt's inbox section repeats it only once it changed.
		if (notice) root.saved.told[`${route.child ?? root.id}:inbox`] = core.tools.delivered(ctx) ?? "";
		const tool = str(data.tool_name), args = (data.args ?? {}) as Record<string, unknown>;
		let event: Parameters<KataCore["tools"]["result"]>[1] | undefined;
		if (tool === "terminal" && typeof args.command === "string") {
			let output: unknown = data.result, exitCode: number | null = null;
			try { const parsed = JSON.parse(str(data.result)); output = parsed.output; exitCode = typeof parsed.exit_code === "number" ? parsed.exit_code : null; } catch { /* not JSON: no exit code */ }
			event = { toolName: "bash", input: { command: args.command, cwd: args.workdir || extra.cwd }, content: output, details: { exitCode } };
		} else if (mcpVerb(tool)) event = { toolName: tool, input: args, content: data.result };
		// Any other tool is still work done in the turn, which a stop reminder waits for.
		else event = { toolName: tool };
		queued(root, async () => {
			await (route.child ? root.core.delegate(route.child) : root.core).tools.result(ctxOf(root, extra.cwd, route.child), event);
		}).catch(debug);
		return notice ?? null;
	}

	// A todo_list result: the list Hermes keeps now goes to Kata (a title changed under its id renames its issue), and the result gets
	// the plan and what the mirror did. A result no newer than the list last mirrored changes nothing.
	// What it adds is marked as told only when the shim still waits for it.
	async function todoResult(root: Root, data: Data, extra: Extra, deadline: number, child?: string): Promise<string | null> {
		const { ctx, core } = await begin(root, extra.cwd, child);
		const parsed = resultList(data.result), key = child ?? "lead", list = root.saved.lists[key] ?? EMPTY;
		await core.tools.result(ctx, { toolName: "todo_list" });
		let added: string[] = [];
		// A read, or the same result again, changes nothing. A lower revision is Hermes's store starting over (a restored session): it is mirrored.
		if (parsed && !unplanned(root) && !(parsed.revision === list.revision && JSON.stringify(parsed.items) === JSON.stringify(list.items))) {
			const titles = titlesOf(parsed.items, list.items, list.titles, list.retired), phases = phasesOf(parsed.items, titles);
			const renames = renamesOf(list.titles, titles);
			root.saved.lists[key] = { items: parsed.items, revision: parsed.revision, titles, retired: { ...list.retired, ...Object.fromEntries(renames.map(rename => [rename.from, rename.id])) } };
			await core.todo.mirror(ctx, phases, { renames });
			// A child's result waits for its own pass; the lead's waits for the plan that pass leaves.
			const { notice, plan } = await core.todo.result(ctx, phases, child ? { applies: true } : { plan: true });
			// Too late for this result: what the mirror did is owed to the lead's next prompt. A child has no such prompt section, so its lines are lost.
			if (Date.now() > deadline) { if (notice && !child) root.saved.pending.push(notice); return null; }
			// The result carries the plan: the next prompt need not.
			if (plan) root.saved.told[`${root.id}:plan`] = plan;
			added = [notice, plan].filter((part): part is string => !!part);
		}
		if (Date.now() > deadline) return null;
		const inbox = data.appends === false ? undefined : core.tools.inbox(ctx);
		if (inbox) root.saved.told[`${child ?? root.id}:inbox`] = core.tools.delivered(ctx) ?? "";
		return [...added, inbox].filter(Boolean).join("\n\n") || null;
	}

	// Before a tool runs: the answer that blocks it or rewrites its arguments, or null to let it run.
	async function preTool(root: Root, data: Data, extra: Extra, child?: string): Promise<unknown> {
		const { ctx, core } = await begin(root, extra.cwd, child);
		// A child running again after its stop (answered after a question) takes its record back.
		if (child) await root.core.delegates.retryAssignment(child, NO_JOB);
		const tool = str(data.tool_name), args = isRecord(data.args) ? data.args : {};
		switch (tool) {
			case "todo_list": return unplanned(root) ? null : todoGate(root, ctx, core, args, child);
			case "delegate_task": return child || unplanned(root) ? null : spawnGate(root, ctx, core, data, args);
			case "terminal": {
				const command = str(args.command);
				if (!command) return null;
				const cwd = str(args.workdir) || extra.cwd;
				const refused = await core.tools.refGuard(ctx, { tool: "bash", input: { command, cwd } });
				if (refused) return block(refused);
				let routed: string;
				// The transcript Hermes keeps for the session is under its current id (a compaction may have rotated it).
				const session = str(data.session_id) || root.id;
				if (!child) routed = core.shell.withTranscript(command, { env: nodePlatform.env, agent: NAMESPACE, id: session });
				else {
					const binding = core.delegates.assignment(ctx)?.binding;
					try {
						const where = binding ? await delegateWhere(nodePlatform, core.shell, command, cwd, binding.workspace) : undefined;
						const pinned = await core.delegates.pinnedEnv(command, cwd, binding?.parent);
						routed = core.shell.delegate(command, teammateOf(root, child), binding, { env: nodePlatform.env, agent: NAMESPACE, id: session }, pinned, where);
					} catch (error) { return block(error instanceof Error ? error.message : String(error)); }
				}
				routed = core.shell.useExecutable(routed);
				return routed === command ? null : { action: "modify", args: { command: routed } };
			}
			case "write_file": {
				const refused = await core.tools.refGuard(ctx, { tool: "write", input: { path: args.path, content: args.content } });
				return refused ? block(refused) : null;
			}
			case "patch": {
				// Hermes's patch takes a V4A body (`patch`) or one replacement (`old_string`, `new_string`).
				const call = typeof args.patch === "string" ? { tool: "patch", input: args } : { tool: "edit", input: { path: args.path, edits: [{ oldText: args.old_string, newText: args.new_string }] } };
				const refused = await core.tools.refGuard(ctx, call);
				return refused ? block(refused) : null;
			}
			default: {
				// A child's Kata MCP call goes under its teammate.
				if (!child || !mcpVerb(tool)) return null;
				const input = mcpDelegateInput(tool, args, teammateOf(root, child));
				return input ? { action: "modify", args: { teammate: input.teammate } } : null;
			}
		}
	}

	const teammateOf = (root: Root, child: string) => root.records.get(child)?.teammate ?? teammateFor(child, root.id);
	// Frees a lead's spawn reservation: at the call's result, and at the lead's next turn or turn end, by when Hermes decided a call it never answered.
	function release(root: Root) {
		const spawn = spawns.get(root.id);
		if (spawn) { root.core.delegates.release(spawn.call); spawns.delete(root.id); }
	}

	// A todo_list write, checked as the core checks a native list: the ops it makes, refused by Kata's rules. A title changed under its id
	// is checked under the title Kata still has, as the mirror renames the issue before it compares the lists.
	async function todoGate(root: Root, ctx: HostContext, core: KataCore, args: Record<string, unknown>, child?: string): Promise<unknown> {
		const list = root.saved.lists[child ?? "lead"] ?? EMPTY;
		const next = applyWrite(list.items, args);
		if (!next) return null;
		const titles = titlesOf(next, list.items, list.titles, list.retired);
		for (const { from, to } of renamesOf(list.titles, titles)) for (const id of Object.keys(titles)) if (titles[id] === to) titles[id] = from;
		const previous = phasesOf(list.items, list.titles), upcoming = phasesOf(next, titles);
		// An open item that gets subtasks would become a heading, and its issue would close.
		const headed = next.find(item => item.status !== "completed" && item.status !== "cancelled" && next.some(other => other.parent === item.id) && !list.items.some(other => other.parent === item.id) && list.items.some(old => old.id === item.id));
		if (headed) return block(`"${list.titles[headed.id] ?? headed.content}" is an open task: an item other items name as parent is a phase heading, and its issue would close. Put the subtasks under a new heading item, or complete or cancel it first.`);
		const held = new Set(previous.flatMap(phase => phase.tasks.map(task => task.content)));
		const unheld = upcoming.flatMap(phase => phase.tasks).find(task => task.status === "completed" && !held.has(task.content));
		if (unheld) return block(`Add "${unheld.content}" as pending first, then close its issue with kata close before marking it completed.`);
		for (const op of opsOf(previous, upcoming)) {
			const refusal = child
				? await core.todo.guard(ctx, op === "init" ? { op, list: upcoming.map(phase => ({ phase: phase.name, items: phase.tasks.map(task => task.content) })) } : { op, task: targetsOf(previous, upcoming, op) })
				: await core.todo.applyRefusal(ctx, { op, previous, next: upcoming });
			if (refusal) return block(refusal);
		}
		const open = child ? undefined : await openTicket(root, ctx, previous, upcoming);
		return open ? block(open) : null;
	}

	// todo_list has no evidence-bearing op: the last item of a ticket is completed only once the ticket is closed in Kata. A read that does
	// not answer in time refuses nothing.
	async function openTicket(root: Root, ctx: HostContext, previous: NativePhase[], next: NativePhase[]): Promise<string | undefined> {
		const before = new Map(previous.flatMap(phase => phase.tasks.map(task => [task.content, task.status] as const)));
		const items = next.flatMap(phase => phase.tasks);
		const tickets = new Set(items.filter(item => item.status === "completed" && before.has(item.content) && before.get(item.content) !== "completed").map(item => itemTicket(item.content)?.ref).filter((ref): ref is string => !!ref));
		if (!tickets.size) return undefined;
		const kata = createKata({ path, exec: (file, args, options) => execKata(file, args, { cwd: options.cwd, timeout: options.timeout, env: options.env, input: options.input }), executable: settings.executable, teammate: () => undefined, ctx: () => ctx, session: () => root.id, debug });
		for (const ref of tickets) {
			if (items.some(item => item.status !== "completed" && item.status !== "abandoned" && itemTicket(item.content)?.ref === ref)) continue;
			// A ticket a running delegate works is its to close.
			if ([...root.records.values()].some(record => !FINAL.has(record.state) && [record.ref, record.planRef].some(held => !!held && sameRef(held, ref)))) continue;
			const shown = await kata.show(NO_JOB, ref, ctx.cwd, { timeout: LIMITS.antigravityShowMs }).catch(() => undefined);
			if (shown?.issue.status === "open") return `The last open item of ticket ${ref} cannot be completed while the ticket is open. Close it first: ${closeCommand(ref)}.`;
		}
		return undefined;
	}

	// A lead's delegate_task spawn: refused when core refuses it (a task another session holds), else its tasks are reserved for its
	// children until the call's result.
	async function spawnGate(root: Root, ctx: HostContext, core: KataCore, data: Data, args: Record<string, unknown>): Promise<unknown> {
		if ((str(args.action) || "spawn") !== "spawn") return null;
		const part = (task: unknown) => isRecord(task) ? [str(task.goal), str(task.context)].filter(Boolean).join("\n\n") : "";
		// Hermes takes `tasks` as JSON text too, and an empty `tasks` beside a `goal` as the single-goal form.
		const tasks = coerced(args.tasks, "array");
		const texts = Array.isArray(tasks) && tasks.length ? tasks.map(part) : [part(args)];
		if (!texts.some(Boolean)) return null;
		await core.tools.call(ctx, { startsChild: true });
		const prior = spawns.get(root.id);
		if (prior) { core.delegates.release(prior.call); spawns.delete(root.id); }
		const call = str(data.tool_call_id) || randomUUID();
		const refusal = await core.delegates.reserve(texts, call, NO_JOB);
		if (refusal) return block(refusal);
		spawns.set(root.id, { call, texts });
		return null;
	}

	async function turnEnd(root: Root, data: Data, extra: Extra) {
		release(root);
		const { ctx, core } = await begin(root, extra.cwd);
		// A cron run is one turn of a session Hermes never finalizes: its end is the session's.
		if (root.id.startsWith("cron_")) return shutdown(root, extra.cwd);
		if (!data.completed || data.interrupted || root.saved.reminders >= LIMITS.maxReminders) { await core.session.settle(ctx); return; }
		const reminder = await core.session.stop(ctx, [], undefined, false, false, root.saved.reminders);
		if (reminder) { root.saved.pending.push(reminder); root.saved.reminders++; }
	}

	// The session is over: its Kata work settles and its automatic parent closes. Once only: a second end queued behind the first finds it ended.
	async function shutdown(root: Root, cwd: string) {
		if (root.saved.ended) return;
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
			if (root.records.has(id)) return;
			// Hermes names a child by its subagent id, `sa-<task index>-<hex>`. A lead's spawn reserved its tasks; a child's own children run untracked.
			// Read here, in the queue: the spawn's check came before this start and its call's result, which releases it, after.
			const index = Number(/^sa-(\d+)-/.exec(id)?.[1] ?? 0);
			const spawn = data.parent_subagent_id || unplanned(root) ? undefined : spawns.get(root.id);
			await root.core.delegates.start({ id, sessionId: str(data.child_session_id), leadSessionId: root.id, text: spawn?.texts[index] ?? str(data.child_goal), index, ...spawn ? { call: spawn.call } : { untracked: true } }, NO_JOB);
		});
	}

	function childStop(data: Data, extra: Extra) {
		const route = routes[str(data.child_session_id)];
		if (!route?.child || ended(route.root) || off(route, extra)) return Promise.resolve();
		const root = rootOf(route.root, extra), id = route.child;
		return queued(root, async () => {
			if (!root.records.has(id)) return;
			const summary = str(data.child_summary);
			if (summary.trim()) await root.core.delegates.apply({ type: "reported", id, text: summary }, NO_JOB);
			const status = str(data.child_status);
			await root.core.delegates.apply(status === "completed" ? { type: "exited", id, outcome: "completed" }
				: status === "interrupted" ? { type: "exited", id, outcome: "aborted" }
				: { type: "exited", id, outcome: "failed", reason: `the child ended with status ${status}` }, NO_JOB);
		});
	}

	async function command(data: Data, extra: Extra): Promise<string> {
		const route = routeOf(data.session_id);
		if (!route.root || route.child) return MAIN_ONLY;
		const over = "This session's Kata work has ended; its next prompt resumes it.";
		if (off(route, extra)) return "Kata tracking is off for this kind of session (the cron, gateway or kanban setting).";
		if (ended(route.root)) return over;
		const root = rootOf(route.root, extra);
		const answer = await queued(root, async () => {
			const { ctx, core } = await begin(root, extra.cwd);
			const args = str(data.args).trim();
			if (args === "refresh") return await core.session.refreshPlan(ctx) ? "Kata plan refreshed." : "Kata plan could not be refreshed.";
			const text = await kataCommand(core.session, ctx, args, { attention: true, harness: NAMESPACE, context: !root.hooks.contract, plugin: PLUGIN_VERSION, host: "hermes" });
			return text === USAGE ? "Usage: /kata [status|inbox|refresh]" : text;
		});
		return answer ?? over;
	}

	return {
		async handle(type: string, data: Data, extra: Extra): Promise<unknown> {
			switch (type) {
				case "pre_llm_call": {
					const route = routeOf(data.session_id, data.task_id);
					// A child still running after its lead's session ended (a background delegation outlives `/new`) is left alone.
					if ((route.child && ended(route.root)) || off(route, extra)) return null;
					const root = rootOf(route.root, extra), deadline = Date.now() + SIDECAR_LIMITS.promptWaitMs;
					if (!route.child) root.cwd = extra.cwd;
					// The lead's own prompt resumes a session that ended.
					return queued(root, () => prompt(root, extra, deadline, route.child), !route.child);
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
					if (!route.root || route.child || (!roots.has(route.root) && (readJson(rootFile(route.root))?.ended ?? true))) return null;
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
					// The compacted history no longer holds what the session was told: it is told again, the lead's contract included.
					// A session that never ran here was told nothing to tell again: no root is made for it (a `/compress` outside a turn
					// reports no surface of its own).
					const route = routeOf(data.session_id);
					if (ended(route.root) || off(route, extra) || (!roots.has(route.root) && !readJson(rootFile(route.root)))) return null;
					const root = rootOf(route.root, extra);
					return queued(root, async () => {
						if (!route.child) root.saved.compacted = true;
						for (const key of Object.keys(root.saved.told)) if (key.startsWith(`${route.child ?? root.id}:`)) delete root.saved.told[key];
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
				if (!root.saved.ended) await waitAtMost(root.queue.then(() => root.oneshot ? shutdown(root, root.cwd) : root.core.todo.batch(ctxOf(root, root.cwd), async () => {})), root.oneshot ? SIDECAR_LIMITS.shutdownMs : SIDECAR_LIMITS.drainMs, debug, nodePlatform);
				await root.log.flush();
				save(root);
			}));
		},
	};
}

export type Sidecar = ReturnType<typeof createSidecar>;
