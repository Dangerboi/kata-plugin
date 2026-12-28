import { randomUUID } from "node:crypto";
import type { KataExec } from "../core/plan-lead";
import type { SavedEntry } from "../core/host-types";
import { clip } from "../core/model";
import { readable } from "../core/saved-state";
import type { RawEnd, SavedDelegate } from "../core/delegate-record";
import type { HostId, HostSettings } from "../core/settings";

import type { UserMessage } from "@deepseek-ai/dsh-llm";
import type { Domain, DomainFacility, DomainTableSpec } from "@deepseek-ai/dsh-storage-domain";
import type { SubprocessRuntime, SubprocessOutputReader } from "@deepseek-ai/dsh-subprocess";

// The dsh services the adapter uses are typed by dsh's own packages (type-only imports, exact-pinned in the root package.json:
// the built plugin imports nothing from @deepseek-ai). Only this file and kata.ts touch the host.
// dsh's host id: the namespace of its saved entries and the one its settings are read under.
export const NAMESPACE: HostId = "dsh";
export type Subprocess = Pick<SubprocessRuntime, "spawn">;

// dsh's spawn requires both. The output cap bounds the memory a runaway Kata process can fill in the plugin; a whole plan
// or event page stays far under it. The grace is how long a Kata process that ignores the timeout's abort holds the call before it is killed.
const OUTPUT_BYTES = 64 * 1024 * 1024;
const GRACE_MS = 1000;

// dsh starts every child from the parent environment without credential-shaped names (KEY, PASSWORD, SECRET, TOKEN), so
// KATA_AUTH_TOKEN would never reach Kata. Every KATA_ variable the user set is the user's Kata configuration: it is passed on.
const kataVariables = (): Record<string, string> =>
	Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith("KATA_") && entry[1] !== undefined));

// Runs ordinary Kata calls through dsh's subprocess service, which starts them with dsh's scrubbed environment; the sandbox around the model's own shell does not apply to them.
// Attention and live inbox use separate spawns in lead.ts. A non-zero exit is a result; a timeout reports `killed`; a spawn failure rejects, as a missing executable does for the other hosts.
// dsh has no transcript reader in Kata, so the core switches a close's recording off (`noTranscript`): a pair inherited from another harness does not count.
// `stop` ends every call still running at the plugin's teardown, so none leaves a process behind the host; such a call reports `killed`.
export function createKataExec(subprocess: Subprocess, settings: HostSettings, stop?: AbortSignal): KataExec {
	return async (file, args, { cwd, timeout, env, input }) => {
		const signal = stop ? AbortSignal.any([AbortSignal.timeout(timeout), stop]) : AbortSignal.timeout(timeout);
		const handle = subprocess.spawn({
			argv: [file, ...args], cwd, graceMs: GRACE_MS, signal,
			env: { ...kataVariables(), ...settings.kataEnv, ...env },
			stdio: { stdin: input === undefined ? "ignore" : { data: input }, stdout: { maxBytes: OUTPUT_BYTES }, stderr: { maxBytes: OUTPUT_BYTES } },
		});
		const outcome = await handle.done;
		const text = (reader?: SubprocessOutputReader) => reader?.readFrom(0).text ?? "";
		return { code: outcome.exitCode ?? 1, stdout: text(handle.collected.stdout), stderr: text(handle.collected.stderr), killed: signal.aborted || outcome.signal !== null };
	};
}

// What the adapter saves per lead session: the core's entries, the folder they belong to, the contents of the last list Kata
// accepted from each session that plans (the lead, a delegate under its issue), and whether the session ended with work left.
export type SavedLead = { directory: string; entries: SavedEntry[]; accepted: Record<string, string[]>; /** What the lead's model holds of the inbox section (`Ledger.exportTold`): a resumed conversation still has it. */ inbox?: Record<string, string>; ended?: true; /** When it ended with no work left, kept only for a told inbox request or a resume: the sweep removes the record `SESSION_KEEP_DAYS` later. */ endedAt?: number;  /** The session's end started and has not finished: a start that finds it finishes the end (the automatic parent's close is no pending work of its own). */ ending?: true; /** When the startup sweep last tried to end this record: the sweep takes the longest-untried first. */ swept?: number; /** Ends of subagents the core has not recorded yet. */ ends?: RawEnd[]; /** Runs still going at a reload of which the entries hold nothing. */ running?: SavedDelegate[] };

