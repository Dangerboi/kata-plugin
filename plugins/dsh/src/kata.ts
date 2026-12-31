// dsh-kata: the adapter between the DeepSeek Harness (dsh) plugin API and the Kata core. What it does is described in
// docs/reference/dsh.md. It is a Cordis plugin: dsh loads the built `lib/kata.js`, calls `apply` with the plugin row's
// `config`, and injects the services named in `inject`.

import type { Context, Events } from "@deepseek-ai/cordis";
import type { Agent, PreStepDecision } from "@deepseek-ai/dsh-agent";
import type { CommandInvocation } from "@deepseek-ai/dsh-commands";
import type { SubagentRunEndInfo, SubagentRunInfo } from "@deepseek-ai/dsh-subagent";
import type { AssembleContext } from "@deepseek-ai/dsh-system-prompt";
import type { PostToolDecision, PreToolDecision, ToolDispatchExecution, ToolExecution, ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-storage-domain";
import type {} from "@deepseek-ai/dsh-subprocess";
import type {} from "@deepseek-ai/dsh-working-directory";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { spawnText } from "../core/delegates";
import { carried, type DelegateOutcome } from "../core/delegate-record";
import { guardCall, shellFolder } from "./guard-call";
import { nodePlatform } from "../core/node-host";
import { messageOf, waitAtMost } from "../core/platform";
import { LIMITS, SESSION_KEEP_DAYS } from "../core/limits";
import { hostSettings } from "../core/settings";
import { PLUGIN_SETS } from "../core/wording";
import { answerKataCommand, KATA_DESCRIPTION, KATA_USAGE_WORDS, kataCommand, MAIN_ONLY } from "../core/session-status";
import { blocksText, createKataExec, kataMessage, NAMESPACE, openLeadStore, shellOutcome, shellWasReset, type KataMessage } from "./host";
import { createLead, type Lead } from "./lead";
import { createReporter, startLine } from "./report";
import { owes, savedSnapshot } from "../core/saved-state";
import { inboxSection } from "../core/session-ledger";
import { checkList, firstLine, gate, listOfCall, storedButNotApplied } from "./todo";
import { WORDING } from "./host-wording";

export const name = "kata";
// `agents` lists the sessions already live when the plugin loads again (a config edit, a reload), which it takes up.
export const inject = ["subprocess", "storageDomain", "systemPrompt", "commands", "agents", "tools"];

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
// message it sent the lead, its hand-back, kept only while no tool call of the child came after it; `stepped` whether a step of it has run (the next
// one retries an assignment that failed); `woken` takes back the exit of a child that runs again.
type Child = { local: boolean; lead: Lead; bound: Promise<void>; bind(): void; sent?: string; stepped?: true; woken?: Promise<void>; adopted?: true };
type Spawn = { text: string; name?: string; description?: string; leadId: string };

// Ended leads one start ends again: each end costs several Kata calls, which dsh's start waits behind, and ended records
// pile up with every session that left work. The rest wait for a later start.
const SWEEP_LIMIT = 5;
const SWEEP_DELAY_MS = 2000;
// `FiberState.UNLOADING` of cordis, a const enum the plugin cannot import at run time.
const UNLOADING = 5;
const deferred = () => { let bind!: () => void; const bound = new Promise<void>(resolve => { bind = resolve; }); return { bound, bind }; };
// dsh's own tool names, which the wording names too.
const TOOLS = { todo: WORDING.tool, subagent: "subagent", shell: "bash", message: "send_message" } as const;
// The one tool dsh offers in its program mode, whose programs call the others.
const PROGRAM = "run_code";
const str = (value: unknown) => typeof value === "string" && value ? value : undefined;

export async function apply(ctx: Context, config: Record<string, unknown> | undefined) {
	// dsh's settings come from the plugin row's `config` in the profile's cordis.patch.yml first, then the environment dsh was started with. The options are not put into the environment, so they apply to the
	// plugin's own Kata calls, not to the model's shell. That shell gets `process.env` as it is when the shell starts (at each `bash` call, or once for the persistent shell), so it sees the host attention
	// marker; names containing KEY, PASSWORD, SECRET or TOKEN and `DSH_*` are left out.
	const settings = hostSettings(NAMESPACE, { options: config ?? {}, variable: name => process.env[name] });
	const agents = new Map<string, Agent>();
	const report = createReporter(settings);
	const { debug } = report;
	for (const warning of settings.report().warnings) report.log(warning);
	// Aborted once the teardown is done: a Kata call nothing waited for dies with the plugin instead of outliving the host.
	const teardown = new AbortController();
	const exec = createKataExec(ctx.subprocess, settings, teardown.signal);
	// A domain dsh cannot open (no backend) fails the plugin's start, where dsh reports it. A record the plugin cannot read does not: it is skipped.
	const store = await openLeadStore(ctx.storageDomain);
	const unreadable = store.unreadableCount();
	if (unreadable) report.log(`${unreadable} saved session${unreadable === 1 ? "" : "s"} could not be read; ${unreadable === 1 ? "it" : "they"} will not resume`);
	// Ends dsh does not wait for (`agent/disposed` is not awaited), and work the plugin starts beside dsh's events: the plugin's own
	// teardown waits for them before it closes the store. `endingBy` is the end of one session: a resume of that session waits for it, and for no other.
	const ending = new Set<Promise<unknown>>();
	const endingBy = new Map<string, Promise<void>>();
	const endingLeads = new Set<Lead>();
	// By subagent, its end still being recorded: an earlier exit is being taken back, or the lead's records are not back yet. A later run takes up the record after it.
	const recording = new Map<string, Promise<void>>();
	let closed = false;
	const track = <T>(work: Promise<T>): Promise<T> => { ending.add(work); void work.finally(() => ending.delete(work)); return work; };
	// Ends the lead's session (`end`), or only lets go of it while dsh keeps it running (`suspend`).
	const leave = (lead: Lead, how: "end" | "suspend") => {
		if (endingLeads.has(lead)) return;
		endingLeads.add(lead);
		const left = track(lead[how]().catch(report.step("end")));
		endingBy.set(lead.id, left);
		void left.finally(() => { endingLeads.delete(lead); if (endingBy.get(lead.id) === left) endingBy.delete(lead.id); });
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
			leave(lead, exiting || !running.has(lead.id) ? "end" : "suspend");
		}
		await Promise.allSettled([...ending]);
		await store.close().catch(report.step("store"));
		teardown.abort();
	});

	const leads = new Map<string, Lead>();
	const children = new Map<string, Child>();
	// Per lead: the contract text, the spawns its `subagent` calls made by call id, and the children dsh's catalog names, by name.
	const contracts = new Map<string, string>();
	const spawns = new Map<string, Spawn>();
	const catalog = new Map<string, { childId: string; name: string; bound?: true }[]>();
	// The turn each lead's latest step belongs to: a new one began with a message of the person's.
	const turns = new Map<string, number>();
	// The persistent `bash` tool opens one shell per agent, in the folder dsh has the session in at that call, and a later move of the session leaves it there. Per lead,
	// that folder, with the tool's definition: dsh loading the tool again closes its shells and registers another one (see `tools/execute`).
	const openedIn = new Map<string, { folder: string; definition: Execution["definition"] }>();

	function leadFor(id: string, directory: string, start = true, resumed = true): Lead {
		let lead = leads.get(id);
		if (!lead) {
			const made: Lead = createLead({ id, directory, settings, exec, store, start, resumed, report, deliver: text => { const agent = agents.get(id); if (!agent) throw new Error("dsh lead is unavailable"); agent.followup(kataMessage(text, "Kata inbox")); }, forget: () => { if (leads.get(id) === made) leads.delete(id); }, live: () => new Set<string>(ctx.agents.list().map(agent => agent.id)) });
			leads.set(id, lead = made);
		}
		return lead;
	}
	// The lead's other children that started while a `subagent` call was in flight wait for no binding once no call of the lead is.
	const releaseUnbound = (lead: Lead) => {
		if ([...spawns.values()].some(spawn => spawn.leadId === lead.id)) return;
		for (const child of children.values()) if (child.lead === lead) child.bind();
	};
	// Whether a fiber above this plugin's is unloading: the process is exiting (dsh-agent asks the same of its own fiber). The one case this
	// misreads is a group entry holding this plugin that is disabled while dsh-agent is not in it: the group's fiber unloads, the plugin is
	// taken for exiting and its leads end although their sessions go on.
	const unloadingAncestor = () => {
		let fiber = ctx.fiber.parent.fiber;
		while (true) {
			if ((fiber.state as number) === UNLOADING) return true;
			const parent = fiber.parent.fiber;
			if (parent === fiber) return false;
			fiber = parent;
		}
	};
	// A named parent alone makes no subagent, as dsh's types say. A session with the origin `rewind` takes its source's place after a retracted message, and a fork made by
	// an older dsh may still name its source, with no origin and no delegation depth: both are sessions of the person's. A `side` conversation is neither a lead nor a subagent.
	const isLead = (agent: Agent | undefined) => {
		if (!agent?.id) return false;
		const { parentSession, origin, delegationDepth } = agent.session.header;
		return !parentSession || origin === "rewind" || (origin === undefined && !delegationDepth);
	};
	// Whether the model can work a plan: a preset may offer no todo_write (dsh's Chat mode has only the web tools). A lookup dsh refuses says nothing, so the plan is sent.
	const plans = (agent: Agent) => {
		try { return !!(ctx.tools.get(TOOLS.todo, agent) ?? ctx.tools.get(PROGRAM, agent)); } catch (error) { debug(error); return true; }
	};
	const folderOf = (agent: Agent) => agent.session.header.cwd ?? process.cwd();
	// Where a call runs: `here` is the folder dsh has the session in, `named` the one a `bash` call names. dsh can move a session (`workspace-root/change`): its header
	// keeps the first folder and the working-directory service knows the current one. When that one is gone, dsh's `bash` goes back to the first folder before it runs,
	// while the service still answers the gone one. A call dsh runs on another machine (`host`, `environment` in 0.2.3-alpha.4) names folders of that machine, so it is
	// judged in the lead's first folder.
	const placeOf = (lead: Lead, exec: Execution & { environment?: unknown }): { here: string; named?: string; remote: boolean } => {
		if (exec.host !== undefined || exec.environment !== undefined) return { here: lead.directory, remote: true };
		let here = folderOf(exec.agent!);
		try {
			const moved = ctx.get("workingDirectory")?.get(exec.agent!.session);
			if (moved !== undefined && moved !== here && statSync(moved, { throwIfNoEntry: false })?.isDirectory()) here = moved;
		} catch (error) { debug(error); }
		return { here, named: exec.name === TOOLS.shell ? shellFolder(exec.arguments, here) : undefined, remote: false };
	};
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
		const due = store.leads().filter(id => { const saved = store.get(id); return !live.has(id) && !seen.has(id) && !!saved && (saved.ending || (saved.ended && (!!saved.ends?.length || owes(savedSnapshot(saved.entries, NAMESPACE))))); })
			.sort((a, b) => (store.get(a)!.swept ?? 0) - (store.get(b)!.swept ?? 0)).slice(0, SWEEP_LIMIT);
		for (const id of due) {
			const saved = store.get(id);
			if (!saved) continue;
			await store.put(id, { ...saved, swept: Date.now() });
			// A session that started again meanwhile is not an ended one.
			if (leads.has(id) || seen.has(id)) continue;
			leave(leadFor(id, saved.directory, false), "end");
		}
		// After the owed work: records no work keeps (only they carry `endedAt`) go once they are as old as the other hosts' sessions get.
		const expired = Date.now() - SESSION_KEEP_DAYS * 86_400_000;
		const old = store.leads().filter(id => { const saved = store.get(id); return !live.has(id) && !!saved?.ended && !saved.ending && saved.endedAt !== undefined && saved.endedAt < expired; }).slice(0, SWEEP_LIMIT);
		for (const id of old) if (!leads.has(id) && !seen.has(id)) await store.delete(id).catch(report.step("sweep"));
	})().catch(report.step("sweep")));

	// The first lead of this plugin instance (dsh loads it once per process) writes one line: the first problem with its fix, or
	// that Kata is ready. It runs beside the session, so a Kata that answers slowly holds nothing up; teardown waits for it.
	let announced = false;
	const announce = (lead: Lead) => {
		if (announced) return;
		announced = true;
		void track((async () => {
			report.log(startLine(await lead.core.session.view(lead.contextOf(lead.id), { context: settings.on("contract"), nativeInbox: true }), settings));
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
		// A rewound session carries its source's conversation, however dsh announces it.
		const lead = leadFor(agent.id, folderOf(agent), true, source !== "startup" || !!agent.session.header.parentSession);
		if (source === "resume") await lead.revive();
		await lead.ready();
		// The delegate records the saved session carries are back by the time dsh's event returns, so its first step or a continued child finds them.
		await loaded(lead);
		// The contract is a system-prompt section, which dsh assembles before the first step: it is read here, where dsh waits for
		// it, with the core's budget for a prompt's contract read. A slower read reaches a later step (see stepMessage).
		if (settings.on("contract")) {
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: true, inbox: false, plan: false });
			if (sections.contract) contracts.set(lead.id, sections.contract);
		}
		announce(lead);
	}, () => undefined);
	ctx.on("agent/created", created);

	ctx.on("agent/disposed", ({ agent }) => {
		unadmitted.delete(agent.id);
		const lead = leads.get(agent.id);
		if (!lead) return;
		agents.delete(lead.id);
		contracts.delete(lead.id);
		catalog.delete(lead.id);
		turns.delete(lead.id);
		openedIn.delete(lead.id);
		answers.delete(lead.id);
		leave(lead, "end");
	});

	// The last answer of each lead: the reminder does not follow one that asks the user something.
	const answers = new Map<string, unknown>();
	ctx.on("agent/turn-stopping", guarded("settle", async ({ agent, signal }: Parameters<Events["agent/turn-stopping"]>[0]) => {
		const role = roleOf(agent.id);
		if (role.kind === "lead") {
			await role.lead.settle();
			if (!plans(agent)) return;
			const text = await role.lead.core.session.stop(role.lead.contextOf(agent.id), answers.has(agent.id) ? [answers.get(agent.id)] : [], { signal });
			if (text) agent.steer(kataMessage(text, "Kata reminder"));
		}
	}, () => undefined));

	// The Kata contract (unless another extension supplies it) for a lead, and what todo_write does in Kata for it and for a subagent that holds an issue.
	ctx.systemPrompt.section({
		name: "kata:contract",
		order: CONTRACT_ORDER,
		interpolate: false,
		text: ({ session }: AssembleContext) => {
			const role = roleOf(session?.id);
			if (role.kind === "other") return "";
			if (role.kind === "child") { const own = role.lead.child(session!.id).assignment; return own ? WORDING.todoRules(false, own.leaveOpen) : ""; }
			return [contracts.get(role.lead.id) ?? "", WORDING.todoRules(true)].filter(Boolean).join("\n\n");
		},
	});

	// What a step's message told is marked once dsh logs it (`user/message`): a step dsh drops after this hook leaves it due.
	const unadmitted = new Map<string, { id: string; mark: () => void }>();
	const carry = (lead: Lead, session: string, sent: { text: string; mark: () => void }, summary: string): KataMessage | undefined => {
		const mark = () => { sent.mark(); void lead.saveInbox(); };
		if (!sent.text) { mark(); return undefined; }
		const message = kataMessage(sent.text, summary);
		unadmitted.set(session, { id: message.id, mark });
		return message;
	};

	// What a step of the lead carries: the inbox when it changed, and the plan the first time, once it has the tools to work it. A subagent's first step
	// waits for its binding and carries its assignment; a later turn retries an assignment that failed.
	async function stepMessage(agent: Agent, turn: number): Promise<KataMessage | undefined> {
		const role = roleOf(agent.id);
		if (role.kind === "lead") {
			const { lead } = role;
			const { ledger } = lead.core.session;
			if (turns.get(lead.id) !== turn) { turns.set(lead.id, turn); lead.core.session.input(); }
			const plan = !ledger.holds(lead.id, "plan") && plans(agent);
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: settings.on("contract"), inbox: true, plan });
			// The contract goes into the system prompt dsh assembles for the next step, not into this message.
			if (sections.contract) contracts.set(lead.id, sections.contract);
			// A plan the core left out (its read failed or ran out) was not sent: the next step asks again. A lead with no plan has none to send.
			// The core hands back the plan it holds whether or not it was asked to read it: it is sent only when the lead has not been told.
			const sent = ledger.unsent(lead.id, [inboxSection(sections), { name: "plan", text: plan ? sections.todo || undefined : undefined }]);
			return carry(lead, lead.id, sent, "Kata inbox and plan");
		}
		if (role.kind !== "child") return;
		const { lead, child } = role;
		await waitAtMost(child.bound, LIMITS.delegateBindMs, debug, nodePlatform);
		if (!lead.child(agent.id).tracked) return;
		// Taken up at a reload: its record may still be woken.
		if (child.adopted) child.woken ??= takeBack(lead, agent.id);
		// A child taken up at a reload may have lost its first step's assignment to it: it is retried too.
		const again = child.stepped || child.adopted ? lead.core.delegates.retryAssignment(agent.id, { wake: false }) : undefined;
		const after = child.woken && again ? Promise.all([child.woken, again]) : child.woken ?? again;
		const { sections } = await lead.core.delegate(agent.id).session.beforePrompt(lead.contextOf(agent.id), { contract: false, inbox: false, plan: false, after });
		const sent = lead.core.session.ledger.unsent(agent.id, [{ name: "assignment", text: sections.assignment }]);
		child.stepped = true;
		return carry(lead, agent.id, sent, "Kata assignment");
	}

	ctx.on("agent/pre-step", async (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => {
		const decision = await next();
		if (decision.kind !== "enter") return decision;
		const message = await stepMessage(payload.agent, payload.turn).catch(error => { report.step("step")(error); return undefined; });
		return message ? { ...decision, messages: [...decision.messages, message] } : decision;
	});

	// The plan a todo call writes to: a lead's own, or the issue a subagent was assigned; none for a subagent without one.
	const plannerOf = (role: { kind: "lead" | "child" }, id: string, lead: Lead) => role.kind === "lead" ? lead : lead.child(id).assignment ? lead.delegatePlan(id) : undefined;

	// Before a tool runs. The rest of the chain decides first: allowed and permission-prompted calls go through Kata.
	async function beforeTool(exec: Execution): Promise<string | undefined> {
		const role = roleOf(exec.agent?.id);
		if (role.kind === "other") return;
		const id = exec.agent!.id, { lead } = role;
		// A subagent's tool call: it did something, so its assignment is no longer rolled back at its exit.
		if (role.kind === "child" && lead.child(id).tracked) await lead.core.delegates.used(id);

		if (exec.name === TOOLS.todo) {
			// A list dsh will reject itself changes nothing in Kata, and neither does a list only checked here: the changes wait for the
			// tool's result (see afterTool).
			if (!listOfCall(exec.arguments)) return;
			const planner = plannerOf(role, id, lead);
			if (!planner) return;
			// A cancelled call is not checked: the Kata read would only delay the cancellation.
			if (exec.signal.aborted) return;
			await lead.ready();
			return (await checkList(planner, listOfCall(exec.arguments)!))?.refusal;
		}
		if (exec.name === TOOLS.subagent && role.kind === "lead") {
			const args = (exec.arguments ?? {}) as Record<string, unknown>;
			const spawn: Spawn = { text: spawnText({ prompt: str(args.prompt), description: str(args.description), name: str(args.name) }), name: str(args.name), description: str(args.description), leadId: lead.id };
			await lead.ready();
			// A spawn Kata could not be asked about is not reserved and still runs; the binding after the call asks Kata again.
			const refusal = await lead.reserve(exec.callId, spawn.text).catch(error => { report.step("delegate bind")(error); return undefined; });
			if (refusal) { lead.release(exec.callId); return refusal; }
			spawns.set(exec.callId, spawn);
			return;
		}
		if (exec.name === TOOLS.shell && role.kind === "child") {
			const { here, named } = placeOf(lead, exec);
			return shellRefusal(lead, id, (exec.arguments as { command?: unknown } | null)?.command, named ?? here);
		}
	}

	// dsh freezes a call's arguments before any plugin sees them, so a subagent's Kata command cannot be rewritten to carry its
	// teammate and binding: one that lacks them is refused with the exact command to run, which passes unchanged.
	async function shellRefusal(lead: Lead, id: string, command: unknown, cwd: string): Promise<string | undefined> {
		if (typeof command !== "string") return;
		let wanted: string;
		try { wanted = await lead.core.shell.route(lead.contextOf(id), command, { delegate: id, lead: lead.id, cwd, onlyWhenMoved: true }); }
		catch (error) { return error instanceof Error ? error.message : String(error); }
		return wanted === command ? undefined : `${PLUGIN_SETS} Run Kata as your teammate, with this exact command instead:\n${wanted}`;
	}

	ctx.on("tools/pre-execute", async (exec: Execution, next: () => Promise<PreToolDecision>) => {
		const decision = await next();
		if (decision.kind === "deny" || decision.kind === "cancel") return decision;
		const role = roleOf(exec.agent?.id);
		if (role.kind !== "other") {
			const { lead } = role, { here, named } = placeOf(lead, exec), call = guardCall(exec.name, exec.arguments, named);
			// The lead's first folder stays guarded when dsh moved the session and the plan with it.
			const reason = call && await lead.core.tools.refGuard({ ...lead.contextOf(exec.agent!.id), cwd: here }, call, undefined, [lead.directory]).catch(error => { debug(error); return undefined; });
			if (reason) return { kind: "deny", reason };
		}
		// A failed lookup never refuses a call; a refusal of a todo call that could not reach Kata does (see checkList).
		const reason = await beforeTool(exec).catch(error => { report.step(exec.name === TOOLS.todo ? "todo gate" : "tool check")(error); return exec.name === TOOLS.todo ? `Kata could not check this list, so todo_write changed nothing: ${error instanceof Error ? error.message : String(error)}` : undefined; });
		return reason ? { kind: "deny", reason } : decision;
	});

	// Only a call dsh is about to run gets here: after its approval, and not one refused or cancelled, which leaves the shell as it was. The persistent tool drops its
	// shell on a timeout or a shell exit (its result says so) and on an abort or a failed send (the call errs); an argument error is thrown before the shell is touched, and a
	// cancel that lands inside the dispatch, before the tool's body, never reaches it. A listener nearer the tool that throws leaves no result to say what became of the shell.
	ctx.on("tools/execute", async (exec: ToolDispatchExecution, next: () => Promise<ToolExecutionResult>) => {
		const role = roleOf(exec.agent?.id);
		// A call with no definition (a `bash` hidden from the agent) fails as unknown without reaching a shell.
		if (role.kind !== "lead" || exec.name !== TOOLS.shell || exec.definition === undefined) return next();
		// Read now: a move while the command runs does not move its shell.
		const { here, remote } = placeOf(role.lead, exec);
		const id = role.lead.id;
		let result: ToolExecutionResult;
		try { result = await next(); }
		catch (error) { openedIn.delete(id); throw error; }
		if (remote) return result;
		if (result.isError) {
			const code = result.error.info?.code;
			if (code !== "INVALID_ARGS" && code !== "ABORTED_BEFORE_DISPATCH") openedIn.delete(id);
		} else if (typeof result.value === "string") {
			if (shellWasReset(result.value)) openedIn.delete(id);
			else {
				const known = openedIn.get(id);
				if (!known || known.definition !== exec.definition) openedIn.set(id, { folder: here, definition: exec.definition });
			}
		}
		return result;
	});

	async function afterTool(exec: Execution, result: ExecutionResult): Promise<string | undefined> {
		const role = roleOf(exec.agent?.id);
		if (role.kind === "other") return;
		const id = exec.agent!.id, { lead } = role;
		if (exec.name === TOOLS.todo) {
			// dsh runs post-execute for a call that failed too, and then nothing is written to Kata.
			if (result.isError) return undefined;
			const items = listOfCall(exec.arguments), planner = items && plannerOf(role, id, lead);
			if (!items || !planner) return undefined;
			let written;
			try { written = await gate(planner, items); }
			catch (error) { return `dsh stored this list, but Kata may not have applied it (${firstLine(messageOf(error))}). The next todo_write reconciles it.`; }
			if ("refusal" in written) return storedButNotApplied(written);
			// The call's result carries the plan the lead holds: the next step does not send it again.
			if (role.kind === "lead") lead.core.session.ledger.mark(lead.id, "plan", lead.core.todo.section());
			return written.text || undefined;
		}
		if (exec.name === TOOLS.subagent && role.kind === "lead") {
			const spawn = spawns.get(exec.callId);
			// The spawn stays in flight until its binding has settled, so no other call's end releases a child whose record is not there yet.
			try {
				if (!result.isError) await bind(lead, exec.callId, spawn, str((result.value as { name?: unknown } | null | undefined)?.name));
			} finally { spawns.delete(exec.callId); lead.release(exec.callId); releaseUnbound(lead); }
			return;
		}
		if (exec.name === TOOLS.shell && role.kind === "lead") {
			const { failed, exitCode } = shellOutcome(result);
			const { command } = (exec.arguments ?? {}) as { command?: unknown };
			// dsh's result names the folder the command ran in, which a move of the session meanwhile does not change; a call that failed has none. A run on another machine is passed
			// none, though its result names one: a bare claim would be looked up in the local folder of the same path. The persistent tool's string names no folder: it is passed
			// the one its shell was opened in, as assumed, since an earlier `cd` may have left it.
			const { here, named, remote } = placeOf(lead, exec);
			const persistent = !remote && typeof result.value === "string";
			const ranIn = remote ? undefined : persistent ? openedIn.get(id)?.folder ?? here : str((result.value as { cwd?: unknown } | null | undefined)?.cwd) ?? named ?? here;
			await lead.core.tools.result(lead.contextOf(id), { ...typeof command === "string" ? { shell: { command, cwd: ranIn, cwdAssumed: persistent } } : {}, content: result.content, isError: failed, details: { exitCode } });
			// A claim the plan keeps its parent against is told with the claim's own result, before the next plan write.
			return await lead.core.tools.keptClaim(lead.contextOf(id));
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
		const decision = await next();
		if (!text || decision.kind !== "accept" || decision.value !== undefined) return decision;
		return { ...decision, content: [...(decision.content ?? result.content), { type: "text", text }] };
	});

	// Every outcome of a tool call, including one dsh refused before it ran (post-execute runs with `isError` and writes nothing to Kata) or cancelled at the start of its preparation
	// (a final result that skips post-execute): what the plugin kept for the call is released.
	ctx.on("tools/result", exec => {
		spawns.delete(exec.callId);
		const role = roleOf(exec.agent?.id);
		if (role.kind === "lead" && exec.name === TOOLS.subagent) { role.lead.release(exec.callId); releaseUnbound(role.lead); }
	});

	// A message a subagent sent the lead is its report only while it is the last thing the subagent did: dsh drops it as the closing text
	// when the child calls a tool afterwards (a `tool/call` event of its session) or claims a message of its inbox.
	ctx.on("agent/inbox/claimed", ({ agent }) => { const role = roleOf(agent.id); if (role.kind === "child") role.child.sent = undefined; });

	ctx.on("session/event", (session, event) => {
		if (!session?.id) return;
		if (event.type === "assistant/message") { if (leads.has(session.id)) answers.set(session.id, event.data.message); return; }
		if (event.type === "tool/call") { const role = roleOf(session.id); if (role.kind === "child") role.child.sent = undefined; return; }
		if (event.type === "user/message") {
			const owed = unadmitted.get(session.id);
			if (owed?.id !== event.data.id) return;
			unadmitted.delete(session.id);
			owed.mark();
			return;
		}
		// dsh's compaction replaces the session's history after this event (`compaction/end`): the model no longer holds what the plugin
		// told it. A lead is told its plan again at its next step; a subagent that holds an issue, its assignment. A subagent's
		// compaction never resets the lead.
		// `compaction/end` comes from dsh's compaction plugin, whose event types are not part of the session's own union.
		if ((event.type as string) === "compaction/end") {
			// A compaction that failed changed no history.
			if ((event.data as { error?: unknown } | undefined)?.error) return;
			const role = roleOf(session.id);
			if (role.kind === "lead") { role.lead.core.session.forgetTold(role.lead.id); void role.lead.saveInbox(); }
			else if (role.kind === "child") role.lead.core.session.ledger.forget(session.id);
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
		const earlier = recording.get(info.id), continued = !!earlier || lead.child(info.id).tracked;
		// A child started with no `subagent` call of the lead in flight (a Workflow's agent, a continued child the lead does not track) has
		// no spawn call to wait for either.
		const spawned = [...spawns.values()].some(spawn => spawn.leadId === lead.id);
		if (!info.local || continued || !spawned || catalog.get(lead.id)?.some(entry => entry.childId === info.id)) bind();
		// An earlier run's end that still waits is recorded first, or it would be taken for this run's.
		if (continued) {
			const run = lead.core.delegates.begins(info.id);
			child.woken = earlier ? earlier.then(() => takeBack(lead, info.id, run)) : takeBack(lead, info.id, run);
		}
		children.set(info.id, child);
	});
	// The lead's bind can return before its records are loaded when it is slow; a job queued behind the bind runs after it.
	const loaded = (lead: Lead) => lead.core.tools.idle(LIMITS.sessionReadyMs);
	const takeBack = (lead: Lead, childId: string, run?: number) => lead.core.delegates.woken(childId, undefined, run).catch(report.step("delegate wake"));

	ctx.on("subagent/end", guarded("subagent end", async (info: SubagentRunEndInfo) => {
		let child = children.get(info.id);
		// A subagent dsh listed only after the lead read which agents run: its start was never seen here, and it is taken up like the listed ones.
		const parent = child ? undefined : leads.get(info.parentSessionId);
		if (!child && parent && info.local) child = { ...deferred(), local: true, lead: parent, adopted: true };
		if (!child) return;
		const { lead, adopted, woken } = child;
		children.delete(info.id);
		child.bind();
		// The child's own hand-back to the lead is its report; else its last assistant text.
		const text = child.sent ?? blocksText(info.lastAssistantMessage);
		const outcome = OUTCOME[info.stopReason ?? ""] ?? "failed";
		const end = { id: info.id, end: randomUUID(), outcome, report: text, ...(outcome === "failed" ? { reason: info.stopReason ?? "the run ended" } : {}) };
		const record = lead.records.get(info.id), runNo = lead.core.delegates.ends(info.id);
		// Saved with the lead before anything is waited for: a plugin that unloads before it is recorded leaves it to the next instance.
		const saved = info.local && (adopted || lead.child(info.id).tracked) ? lead.saveEnd({ ...end, ...(record ? { record: carried(record) } : {}) }).catch(report.step("store")) : undefined;
		const earlier = recording.get(info.id);
		// A child registered when the plugin loaded again has its record once the lead's start has put the saved ones back; one that has it does not wait for the lead's
		// other work, unless the lead had continued it. The take-back of an earlier exit, still running, finishes before this run's exit is recorded.
		const recorded = (async () => {
			await earlier;
			if (adopted && !lead.child(info.id).tracked) await loaded(lead);
			await (woken ?? (adopted ? takeBack(lead, info.id) : undefined));
			await saved;
			// The teardown let go of the lead: its state is no longer saved, so this end is left to the next instance.
			if (closed && leads.get(lead.id) !== lead) return;
			if (lead.child(info.id).tracked) await lead.core.delegates.exit(info.id, { ...end, runNo });
			await lead.dropEnd(end.end);
		})();
		recording.set(info.id, recorded);
		try { await recorded; }
		finally { if (recording.get(info.id) === recorded) recording.delete(info.id); }
	}, () => undefined));

	try { ctx.commands.register({
		name: "kata",
		description: KATA_DESCRIPTION,
		input: { hint: KATA_USAGE_WORDS.join(" | ") },
		async handler({ agent, rawInput }: CommandInvocation) {
			const { text, failed, error } = await answerKataCommand(async () => {
				const role = roleOf(agent.id);
				if (role.kind !== "lead") return { text: MAIN_ONLY, failed: false };
				await role.lead.ready();
				return kataCommand(role.lead.core.session, role.lead.contextOf(role.lead.id), rawInput.trim(), { attention: true, context: settings.on("contract"), host: "dsh" });
			});
			if (error !== undefined) debug(error);
			return { kind: failed ? "error" : "success", text };
		},
	}); } catch (error) { debug(error); }

	// Sessions already live when the plugin loads (again after a config edit or a reload) get no `agent/created`: they come back here as resumes, and so do their running subagents.
	// The lead's start takes back as running the delegates whose agents are live (see `live` in lead.ts) and settles the others as aborted, as for any resumed lead: a child that ended while no instance
	// was loaded left no event. A live child is registered at once, so an end that comes meanwhile finds it; its end waits for the records the start puts back.
	for (const agent of ctx.agents.list()) if (isLead(agent)) {
		const lead = leadFor(agent.id, folderOf(agent));
		for (const other of ctx.agents.list()) {
			if (isLead(other) || other.session.header.origin === "side" || other.session.header.parentSession !== agent.id || children.has(other.id)) continue;
			const { bound, bind } = deferred();
			bind();
			children.set(other.id, { local: true, lead, bound, bind, adopted: true });
		}
		void track(created({ agent, source: "resume" }));
	}
}
