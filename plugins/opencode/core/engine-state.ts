// Generated from core/engine-state.ts; edit there.
// What the engine remembers, in three parts that live and die on their own terms:
//  - `SessionState`: what one bind of the session holds. `bind` resets it in place, so a field added here starts fresh with each bind.
//  - `Memory`: what the session itself remembers across its binds (a `/tree`, a branch switch); a different main session starts it afresh.
//  - `ShellMemory`: the refs the lead's shell touched. A rebind keeps it, and so does a fork of the session in the same process.
import type { TimedClaim } from "./issue-guard";
import { createLeadNotices, type LeadNotices } from "./lead-notices";
import { KataError, type Job } from "./kata-cli";
import type { Binding, KataIssue, Plan, Task } from "./model";
import { nativeMemory, type NativeMemory } from "./native-mirror";
import { createSeen, type Seen } from "./seen";
import type { Outage } from "./session-status";
import { confirmationRequiredNeutralLine, type TodoNotice } from "./wording";

// A shell `kata claim` the lead ran: `workspace` is the folder it resolved in (undefined when unknown), `proven` whether the plugin read it as able to set
// the parent, `hadPlan` whether the plan had already had a task or ticket item when it ran, and `outcome` what its adoption found once it ran: the
// plan had a parent it keeps, or the issue could not be adopted (`reason`). `failed`: the command failed, so it is kept for a delegate's adoption only and never told.
// What keeps a plan from moving to a claimed issue (`why`, and `next`: what ends it), and whether its parent is closed.
export type Kept = { why?: string; next?: string; closed?: true };
export type ClaimNote = { ref: string; workspace?: string; proven: boolean; failed?: true; hadPlan: boolean; told?: true; qualifying?: true; /** The command's own word for a ref taken from Kata's answer. */ word?: string; /** A `next --claim` whose issue Kata has not shown as this actor's. */ unchecked?: true; outage?: true; outcome?: "kept" | "refused"; reason?: string;
	// The claim's own step is still deciding whether the plan moves; `kept` what it found keeping the plan.
	deciding?: true; kept?: Kept };

// The Kata step of a bind that Kata refused (see `bind`): run again by `retryKata`.
export type PendingKata = { run: (job: Job) => Promise<void> };

export type SessionState = {
	// Whether the last bind ended; `planRead`: whether that bind read the plan from Kata (false while it runs and when it ended with Kata unreachable).
	bound: boolean;
	planRead: boolean;
	// Whether the bind restored the saved snapshot and parent: until it did, a save writes no snapshot.
	restored: boolean;
	// The restored plan (parent and tasks) while the bind's Kata step has not set it, so a save in that time keeps it.
	held?: Plan;
	// Whether the bind's Kata step finished: the plan parent is the one the lead's plan holds. A report on the plan parent waits for it.
	settled: boolean;
	// Set while Kata refused or failed the bind's step; the lead runs on `held` meanwhile.
	pending?: PendingKata;
	// Set while the held step failed on a hub outage: the earliest time `retryKata` runs it again unforced, and the delay that set it (doubled by the next such failure, up to a cap).
	hubOutage?: { retryAfter: number; delay: number };
	boundAgent?: string;
	sessionTeammate?: string;
	// The teammate a main session with no `KATA_TEAMMATE` writes as, fixed at its bind (see `bind`) and saved in its snapshot; a delegate has `sessionTeammate` instead.
	leadTeammate?: string;
	assignedRef?: string;
	assignedBinding?: Binding;
	// The assigned issue's title, read once per ref for the own-issue refusal.
	assignedTitle?: { ref: string; title: string };
	requestedRef?: string;
	// The Kata project the session's folder resolves to, read at bind only while KATA_REF is a short id (see `explicitParent`).
	cwdProject?: string;
	plan: Plan;
	// Items that name an existing ticket. They live in the session's snapshot, not in Kata: the ticket can sit under any parent or
	// project, and several items may name one ticket.
	named: Task[];
	stamp: number;
	// Refs the plan's parent was rehomed from: they still name it.
	aliases: Set<string>;
	// An automatic parent a person deleted: todo results say so until a new plan starts. Saved in the session snapshot.
	deletedParent?: string;
	// unknown: not probed; workspace: the cwd has its own project; unbound: Kata is up but the cwd is unregistered; bound: a parent is set or an ended one was left; down: Kata unusable.
	scope: "unknown" | "workspace" | "unbound" | "bound" | "down";
	refusal?: Record<string, unknown>;
	outage: string;
	outageKind?: Outage;
	lastSnapshot?: string;
	// The record each of the lead's finished entries on the branch holds, by delegate (see `persist`). Read from the branch at each bind.
	finished: Map<string, string>;
	// This session and the sessions it was forked from: plan tasks any of them started are this session's own. Saved in the snapshot.
	ownSessions: string[];
	// Tickets of the plan's items that need no more reads this session: seen closed and tidied, or seen open once none of their items is open. A new item for the ticket removes it.
	tidied: Set<string>;
	native: NativeMemory;
};

