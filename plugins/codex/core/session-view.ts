// Generated from core/session-view.ts; edit there.
// What `/kata` and the startup check read: Kata's answer to a first call, who the session acts as, the inbox it reads, the contract it holds and the settings
// that decided them, and the tickets ready to work on.
import { hookText, readAgentHooks, type AgentHook, type AgentHooks } from "./agent-hook";
import type { SessionState, ShellMemory, Asked } from "./engine-state";
import { sessionIdOf, type HostContext } from "./host-types";
import { isKataCode, KataError, NO_JOB, type Job, type Kata } from "./kata-cli";
import { LIMITS } from "./limits";
import { debugFileOf, messageOf, type Platform } from "./platform";
import { projectOf } from "./refs";
import { startupProblemOf, startupProblemOfError, supplies, type InboxView, type ReadyFilter, type ReadyView, type SessionView, type StartupProblem, type ViewOptions } from "./session-status";
import type { SessionInbox } from "./session-inbox";

interface SessionViewEngine {
	state: SessionState;
	touched(): ShellMemory;
	currentId(): string | undefined;
	platform: Platform;
	kata: Kata;
	attention: { enabled: boolean; hookOwnsRef: boolean };
	attentionRead(): AgentHook | undefined;
	inbox: SessionInbox;
	debug(error: unknown): void;
	probe(job: Job, cwd: string): Promise<boolean>;
	askKata(job: Job, cwd: string): Promise<Asked>;
	wentDown(error: unknown): void;
	linked(): void;
	// Runs the held Kata step again at once (see `retryKata`).
	retryHeld(ctx: HostContext): Promise<unknown>;
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	actorConfirmed(session: string | undefined): string | undefined;
	candidate(cwd: string): { project?: string; register?: boolean; unchosen?: boolean };
	// Kata refused the folder again: which project would be its own is worked out anew, as another session may have made or renamed it since.
	refused(cwd: string, refusal: Record<string, unknown>): Promise<void>;
	workspaceProject(folder: string): Promise<string | undefined>;
	teammate(): string;
	teammateImplicit(): boolean;
	configuredRef(): string | undefined;
	refGuardOn(): boolean;
	executable: string;
	executableSetting: string;
	debugFile?: string;
	liveInbox: unknown;
	pluginVersion?: string;
	settingsReport?(): { sources: Partial<Record<string, string>>; warnings: readonly string[] };
}

