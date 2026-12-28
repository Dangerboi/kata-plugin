// Generated from core/settings.ts; edit there.
import { expandHome } from "./kata-toml";
import { LIMITS } from "./limits";
import { clip } from "./model";
import { trimmed, switchValue } from "./platform";
import { posixPath } from "./posix-path";

// The settings registry: every setting a host reads, from which sources, in which order, with which default. `readSetting` is
// the one reader, so a host's resolver is a thin wrapper, `/kata status` can say where each value came from and warn about a
// value it cannot read, and docs and tests check the table instead of restating it.
export const HOSTS = ["claude", "omp", "opencode", "pi", "dsh", "codex", "antigravity", "hermes"] as const;
export type HostId = (typeof HOSTS)[number];
// Which source decides when a host has an option and a variable. `option`: the first one set. `variable`: variables first.
// `either-off`: off if any source reads off (a switch whose option default says nothing).
export type Order = "option" | "variable" | "either-off";
export type Source = "default" | "option" | `env:${string}`;

interface HostSetting {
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
	// A file or folder: a leading `~/` is the home folder, which no shell expands in an option or a stored variable.
	path?: true;
	// What is wrong with a text value, as the rest of a warning; the value is used as it is.
	check?(value: string): string | undefined;
	// Extra on-words of a switch.
	accepts?: readonly string[];
	// Kata reads the variable too: a host that keeps it in an option also exports it to Kata.
	kataReads?: true;
	hosts: Partial<Record<HostId, HostSetting>>;
}
// Read by the adapters but not settings: set by a plugin for its own children, or by its tests.
export const INTERNAL_ENV = ["KATA_PI_PARENT", "KATA_CODEX_HOOK_BUDGET_MS"] as const;

const everyHost = (extra: Partial<Record<HostId, HostSetting>> = {}): Partial<Record<HostId, HostSetting>> =>
	Object.fromEntries(HOSTS.map(host => [host, extra[host] ?? {}]));
// The names Kata accepts for a teammate.
export const TEAMMATE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const teammateProblem = (value: string) => TEAMMATE_NAME.test(value) ? undefined : "is not a teammate name Kata accepts (1-64 letters, digits, dots, underscores or hyphens, starting with a letter or digit)";
const pollProblem = (value: string) => readSeconds(value) === undefined ? `is not a number of seconds; ${LIMITS.inboxPollMs / 1000} is used` : undefined;
const readSeconds = (raw: string | undefined): number | undefined => {
	const seconds = raw?.trim() ? Number(raw) : NaN;
	return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
};
const EITHER_OFF = "the option's default says nothing, so either source turning it off wins";
const STORED_ONLY = "omp stores only what the user set, so a variable set at launch beats it (tern-kata's KATA_OMP_LIVE_INBOX=0, #97)";
const JSON_TRUE = "a JSON true is the default and says nothing, so either source turning it off wins";
const HERMES_VARIABLE = "a KATA_* variable set for one launch overrides the profile's plugins.entries.kata.settings (#364)";
const OPT_IN = "Kata's own hook supplies the contract there unless the user opts in to the plugin supplying what that hook does not (#449)";
const hermesSwitch = (name: string, variable: string): Setting => ({ name, kind: "switch", scope: "host", default: true, hosts: { hermes: { option: name, vars: [variable], order: "variable", reason: HERMES_VARIABLE } } });

