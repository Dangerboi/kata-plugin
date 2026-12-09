import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKataCore, type KataCore } from "./core/kata-core";
import { recordStore, teammateFor, type DelegateRecord } from "./core/delegates";
import { entryLog, hostContext } from "./core/host-session";
import type { HostContext, SavedEntry } from "./core/host-types";
import { hookText } from "./core/agent-hook";
import { createKata, NO_JOB } from "./core/kata-cli";
import { itemTicket } from "./core/model";
import { delegateWhere } from "./core/kata-toml";
import { LIMITS } from "./core/limits";
import type { NativePhase, NativeStatus } from "./core/native-mirror";
import { execKata, exportTranscriptSession, nodePlatform } from "./core/node-host";
import { closeCommand, NATIVE_WORDING, type ToolWording } from "./core/wording";

// Antigravity (agy) runs this file once per hook event, as its own process. Each run loads what the core saved for the
// root conversation, runs the core for the event, and saves it again: the core owns the plan mirror, its parent, delegate
// binding and settlement, the inbox and the ref guard. This file reads agy's payloads and shapes agy's answers.

export const PLUGIN_VERSION = "0.1.0";
const NAMESPACE = "antigravity";

// agy abandons a hook that runs past about 30 s and runs the tool as if no hook had answered. An event gets this long in all: past it
// the answer is the one that lets the tool run (`ask`; `{}` for any other event) and the process ends, whatever Kata is still doing.
// A lock wait stays under it, so an event queued behind a slow one is answered by its own turn, not abandoned with it.
export const HOOK_LIMITS = { budgetMs: 20_000 };
const LOCK_WAIT_MS = 16_000;
// A conversation with no event for this long was left and resumed (agy sends no SessionStart for a resume): Kata's hook is read again.
export const RESUME_GAP_MS = 10 * 60_000;
// An unreadable Kata hook status is tried again no sooner than this.
const HOOK_RETRY_MS = 60_000;

export type HookEvent = Record<string, any>;
export type HookResult = Record<string, unknown>;

// agy 1.5.23 denies a tool when a PreToolUse answer has no decision; `ask` lets it run as if no hook had answered.
const ASK = { decision: "ask" } as const;
const deny = (reason: string): HookResult => ({ decision: "deny", reason });

// task.md checklist lines: `[ ]` pending, `[/]` in progress, `[x]` done. A heading names the phase of the lines below it.
const MARKS: Record<string, NativeStatus> = { " ": "pending", "/": "in_progress", x: "completed", X: "completed" };
export function parseTask(text: string): NativePhase[] {
	const phases: NativePhase[] = [];
	let name = "Tasks";
	for (const line of text.split(/\r?\n/)) {
		const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
		if (heading) { name = heading[1]; continue; }
		const item = /^\s*(?:[-*+]\s+)?\[([ /xX])\]\s+(.+?)\s*$/.exec(line);
		if (!item) continue;
		let phase = phases.at(-1);
		if (phase?.name !== name) phases.push(phase = { name, tasks: [] });
		phase.tasks.push({ content: item[2], status: MARKS[item[1]] });
	}
	return phases;
}

// The file text a write_file or edit_file call leaves: `Content` (the whole file), `Target`/`Replacement`, or `Edits: [{Target, Replacement}]`.
// Undefined when the call is none of these or a target is missing (agy refuses that edit itself).
export function applyEdit(current: string, args: Record<string, any>): string | undefined {
	if (typeof args.Content === "string") return args.Content;
	const edits = Array.isArray(args.Edits) ? args.Edits : [args];
	let text = current;
	for (const edit of edits) {
		if (typeof edit?.Target !== "string" || typeof edit.Replacement !== "string" || !edit.Target || !text.includes(edit.Target)) return undefined;
		text = text.replace(edit.Target, () => edit.Replacement);
	}
	return text;
}

// The lead's own plan: `<artifactDirectoryPath>/task.md` of the root conversation.
export function taskFile(event: HookEvent): string | undefined {
	const file = event.toolCall?.args?.Path, root = event.artifactDirectoryPath;
	if (typeof file !== "string" || typeof root !== "string" || !root || event.conversationId !== rootOf(event)) return undefined;
	return path.resolve(file) === path.join(path.resolve(root), "task.md") ? path.resolve(file) : undefined;
}

