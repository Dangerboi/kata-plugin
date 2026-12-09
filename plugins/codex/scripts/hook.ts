import { type Pending, pendingChange, pendingPlan, assistantMessage, codexSpawnText, SPAWN_PHASE, trackFreeSpawns, PLAN_UPDATED, inboxIntervalMs, bindsOrCloses, CALL_KEEP_MS, atDeadline, hookLeft, hookSignal, notes, keepServers, pruneSessions, learnedServers, outgoing, planChange, forget, recordHook, withCore, type CodexEvent, type CodexPlan, type CodexCall, type CodexState } from "./codex-runtime";
import { todoRules } from "./codex-wording";
import { updatePlanEnabled } from "./codex-config";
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
// Input that is not JSON still names, in places, the event and the tool: enough to refuse a guarded tool.
const partial = (key: string) => new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`).exec(input)?.[1];
let unreadable = false;
const event: CodexEvent = (() => {
  try { return JSON.parse(input || "{}") as CodexEvent; }
  catch { unreadable = true; return { hook_event_name: partial("hook_event_name"), tool_name: partial("tool_name"), agent_id: partial("agent_id") }; }
})();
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
const render = (answer: Record<string, unknown> | undefined): string | undefined => {
  const warnings = outgoing.warnings;
  const final = warnings.length ? { ...answer, systemMessage: [answer?.systemMessage, ...warnings].filter(Boolean).join("\n\n") } : answer;
  return final ? JSON.stringify(final) : undefined;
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

// What a prompt carries for this recipient, and the marks that it was sent (a reset's forgetting, the inbox, the told sections): the caller applies them in the step that sets the answer,
// after every wait, so a hook cut off before that leaves everything still due.
// The recipient's context was reset (a resume, a clear, a compaction, a subagent's thread starting): what it was sent is no longer there. Forgetting only makes more due, so it is applied
// at once, before anything slow, and a hook cut off later still saves it.
const resetRecipient = (state: CodexState) => { forget(state, agentId ?? "lead"); delete recipientInbox(state).delivered; };

async function promptContext(core: any, ctx: any, state: CodexState): Promise<Pending> {
  const { sections } = await core.session.beforePrompt(ctx, { contract: false });
  const who = agentId ?? "lead", inbox = sections.inbox || "";
  const assignment = pendingChange(state, who, "assignment", sections.assignment || "");
  const marks: (() => void)[] = [
    () => { const recipient = recipientInbox(state); recipient.polledAt = Date.now(); if (inbox) recipient.delivered = inbox; },
    assignment.mark,
  ];
  // A subagent gets its assignment and inbox only: the plan and its update_plan rules are the lead's, and the hook refuses a subagent's update_plan.
  if (agentId) return { text: [assignment.text, inbox].filter(Boolean).join("\n\n"), mark: () => marks.forEach(mark => mark()) };
  const rules = pendingChange(state, who, "rules", todoRules(true)), plan = pendingPlan(state, who, sections.plan);
  marks.push(rules.mark, plan.mark);
  return { text: [sections.contract, assignment.text, inbox, rules.text, plan.text, sections.todo].filter(Boolean).join("\n\n"), mark: () => marks.forEach(mark => mark()) };
}

// What the core owes the lead that no plan change has carried. Asking takes the lines: the core marks them told, in its snapshot and on the delegate records, as it returns them.
// Nothing can interrupt between that and `done()` here, since the caller sets its answer in the same step; but the held entries restored on a deadline do not bring back the marks
// on the delegate records (they are saved with the records, which the store keeps), so a hook cut off during the wait inside `todo.view` can lose the lines. The same holds on the
// update_plan path, where a deadline during the notice's own wait can lose them. A delegate is owed none.
async function owedLines(core: any, ctx: any, save: (entries?: CodexState["entries"]) => Promise<void>): Promise<{ text: string; done: () => void }> {
  if (agentId) return { text: "", done: () => undefined };
  const held = structuredClone(ctx.sessionManager?.getBranch?.() ?? []) as CodexState["entries"];
  atDeadline.save = () => save(held);
  const text = String(await core.todo.view(ctx) ?? "");
  return { text, done: () => { atDeadline.save = () => save(); } };
}

// Without [tools.update_plan] enabled the lead's plan is never mirrored; say so once per session. A delegate is never told.
// The text, and the mark that it was told, which the caller sets in the step that sets the answer.
async function updatePlanNotice(state: CodexState): Promise<{ text: string; mark: () => void }> {
  const none = { text: "", mark: () => undefined };
  if (agentId || state.notices?.updatePlan) return none;
  const reading = await updatePlanEnabled(process.env, event.cwd || process.cwd());
  if (reading.enabled !== "no") return none;
  return { text: `Kata: update_plan is not enabled in ${reading.file}; plans are not mirrored. Set [tools.update_plan] enabled = true there and restart.`, mark: () => { (state.notices ??= {}).updatePlan = true; } };
}

// The inbox change due now, and the mark that it was delivered, which the caller sets in the step that sets the answer carrying it: a hook cut off before that leaves it undelivered.
type Delivery = { text: string; mark: () => void };
const nothing: Delivery = { text: "", mark: () => undefined };
async function pollInbox(core: any, ctx: any, state: CodexState): Promise<Delivery> {
  const recipient = recipientInbox(state);
  if (Date.now() - recipient.polledAt < inboxIntervalMs()) return nothing;
  // The poll counts as made only with the answer, like what it found.
  const polled = () => { recipient.polledAt = Date.now(); };
  const { sections } = await core.session.beforePrompt(ctx, { contract: false });
  if (sections.inbox === undefined) return { text: "", mark: polled };
  const inbox = sections.inbox || "";
  if (inbox === (recipient.delivered ?? "")) return { text: "", mark: polled };
  return { text: inbox || "Kata inbox: empty now; the earlier requests need no action.", mark: () => { polled(); recipient.delivered = inbox; } };
}

async function run() {
  // A lead spawn reserves what its task_name names and waits for its child under that child's exact path.
  // A delegate's own spawns are not tracked.
  if (name === "PreToolUse" && tool === SPAWN && !agentId) {
    const taskName = typeof inputOf.task_name === "string" ? inputOf.task_name : "";
    if (!taskName) return;
    await withCore(event, async (core, ctx, state, _save, root) => {
      const agentPath = leadSpawnPath(taskName);
      // A plan Kata could not give is not an empty one: a name that matches no item of it may still be one, so the spawn makes no item and runs untracked.
      let text = "";
      try {
        const plan = (await core.todo.apply(ctx, "view", {}, NO_JOB, true))?.details?.kata;
        const known = !!plan && "phases" in plan && !plan.local && (await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan !== undefined;
        const matches = (plan && "phases" in plan ? plan.phases : []).flatMap((phase: any) => phase.tasks || []).some((item: any) => typeof item.ref === "string" && item.ref.replace(/[^a-z0-9]/g, "_") === taskName);
        // A name that names no item becomes a `Kata task:` line, which the core turns into an item of that title when the child starts.
        if (known) text = matches ? codexSpawnText(taskName) : trackFreeSpawns() ? `Kata task: ${taskName}` : "";
        await root.tools.call(ctx, { startsChild: true });
      } catch { text = ""; }
      let ref: string | undefined;
      try { ref = (await root.delegates.check([text], callId, undefined, NO_JOB))[0]?.ref; }
      catch (error) {
        if (error instanceof Refusal) return deny(error.message);
        /* Kata outage: the child decides on first use. */
      }
      // Codex starts a spawned child at once, and a spawn it rejects gets no result hook, so a call still waiting for the same
      // path or item is a failed spawn: this one replaces it. A child already started holds its item, and check() refused that above.
      state.calls = [...state.calls.filter((call: CodexCall) => call.agentPath !== agentPath && !(ref && call.ref === ref)), { agentPath, text, at: Date.now(), ...(ref ? { ref } : {}) }];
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
      const prompt = await promptContext(core, ctx, state);
      prompt.mark();
      context("SubagentStart", prompt.text);
    }, resetRecipient);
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
    await withCore(event, async (core, ctx, state, save) => {
      // The core takes its one-time lines for the lead when it builds the notice, and keeps that in its snapshot: until the answer that carries them is set, a hook cut off
      // saves the entries as they were before, so the lines come again with the next result.
      const held = structuredClone(ctx.sessionManager?.getBranch?.() ?? []) as typeof state.entries;
      atDeadline.save = () => save(held);
      try {
        const notice = await core.todo.notice(ctx, phasesOf(next), { applies: true });
        // Every wait comes first: what the answer carries is marked as told only after the last one, in the same step that sets the answer.
        const section = (await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan;
        const inbox = await pollInbox(core, ctx, state);
        // The rendered plan, refs included, as a prompt carries it: sent now, so the next prompt has no news.
        const plan = planChange(state, "lead", section);
        inbox.mark();
        atDeadline.save = () => save();
        context("PostToolUse", [inbox.text, notice, plan].filter(Boolean).join("\n\n"));
      } catch (error) {
        // A failure after the notice took its lines is a cut-off too: the entries go back as they were, so the lines come again.
        await save(held).catch(() => undefined);
        throw error;
      }
    }, state => { state.plans = next; });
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
      // A reply that is not an object is an error as plain text: it carries no structure, so it never shows a server's shape, but a refusal that names `teammate` still teaches.
      const reply = event.tool_response, response = asObject(reply);
      const source = typeof reply === "string"
        ? { content: [{ type: "text", text: reply }], structuredContent: undefined, isError: true }
        : { content: response.content, structuredContent: response.structuredContent, isError: response.isError === true };
      // Any caller's result shows what its server answers with.
      const servers = learnedServers(state);
      mcpLearn(servers, tool, source);
      keepServers(state, servers);
      await core.tools.result(ctx, { toolName: tool, input: inputOf, ...source });
      state.stopAttempts = 0;
      state.stopProgressed = true;
      if (bindsOrCloses(event)) await core.tools.idle(hookLeft(name, 2_500));
      const inbox = await pollInbox(core, ctx, state);
      inbox.mark();
      context("PostToolUse", inbox.text);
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
      // The core adopts a claim and tidies a close in the background; this process saves and ends, so it waits for that.
      if (bindsOrCloses(event)) await core.tools.idle(hookLeft(name, 2_500));
      const inbox = await pollInbox(core, ctx, state);
      inbox.mark();
      context("PostToolUse", inbox.text);
    });
    return;
  }

  if (name === "UserPromptSubmit" || name === "SessionStart") {
    if (name === "SessionStart" && !agentId) await pruneSessions(rootId);
    await withCore(event, async (core, ctx, state, save) => {
      if (!agentId) { state.stopAttempts = 0; state.stopProgressed = true; if (name === "UserPromptSubmit") state.reminders = 0; }
      // The waits first, then the marks and the answer in one step.
      const notice = name === "SessionStart" ? await updatePlanNotice(state) : { text: "", mark: () => undefined };
      const prompt = await promptContext(core, ctx, state);
      // The one-time lines the lead is owed (a delegate's finding, one that failed or ran untracked): told with the answer, never in a delegate's hooks.
      const owed = await owedLines(core, ctx, save);
      // Every wait is behind us: the marks that all of it was sent and the answer are one step.
      prompt.mark();
      notice.mark();
      owed.done();
      context(name, [prompt.text, owed.text, notice.text].filter(Boolean).join("\n\n"));
    }, state => { if (name === "SessionStart" && RESET_SOURCES.includes(String(event.source))) resetRecipient(state); });
    return;
  }

  if (name === "Stop") {
    const signal = hookSignal(name);
    if (event.stop_hook_active === true) {
      await withCore(event, async (core, ctx) => {
        await core.session.settle(ctx, signal);
      });
      return;
    }
    await withCore(event, async (core, ctx, state, save) => {
      // Codex starts a child right after its spawn's result, before the lead's turn ends. A call still waiting after a minute is a spawn Codex rejected and would hold its item;
      // a younger one belongs to a child whose SubagentStart is waiting for the state lock.
      const last = String(event.last_assistant_message ?? "");
      if (last.trim().endsWith("?")) { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx, signal); await save(); return; }
      if ((state.stopAttempts ?? 0) >= 3 || state.stopProgressed === false) { await core.session.settle(ctx, signal); await save(); return; }
      // The core counts its reminders in memory, which each hook process starts without: the saved count says which this one is.
      const reminder = await core.session.stop(ctx, assistantMessage(last), signal, false, false, state.reminders ?? 0);
      // Out of time before the turn could be judged: nothing is decided, and the next Stop tries again.
      if (signal.aborted && !reminder) return;
      if (reminder) {
        const inbox = await pollInbox(core, ctx, state);
        const owed = await owedLines(core, ctx, save);
        inbox.mark();
        owed.done();
        output = { decision: "block", reason: [reminder, owed.text, inbox.text].filter(Boolean).join("\n\n"), ...(inbox.text ? { systemMessage: inbox.text } : {}) };
      }
      if (reminder) { state.stopAttempts = (state.stopAttempts ?? 0) + 1; state.reminders = (state.reminders ?? 0) + 1; state.stopProgressed = false; }
      else { state.stopAttempts = 0; state.stopProgressed = true; await core.session.settle(ctx, signal); }
      await save();
    }, state => { state.calls = state.calls.filter((call: CodexCall) => Date.now() - (call.at ?? 0) < CALL_KEEP_MS); });
    return;
  }

  // The chat was compacted: the model no longer holds what it was told, so the rules, plan and assignment go out again with the next prompt.
  if (name === "PostCompact") {
    await withCore(event, async () => undefined, state => {
      forget(state, agentId ?? "lead");
      delete recipientInbox(state).delivered;
    });
    return;
  }

  if (name === "SessionEnd") {
    await withCore(event, async (core, ctx) => {
      await core.session.end(ctx, { resumable: true });
    }, state => { state.calls = []; });
  }
}

// A Kata write a delegate makes through MCP goes under its teammate, so a delegate's call the hook could not judge is refused rather than let through as the lead.
const MCP_WRITES = new Set(["create", "comment", "notify", "close", "claim"]);
const guarded = () => ["Bash", "apply_patch", "update_plan"].includes(tool) || (!!agentId && MCP_WRITES.has(mcpVerb(tool) ?? ""));

// The answer slot: before any work starts it holds the fail-safe answer (a guarded tool refused, anything else no answer), and the work only replaces it.
// There is one deadline timer. Whatever the work is stuck on (the state file, Kata, a lock), it saves what it can, gives up the lock, and prints what stands.
const failSafe = () => name === "PreToolUse" && guarded()
  ? specific("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: "Kata hook ran out of time or failed; retry this operation so repository and delegate guards can run." })
  : undefined;
let decided = false, finished = false;
const standing = () => output ?? (decided ? undefined : failSafe());

// Prints the standing answer and ends the process once it has been written: an empty write does not wait for earlier output, so the exit waits on the answer's own write.
async function finish(late: boolean, failure?: string): Promise<void> {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (late) {
    // The save is bounded on its own. The lock is given up once the save has finished or failed; a save still running at the bound could rename after the next hook took the
    // lock, so it is stopped (nothing is written after this) and the lock is left for that hook to reap: this process ends, and its process id is gone.
    const within = (job: Promise<unknown> | undefined, ms: number) => Promise.race([(job ?? Promise.resolve()).then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);
    if (await within(atDeadline.save?.(), 150)) await within(atDeadline.release?.(), 100);
    else atDeadline.freeze?.();
    notes.push(failure !== undefined
      ? `kata-codex: the ${name} hook failed: ${failure}; it tried to save what it had changed.\n`
      : `kata-codex: the ${name} hook ran out of time; it tried to save what it had changed, and the Kata work still waiting was left.\n`);
  }
  const out = render(standing()), err = notes.join("");
  const end = () => { if (out) process.stdout.write(out, () => process.exit(0)); else process.exit(0); };
  if (err) process.stderr.write(err, end); else end();
}
const timer = setTimeout(() => { void finish(true); }, hookLeft(name, 600));

// An error nobody caught ends the hook the same way a deadline does: with the standing answer, not with a silent exit 1.
const described = (value: unknown) => value instanceof Error ? value.message : String(value);
process.on("unhandledRejection", reason => { void finish(true, described(reason)); });
process.on("uncaughtException", error => { void finish(true, described(error)); });

await recordHook(name);
try {
  if (unreadable) {
    notes.push(`kata-codex: the ${name || "hook"} input could not be read as JSON, so the hook did nothing.\n`);
    if (name === "PreToolUse" && guarded()) deny("Kata hook could not read its input; retry this operation so repository and delegate guards can run.");
  } else await run();
}
catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (name === "PreToolUse" && guarded()) deny("Kata hook unavailable; retry this operation so repository and delegate guards can run.");
  else if (message.startsWith("Timed out acquiring Codex state lock")) {
    // Say what this hook did not do, since Kata never sees it.
    notes.push(`kata-codex: skipped the ${name} hook${tool ? ` for ${tool}` : ""}${agentId ? " of a subagent" : ""}: another hook kept the session state locked for this hook's whole time budget, so Kata did not see it.\n`);
  } else notes.push(`${message}\n`);
}
decided = true;
await finish(false);