export const SETTINGS: readonly Setting[] = [
	{ name: "ref", env: "KATA_REF", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "ref" }, dsh: { option: "ref" } }) },
	{ name: "teammate", env: "KATA_TEAMMATE", kind: "text", scope: "shared", default: "", kataReads: true, check: teammateProblem, hosts: everyHost({ opencode: { option: "teammate" }, dsh: { option: "teammate" } }) },
	{ name: "author", env: "KATA_AUTHOR", kind: "text", scope: "shared", default: "", kataReads: true, hosts: everyHost({ opencode: { option: "author" }, dsh: { option: "author" } }) },
	{ name: "defaultProject", env: "KATA_DEFAULT_PROJECT", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "defaultProject" }, dsh: { option: "defaultProject" }, omp: { option: "defaultProject", order: "variable", reason: STORED_ONLY } }) },
	{ name: "contractSource", env: "KATA_CONTRACT_SOURCE", kind: "text", path: true, scope: "shared", default: "", hosts: { claude: { option: "contractSource" }, omp: { option: "contractSource", order: "variable", reason: STORED_ONLY }, pi: {}, dsh: {}, antigravity: {}, hermes: {} } },
	{ name: "refGuard", env: "KATA_REF_GUARD", kind: "switch", scope: "shared", default: true, accepts: ["block"], hosts: everyHost({
		claude: { option: "refGuard", order: "either-off", reason: "plugin.json gives the boolean a default of true, which cannot be told from a choice, so either source turning it off wins" },
		omp: { option: "refGuard", order: "variable", reason: STORED_ONLY },
		opencode: { option: "refGuard", order: "either-off", reason: JSON_TRUE },
		dsh: { option: "refGuard", order: "either-off", reason: JSON_TRUE } }) },
	{ name: "agentsviewLabels", env: "KATA_AGENTSVIEW_LABELS", kind: "switch", scope: "shared", default: true, hosts: everyHost() },
	{ name: "keepClaimExpiry", env: "KATA_KEEP_CLAIM_EXPIRY", kind: "switch", scope: "shared", default: false, hosts: everyHost() },
	{ name: "inboxUser", env: "KATA_INBOX_USER", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "inboxPollSeconds", env: "KATA_INBOX_POLL_SECONDS", kind: "text", scope: "shared", default: String(LIMITS.inboxPollMs / 1000), check: pollProblem, hosts: everyHost() },
	{ name: "closeTranscript", env: "KATA_CLOSE_TRANSCRIPT_ENABLED", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "httpTimeout", env: "KATA_HTTP_TIMEOUT", kind: "text", scope: "shared", default: "", hosts: everyHost() },
	{ name: "executable", kind: "text", path: true, scope: "host", default: "kata", hosts: {
		claude: { option: "kataExecutable", vars: ["KATA_CLAUDE_EXECUTABLE"] },
		omp: { vars: ["KATA_OMP_EXECUTABLE"] },
		opencode: { option: "executable", vars: ["KATA_OPENCODE_EXECUTABLE"] },
		pi: { vars: ["KATA_PI_EXECUTABLE", "KATA_OMP_EXECUTABLE"], reason: "pi also loads omp's variable so one setting serves both" },
		dsh: { option: "executable", vars: ["KATA_DSH_EXECUTABLE"] },
		codex: { vars: ["KATA_CODEX_EXECUTABLE"] },
		antigravity: { vars: ["KATA_EXECUTABLE"] },
		hermes: { option: "executable", vars: ["KATA_HERMES_EXECUTABLE"], order: "variable", reason: HERMES_VARIABLE } } },
	{ name: "debugFile", kind: "text", path: true, scope: "host", default: "", hosts: {
		codex: { vars: ["KATA_CODEX_DEBUG"] },
		antigravity: { vars: ["KATA_ANTIGRAVITY_DEBUG"] },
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
	{ name: "delegateEffort", kind: "text", scope: "host", default: "off", hosts: { omp: { option: "delegateEffort", vars: ["KATA_OMP_DELEGATE_EFFORT"], order: "variable", reason: STORED_ONLY } } },
	{ name: "sessionInbox", kind: "switch", scope: "host", default: true, hosts: {
		claude: { option: "sessionInbox", vars: ["KATA_CLAUDE_SESSION_INBOX"], order: "either-off", reason: EITHER_OFF },
		omp: { option: "sessionInbox", vars: ["KATA_OMP_SESSION_INBOX"], order: "variable", reason: STORED_ONLY },
		pi: { vars: ["KATA_PI_SESSION_INBOX"] } } },
	{ name: "refLinks", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "refLinks", vars: ["KATA_CLAUDE_REF_LINKS"], order: "either-off", reason: EITHER_OFF } } },
	{ name: "workflowItems", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "workflowItems", vars: ["KATA_CLAUDE_WORKFLOW_ITEMS"], order: "either-off", reason: EITHER_OFF } } },
	{ name: "contract", kind: "switch", scope: "host", default: true, hosts: {
		claude: { option: "contract", default: false, reason: "Kata's hook owns the contract there (#152)" },
		dsh: { option: "contract", reason: "dsh has no hook installer; the plugin supplies the contract" },
		codex: { vars: ["KATA_CODEX_CONTRACT"], default: false, reason: OPT_IN },
		opencode: { option: "contract", vars: ["KATA_OPENCODE_CONTRACT"], default: false, reason: OPT_IN },
		antigravity: { vars: ["KATA_ANTIGRAVITY_CONTRACT"], default: false, reason: OPT_IN } } },
	// Pi's plugin already supplies the contract and inbox when no Kata adapter does; the switch adds the session attention Kata's adapter would write.
	{ name: "attention", kind: "switch", scope: "host", default: false, hosts: { pi: { vars: ["KATA_PI_ATTENTION"] } } },
	{ name: "delegates", kind: "switch", scope: "host", default: true, hosts: { codex: { vars: ["KATA_CODEX_DELEGATES"], reason: "Codex encrypts a spawn's message, so a spawn naming no item cannot be matched" } } },
	// Hermes: the profile's whole tracking, read by the Python shim before any sidecar starts, and the Node that runs the sidecar.
	hermesSwitch("tracking", "KATA_HERMES_TRACKING"),
	{ name: "node", kind: "text", path: true, scope: "host", default: "", hosts: { hermes: { option: "node" } } },
	// Where a Hermes session runs: a cron job, a messaging gateway, a kanban worker. Each surface can be left untracked.
	hermesSwitch("cron", "KATA_HERMES_CRON"),
	hermesSwitch("gateway", "KATA_HERMES_GATEWAY"),
	hermesSwitch("kanban", "KATA_HERMES_KANBAN"),
];

