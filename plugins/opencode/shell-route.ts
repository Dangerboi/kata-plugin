import { nodePlatform } from "./node-host";
import { delegateWhere } from "./kata-toml";
import { NAMESPACE } from "./settings";
import { mcpDelegateInput } from "./shell";
import { CallRefused, type Seam } from "./seam";

// Kata in the `shell` tool. A child session's commands run under its teammate (its delegate record's, or the one derived for
// a child the lead does not track) and its own transcript pair, and `--as` is refused. Every Kata command carries the
// configured author (and a lead its teammate), because the server's environment may not hold them; a lead's `close` also
// carries the lead's transcript pair (the server's environment cannot hold one per session). The command is otherwise left as
// written, so bare `kata` stays `kata`; the configured executable only lets the plugin recognise Kata invocations here and
// runs its own Kata calls. Registered after the write guard (kata.ts), which sees the command as the agent wrote it.
export function install(seam: Seam): void {
	seam.after(async event => {
		const role = await seam.roleOf(event.sessionID);
		if (role.kind !== "lead") return;
		if (event.tool !== "shell") {
			const result = event.result;
			const failed = event.error !== undefined || (typeof event.status === "string" && event.status !== "completed");
			await role.lead.core.tools.result(role.lead.contextOf(event.sessionID), {
				toolName: event.tool,
				input: event.input,
				content: result,
				isError: failed,
			});
			return;
		}
		// The shell tool reports a command that ran and failed as a completed call whose `output.exitCode` is not 0. A call a signal or the timeout ended has `exitCode: null` and metadata `signal`, `timeout` or `killed`, and its output is partial. A call that threw reaches this hook with an `error` and no `result`, so there is no output to learn from.
		const result = typeof event.result === "string" ? undefined : event.result;
		const exitCode = result?.output?.exitCode;
		const meta = result?.metadata;
		const stopped = !!meta && (meta.signal != null || !!meta.killed || !!meta.timeout);
		const failed = stopped || (typeof exitCode === "number" && exitCode !== 0);
		const payload = event.result;
		const content = typeof payload === "string" ? payload
			: Array.isArray(payload?.content) && payload.content.length === 0 && payload?.structuredContent !== undefined ? payload.structuredContent
			: payload?.content ?? payload?.structuredContent ?? payload;
		await role.lead.core.tools.result(role.lead.contextOf(event.sessionID), { toolName: event.tool, input: event.input, content, isError: failed });
	});

	seam.before(async event => {
		const role = await seam.roleOf(event.sessionID);
		if (role.kind === "delegate" && role.assignment) {
			const input = mcpDelegateInput(event.tool, event.input, role.teammate);
			if (input !== event.input) event.input = input;
		}
		if (event.tool !== "shell" || typeof event.input?.command !== "string") return;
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
