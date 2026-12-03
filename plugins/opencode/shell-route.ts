import { mcpCarriesTeammate, mcpDelegateInput, mcpLearn, mcpVerb, type McpServers } from "./mcp";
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
	// The Kata MCP server prefixes a result of Kata's shape has come from, from any session's call; in memory for the plugin's life.
	const servers: McpServers = new Set();
	seam.after(async event => {
		if (mcpVerb(event.tool)) {
			if (event.status !== "error" && !event.error) {
				const done = typeof event.result === "string" ? undefined : event.result;
				mcpLearn(servers, event.tool, { content: typeof event.result === "string" ? event.result : done?.content, structuredContent: done?.output });
			}
			// Kata's MCP tool, direct or nested in Code Mode: its result's `output` is the structured content; a failed call has an `error` and no result.
			const role = await seam.roleOf(event.sessionID);
			if (role.kind !== "lead") return;
			const result = typeof event.result === "string" ? undefined : event.result;
			await role.lead.core.tools.learn(role.lead.contextOf(event.sessionID), { toolName: event.tool, input: event.input, content: typeof event.result === "string" ? event.result : result?.content, structuredContent: result?.output, isError: event.status === "error" || !!event.error });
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
		// A child's Kata MCP create or comment, direct or nested in Code Mode, carries its teammate; the input is replaced, as for `shell`.
		// The lead's carries the `teammate` setting when it sets one and the call names none: Kata's MCP server takes the teammate of a call
		// that names none from its own environment, which may not hold the setting.
		if (mcpCarriesTeammate(event.tool, event.input, undefined, servers)) {
			const role = await seam.roleOf(event.sessionID);
			const lead = seam.settings.kataEnv.KATA_TEAMMATE;
			const input = role.kind === "delegate" ? mcpDelegateInput(event.tool, event.input, role.teammate, undefined, servers)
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
			const { KATA_AUTHOR } = seam.settings.kataEnv;
			const binding = role.assignment?.binding;
			try {
				const where = binding ? await delegateWhere(nodePlatform, shell, command, event.input.cwd || event.input.workdir || seam.ctx.location.directory, binding.workspace) : undefined;
				command = shell.delegate(command, role.teammate, binding, { env: nodePlatform.env, agent: NAMESPACE, id: event.sessionID }, KATA_AUTHOR ? { KATA_AUTHOR } : {}, where);
			}
			catch (error) { throw new CallRefused(error instanceof Error ? error.message : String(error)); }
		}
		if (command !== event.input.command) event.input = { ...event.input, command };
	});
}
