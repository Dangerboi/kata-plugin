// Generated from core/ref-learning.ts; edit there.
// What a session learns from its tool calls, and the guard built on it: the Kata refs and projects its shell calls and results name, the folders it works in,
// and the refusal of a call that would write a Kata ref into the repository.
import { canonicalNew, canonicalPath } from "./canonical-path";
import type { Delegates } from "./delegates";
import type { ShellMemory, SessionState } from "./engine-state";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import { LIMITS } from "./limits";
import { delegateFolderLine, refGuardRefusal, testNotRunLine, workFolderLine, type ToolWording } from "./wording";
import { findKataToml, projectOfToml } from "./kata-toml";
import { asksTtl, ttlSecondsOf, mcpBlocks, mcpOutcome, mcpToolCommands, mcpVerb, type McpOutcome } from "./mcp";
import { outputRefs, textOf } from "./model";
import type { Platform } from "./platform";
import { offendingRefs, writtenPlaces, type GuardCall } from "./ref-guard";
import { projectOf, qualify, sameRef } from "./refs";
import { passingRuns } from "./seen";
import { LEAD_ACTOR, mayWrite, provenRuns, type ActorRecord } from "./actor-record";
import { citedTests, type CitedTests } from "./cited-tests";
import type { KataCall, KataShell } from "./shell";

// What a session works, as another thread's ref guard needs it: its refs, and the projects it learned without any ref of them.
export type Known = { refs: string[]; projects: string[] };

interface RefLearningEngine {
	state: SessionState;
	touched(): ShellMemory;
	currentId(): string | undefined;
	platform: Platform;
	shell: KataShell;
	// Whether the passing runs of the lead's shell calls are recorded (see `CoreOptions.recordRuns`).
	records: boolean;
	// What each actor ran and wrote (see `./actor-record`), shared with the delegates' cores.
	ran: ActorRecord;
	wording: ToolWording;
	delegates: Pick<Delegates, "assignment" | "agentOf" | "refs">;
	configuredRef(): string | undefined;
	refGuardOn(): boolean;
	home(dir: string): string;
	main(ctx: HostContext | undefined): boolean;
	bounded<T>(promise: Promise<T>, ms?: number): Promise<T | undefined>;
	debug(error: unknown): void;
	tellLead(key: string, line: string): void;
}

// A tool result as a host hands it over. A Kata MCP result carries its structure where the host puts it: `structuredContent`, `result`, `details` or JSON in `content`.
// `shell`: the result is a shell call's (`command`, the folder it ran in when the host names one, whether it ran in the background); `mcp`: it is the Kata MCP tool of that name's. A host maps its own tool names and field spellings to one of the two.
// `cwdAssumed`: set by the dsh adapter for its persistent shell, whose result names no folder. `cwd` is then the one the shell was opened in, good for looking up a bare
// claim or close, but an earlier `cd` may have left it: a test run is recorded without a folder.
export type ToolResult = { shell?: { command: string; cwd?: string; cwdAssumed?: boolean; background?: boolean }; mcp?: string; input?: unknown; content?: unknown; isError?: boolean; details?: { exitCode?: number | null; toolCommands?: unknown }; structuredContent?: unknown; result?: unknown;
	// Set by the core once the claim ledger holds what the result says, for the next instance of a /reload that replays it.
	claimsTaken?: number;
	// When the host's event must be answered (epoch ms, the core's clock): every wait of the result, the adopting claim and close bounds and the pin wait, ends by it. A host with no deadline keeps each wait's own bound.
	deadline?: number };
export type MoreRefs = () => Promise<Known | undefined> | Known | undefined;

