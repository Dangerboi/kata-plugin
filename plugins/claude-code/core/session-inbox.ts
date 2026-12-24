// Generated from core/session-inbox.ts; edit there.
// The lead's session inbox and what each prompt reads from Kata: the contract, the inbox requests, the address a session reads them at, and the live follower
// that has the host deliver a request as it arrives. Its primitives are in `./inbox`.
import type { AgentView } from "./delegates";
import type { Asked, SessionState } from "./engine-state";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import { countInbox, createInboxFollower, createReplyStore, inboxRequests, knownProjectHead, projectHead, replyLookups, slotKey, trustedInbox, type InboxCounts, type InboxFollower, type InboxSignals, type LiveInbox } from "./inbox";
import { isKataCode, isUnusable, kataErrorOf, locateDaemon, NO_JOB, type Job, type Kata, reasonOf } from "./kata-cli";
import { findKataToml } from "./kata-toml";
import { LIMITS } from "./limits";
import { digest, isSessionAddress } from "./model";
import { messageOf, type CoreEnvName, type Platform } from "./platform";
import { projectOf } from "./refs";
import { quoteIfNeeded } from "./shell-lex";
import { LEAD_RECIPIENT, type Ledger } from "./session-ledger";
import type { SessionView } from "./session-status";
import { inboxPollMs } from "./settings";
import { contractSourceMissingNotice, contractStubLine, contractUnreadNotice, derivedInboxLine, inboxAgain, INBOX_EMPTY, personalInboxNotice, tagged } from "./wording";

// What one session's prompt reads from Kata, kept between turns. A core serves the lead and every delegate running in its
// process, so each has its own: the lead's by session id ("" when the host gives none), a delegate's by delegate id.
type PromptReads = { cwd: string; recipient: string; contract?: string; contractError?: string; contractWarned?: boolean; contractSource?: string; missingSourceWarned?: boolean; missingSource?: string; inbox?: string; inboxAt?: string; address?: string; pending?: Promise<void>; inboxPending?: Promise<void>; inboxNext?: Promise<void>; personInbox?: boolean };
// Where the inbox address comes from: KATA_INBOX_USER unset, a person's own inbox (a bare actor: requests written for them, read by
// kata inbox and tern-kata's Attention Page, never instructions for this session), or a session inbox (`<actor>/<teammate>`).
type InboxMode = { kind: "unset" } | { kind: "personal"; user: string } | { kind: "session"; user: string; derived?: true };
type Reads = { cwd: string; entry: PromptReads; agent: AgentView | undefined };

// One prompt's reads, started by `warm`. `done` resolves when they landed or the wait ran out; the rest is known once they did.
export interface Turn {
	readonly done: Promise<void>;
	readonly agent: AgentView | undefined;
	// The address this session's inbox is read at, once the read named it.
	address(): string | undefined;
}
// What a prompt carries of the inbox and the contract (see `PromptSections`).
type InboxSections = { contract?: string; contractStub?: true; inbox?: string; inboxAt?: string; inboxTold?: true };

