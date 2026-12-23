// Generated from core/kata-cli.ts; edit there.
import { kataWait, LIMITS } from "./limits";
import { digest, type KataIssue, type KataShow } from "./model";
import { messageOf, type Exec, type ExecResult, type PathOps } from "./platform";
import { projectOf, QUALIFIED_REF_ONLY, UNREADABLE_IN_PROJECT } from "./refs";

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
export const isUnusable = (error: unknown) => error instanceof KataError && error.unusable;
export const isKataCode = (error: unknown, code: string) => error instanceof KataError && error.code === code;
export const kataErrorOf = (error: unknown): KataError | undefined => error instanceof KataError ? error : error instanceof Error && error.cause !== undefined ? kataErrorOf(error.cause) : undefined;
export const outageOf = (error: unknown): boolean => isUnusable(error) || (error instanceof Error && error.cause !== undefined && outageOf(error.cause));
export const reasonOf = (error: unknown, max = 200): string => messageOf(error).replace(/\s+/g, " ").trim().slice(0, max);
// Kata never started (missing executable) is a setup problem; an abandoned call and everything else unusable is Kata not answering.
export const outageKindOf = (error: unknown): "notRun" | "unreachable" => { const found = kataErrorOf(error); return found?.info.notRun && !(found instanceof KataAbandoned) ? "notRun" : "unreachable"; };
// A federated spoke whose hub cannot be reached while the local daemon answers: the plan stays where it is. Only Kata 0.27 exits 7 for it; 0.24-0.26 returned exit 1, which stays a plain failure.
export const isHubOutage = (error: unknown): boolean => { const found = kataErrorOf(error); return found?.code === "federation_offline" && found.info.exit === 7; };

const MINIMUM = [0, 24, 0];
// The release whose `kata init` names a project after the whole remote when the last segment is taken.
const INIT_NAMES_FROM = "0.27.0";
// The release whose `kata init` names a folder without a git remote after itself, then with its parents, until a name is free.
const LOCAL_NAMES_FROM = "0.28.0";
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


type Project = { id: number; name: string };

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

export interface Kata {
	argv(args: string[], cwd: string, workspace?: boolean, bare?: boolean): string[];
	run(job: Job, args: string[], cwd: string, options?: { timeout?: number; workspace?: boolean; env?: Record<string, string>; input?: string; bare?: boolean }): Promise<string>;
	show(job: Job, ref: string, cwd: string, options?: { timeout?: number }): Promise<KataShow>;
	// The registered projects, read once per session and again with `fresh` (a project registered later).
	projects(job: Job, cwd: string, fresh?: boolean): Promise<Project[]>;
	// An unreadable list is empty, so no ref in prose is taken for a ticket.
	projectNames(job: Job, cwd: string): Promise<Set<string>>;
	// The issue's current qualified ref: its project is the one it lives in now, not the one `ref` (what Kata was asked) names.
	qualify(job: Job, issue: KataIssue, cwd: string, ref?: string): Promise<string>;
	pin(job: Job, ref: string, cwd: string): Promise<string>;
	// What the compatibility check last learned of the Kata release: its version text (absent when Kata did not report one) and whether it
	// meets `MINIMUM`; undefined before the first check ran.
	release(): { version?: string; meets?: boolean; minimum?: string } | undefined;
	// The oldest release this client accepts: the host's `minimum`, else `MINIMUM_VERSION`.
	minimum: string;
	// Registers a project in the daemon (idempotent; no files in the repo).
	createProject(job: Job, name: string, cwd: string): Promise<void>;
	// The project name `kata init` would give a git workspace whose remote is `identity` (`github.com/work-co/api`): Kata 0.27.0's rule, walked against the projects it holds.
	// Undefined on an older Kata (it always takes the last segment), or when the list cannot be read or every candidate is held.
	initName(job: Job, cwd: string, identity: string): Promise<string | undefined>;
	// The project of the folder `root` when it is a git repository without a remote, or no repository: the one among its names that already holds its plans
	// (`kept`, the name an older plugin took, among them), else the first name Kata 0.28.0's `kata init` would take. `plansIn` tells whose plans a project's
	// issues are. Undefined on an older Kata, or when Kata cannot be read.
	localName(job: Job, cwd: string, root: string, kept: string, plansIn: (issues: KataIssue[]) => Promise<PlanOwner>): Promise<string | undefined>;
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
}

/** The daemon a folder's requests go to: `kata daemon locate`'s `request_base_url`, else its address. */
export async function locateDaemon(run: Kata["run"], job: Job, cwd: string, httpTimeout: string | undefined): Promise<string | undefined> {
	const route = JSON.parse(await run(job, ["daemon", "locate"], cwd, { timeout: kataWait(LIMITS.daemonLocateMs, httpTimeout) }));
	const daemon = route?.request_base_url || route?.address;
	return typeof daemon === "string" && daemon ? daemon : undefined;
}

