import type { Register } from "claude-code";
import { onEnd, onSessionSwitch, onStart } from "./lifecycle";
import { onCompact, onPrompt, onStop } from "./prompt";
import { onTodoCall, onToolCall, onToolList } from "./todo";
import { onDelegateCall, onSpawn } from "./delegates";
import { onLeadShell, onShellCheck } from "./shell";
import { GUARDED_TOOLS, onWriteGuard } from "./write-guard";
import { onTurnComplete, onTurnStart } from "./turn";
import { configure } from "./lead";
import { onBand, onKataCommand, onTickets, onTodoCard, onTodoCommand, onTodoUse } from "./ui";

// The hooks module: one line per event. `claude plugin validate` follows `$` through a helper only when the helper is declared at
// the top of its file, so every helper that takes the `$` a hook gets lives there.
export const register: Register = (on, options) => {
	configure(options as Record<string, unknown>);
	on("session.start", onStart);
	on("classic.SessionStart", { source: ["resume", "fork", "clear"] }, onSessionSwitch);
	on("session.end", onEnd);
	// The task tools go out and `todo` comes in; the todo hook answers a call without `next`, so no later `tool.call` hook sees it.
	on("tool.list", onToolList);
	on("tool.call", { tool: /^todo$/ }, onTodoCall);
	on("tool.call", { agentId: /./ }, onDelegateCall);
	on("tool.call", onToolCall);
	// After `onToolCall`, which calls `next` first and so still sees a refusal.
	on("tool.call", { tool: GUARDED_TOOLS }, onWriteGuard);
	on("tool.call", { tool: "Bash" }, onLeadShell);
	on("tool.check", { tool: "Bash" }, onShellCheck);
	on("agent.spawn", onSpawn);
	on("prompt.submit", onPrompt);
	on("session.compact", onCompact);
	on("turn.start", onTurnStart);
	on("turn.complete", onTurnComplete);
	on("classic.Stop", onStop);
	on("ui.render", { component: "AbovePrompt" }, onBand);
	on("ui.render", { component: "ToolUse" }, onTodoUse);
	on("ui.render", { component: "ToolResult" }, onTodoCard);
	on("prompt.autocomplete", { token: /^#/ }, onTickets);
	on("command.run", { command: "todo" }, onTodoCommand);
	on("command.run", { command: "kata" }, onKataCommand);
};
