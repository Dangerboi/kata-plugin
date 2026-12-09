// Generated from core/limits.ts; edit there.
// Every wait, timeout and cap of the core. docs/explanation/limits.md says what each bound means for a host.
// omp 19.4.0's fixed time budget for a `before_agent_start` handler, and the share of it a delegate's prompt spends reading the contract and inbox.
const OMP_HANDLER_BUDGET_MS = 30_000;
const DELEGATE_PROMPT_MS = 3000;

export const LIMITS = {
	// Plan items one Workflow run may make through the `Kata task:` lines of its agents' prompts, plus the child issues its agents that share an item get; later agents of the run run untracked.
	spawnItemsPerRun: 250,
	// What `bounded` waits when its caller names no budget: a bind, a tool-result hook, a prompt's plan read, a stop reminder's plan read.
	boundMs: 250,
	// How long a main session's shutdown waits for Kata: closing an automatic parent takes six or more spawns, and an exit mid-way leaves the parent open.
	// omp stops waiting for the handler after 2 s whatever this says (docs/explanation/limits.md, Shutdown budget); pi
	// waits for it with no limit of its own, so this only keeps a stuck Kata call from holding pi's exit forever.
	shutdownMs: 10_000,
	// How long an OpenCode instance's cleanup (location eviction or server exit) waits, in all, for the events already dispatched to be handled and the leads to save their state:
	// OpenCode puts no limit of its own on a plugin's cleanup, and a stuck Kata call must not hold its shutdown. Past it the cleanup returns, events not yet handled are dropped, a running handler stops before its next handler, and no Kata call of a lead starts (one already running may still land). A lead's settlement timer is cleared when it suspends.
	cleanupMs: 15_000,
	// How long a switch waits for the audit of the session it leaves to get its turn in the queue, behind a Kata call of that session still running: past it the audit is skipped.
	switchAuditStartMs: 2000,
	// How long a switch's `session_switch` handler waits for the audit of the session it left, still running when `session_before_switch` stopped waiting at `shutdownMs`:
	// omp stops waiting for a handler after 30 s, and the new session must not bind and export its transcript earlier than the leaving session's last close.
	switchAuditMs: 25_000,
	// How long a delegate's shutdown waits for Kata, and how long its prompt waits to read the contract and inbox: a delegate
	// has no plan to close, so both are short.
	delegateShutdownMs: 3000,
	delegatePromptMs: DELEGATE_PROMPT_MS,
	// How long a prompt waits for the contract; the fetch itself goes on for up to `contractFetchMs`.
	contractReadMs: 1000,
	contractFetchMs: 10_000,
	// How long a delegate's first prompt waits for its assignment, which it cannot learn later. The lead assigns delegates
	// one at a time, about ten Kata calls each, so with many at once the last one waits for all the others: fourteen take
	// about 10 s on an idle machine and about twice that on a busy one. The prompt then reads the contract and inbox for up
	// to `delegatePromptMs` (unprefetched when the wait ran long), so the wait is the handler budget minus that read minus
	// 3 s for the rest of the handler (the prompt's own start, building the section and returning it): past `OMP_HANDLER_BUDGET_MS`
	// omp drops the handler's result and reports an extension error.
	delegateBindMs: OMP_HANDLER_BUDGET_MS - DELEGATE_PROMPT_MS - 3000,
	// How long the end of a lead turn waits for exited delegates to be handed back or rolled back. omp gives the stop hook
	// 30 s; the cleanups queue behind each other, about ten Kata calls each, so a burst of exits needs a good part of it.
	turnSettleMs: 15_000,
	// How long Claude Code's first hook of a session (a start, or the switch to another session id) waits for the core's bind to Kata.
	sessionReadyMs: 5000,
	// How long Claude Code's mod waits after a subagent's turn end before reading whether the agent is held on background work: the engine raises
	// `turn.complete` while it still shows the agent running, and `waiting` appears once the task is finalized. A next turn or tool call inside the wait means it never ended.
	agentSettleMs: 1000,
	// How long a main session's start with an explicit ref waits for attention: omp copies the environment its bash tool
	// passes on when the handler returns, so `KATA_ATTENTION_HOST` must be set by then. Kata's own pi hook allows 10 s per
	// call; a slower start sets the marker too late for bash, and native children track the issue as before.
	attentionStartMs: 10_000,
	// What Kata's attention hook and `daemon locate` are given per call; `KATA_HTTP_TIMEOUT` raises them (`kataWait`) up to `httpWaitCapMs`, what the
	// start (`attentionStartMs`) and a main session's shutdown (`shutdownMs`) allow.
	attentionStartHookMs: 3000,
	attentionEndHookMs: 1500,
	daemonLocateMs: 1500,
	// What `kata whoami` is given per call when no plan names the session's actor yet; `KATA_HTTP_TIMEOUT` raises it like the others.
	whoamiMs: 1500,
	// How long after a `kata whoami` that did not answer a prompt waits before asking again for the session inbox address.
	deriveRetryMs: 60_000,
	httpWaitCapMs: 10_000,
	// An expiry closer than this is not dropped. `assign` has no owner guard, so a claim that lapses and is taken by another actor before
	// it lands would be overwritten. The margin is checked right before the `assign`, so it covers only how fast that call lands, provided
	// the daemon clock is no more than 15 s ahead of this host.
	claimDropMarginMs: 15_000,
	// How long a delegate's todo call waits for the native guard's Kata reads, and `tools.refGuard` for its checks (the canonical path of each
	// file the call writes): past it the call goes through unchecked.
	todoGuardMs: 10_000,
	// How long the lead's todo `apply` waits for Kata: omp commits the call only if `apply` answers within min(10 s, its extension handler timeout),
	// so the wait ends 1 s earlier, and past it the call is accepted unchecked instead of failing with nothing saved.
	todoApplyMs: 9000,
	refGuardMs: 2000,
	// The most bytes of a Git message file (`git commit -F <file>`) the ref guard reads; a larger file is not read.
	messageFileBytes: 1 << 20,
	// How long the read of a named plan parent (for the lines a todo result says about it) may take: past it the lines stay unsaid and come with the next result.
	parentReadMs: 3000,
	// What the probe and `/kata status` give `kata list --limit 1`, and what `git config user.name` gets for an actor with no ref.
	probeMs: 15_000,
	gitUserMs: 1000,
	// What `kata agent-hook status` is given (an offline read of Kata's own configuration), and how long a session start waits for it.
	agentHookMs: 3000,
	// How long Antigravity's PreToolUse waits for the `kata show` that checks a ticket item before it is ticked: agy abandons a hook after about 30 s and runs the tool, so a slower Kata is answered `ask`. The limit ends a single-process `kata`; a wrapper whose child keeps the output open runs until the host's own event budget instead.
	antigravityShowMs: 10_000,
	// The per-turn inbox read's default interval (KATA_INBOX_POLL_SECONDS overrides it).
	inboxPollMs: 15_000,
	// A delegate's inbox read while the lead's live follower runs and has not named it: catches requests on issues outside the stream's project.
	followedInboxPollMs: 120_000,
	// How many told lead-notice keys a session snapshot keeps; the oldest is dropped first.
	toldNoticeKeys: 200,
	// How many reply notices of one inbox read get their target looked up (one `kata show` each, once per notice); the rest keep the plain text.
	replyLookups: 8,
	// How many replies to a delegate's comments one read of the event stream looks up (one `kata show` each, once per comment); the rest wait for the next read.
	verdictLookups: 8,
	// How many events one `kata events` read of the verdict reader returns, and how often a failing lookup of one reply is tried before the reply is let go.
	verdictPage: 500,
	verdictAttempts: 3,
	// How many times in a row a verdict read that failed or stopped short is read again by its own timer (one poll interval apart) without moving the cursor, before it waits for the next prompt or tool result.
	verdictRetries: 3,
	// Stop reminders a turn end may add before the model has made progress.
	maxReminders: 3,
	// What a Kata call is given when its caller names no budget, the version probe, and `projects create`.
	kataCallMs: 120_000,
	versionProbeMs: 3000,
	projectCreateMs: 20_000,
	// How long a throttled close waits before it is tried again (a close that failed for another reason waits the same), doubled after
	// each refusal up to retryMaxMs.
	retryMs: 60_000,
	retryMaxMs: 15 * 60_000,
	// The live inbox's stream restart backoff, from the first to the longest wait, and how long a stream must stay up to count as healthy.
	streamBackoffMinMs: 1000,
	streamBackoffMaxMs: 30_000,
	streamHealthyMs: 30_000,
	// `#` ticket completion: how long a keystroke waits for Kata's list, how long a project's list is served before it is read
	// again, how soon after a failed read it is tried again, and what that read is given.
	ticketSearchMs: 400,
	ticketStaleMs: 30_000,
	ticketRetryMs: 5000,
	ticketListMs: 5000,
	// How long an `agentsview session label` run may take before it is killed: it runs in the background, so this bounds only the
	// process (a daemon that is still starting makes it wait up to 30 s).
	agentsviewLabelMs: 5000,
	// A session start's check of the PRs its parked tasks wait on: the whole check, each `gh pr view`, and how many different PRs one start asks about. It runs in the background and never holds the prompt.
	parkedPrSweepMs: 60_000,
	parkedPrViewMs: 10_000,
	parkedPrMax: 10,
	// What the lead's shell record keeps (see seen.ts): the newest runs, how many tests and commits a refusal names, and the longest test command it lists (a longer one is skipped, never cut).
	seenItemsMax: 100,
	seenShown: 3,
	seenTextMax: 160,
	// How many lists' outcomes the lead's todo results keep per session (applied-lists.ts): enough that a result still finds the pass that covered its list.
	appliedListsKept: 16,
	// A delegate's claim that is given back is re-timed to what is left of its deadline: each Kata call of that re-time waits at most `retimeMs`
	// (`kataWait` lengthens it for a slow daemon), and a failed one is tried again by the next settle. The new TTL is kept between these two bounds, in seconds.
	retimeMs: 5000,
	retimeMinS: 60,
	retimeMaxS: 24 * 60 * 60,
} as const;

const GO_UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** A Go duration (`30s`, `2m`, `1m30s`) in milliseconds; undefined when it is not one, or is not positive. */
export function goDurationMs(raw: string | undefined): number | undefined {
	const text = raw?.trim();
	if (!text || !/^(\d+(\.\d+)?(ns|us|µs|μs|ms|s|m|h))+$/.test(text)) return undefined;
	let total = 0;
	for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/g)) total += Number(amount) * GO_UNITS[unit!]!;
	return total > 0 ? total : undefined;
}

/** What a fixed wait on Kata is given: `limit`, or Kata's own `KATA_HTTP_TIMEOUT` when that is longer, never more than `LIMITS.httpWaitCapMs`. */
export const kataWait = (limit: number, httpTimeout: string | undefined): number => Math.max(limit, Math.min(goDurationMs(httpTimeout) ?? 0, LIMITS.httpWaitCapMs));