// `run_command`'s PostToolUse `result` starts with `Command exited with code N.`; its `error` stays empty when the command failed.
// No such line: an exit that proves nothing.
export function exitCode(result: unknown): number | null {
	const match = typeof result === "string" ? /^Command exited with code (-?\d+)\./.exec(result) : null;
	return match ? Number(match[1]) : null;
}

// `invoke_subagent`'s PostToolUse `result`: `Created the following subagent:\n{"conversationId": "…", …}\nThe subagent will …`.
// The child's conversation id, or undefined when the text does not parse: that child runs untracked.
export function childConversation(result: unknown): string | undefined {
	if (typeof result !== "string") return undefined;
	const marker = result.indexOf("Created the following subagent:");
	const start = marker < 0 ? -1 : result.indexOf("{", marker);
	if (start < 0) return undefined;
	for (let end = result.indexOf("}", start); end >= 0; end = result.indexOf("}", end + 1)) {
		try {
			const id = JSON.parse(result.slice(start, end + 1))?.conversationId;
			return typeof id === "string" && id ? id : undefined;
		} catch { /* not the closing brace yet */ }
	}
	return undefined;
}

const rootOf = (event: HookEvent) => {
	if (event.rootConversationId) return String(event.rootConversationId);
	const id = String(event.conversationId || "unknown");
	try { return readFileSync(childRootFile(id), "utf8") || id; } catch { return id; }
};
const cwdOf = (event: HookEvent) => typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();

// The core's names for agy's tool calls, as its ref guard and tool results read them.
function coreCall(event: HookEvent): { tool: string; input: Record<string, unknown> } | undefined {
	const args = event.toolCall?.args ?? {};
	switch (event.toolCall?.name) {
		case "run_command": return typeof args.CommandLine === "string" ? { tool: "bash", input: { command: args.CommandLine, cwd: cwdOf(event) } } : undefined;
		case "write_file": return { tool: "write", input: { path: args.Path, content: args.Content } };
		case "edit_file": {
			const edits = (Array.isArray(args.Edits) ? args.Edits : [args]).map((edit: any) => ({ oldText: edit?.Target, newText: edit?.Replacement }));
			return { tool: "edit", input: { path: args.Path, edits } };
		}
		default: return undefined;
	}
}

// The task.md words for the core's todo advice.
export const WORDING: ToolWording = {
	...NATIVE_WORDING,
	tool: "task.md",
	refresh: "Read task.md again.",
	plan: "Write the plan as a task.md checklist.",
	planFirst: "Write the task.md checklist first.",
	list: "the task.md checklist",
	leftOut: "Keep them in task.md, or close each with kata close first, then write task.md again.",
	retryTakeover: "ask the user to take the issue over, then write task.md again",
	takeOverFirst: "ask the user to take the issue over before delegating it",
	bind: ref => `the bare \`kata claim ${ref}\``,
	planIn: folder => `start the next session in ${folder}`,
};
export const REPLACEMENTS: [RegExp, string][] = [
	[/Your todo list is mirrored/g, "Your task.md checklist is mirrored"],
	[/then call todo done \(refused while the task is open in Kata\)/g, "then mark its task.md item [x] (refused while the task is open in Kata)"],
	[/mark it done once its work is done here; the ticket stays open, so close it the same way once its work is reviewed and merged into the base branch\./g, "mark an earlier item done once its work is done here; close the ticket with evidence before marking its last item done."],
	[/Then call todo done again\./g, "Then mark the task.md item [x] again."],
	[/- todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment\./g, "- Remove an item from task.md only once its issue is closed: run `kata close <ref> --wontfix --message '<why>'` for one you drop."],
	[/Call todo drop for them first, in an earlier call, then init again; or keep them in the list\./g, "Close each with `kata close <ref> --wontfix --message '<why>'` first, then write task.md again; or keep them in task.md."],
	[/Keep them in the list; or call todo append for them and then todo drop, in earlier calls, then init again\./g, "Keep them in task.md; or close each with `kata close <ref> --wontfix --message '<why>'` first, then write task.md again."],
	[/ or ask the user to run `\/todo ref <ref>`/g, ""],
	[/before the first init/g, "before the first task.md"],
];
export const agyText = (text: string) => REPLACEMENTS.reduce((out, [from, to]) => out.replace(from, to), text);

