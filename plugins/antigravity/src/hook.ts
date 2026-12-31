import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { hostSettings } from "../core/settings";
import { LIMITS } from "../core/limits";
import type { KataCore } from "../core/core-api";
import { CALL_KEEP_MS, dataRoot, fileCore, fileStore, namesKata, versionCache, type FileCore, type FileState } from "../core/file-session";
import { inboxSection, PLAN_CLEARED } from "../core/session-ledger";
import type { HostContext } from "../core/host-types";
import type { GuardCall } from "../core/ref-guard";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { dropFinishedRuns, execKata, hostRunGone, loseHostRuns, recordRun, spawnDetached, type HostRun } from "../core/node-host";
import { WORDING } from "./host-wording";
import { supplierOf, unclearText, type Supplier } from "../core/agent-hook";

// Antigravity (agy) runs this file once per hook event, as its own process: it loads the root conversation's saved state, runs the core, and saves again.

// agy's settings are variables only, read live.
const settings = hostSettings("antigravity", { variable: name => process.env[name] });
const NAMESPACE = settings.host;

// agy abandons a hook that runs past about 30 s and runs the tool as if no hook had answered, so past this budget the answer is `ask` (`{}` for other events).
// A lock wait stays under it, so an event queued behind a slow one gets its own turn.
const HOOK_BUDGET_MS = LIMITS.fileHookAntigravityMs;
const LOCK_WAIT_MS = HOOK_BUDGET_MS - 4_000;
// A conversation with no event for this long was left and resumed (agy sends no SessionStart for a resume): Kata's hook is read again.
const RESUME_GAP_MS = 10 * 60_000;
const HOOK_RETRY_MS = 60_000;
const TASK_UNREADABLE = "Kata could not read task.md after that edit, so none of it was recorded. Save task.md again.";

export type HookEvent = Record<string, any>;
type HookResult = Record<string, unknown>;

// agy 1.5.23 denies a tool when a PreToolUse answer has no decision; `ask` lets it run as if no hook had answered.
const ASK = { decision: "ask" } as const;
const deny = (reason: string): HookResult => ({ decision: "deny", reason });

// task.md checklist lines: `[ ]` pending, `[/]` in progress, `[x]` done. A heading names the phase of the lines below it.
const MARKS: Record<string, NativeStatus> = { " ": "pending", "/": "in_progress", x: "completed", X: "completed" };
export function parseTask(text: string): NativePhase[] {
	const phases: NativePhase[] = [];
	let name: string | undefined;
	for (const line of text.split(/\r?\n/)) {
		const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
		if (heading) { name = heading[1]; continue; }
		const item = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([ /xX])\]\s+(.+?)\s*$/.exec(line);
		if (!item) continue;
		let phase = phases.at(-1);
		// A `# Tasks` heading is not the placeholder of the items above any heading.
		if (phase?.name !== (name ?? "Tasks") || phase.unnamed && name) phases.push(phase = { name: name ?? "Tasks", ...(name ? {} : { unnamed: true }), tasks: [] });
		phase.tasks.push({ content: item[2], status: MARKS[item[1]] });
	}
	return phases;
}

