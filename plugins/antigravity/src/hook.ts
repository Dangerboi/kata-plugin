import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { HOST_FACTS, hostSettings } from "../core/settings";
import type { KataCore } from "../core/core-api";
import { dataRoot, fileCore, fileStore, SESSION_KEEP_DAYS, type FileCore, type FileState } from "../core/file-session";
import { PLAN_CLEARED } from "../core/session-ledger";
import type { HostContext } from "../core/host-types";
import { hookText } from "../core/agent-hook";
import type { GuardCall } from "../core/ref-guard";
import { NO_JOB } from "../core/kata-cli";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { execKata, nodePlatform } from "../core/node-host";
import { WORDING } from "./host-wording";

// Antigravity (agy) runs this file once per hook event, as its own process. Each run loads what the core saved for the
// root conversation, runs the core for the event, and saves it again: the core owns the plan mirror, its parent, delegate
// binding and settlement, the inbox and the ref guard. This file reads agy's payloads and shapes agy's answers.

// agy's settings are variables only, read live. The core reads the same registry object.
const settings = hostSettings("antigravity", { variable: name => process.env[name] });
const NAMESPACE = settings.host;

// agy abandons a hook that runs past about 30 s and runs the tool as if no hook had answered. An event gets this long in all: past it
// the answer is the one that lets the tool run (`ask`; `{}` for any other event) and the process ends, whatever Kata is still doing.
// A lock wait stays under it, so an event queued behind a slow one is answered by its own turn, not abandoned with it.
export const HOOK_LIMITS: { budgetMs: number } = { budgetMs: HOST_FACTS.antigravity.budgetsMs.hook };
const LOCK_WAIT_MS = HOST_FACTS.antigravity.budgetsMs.lockWait;
// A conversation with no event for this long was left and resumed (agy sends no SessionStart for a resume): Kata's hook is read again.
const RESUME_GAP_MS = 10 * 60_000;
// An unreadable Kata hook status is tried again no sooner than this.
const HOOK_RETRY_MS = 60_000;

export type HookEvent = Record<string, any>;
type HookResult = Record<string, unknown>;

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
function taskFile(event: HookEvent): string | undefined {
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
	return store().readSync(childRootName(id)) || id;
};
const cwdOf = (event: HookEvent) => typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();

// agy's shell, write and edit calls in the core's one call shape (`GuardCall`).
function guardCall(event: HookEvent): GuardCall | undefined {
	const args = event.toolCall?.args ?? {};
	switch (event.toolCall?.name) {
		case "run_command": return typeof args.CommandLine === "string" ? { shell: { command: args.CommandLine, cwd: cwdOf(event) } } : undefined;
		case "write_file": return typeof args.Content === "string" ? { changes: [{ file: str(args.Path), text: args.Content }] } : undefined;
		case "edit_file": return { changes: (Array.isArray(args.Edits) ? args.Edits : [args]).flatMap((edit: any) => typeof edit?.Replacement === "string" ? [{ file: str(args.Path), text: edit.Replacement, old: str(edit.Target) }] : []) };
		default: return undefined;
	}
}
const str = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

// What the hook keeps per root conversation besides what every file-backed host does (the core's saved entries, its delegate records, what the model of each conversation holds, the
// notices owed, the lead spawns between their PreToolUse and PostToolUse, which the next event's process puts back in force so a parallel spawn of the same item is refused):
// the lead's task.md list as the plugin last mirrored it, which a write's gate compares with (the file on disk may have changed through the shell), whether the lead's last Stop
// ended its turn (the next invocation is then the person's), when the last event of any conversation of this root ran, when Kata's contract hook status was last read conclusively
// (cleared after `RESUME_GAP_MS` without an event), the last attempt, the missing-hook line owed to the lead's next injected step, and the line last given (a recheck owes the same
// line again only after the hook was seen installed in between).
type State = FileState & { mirrored?: NativePhase[]; turnEnded?: true; seen?: number; hookRead?: number; hookTried?: number; hookNotice?: string; hookShown?: string };

