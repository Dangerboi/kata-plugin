// Generated from core/held-close.ts; edit there.
import type { Job } from "./kata-cli";
import { renameRefs, delegateKeys, digest, editedSince, META, teammateOf, type KataIssue, type KataShow } from "./model";
import { qualifiedRef } from "./refs";
import { closeDroppedLine, heldStuckNote } from "./wording";
import type { RunEngine } from "./core-api";

// Held closes: a plain task's done close that Kata refused (or that the plugin knew it would refuse) while the item still has open children
// is kept here and retried whole once they close.
// Settlement retries the closes and arms the timer; the engine holds the lead's own closes and the Workflow runs their agents'; delegates only cancel and rebase them.

// What a held close stands on: the item's work status and teammate in Kata, and the identity of the last agent that took it up (its name, and the Workflow run and place
// it has, joined by NUL). A block, a restart, another agent taking the item up, or any other write that moves one of them means the item is no longer the finished one the close was made for.
// `content`: the item's `content_revision`, where Kata has one: an edit of its title or body asks for new evidence.
export type HeldMark = { status: string; teammate: string; agent: string; content?: number };
export const LEAD = "lead";
// `args`: the close as it was written (`close <ref> --done --message …`) without the revision guard and the idempotency key, and its retry sends it whole.
// `holder`: whose close it is, a delegate record's id or `LEAD`: only that holder's own exit hands the item back quietly, and any other agent taking the item up drops the hold.
// `run`: the Workflow run of the holder; a child issue that carries it in Kata is the run's own.
// `teammate`: the teammate of the agent whose own close this is, which the close is recorded under; absent, it is the plugin's or the lead's.
// `cleared`: the attention (and message) the first attempt cleared from the item just before its close and a retry may clear again; see `clearedBy` in kata-core.ts.
export type Cleared = { attention?: string; message?: string };
// `open`: the item's open children as the last review of the hold read them.
export type HeldClose = { key: string; args: string[]; holder: string; teammate?: string; run?: string; mark: HeldMark; cwd: string; cleared?: Cleared; failures?: number; open?: string[] };

type HeldReview =
	| { kind: "gone" }
	| { kind: "wait" }
	| { kind: "dropped"; reason: string }
	| { kind: "stuck"; others: string[] }
	| { kind: "ready" };

interface HeldDeps {
	namespace: string;
	// A close is held, or held anew.
	asked?(ref: string, close: HeldClose): void;
	// The host's run plug-in, when it has one: its issues made for agents that share an item, and the identity keys it adds to the agent's name.
	workflow?: Pick<RunEngine, "isChild" | "identityKeys">;
	// Whether an agent holds `ref` again: its own held close waits for it to hand the item back.
	agentHolds(ref: string): boolean;
	// Labels the item needs-review and comments why.
	flag(job: Job, ref: string, cwd: string, key: string, body: string): Promise<void>;
	// Tells the lead the line each time it is called.
	tell(key: string, line: string): void;
}

// The open children of `ref` in `view`, qualified as `ref` is.
export const openChildren = (view: KataShow, ref: string): string[] => (view.children ?? []).filter(c => c.status !== "closed").map(c => qualifiedRef(c, ref));

const GUARDS = new Set(["--if-match", "--idempotency-key"]);

export interface HeldCloses {
	// The metadata keys that name the agent that last took an item up, in the order its mark joins them: the agent's name, then the run plug-in's.
	readonly identityKeys: readonly string[];
	// The mark's agent part, from the values of the agent's identity keys; a key it gives no value for is unset. The order is `identityKeys`', whatever the order of `identity`.
	identityMark(identity: Iterable<readonly [string, string | undefined]>): string;
	markOf(issue: KataIssue): HeldMark;
	// The open children of `ref` that no agent of `run` closes.
	stranded(view: KataShow, ref: string, run: string | undefined): string[];
	hold(ref: string, cwd: string, request: { args: string[]; holder: string; teammate?: string; run?: string; mark: HeldMark; cleared?: Cleared }): void;
	has(ref: string): boolean;
	heldBy(ref: string): string | undefined;
	openAt(ref: string): readonly string[] | undefined;
	entries(): [string, HeldClose][];
	cancel(ref: string): boolean;
	// A project was renamed in Kata: the held closes follow their refs.
	rename(moved: (ref: string) => string): void;
	// Cancels the hold because its item changed (`reason` says how) and tells the lead; false when `ref` had none.
	drop(ref: string, reason: string): boolean;
	// The holder handed the item back itself: the hold now stands on the status and teammate that hand back wrote (the identity of the agent that took it up stays what it was).
	rebase(ref: string, written: { status?: string; teammate?: string }): void;
	review(view: KataShow, ref: string, held: HeldClose): HeldReview;
	stuck(job: Job, ref: string, cwd: string, others: readonly string[], holder: string): Promise<void>;
	restore(saved: readonly [string, HeldClose][] | undefined): void;
}