// The inbox as the engine uses it: what a prompt and a tool result read of it, the address of the session, and the live follower's life around a session's start.
export interface SessionInbox {
	// Starts the reads of the contract and the inbox that `ctx`'s prompt needs. `inbox: false` leaves the inbox to a caller that keeps it current another way; `contract: false`, the contract.
	warm(ctx: HostContext, options?: { inbox?: boolean; contract?: boolean }): Turn;
	// The contract and inbox sections of the prompt the reads in `turn` made, as the prompt carries them; marks the inbox as delivered.
	sections(ctx: HostContext, turn: Turn, options: { contract: boolean; inbox: boolean }): InboxSections;
	toolNotice(ctx: HostContext, recipient?: string): string | undefined;
	// The inbox text `ctx`'s model was last given; `inbox` records that a host told it some other way.
	delivered(ctx: HostContext, inbox?: string): string | undefined;
	inboxIntervalMs(): number;
	// Whether this session reads an inbox at all: a session address in KATA_INBOX_USER, or one of its own that the host derives.
	reads(): boolean;
	// The address this session reads, explicit or derived; undefined when it has none.
	sessionAddress(): string | undefined;
	// The address the plugin derived for `forSid` (default: the bound session), when it applies: not an explicit `KATA_INBOX_USER`.
	derivedFor(forSid?: string): string | undefined;
	// Resolves once a derive in flight has ended (at most the `whoami` wait).
	ready(): Promise<void>;
	// Settles once every contract fetch, inbox read and derive started so far has ended, whatever a caller's wait gave up on.
	idle(): Promise<void>;
	// The session `id` starts: the previous one's address and reads go, the live follower starts at its address, and `bind` (queued here, as the session's bind) runs with
	// `starting` naming `id` until it ends. `prefetch` runs once the previous session's state is gone, before the follower exists. Returns what `bind` returns.
	begin<T>(ctx: HostContext, id: string | undefined, run: { prefetch(): void; bind(): Promise<T> }): Promise<T>;
	// The id of the session `begin` is binding, until its bind has run.
	readonly starting: string | undefined;
	// The session moved within its branch set (a branch switch): the follower follows the address the settings now give, and the address is derived again.
	rejoin(ctx: HostContext): void;
	// The follower reads the scope the plan's project gives: a plan bound after the stream started restarts it.
	rescope(): Promise<void>;
	// The model no longer holds what it was told of the inbox: the follower's delivered requests are told again. What its polled reads delivered is the ledger's (`ledger.forget`).
	forgetTold(): void;
	// A delegate's reads and inbox slots go when its own session ends.
	forgetDelegate(id: string): void;
	// The live follower stops, and every delivery it still waits for is dropped.
	stop(): void;
	// Delivers `text` through the follower's host when the follower runs; false when it does not.
	deliver(text: string, report: (committed: boolean) => void): boolean;
	// What `/kata status` shows of the inbox.
	describe(): SessionView["inbox"];
	// The inbox of `address` as the model reads it and its counts: from the live follower when it runs, else read from Kata now.
	render(ctx: HostContext, address: string): Promise<{ text: string; counts: InboxCounts }>;
	// The contract the lead's reads hold: its text and the error that stopped it, and the configured source.
	contractOf(ctx: HostContext): { contract?: string; error?: string };
	contractSource(): string | undefined;
	// Whether the configured contract source was missing, so the contract is Kata's built-in one (before a fetch: whether it is missing now).
	contractMissing(ctx: HostContext): Promise<boolean>;
}

// What the inbox takes from the engine.
interface SessionInboxEngine {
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
	// Each event of the host is a process of its own.
	perEventProcess?: boolean;
	// The host follows its session inbox live: it spawns the event stream and delivers each request as an aside.
	liveInbox: LiveInbox | undefined;
	home(dir: string): string;
	executable: string;
	signals: InboxSignals;
	// The name part of the address derived for this session, saved with its state: a resume reads there, from whatever folder.
	derivedName(): string | undefined;
	keepDerivedName(job: Job, name: string): void;
	// What each recipient was last given of the inbox and when it was last polled; the core's clock dates the polls.
	ledger: Ledger;
	now(): number;
	askKata(job: Job, cwd: string): Promise<Asked>;
	// Reads Kata's replies to the lead's delegates once: a live read when the follower saw one of them.
	pollVerdicts(options: { live: boolean; force: boolean }): unknown;
}

// The argv of the event stream a live follower reads: the executable, then the stream and the inbox's scope (`workspace`: the stream is limited to `cwd`'s workspace), resuming after `cursor`.
export const followerArgv = (executable: string, cwd: string, scope: { args: string[]; workspace: boolean }, cursor?: number): string[] =>
	[executable, "events", "--tail", "--json", ...scope.workspace ? ["--workspace", cwd] : [], ...scope.args, ...(cursor ? ["--last-event-id", String(cursor)] : [])];

const addressSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 24) || "session";
/** The name part of a session's derived address, `<prefix>-<folder>-<six hex digits of a hash of the session id>`; a hash of the whole id, since a UUIDv7's first digits are a timestamp. */
export const sessionName = (prefix: string, path: Pick<Platform["path"], "basename" | "resolve">, cwd: string, id: string): string => `${prefix}-${addressSlug(path.basename(path.resolve(cwd)))}-${digest(id).slice(0, 6)}`;