// Whose plans a project holds: of this folder, only of other folders, or (undefined) none.
export type PlanOwner = "here" | "elsewhere" | undefined;

// A name Kata takes but the ref grammar cannot read is made readable; a digest keeps names apart whose letters are lost.
function refName(name: string): string {
	if (QUALIFIED_REF_ONLY.test(`${name}#0000`)) return name;
	const readable = name.replace(UNREADABLE_IN_PROJECT, "-").replace(/^[-.\p{M}]+|-+$/gu, "");
	const lost = name.match(UNREADABLE_IN_PROJECT)?.some(part => /[\p{L}\p{N}]/u.test(part));
	return readable && !lost ? readable : `${readable || "workspace"}-${digest(name).slice(0, 8)}`;
}

// Kata's `LocalNameCandidates`: the folder, then the folder with each parent (`api`, `work-api`, …), and on Windows with the volume.
function localNames(path: Pick<PathOps, "resolve" | "dirname" | "basename">, root: string): string[] {
	const parts: string[] = [], names: string[] = [];
	let dir = path.resolve(root);
	for (; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		parts.unshift(path.basename(dir).trim());
		names.push(parts.join("-"));
	}
	const volume = dir.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "");
	if (volume && parts.length) names.push([volume, ...parts].join("-"));
	return names.map(refName);
}

