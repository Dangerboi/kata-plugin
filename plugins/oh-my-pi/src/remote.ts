import type { RemoteEnd } from "../core/remote-job";
import { MCP_WRITES, mcpVerb } from "../core/mcp";
import { kataShell, READ_VERBS } from "../core/shell";
import { isRecord } from "../core/status";
import path from "node:path";

// Jobs omp-supervisor runs on another host, from both sides: what its `supervisor:job` events say to the lead's plugin, and what this plugin is inside such a job.

export const JOB_CHANNEL = "supervisor:job";
const text = (value: unknown) => typeof value === "string" && value ? value : undefined;

type JobEvent = { state: "started" | "ended"; agentId: string; jobId: string; machine?: string; task?: string; end: RemoteEnd };
export function jobEvent(event: unknown): JobEvent | undefined {
	if (!isRecord(event)) return undefined;
	const agentId = text(event.agentId), jobId = text(event.jobId), { state } = event, work = isRecord(event.work) ? event.work : {};
	if (!agentId || !jobId || (state !== "started" && state !== "ended")) return undefined;
	const where = text(work.state);
	return { state, agentId, jobId, machine: text(event.machine), task: text(event.task),
		end: { status: text(event.status) ?? "unknown", ...(where ? { work: { state: where, commit: text(work.commit), branch: text(work.branch), ...(typeof work.verified === "boolean" ? { verified: work.verified } : {}), reason: text(work.reason), partial: text(work.partial) } } : {}) } };
}

// omp-supervisor sets it in omp sessions on another host than the lead's: the Kata there is that host's own.
export const runsRemotely = (env: Record<string, string | undefined> = process.env) => env.OMP_SUPERVISOR_REMOTE === "1";
export const REMOTE_REFUSAL = "Kata: this session works for a lead on another host, and the Kata here is not the lead's, so nothing of this call ran. Put what you would record in your final reply: the lead's side adds it to the issue and closes it. Reading Kata here shows this host's own copy.";

// What the plugin is in such a session: no contract, no list rules, no mirror, and no write to a Kata nobody reads.
export function remoteSession(pi: any, executable: string): void {
	const shell = kataShell({ basename: file => path.basename(file), executable, vars: [] });
	const writes = (command: string) => shell.variableCommand(command) !== undefined
		|| shell.call(command, "").calls.some(call => call.kind !== undefined && !READ_VERBS.has(call.kind))
		// omp runs a Kata MCP tool as a command too (`mcp__kata_close <ref>`).
		|| shell.mcpCommands(command).some(call => MCP_WRITES.includes(call.verb));
	// The setting may name this backend; the list then stays omp's own.
	pi.registerTodoBackend({ id: "kata", label: "Kata", description: "Off in a session that works for a lead on another host", async replace() {} });
	pi.on("tool_call", (event: any) => {
		const refused = event.toolName === "bash" ? typeof event.input?.command === "string" && writes(event.input.command) : MCP_WRITES.includes(mcpVerb(event.toolName) ?? "");
		return refused ? { block: true, reason: REMOTE_REFUSAL } : undefined;
	});
}