// What the hook keeps per root conversation: the core's saved entries, its delegate records, the prompt text each
// conversation was last given, and how many stop reminders the lead got in the conversation.
// `mirrored`: the lead's task.md list as the plugin last mirrored it, which a write's gate compares with (the file on disk may have changed through the shell).
// `spawns`: each lead spawn between its PreToolUse and PostToolUse, by call id: when it started and the prompt it reserved, which the
// next event's process replays into core so a parallel spawn of the same item is refused.
// `told`: each prompt section by `<conversation>:<section>`, as last injected, so a section is injected again only when it changed.
// `seen`: when the last event of any conversation of this root ran. `hookRead`: when Kata's contract hook status was last read conclusively
// (cleared after `RESUME_GAP_MS` without an event), `hookTried` the last attempt, `hookNotice` the missing-hook line owed to the lead's next injected step, `hookShown` the line last given (a recheck owes the same line again only after the hook was seen installed in between).
type Spawn = { at: number; prompt?: string };
type State = { entries: SavedEntry[]; delegates: DelegateRecord[]; told: Record<string, string>; reminders: number; mirrored?: NativePhase[]; pending: string[]; spawns: Record<string, Spawn>; seen?: number; hookRead?: number; hookTried?: number; hookNotice?: string; hookShown?: string };

const SPAWN_TTL = 3_000;

// Installed plugin hooks receive PLUGIN_DATA; otherwise use the user's state folder.
const dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.XDG_STATE_HOME || path.join(process.env.HOME || ".", ".local", "state"), "kata-antigravity");
const fileOf = (id: string) => path.join(dataRoot(), `${id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 160) || "unknown"}.json`);
const childRootFile = (id: string) => path.join(dataRoot(), `child-${createHash("sha256").update(id).digest("hex")}.root`);

async function load(id: string): Promise<State> {
	const raw = await readFile(fileOf(id), "utf8").catch(error => { if (error.code === "ENOENT") return "{}"; throw error; });
	const saved = JSON.parse(raw);
	if (typeof saved.version === "number" && saved.version > 1) throw new Error("Antigravity state was written by a newer plugin.");
	return { entries: saved.entries ?? [], delegates: saved.delegates ?? [], told: saved.told ?? {}, reminders: saved.reminders ?? 0, mirrored: saved.mirrored, pending: saved.pending ?? [], spawns: saved.spawns ?? {}, seen: saved.seen, hookRead: saved.hookRead, hookTried: saved.hookTried, hookNotice: saved.hookNotice, hookShown: saved.hookShown };
}

async function save(id: string, state: State): Promise<void> {
	const target = fileOf(id), temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	await writeFile(temporary, JSON.stringify({ ...state, version: 1 }));
	await rename(temporary, target);
}

const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

// A lead and its children run hooks at once, in separate processes: one event of a root conversation at a time. A lock
// whose owner died is taken over; a wait past the hook's budget throws, which the entry point answers with `ask`.
async function locked<T>(id: string, run: () => Promise<T>): Promise<T> {
	await mkdir(dataRoot(), { recursive: true });
	const lock = `${fileOf(id)}.lock`, owner = path.join(lock, "owner"), token = `${process.pid}:${Math.random().toString(36).slice(2)}`;
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		let made = false;
		try { await mkdir(lock); made = true; }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
		if (made) {
			// Removed by another process before the owner landed: wait and try again.
			if (await writeFile(owner, token).then(() => true, () => false)) break;
		} else {
			const held = await readFile(owner, "utf8").catch(() => "");
			const seen = await stat(lock).catch(() => undefined);
			// Stale: its owner's process is gone, or it names no process (none written yet, or torn) and the lock is a second old.
			// Owner and inode are read again just before removing it, which narrows (does not close) the window for removing a newer lock.
			const pid = Number(held.split(":", 1)[0]);
			const stale = seen && (pid > 0 ? !running(pid) : Date.now() - seen.mtimeMs >= 1_000);
			if (stale && await readFile(owner, "utf8").catch(() => "") === held && (await stat(lock).catch(() => undefined))?.ino === seen.ino) await rm(lock, { recursive: true, force: true });
		}
		if (Date.now() > deadline) throw new Error("Timed out waiting for the Antigravity state lock.");
		await new Promise(resolve => setTimeout(resolve, 20));
	}
	try { return await run(); }
	// A lock that cannot be removed (EPERM, EBUSY) must not turn an answer the work already gave into a failure: its owner is this process, which is about to end, so the next event takes it over as stale.
	finally { if (await readFile(owner, "utf8").catch(() => "") === token) await rm(lock, { recursive: true, force: true }).catch(error => process.stderr.write(`kata-antigravity: could not remove ${lock}: ${error instanceof Error ? error.message : String(error)}\n`)); }
}

