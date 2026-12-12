// Generated from core/session-inbox.ts; edit there.
// The lead's session inbox and what each prompt reads from Kata: the contract, the inbox requests, the address a session reads them at, and the live follower
// that has the host deliver a request as it arrives. One object behind which the engine asks for a section, an address or a live delivery; its primitives
// are in `./inbox`.
import type { AgentView } from "./delegates";
import type { Asked, SessionState } from "./engine-state";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import { createInboxFollower, createReplyStore, inboxRequests, type ReplyStore, knownProjectHead, projectHead, replyLookups, slotKey, trustedInbox, type InboxFollower, type InboxSignals, type LiveInbox } from "./inbox";
import { isKataCode, isUnusable, locateDaemon, NO_JOB, type Job, type Kata } from "./kata-cli";
import { readKataToml } from "./kata-toml";
import { kataErrorOf } from "./kata-cli";
import { LIMITS } from "./limits";
import { digest, isSessionAddress, type Binding } from "./model";
import { messageOf, type CoreEnvName, type Platform } from "./platform";
import { projectOf } from "./refs";
import { inboxPollMs } from "./settings";
import { escapeMarkup, tagged } from "./wording";

// What a recipient is told when its inbox section was non-empty and is empty now.
export const INBOX_EMPTY = "Kata inbox: empty now; the earlier requests need no action.";

// What one session's prompt reads from Kata, kept between turns. A core serves the lead and every delegate running in its
// process, so each has its own: the lead's by session id ("" when the host gives none), a delegate's by delegate id.
export type PromptReads = { cwd: string; contract?: string; contractError?: string; contractWarned?: boolean; contractSource?: string; missingSourceWarned?: boolean; inbox?: string; address?: string; pending?: Promise<void>; inboxPending?: Promise<void>; inboxNext?: Promise<void>; personInbox?: boolean; delivered?: string; polledAt?: number };
// Where the inbox address comes from: KATA_INBOX_USER unset, a person's own inbox (a bare actor: requests written for them, read by
// kata inbox and tern-kata's Attention Page, never instructions for this session), or a session inbox (`<actor>/<teammate>`).
export type InboxMode = { kind: "unset" } | { kind: "personal"; user: string } | { kind: "session"; user: string; derived?: true };
export type Reads = { cwd: string; entry: PromptReads; agent: AgentView | undefined };

// The inbox as the engine uses it.
export interface SessionInbox {
	warm(ctx: HostContext, reads: Reads, options?: { inbox?: boolean; contract?: boolean }): { entry: PromptReads; agent: AgentView | undefined; showsInbox: boolean; inboxEligible: boolean; done: Promise<void> };
	readsOf(ctx: HostContext): Reads;
	warnContract(ctx: HostContext | undefined, entry: PromptReads): void;
	toolNotice(ctx: HostContext): string | undefined;
	contractSourceSetting(): string | undefined;
	inboxIntervalMs(): number;
	inboxMode(forSid?: string): InboxMode;
	sessionAddress(): string | undefined;
	// The address the plugin derived for `forSid` (default: the bound session), when it applies: not an explicit `KATA_INBOX_USER`.
	derivedFor(forSid?: string): string | undefined;
	deriveThenReconcile(ctx: HostContext): void;
	reconcileFollower(ctx: HostContext): void;
	stopFollower(): void;
	startFollower(ctx: HostContext, address: string): void;
	liveAddress(forSid?: string): string | undefined;
	rescopeFollower(): Promise<void>;
	readInboxRequests(job: Job, cwd: string, address: string | ((actor: string) => string), ref?: string): Promise<{ mine: string; address: string; requests: ReturnType<typeof inboxRequests> }>;
	deliverLive(live: LiveInbox, text: string, report: (committed: boolean) => void): void;
	replyStore: ReplyStore;
	// Whether the live follower runs, the section text it keeps and the requests it holds.
	readonly following: boolean;
	readonly liveInbox: string | undefined;
	readonly liveRequests: { requests: unknown[]; mine: string; told: number } | undefined;
	readonly starting: string | undefined;
	readonly deriveWhy: { sid: string; source: string } | undefined;
	readonly derivePending: Promise<void> | undefined;
	readonly leadReads: Map<string, PromptReads>;
	forgetTold(): void;
	markStarting(id: string | undefined): void;
	endStarting(id: string | undefined): void;
	resetDerived(keep?: string): void;
	keepOnlyReads(keep: string | undefined): void;
	leadKey(id: string | undefined): string;
	forgetDelegate(id: string): void;
}

