import { assistantMessage, codexSpawnText, SPAWN_PHASE, trackFreeSpawns, PLAN_UPDATED, inboxIntervalMs, keepServers, pruneSessions, learnedServers, outgoing, planChange, changed, forget, recordHook, withCore, type CodexEvent, type CodexPlan, type CodexCall, type CodexState } from "./codex-runtime";
import { todoRules } from "./codex-wording";
import { configPath, updatePlanEnabled } from "./codex-config";
import { Refusal, teammateFor } from "../core/delegates";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { NO_JOB } from "../core/kata-cli";
import { nodePlatform } from "../core/node-host";
import { delegateWhere } from "../core/kata-toml";
import { createReadStream } from "node:fs";
import { mcpCarriesTeammate, mcpLearn, mcpVerb } from "../core/mcp";
import { createInterface } from "node:readline";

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
// The one output this hook prints, written at its end so the lead's warnings can join it.
let output: Record<string, unknown> | undefined;
const deny = (reason: string) => { output = specific("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: reason }); };
const allow = (updatedInput: Record<string, unknown>) => { output = specific("PreToolUse", { permissionDecision: "allow", updatedInput }); };
const context = (hookEventName: string, text: string) => { if (text.trim()) output = specific(hookEventName, { additionalContext: text }); };
// Every event that takes output takes a systemMessage (Codex's schemas); SessionEnd takes none, and a delegate's hooks never carry the lead's warnings.
const flush = () => {
  if (outgoing.warnings.length) output = { ...output, systemMessage: [output?.systemMessage, ...outgoing.warnings].filter(Boolean).join("\n\n") };
  if (output) process.stdout.write(JSON.stringify(output));
};
const inputOf = asObject(event.tool_input);
const callId = String(event.tool_use_id || "");
// A lead spawn's child is `/root/<task_name>` (Codex's AgentPath::ROOT).
const leadSpawnPath = (taskName: string) => `/root/${taskName}`;
// The child's own rollout exists when SubagentStart runs; its first line names the spawn that made it. Unreadable: no path, and the child is untracked.
async function rolloutAgentPath(file: unknown): Promise<string | undefined> {
  if (typeof file !== "string" || !file) return undefined;
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const path = JSON.parse(line)?.payload?.source?.subagent?.thread_spawn?.agent_path;
      return typeof path === "string" && path ? path : undefined;
    }
  } catch { /* unreadable */ } finally { lines.close(); }
  return undefined;
}
const phasesOf = (plan: CodexPlan): NativePhase[] => plan.map(phase => ({ name: phase.name, tasks: phase.tasks.map(item => ({ content: item.content, status: item.status as NativeStatus })) }));
const codexPlan = (value: unknown): CodexPlan | undefined => {
  if (!Array.isArray(value) || value.some(item => !item || typeof item.step !== "string" || !["pending", "in_progress", "completed"].includes(item.status))) return undefined;
  return [{ name: "Tasks", tasks: value.map(item => ({ content: item.step.trim(), status: item.status })) }];
};

// The sources that mean the model's context was reset: what it held is no longer there.
const RESET_SOURCES = ["compact", "clear", "resume"];

async function planRefusal(core: any, ctx: any, state: any, next: CodexPlan): Promise<string | undefined> {
  const seen = new Set<string>();
  for (const task of next[0].tasks) {
    if (seen.has(task.content)) return `"${task.content}" appears more than once`;
    seen.add(task.content);
  }
  const previous = phasesOf(state.plans as CodexPlan), phases = phasesOf(next);
  const missing = await core.todo.applyRefusal(ctx, { op: "init", previous, next: phases });
  if (missing) return missing;
  const completed = await core.todo.applyRefusal(ctx, { op: "done", previous, next: phases });
  return completed;
}

// This hook's recipient's inbox poll: the lead's, or the child's under its agent_id.
const recipientInbox = (state: CodexState) => (state.inboxes ??= {})[agentId ?? "lead"] ??= { polledAt: 0 };
const inboxChange = (recipient: ReturnType<typeof recipientInbox>, inbox: string) => {
  if (inbox === (recipient.delivered ?? "")) return "";
  recipient.delivered = inbox;
  return inbox || "Kata inbox: empty now; the earlier requests need no action.";
};