// A spawn the lead left pending ends with its next turn or stop (see `decided`); a child waits this long for its PostToolUse to bind it.
const SPAWN_TTL = 3_000;

const store = () => fileStore(dataRoot("kata-antigravity"));
const childRootName = (id: string) => `child-${createHash("sha256").update(id).digest("hex")}.root`;

const stateOf = (value: Partial<State> | undefined): State => ({ ...value, entries: value?.entries ?? [], delegates: value?.delegates ?? [] });

async function load(id: string): Promise<State> {
	const { value, moved } = await store().load<State>(id);
	if (moved) process.stderr.write(`kata-antigravity: the saved state of conversation ${id} could not be read; it was moved to ${moved} and the conversation starts again.\n`);
	return stateOf(value);
}

// A lead's next turn or stop means agy has decided every spawn it left pending (a PostToolUse would have removed the ran ones): the rest never ran.
function decided(state: State, event: HookEvent, child?: string): State {
	if (!child && (event.hookEventName === "PreInvocation" || event.hookEventName === "Stop")) delete state.pending;
	return state;
}

// Who answers the event: the work (once its function has returned) or the budget's timer. The first to set it wins, and both set it in
// one synchronous step, so an answer the timer printed is never saved as given and one the work printed is never replaced.
type Claim = { who?: "work" | "late" };

type Run = { core: KataCore; root: KataCore; ctx: HostContext; state: State; files: FileCore; rootId: string; child?: string };

// Waits, outside the lock, for the lead's PostToolUse to bind this exact child: through its root's state when its events name the
// root, through every root's pending spawns when they do not (until its child-to-lead record appears). A wait that runs out proceeds as before.
async function awaitSpawn(event: HookEvent, id: string): Promise<void> {
	for (const deadline = Date.now() + SPAWN_TTL; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 25))) {
		const rootId = rootOf(event), rootless = rootId === id && !event.rootConversationId;
		if (rootId === id && !rootless) return;
		const roots = rootless ? (await store().sessions()).filter(root => root !== id) : [rootId];
		const states = await Promise.all(roots.map(root => (rootless ? store().load<State>(root, { aside: false }).then(({ value }) => value && stateOf(value)) : store().locked(root, LOCK_WAIT_MS, () => load(root))).catch(() => undefined)));
		if (!states.some(state => state && !state.delegates.some(record => record.id === id) && (state.pending ?? []).some(({ at }) => Date.now() - at < SPAWN_TTL))) return;
	}
}