// A lead's next turn or stop means agy has decided every spawn it left pending (a PostToolUse would have removed the ran ones): the rest never ran.
const decided = (state: State, event: HookEvent, child?: string): State => (!child && (event.hookEventName === "PreInvocation" || event.hookEventName === "Stop") && (state.spawns = {}), state);

// Who answers the event: the work (once its function has returned) or the budget's timer. The first to set it wins, and both set it in
// one synchronous step, so an answer the timer printed is never saved as given and one the work printed is never replaced.
type Claim = { who?: "work" | "late" };

type Run = { core: KataCore; root: KataCore; ctx: HostContext; state: State; rootId: string; child?: string };

// Waits, outside the lock, for the lead's PostToolUse to bind this exact child: through its root's state when its events name the
// root, through every root's pending spawns when they do not (until its child-to-lead record appears). A wait that runs out proceeds as before.
async function awaitSpawn(event: HookEvent, id: string): Promise<void> {
	for (const deadline = Date.now() + SPAWN_TTL; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 25))) {
		const rootId = rootOf(event), rootless = rootId === id && !event.rootConversationId;
		if (rootId === id && !rootless) return;
		const roots = rootless ? (await readdir(dataRoot()).catch(() => [] as string[])).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)).filter(root => root !== id) : [rootId];
		const states = await Promise.all(roots.map(root => (rootless ? load(root) : locked(root, () => load(root))).catch(() => undefined)));
		if (!states.some(state => state && !state.delegates.some(record => record.id === id) && Object.values(state.spawns).some(({ at }) => Date.now() - at < SPAWN_TTL))) return;
	}
}

// The core for one event: the lead's, or the delegate core of a child conversation. Its entries and delegate records are
// saved when the event is done.
async function withCore<T>(event: HookEvent, deadline: number, claim: Claim, fn: (run: Run) => Promise<T>): Promise<T> {
	const id = String(event.conversationId || rootOf(event));
	exportTranscriptSession(NAMESPACE, id);
	await awaitSpawn(event, id);
	const rootId = rootOf(event), child = id !== rootId ? id : undefined;
	return locked(rootId, async () => {
		const state = decided(await load(rootId), event, child);
		const records = new Map(state.delegates.map(record => [record.id, record]));
		const log = entryLog({ entries: state.entries, save: async entries => { state.entries = entries; }, debug: () => {} });
		const root = createKataCore({
			platform: nodePlatform,
			exec: (file, args, options) => execKata(file, args, { cwd: options.cwd, timeout: options.timeout, env: options.env }),
			appendEntry: (type, data) => log.append(type, data),
			delegateStore: recordStore(() => records, ctx => ctx?.agent?.id ? records.get(ctx.agent.id) : undefined),
			isMain: ctx => !ctx?.agent,
		}, {
			namespace: NAMESPACE,
			executable: process.env.KATA_EXECUTABLE || "kata",
			executableVars: ["KATA_EXECUTABLE"],
			native: true,
			wording: WORDING,
		});
		const ctx = hostContext({ cwd: cwdOf(event), id, entries: () => log.entries, ...(child ? { delegate: child } : {}) });
		ctx.ui = { notify: message => state.pending.push(message) };
		const core = child ? root.delegate(child) : root;
		await core.session.start(ctx, { wait: 2_000 }).catch(() => undefined);
		// Kata's contract hook is read at the lead's first event, and again at the first one after the conversation sat idle (a resume has no
		// SessionStart). Only a hook that is plainly not installed is reported: a status that could not be read is tried again later.
		const now = Date.now();
		if (state.seen !== undefined && now - state.seen > RESUME_GAP_MS) state.hookRead = state.hookTried = undefined;
		state.seen = now;
		if (!child && state.hookRead === undefined && (state.hookTried === undefined || now - state.hookTried > HOOK_RETRY_MS)) {
			state.hookTried = now;
			const hook = await root.session.agentHook(ctx, NAMESPACE).catch(() => undefined);
			if (hook && hook.kind !== "unknown") {
				state.hookRead = now;
				const line = hook.kind !== "hook" && hook.kind !== "loaded" ? `Kata's contract hook for Antigravity is missing: ${hookText(hook, NAMESPACE)}.` : undefined;
				if (!line) state.hookShown = undefined;
				state.hookNotice = line && line !== state.hookShown ? line : undefined;
			}
		}
		try { return await fn({ core, root, ctx, state, rootId, child }); }
		finally {
			// Claimed before any await: past the budget the answer is already agy's, and what this event did is not saved.
			const lost = claim.who === "late";
			if (!lost) claim.who = "work";
			if (!lost) {
				// The process ends with the event: the work the core queued for it (a delegate's claim, a close) finishes first, within the budget.
				// It ends with the budget, not with a Kata that is still answering.
				const drained = Promise.all([...new Set([root, core])].map(each => each.todo.batch(ctx, async () => {}))).catch(() => undefined);
				let timer: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([drained, new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - 1_000 - Date.now())); })]);
				clearTimeout(timer);
				await log.flush();
				state.entries = log.entries;
				state.delegates = [...records.values()];
				await save(rootId, state);
			}
		}
	});
}

