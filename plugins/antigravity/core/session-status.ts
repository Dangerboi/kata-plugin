// Generated from core/session-status.ts; edit there.
import { hookFix, hookText, type AgentHook } from "./agent-hook";
import type { InboxCounts } from "./inbox";
import { FIX_INSTALL, FIX_UPGRADE, isKataCode, isUnusable, MINIMUM_VERSION, outageKindOf } from "./kata-cli";
import { squeeze } from "./model";
import { messageOf } from "./platform";
import { quoteIfNeeded } from "./shell-lex";
import { heldHubOutageLine } from "./wording";

// Nothing here runs Kata.

/** Kata could not be started, or ran and did not answer (a down daemon, a timeout). */
export type Outage = "notRun" | "unreachable";
type KataFault = Outage | "below" | "unproven";
/** `setting`: the host's name for its executable setting. */
export function fixFor(fault: KataFault, setting: string): string {
	return fault === "notRun" ? `Install Kata ${MINIMUM_VERSION} or later, or set ${setting} to its path.`
		: fault === "unreachable" ? "Run kata doctor to see why."
		: fault === "below" ? FIX_UPGRADE : FIX_INSTALL;
}

export type SessionView = {
	workspace: string; scope: string; outage: string; outageKind?: Outage; project?: string; chosenLater?: boolean;
	// The held Kata step failed on a hub outage and is retried on a backoff; `parent` is the plan parent it holds.
	hubOutage?: { parent?: string };
	actor?: string; actorError?: string; actorLocal?: boolean; teammate: string; teammateDefault?: boolean;
	inbox: { address?: string; derived?: true; none?: "unset" | "personal"; /** The switch is on but Kata names the actor from this source, not its daemon: no address was derived. */ unconfirmed?: string; delivery?: "live" | "per prompt" | "failed" | "kata"; code?: string };
	refs: string[]; contract: "off" | "not-fetched" | number; contractError?: string; contractSource?: string; /** `contractSource` names no file: Kata uses its built-in contract. */ contractMissing?: true; counts?: InboxCounts;
	// `sources`: where each non-default value came from (a registry name to `option` or `env:NAME`); `warnings`: what was wrong with the sources.
	settings: { executable: string; executableSetting: string; refGuard: boolean; liveInbox: boolean; debug: boolean; contractSource?: string; sources?: Partial<Record<string, string>>; warnings?: readonly string[] };
	// What Kata's own hook reports, read only when the plugin leaves the contract (or the inbox) to it; `hookHarness` names the harness asked.
	hook?: AgentHook; hookHarness?: string;
	// Why Kata cannot serve the session, when it cannot (see `startupProblemOf`).
	problem?: StartupProblem;
	// Who writes session attention, when the host asked: this plugin, or what Kata's own hook read says.
	attention?: "plugin" | AgentHook;
	// Kata's hook writes attention for the host's ref (`KATA_REF`) and the plugin for every other ref.
	attentionSplit?: boolean;
	// The attention row as a host that decides session attention outside the core's attention words it (`ViewOptions.attentionRow`).
	attentionRow?: string;
	// The host's todo backend, where the host has that setting and it can be read.
	todoBackend?: string;
	// `kata`: what the compatibility check learned (absent: Kata never answered it); `host`: the host's own name and version, where it exposes one.
	versions: { plugin?: string; kata?: { version?: string; meets?: boolean }; host?: string; hostBelow?: string };
};
// What a host tells `/kata status` of itself. `attention`: show who writes session attention (a host whose attention follows Kata's status); `harness`: the harness Kata's agent hook is read for when the plugin leaves the contract
// (or the inbox) to it; `adapterLoaded`: the host knows Kata's adapter is loaded for the folder, whatever the offline status says.
// `attentionRow`: the attention row's text from a host that writes session attention outside the core's attention (OpenCode's opt-in start).
// `hook`: what supplies the contract, from a host that knows better than Kata's offline status (OpenCode's adapter registry, when it cannot be read).
export type ViewOptions = { attention?: boolean; context?: boolean; nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean; host?: string; hostBelow?: string; attentionRow?: string; hook?: AgentHook; todoBackend?: string };
// `native`: the host leaves the inbox to Kata; `unsupplied`: Kata's hook was read and does not supply it, or the read failed (`unknown`); `text` is what it said.
export type InboxView = { address?: string; none?: "unset" | "personal"; unconfirmed?: string; text?: string; counts?: InboxCounts; failed?: string; code?: string; native?: true; unsupplied?: { kind: "none" | "unknown"; text: string } };

