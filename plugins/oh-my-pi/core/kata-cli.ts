// Generated from core/kata-cli.ts; edit there.
import { kataWait, LIMITS } from "./limits";
import { type KataIssue, type KataShow } from "./model";
import { messageOf, type Exec, type ExecResult, type PathOps } from "./platform";
import { asksList, NO_NAMES, projectOf, type Names } from "./refs";
import { TEAMMATE_NAME } from "./settings";

// A failed Kata call. Kata's own error envelope (`--json`: {error:{kind,code,
// hint,message,exit_code,data}}) and its documented exit code are kept so callers
// branch on them, never on message wording.
export class KataError extends Error {
	constructor(message: string, readonly info: {
		exit: number;
		code?: string; // the envelope's error code, e.g. project_not_initialized
		data?: Record<string, unknown>; // the envelope's structured data, e.g. {alias} or {project} on project_not_initialized
		killed?: boolean;
		notRun?: boolean; // Kata never ran: missing executable
		detail?: string; // what Kata (or its output) said of the failure, without the plugin's own words around it
		check?: string; // the message's last words, naming the configured value behind the failure
	}) { super(message); }
	get code() { return this.info.code; }
	get unusable() { return Boolean(this.info.notRun || this.info.killed || this.info.code === "daemon_unavailable" || this.info.exit === 7); }
}
// A call the host's deadline refused to start (`env.abandoned`): Kata never ran, so a caller treats it like an unreachable Kata and keeps what it holds saved.
class KataAbandoned extends KataError {
	constructor(message = "kata call not started: the host's cleanup deadline has passed") { super(message, { exit: -1, code: "abandoned", notRun: true }); }
}
// A write the client refused to start after `freeze()`: the host has saved and is ending, and a write now would land in Kata without being in the save.
export class KataFrozen extends KataAbandoned {
	constructor() { super("kata write not started: the host has saved its state and is ending"); }
}
// Kata's error envelope of a failed call. Kata may print warning lines (e.g. a skipped transcript) before it: it is always the last line.
export const envelopeOf = (result: { stdout?: string; stderr?: string }): { code?: string; message?: string; data?: unknown } | undefined =>
	[result.stdout, result.stderr].map(text => { try { return JSON.parse((text ?? "").trim().split("\n").pop() ?? "").error; } catch { return undefined; } }).find(e => e && typeof e === "object");

// A value the user set that Kata is given: the name they set it under, and the value.
type Configured = { name: string; value: string };
export type ConfiguredValues = { ref?: Configured; project?: Configured; teammate?: Configured };

// Which configured value a refused call was refused for, read from the call and Kata's error code, never from its wording.
function blamed({ ref, project, teammate }: ConfiguredValues, args: string[], exit: number, code: string | undefined, data: Record<string, unknown> | undefined): Configured | undefined {
	const flag = args.indexOf("--teammate");
	// Exit 3 is Kata's validation error.
	if (exit === 3 && teammate && !TEAMMATE_NAME.test(teammate.value) && (flag < 0 || args[flag + 1] === teammate.value)) return teammate;
	if (ref && args.includes(ref.value) && (code === "issue_not_found" || code === "project_not_initialized" || (exit === 3 && args[0] === "show"))) return ref;
	return project && code === "project_not_initialized" && data?.project === project.value ? project : undefined;
}

