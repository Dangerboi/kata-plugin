// Generated from core/lead-notices.ts; edit there.
// The lead notice channel: one-time `Kata:` lines for the lead's next todo result, on every host, keyed `<kind>:<subject>`.
// Queuing a told key, or one already queued, does nothing. The queue and the told keys are saved in the session snapshot.
import { LIMITS } from "./limits";

export type LeadNotice = { key: string; line: string };
export type SavedLeadNotices = { notices?: LeadNotice[]; told?: string[] };

const PREFIX = "Kata: ";
const isNotice = (value: unknown): value is LeadNotice => !!value && typeof value === "object" && typeof (value as LeadNotice).key === "string" && typeof (value as LeadNotice).line === "string";

export function createLeadNotices() {
	let queue: LeadNotice[] = [];
	let told = new Set<string>();
	return {
		// Every line gets the `Kata: ` prefix, so a host that keeps only the `Kata:` lines of a result keeps all of it.
		push({ key, line }: LeadNotice): boolean {
			if (told.has(key) || queue.some(n => n.key === key)) return false;
			queue.push({ key, line: line.split("\n").map(l => l.startsWith(PREFIX) ? l : PREFIX + l).join("\n") });
			return true;
		},
		take(): string[] {
			const taken = queue;
			queue = [];
			for (const { key } of taken) { told.delete(key); told.add(key); }
			while (told.size > LIMITS.toldNoticeKeys) told.delete(told.values().next().value as string);
			return taken.map(n => n.line);
		},
		has(key: string): boolean { return told.has(key); },
		queued(key: string): boolean { return queue.some(n => n.key === key); },
		once(key: string): boolean {
			if (told.has(key) || queue.some(n => n.key === key)) return false;
			told.add(key);
			while (told.size > LIMITS.toldNoticeKeys) told.delete(told.values().next().value as string);
			return true;
		},
		untell(key: string): void { told.delete(key); },
		told(key: string): void {
			queue = queue.filter(n => n.key !== key);
			told.delete(key); told.add(key);
			while (told.size > LIMITS.toldNoticeKeys) told.delete(told.values().next().value as string);
		},
		saved(): SavedLeadNotices {
			return { ...(queue.length ? { notices: structuredClone(queue) } : {}), ...(told.size ? { told: [...told] } : {}) };
		},
		restore(saved: SavedLeadNotices | undefined, { toldOnly = false }: { toldOnly?: boolean } = {}): void {
			told = new Set(Array.isArray(saved?.told) ? saved.told.filter((k): k is string => typeof k === "string").slice(-LIMITS.toldNoticeKeys) : []);
			queue = !toldOnly && Array.isArray(saved?.notices) ? saved.notices.filter(isNotice).filter(n => !told.has(n.key)).map(n => ({ key: n.key, line: n.line })) : [];
		},
	};
}
export type LeadNotices = ReturnType<typeof createLeadNotices>;