// The file text a write_file or edit_file call leaves: `Content` (the whole file), `Target`/`Replacement`, or `Edits: [{Target, Replacement}]`.
// Undefined when the call is none of these or a target is missing (agy refuses that edit itself).
function applyEdit(current: string, args: Record<string, any>): string | undefined {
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
function childConversation(result: unknown): string | undefined {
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

// Per-root extras: the task.md list as last mirrored (a write's gate compares with it; the shell may have changed the file), whether the lead's last Stop ended its turn,
// when the last event ran, and when Kata's contract hook status was last read conclusively (cleared after `RESUME_GAP_MS`) and last tried.
// `supply`: with KATA_ANTIGRAVITY_CONTRACT on, who supplies the contract and KATA_REF's session attention, as the lead conversation's SessionStart decided from Kata's hook status.
// `runs`: the agy process each subagent runs in, for a later process of the conversation to tell that it is gone.
type State = FileState & { mirrored?: NativePhase[]; turnEnded?: true; seen?: number; hookRead?: number; hookTried?: number; supply?: { contract: Supplier; attention: Supplier }; runs?: Record<string, HostRun> };

// A child's Stop that gave up waiting for the lead's bind leaves a detached drain, which binds the lead and posts the report within this long.
const DRAIN_MS = 30_000;
// One attempt of the drain holds the session lock for at most this long (its bind wait, then the work it queued), well under a lead event's `LOCK_WAIT_MS`, and the lock is free for `DRAIN_PAUSE_MS` before the next.
const DRAIN_HOLD_MS = 10_000;
const DRAIN_PAUSE_MS = 500;
// A drain attempt waits this long at most for the session lock, which it takes politely: never while a lead event is polling for it.
const DRAIN_LOCK_WAIT_MS = 1_000;

// A child waits this long for the lead's PostToolUse to bind it.
const SPAWN_TTL = 3_000;

const store = () => fileStore(dataRoot("kata-antigravity"));
const childRootName = (id: string) => `child-${createHash("sha256").update(id).digest("hex")}.root`;

const stateOf = (value: Partial<State> | undefined): State => {
	// A list an earlier version saved does not mark the placeholder: a lone `Tasks` phase is taken for it.
	const [phase, more] = value?.mirrored ?? [];
	if (phase?.name === "Tasks" && !more) phase.unnamed = true;
	return { ...value, entries: value?.entries ?? [], delegates: value?.delegates ?? [] };
};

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

// Who answers the event: the work or the budget's timer; the first to set it wins. `now` is the event's clock; `spawnPending` is told each time a child's wait finds the lead's spawn still unbound.
// `startWait`: how long the event waits for the session's bind (null: no bind); `drain`: set by a child's Stop that left a report waiting, which the hook then hands to a detached drain.
type Claim = { who?: "work" | "late"; now: () => number; spawnPending?: () => void; startWait?: (root: KataCore) => number | null; lockWaitMs?: number; polite?: true; locked?: true; drain?: { rootId: string; cwd: string } };
// `spawnDrain`: starts the detached drain (a process of this hook's own); tests replace it.
export type HandleOptions = { budgetMs?: number; now?: () => number; spawnPending?: () => void; spawnDrain?: (rootId: string, cwd: string) => void };

type Run = { core: KataCore; root: KataCore; ctx: HostContext; state: State; files: FileCore; rootId: string; claim: Claim; child?: string };

// Whether the event needs nothing of Kata: a tool call that neither writes the lead's plan nor starts a subagent, and runs no command that names Kata.
function asksNothing(event: HookEvent): boolean {
	const name = event.toolCall?.name;
	if ((event.hookEventName !== "PreToolUse" && event.hookEventName !== "PostToolUse") || name === "invoke_subagent" || taskFile(event)) return false;
	const command = event.toolCall?.args?.CommandLine;
	return name !== "run_command" || (typeof command === "string" && !namesKata(command, settings.executable));
}

// Waits, outside the lock, for the lead's PostToolUse to bind this child: through its root's state, or every root's pending spawns when its events name no root.
async function awaitSpawn(event: HookEvent, id: string, { now, spawnPending }: Claim): Promise<void> {
	for (const deadline = now() + SPAWN_TTL; now() < deadline; await new Promise(resolve => setTimeout(resolve, 25))) {
		const rootId = rootOf(event), rootless = rootId === id && !event.rootConversationId;
		if (rootId === id && !rootless) return;
		const roots = rootless ? (await store().sessions()).filter(root => root !== id) : [rootId];
		const states = await Promise.all(roots.map(root => (rootless ? store().load<State>(root, { aside: false }).then(({ value }) => value && stateOf(value)) : store().locked(root, LOCK_WAIT_MS, () => load(root))).catch(() => undefined)));
		if (!states.some(state => state && !state.delegates.some(record => record.id === id) && (state.pending ?? []).some(({ at }) => now() - at < SPAWN_TTL))) return;
		spawnPending?.();
	}
}

// The lead's core or a child's delegate core; its entries and delegate records are saved when the event is done.
async function withCore<T>(event: HookEvent, deadline: number, claim: Claim, fn: (run: Run) => Promise<T>): Promise<T> {
	const id = String(event.conversationId || rootOf(event));
	await awaitSpawn(event, id, claim);
	const rootId = rootOf(event), child = id !== rootId ? id : undefined;
	return store().locked(rootId, claim.lockWaitMs ?? LOCK_WAIT_MS, async lock => {
		claim.locked = true;
		const state = decided(await load(rootId), event, child);
		// Once the lock is let go, what the core still has running (a bind that outran its wait, a queued drain) starts no new Kata call: the next attempt or a lead event holds it then, and what this core did would be neither saved nor ordered with theirs. A `kata` process already started is not stopped and may finish after the next holder took the lock.
		let released = false;
		const file = fileCore({
			state,
			host: { exec: (...args) => released ? Promise.reject(new Error("the session lock was released")) : execKata(...args), versions: versionCache(store()) },
			save: async entries => { state.entries = entries; },
			settings,
			options: { perEventProcess: true, mirror: true, wholeList: true, wording: WORDING, delegateHost: { endsUntold: true } },
			pendingKeepMs: CALL_KEEP_MS,
		});
		const { root } = file;
		// Saved before each create of a listed step. Past the budget nothing is saved, so nothing is made either; once the lock is let go the state is another holder's.
		root.todo.recovery.writer(async () => {
			if (claim.who === "late") root.todo.recovery.freeze();
			else if (!released && !await lock.save(() => file.capture())) throw new Error("the record was not saved: the session lock is no longer this hook's");
		});
		const ctx = file.contextOf({ cwd: cwdOf(event), id, ...(child ? { delegate: child } : {}) });
		const core = child ? root.delegate(child) : root;
		const wait = claim.startWait ? claim.startWait(core) : LIMITS.fileStartWaitAntigravityMs;
		// agy sends no SessionStart, so a conversation opens at its lead's first event and the first after an idle gap.
		const opening = !child && !claim.startWait && (state.seen === undefined || claim.now() - state.seen > RESUME_GAP_MS);
		// A plain tool call of a lead whose conversation is open works from the saved state; a child is plain once it is known, assigned and running.
		const agent = child ? root.delegates.agent(child) : undefined;
		let plain = !opening && asksNothing(event) && (!child || (!!agent && !agent.finished && !agent.unassigned));
		if (plain && !child) plain = await root.session.restore(ctx).catch(error => { file.debug(error); return false; });
		// A child's own events say which agy process runs it. A plain tool call looks nothing up.
		if (child && !plain && !claim.startWait) recordRun(state, child, "agy");
		// On a start, a prompt's invocation or a spawn of the lead, the runs of an agy process that is gone ended with it.
		const spawning = event.hookEventName === "PreToolUse" && event.toolCall?.name === "invoke_subagent";
		const judges = !child && !claim.startWait && (spawning || event.hookEventName === "SessionStart" || event.hookEventName === "PreInvocation");
		const handBackLost = async () => {
			if (loseHostRuns(root.delegates, state, hostRunGone)) await core.session.settle(ctx, AbortSignal.timeout(Math.max(0, Math.min(LIMITS.lostSettleMs, deadline - claim.now() - 1_500)))).catch(file.debug);
		};
		if (wait !== null && !plain) await core.session.start(ctx, { wait, ...opening ? { parkedPrMs: () => Math.min(LIMITS.parkedPrHookMs, deadline - claim.now() - 3_000) } : {} }).catch(file.debug);
		// The startup check runs at the lead's first event and the first after an idle gap (agy sends no SessionStart for a resume); an unreadable hook status is retried later. A drain is no event of the lead's.
		const now = claim.now();
		const drain = !!claim.startWait;
		if (!drain && state.seen !== undefined && now - state.seen > RESUME_GAP_MS) state.hookRead = state.hookTried = undefined;
		if (!drain) state.seen = now;
		if (!drain && !child && !plain && state.hookRead === undefined && (state.hookTried === undefined || now - state.hookTried > HOOK_RETRY_MS)) {
			state.hookTried = now;
			// With the switch on, the plugin supplies a missing contract, so a missing hook is no problem to report; a payload without rootConversationId gets nothing supplied, so it is told as with the switch off.
			const [hook] = await Promise.all([root.session.agentHook(ctx, NAMESPACE).catch(file.debug), root.session.startupNotice(ctx, { hook: settings.on("contract") && event.rootConversationId ? undefined : NAMESPACE, status: "" }).catch(file.debug)]);
			if (hook && hook.kind !== "unknown") state.hookRead = now;
		}
		try {
			// A spawn may ask for a lost run's item, so it is handed back first. Elsewhere the event's own work comes first: a hung hand back would hold the queue it waits in.
			if (judges && spawning) await handBackLost();
			const result = await fn({ core, root, ctx, state, files: file, rootId, claim, child });
			if (judges && !spawning) await handBackLost();
			return result;
		}
		finally {
			// Claimed before any await: past the budget the answer is already agy's, and what this event did is not saved.
			const lost = claim.who === "late";
			if (!lost) {
				claim.who = "work";
				// The process ends with the event, so the work the core queued for it finishes first, within the budget.
				await Promise.all([...new Set([root, core])].map(each => each.tools.idle(Math.max(0, deadline - 1_000 - claim.now())))).catch(() => undefined);
				await file.log.flush();
				dropFinishedRuns(root.delegates, state);
				await lock.save(() => file.capture());
				// The record of an update whose last pass took every step is cleared once a save holds what that pass did.
				if (!child && root.todo.recovery.settle()) await lock.save(() => file.capture());
			}
			released = true;
			root.session.halt();
		}
	}, { polite: !!claim.polite });
}

async function preToolUse({ core, root, ctx, state, child }: Run, event: HookEvent): Promise<HookResult> {
	const name = event.toolCall?.name, args = event.toolCall?.args ?? {};
	// A child that runs again after its Stop (answered after a question, say) takes back that exit, or resumes a record already handed back.
	if (child) await root.delegates.retryAssignment(child);
	if (name === "invoke_subagent") {
		// A child's own subagents run untracked; a lead's spawn is refused only for what core refuses (a task another session holds).
		if (child || typeof args.Prompt !== "string") return ASK;
		await root.tools.call(ctx, { startsChild: true });
		// Each event is a new process: put the other pending spawns' reservations back in force so a spawn of the same item is refused.
		await root.delegates.replay();
		const refused = await root.delegates.reserve([args.Prompt], event.toolCall?.id);
		return refused ? deny(refused) : ASK;
	}
	const file = taskFile(event);
	if (file) {
		const current = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? "" : undefined);
		const proposed = applyEdit(current ?? "", args);
		// With no list to compare against (none mirrored, the file unreadable), the gate would take it for empty.
		if (proposed === undefined || current === undefined && !state.mirrored) return ASK;
		const previous = state.mirrored ?? parseTask(current!), next = parseTask(proposed);
		// The spawns still waiting for their children are put back in force, so the list is refused what one of them would be given. Nothing pending, no Kata call.
		// Queued ahead of the list check and not waited for on its own, so a slow Kata is bounded by that check's wait.
		void root.delegates.replay();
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
	if (!child) root.session.ledger.progress();
	if (name === "invoke_subagent" && !child && typeof event.toolCall?.id === "string") root.delegates.release(event.toolCall.id);
	if (event.error) return;
	if (name === "invoke_subagent" && !child) {
		const id = childConversation(event.result);
		// What PreToolUse reserved ended with its process: the start matches the prompt again.
		if (id) {
			await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: String(args.Prompt ?? ""), name: args.Role });
			// The child runs in the agy process of the lead that started it.
			recordRun(state, id, "agy");
			await store().write(childRootName(id), rootId);
		}
		return;
	}
	// A child's message to its lead is its hand-back.
	if (name === "send_message" && child && args.Recipient === rootId && typeof args.Message === "string") {
		await root.delegates.apply({ type: "reported", id: child, text: args.Message });
		return;
	}
	const file = taskFile(event);
	if (file) {
		const text = await readFile(file, "utf8").catch(files.debug);
		// An unreadable list is not an empty one: nothing is mirrored, and the agent is told.
		if (typeof text !== "string") { files.owed.owe(TASK_UNREADABLE, undefined, true); return; }
		const list = parseTask(text);
		void root.delegates.replay();
		// Recorded first, so that a hook that is cut off leaves no step another write of this list would reopen or make twice. The next write is compared with this list.
		if (!child) root.todo.recovery.begin(list);
		state.mirrored = list;
		await core.todo.mirror(ctx, list);
		const notice = (await core.todo.result(ctx, list)).notice;
		if (notice) files.owed.owe(notice, undefined, true);
		return;
	}
	const call = guardCall(event);
	if (!call) return;
	await core.tools.result(ctx, "shell" in call ? { shell: call.shell, content: event.result, details: { exitCode: exitCode(event.result) } } : { content: event.result });
	// A claim the plan keeps its parent against is owed to the lead's next invocation: this process ends before the next plan write, and the core's line for it waits for a todo result.
	// A claim whose bare id was not qualified in time is saved, and told by the first later hook that qualifies it, so every lead hook asks (the core answers at once when nothing is saved).
	if (!child) {
		const deadline = Date.now() + 2_500;
		if ("shell" in call && /\bkata\b/.test(call.shell.command) && /\bclaim\b/.test(call.shell.command)) await core.tools.idle(2_500);
		const line = await core.tools.keptClaim(ctx, deadline);
		if (line) files.owed.owe(line, undefined, true);
	}
}

