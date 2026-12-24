import { LIMITS, SESSION_KEEP_DAYS } from "../core/limits";
import { debugTo, waitAtMost } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { createLead, type Fate, type Lead } from "./lead";
import type { PlanChild } from "../core/plan-lead";
import { owes, savedSnapshot } from "../core/saved-state";
import type { SavedEntry } from "../core/host-types";
import { sessionStorage, type SessionStorage } from "./saved";
import type { DelegateOutcome } from "../core/delegate-record";
import { createKataExec } from "./spawn";
import type { HostId, HostSettings } from "../core/settings";
import type { AfterEvent, BeforeEvent, ContextEvent, HostContext, HostEvent, HostEventType } from "./host-api";

// A session's run ended (its turn, for a lead), and how, as a delegate's outcome.
export const EXECUTION_ENDED = {
	"session.execution.succeeded": "completed",
	"session.execution.failed": "failed",
	"session.execution.interrupted": "aborted",
} as const satisfies Partial<Record<HostEventType, DelegateOutcome>>;
export const EXECUTION_TYPES = Object.keys(EXECUTION_ENDED) as (keyof typeof EXECUTION_ENDED)[];
// The session itself ended: nothing more runs in it unless it is unarchived.
export const SESSION_ENDED = ["session.deleted", "session.archived"] as const;

// What a session is to this instance. OpenCode serves many sessions from one process and one plugin instance per location;
// only leads have a core (see Lead in lead.ts).
export type Role =
	| { kind: "lead"; lead: Lead }
	// A child session, and what the lead at the root of its parents knows of it (see PlanChild): it is a delegate once it has a record.
	| ({ kind: "delegate"; lead: Lead } & PlanChild)
	| { kind: "other" };

// What kata.ts installs: a module that registers a tool awaits OpenCode's answer, so it returns a promise.
export type Module = (seam: Seam) => void | Promise<unknown>;

// A `before` handler's deliberate refusal of the tool call: the call ends as an error with this message.
export class CallRefused extends Error {}

// The adapter's internal seam: what kata.ts hands to every module that adds behaviour to one plugin instance (one location). A module exports `install(seam: Seam)`,
// called once after the adapter's own handlers, and is wired by one `import` and one entry in `MODULES` of kata.ts. Modules do not depend on each other's order.
export interface Seam {
	readonly ctx: HostContext;
	readonly settings: HostSettings;
	readonly storage: SessionStorage;
	debug(error: unknown): void;
	// The session's role, for a hook or tool call of a running session: OpenCode is asked about a session once, and a lead's
	// core is created at first use. Rejects when storage cannot be read.
	roleOf(sessionID: string): Promise<Role>;

	// Handlers run in registration order. A `before` handler that throws CallRefused ends the tool call as an error (it does not run); any other throw is logged to the debug file and skipped, so a failed lookup never fails a call.
	// `execute.before`: `event` is `{ tool, sessionID, id, messageID, agent, input }`; the handler may replace `event.input`. Every
	// handler sees the input the agent wrote; the replacements are applied after the last handler, and the last one set wins.
	before(handler: (event: BeforeEvent) => void | Promise<void>): void;
	// `execute.after`: `event` is `{ tool, sessionID, id, input, status, result | error }`.
	after(handler: (event: AfterEvent) => void | Promise<void>): void;
	// The `context` hook: `event` is the session context (`sessionID`, `messages`, `system`, ...).
	context(handler: (event: ContextEvent) => void | Promise<void>): void;
	// Session events of the given types (`session.execution.*`, `session.deleted`, ...) from `ctx.event.subscribe`, handled one after another per session; other sessions do not wait.
	// `role`: resolved once per event from this instance and its storage, for a session that may be gone or never ran here. A lead with nothing saved, and a child no lead tracks, are `other`; no lead is created from scratch.
	events(types: readonly HostEventType[], handler: (event: SessionEvent, role: Role) => void | Promise<void>): void;
}

// `created`: when OpenCode made the event, in milliseconds.
interface SessionEvent {
	type: string;
	created?: number;
	data: { sessionID: string; [key: string]: unknown };
}

interface SessionInfo {
	id: string;
	parentID?: string;
	// The session this one was forked from.
	forkOf?: string;
}