// The first title a checklist lists twice, within a heading or across headings.
const repeated = (items: { content: string }[]) => items.find((item, at) => items.findIndex(other => other.content === item.content) !== at)?.content;

// Agy has no evidence-bearing todo operation. The last item of a reused ticket must be closed in Kata first; the refusal, if any.
// agy abandons a hook after about 30 s and runs the tool, so a `kata show` that does not answer in `antigravityShowMs` is no refusal: the tick is answered `ask`.
// The limit kills a single-process `kata`; a wrapper whose child keeps the output open runs to the event's budget, and the answer is still `ask`.
async function openTicket(items: { content: string; status: NativeStatus }[], before: Map<string, NativeStatus>, ctx: HostContext, event: HookEvent): Promise<string | undefined> {
	const tickets = new Set(items.filter(item => item.status === "completed" && before.has(item.content) && before.get(item.content) !== "completed").map(item => itemTicket(item.content)?.ref).filter((ref): ref is string => !!ref));
	const kata = createKata({ path, exec: (file, args, options) => execKata(file, args, { cwd: options.cwd, timeout: options.timeout, env: options.env }), executable: process.env.KATA_EXECUTABLE || "kata", teammate: () => undefined, ctx: () => ctx, session: () => String(event.conversationId), debug: () => {} });
	for (const ref of tickets) {
		if (items.some(item => item.status !== "completed" && itemTicket(item.content)?.ref === ref)) continue;
		const shown = await kata.show(NO_JOB, ref, cwdOf(event), { timeout: LIMITS.antigravityShowMs }).catch(() => undefined);
		if (shown?.issue.status === "open") return `The last open item of ticket ${ref} cannot be ticked while the ticket is open. Close it first: ${closeCommand(ref)}.`;
	}
}

// Reserves a lead's spawn after replaying the other pending spawns' reservations (each hook event is a new process, so core holds none of
// them); core's own refusal fires when this one is for an item they took. The refusal, if any.
async function reserveSpawn(root: KataCore, state: State, call: string | undefined, prompt: string): Promise<string | undefined> {
	for (const [other, spawn] of Object.entries(state.spawns)) if (other !== call && spawn.prompt !== undefined) await root.delegates.reserve([spawn.prompt], other, NO_JOB);
	return root.delegates.reserve([prompt], call, NO_JOB);
}

