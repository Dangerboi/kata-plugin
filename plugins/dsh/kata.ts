// dsh-kata: the adapter between the DeepSeek Harness (dsh) plugin API and the Kata core. What it does is described in
// docs/reference/dsh.md. It is a Cordis plugin: dsh loads the built `lib/kata.js`, calls `apply` with the plugin row's
// `config`, and injects the services named in `inject`.

import { NO_JOB } from "./kata-cli";
import { spawnText, type DelegateOutcome } from "./delegates";
import { delegateWhere } from "./kata-toml";
import { nodePlatform } from "./node-host";
import { waitAtMost } from "./platform";
import { answerKataCommand, KATA_DESCRIPTION, kataCommand, MAIN_ONLY, USAGE } from "./session-status";
import { blocksText, createKataExec, kataMessage, openLeadStore, shellOutcome, type KataMessage, type StorageDomain, type Subprocess } from "./host";
import { createLead, debugFor, type Lead } from "./lead";
import { resolveSettings } from "./settings";
import { gate, listOfCall } from "./todo";
import { todoRules } from "./dsh-wording";

export const name = "kata";
export const inject = ["subprocess", "storageDomain", "systemPrompt", "commands"];
// The version `/kata status` reports; the package manifest's, which tests/packaging.test.ts keeps equal.
export const PLUGIN_VERSION = "0.1.0";

// The contract goes in after dsh's own plan and team policy sections.
const CONTRACT_ORDER = 650;
// How long a lead's start waits for Kata's contract, which its first step's system prompt carries.
const CONTRACT_MS = 5_000;
// How long a subagent's first step waits for the lead's `subagent` call to bind it.
const BIND_MS = 10_000;
// A subagent run's stop reason (`SubagentStopReasonMap`) as a delegate's outcome; any other reason ended the run with no answer.
const OUTCOME: Readonly<Record<string, DelegateOutcome>> = { completed: "completed", aborted: "aborted" };

// The parts of dsh's objects the adapter reads (`@deepseek-ai/dsh-agent`, `-tools`, `-subagent`).
type Agent = { id: string; session?: { header?: { cwd?: string; parentSession?: string } }; followup(message: KataMessage): void; steer(message: KataMessage): void };
type Execution = { callId: string; name: string; arguments: unknown; agent?: Agent };
type ExecutionResult = { isError: boolean; value?: any; content: unknown[] };
type PreDecision = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "cancel" | "ask" };
type PostDecision = { kind: "accept"; content?: unknown[]; value?: unknown; additionalContexts?: unknown[] } | { kind: "block" };
type RunInfo = { runId: string; provider: string; parentSessionId: string; id: string; local: boolean; stopReason?: string; lastAssistantMessage?: unknown };
type StepDecision = { kind: "reject" } | { kind: "enter"; messages: unknown[] };

// A subagent of a lead: `bound` settles once the `subagent` call that spawned it bound it (or could not); `sent` is the last
// message it sent the lead, its hand-back; `told` the assignment text its steps already carry.
type Child = { local: boolean; lead: Lead; bound: Promise<void>; bind(): void; sent?: string; told?: string };
// A lead's `subagent` call, read against the plan before it ran.
type Spawn = { text: string; name?: string; description?: string };

const SWEEP_LIMIT = 5;
const deferred = () => { let bind!: () => void; const bound = new Promise<void>(resolve => { bind = resolve; }); return { bound, bind }; };
const str = (value: unknown) => typeof value === "string" && value ? value : undefined;

