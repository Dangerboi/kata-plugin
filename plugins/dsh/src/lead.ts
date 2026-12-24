import { nodePlatform, spawnDetached, spawnEvents } from "../core/node-host";
import type { SavedEntry } from "../core/host-types";
import { PLUGIN_VERSION } from "../core/version";
import { entryLog } from "../core/host-session";
import { digest } from "../core/model";
import { createPlanLead, type KataExec, type PlanLead, type Planner as BasePlanner } from "../core/plan-lead";
import { describe, type StoredDelegate } from "../core/delegate-record";
import type { HostSettings } from "../core/settings";
import type { LeadStore, SavedLead } from "./host";
import { WORDING } from "./host-wording";
import type { Reporter } from "./report";

interface Accepting {
	accepted(): string[];
	accept(contents: string[]): Promise<void>;
}
export type Planner = BasePlanner & Accepting;

// How long a lead that ends waits for the ends of its subagents that cannot be recorded yet: dsh gives an exit 5 s in all.
export const LEAD_LIMITS = { endsRecordedMs: 2000 };

// dsh runs a lead and its subagents in one process, so each lead has its own core and saved record (see host.ts SavedLead).
export interface Lead extends PlanLead<Accepting>, Accepting {
	readonly directory: string;
	// The session went away (`agent/disposed`): it ends as a session that may be resumed; what the core must keep stays saved, flagged as ended, else its record is removed.
	// `endsRecorded` waits for the ends of its subagents that are still to be recorded; it runs once the lead is marked as ending, so a process that dies meanwhile leaves a record the next start finishes.
	end(endsRecorded: () => Promise<unknown>): Promise<void>;
	// The plugin is going away while dsh keeps the session running (a config edit or reload): the session is not ended, so its delegates and plan carry on in the next instance, which takes it up as a resume.
	// It is marked as ending, so a start that finds no taker (dsh exited too) ends it.
	suspend(endsRecorded: () => Promise<unknown>): Promise<void>;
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
		},
		recorded: record => pruneAccepted(saved, record),
		entries: () => log.entries, settled: () => log.settled(), debug,
		start: deps.start ? (ctx, _planner, core) => core.session.start(ctx, { live: deps.live() }).then(() => undefined, report.step("session start")) : undefined,
		planner: sessionID => ({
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
		async end(endsRecorded) {
			core.delegates.releaseAll();
			await bound;
			try {
				// Marked as ending before the end runs: dsh exiting (or Kata going away) in the middle, the audit of a plan with every item
				// closed included, leaves a record the next start's sweep finishes.
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				await endsRecorded();
				const keep = await core.session.end(ctx, { resumable: true });
				await log.settled();
				// Only a record that no work keeps gets a date to be removed by: open tasks, an owed close and a local plan stay.
				if (keep || standing()) { saved.ended = true; saved.endedAt = keep ? undefined : Date.now(); delete saved.ending; await persist(); }
				else await store.delete(id);
			} finally {
				// Kept or not, this lead is done, even when a save failed: a resume, like the next start's sweep, builds a fresh one that starts its session.
				gone = true;
				log.freeze();
				deps.forget();
			}
		},
		async suspend(endsRecorded) {
			core.delegates.releaseAll();
			await bound;
			try {
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				await endsRecorded();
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
