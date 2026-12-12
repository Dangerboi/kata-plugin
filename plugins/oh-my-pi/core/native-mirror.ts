// Generated from core/native-mirror.ts; edit there.
// omp's native todo list against the Kata plan: pure diffs, no Kata, no host, no I/O.
import { groupsOf, representative } from "./plan-copies";
import { OPEN, type Task } from "./model";

export type NativeStatus = "pending" | "in_progress" | "completed" | "abandoned";
export type NativePhase = { name: string; tasks: { content: string; status: NativeStatus }[] };
export type NativeItem = { phase: string; content: string; status: NativeStatus };
// A host whose items have ids of their own (Hermes's todo_list) reports an item whose title changed under the same id: the mirror renames
// its issue instead of closing it and opening another.
export type NativeRename = { from: string; to: string };
// What the Kata plan must do to follow omp's list, in the order to do it: removals and settlements first (so two tasks are never
// started at once), then new tasks, then starts.
export type NativeStep =
	// `unpark`: a task parked on its PR's merge that omp's list sets back to pending: Kata's status and attention go back with it.
	// `cleared`: Kata already has the task closed (the agent closed it before marking it done): drops a stale `needs-review` label.
	| { step: "rm" | "drop" | "pause" | "start" | "cleared" | "unpark"; task: Task }
	// `lastOfTicket`: the task is an item naming a ticket, and no other item of that ticket is still open (omp lists it open, never listed it, or is not led).
	// `superseded`: a later item of the same ticket completes in the same list and is the one that marks the ticket.
	| { step: "flag"; task: Task; lastOfTicket: boolean; superseded?: boolean }
	// A task omp's list has and the plan lacks, or a closed one omp's list wants open again (named by the plan's phase).
	// `start`: omp's list has it in progress, so it is started once appended.
	| { step: "append"; phase: string; content: string; start?: boolean };

export const nativeOpen = (status: NativeStatus | undefined) => status === "pending" || status === "in_progress";

// Whether `task`, an item naming a ticket, is that ticket's last open item once `listed` is omp's list: no other open plan task keeps it open.
// Another open item of the ticket counts as closed once the list has it completed or abandoned, or has just removed it (its removal closes it
// in Kata the same mirror); one omp never listed, or one this session does not lead, is still open. A ticket that is also the plan parent
// (`isParent`) is kept open by every open plan task without a ticket as well: they are its children.
export function lastOfTicket(tasks: readonly Task[], prev: ReadonlyMap<string, NativeStatus>, listed: ReadonlyMap<string, NativeStatus>, led: (task: Task) => boolean, task: Task, isParent: (ticket: string) => boolean = () => false): boolean {
	const ticket = task.ticket;
	if (!ticket) return false;
	const keeps = (other: Task) => OPEN.has(other.status) && other.content !== task.content
		&& (nativeOpen(listed.get(other.content)) || (!listed.has(other.content) && (!prev.has(other.content) || !led(other))));
	return !tasks.some(other => (other.ticket === ticket || (!other.ticket && isParent(ticket))) && keeps(other));
}

