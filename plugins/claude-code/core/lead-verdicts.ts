// Generated from core/lead-verdicts.ts; edit there.
// Kata's replies to the lead's delegates' comments (see `./verdicts`) go to the host's live delivery while the inbox follower runs;
// every other read queues its lines for the lead's next todo result.
import type { Memory } from "./engine-state";
import type { Delegates } from "./delegates";
import { projectHead } from "./inbox";
import { NO_JOB, type Job, type Kata } from "./kata-cli";
import { createVerdicts, type VerdictDeps } from "./verdicts";

// What the lead's verdicts adapt: the Kata reads, the lead's memory and its delivery. The rest (the clock, the timers, the poll interval, the lead's teammate, the debug sink) goes to `createVerdicts` as given.
interface LeadVerdictsDeps extends Pick<VerdictDeps, "now" | "intervalMs" | "debug" | "leadTeammate" | "setTimer" | "clearTimer"> {
	kata: Kata;
	currentId(): string | undefined;
	memory(): Memory;
	workingDir(): string;
	actor(job: Job, cwd: string): Promise<string>;
	delegates: Pick<Delegates, "roster" | "refs" | "finding">;
	tell(key: string, line: string, on: Memory): void;
	deliverLive(text: string, report: (committed: boolean) => void): boolean;
}

export function createLeadVerdicts(d: LeadVerdictsDeps) {
	const { kata, delegates, currentId, memory, workingDir, actor, tell, deliverLive, ...forwarded } = d;
	return createVerdicts({
		...forwarded,
		session: currentId,
		// `--all` and `--workspace` exclude each other: the verdict reads name no workspace.
		// A head kept for the process would start a different Kata store past its events.
		head: () => projectHead(args => kata.run(NO_JOB, [...args, "--all"], workingDir(), { workspace: false })),
		cursor: { get: () => memory().verdictCursor, set: id => { memory().verdictCursor = id; } },
		events: (after, limit) => kata.run(NO_JOB, ["events", "--all", "--json", "--after", String(after), "--limit", String(limit)], workingDir(), { workspace: false }),
		show: ref => kata.run(NO_JOB, ["show", ref, "--json"], workingDir()),
		actor: () => actor(NO_JOB, workingDir()),
		delegates: () => new Map(delegates.roster().map(agent => [agent.teammate, agent.name] as const)),
		issues: () => delegates.refs("verdict"),
		finding: uid => delegates.finding(uid),
		deliver: ({ uid, text }, live) => {
			const session = memory(), key = `verdict:${uid}`, queue = () => tell(key, text, session);
			// The reply's comment uid is never given again by a restored daemon.
			if (session.lead.has(key)) return;
			if (!live) return queue();
			try { if (!deliverLive(text, committed => committed ? session.lead.told(key) : queue())) queue(); }
			catch (error) { forwarded.debug(error); queue(); }
		},
	});
}
