import { waitAtMost } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { createKataCore } from "../core/kata-core";
import { PLUGIN_VERSION } from "../core/version";
import { sessionIdOf, type SavedEntry } from "../core/host-types";
import { entryLog } from "../core/host-session";
import { createPlanLead, type KataExec, type PlanLead } from "../core/plan-lead";
import { recordStore } from "../core/delegates";
import type { StoredDelegate } from "../core/delegate-record";
import type { SessionStorage } from "./saved";
import type { HostSettings } from "../core/settings";
import { WORDING } from "./host-wording";

// How long an end attempt waits for OpenCode to say what became of the lead's session; a later answer counts as unknown.
const FATE_MS = 10_000;

// What OpenCode says of a session: "gone" (it no longer holds it), "archived", "alive", or "unknown" when the read failed otherwise.
export type Fate = "alive" | "archived" | "gone" | "unknown";


// One lead session's core and everything the adapter keeps for it: OpenCode runs many sessions in one server process, so each lead has its own core and saved state.
// Modules call `core` directly with the session's context; the lead keeps only what outlives a call: its lifecycle, delegate records and spawn reservations.
export interface Lead extends PlanLead {
	// The session ended (deleted or archived): frees every reservation, drains, releases the tasks it holds (one whose close still waits keeps its hold), closes the automatic parent when its work is done.
	// With nothing left to keep it forgets its saved state and returns true; while the core says to keep it (see `session.end`) it stays saved as ended and returns false, and ends again when its core saves a change and OpenCode still says ended, and at the next setup.
	// `resumable`: false for a deleted session, which can never come back and so keeps only what it owes; an archived one also keeps open plan tasks.
	end(resumable?: boolean): Promise<boolean>;
	// What OpenCode says of the session now decides whether it ended. One it no longer holds ended (finished like `end()`), seen or not. An archived one ended only when saved as ended, since a session can run after its archive.
	// An alive one is no ended session any more (unarchived, or its own hook ran), so nothing finishes it; an unknown fate changes nothing.
	revive(fate: Fate): Promise<void>;
	// The plugin instance is going away but the session may resume: waits for an end in flight, drains what fits, keeps the rest saved; closes and releases nothing. Past the cleanup's deadline (`deps.abandoned`) no Kata call starts (one already running may still land), so what is left stays saved.
	suspend(): Promise<void>;
}

interface LeadDeps {
	id: string;
	directory: string;
	settings: HostSettings;
	exec: KataExec;
	// True once the host's cleanup deadline has passed: the lead's core starts no Kata call after that.
	abandoned(): boolean;
	storage: SessionStorage;
	entries?: SavedEntry[];
	debug(error: unknown): void;
	fate(): Promise<Fate>;
	forget(): void;
}

// Where the lead is in its life. `live`: `flagged` says whether storage records it as ended (unknown until read once). `owing`: it ended and the core says to keep it; `changed`: its core saved a change
// since its last end's look at the core returned, so what it kept may be finished now. `ended`: forgotten, nothing more saved. `suspended`: the instance is going away.
type State = { kind: "live"; flagged?: boolean } | { kind: "owing"; changed: boolean } | { kind: "ended" } | { kind: "suspended" };