export const newState = (workspace: string): SessionState => ({
	bound: false, planRead: false, restored: false, held: undefined, settled: false, pending: undefined, hubOutage: undefined, boundAgent: undefined, sessionTeammate: undefined, leadTeammate: undefined, assignedRef: undefined, assignedBinding: undefined, assignedTitle: undefined, requestedRef: undefined,
	plan: { tasks: [], workspace }, named: [], stamp: 0, aliases: new Set(), deletedParent: undefined, scope: "unknown", refusal: undefined, outage: "", outageKind: undefined,
	lastSnapshot: undefined, finished: new Map(), ownSessions: [], tidied: new Set(), native: nativeMemory(undefined),
});

export type Memory = {
	// The name part of the session inbox address derived for this session (see `SessionInboxEngine.derivedName`).
	inboxName?: string;
	// The mirror's warnings already shown (see `report`).
	notices: Set<string>;
	// The ref of the closed automatic parent the session started on and did not bind: the next work that creates a child issue starts a new one.
	endedParent?: string;
	// What todo results still owe the model about Kata (see `todoNoticeLine`).
	todoNotices: TodoNotice[];
	// Refs whose unfinished close a result already told of: not told again, and not waited on, until the mirror closes them.
	toldWaiting: Set<string>;
	// The ticket items a result already said the mirror left out of Kata, by ref and text.
	toldUnresolved: Set<string>;
	// Whether the line saying the plugin closes the automatic parent was given for the plan's current stretch with no open task.
	autoParentTold: boolean;
	// A parent the plugin did not make (see `namedParentNotices`): the one whose owner a result has checked, and whether the line saying it is
	// the agent's to close was given for the plan's current stretch with no open task.
	ownerChecked?: string;
	namedParentTold: boolean;
	// Issues the lead's shell `kata claim` named that may not be the plan parent, until a todo result says so.
	claimNotes: Map<string, ClaimNote>;
	// Keyed by `toldKey`: a claim is told once per outcome, so a refusal that follows an outage line is told too.
	toldClaims: Set<string>;
	// Qualified refs the lead was told to claim (its Kata page assigned them to it): the claim is the lead's own work, never the plan parent, whatever the plan holds. Memory only, like `claimNotes`.
	// Saved in the snapshot for a resumed lead, as `unqualified` is: a host that runs one process per hook needs it in the hook that claims.
	hinted: Set<string>;
	// Pending phase link entries a read showed done (see `doneEntries`), which no write holds: saved in the snapshot.
	linkNotes: Set<string>;
	// Phase link writes Kata refused: not tried again by this process. Never saved, as the reason may pass.
	linkRefused: Set<string>;
	// Bare ids the plan keeps its parent against whose qualifying pin had not answered when the process that claimed them stopped waiting, by `folder\0id`. Saved in the snapshot: a later process pins them again and tells the claim.
	unqualified: Map<string, SavedClaim>;
	// The record of each key of `unqualified` whose claim step is queued or running in this process: the step finishes its own record, and a hook's keep leaves it alone. Never saved.
	stepping: Map<string, SavedClaim>;
	// Refs the agent claimed with `--ttl` whose expiry stands, and those the plugin removed it from, until `keptClaim` tells it. Memory only.
	ttlClaims: Set<string>;
	unexpired: Set<string>;
	// The claim result's line about the plan's move, until `keptClaim` or a todo result takes it; saved, so it outlives the hook that made the move.
	moved?: string;
	// The timed claims the session takes on, by ref, under `KATA_KEEP_CLAIM_EXPIRY`. Saved in the snapshot; a fork takes them too.
	timed: Map<string, TimedClaim>;
	// The owed closes a lapse dropped, so that a saved list restored later (`/tree`) does not bring one back. Memory only.
	droppedCloses: Set<string>;
	// The session has planned: its plan has held a task or ticket item (open, closed or since removed). Saved in the snapshot, so a resume or a fork keeps it.
	planned: boolean;
	// Project names listed before this process that only Kata's list can tell from prose (see `asksList`). Saved in the snapshot.
	names: Set<string>;
	// The lead notice channel (see `./lead-notices`): lines queued for the lead's next todo result, and the keys already told. Saved in the snapshot.
	lead: LeadNotices;
	// The newest Kata event id read for the lead's verdicts (see `./verdicts`); undefined until its first delegate began. Saved in the snapshot.
	verdictCursor?: number;
	// The waiting tasks the last session start asked `gh` about, in order, when it did not reach all of them. Saved in the snapshot.
	swept?: string[];
	// Plan items made since the last result whose text cites a ticket: the next result tells them in one line.
	cited: Map<string, { item: string; cited: string; ref: string }>;
	// Ticket items whose done the mirror flagged, and the item keys a result already told as `ticket-done`; whether the plugin last read a ticket as closed.
	flagged: Set<string>;
	toldDone: Set<string>;
	ticketClosed: Map<string, boolean>;
	// The contents the model's current `todo done` call completes, set by the refusal check and taken by the result of the same call.
	callDone: Set<string>;
	// The plain tasks open at the end of the last mirror pass.
	plainOpen?: Set<string>;
	// How many tasks and tickets this session closed (the audit of an automatic parent runs after a todo op that closed one), and how many
	// block, drop and rm calls it ran with the value when each deferred done was told: the retry of a done starts the next task only if it is unchanged.
	closes: number;
	stopOps: number;
	deferredDone: Map<string, number>;
	// The phases of the list a mirrored host last sent, in its order.
	listPhases?: string[];
};

