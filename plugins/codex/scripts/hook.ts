import { assistantMessage, selectDelegateCall, withCore, type CodexEvent, type CodexPlan, type CodexCall, type CodexReservation, type CodexStart, type CodexUnboundStart } from "./codex-runtime";
import { Refusal, spawnText, teammateFor, type DelegateAssignment } from "../core/delegates";
import type { NativePhase, NativeStatus } from "../core/native-mirror";
import { NO_JOB } from "../core/kata-cli";
import { nodePlatform } from "../core/node-host";
import { delegateWhere } from "../core/kata-toml";
import { closeSync, openSync, readSync } from "node:fs";
export { PLUGIN_VERSION } from "../version";

const isSpawnTool = (value: string) => ["spawn_agent", "Agent", "collaboration.spawn_agent", "collaborationspawn_agent"].includes(value);

const input = await new Promise<string>(resolve => {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { text += chunk; });
  process.stdin.on("end", () => resolve(text));
});
const event = JSON.parse(input || "{}") as CodexEvent;
const name = String(event.hook_event_name || event.event || "");
const tool = String(event.tool_name || event.tool || "");
const rootId = String(event.session_id || event.thread_id || "unknown");
const agentId = typeof event.agent_id === "string" ? event.agent_id : typeof event.agentId === "string" ? event.agentId : undefined;