async function preToolUse({ core, root, ctx, state, child }: Run, event: HookEvent): Promise<HookResult> {
	const name = event.toolCall?.name, args = event.toolCall?.args ?? {};
	// A child that runs again after its Stop (answered after a question, say) takes back that exit, or resumes a record already handed back.
	if (child) await root.delegates.retryAssignment(child, NO_JOB);
	if (name === "invoke_subagent") {
		// A child's own subagents run untracked; a lead's spawn is refused only for what core refuses (a task another session holds).
		if (child || typeof args.Prompt !== "string") return ASK;
		await root.tools.call(ctx, { startsChild: true });
		const refused = await reserveSpawn(root, state, event.toolCall?.id, args.Prompt);
		if (!refused && typeof event.toolCall?.id === "string") state.spawns[event.toolCall.id] = { at: Date.now(), prompt: args.Prompt };
		return refused ? deny(agyText(refused)) : ASK;
	}
	const file = taskFile(event);
	if (file) {
		const current = await readFile(file, "utf8").catch(() => "");
		const proposed = applyEdit(current, args);
		if (proposed === undefined) return ASK;
		const previous = state.mirrored ?? parseTask(current), next = parseTask(proposed);
		const before = new Map(previous.flatMap(phase => phase.tasks.map(item => [item.content, item.status] as const)));
		const items = next.flatMap(phase => phase.tasks);
		const twice = repeated(items);
		if (twice) return deny(`Task "${twice}" is listed more than once in task.md. Give each task its own title.`);
		const newlyDone = items.find(item => item.status === "completed" && !before.has(item.content));
		if (newlyDone) return deny(`Add "${newlyDone.content}" as [ ] first, then close its issue with kata close before ticking it [x].`);
		for (const op of previous.length ? ["init", "done"] : ["done"]) {
			const refusal = await core.todo.applyRefusal(ctx, { op, previous, next });
			if (refusal) return deny(agyText(refusal));
		}
		const open = await openTicket(items, before, ctx, event);
		return open ? deny(open) : ASK;
	}
	const call = coreCall(event);
	if (!call) return ASK;
	const refused = await core.tools.refGuard(ctx, call);
	if (refused) return deny(refused);
	if (call.tool !== "bash") return ASK;
	const command = args.CommandLine as string;
	let routed: string;
	if (!child) routed = core.shell.withTranscript(command, { env: nodePlatform.env, agent: NAMESPACE, id: String(event.conversationId) });
	else {
		const assignment = core.delegates.assignment(ctx), binding = assignment?.binding;
		try {
			const where = binding ? await delegateWhere(nodePlatform, core.shell, command, cwdOf(event), binding.workspace) : undefined;
			const pinned = await core.delegates.pinnedEnv(command, cwdOf(event), binding?.parent);
			routed = core.shell.delegate(command, state.delegates.find(record => record.id === child)?.teammate ?? teammateFor(child, rootOf(event)), binding, { env: nodePlatform.env, agent: NAMESPACE, id: child }, pinned, where);
		} catch (error) { return deny(error instanceof Error ? error.message : String(error)); }
	}
	return routed === command ? ASK : { ...ASK, overwrite: { CommandLine: routed } };
}

async function postToolUse({ core, root, ctx, state, rootId, child }: Run, event: HookEvent): Promise<void> {
	const name = event.toolCall?.name, args = event.toolCall?.args ?? {};
	if (name === "invoke_subagent" && !child && typeof event.toolCall?.id === "string") delete state.spawns[event.toolCall.id];
	if (event.error) return;
	if (name === "invoke_subagent" && !child) {
		const id = childConversation(event.result);
		// What PreToolUse reserved ended with its process: the start matches the prompt again.
		if (id) {
			await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: String(args.Prompt ?? ""), name: args.Role, agent: args.TypeName }, NO_JOB);
			const target = childRootFile(id), temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
			await writeFile(temporary, rootId);
			await rename(temporary, target);
		}
		return;
	}
	// A child's message to its lead is its hand-back.
	if (name === "send_message" && child && args.Recipient === rootId && typeof args.Message === "string") {
		await root.delegates.apply({ type: "reported", id: child, text: args.Message }, NO_JOB);
		return;
	}
	const file = taskFile(event);
	if (file) {
		// The write happened: the plan follows the file as it now is.
		const list = parseTask(await readFile(file, "utf8").catch(() => ""));
		await core.todo.mirror(ctx, list);
		const notice = await core.todo.notice(ctx, list);
		if (notice) state.pending.push(agyText(notice));
		state.mirrored = list;
		return;
	}
	const call = coreCall(event);
	if (call) await core.tools.result(ctx, { toolName: call.tool, input: call.input, content: event.result, ...(call.tool === "bash" ? { details: { exitCode: exitCode(event.result) } } : {}) });
}