const isSaved = (value: unknown): value is SavedLead => {
	const saved = value as Partial<SavedLead> | null;
	return !!saved && typeof saved === "object" && typeof saved.directory === "string" && Array.isArray(saved.entries)
		&& saved.entries.every(entry => !!entry && typeof entry === "object" && (entry as SavedEntry).type === "custom" && typeof (entry as SavedEntry).customType === "string" && readable(NAMESPACE, entry))
		&& (saved.ends === undefined || (Array.isArray(saved.ends) && saved.ends.every(end => !!end && typeof end.id === "string" && typeof end.end === "string" && typeof end.outcome === "string")))
		&& (saved.running === undefined || (Array.isArray(saved.running) && saved.running.every(record => !!record && typeof record.id === "string")))
		&& !!saved.accepted && typeof saved.accepted === "object" && Object.values(saved.accepted).every(list => Array.isArray(list) && list.every(item => typeof item === "string"));
};
// The domain dsh validates every stored record against at open (`defineDomain`'s shape: dsh reads only a table schema's `parse`). Version 1 is the first that stored anything.
// `parse` never throws: a record dsh reads whose shape this version cannot parse must not stop the plugin; it comes back as stored, stays in storage for a later version, and `openLeadStore` skips it.
// A record that is not valid JSON, or whose version stamp is outside the accepted versions, never reaches `parse`: dsh's JSON backend reads it as absent, so a later version must list the versions it still reads
// in `compatibleVersions`, or the older records are overwritten; migrating in `parse` stays non-throwing. A session whose record could not be read saves in `<id>-fresh`, which a later version keeps reading as its own state.
const DOMAIN = {
	name: "kata_dsh",
	version: 1,
	// One file per session. The default layout rewrites one file for the whole table, so two dsh processes that share a home
	// (a TUI and a headless run, two terminals) would each save over the other's sessions.
	layout: "per-record",
	tables: {
		leads: { valueSchema: { parse: (value: unknown): unknown => value } as unknown as DomainTableSpec<string, unknown>["valueSchema"] },
	},
} as const;

export interface LeadStore {
	get(leadID: string): SavedLead | undefined;
	// A record this version cannot read stays in storage for a later version: it is never overwritten or deleted. What that session saves goes in a record beside it (see `slot`).
	put(leadID: string, saved: SavedLead): Promise<void>;
	delete(leadID: string): Promise<unknown>;
	unreadable(leadID: string): boolean;
	leads(): string[];
	unreadableCount(): number;
	close(): Promise<void>;
}