async function preInvocation({ core, root, ctx, files, state, child }: Run, event: HookEvent): Promise<HookResult> {
	// A child's turn after its Stop (woken by the lead's answer) resumes its record before its assignment is shown again.
	if (child) await root.delegates.woken(child);
	// agy sends no event for the person's prompt: the first invocation after a turn ended with no reminder owed is theirs, so the reminder count starts again.
	if (!child && state.turnEnded) { state.turnEnded = undefined; root.session.input(); }
	// The contract the lead's SessionStart could not carry yet (a slow first read) comes with the first invocation; the ledger sends it once per conversation, so Kata is asked for it only
	// while it is due. A failure stub is told under its own name, so the contract itself is still due after it.
	const contract = !child && settings.on("contract") && state.supply?.contract === "plugin" && !root.session.ledger.holds(String(event.conversationId), "contract");
	const { sections } = await core.session.beforePrompt(ctx, { contract, inbox: true });
	const notice = child ? "" : await core.todo.view(ctx);
	const owed = child ? { messages: [], mark: () => undefined } : files.owed.due();
	const sent = root.session.ledger.unsent(String(event.conversationId), [
		{ name: sections.contractStub ? "contractStub" : "contract", text: contract ? sections.contract : undefined },
		{ name: "assignment", text: sections.assignment }, inboxSection(sections), { name: "rules", text: child ? undefined : sections.todoRules },
		{ name: "plan", text: sections.plan, cleared: PLAN_CLEARED }, { name: "notice", text: notice },
	]);
	const message = [...owed.messages, sent.text].filter(Boolean).join("\n\n");
	owed.mark();
	sent.mark();
	return message ? { injectSteps: [{ systemMessage: { systemMessage: message } }] } : {};
}