// What a model invocation is given: the plan rules, the plan, the inbox and a child's assignment, when it changed.
async function preInvocation({ core, root, ctx, state, child }: Run, event: HookEvent): Promise<HookResult> {
	// A child's turn after its Stop (woken by the lead's answer) resumes its record before its assignment is shown again.
	if (child) await root.delegates.woken(child, NO_JOB);
	const { sections } = await core.session.beforePrompt(ctx, { contract: false, inbox: true });
	const notice = child ? "" : await core.todo.view(ctx);
	const pending = child ? [] : state.pending.splice(0);
	const id = String(event.conversationId);
	// Each section is injected when it changed since it was last injected, so the rules, which never change, go in once.
	const changed = (name: string, text: string | undefined) => {
		const key = `${id}:${name}`;
		if (!text || state.told[key] === text) return "";
		state.told[key] = text;
		return text;
	};
	const hook = child || !state.hookNotice ? "" : state.hookNotice;
	if (hook) { state.hookShown = hook; state.hookNotice = undefined; }
	const text = [
		changed("assignment", sections.assignment), changed("inbox", sections.inbox), changed("rules", sections.todoRules && agyText(sections.todoRules)),
		changed("plan", sections.plan), changed("notice", notice && agyText(notice)),
	].filter(Boolean);
	const message = [...pending, ...text, hook].filter(Boolean).join("\n\n");
	return message ? { injectSteps: [{ systemMessage: { systemMessage: message } }] } : {};
}

async function onStop({ core, root, ctx, state, child }: Run, event: HookEvent): Promise<HookResult> {
	if (child) {
		// A child idle with its own subagents still running (`fullyIdle: false`) has not ended.
		if (event.fullyIdle !== false) await root.delegates.apply({ type: "exited", id: child, outcome: "ended" }, NO_JOB);
		return {};
	}
	// A turn that still has running subagents (`fullyIdle: false`), was cancelled or continues on its own gets no reminder.
	const ended = event.fullyIdle !== false && !event.continuationActive && String(event.terminationReason ?? "").toUpperCase() !== "USER_CANCELED";
	if (!ended || state.reminders >= LIMITS.maxReminders) { await core.session.settle(ctx); return {}; }
	let transcript: string;
	try { transcript = await readFile(event.transcriptPath, "utf8"); }
	catch { await core.session.settle(ctx); return {}; }
	const rows = transcript.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
	const last = rows.reverse().find(row => row.source === "MODEL" && row.type === "PLANNER_RESPONSE" && typeof row.content === "string" && row.content.trim());
	const reminder = await core.session.stop(ctx, last ? [{ role: "assistant", content: last.content }] : []);
	if (!reminder) return {};
	state.reminders++;
	return { decision: "continue", reason: agyText(reminder).replace(/\(reminder \d+\//, `(reminder ${state.reminders}/`) };
}

const dispatch = (event: HookEvent, deadline: number, claim: Claim): Promise<HookResult> => {
	switch (event.hookEventName) {
		case "SessionStart": return withCore(event, deadline, claim, async () => ({}));
		case "PreInvocation": return withCore(event, deadline, claim, run => preInvocation(run, event));
		case "PreToolUse": return withCore(event, deadline, claim, run => preToolUse(run, event));
		case "PostToolUse": return withCore(event, deadline, claim, async run => { await postToolUse(run, event); return {}; });
		case "Stop": return withCore(event, deadline, claim, run => onStop(run, event));
		default: return Promise.resolve({});
	}
};

export async function handle(event: HookEvent): Promise<HookResult> {
	const claim: Claim = {};
	const work = dispatch(event, Date.now() + HOOK_LIMITS.budgetMs, claim);
	work.catch(() => undefined);
	let timer: ReturnType<typeof setTimeout> | undefined;
	// The timer answers only for work that has not returned its own answer; one that has is waited for (its save is bounded).
	const late = new Promise<HookResult>(resolve => { timer = setTimeout(() => { if (!claim.who) { claim.who = "late"; resolve(event.hookEventName === "PreToolUse" ? ASK : {}); } }, HOOK_LIMITS.budgetMs); });
	try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

const realPath = (value: string) => { try { return realpathSync(value); } catch { return path.resolve(value); } };
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
	let input = "";
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", chunk => input += chunk);
	process.stdin.on("end", async () => {
		let answer: HookResult;
		try { answer = await handle(JSON.parse(input)); }
		// A hook failure never blocks the agent: a tool call goes ahead untracked.
		catch { answer = /"hookEventName"\s*:\s*"PreToolUse"/.test(input) ? ASK : {}; }
		// Work a late answer left running (a Kata that never replied) ends with the process.
		process.stdout.write(JSON.stringify(answer), () => process.exit(0));
	});
}