export function createLead(deps: LeadDeps): Lead {
	const { id, directory, storage, debug } = deps;
	let state: State = { kind: "live" };
	// A `kind` check the compiler does not narrow on, for code that awaits between checks.
	const is = (kind: State["kind"]) => state.kind === kind;
	const log = entryLog({ entries: deps.entries, save: entries => storage.saveEntries(id, entries), debug });
	function appendEntry(customType: string, data: unknown) {
		log.append(customType, data);
		if (state.kind === "owing") { state.changed = true; kick(); }
	}
	// One end attempt at a time; `again` covers it to the end. A change saved while its fate read is out is that read's to handle (the end it leads to looks at the core then; an unknown answer runs the attempt once more); one saved after the read answered also runs it once more.
	type Attempt = { looked: boolean; waiting: boolean; rerun: boolean };
	let again: Promise<void> = Promise.resolve(), attempt: Attempt | undefined;
	function kick() {
		if (attempt) { if (attempt.looked) attempt.rerun = true; else attempt.waiting = true; return; }
		const run: Attempt = attempt = { looked: false, waiting: false, rerun: true };
		again = (async () => {
			while (run.rerun) {
				run.looked = run.waiting = run.rerun = false;
				const fate = await endAgain(() => { run.looked = true; }).catch((error: unknown) => { debug(error); return undefined; });
				if (fate === "unknown" && run.waiting) run.rerun = true;
			}
			// Cleared in the step that found no rerun: a kick after it starts a new attempt.
			attempt = undefined;
		})();
	}

	const records = new Map<string, StoredDelegate>();
	const delegates = recordStore(() => records, ctx => records.get(sessionIdOf(ctx) ?? ""));

	const core = createKataCore({
		platform: nodePlatform,
		exec: (file, args, { ctx: _ctx, ...options }) => deps.exec(file, args, options),
		transcript: ctx => sessionIdOf(ctx) ?? id,
		appendEntry,
		delegateStore: delegates,
	}, {
		settings: deps.settings,
		pluginVersion: PLUGIN_VERSION,
		autoStart: false,
		closeParent: "shutdown",
		abandoned: deps.abandoned,
		wording: WORDING,
	});
	const plan = createPlanLead({ core, id, directory, namespace: deps.settings.host, platform: nodePlatform, entries: () => log.entries, settled: () => log.settled(), debug });
	const { ctx, bound } = plan;

	// One end at a time. A change saved after its look at the core returned may be one it did not see, so it ends once more.
	// What the core saves while it ends is taken as seen: the end's own state, and the jobs queued ahead of it.
	let ending: Promise<boolean> | undefined;
	let endingResumable = true;
	function end(resumable = true): Promise<boolean> {
		// A delete that arrives during a resumable end (an archived session that was ending again) must not keep the open plan tasks: it ends once more, non-resumable, unless that end forgot the session.
		if (ending && endingResumable && !resumable) return ending.then(forgotten => forgotten || end(false));
		return ending ??= (async () => {
			endingResumable = resumable;
			core.delegates.releaseAll();
			await bound;
			const keep = await core.session.end(ctx, { resumable });
			if (state.kind === "owing") state.changed = false;
			// Owing from here: a change saved during the awaits below ends the session again.
			if (keep && state.kind === "live") state = { kind: "owing", changed: false };
			await log.settled();
			if (keep) {
				await storage.setEnded(id, true);
				return false;
			}
			state = { kind: "ended" };
			log.freeze();
			for (const sessionID of records.keys()) await storage.clear(sessionID);
			await storage.clear(id);
			deps.forget();
			return true;
		})().finally(() => {
			ending = undefined;
			if (state.kind === "owing" && state.changed) kick();
		});
	}
	// What an ended lead kept may be finished now: it ends again, once OpenCode confirms its session is still ended. Not while the instance goes away: the next setup looks again.
	// `looked` runs once what decides the attempt is known (the fate read answered, or no read is needed). Returns the fate read, if any; one OpenCode does not answer within FATE_MS is unknown.
	async function endAgain(looked: () => void): Promise<Fate | undefined> {
		if (state.kind !== "owing" || !state.changed || ending) { looked(); return undefined; }
		const fate = await waitAtMost(deps.fate(), FATE_MS, debug, nodePlatform) ?? "unknown";
		looked();
		if (fate === "alive" || !is("suspended")) await revive(fate);
		return fate;
	}
	async function flagged(): Promise<boolean> {
		if (state.kind === "owing") return true;
		if (state.kind !== "live") return false;
		return state.flagged ??= await storage.ended(id);
	}
	async function revive(fate: Fate) {
		if (fate === "alive") await clearEnded();
		else if (fate === "gone") await end(false);
		else if (fate === "archived" && await flagged()) await end();
	}
	async function clearEnded() {
		if (state.kind === "ended" || (state.kind === "live" && state.flagged === false)) return;
		if (state.kind === "owing") state = { kind: "live" };
		if (await storage.ended(id)) await storage.setEnded(id, false);
		if (state.kind === "live") state.flagged = false;
	}

	return {
		...plan,
		end,
		revive,
		async suspend() {
			state = { kind: "suspended" };
			core.session.halt();
			await ending?.catch(debug);
			await again;
			await bound;
			await core.session.shutdown(ctx, { kind: "reload", quiet: deps.abandoned() });
			await log.settled();
		},
	};
}