export const isUnusable = (error: unknown) => error instanceof KataError && error.unusable;
export const isKataCode = (error: unknown, code: string) => error instanceof KataError && error.code === code;
export const kataErrorOf = (error: unknown): KataError | undefined => error instanceof KataError ? error : error instanceof Error && error.cause !== undefined ? kataErrorOf(error.cause) : undefined;
export const outageOf = (error: unknown): boolean => isUnusable(error) || (error instanceof Error && error.cause !== undefined && outageOf(error.cause));
// Refusals that pass with no change to what was sent: another try may succeed. Kata 0.24 to 0.26 report a hub outage as a plain failure with `federation_offline`.
export const passingRefusal = (error: unknown) => outageOf(error) || ["revision_conflict", "federation_offline", "internal", "claim_required", "claim_denied", "claim_expired", "claim_not_held", "project_archived"].includes(kataErrorOf(error)?.code ?? "");
// Refusals another try gets again and that wrote nothing. A failure with a code not named here, or with none, may pass or may have written.
// Refusals another try gets again and that wrote nothing: Kata's validation (exit 3, often with no code) and what it cannot find. Any other failure may pass or may have written.
export const lastingRefusal = (error: unknown) => { const found = kataErrorOf(error); return !!found && !found.unusable && (found.info.exit === 3 || found.code === "issue_not_found" || found.code === "project_not_found"); };
// Text as Kata gets it: an argument cannot hold a NUL, so none is sent, and what Kata returns is compared with this.
export const sendable = (text: string) => text.includes("\0") ? text.replaceAll("\0", "") : text;
// A reason on one line, cut to `max` characters of Kata's words; the `check` naming a configured value is kept whole after them.
export const reasonOf = (error: unknown, max = 200, text: string = messageOf(error)): string => {
	const check = kataErrorOf(error)?.info.check ?? "";
	const words = check && text.endsWith(check) ? text.slice(0, -check.length) : text;
	return Array.from(words.replace(/\s+/g, " ").trim()).slice(0, max).join("") + check;
};
// Kata never started (missing executable) is a setup problem; an abandoned call and everything else unusable is Kata not answering.
export const outageKindOf = (error: unknown): "notRun" | "unreachable" => { const found = kataErrorOf(error); return found?.info.notRun && !(found instanceof KataAbandoned) ? "notRun" : "unreachable"; };
// A federated spoke whose hub cannot be reached while the local daemon answers: the plan stays where it is. Only Kata 0.27 exits 7 for it; 0.24-0.26 returned exit 1, which stays a plain failure.
export const isHubOutage = (error: unknown): boolean => { const found = kataErrorOf(error); return found?.code === "federation_offline" && found.info.exit === 7; };

const MINIMUM = [0, 24, 0];
// The release whose `kata init` names a project after the whole remote when the last segment is taken.
const INIT_NAMES_FROM = "0.27.0";
export const MINIMUM_VERSION = MINIMUM.join(".");
// The one fix each refusal of an unusable release names; `/kata status` and the startup notice repeat it.
export const FIX_UPGRADE = "Upgrade Kata and retry.";
export const FIX_INSTALL = "Install a versioned release (Homebrew, release archive or kata update), or check out a release tag in a clone and run make install.";

// `make install` reports git describe (`v0.24.0-4-gabc1234`, `-dirty`): a build after a tag has that tag's release.
// A prerelease precedes its release, so 0.24.0-rc.1 is too old and 0.25.0-rc.1 is not.
export function meetsMinimum(version: string, minimum: string = MINIMUM_VERSION): boolean | undefined {
	const release = version.replace(/^(v?\d+\.\d+\.\d+)-(?:\d+-g[0-9a-f]{4,}(?:-dirty)?|dirty)$/, "$1");
	const match = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(release);
	if (!match) return undefined;
	const order = minimum.split(".").map(Number).map((least, i) => Number(match[i + 1]) - least).find(diff => diff !== 0) ?? 0;
	return order > 0 || (order === 0 && !match[4]);
}


// The project metadata key that names the folder without a git remote whose plans a project holds (see `local-project.ts`).
export const FOLDER_KEY = "kata-plugin.folder";
export type Project = { id: number; name: string; revision?: number; folder?: string };

const READS = new Set(["show", "list", "status", "version", "agent-contract-hook", "inbox", "events", "audit", "whoami"]);
export const isRead = (args: string[]) => READS.has(args[0]) || (args[0] === "projects" && args[1] === "list") || (args[0] === "agent-hook" && args[1] === "status");
// Writes any runner on this thread made (the lead's core, a delegate's, another plugin copy's): each one ends every
// operation's reuse of earlier reads. A Kata command an agent runs in its shell is another process, and an omp subagent on
// a worker thread has its own count, so neither is seen here: an operation is kept short, and a check that must be
// current reads with `fresh`.
const writes = ((globalThis as Record<symbol, unknown>)[Symbol.for("kata.plugin.writes")] ??= { count: 0 }) as { count: number };

// The `kata show` results of one operation (see `Kata.operation`), by the exact arguments, with the write count they were
// read at. Callbacks and timers that hold the job of an operation may run long after it, so the store serves reads only
// while its operation runs (`open`).
type Reads = { open: boolean; seen: Map<string, { writes: number; out: Promise<string> }> };
// What a Kata call serves, passed explicitly down every call chain that started in it; nothing is ambient.
export interface Job {
	// The context of the host event whose call this is, handed to `exec`: another identity's event may move the core's latest
	// context while the call awaits. Absent: the latest one.
	readonly ctx?: any;
	// The operation the call belongs to and reuses reads in. Absent (an event handler, a timer, a poll): every read reaches Kata.
	readonly reads?: Reads;
}
export const NO_JOB: Job = {};

