import type { Hook, Next, ToolCallEvent, ToolCallResult } from "claude-code";
import type { Runtime } from "./context";
import { runtime } from "./lead";

// Kata commands in Bash calls: a rewrite of the call is the first choice. Auto mode refuses a call a hook changed after the classifier read it (the model's repeat of the exact call
// goes through with the change dropped), so there the call is refused with the exact command to run instead. `refuse`: the call is known to run under auto mode.
export async function runRewritten(rt: Runtime, e: ToolCallEvent, next: Next<"tool.call">, command: string, why: string, refuse: boolean): Promise<ToolCallResult> {
	remember(rt.rewrites, command, e.command);
	return runChanged(next, { ...e, command }, `${why} Run it again exactly like this: ${command}`, refuse);
}

// The same for any changed call: `exact` is the refusal that tells the model how to make the call itself.
export async function runChanged(next: Next<"tool.call">, changed: ToolCallEvent, exact: string, refuse: boolean): Promise<ToolCallResult> {
	if (refuse) return { deny: exact };
	const done = await next(changed);
	if (done.deny !== undefined) return /changed this call's input/i.test(done.deny) ? { deny: exact } : done;
	// The refusal may also arrive as an error result, on its first line. A command that ran and failed starts `Exit code`, and its output may quote the refusal.
	const said = done.isError ? done.text ?? done.result : undefined;
	return typeof said === "string" && /^(?!Exit code )[^\n]*a hook changed this call's input after auto mode/i.test(said) ? { deny: exact } : done;
}

// `Runtime.rewrites` keeps the command each rewrite started from, by rewritten text: the permission check judges a rewritten call as the command the model wrote (`onShellCheck`).
// Keyed by text, so the model's repeat of a refused rewrite is found too.
const MAX_REWRITES = 64;
function remember(rewrites: Map<string, string>, command: string, original: string) {
	rewrites.delete(command);
	rewrites.set(command, original);
	if (rewrites.size > MAX_REWRITES) rewrites.delete(rewrites.keys().next().value!);
}

export const onLeadShell: Hook<"tool.call"> = async ($, e, next) => {
	const rt = runtime();
	if (e.agentId !== undefined || typeof e.command !== "string" || !rt) return next(e);
	const command = await rt.core.shell.route(undefined, e.command, { session: await $.session.id() });
	if (command === e.command) return next(e);
	return runRewritten(rt, e, next, command, "A kata close records the session that made it, and a kata inbox reads the address this session derived for itself.", false);
};

// What a rewrite adds (`env KATA_TRANSCRIPT_...=…` before `kata`, or the same assignments as bare words behind `nohup`,
// `timeout` and the like) keeps a settings allow rule such as `Bash(kata *)` from matching: Claude Code matches no allow rule
// past an `env` prefix or a variable assignment (deny and ask rules see past them). When the engine's own rules would put a
// rewritten call to its decider, the call is allowed if the model's own command is allowed outright. An ask from a hook (a
// PreToolUse guard, another plugin) stands, as does every other verdict: the query runs no PreToolUse hook and carries no call id.
export const onShellCheck: Hook<"tool.check"> = async ($, e, next) => {
	const decided = await next(e);
	const input = e.input as Record<string, unknown>;
	const original = typeof input.command === "string" ? runtime()?.rewrites.get(input.command) : undefined;
	if (decided.decision !== "ask" || decided.hook !== undefined || decided.plugin !== undefined || original === undefined) return decided;
	const judged = await $.tool.check({ tool: e.tool, input: { ...input, command: original } });
	return judged.decision === "allow" ? judged : decided;
};
