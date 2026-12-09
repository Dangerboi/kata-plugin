// dsh-kata: the adapter between the DeepSeek Harness (dsh) plugin API and the Kata core. What it does is described in
// docs/reference/dsh.md. It is a Cordis plugin: dsh loads the built `lib/kata.js`, calls `apply` with the plugin row's
// `config`, and injects the services named in `inject`.

import type { Context } from "@deepseek-ai/cordis";
import type { Agent, PreStepDecision, SessionStartSource } from "@deepseek-ai/dsh-agent";
import type { SubagentRunEndInfo, SubagentRunInfo } from "@deepseek-ai/dsh-subagent";
import type { PostToolDecision, PreToolDecision, ToolExecution, ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-commands";
import type {} from "@deepseek-ai/dsh-storage-domain";
import type {} from "@deepseek-ai/dsh-subprocess";
import type {} from "@deepseek-ai/dsh-system-prompt";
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
export const inject = ["subprocess", "storageDomain", "systemPrompt", "commands"];
// The version `/kata status` reports; the package manifest's, which tests/packaging.test.ts keeps equal.
export const PLUGIN_VERSION = "0.1.0";

// The contract goes in after dsh's own plan and team policy sections.
const CONTRACT_ORDER = 650;
// A subagent run's stop reason (`SubagentStopReasonMap`) as a delegate's outcome; any other reason ended the run with no answer.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", aborted: "aborted" };

type Execution = ToolExecution;
type ExecutionResult = Readonly<ToolExecutionResult>;
type RunInfo = SubagentRunInfo;

// A subagent of a lead: `bound` settles once the `subagent` call that spawned it bound it (or could not); `sent` is the last
// message it sent the lead, its hand-back; `told` the assignment text its steps already carry.
type Child = { local: boolean; lead: Lead; bound: Promise<void>; bind(): void; sent?: string; told?: string };
// A lead's `subagent` call, read against the plan before it ran.
type Spawn = { text: string; name?: string; description?: string };

// Ended leads one start ends again: each end costs several Kata calls, which dsh's start waits behind, and ended records
// pile up with every session that left work. The rest wait for a later start.
const SWEEP_LIMIT = 5;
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
	const unreadable = store.unreadable();
	if (unreadable) report.log(`${unreadable} saved session${unreadable === 1 ? "" : "s"} could not be read; ${unreadable === 1 ? "it" : "they"} will not resume`);
	// Ends dsh does not wait for (`agent/disposed` is not awaited): the plugin's own teardown waits for them before it closes the store.
	const ending = new Set<Promise<void>>();
	const endingLeads = new Set<Lead>();
	const endLead = (lead: Lead) => {
		if (endingLeads.has(lead)) return;
		endingLeads.add(lead);
		const end = lead.end().catch(report.step("end"));
		ending.add(end);
		void end.finally(() => { ending.delete(end); endingLeads.delete(lead); });
	};
	ctx.effect(() => async () => {
		for (const lead of leads.values()) endLead(lead);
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

	// A session that ended with work left (dsh exited before its end could finish, or Kata was out of reach) is ended again here.
	for (const id of store.leads().filter(id => { const saved = store.get(id); return saved?.ended && owes(savedSnapshot(saved.entries, NAMESPACE)); }).slice(0, SWEEP_LIMIT)) endLead(leadFor(id, store.get(id)!.directory, false));

	// The first lead of this plugin instance (dsh loads it once per process) writes one line: the first problem with its fix, or
	// that Kata is ready. It runs beside the session, so a Kata that answers slowly holds nothing up; teardown waits for it.
	let announced = false;
	const announce = (lead: Lead) => {
		if (announced) return;
		announced = true;
		const line = (async () => {
			report.log(startLine(await lead.core.session.view(lead.contextOf(lead.id), { context: settings.contract, nativeInbox: true }), settings));
		})().catch(report.step("start line"));
		ending.add(line);
		void line.finally(() => ending.delete(line));
	};

	ctx.on("agent/created", guarded("session start", async ({ agent, source }: { agent: Agent; source: SessionStartSource }): Promise<undefined> => {
		if (!isLead(agent)) return;
		agents.set(agent.id, agent);
		// The lead's context was cleared or compacted under the same session: the model has lost the plan, so the next step carries it again.
		if ((source === "clear" || source === "compact") && leads.has(agent.id)) { planTold.delete(agent.id); return; }
		if (source === "resume") await Promise.allSettled([...ending]);
		const lead = leadFor(agent.id, agent.session?.header?.cwd ?? process.cwd());
		if (source === "resume") await lead.revive();
		await lead.ready();
		// The contract is a system-prompt section, which dsh assembles before the first step: it is read here, where dsh waits for
		// it, with the core's budget for a prompt's contract read. A slower read reaches a later step (see stepMessage).
		if (settings.contract) {
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: true, inbox: false, plan: false });
			if (sections.contract) contracts.set(lead.id, sections.contract);
		}
		announce(lead);
	}, () => undefined));

	ctx.on("agent/disposed", ({ agent }: { agent: Agent }) => {
		const lead = leads.get(agent.id);
		if (!lead) return;
		agents.delete(lead.id);
		contracts.delete(lead.id);
		catalog.delete(lead.id);
		planTold.delete(lead.id);
		endLead(lead);
	});

	ctx.on("agent/turn-stopping", guarded("settle", async ({ agent, signal }: { agent: Agent; signal?: AbortSignal }) => {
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
		text: ({ session }: { session?: { id?: string } }) => {
			const role = roleOf(session?.id);
			if (role.kind === "other") return "";
			const rules = role.kind === "lead" ? todoRules(true) : role.lead.child(session!.id!).assignment ? todoRules(false) : "";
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
		const after = child.told === undefined ? undefined : lead.core.delegates.apply({ type: "nextUse", id: agent.id }, NO_JOB);
		const { sections } = await lead.core.delegate(agent.id).session.beforePrompt(lead.contextOf(agent.id), { contract: false, inbox: false, plan: false, after });
		const text = sections.assignment ?? "";
		if (!text || text === child.told) { child.told ??= ""; return; }
		child.told = text;
		return kataMessage(text, "Kata assignment");
	}

	ctx.on("agent/pre-step", async (payload: { agent: Agent; step: number }, next: () => Promise<PreStepDecision>) => {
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
			// A spawn Kata could not be asked about runs unreserved: it binds no issue.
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

	ctx.on("session/event", (session: { id?: string } | undefined, event: { type?: string; data?: any }) => {
		if (!session?.id) return;
		// dsh's compaction replaces the session's history after this event (`compaction/end`): the model no longer holds what the plugin
		// told it. A lead is told its plan again at its next step; a subagent that holds an issue, its assignment. A subagent's
		// compaction never resets the lead.
		if (event?.type === "compaction/end") {
			const role = roleOf(session.id);
			if (role.kind === "lead") planTold.delete(role.lead.id);
			else if (role.kind === "child") role.child.told = undefined;
			return;
		}
		if (event?.type !== "subagent/catalog" || !leads.has(session.id)) return;
		const childId = str(event.data?.childId), childName = str(event.data?.name);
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
		if (!info.local || catalog.get(lead.id)?.some(entry => entry.childId === info.id)) bind();
		children.set(info.id, { local: info.local, lead, bound, bind });
	});

	ctx.on("subagent/end", guarded("subagent end", async (info: SubagentRunEndInfo) => {
		const child = children.get(info.id);
		if (!child) return;
		children.delete(info.id);
		child.bind();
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
		async handler({ agent, rawInput }: { agent: Agent; rawInput: string }) {
			const { text, error } = await answerKataCommand(async () => {
				const role = roleOf(agent?.id);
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
}