/** `priority`: the lowest priority to list, 0 the highest; with it a ticket without a priority is not listed. */
export type ReadyFilter = { label?: string; priority?: number };
// The unowned tickets of `project` that are ready to work on, first the one to take first. `noProject`: Kata has no project for this folder; `leftOut`: how many the priority filter kept out.
export type ReadyView = ReadyFilter & { project?: string; noProject?: true; leftOut?: number; tickets: readonly { ref: string; title: string; priority?: number | null; labels?: readonly string[] }[] };

export const supplies = (hook: AgentHook | undefined): boolean => !hook || hook.kind === "hook" || hook.kind === "loaded";

export const KATA_SUBCOMMANDS = ["status", "inbox", "refresh", "ready"] as const;
type KataSubcommand = (typeof KATA_SUBCOMMANDS)[number];
// No `<label>`: a host that draws the usage as Markdown would take it for an HTML tag.
const READY_FLAGS = "[--label LABEL] [--priority P0-P4]";
export const KATA_SUBCOMMAND_HELP: Record<KataSubcommand, string> = {
	status: "Show this session's actor, inbox, refs, contract and settings",
	inbox: "Show this session's inbox",
	refresh: "Reload this session's plan from Kata",
	// The flags come first: pi cuts the end off at 80 columns.
	ready: `${READY_FLAGS}: list the unowned tickets ready to work on`,
};
/** The subcommands as a usage line or an argument hint writes them. */
export const KATA_USAGE_WORDS: readonly string[] = KATA_SUBCOMMANDS.map(word => word === "ready" ? `ready ${READY_FLAGS}` : word);
// The tickets `/kata ready` lists; the rest are counted.
const READY_SHOWN = 10;
const SHELL_PLAIN = /^[\w.:@/][\w.:@/-]*$/;
const PLAN_REFRESHED = "Kata plan refreshed.";
const PLAN_NOT_REFRESHED = "Kata plan could not be refreshed.";
export const USAGE = `Usage: /kata [${KATA_USAGE_WORDS.join("|")}]`;
export const KATA_DESCRIPTION = "Show this session's Kata actor, inbox, refs and contract, or the tickets ready to work on";
export const MAIN_ONLY = "/kata answers in the main session only.";
/** How to select Kata as omp's todo backend. */
export const PICK_KATA_BACKEND = "Pick Kata under /settings → Tools → Todos → Todo Backend.";

/** The filters after `ready`; undefined for a word that is no flag, an unknown or repeated flag, and a missing or wrong value. */
function readyFilter(words: readonly string[]): ReadyFilter | undefined {
	const filter: ReadyFilter = {};
	for (let i = 0; i < words.length; i += 2) {
		const flag = words[i], value = words[i + 1];
		if (!value || value.startsWith("--")) return undefined;
		if (flag === "--label" && filter.label === undefined) filter.label = value;
		else if (flag === "--priority" && filter.priority === undefined && /^p?[0-4]$/i.test(value)) filter.priority = Number(value.at(-1));
		else return undefined;
	}
	return filter;
}

/** Empty args are `status`; only `ready` takes words after it, its filters. Anything else is undefined (the usage, with no Kata call). */
export function parseKataCommand(args: string): { sub: KataSubcommand; filter?: ReadyFilter } | undefined {
	const [word, ...more] = squeeze(args ?? "").split(" ");
	if (!word) return { sub: "status" };
	if (word === "ready") {
		const filter = readyFilter(more);
		return filter && { sub: word, filter };
	}
	if (more.length || !(KATA_SUBCOMMANDS as readonly string[]).includes(word)) return undefined;
	return { sub: word as KataSubcommand };
}

export type Completion = { value: string; label: string; description: string };
/** Static: no Kata call. */
export function completions(help: Readonly<Record<string, string>>, prefix: string): Completion[] | null {
	const word = (prefix ?? "").trimStart();
	if (/\s/.test(word)) return null;
	const found = Object.entries(help).filter(([name]) => name.startsWith(word)).map(([name, description]) => ({ value: name, label: name, description }));
	return found.length ? found : null;
}

const firstLine = (text: string) => text.split("\n")[0]!.trim();
const noInbox = (none: "unset" | "personal" | undefined, unconfirmed: string | undefined) =>
	unconfirmed !== undefined ? `no session address: ${unconfirmed ? `Kata names the actor from ${unconfirmed}, not its daemon` : "Kata did not say where the actor comes from"}`
		: none === "personal" ? "KATA_INBOX_USER names a personal inbox; set it to <user>/<name>" : "KATA_INBOX_USER is unset";
