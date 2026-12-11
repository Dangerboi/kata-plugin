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

// A string's text trimmed; nothing for a blank string or a value that is not one.
export const trimmed = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;

// The settings registry: every setting a host reads, from which sources, in which order, with which default. `readSetting` is
// the one reader, so a host's resolver is a thin wrapper, `/kata status` can say where each value came from and warn about a
// value it cannot read, and docs and tests check the table instead of restating it.
export const HOSTS = ["claude", "omp", "opencode", "pi", "dsh", "codex", "antigravity", "hermes"] as const;
export type HostId = (typeof HOSTS)[number];
// Which source decides when a host has an option and a variable. `option`: the first one set. `variable`: variables first.
// `either-off`: off if any source reads off (a switch whose option default says nothing).
export type Order = "option" | "variable" | "either-off";
export type Source = "default" | "option" | `env:${string}`;

export interface HostSetting {
	// Key in the host's option store; absent: variables only.
	option?: string;
	// Variables in read order (aliases after the first); absent: the setting's own `env`.
	vars?: readonly string[];
	// Default "option"; read only when an option and a variable both exist.
	order?: Order;
	// Where this host's default differs from the setting's.
	default?: boolean | string;
	// Required wherever order, default or vars differ from the common rule.
	reason?: string;
}
export interface Setting {
	// Registry key and status key: the camelCase option name.
	name: string;
	// The one variable every host reads (always in CORE_ENV).
	env?: string;
	kind: "text" | "switch";
	scope: "shared" | "host";
	// "" is none.
	default: boolean | string;
	// Extra on-words of a switch.
	accepts?: readonly string[];
	// Kata reads the variable too: a host that keeps it in an option also exports it to Kata.
	kataReads?: true;
	// The hosts that read it.
	hosts: Partial<Record<HostId, HostSetting>>;
}
// Read by the adapters but not settings: set by a plugin for its own children.
export const INTERNAL_ENV = ["KATA_PI_PARENT"] as const;

const everyHost = (extra: Partial<Record<HostId, HostSetting>> = {}): Partial<Record<HostId, HostSetting>> =>
	Object.fromEntries(HOSTS.map(host => [host, extra[host] ?? {}]));
const EITHER_OFF = "the option's default says nothing, so either source turning it off wins";
const STORED_ONLY = "omp stores only what the user set, so a variable set at launch beats it (tern-kata's KATA_OMP_LIVE_INBOX=0, #97)";
const JSON_TRUE = "a JSON true is the default and says nothing, so either source turning it off wins";
const HERMES_VARIABLE = "a KATA_* variable set for one launch overrides the profile's plugins.entries.kata.settings (#364)";
const hermesSwitch = (name: string, variable: string): Setting => ({ name, kind: "switch", scope: "host", default: true, hosts: { hermes: { option: name, vars: [variable], order: "variable", reason: HERMES_VARIABLE } } });