// What the inbox takes from the engine.
export interface SessionInboxEngine {
	state: SessionState;
	currentId(): string | undefined;
	currentCtx(): HostContext | undefined;
	platform: Platform;
	kata: Kata;
	debug(error: unknown): void;
	setting(name: CoreEnvName): string | undefined;
	main(ctx: HostContext | undefined): boolean;
	serial<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	bounded<T>(promise: Promise<T>, ms?: number): Promise<T | undefined>;
	uiOf(ctx: HostContext | undefined): HostContext["ui"] | undefined;
	probe(job: Job, cwd: string): Promise<boolean>;
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	whoami(job: Job, cwd: string): Promise<{ answered: boolean; actor?: string; source?: string }>;
	wentDown(error: unknown): void;
	tellLead(key: string, line: string, ctx: HostContext, options: { keep: boolean }): void;
	assignment(ctx: HostContext): { ref?: string; workspace?: string } | undefined;
	delegateAgent(ctx: HostContext): AgentView | undefined;
	// The host's address prefix while its session-inbox switch is on, else undefined.
	sessionInbox(): string | undefined;
	// The host follows its session inbox live: it spawns the event stream and delivers each request as an aside.
	liveInbox: LiveInbox | undefined;
	// A leading `~/` expanded.
	home(dir: string): string;
	executable: string;
	signals: InboxSignals;
	askKata(job: Job, cwd: string): Promise<Asked>;
	// Reads Kata's replies to the lead's delegates once: a live read when the follower saw one of them.
	pollVerdicts(options: { live: boolean; force: boolean }): unknown;
}

