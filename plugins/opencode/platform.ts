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
export const CORE_ENV = ["KATA_REF", "KATA_TEAMMATE", "KATA_AUTHOR", "USER", "KATA_DEFAULT_PROJECT", "KATA_INBOX_USER", "KATA_INBOX_POLL_SECONDS", "KATA_HOME", "KATA_ATTENTION_HOST", "KATA_CLOSE_TRANSCRIPT_ENABLED", "KATA_REF_GUARD", "KATA_CONTRACT_SOURCE", "KATA_AGENTSVIEW_LABELS", "KATA_HTTP_TIMEOUT"] as const;
export type CoreEnvName = (typeof CORE_ENV)[number];

// The settings a host may also take from its own options, by variable, option key and kind. A host hands each one to the
// core through the `env(name)` option; a switch reaches it as `on` or `off`. `kataReads`: Kata itself reads the variable, so a host
// that keeps it in an option also exports it to Kata. `hostOption: false`: a host with no option of its own for it has none.
export const CORE_SETTINGS = [
	{ env: "KATA_REF", option: "ref", kind: "text" },
	{ env: "KATA_TEAMMATE", option: "teammate", kind: "text", kataReads: true },
	{ env: "KATA_AUTHOR", option: "author", kind: "text", kataReads: true },
	{ env: "KATA_DEFAULT_PROJECT", option: "defaultProject", kind: "text" },
	{ env: "KATA_CONTRACT_SOURCE", option: "contractSource", kind: "text", hostOption: false },
	{ env: "KATA_REF_GUARD", option: "refGuard", kind: "switch" },
	{ env: "KATA_AGENTSVIEW_LABELS", option: "agentsviewLabels", kind: "switch", hostOption: false }
] as const satisfies readonly { env: CoreEnvName; option: string; kind: "text" | "switch"; kataReads?: true; hostOption?: false }[];
type CoreSetting = (typeof CORE_SETTINGS)[number];

export const coreSetting = (name: string): CoreSetting | undefined => CORE_SETTINGS.find(setting => setting.env === name);

// What a source's value means for a setting, in the form the core reads it; undefined when the value is unreadable.
export function resolveCoreSetting(setting: Pick<CoreSetting, "kind">, value: unknown): string | undefined {
	if (setting.kind === "text") return typeof value === "string" ? value : undefined;
	const on = switchValue(value);
	return on === undefined ? undefined : on ? "on" : "off";
}

// A string's text trimmed; nothing for a blank string or a value that is not one.
export const trimmed = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;

// A host option's value for a setting, in the form the core reads it. Text: the trimmed string. Switch: `off` for a JSON
// `false`, the spelling of a string, nothing for `true` (the default); a string the switch cannot read passes through as its
// trimmed text, so the option still wins over the variable and the core reads it as unreadable. Undefined: the option says nothing.
export function optionSetting(setting: Pick<CoreSetting, "kind">, value: unknown): string | undefined {
	if (setting.kind === "text") return trimmed(value);
	return value === true ? undefined : resolveCoreSetting(setting, value) ?? trimmed(value);
}

// The one rule of a host that has both: the option wins over the variable.
export const hostSetting = (setting: Pick<CoreSetting, "kind">, option: unknown, variable: unknown): string | undefined =>
	optionSetting(setting, option) ?? optionSetting(setting, variable);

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

// The sink for errors the plugin survives: a line in the debug file, nothing without one. Debugging must never interrupt work.
export const debugTo = (file: string | undefined, append: Platform["appendFile"]) => (error: unknown) => {
	const target = debugFileOf(file);
	if (!target) return;
	try { append(target, `${new Date().toISOString()} ${String(error)}\n`); } catch { /* Ignored: see above. */ }
};
// What an error says: its message, or the thrown value as text when it has none.
export const messageOf = (error: unknown): string => (error as Error)?.message ?? String(error);

// Waits for `promise` at most `ms`: undefined when the time runs out or the promise rejects (the error goes to `onError`).
// The promise itself is never cancelled.
export async function waitAtMost<T>(promise: Promise<T>, ms: number, onError: (error: unknown) => void, timers: Timers): Promise<T | undefined> {
	let timer: unknown;
	try { return await Promise.race([promise.catch(error => { onError(error); return undefined; }), new Promise<undefined>(resolve => { timer = timers.setTimer(() => resolve(undefined), ms); })]); }
	finally { timers.clearTimer(timer); }
}

export const TRANSCRIPT_ENV = ["KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_CLOSE_TRANSCRIPT_ENABLED"] as const;
const [AGENT, SESSION, ENABLED] = TRANSCRIPT_ENV;
// The environment that names `sessionId` for a close that records it. The switch is passed only when the launching
// environment (read from `env`) set it, an empty value included; otherwise Kata's own `[close.transcript]` config decides.
export function transcriptEnv(env: Pick<Platform["env"], "get">, agent: string, sessionId: string): Record<string, string> {
	const enabled = env.get(ENABLED);
	return { [AGENT]: agent, [SESSION]: sessionId, ...(enabled === undefined ? {} : { [ENABLED]: enabled }) };
}
// The environment a Kata call carries for a close to record the session that made it; undefined for any other call. With
// no session id (a delegate whose own session is not known yet) recording is switched off: the process carries the lead's
// pair, which that close must not record.
export function closeEnv(env: Pick<Platform["env"], "get">, args: readonly string[], agent: string, sessionId: string | undefined): Record<string, string> | undefined {
	if (args[0] !== "close") return undefined;
	return sessionId ? transcriptEnv(env, agent, sessionId) : { [ENABLED]: "false" };
}

export type ExecResult = { code: number; stdout: string; stderr?: string; killed?: boolean };
// What an end checks first (see `ownedBy`): the issue it reads must still have this owner and one of these teammates.
export type OwnerGuard = { show: string[]; owner: string; teammates: string[] };
export type Exec = (file: string, args: string[], options: { cwd: string; timeout: number; ctx?: any; env?: Record<string, string> }) => Promise<ExecResult>;
