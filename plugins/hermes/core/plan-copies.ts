// Generated from core/plan-copies.ts; edit there.
// Plan tasks that share a content (one title in two phases) are one item to a list: which copy stands for it.
import { OPEN, type Status } from "./status";

// `ref` tells apart plan tasks that share a content: ops then name the task by ref.
export type PlanItem = { content: string; status: Status; blocker?: string; ref?: string; pr?: string };

// The plan task a list item stands for. Core identity is phase+content, so one content can have several tasks: they are one
// list item. Open copies stand in front of closed ones; among open ones an in_progress copy, then a paused one, then a
// pending one, so the item never reads as pending while a copy is in progress.
export function representative<T extends PlanItem>(copies: readonly T[]): T {
	const open = copies.filter(t => OPEN.has(t.status));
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
