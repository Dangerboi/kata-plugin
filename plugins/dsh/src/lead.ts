import { nodePlatform, spawnDetached, spawnEvents } from "../core/node-host";
import type { SavedEntry } from "../core/host-types";
import { resumesWork, savedSnapshot } from "../core/saved-state";
import { PLUGIN_VERSION } from "../core/version";
import { entryLog } from "../core/host-session";
import { digest } from "../core/model";
import { createPlanLead, type KataExec, type PlanLead, type Planner as BasePlanner } from "../core/plan-lead";
import { describe, unsavedRun, type RawEnd, type StoredDelegate } from "../core/delegate-record";
import type { HostSettings } from "../core/settings";
import { NAMESPACE, type LeadStore, type SavedLead } from "./host";
import { WORDING } from "./host-wording";
import type { Reporter } from "./report";

interface Accepting {
	// The ticket this subagent was assigned and leaves for its lead to close.
	leaves(): string | undefined;
	accepted(): string[];
	accept(contents: string[]): Promise<void>;
}
export type Planner = BasePlanner & Accepting;

// dsh runs a lead and its subagents in one process, so each lead has its own core and saved record (see host.ts SavedLead).
export interface Lead extends PlanLead<Accepting>, Accepting {
	readonly directory: string;
	// The session went away (`agent/disposed`): it ends as a session that may be resumed; what the core must keep stays saved, flagged as ended, else it is removed unless a resume needs it (see `resumesWork`).
	// It is marked as ending first, so a process that dies meanwhile leaves a record the next start finishes. A subagent's end not recorded yet keeps the record.
	end(): Promise<void>;
	// The plugin is going away while dsh keeps the session running (a config edit or reload): the session is not ended, so its delegates and plan carry on in the next instance, which takes it up as a resume.
	// It is marked as ending, so a start that finds no taker (dsh exited too) ends it.
	suspend(): Promise<void>;
	// Saves a subagent's raw end at once, until the core has recorded it (`dropEnd`): the next instance records what this one did not.
	saveEnd(end: RawEnd): Promise<void>;
	dropEnd(end: string): Promise<void>;
	// The session came back (`agent/created` with `source: resume`): it is no ended session any more.
	revive(): Promise<void>;
	// Saves what the lead's model holds of the inbox when that changed.
	saveInbox(): Promise<void>;
}

interface LeadDeps {
	id: string;
	directory: string;
	settings: HostSettings;
	exec: KataExec;
	store: LeadStore;
	report: Reporter;
	// false: a saved session that ended is only being finished; it binds its plan without starting the session again.
	start: boolean;
	// false: dsh created the session just now (`agent/created` with source `startup`); anything else had a life before this plugin loaded.
	resumed: boolean;
	deliver(text: string): void;
	forget(): void;
	// The ids of the agents dsh runs now: a resumed lead takes back as running the delegates among them.
	live(): ReadonlySet<string>;
}

// A delegate that finished and will not run again keeps no accepted list in the lead's saved record. One that idles (a teammate, or one waiting for a follow-up) may run again and keeps it.
function pruneAccepted(saved: SavedLead, record: StoredDelegate) {
	if (describe(record).ended) delete saved.accepted[record.id];
}