export const newMemory = (): Memory => ({
	notices: new Set(), todoNotices: [], toldWaiting: new Set(), toldUnresolved: new Set(), autoParentTold: false, namedParentTold: false, claimNotes: new Map(), toldClaims: new Set(), hinted: new Set(), linkNotes: new Set(), linkRefused: new Set(), ttlClaims: new Set(), unexpired: new Set(), timed: new Map(), droppedCloses: new Set(), unqualified: new Map(), stepping: new Map(),
	planned: false, names: new Set(), lead: createLeadNotices(), cited: new Map(), flagged: new Set(), toldDone: new Set(), ticketClosed: new Map(), callDone: new Set(),
	closes: 0, stopOps: 0, deferredDone: new Map(),
});

export type ShellMemory = {
	// Refs this session claimed in its shell or named with `/todo ref`: its work, though the plan may never hold them. Listed by `/kata status`; read by `tools.refGuard`.
	claimed: Set<string>;
	// Refs it only looked at (learned from its kata calls and output): read by `tools.refGuard` and the refs a delegate's host asks for, never listed as its work.
	learned: Set<string>;
	learnedProjects: Set<string>;
	// The passing tests and commits the lead's shell ran, and where each task's window opened (see `./seen`).
	seen: Seen;
};

export const newShell = (): ShellMemory => ({ claimed: new Set(), learned: new Set(), learnedProjects: new Set(), seen: createSeen() });

// What one todo call tallies as it runs, for its result: the tickets it plans as items (an item citing one is no cite), and the plan tasks it closed or
// deferred as wontfix (a drop or rm that did, says what else a close can cite).
// `reasonInTask`: `task` is `/todo block`'s argument, with the reason still in it.
// `lines`: `Kata:` lines this call's own result carries.
export type Call = { /** A dropped or removed ticket item's ticket as written, when the plugin set its `todo.status`. */ settled?: KataIssue; tickets: string[]; wontfixClosed: number; wontfixDeferred: number; lines: string[]; reasonInTask?: boolean; user?: boolean };
export const newCall = (): Call => ({ tickets: [], wontfixClosed: 0, wontfixDeferred: 0, lines: [] });

// A close Kata deferred (its throttle) or the plugin holds: the call that made it is no failure, and the plugin closes the item later.
export class ClosePending extends Error {}
// Kata's confirmation_required refusal of a close. Its message is the neutral line a retry or a sweep shows; the surface that knows who asked (a todo call) words it for them from `ref`.
export class ConfirmationRequired extends KataError {
	// `note`: what a failed close kept, appended to the line whoever it is worded for, after its closing full stop (the note opens with its own).
	constructor(readonly ref: string, info: KataError["info"], readonly note = "") { super((note ? confirmationRequiredNeutralLine(ref).replace(/\.+$/, "") : confirmationRequiredNeutralLine(ref)) + note, info); }
}
// A done held because the item's open children are agents' child issues: `closeParked` tells it apart from Kata's throttle.
export class ChildrenHeld extends ClosePending {}

// A saved claim of a bare id (see `Memory.unqualified`); `tries` counts the hooks that asked Kata for it (a pin, or a keep with time to run) and failed, `hinted` marks a ticket the lead was told to claim.
export type SavedClaim = { ref: string; workspace: string; tries?: number; hinted?: true; ttl?: true };

// What `kata list --limit 1`, the one question the engine asks to learn whether Kata answers and whether a folder has a project, came to.
export type Asked = { kind: "ok" } | { kind: "unbound"; refusal: Record<string, unknown> } | { kind: "down"; error: unknown } | { kind: "other"; error: unknown };

export const toldKey = (ref: string, why: string): string => `${why}\0${ref}`;
