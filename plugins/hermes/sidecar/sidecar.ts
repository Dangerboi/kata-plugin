import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createKataCore, type KataCore } from "./core/kata-core";
import { recordStore, type DelegateRecord } from "./core/delegates";
import { entryLog, hostContext } from "./core/host-session";
import type { HostContext, SavedEntry } from "./core/host-types";
import { NO_JOB } from "./core/kata-cli";
import { LIMITS } from "./core/limits";
import { mcpVerb } from "./core/mcp";
import { execKata, nodePlatform, spawnDetached } from "./core/node-host";
import { debugTo, executableSettingOf, waitAtMost } from "./core/platform";
import type { AttentionDecision } from "./core/attention";
import { kataCommand, MAIN_ONLY, USAGE } from "./core/session-status";
import { WORDING } from "./hermes-wording";
import { EXECUTABLE_VARS, NAMESPACE, resolveSettings } from "./settings";
import { PLUGIN_VERSION } from "./version";

// One sidecar serves one Hermes plugin instance (one profile home): every session of that Hermes process, lead or child. A lead session
// is a root: it has a core of its own, and its children's events run on that core's delegate cores. Each root's events run one after
// another in the order they came; roots run side by side. What a root holds is saved under the plugin's data dir after each event, so a
// sidecar that starts again (Hermes restarted it, or Hermes itself restarted) takes the session back where it was.

export type Surface = "local" | "gateway" | "cron" | "kanban";
// `oneshot`: the session is a finite run (`hermes -z`, `chat -q`), which may end without a finalize.
export type Extra = { cwd: string; surface: Surface; oneshot?: boolean };
export type Init = { pid: number; dataDir: string; options: Record<string, unknown>; kataHooks: { contract: boolean; attention: boolean } };
type Data = Record<string, unknown>;

// `told`: each prompt section by `<session>:<section>`, as last given, so a section goes again only when it changed. `pending`: notices
// owed to the lead's next prompt. `compacted`: the lead's history was compressed, so the next prompt carries everything again.
// `ended`: the session's last event was its end, so a second end (the CLI's `/new` finalizes, then resets) has nothing to do.
type Saved = { version: 1; entries: SavedEntry[]; delegates: DelegateRecord[]; told: Record<string, string>; pending: string[]; reminders: number; surface: Surface; compacted: boolean; ended: boolean };
// One per session id while the session has events, so all of them share one queue. An ended root leaves memory once nothing waits
// behind its end; loaded again (its file says it ended), it has no core until the prompt that resumes the session builds one in it
// (`core`, `log`, `records`, `started`, `noticed`), as a halted core cannot run again.
// `cwd`: the folder of the lead's latest event (until one comes, of the event that loaded the root), where an end Hermes gives no
// folder for (the drain at its exit) runs.
// `oneshot`: this launch is a finite run (see Extra), so its exit ends the session. `stored`: the root's file holds its state as last
// saved (false after a failed write).
type Root = { id: string; core: KataCore; log: ReturnType<typeof entryLog>; records: Map<string, DelegateRecord>; queue: Promise<unknown>; saved: Saved; started: Set<string>; noticed: boolean; cwd: string; oneshot: boolean; stored: boolean };
type Route = { root: string; child?: string };

// What a prompt may carry in all: Hermes spills a context past 10,000 characters to a file.
const PROMPT_BUDGET = 9_000;
// `promptWaitMs`: the shim waits 10 s for a prompt's answer, so one ready later than this is dropped and marks nothing as told.
export const SIDECAR_LIMITS = { promptWaitMs: 9_000, drainMs: 5_000, shutdownMs: 10_000 };
// A payload field as text: Hermes sends ids, names and results as strings; anything else reads as none.
const str = (value: unknown) => typeof value === "string" ? value : "";
const fileName = (id: string) => `${id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown"}.json`;