/** Kata sends replies to its own comments to `<actor>/<teammate>`. */
function derivedHint(address: string, teammate: string): string {
	const slash = address.indexOf("/"), actor = slash >= 0 ? address.slice(0, slash) : address;
	if (slash >= 0 && teammate.trim() === address.slice(slash + 1).trim()) return "";
	return ` · replies to this session's own comments go to ${teammate.trim() ? `${actor}/${teammate.trim()}` : actor}, not here`;
}
/** Kata sends replies to a comment's `actor/teammate`. */
function teammateHint(address: string | undefined, teammate: string): string {
	const name = address?.includes("/") ? address.slice(address.indexOf("/") + 1).trim() : "";
	if (!name || teammate.trim() === name) return "";
	return teammate ? ` · KATA_TEAMMATE=${teammate} differs from ${name}; set KATA_TEAMMATE=${name} to receive replies to your comments`
		: ` · set KATA_TEAMMATE=${name} to receive replies to your comments`;
}
const others = (n: number) => `${n} request${n === 1 ? "" : "s"} from another actor not shown`;
const DELIVERY = { live: "live", "per prompt": "per prompt", failed: "last read failed", kata: "kata supplies it" } as const;

function versionsText({ plugin, kata, host, hostBelow }: SessionView["versions"]): string {
	const release = !kata ? "unknown"
		: kata.version === undefined ? "unproven (reports no version)"
		: kata.meets === false ? `${kata.version.replace(/^v/, "")} (below ${MINIMUM_VERSION})`
		: kata.meets === undefined ? `${kata.version} (unproven)`
		: kata.version.replace(/^v/, "");
	return [...plugin ? [`plugin ${plugin}`] : [], `kata ${release}`, ...host ? [hostBelow ? `${host} (below ${hostBelow})` : host] : []].join(" · ");
}

const refusedFault = (kata: SessionView["versions"]["kata"]): KataFault | undefined => !kata ? undefined : kata.meets === false ? "below" : kata.meets === undefined ? "unproven" : undefined;

/** The notice a host shows once at session start when Kata cannot serve the session. */
export type StartupProblem =
	| { kind: Outage; detail: string }
	| { kind: "below" | "unproven"; version?: string }
	| { kind: "hook"; hook: AgentHook; harness: string };
/** A view's Kata facts as a startup problem, in the one order of startup problems: an outage first, then a version below the minimum or not a release. */
export function startupProblemOf(outage: { kind?: Outage; detail: string }, kata: SessionView["versions"]["kata"]): StartupProblem | undefined {
	if (outage.kind) return { kind: outage.kind, detail: outage.detail };
	if (kata?.meets === false) return { kind: "below", version: kata.version };
	return kata && kata.meets === undefined && kata.version !== undefined ? { kind: "unproven", version: kata.version } : undefined;
}
/** A failed Kata call as a startup problem, with the release Kata last reported; undefined for an error that says nothing of Kata's availability. */
export function startupProblemOfError(error: unknown, kata: SessionView["versions"]["kata"]): StartupProblem | undefined {
	if (isUnusable(error)) return { kind: outageKindOf(error), detail: messageOf(error) };
	return isKataCode(error, "unsupported_version") ? { kind: kata?.meets === false ? "below" : "unproven", version: kata?.version } : undefined;
}
export const STATUS_POINTER = "/kata status for more.";
const hookNotice = ({ hook, harness }: Extract<StartupProblem, { kind: "hook" }>) => {
	const fix = hookFix(hook, harness) ?? `run kata agent-hook install ${harness}`;
	if (hook.kind === "outdated") return `Kata no longer counts its ${harness} hook as configured (one installed before Kata 0.27.0 skips forked sessions). ${fix.charAt(0).toUpperCase()}${fix.slice(1)}.`;
	return `Kata's contract hook is not set up for ${harness}, so the model gets no Kata contract. ${fix.charAt(0).toUpperCase()}${fix.slice(1)}.`;
};
/** The notice without its pointer to the status command, for a host that points to its own. */
export function startupProblemText(problem: StartupProblem, setting: string): string {
	return problem.kind === "notRun" || problem.kind === "unreachable"
		? `${problem.kind === "notRun" ? "Kata cannot be started" : "Kata is unreachable"} (${firstLine(problem.detail)}). ${fixFor(problem.kind, setting)}`
		: problem.kind === "below" ? `Kata ${problem.version ? `${problem.version.replace(/^v/, "")} is` : "is"} below the minimum ${MINIMUM_VERSION}. ${fixFor("below", setting)}`
		: problem.kind === "unproven" ? `Kata ${problem.version ?? "(no version)"} does not prove its release (minimum ${MINIMUM_VERSION}). ${fixFor("unproven", setting)}`
		: hookNotice(problem as Extract<StartupProblem, { kind: "hook" }>);
}
export const startupText = (problem: StartupProblem, setting: string): string => `${startupProblemText(problem, setting)} ${STATUS_POINTER}`;

