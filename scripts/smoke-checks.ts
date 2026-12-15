// What a smoke run leaves behind, as plain data: issue records, the questions the checks ask of them, and polling. The scenario
// file omp loads into its own process imports this module, so it reads no argv and starts nothing at load.
import { setTimeout as sleep } from "node:timers/promises";
import { slotKey } from "../core/inbox";
import { delegateKeys as coreDelegateKeys, sessionParentKeys } from "../core/model";

export type Issue = {
	ref: string; title: string; status: string; owner?: string;
	/** Kata stores JSON values: most are strings, `omp.auto_parent` is a boolean. */
	metadata: Record<string, unknown>;
	/** The Kata that wrote these events stamps `attributed_teammate` on a teammate's events (0.27+), and omits the key when there is none. */
	attributed?: boolean;
	events: { type: string; payload: any; /** Kata's `created_at`. */ at?: string; actor?: string; attributed_teammate?: string | null }[];
};
export type Check = { name: string; ok: boolean; detail?: string };

export const delegateKeys = (namespace: string) => ({ ...coreDelegateKeys(namespace), ...sessionParentKeys(namespace) });
export const NOTIFY_PREFIX = slotKey("");

export const eventsOf = (i: Issue | undefined, type: string) => i?.events.filter(e => e.type === type) ?? [];
export const closeCount = (i?: Issue) => eventsOf(i, "issue.closed").length;
export const commentsOn = (i?: Issue) => eventsOf(i, "issue.commented").map(e => String(e.payload?.body ?? ""));
export const labelled = (i?: Issue) => !!i?.events.some(e => /label/.test(e.type) && JSON.stringify(e.payload).includes("needs-review"));
export const closeEvent = (i?: Issue) => eventsOf(i, "issue.closed")[0]?.payload;
export const closeEvidence = (i?: Issue): { type?: string; command?: string }[] => closeEvent(i)?.evidence ?? [];
/** The teammate an issue was bound to: set on creation (metadata.teammate) or by an edit (diff.teammate), the last one before the close, or the latest. */
export const boundTeammate = (i?: Issue) => {
	let teammate = "";
	for (const e of i?.events ?? []) {
		if (e.type === "issue.closed") return teammate;
		if (e.type === "issue.created") teammate = e.payload?.metadata?.teammate ?? "";
		else if (e.payload?.diff?.teammate) teammate = e.payload.diff.teammate.to ?? "";
	}
	return teammate;
};
/**
 * The teammate a closed issue was closed under. Kata 0.27+ stamps a teammate's events with `attributed_teammate` and omits the key
 * without one (`Issue.attributed`): the close event's own. Older Kata, and an open issue: the bound teammate.
 */
export const closingTeammate = (i?: Issue) => {
	const closed = i?.events.find(e => e.type === "issue.closed");
	return i?.attributed && closed ? closed.attributed_teammate ?? "" : boundTeammate(i);
};
export const closeTranscript = (i?: Issue): { agent?: string; session_id?: string } | undefined => closeEvent(i)?.transcript;

export async function waitFor(condition: () => boolean | Promise<boolean>, ms: number, step = 100): Promise<boolean> {
	for (const end = Date.now() + ms; !(await condition());) {
		if (Date.now() >= end) return false;
		await sleep(step);
	}
	return true;
}

/** A `todowrite` refusal reaches the plan as plain text, or as a thrown error wrapped as {"error":{"message":...}} (OpenCode). */
export function parseRefusal(text: string): { content: string; status: string; [key: string]: unknown }[] {
	let message = text;
	try { message = JSON.parse(text).error.message; } catch {}
	return JSON.parse(message.slice(message.lastIndexOf('{"todos"'))).todos;
}

/** True when a shell result reports exit status `code`: dsh varies between `EXIT_STATUS=2`, `EXIT:2`, `exit status 2` and `exit code: 2`. */
export const exitedWith = (result: string | undefined, code: number) => new RegExp(`\\bexit(_status| status| code)?[:= ]+${code}(?!\\d)`, "i").test(result ?? "");

/** Evidence for a teammate check: each event up to the close as `type:actor/attributed_teammate/diff.teammate/metadata.teammate`. */
export function teammateTrail(i?: Issue): string {
	const out: string[] = [];
	for (const e of i?.events ?? []) {
		out.push(`${e.type.replace("issue.", "")}:${[e.actor, e.attributed_teammate, e.payload?.diff?.teammate?.to, e.payload?.metadata?.teammate].map(v => v ?? "").join("/")}`);
		if (e.type === "issue.closed") break;
	}
	return out.join(" ");
}