async function promptContext(core: any, ctx: any, state: CodexState, reset = false): Promise<string> {
  if (reset) { forget(state, agentId ?? "lead"); delete recipientInbox(state).delivered; }
  const { sections } = await core.session.beforePrompt(ctx, { contract: false });
  const recipient = recipientInbox(state);
  recipient.polledAt = Date.now();
  const inbox = sections.inbox || "";
  if (inbox) recipient.delivered = inbox;
  // A subagent gets its assignment and inbox only: the plan and its update_plan rules are the lead's, and the hook refuses a subagent's update_plan.
  const assignment = changed(state, agentId ?? "lead", "assignment", sections.assignment || "");
  if (agentId) return [assignment, inbox].filter(Boolean).join("\n\n");
  return [sections.contract, assignment, inbox, changed(state, agentId ?? "lead", "rules", todoRules(true)), planChange(state, agentId ?? "lead", sections.plan), sections.todo].filter(Boolean).join("\n\n");
}

// Without [tools.update_plan] enabled the lead's plan is never mirrored; say so once per session. A delegate is never told.
async function updatePlanNotice(state: CodexState): Promise<string> {
  if (agentId || state.notices?.updatePlan || await updatePlanEnabled() !== "no") return "";
  (state.notices ??= {}).updatePlan = true;
  return `Kata: update_plan is not enabled in ${configPath()}; plans are not mirrored. Set [tools.update_plan] enabled = true and restart.`;
}

async function pollInbox(core: any, ctx: any, state: CodexState): Promise<string> {
  const recipient = recipientInbox(state);
  if (Date.now() - recipient.polledAt < inboxIntervalMs()) return "";
  recipient.polledAt = Date.now();
  const { sections } = await core.session.beforePrompt(ctx, { contract: false });
  if (sections.inbox === undefined) return "";
  return inboxChange(recipient, sections.inbox || "");
}

