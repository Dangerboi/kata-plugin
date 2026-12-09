// Generated from core/lead-notices.ts; edit there.
// The lead notice channel: one-time `Kata:` lines for the lead's next todo result, on every host. A feature queues a line under a key
// (`<kind>:<subject>`, a delegate's notice `<kind>:<delegate id>:<run>`); a todo result takes the queue and the keys it took are told:
// queuing a told key, or one already queued, does nothing. A key is told in two ways: a todo result takes its line, or `told(key)` says its news
// went another way (a live delivery). Both the queue and the told keys are saved in the session snapshot.
import { LIMITS } from "./limits";

export type LeadNotice = { key: string; line: string };
export type SavedLeadNotices = { notices?: LeadNotice[]; told?: string[] };

const PREFIX = "Kata: ";
const isNotice = (value: unknown): value is LeadNotice => !!value && typeof value === "object" && typeof (value as LeadNotice).key === "string" && typeof (value as LeadNotice).line === "string";

export function createLeadNotices() {
	let queue: LeadNotice[] = [];
	// Insertion order is age: a Set iterates oldest first.
	let told = new Set<string>();
	return {
		// Queues a line (each of its lines starts with `Kata: `; one that does not is given the prefix, so a host that keeps only the `Kata:` lines of a result keeps all of it).
		// Returns whether it was queued.
		push({ key, line }: LeadNotice): boolean {
			if (told.has(key) || queue.some(n => n.key === key)) return false;
			queue.push({ key, line: line.split("\n").map(l => l.startsWith(PREFIX) ? l : PREFIX + l).join("\n") });
			return true;
		},
		// The queued lines, oldest first; their keys are told from now on.
		take(): string[] {
			const taken = queue;
			queue = [];
			for (const { key } of taken) { told.delete(key); told.add(key); }
			while (told.size > LIMITS.toldNoticeKeys) told.delete(told.values().next().value as string);
			return taken.map(n => n.line);
		},
		// Whether the key is told already (taken by a result, marked by `told`, or restored from a snapshot).
		has(key: string): boolean { return told.has(key); },
		// Whether a line is queued under the key.
		queued(key: string): boolean { return queue.some(n => n.key === key); },
		// Marks a key told without queueing a line: its news was delivered another way, so a queued or restored copy is dropped too.
		told(key: string): void {
			queue = queue.filter(n => n.key !== key);
			told.delete(key); told.add(key);
			while (told.size > LIMITS.toldNoticeKeys) told.delete(told.values().next().value as string);
		},
		// Keys that no longer name what they did: they stop being told, and a line still queued under one is kept under a key no notice uses.
		retire(match: (key: string) => boolean): void {
			told = new Set([...told].filter(key => !match(key)));
			queue = queue.map(n => match(n.key) ? { ...n, key: `retired:${n.key}` } : n);
		},
		saved(): SavedLeadNotices {
			return { ...(queue.length ? { notices: structuredClone(queue) } : {}), ...(told.size ? { told: [...told] } : {}) };
		},
		// A resumed session takes both; a fork takes the told keys only (`toldOnly`).
		restore(saved: SavedLeadNotices | undefined, { toldOnly = false }: { toldOnly?: boolean } = {}): void {
			told = new Set(Array.isArray(saved?.told) ? saved.told.filter((k): k is string => typeof k === "string").slice(-LIMITS.toldNoticeKeys) : []);
			queue = !toldOnly && Array.isArray(saved?.notices) ? saved.notices.filter(isNotice).filter(n => !told.has(n.key)).map(n => ({ key: n.key, line: n.line })) : [];
		},
	};
}
export type LeadNotices = ReturnType<typeof createLeadNotices>;