export const SETTINGS: readonly Setting[] = [
	{ name: "ref", env: "KATA_REF", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "ref" }, dsh: { option: "ref" } }) },
	{ name: "teammate", env: "KATA_TEAMMATE", kind: "text", scope: "shared", default: "", kataReads: true, hosts: everyHost({ opencode: { option: "teammate" }, dsh: { option: "teammate" } }) },
	{ name: "author", env: "KATA_AUTHOR", kind: "text", scope: "shared", default: "", kataReads: true, hosts: everyHost({ opencode: { option: "author" }, dsh: { option: "author" } }) },
	{ name: "defaultProject", env: "KATA_DEFAULT_PROJECT", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "defaultProject" }, dsh: { option: "defaultProject" }, omp: { option: "defaultProject", order: "variable", reason: STORED_ONLY } }) },
	{ name: "contractSource", env: "KATA_CONTRACT_SOURCE", kind: "text", scope: "shared", default: "", hosts: { claude: { option: "contractSource" }, omp: { option: "contractSource", order: "variable", reason: STORED_ONLY }, pi: {}, dsh: {}, antigravity: {}, hermes: {} } },
	{ name: "refGuard", env: "KATA_REF_GUARD", kind: "switch", scope: "shared", default: true, accepts: ["block"], hosts: everyHost({
		claude: { option: "refGuard", order: "either-off", reason: "plugin.json gives the boolean a default of true, which cannot be told from a choice, so either source turning it off wins" },
		omp: { option: "refGuard", order: "variable", reason: STORED_ONLY },
		opencode: { option: "refGuard", order: "either-off", reason: JSON_TRUE },
		dsh: { option: "refGuard", order: "either-off", reason: JSON_TRUE } }) },
	{ name: "agentsviewLabels", env: "KATA_AGENTSVIEW_LABELS", kind: "switch", scope: "shared", default: true, hosts: everyHost() },
	{ name: "inboxUser", env: "KATA_INBOX_USER", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "inboxPollSeconds", env: "KATA_INBOX_POLL_SECONDS", kind: "text", scope: "shared", default: "15", hosts: everyHost() },
	{ name: "closeTranscript", env: "KATA_CLOSE_TRANSCRIPT_ENABLED", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "httpTimeout", env: "KATA_HTTP_TIMEOUT", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "executable", kind: "text", scope: "host", default: "kata", hosts: {
		claude: { option: "kataExecutable", vars: ["KATA_CLAUDE_EXECUTABLE"] },
		omp: { vars: ["KATA_OMP_EXECUTABLE"] },
		opencode: { option: "executable", vars: ["KATA_OPENCODE_EXECUTABLE"] },
		pi: { vars: ["KATA_PI_EXECUTABLE", "KATA_OMP_EXECUTABLE"], reason: "pi also loads omp's variable so one setting serves both" },
		dsh: { option: "executable", vars: ["KATA_DSH_EXECUTABLE"] },
		codex: { vars: ["KATA_CODEX_EXECUTABLE"] },
		antigravity: { vars: ["KATA_EXECUTABLE"] },
		hermes: { option: "executable", vars: ["KATA_HERMES_EXECUTABLE"], order: "variable", reason: HERMES_VARIABLE } } },
	{ name: "debugFile", kind: "text", scope: "host", default: "", hosts: {
		claude: { option: "debugFile", vars: ["KATA_CLAUDE_DEBUG"], reason: "`$.fs` has no append, so each line rewrites the file; the 1,000,000-character cap bounds that" },
		omp: { vars: ["KATA_OMP_DEBUG"] },
		opencode: { option: "debugFile", vars: ["KATA_OPENCODE_DEBUG"] },
		pi: { vars: ["KATA_PI_DEBUG", "KATA_OMP_DEBUG"], reason: "pi also loads omp's variable so one setting serves both" },
		dsh: { option: "debugFile", vars: ["KATA_DSH_DEBUG"] },
		hermes: { option: "debugFile", vars: ["KATA_HERMES_DEBUG"], order: "variable", reason: HERMES_VARIABLE } } },
	{ name: "liveInbox", kind: "switch", scope: "host", default: true, hosts: {
		claude: { option: "liveInbox", vars: ["KATA_CLAUDE_LIVE_INBOX"], order: "either-off", reason: EITHER_OFF },
		omp: { option: "liveInbox", vars: ["KATA_OMP_LIVE_INBOX"], order: "variable", reason: STORED_ONLY },
		pi: { vars: ["KATA_PI_LIVE_INBOX"] },
		dsh: { option: "liveInbox", vars: ["KATA_DSH_LIVE_INBOX"] } } },
	{ name: "sessionInbox", kind: "switch", scope: "host", default: true, hosts: {
		claude: { option: "sessionInbox", vars: ["KATA_CLAUDE_SESSION_INBOX"], order: "either-off", reason: EITHER_OFF },
		omp: { option: "sessionInbox", vars: ["KATA_OMP_SESSION_INBOX"], order: "variable", reason: STORED_ONLY },
		pi: { vars: ["KATA_PI_SESSION_INBOX"] } } },
	{ name: "refLinks", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "refLinks", vars: ["KATA_CLAUDE_REF_LINKS"], order: "either-off", reason: EITHER_OFF } } },
	{ name: "workflowItems", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "workflowItems", vars: ["KATA_CLAUDE_WORKFLOW_ITEMS"], order: "either-off", reason: EITHER_OFF } } },
	{ name: "contract", kind: "switch", scope: "host", default: true, hosts: {
		claude: { option: "contract", default: false, reason: "Kata's hook owns the contract there (#152)" },
		dsh: { option: "contract", reason: "dsh has no hook installer; the plugin supplies the contract" } } },
	{ name: "delegates", kind: "switch", scope: "host", default: true, hosts: { codex: { vars: ["KATA_CODEX_DELEGATES"], reason: "Codex encrypts a spawn's message, so a spawn naming no item cannot be matched" } } },
	{ name: "todoTool", kind: "text", scope: "host", default: "todo_write", hosts: { dsh: { option: "todoTool" } } },
	{ name: "subagentTool", kind: "text", scope: "host", default: "subagent", hosts: { dsh: { option: "subagentTool" } } },
	// Hermes: the profile's whole tracking, read by the Python shim before any sidecar starts, and the Node that runs the sidecar.
	hermesSwitch("tracking", "KATA_HERMES_TRACKING"),
	{ name: "node", kind: "text", scope: "host", default: "", hosts: { hermes: { option: "node" } } },
	// Where a Hermes session runs: a cron job, a messaging gateway, a kanban worker. Each surface can be left untracked.
	hermesSwitch("cron", "KATA_HERMES_CRON"),
	hermesSwitch("gateway", "KATA_HERMES_GATEWAY"),
	hermesSwitch("kanban", "KATA_HERMES_KANBAN"),
];

