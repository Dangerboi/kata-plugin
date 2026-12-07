import { assistantMessage, codexSpawnText, withCore, type CodexEvent, type CodexPlan, type CodexCall } from "./codex-runtime";
import { Refusal, teammateFor } from "../core/delegates";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { NO_JOB } from "../core/kata-cli";
import { nodePlatform } from "../core/node-host";
import { delegateWhere } from "../core/kata-toml";
import { readFile } from "node:fs/promises";
export { PLUGIN_VERSION } from "../version";

// Codex 0.174.0's spawn tool, with default features and with multi_agent_v2.
const SPAWN = "collaborationspawn_agent";

const input = await new Promise<string>(resolve => {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { text += chunk; });
  process.stdin.on("end", () => resolve(text));
});
const event = JSON.parse(input || "{}") as CodexEvent;
const name = String(event.hook_event_name || "");
const tool = String(event.tool_name || "");
const rootId = String(event.session_id || "unknown");
const asObject = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};
const agentId = typeof event.agent_id === "string" && event.agent_id ? event.agent_id : undefined;

const specific = (hookEventName: string, fields: Record<string, unknown> = {}) => ({ hookSpecificOutput: { hookEventName, ...fields } });
const deny = (reason: string) => process.stdout.write(JSON.stringify(specific("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: reason })));
const allow = (updatedInput: Record<string, unknown>) => process.stdout.write(JSON.stringify(specific("PreToolUse", { permissionDecision: "allow", updatedInput })));
const context = (hookEventName: string, text: string) => { if (text.trim()) process.stdout.write(JSON.stringify(specific(hookEventName, { additionalContext: text }))); };
const inputOf = asObject(event.tool_input);
const callId = String(event.tool_use_id || `${name}:${Date.now()}`);
// A lead spawn's child is `/root/<task_name>` (Codex's AgentPath::ROOT); the spawn result returns that path as its `task_name`.
const leadSpawnPath = (taskName: string) => `/root/${taskName}`;
// The child's own rollout exists when SubagentStart runs; its first line names the spawn that made it. Unreadable: no path, and the child is untracked.
async function rolloutAgentPath(file: unknown): Promise<string | undefined> {
  if (typeof file !== "string" || !file) return undefined;
  try {
    const path = JSON.parse((await readFile(file, "utf8")).split("\n", 1)[0])?.payload?.source?.subagent?.thread_spawn?.agent_path;
    return typeof path === "string" && path ? path : undefined;
  } catch { return undefined; }
}
const phasesOf = (plan: CodexPlan): NativePhase[] => plan.map(phase => ({ name: phase.name, tasks: phase.tasks.map(item => ({ content: item.content, status: item.status as NativeStatus })) }));
const codexPlan = (value: unknown): CodexPlan => {
  const items = Array.isArray(value) ? value : [];
  return [{ name: "Tasks", tasks: items.map(item => {
    const row = asObject(item);
    const status = row.status === "in_progress" || row.status === "completed" ? row.status : "pending";
    return { content: String(row.step || "").trim(), status };
  }).filter(item => item.content) }];
};
const viewPlan = (result: any): string => JSON.stringify(result?.details?.kata || {});

async function planUpdate(core: any, ctx: any, state: any, next: CodexPlan): Promise<string | undefined> {
  const previous = state.plans as CodexPlan;
  const previousPhases = phasesOf(previous);
  const nextPhases = phasesOf(next);
  if (previous.length) {
    const missing = await core.todo.applyRefusal(ctx, { op: "init", previous: previousPhases, next: nextPhases });
    if (missing) return `${codexWording(missing)}\nCodex update_plan has no cancelled status. Close an omitted issue as wontfix, or send the step back in the list.`;
    const completed = await core.todo.applyRefusal(ctx, { op: "done", previous: previousPhases, next: nextPhases });
    if (completed) return codexWording(completed);
  }
  await core.todo.mirror(ctx, nextPhases);
  await core.todo.apply(ctx, "view", {}, NO_JOB);
  // The baseline is Codex's last accepted list. Kata may normalize statuses or omit
  // completed rows, so comparing its view would freeze the native plan forever.
  state.plans = next;
  return undefined;
}

// Codex encrypts the spawn's message, so only its task_name can name a plan item.
const CODEX_DELEGATE = "- Delegate: put the work in the list and set the spawn's `task_name` to its item's ref with every character other than a lowercase letter or digit written as `_` (`kata-plugin#ab12` becomes `kata_plugin_ab12`), else the subagent is untracked. The spawn's message is encrypted and never read.";

function codexWording(text: string): string {
  return text
    .replace(/^- Delegate: .*$/m, CODEX_DELEGATE)
    .replace("- todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.", "- Remove a step from update_plan only after closing its issue as wontfix with kata close; a ticket item only gets a comment.")
    .replaceAll(/\/todo\s+takeover\b/gi, "ask the user to take over the issue")
    .replaceAll(/\/todo\s+workspace\b/gi, "start the next session in")
    .replaceAll(/\/todo\s+ref\s+<ref>/gi, "kata claim <ref>")
    .replaceAll(/\/todo\b/gi, "update_plan")
    .replaceAll(/`todo\s+[^`\n]+`/gi, "update_plan")
    .replaceAll(/\btodo\s+(done|drop|append|init|view|start|block|unblock|op=\w+)\b/gi, "update_plan")
    .replaceAll(/\btodo\s+(?=[A-Za-z])/gi, "update_plan ")
    .replaceAll(/`omp\s+[^`\n]+`/gi, "the host command")
    .replaceAll(/\bomp's\b/gi, "the host's")
    .replaceAll(/\bomp\s+(?=[A-Za-z])/gi, "the host ");
}

async function promptContext(core: any, ctx: any): Promise<string> {
  const { sections } = await core.session.beforePrompt(ctx, { contract: false });
  // A subagent gets its assignment and inbox only: the plan and its update_plan rules are the lead's, and the hook refuses a subagent's update_plan.
  if (agentId) return [codexWording(sections.assignment || ""), sections.inbox].filter(Boolean).join("\n\n");
  return [sections.contract, sections.assignment, sections.inbox, sections.todoRules, sections.plan, sections.todo]
    .map((section, index) => index === 2 || index === 4 ? section : codexWording(section || ""))
    .filter(Boolean).join("\n\n");
}

async function run() {
  // A lead spawn reserves what its task_name names and waits for its child under that child's exact path.
  // A delegate's own spawns are not tracked.
  if (name === "PreToolUse" && tool === SPAWN && !agentId) {
    const taskName = typeof inputOf.task_name === "string" ? inputOf.task_name : "";
    if (!taskName) return;
    await withCore(event, async (_core, ctx, state, _save, root) => {
      const text = codexSpawnText(taskName), agentPath = leadSpawnPath(taskName);
      await root.tools.call(ctx, { startsChild: true });
      let ref: string | undefined;
      try { ref = (await root.delegates.check([text], callId, undefined, NO_JOB))[0]?.ref; }
      catch (error) {
        if (error instanceof Refusal) return deny(error.message);
        /* Kata outage: the child decides on first use. */
      }
      // Each hook is its own process, so a reservation lives only in the calls kept here until the child starts.
      if (ref && state.calls.some((call: CodexCall) => call.ref === ref && call.agentPath !== agentPath)) return deny(`Task ${ref} is already delegated.`);
      state.calls = [...state.calls.filter((call: CodexCall) => call.agentPath !== agentPath), { id: callId, agentPath, text, ...(ref ? { ref } : {}) }];
    });
    return;
  }

  // The result's task_name is the child's full path. A result without one started no child, so its call is dropped and the item can be delegated again.
  if (name === "PostToolUse" && tool === SPAWN && !agentId) {
    let spawned: unknown;
    try { spawned = JSON.parse(String(event.tool_response)).task_name; } catch { /* no child */ }
    await withCore(event, async (_core, _ctx, state) => {
      const call = state.calls.find((item: CodexCall) => item.id === callId);
      if (!call) return;
      if (typeof spawned === "string" && spawned) call.agentPath = spawned;
      else state.calls = state.calls.filter((item: CodexCall) => item !== call);
    });
    return;
  }

  // The child's rollout names its path, which is the one key to the call that spawned it, in either order with the spawn result.
  if (name === "SubagentStart") {
    if (!agentId) return;
    const agentPath = await rolloutAgentPath(event.transcript_path);
    await withCore(event, async (core, ctx, state, _save, root) => {
      const call = agentPath ? state.calls.find((item: CodexCall) => item.agentPath === agentPath) : undefined;
      if (call) state.calls = state.calls.filter((item: CodexCall) => item !== call);
      if (!state.delegates.some(record => record.id === agentId)) {
        // Each hook is its own process, so the spawn's check reserved nothing here: the start decides from the call's text.
        await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text: call?.text ?? "", agent: typeof event.agent_type === "string" ? event.agent_type : undefined, untracked: !call }, NO_JOB);
      }
      context("SubagentStart", await promptContext(core, ctx));
    });
    return;
  }

  // Codex reports no outcome, so a stop is an ended run.
  if (name === "SubagentStop") {
    if (!agentId) return;
    await withCore(event, async (_core, _ctx, _state, _save, root) => {
      const report = String(event.last_assistant_message || "").trim();
      if (report) await root.delegates.apply({ type: "reported", id: agentId, text: report }, NO_JOB);
      await root.delegates.apply({ type: "exited", id: agentId, outcome: "ended" }, NO_JOB);
    });
    return;
  }

  if (name === "PreToolUse" && tool === "update_plan") {
    if (agentId) return deny("Only the lead Codex session can replace the shared Kata plan.");
    await withCore(event, async (core, ctx, state, _save, root) => {
      const next = codexPlan(inputOf.plan);
      const refusal = await planUpdate(core, ctx, state, next);
      if (refusal) deny(refusal);
      else { state.stopAttempts = 0; state.stopProgressed = true; }
    });
    return;
  }

  if (name === "PostToolUse" && tool === "update_plan") {
    await withCore(event, async (core, ctx, _state, _save, root) => {
      if (agentId) await root.delegates.used(agentId, NO_JOB);
      context("PostToolUse", `Current Kata plan:\n${viewPlan(await core.todo.apply(ctx, "view", {}, NO_JOB))}`);
    });
    return;
  }

  if (name === "PreToolUse" && (tool === "Bash" || tool === "apply_patch")) {
    await withCore(event, async (core, ctx, _state, _save, root) => {
      if (agentId) await root.delegates.used(agentId, NO_JOB);
      const guardInput = tool === "apply_patch" && typeof inputOf.command === "string" && !inputOf.patchText
        ? { ...inputOf, patchText: inputOf.command }
        : inputOf;
      const reason = await core.tools.refGuard(ctx, { tool, input: guardInput });
      if (reason) return deny(reason);
      if (tool === "apply_patch") return;
      const command = typeof inputOf.command === "string" ? inputOf.command : undefined;
      if (!command) return;
      const assignment = core.delegates.assignment(ctx);
      try {
        const delegate = !!agentId;
        const teammate = assignment?.teammate || teammateFor(agentId || rootId, rootId);
        const binding = assignment?.binding;
        const cwd = event.cwd || process.cwd();
        const where = binding ? await delegateWhere(nodePlatform, core.shell, command, cwd, binding.workspace) : undefined;
        const pinned = delegate ? await core.delegates.pinnedEnv(command, cwd, binding?.parent) : {};
        const rewritten = delegate
          ? core.shell.delegate(command, teammate, binding, { env: nodePlatform.env, agent: "codex", id: agentId || rootId }, pinned, where)
          : core.shell.withTranscript(command, { env: nodePlatform.env, agent: "codex", id: rootId });
        if (rewritten !== command) allow({ ...inputOf, command: rewritten });
      } catch (error) { deny(error instanceof Error ? error.message : String(error)); }
    });
    return;
  }

  if (name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch")) {
    await withCore(event, async (core, ctx, state) => {
      // Codex's result is the output text alone, with no exit code, so it proves nothing (a failed `kata claim` is no claim).
      await core.tools.result(ctx, { toolName: tool, input: inputOf, content: event.tool_response, details: { exitCode: null } });
      // A tool result is progress for the persistent Stop reminder cap.
      state.stopAttempts = 0;
      state.stopProgressed = true;
    });
    return;
  }

  if (name === "UserPromptSubmit" || name === "SessionStart") {
    await withCore(event, async (core, ctx, state) => {
      if (!agentId) { state.stopAttempts = 0; state.stopProgressed = true; }
      context(name, await promptContext(core, ctx));
    });
    return;
  }

  if (name === "Stop") {
    if (event.stop_hook_active === true) {
      await withCore(event, async (core, ctx) => { await core.session.settle(ctx); });
      return;
    }
    await withCore(event, async (core, ctx, state, save) => {
      // Codex starts a child right after its spawn's result, before the lead's turn ends, so a call still waiting here is stale and would hold its item.
      state.calls = [];
      const last = String(event.last_assistant_message ?? "");
      if (last.trim().endsWith("?")) { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx); await save(); return; }
      if ((state.stopAttempts ?? 0) >= 3 || state.stopProgressed === false) { await core.session.settle(ctx); await save(); return; }
      const reminder = await core.session.stop(ctx, assistantMessage(last));
      if (reminder) process.stdout.write(JSON.stringify({ decision: "block", reason: codexWording(reminder) }));
      if (reminder) { state.stopAttempts = (state.stopAttempts ?? 0) + 1; state.stopProgressed = false; }
      else { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx); }
      await save();
    });
    return;
  }

  if (name === "SessionEnd") {
    await withCore(event, async (core, ctx, state, save) => {
      state.calls = [];
      await save();
      await core.session.end(ctx, { resumable: true });
    });
  }
}

try { await run(); }
catch (error) {
  if (name === "PreToolUse" && ["Bash", "apply_patch", "update_plan"].includes(tool)) {
    deny("Kata hook unavailable; retry this operation so repository and delegate guards can run.");
  } else if (!(error instanceof Error && error.message.startsWith("Timed out acquiring Codex state lock"))) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
}