// A fresh conversation (a `--conversation` resume fires no SessionStart). With KATA_ANTIGRAVITY_CONTRACT on, the lead's start decides from Kata's hook status who supplies the contract and the
// session attention of KATA_REF: the plugin supplies what Kata's hook does not, and nothing where Kata's answer is unclear (said at the first plan step). The plugin only starts attention, as
// Kata's hook does: the Kata launcher's EXIT trap ends it. Only a start that agy names the root of its own conversation is the lead's: a child's, bound or not, gets neither from the plugin, and a payload that
// carries no rootConversationId cannot be told from a child's whose bind was missed, so it gets neither either, and its first plan step says so only where Kata's hook is missing, as with the switch off.
async function sessionStart({ root, ctx, state, files, rootId, child }: Run, event: HookEvent): Promise<HookResult> {
	await store().pruneSessions(rootId).catch(files.debug);
	if (child) return {};
	if (!settings.on("contract")) { state.supply = undefined; return {}; }
	if (event.rootConversationId !== event.conversationId) {
		state.supply = undefined;
		return {};
	}
	const hooks = await root.session.agentHooks(ctx, NAMESPACE);
	const supply = state.supply = { contract: supplierOf(hooks.contract, "contract"), attention: supplierOf(hooks.attention, "attention") };
	for (const feature of ["contract", "attention"] as const) if (supply[feature] === "unclear") files.owed.owe(unclearText(hooks[feature], feature, NAMESPACE), undefined, true);
	if (supply.attention === "plugin") await root.session.nativeAttention(ctx, "start", { harness: NAMESPACE, session: rootId, launcher: `${NAMESPACE}-${rootId}` });
	if (supply.contract !== "plugin") return {};
	const { sections } = await root.session.beforePrompt(ctx, { contract: true, inbox: false, plan: false });
	const sent = root.session.ledger.unsent(String(event.conversationId), [{ name: sections.contractStub ? "contractStub" : "contract", text: sections.contract }]);
	sent.mark();
	return sent.text ? { injectSteps: [{ systemMessage: { systemMessage: sent.text } }] } : {};
}