export function createRefLearning(e: RefLearningEngine) {
	const { state, touched, currentId, platform, shell, wording, main, bounded, debug } = e;
	const path = platform.path, home = e.home;
	function knownRefs(ctx: HostContext): Set<string> {
		const refs = new Set<string>();
		const add = (...found: (string | undefined)[]) => { for (const ref of found) if (ref) refs.add(ref); };
		add(state.plan.parent, state.assignedRef, e.configuredRef(), state.requestedRef, ...state.aliases, ...touched().claimed, ...touched().learned);
		if (!state.plan.local) for (const t of state.plan.tasks) add(t.ref, t.ticket);
		for (const t of state.named) add(t.ref, t.ticket);
		add(...e.delegates.refs("known", ctx));
		add(e.delegates.assignment(ctx)?.ref);
		return refs;
	}

	// The project the folder's `.kata.toml` names, read without starting the daemon; a folder with none is the plan's project when it is the plan's workspace.
	// A bind reads only this, before it resets the state: the plan the fallback below reads is the previous session's.
	async function tomlProject(folder: string): Promise<string | undefined> {
		const text = (await findKataToml(platform, path.resolve(folder)))?.text;
		return text === undefined ? undefined : projectOfToml(text);
	}
	async function workspaceProject(folder: string): Promise<string | undefined> {
		const origin = path.resolve(folder);
		const text = (await findKataToml(platform, origin))?.text;
		if (text !== undefined) return projectOfToml(text);
		return state.plan.parent && await canonicalPath(platform, state.plan.workspace, state.plan.workspace) === await canonicalPath(platform, origin, origin) ? projectOf(state.plan.parent) : undefined;
	}
	const callFolder = (call: KataCall) => call.folder && path.resolve(...call.folder.map(home));
	async function callProject(call: KataCall): Promise<string | undefined> {
		const folder = callFolder(call);
		return call.project || (folder === undefined ? undefined : workspaceProject(folder));
	}
	function shellInvocation(ctx: HostContext, event: ToolResult): { command: string; cwd: string } | undefined {
		return !main(ctx) || !event.shell ? undefined : { command: event.shell.command, cwd: event.shell.cwd || ctx.cwd };
	}
	// `exitCode: null` is a shell call with no exit code yet (running, backgrounded): no failure, but no proof either.
	const failedResult = (event: { isError?: boolean; details?: { exitCode?: number | null } }) => !!event.isError || (typeof event.details?.exitCode === "number" && event.details.exitCode !== 0);
	// What a shell result shows of each `kata comment --reply` call in its command: `wrote` (the comment uid is in the output), `refused` (Kata's refusal is provable for that call: it is the whole
	// command and exits 4 or 5, or its output is Kata's error with that exit code), else `unknown`. A chained command's exit, a signal, a killed or denied run and a host that reports no exit code prove nothing about it.
	function replyOutcomes(event: ToolResult, command: string, cwd: string): { uids: string[]; calls: { reply: string; outcome: "wrote" | "refused" | "unknown" }[] } {
		const { calls, lone } = shell.call(command, cwd), text = textOf(event.content), exit = event.details?.exitCode;
		const uids = [...text.matchAll(/"comment"\s*:\s*\{[^{}]*?"uid"\s*:\s*"([^"]+)"/g)].map(m => m[1]);
		const replies = calls.filter(call => call.reply);
		const refused = !uids.length && lone && calls.length === 1 && (exit === 4 || exit === 5 || /"error"\s*:\s*\{[^{}]*?"exit_code"\s*:\s*[45]\b/.test(text));
		return { uids, calls: replies.map(call => ({ reply: call.reply!, outcome: uids.length ? "wrote" as const : refused ? "refused" as const : "unknown" as const })) };
	}
	// The lead's Kata calls a result reports through Kata's MCP tools (see `./mcp`): a tool of that name whose result has the shape of its verb, or omp's bash
	// form of one. Never a delegate's, and never a failed result (the caller checks). The folder of an MCP call is the session's, and its refs are qualified by the result.
	function mcpCalls(ctx: HostContext, event: ToolResult): { call: KataCall; outcome: McpOutcome }[] {
		if (!main(ctx)) return [];
		const found: { outcome: McpOutcome; proven: boolean; ttl?: boolean; ttlSeconds?: number }[] = [];
		const verb = event.mcp ? mcpVerb(event.mcp) : undefined, command = event.shell?.command;
		if (verb) {
			const outcome = mcpOutcome(verb, event);
			if (outcome) found.push({ outcome, proven: true, ttl: asksTtl(event.input), ttlSeconds: ttlSecondsOf(event.input) });
		} else if (command !== undefined) {
			const text = textOf(event.content), used = new Set<McpOutcome>();
			// A result that lists the builtin calls omp ran has them proven, each naming its issue; one without the list has the command text read for them.
			const ran = mcpToolCommands(event.details);
			// Each block answers one call: the blocks of a verb are read once, so a taken one stays taken.
			const blocks = new Map<McpOutcome["verb"], McpOutcome[]>();
			for (const named of ran ? ran.map(call => ({ verb: call.verb, words: call.ref ? [call.ref] : [], proven: true, ttl: call.ttl, ttlSeconds: call.ttlSeconds })) : shell.mcpCommands(command)) {
				// The builtin prints one block per successful call, so a call that failed names no block: its operands must fit the block it takes.
				let printed = blocks.get(named.verb);
				if (!printed) blocks.set(named.verb, printed = mcpBlocks(named.verb, text));
				const outcome = printed.find(block => !used.has(block) && (!named.words.length || !block.issue || named.words.some(word => sameRef(word, block.issue!))));
				if (outcome) { used.add(outcome); found.push({ outcome, proven: named.proven, ttl: named.ttl, ttlSeconds: named.ttlSeconds }); }
			}
		}
		return found.map(({ outcome, proven, ttl, ttlSeconds }) => ({
			outcome,
			call: {
				kind: outcome.verb, refs: outcome.issues, project: outcome.projects.length === 1 ? outcome.projects[0] : undefined, folder: [ctx.cwd], proven, as: false,
				target: outcome.verb === "claim" ? outcome.issue : undefined,
				closes: outcome.verb === "close" && outcome.changed ? outcome.issue : undefined,
				ttl: outcome.verb === "claim" && !!ttl,
				...(outcome.verb === "claim" && ttlSeconds !== undefined ? { ttlSeconds } : {}),
			},
		}));
	}
	// The passing tests and commits a successful shell result proves, for the suggestion a refused done carries. Off for omp, whose `todo` takes no evidence.
	// A host that reports `details.exitCode` proves success only by 0; the others by no error and no background run.
	function recordRuns(ctx: HostContext, event: ToolResult, command: string): void {
		if (!e.records || sid(ctx) !== currentId()) return;
		if (passedResult(event)) touched().seen.record(passingRuns(command, textOf(event.content)));
	}
	function passedResult(event: ToolResult): boolean {
		const code = event.details && "exitCode" in event.details ? event.details.exitCode : undefined;
		return code === undefined ? !event.shell?.background : code === 0;
	}
	// Whose call it is, as the shared actor record keys it: the lead's own session is "", a delegate its id; another session of the lead's, or a delegate the host does not name, has none.
	function actorOf(ctx: HostContext | undefined): string | undefined {
		if (main(ctx)) return sid(ctx) === currentId() ? LEAD_ACTOR : undefined;
		return e.delegates.agentOf(ctx)?.id ?? ctx?.agent?.id;
	}
	// A done close that cites a test command the actor's record does not hold is told to the actor, once per issue and command; it is never refused. An actor the record cannot speak for
	// (nothing recorded, a restart, a resume, a trim) is told nothing. `settled`: the close ran and succeeded (a shell close, on its result); an MCP close is checked before it runs, so its note says only that Kata judges it.
	// `cited`: the citations of a close the plugin made itself (a `todo done`).
	function adviseCall(ctx: HostContext, call: { shell: { command: string; cwd?: string } } | { mcp: { tool: string; input: unknown } } | { cited: CitedTests[] }, settled: boolean): void {
		try {
			const actor = actorOf(ctx);
			if (actor === undefined || !e.ran.known(actor)) return;
			const closes = "cited" in call ? call.cited : citedTests(shell, call, "shell" in call ? call.shell.cwd || ctx.cwd : undefined);
			for (const { ref, tests } of closes) {
				for (const test of tests) {
					if (e.ran.ran(actor, test)) continue;
					const line = testNotRunLine(ref, test, e.ran.recent(actor), e.ran.docsOnly(actor), settled);
					// A pi child is its own process's lead, but its assigned issue makes it a delegate: its note rides its tool results.
					if (actor === LEAD_ACTOR && !state.assignedRef) e.tellLead(`cites-test:${ref}:${test}`, line);
					else e.ran.advise(actor, line);
				}
			}
		} catch (error) { debug(error); }
	}
	// The lead's own key is "": a pi child, a delegate that leads its process, is owed its notes under it.
	const takeAdvice = (ctx: HostContext): string | undefined => { const actor = actorOf(ctx); return actor === undefined ? undefined : e.ran.take(actor); };
	async function learnCall(ctx: HostContext, call: GuardCall): Promise<void> {
		if (!("shell" in call) || !main(ctx)) return;
		for (const found of shell.call(call.shell.command, call.shell.cwd || ctx.cwd).calls) {
			const project = await callProject(found);
			if (project) touched().learnedProjects.add(project);
			for (const ref of found.refs) touched().learned.add(qualify(ref, project));
		}
	}
	async function learn(ctx: HostContext, event: ToolResult): Promise<void> {
		if (failedResult(event)) return;
		for (const { outcome } of mcpCalls(ctx, event)) {
			for (const ref of outcome.issues) touched().learnedProjects.add(projectOf(ref));
			for (const project of outcome.projects) touched().learnedProjects.add(project);
			// A list or a search only teaches its projects; the issue a call names is this session's work, as the one a shell call prints.
			if (outcome.issue) touched().learned.add(outcome.issue);
		}
		if (event.shell && passedResult(event)) {
			const actor = actorOf(ctx);
			if (actor !== undefined) {
				try {
					// The record keeps only a folder the host gives with the call: a host without one may have left the session's folder.
					e.ran.record(actor, provenRuns(shell, event.shell.command, event.shell.cwdAssumed ? undefined : event.shell.cwd));
					adviseCall(ctx, { shell: { command: event.shell.command, cwd: event.shell.cwd || ctx.cwd } }, true);
				} catch (error) { debug(error); }
			}
		}
		const invocation = shellInvocation(ctx, event);
		if (!invocation) return;
		recordRuns(ctx, event, invocation.command);
		const { calls, lone } = shell.call(invocation.command, invocation.cwd);
		if (!lone || calls.length !== 1) return;
		const [found] = calls, kind = found.kind;
		if (!kind || !["show", "create", "next", "claim", "list", "search"].includes(kind)) return;
		const output = outputRefs(textOf(event.content));
		if (kind === "list" || kind === "search") { for (const ref of output.refs) touched().learnedProjects.add(projectOf(ref)); return; }
		const project = await callProject(found);
		for (const ref of output.lines) touched().learned.add(qualify(ref, project));
		// Only the issue the command prints is this session's work; every other ref in its text (links, children, parent, prose) teaches its project.
		for (const ref of output.refs) touched().learnedProjects.add(projectOf(ref));
	}
	const workFolders = new Map<string, Promise<{ folder: string; project?: string } | undefined>>();
	// A folder that names no project is not cached: a `kata init` there may give it one.
	async function projectAt(origin: string): Promise<{ folder: string; project: string } | undefined> {
		if (!workFolders.has(origin)) workFolders.set(origin, findKataToml(platform, origin).then(found => found && { folder: found.folder, project: projectOfToml(found.text) }));
		const found = await workFolders.get(origin)!;
		if (!found?.project) { workFolders.delete(origin); return undefined; }
		return { folder: found.folder, project: found.project };
	}
	// A tracked delegate whose folder is in another project than both its issue's and the plan parent's: the lead is told, once per plan parent and project, how to get an issue there.
	async function noteDelegateFolder(delegate: { name: string; ref: string; dir: string; parent?: string; leadSessionId: string }): Promise<void> {
		// The line goes to the lead session that spawned the delegate; after a /resume or /clear the current session has another parent and lead.
		if (delegate.leadSessionId !== currentId()) return;
		const parent = delegate.parent ?? state.plan.parent;
		if (!parent || state.plan.local) return;
		if (path.resolve(platform.cwd(), delegate.dir) === path.resolve(platform.cwd())) return;
		const found = await projectAt(path.resolve(platform.cwd(), delegate.dir));
		if (delegate.leadSessionId !== currentId()) return;
		// A folder in the plan parent's own project (a worktree of the lead's repo) is where the plan already lives: a cross-project ticket worked there needs no new issue.
		if (!found || found.project === projectOf(delegate.ref) || found.project === projectOf(parent)) return;
		e.tellLead(`delegate-folder:${parent}:${found.project}`, delegateFolderLine(delegate.name, found.folder, found.project, delegate.ref, parent));
	}
	// A write in a folder whose `.kata.toml` names another project than the plan's (by the lead or a delegate it runs) is told to the lead once per project and plan.
	async function noteWorkFolder(ctx: HostContext, call: GuardCall): Promise<void> {
		const parent = state.plan.parent;
		// Only a plan `workspace` can move hears of it: an automatic parent, with no KATA_REF or assigned issue fixing it.
		if (!parent || state.plan.local || !state.plan.auto || state.assignedRef || e.configuredRef() || (main(ctx) ? sid(ctx) !== currentId() : !e.delegates.agentOf(ctx))) return;
		const base = ctx.cwd ?? platform.cwd();
		const named = "shell" in call ? (call.shell.cwd ? [{ place: call.shell.cwd, below: true }] : []) : writtenPlaces(call);
		for (const { place, below } of named) {
			const at = path.resolve(base, home(place)), origin = below ? at : path.dirname(at);
			const found = await projectAt(origin);
			if (!found) continue;
			if (found.project === projectOf(parent)) continue;
			e.tellLead(`work-folder:${parent}:${found.project}`, workFolderLine(found.project, found.folder, projectOf(parent), wording));
		}
	}
	// What the call does for its actor's record, before it runs: the files a write call names, and a shell command that may write files (the record then cannot say the actor wrote only docs).
	// It never throws: the guard must let a call through when this fails.
	function noteActor(ctx: HostContext, call: GuardCall): void {
		try {
			const actor = actorOf(ctx);
			if (actor === undefined) return;
			if ("shell" in call) { if (mayWrite(call.shell.command)) e.ran.wroteUnknown(actor); return; }
			const places = writtenPlaces(call).map(({ place }) => place);
			if (places.length) e.ran.wrote(actor, places); else e.ran.wroteUnknown(actor);
		} catch (error) { debug(error); }
	}
	// The text that refuses a call that would put a Kata ref into the repository, or undefined. It never rejects: an error, a slow check or an off switch
	// (KATA_REF_GUARD=off, 0, false or no) lets the call through. `also`: refs a host knows that this core does not (a delegate on another thread asks its lead).
	// It also notes the call's work folder, whatever the switch says, so the line is queued before the call runs.
	function refGuard(ctx: HostContext, call: GuardCall, also: MoreRefs = () => undefined, folders: readonly string[] = []): Promise<string | undefined> {
		noteActor(ctx, call);
		const noted = bounded(noteWorkFolder(ctx, call).catch(debug), LIMITS.refGuardMs);
		if (!e.refGuardOn()) return noted.then(() => undefined);
		return Promise.all([noted, bounded((async () => {
			const cwd = ctx.cwd ?? platform.cwd();
			await learnCall(ctx, call);
			const workspaces = await Promise.all([...new Set([cwd, state.plan.workspace, ...folders])].map(root => canonicalPath(platform, ".", root)));
			const prefix = (root: string) => path.join(root, "x").slice(0, -1);
			const within = (file: string, root: string) => file === root || file.startsWith(prefix(root));
			let asked: Promise<Known | undefined> | undefined; const more = () => asked ??= Promise.resolve(also());
			const found = await offendingRefs({
				call,
				folder: cwd,
				async projects() { return [...touched().learnedProjects, ...(await more())?.projects ?? [], ...(await Promise.all(workspaces.map(workspaceProject))).filter((name): name is string => !!name)]; },
				async known() { return new Set([...knownRefs(ctx), ...(await more())?.refs ?? []]); },
				async locate(file, role) {
					// `~` is the home folder, as the host's own tools read it; a host that knows none cannot place the file.
					if (!platform.home && (file === "~" || file.startsWith("~/"))) return undefined;
					file = home(file);
					const canonical = await canonicalNew(platform, file, cwd);
					const root = workspaces.filter(dir => within(canonical, dir)).sort((a, b) => b.length - a.length)[0];
					if (!root) return undefined;
					// Git never tracks a `.git` path component below the workspace, so a file written inside one is not repository content; a folder a git message is placed in still counts.
					const base = prefix(root), separator = base.at(-1)!;
					return role !== "message" && canonical.slice(base.length).split(separator).includes(".git") ? undefined : canonical;
				},
				read: file => platform.readFile(file),
				// A `~` left in the path (`~user/m`, or no home known) is not a path to read from the process's folder.
				message: async file => { const at = home(file); return at.startsWith("~") ? "" : platform.readRegularFile(at, LIMITS.messageFileBytes); },
				resolve: (base, dir) => { const at = home(dir); return at.startsWith("~") ? dir : path.resolve(base, at); },
			});
			if (!found.length) return undefined;
			return refGuardRefusal("shell" in call ? "shell" : "write", found);
		})(), LIMITS.refGuardMs)]).then(([, refused]) => refused);
	}


	return { knownRefs, workspaceProject, tomlProject, callFolder, callProject, shellInvocation, failedResult, replyOutcomes, mcpCalls, learn, noteDelegateFolder, refGuard, adviseCall, takeAdvice, actorOf };
}
