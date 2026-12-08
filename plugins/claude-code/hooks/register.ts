import type { Register } from "claude-code";
import { onEnd, onSessionLoad, onStart } from "./lifecycle";
import { onCompact, onPrompt, onStop } from "./prompt";
import { onTodoCall, onToolCall, onToolList, onToolOffer } from "./todo";
import { onWorkflowCall } from "./workflow";
import { onAgentCall, onDelegateCall, onSpawn } from "./delegates";
import { onLeadShell, onShellCheck } from "./shell";
import { GUARDED_TOOLS, onWriteGuard } from "./write-guard";
import { onStopFailure, onTurnComplete, onTurnStart } from "./turn";
import { configure } from "./lead";
import { TODO_TOOL_NAME } from "./context";
import { onBand, onKataCommand, onTickets, onTodoCard, onTodoCommand, onTodoUse } from "./ui";

// `claude plugin validate` follows `$` through a helper only when the helper is declared at the top of its file, so every
// helper that takes the `$` a hook gets lives there.
export const register: Register = (on, options) => {
	configure(options as Record<string, unknown>);
	on("session.start", onStart);
	// /resume, /clear and /branch fire no `session.start`; `session.load` switches to the new session, also under a managed-settings guard.
	on("session.load", onSessionLoad);
	on("session.end", onEnd);
	// The task tools go out and `todo` comes in; the todo hook answers a call without `next`, so no later `tool.call` hook sees it.
	on("tool.list", onToolList);
	// A subagent the lead does not track is not offered `todo`; it would only be refused.
	on("tool.offer", { tool: TODO_TOOL_NAME }, onToolOffer);
	on("tool.call", { tool: TODO_TOOL_NAME }, onTodoCall);
	on("tool.call", { tool: "Agent" }, onAgentCall);
	on("tool.call", { tool: "Workflow" }, onWorkflowCall);
	on("tool.call", { agentId: /./ }, onDelegateCall);
	on("tool.call", onToolCall);
	// After `onToolCall`, which calls `next` first and so still sees a refusal. A delegate's call is guarded as `onDelegateCall`
	// rewrote it; a lead's, before `onLeadShell` rewrites it.
	on("tool.call", { tool: GUARDED_TOOLS }, onWriteGuard);
	on("tool.call", { tool: "Bash" }, onLeadShell);
	on("tool.check", { tool: "Bash" }, onShellCheck);
	on("agent.spawn", onSpawn);
	on("prompt.submit", onPrompt);
	on("session.compact", onCompact);
	on("turn.start", onTurnStart);
	on("turn.complete", onTurnComplete);
	on("classic.Stop", onStop);
	on("classic.StopFailure", onStopFailure);
	on("ui.render", { component: "AbovePrompt" }, onBand);
	on("ui.render", { component: "ToolUse" }, onTodoUse);
	on("ui.render", { component: "ToolResult" }, onTodoCard);
	on("prompt.autocomplete", { token: /^#/ }, onTickets);
	on("command.run", { command: "todo" }, onTodoCommand);
	on("command.run", { command: "kata" }, onKataCommand);
};