export function createSessionView(e: SessionViewEngine) {
	const { state, touched, currentId, platform, kata, attention, inbox: box, debug, probe, askKata, wentDown, actor } = e;
	const path = platform.path;
	const candidateRefs = () => [...new Set([state.plan.parent, e.configuredRef(), ...touched().claimed].filter((ref): ref is string => !!ref))];
	// A real call, whatever the session knew before: a Kata that stopped mid-session is noticed here.
	// Resolves to what went wrong, if anything did.
	async function pingKata(cwd: string): Promise<unknown> {
		try {
			if (state.scope === "unknown" || state.scope === "down") return await probe(NO_JOB, cwd) ? undefined : new Error(state.outage);
			const asked = await askKata(NO_JOB, cwd);
			if (asked.kind === "down") { wentDown(asked.error); return asked.error; }
			if (asked.kind === "other") { debug(asked.error); return asked.error; }
			if (asked.kind === "ok") e.linked();
			else if (!state.plan.parent) await e.refused(cwd, asked.refusal);
			return undefined;
		} catch (error) { debug(error); return error; }
	}
	const noAddress = ({ none, unconfirmed }: SessionView["inbox"]): InboxView => ({ none, ...unconfirmed !== undefined ? { unconfirmed } : {} });
	async function sessionInbox(ctx: HostContext, opts: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean } = {}): Promise<InboxView> {
		const inbox = box.describe();
		if (opts.nativeInbox && !inbox.address) return { ...noAddress(inbox), native: true };
		const hook = opts.nativeInbox && opts.harness ? await suppliedBy(ctx, opts.harness, opts.adapterLoaded) : undefined;
		const native = opts.nativeInbox ? { native: true as const, ...supplies(hook) ? {} : { unsupplied: { kind: hook!.kind === "unknown" ? "unknown" as const : "none" as const, text: hookText(hook!, opts.harness!).replace(/^.*? — /, "") } } } : {};
		if (!inbox.address) return noAddress(inbox);
		try {
			const { text, counts } = await box.render(ctx, inbox.address);
			return { address: inbox.address, text, counts, ...native };
		} catch (error) { return { address: inbox.address, failed: messageOf(error), code: error instanceof KataError ? error.code : undefined, ...native }; }
	}
	const agentHooks = (ctx: HostContext, harness: string) => readAgentHooks(args => kata.run(NO_JOB, args, ctx.cwd, { timeout: LIMITS.agentHookMs }), harness);
	const agentHook = async (ctx: HostContext, harness: string) => (await agentHooks(ctx, harness)).contract;

	// A loaded adapter the host knows of settles a read that is not Kata's own hook (`none`, `unknown`, `attention`, `outdated`).
	const settle = (hook: AgentHook, adapterLoaded?: boolean): AgentHook => adapterLoaded && hook.kind !== "hook" ? { kind: "loaded" } : hook;
	async function suppliedBy(ctx: HostContext, harness: string, adapterLoaded?: boolean): Promise<AgentHook> {
		return settle(await agentHook(ctx, harness), adapterLoaded);
	}


	async function startupProblem(cwd: string): Promise<StartupProblem | undefined> {
		if (state.scope === "workspace" || state.scope === "unbound" || state.scope === "bound") return undefined;
		const asked = await askKata(NO_JOB, cwd);
		if (asked.kind !== "down" && asked.kind !== "other") return undefined;
		const problem = startupProblemOfError(asked.error, kata.release());
		if (!problem && asked.kind === "other") debug(asked.error);
		return problem;
	}

	async function sessionView(ctx: HostContext, opts: ViewOptions = {}): Promise<SessionView> {
		await pingKata(ctx.cwd);
		await e.retryHeld(ctx);
		// Read once, before the awaits: the actor and the project describe the same plan.
		const parent = state.plan.parent, down = state.scope === "down";
		const identity: { who?: string; error?: string } = down ? { error: state.outage } : await actor(NO_JOB, ctx.cwd).then(who => ({ who, error: undefined }), error => ({ who: undefined, error: messageOf(error) }));
		const read = down || opts.nativeInbox ? undefined : await sessionInbox(ctx);
		const inbox = box.describe();
		if (inbox.address && opts.nativeInbox) inbox.delivery = "kata";
		if (read?.failed !== undefined) { inbox.delivery = "failed"; inbox.code = read.code; }
		const { contract, error: contractError } = box.contractOf(ctx), contractSource = box.contractSource();
		const contractMissing = opts.context !== false && await box.contractMissing(ctx);
		// A host's own answer for the contract (`opts.hook`) stands; otherwise Kata's offline status is read.
		let hook: AgentHook | undefined = opts.hook, attentionHook: AgentHook | undefined = e.attentionRead();
		if (!hook && opts.harness && opts.attention && !attentionHook) {
			const read: AgentHooks = await agentHooks(ctx, opts.harness);
			attentionHook = read.attention;
			if (opts.context === false || opts.nativeInbox) hook = settle(read.contract, opts.adapterLoaded);
		} else if (!hook && opts.harness && (opts.context === false || opts.nativeInbox)) hook = await suppliedBy(ctx, opts.harness, opts.adapterLoaded);
		const release = kata.release();
		const outageKind = state.scope === "down" ? state.outageKind : undefined;
		const target = parent ? undefined : e.candidate(ctx.cwd);
		return { hook, problem: startupProblemOf({ kind: outageKind, detail: state.outage }, release), attention: opts.attention ? attention.enabled && !attention.hookOwnsRef ? "plugin" : attentionHook : undefined, attentionSplit: opts.attention && attention.enabled && attention.hookOwnsRef, ...opts.attentionRow ? { attentionRow: opts.attentionRow } : {}, hookHarness: opts.harness, versions: { plugin: e.pluginVersion, kata: release, host: opts.host, ...opts.hostBelow ? { hostBelow: opts.hostBelow } : {} },
			...opts.todoBackend !== undefined ? { todoBackend: opts.todoBackend } : {},
			workspace: path.resolve(ctx.cwd), scope: state.scope, outage: state.outage, outageKind, ...state.hubOutage && currentId() === sessionIdOf(ctx) ? { hubOutage: { parent: state.plan.parent } } : {}, project: parent ? projectOf(parent) : target!.unchosen ? undefined : target!.project ?? await e.workspaceProject(ctx.cwd), ...target?.unchosen ? { chosenLater: true as const } : {},
			actor: identity.who, actorError: identity.error, actorLocal: identity.who !== undefined && e.actorConfirmed(currentId()) !== identity.who, teammate: e.teammate(), ...(e.teammateImplicit() ? { teammateDefault: true as const } : {}), inbox, refs: candidateRefs(), counts: read?.counts,
			contract: opts.context === false ? "off" : contract ? new TextEncoder().encode(contract).length : "not-fetched",
			contractError: opts.context === false || contract ? undefined : contractError, contractSource: opts.context === false ? undefined : contractSource, ...contractMissing ? { contractMissing: true as const } : {},
			settings: { executable: e.executable, executableSetting: e.executableSetting, refGuard: e.refGuardOn(), liveInbox: !!e.liveInbox, debug: !!debugFileOf(e.debugFile), contractSource, ...e.settingsReport?.() } };
	}


	// The project `/kata status` names: the plan parent's, else the folder's. The first call learns whether the folder has one.
	async function ready(ctx: HostContext, { label, priority }: ReadyFilter = {}): Promise<ReadyView> {
		const failed = await pingKata(ctx.cwd);
		if (failed) throw failed;
		const target = state.plan.parent ? { project: projectOf(state.plan.parent) } : e.candidate(ctx.cwd);
		// A project of the candidate's name may belong to another folder.
		if (target.unchosen) return { noProject: true, tickets: [] };
		const named = target.project;
		try {
			const out = await kata.run(NO_JOB, ["ready", "--unowned", "--sort", "priority", ...named ? ["--project", named] : [], ...label ? [`--label=${label}`] : []], ctx.cwd);
			const issues = JSON.parse(out).issues as { qualified_id: string; title: string; priority?: number | null; labels?: string[] }[];
			const listed = priority === undefined ? issues : issues.filter(issue => typeof issue.priority === "number" && issue.priority <= priority);
			const tickets = listed.map(issue => ({ ref: issue.qualified_id, title: issue.title, priority: issue.priority, labels: issue.labels }));
			return { project: named ?? (issues[0] ? projectOf(issues[0].qualified_id) : await e.workspaceProject(ctx.cwd)), label, priority, leftOut: issues.length - listed.length, tickets };
		} catch (error) {
			// A plan parent's or a configured project that Kata does not know is a failure to name, not a folder without one.
			if (isKataCode(error, "project_not_initialized") && (!named || target.register)) return { noProject: true, tickets: [] };
			throw error;
		}
	}

	return { view: sessionView, inbox: sessionInbox, ready, agentHooks, agentHook, startupProblem };
}