export function createSessionInbox(e: SessionInboxEngine): SessionInbox {
	// A leading `~/` is expanded here: omp's stored setting reaches no shell. A relative value stays relative, for Kata to resolve against the folder.
	const contractSourceSetting = () => { const value = e.setting("KATA_CONTRACT_SOURCE")?.trim(); return value ? e.home(value) : undefined; };
	// Kata resolves a relative value against the session folder and keeps it inside; only this check resolves it here.
	const sourceExists = (cwd: string, source: string) => platform.realpath(platform.path.resolve(cwd, source)).then(() => true, () => false);
	const inboxIntervalMs = () => inboxPollMs(e.setting("KATA_INBOX_POLL_SECONDS"));
	const { state, platform, kata, debug, setting, main, serial, bounded, uiOf, probe, actor, whoami, wentDown, tellLead, signals, currentId, currentCtx } = e;
	const leadReads = new Map<string, PromptReads>();
	const delegateReads = new Map<string, PromptReads>();
	const leadKey = (id: string | undefined) => id ?? "";

	function warnContract(ctx: HostContext | undefined, entry: PromptReads) {
		const ui = uiOf(ctx);
		if (sid(currentCtx()) !== sid(ctx) || leadReads.get(leadKey(sid(ctx))) !== entry || entry.contractWarned || !entry.contractError || !ui?.notify) return;
		ui.notify(contractUnreadNotice(entry.contractError, entry.contractSource), "warning");
		entry.contractWarned = true;
	}

	const contractReason = (error: unknown, custom = false) => {
		const failed = kataErrorOf(error);
		// A custom source's reason is Kata's own text; the default fetch keeps the command that failed in front of it.
		const text = custom && failed && !failed.info.killed && !failed.info.notRun && failed.info.detail ? failed.info.detail : messageOf(error);
		return reasonOf(error, 80, text) || "unknown error";
	};

	// The address the plugin derived for the current main session when KATA_INBOX_USER is unset (see `deriveInbox`).
	let derived: { sid: string; address: string } | undefined;
	// The id of the session `session.start` is binding, set synchronously, until its bind has run: `currentId()` still names the old one while the bind waits in the queue.
	let starting: string | undefined;
	// `deriveTried`: the session id Kata answered a derive's `whoami` for; `deriveBusy`: the one a derive is in flight for (`warm` asks until Kata answers, once at a time; `session.start` and `branch` may ask again).
	// `derivePending`: that derive's run; `deriveBackoff`: a retry pause after an unanswered one.
	let deriveTried: string | undefined, deriveBusy: string | undefined, derivePending: Promise<void> | undefined, deriveBackoff = false;
	// Why the last answered derive made no address (the source Kata named the actor from), for /kata status.
	let deriveWhy: { sid: string; source: string } | undefined;
	// The derived address, when it applies to `forSid` (the session whose address is wanted, default the bound one; a session being started names itself, since the bind comes later): it needs its host switch still on (a setting turned off takes it away at the next reload) and no `KATA_INBOX_USER`.
	const derivedFor = (forSid = currentId()): string | undefined => derived && derived.sid === forSid && e.sessionInbox() && !setting("KATA_INBOX_USER") ? derived.address : undefined;
	const inboxMode = (forSid = currentId()): InboxMode => {
		const user = setting("KATA_INBOX_USER");
		if (!user) { const address = derivedFor(forSid); return address ? { kind: "session", user: address, derived: true } : { kind: "unset" }; }
		return isSessionAddress(user) ? { kind: "session", user } : { kind: "personal", user };
	};
	function sessionAddress(): string | undefined { const mode = inboxMode(); return mode.kind === "session" ? mode.user : undefined; }
	// A main session with no KATA_INBOX_USER reads its own address when the host opted in. Only an actor Kata confirmed makes one (never USER or git's name).
	const wantsDerive = (ctx: HostContext) => {
		const prefix = e.sessionInbox(), id = sid(ctx);
		return main(ctx) && prefix && id && !setting("KATA_INBOX_USER") && derived?.sid !== id ? { prefix, id } : undefined;
	};
	async function deriveInbox(job: Job, ctx: HostContext, asked?: ReturnType<typeof whoami>): Promise<void> {
		const wanted = wantsDerive(ctx);
		if (!wanted) return;
		const { prefix, id } = wanted;
		const { answered, actor: who, source } = await (asked ?? whoami(job, ctx.cwd));
		if (answered) { deriveTried = id; deriveBackoff = false; }
		else if (!deriveBackoff) { deriveBackoff = true; platform.setTimer(() => { deriveBackoff = false; }, LIMITS.deriveRetryMs); }
		// The session moved on while Kata answered (or another one is being started, its bind queued behind this derive): this id's address is no one's now.
		if (id !== (starting ?? currentId())) return;
		// A daemon that named no actor is no source to blame: it reads as "did not say".
		if (!who) { if (answered) deriveWhy = { sid: id, source: source === "daemon" ? "" : source ?? "" }; return; }
		// A resume from another folder reads where the session read before. A session that saved no address has its teammate, when that is its
		// own default name: a fork's inherited one, or a shared one such as `pi`, would have two sessions read one inbox.
		const teammate = state.leadTeammate;
		const own = teammate?.startsWith(`${prefix}-`) && teammate.endsWith(`-${digest(id).slice(0, 6)}`) ? teammate : undefined;
		const named = setting("KATA_TEAMMATE");
		const name = named || e.derivedName() || own || sessionName(prefix, platform.path, ctx.cwd, id);
		const address = `${who}/${name}`;
		derived = { sid: id, address };
		signals.derived = address;
		deriveWhy = undefined;
		tellLead(`session-inbox:${id}`, derivedInboxLine(address), ctx, { keep: true });
		// A save that fails costs the resume this name, never the address this session reads.
		try { if (!named) e.keepDerivedName(job, name); } catch (error) { debug(error); }
	}
	// At most one derive per session id in flight; `session.start` and `branch` ask whatever came before, `warm` only outside the backoff after an unanswered `whoami`.
	const deriveThenReconcile = (ctx: HostContext) => {
		const id = sid(ctx);
		if (deriveBusy === id) return;
		deriveBusy = id;
		// A host of one short process asks who Kata is beside the bind queued ahead, not after it.
		const asked = e.perEventProcess && wantsDerive(ctx) ? whoami(NO_JOB, ctx.cwd) : undefined;
		const run: Promise<void> = serial(job => deriveInbox(job, ctx, asked)).then(() => { if (derived?.sid === currentId() || (follower && followed?.address !== liveAddress())) reconcileFollower(ctx); }).catch(debug)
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
			reads.set(key, entry = { cwd: folder, recipient: agent ? agent.id : LEAD_RECIPIENT });
		}
		return { cwd, entry, agent };
	}

	// The contract is fetched until one arrives non-empty (Kata sends an empty one outside a `.kata.toml` folder). The inbox is read on every call, which
	// waits for a read begun after it, so a request sent before a turn reaches it; a read slower than the caller's budget lands in the cache for the next turn.
	function warm(ctx: HostContext, { inbox = true, contract = true } = {}): Turn & Held {
		const { cwd, entry, agent } = readsOf(ctx);
		// The live follower keeps the main session's inbox current, and only the main session is given the contract.
		inbox &&= !(main(ctx) && follower);
		contract &&= main(ctx);
		const job = NO_JOB;
		if (contract && !entry.pending && !entry.contract) {
			// Keep the reserved source for the default: some Kata builds need this exact form.
			const configured = contractSourceSetting();
			entry.pending = (async () => {
				if (!await probe(job, cwd)) return;
				entry.missingSource = configured && !await sourceExists(cwd, configured) ? configured : undefined;
				if (entry.missingSource && !entry.missingSourceWarned && uiOf(ctx)?.notify) {
					entry.missingSourceWarned = true;
					uiOf(ctx)?.notify?.(contractSourceMissingNotice(entry.missingSource), "warning");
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
				if (configured && (await findKataToml(platform, platform.path.resolve(cwd)))?.text === undefined) { entry.contractError = undefined; return; }
				entry.contractSource = configured;
				entry.contractError = contractReason(error, !!configured);
				if (!agent) warnContract(currentCtx(), entry);
			}).finally(() => { entry.pending = undefined; });
		}
		// A session still being bound has not restored the name it saved: `begin` derives once it has.
		if (main(ctx) && !starting && e.sessionInbox() && derived?.sid !== currentId() && deriveTried !== currentId() && !deriveBusy && !deriveBackoff && !setting("KATA_INBOX_USER")) deriveThenReconcile(ctx);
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
			if (!entry.personInbox) {
				entry.personInbox = true;
				uiOf(ctx)?.notify?.(personalInboxNotice(mode.user), "warning");
			}
		} else if (inbox && mode.kind === "session") {
			const user = mode.user;
			inboxRead = readInbox(entry, job, cwd, undefined, () => user);
		}
		const done = Promise.all([entry.pending && bounded(entry.pending, LIMITS.contractReadMs), inboxRead]).then(() => undefined);
		// With the switch on, no address means Kata has not named one yet (or the lead's is not known): nothing is known of the inbox, not that it is empty.
		const unresolved = mode.kind === "unset" && !!e.sessionInbox();
		return { entry, agent, showsInbox: main(ctx) || !!agent, inboxEligible: mode.kind === "session" && (main(ctx) || !!agent), unresolved, done, address: () => entry.address };
	}

	type Held = { entry: PromptReads; showsInbox: boolean; inboxEligible: boolean; unresolved: boolean };
	function sections(ctx: HostContext, turn: Turn, { contract, inbox: wantsInbox }: { contract: boolean; inbox: boolean }): InboxSections {
		const { entry, showsInbox, inboxEligible, unresolved } = turn as Turn & Held;
		const out: InboxSections = {};
		if (contract && main(ctx)) {
			if (entry.contract) out.contract = entry.contract;
			else if (entry.contractError) {
				out.contract = contractStubLine(entry.contractError, entry.contractSource ? { source: entry.contractSource } : { command: quoteIfNeeded(e.executable, /^[\w./-]+$/) });
				out.contractStub = true;
			}
		}
		if (contract) warnContract(ctx, entry);
		const inbox = main(ctx) && liveInbox !== undefined ? liveInbox : entry.inbox;
		if (showsInbox && wantsInbox) {
			out.inbox = inboxEligible ? inbox : unresolved ? undefined : "";
			// Whose text that is; `""`: no inbox is read.
			out.inboxAt = !inboxEligible ? (unresolved ? undefined : "") : main(ctx) && liveInbox !== undefined ? followed?.address : entry.inboxAt;
		}
		if (main(ctx) && follower && liveRequests && liveRequests.told > 0) out.inboxTold = true;
		if (out.inbox) Object.assign(e.ledger.inbox(entry.recipient), { delivered: out.inbox, at: out.inboxAt });
		return out;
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
		// `unknown` after an answer: it was for a state a bind has since replaced.
		if (await probe(job, folder) && state.scope === "unknown") await probe(job, folder);
		if (state.scope === "down" || state.scope === "unknown") return undefined;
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
			e.ledger.polled(entry.recipient);
			const running: Promise<void> = (async () => {
				const { mine, address, requests } = await readInboxRequests(job, cwd, who => entry.address = addressFor(who), ref);
				await Promise.all(replyLookups(requests, mine, LIMITS.replyLookups, replyStore.get).map(r => replyStore.load(r.ref, r.re, showFor(job, cwd))));
				entry.inbox = trustedInbox(requests, mine, address, undefined, replyStore.get);
				entry.inboxAt = address;
			})().catch(debug).finally(() => { if (entry.inboxPending === running) entry.inboxPending = undefined; });
			return entry.inboxPending = running;
		};
		// A read already running may have begun before a request this call must show, so one more read follows it,
		// shared by every call made meanwhile.
		return !entry.inboxPending ? read() : entry.inboxNext ??= entry.inboxPending.then(() => { entry.inboxNext = undefined; return read(); });
	}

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
				return live.spawn(followerArgv(e.executable, cwd, { args, workspace }, cursor), cwd);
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
	// `recipient`: the name the host's prompts keep this context's sections under in the ledger, when it is not the core's.
	function toolNotice(ctx: HostContext, recipient?: string): string | undefined {
		if (main(ctx) && follower) return undefined;
		if (!main(ctx) && !e.delegateAgent(ctx)) return undefined;
		const { entry, agent } = readsOf(ctx);
		// Undefined until a read succeeded in this process: a saved mark is then no sign of a withdrawal.
		const inbox = entry.inbox;
		let notice: string | undefined;
		const marks = e.ledger.inbox(entry.recipient);
		// What was delivered at another address is neither replaced nor cleared.
		const held = marks.at === undefined || marks.at === entry.inboxAt ? marks.delivered : undefined;
		if (inbox !== undefined && inbox !== (held ?? "")) {
			notice = tagged("inbox", !inbox ? INBOX_EMPTY : held ? inboxAgain(inbox) : inbox);
			e.ledger.toldInbox(entry.recipient, inbox, entry.inboxAt);
			if (recipient !== undefined) e.ledger.toldInbox(recipient, inbox, entry.inboxAt);
		}
		const now = e.now(), polled = marks.polledAt;
		const due = polled === undefined || (agent && signals.following ? signals.due.has(agent.id) || now - polled >= LIMITS.followedInboxPollMs : now - polled >= inboxIntervalMs());
		if (!entry.inboxPending && due) { if (agent) signals.due.delete(agent.id); void warm(ctx, { contract: false }); }
		return notice;
	}

	return {
		warm, sections, toolNotice, inboxIntervalMs, sessionAddress, derivedFor,
		reads() {
			const user = setting("KATA_INBOX_USER");
			return user ? isSessionAddress(user) : !!e.sessionInbox();
		},
		delivered(ctx, inbox) {
			if (!main(ctx) && !e.delegateAgent(ctx)) return undefined;
			const { entry } = readsOf(ctx);
			if (inbox !== undefined) e.ledger.toldInbox(entry.recipient, inbox, entry.inboxAt);
			return e.ledger.inbox(entry.recipient).delivered;
		},
		idle: async () => { await Promise.all([derivePending, ...[...leadReads.values(), ...delegateReads.values()].flatMap(entry => [entry.pending, entry.inboxPending])]); },
		ready: () => derivePending ? bounded(derivePending, LIMITS.whoamiMs + LIMITS.boundMs).then(() => undefined) : Promise.resolve(),
		begin(ctx, id, { prefetch, bind }) {
			// The previous session's address must not be read while the new one binds (the prefetch, a delegate's core, a hand-back).
			if (derived && derived.sid !== id) { derived = undefined; signals.derived = undefined; }
			stopFollower();
			for (const other of [...leadReads.keys()]) if (other !== leadKey(id)) leadReads.delete(other);
			const address = liveAddress(id);
			// Set first: a read the prefetch starts must not derive ahead of the bind.
			starting = id;
			prefetch();
			if (address) startFollower(ctx, address);
			const binding = bind();
			void binding.catch(debug).finally(() => { if (starting === id) starting = undefined; });
			deriveThenReconcile(ctx);
			return binding;
		},
		get starting() { return starting; },
		rejoin(ctx) { reconcileFollower(ctx); deriveThenReconcile(ctx); },
		rescope: rescopeFollower,
		forgetTold() { follower?.forgetTold(); },
		forgetDelegate(id) { delegateReads.delete(id); signals.keys.delete(id); signals.due.delete(id); },
		stop: stopFollower,
		deliver(text, report) {
			if (!follower || !e.liveInbox) return false;
			deliverLive(e.liveInbox, text, report);
			return true;
		},
		describe(): SessionView["inbox"] {
			const mode = inboxMode();
			if (mode.kind === "session") return { address: mode.user, ...mode.derived ? { derived: true as const } : {}, delivery: e.liveInbox ? "live" : "per prompt" };
			const why = mode.kind === "unset" && e.sessionInbox() && deriveWhy && deriveWhy.sid === currentId() ? deriveWhy.source : undefined;
			return { none: mode.kind, ...why !== undefined ? { unconfirmed: why } : {} };
		},
		async render(ctx, address) {
			if (main(ctx) && follower && liveRequests) return { text: trustedInbox(liveRequests.requests, liveRequests.mine, address, "", replyStore.get), counts: countInbox(liveRequests.requests, liveRequests.mine) };
			const { mine, requests } = await readInboxRequests(NO_JOB, ctx.cwd, address);
			return { text: trustedInbox(requests, mine, address, "", replyStore.get), counts: countInbox(requests, mine) };
		},
		contractOf(ctx) { const reads = leadReads.get(leadKey(sid(ctx))); return { contract: reads?.contract, error: reads?.contractError }; },
		contractSource: contractSourceSetting,
		async contractMissing(ctx) {
			const configured = contractSourceSetting(), reads = leadReads.get(leadKey(sid(ctx)));
			if (!configured) return false;
			return reads?.contract ? reads.missingSource === configured : !await sourceExists(reads?.cwd ?? ctx.cwd, configured);
		},
	};
}
