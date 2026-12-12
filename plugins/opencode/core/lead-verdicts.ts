// Generated from core/lead-verdicts.ts; edit there.
// Kata's replies to the lead's delegates' comments (see `./verdicts`) go to the host's live delivery while the inbox follower runs;
// every other read queues its lines for the lead's next todo result.
import type { Memory } from "./engine-state";
import type { Delegates } from "./delegates";
import { projectHead } from "./inbox";
import { NO_JOB, type Job, type Kata } from "./kata-cli";
import { createVerdicts } from "./verdicts";

export interface LeadVerdictsDeps {
	now(): number;
	intervalMs(): number;
	kata: Kata;
	debug(error: unknown): void;
	currentId(): string | undefined;
	memory(): Memory;
	workingDir(): string;
	actor(job: Job, cwd: string): Promise<string>;
	delegates: Pick<Delegates, "roster" | "refs" | "finding">;
	leadTeammate(): string;
	tell(key: string, line: string, on: Memory): void;
	deliverLive(text: string, report: (committed: boolean) => void): boolean;
	setTimer(fire: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
}

export function createLeadVerdicts(d: LeadVerdictsDeps) {
	const { kata, debug, delegates, currentId, memory } = d;
	return createVerdicts({
		now: d.now,
		intervalMs: d.intervalMs,
		session: currentId,
		// `--all` and `--workspace` exclude each other: the verdict reads name no workspace.
		// A head kept for the process would start a different Kata store past its events.
		head: () => projectHead(args => kata.run(NO_JOB, [...args, "--all"], d.workingDir(), { workspace: false })),
		cursor: { get: () => memory().verdictCursor, set: id => { memory().verdictCursor = id; } },
		events: (after, limit) => kata.run(NO_JOB, ["events", "--all", "--json", "--after", String(after), "--limit", String(limit)], d.workingDir(), { workspace: false }),
		show: ref => kata.run(NO_JOB, ["show", ref, "--json"], d.workingDir()),
		actor: () => d.actor(NO_JOB, d.workingDir()),
		delegates: () => new Map(delegates.roster().map(agent => [agent.teammate, agent.name] as const)),
		issues: () => delegates.refs("verdict"),
		finding: uid => delegates.finding(uid),
		leadTeammate: d.leadTeammate,
		deliver: ({ uid, text }, live) => {
			const session = memory(), key = `verdict:${uid}`, queue = () => d.tell(key, text, session);
			// The reply's comment uid is never given again by a restored daemon.
			if (session.lead.has(key)) return;
			if (!live) return queue();
			try { if (!d.deliverLive(text, committed => committed ? session.lead.told(key) : queue())) queue(); }
			catch (error) { debug(error); queue(); }
		},
		setTimer: d.setTimer,
		clearTimer: d.clearTimer,
		debug,
	});
}
