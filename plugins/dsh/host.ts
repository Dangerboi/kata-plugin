import { randomUUID } from "node:crypto";
import { closeEnv, type ExecResult } from "./platform";
import { nodePlatform } from "./node-host";
import type { SavedEntry } from "./host-types";
import { FINISHED_VERSION, isFinishedEntry, savedSnapshot, snapshotEntry } from "./kata-core";
import { NAMESPACE, type Settings } from "./settings";

// The dsh services the adapter uses, in the shapes dsh 0.2.3 declares them. Only this file and kata.ts touch the host.

// `ctx.subprocess` (`@deepseek-ai/dsh-subprocess`): a fully specified spawn whose `done` settles with the exit facts.
interface Collected { readFrom(fromByte: number): { text: string } }
export interface Subprocess {
	spawn(spec: {
		argv: readonly string[]; cwd: string; graceMs: number; signal?: AbortSignal; env?: Record<string, string | undefined>;
		stdio: { stdin: "ignore"; stdout: { maxBytes: number }; stderr: { maxBytes: number } };
	}): { done: Promise<{ exitCode: number | null; signal: string | null }>; collected: { stdout?: Collected; stderr?: Collected } };
}

export type KataExec = (file: string, args: string[], options: { cwd: string; timeout: number; env?: Record<string, string> }) => Promise<ExecResult>;

// dsh's spawn requires both. The output cap bounds the memory a runaway Kata process can fill in the plugin; a whole plan
// or event page stays far under it. The grace is how long a Kata process that ignores the timeout's abort holds the call before it is killed.
const OUTPUT_BYTES = 64 * 1024 * 1024;
const GRACE_MS = 1000;

// dsh starts every child from the parent environment without credential-shaped names (KEY, PASSWORD, SECRET, TOKEN), so
// KATA_AUTH_TOKEN would never reach Kata. Every KATA_ variable the user set is the user's Kata configuration: it is passed on.
const kataVariables = (): Record<string, string> =>
	Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith("KATA_") && entry[1] !== undefined));

// Runs ordinary Kata calls through dsh's subprocess service, which applies the host's sandbox and process containment. Attention
// and live inbox use separate spawns in lead.ts. A non-zero exit is a
// result; a timeout reports `killed`. A spawn failure rejects, as a missing executable does for the other hosts.
// dsh has no transcript reader in Kata, so a close records none: the pair the process may have inherited from another harness is switched off.
export function createKataExec(subprocess: Subprocess, settings: Settings): KataExec {
	return async (file, args, { cwd, timeout, env }) => {
		const signal = AbortSignal.timeout(timeout);
		const handle = subprocess.spawn({
			argv: [file, ...args], cwd, graceMs: GRACE_MS, signal,
			env: { ...kataVariables(), ...settings.kataEnv, ...closeEnv(nodePlatform.env, args, NAMESPACE, undefined), ...env },
			stdio: { stdin: "ignore", stdout: { maxBytes: OUTPUT_BYTES }, stderr: { maxBytes: OUTPUT_BYTES } },
		});
		const outcome = await handle.done;
		const text = (reader?: Collected) => reader?.readFrom(0).text ?? "";
		return { code: outcome.exitCode ?? 1, stdout: text(handle.collected.stdout), stderr: text(handle.collected.stderr), killed: signal.aborted || outcome.signal !== null };
	};
}

// `ctx.storageDomain` (`@deepseek-ai/dsh-storage-domain`): a declared domain whose reads are synchronous and whose writes are durable when they resolve.
interface Table<V> { get(key: string): V | undefined; put(key: string, value: V): Promise<void>; delete(key: string): Promise<unknown>; keys(): Iterable<string> }
export interface StorageDomain { open(spec: unknown): Promise<{ table(name: string): Table<unknown>; close(): Promise<void> }> }

// What the adapter saves per lead session: the core's entries, the folder they belong to, the contents of the last list Kata
// accepted from each session that plans (the lead, a delegate under its issue), and whether the session ended with work left.
export type SavedLead = { directory: string; entries: SavedEntry[]; accepted: Record<string, string[]>; ended?: true };

const isSaved = (value: unknown): value is SavedLead => {
	const saved = value as Partial<SavedLead> | null;
	return !!saved && typeof saved === "object" && typeof saved.directory === "string" && Array.isArray(saved.entries)
		&& saved.entries.every(entry => !!entry && typeof entry === "object" && (entry as SavedEntry).type === "custom" && typeof (entry as SavedEntry).customType === "string"
			&& (!isFinishedEntry(NAMESPACE, entry.customType) || (entry.data as { version?: unknown } | undefined)?.version === FINISHED_VERSION)
			&& (entry.customType !== snapshotEntry(NAMESPACE) || savedSnapshot([entry], NAMESPACE) !== undefined))
		&& !!saved.accepted && typeof saved.accepted === "object" && Object.values(saved.accepted).every(list => Array.isArray(list) && list.every(item => typeof item === "string"));
};
// The domain dsh validates every stored record against at open (`defineDomain`'s shape: dsh reads only a table schema's `parse`).
// Version 1 is the first that stored anything. A stored record this version cannot read fails the open, which the adapter reports.
export const DOMAIN = {
	name: "kata_dsh",
	version: 1,
	tables: {
		leads: { valueSchema: { parse(value: unknown): SavedLead { if (!isSaved(value)) throw new Error("not a saved Kata lead"); return value; } } },
	},
} as const;

export interface LeadStore {
	get(leadID: string): SavedLead | undefined;
	put(leadID: string, saved: SavedLead): Promise<void>;
	delete(leadID: string): Promise<unknown>;
	leads(): string[];
	close(): Promise<void>;
}

export async function openLeadStore(storage: StorageDomain): Promise<LeadStore> {
	const domain = await storage.open(DOMAIN);
	const table = domain.table("leads") as Table<SavedLead>;
	return {
		get: leadID => table.get(leadID),
		put: (leadID, saved) => table.put(leadID, saved),
		delete: leadID => table.get(leadID) ? table.delete(leadID) : Promise.resolve(),
		leads: () => [...table.keys()],
		close: () => domain.close(),
	};
}

// A message the plugin adds to a step (`agent/pre-step`) or a result (`additionalContexts`): a dsh `UserMessage`, with the id
// dsh's own `createUserMessage` would give it and a source kind of its own, which a plugin declares in dsh's `MessageSourceMap`.
export type KataMessage = { id: string; role: "user"; content: { type: "text"; text: string }[]; source: { kind: "kata"; form: "notice"; summary: string } };
export const SOURCE_KIND = "kata";
export const kataMessage = (text: string, summary: string): KataMessage =>
	({ id: randomUUID(), role: "user", content: [{ type: "text", text }], source: { kind: SOURCE_KIND, form: "notice", summary: summary.slice(0, 120) } });

// The text of a dsh content-block list (an assistant message, a tool result).
export const blocksText = (blocks: unknown): string =>
	(Array.isArray(blocks) ? blocks : []).filter((block: any) => block?.type === "text" && typeof block.text === "string").map((block: any) => block.text as string).join("\n");

// How a `bash` result ended. A command that ran and failed is a success of the tool (`isError: false`) with its code in
// `value.exitCode`; a timeout or an abort says so in `value`. A result without an exit code proved nothing, so it counts as failed.
export function shellOutcome(result: { isError: boolean; value?: any }): { failed: boolean; exitCode: number | null } {
	const value = result.value ?? {};
	const exitCode = typeof value.exitCode === "number" ? value.exitCode : null;
	return { failed: result.isError || exitCode !== 0 || value.timedOut === true || value.aborted === true, exitCode };
}