export interface VersionCache {
	read(executable: string): Promise<string | undefined>;
	// Only a release that meets the minimum is kept: a refused one is asked again.
	write(executable: string, version: string): Promise<void>;
}

export interface Kata {
	argv(args: string[], cwd: string, workspace?: boolean, bare?: boolean): string[];
	run(job: Job, args: string[], cwd: string, options?: { timeout?: number; workspace?: boolean; env?: Record<string, string>; input?: string; bare?: boolean }): Promise<string>;
	show(job: Job, ref: string, cwd: string, options?: { timeout?: number }): Promise<KataShow>;
	// The registered projects, read once per session and again with `fresh` (a project registered later).
	projects(job: Job, cwd: string, fresh?: boolean): Promise<Project[]>;
	// An unreadable list is empty, so no ref in prose is taken for a ticket.
	projectNames(job: Job, cwd: string): Promise<Set<string>>;
	// Reads the project list when one of `names` is a project only if it says so (see `asksList`) and the held list lacks it, at most once
	// per operation. Rejects when the list cannot be read. The wait is short, and its own: it holds the session's queue.
	learnNames(job: Job, names: readonly (string | undefined)[], cwd: string): Promise<void>;
	// The names this client's reads of the project list gave this session.
	names(): Names;
	// Drops the held list: a project was made, renamed or merged.
	forgetProjects(): void;
	// The issue's current qualified ref: its project is the one it lives in now, not the one `ref` (what Kata was asked) names.
	qualify(job: Job, issue: KataIssue, cwd: string, ref?: string): Promise<string>;
	pin(job: Job, ref: string, cwd: string): Promise<string>;
	// What the compatibility check last learned of the Kata release: its version text (absent when Kata did not report one) and whether it
	// meets `MINIMUM`; undefined before the first check ran.
	release(): { version?: string; meets?: boolean; minimum?: string } | undefined;
	// The oldest release this client accepts: the host's `minimum`, else `MINIMUM_VERSION`.
	minimum: string;
	// Registers a project in the daemon (idempotent; no files in the repo).
	createProject(job: Job, name: string, cwd: string): Promise<string>;
	// The alias identities attached to a project.
	aliases(job: Job, project: Project, cwd: string): Promise<string[]>;
	// The project name `kata init` would give a git workspace whose remote is `identity` (`github.com/work-co/api`): Kata 0.27.0's rule, walked against the projects it holds.
	// Undefined on an older Kata (it always takes the last segment), or when the list cannot be read or every candidate is held.
	initName(job: Job, cwd: string, identity: string): Promise<string | undefined>;
	// Runs `fn` as one operation, with the job it passes on: an identical `kata show` through that job is read once until a
	// runner on this thread writes. An operation is one tool call; Kata changes made elsewhere meanwhile (an agent's own
	// shell command, another process or thread) show in the next one. Inside an open operation `fn` gets `from` as it is.
	operation<T>(from: Job, fn: (job: Job) => Promise<T>): Promise<T>;
	// The job with every read going to Kata, for a check that must see changes made elsewhere since the operation began.
	fresh(job: Job): Job;
	// From now no write starts (it fails with KataFrozen); reads still run. A write already running is not interrupted.
	freeze(): void;
	// How many writes `freeze` has refused.
	refused(): number;
	// How many writes this client has started: a step that read the same count before and after it failed started none.
	started(): number;
	// How many writes may have changed Kata: those that succeeded, or failed without Kata answering with a refusal.
	changes(): number;
}

/** The daemon a folder's requests go to: `kata daemon locate`'s `request_base_url`, else its address. */
export async function locateDaemon(run: Kata["run"], job: Job, cwd: string, httpTimeout: string | undefined): Promise<string | undefined> {
	const route = JSON.parse(await run(job, ["daemon", "locate"], cwd, { timeout: kataWait(LIMITS.daemonLocateMs, httpTimeout) }));
	const daemon = route?.request_base_url || route?.address;
	return typeof daemon === "string" && daemon ? daemon : undefined;
}