export function statusText(view: SessionView): string {
	const setting = view.settings.executableSetting;
	const fixes: string[] = [];
	const down = view.scope === "down" && view.outageKind ? fixFor(view.outageKind, setting) : undefined;
	if (down) fixes.push(down);
	const hookFixText = view.hook && view.hookHarness ? hookFix(view.hook, view.hookHarness) : undefined;
	if (hookFixText) fixes.push(hookFixText.charAt(0).toUpperCase() + hookFixText.slice(1) + ".");
	const refused = refusedFault(view.versions.kata);
	const refusedFix = refused ? fixFor(refused, setting) : undefined;
	if (refusedFix) fixes.push(refusedFix);
	const backend = view.todoBackend, untracked = backend !== undefined && backend !== "kata";
	if (untracked) fixes.push(PICK_KATA_BACKEND);
	const where = view.scope === "down" ? `${view.workspace} (Kata unavailable${view.outage ? `: ${firstLine(view.outage)}` : ""})${down ? ` — ${down}` : ""}`
		: view.scope === "unbound" ? `${view.workspace} (not a Kata workspace — plans go to ${view.chosenLater ? "a project chosen at the first plan" : view.project ?? "the default project"})`
		: `${view.workspace}${view.project ? ` (project ${view.project})` : ""}`;
	const held = view.hubOutage ? ` — ${heldHubOutageLine(view.hubOutage.parent)}` : "";
	const supplied = view.hook && view.hookHarness ? hookText(view.hook, view.hookHarness) : undefined;
	const delivery = view.inbox.delivery === "kata" && supplied ? supplied : DELIVERY[view.inbox.delivery ?? "per prompt"];
	const inbox = view.inbox.address ? `${view.inbox.address} · ${delivery}${view.inbox.derived ? ` · this session's own address${derivedHint(view.inbox.address, view.teammate)}` : view.teammateDefault ? derivedHint(view.inbox.address, view.teammate) : teammateHint(view.inbox.address, view.teammate)}` : `none — ${noInbox(view.inbox.none, view.inbox.unconfirmed)}`;
	const counts = view.counts;
	const requests = !view.inbox.address ? "none"
		: view.inbox.delivery === "kata" ? supplies(view.hook) || !supplied ? "Kata supplies the inbox, without this plugin's actor filter" : supplied
		: view.inbox.delivery === "failed" ? `read failed${view.inbox.code ? `: ${view.inbox.code}` : ""}`
		: !counts ? "not read yet"
		: !counts.trusted && !counts.foreign ? "none"
		: [`${counts.trusted} trusted`, ...counts.foreign ? [others(counts.foreign)] : []].join(" · ");
	const from = !view.contractSource ? "" : view.contractMissing ? ` built in (${view.contractSource} does not exist)` : ` from ${view.contractSource}`;
	const contract = view.contract === "off" ? supplied ?? "off — kata agent-hook supplies it"
		: view.contract === "not-fetched" ? view.contractError ? `unavailable${from} — ${firstLine(view.contractError)}` : `not fetched yet${view.contractMissing ? ` — ${view.contractSource} does not exist, so Kata will use its built-in contract` : ""}`
		: `${view.contract} bytes${from}`;
	const attention = view.attentionRow ?? (view.attentionSplit ? `${view.attention !== "plugin" && view.attention?.kind === "loaded" ? "kata adapter" : "kata hook"} (KATA_REF); plugin (other refs)` : view.attention === "plugin" ? "plugin" : view.attention && view.hookHarness ? hookText(view.attention, view.hookHarness) + (view.attention.kind === "unknown" ? "; the plugin writes none" : "") : undefined);
	const on = (flag: boolean) => flag ? "on" : "off";
	const s = view.settings;
	const viaOf = (key: string) => { const source = s.sources?.[key]; return source ? ` (${source === "option" ? "option" : source.slice(4)})` : ""; };
	const rows: [string, string][] = [
		["workspace", where + held],
		["actor", view.actor === undefined ? `unknown${view.actorError ? ` (${firstLine(view.actorError)})` : ""}`
			: view.actorLocal ? `${view.actor} (not confirmed by Kata yet)` : view.actor],
		["teammate", view.teammate ? `${view.teammate}${view.teammateDefault ? " (default)" : ""}` : "none"],
		["inbox", inbox],
		["refs", view.refs.length ? view.refs.join(", ") : "none"],
		...backend !== undefined ? [["todos", untracked ? `${backend} — Kata is not tracking the todo list` : backend] as [string, string]] : [],
		["contract", contract],
		...attention ? [["attention", attention] as [string, string]] : [],
		["requests", requests],
		["settings", `executable=${s.executable}${viaOf("executable")} · ref guard ${on(s.refGuard)}${viaOf("refGuard")} · live inbox ${on(s.liveInbox)}${viaOf("liveInbox")} · debug ${on(s.debug)}${viaOf("debugFile")}${view.contract === "off" ? "" : ` · contract source ${s.contractSource ?? "built-in"}${viaOf("contractSource")}${view.contractMissing ? " — not found, built-in used" : ""}`}`],
		...s.warnings?.length ? [["warnings", s.warnings.join(" · ")] as [string, string]] : [],
		["versions", `${versionsText(view.versions)}${refusedFix ? ` — ${refusedFix}` : ""}`],
	];
	return [...rows.map(([label, value]) => `${label.padEnd(11)}${value}`), fixes.length ? `Next: ${fixes[0]}` : "More: kata doctor"].join("\n");
}