export function createHeldCloses(deps: HeldDeps): HeldCloses {
	const { namespace } = deps;
	const holds = new Map<string, HeldClose>();
	const runKeys = delegateKeys(namespace), runKey = runKeys.run;
	const identityKeys = [runKeys.name, ...deps.workflow?.identityKeys(namespace) ?? []];
	const identityMark = (identity: Iterable<readonly [string, string | undefined]>) => {
		const values = new Map(identity);
		return identityKeys.map(key => values.get(key) ?? "").join("\u0000");
	};
	const markOf = (issue: KataIssue): HeldMark => ({ status: String(issue.metadata?.[META.status] ?? ""), teammate: teammateOf(issue), agent: identityMark(identityKeys.map(key => { const value = issue.metadata?.[key]; return [key, value === undefined ? undefined : String(value)] as const; })), ...(issue.content_revision === undefined ? {} : { content: issue.content_revision }) });
	function changed(issue: KataIssue, mark: HeldMark): string | undefined {
		const now = markOf(issue);
		if (now.agent !== mark.agent) return "another agent took the item up";
		if (editedSince(issue, mark.content)) return "its title or body changed";
		if (now.status !== mark.status) return `its status is now ${now.status || "unset"} in Kata, not ${mark.status || "unset"}`;
		if (now.teammate !== mark.teammate) return "its teammate changed in Kata";
		return undefined;
	}

	const stranded = (view: KataShow, ref: string, run: string | undefined) => (view.children ?? [])
		.filter(c => c.status !== "closed" && !(run !== undefined && c.metadata?.[runKey] === run) && !deps.workflow?.isChild(qualifiedRef(c, ref))).map(c => qualifiedRef(c, ref));

	return {
		identityKeys,
		identityMark,
		markOf,
		stranded,
		hold(ref: string, cwd: string, request: { args: string[]; holder: string; teammate?: string; run?: string; mark: HeldMark; cleared?: Cleared }): void {
			const args: string[] = [];
			for (let i = 0; i < request.args.length; i++) { if (GUARDS.has(request.args[i]!)) i++; else args.push(request.args[i]!); }
			const close: HeldClose = { key: `${namespace}-close-held:${digest(ref, ...args)}`, args, holder: request.holder, ...(request.teammate ? { teammate: request.teammate } : {}), ...(request.run === undefined ? {} : { run: request.run }), mark: request.mark, cwd, ...(request.cleared ? { cleared: request.cleared } : {}) };
			holds.set(ref, close);
			deps.asked?.(ref, close);
		},
		has: (ref: string) => holds.has(ref),
		heldBy: (ref: string) => holds.get(ref)?.holder,
		openAt: (ref: string) => holds.get(ref)?.open,
		entries: () => [...holds.entries()],
		cancel: (ref: string) => holds.delete(ref),
		rename(moved) {
			const entries = [...holds];
			holds.clear();
			for (const [ref, held] of entries) holds.set(moved(ref), renameRefs(held, moved));
		},
		drop(ref: string, reason: string): boolean {
			if (!holds.delete(ref)) return false;
			deps.tell(`close-dropped:${ref}`, closeDroppedLine(ref, reason));
			return true;
		},
		rebase(ref: string, written: { status?: string; teammate?: string }): void {
			const held = holds.get(ref);
			if (held) held.mark = { ...held.mark, ...written };
		},
		review(view: KataShow, ref: string, held: HeldClose): HeldReview {
			if (view.issue.status !== "open") return { kind: "gone" };
			held.open = openChildren(view, ref);
			if (deps.agentHolds(ref)) return { kind: "wait" };
			const reason = changed(view.issue, held.mark);
			if (reason) return { kind: "dropped", reason };
			if (!held.open.length) return { kind: "ready" };
			const others = held.holder === LEAD ? [] : stranded(view, ref, held.run);
			return others.length ? { kind: "stuck", others } : { kind: "wait" };
		},
		async stuck(job: Job, ref: string, cwd: string, others: readonly string[], holder: string): Promise<void> {
			holds.delete(ref);
			await deps.flag(job, ref, cwd, `${namespace}-held-stuck:${digest(ref, ...others)}`, heldStuckNote(ref, others));
			deps.tell(`close-stuck:${ref}:${holder}`, heldStuckNote(ref, others));
		},
		restore(saved: readonly [string, HeldClose][] | undefined): void {
			holds.clear();
			for (const [ref, held] of saved ?? []) holds.set(ref, held);
		},
	};
}
