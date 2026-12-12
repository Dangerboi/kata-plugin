// Generated from core/delegate-notices.ts; edit there.
// What a todo result owes the lead about its delegates, taken once. Each is told once under a key of the lead's told keys, which its snapshot saves.
import type { Delegates, RunPlugin } from "./delegates";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import type { Plan } from "./model";
import type { TodoNotice } from "./wording";

export interface OwedNoticesEngine {
	delegates: Pick<Delegates, "owed">;
	workflow?: RunPlugin;
	main(ctx: HostContext | undefined): boolean;
	currentId(): string | undefined;
	plan(): Plan;
}

export function createOwedNotices(e: OwedNoticesEngine) {
	return function delegateNotices(ctx: HostContext): TodoNotice[] {
		if (!e.main(ctx) || sid(ctx) !== e.currentId()) return [];
		return [...e.delegates.owed(e.plan().tasks), ...(e.workflow?.owed(ctx) ?? []).map((line): TodoNotice => ({ kind: "lead", line }))];
	};
}
