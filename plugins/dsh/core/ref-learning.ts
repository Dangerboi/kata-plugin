// Generated from core/ref-learning.ts; edit there.
// What a session learns from its tool calls, and the guard built on it: the Kata refs and projects its shell calls and results name, the folders it works in,
// and the refusal of a call that would write a Kata ref into the repository.
import { canonicalNew, canonicalPath } from "./canonical-path";
import type { Delegates } from "./delegates";
import type { Memory, ShellMemory, SessionState } from "./engine-state";
import { sessionIdOf as sid, type HostContext } from "./host-types";
import type { Job } from "./kata-cli";
import { LIMITS } from "./limits";
import { delegateFolderLine, workFolderLine, type ToolWording } from "./wording";
import { findKataToml, projectOfToml, readKataToml } from "./kata-toml";
import { mcpBlocks, mcpOutcome, mcpToolCommands, mcpVerb, type McpOutcome } from "./mcp";
import { outputRefs, textOf } from "./model";
import type { Platform } from "./platform";
import { offendingRefs, writtenPlaces, type GuardCall } from "./ref-guard";
import { projectOf, qualify, sameRef } from "./refs";
import { passingRuns } from "./seen";
import type { KataCall, KataShell } from "./shell";
import { isShellTool } from "./shell-lex";

// What a session works, as another thread's ref guard needs it: its refs, and the projects it learned without any ref of them.
export type Known = { refs: string[]; projects: string[] };