export function createLead(deps: LeadDeps): Lead {
	const { id, directory, store, report } = deps;
	const debug = report.debug;
	const saved: SavedLead = structuredClone(store.get(id) ?? { directory, entries: [], accepted: {} });
	const persist = () => store.put(id, structuredClone(saved));
	let gone = false;
	// The ends an earlier instance left: this one's own are recorded by their events.
	const earlier = saved.ends ?? [];
	// The next save drops the list: the records are this instance's from here.
	const running = saved.running ?? [];
	delete saved.running;
	const dropEnd = async (end: string) => {
		// The record that holds it is written first.
		await log.settled();
		if (gone || !saved.ends?.some(other => other.end === end)) return;
		saved.ends = saved.ends.filter(other => other.end !== end);
		if (!saved.ends.length) delete saved.ends;
		await persist().catch(report.step("store"));
	};
	const log = entryLog({
		entries: saved.entries,
		save: async (entries: SavedEntry[]) => { if (gone) return; saved.entries = entries; await persist(); },
		debug: report.step("store"),
	});

	const plan = createPlanLead<Accepting>({
		id, directory, settings: deps.settings, pluginVersion: PLUGIN_VERSION, wording: WORDING, exec: deps.exec, platform: nodePlatform, resumed: deps.resumed,
		host: {
			liveInbox: deps.start && deps.settings.on("liveInbox") ? { spawn: spawnEvents, deliver: (text, done) => { deps.deliver(text); done(true); } } : undefined,
			// Attention ends at the session's end must survive dsh exiting, which does not wait for `agent/disposed`.
			detached: (file, args, options) => spawnDetached(file, args, options, error => report.step("attention start")(new Error(`Kata attention skipped: ${String(error)}`))),
			appendEntry: (type, data) => log.append(type, data),
			ends: () => earlier.map(end => ({ ...end, done: () => void dropEnd(end.end) })),
			leftBehind: () => ({ records: running, done: [] }),
		},
		recorded: record => pruneAccepted(saved, record),
		entries: () => log.entries, settled: () => log.settled(), debug,
		start: deps.start ? (ctx, _planner, core) => core.session.start(ctx, { live: deps.live() }).then(() => undefined, report.step("session start")) : undefined,
		planner: sessionID => ({
			leaves: (): string | undefined => { const own = plan.child(sessionID).assignment; return own?.leaveOpen ? own.ref : undefined; },
			accepted: () => [...saved.accepted[sessionID] ?? []],
			// A save that fails costs a resume, never the todo call that already changed Kata.
			async accept(contents) { saved.accepted[sessionID] = contents; if (!gone) await persist().catch(report.step("store")); },
		}),
	});
	const { core, ctx, bound } = plan;
	if (saved.inbox) core.session.ledger.load({ told: { [id]: saved.inbox } });
	// Whether the model still holds a request: its record is kept, so that a resume can withdraw it.
	const standing = () => saved.inbox?.inbox !== undefined && saved.inbox.inbox !== digest("");

	return {
		...plan,
		directory,
		async saveInbox() {
			const { inbox, inboxAt } = core.session.ledger.exportTold()[id] ?? {};
			if (inbox === saved.inbox?.inbox && inboxAt === saved.inbox?.inboxAt) return;
			saved.inbox = { ...(inbox === undefined ? {} : { inbox }), ...(inboxAt === undefined ? {} : { inboxAt }) };
			if (!gone) await persist().catch(report.step("store"));
		},
		async saveEnd(end) {
			if (gone) return;
			saved.ends = [...saved.ends ?? [], end];
			await persist();
		},
		dropEnd,
		async end() {
			core.delegates.releaseAll();
			await bound;
			try {
				// Marked as ending before the end runs: dsh exiting (or Kata going away) in the middle, the audit of a plan with every item
				// closed included, leaves a record the next start's sweep finishes.
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				const keep = await core.session.end(ctx, { resumable: true });
				await log.settled();
				// Only a record that no work keeps gets a date to be removed by: open tasks, an owed close, an unrecorded end and a local plan stay.
				// One a resume needs stays until that date; with nothing owed, no start ends it again.
				if (keep || standing() || saved.ends || resumesWork(savedSnapshot(saved.entries, NAMESPACE))) { saved.ended = true; saved.endedAt = keep || saved.ends ? undefined : Date.now(); delete saved.ending; await persist(); }
				else await store.delete(id);
			} finally {
				// Kept or not, this lead is done, even when a save failed: a resume, like the next start's sweep, builds a fresh one that starts its session.
				gone = true;
				log.freeze();
				deps.forget();
			}
		},
		async suspend() {
			core.delegates.releaseAll();
			await bound;
			try {
				const unsaved = [...plan.records.values()].flatMap(record => unsavedRun(record) ?? []);
				if (unsaved.length) saved.running = unsaved;
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				await core.session.shutdown(ctx, { kind: "reload", quiet: true });
				await log.settled();
			} finally {
				gone = true;
				log.freeze();
				deps.forget();
			}
		},
		async revive() {
			if (!saved.ended && !saved.ending) return;
			delete saved.ended;
			delete saved.endedAt;
			delete saved.ending;
			await persist();
		},
	};
}
