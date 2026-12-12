// Generated from core/session-view.ts; edit there.
// What `/kata status` and the startup check read: Kata's answer to a first call, who the session acts as, the inbox it reads, the contract it holds and the settings
// that decided them.
import { hookText, readAgentHooks, type AgentHook, type AgentHooks } from "./agent-hook";
import type { SessionState, ShellMemory, Asked } from "./engine-state";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import { countInbox, trustedInbox } from "./inbox";
import { isKataCode, KataError, NO_JOB, outageKindOf, type Job, type Kata } from "./kata-cli";
import { LIMITS } from "./limits";
import { debugFileOf, messageOf, type Platform } from "./platform";
import { projectOf } from "./refs";
import { supplies, type InboxView, type SessionView, type StartupProblem, type ViewOptions } from "./session-status";
import type { SessionInbox } from "./session-inbox";

export interface SessionViewEngine {
	state: SessionState;
	touched(): ShellMemory;
	currentId(): string | undefined;
	platform: Platform;
	kata: Kata;
	attention: { enabled: boolean; hookOwnsRef: boolean };
	attentionRead(): AgentHook | undefined;
	inbox: SessionInbox;
	debug(error: unknown): void;
	main(ctx: HostContext | undefined): boolean;
	probe(job: Job, cwd: string): Promise<boolean>;
	askKata(job: Job, cwd: string): Promise<Asked>;
	wentDown(error: unknown): void;
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	actorConfirmed(session: string | undefined): string | undefined;
	candidate(cwd: string): { project?: string };
	workspaceProject(folder: string): Promise<string | undefined>;
	teammate(): string;
	configuredRef(): string | undefined;
	refGuardOn(): boolean;
	executable: string;
	executableSetting: string;
	debugFile?: string;
	liveInbox: unknown;
	sessionInbox(): string | undefined;
	settingsReport?(): { sources: Partial<Record<string, string>>; warnings: readonly string[] };
}