interface SeamRegistry {
	seam: Seam;
	hooks: {
		before(event: BeforeEvent): Promise<void>;
		after(event: AfterEvent): Promise<void>;
		context(event: ContextEvent): Promise<void>;
	};
	eventTypes(): HostEventType[];
	// Queues an event behind the earlier events of its session and returns at once. An event that names no session is dropped.
	dispatchEvent(event: HostEvent): void;
	eventsHandled(): Promise<void>;
	// Settles once the events dispatched so far are handled, then waits at most `ms` for each lead's core to finish the work it queued.
	idle(ms: number): Promise<void>;
	// Starts, in the background, the work an earlier instance left: binds every lead of this location with saved closes or delegates
	// waiting, and ends the saved sessions OpenCode no longer holds. Never waits for Kata; errors go to the debug file.
	resumeSaved(): void;
	// The instance is going away: every lead drains what fits and keeps the rest saved. Waits for the background resume, at most LIMITS.resumeWaitMs.
	suspendAll(): Promise<void>;
	// The cleanup ran out of time: events not handled yet are dropped and a running handler stops before its next handler; the leads' saves, also those already waiting behind a running call, start no Kata call; their saved state carries the rest to the next start.
	abandon(): void;
}

// OpenCode's host id: the name its settings and saved entries are read under.
export const NAMESPACE: HostId = "opencode";
const MAX_DEPTH = 8;
// Old saved sessions one setup removes.
const SWEEP_LIMIT = 5;
const OTHER: Role = { kind: "other" };

