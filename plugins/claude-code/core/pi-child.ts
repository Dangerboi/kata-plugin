// Generated from core/pi-child.ts; edit there.
import { Refusal, teammateFor, TEAMMATE, type DelegateEvent, type DelegateStore, type Delegates, type Refused, type Reservation } from "./delegates";
import { isUnusable, NO_JOB, type Job, type Kata } from "./kata-cli";
import { LIMITS } from "./limits";
import { archiveId, NAMELESS_PLAN_TITLE, slug, type Binding, type KataIssue } from "./model";
import type { CoreEnvName, Platform } from "./platform";

export type ChildParent = { sessionId: string; ref?: string; workspace: string; label?: string; teammate: string;
	// The lead's session inbox (`<actor>/<name>`) when it has one: where a hand-back's notice goes.
	inbox?: string;
	// The teammate of the child that re-exported the lead's marker.
	via?: string };

const CHILD_NAME_LIMIT = 40;
// A pi child's name: the session name it was started with (`pi --name`), else the task or ticket it was matched to, else
// the end of its session id. Short enough to read in a comment heading.
function childName(sessionName: string | undefined, reserved: Reservation | undefined, id: string): string {
	const short = (text: string | undefined) => text?.slice(0, CHILD_NAME_LIMIT).replace(/[-._\s]+$/, "") || undefined;
	return short(sessionName?.trim()) ?? short(slug(reserved?.title)) ?? `pi-${id.replace(/[^a-z0-9]/gi, "").slice(-6).toLowerCase()}`;
}

interface PiChildDeps {
	namespace: string;
	platform: Pick<Platform, "env">;
	delegateStore: DelegateStore;
	delegates: Pick<Delegates, "apply" | "check">;
	kata: Pick<Kata, "pin" | "run" | "show">;
	setting(name: CoreEnvName): string | undefined;
	sessionName(): string | undefined;
	sid(ctx: any): string | undefined;
	currentId(): string | undefined;
	serial<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	bounded<T>(promise: Promise<T>, ms?: number): Promise<T | undefined>;
	probe(job: Job, cwd: string): Promise<boolean>;
	bind(job: Job, ctx: any): Promise<void>;
	actor(job: Job, cwd: string, ref?: string): Promise<string>;
	automaticParentOf(job: Job, id: string, cwd: string): Promise<Binding | undefined>;
	destination(job: Job, cwd: string): Promise<{ project?: string; label?: string }>;
	createAutomaticParent(job: Job, sessionId: string, title: string, where: { project?: string; label?: string }, workspace: string, teammate?: string, body?: string, delegated?: boolean): Promise<{ ref: string; issue: KataIssue }>;
	markAutomaticParent(job: Job, ref: string, cwd: string, decision: KataIssue, attention: boolean): Promise<void>;
	debug(error: unknown): void;
}