export const settingByName = (name: string): Setting | undefined => SETTINGS.find(setting => setting.name === name);
export const executableSettingOf = (host: HostId): string => { const h = settingByName("executable")!.hosts[host]!; return [h.option, ...(h.vars ?? [])].filter(Boolean).join(" or "); };
export const settingsOf = (host: HostId): Setting[] => SETTINGS.filter(setting => host in setting.hosts);
export const varsOf = (setting: Setting, host: HostId): readonly string[] => setting.hosts[host]?.vars ?? (setting.env ? [setting.env] : []);
export const defaultOf = (setting: Setting, host: HostId): boolean | string => setting.hosts[host]?.default ?? setting.default;

const shown = (value: unknown) => { const text = JSON.stringify(value) ?? String(value); return text.length > 40 ? `${clip(text, 37)}...` : text; };

function readSwitch(label: string, value: unknown, accepts: readonly string[] = []): { on?: boolean; warning?: string } {
	if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return {};
	if (typeof value === "string" && accepts.includes(value.trim().toLowerCase())) return { on: true };
	const on = switchValue(value);
	return on === undefined ? { warning: `${label} is not on/off` } : { on };
}

export type Reading = { value: boolean | string; source: Source; warnings: string[] };
type Candidate = { source: Source; value: boolean | string; name: string; of: string };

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
	const expanded = (text: string) => setting.path ? expandHome({ path: posixPath, home: trimmed(from.variable("HOME")) ?? trimmed(from.variable("USERPROFILE")) }, text) : text;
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
			if (text !== undefined) candidates.push({ source: entry.source, value: expanded(text), name: entry.name, of: entry.of });
		} else if (typeof entry.raw === "string") {
			// Under `variable`, a variable that is set decides even when blank: that is how a launch clears a stored value.
			const text = entry.raw.trim();
			if (text || order === "variable") candidates.push({ source: entry.source, value: expanded(text), name: entry.name, of: entry.of });
		}
	}
	const winner = order === "either-off" ? candidates.find(c => c.value === false) ?? candidates[0] : candidates[0];
	const value = winner?.value ?? fallback;
	if (order !== "either-off" && winner && winner.value !== "") {
		const loser = candidates.find(c => c !== winner && c.value !== winner.value && c.value !== fallback && (c.source === "option" || winner.source === "option"));
		if (loser) warnings.push(`${winner.of} wins over ${loser.source === "option" ? `the ${loser.of}` : loser.of}`);
	}
	const problem = winner?.value ? setting.check?.(String(winner.value)) : undefined;
	if (problem) warnings.push(`${winner!.of} ${problem}`);
	const word = (on: boolean) => on ? "on" : "off";
	return {
		value,
		source: winner?.source ?? "default",
		warnings: [...unreadable.map(text => `${text}; treated as ${word(value === true)}`), ...warnings],
	};
}