const specific = (hookEventName: string, fields: Record<string, unknown> = {}) => ({ hookSpecificOutput: { hookEventName, ...fields } });
const deny = (reason: string) => process.stdout.write(JSON.stringify(specific("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: reason })));
const allow = (updatedInput: Record<string, unknown>) => process.stdout.write(JSON.stringify(specific("PreToolUse", { permissionDecision: "allow", updatedInput })));
const context = (hookEventName: string, text: string) => { if (text.trim()) process.stdout.write(JSON.stringify(specific(hookEventName, { additionalContext: text }))); };
const asObject = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};
const inputOf = asObject(event.tool_input);
const outputOf = (() => {
  const raw = event.tool_response ?? event.tool_output ?? event.tool_result;
  if (typeof raw !== "string") return asObject(raw);
  try { return asObject(JSON.parse(raw)); } catch { return {}; }
})();
const callId = String(event.tool_use_id || event.tool_call_id || event.call_id || event.id || `${name}:${Date.now()}`);
const eventAgent = (value: unknown) => typeof value === "string" && value ? value : undefined;
const identity = (value: unknown): string | undefined => {
  const direct = eventAgent(value);
  if (direct) return direct;
  const object = asObject(value);
  for (const key of ["ref", "ciphertext", "task_name", "taskName", "agent_path", "agentPath", "id"]) {
    if (!(key in object)) continue;
    const nested = identity(object[key]);
    if (nested) return nested;
  }
  return undefined;
};
const agentType = eventAgent(event.agent_type) || eventAgent(event.agentType);
const agentFromOutput = eventAgent(outputOf.agent_id) || eventAgent(outputOf.agentId) || eventAgent(outputOf.agent?.id);
const threadSpawn = asObject(event.thread_spawn ?? event.threadSpawn);
const threadSpawnPath = identity(threadSpawn.agent_path || threadSpawn.agentPath || event.agent_path || event.agentPath);
const transcriptSpawnPath = (sourceEvent: CodexEvent) => {
  const file = sourceEvent.transcript_path || sourceEvent.transcriptPath;
  if (typeof file !== "string") return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(64 * 1024);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    const first = buffer.subarray(0, bytes).toString("utf8").split(/\r?\n/, 1)[0];
    const row = asObject(JSON.parse(first));
    const source = asObject(row.payload ? asObject(row.payload).source : row.source);
    const subagent = asObject(source.subagent);
    const spawn = asObject(subagent.thread_spawn ?? subagent.threadSpawn);
    return identity(spawn.agent_path || spawn.agentPath);
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
};
const textFrom = (value: Record<string, any>) => {
  const instructions = value.prompt || value.description || (typeof value.message === "string" && !/^gAAAA/.test(value.message) ? value.message : "");
  const taskName = value.task_name || value.taskName;
  return [instructions, taskName].filter(value => typeof value === "string" && value.trim()).map(value => String(value).trim()).filter((value, index, all) => all.indexOf(value) === index).join("\n");
};
const phasesOf = (plan: CodexPlan): NativePhase[] => plan.map(phase => ({ name: phase.name, tasks: phase.tasks.map(item => ({ content: item.content, status: item.status as NativeStatus })) }));
const codexPlan = (value: unknown): CodexPlan => {
  const items = Array.isArray(value) ? value : [];
  return [{ name: "Tasks", tasks: items.map(item => {
    const row = asObject(item);
    const status = row.status === "in_progress" || row.status === "completed" ? row.status : "pending";
    return { content: String(row.step || row.content || "").trim(), status };
  }).filter(item => item.content) }];
};
const viewPlan = (result: any): string => JSON.stringify(result?.details?.kata || {});
const assignmentText = (assignment: DelegateAssignment | undefined) => assignment ? `Kata assignment ${assignment.ref} (${assignment.teammate}) in ${assignment.workspace}.` : "";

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

function codexWording(text: string): string {
  return text
    .replace("- todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.", "- Remove a step from update_plan only after closing its issue as wontfix with kata close; a ticket item only gets a comment.")
    .replaceAll(/\/todo\s+takeover\b/gi, "ask the user to take over the issue")
    .replaceAll(/\/todo\s+workspace\b/gi, "start the next session in")
    .replaceAll(/\/todo\s+ref\s+<ref>/gi, "kata claim <ref>")
    .replaceAll(/\btodo\s+(done|drop|append)\b/gi, "update_plan")
    .replaceAll(/\btodo\s+op=(?:init|view)\b/gi, "update_plan");
}

async function promptContext(core: any, ctx: any): Promise<string> {
  const { sections } = await core.session.beforePrompt(ctx, { contract: false, inbox: true });
  return codexWording([sections.contract, sections.assignment, sections.inbox, sections.todoRules, sections.plan, sections.todo]
    .filter(Boolean).join("\n\n"));
}

async function delegateStart(root: any, core: any, ctx: any, state: any) {
  const id = agentId || (typeof event.thread_id === "string" ? event.thread_id : rootId);
  if (!id) return;
  let call: CodexCall | undefined = selectDelegateCall(state.calls, agentId, undefined, id);
  const taskName = identity(event.task_name) || identity(event.taskName) || identity(threadSpawn.task_name || threadSpawn.taskName);
  const nickname = eventAgent(event.nickname);
  // A rollout path is a stable host identifier. Match it only exactly: a
  // suffix match lets nested paths (for example `auth/refactor` and
  // `refactor`) steal one another's reservations.
  const observedPath = threadSpawnPath || transcriptSpawnPath(event);
  if (!call && observedPath) {
    const matches = state.calls.filter((item: CodexCall) => item.agentPath === observedPath || item.taskName === observedPath);
    if (matches.length === 1) call = matches[0];
  }
  if (!call && taskName) {
    const matches = state.calls.filter((item: CodexCall) => !item.started && (item.taskName === taskName || item.nickname === taskName));
    if (matches.length === 1) call = matches[0];
  }
  if (!call && nickname) call = selectDelegateCall(state.calls, undefined, nickname);
  const pending = (state.pendingStarts as Array<{ agentType?: string; taskName?: string; nickname?: string }> | undefined) ?? [];
  // A v2 result can arrive before SubagentStart with only task_name/nickname.
  // Consume its tombstone before looking at ordinary reservations. Otherwise
  // an earlier unbindable child can take the only remaining same-type call.
  const pendingMatches = pending.filter(start =>
    (!agentType || !start.agentType || start.agentType === agentType) &&
    (!taskName || !start.taskName || start.taskName === taskName) &&
    (!nickname || !start.nickname || start.nickname === nickname));
  const pendingIndex = pendingMatches.length === 1 ? pending.indexOf(pendingMatches[0]) : -1;
  const pendingAmbiguous = pendingMatches.length > 1;
  // Without a child type, every unstarted call remains a possible owner, so
  // do not consume one tombstone by guessing across agent types.
  const compatibleCalls = state.calls.filter((item: CodexCall) => !item.started && (!agentType || item.agent === agentType));
  // A tombstone and an unstarted call of the same type cannot identify which
  // child owns which reservation. Release those calls before recording this
  // start as untracked, so a later child cannot take one by elimination.
  const pendingHasCompetingCall = !call && pendingMatches.length > 0 && compatibleCalls.length > 0;
  if (pendingHasCompetingCall) {
    for (const competing of compatibleCalls) root.delegates.release(competing.id);
    state.calls = state.calls.filter((item: CodexCall) => !compatibleCalls.includes(item));
    for (const competing of compatibleCalls) pending.push({ agentType: competing.agent });
    if (pendingIndex >= 0) pending.splice(pendingIndex, 1);
  }
  if (!call && (pendingHasCompetingCall || pendingAmbiguous)) {
    // This child cannot own any one of the compatible tombstones. Retire the
    // tombstones and record the child immediately as untracked, so a later
    // spawn cannot claim it by elimination.
    // Retire exactly one tombstone for the child that just started.
    if (pendingMatches.length) {
      const index = pending.indexOf(pendingMatches[0]);
      if (index >= 0) pending.splice(index, 1);
    }
    state.pendingStarts = pending;
    await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: "", name: nickname, agent: agentType, index: 0, untracked: true }, NO_JOB);
    const prompt = await promptContext(core, ctx);
    context("SubagentStart", prompt || assignmentText(root.delegates.assignment(ctx)));
    return;
  }
  if (!call && pendingIndex >= 0 && !pendingHasCompetingCall) {
    pending.splice(pendingIndex, 1);
    state.pendingStarts = pending;
    await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: "", name: nickname, agent: agentType, index: 0, untracked: true }, NO_JOB);
    const prompt = await promptContext(core, ctx);
    context("SubagentStart", prompt || assignmentText(root.delegates.assignment(ctx)));
    return;
  }
  // Codex's real SubagentStart schema supplies only agent_id and agent_type.
  // When the start races the spawn_agent PostToolUse, correlate the one
  // unstarted call of that type from PreToolUse only when it is unambiguous.
  // Never guess FIFO when parallel same-type calls are still in flight.
  if (!call && agentId && !pendingAmbiguous) {
    const candidates = state.calls.filter((item: CodexCall) => !item.started && (!agentType || item.agent === agentType));
    if (candidates.length === 1) call = candidates[0];
  }
  if (!call && !taskName && !nickname) {
    // A real SubagentStart may race every spawn PostToolUse. Keep the child id
    // until the result can tie it to a call, otherwise v1 would be permanently
    // untracked even though its result later supplies the stable id.
    const unbound = (state.unboundStarts as CodexUnboundStart[] | undefined) ?? [];
    if (!unbound.some(start => start.id === id)) unbound.push({ id, agentType });
    state.unboundStarts = unbound;
    const prompt = await promptContext(core, ctx);
    context("SubagentStart", prompt || assignmentText(root.delegates.assignment(ctx)));
    return;
  }
  if (call?.started) {
    const prompt = await promptContext(core, ctx);
    context("SubagentStart", prompt || assignmentText(root.delegates.assignment(ctx)));
    return;
  }
  const text = call?.text || textFrom(inputOf);
  await root.delegates.start({
    id,
    sessionId: id,
    leadSessionId: rootId,
    text,
    name: call?.name || eventAgent(event.nickname),
    agent: call?.agent || agentType,
    call: call?.id,
    index: 0,
    untracked: !call,
  }, NO_JOB);
  if (call) { call.agentId = id; call.started = true; }
  const prompt = await promptContext(core, ctx);
  context("SubagentStart", prompt || assignmentText(root.delegates.assignment(ctx)));
}

