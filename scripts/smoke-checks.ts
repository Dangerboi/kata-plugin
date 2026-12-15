// What a smoke run leaves behind, as plain data: issue records, the questions the checks ask of them, and polling. The scenario
// file omp loads into its own process imports this module, so it reads no argv and starts nothing at load.
import { setTimeout as sleep } from "node:timers/promises";
import { slotKey } from "../core/inbox";
import { delegateKeys as coreDelegateKeys, sessionParentKeys } from "../core/model";

export type Issue = {
	ref: string; title: string; status: string; owner?: string;
	/** Kata stores JSON values: most are strings, `omp.auto_parent` is a boolean. */
	metadata: Record<string, unknown>;
	events: { type: string; payload: any; /** Kata's `created_at`. */ at?: string }[];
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
export const closingTeammate = (i?: Issue) => {
	let teammate = "";
	for (const e of i?.events ?? []) {
		if (e.type === "issue.closed") return teammate;
		if (e.type === "issue.created") teammate = e.payload?.metadata?.teammate ?? "";
		else if (e.payload?.diff?.teammate) teammate = e.payload.diff.teammate.to ?? "";
	}
	return teammate;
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