const coreValue = (setting: Setting, reading: Reading): string | undefined =>
	reading.source === "default" ? undefined : setting.kind === "switch" ? (reading.value ? "on" : "off") : String(reading.value);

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


export interface HostFacts {
	// Every hook runs in a process of its own, so nothing the core learns in one is there in the next: the record of what an actor ran and wrote (`./actor-record`) cannot be kept.
	perHook?: true;
	// The prefix of the session inbox address the host derives (`<actor>/<prefix>-<folder>-<session>`); absent: none is derived.
	inboxPrefix?: string;
	// The main session writes as a teammate of its own when `KATA_TEAMMATE` is unset: its derived address's name, else the prefix (see `bind` in core/kata-core.ts).
	defaultTeammate?: true;
	// The harness Kata's `agent-hook attention-native` is told. Kata has no target for omp or dsh and refuses a name it does not know; with `--session` given the name only selects the payload parsing and feeds the owner hash, so pi's, the closest, stands in.
	attentionHarness?: string;
	// Kata has no transcript reader for this host: a close the plugin runs, and one a delegate's command makes, records no session (the recording is switched off).
	noTranscript?: true;
	// What precedes a session id in AgentsView: a delegate's session and the lead's. Absent: AgentsView lists no session of the host.
	archive?: { delegate: string; lead: string };
	// What `kata agent-hook status <host>` reports beyond the contract. `attention`: where the status keeps session attention (absent: not read).
	// `directions`: for `status-rows`, the attention directions the host needs Kata's hook to write for it to count as complete (a host whose end Kata's launcher writes lists only `start`).
	agentHook?: { attention: "workspace-entries" } | { attention: "status-rows"; directions: readonly ("start" | "end")[] };
}
export const HOST_FACTS = {
	claude: { inboxPrefix: "cc", archive: { delegate: "agent-", lead: "" }, agentHook: { attention: "workspace-entries" } },
	omp: { inboxPrefix: "omp", defaultTeammate: true, attentionHarness: "pi", archive: { delegate: "omp:", lead: "omp:" } },
	opencode: { archive: { delegate: "opencode:", lead: "opencode:" } },
	pi: { inboxPrefix: "pi", defaultTeammate: true, archive: { delegate: "pi:", lead: "pi:" } },
	dsh: { inboxPrefix: "dsh", attentionHarness: "pi", noTranscript: true },
	codex: { perHook: true, inboxPrefix: "codex", agentHook: { attention: "status-rows", directions: ["start", "end"] } },
	antigravity: { perHook: true, agentHook: { attention: "status-rows", directions: ["start"] } },
	hermes: { inboxPrefix: "hermes" },
} as const satisfies Record<HostId, HostFacts>;
/** The facts of a harness name, which is a host id for every host Kata's agent hook knows; undefined for any other name. */
export const factsOf = (harness: string): HostFacts | undefined => (HOST_FACTS as Record<string, HostFacts | undefined>)[harness];
// The id AgentsView lists a delegate's session under: the host's own session id behind the prefix AgentsView gives that host's sessions (`HOST_FACTS`).
export const archiveId = (namespace: string, sessionId: string): string | undefined => { const archive = factsOf(namespace)?.archive; return archive ? `${archive.delegate}${sessionId}` : undefined; };
// The id AgentsView lists a lead's session under: Claude Code's own session id as it is, the other hosts' behind their prefix.
export const leadArchiveId = (namespace: string, sessionId: string): string | undefined => { const archive = factsOf(namespace)?.archive; return archive ? `${archive.lead}${sessionId}` : undefined; };