export function inboxText(result: InboxView): string {
	if (!result.address) return `No session inbox: ${noInbox(result.none, result.unconfirmed)}`;
	const name = JSON.stringify(result.address);
	if (result.failed !== undefined) return `Kata inbox read failed: ${firstLine(result.failed)}`;
	// When Kata supplies the inbox, the prompt carries every request: the foreign ones are not "not shown".
	if (result.native && result.unsupplied) {
		const { kind, text } = result.unsupplied;
		const why = kind === "unknown" ? `whether Kata supplies it here is unknown (${text})` : `Kata is not supplying it here (${text})`;
		return `Kata inbox for ${name}: ${why}; ${result.text ? "this plugin's trusted view:\n" + result.text.replace(/^\n/, "") : "this plugin's trusted view is empty"}`;
	}
	const foreign = !result.native && result.counts?.foreign ? `\n${others(result.counts.foreign)}` : "";
	const lines = (result.text ?? "").replace(/^\n/, "");
	const native = "Kata supplies the inbox without that filter";
	if (!lines) return result.native ? `Kata inbox for ${name}: this plugin's trusted view is empty; ${native}` : `Kata inbox for ${name} is empty${foreign}`;
	return `Kata inbox for ${name} (${result.native ? `this plugin's trusted view; ${native}` : "shown here only; the next prompt is unchanged"})\n${lines}${foreign}`;
}