export function createSessionInbox(e: SessionInboxEngine): SessionInbox {
	// A leading `~/` is expanded here: omp's stored setting reaches no shell. A relative value stays relative, for Kata to resolve against the folder.
	const contractSourceSetting = () => { const value = e.setting("KATA_CONTRACT_SOURCE")?.trim(); return value ? e.home(value) : undefined; };
	const inboxIntervalMs = () => inboxPollMs(e.setting("KATA_INBOX_POLL_SECONDS"));
	const { state, platform, kata, debug, setting, main, serial, bounded, uiOf, probe, actor, whoami, wentDown, tellLead, signals, currentId, currentCtx } = e;
	const leadReads = new Map<string, PromptReads>();
	const delegateReads = new Map<string, PromptReads>();
	const leadKey = (id: string | undefined) => id ?? "";

	function warnContract(ctx: HostContext | undefined, entry: PromptReads) {
		const ui = uiOf(ctx);
		if (sid(currentCtx()) !== sid(ctx) || leadReads.get(leadKey(sid(ctx))) !== entry || entry.contractWarned || !entry.contractError || !ui?.notify) return;
		ui.notify(entry.contractSource ? `Kata contract source \`${entry.contractSource}\` could not be read (${entry.contractError}).` : `Kata contract was unavailable (${entry.contractError}).`, "warning");
		entry.contractWarned = true;
	}

	// A custom source's reason is Kata's own text; the default fetch keeps the command that failed in front of it.
	const contractReason = (error: unknown, custom = false) => {
		const failed = kataErrorOf(error);
		// A custom source's reason is Kata's own text; the default fetch keeps the command that failed in front of it.
		const text = custom && failed && !failed.info.killed && !failed.info.notRun && failed.info.detail ? failed.info.detail : messageOf(error);
		return Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "unknown error";
	};

	// The address the plugin derived for the current main session when KATA_INBOX_USER is unset (see `deriveInbox`).
	let derived: { sid: string; address: string } | undefined;
	// The session id Kata answered a derive's `whoami` for (and whether one is in flight): `warm` asks until Kata answers, once at a time; `session.start` and `branch` may ask again.
	// The id of the session `session.start` is binding, set synchronously, until its bind has run: `currentId()` still names the old one while the bind waits in the queue.
	let starting: string | undefined;
	let deriveTried: string | undefined, deriveBusy: string | undefined, derivePending: Promise<void> | undefined, deriveBackoff = false;
	// Why the last answered derive made no address (the source Kata named the actor from), for /kata status.
	let deriveWhy: { sid: string; source: string } | undefined;
	// `forSid`: the session whose address is wanted (default: the one bound); a session being started names itself, since the bind comes later.
	// The derived address, when it applies to `forSid` (default: the bound session): it needs its host switch still on (a setting turned off takes it away at the next reload) and no `KATA_INBOX_USER`.
	const derivedFor = (forSid = currentId()): string | undefined => derived && derived.sid === forSid && e.sessionInbox() && !setting("KATA_INBOX_USER") ? derived.address : undefined;
	const inboxMode = (forSid = currentId()): InboxMode => {
		const user = setting("KATA_INBOX_USER");
		if (!user) { const address = derivedFor(forSid); return address ? { kind: "session", user: address, derived: true } : { kind: "unset" }; }
		return isSessionAddress(user) ? { kind: "session", user } : { kind: "personal", user };
	};
	function sessionAddress(): string | undefined { const mode = inboxMode(); return mode.kind === "session" ? mode.user : undefined; }
	const addressSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 24) || "session";
	// A main session with no KATA_INBOX_USER reads its own address when the host opted in. Only an actor Kata confirmed makes one (never USER or git's name).
	async function deriveInbox(job: Job, ctx: HostContext): Promise<void> {
		const prefix = e.sessionInbox(), id = sid(ctx);
		if (!main(ctx) || !prefix || !id || setting("KATA_INBOX_USER") || derived?.sid === id) return;
		const { answered, actor: who, source } = await whoami(job, ctx.cwd);
		if (answered) { deriveTried = id; deriveBackoff = false; }
		else if (!deriveBackoff) { deriveBackoff = true; platform.setTimer(() => { deriveBackoff = false; }, LIMITS.deriveRetryMs); }
		// The session moved on while Kata answered (or another one is being started, its bind queued behind this derive): this id's address is no one's now.
		if (id !== (starting ?? currentId())) return;
		// A daemon that named no actor is no source to blame: it reads as "did not say".
		if (!who) { if (answered) deriveWhy = { sid: id, source: source === "daemon" ? "" : source ?? "" }; return; }
		// A hash of the whole id: a UUIDv7's first digits are a timestamp, so concurrent sessions in one folder would share them.
		const name = setting("KATA_TEAMMATE") || `${prefix}-${addressSlug(platform.path.basename(platform.path.resolve(ctx.cwd)))}-${digest(id).slice(0, 6)}`;
		const address = `${who}/${name}`;
		derived = { sid: id, address };
		signals.derived = address;
		deriveWhy = undefined;
		tellLead(`session-inbox:${id}`, `Kata: this session's Kata inbox is ${address}; a request sent there (\`kata notify <ref> --to ${address}\`) reaches it.`, ctx, { keep: true });
	}
		// At most one derive per session id in flight; `session.start` and `branch` ask whatever came before, `warm` only outside the backoff after an unanswered `whoami`.
	const deriveThenReconcile = (ctx: HostContext) => {
		const id = sid(ctx);
		if (deriveBusy === id) return;
		deriveBusy = id;
		const run: Promise<void> = serial(job => deriveInbox(job, ctx)).then(() => { if (derived?.sid === currentId() || (follower && followed?.address !== liveAddress())) reconcileFollower(ctx); }).catch(debug)
			.finally(() => { if (deriveBusy === id) deriveBusy = undefined; if (derivePending === run) derivePending = undefined; });
		derivePending = run;
	};

	// Which reads this context gets: the lead's, a delegate's own, or (a non-main context with no agent, such as omp's
	// advisor, which shares the lead's session id) the lead's entry, whose contract only the main session is given.
	function readsOf(ctx: HostContext): Reads {
		const cwd = e.assignment(ctx)?.workspace || ctx.cwd;
		const agent = !main(ctx) ? e.delegateAgent(ctx) : undefined;
		const folder = platform.path.resolve(cwd);
		const reads = agent ? delegateReads : leadReads;
		const key = agent ? agent.id : leadKey(sid(ctx));
		let entry = reads.get(key);
		// A delegate's entry follows its folder: the assignment may name another than the one its first call used.
		if (!entry || (agent && entry.cwd !== folder)) {
			reads.set(key, entry = { cwd: folder });
		}
		return { cwd, entry, agent };
	}

	// The contract is fetched until one arrives non-empty: Kata sends an empty one outside a `.kata.toml`
	// folder, so a mid-session `kata init` takes effect on the next turn. The inbox is read on every call, and a call
	// waits for a read that began after it was made, so a request sent before a turn reaches that turn. A read slower
	// than the caller's budget keeps running and lands in the cache for the next turn. `inbox: false` leaves the
	// inbox to a caller that keeps it current another way; `contract: false`, the contract.
	function warm(ctx: HostContext, { cwd, entry, agent }: Reads, { inbox = true, contract = true } = {}) {
		const job = NO_JOB;
		if (contract && !entry.pending && !entry.contract) {
			// Keep the reserved source for the default: some Kata builds need this exact form.
			const configured = contractSourceSetting();
			entry.pending = (async () => {
				if (!await probe(job, cwd)) return;
				if (configured) {
					// Kata resolves a relative value against the session folder and keeps it inside; only the check resolves here.
					try { await platform.realpath(platform.path.resolve(cwd, configured)); }
					catch {
						if (!entry.missingSourceWarned && uiOf(ctx)?.notify) {
							entry.missingSourceWarned = true;
							uiOf(ctx)?.notify?.(`Kata contract source \`${configured}\` does not exist; Kata uses its built-in contract.`, "warning");
						}
					}
				}
				const raw = await kata.run(job, ["agent-contract-hook", "--source", configured ?? "kata-agent-contract-hook"], cwd, { timeout: LIMITS.contractFetchMs, workspace: false });
				let output: any;
				try { output = JSON.parse(raw); } catch { throw new Error("invalid JSON from kata agent-contract-hook"); }
				const out = output?.hookSpecificOutput?.additionalContext;
				if (typeof out !== "string") throw new Error("unexpected hook output");
				entry.contract = out;
				entry.contractError = undefined;
			})().catch(async error => {
				debug(error);
				// Kata stopped answering (the daemon, the hook's timeout), or the folder has no project to read a source for: like the probe's outage, no stub and no warning; the next prompt asks again.
				if (isKataCode(error, "unsupported_version") || isUnusable(error)) { entry.contractError = undefined; if (isUnusable(error)) wentDown(error); return; }
				if (configured && await readKataToml(platform, platform.path.resolve(cwd)) === undefined) { entry.contractError = undefined; return; }
				entry.contractSource = configured;
				entry.contractError = contractReason(error, !!configured);
				if (!agent) warnContract(currentCtx(), entry);
			}).finally(() => { entry.pending = undefined; });
		}
		if (main(ctx) && e.sessionInbox() && derived?.sid !== currentId() && deriveTried !== currentId() && !deriveBusy && !deriveBackoff && !setting("KATA_INBOX_USER")) deriveThenReconcile(ctx);
		// A delegate's core has no derived address of its own: the lead's current one (or the one its agent kept when it started) stands in for it.
		const leadAddress = agent && e.sessionInbox() ? signals.derived ?? agent.leadInbox : undefined;
		const lead = inboxMode();
		const mode: InboxMode = lead.kind === "unset" && leadAddress && isSessionAddress(leadAddress) ? { kind: "session", user: leadAddress, derived: true } : lead;
		let inboxRead: Promise<void> | undefined;
		if (!main(ctx)) {
			// A delegate reads its own session inbox, <actor>/<teammate>, and only when the lead opted in with one; with no agent
			// it reads none, and never the lead's. A pi child's own process already holds its address in KATA_INBOX_USER.
			if (agent && inbox && mode.kind === "session") {
				const user = mode.user, own = user.endsWith(`/${agent.teammate}`);
				inboxRead = readInbox(entry, job, cwd, e.assignment(ctx)?.ref, mine => { const at = own ? user : `${mine}/${agent.teammate}`; signals.keys.set(agent.id, slotKey(at)); return at; });
			}
		} else if (mode.kind === "personal") {
			// A bare actor is a person's own inbox (requests written for them, read by kata inbox and tern-kata's
			// Attention Page), never instructions for this session. Only <actor>/<teammate> is a session inbox.
			if (!entry.personInbox) {
				entry.personInbox = true;
				uiOf(ctx)?.notify?.(`KATA_INBOX_USER=${mode.user} is a personal inbox, so this session reads none. Use ${mode.user}/<name> for a session inbox.`, "warning");
			}
		} else if (inbox && mode.kind === "session") {
			const user = mode.user;
			inboxRead = readInbox(entry, job, cwd, undefined, () => user);
		}
		const done = Promise.all([entry.pending && bounded(entry.pending, LIMITS.contractReadMs), inboxRead]).then(() => undefined);
		return { entry, agent, showsInbox: main(ctx) || !!agent, inboxEligible: mode.kind === "session" && (main(ctx) || !!agent), done };
	}

	// A folder with no `.kata.toml` gives Kata no project to read the inbox or the event stream of: they name the plan's project, and every project
	// before a plan exists (`--all` and `--workspace` exclude each other). The probe says whether the folder is one; a plan bound without a probe (a
	// restored parent, `KATA_REF`) leaves it unsaid, and then one `kata list --limit 1` asks. A verdict is kept per folder, except one taken while Kata was down.
	const unboundFolders = new Map<string, boolean>();
	async function unboundFolder(job: Job, cwd: string): Promise<boolean | undefined> {
		const folder = platform.path.resolve(cwd);
		// A verdict taken while Kata answered stands through an outage.
		const kept = unboundFolders.get(folder);
		if (kept !== undefined) return kept;
		await probe(job, folder);
		if (state.scope === "down") return undefined;
		let unbound = state.refusal !== undefined;
		if (!unbound && state.scope === "bound") {
			const asked = await e.askKata(job, folder);
			if (asked.kind === "down") return undefined;
			if (asked.kind === "other") throw asked.error;
			unbound = asked.kind === "unbound";
		}
		unboundFolders.set(folder, unbound);
		return unbound;
	}
	type InboxScope = { args: string[]; workspace: boolean };
	// Undefined while Kata cannot say whether the folder is a workspace (it is down and no verdict was taken yet).
	async function knownScope(job: Job, cwd: string): Promise<InboxScope | undefined> {
		const unbound = await unboundFolder(job, cwd);
		if (unbound === undefined) return undefined;
		if (!unbound) return { args: [], workspace: true };
		return state.plan.parent ? { args: ["--project", projectOf(state.plan.parent)], workspace: true } : { args: ["--all"], workspace: false };
	}
	const inboxScope = async (job: Job, cwd: string): Promise<InboxScope> => await knownScope(job, cwd) ?? { args: [], workspace: true };
	const inboxRecord = async (job: Job, cwd: string, address: string): Promise<unknown> => {
		const { args, workspace } = await inboxScope(job, cwd);
		return JSON.parse(await kata.run(job, ["inbox", "--for", address, ...args], cwd, { workspace }));
	};
	// Reply notices name the comment they answer: one `kata show` per notice, kept for the session.
	const replyStore = createReplyStore();
	const showFor = (job: Job, cwd: string) => (ref: string) => kata.run(job, ["show", ref, "--json"], cwd);
	async function readInboxRequests(job: Job, cwd: string, address: string | ((actor: string) => string), ref?: string) {
		const mine = await actor(job, cwd, ref);
		const at = typeof address === "string" ? address : address(mine);
		return { mine, address: at, requests: inboxRequests(await inboxRecord(job, cwd, at)) };
	}

	// Only requests from the session's own actor reach the prompt. A failed read (or actor lookup) keeps the last inbox;
	// no trusted request removes the section. `ref` picks the actor's project; `addressFor` names the inbox from that actor.
	function readInbox(entry: PromptReads, job: Job, cwd: string, ref: string | undefined, addressFor: (actor: string) => string): Promise<void> {
		const read = (): Promise<void> => {
			entry.polledAt = performance.now();
			const running: Promise<void> = (async () => {
				const { mine, address, requests } = await readInboxRequests(job, cwd, who => entry.address = addressFor(who), ref);
				await Promise.all(replyLookups(requests, mine, LIMITS.replyLookups, replyStore.get).map(r => replyStore.load(r.ref, r.re, showFor(job, cwd))));
				entry.inbox = trustedInbox(requests, mine, address, undefined, replyStore.get);
			})().catch(debug).finally(() => { if (entry.inboxPending === running) entry.inboxPending = undefined; });
			return entry.inboxPending = running;
		};
		// A read already running may have begun before a request this call must show, so one more read follows it,
		// shared by every call made meanwhile.
		return !entry.inboxPending ? read() : entry.inboxNext ??= entry.inboxPending.then(() => { entry.inboxNext = undefined; return read(); });
	}

	// ------------------------------------------------------------ live inbox

	// A host answers a delivery by settling the promise it returns, or (for a message it can only confirm later) by calling `done` and returning nothing.
	// An answer that never comes is a drop when the follower stops (the session ended or changed): every delivery ends up told or queued.
	const unanswered = new Set<() => void>();
	function deliverLive(live: LiveInbox, text: string, report: (committed: boolean) => void) {
		let answered = false;
		const drop = () => done(false);
		const done = (committed: boolean) => { if (answered) return; answered = true; unanswered.delete(drop); report(committed); };
		unanswered.add(drop);
		let outcome: void | Promise<unknown>;
		try { outcome = live.deliver(text, done); } catch (error) { done(false); throw error; }
		if (outcome && typeof (outcome as Promise<unknown>).then === "function") (outcome as Promise<unknown>).then(() => done(true), error => { debug(error); done(false); });
	}
	// While the follower runs, `liveInbox` is the main session's `<kata_inbox>` text and the per-turn read is skipped for it.
	// `liveRequests`: every request the follower holds, so `/kata inbox` lists those the model was told by a notice as well as the ones `liveInbox` (the section) still carries.
	let liveInbox: string | undefined, liveRequests: { requests: unknown[]; mine: string; told: number } | undefined, follower: InboxFollower | undefined;
	function stopFollower() {
		if (follower) signals.following = false;
		follower?.stop();
		follower = undefined;
		followed = undefined;
		for (const drop of [...unanswered]) drop();
		liveInbox = undefined;
		liveRequests = undefined;
	}

	// Where Kata sends this folder's requests, for the head cache; undefined when Kata does not say (the head is then not cached).
	const daemonOf = (job: Job, cwd: string) => locateDaemon(kata.run, job, cwd, setting("KATA_HTTP_TIMEOUT")).catch(error => { debug(error); return undefined; });

	// The scope the running follower reads and tails with, and the context it started in: a plan bound later (a `KATA_REF` or a restored
	// parent after the stream started, a first `todo`) changes the scope, and the stream restarts to follow the plan's project.
	let followed: { ctx: HostContext; address: string; scope?: string } | undefined;
	const scopeKey = (scope: InboxScope) => JSON.stringify(scope);
	async function rescopeFollower() {
		const at = followed;
		if (!follower || !at || at.scope === undefined) return;
		const scope = await knownScope(NO_JOB, platform.path.resolve(at.ctx.cwd));
		if (followed !== at || !scope || scopeKey(scope) === at.scope) return;
		// The stream follows the new scope from where it was; the requests and what the model was told stay.
		// Claimed before the stream restarts, so two racing calls restart it once.
		at.scope = scopeKey(scope);
		follower.restream();
	}

	// Requests are delivered by the host: an idle session starts a turn on them, a working one takes them at its
	// next step boundary without losing its tool batch. The sender is a relayed agent request, not the person.
	function startFollower(ctx: HostContext, address: string) {
		const job = NO_JOB, cwd = platform.path.resolve(ctx.cwd), live = e.liveInbox!;
		const at: NonNullable<typeof followed> = followed = { ctx, address };
		follower = createInboxFollower({
			address,
			actor: () => actor(job, cwd),
			read: () => inboxRecord(job, cwd, address),
			spawn: async cursor => {
				const known = await knownScope(job, cwd), { args, workspace } = known ?? { args: [], workspace: true };
				// A scope guessed while Kata is down is not what the stream follows: the next change of a known one restarts it.
				at.scope = known ? scopeKey(known) : undefined;
				return live.spawn([e.executable, "events", "--tail", "--json", ...workspace ? ["--workspace", cwd] : [], ...args, ...(cursor ? ["--last-event-id", String(cursor)] : [])], cwd);
			},
			deliver: (text, done) => deliverLive(live, text, done),
			line: text => {
				const all = text.includes('"reset_required"') || text.includes('"type":"issue.soft_deleted"') || text.includes('"type":"issue.restored"');
				for (const [id, key] of signals.keys) if (all || text.includes(key)) signals.due.add(id);
			},
			publish: (text, snapshot) => { liveInbox = text; liveRequests = snapshot; },
			head: async () => {
				const { args: scope, workspace } = await inboxScope(job, cwd);
				const run = (args: string[]) => kata.run(job, [...args, ...scope], cwd, { workspace });
				// Every project's events are one log under store-wide ids, and event ids belong to one daemon: only a project of a located daemon has a head to keep.
				const daemon = workspace ? await daemonOf(job, cwd) : undefined;
				return daemon ? knownProjectHead(cwd, run, setting("KATA_HOME"), daemon) : projectHead(run);
			},
			now: () => performance.now(),
			setTimer: (fn, ms) => platform.setTimer(fn, ms),
			clearTimer: handle => platform.clearTimer(handle),
			debug,
			replied: () => void e.pollVerdicts({ live: true, force: true }),
			replies: { get: replyStore.get, load: (ref, re) => replyStore.load(ref, re, showFor(job, cwd)) },
		});
		signals.following = true;
		follower.start();
	}

	function liveAddress(forSid?: string): string | undefined {
		const mode = inboxMode(forSid);
		return e.liveInbox && mode.kind === "session" ? mode.user : undefined;
	}
	function reconcileFollower(ctx: HostContext) {
		const address = liveAddress();
		// A branch may have moved to other messages, and the model may not hold what was delivered on the old one.
		follower?.forgetTold();
		if (!!address === !!follower && followed?.address === address) { void rescopeFollower().catch(debug); return; }
		stopFollower();
		if (address) startFollower(ctx, address);
	}


	// What a tool result tells of the inbox for `ctx`: the section as a notice when it changed since the model was told, and a fresh read when one is due.
	function toolNotice(ctx: HostContext): string | undefined {
		if (main(ctx) && follower) return undefined;
		if (!main(ctx) && !e.delegateAgent(ctx)) return undefined;
		const reads = readsOf(ctx), { entry, agent } = reads;
		const inbox = entry.inbox ?? "";
		let notice: string | undefined;
		if (inbox !== (entry.delivered ?? "")) {
			entry.delivered = inbox;
			notice = tagged("inbox", inbox || INBOX_EMPTY);
		}
		const now = performance.now(), polled = entry.polledAt;
		const due = polled === undefined || (agent && signals.following ? signals.due.has(agent.id) || now - polled >= LIMITS.followedInboxPollMs : now - polled >= inboxIntervalMs());
		if (!entry.inboxPending && due) { if (agent) signals.due.delete(agent.id); void warm(ctx, reads, { contract: false }); }
		return notice;
	}

	return {
		warm, readsOf, warnContract, toolNotice, contractSourceSetting, inboxIntervalMs, inboxMode, sessionAddress, derivedFor, deriveThenReconcile, reconcileFollower, stopFollower, startFollower, liveAddress, rescopeFollower, readInboxRequests, deliverLive, replyStore,
		// Whether the live follower runs, the section text it keeps and the requests it holds (see `liveInbox`, `liveRequests`).
		get following() { return !!follower; },
		get liveInbox() { return liveInbox; },
		get liveRequests() { return liveRequests; },
		get starting() { return starting; },
		get deriveWhy() { return deriveWhy; },
		get derivePending() { return derivePending; },
		get leadReads() { return leadReads; },
		forgetTold() { follower?.forgetTold(); },
		markStarting(id: string | undefined) { starting = id; },
		endStarting(id: string | undefined) { if (starting === id) starting = undefined; },
		// A new session starts: the previous one's derived address must not be read while it binds.
		resetDerived(keep?: string) { if (derived && derived.sid !== keep) { derived = undefined; signals.derived = undefined; } },
		// The reads of every lead session but `keep` are dropped.
		keepOnlyReads(keep: string | undefined) { for (const other of [...leadReads.keys()]) if (other !== leadKey(keep)) leadReads.delete(other); },
		leadKey,
		// A delegate's reads and inbox slots live in its own core and go when its own session ends.
		forgetDelegate(id: string) { delegateReads.delete(id); signals.keys.delete(id); signals.due.delete(id); },
	};
}