export async function apply(ctx: any, config: Record<string, unknown> | undefined) {
	const settings = resolveSettings(config ?? {});
	const TOOLS = { todo: str(config?.todoTool) ?? "todo_write", subagent: str(config?.subagentTool) ?? "subagent", shell: "bash", message: "send_message" };
	const agents = new Map<string, Agent>();
	const debug = debugFor(settings);
	const runKata = createKataExec(ctx.subprocess as Subprocess, settings);
	let spawnFailed = false;
	const exec: typeof runKata = async (...args) => {
		try { const result = await runKata(...args); spawnFailed = false; return result; }
		catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") spawnFailed = true; throw error; }
	};
	// A domain dsh cannot open (an unreadable record, no backend) fails the plugin's start, where dsh reports it.
	const store = await openLeadStore(ctx.storageDomain as StorageDomain);
	// Ends dsh does not wait for (`agent/disposed` is not awaited): the plugin's own teardown waits for them before it closes the store.
	const ending = new Set<Promise<void>>();
	const endingLeads = new Set<Lead>();
	const endLead = (lead: Lead) => {
		if (endingLeads.has(lead)) return;
		endingLeads.add(lead);
		const end = lead.end().catch(debug);
		ending.add(end);
		void end.finally(() => { ending.delete(end); endingLeads.delete(lead); });
	};
	ctx.effect(() => async () => {
		for (const lead of leads.values()) endLead(lead);
		await Promise.allSettled([...ending]);
		await store.close().catch(debug);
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
			const made: Lead = createLead({ id, directory, settings, exec, store, debug, start, deliver: text => { const agent = agents.get(id); if (!agent) throw new Error("dsh lead is unavailable"); agent.followup(kataMessage(text, "Kata inbox")); }, forget: () => { if (leads.get(id) === made) leads.delete(id); } });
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
	const guarded = <A extends unknown[], R>(fn: (...args: A) => Promise<R>, fallback: (...args: A) => R | Promise<R>) => async (...args: A): Promise<R> => {
		try { return await fn(...args); } catch (error) { debug(error); return fallback(...args); }
	};

	// A session that ended with work left (dsh exited before its end could finish, or Kata was out of reach) is ended again here, at most SWEEP_LIMIT a start.
	for (const id of store.leads().filter(id => store.get(id)?.ended).slice(0, SWEEP_LIMIT)) endLead(leadFor(id, store.get(id)!.directory, false));

	ctx.on("agent/created", guarded(async ({ agent, source }: { agent: Agent; source: string }) => {
		if (!isLead(agent)) return;
		agents.set(agent.id, agent);
		if (source === "resume") await Promise.allSettled([...ending]);
		const lead = leadFor(agent.id, agent.session?.header?.cwd ?? process.cwd());
		if (source === "resume") await lead.revive();
		await lead.ready();
		// The contract is a system-prompt section, which dsh assembles before the first step: it is read here, where dsh waits for
		// it, until Kata answers or CONTRACT_MS ran out. A later turn's first step reads it again (see stepMessage).
		for (const until = Date.now() + CONTRACT_MS; settings.contract && !spawnFailed && !await readContract(lead) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 250));
	}, () => undefined));

	// The contract as the core holds it (a stub naming the command to read it when Kata refused it); false while the read runs.
	async function readContract(lead: Lead): Promise<boolean> {
		const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: true, inbox: false, plan: false });
		if (sections.contract) contracts.set(lead.id, sections.contract);
		return !!sections.contract;
	}

	ctx.on("agent/disposed", ({ agent }: { agent: Agent }) => {
		const lead = leads.get(agent.id);
		if (!lead) return;
		agents.delete(lead.id);
		contracts.delete(lead.id);
		catalog.delete(lead.id);
		planTold.delete(lead.id);
		endLead(lead);
	});

	ctx.on("agent/turn-stopping", guarded(async ({ agent, signal }: { agent: Agent; signal?: AbortSignal }) => {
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
			const text = [sections.inbox, sections.todo].filter(Boolean).join("\n\n");
			return text ? kataMessage(text, "Kata inbox and plan") : undefined;
		}
		if (role.kind !== "child") return;
		const { lead, child } = role;
		await waitAtMost(child.bound, BIND_MS, debug, nodePlatform);
		if (!lead.child(agent.id).record) return;
		const after = child.told === undefined ? undefined : lead.core.delegates.apply({ type: "nextUse", id: agent.id }, NO_JOB);
		const { sections } = await lead.core.delegate(agent.id).session.beforePrompt(lead.contextOf(agent.id), { contract: false, inbox: false, plan: false, after });
		const text = sections.assignment ?? "";
		if (!text || text === child.told) { child.told ??= ""; return; }
		child.told = text;
		return kataMessage(text, "Kata assignment");
	}

	ctx.on("agent/pre-step", async (payload: { agent: Agent; step: number }, next: () => Promise<StepDecision>) => {
		const decision = await next();
		if (decision.kind !== "enter") return decision;
		const message = await stepMessage(payload.agent).catch(error => { debug(error); return undefined; });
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
			const refusal = await lead.reserve(exec.callId, spawn.text).catch(error => { debug(error); return undefined; });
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

	ctx.on("tools/pre-execute", async (exec: Execution, next: () => Promise<PreDecision>) => {
		const decision = await next();
		if (decision.kind === "deny" || decision.kind === "cancel") return decision;
		const role = roleOf(exec.agent?.id);
		if (role.kind !== "other") {
			const reason = await role.lead.core.tools.refGuard(role.lead.contextOf(exec.agent!.id), { tool: exec.name, input: exec.arguments }).catch(error => { debug(error); return undefined; });
			if (reason) return { kind: "deny", reason };
		}
		// A failed lookup never refuses a call; a refusal of a todo call that could not reach Kata does (see gate).
		const reason = await beforeTool(exec).catch(error => { debug(error); return exec.name === TOOLS.todo ? `Kata could not check this list, so todo_write changed nothing: ${error instanceof Error ? error.message : String(error)}` : undefined; });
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
				if (!result.isError) await bind(lead, exec.callId, spawn, str(result.value?.name));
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

	ctx.on("tools/post-execute", async (exec: Execution, result: ExecutionResult, next: () => Promise<PostDecision>) => {
		const text = await afterTool(exec, result).catch(error => { debug(error); return undefined; });
		todoText.delete(exec.callId);
		const decision = await next();
		if (!text || decision.kind !== "accept" || decision.value !== undefined) return decision;
		return { ...decision, content: [...(decision.content ?? result.content), { type: "text", text }] };
	});

	ctx.on("session/event", (session: { id?: string } | undefined, event: { type?: string; data?: any }) => {
		if (event?.type !== "subagent/catalog" || !session?.id || !leads.has(session.id)) return;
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

	ctx.on("subagent/end", guarded(async (info: RunInfo) => {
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
				return answer === USAGE ? "Usage: /kata [status|inbox|refresh]" : answer;
			});
			if (error !== undefined) { debug(error); return { kind: "error", text }; }
			if (text === "Kata plan could not be refreshed.") return { kind: "error", text };
			return { kind: "success", text };
		},
	}); } catch (error) { debug(error); }
}
