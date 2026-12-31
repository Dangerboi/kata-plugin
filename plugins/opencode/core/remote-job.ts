// Generated from core/remote-job.ts; edit there.
import { clip } from "./model";
import { LIMITS } from "./limits";

// A job on another host that a delegate stands for, in omp-supervisor's words (its README, "Events for other plugins").

// How it ended and where its work is. No `work`: the job had no copy of the repository. `verified`: whether a check passed on exactly the landed commit.
export type RemoteEnd = { status: string; work?: { state: string; commit?: string; branch?: string; verified?: boolean; reason?: string; partial?: string } };
// `run`: the number of the delegate's run it is (see `runNo` on the record). `done`: what acted on its end: the settle of that run, or a note for an end no settle went by.
export type RemoteJob = { jobId: string; machine?: string; run: number; end?: RemoteEnd; done?: "settled" | "noted" };

export const sameEnd = (a: RemoteEnd | undefined, b: RemoteEnd) => a?.status === b.status && a.work?.state === b.work?.state && a.work?.commit === b.work?.commit;

// How many done jobs a record keeps: every one is saved with each snapshot, and a follow-up adds one.
const DONE_JOBS = 50;
// A done job is kept only to know its end when told again (see `sameEnd`): its words and its machine go, and all but the newest of them.
export function jobDone(r: { jobs?: RemoteJob[] }, away: RemoteJob, done: "settled" | "noted"): void {
	away.done = done;
	delete away.machine;
	if (away.end) {
		const { status, work } = away.end;
		away.end = { status, ...(work ? { work: { state: work.state, ...(work.commit ? { commit: work.commit } : {}) } } : {}) };
	}
	let extra = r.jobs!.filter(job => job.done).length - DONE_JOBS;
	if (extra > 0) r.jobs = r.jobs!.filter(job => !job.done || extra-- <= 0);
}
// Whether the lead has something to do about where the work is.
export const hasWork = ({ work }: RemoteEnd) => work?.state === "landed" || work?.state === "applied" || work?.state === "waiting";

const said = (text: string) => clip(text.replace(/\s+/g, " ").trim(), LIMITS.attentionMessage).replace(/\.+$/, "");
// Where the work is, as a sentence for the lead.
export function workLine({ status, work }: RemoteEnd): string {
	const branch = work?.branch ? ` on branch ${said(work.branch)}` : "";
	switch (work?.state) {
		case "landed": return `The job's work landed as commit ${work.commit ? said(work.commit) : "(not named)"}${branch}${work.verified === false ? "; no check passed on that commit" : ""}.`;
		case "applied": return "The job's edits are in the lead's folder, not committed.";
		case "waiting": return `The job's work did not land: it waits${branch}${work.reason ? ` (${said(work.reason)})` : ""}.${work.partial ? ` ${said(work.partial)}.` : ""}`;
		case "unchanged": return "The job changed no files.";
		case "unstarted": return "The job's agent never ran.";
		default: return `The job ended as ${said(status)} and reported no change to the repository.`;
	}
}