const priorityOf = (priority: number | null | undefined) => typeof priority === "number" ? `P${priority}` : "–";
const lineOf = (text: string) => squeeze(text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " "));
// Text is drawn as written: any punctuation can mean something to one host's Markdown (a link, a formula, a colour), so all of it is escaped but
// `[` and `(`, whose escaped forms open a formula in omp and pi and which start nothing once the rest is escaped.
const escapeMarkdown = (text: string) => text.replace(/[!-')-/:-@\\\]-`{-~]/g, "\\$&");
/** What `/kata ready` answers: aligned plain text, and the same list as Markdown for a host that draws it. */
export function readyText({ project, label, priority, noProject, leftOut, tickets }: ReadyView): { text: string; markdown?: string } {
	if (noProject) return { text: "Kata has no project for this folder yet, so there are no tickets to list. Run kata init --project <name> to give it one." };
	const inProject = project ? ` in ${project}` : "";
	const upTo = priority === undefined ? "" : priority ? `P${priority} and up` : "P0";
	if (!tickets.length) {
		const lower = leftOut ? ` ${leftOut} ready ticket${leftOut === 1 ? " has" : "s have"} a lower priority or none.` : "";
		return { text: `No unowned ticket is ready to work on${inProject}${label ? ` with the label ${label}` : ""}${upTo && ` at ${upTo}`}.${lower}` };
	}
	const count = `${tickets.length} ticket${tickets.length === 1 ? "" : "s"} ready`, scope = (name?: string) => `unowned${name ? `, labelled ${name}` : ""}${upTo && `, ${upTo}`}`;
	// The heading names the project, so a row needs only the short id.
	const rows = tickets.slice(0, READY_SHOWN).map(t => ({ priority: priorityOf(t.priority), id: t.ref.slice(t.ref.lastIndexOf("#") + 1), title: lineOf(t.title), labels: t.labels ?? [] }));
	const start = `work on ${tickets[0]!.ref}`, more = tickets.length - rows.length;
	// `kata ready` has no priority filter, but its order puts the listed tickets first.
	const all = `kata ready --unowned --sort priority${project ? ` --project ${quoteIfNeeded(project, SHELL_PLAIN)}` : ""}${label ? ` --label ${quoteIfNeeded(label, SHELL_PLAIN)}` : ""}${upTo && ` --limit ${tickets.length}`}`;
	const width = Math.max(...rows.map(row => row.id.length)), labelled = rows.some(row => row.labels.length);
	return {
		text: [
			`${count}${inProject} (${scope(label)})`, "",
			...rows.map(row => `${row.priority.padEnd(3)} ${row.id.padEnd(width)}  ${row.title}${row.labels.length ? ` [${row.labels.join(", ")}]` : ""}`), "",
			...more ? [`${more} more: ${all}`] : [],
			`Start one by asking the agent: ${start}`,
		].join("\n"),
		markdown: [
			`**${count}**${project ? ` in **${escapeMarkdown(project)}**` : ""} · ${scope(label && escapeMarkdown(label))}`, "",
			`| | Ticket | Title |${labelled ? " Labels |" : ""}`, `|---|---|---|${labelled ? "---|" : ""}`,
			...rows.map(row => `| ${row.priority} | \`${row.id}\` | ${escapeMarkdown(row.title)} |${labelled ? ` ${row.labels.map(name => `\`${name}\``).join(" ")} |` : ""}`), "",
			...more ? [`**${more} more:** \`${all}\``, ""] : [],
			`Start one by asking the agent: \`${start}\``,
		].join("\n"),
	};
}

type KataStatusSource = {
	view(ctx: any, opts?: ViewOptions): Promise<SessionView>;
	inbox(ctx: any, opts?: { nativeInbox?: boolean; harness?: string; adapterLoaded?: boolean }): Promise<InboxView>;
	refreshPlan(ctx: any): Promise<boolean | string[]>;
	ready(ctx: any, filter?: ReadyFilter): Promise<ReadyView>;
};

/** What `/kata` answered. `failed`: Kata could not answer (`error` says why) or the plan could not be refreshed; a host shows `text` at its warning level, otherwise at its info level. `markdown`: the same answer for a host that draws Markdown. */
export type KataAnswer = { text: string; markdown?: string; failed: boolean; error?: unknown };

/** `context: false`: Kata supplies the contract; `nativeInbox`: Kata supplies the inbox, unfiltered. Each host passes what it knows. Never rejects: a failure of any kind is the answer. */
export async function kataCommand(session: KataStatusSource, ctx: any, args: string, opts: ViewOptions = {}): Promise<KataAnswer> {
	return answerKataCommand(async () => {
		const command = parseKataCommand(args);
		if (!command) return { text: USAGE, failed: false };
		const { sub, filter } = command;
		if (sub === "ready") return { ...readyText(await session.ready(ctx, filter)), failed: false };
		if (sub === "refresh") {
			const read = await session.refreshPlan(ctx);
			if (!read) return { text: PLAN_NOT_REFRESHED, failed: true };
			return { text: Array.isArray(read) ? `${PLAN_REFRESHED} Kata would not show ${read.join(", ")}.` : PLAN_REFRESHED, failed: false };
		}
		if (sub === "inbox") return { text: inboxText(await session.inbox(ctx, { nativeInbox: opts.nativeInbox, harness: opts.harness, adapterLoaded: opts.adapterLoaded })), failed: false };
		return { text: statusText(await session.view(ctx, opts)), failed: false };
	});
}

/** Runs what answers `/kata` for a host (a role lookup or an RPC before the call, say): any failure, the RPC's `{ type, message }` rejection included, is the answer. */
export async function answerKataCommand(answer: () => Promise<KataAnswer>): Promise<KataAnswer> {
	try { return await answer(); }
	catch (error) { return { text: `Kata could not answer /kata: ${messageOf(error)}`, failed: true, error }; }
}