export function inboxPollMs(raw: string | undefined): number {
	const seconds = readSeconds(raw);
	return seconds === undefined ? LIMITS.inboxPollMs : seconds * 1000;
}

type SettingsFrom = { options?: Record<string, unknown>; variable(name: string): unknown };
export interface HostSettings {
	readonly host: HostId;
	value(name: string): boolean | string;
	on(name: string): boolean;
	readonly executable: string;
	readonly debugFile: string | undefined;
	/** The core's `env(name)`: the reading of a setting this host keeps an option for, as the core parses it; nothing for any other (the core then reads the variable from the host's platform, which a host with per-session variables overlays). */
	env(name: string): string | undefined;
	/** The settings Kata itself reads that this host keeps in an option, for the environment of every Kata process the host runs. */
	readonly kataEnv: Record<string, string>;
	/** For `/kata status`: where each non-default value came from, and what was wrong with the sources, an option the host does not have included. */
	report(): { sources: Partial<Record<string, Source>>; warnings: string[] };
}

const byEnv = new Map(SETTINGS.flatMap(setting => setting.env ? [[setting.env, setting] as const] : []));

function unknownOptions(host: HostId, options: Record<string, unknown>): string[] {
	const known = settingsOf(host).flatMap(setting => setting.hosts[host]?.option ?? []);
	return Object.keys(options).filter(key => !known.includes(key)).map(key => {
		const near = known.find(option => option.toLowerCase() === key.toLowerCase());
		return `${key} is not an option${near ? `; did you mean ${near}?` : ""}`;
	});
}

/**
 * A host's settings as the registry reads them. `from` says where the host's options come from (`options`, read at each call, so a host
 * whose store changes passes a getter; none for a host with no options) and its variables. `notes`: further warnings of `report`.
 */
export function hostSettings(host: HostId, from: SettingsFrom, notes: () => readonly string[] = () => []): HostSettings {
	const read = (name: string) => readSetting(settingByName(name)!, host, from);
	const hasOptions = settingsOf(host).some(setting => setting.hosts[host]?.option);
	return {
		host,
		value: name => read(name).value,
		on: name => read(name).value === true,
		get executable() { return String(read("executable").value); },
		get debugFile() { return String(read("debugFile").value) || undefined; },
		env(name) {
			const setting = byEnv.get(name);
			return setting?.hosts[host]?.option ? coreValue(setting, readSetting(setting, host, from)) : undefined;
		},
		get kataEnv() {
			return Object.fromEntries(SETTINGS.flatMap(setting => {
				const found = setting.kataReads && setting.hosts[host]?.option ? coreValue(setting, readSetting(setting, host, from)) : undefined;
				return found === undefined ? [] : [[setting.env!, found]];
			}));
		},
		report() {
			const { sources, warnings } = settingsReport(host, from, notes());
			return { sources, warnings: [...hasOptions && from.options ? unknownOptions(host, from.options) : [], ...warnings] };
		},
	};
}
