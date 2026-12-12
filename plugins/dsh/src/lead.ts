import { waitAtMost } from "../core/platform";
import { nodePlatform, spawnDetached, spawnEvents } from "../core/node-host";
import { createKataCore } from "../core/kata-core";
import { sessionIdOf, type SavedEntry } from "../core/host-types";
import { entryLog } from "../core/host-session";
import { createPlanLead, type PlanLead, type Planner as BasePlanner } from "../core/plan-lead";
import { recordStore } from "../core/delegates";
import { describe, type StoredDelegate } from "../core/delegate-record";
import { NAMESPACE, type Settings } from "./settings";
import type { KataExec, LeadStore, SavedLead } from "./host";
import { WORDING } from "./host-wording";
import type { Reporter } from "./report";

// What the lead keeps of each session's last accepted list.
export interface Accepting {
	// The contents of the last list Kata accepted from this session.
	accepted(): string[];
	accept(contents: string[]): Promise<void>;
}
export type Planner = BasePlanner & Accepting;

// One dsh lead session's core and what the adapter keeps for it. dsh runs a lead and its subagents in one process, so each lead
// has its own core and its own saved record (see host.ts SavedLead).
export interface Lead extends PlanLead<Accepting>, Accepting {
	readonly directory: string;
	// The session went away (`agent/disposed`): it ends as a session that may be resumed. What the core must keep stays saved,
	// flagged as ended; with nothing left to keep its record is removed.
	end(): Promise<void>;
	// The plugin is going away while dsh keeps the session running (it loads again after a config edit or a reload): the session is
	// not ended, so its delegates and its plan carry on in the next instance, which takes it up as a resume. It is marked as ending, so
	// a start that finds no taker (dsh exited too) ends it.
	suspend(): Promise<void>;
	// The session came back (`agent/created` with `source: resume`): it is no ended session any more.
	revive(): Promise<void>;
}

interface LeadDeps {
	id: string;
	directory: string;
	settings: Settings;
	exec: KataExec;
	store: LeadStore;
	report: Reporter;
	// false: a saved session that ended is only being finished; it binds its plan without starting the session again.
	start: boolean;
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

	const records = new Map<string, StoredDelegate>();
	const delegates = recordStore(() => records, ctx => records.get(sessionIdOf(ctx) ?? ""), record => { records.set(record.id, record); pruneAccepted(saved, record); });
	const core = createKataCore({
		platform: nodePlatform,
		liveInbox: deps.start && deps.settings.on("liveInbox") ? { spawn: spawnEvents, deliver: (text, done) => { deps.deliver(text); done(true); } } : undefined,
		// Attention ends at the session's end must survive dsh exiting, which does not wait for `agent/disposed`.
		detached: (file, args, options) => spawnDetached(file, args, options, error => report.step("attention start")(new Error(`Kata attention skipped: ${String(error)}`))),
		exec: (file, args, { ctx: _ctx, ...options }) => deps.exec(file, args, options),
		appendEntry: (type, data) => log.append(type, data),
		delegateStore: delegates,
	}, {
		settings: deps.settings,
		autoStart: false,
		closeParent: "shutdown",
		wording: WORDING,
	});
	// The session's start binds the plan, reads the contract and the inbox ahead of the first prompt, and starts attention.
	const plan = createPlanLead<Accepting>({
		core, id, directory, namespace: NAMESPACE, platform: nodePlatform, entries: () => log.entries, settled: () => log.settled(), debug,
		start: deps.start ? ctx => core.session.start(ctx, { live: deps.live() }).then(() => undefined, report.step("session start")) : undefined,
		planner: sessionID => ({
			accepted: () => [...saved.accepted[sessionID] ?? []],
			// A save that fails costs a resume, never the todo call that already changed Kata.
			async accept(contents) { saved.accepted[sessionID] = contents; if (!gone) await persist().catch(report.step("store")); },
		}),
	});
	const { ctx, bound } = plan;

	return {
		...plan,
		directory,
		async end() {
			core.delegates.releaseAll();
			await bound;
			try {
				// Marked as ending before the end runs: dsh exiting (or Kata going away) in the middle, the audit of a plan with every item
				// closed included, leaves a record the next start's sweep finishes.
				if (!saved.ending) { saved.ending = true; await persist().catch(report.step("store")); }
				const keep = await core.session.end(ctx, { resumable: true });
				await log.settled();
				if (keep) { saved.ended = true; delete saved.ending; await persist(); }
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
			delete saved.ending;
			await persist();
		},
	};
}