export function createSessionView(e: SessionViewEngine) {
	const { state, touched, currentId, platform, kata, attention, inbox: box, debug, main, probe, askKata, wentDown, actor } = e;
	const path = platform.path;
	const candidateRefs = () => [...new Set([state.plan.parent, e.configuredRef(), ...touched().claimed].filter((ref): ref is string => !!ref))];
	const inboxAddress = (): SessionView["inbox"] => {
		const mode = box.inboxMode();
		if (mode.kind === "session") return { address: mode.user, ...mode.derived ? { derived: true as const } : {}, delivery: e.liveInbox ? "live" : "per prompt" };
		const why = mode.kind === "unset" && e.sessionInbox() && box.deriveWhy && box.deriveWhy.sid === currentId() ? box.deriveWhy.source : undefined;
		return { none: mode.kind, ...why !== undefined ? { unconfirmed: why } : {} };
	};
	// A real call, whatever the session knew before: a Kata that stopped mid-session is noticed here.
	async function pingKata(cwd: string): Promise<void> {
		try {
			if (state.scope === "unknown" || state.scope === "down") { await probe(NO_JOB, cwd); return; }
			const asked = await askKata(NO_JOB, cwd);
			if (asked.kind === "down") wentDown(asked.error);
			else if (asked.kind === "other") debug(asked.error);
		} catch (error) { debug(error); }
	}
	async function sessionInbox(ctx: HostContext, opts: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean } = {}): Promise<InboxView> {
		const inbox = inboxAddress();
		if (opts.nativeInbox && !inbox.address) return { none: inbox.none, native: true };
		const hook = opts.nativeInbox && opts.harness ? await suppliedBy(ctx, opts.harness, opts.adapterLoaded) : undefined;
		const native = opts.nativeInbox ? { native: true as const, ...supplies(hook) ? {} : { unsupplied: { kind: hook!.kind === "unknown" ? "unknown" as const : "none" as const, text: hookText(hook!, opts.harness!).replace(/^.*? — /, "") } } } : {};
		if (!inbox.address) return { none: inbox.none };
		if (main(ctx) && box.following && box.liveRequests) return { address: inbox.address, text: trustedInbox(box.liveRequests.requests, box.liveRequests.mine, inbox.address, "", box.replyStore.get), counts: countInbox(box.liveRequests.requests, box.liveRequests.mine), ...native };
		try {
			const { mine, requests } = await box.readInboxRequests(NO_JOB, ctx.cwd, inbox.address);
			return { address: inbox.address, text: trustedInbox(requests, mine, inbox.address, "", box.replyStore.get), counts: countInbox(requests, mine), ...native };
		} catch (error) { return { address: inbox.address, failed: messageOf(error), code: error instanceof KataError ? error.code : undefined, ...native }; }
	}
	const agentHooks = (ctx: HostContext, harness: string) => readAgentHooks(args => kata.run(NO_JOB, args, ctx.cwd, { timeout: LIMITS.agentHookMs }), harness);
	const agentHook = async (ctx: HostContext, harness: string) => (await agentHooks(ctx, harness)).contract;

	// A loaded adapter the host knows of settles a `none` or `unknown` read.
	async function suppliedBy(ctx: HostContext, harness: string, adapterLoaded?: boolean): Promise<AgentHook> {
		const hook = await agentHook(ctx, harness);
		return adapterLoaded && hook.kind !== "hook" ? { kind: "loaded" } : hook;
	}


	async function startupProblem(cwd: string): Promise<StartupProblem | undefined> {
		if (state.scope === "workspace" || state.scope === "unbound" || state.scope === "bound") return undefined;
		const asked = await askKata(NO_JOB, cwd);
		if (asked.kind === "down") return { kind: outageKindOf(asked.error), detail: messageOf(asked.error) };
		if (asked.kind !== "other") return undefined;
		if (isKataCode(asked.error, "unsupported_version")) { const { version, meets } = kata.release() ?? {}; return { kind: meets === false ? "below" : "unproven", version }; }
		debug(asked.error);
		return undefined;
	}

	async function sessionView(ctx: HostContext, opts: ViewOptions = {}): Promise<SessionView> {
		await pingKata(ctx.cwd);
		// Read once, before the awaits: the actor and the project describe the same plan.
		const parent = state.plan.parent, down = state.scope === "down";
		const identity: { who?: string; error?: string } = down ? { error: state.outage } : await actor(NO_JOB, ctx.cwd).then(who => ({ who, error: undefined }), error => ({ who: undefined, error: messageOf(error) }));
		const read = down || opts.nativeInbox ? undefined : await sessionInbox(ctx);
		const inbox = inboxAddress();
		if (inbox.address && opts.nativeInbox) inbox.delivery = "kata";
		if (read?.failed !== undefined) { inbox.delivery = "failed"; inbox.code = read.code; }
		const reads = box.leadReads.get(box.leadKey(sid(ctx))), contract = reads?.contract, contractSource = box.contractSourceSetting();
		let hook: AgentHook | undefined, attentionHook: AgentHook | undefined = e.attentionRead();
		if (opts.harness && opts.attention && !e.attentionRead()) {
			const read: AgentHooks = await agentHooks(ctx, opts.harness);
			attentionHook = read.attention;
			if (opts.context === false || opts.nativeInbox) hook = opts.adapterLoaded && read.contract.kind !== "hook" ? { kind: "loaded" } : read.contract;
		} else if (opts.harness && (opts.context === false || opts.nativeInbox)) hook = await suppliedBy(ctx, opts.harness, opts.adapterLoaded);
		const release = kata.release();
		return { hook, attention: opts.attention ? attention.enabled && !attention.hookOwnsRef ? "plugin" : attentionHook : undefined, attentionSplit: opts.attention && attention.enabled && attention.hookOwnsRef, hookHarness: opts.harness, versions: { plugin: opts.plugin, kata: release, host: opts.host, ...opts.hostBelow ? { hostBelow: opts.hostBelow } : {} },
			workspace: path.resolve(ctx.cwd), scope: state.scope, outage: state.outage, outageKind: state.scope === "down" ? state.outageKind : undefined, project: parent ? projectOf(parent) : e.candidate(ctx.cwd).project ?? await e.workspaceProject(ctx.cwd),
			actor: identity.who, actorError: identity.error, actorLocal: identity.who !== undefined && e.actorConfirmed(currentId()) !== identity.who, teammate: e.teammate(), inbox, refs: candidateRefs(), counts: read?.counts,
			contract: opts.context === false ? "off" : contract ? new TextEncoder().encode(contract).length : "not-fetched",
			contractError: opts.context === false || contract ? undefined : reads?.contractError, contractSource: opts.context === false ? undefined : contractSource,
			settings: { executable: e.executable, executableSetting: e.executableSetting, refGuard: e.refGuardOn(), liveInbox: !!e.liveInbox, debug: !!debugFileOf(e.debugFile), contractSource, ...e.settingsReport?.() } };
	}


	return { view: sessionView, inbox: sessionInbox, agentHooks, agentHook, startupProblem };
}