export function createSeam(ctx: HostContext, settings: HostSettings): SeamRegistry {
	const directory: string = ctx.location.directory;
	const debug = debugTo(settings.debugFile, nodePlatform.appendFile);
	const exec = createKataExec(settings);
	const storage = sessionStorage(ctx.storage, directory);
	const sessions = new Map<string, Promise<SessionInfo | undefined>>();
	const leads = new Map<string, Lead>();
	const handlers = {
		before: [] as ((event: BeforeEvent) => void | Promise<void>)[],
		after: [] as ((event: AfterEvent) => void | Promise<void>)[],
		context: [] as ((event: ContextEvent) => void | Promise<void>)[],
		events: [] as { types: readonly HostEventType[]; handler: (event: SessionEvent, role: Role) => void | Promise<void> }[],
	};

	function sessionOf(sessionID: string): Promise<SessionInfo | undefined> {
		let known = sessions.get(sessionID);
		if (!known) {
			known = Promise.resolve(ctx.session.get({ sessionID })).then(
				session => ({ id: sessionID, ...(typeof session?.parentID === "string" ? { parentID: session.parentID } : {}), ...(typeof session?.fork?.sessionID === "string" ? { forkOf: session.fork.sessionID } : {}) }),
				error => { debug(error); sessions.delete(sessionID); return undefined; });
			sessions.set(sessionID, known);
		}
		return known;
	}

	function leadFor(id: string, entries?: SavedEntry[], forkOf?: string): Lead {
		const held = leads.get(id);
		if (held) return held;
		const lead: Lead = createLead({
			id, directory, settings, exec, storage, entries, forkOf, debug, abandoned: () => abandoned,
			fate: () => openCodeSays(id),
			forget: () => { if (leads.get(id) === lead) leads.delete(id); },
		});
		leads.set(id, lead);
		return lead;
	}

	async function roleOf(sessionID: string): Promise<Role> {
		const session = await sessionOf(sessionID);
		let root = session;
		for (let depth = 0; root?.parentID !== undefined && depth < MAX_DEPTH; depth++) root = await sessionOf(root.parentID);
		if (!session || !root || root.parentID !== undefined) return OTHER;
		const lead = leads.get(root.id) ?? await openLead(root);
		return roleIn(lead, sessionID);
	}

	// A fork with nothing saved starts from what its source saved, or the nearest ancestor that saved something.
	async function openLead(session: SessionInfo): Promise<Lead> {
		let entries = await storage.entries(session.id);
		for (let depth = 0, source = session.forkOf; !entries && source && depth < MAX_DEPTH; depth++) {
			entries = await storage.entries(source);
			if (entries) await storage.accept(session.id, await storage.accepted(source));
			else source = (await sessionOf(source))?.forkOf;
		}
		return leadFor(session.id, entries, session.forkOf);
	}

	const roleIn = (lead: Lead, sessionID: string): Role =>
		sessionID === lead.id ? { kind: "lead", lead } : { kind: "delegate", lead, ...lead.child(sessionID) };

	async function knownRole(sessionID: string): Promise<Role> {
		const held = leads.get(sessionID);
		if (held) return roleIn(held, sessionID);
		for (const lead of leads.values()) {
			if (lead.child(sessionID).tracked) return roleIn(lead, sessionID);
		}
		const entries = await storage.entries(sessionID);
		return entries ? { kind: "lead", lead: leadFor(sessionID, entries) } : OTHER;
	}

	async function openCodeSays(sessionID: string): Promise<Fate> {
		try {
			const session = await ctx.session.get({ sessionID });
			return typeof session?.time?.archived === "number" ? "archived" : "alive";
		} catch (error) {
			debug(error);
			// A session OpenCode no longer holds rejects with `Session.NotFoundError`
			// (see `packages/core/src/session/session.ts` in OpenCode).
			const tag = (error as { _tag?: string } | undefined)?._tag;
			return tag === "Session.NotFoundError" ? "gone" : "unknown";
		}
	}

	let stopped = false, abandoned = false, resuming: Promise<unknown> = Promise.resolve(), suspending: Promise<void> | undefined;
	// One saved session, as OpenCode has it now: a lead is made for one that owes work, is saved as ended, or is gone, and
	// decides for itself what the fate means (see Lead.revive).
	async function resumeOne(id: string, entries: SavedEntry[]) {
		const flagged = await storage.ended(id);
		const fate = await openCodeSays(id);
		// The instance stopped meanwhile: a lead made now would never be suspended.
		if (stopped || !(flagged || fate === "gone" || owes(savedSnapshot(entries, settings.host)))) return;
		await leadFor(id, entries).revive(fate);
	}

	const seam: Seam = {
		ctx, settings, storage, debug, roleOf,
		before: handler => void handlers.before.push(handler),
		after: handler => void handlers.after.push(handler),
		context: handler => void handlers.context.push(handler),
		events: (types, handler) => void handlers.events.push({ types, handler }),
	};

	const run = async <E>(list: ((event: E) => void | Promise<void>)[], event: E, refusable = false) => {
		for (const handler of list) {
			try { await handler(event); }
			catch (error) { if (refusable && error instanceof CallRefused) throw error; debug(error); }
		}
	};

	const queues = new Map<string, Promise<void>>();

	const registry: SeamRegistry = {
		seam,
		hooks: {
			async before(event) {
				const written = event.input;
				let replaced = written;
				await run(handlers.before.map(handler => async (e: BeforeEvent) => {
					const seen = { ...e, input: written } as BeforeEvent;
					await handler(seen);
					if (seen.input !== written) replaced = seen.input;
				}), event, true);
				if (replaced !== written) event.input = replaced;
			},
			after: event => run(handlers.after, event),
			context: event => run(handlers.context, event),
		},
		eventTypes: () => [...new Set(handlers.events.flatMap(entry => entry.types))],
		dispatchEvent(event) {
			const sessionID: unknown = (event.data as { sessionID?: unknown } | undefined)?.sessionID;
			if (typeof sessionID !== "string" || !sessionID) return;
			const matching = handlers.events.filter(entry => entry.types.includes(event.type)).map(entry => entry.handler);
			const handled = (queues.get(sessionID) ?? Promise.resolve()).then(async () => {
				if (abandoned) return;
				let role: Role;
				try { role = await knownRole(sessionID); } catch (error) { debug(error); return; }
				// A handler list already running stops before its next handler once the deadline has passed; a handler's own calls are not interrupted.
				await run(matching.map(handler => async (e: SessionEvent) => { if (!abandoned) await handler(e, role); }), event as unknown as SessionEvent);
			});
			queues.set(sessionID, handled);
			void handled.then(() => { if (queues.get(sessionID) === handled) queues.delete(sessionID); });
		},
		async eventsHandled() {
			while (queues.size) await Promise.all(queues.values());
		},
		async idle(ms) {
			await registry.eventsHandled();
			await Promise.all([...leads.values()].map(lead => lead.core.tools.idle(ms)));
		},
		resumeSaved() {
			resuming = (async () => {
				const expired = Date.now() - SESSION_KEEP_DAYS * 86_400_000, old: string[] = [];
				await Promise.all((await storage.leads()).map(async ({ id, entries }) => {
					// A record kept only for a resume owes nothing: OpenCode is not asked about it, and it goes once it is old.
					const at = await storage.endedAt(id);
					if (at === undefined || await storage.ended(id)) await resumeOne(id, entries);
					else if (at < expired) old.push(id);
				}).map(one => one.catch(debug)));
				for (const id of old.slice(0, SWEEP_LIMIT)) if (!leads.has(id)) await storage.clear(id).catch(debug);
			})().catch(debug);
		},
		abandon() { abandoned = true; },
		// Runs once: a cleanup that ran out of time starts it again to have the leads finish in the background.
		suspendAll() {
			return suspending ??= (async () => {
				stopped = true;
				await waitAtMost(resuming, LIMITS.resumeWaitMs, debug, nodePlatform);
				await Promise.all([...leads.values()].map(lead => lead.suspend().catch(debug)));
			})();
		},
	};
	return registry;
}
