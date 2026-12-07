import { mcpCarriesTeammate, mcpDelegateInput, mcpLearn, mcpServers, mcpVerb } from "./mcp";
import { nodePlatform } from "./node-host";
import { delegateWhere } from "./kata-toml";
import { NAMESPACE } from "./settings";
import { CallRefused, type Seam } from "./seam";

// Kata in the `shell` tool. A child session's commands run under its teammate (its delegate record's, or the one derived for
// a child the lead does not track) and its own transcript pair, and `--as` is refused. Every Kata command carries the
// configured author (and a lead its teammate), because the server's environment may not hold them; a lead's `close` also
// carries the lead's transcript pair (the server's environment cannot hold one per session). The command is otherwise left as
// written, so bare `kata` stays `kata`; the configured executable only lets the plugin recognise Kata invocations here and
// runs its own Kata calls. Registered after the write guard (kata.ts), which sees the command as the agent wrote it.
export function install(seam: Seam): void {
	// What the `kata_create` and `kata_comment` results of every session this plugin serves show of their MCP servers; in memory until the plugin reloads.
	const servers = mcpServers();
	seam.after(async event => {
		if (mcpVerb(event.tool)) {
			// Kata's MCP tool, direct or nested in Code Mode: its result's `output` is the structured content; a failed call has an `error` and no result.
			const result = typeof event.result === "string" ? undefined : event.result;
			const failed = event.status === "error" || !!event.error;
			const learned = { toolName: event.tool, input: event.input, content: typeof event.result === "string" ? event.result : (result?.content ?? event.error?.message), structuredContent: result?.output, isError: failed };
			mcpLearn(servers, event.tool, learned);
			const role = await seam.roleOf(event.sessionID);
			if (role.kind !== "lead") return;
			await role.lead.core.tools.learn(role.lead.contextOf(event.sessionID), learned);
			return;
		}
		if (event.tool !== "shell") return;
		const role = await seam.roleOf(event.sessionID);
		if (role.kind !== "lead") return;
		// The shell tool reports a command that ran and failed as a completed call whose `output.exitCode` is not 0. A call a signal or the timeout ended has `exitCode: null` and metadata `signal`, `timeout` or `killed`, and its output is partial. A call that threw reaches this hook with an `error` and no `result`, so there is no output to learn from.
		const result = typeof event.result === "string" ? undefined : event.result;
		const exitCode = result?.output?.exitCode;
		const meta = result?.metadata;
		const stopped = !!meta && (meta.signal != null || !!meta.killed || !!meta.timeout);
		const failed = stopped || (typeof exitCode === "number" && exitCode !== 0);
		await role.lead.core.tools.learn(role.lead.contextOf(event.sessionID), { toolName: event.tool, input: event.input, content: typeof event.result === "string" ? event.result : event.result?.content, isError: failed, details: { exitCode: typeof exitCode === "number" ? exitCode : null } });
	});

	seam.before(async event => {
		// A child's Kata MCP create, comment or message-carrying notify, direct or nested in Code Mode, carries its teammate; the input is replaced, as for `shell`.
		// The lead's carries the `teammate` setting when it sets one and the call names none: Kata's MCP server takes the teammate of a call
		// that names none from its own environment, which may not hold the setting.
		if (mcpCarriesTeammate(event.tool, event.input)) {
			const role = await seam.roleOf(event.sessionID);
			// The role lookup waits, and a result may have come in meanwhile: the servers are read after it.
			if (!mcpCarriesTeammate(event.tool, event.input, { servers })) return;
			const lead = seam.settings.kataEnv.KATA_TEAMMATE;
			const input = role.kind === "delegate" ? mcpDelegateInput(event.tool, event.input, role.teammate)
				: role.kind === "lead" && lead && !event.input.teammate ? { ...event.input, teammate: lead } : undefined;
			if (input) event.input = input;
			return;
		}
		if (event.tool !== "shell" || typeof event.input?.command !== "string") return;
		const role = await seam.roleOf(event.sessionID);
		// A session that cannot be read runs the command as written: a failed lookup never refuses a call.
		if (role.kind === "other") return;
		const { shell } = role.lead.core;
		let command: string = event.input.command;
		if (!shell.commands(command).length) return;
		if (role.kind === "lead") command = shell.withTranscript(command, { env: nodePlatform.env, agent: NAMESPACE, id: event.sessionID }, seam.settings.kataEnv);
		else {
			const binding = role.assignment?.binding;
			try {
				const where = binding ? await delegateWhere(nodePlatform, shell, command, event.input.cwd || event.input.workdir || seam.ctx.location.directory, binding.workspace) : undefined;
				const pinned = await role.lead.core.delegates.pinnedEnv(command, binding?.workspace ?? seam.ctx.location.directory, binding?.parent);
				command = shell.delegate(command, role.teammate, binding, { env: nodePlatform.env, agent: NAMESPACE, id: event.sessionID }, pinned, where);
			}
			catch (error) { throw new CallRefused(error instanceof Error ? error.message : String(error)); }
		}
		if (command !== event.input.command) event.input = { ...event.input, command };
	});
}