export function createKata(env: {
	exec: Exec;
	path: Pick<PathOps, "resolve" | "dirname" | "basename">;
	executable: string;
	teammate(): string | undefined;
	// The oldest Kata this host works with; default `MINIMUM_VERSION`. A host that needs a newer Kata names it here, and the refusal and `release()` carry it.
	minimum?: string;
	ctx(): any;
	// The session the registered-project list was read for: a new one reads it again.
	session(): string | undefined;
	debug(error: unknown): void;
	// Asked before every call starts; true refuses it with KataAbandoned. A call already running is not interrupted.
	abandoned?(): boolean;
}): Kata {
	let registered: { id?: string; list: Promise<Project[]> } | undefined;
	let frozen = false, refused = 0, started = 0;
	async function operation<T>(from: Job, fn: (job: Job) => Promise<T>): Promise<T> {
		if (from.reads?.open) return fn(from);
		const store: Reads = { open: true, seen: new Map() };
		try { return await fn({ ...from, reads: store }); } finally { store.open = false; store.seen.clear(); }
	}

	// `bare`: the call carries no `--teammate` (a plan parent is claimed and checked without one).
	function argv(args: string[], cwd: string, workspace = true, bare = false): string[] {
		// --json makes every failure carry Kata's error code; the contract hook prints its own format.
		const plain = args[0] === "agent-contract-hook" || args[0] === "version";
		const teammate = bare ? undefined : env.teammate();
		// Options end at `--`: what follows (a title, an item) is data, even when it reads `--json`.
		const at = args.indexOf("--"), end = at < 0 ? args.length : at;
		const flags = [...(plain || args.slice(0, end).includes("--json") ? [] : ["--json"]), ...(teammate !== undefined && !plain ? ["--teammate", teammate] : []), ...(workspace ? ["--workspace", env.path.resolve(cwd)] : [])];
		return [...args.slice(0, end), ...flags, ...args.slice(end)];
	}

	async function invoke(job: Job, input: string[], cwd: string, { timeout = LIMITS.kataCallMs, workspace = true, env: childEnv, input: stdin, bare }: { timeout?: number; workspace?: boolean; env?: Record<string, string>; input?: string; bare?: boolean } = {}): Promise<string> {
		const args = argv(input, cwd, workspace, bare);
		if (!isRead(args)) {
			if (frozen) { refused++; throw new KataFrozen(); }
			started++;
			// Counted when it starts and when it ends, so a read that overlapped it is not reused either.
			writes.count++;
			try { return await call(job, args, cwd, timeout, childEnv, stdin); } finally { writes.count++; }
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
			// Kata may print warning lines (e.g. a skipped transcript) before the envelope, which is always the last line.
			const envelope = [result.stdout, result.stderr].map(text => { try { return JSON.parse((text ?? "").trim().split("\n").pop() ?? "").error; } catch { return undefined; } }).find(e => e && typeof e === "object");
			const detail = envelope?.message ?? (result.stderr || result.stdout || "").trim().split("\n").slice(-3).join(" ");
			// A host that fails to spawn reports a bare failure with no output at all; Kata always says something.
			// Some hosts (pi's exec) report a spawn failure as exit 1 with the error text on stderr; Kata itself never prints a bare errno name.
			const notRun = !result.killed && !envelope && (!detail || /^spawn .*\b(ENOENT|EACCES|ENOTDIR)\b/.test(detail));
			// A renamed project's old name no longer resolves: drop the cached list so the next lookup reloads it.
			if (envelope?.code === "project_not_initialized") registered = undefined;
			throw new KataError(`kata ${args[0]} ${result.killed ? `timed out after ${timeout}ms` : notRun ? "could not run" : "failed"}${detail ? `: ${detail}` : ""}`, { exit: result.code, code: envelope?.code, data: envelope?.data && typeof envelope.data === "object" ? envelope.data : undefined, killed: result.killed, notRun, detail: detail || undefined });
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
			let version: unknown, output = "";
			try { output = await invoke(job, ["version", "--json"], cwd, { timeout: LIMITS.versionProbeMs, workspace: false }); }
			catch (error) { if (!(error instanceof KataError) || isUnusable(error)) throw error; }
			try {
				const identity = JSON.parse(output);
				if (identity?.kata_api_version === 1) version = identity.version;
			} catch { /* Malformed JSON cannot prove a compatible release. */ }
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

	function projects(job: Job, cwd: string, fresh = false): Promise<Project[]> {
		if (fresh || registered?.id !== env.session()) registered = undefined;
		const entry: NonNullable<typeof registered> = registered ??= {
			id: env.session(),
			list: run(job, ["projects", "list"], cwd).then(out => (JSON.parse(out).projects as any[]).map(p => ({ id: p.id, name: p.name })))
				.catch(error => { if (registered === entry) registered = undefined; throw error; }),
		};
		return entry.list;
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
	async function unaliased(job: Job, project: Project, cwd: string): Promise<boolean> {
		const shown = JSON.parse(await run(job, ["projects", "show", String(project.id), "--json"], cwd, { timeout: LIMITS.projectCreateMs, workspace: false }));
		return !Array.isArray(shown.aliases) || shown.aliases.length === 0;
	}
	const released = (from: string) => !!release?.version && !!meetsMinimum(release.version, from);

	return {
		argv, run, show, projects, qualify,
		release: () => release,
		minimum,
		operation,
		fresh: job => ({ ...job, reads: undefined }),
		freeze() { frozen = true; },
		refused: () => refused,
		started: () => started,
		projectNames: (job, cwd) => projects(job, cwd).then(list => new Set(list.map(p => p.name)), error => { env.debug(error); return new Set<string>(); }),
		pin: async (job, ref, cwd) => qualify(job, (await show(job, ref, cwd)).issue, cwd, ref),
		async initName(job, cwd, identity) {
			if (!released(INIT_NAMES_FROM)) return undefined;
			// Kata's `gitInitName`: the repository (the last segment after `/` or `:`), the path without the host, the whole remote; the first name no project holds, or whose project has no alias yet.
			// Kata checks a name only for being non-blank and printable (`ValidateProjectName`), keeps its case, and refuses the whole init on a name that fails, so no name is invented here.
			const parts = identity.split("/");
			const candidates = [identity.split(/[/:]/).at(-1)!, ...parts.length > 2 ? [parts.slice(1).join("-")] : [], ...parts.length > 1 ? [parts.join("-")] : []];
			try {
				const held = await projects(job, cwd, true);
				for (const name of candidates) {
					if (!name.trim() || !/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]+$/u.test(name)) return undefined;
					const project = held.find(p => p.name === name);
					if (!project || await unaliased(job, project, cwd)) return name;
				}
			} catch (error) { env.debug(error); }
			return undefined;
		},
		async localName(job, cwd, root, kept, plansIn) {
			if (!released(LOCAL_NAMES_FROM)) return undefined;
			try {
				const held = await projects(job, cwd, true), names = localNames(env.path, root);
				const owners = new Map<string, Promise<PlanOwner>>();
				const ownerOf = (name: string) => owners.get(name) ?? owners.set(name, run(job, ["list", "--project", name, "--status", "all", "--limit", "0"], cwd, { timeout: LIMITS.projectCreateMs, workspace: false })
					.then(out => plansIn(JSON.parse(out).issues ?? []))).get(name)!;
				// A folder keeps the project that already has its plans, whatever was freed since.
				for (const name of new Set([kept, ...names])) if (held.some(p => p.name === name) && await ownerOf(name) === "here") return name;
				// The plugin attaches no alias, so a project it made for another folder shows only by the plans in it.
				for (const name of names) {
					const project = held.find(p => p.name === name);
					if (!project || await unaliased(job, project, cwd) && await ownerOf(name) !== "elsewhere") return name;
				}
				return `${names[0] ?? "workspace"}-${digest(root).slice(0, 8)}`;
			} catch (error) { env.debug(error); }
			return undefined;
		},
		async createProject(job, name, cwd) {
			registered = undefined;
			await run(job, ["projects", "create", name], cwd, { timeout: LIMITS.projectCreateMs, workspace: false });
		},
	};
}