export const settingByName = (name: string): Setting | undefined => SETTINGS.find(setting => setting.name === name);
export const settingByEnv = (env: string): Setting | undefined => SETTINGS.find(setting => setting.env === env);
/** The host's names for its executable setting, option first, as a fix names them: `kataExecutable or KATA_CLAUDE_EXECUTABLE`. */
export const executableSettingOf = (host: HostId): string => { const h = settingByName("executable")!.hosts[host]!; return [h.option, ...(h.vars ?? [])].filter(Boolean).join(" or "); };
export const settingsOf = (host: HostId): Setting[] => SETTINGS.filter(setting => host in setting.hosts);
// The variables a host reads for a setting, in read order.
export const varsOf = (setting: Setting, host: HostId): readonly string[] => setting.hosts[host]?.vars ?? (setting.env ? [setting.env] : []);
// The default on a host: its own where it differs.
export const defaultOf = (setting: Setting, host: HostId): boolean | string => setting.hosts[host]?.default ?? setting.default;

const shown = (value: unknown) => { const text = JSON.stringify(value) ?? String(value); return text.length > 40 ? `${text.slice(0, 37)}...` : text; };

// A switch's reading. Unset or blank: nothing. Unreadable: no value and a warning (`${label} is not on/off`); the caller says what it
// treated it as. `accepts` are further on-words (refGuard's `block`).
export function readSwitch(label: string, value: unknown, accepts: readonly string[] = []): { on?: boolean; warning?: string } {
	if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return {};
	if (typeof value === "string" && accepts.includes(value.trim().toLowerCase())) return { on: true };
	const on = switchValue(value);
	return on === undefined ? { warning: `${label} is not on/off` } : { on };
}

export type Reading = { value: boolean | string; source: Source; warnings: string[] };
type Candidate = { source: Source; value: boolean | string; name: string; of: string };