export function createKata(env: {
	exec: Exec;
	path: Pick<PathOps, "resolve">;
	executable: string;
	teammate(): string | undefined;
	// The oldest Kata this host works with; default `MINIMUM_VERSION`. A host that needs a newer Kata names it here, and the refusal and `release()` carry it.
	minimum?: string;
	ctx(): any;
	// The session the registered-project list was read for: a new one reads it again.
	session(): string | undefined;
	debug(error: unknown): void;
	// Asked when a call fails, so the error can name the setting behind it.
	configured?(): ConfiguredValues;
	// Asked before every call starts; true refuses it with KataAbandoned. A call already running is not interrupted.
	abandoned?(): boolean;
	// The client serves one short process, so a `kata show` is read once until a write, whatever operation asks (`fresh` still reads again).
	lasting?: boolean;
	// The release an earlier process's probe proved for this executable, and where this one keeps it; none for a changed file.
	versions?: VersionCache;
}): Kata {
	// The held list: `list` once its read answered.
	type Registered = { id?: string; pending: Promise<Project[]>; list?: Project[] };
	let registered: Registered | undefined;
	let forgotten = 0, listReads = 0, heardRead = 0;
	// What the list reads of a session named (see `Names`).
	let heard: Names & { id?: string } = { ...NO_NAMES };
	// The read each operation made for a name the held list lacked: one, whatever its items.
	const nameReads = new WeakMap<object, Promise<Project[]>>();
	let frozen = false, refused = 0, started = 0, changes = 0;
	const shared: Reads | undefined = env.lasting ? { open: true, seen: new Map() } : undefined;
	async function operation<T>(from: Job, fn: (job: Job) => Promise<T>): Promise<T> {
		if (from.reads?.open) return fn(from);
		if (shared) return fn({ ...from, reads: shared });
		const store: Reads = { open: true, seen: new Map() };
		try { return await fn({ ...from, reads: store }); } finally { store.open = false; store.seen.clear(); }
	}

	// `bare`: the call carries no `--teammate` (a plan parent is claimed and checked without one).
	function argv(args: string[], cwd: string, workspace = true, bare = false): string[] {
		// --json makes every failure carry Kata's error code; the contract hook prints its own format.
		const plain = args[0] === "agent-contract-hook" || args[0] === "version";
		// Options end at `--`: what follows (a title, an item) is data, even when it reads `--json`.
		const at = args.indexOf("--"), end = at < 0 ? args.length : at;
		// A call that names its own teammate (a delegate's report or held close) keeps it: Kata takes the last one given.
		const teammate = bare || args.slice(0, end).includes("--teammate") ? undefined : env.teammate();
		const flags = [...(plain || args.slice(0, end).includes("--json") ? [] : ["--json"]), ...(teammate !== undefined && !plain ? ["--teammate", teammate] : []), ...(workspace ? ["--workspace", env.path.resolve(cwd)] : [])];
		return [...args.slice(0, end), ...flags, ...args.slice(end)].map(sendable);
	}

	async function invoke(job: Job, input: string[], cwd: string, { timeout = LIMITS.kataCallMs, workspace = true, env: childEnv, input: stdin, bare }: { timeout?: number; workspace?: boolean; env?: Record<string, string>; input?: string; bare?: boolean } = {}): Promise<string> {
		const args = argv(input, cwd, workspace, bare);
		if (stdin !== undefined) stdin = sendable(stdin);
		if (!isRead(args)) {
			if (frozen) { refused++; throw new KataFrozen(); }
			started++;
			// Counted when it starts and when it ends, so a read that overlapped it is not reused either.
			writes.count++;
			try {
				const out = await call(job, args, cwd, timeout, childEnv, stdin);
				changes++;
				return out;
			} catch (error) {
				if (!(error instanceof KataError && (error.info.code !== undefined || error.info.notRun))) changes++;
				throw error;
			} finally { writes.count++; }
		}
		const store = args[0] === "show" ? job.reads : undefined;
		if (!store?.open) return call(job, args, cwd, timeout, childEnv, stdin);
		const key = args.join("\0");
		const seen = store.seen.get(key);
		if (seen && seen.writes === writes.count) return seen.out;
		const out = call(job, args, cwd, timeout, childEnv, stdin);
		store.seen.set(key, { writes: writes.count, out });
		out.catch(() => { if (store.seen.get(key)?.out === out) store.seen.delete(key); });
		return out;
	}

	async function call(job: Job, args: string[], cwd: string, timeout: number, childEnv?: Record<string, string>, input?: string): Promise<string> {
		if (env.abandoned?.()) throw new KataAbandoned();
		let result: ExecResult;
		try { result = await env.exec(env.executable, args, { cwd, timeout, ctx: job.ctx ?? env.ctx(), env: childEnv, ...(input === undefined ? {} : { input }) }); }
		catch (error) {
			if ((error as { code?: unknown })?.code !== "ENOENT") throw error;
			throw new KataError(`kata ${args[0]} could not run: ${messageOf(error)}`, { exit: -1, notRun: true });
		}
		if (result.code !== 0 || result.killed) {
			const envelope = envelopeOf(result);
			const data = envelope?.data && typeof envelope.data === "object" ? envelope.data as Record<string, unknown> : undefined;
			const detail = envelope?.message ?? (result.stderr || result.stdout || "").trim().split("\n").slice(-3).join(" ");
			// A host that fails to spawn reports a bare failure with no output at all; Kata always says something.
			// Some hosts (pi's exec) report a spawn failure as exit 1 with the error text on stderr; Kata itself never prints a bare errno name.
			const notRun = !result.killed && !envelope && (!detail || /^spawn .*\b(ENOENT|EACCES|ENOTDIR)\b/.test(detail));
			// A renamed project's old name no longer resolves: drop the cached list so the next lookup reloads it.
			if (envelope?.code === "project_not_initialized") forgetProjects();
			const cause = envelope && env.configured ? blamed(env.configured(), args, result.code, envelope.code, data) : undefined;
			const check = cause ? ` (check ${cause.name}=${JSON.stringify(cause.value)})` : "";
			throw new KataError(`kata ${args[0]} ${result.killed ? `timed out after ${timeout}ms` : notRun ? "could not run" : "failed"}${detail ? `: ${detail}` : ""}${check}`, { exit: result.code, code: envelope?.code, data, killed: result.killed, notRun, detail: detail || undefined, ...check ? { check } : {} });
		}
		return result.stdout;
	}

	// Share one bounded check across concurrent reads. Failed checks retry so installing
	// or upgrading Kata can recover without restarting the host; outages stay outages.
	let compatible: Promise<void> | undefined;
	let release: { version?: string; meets?: boolean; minimum?: string } | undefined;
	const minimum = env.minimum ?? MINIMUM_VERSION;
	async function run(job: Job, args: string[], cwd: string, options?: { timeout?: number; workspace?: boolean; env?: Record<string, string>; input?: string; bare?: boolean }): Promise<string> {
		await (compatible ??= (async () => {
			const kept = await env.versions?.read(env.executable);
			let version: unknown = kept, output = "";
			if (kept === undefined || !meetsMinimum(kept, minimum)) {
				version = undefined;
				try { output = await invoke(job, ["version", "--json"], cwd, { timeout: LIMITS.versionProbeMs, workspace: false }); }
				catch (error) { if (!(error instanceof KataError) || isUnusable(error)) throw error; }
				try {
					const identity = JSON.parse(output);
					if (identity?.kata_api_version === 1) version = identity.version;
				} catch { /* Malformed JSON cannot prove a compatible release. */ }
				if (typeof version === "string" && meetsMinimum(version, minimum)) await env.versions?.write(env.executable, version);
			}
			const meets = typeof version === "string" ? meetsMinimum(version, minimum) : undefined;
			release = { version: typeof version === "string" ? version : undefined, meets, minimum };
			if (meets === undefined) {
				throw new KataError(`kata-plugin requires Kata >=${minimum}, but this Kata reports version ${JSON.stringify(version ?? "unknown")}, which does not prove its release. ${FIX_INSTALL}`, { exit: 1, code: "unsupported_version" });
			}
			if (!meets) {
				throw new KataError(`kata-plugin requires Kata >=${minimum} (found ${version}). ${FIX_UPGRADE}`, { exit: 1, code: "unsupported_version" });
			}
		})().catch(error => { compatible = undefined; throw error; }));
		return invoke(job, args, cwd, options);
	}

	const show = async (job: Job, ref: string, cwd: string, options?: { timeout?: number }): Promise<KataShow> => JSON.parse(await run(job, ["show", ref], cwd, options));

	async function readProjects(job: Job, cwd: string, timeout?: number): Promise<Project[]> {
		const id = env.session(), started = ++listReads, before = forgotten;
		const out = await run(job, ["projects", "list"], cwd, { timeout });
		const list: Project[] = (JSON.parse(out).projects as any[]).map(p => ({ id: p.id, name: p.name, revision: p.revision, folder: p.metadata?.[FOLDER_KEY] }));
		// A read that answers after a later one is older news.
		if (id === env.session() && started > heardRead) {
			heardRead = started;
			const listed = new Set(list.map(p => p.name));
			heard = { id, listed, earlier: new Set([...heard.id === id ? heard.earlier : [], ...listed]) };
			if (before === forgotten) registered = { id, pending: Promise.resolve(list), list };
		}
		return list;
	}

	function forgetProjects(): void {
		registered = undefined;
		forgotten++;
	}

	function projects(job: Job, cwd: string, fresh = false): Promise<Project[]> {
		if (fresh) forgetProjects();
		else if (registered?.id !== env.session()) registered = undefined;
		if (registered) return registered.pending;
		const entry: Registered = registered = { id: env.session(), pending: readProjects(job, cwd) };
		entry.pending.then(list => { entry.list = list; }, () => { if (registered === entry) registered = undefined; });
		return entry.pending;
	}

	// A project name the list lacks means the project was renamed since it was read.
	async function qualify(job: Job, issue: KataIssue, cwd: string, ref?: string): Promise<string> {
		const asked = ref?.includes("#") ? projectOf(ref) : undefined;
		const known = await projects(job, cwd);
		const stale = asked !== undefined && !known.some(p => p.name === asked);
		const project = (stale ? undefined : known.find(p => p.id === issue.project_id)) ?? (await projects(job, cwd, true)).find(p => p.id === issue.project_id);
		if (!project) throw new Error("Kata issue project could not be pinned.");
		return `${project.name}#${issue.short_id}`;
	}

	// `projects list` carries no aliases; `projects show` does. A numeric selector is the project's id, so no other project's alias or name can match it.
	async function aliases(job: Job, project: Project, cwd: string): Promise<string[]> {
		const shown = JSON.parse(await run(job, ["projects", "show", String(project.id), "--json"], cwd, { timeout: LIMITS.projectCreateMs, workspace: false }));
		return Array.isArray(shown.aliases) ? shown.aliases.map((alias: any) => alias.alias_identity) : [];
	}

	return {
		argv, run, show, projects, qualify, aliases,
		release: () => release,
		minimum,
		operation,
		fresh: job => ({ ...job, reads: undefined }),
		freeze() { frozen = true; },
		refused: () => refused,
		started: () => started,
		// The read the operation made for a plan item serves it: a failed one is not asked again.
		changes: () => changes,
		projectNames: (job, cwd) => (job.reads && nameReads.get(job.reads) || projects(job, cwd)).then(list => new Set(list.map(p => p.name)), error => { env.debug(error); return new Set<string>(); }),
		names: () => heard.id === env.session() ? heard : NO_NAMES,
		forgetProjects,
		async learnNames(job, names, cwd) {
			const wanted = names.filter((name): name is string => name !== undefined && asksList(name));
			if (!wanted.length) return;
			const held = registered?.id === env.session() ? registered?.list : undefined;
			if (held && wanted.every(name => held.some(p => p.name === name))) return;
			let reading = job.reads && nameReads.get(job.reads);
			if (!reading) {
				reading = readProjects(job, cwd, LIMITS.parentReadMs);
				if (job.reads) nameReads.set(job.reads, reading);
			}
			await reading;
		},
		pin: async (job, ref, cwd) => qualify(job, (await show(job, ref, cwd)).issue, cwd, ref),
		async initName(job, cwd, identity) {
			const version = release?.version;
			if (!version || !meetsMinimum(version, INIT_NAMES_FROM)) return undefined;
			// Kata's `gitInitName`: the repository (the last segment after `/` or `:`), the path without the host, the whole remote; the first name no project holds, or whose project has no alias yet.
			// Kata checks a name only for being non-blank and printable (`ValidateProjectName`), keeps its case, and refuses the whole init on a name that fails, so no name is invented here.
			const parts = identity.split("/");
			const candidates = [identity.split(/[/:]/).at(-1)!, ...parts.length > 2 ? [parts.slice(1).join("-")] : [], ...parts.length > 1 ? [parts.join("-")] : []];
			try {
				const held = await projects(job, cwd, true);
				for (const name of candidates) {
					if (!name.trim() || !/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]+$/u.test(name)) return undefined;
					const project = held.find(p => p.name === name);
					if (!project || !(await aliases(job, project, cwd)).length) return name;
				}
			} catch (error) { env.debug(error); }
			return undefined;
		},
		async createProject(job, name, cwd) {
			forgetProjects();
			// `--`: a name may start with `-`.
			return run(job, ["projects", "create", "--", name], cwd, { timeout: LIMITS.projectCreateMs, workspace: false });
		},
	};
}