// The core for one event: the lead's, or the delegate core of a child conversation. Its entries and delegate records are
// saved when the event is done.
async function withCore<T>(event: HookEvent, deadline: number, claim: Claim, fn: (run: Run) => Promise<T>): Promise<T> {
	const id = String(event.conversationId || rootOf(event));
	await awaitSpawn(event, id);
	const rootId = rootOf(event), child = id !== rootId ? id : undefined;
	return store().locked(rootId, LOCK_WAIT_MS, async lock => {
		const state = decided(await load(rootId), event, child);
		const file = fileCore({
			state,
			save: async entries => { state.entries = entries; },
			settings,
			options: { mirror: true, autoStart: false, widget: false, parkedSweep: false, blockedStatus: false, recordRuns: false, entersEarly: true, wording: WORDING },
			pendingKeepMs: Number.POSITIVE_INFINITY,
		});
		const { root } = file;
		const ctx = file.contextOf({ cwd: cwdOf(event), id, ...(child ? { delegate: child } : {}) });
		const core = child ? root.delegate(child) : root;
		await core.session.start(ctx, { wait: 2_000 }).catch(file.debug);
		// Kata's contract hook is read at the lead's first event, and again at the first one after the conversation sat idle (a resume has no
		// SessionStart). Only a hook that is plainly not installed is reported: a status that could not be read is tried again later.
		const now = Date.now();
		if (state.seen !== undefined && now - state.seen > RESUME_GAP_MS) state.hookRead = state.hookTried = undefined;
		state.seen = now;
		if (!child && state.hookRead === undefined && (state.hookTried === undefined || now - state.hookTried > HOOK_RETRY_MS)) {
			state.hookTried = now;
			const hook = await root.session.agentHook(ctx, NAMESPACE).catch(file.debug);
			if (hook && hook.kind !== "unknown") {
				state.hookRead = now;
				const line = hook.kind !== "hook" && hook.kind !== "loaded" ? `Kata's contract hook for Antigravity is missing: ${hookText(hook, NAMESPACE)}.` : undefined;
				if (!line) state.hookShown = undefined;
				state.hookNotice = line && line !== state.hookShown ? line : undefined;
			}
		}
		try { return await fn({ core, root, ctx, state, files: file, rootId, child }); }
		finally {
			// Claimed before any await: past the budget the answer is already agy's, and what this event did is not saved.
			const lost = claim.who === "late";
			if (!lost) {
				claim.who = "work";
				// The process ends with the event: the work the core queued for it (a delegate's claim, a close) finishes first, within the budget.
				// It ends with the budget, not with a Kata that is still answering.
				await Promise.all([...new Set([root, core])].map(each => each.tools.idle(Math.max(0, deadline - 1_000 - Date.now())))).catch(() => undefined);
				await file.log.flush();
				await lock.save(() => file.capture());
			}
		}
	});
}

async function preToolUse({ core, root, ctx, state, child }: Run, event: HookEvent): Promise<HookResult> {
	const name = event.toolCall?.name, args = event.toolCall?.args ?? {};
	// A child that runs again after its Stop (answered after a question, say) takes back that exit, or resumes a record already handed back.
	if (child) await root.delegates.retryAssignment(child, NO_JOB);
	if (name === "invoke_subagent") {
		// A child's own subagents run untracked; a lead's spawn is refused only for what core refuses (a task another session holds).
		if (child || typeof args.Prompt !== "string") return ASK;
		await root.tools.call(ctx, { startsChild: true });
		// Each event is a new process, so core holds none of the other pending spawns' reservations until they are put back in force; its own refusal fires when this spawn is for an item they took.
		await root.delegates.replay(NO_JOB);
		const refused = await root.delegates.reserve([args.Prompt], event.toolCall?.id, NO_JOB);
		return refused ? deny(refused) : ASK;
	}
	const file = taskFile(event);
	if (file) {
		const current = await readFile(file, "utf8").catch(() => "");
		const proposed = applyEdit(current, args);
		if (proposed === undefined) return ASK;
		const previous = state.mirrored ?? parseTask(current), next = parseTask(proposed);
		const refusal = await core.todo.listRefusal(ctx, previous, next);
		return refusal ? deny(refusal) : ASK;
	}
	const call = guardCall(event);
	if (!call) return ASK;
	const refused = await core.tools.refGuard(ctx, call);
	if (refused) return deny(refused);
	if (!("shell" in call)) return ASK;
	const command = call.shell.command;
	let routed: string;
	try { routed = await core.shell.route(ctx, command, { cwd: cwdOf(event), ...(child ? { delegate: child, lead: rootOf(event) } : {}) }); }
	catch (error) { return deny(error instanceof Error ? error.message : String(error)); }
	return routed === command ? ASK : { ...ASK, overwrite: { CommandLine: routed } };
}

