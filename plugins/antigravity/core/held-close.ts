// Generated from core/held-close.ts; edit there.
import type { Job } from "./kata-cli";
import { delegateKeys, digest, META, teammateOf, type KataIssue, type KataShow } from "./model";
import { qualifiedRef } from "./refs";

// Held closes: a plain task's done close that Kata refused (or that the plugin knew it would refuse) while the item still has open children
// is kept here and retried whole once they close.
// Settlement retries the closes and arms the timer; delegates make the holds of their agents.

// What a held close stands on: the item's work status and teammate in Kata, and the identity of the last agent that took it up (its name, and the Workflow run and place
// it has, joined by NUL). A block, a restart, another agent taking the item up, or any other write that moves one of them means the item is no longer the finished one the close was made for.
export type HeldMark = { status: string; teammate: string; agent: string };
export const LEAD = "lead";
// `args`: the close as it was written (`close <ref> --done --message …`) without the revision guard and the idempotency key, and its retry sends it whole.
// `holder`: whose close it is, a delegate record's id or `LEAD`: only that holder's own exit hands the item back quietly, and any other agent taking the item up drops the hold.
// `run`: the Workflow run of the holder; a child issue that carries it in Kata is the run's own.
export type HeldClose = { key: string; args: string[]; holder: string; run?: string; mark: HeldMark; cwd: string };

export type HeldReview =
	| { kind: "gone" }
	| { kind: "wait" }
	| { kind: "dropped"; reason: string }
	| { kind: "stuck"; others: string[] }
	| { kind: "ready" };

export interface HeldDeps {
	namespace: string;
	// The metadata keys that name the agent that last took an item up, in the order its mark joins them.
	identityKeys: readonly string[];
	// Whether `ref` is a child issue the delegates' records made for an agent that shares an item.
	isChild(ref: string): boolean;
	// Whether an agent holds `ref` again: its own held close waits for it to hand the item back.
	agentHolds(ref: string): boolean;
	// Labels the item needs-review and comments why.
	flag(job: Job, ref: string, cwd: string, key: string, body: string): Promise<void>;
	// Tells the lead once.
	tell(key: string, line: string): void;
	stuckNote(ref: string, others: readonly string[]): string;
	stuckLine(ref: string, others: readonly string[]): string;
}

const GUARDS = new Set(["--if-match", "--idempotency-key"]);

export interface HeldCloses {
	identityMark(values: readonly (string | undefined)[]): string;
	markOf(issue: KataIssue): HeldMark;
	// The open children of `ref` that no agent of `run` closes.
	stranded(view: KataShow, ref: string, run: string | undefined): string[];
	stuckKey(ref: string, holder: string): string;
	hold(ref: string, cwd: string, request: { args: string[]; holder: string; run?: string; mark: HeldMark }): void;
	has(ref: string): boolean;
	get(ref: string): HeldClose | undefined;
	heldBy(ref: string): string | undefined;
	entries(): [string, HeldClose][];
	cancel(ref: string): boolean;
	// The holder handed the item back itself: the hold now stands on the status and teammate that hand back wrote (the identity of the agent that took it up stays what it was).
	rebase(ref: string, written: { status?: string; teammate?: string }): void;
	review(view: KataShow, ref: string, held: HeldClose): HeldReview;
	stuck(job: Job, ref: string, cwd: string, others: readonly string[], holder: string): Promise<void>;
	snapshot(): [string, HeldClose][];
	restore(saved: readonly [string, HeldClose][] | undefined): void;
}

export function createHeldCloses(deps: HeldDeps): HeldCloses {
	const { namespace } = deps;
	const holds = new Map<string, HeldClose>();
	const runKey = delegateKeys(namespace).run;
	const openChildren = (view: KataShow, ref: string) => (view.children ?? []).filter(c => c.status !== "closed").map(c => ({ issue: c, ref: qualifiedRef(c, ref) }));

	const identityMark = (values: readonly (string | undefined)[]) => values.map(value => value ?? "").join("\u0000");
	const markOf = (issue: KataIssue): HeldMark => ({ status: String(issue.metadata?.[META.status] ?? ""), teammate: teammateOf(issue), agent: identityMark(deps.identityKeys.map(key => { const value = issue.metadata?.[key]; return value === undefined ? undefined : String(value); })) });
	function changed(issue: KataIssue, mark: HeldMark): string | undefined {
		const now = markOf(issue);
		if (now.agent !== mark.agent) return "another agent took the item up";
		if (now.status !== mark.status) return `its status is now ${now.status || "unset"} in Kata, not ${mark.status || "unset"}`;
		if (now.teammate !== mark.teammate) return "its teammate changed in Kata";
		return undefined;
	}

	const stranded = (children: readonly { issue: KataIssue; ref: string }[], run: string | undefined) =>
		children.filter(({ issue, ref }) => !(run !== undefined && issue.metadata?.[runKey] === run) && !deps.isChild(ref)).map(child => child.ref);

	return {
		identityMark,
		markOf,
		stranded: (view: KataShow, ref: string, run: string | undefined) => stranded(openChildren(view, ref), run),
		stuckKey: (ref: string, holder: string) => `close-stuck:${ref}:${holder}`,
		hold(ref: string, cwd: string, request: { args: string[]; holder: string; run?: string; mark: HeldMark }): void {
			const args: string[] = [];
			for (let i = 0; i < request.args.length; i++) { if (GUARDS.has(request.args[i]!)) i++; else args.push(request.args[i]!); }
			holds.set(ref, { key: `${namespace}-close-held:${digest(ref, ...args)}`, args, holder: request.holder, ...(request.run === undefined ? {} : { run: request.run }), mark: request.mark, cwd });
		},
		has: (ref: string) => holds.has(ref),
		get: (ref: string) => holds.get(ref),
		heldBy: (ref: string) => holds.get(ref)?.holder,
		entries: () => [...holds.entries()],
		cancel: (ref: string) => holds.delete(ref),
		rebase(ref: string, written: { status?: string; teammate?: string }): void {
			const held = holds.get(ref);
			if (held) held.mark = { ...held.mark, ...written };
		},
		review(view: KataShow, ref: string, held: HeldClose): HeldReview {
			if (view.issue.status !== "open") return { kind: "gone" };
			if (deps.agentHolds(ref)) return { kind: "wait" };
			const reason = changed(view.issue, held.mark);
			if (reason) return { kind: "dropped", reason };
			const open = openChildren(view, ref);
			if (!open.length) return { kind: "ready" };
			const others = held.holder === LEAD ? [] : stranded(open, held.run);
			return others.length ? { kind: "stuck", others } : { kind: "wait" };
		},
		async stuck(job: Job, ref: string, cwd: string, others: readonly string[], holder: string): Promise<void> {
			holds.delete(ref);
			await deps.flag(job, ref, cwd, `${namespace}-held-stuck:${digest(ref, ...others)}`, deps.stuckNote(ref, others));
			deps.tell(`close-stuck:${ref}:${holder}`, deps.stuckLine(ref, others));
		},
		snapshot: (): [string, HeldClose][] => [...holds.entries()],
		restore(saved: readonly [string, HeldClose][] | undefined): void {
			holds.clear();
			for (const [ref, held] of saved ?? []) holds.set(ref, held);
		},
	};
}
