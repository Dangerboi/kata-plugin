// Generated from core/plan-copies.ts; edit there.
// Plan tasks that share a content (one title in two phases) are one item to a list: which copy stands for it.
import { OPEN, type Status } from "./status";

// `ref` tells apart plan tasks that share a content: ops then name the task by ref.
export type PlanItem = { content: string; status: Status; blocker?: string; ref?: string; pr?: string; prs?: string[]; /** Open again after this close, see `Task.reopened`. */ reopened?: "completed" | "abandoned"; /** A ticket item: `ref` is its ticket. */ ticket?: string | true; /** A subagent handed it back and nobody started it since. */ handedBack?: string | true; /** A plain task's `work.pr_url`. */ prUrl?: string; /** A subagent holds it, so the core refuses a change of it. */ delegated?: boolean; /** A spawn has reserved it: refused the same way until its subagent starts or the spawn ends. */ reserved?: boolean; /** Who else holds it: see `Task.owner`. */ owner?: string; /** See `waitsOnPr`. */ waits?: true; /** The running subagent that works it. */ delegate?: string };

// The plan task a list item stands for. Core identity is phase+content, so one content can have several tasks that are one list item: open copies
// before closed, among open this session's before one somebody else holds, then an in_progress one, then paused, then pending, so the item never reads pending while a copy is in progress.
export function representative<T extends PlanItem>(copies: readonly T[]): T {
	const all = copies.filter(t => OPEN.has(t.status)), mine = all.filter(t => !t.owner), open = mine.length ? mine : all;
	if (open.length) return open.find(t => t.status === "in_progress") ?? open.find(t => t.status === "blocked") ?? open[0];
	return copies.find(t => t.status === "completed") ?? copies[0];
}

export function groupsOf<T extends PlanItem>(plan: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const t of plan) {
		const copies = groups.get(t.content);
		if (copies) copies.push(t); else groups.set(t.content, [t]);
	}
	return groups;
}
