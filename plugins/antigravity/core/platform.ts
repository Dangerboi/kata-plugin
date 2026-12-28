// Generated from core/platform.ts; edit there.
// The path operations the core uses. A Node host passes node:path (`nodePlatform.path`), so a Windows host keeps its separators
// and drive letters; a host without Node passes `posixPath` (core/posix-path.ts).
export interface PathOps {
	resolve(...segments: string[]): string;
	relative(from: string, to: string): string;
	join(...segments: string[]): string;
	basename(path: string): string;
	dirname(path: string): string;
}

export type Timers = Pick<Platform, "setTimer" | "clearTimer">;

// Every environment variable the core reads or sets (see `setting` in kata-core.ts); a host asks its own environment for exactly these.
export const CORE_ENV = ["KATA_REF", "KATA_TEAMMATE", "KATA_AUTHOR", "USER", "KATA_DEFAULT_PROJECT", "KATA_INBOX_USER", "KATA_INBOX_POLL_SECONDS", "KATA_HOME", "KATA_ATTENTION_HOST", "KATA_CLOSE_TRANSCRIPT_ENABLED", "KATA_REF_GUARD", "KATA_CONTRACT_SOURCE", "KATA_AGENTSVIEW_LABELS", "KATA_KEEP_CLAIM_EXPIRY", "KATA_HTTP_TIMEOUT", "KATA_SESSION_ID"] as const;
export type CoreEnvName = (typeof CORE_ENV)[number];

// The variables Kata picks its store and daemon by. `KATA_DSN` (and the legacy `KATA_DB`) override the store even when `KATA_HOME` is set.
// The test isolation check, the scrubbed environment of the runners and the shell rewrite's "its own store" test all read this one list.
export const KATA_STORE_ENV = ["KATA_HOME", "KATA_DB", "KATA_DSN", "KATA_SERVER", "KATA_AUTH_TOKEN", "KATA_DAEMON"] as const;

export const trimmed = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;

// What the core needs from the machine it runs on, so that it imports nothing from Node. A Node host passes node-host.ts's
// `nodePlatform`; a host without a process environment, timers or a synchronous filesystem supplies what it has.
export interface Platform {
	// The environment Kata calls and the shell commands the host runs inherit. `set` exports a value to them (undefined
	// removes it). A host with no process environment keeps the values and need not pass them on.
	env: { get(name: CoreEnvName): string | undefined; set(name: CoreEnvName, value: string | undefined): void };
	cwd(): string;
	path: PathOps;
	pid: number;
	// Timers for work that must not outlive the host; a Node host unrefs them. `clearTimer` takes what `setTimer` returned.
	setTimer(fire: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
	// The canonical path (symlinks resolved), rejecting when nothing exists there (a Node host wraps fs.realpathSync). Required: the core compares workspaces by what they resolve to.
	realpath(path: string): Promise<string>;
	appendFile(file: string, text: string): void;
	// A file's text, rejecting when it cannot be read (the ref guard compares an edit with what the file holds). Read whole: callers bound the wait.
	readFile(file: string): Promise<string>;
	// A Git message file's text for the ref guard: the file is opened once without blocking and only a regular file of at most `maxBytes` is read (a device, pipe, folder or larger file gives ""); rejects when it cannot be opened.
	readRegularFile(file: string, maxBytes: number): Promise<string>;
	// The user's home folder, where a leading `~` of a path points; absent when the host knows none.
	home?: string;
}

// A switch's value as a variable or a setting spells it: `1`/`true`/`on`/`yes` or `0`/`false`/`off`/`no`, any case, trimmed; anything else is unreadable.
export const switchValue = (value: unknown): boolean | undefined => {
	if (typeof value === "boolean") return value;
	if (typeof value !== "string") return undefined;
	switch (value.trim().toLowerCase()) {
		case "1": case "true": case "on": case "yes": return true;
		case "0": case "false": case "off": case "no": return false;
		default: return undefined;
	}
};

// The debug file a setting names: none for no value or an off switch (`off`, `0`, `false`, `no`), which is no file name.
export const debugFileOf = (file: string | undefined): string | undefined => file && switchValue(file) !== false ? file : undefined;

// Debugging must never interrupt work.
export const debugTo = (file: string | undefined, append: Platform["appendFile"]) => (error: unknown) => {
	const target = debugFileOf(file);
	if (!target) return;
	try { append(target, `${new Date().toISOString()} ${String(error)}\n`); } catch { /* Ignored: see above. */ }
};
export const messageOf = (error: unknown): string => (error as Error)?.message ?? String(error);

// The promise itself is never cancelled.
export async function waitAtMost<T>(promise: Promise<T>, ms: number, onError: (error: unknown) => void, timers: Timers): Promise<T | undefined> {
	let timer: unknown;
	try { return await Promise.race([promise.catch(error => { onError(error); return undefined; }), new Promise<undefined>(resolve => { timer = timers.setTimer(() => resolve(undefined), ms); })]); }
	finally { timers.clearTimer(timer); }
}

export const TRANSCRIPT_ENV = ["KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_CLOSE_TRANSCRIPT_ENABLED"] as const;
const [AGENT, SESSION, ENABLED] = TRANSCRIPT_ENV;
// The switch is passed only when the launching environment set it, an empty value included; otherwise Kata's own `[close.transcript]` config decides.
export function transcriptEnv(env: Pick<Platform["env"], "get">, agent: string, sessionId: string): Record<string, string> {
	const enabled = env.get(ENABLED);
	return { [AGENT]: agent, [SESSION]: sessionId, ...(enabled === undefined ? {} : { [ENABLED]: enabled }) };
}
// With no session id (a delegate whose own session is not known yet) recording is switched off: the process carries the lead's
// pair, which that close must not record.
export function closeEnv(env: Pick<Platform["env"], "get">, args: readonly string[], agent: string, sessionId: string | undefined): Record<string, string> | undefined {
	if (args[0] !== "close") return undefined;
	return sessionId ? transcriptEnv(env, agent, sessionId) : { [ENABLED]: "false" };
}

export type ExecResult = { code: number; stdout: string; stderr?: string; killed?: boolean };
// `deadline`: the end does not follow once the claim's expiry has passed.
export type OwnerGuard = { show: string[]; owner: string; teammates: string[]; deadline?: true };
export type Exec = (file: string, args: string[], options: { cwd: string; timeout: number; ctx?: any; env?: Record<string, string>; input?: string }) => Promise<ExecResult>;