export function createSidecar(init: Init) {
	const settings = resolveSettings(init.options);
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	mkdirSync(init.dataDir, { recursive: true });
	const roots = new Map<string, Root>();
	const routesFile = path.join(init.dataDir, "routes.json");
	const routes: Record<string, Route> = readJson(routesFile) ?? {};

	function readJson(file: string): any {
		try { return JSON.parse(readFileSync(file, "utf8")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error); return undefined; }
	}
	function writeJson(file: string, value: unknown) {
		const temporary = `${file}.${process.pid}.tmp`;
		writeFileSync(temporary, JSON.stringify(value));
		renameSync(temporary, file);
	}
	const rootFile = (id: string) => path.join(init.dataDir, fileName(id));
	// Another Hermes process on this profile writes the same file: its routes are kept, this process's win.
	const saveRoutes = () => { try { writeJson(routesFile, { ...readJson(routesFile), ...routes }); } catch (error) { debug(error); } };
	function save(root: Root) {
		root.saved.entries = root.log.entries;
		root.saved.delegates = [...root.records.values()];
		try { writeJson(rootFile(root.id), root.saved); root.stored = true; } catch (error) { debug(error); root.stored = false; }
	}

	const routeOf = (session: unknown, task?: unknown): Route => routes[str(session)] ?? routes[str(task)] ?? { root: str(session) };

	// Whether the session ended: its events go nowhere, save the lead's next prompt, which resumes it.
	const ended = (id: string) => roots.get(id)?.saved.ended ?? readJson(rootFile(id))?.ended === true;

	function rootOf(id: string, extra: Extra): Root {
		const known = roots.get(id);
		if (known) { known.oneshot = extra.oneshot === true; return known; }
		const stored = readJson(rootFile(id));
		const saved: Saved = { version: 1, entries: stored?.entries ?? [], delegates: stored?.delegates ?? [], told: stored?.told ?? {}, pending: stored?.pending ?? [], reminders: stored?.reminders ?? 0, surface: stored?.surface ?? extra.surface, compacted: stored?.compacted ?? false, ended: stored?.ended === true };
		const root = { id, queue: Promise.resolve(), saved, cwd: extra.cwd, oneshot: extra.oneshot === true, stored: stored !== undefined } as Root;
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

	// The core for an event and its context, its session started once.
	async function begin(root: Root, cwd: string, child?: string) {
		const ctx = ctxOf(root, cwd, child), core = child ? root.core.delegate(child) : root.core;
		const key = child ?? root.id;
		if (!root.started.has(key)) {
			root.started.add(key);
			const attention = Promise.resolve<AttentionDecision>({});
			await core.session.start(ctx, child ? { wait: 2_000 } : { wait: 2_000, attention }).catch(debug);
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
		const { sections } = await core.session.beforePrompt(ctx, { contract: !init.kataHooks.contract || root.saved.compacted, inbox: true });
		// The startup check reports through `ui.notify`, which owes the line to this prompt.
		if (!root.noticed) { root.noticed = true; await core.session.startupNotice(ctx, {}).catch(debug); }
		const view = await core.todo.view(ctx);
		const pending = root.saved.pending.splice(0);
		const owed = pending.map(text => ({ text, told: () => { pending.splice(pending.indexOf(text), 1); } }));
		const answer = given(fit([
			...owed,
			fresh(root, root.id, "contract", sections.contract),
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
	function toolResult(data: Data, extra: Extra): string | null {
		const route = routeOf(data.session_id, data.task_id), root = roots.get(route.root);
		if (!root || root.saved.ended) return null;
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
		if (event) queued(root, async () => {
			await (route.child ? root.core.delegate(route.child) : root.core).tools.result(ctxOf(root, extra.cwd, route.child), event);
		}).catch(debug);
		return notice ?? null;
	}

	async function turnEnd(root: Root, data: Data, extra: Extra) {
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
	}

	// A child of a lead started: its events route to the lead's root from here on.
	function childStart(data: Data, extra: Extra) {
		const { root: rootId } = routeOf(data.parent_session_id);
		if (ended(rootId)) return Promise.resolve();
		const id = str(data.child_subagent_id);
		routes[str(data.child_session_id)] = routes[id] = { root: rootId, child: id };
		saveRoutes();
		const root = rootOf(rootId, extra);
		return queued(root, async () => {
			if (root.records.has(id)) return;
			// Hermes names a child by its subagent id, `sa-<task index>-<hex>`.
			const index = Number(/^sa-(\d+)-/.exec(id)?.[1] ?? 0);
			await root.core.delegates.start({ id, sessionId: str(data.child_session_id), leadSessionId: root.id, text: str(data.child_goal), index, untracked: true }, NO_JOB);
		});
	}

	function childStop(data: Data, extra: Extra) {
		const route = routes[str(data.child_session_id)];
		if (!route?.child || ended(route.root)) return Promise.resolve();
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
		if (ended(route.root)) return over;
		const root = rootOf(route.root, extra);
		const answer = await queued(root, async () => {
			const { ctx, core } = await begin(root, extra.cwd);
			const args = str(data.args).trim();
			if (args === "refresh") return await core.session.refreshPlan(ctx) ? "Kata plan refreshed." : "Kata plan could not be refreshed.";
			const text = await kataCommand(core.session, ctx, args, { attention: true, context: !init.kataHooks.contract, plugin: PLUGIN_VERSION, host: "hermes" });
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
					if (route.child && ended(route.root)) return null;
					const root = rootOf(route.root, extra), deadline = Date.now() + SIDECAR_LIMITS.promptWaitMs;
					if (!route.child) root.cwd = extra.cwd;
					// The lead's own prompt resumes a session that ended.
					return queued(root, () => prompt(root, extra, deadline, route.child), !route.child);
				}
				case "transform_tool_result": return toolResult(data, extra);
				case "on_session_end": {
					const route = routeOf(data.session_id, data.task_id);
					if (route.child || ended(route.root)) return null;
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
					if (old) { routes[str(data.session_id)] = routes[old] ?? { root: old }; saveRoutes(); }
					// The compacted history no longer holds what the session was told: it is told again, the lead's contract included.
					const route = routeOf(data.session_id);
					if (ended(route.root)) return null;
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