export interface RefLearningEngine {
	state: SessionState;
	memory(): Memory;
	touched(): ShellMemory;
	currentId(): string | undefined;
	platform: Platform;
	shell: KataShell;
	// Whether the host's own todo list is mirrored: its shell runs prove no test or commit for a refused done.
	// Whether the passing runs of the lead's shell calls are recorded (see `CoreOptions.recordRuns`).
	records: boolean;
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
export type ToolResult = { toolName: string; input?: unknown; content?: unknown; isError?: boolean; details?: { exitCode?: number | null; toolCommands?: unknown }; structuredContent?: unknown; result?: unknown };
export type MoreRefs = () => Promise<Known | undefined> | Known | undefined;

export function createRefLearning(e: RefLearningEngine) {
	const { state, memory, touched, currentId, platform, shell, wording, main, bounded, debug } = e;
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
	async function workspaceProject(folder: string): Promise<string | undefined> {
		const origin = path.resolve(folder);
		const text = await readKataToml(platform, origin);
		if (text !== undefined) return projectOfToml(text);
		return state.plan.parent && await canonicalPath(platform, state.plan.workspace, state.plan.workspace) === await canonicalPath(platform, origin, origin) ? projectOf(state.plan.parent) : undefined;
	}
	const callFolder = (call: KataCall) => call.folder && path.resolve(...call.folder.map(home));
	async function callProject(call: KataCall): Promise<string | undefined> {
		const folder = callFolder(call);
		return call.project || (folder === undefined ? undefined : workspaceProject(folder));
	}
	// What a main session's shell tool call runs and where; undefined for any other tool call.
	function shellInvocation(ctx: HostContext, tool: string, input: unknown): { command: string; cwd: string } | undefined {
		const { command, cwd, workdir } = (input ?? {}) as { command?: unknown; cwd?: string; workdir?: string };
		return !main(ctx) || !isShellTool(tool) || typeof command !== "string" ? undefined : { command, cwd: cwd || workdir || ctx.cwd };
	}
	// Whether a tool result reports a failure: an error, or a nonzero exit code.
	// `exitCode: null` is a shell call with no exit code yet (running, backgrounded); it is no failure, but it proved nothing either.
	const failedResult = (event: { isError?: boolean; details?: { exitCode?: number | null } }) => !!event.isError || (typeof event.details?.exitCode === "number" && event.details.exitCode !== 0);
	// The lead's Kata calls a result reports through Kata's MCP tools (see `./mcp`): a tool of that name whose result has the shape of its verb, or omp's bash
	// form of one. Never a delegate's, and never a failed result (the caller checks). The folder of an MCP call is the session's, and its refs are qualified by the result.
	function mcpCalls(ctx: HostContext, event: ToolResult): { call: KataCall; outcome: McpOutcome }[] {
		if (!main(ctx)) return [];
		const found: { outcome: McpOutcome; proven: boolean }[] = [];
		const verb = mcpVerb(event.toolName), command = (event.input as { command?: unknown } | undefined)?.command;
		if (verb) {
			const outcome = mcpOutcome(verb, event);
			if (outcome) found.push({ outcome, proven: true });
		} else if (isShellTool(event.toolName) && typeof command === "string") {
			const text = textOf(event.content), used = new Set<McpOutcome>();
			// A result that lists the builtin calls omp ran has them proven, each naming its issue; one without the list has the command text read for them.
			const ran = mcpToolCommands(event.details);
			for (const named of ran ? ran.map(call => ({ verb: call.verb, words: call.ref ? [call.ref] : [], proven: true })) : shell.mcpCommands(command)) {
				// The builtin prints one block per successful call, so a call that failed names no block: its operands must fit the block it takes.
				const outcome = mcpBlocks(named.verb, text).find(block => !used.has(block) && (!named.words.length || !block.issue || named.words.some(word => sameRef(word, block.issue!))));
				if (outcome) { used.add(outcome); found.push({ outcome, proven: named.proven }); }
			}
		}
		return found.map(({ outcome, proven }) => ({
			outcome,
			call: {
				kind: outcome.verb, refs: outcome.issues, project: outcome.projects[0], folder: [ctx.cwd], proven, as: false,
				target: outcome.verb === "claim" ? outcome.issue : undefined,
				// A repeated close changed nothing: there is nothing to tidy a second time.
				closes: outcome.verb === "close" && outcome.changed ? outcome.issue : undefined,
			},
		}));
	}
	// A successful shell result of the lead's: the passing tests and commits it proves, for the suggestion a refused done carries. Off for omp, whose `todo` takes no evidence.
	// A host that reports an exit code (`details.exitCode`) proves success only by 0; the others by no error and no background run, which has no exit code at call time.
	function recordRuns(ctx: HostContext, event: { content?: unknown; input?: unknown; details?: { exitCode?: number | null } }, command: string): void {
		// A late result of a session the core has left is nobody's record now.
		if (!e.records || sid(ctx) !== currentId()) return;
		const code = event.details && "exitCode" in event.details ? event.details.exitCode : undefined;
		const passed = code === undefined ? !(event.input as { run_in_background?: unknown } | undefined)?.run_in_background : code === 0;
		if (passed) touched().seen.record(passingRuns(command, textOf(event.content)));
	}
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
		const invocation = shellInvocation(ctx, event.toolName, event.input);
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
	// The project each folder's `.kata.toml` names, with the folder that holds it, read once per folder a call names.
	const workFolders = new Map<string, Promise<{ folder: string; project?: string } | undefined>>();
	// The project `origin`'s nearest `.kata.toml` names, with the folder that holds it; undefined for a folder that names none, which is read again next time
	// (a `kata init` there may give it one).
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
		// The lead's own folder is where the lead already works: a delegate there is no delegate in another project.
		if (path.resolve(platform.cwd(), delegate.dir) === path.resolve(platform.cwd())) return;
		const found = await projectAt(path.resolve(platform.cwd(), delegate.dir));
		// The lead session may have changed while the folder was read: the line is for the session that spawned the delegate.
		if (delegate.leadSessionId !== currentId()) return;
		// A folder in the plan parent's own project (a worktree of the lead's repo) is where the plan already lives: a cross-project ticket worked there needs no new issue.
		if (!found || found.project === projectOf(delegate.ref) || found.project === projectOf(parent)) return;
		e.tellLead(`delegate-folder:${parent}:${found.project}`, delegateFolderLine(delegate.name, found.folder, found.project, delegate.ref, parent));
	}
	// A tool call of the lead's, or of a delegate this session runs, that writes in a folder whose `.kata.toml` names another project than the plan's:
	// the lead's next todo result says so, once per project and plan. A write tool's files count, and a shell call's folder when the call names one.
	async function noteWorkFolder(ctx: HostContext, call: GuardCall): Promise<void> {
		const parent = state.plan.parent;
		// Only a plan `workspace` can move hears of it: an automatic parent, with no KATA_REF or assigned issue fixing it.
		if (!parent || state.plan.local || !state.plan.auto || state.assignedRef || e.configuredRef() || (main(ctx) ? sid(ctx) !== currentId() : !e.delegates.agentOf(ctx))) return;
		const base = ctx.cwd ?? platform.cwd();
		const named = "shell" in call ? (call.shell.cwd ? [{ place: call.shell.cwd, below: true }] : []) : writtenPlaces(call);
		for (const { place, below } of named) {
			// A written file's folder; a shell call's folder, and the paths of a change that reaches below them (folders as well as files), as they are.
			const at = path.resolve(base, home(place)), origin = below ? at : path.dirname(at);
			const found = await projectAt(origin);
			if (!found) continue;
			if (found.project === projectOf(parent)) continue;
			e.tellLead(`work-folder:${parent}:${found.project}`, workFolderLine(found.project, found.folder, projectOf(parent), wording));
		}
	}
	// Called before a tool runs: the text that refuses a call that would put a Kata ref into the repository, or undefined to let it run. It
	// never rejects: an error, a slow check or an off switch (KATA_REF_GUARD=off, 0, false or no) lets the call through. `also`: refs a host knows that
	// this core does not (a delegate on another thread asks its lead); called once, inside the bound, and only for a call that adds text.
	// Every host calls it before each write and shell call, so it also notes the folder the call works in (`noteWorkFolder`), whatever the switch says,
	// within the same bound, so the line is queued before the call runs.
	function refGuard(ctx: HostContext, call: GuardCall, also: MoreRefs = () => undefined): Promise<string | undefined> {
		const noted = bounded(noteWorkFolder(ctx, call).catch(debug), LIMITS.refGuardMs);
		if (!e.refGuardOn()) return noted.then(() => undefined);
		return Promise.all([noted, bounded((async () => {
			const cwd = ctx.cwd ?? platform.cwd();
			await learnCall(ctx, call);
			const workspaces = await Promise.all([...new Set([cwd, state.plan.workspace])].map(root => canonicalPath(platform, ".", root)));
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
			return `Refused: this ${"shell" in call ? "shell" : "write"} call puts ${found.join(", ")} into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.`;
		})(), LIMITS.refGuardMs)]).then(([, refused]) => refused);
	}


	return { knownRefs, workspaceProject, callFolder, callProject, shellInvocation, failedResult, mcpCalls, learn, noteDelegateFolder, refGuard };
}
