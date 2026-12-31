// Generated from core/shell-route.ts; edit there.
import type { Delegates } from "./delegates";
import type { Platform } from "./platform";
import { expandHome, findKataToml, projectOfToml } from "./kata-toml";
import { movesActor, type KataShell, type Where } from "./shell";
import type { HostContext } from "./host-types";
import { leadClosesLine } from "./delegate-text";
import { namesIssue } from "./refs";

// The one place that says whose shell command it is, which teammate it runs under and what the close records. A host keeps only whether the
// tool is a shell and how a changed command is applied (rewrite the call, or refuse it with the exact command to run).

interface ShellRouteOptions {
	// The folder the command runs in; default the delegate's own (`AgentView.dir`) or the context's.
	cwd?: string;
	// The agent that runs the command; absent: the lead.
	delegate?: string;
	// The lead session that salts the teammate of an agent no record names; default this core's session.
	lead?: string;
	// The session a close records, when the host knows a newer one than the context names (Hermes rotates its session id on compaction).
	session?: string;
	// Pin the actor only on a command that may move it (`USER=`, `env -u`): for a host that keeps no variable between calls and refuses a call it changed.
	onlyWhenMoved?: boolean;
	env?: Record<string, string>;
	// The input schema the host lists for an omp bash-form tool name (`mcp__kata_close`); undefined when it lists none. The delegate's writes other than create, comment and notify carry a teammate only when it declares one.
	schema?(tool: string): unknown;
}

interface ShellRouteDeps {
	shell: KataShell;
	platform: Platform;
	namespace: string;
	// The session a close made in `ctx` records; undefined: none (the close then switches the recording off).
	transcript(ctx: HostContext | undefined): string | undefined;
	// A host Kata has no transcript reader for: its commands carry no transcript pair at all.
	noTranscript: boolean;
	delegates(): Pick<Delegates, "agent" | "agentOf" | "teammateOf" | "noteFlagSet">;
	// The actor Kata resolves for `ref` in `cwd`, and the one the settings name when Kata does not answer.
	actor(cwd: string, ref?: string): Promise<string>;
	localActor(): string | undefined;
	// The inbox address the lead derived for itself, when this host derives one.
	derivedAddress(): string | undefined;
}

// The actor a delegate's calls run as. Kata's own order (KATA_AUTHOR, then USER) stands in when Kata does not answer; with neither, this throws the refusal to show the delegate.
async function delegateActor(deps: ShellRouteDeps, cwd: string, ref: string | undefined): Promise<string> {
	try { return await deps.actor(cwd, ref); }
	catch (error) {
		const local = deps.localActor();
		if (local) return local;
		throw new Error(`Kata did not report the actor this subagent's Kata calls run as (${error instanceof Error ? error.message : String(error)}); run the command again.`);
	}
}

// `KATA_AUTHOR` pinned to the session's actor, so no `USER=` or `env -u` in a delegate's command moves its Kata calls to another actor.
async function pinnedEnv(deps: ShellRouteDeps, command: string, cwd: string, ref: string | undefined, onlyWhenMoved: boolean): Promise<Record<string, string>> {
	if (!deps.shell.commands(command).length || (onlyWhenMoved && !movesActor(command))) return {};
	return { KATA_AUTHOR: await delegateActor(deps, cwd, ref) };
}

// The folders a delegate's command works in, with the project each one's `.kata.toml` names, for pinning its Kata calls to the plan.
export async function delegateWhere(host: Pick<Platform, "path" | "readFile" | "realpath" | "home">, shell: { folders(command: string, cwd: string): string[][] }, command: string, cwd: string, workspace?: string): Promise<Where> {
	const found = new Map<string, string | undefined>();
	const dirOf = (parts: string[]) => host.path.resolve(...parts.map(part => expandHome(host, part)));
	const read = async (dir: string) => {
		if (found.has(dir)) return;
		const text = (await findKataToml(host, dir))?.text;
		found.set(dir, text === undefined ? undefined : projectOfToml(text));
	};
	for (const parts of shell.folders(command, cwd)) await read(dirOf(parts));
	if (workspace) await read(dirOf([workspace]));
	const within = (dir: string, base: string) => { const rel = host.path.relative(base, dir); return rel === "" || !(rel === ".." || /^\.\.[\\/]/.test(rel) || /^([a-zA-Z]:)?[\\/]/.test(rel)); };
	return { cwd, resolve: dirOf, within, projectAt: parts => found.get(dirOf(parts)), ...(workspace ? { workspaceProject: found.get(dirOf([workspace])) } : {}) };
}

// Throws the refusal to show the agent (`--as`, an identity variable, an actor that cannot be pinned). The configured executable
// is never written into a command: the agent's bare `kata` stays what it wrote.
export function createShellRoute(deps: ShellRouteDeps): ShellRoute {
	const { shell, platform } = deps;
	return async (ctx, command, options = {}) => {
		const transcript = deps.noTranscript ? undefined : { env: platform.env, agent: deps.namespace, id: options.session ?? deps.transcript(ctx) };
		const extra = options.env ?? {};
		if (options.delegate === undefined) return shell.withTranscript(command, transcript, extra, deps.derivedAddress());
		const id = options.delegate, delegates = deps.delegates();
		// The record a host resolves by the context (omp's, which holds none by id on a worker thread) or else by the agent's id.
		const own = ctx && delegates.agentOf(ctx), view = own?.id === id ? own : delegates.agent(id), binding = view?.binding;
		const teammate = view?.teammate ?? delegates.teammateOf(id, options.lead);
		const base = ctx?.cwd ?? platform.cwd();
		const cwd = options.cwd ?? (view?.dir ? platform.path.resolve(base, expandHome(platform, view.dir)) : base);
		// Every host routes a subagent's command through here, so here is where a flag it sets on its own issue is learned.
		const { calls } = shell.call(command, cwd);
		// omp also runs a Kata MCP tool as a command (`mcp__kata_close <ref>`).
		if (view?.leavesOpen && view.ref) {
			const closed = [...calls.flatMap(call => call.closes ?? []), ...shell.mcpCommands(command).flatMap(call => call.verb === "close" ? call.words : [])];
			if (closed.some(word => namesIssue(word, view.ref!))) throw new Error(leadClosesLine(view.ref));
		}
		for (const { flagged, proven } of calls) if (flagged && proven) delegates.noteFlagSet(ctx, id, flagged);
		const where = binding ? await delegateWhere(platform, shell, command, cwd, binding.workspace) : undefined;
		const pinned = await pinnedEnv(deps, command, binding?.workspace ?? cwd, binding?.parent, !!options.onlyWhenMoved);
		// A host that gives the delegate an address of its own in `env` needs no flag.
		const inbox = !extra.KATA_INBOX_USER && shell.readsOwnInbox(command) ? `${pinned.KATA_AUTHOR ?? await delegateActor(deps, binding?.workspace ?? cwd, binding?.parent)}/${teammate}` : undefined;
		return shell.mcpDelegate(shell.delegate(command, teammate, binding, transcript, { ...pinned, ...extra }, where, inbox), teammate, options.schema);
	};
}

export type ShellRoute = (ctx: HostContext | undefined, command: string, options?: ShellRouteOptions) => Promise<string>;