// A setting's value on a host, the source that decided it (`default`: none is set) and what was wrong with the sources. A warning about
// two sources that disagree is skipped when the one that lost holds the default (an option that repeats it says nothing).
export function readSetting(setting: Setting, host: HostId, from: { options?: Record<string, unknown>; variable(name: string): unknown }): Reading {
	const hostSetting = setting.hosts[host] ?? {};
	const fallback = defaultOf(setting, host);
	const order = hostSetting.order ?? "option";
	const warnings: string[] = [];
	const sources: { source: Source; raw: unknown; name: string; of: string; label: string }[] = [];
	const key = hostSetting.option;
	const option = key !== undefined && from.options && key in from.options ? [{ source: "option" as Source, raw: from.options[key], name: key, of: `${key} option`, label: `${key} option` }] : [];
	const variables = varsOf(setting, host).map(name => { const raw = from.variable(name); return { source: `env:${name}` as Source, raw, name, of: `${name}=${shown(raw)}`, label: name }; });
	sources.push(...order === "variable" ? [...variables, ...option] : [...option, ...variables]);
	const candidates: Candidate[] = [];
	const unreadable: string[] = [];
	for (const entry of sources) {
		if (setting.kind === "switch") {
			const label = entry.source === "option" ? `${entry.label} ${shown(entry.raw)}` : `${entry.label}=${shown(entry.raw)}`;
			const read = readSwitch(label, entry.raw, setting.accepts);
			if (read.warning) unreadable.push(read.warning);
			if (read.on !== undefined) candidates.push({ source: entry.source, value: read.on, name: entry.name, of: entry.of });
		} else if (entry.source === "option") {
			if (entry.raw === undefined || entry.raw === null) continue;
			if (typeof entry.raw !== "string") { warnings.push(`${entry.name} must be text, not ${shown(entry.raw)}; it is ignored`); continue; }
			const text = trimmed(entry.raw);
			if (text !== undefined) candidates.push({ source: entry.source, value: text, name: entry.name, of: entry.of });
		} else if (typeof entry.raw === "string") {
			// Under `variable`, a variable that is set decides even when blank: that is how a launch clears a stored value.
			const text = entry.raw.trim();
			if (text || order === "variable") candidates.push({ source: entry.source, value: text, name: entry.name, of: entry.of });
		}
	}
	const winner = order === "either-off" ? candidates.find(c => c.value === false) ?? candidates[0] : candidates[0];
	const value = winner?.value ?? fallback;
	if (order !== "either-off" && winner && winner.value !== "") {
		// Two variables of one host (pi's own and omp's alias) are a fallback chain, not a conflict: only the option against a variable is.
		const loser = candidates.find(c => c !== winner && c.value !== winner.value && c.value !== fallback && (c.source === "option" || winner.source === "option"));
		if (loser) warnings.push(`${winner.of} wins over ${loser.source === "option" ? `the ${loser.of}` : loser.of}`);
	}
	const word = (on: boolean) => on ? "on" : "off";
	return {
		value,
		source: winner?.source ?? "default",
		warnings: [...unreadable.map(text => `${text}; treated as ${word(value === true)}`), ...warnings],
	};
}

// A reading in the form the core's `env(name)` expects: a switch as `on` or `off`, text as it is; nothing when no source is set (the core then reads the variable itself).
export const coreValue = (setting: Setting, reading: Reading): string | undefined =>
	reading.source === "default" ? undefined : setting.kind === "switch" ? (reading.value ? "on" : "off") : String(reading.value);

// What `/kata status` shows of a host's settings: where each non-default value came from, and every warning (an unreadable value,
// two sources that disagree, another host's variable set while this host's own are not).
export function settingsReport(host: HostId, from: { options?: Record<string, unknown>; variable(name: string): unknown }, extra: readonly string[] = []): { sources: Partial<Record<string, Source>>; warnings: string[] } {
	const sources: Partial<Record<string, Source>> = {};
	const warnings: string[] = [];
	for (const setting of settingsOf(host)) {
		const reading = readSetting(setting, host, from);
		if (reading.source !== "default" && reading.value !== defaultOf(setting, host)) sources[setting.name] = reading.source;
		warnings.push(...reading.warnings);
		if (reading.source !== "default" || reading.warnings.length) continue;
		const own = varsOf(setting, host);
		const key = setting.hosts[host]?.option;
		if (key !== undefined && from.options?.[key] !== undefined && from.options[key] !== null) continue;
		for (const other of HOSTS) {
			if (other === host || !setting.hosts[other]) continue;
			const foreign = varsOf(setting, other).find(name => !own.includes(name) && trimmed(from.variable(name)) !== undefined);
			if (foreign) { warnings.push(`${foreign} is set, but this is ${host}: ${setting.name} reads ${own.join(" or ")}`); break; }
		}
	}
	return { sources, warnings: [...warnings, ...extra] };
}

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
export type Exec = (file: string, args: string[], options: { cwd: string; timeout: number; ctx?: any; env?: Record<string, string>; input?: string }) => Promise<ExecResult>;
