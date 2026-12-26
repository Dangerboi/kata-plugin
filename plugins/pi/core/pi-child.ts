// Generated from core/pi-child.ts; edit there.
import { teammateFor, TEAMMATE } from "./delegates";
import { Refusal, refusedOf, type Reservation } from "./spawn-match";
import { carried, FINAL, type DelegateRecord, type Entry, type RawEnd, type Refused, type SavedDelegate, type StoredDelegate } from "./delegate-record";
import { sessionIdOf, type HostContext } from "./host-types";
import { isUnusable } from "./kata-cli";
import { archiveId } from "./settings";
import type { ChildLead, KataCore } from "./core-api";
import { clip, slug, type Binding } from "./model";

export type ChildParent = { sessionId: string; ref?: string; workspace: string; label?: string; teammate: string;
	sessionName?: string;
	// The lead's session inbox (`<actor>/<name>`) when it has one: where a hand-back's notice goes.
	inbox?: string;
	// The lead's teammate is its host default, not one the user set.
	implicit?: boolean;
	// The teammate of the child that re-exported the lead's marker.
	via?: string };

const CHILD_NAME_LIMIT = 40;
function childName(sessionName: string | undefined, reserved: Reservation | undefined, id: string): string {
	const short = (text: string | undefined) => clip(text ?? "", CHILD_NAME_LIMIT).replace(/[-._\s]+$/, "") || undefined;
	return short(sessionName?.trim()) ?? short(slug(reserved?.title)) ?? `pi-${id.replace(/[^a-z0-9]/gi, "").slice(-6).toLowerCase()}`;
}

// What a join decided: the child's identity, to set for every later Kata call (bash included) before `begin` runs; `parent`, when the join had to
// find or make the lead's automatic parent, to keep on the lead's marker; and `begin`, which applies the lead's record of the child and binds its session.
type Joined = { teammate: string; inbox: string; parent?: { ref: string; label?: string }; begin(): Promise<void> };

// A child's end as it saves it for its lead, which records it through the delegates' `restore`.
export type ChildEnd = { record: SavedDelegate; end: RawEnd };
export const childEnd = (record: StoredDelegate, report: string | undefined, end: string): ChildEnd => {
	return { record: carried(record), end: { id: record.id, end, outcome: "ended", ...(report ? { report } : {}) } };
};
// The id of the end whose answer the record still holds unsettled: a child that quits again with no prompt is at that same end. None when
// the text has no id of its own (a reload reported it), as a file of the record's `end` may hold another.
export const unsettledEnd = (record: StoredDelegate) => { const r = record as DelegateRecord; return r.exited && !FINAL.has(r.state) ? r.reportEnd ?? (r.report ? undefined : r.end) : undefined; };
// Whether the record is settled with that very end.
export const endRecorded = (record: StoredDelegate, end: string) => { const r = record as DelegateRecord; return FINAL.has(r.state) && r.end === end; };
// Whether the answer of the run that ended as `end` is no longer the lead's to post from its file: `refused` carries it to the lead, or
// Kata took it and no entry of it is still owed (one answer can go on several issues).
export const endDealtWith = (record: StoredDelegate, end: string, refused: readonly Entry[]) => {
	const r = record as DelegateRecord;
	return refused.some(e => e.end === end) || !!r.landed?.includes(end) && !r.earlier?.some(e => e.end === end);
};
// What tells the lead of the answers Kata refused in the child's process: the child's record with them, under the session that reads it.
export const refusedEnd = (record: StoredDelegate, leadSessionId: string, refused: Entry[], end: string): ChildEnd =>
	({ record: { ...carried(record), leadSessionId, earlier: refused }, end: { id: record.id, end, outcome: "ended", recorded: true } });

interface PiChildDeps {
	namespace: string;
	core: Pick<KataCore, "child"> & { delegates: Pick<KataCore["delegates"], "agentOf" | "apply" | "check" | "resume"> };
	sessionName(): string | undefined;
	// The teammate the lead chose for this child, as the environment holds it, if any.
	chosenTeammate(): string | undefined;
	debug(error: unknown): void;
}