async function onStop({ core, root, ctx, state, files, rootId, claim, child }: Run, event: HookEvent): Promise<HookResult> {
	if (child) {
		// A child idle with its own subagents still running (`fullyIdle: false`) has not ended.
		if (event.fullyIdle !== false) {
			// This process's root core has seen no context of the lead's, so an untracked child's report that needs the plan parent finds none: its exit is recorded first, as on a stop that finds no parent (the report waits), and then the lead's session binds, whose drain posts the report once the plan is read. A bind that fails or runs out of the wait leaves the report waiting for the lead's next event, and no settle is applied after it.
			const binds = root.delegates.reportsOnParent(child);
			await root.delegates.apply({ type: "exited", id: child, outcome: "ended" });
			if (binds) {
				await root.session.start(files.contextOf({ cwd: cwdOf(event), id: rootId }), { wait: LIMITS.fileStartWaitAntigravityMs }).catch(files.debug);
				// The lead may have no event after this one (agy sends none at its end): a detached drain binds it and posts the report.
				if (root.delegates.cleanupPending()) claim.drain = { rootId, cwd: cwdOf(event) };
			}
		}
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

const dispatch = (event: HookEvent, deadline: number, claim: Claim): Promise<HookResult> => {
	switch (event.hookEventName) {
		case "SessionStart": return withCore(event, deadline, claim, run => sessionStart(run, event));
		case "PreInvocation": return withCore(event, deadline, claim, run => preInvocation(run, event));
		case "PreToolUse": return withCore(event, deadline, claim, run => preToolUse(run, event));
		case "PostToolUse": return withCore(event, deadline, claim, async run => { await postToolUse(run, event); return {}; });
		case "Stop": return withCore(event, deadline, claim, run => onStop(run, event));
		default: return Promise.resolve({});
	}
};

// Binds the lead's session and posts the reports its untracked children left waiting, then ends; the lead's own events take the session lock between its steps.
// Bounded by `DRAIN_MS` whatever Kata does; it starts no bind when nothing is owed. Each hold of the lock is one attempt of at most `DRAIN_HOLD_MS`, released before the next, so a lead event
// waiting `LOCK_WAIT_MS` always gets its turn; a bind that ran its whole wait is tried again in the next attempt, one that failed sooner is left for the lead's next event.
// Drains of one session run one after the other (a later one waits on the lock `drain-<root>`): two of them waiting on the session lock would hand it to each other with no pause, and a lead event polling for it could lose every round.
// A drain's one deadline starts when it is called; it covers its wait for that lock and its attempts (no wait of the drain outlasts it), and the detached process's exit is set from the same start. Each attempt, the first of a drain included, follows a pause with the session lock free.
// The drain never competes with an event for the session lock: each attempt takes it politely (`polite` acquire), which clears a dead owner's lock and steps aside while a lead event is polling for it, for at most `DRAIN_LOCK_WAIT_MS`.
export async function drain(rootId: string, cwd: string, { now = Date.now }: { now?: () => number } = {}): Promise<void> {
	const deadline = now() + DRAIN_MS;
	const turn = await store().acquire(`drain-${rootId}`, Math.max(0, deadline - now())).catch(() => undefined);
	if (!turn) return;
	try { await drainAttempts(rootId, cwd, now, deadline); } finally { await turn.release(); }
}

async function drainAttempts(rootId: string, cwd: string, now: () => number, deadline: number): Promise<void> {
	for (;;) {
		// The pause before every attempt, the first included, gives a lead event polling for the session lock a stretch in which to take it.
		await new Promise(resolve => setTimeout(resolve, DRAIN_PAUSE_MS));
		if (deadline - now() < 4_000) return;
		const began = now(), until = Math.min(deadline, began + DRAIN_HOLD_MS);
		const bind: { wait: number | null } = { wait: null };
		const claim: Claim = { now, lockWaitMs: DRAIN_LOCK_WAIT_MS, polite: true, startWait: root => bind.wait = root.delegates.cleanupPending() ? Math.max(0, until - claim.now() - 2_000) : null };
		await withCore({ hookEventName: "Drain", conversationId: rootId, rootConversationId: rootId, cwd }, until, claim, async () => undefined).catch(() => undefined);
		// The lock was not taken within its wait: another try in a pause.
		if (!claim.locked) continue;
		// Another attempt only for a bind that ran out its wait, with time for one.
		if (bind.wait === null || now() - began < bind.wait) return;
	}
}

export async function handle(event: HookEvent, { budgetMs = HOOK_BUDGET_MS, now = Date.now, spawnPending, spawnDrain = detachedDrain }: HandleOptions = {}): Promise<HookResult> {
	const claim: Claim = { now, spawnPending };
	const work = dispatch(event, now() + budgetMs, claim);
	work.catch(() => undefined);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<HookResult>(resolve => { timer = setTimeout(() => { if (!claim.who) { claim.who = "late"; resolve(event.hookEventName === "PreToolUse" ? ASK : {}); } }, budgetMs); });
	try {
		const result = await Promise.race([work, late]);
		// Past the lock, so the drain finds what this event saved.
		if (claim.drain && claim.who === "work") spawnDrain(claim.drain.rootId, claim.drain.cwd);
		return result;
	} finally { clearTimeout(timer); }
}

function detachedDrain(rootId: string, cwd: string): void {
	spawnDetached(process.execPath, [fileURLToPath(import.meta.url), "--drain", rootId], { cwd });
}

const realPath = (value: string) => { try { return realpathSync(value); } catch { return path.resolve(value); } };
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1]) && process.argv[2] === "--drain") {
	// The detached drain's own stop, in case Kata or the lock holds it past its deadline (`drain` sets that from this same start).
	setTimeout(() => process.exit(0), DRAIN_MS + 2_000);
	void drain(process.argv[3], process.cwd()).finally(() => process.exit(0));
} else if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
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
