// Generated from core/limits.ts; edit there.
// docs/explanation/limits.md says what each bound means for a host.
// omp 19.4.0's fixed time budget for a `before_agent_start` handler.
const OMP_HANDLER_BUDGET_MS = 30_000;
const DELEGATE_PROMPT_MS = 3000;
const REF_GUARD_MS = 2000;
// The hosts that run a process per event (file sessions): how long a hook plans to run, short of the host's own timeout so it saves its state first.
const FILE_HOOK_MS = { antigravity: 20_000, codex: 8_000, codexEnd: 2_500 };
// What a hook still does after its budget ends (settling, the last save) before its process is gone.
const FILE_HOOK_SETTLE_MS = 10_000;

// How long a saved session is kept after its last event: the hosts that run a process per event prune what is older, and dsh and OpenCode an ended one that no work keeps; and a subagent's end no lead has read.
export const SESSION_KEEP_DAYS = 30;

export const LIMITS = {
	boundMs: 250,
	// How long a kept claim's line waits for the pin that qualifies a bare id.
	pinWaitMs: 2500,
	// How many hooks keep trying to qualify a saved bare-id claim before it is dropped.
	savedClaimTries: 3,
	// The least a hook must have left for a saved claim's pin to count as having asked Kata.
	savedClaimMinMs: 500,
	// The least a hook must have left for a saved claim's keep (a read, the expiry, the attention start) to count as having run.
	savedKeepMinMs: 1500,
	fileHookAntigravityMs: FILE_HOOK_MS.antigravity,
	fileHookCodexMs: FILE_HOOK_MS.codex,
	fileHookCodexEndMs: FILE_HOOK_MS.codexEnd,
	// A lock older than the longest hook plus its settling belongs to a process that is gone (a reused process id, or one this user may not signal).
	fileLockMaxAgeMs: Math.max(...Object.values(FILE_HOOK_MS)) + FILE_HOOK_SETTLE_MS,
	// How long a hook waits for its session's first binding to its plan before it carries on without the plan.
	fileStartWaitAntigravityMs: 2_000,
	fileStartWaitCodexMs: 1_500,
	// What a Codex or Antigravity hook waits for the hand back of lost subagents: its own work and answer come first, and a later hook finishes the rest.
	lostSettleMs: 1_500,
	fileStartWaitHermesMs: 2_000,
	// omp stops waiting for the shutdown handler after 2 s whatever this says (docs/explanation/limits.md, Shutdown budget); pi
	// waits for it with no limit of its own.
	shutdownMs: 10_000,
	// OpenCode puts no limit of its own on a plugin's cleanup.
	cleanupMs: 15_000,
	// After a retry of owed attention starts that met a failure, no further one this soon: one todo call or batch runs the retry path several times.
	attentionRetryMs: 30_000,
	// The held Kata step of a bind retries after a hub outage no sooner than this, doubling at each failure up to the cap.
	hubRetryMs: 15_000,
	hubRetryMaxMs: 300_000,
	switchAuditStartMs: 2000,
	// omp stops waiting for a handler after 30 s.
	switchAuditMs: 25_000,
	delegateShutdownMs: 3000,
	delegatePromptMs: DELEGATE_PROMPT_MS,
	contractReadMs: 1000,
	contractFetchMs: 10_000,
	// Past `OMP_HANDLER_BUDGET_MS` omp drops the handler's result and reports an extension error. The 3 s is the handler's own remaining work.
	delegateBindMs: OMP_HANDLER_BUDGET_MS - DELEGATE_PROMPT_MS - 3000,
	// omp gives the stop hook 30 s.
	turnSettleMs: 15_000,
	sessionReadyMs: 5000,
	// A follow-up's first tool use waits this long for the earlier marks to come off its issue.
	unmarkWaitMs: 3000,
	// How long a hook waits for a session's first binding to its plan before it carries on without the plan.
	planReadyMs: 10_000,
	// Claude Code's engine raises `turn.complete` while it still shows the agent running, and `waiting` appears once the task is finalized.
	agentSettleMs: 1000,
	// omp copies the environment its bash tool passes on when the handler returns, so `KATA_ATTENTION_HOST` must be set by then.
	// Kata's own pi hook allows 10 s per call.
	attentionStartMs: 10_000,
	// `KATA_HTTP_TIMEOUT` raises these (`kataWait`) up to `httpWaitCapMs`.
	attentionStartHookMs: 3000,
	attentionEndHookMs: 1500,
	daemonLocateMs: 1500,
	whoamiMs: 1500,
	deriveRetryMs: 60_000,
	httpWaitCapMs: 10_000,
	// Kata's `assign` has no owner guard, so a claim that lapses and is taken by another actor before the write lands would be overwritten.
	// Assumes the daemon clock is no more than 15 s ahead of this host.
	claimDropMarginMs: 15_000,
	todoGuardMs: 10_000,
	// omp commits the call only if `apply` answers within min(10 s, its extension handler timeout).
	todoApplyMs: 9000,
	refGuardMs: REF_GUARD_MS,
	// omp's worker threads: a worker's ref guard gives up on the lead's refs inside the core's own ref guard bound (which asks only for a call that adds text).
	workerRefsMs: REF_GUARD_MS / 2,
	// The main thread waits this long for a lead's started event that has not arrived yet (omp's events and the worker channel are separate and unordered).
	workerRecordMs: 3000,
	// A worker's wait for the main thread's answer to a delegate's next use.
	workerAnswerMs: 30_000,
	messageFileBytes: 1 << 20,
	parentReadMs: 3000,
	probeMs: 15_000,
	// How long an omp todo result asks a Kata known to be down whether it is back.
	downProbeMs: 3000,
	gitUserMs: 1000,
	agentHookMs: 3000,
	// A server still loading its plugins answers `rpc.unavailable`; each wait must outlast that plus the server's own work.
	tuiCheckMs: 30_000,
	tuiStatusMs: 25_000,
	tuiInstallMs: 25_000,
	tuiRetryMs: 250,
	resumeWaitMs: 10_000,
	resubscribeMs: 1000,
	// `KATA_INBOX_POLL_SECONDS` overrides it.
	inboxPollMs: 15_000,
	followedInboxPollMs: 120_000,
	toldNoticeKeys: 200,
	// The message of a needs-review or stuck flag, in characters.
	attentionMessage: 400,
	replyLookups: 8,
	verdictLookups: 8,
	verdictPage: 500,
	verdictAttempts: 3,
	verdictRetries: 3,
	maxReminders: 3,
	kataCallMs: 120_000,
	versionProbeMs: 3000,
	projectCreateMs: 20_000,
	retryMs: 60_000,
	retryMaxMs: 15 * 60_000,
	streamBackoffMinMs: 1000,
	streamBackoffMaxMs: 30_000,
	streamHealthyMs: 30_000,
	ticketSearchMs: 400,
	ticketStaleMs: 30_000,
	ticketRetryMs: 5000,
	ticketListMs: 5000,
	// How long the lead's own shell reply to a delegate's comment is remembered, so the reply Kata reports back is not read as a verdict.
	ownReplyMs: 30 * 60_000,
	// How long a Kata MCP server that refused `teammate` on a claim, close or other issue write is left alone for those writes before one carries it again.
	mcpRefusalMs: 10 * 60_000,
	// A daemon that is still starting makes the label run wait up to 30 s.
	agentsviewLabelMs: 5000,
	parkedPrSweepMs: 60_000,
	parkedPrViewMs: 10_000,
	parkedPrMax: 10,
	// A `gh` call given less is not made: it would be cut off and yet count as asked.
	parkedPrMinViewMs: 1_000,
	// The same check in a host whose process ends with the event: the start waits for it inside the hook's own deadline.
	parkedPrHookMs: 3_000,
	// Kata takes a comment of up to 1 MiB per request (its HTTP default), and JSON spends at most 6 bytes on one UTF-16 unit, so 160,000 characters always fit; a longer report is cut rather than refused and lost.
	reportChars: 160_000,
	// The Workflow run plug-in's cap on plan items and child issues made for one run.
	workflowItemsPerRun: 250,
	// A retry timer is armed this long after its close is due, so the retry finds it due.
	timerMarginMs: 100,
	seenItemsMax: 100,
	seenShown: 3,
	seenTextMax: 160,
	// What each actor's record keeps (see `./actor-record`): the commands and written paths per actor, the longest command text kept, and the actors kept.
	ranMax: 200,
	ranPathsMax: 100,
	ranTextMax: 400,
	ranActorsMax: 64,
	appliedListsKept: 16,
	// Claude Code's mod: the todo cards it keeps in `$.state`, newest last.
	cardsKept: 40,
	retimeMs: 5000,
	// Kata's own budget for `kata claim` is 15 s, and it resolves the ref (a daemon round trip) under the request budget before that starts, so Kata may still be answering when 18 s end. The wait only bounds how long a slow hub holds the lead's settle queue; a re-time cut off before Kata answers is retried by the next settle, which re-reads first.
	claimMs: 18_000,
	retimeMinS: 60,
	retimeMaxS: 24 * 60 * 60,
} as const;

const GO_UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** A Go duration (`30s`, `2m`, `1m30s`), the form of Kata's `KATA_HTTP_TIMEOUT`. */
export function goDurationMs(raw: string | undefined): number | undefined {
	const text = raw?.trim();
	if (!text || !/^(\d+(\.\d+)?(ns|us|µs|μs|ms|s|m|h))+$/.test(text)) return undefined;
	let total = 0;
	for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/g)) total += Number(amount) * GO_UNITS[unit!]!;
	return total > 0 ? total : undefined;
}

export const kataWait = (limit: number, httpTimeout: string | undefined): number => Math.max(limit, Math.min(goDurationMs(httpTimeout) ?? 0, LIMITS.httpWaitCapMs));

/** The wait for a `kata claim`: Kata's budget is any `KATA_HTTP_TIMEOUT` that is set (else 15 s), and it resolves the ref under the request budget before that starts, so Kata may still be answering when the wait ends; the wait only bounds how long a slow hub holds the lead's settle queue, and is the larger of `claimMs` (18 s) and that value + 3 s (not capped at `httpWaitCapMs`). */
export const claimWait = (httpTimeout: string | undefined): number => Math.max(LIMITS.claimMs, (goDurationMs(httpTimeout) ?? 0) + 3000);