async function run() {
  if (name === "PreToolUse" && isSpawnTool(tool)) {
    await withCore(event, async (_core, ctx, state, save, root) => {
      const text = spawnText({ prompt: textFrom(inputOf), description: inputOf.description, name: inputOf.agent_type });
      await root.tools.call(ctx, { startsChild: true });
      let refusal: string | undefined;
      let reserved: CodexReservation[] | undefined;
      try {
        reserved = await root.delegates.check([text], callId, undefined, NO_JOB);
        const refs = new Set(reserved.flatMap(item => item.ref ? [item.ref] : []));
        const duplicate = state.calls.find((call: CodexCall) => !call.started && call.reserved?.some(item => item.ref && refs.has(item.ref)));
        if (duplicate) {
          root.delegates.release(callId);
          refusal = `Task ${[...refs][0] ?? ""} is already delegated.`;
        }
      } catch (error) {
        refusal = error instanceof Refusal ? error.message : undefined;
        /* Kata outage: the child decides on first use. */
      }
      if (refusal) return deny(refusal);
      state.calls = state.calls.filter((call: CodexCall) => call.id !== callId);
      state.calls.push({ id: callId, text, name: inputOf.description, agent: inputOf.agent_type, taskName: inputOf.task_name, ...(reserved ? { reserved } : {}) });
      await save();
    });
    return;
  }

  if (name === "PostToolUse" && isSpawnTool(tool)) {
    await withCore(event, async (_core, ctx, state, save, root) => {
      const outputAgentType = eventAgent(outputOf.agent_type) || eventAgent(outputOf.agentType);
      const outputTask = identity(outputOf.task_name) || identity(outputOf.taskName) || identity(outputOf.ref) || identity(outputOf.task_ref);
      const outputNickname = eventAgent(outputOf.nickname);
      const outputChild = eventAgent(outputOf.thread_id) || eventAgent(outputOf.threadId) || eventAgent(outputOf.conversation_id) || eventAgent(outputOf.conversationId);
      const outputSpawn = asObject(outputOf.thread_spawn ?? outputOf.threadSpawn);
      const outputPath = identity(outputSpawn.agent_path || outputSpawn.agentPath || outputOf.agent_path || outputOf.agentPath);
      let id = agentFromOutput || outputChild;
      const call: CodexCall | undefined = state.calls.find((item: CodexCall) => item.id === callId);
      if (call && outputTask) call.taskName = outputTask;
      if (call && outputTask) call.agentPath = outputTask;
      if (call && outputPath) call.agentPath = outputPath;
      if (call && outputNickname) call.nickname = outputNickname;
      if (call && outputChild) call.childId = outputChild;
      // v2 returns task metadata without a child id. If that child started
      // before this result, attach the result to the already-recorded run.
      if (call && !id && !call.agentId) {
        const unbound = (state.unboundStarts as CodexUnboundStart[] | undefined) ?? [];
        const expectedType = outputAgentType || call.agent;
        const matching = expectedType ? unbound.filter(start => start.agentType === expectedType) : [...unbound];
        const pending = (state.pendingStarts as CodexStart[] | undefined) ?? [];
        const competingCalls = state.calls.some((item: CodexCall) => item !== call && !item.started && (!expectedType || item.agent === expectedType));
        const competingTombstones = expectedType && pending.some(start => !start.agentType || start.agentType === expectedType);
        // A start can be attached here only when this call is its sole
        // possible owner. Otherwise retain both sides as tombstones and let
        // the eventual explicit child identity settle them as untracked.
        const index = matching.length === 1 && !competingCalls && !competingTombstones ? unbound.indexOf(matching[0]) : -1;
        if (index >= 0) {
          id = unbound[index].id;
          unbound.splice(index, 1);
          state.unboundStarts = unbound;
        }
      }
      const occupied = id && state.calls.some((item: CodexCall) => item !== call && (item.agentId === id || item.childId === id));
      if (!call && !id && outputAgentType && !outputTask && !outputNickname) {
        const pending = (state.pendingStarts as CodexStart[] | undefined) ?? [];
        pending.push({ agentType: outputAgentType, taskName: outputTask, nickname: outputNickname });
        state.pendingStarts = pending;
      }
      if (id && call && !occupied) {
        state.unboundStarts = (state.unboundStarts ?? []).filter((start: CodexUnboundStart) => start.id !== id);
        call.agentId = id;
        const existing = state.delegates.find(record => record.id === id);
        if (!existing?.exited) await root.delegates.start({ id, sessionId: id, leadSessionId: rootId, text: call.text, name: call.name, agent: call.agent, call: call.id, index: 0 }, NO_JOB);
        call.started = true;
      }
      if (call && !call.started && !call.agentId && !id && !outputTask && !outputNickname) {
        root.delegates.release(call.id);
        state.calls = state.calls.filter((item: CodexCall) => item !== call);
      }
      // A v2 result with only task_name/nickname cannot identify a child. Do
      // not fabricate an id or leave a reservation that can never be settled.
      // The child remains an untracked run unless SubagentStart raced this
      // event and already attached its real agent_id.
      if (call && !id && !outputChild && !call.agentId && outputTask) {
        call.agentPath = outputTask;
        call.taskName = outputTask;
      } else if (call && !id && !outputChild && !call.agentId && outputNickname) {
        root.delegates.release(call.id);
        state.calls = state.calls.filter((item: CodexCall) => item !== call);
        const expectedType = outputAgentType || call.agent;
        const unbound = (state.unboundStarts as CodexUnboundStart[] | undefined) ?? [];
        const matching = expectedType ? unbound.filter(start => start.agentType === expectedType) : [];
        if (matching.length) {
          for (const start of matching) {
            const index = unbound.indexOf(start);
            if (index >= 0) unbound.splice(index, 1);
            await root.delegates.start({ id: start.id, sessionId: start.id, leadSessionId: rootId, text: "", agent: start.agentType, index: 0, untracked: true }, NO_JOB);
          }
          state.unboundStarts = unbound;
          if (expectedType) {
            const pending = state.pendingStarts ?? [];
            const competing = state.calls.filter((row: CodexCall) => !row.started && row.agent === expectedType);
            const tombstones = Math.max(0, competing.length - (matching.length - 1));
            for (const item of competing) root.delegates.release(item.id);
            for (const item of competing.slice(0, tombstones)) pending.push({ agentType: item.agent });
            state.calls = state.calls.filter((row: CodexCall) => !competing.includes(row));
            state.pendingStarts = pending;
          }
        } else {
          const pending = state.pendingStarts ?? [];
          pending.push({ agentType: call.agent, taskName: outputTask, nickname: outputNickname });
          state.pendingStarts = pending;
        }
      } else if (call && id && occupied) {
        // A duplicate agent id cannot safely identify this call. Retaining it
        // would let a later task-name start consume the wrong reservation.
        root.delegates.release(call.id);
        state.calls = state.calls.filter((item: CodexCall) => item !== call);
      }
      await save();
    });
    return;
  }

  if (name === "SubagentStart") {
    await withCore(event, async (core, ctx, state, _save, root) => { await delegateStart(root, core, ctx, state); });
    return;
  }

  if (name === "SubagentStop") {
    await withCore(event, async (_core, _ctx, state, _save, root) => {
      if (!agentId) return;
      // A raced child can finish before its spawn result identifies the
      // reservation. Record that run before applying report and exit events,
      // otherwise the delegate store drops both events as unknown.
      const known = state.delegates.some(record => record.id === agentId);
      if (!known) {
        await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text: "", agent: agentType, index: 0, untracked: true }, NO_JOB);
      }
      const report = String(event.last_assistant_message || event.lastAssistantMessage || "").trim();
      if (report) await root.delegates.apply({ type: "reported", id: agentId, text: report }, NO_JOB);
      await root.delegates.apply({ type: "exited", id: agentId, outcome: "ended" }, NO_JOB);
      state.calls = state.calls.filter((call: CodexCall) => call.agentId !== agentId);
      state.unboundStarts = (state.unboundStarts ?? []).filter((start: CodexUnboundStart) => start.id !== agentId);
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
        const cwd = inputOf.workdir || event.cwd || process.cwd();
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
      const rawContent = event.tool_response ?? event.tool_output;
      const response = outputOf;
      const isError = event.is_error === true || event.isError === true || event.error !== undefined ||
        response.is_error === true || response.isError === true || response.error !== undefined;
      // Codex does not guarantee a numeric exit code in this hook payload.
      // Preserve explicit error markers while keeping an absent code unknown.
      const details = { exitCode: null, isError };
      await core.tools.result(ctx, { toolName: tool, input: inputOf, content: rawContent, details });
      // A successful tool result is progress for the persistent Stop reminder cap.
      state.stopAttempts = 0;
      state.stopProgressed = true;

    });
    return;
  }

  if (name === "UserPromptSubmit" || name === "SessionStart") {
    await withCore(event, async (core, ctx, state, _save, root) => {
      if (agentId) await root.delegates.used(agentId, NO_JOB);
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
    await withCore(event, async (core, ctx, state, save, root) => {
      for (const start of state.unboundStarts ?? []) {
        await root.delegates.start({ id: start.id, sessionId: start.id, leadSessionId: rootId, text: "", agent: start.agentType, index: 0, untracked: true }, NO_JOB);
      }
      // A child that never emitted SubagentStart cannot be bound after the
      // lead stops. Drop its tombstones and reservations before saving.
      for (const call of state.calls.filter((item: CodexCall) => !item.started)) root.delegates.release(call.id);
      state.calls = state.calls.filter((item: CodexCall) => item.started);
      state.pendingStarts = [];
      state.unboundStarts = [];
      const last = String(event.last_assistant_message ?? event.lastAssistantMessage ?? "");
      if (last.trim().endsWith("?")) { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx); await save(); return; }
      if ((state.stopAttempts ?? 0) >= 3 || state.stopProgressed === false) { await core.session.settle(ctx); await save(); return; }
      const reminder = await core.session.stop(ctx, assistantMessage(last));
      if (reminder) process.stdout.write(JSON.stringify({ decision: "block", reason: reminder }));
      if (reminder) { state.stopAttempts = (state.stopAttempts ?? 0) + 1; state.stopProgressed = false; }
      else { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx); }
      await save();
    });
    return;
  }

  if (name === "SessionEnd") {
    await withCore(event, async (core, ctx, state, save) => {
      state.calls = [];
      state.pendingStarts = [];
      state.unboundStarts = [];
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