// The plan follows what CHANGED in omp's list, not every difference from Kata: a Kata-side change (an agent's `kata close`, a delegate's close,
// a hand-back) stands while omp's status for that task is the one it had at the last mirror.
// `prev`: content -> status of the last list mirrored for the session. `led`: the plan task is this session's to change (not delegated, not
// held by another session); the others are left alone. Tasks are keyed by content: omp keeps one task per content across all phases, so a
// phase change of a known task is ignored.
export function diffNativeList(tasks: readonly Task[], prev: ReadonlyMap<string, NativeStatus>, next: readonly NativeItem[], led: (task: Task) => boolean, isParent?: (ticket: string) => boolean): NativeStep[] {
	const listed = new Map<string, NativeItem>();
	for (const item of next) if (!listed.has(item.content)) listed.set(item.content, item);
	const copies = groupsOf(tasks);
	const statuses = new Map([...listed].map(([content, item]) => [content, item.status] as const));
	const removals: NativeStep[] = [], settles: NativeStep[] = [], adds: NativeStep[] = [], starts: NativeStep[] = [];
	// The flag step that is the last one of its ticket: one ticket gets one such step per mirror, the later item of a call that completes several.
	const lastFlag = new Map<string, Extract<NativeStep, { step: "flag" }>>();
	for (const task of tasks) if (OPEN.has(task.status) && !task.waiting && !listed.has(task.content) && prev.has(task.content) && led(task)) removals.push({ step: "rm", task });
	for (const [content, item] of listed) {
		const wanted = item.status;
		const group = copies.get(content);
		const task = group && representative(group);
		// A content the plan lacks is appended when omp's list just added it or changed its status; one prev already had in this status was
		// refused (or removed from the plan) at that mirror, and is not asked again on every unrelated change.
		if (!task) { if (nativeOpen(wanted) && prev.get(content) !== wanted) adds.push({ step: "append", phase: item.phase, content, start: wanted === "in_progress" }); continue; }
		const before = prev.get(content);
		// Steps on an open task reach every open copy of the content (one title in several phases) that this session leads.
		const mine = (group ?? []).filter(c => OPEN.has(c.status) && led(c));
		if (before === wanted || (!mine.length && !led(task))) continue;
		const open = OPEN.has(task.status);
		if (wanted === "abandoned") { for (const c of mine) settles.push({ step: "drop", task: c }); }
		else if (wanted === "completed") {
			// Already closed in Kata (the agent closed it before marking it done): only the completed bookkeeping is left, e.g. a stale needs-review.
			if (open) for (const c of mine) {
				const step: Extract<NativeStep, { step: "flag" }> = { step: "flag", task: c, lastOfTicket: lastOfTicket(tasks, prev, statuses, led, c, isParent) };
				if (step.lastOfTicket) { const earlier = lastFlag.get(c.ticket!); if (earlier) { earlier.lastOfTicket = false; earlier.superseded = true; } lastFlag.set(c.ticket!, step); }
				settles.push(step);
			}
			else if (!task.ticket) settles.push({ step: "cleared", task });
		}
		// A task closed in Kata that omp's list wants open: reopened only when omp had it finished (or never listed it). One omp had open
		// was closed in Kata on purpose.
		else if (!open) {
			// A ticket item still starts, so that the plugin says the ticket is closed and never reopened.
			if (before !== undefined && nativeOpen(before) && !(task.ticket && wanted === "in_progress")) continue;
			if (wanted === "pending") adds.push({ step: "append", phase: task.phase, content }); else starts.push({ step: "start", task });
		}
		// A task Kata has in progress that omp's list just started: its session released it (or never held it), so the start marks it for this one.
		else if (wanted === "in_progress") { for (const c of mine) if (c.status === "pending" || c.released) starts.push({ step: "start", task: c }); }
		else if (before === "in_progress") { for (const c of mine) if (c.status === "in_progress") settles.push({ step: "pause", task: c }); }
		else if (wanted === "pending" && before === "completed") { for (const c of mine) if (c.waiting) settles.push({ step: "unpark", task: c }); }
	}
	return [...removals, ...settles, ...adds, ...starts];
}

// omp's `todo` tool takes a `task` that may name several tasks in one string; the same split it makes (packages/tui/src/tools/todo.ts
// `todoTaskTargets`, omp 19.1.1): a string naming a task verbatim is one target, else the first delimiter whose parts all name a task wins.
const TASK_LIST_DELIMITERS: readonly { pattern: RegExp; partial: boolean }[] = [
	{ pattern: /\r?\n/, partial: true },
	{ pattern: /;/, partial: true },
	{ pattern: /,/, partial: true },
	{ pattern: /\s+/, partial: false },
	{ pattern: /[\s,;]+/, partial: false },
];
const normalizeTaskPart = (part: string) => {
	const trimmed = part.trim();
	return /^(["'`])(.*)\1$/s.exec(trimmed)?.[2].trim() ?? trimmed;
};
export function nativeTargets(known: ReadonlySet<string>, task: string | readonly string[] | undefined): string[] {
	if (task === undefined || task === "") return [];
	return (typeof task === "string" ? [task] : task).flatMap(content => {
		if (known.has(content)) return [content];
		let partial: string[] | undefined;
		for (const delimiter of TASK_LIST_DELIMITERS) {
			const parts = content.split(delimiter.pattern).map(normalizeTaskPart).filter(part => part.length > 0);
			const named = parts.filter(part => known.has(part)).length;
			if (named > 0 && named === parts.length) return parts;
			if (!partial && delimiter.partial && named > 0 && parts.length > 1) partial = parts;
		}
		return partial ?? [content];
	});
}