export function createPiChild(deps: PiChildDeps) {
	const { core } = deps;

	async function join(ctx: HostContext, parent: ChildParent, prompt: string): Promise<Joined> {
		const known = core.delegates.agentOf(ctx);
		if (known) {
			const inbox = await core.child.inbox(known.teammate, known.binding?.workspace ?? parent.workspace, known.ref ?? parent.ref);
			return { teammate: known.teammate, inbox, begin: async () => { await core.delegates.resume(known.id, prompt); await core.child.bind(ctx); } };
		}
		const id = sessionIdOf(ctx);
		if (!id) throw new Error("Pi child needs a real session identity before tracking work.");
		const lead: ChildLead = { sessionId: parent.sessionId, workspace: parent.workspace, teammate: parent.teammate, label: parent.label, sessionName: parent.sessionName };
		const made = parent.ref ? undefined : await core.child.parent(lead);
		const ref = parent.ref ?? made?.ref;
		if (!ref) throw new Error("Pi child parent identity is unavailable.");
		const label = parent.label ?? made?.label;
		// The lead may have moved the parent since it exported its marker: the child's issue goes where the parent lives now.
		const binding: Binding = { parent: await core.child.pin(ref, parent.workspace), workspace: parent.workspace, sessionId: parent.sessionId, auto: false, label };
		const chosen = deps.chosenTeammate() || "";
		const kept = chosen && chosen !== parent.teammate && chosen !== parent.via && TEAMMATE.test(chosen) ? chosen : undefined;
		const salt = `${parent.teammate || deps.namespace}:${parent.sessionId}:${id}`;
		// A check Kata could not run decides nothing: the child starts undecided and its next use decides it.
		let reserved: Reservation | undefined, untracked = false, refused: Refused | undefined;
		try { reserved = (await core.delegates.check([prompt], id, { parent: binding.parent, workspace: binding.workspace, label: binding.label, leadTeammate: parent.teammate, leadImplicit: parent.implicit, leadSession: parent.sessionId }))[0]; }
		catch (error) { deps.debug(error); if (error instanceof Refusal) { refused = refusedOf(error); untracked = !refused; } else if (!isUnusable(error)) untracked = true; }
		const name = childName(deps.sessionName(), reserved, id);
		const teammate = kept ?? teammateFor(name, salt);
		const inbox = await core.child.inbox(teammate, binding.workspace, binding.parent);
		const started = { type: "started" as const, id, sessionId: id, archiveId: archiveId(deps.namespace, id), leadSessionId: parent.sessionId, leadTeammate: parent.teammate, ...(parent.implicit ? { leadImplicit: true as const } : {}), leadInbox: parent.inbox, teammate, text: prompt,
			name, description: prompt.split("\n").find(l => l.trim())?.trim(), parent: binding.parent, workspace: binding.workspace, parentLabel: binding.label, call: id, untracked, refused };
		return { teammate, inbox, parent: made && { ref: made.ref, label }, begin: async () => { await core.delegates.apply(started); await core.child.bind(ctx); } };
	}

	// The record of a child that never joined: it worked no item of its own, so only its report is left to keep.
	function unjoined(ctx: HostContext, parent: ChildParent): StoredDelegate | undefined {
		const id = sessionIdOf(ctx);
		if (!id) return undefined;
		const name = childName(deps.sessionName(), undefined, id);
		const record = { id, sessionId: id, leadSessionId: parent.sessionId, leadTeammate: parent.teammate, teammate: teammateFor(name, `${parent.teammate || deps.namespace}:${parent.sessionId}:${id}`),
			name, text: "", state: "untracked", parent: parent.ref, workspace: parent.workspace, parentLabel: parent.label } satisfies DelegateRecord;
		return record;
	}

	return { join, unjoined };
}