export function createPiChild(deps: PiChildDeps) {
	const { delegates, kata, platform } = deps;

	// A pi child that starts before its lead planned (a session-start extension can spawn it) finds the lead's automatic parent, or
	// makes it in the lead's name. It establishes the parent's identity only: the lead's work.* is never the child's to write.
	async function establishParent(parent: ChildParent): Promise<void> {
		const job = NO_JOB, workspace = parent.workspace;
		await deps.serial(async job => { await deps.probe(job, workspace); });
		const found = await deps.automaticParentOf(job, parent.sessionId, workspace);
		if (found) { parent.ref = found.parent; return; }
		const where = await deps.destination(job, workspace);
		parent.label ??= where.label;
		const created = await deps.createAutomaticParent(job, parent.sessionId, NAMELESS_PLAN_TITLE, where, workspace, parent.teammate, undefined, true);
		parent.ref = created.ref;
		if (!created.issue.owner) await kata.run(job, ["claim", created.ref, "--if-unowned", "--teammate", parent.teammate], workspace);
		await deps.markAutomaticParent(job, created.ref, workspace, (await kata.show(job, created.ref, workspace)).issue, false);
	}

	// Both ways a child joins end the same way: its teammate and inbox address go to every later Kata call (bash included), the
	// lead's record of it is applied, and its own session binds.
	async function start(ctx: any, teammate: string, actorAt: { cwd: string; ref?: string }, started: Extract<DelegateEvent, { type: "started" }>): Promise<void> {
		platform.env.set("KATA_TEAMMATE", teammate);
		platform.env.set("KATA_INBOX_USER", `${await deps.actor(NO_JOB, actorAt.cwd, actorAt.ref)}/${teammate}`);
		await delegates.apply(started, NO_JOB);
		if (deps.currentId() !== deps.sid(ctx)) await deps.bounded(deps.serial(job => deps.bind(job, ctx)), LIMITS.delegateBindMs);
	}

	// A pi child joins the session that started it: its identity, its parent (found or created in the lead's name) and its assignment.
	// Fills in `parent.ref` and `parent.label`, and sets KATA_TEAMMATE and KATA_INBOX_USER for every later Kata call, bash included.
	async function join(ctx: any, parent: ChildParent, prompt: string): Promise<void> {
		const job = NO_JOB;
		const known = deps.delegateStore.of(ctx);
		if (known) {
			// The child runs again as the delegate its session saved: on what that record holds, or anew when it holds nothing.
			await start(ctx, known.teammate, { cwd: known.binding?.workspace ?? parent.workspace, ref: known.ref ?? parent.ref }, { type: "started", id: known.id, sessionId: known.sessionId, leadSessionId: known.leadSessionId, leadTeammate: known.leadTeammate, leadInbox: known.leadInbox, teammate: known.teammate, text: prompt,
				name: known.name, parent: known.parent, workspace: known.workspace, parentLabel: known.parentLabel, refused: known.refused });
			return;
		}
		const id = deps.sid(ctx);
		if (!id) throw new Error("Pi child needs a real session identity before tracking work.");
		if (!parent.ref) await establishParent(parent);
		if (!parent.ref) throw new Error("Pi child parent identity is unavailable.");
		// The lead may have moved the parent since it exported its marker: the child's issue goes where the parent lives now.
		const binding: Binding = { parent: await kata.pin(job, parent.ref, parent.workspace), workspace: parent.workspace, sessionId: parent.sessionId, auto: false, label: parent.label };
		// Keep a teammate the lead chose for this child; otherwise derive a distinct one from its name, known once it is matched.
		const chosen = deps.setting("KATA_TEAMMATE") || "";
		const kept = chosen && chosen !== parent.teammate && chosen !== parent.via && TEAMMATE.test(chosen) ? chosen : undefined;
		const salt = `${parent.teammate || deps.namespace}:${parent.sessionId}:${id}`;
		// Matching reads which issues already carry this child's teammate: none yet, so any unused value matches the same.
		const delegateScope = { parent: binding.parent, workspace: binding.workspace, label: binding.label, leadTeammate: parent.teammate, teammate: kept ?? teammateFor(salt), leadSession: parent.sessionId };
		// A prompt the assignment rules refuse is untracked and its run is not recorded on the plan parent: its report goes on the tickets or plan items it
		// named, when it named several, and nowhere for a conflict (a taken or held task). A check Kata could not run decides
		// nothing: the child starts undecided and its next use decides it. Any other failure leaves it untracked.
		let reserved: Reservation | undefined, untracked = false, refused: Refused | undefined;
		try { reserved = (await delegates.check([prompt], id, delegateScope, NO_JOB))[0]; }
		catch (error) { deps.debug(error); if (error instanceof Refusal) refused = { targets: error.targets }; else if (!isUnusable(error)) untracked = true; }
		const name = childName(deps.sessionName(), reserved, id);
		const teammate = kept ?? teammateFor(name, salt);
		await start(ctx, teammate, { cwd: binding.workspace, ref: binding.parent }, { type: "started", id, sessionId: id, archiveId: archiveId(deps.namespace, id), leadSessionId: parent.sessionId, leadTeammate: parent.teammate, leadInbox: parent.inbox, teammate, text: prompt,
			name, description: prompt.split("\n").find(l => l.trim())?.trim(), parent: binding.parent, workspace: binding.workspace, parentLabel: binding.label, call: id, untracked, refused });
	}

	return { join };
}
