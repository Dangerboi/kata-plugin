import { mcpVerb } from "../core/mcp";
import { CallRefused, type Seam } from "./seam";

type ToolArgs = { command?: unknown; cwd?: string; workdir?: string; teammate?: unknown };

// Kata in the `shell` tool. A child session's commands run under its teammate and its own transcript pair, and `--as` is refused. Every Kata command carries the configured author (and a lead its teammate),
// because the server's environment may not hold them; a lead's `close` also carries its transcript pair. The command is otherwise left as written, so bare `kata` stays `kata`; the configured executable only lets the plugin recognise Kata invocations.
export function install(seam: Seam): void {
	seam.after(async event => {
		// A completed call has a result; a failed one has an `error` and no result.
		const completed = event.status === "completed" ? event.result : undefined;
		const failure = event.status === "error" ? event.error : undefined;
		if (mcpVerb(event.tool)) {
			// Kata's MCP tool, direct or nested in Code Mode: its result's `output` is the structured content.
			const result = typeof completed === "string" ? undefined : completed;
			const failed = event.status === "error";
			const learned = { mcp: event.tool, content: typeof completed === "string" ? completed : (result?.content ?? failure?.message), structuredContent: result?.output, isError: failed };
			const role = await seam.roleOf(event.sessionID);
			if (role.kind === "other") return;
			// Any session's result shows what its server answers with; only the lead's counts as its work.
			role.lead.core.mcp.learn(event.tool, { ...learned, input: event.input }, role.kind === "delegate" ? { ctx: role.lead.contextOf(event.sessionID), delegate: event.sessionID } : undefined);
			if (role.kind === "lead") {
				const ctx = role.lead.contextOf(event.sessionID);
				// A failed MCP claim is routed to `result`, which reads it (the owner of a ticket the lead was told to claim is checked); the other MCP results are only learned from.
				if (failed && mcpVerb(event.tool) === "claim") await role.lead.core.tools.result(ctx, { ...learned, input: event.input });
				else await role.lead.core.tools.learn(ctx, learned);
			}
			return;
		}
		if (event.tool !== "shell") return;
		const role = await seam.roleOf(event.sessionID);
		if (role.kind !== "lead") return;
		const args = (event.input ?? {}) as ToolArgs;
		// The shell tool reports a command that ran and failed as a completed call whose `output.exitCode` is not 0. A call a signal or the timeout ended has `exitCode: null` and metadata `signal`, `timeout` or `killed`, and its output is partial. A call that threw reaches this hook with an `error` and no `result`, so there is no output to learn from.
		const result = typeof completed === "string" ? undefined : completed;
		const exitCode = result?.output?.exitCode;
		const meta = result?.metadata;
		const stopped = !!meta && (meta.signal != null || !!meta.killed || !!meta.timeout);
		const failed = stopped || (typeof exitCode === "number" && exitCode !== 0);
		const ctx = role.lead.contextOf(event.sessionID);
		await role.lead.core.tools.result(ctx, { shell: { command: String(args.command ?? ""), cwd: args.cwd || args.workdir }, content: typeof completed === "string" ? completed : completed?.content, isError: failed, details: { exitCode: typeof exitCode === "number" ? exitCode : null } });
		// A claim the plan keeps its parent against is queued for the next todo result: a request's system text is never changed for it, which would break the provider's prompt cache.
		const kept = await role.lead.core.tools.keptClaim(ctx);
		if (kept) role.lead.core.todo.tell(ctx, `kept-claim-line:${kept}`, kept);
	});

	seam.before(async event => {
		// OpenCode types a tool's input as `unknown`; these are the fields read here.
		const args = (event.input ?? {}) as ToolArgs;
		// A child's Kata MCP create, comment or message-carrying notify, direct or nested in Code Mode, carries its teammate; the input is replaced, as for `shell`.
		// The lead's carries the `teammate` setting when it sets one and the call names none: Kata's MCP server takes the teammate of a call
		// that names none from its own environment, which may not hold the setting.
		if (mcpVerb(event.tool)) {
			const role = await seam.roleOf(event.sessionID);
			if (role.kind === "other") return;
			const lead = seam.settings.kataEnv.KATA_TEAMMATE;
			const routed = role.lead.core.mcp.route(role.lead.contextOf(event.sessionID), event.tool, args, role.kind === "delegate" ? { delegate: event.sessionID, lead: role.lead.id } : { teammate: lead });
			if (routed && "refused" in routed) throw new CallRefused(routed.refused);
			if (routed) event.input = routed.input;
			return;
		}
		if (event.tool !== "shell" || typeof args.command !== "string") return;
		const role = await seam.roleOf(event.sessionID);
		// A session that cannot be read runs the command as written: a failed lookup never refuses a call.
		if (role.kind === "other") return;
		const { shell } = role.lead.core, context = role.lead.contextOf(event.sessionID);
		let command: string;
		try {
			command = await shell.route(context, args.command, { cwd: args.cwd || args.workdir || seam.ctx.location.directory, ...(role.kind === "lead" ? { env: seam.settings.kataEnv } : { delegate: event.sessionID }) });
		}
		catch (error) { throw new CallRefused(error instanceof Error ? error.message : String(error)); }
		if (command !== args.command) event.input = { ...args, command };
	});
}
