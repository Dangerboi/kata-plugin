// Generated from core/shell-route.ts; edit there.
import type { Delegates } from "./delegates";
import type { Platform } from "./platform";
import { delegateWhere, expandHome } from "./kata-toml";
import { movesActor, type KataShell } from "./shell";
import type { HostContext } from "./host-types";

// How a host's shell command reaches Kata as the lead or as a delegate: the one place that says whose command it is, which teammate it runs
// under, where Kata resolves the actor, what the close records and what the lead's own `kata inbox` reads. A host keeps only whether the
// tool is a shell and how a changed command is applied (rewrite the call, or refuse it with the exact command to run).

export interface ShellRouteOptions {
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
	// Set in front of every Kata command, for the lead or the delegate alike.
	env?: Record<string, string>;
}

export interface ShellRouteDeps {
	shell: KataShell;
	platform: Platform;
	namespace: string;
	// The session a close made in `ctx` records; undefined: none (the close then switches the recording off).
	transcript(ctx: HostContext | undefined): string | undefined;
	// A host Kata has no transcript reader for: its commands carry no transcript pair at all.
	noTranscript: boolean;
	delegates(): Pick<Delegates, "agent" | "agentOf" | "teammateOf">;
	// The actor Kata resolves for `ref` in `cwd`, and the one the settings name when Kata does not answer.
	actor(cwd: string, ref?: string): Promise<string>;
	localActor(): string | undefined;
	// The inbox address the lead derived for itself, when this host derives one.
	derivedAddress(): string | undefined;
}

// `KATA_AUTHOR` pinned to the session's actor, so no `USER=` or `env -u` in a delegate's command moves its Kata calls to another actor. Kata's
// own order (KATA_AUTHOR, then USER) stands in when Kata does not answer; with neither, this throws the refusal to show the delegate.
async function pinnedEnv(deps: ShellRouteDeps, command: string, cwd: string, ref: string | undefined, onlyWhenMoved: boolean): Promise<Record<string, string>> {
	if (!deps.shell.commands(command).length || (onlyWhenMoved && !movesActor(command))) return {};
	try { return { KATA_AUTHOR: await deps.actor(cwd, ref) }; }
	catch (error) {
		const local = deps.localActor();
		if (local) return { KATA_AUTHOR: local };
		throw new Error(`Kata did not report the actor this subagent's Kata calls run as (${error instanceof Error ? error.message : String(error)}); run the command again.`);
	}
}

// The command to run in place of `command`, which is `command` itself when nothing changes. A delegate's carries its teammate, its binding's
// workspace and project, its actor and its own transcript pair; the lead's carries its transcript pair on a close and its derived inbox on
// `kata inbox`. Throws the refusal to show the agent (`--as`, an identity variable, an actor that cannot be pinned). The configured executable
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
		const where = binding ? await delegateWhere(platform, shell, command, cwd, binding.workspace) : undefined;
		const pinned = await pinnedEnv(deps, command, binding?.workspace ?? cwd, binding?.parent, !!options.onlyWhenMoved);
		return shell.mcpDelegate(shell.delegate(command, teammate, binding, transcript, { ...pinned, ...extra }, where), teammate);
	};
}

export type ShellRoute = (ctx: HostContext | undefined, command: string, options?: ShellRouteOptions) => Promise<string>;
