// dsh-kata: the adapter between the DeepSeek Harness (dsh) plugin API and the Kata core. What it does is described in
// docs/reference/dsh.md. It is a Cordis plugin: dsh loads the built `lib/kata.js`, calls `apply` with the plugin row's
// `config`, and injects the services named in `inject`.

import type { Context, Events } from "@deepseek-ai/cordis";
import type { Agent, PreStepDecision } from "@deepseek-ai/dsh-agent";
import type { CommandInvocation } from "@deepseek-ai/dsh-commands";
import type { SubagentRunEndInfo, SubagentRunInfo } from "@deepseek-ai/dsh-subagent";
import type { AssembleContext } from "@deepseek-ai/dsh-system-prompt";
import type { PostToolDecision, PreToolDecision, ToolExecution, ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-storage-domain";
import type {} from "@deepseek-ai/dsh-subprocess";
import { NO_JOB } from "./kata-cli";
import { spawnText, type DelegateOutcome } from "./delegates";
import { delegateWhere } from "./kata-toml";
import { nodePlatform } from "./node-host";
import { waitAtMost } from "./platform";
import { LIMITS } from "./limits";
import { answerKataCommand, KATA_DESCRIPTION, kataCommand, MAIN_ONLY, USAGE } from "./session-status";
import { blocksText, createKataExec, kataMessage, openLeadStore, shellOutcome, type KataMessage } from "./host";
import { createLead, type Lead } from "./lead";
import { createReporter, startLine, withWarnings } from "./report";
import { NAMESPACE, resolveSettings } from "./settings";
import { owes, savedSnapshot } from "./kata-core";
import { gate, listOfCall } from "./todo";
import { todoRules } from "./dsh-wording";

export const name = "kata";
// `agents` lists the sessions already live when the plugin loads again (a config edit, a reload), which it takes up.
export const inject = ["subprocess", "storageDomain", "systemPrompt", "commands", "agents"];
// The version `/kata status` reports; the package manifest's, which tests/packaging.test.ts keeps equal.
export const PLUGIN_VERSION = "0.1.0";

// The contract goes in after dsh's own plan and team policy sections.
const CONTRACT_ORDER = 650;
// A subagent run's stop reason (`SubagentStopReasonMap`) as a delegate's outcome; any other reason ended the run with no answer.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", aborted: "aborted" };

type Execution = ToolExecution;
type ExecutionResult = Readonly<ToolExecutionResult>;
type RunInfo = SubagentRunInfo;
type PreStepPayload = Parameters<Events["agent/pre-step"]>[0];
type CreatedPayload = Parameters<Events["agent/created"]>[0];

// A subagent of a lead: `bound` settles once the `subagent` call that spawned it bound it (or could not); `sent` is the last
// message it sent the lead, its hand-back, kept only while no tool call of the child came after it; `told` the assignment text
// its steps already carry; `woken` takes back the exit of a child that runs again.
type Child = { local: boolean; lead: Lead; bound: Promise<void>; bind(): void; sent?: string; told?: string; woken?: Promise<void> };
// A lead's `subagent` call, read against the plan before it ran.
type Spawn = { text: string; name?: string; description?: string };

// Ended leads one start ends again: each end costs several Kata calls, which dsh's start waits behind, and ended records
// pile up with every session that left work. The rest wait for a later start.
const SWEEP_LIMIT = 5;
const SWEEP_DELAY_MS = 2000;
// `FiberState.UNLOADING` of cordis, a const enum the plugin cannot import at run time.
const UNLOADING = 5;
const deferred = () => { let bind!: () => void; const bound = new Promise<void>(resolve => { bind = resolve; }); return { bound, bind }; };
const str = (value: unknown) => typeof value === "string" && value ? value : undefined;

export async function apply(ctx: Context, config: Record<string, unknown> | undefined) {
	const settings = resolveSettings(config ?? {});
	const TOOLS = { todo: str(config?.todoTool) ?? "todo_write", subagent: str(config?.subagentTool) ?? "subagent", shell: "bash", message: "send_message" };
	const agents = new Map<string, Agent>();
	const report = createReporter(settings);
	const { debug } = report;
	for (const warning of settings.warnings) report.log(warning);
	const exec = createKataExec(ctx.subprocess, settings);
	// A domain dsh cannot open (no backend) fails the plugin's start, where dsh reports it. A record the plugin cannot read does not: it is skipped.
	const store = await openLeadStore(ctx.storageDomain);
	const unreadable = store.unreadableCount();
	if (unreadable) report.log(`${unreadable} saved session${unreadable === 1 ? "" : "s"} could not be read; ${unreadable === 1 ? "it" : "they"} will not resume`);
	// Ends dsh does not wait for (`agent/disposed` is not awaited), and work the plugin starts beside dsh's events: the plugin's own
	// teardown waits for them before it closes the store. `endingBy` is the end of one session: a resume of that session waits for it, and for no other.
	const ending = new Set<Promise<unknown>>();
	const endingBy = new Map<string, Promise<void>>();
	const endingLeads = new Set<Lead>();
	let closed = false;
	const track = <T>(work: Promise<T>): Promise<T> => { ending.add(work); void work.finally(() => ending.delete(work)); return work; };
	const endLead = (lead: Lead) => {
		if (endingLeads.has(lead)) return;
		endingLeads.add(lead);
		const end = track(lead.end().catch(report.step("end")));
		endingBy.set(lead.id, end);
		void end.finally(() => { endingLeads.delete(lead); if (endingBy.get(lead.id) === end) endingBy.delete(lead.id); });
	};
	ctx.effect(() => async () => {
		// The sweep's own ends are part of the teardown: it starts them before the store closes.
		wakeSweep();
		await sweeping.catch(() => undefined);
		closed = true;
		// At an exit dsh unloads the fiber that holds this plugin, so an ancestor of it is unloading and every lead ends. When only this
		// plugin unloads (a config edit, a reload) its ancestors stay active: a lead whose session dsh still runs is left running.
		// Liveness alone cannot tell the two apart: at an exit dsh detaches an agent only at the end of its own teardown.
		const exiting = unloadingAncestor();
		const running = new Set<string>(ctx.agents.list().map(agent => agent.id));
		for (const lead of leads.values()) {
			if (exiting || !running.has(lead.id)) { endLead(lead); continue; }
			if (endingLeads.has(lead)) continue;
			endingLeads.add(lead);
			const suspended = track(lead.suspend().catch(report.step("end")));
			endingBy.set(lead.id, suspended);
			void suspended.finally(() => { endingLeads.delete(lead); if (endingBy.get(lead.id) === suspended) endingBy.delete(lead.id); });
		}
		await Promise.allSettled([...ending]);
		await store.close().catch(report.step("store"));
	});

	const leads = new Map<string, Lead>();
	const children = new Map<string, Child>();
	// Per lead: the contract text, the spawns its `subagent` calls made by call id, and the children dsh's catalog names, by name.
	const contracts = new Map<string, string>();
	const spawns = new Map<string, Spawn>();
	const catalog = new Map<string, { childId: string; name: string; bound?: true }[]>();
	// What a todo call made in Kata, for its result.
	const todoText = new Map<string, string>();
	const planTold = new Set<string>();

	function leadFor(id: string, directory: string, start = true): Lead {
		let lead = leads.get(id);
		if (!lead) {
			const made: Lead = createLead({ id, directory, settings, exec, store, start, report, deliver: text => { const agent = agents.get(id); if (!agent) throw new Error("dsh lead is unavailable"); agent.followup(kataMessage(text, "Kata inbox")); }, forget: () => { if (leads.get(id) === made) leads.delete(id); } });
			leads.set(id, lead = made);
		}
		return lead;
	}
	// Whether a fiber above this plugin's is unloading: the process is exiting (dsh-agent asks the same of its own fiber).
	const unloadingAncestor = () => {
		let fiber = ctx.fiber.parent.fiber;
		while (true) {
			if ((fiber.state as number) === UNLOADING) return true;
			const parent = fiber.parent.fiber;
			if (parent === fiber) return false;
			fiber = parent;
		}
	};
	const isLead = (agent: Agent | undefined) => !!agent?.id && !agent.session?.header?.parentSession;
	type Role = { kind: "lead"; lead: Lead } | { kind: "child"; lead: Lead; child: Child } | { kind: "other" };
	const roleOf = (id: string | undefined): Role => {
		const lead = id ? leads.get(id) : undefined;
		if (lead) return { kind: "lead", lead };
		const child = id ? children.get(id) : undefined;
		return child ? { kind: "child", lead: child.lead, child } : { kind: "other" };
	};
	const guarded = <A extends unknown[], R>(step: string, fn: (...args: A) => Promise<R>, fallback: (...args: A) => R | Promise<R>) => async (...args: A): Promise<R> => {
		try { return await fn(...args); } catch (error) { report.step(step)(error); return fallback(...args); }
	};

	// Sessions that are live right now (the plugin loaded again under them) are taken up below, never ended.
	const live = new Set<string>(ctx.agents.list().map(agent => agent.id));
	// A session that ended with work left (dsh exited before its end could finish, or Kata was out of reach) is ended again here.
	// Each start tries the ones tried longest ago first and stamps them, so records that keep failing do not hold back the others.
	// The sweep waits for the first session of this process to start (a resume by `--session-id` must not find its session ended), and
	// for no longer than SWEEP_DELAY_MS or the plugin's teardown.
	let wakeSweep = () => {};
	const sweepGo = new Promise<void>(resolve => { wakeSweep = resolve; });
	const seen = new Set<string>();
	const sweeping = track((async () => {
		await Promise.race([sweepGo, new Promise(resolve => nodePlatform.setTimer(() => resolve(undefined), SWEEP_DELAY_MS))]);
		const due = store.leads().filter(id => { const saved = store.get(id); return !live.has(id) && !seen.has(id) && !!saved && (saved.ending || (saved.ended && owes(savedSnapshot(saved.entries, NAMESPACE)))); })
			.sort((a, b) => (store.get(a)!.swept ?? 0) - (store.get(b)!.swept ?? 0)).slice(0, SWEEP_LIMIT);
		for (const id of due) {
			const saved = store.get(id);
			if (!saved) continue;
			await store.put(id, { ...saved, swept: Date.now() });
			// A session that started again meanwhile is not an ended one.
			if (leads.has(id) || seen.has(id)) continue;
			endLead(leadFor(id, saved.directory, false));
		}
	})().catch(report.step("sweep")));

	// The first lead of this plugin instance (dsh loads it once per process) writes one line: the first problem with its fix, or
	// that Kata is ready. It runs beside the session, so a Kata that answers slowly holds nothing up; teardown waits for it.
	let announced = false;
	const announce = (lead: Lead) => {
		if (announced) return;
		announced = true;
		track((async () => {
			report.log(startLine(await lead.core.session.view(lead.contextOf(lead.id), { context: settings.contract, nativeInbox: true }), settings));
		})().catch(report.step("start line")));
	};

	// A lead starts (`startup`), comes back (`resume`), or was running when this plugin loaded (taken up as a resume).
	const created = guarded("session start", async ({ agent, source }: CreatedPayload): Promise<undefined> => {
		if (!isLead(agent) || closed) return;
		seen.add(agent.id);
		wakeSweep();
		agents.set(agent.id, agent);
		// A resume waits for the end of the same session, which saved the state it comes back to; no other end holds it up.
		if (source === "resume") await endingBy.get(agent.id)?.catch(() => undefined);
		// The plugin shut down while it waited: the store is closed.
		if (closed) return;
		const lead = leadFor(agent.id, agent.session.header.cwd ?? process.cwd());
		if (source === "resume") await lead.revive();
		await lead.ready();
		// The contract is a system-prompt section, which dsh assembles before the first step: it is read here, where dsh waits for
		// it, with the core's budget for a prompt's contract read. A slower read reaches a later step (see stepMessage).
		if (settings.contract) {
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: true, inbox: false, plan: false });
			if (sections.contract) contracts.set(lead.id, sections.contract);
		}
		announce(lead);
	}, () => undefined);
	ctx.on("agent/created", created);

	ctx.on("agent/disposed", ({ agent }) => {
		const lead = leads.get(agent.id);
		if (!lead) return;
		agents.delete(lead.id);
		contracts.delete(lead.id);
		catalog.delete(lead.id);
		planTold.delete(lead.id);
		endLead(lead);
	});

	ctx.on("agent/turn-stopping", guarded("settle", async ({ agent, signal }: Parameters<Events["agent/turn-stopping"]>[0]) => {
		const role = roleOf(agent.id);
		if (role.kind === "lead") {
			await role.lead.settle();
			const text = await role.lead.core.session.stop(role.lead.contextOf(agent.id), [], signal);
			if (text) agent.steer(kataMessage(text, "Kata reminder"));
		}
	}, () => undefined));

	// The Kata contract (unless another extension supplies it) and what todo_write does in Kata, for a lead and for a subagent that holds an issue.
	ctx.systemPrompt.section({
		name: "kata:contract",
		order: CONTRACT_ORDER,
		interpolate: false,
		text: ({ session }: AssembleContext) => {
			const role = roleOf(session?.id);
			if (role.kind === "other") return "";
			const rules = role.kind === "lead" ? todoRules(true) : role.lead.child(session!.id).assignment ? todoRules(false) : "";
			return [contracts.get(role.lead.id) ?? "", rules].filter(Boolean).join("\n\n");
		},
	});

	// What a step of the lead carries: the inbox at each step, and the plan the first time. A subagent's first step
	// waits for its binding and carries its assignment; a later turn retries an assignment that failed.
	async function stepMessage(agent: Agent): Promise<KataMessage | undefined> {
		const role = roleOf(agent.id);
		if (role.kind === "lead") {
			const { lead } = role;
			const plan = !planTold.has(lead.id);
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: settings.contract, inbox: true, plan });
			// The contract goes into the system prompt dsh assembles for the next step, not into this message.
			if (sections.contract) contracts.set(lead.id, sections.contract);
			planTold.add(lead.id);
			// The core hands back the plan it holds whether or not it was asked to read it: it is sent only when the lead has not been told.
			const text = [sections.inbox, plan ? sections.todo : undefined].filter(Boolean).join("\n\n");
			return text ? kataMessage(text, "Kata inbox and plan") : undefined;
		}
		if (role.kind !== "child") return;
		const { lead, child } = role;
		await waitAtMost(child.bound, LIMITS.delegateBindMs, debug, nodePlatform);
		if (!lead.child(agent.id).record) return;
		const again = child.told === undefined ? undefined : lead.core.delegates.apply({ type: "nextUse", id: agent.id }, NO_JOB);
		const after = child.woken && again ? Promise.all([child.woken, again]) : child.woken ?? again;
		const { sections } = await lead.core.delegate(agent.id).session.beforePrompt(lead.contextOf(agent.id), { contract: false, inbox: false, plan: false, after });
		const text = sections.assignment ?? "";
		if (!text || text === child.told) { child.told ??= ""; return; }
		child.told = text;
		return kataMessage(text, "Kata assignment");
	}

	ctx.on("agent/pre-step", async (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => {
		const decision = await next();
		if (decision.kind !== "enter") return decision;
		const message = await stepMessage(payload.agent).catch(error => { report.step("step")(error); return undefined; });
		return message ? { ...decision, messages: [...decision.messages, message] } : decision;
	});

	// Before a tool runs. The rest of the chain decides first: allowed and permission-prompted calls go through Kata.
	async function beforeTool(exec: Execution): Promise<string | undefined> {
		const role = roleOf(exec.agent?.id);
		if (role.kind === "other") return;
		const id = exec.agent!.id, { lead } = role;
		// A subagent's tool call: it did something, so its assignment is no longer rolled back at its exit.
		if (role.kind === "child" && lead.child(id).record) await lead.core.delegates.used(id, NO_JOB);

		if (exec.name === TOOLS.todo) {
			const items = listOfCall(exec.arguments);
			// A list dsh will reject itself changes nothing in Kata. A subagent plans in Kata only under the issue it was assigned.
			if (!items) return;
			const planner = role.kind === "lead" ? lead : lead.child(id).assignment ? lead.delegatePlan(id) : undefined;
			if (!planner) return;
			await lead.ready();
			const result = await gate(planner, items);
			if ("refusal" in result) return result.refusal;
			if (result.text) todoText.set(exec.callId, result.text);
			return;
		}
		if (exec.name === TOOLS.subagent && role.kind === "lead") {
			const args = (exec.arguments ?? {}) as Record<string, unknown>;
			const spawn: Spawn = { text: spawnText({ prompt: str(args.prompt), description: str(args.description), name: str(args.name) }), name: str(args.name), description: str(args.description) };
			await lead.ready();
			// A spawn Kata could not be asked about is not reserved and still runs; the binding after the call asks Kata again.
			const refusal = await lead.reserve(exec.callId, spawn.text).catch(error => { report.step("delegate bind")(error); return undefined; });
			if (refusal) { lead.release(exec.callId); return refusal; }
			spawns.set(exec.callId, spawn);
			return;
		}
		if (exec.name === TOOLS.shell && role.kind === "child") return shellRefusal(lead, id, (exec.arguments as { command?: unknown } | null)?.command);
	}

	// dsh freezes a call's arguments before any plugin sees them, so a subagent's Kata command cannot be rewritten to carry its
	// teammate and binding: one that lacks them is refused with the exact command to run, which passes unchanged.
	async function shellRefusal(lead: Lead, id: string, command: unknown): Promise<string | undefined> {
		if (typeof command !== "string") return;
		const { shell } = lead.core;
		if (!shell.commands(command).length) return;
		const { teammate, assignment } = lead.child(id);
		const binding = assignment?.binding;
		let wanted: string;
		try {
			const where = binding ? await delegateWhere(nodePlatform, shell, command, lead.directory, binding.workspace) : undefined;
			const pinned = await lead.core.delegates.pinnedEnv(command, binding?.workspace ?? lead.directory, binding?.parent, { onlyWhenMoved: true });
			wanted = shell.delegate(command, teammate, binding, undefined, pinned, where);
		} catch (error) { return error instanceof Error ? error.message : String(error); }
		return wanted === command ? undefined : `Run Kata as your teammate, with this exact command instead:\n${wanted}`;
	}

	ctx.on("tools/pre-execute", async (exec: Execution, next: () => Promise<PreToolDecision>) => {
		const decision = await next();
		if (decision.kind === "deny" || decision.kind === "cancel") return decision;
		const role = roleOf(exec.agent?.id);
		if (role.kind !== "other") {
			const reason = await role.lead.core.tools.refGuard(role.lead.contextOf(exec.agent!.id), { tool: exec.name, input: exec.arguments }).catch(error => { debug(error); return undefined; });
			if (reason) return { kind: "deny", reason };
		}
		// A failed lookup never refuses a call; a refusal of a todo call that could not reach Kata does (see gate).
		const reason = await beforeTool(exec).catch(error => { report.step(exec.name === TOOLS.todo ? "todo gate" : "tool check")(error); return exec.name === TOOLS.todo ? `Kata could not check this list, so todo_write changed nothing: ${error instanceof Error ? error.message : String(error)}` : undefined; });
		return reason ? { kind: "deny", reason } : decision;
	});

	// After a tool ran: the Kata lines of a todo call, the binding of a spawn, what the lead's shell ran, and a subagent's hand-back.
	async function afterTool(exec: Execution, result: ExecutionResult): Promise<string | undefined> {
		const role = roleOf(exec.agent?.id);
		if (role.kind === "other") return;
		const id = exec.agent!.id, { lead } = role;
		if (exec.name === TOOLS.todo) return result.isError ? undefined : todoText.get(exec.callId);
		if (exec.name === TOOLS.subagent && role.kind === "lead") {
			const spawn = spawns.get(exec.callId);
			spawns.delete(exec.callId);
			try {
				if (!result.isError) await bind(lead, exec.callId, spawn, str((result.value as { name?: unknown } | null | undefined)?.name));
			} finally { lead.release(exec.callId); }
			return;
		}
		if (exec.name === TOOLS.shell && role.kind === "lead") {
			const { failed, exitCode } = shellOutcome(result);
			await lead.core.tools.learn(lead.contextOf(id), { toolName: exec.name, input: exec.arguments, content: result.content, isError: failed, details: { exitCode } });
			return;
		}
		if (exec.name === TOOLS.message && role.kind === "child" && !result.isError) {
			const { agent, message } = (exec.arguments ?? {}) as { agent?: unknown; message?: unknown };
			if (agent === "lead" && typeof message === "string" && message.trim()) role.child.sent = message;
		}
	}

	// A lead's `subagent` call returned the child's name; dsh's catalog event on the lead's session, which comes before the
	// result, names the child with it. A name more than one catalog entry has binds none: the child runs untracked.
	async function bind(lead: Lead, call: string, spawn: Spawn | undefined, childName: string | undefined) {
		const entries = (catalog.get(lead.id) ?? []).filter(entry => entry.name === childName);
		try {
			if (spawn && entries.length === 1 && !entries[0].bound && children.get(entries[0].childId)?.local) {
				entries[0].bound = true;
				await lead.began(entries[0].childId, { text: spawn.text, name: childName, description: spawn.description, call });
			}
		} finally {
			// Whatever the call bound, its children's first steps wait no longer.
			for (const entry of entries) children.get(entry.childId)?.bind();
		}
	}

	ctx.on("tools/post-execute", async (exec: Execution, result: ExecutionResult, next: () => Promise<PostToolDecision>) => {
		const text = await afterTool(exec, result).catch(error => { report.step(exec.name === TOOLS.subagent ? "delegate bind" : "tool result")(error); return undefined; });
		todoText.delete(exec.callId);
		const decision = await next();
		if (!text || decision.kind !== "accept" || decision.value !== undefined) return decision;
		return { ...decision, content: [...(decision.content ?? result.content), { type: "text", text }] };
	});

	// Every outcome of a tool call, including one dsh refused or cancelled before it ran (which skips `tools/post-execute`): what the
	// plugin kept for the call is released.
	ctx.on("tools/result", exec => {
		spawns.delete(exec.callId);
		todoText.delete(exec.callId);
		const role = roleOf(exec.agent?.id);
		if (role.kind === "lead" && exec.name === TOOLS.subagent) role.lead.release(exec.callId);
	});

	// A message a subagent sent the lead is its report only while it is the last thing the subagent did: dsh drops it as the closing text
	// when the child calls a tool afterwards (a `tool/call` event of its session) or claims a message of its inbox.
	ctx.on("agent/inbox/claimed", ({ agent }) => { const role = roleOf(agent.id); if (role.kind === "child") role.child.sent = undefined; });

	ctx.on("session/event", (session, event) => {
		if (!session?.id) return;
		if (event.type === "tool/call") { const role = roleOf(session.id); if (role.kind === "child") role.child.sent = undefined; return; }
		// dsh's compaction replaces the session's history after this event (`compaction/end`): the model no longer holds what the plugin
		// told it. A lead is told its plan again at its next step; a subagent that holds an issue, its assignment. A subagent's
		// compaction never resets the lead.
		// `compaction/end` comes from dsh's compaction plugin, whose event types are not part of the session's own union.
		if ((event.type as string) === "compaction/end") {
			// A compaction that failed changed no history.
			if ((event.data as { error?: unknown } | undefined)?.error) return;
			const role = roleOf(session.id);
			if (role.kind === "lead") planTold.delete(role.lead.id);
			else if (role.kind === "child") role.child.told = undefined;
			return;
		}
		if ((event.type as string) !== "subagent/catalog" || !leads.has(session.id)) return;
		const data = event.data as { childId?: unknown; name?: unknown } | undefined;
		const childId = str(data?.childId), childName = str(data?.name);
		if (!childId || !childName) return;
		const list = catalog.get(session.id) ?? [];
		list.push({ childId, name: childName });
		catalog.set(session.id, list);
	});

	ctx.on("subagent/start", (info: RunInfo) => {
		const lead = leads.get(info.parentSessionId);
		if (!lead || children.has(info.id)) return;
		// An external child (ACP, Codex, Claude Code) runs its own tools outside dsh's pipeline: it is never bound.
		const { bound, bind } = deferred();
		const child: Child = { local: info.local, lead, bound, bind };
		// A child the lead already tracks (the lead's message continued it, in this process or after a restart) has no spawn call to
		// wait for: it is bound at once, and the exit its last run recorded is taken back.
		const continued = lead.child(info.id).record;
		if (!info.local || continued || catalog.get(lead.id)?.some(entry => entry.childId === info.id)) bind();
		if (continued) child.woken = takeBack(lead, info.id);
		children.set(info.id, child);
		// A lead that has only just come back may not have its records yet: once they are in, a child it tracks is bound and taken back too.
		if (!continued && info.local) void recordSoon(lead, info.id).then(found => {
			if (!found || children.get(info.id) !== child || child.woken) return;
			child.bind();
			child.woken = takeBack(lead, info.id);
		});
	});
	// The take-up of each live lead the plugin found when it loaded, until it settles: a subagent's end that arrives meanwhile waits for it.
	const takingUp = new Map<string, Promise<unknown>>();
	// The lead's start returns before its records are loaded when the bind is slow; a job queued behind the bind runs after it.
	const loaded = (lead: Lead) => waitAtMost(lead.core.todo.batch(lead.contextOf(lead.id), async () => undefined), LIMITS.sessionReadyMs, debug, nodePlatform);
	// Whether the lead tracks the child: its records come in after its bind, which can still be running when the lead has only just come
	// back, so the answer is waited for a while (the lead's own wait for its start).
	const recordSoon = async (lead: Lead, childId: string): Promise<boolean> => {
		await loaded(lead);
		for (let waited = 0; !lead.child(childId).record && waited < LIMITS.sessionReadyMs && !closed; waited += 100) await new Promise<void>(resolve => nodePlatform.setTimer(resolve, 100));
		return !!lead.child(childId).record;
	};
	const takeBack = (lead: Lead, childId: string) => lead.core.delegates.woken(childId, NO_JOB).catch(report.step("delegate wake"));

	ctx.on("subagent/end", guarded("subagent end", async (info: SubagentRunEndInfo) => {
		let child = children.get(info.id);
		if (!child) {
			// The end of a child of a lead that is being taken up came before the take-up registered it (or the child left the registry
			// meanwhile): once the lead has its records back, a child it tracks is ended like any other.
			const up = takingUp.get(info.parentSessionId);
			if (!up) return;
			await up.catch(() => undefined);
			const lead = leads.get(info.parentSessionId);
			if (!lead) return;
			child = children.get(info.id);
			if (!child && await recordSoon(lead, info.id)) { const { bound, bind } = deferred(); bind(); child = { local: true, lead, bound, bind, woken: takeBack(lead, info.id) }; }
			if (!child) return;
		}
		children.delete(info.id);
		child.bind();
		// The take-back of an earlier exit, still running, finishes before this run's exit is recorded.
		await child.woken;
		const { lead } = child;
		if (!lead.child(info.id).record) return;
		// The child's own hand-back to the lead is its report; else its last assistant text.
		const report = child.sent ?? blocksText(info.lastAssistantMessage);
		const outcome = OUTCOME[info.stopReason ?? ""] ?? "failed";
		if (report.trim()) await lead.core.delegates.apply({ type: "reported", id: info.id, text: report }, NO_JOB);
		await lead.core.delegates.apply({ type: "exited", id: info.id, outcome, ...(outcome === "failed" ? { reason: info.stopReason ?? "the run ended" } : {}) }, NO_JOB);
	}, () => undefined));

	// `/kata` (`/kata status`, `/kata inbox`) in the main session.
	try { ctx.commands.register({
		name: "kata",
		description: KATA_DESCRIPTION,
		input: { hint: "status | inbox | refresh" },
		async handler({ agent, rawInput }: CommandInvocation) {
			const { text, error } = await answerKataCommand(async () => {
				const role = roleOf(agent.id);
				if (role.kind !== "lead") return MAIN_ONLY;
				await role.lead.ready();
				if (rawInput.trim() === "refresh") return await role.lead.core.session.refreshPlan(role.lead.contextOf(role.lead.id)) ? "Kata plan refreshed." : "Kata plan could not be refreshed.";
				const answer = await kataCommand(role.lead.core.session, role.lead.contextOf(role.lead.id), rawInput.trim(), { attention: true, context: settings.contract, plugin: PLUGIN_VERSION, host: "dsh" });
				if (answer === USAGE) return "Usage: /kata [status|inbox|refresh]";
				return ["", "status"].includes(rawInput.trim()) ? withWarnings(answer, settings.warnings) : answer;
			});
			if (error !== undefined) { debug(error); return { kind: "error", text }; }
			if (text === "Kata plan could not be refreshed.") return { kind: "error", text };
			return { kind: "success", text };
		},
	}); } catch (error) { debug(error); }

	// Sessions already live when the plugin loads (it loaded again after a config edit or a reload, ending its earlier instance's
	// leads) get no `agent/created`: they come back here as resumes.
	// Their running subagents too, once the lead is back with its records loaded: each one that has a record is bound already, and what the
	// earlier instance's end recorded for it (an idle teammate's end, an exit) is taken back.
	for (const agent of ctx.agents.list()) if (isLead(agent)) {
		const takenUp = track(created({ agent, source: "resume" }).then(async () => {
			const lead = leads.get(agent.id);
			if (!lead) return;
			await loaded(lead);
			if (closed) return;
			await Promise.all(ctx.agents.list().filter(other => other.session.header.parentSession === agent.id && !children.has(other.id)).map(async other => {
				if (!await recordSoon(lead, other.id) || closed || children.has(other.id)) return;
				const { bound, bind } = deferred();
				bind();
				children.set(other.id, { local: true, lead, bound, bind, woken: takeBack(lead, other.id) });
			}));
		}));
		takingUp.set(agent.id, takenUp);
		void takenUp.finally(() => { if (takingUp.get(agent.id) === takenUp) takingUp.delete(agent.id); });
	}
}