async function postToolUse({ core, root, ctx, state, files, rootId, child }: Run, event: HookEvent): Promise<void> {
	const name = event.toolCall?.name, args = event.toolCall?.args ?? {};
	if (name === "invoke_subagent" && !child && typeof event.toolCall?.id === "string") root.delegates.release(event.toolCall.id);
	if (event.error) return;
	if (name === "invoke_subagent" && !child) {
		const id = childConversation(event.result);
		// What PreToolUse reserved ended with its process: the start matches the prompt again.
		if (id) {
			await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: String(args.Prompt ?? ""), name: args.Role }, NO_JOB);
			await store().write(childRootName(id), rootId);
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
		if (notice) files.owed.owe(notice, undefined, true);
		state.mirrored = list;
		return;
	}
	const call = guardCall(event);
	if (call) await core.tools.result(ctx, "shell" in call ? { toolName: "bash", input: call.shell, content: event.result, details: { exitCode: exitCode(event.result) } } : { toolName: "write", input: {}, content: event.result });
}

// What a model invocation is given: the plan rules, the plan, the inbox and a child's assignment, when they changed since the conversation last held them.
async function preInvocation({ core, root, ctx, files, state, child }: Run, event: HookEvent): Promise<HookResult> {
	// A child's turn after its Stop (woken by the lead's answer) resumes its record before its assignment is shown again.
	if (child) await root.delegates.woken(child, NO_JOB);
	// agy sends no event for the person's prompt: the first invocation after a turn ended with no reminder owed is theirs, so the reminder count starts again.
	if (!child && state.turnEnded) { state.turnEnded = undefined; root.session.input(); }
	const { sections } = await core.session.beforePrompt(ctx, { contract: false, inbox: true });
	const notice = child ? "" : await core.todo.view(ctx);
	const owed = child ? { messages: [], mark: () => undefined } : files.owed.due();
	const hook = child || !state.hookNotice ? "" : state.hookNotice;
	const sent = root.session.ledger.unsent(String(event.conversationId), [
		{ name: "assignment", text: sections.assignment }, { name: "inbox", text: sections.inbox }, { name: "rules", text: child ? undefined : sections.todoRules },
		{ name: "plan", text: sections.plan, cleared: PLAN_CLEARED }, { name: "notice", text: notice },
	]);
	const message = [...owed.messages, sent.text, hook].filter(Boolean).join("\n\n");
	owed.mark();
	sent.mark();
	if (hook) { state.hookShown = hook; state.hookNotice = undefined; }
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
	if (!ended) { await core.session.settle(ctx); return {}; }
	let reminder: string | undefined;
	try {
		const transcript = await readFile(event.transcriptPath, "utf8");
		const rows = transcript.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
		const last = rows.reverse().find(row => row.source === "MODEL" && row.type === "PLANNER_RESPONSE" && typeof row.content === "string" && row.content.trim());
		reminder = await core.session.stop(ctx, last ? [{ role: "assistant", content: last.content }] : []);
	} catch { await core.session.settle(ctx); }
	if (reminder) return { decision: "continue", reason: reminder };
	state.turnEnded = true;
	return {};
}

// Conversations nobody has touched for a month leave their files behind (and the root of each child they started).
async function prune(current: string): Promise<void> {
	const own = path.basename(store().fileOf(current));
	await store().prune({ keep: name => name === own || name.startsWith(`${own}.`), expired: (_name, age) => age > SESSION_KEEP_DAYS * 86_400_000 });
}

const dispatch = (event: HookEvent, deadline: number, claim: Claim): Promise<HookResult> => {
	switch (event.hookEventName) {
		case "SessionStart": return withCore(event, deadline, claim, async ({ files, rootId }) => { await prune(rootId).catch(files.debug); return {}; });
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
	const answer = async (): Promise<HookResult> => {
		try { return await handle(JSON.parse(input)); }
		// A hook failure never blocks the agent: a tool call goes ahead untracked.
		catch { return /"hookEventName"\s*:\s*"PreToolUse"/.test(input) ? ASK : {}; }
	};
	// Work a late answer left running (a Kata that never replied) ends with the process.
	process.stdin.on("end", () => { void answer().then(result => process.stdout.write(JSON.stringify(result), () => process.exit(0))); });
}