async function run() {
  // A lead spawn reserves what its task_name names and waits for its child under that child's exact path.
  // A delegate's own spawns are not tracked.
  if (name === "PreToolUse" && tool === SPAWN && !agentId) {
    const taskName = typeof inputOf.task_name === "string" ? inputOf.task_name : "";
    if (!taskName) return;
    await withCore(event, async (core, ctx, state, _save, root) => {
      const agentPath = leadSpawnPath(taskName);
      const plan = (await core.todo.apply(ctx, "view", {}, NO_JOB, true))?.details?.kata;
      const matches = (plan && "phases" in plan ? plan.phases : []).flatMap((phase: any) => phase.tasks || []).some((item: any) => typeof item.ref === "string" && item.ref.replace(/[^a-z0-9]/g, "_") === taskName);
      // A name that names no item becomes a `Kata task:` line, which the core turns into an item of that title when the child starts.
      const text = matches ? codexSpawnText(taskName) : trackFreeSpawns() ? `Kata task: ${taskName}` : "";
      await root.tools.call(ctx, { startsChild: true });
      let ref: string | undefined;
      try { ref = (await root.delegates.check([text], callId, undefined, NO_JOB))[0]?.ref; }
      catch (error) {
        if (error instanceof Refusal) return deny(error.message);
        /* Kata outage: the child decides on first use. */
      }
      // Codex starts a spawned child at once, and a spawn it rejects gets no result hook, so a call still waiting for the same
      // path or item is a failed spawn: this one replaces it. A child already started holds its item, and check() refused that above.
      state.calls = [...state.calls.filter((call: CodexCall) => call.agentPath !== agentPath && !(ref && call.ref === ref)), { agentPath, text, ...(ref ? { ref } : {}) }];
    });
    return;
  }

  // The child's rollout names its path, which is the one key to the call that spawned it.
  if (name === "SubagentStart") {
    if (!agentId) return;
    const agentPath = await rolloutAgentPath(event.transcript_path);
    await withCore(event, async (core, ctx, state, _save, root) => {
      const call = agentPath ? state.calls.find((item: CodexCall) => item.agentPath === agentPath) : undefined;
      if (call) state.calls = state.calls.filter((item: CodexCall) => item !== call);
      if (!state.delegates.some(record => record.id === agentId)) {
        // Each hook is its own process, so the spawn's check reserved nothing here: the start decides from the call's text.
        await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text: call?.text ?? "", itemPhase: SPAWN_PHASE, agent: typeof event.agent_type === "string" ? event.agent_type : undefined, untracked: !call }, NO_JOB);
      }
      // A subagent's thread starts here: it holds nothing yet.
      context("SubagentStart", await promptContext(core, ctx, state, true));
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
      if (!next) return;
      const refusal = await planRefusal(core, ctx, state, next);
      if (refusal) deny(refusal);
      else { state.stopAttempts = 0; state.stopProgressed = true; }
    });
    return;
  }

  if (name === "PostToolUse" && tool === "update_plan") {
    if (event.tool_response !== PLAN_UPDATED || agentId) return;
    const next = codexPlan(inputOf.plan);
    if (!next) return;
    await withCore(event, async (core, ctx, state) => {
      const notice = await core.todo.notice(ctx, phasesOf(next), { applies: true });
      state.plans = next;
      // The rendered plan, refs included, as a prompt carries it: sent now, so the next prompt has no news.
      const plan = planChange(state, "lead", (await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan);
      context("PostToolUse", [await pollInbox(core, ctx, state), notice, plan].filter(Boolean).join("\n\n"));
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
          : core.shell.withTranscript(command, { env: nodePlatform.env, agent: "codex", id: rootId }, {}, core.session.derivedAddress());
        if (rewritten !== command) allow({ ...inputOf, command: rewritten });
      } catch (error) { deny(error instanceof Error ? error.message : String(error)); }
    });
    return;
  }

  // Kata's MCP tools, under whatever server name Codex gives them: `mcp__<server>__kata_<verb>`.
  if (name === "PreToolUse" && mcpVerb(tool)) {
    await withCore(event, async (core, ctx, state, _save, root) => {
      if (agentId) await root.delegates.used(agentId, NO_JOB);
      const reason = await core.tools.refGuard(ctx, { tool, input: inputOf });
      if (reason) return deny(reason);
      if (!agentId || !mcpCarriesTeammate(tool, inputOf, { servers: learnedServers(state) })) return;
      // A delegate's create, comment and notify go under its own teammate; the lead's calls are left as they are.
      const teammate = core.delegates.assignment(ctx)?.teammate || teammateFor(agentId, rootId);
      if (inputOf.teammate !== teammate) allow({ ...inputOf, teammate });
    });
    return;
  }

  if (name === "PostToolUse" && mcpVerb(tool)) {
    await withCore(event, async (core, ctx, state) => {
      const response = asObject(event.tool_response);
      const source = { content: response.content, structuredContent: response.structuredContent, isError: response.isError === true };
      // Any caller's result shows what its server answers with.
      const servers = learnedServers(state);
      mcpLearn(servers, tool, source);
      keepServers(state, servers);
      await core.tools.result(ctx, { toolName: tool, input: inputOf, ...source });
      // The core binds a claim in the background after its short bound, and this process ends with the hook: wait for the queue behind it.
      if (mcpVerb(tool) === "claim" && !agentId) await core.session.settle(ctx);
      state.stopAttempts = 0;
      state.stopProgressed = true;
      context("PostToolUse", await pollInbox(core, ctx, state));
    });
    return;
  }

  if (name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch")) {
    await withCore(event, async (core, ctx, state) => {
      // Codex reports a Bash result as its output text alone, with no exit code (exitCode: null).
      await core.tools.result(ctx, { toolName: tool, input: inputOf, content: event.tool_response, details: { exitCode: null } });
      // A tool result is progress for the persistent Stop reminder cap.
      state.stopAttempts = 0;
      state.stopProgressed = true;
      context("PostToolUse", await pollInbox(core, ctx, state));
    });
    return;
  }

  if (name === "UserPromptSubmit" || name === "SessionStart") {
    if (name === "SessionStart" && !agentId) await pruneSessions(rootId);
    await withCore(event, async (core, ctx, state) => {
      if (!agentId) { state.stopAttempts = 0; state.stopProgressed = true; }
      const reset = name === "SessionStart" && RESET_SOURCES.includes(String(event.source));
      context(name, [await promptContext(core, ctx, state, reset), name === "SessionStart" ? await updatePlanNotice(state) : ""].filter(Boolean).join("\n\n"));
    });
    return;
  }

  if (name === "Stop") {
    if (event.stop_hook_active === true) {
      await withCore(event, async (core, ctx) => {
        await core.session.settle(ctx);
      });
      return;
    }
    await withCore(event, async (core, ctx, state, save) => {
      // Codex starts a child right after its spawn's result, before the lead's turn ends, so a call still waiting here is stale and would hold its item.
      state.calls = [];
      const last = String(event.last_assistant_message ?? "");
      if (last.trim().endsWith("?")) { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx); await save(); return; }
      if ((state.stopAttempts ?? 0) >= 3 || state.stopProgressed === false) { await core.session.settle(ctx); await save(); return; }
      const reminder = await core.session.stop(ctx, assistantMessage(last));
      if (reminder) {
        const inbox = await pollInbox(core, ctx, state);
        output = { decision: "block", reason: [reminder, inbox].filter(Boolean).join("\n\n"), ...(inbox ? { systemMessage: inbox } : {}) };
      }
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

await recordHook(name);
try { await run(); flush(); }
catch (error) {
  if (name === "PreToolUse" && ["Bash", "apply_patch", "update_plan"].includes(tool)) {
    deny("Kata hook unavailable; retry this operation so repository and delegate guards can run.");
    process.stdout.write(JSON.stringify(output));
  } else if (!(error instanceof Error && error.message.startsWith("Timed out acquiring Codex state lock"))) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
}