export async function openLeadStore(storage: Pick<DomainFacility, "open">): Promise<LeadStore> {
	const domain: Domain<typeof DOMAIN> = await storage.open(DOMAIN);
	const table = domain.table("leads") as { get(key: string): unknown; put(key: string, value: unknown): Promise<void>; delete(key: string): Promise<boolean>; keys(): Iterable<string> };
	const readable = (leadID: string): SavedLead | undefined => { const value = table.get(leadID); return isSaved(value) ? value : undefined; };
	const unreadable = (leadID: string) => table.get(leadID) !== undefined && !readable(leadID);
	// A record beside another is keyed `<id>-fresh` and belongs to it whether or not a later version can read the original.
	const hasBeside = (leadID: string) => table.get(`${leadID}${BESIDE}`) !== undefined;
	const isBeside = (key: string) => key.endsWith(BESIDE) && key.length > BESIDE.length;
	const slot = (leadID: string) => hasBeside(leadID) || unreadable(leadID) ? `${leadID}${BESIDE}` : leadID;
	const closedKey = (key: string) => table.get(key) !== undefined && !readable(key);
	return {
		get: leadID => readable(slot(leadID)),
		put: (leadID, saved) => closedKey(slot(leadID)) ? Promise.resolve() : table.put(slot(leadID), saved),
		delete: async leadID => {
			const had = hasBeside(leadID), key = slot(leadID);
			if (table.get(key) !== undefined && !closedKey(key)) await table.delete(key);
			// The original, once a later version reads it, is the stale state the record beside it replaced; one still unreadable is never deleted.
			if (had && !closedKey(key) && !unreadable(leadID) && table.get(leadID) !== undefined) await table.delete(leadID);
		},
		unreadable,
		leads: () => {
			const keys = [...table.keys()];
			return keys.flatMap(key => isBeside(key) ? (readable(key) ? [key.slice(0, -BESIDE.length)] : [])
				: keys.includes(`${key}${BESIDE}`) || !readable(key) ? [] : [key]);
		},
		// A session whose original record cannot be read but whose record beside it can still resumes: it is not counted.
		unreadableCount: () => new Set([...table.keys()].filter(key => closedKey(key) && (isBeside(key) || !readable(`${key}${BESIDE}`))).map(key => isBeside(key) ? key.slice(0, -BESIDE.length) : key)).size,
		close: () => domain.close(),
	};
}
const BESIDE = "-fresh";

// A message the plugin adds to a step (`agent/pre-step`) or a result (`additionalContexts`): a dsh `UserMessage`, with the id
// dsh's own `createUserMessage` would give it and a source kind of its own, which the plugin declares in dsh-llm's `MessageSourceMap`.
declare module "@deepseek-ai/dsh-llm/types" {
	interface MessageSourceMap {
		kata: { kind: "kata"; form: "notice"; summary: string };
	}
}
export type KataMessage = UserMessage & { source: { kind: "kata" } };
export const kataMessage = (text: string, summary: string): KataMessage =>
	({ id: randomUUID() as UserMessage["id"], role: "user", content: [{ type: "text", text }], source: { kind: "kata", form: "notice", summary: clip(summary, 120) } });

export const blocksText = (blocks: unknown): string =>
	(Array.isArray(blocks) ? blocks : []).filter((block: any) => block?.type === "text" && typeof block.text === "string").map((block: any) => block.text as string).join("\n");

// The line `dsh-tool-bash-persistent` puts last in its result for a command that finished. Anchored to the end of the whole
// text: the command may have printed the same line itself. One case it cannot tell apart: the partial output of a command
// that waits for input, which gets no line of the tool's own, and whose last printed line is a copy of this one.
const FINISHED = /(?:^|\n)\[Command finished with exit code (\d+)\]$/;
// What that tool ends a result with when it dropped its shell (a timeout, a shell exit): the next call opens a new one.
const SHELL_RESET = "The persistent bash shell was reset; the next bash call starts from the workspace with a fresh current directory and environment.";
export const shellWasReset = (value: string) => value.endsWith(SHELL_RESET);
// How a `bash` result ended. A command that ran and failed is a success of the tool (`isError: false`) with its code in
// `value.exitCode`; a timeout, an abort or a job the person stopped says so in `value`, whatever code the command ended with. The persistent tool's `bash` answers a string with the code in
// its last line. A result without an exit code proved nothing, so it counts as failed.
export function shellOutcome(result: { isError: boolean; value?: any }): { failed: boolean; exitCode: number | null } {
	const value = result.value ?? {};
	const last = typeof value === "string" ? FINISHED.exec(value) : null;
	const exitCode = last ? Number(last[1]) : typeof value.exitCode === "number" ? value.exitCode : null;
	return { failed: result.isError || exitCode !== 0 || value.timedOut === true || value.aborted === true || value.stopped !== undefined, exitCode };
}
