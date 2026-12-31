import { noteTurn, notesFlag, GUARDED_TOOLS, mayNameItem, elapsedMs, inStage, progress, recovery, spillStop, assistantMessage, codexSpawnText, trackFreeSpawns, keepPlan, keepReset, planAt, STARTED, PLAN_UPDATED, bindsOrCloses, atDeadline, dataRoot, hookLeft, hookSignal, noteRan, mcpSource, notes, sessionStore, outgoing, recordHook, settings, withCore, type CodexEvent, type CodexState, rolloutMeta, keptStopAgents } from "./codex-runtime";
import { inboxSection, LEAD_RECIPIENT, PLAN_CLEARED, type Ledger } from "../core/session-ledger";
import { LockTimeout } from "../core/file-session";
import { LIMITS } from "../core/limits";
import { addNotice, markEnding, pruneRecords, recordStart, sameIssue, settleEnds, SWEEP_ENDS, takeNotices } from "./attention-record";
import { kataWait } from "../core/limits";
import { updatePlanEnabled } from "./codex-config";
import type { NativePhase } from "../core/native-mirror";
import { mcpVerb, MCP_WRITES } from "../core/mcp";
import { OPEN } from "../core/status";
import { quote } from "../core/shell-lex";
import path from "node:path";
import { supplierOf, unclearText } from "../core/agent-hook";
import { hostRun, loseHostRuns, sameRun } from "../core/node-host";
import { SPAWN_PHASE } from "../core/model";
import type { KataCore } from "../core/core-api";
import type { HostContext } from "../core/host-types";

// The spawn tool with a `task_name` (`collaborationspawn_agent`) comes with multi_agent_v2; on Codex 0.179.0 with it off, the spawn tool has no `task_name`, and the hook matcher does not match its name.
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
// Codex has no /kata status; the launcher of the plugin folder that is running prints it, reading the data folder this hook writes (a pasted command has no PLUGIN_DATA of its own).
const STATUS_COMMAND = `sh ${quote(path.join(path.resolve(import.meta.dir, ".."), "src", "run.sh"))} status --data ${quote(dataRoot())}`;
const rootId = String(event.session_id || "unknown");
const asObject = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};
const agentId = typeof event.agent_id === "string" && event.agent_id ? event.agent_id : undefined;
const turnId = typeof event.turn_id === "string" && event.turn_id ? event.turn_id : undefined;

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
// A lead spawn's child is `/root/<task_name>` (Codex's AgentPath::ROOT).
const leadSpawnPath = (taskName: string) => `/root/${taskName}`;
// The plan item a spawn's task_name names, as the text its child starts with: the item's ref, a `Kata task:` line for a name that names none (unless untracked spawns are off), or empty when Kata
// could not give the plan or the child gets no item. Undefined when reading the plan failed. `startsChild`: the spawn's own hook, which tells the core a child starts.
async function spawnTextFor(root: KataCore, ctx: HostContext, taskName: string, startsChild: boolean): Promise<string | undefined> {
  // A plan Kata could not give is not an empty one: a name that matches no item of it may still be one, so the spawn makes no item and runs untracked.
  try {
    const plan = (await root.todo.apply(ctx, "view", {}, { quiet: true }))?.view;
    const known = !!plan && "phases" in plan && !plan.local && (await root.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan !== undefined;
    // The view gives a ticket item by its ticket's ref.
    const matches = (plan && "phases" in plan ? plan.phases : []).flatMap(phase => phase.tasks).filter(item => item.ref.replace(/[^a-z0-9]/g, "_") === taskName);
    // A closed item is named to no one. A name that names no item becomes a `Kata task:` line, which the core turns into an item of that title when the child starts.
    const text = known ? matches.length ? codexSpawnText(matches.filter(item => OPEN.has(item.status)).map(item => item.ref)) || taskName : trackFreeSpawns() ? `Kata task: ${taskName}` : "" : "";
    if (startsChild) await root.tools.call(ctx, { startsChild: true });
    return text;
  } catch { return undefined; }
}
// A child whose SubagentStart never ran (the lock wait ran out) is bound at its next event, from its own rollout: the first line must name this child (`id`), this session (`parent_thread_id`) and a
// path of exactly `/root/<task_name>`, the lead's own spawn. Its text is the spawn's reservation when one survives, else what the spawn would have reserved. A binding that cannot be proved
// leaves an untracked record, whose report goes on the plan parent, and the lead is told.
const CHILD_PATH = /^\/root\/[^/]+$/;
// The text of the spawn that made a child, when its rollout proves it (the child, this session, `/root/<task_name>`): the spawn's reservation when one survives, else what the spawn would have reserved.
async function provenText(root: KataCore, lead: () => HostContext, agentId: string, rollout: string | undefined): Promise<string | undefined> {
  const meta = await rolloutMeta(rollout);
  const path = meta?.path;
  if (!meta?.sessionMeta || meta.id !== agentId || meta.parent !== rootId || !path || !CHILD_PATH.test(path)) return undefined;
  const text = root.delegates.spawnText(path) ?? await spawnTextFor(root, lead(), path.slice("/root/".length), false) ?? "";
  root.delegates.release(path);
  return text;
}
async function recoverChild(root: KataCore, lead: () => HostContext, agentId: string, rollout: string | undefined): Promise<void> {
  const text = await provenText(root, lead, agentId, rollout);
  if (text === undefined) {
    await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text: "", itemPhase: SPAWN_PHASE, untracked: true });
    lead().ui?.notify?.(`Kata could not tell which plan item Codex subagent ${agentId} was spawned for: its start was missed and its rollout does not show it. It is recorded as untracked and its report goes on the plan parent.`, "warning");
    return;
  }
  await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text, itemPhase: SPAWN_PHASE, untracked: false });
}
recovery.child = recoverChild;
recovery.text = provenText;
// A list cut off earlier is mirrored again here, against the reservations of the spawns still waiting, queued ahead of it.
function recover(root: KataCore, ctx: HostContext, budgetMs: number) {
  if (root.todo.recovery.saved()) void root.delegates.replay();
  return root.todo.recovery.recover(ctx, budgetMs);
}
const planOf = (value: unknown): NativePhase[] | undefined => {
  if (!Array.isArray(value) || value.some(item => !item || typeof item.step !== "string" || !["pending", "in_progress", "completed"].includes(item.status))) return undefined;
  return [{ name: "Tasks", unnamed: true, tasks: value.map(item => ({ content: item.step.trim(), status: item.status })) }];
};

// The sources that mean the model's context was reset: what it held is no longer there.
const RESET_SOURCES = ["compact", "clear", "resume"];

// The recipient this hook speaks for in the core's ledger: the lead's, or the child's under its agent_id.
const recipient = agentId ?? LEAD_RECIPIENT;

// The recipient's context was reset (a resume, a clear, a compaction, a subagent's thread starting): what it was sent is no longer there. The reset is kept beside the session before anything slow,
// and this hook, or a later one, forgets it under the lock (see `withCore`). Only where it cannot be kept does this hook forget by itself, with the callback returned for `withCore` to run.
let resetKept = false;
async function resetRecipient(): Promise<((state: CodexState, ledger: Ledger) => void) | undefined> {
  resetKept = await keepReset(rootId, recipient);
  return resetKept ? undefined : (_state, ledger) => ledger.forget(recipient);
}

// What a prompt carries for this recipient, and the mark that it was sent (the inbox poll, the told sections): the caller sets it in the step that sets the answer, after every wait, so a
// hook cut off before that leaves everything still due.
type Pending = { text: string; mark: () => void };
// `contract`: the plugin supplies the lead's contract (see `decideSupply`); the ledger sends it once, and again after the lead's context was reset, so Kata is asked for it only while it is due.
// A failure stub is told under its own name, so the contract itself is still due after it.
async function promptContext(core: any, ctx: any, ledger: Ledger, contract = false): Promise<Pending> {
  contract &&= !agentId && !ledger.holds(recipient, "contract");
  const { sections } = await core.session.beforePrompt(ctx, { contract });
  const inbox = inboxSection(sections);
  const polled = () => ledger.polled(recipient, sections.inbox, sections.inboxAt);
  // A subagent gets its assignment and inbox only: the plan and its update_plan rules are the lead's, and the hook refuses a subagent's update_plan.
  if (agentId) {
    const sent = ledger.unsent(recipient, [{ name: "assignment", text: sections.assignment }, inbox]);
    return { text: sent.text, mark: () => { sent.mark(); polled(); } };
  }
  const sent = ledger.unsent(recipient, [...contract ? [{ name: sections.contractStub ? "contractStub" : "contract", text: sections.contract }] : [], { name: "assignment", text: sections.assignment }, inbox, { name: "rules", text: sections.todoRules }, { name: "plan", text: sections.plan, cleared: PLAN_CLEARED }]);
  return { text: [sent.text, sections.todo].filter(Boolean).join("\n\n"), mark: () => { sent.mark(); polled(); } };
}

// What the core owes the lead that no plan change has carried. Asking takes the lines: the core marks them told, in its snapshot and on the delegate records, as it returns them.
// The entries restored on a deadline do not bring back the marks on the delegate records, so a hook cut off during the wait inside `todo.view` (or the notice's own wait on the update_plan path) can lose the lines. A delegate is owed none.
async function owedLines(core: any, ctx: any, save: (entries?: CodexState["entries"]) => Promise<unknown>): Promise<{ text: string; done: () => void }> {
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

// The generation of the session attention the plugin writes in place of Kata's hook: start and end run in hook processes of their own, so the generation is the session's, and the record keeps it for the end.
const attentionGeneration = () => process.env.KATA_SESSION_ID?.trim() || `codex-${rootId}`;

// With KATA_CODEX_CONTRACT on, the lead's SessionStart decides from Kata's hook status who supplies the contract and session attention: the plugin supplies what Kata's hook does not, and
// nothing where Kata's answer is unclear (which the user is told). The plugin's attention starts here and ends at the lead's SessionEnd.
async function decideSupply(root: KataCore, ctx: HostContext, state: CodexState): Promise<void> {
  if (!settings.on("contract")) { state.supply = undefined; return; }
  const hooks = await root.session.agentHooks(ctx, settings.host);
  const supply = state.supply = { contract: supplierOf(hooks.contract, "contract"), attention: supplierOf(hooks.attention, "attention") };
  for (const feature of ["contract", "attention"] as const) if (supply[feature] === "unclear") outgoing.warnings.push(unclearText(hooks[feature], feature, settings.host));
  if (supply.attention !== "plugin") return;
  // The record is written before the call, which may write and still time out: the lead's SessionEnd ends what it holds, whatever a later SessionStart decided. Without `KATA_REF` there is nothing to attend.
  const ref = root.session.attendedRef(ctx)?.trim();
  if (!ref) return;
  const generation = attentionGeneration();
  // From here a start is made or refused: the rest of this hook ends no entry of this session (`sweepEnds`), whatever the settle below had room for.
  startDecided = true;
  // What this session still owes from an earlier run (a resume) is ended first, except an end for the issue this start takes over: that start owns the attention, and its end would close it.
  await settleEnds({ ...endOf(root, ctx), sessions: [rootId], limit: Infinity, polite: false, room: () => room(startWait()), skip: async entry => entry.generation === generation && await sameIssue(entry, { ref, cwd: ctx.cwd }), say: text => { outgoing.warnings.push(text); } });
  try { await recordStart(dataRoot(), rootId, { ref, cwd: ctx.cwd, generation }); }
  catch (error) {
    if (!(error instanceof LockTimeout)) throw error;
    const text = `kata-codex: the session attention of ${ref} was not started: another hook kept its record locked, and an end that is not recorded cannot be kept, so session ${rootId} runs without it.`;
    notes.push(`${text}\n`);
    await addNotice(dataRoot(), text);
    return;
  }
  await root.session.nativeAttention(ctx, "start", { harness: settings.host, session: rootId, ref, cwd: ctx.cwd, generation });
}

// The ends the plugin still owes Kata (a SessionEnd whose call failed, or whose hook was cut off), tried at a lead's SessionStart after its answer is set: at most two, and only while the hook has time for the call.
// Whether this hook made (or refused) its own session's start: an end for the session after that could close the attention the start opened, so only the other sessions' ends are tried.
let startDecided = false;
// The longest an end call may take: what the hook has left, less the room it keeps for its answer and for `reserve` (a call that must still run after this one). A call is given no more than its usual wait.
const room = (reserve = 0, kept = 2_500) => Math.floor(Math.min(kataWait(LIMITS.attentionEndHookMs, process.env.KATA_HTTP_TIMEOUT), hookLeft(name, kept + reserve)));
// The start call that follows the own-ends settle in a SessionStart.
const startWait = () => kataWait(LIMITS.attentionStartHookMs, process.env.KATA_HTTP_TIMEOUT);
const endOf = (root: KataCore, ctx: HostContext) => ({
  root: dataRoot(), harness: settings.host,
  end: async (entry: { ref: string; cwd: string; generation: string }, session: string, waitMs: number) => {
    // Bounded here as well as in the call: Kata's version check, which the call may wait for first, is not part of the call's own timeout. A call that outruns `waitMs` is an outage; its Kata child may run on until the hook exits.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outage = new Promise<"failed">(resolve => { timer = setTimeout(() => resolve("failed"), waitMs); });
    try { return await Promise.race([root.session.nativeAttention(ctx, "end", { harness: settings.host, session, ref: entry.ref, cwd: entry.cwd, generation: entry.generation, timeoutMs: waitMs }), outage]); }
    finally { clearTimeout(timer); }
  },
});
// What an earlier SessionEnd could not say (a refusal) is told once, by the next lead's SessionStart, before this hook makes notices of its own.
const tellNotices = async () => { outgoing.warnings.push(...await takeNotices(dataRoot())); };
async function sweepEnds(root: KataCore, ctx: HostContext): Promise<void> {
  await settleEnds({ ...endOf(root, ctx), first: rootId, except: startDecided ? rootId : undefined, limit: SWEEP_ENDS, polite: true, room: () => room(), say: text => { outgoing.warnings.push(text); } });
}

async function run() {
  // A lead spawn reserves what its task_name names and waits for its child under that child's exact path.
  // A delegate's own spawns are not tracked.
  if (name === "PreToolUse" && tool === SPAWN && !agentId) {
    const taskName = typeof inputOf.task_name === "string" ? inputOf.task_name : "";
    if (!taskName) return;
    await withCore(event, async (_core, ctx, _state, _save, root) => {
      inStage("spawn reserve");
      const agentPath = leadSpawnPath(taskName);
      const text = await spawnTextFor(root, ctx, taskName, true) ?? "";
      // Each hook is its own process: the spawns still waiting for their children are put back in force, so this one is refused an item one of them holds. The child binds under its exact path,
      // the one key of the call; a spawn Codex rejected leaves a call replaced by the next of its path and dropped after a minute.
      await root.delegates.replay();
      const refusal = await root.delegates.reserve([text], agentPath);
      if (refusal) deny(refusal);
      progress.reserved = true;
    });
    return;
  }

  if (name === "SubagentStart") {
    if (!agentId) return;
    // A first start has nothing to reset, but the event does not tell it from a thread starting again.
    const forget = await resetRecipient();
    const agentPath = (await rolloutMeta(event.transcript_path))?.path;
    await withCore(event, async (core, ctx, state, _save, root) => {
      // The same turn again is a replay of a start the hook took: nothing is started twice, and the child hears its assignment again.
      if (!(turnId && state.turns?.[agentId]?.starts?.includes(turnId))) {
        const text = agentPath ? root.delegates.spawnText(agentPath) : undefined;
        if (agentPath) root.delegates.release(agentPath);
        // A start of an id the core knows goes on with its record: a final one that can resume (a report was posted, an issue assigned) wakes and posts its next report, one that cannot starts over,
        // and one still running takes its exit back. A new id decides from the spawn's reservation, which ended with the process that made it: the call's text.
        await root.delegates.start({ id: agentId, sessionId: agentId, leadSessionId: rootId, text: text ?? "", itemPhase: SPAWN_PHASE, untracked: text === undefined });
        noteTurn(state, agentId, "start", turnId);
      }
      // A subagent's thread starts here: it holds nothing yet.
      const prompt = await promptContext(core, ctx, root.session.ledger);
      prompt.mark();
      context("SubagentStart", prompt.text);
    }, forget);
    return;
  }

  // Codex reports no outcome, so a stop is an ended run.
  if (name === "SubagentStop") {
    if (!agentId) return;
    await withCore(event, async (_core, _ctx, _state, _save, _root, stopped) => {
      const outcome = await stopped(agentId, turnId, String(event.last_assistant_message || "").trim(), typeof event.agent_transcript_path === "string" && event.agent_transcript_path ? event.agent_transcript_path : undefined);
      // A late report with nowhere to go yet is kept for the session's next hook; this hook ends as any other, saving what it applied.
      if (outcome !== "applied" && await keepStop(outcome)) notes.push(`kata-codex: the ${name} hook's report is kept for the session's next hook.\n`);
    });
    return;
  }

  if (name === "PreToolUse" && tool === "update_plan") {
    if (agentId) return deny("Only the lead Codex session can replace the shared Kata plan.");
    await withCore(event, async (core, ctx, state, _save, root) => {
      const next = planOf(inputOf.plan);
      if (!next) return;
      inStage("plan guard");
      // The spawns still waiting for their children are put back in force, so the list is refused what one of them would be given. Nothing pending, no Kata call.
      // Queued ahead of the list check and not waited for on its own, so a slow Kata is bounded by that check's wait.
      void root.delegates.replay();
      const refusal = await core.todo.listRefusal(ctx, state.plans, next);
      if (refusal) deny(refusal);
      else root.session.ledger.progress();
    });
    return;
  }

  if (name === "PostToolUse" && tool === "update_plan") {
    if (event.tool_response !== PLAN_UPDATED || agentId) return;
    const next = planOf(inputOf.plan);
    if (!next) return;
    await withCore(event, async (core, ctx, state, save, root, _stopped, end) => {
      // The core takes the lead's one-time lines when it builds the notice and keeps that in its snapshot: until the answer that carries them is set, a hook cut off saves the entries as they were before,
      // so those lines come again. A delegate's lines stay owed on its record until `ack`, which runs with the other marks.
      const held = structuredClone(ctx.sessionManager?.getBranch?.() ?? []) as typeof state.entries;
      atDeadline.save = () => save(held);
      try {
        // `deferTold`: a delegate's finding or notice the result carries is marked told by `ack`, beside the other marks, not as it is read.
        void root.delegates.replay();
        const { notice, ack } = await core.todo.result(ctx, state.plans, { applies: true, deferTold: true });
        const section = (await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan;
        const inbox = await core.session.inboxDue(ctx, LEAD_RECIPIENT);
        // The rendered plan, refs included, as a prompt carries it: sent now, so the next prompt has no news.
        const plan = root.session.ledger.unsent(LEAD_RECIPIENT, [{ name: "plan", text: section, cleared: PLAN_CLEARED }]);
        plan.mark();
        inbox.mark();
        ack?.();
        atDeadline.save = () => save();
        context("PostToolUse", [inbox.text, notice, plan.text].filter(Boolean).join("\n\n"));
      } catch (error) {
        // A failure after the notice took its lines is a cut-off too: the entries go back as they were, so the lines come again. This save ends the hook (the error is rethrown), so nothing starts a Kata write after it.
        await end(held).catch(() => undefined);
        throw error;
      }
    }, (state, _ledger, root) => {
      // A list accepted after this one is already recorded: it stands, and is the one mirrored.
      if (STARTED < planAt(state)) return;
      state.plans = next;
      state.planAt = STARTED;
      root.todo.recovery.begin(next);
    });
    return;
  }

  if (name === "PreToolUse" && (tool === "Bash" || tool === "apply_patch")) {
    await withCore(event, async (core, ctx, _state, _save, root) => {
      if (agentId) await root.delegates.used(agentId);
      const command = typeof inputOf.command === "string" ? inputOf.command : undefined;
      // `apply_patch` carries its patch in `command`.
      const patches = tool === "apply_patch" ? [inputOf.command, inputOf.patchText, inputOf.patch, inputOf.input].filter((patch): patch is string => typeof patch === "string").map(patch => ({ patch })) : [];
      const guarded = tool === "Bash" ? command !== undefined && { shell: { command } } : { changes: patches };
      inStage("ref guard");
      const reason = guarded && await core.tools.refGuard(ctx, guarded);
      if (reason) return deny(reason);
      if (tool === "apply_patch" || !command) { judged = true; return; }
      inStage("shell route");
      try {
        const rewritten = await core.shell.route(ctx, command, { cwd: event.cwd || process.cwd(), ...(agentId ? { delegate: agentId, lead: rootId } : {}) });
        if (rewritten !== command) allow({ ...inputOf, command: rewritten });
        unsavedFlag = !!agentId && notesFlag(command, event.cwd || process.cwd());
        judged = !unsavedFlag;
      } catch (error) { deny(error instanceof Error ? error.message : String(error)); }
    });
    return;
  }

  // Kata's MCP tools, under whatever server name Codex gives them: `mcp__<server>__kata_<verb>`.
  if (name === "PreToolUse" && mcpVerb(tool)) {
    // The lead's calls are left as they are, so they wait for no lock.
    if (!agentId) return;
    await withCore(event, async (_core, ctx, _state, _save, root) => {
      await root.delegates.used(agentId);
      // A delegate's create, comment and notify go under its own teammate.
      const routed = root.mcp.route(ctx, tool, inputOf, { delegate: agentId, lead: rootId });
      if (routed && "refused" in routed) deny(routed.refused);
      else if (routed) allow(routed.input);
    });
    return;
  }

  if (name === "PostToolUse" && mcpVerb(tool)) {
    await withCore(event, async (core, ctx, _state, _save, root) => {
      const source = mcpSource(event.tool_response);
      // Any caller's result shows what its server answers with.
      root.mcp.learn(tool, { ...source, input: inputOf }, agentId ? { ctx, delegate: agentId } : undefined);
      // One deadline for the result's waits, the idle wait and the kept claim's pin wait: what the hook has left when it starts, short of what saving and ending need.
      const deadline = Date.now() + hookLeft(name, 2_500);
      await core.tools.result(ctx, { mcp: tool, input: inputOf, ...source, deadline });
      if (bindsOrCloses(event)) await core.tools.idle(Math.max(0, deadline - Date.now()));
      const inbox = await core.session.inboxDue(ctx, recipient);
      inbox.mark();
      // A claim the plan keeps its parent against is told with the claim's own result: Codex ends this process before the next plan write.
      const kept = await core.tools.keptClaim(ctx, deadline);
      context("PostToolUse", [inbox.text, kept].filter(Boolean).join("\n\n"));
    });
    return;
  }

  if (name === "PostToolUse" && (tool === "Bash" || tool === "apply_patch")) {
    await withCore(event, async (core, ctx) => {
      // Codex reports a Bash result as its output text alone, with no exit code (exitCode: null).
      // One deadline for the result's waits, the idle wait and the kept claim's pin wait: what the hook has left when it starts, short of what saving and ending need.
      const deadline = Date.now() + hookLeft(name, 2_500);
      await core.tools.result(ctx, { ...tool === "Bash" && typeof inputOf.command === "string" ? { shell: { command: inputOf.command } } : {}, content: event.tool_response, details: { exitCode: null }, deadline });
      // The core adopts a claim and tidies a close in the background; this process saves and ends, so it waits for that.
      if (bindsOrCloses(event)) await core.tools.idle(Math.max(0, deadline - Date.now()));
      const inbox = await core.session.inboxDue(ctx, recipient);
      inbox.mark();
      // A claim the plan keeps its parent against is told with the claim's own result: Codex ends this process before the next plan write.
      const kept = await core.tools.keptClaim(ctx, deadline);
      context("PostToolUse", [inbox.text, kept].filter(Boolean).join("\n\n"));
    });
    return;
  }

  if (name === "UserPromptSubmit" || name === "SessionStart") {
    const forget = name === "SessionStart" && RESET_SOURCES.includes(String(event.source)) ? await resetRecipient() : undefined;
    if (name === "SessionStart" && !agentId) await Promise.all([sessionStore().pruneSessions(rootId), pruneRecords(dataRoot(), rootId)]);
    await withCore(event, async (core, ctx, state, save, root) => {
      if (!agentId) { if (name === "UserPromptSubmit") core.session.input(typeof event.prompt === "string" ? event.prompt : undefined); else root.session.ledger.progress(); }
      // Whether Kata can serve this session, and Kata's contract hook is installed: the core owes the user the answer as a warning, which the hook's answer carries as its system message.
      if (name === "SessionStart" && !agentId) {
        // With the switch on, the plugin supplies a missing contract, so a missing hook is no problem to report.
        await Promise.race([root.session.startupNotice(ctx, { hook: settings.on("contract") ? undefined : settings.host, status: STATUS_COMMAND }).catch(() => undefined), new Promise(resolve => setTimeout(resolve, 1_500))]);
        await tellNotices();
        await decideSupply(root, ctx, state);
      }
      const notice = name === "SessionStart" ? await updatePlanNotice(state) : { text: "", mark: () => undefined };
      // The update_plan a deadline cut off is replayed before the plan is rendered; the lead hears of the steps it still could not create. A delegate's hooks have no part in it.
      const gap: { line?: string; mark: () => void } = agentId ? { mark: () => undefined } : await recover(root, ctx, hookLeft(name, 2_500));
      const prompt = await promptContext(core, ctx, root.session.ledger, settings.on("contract") && state.supply?.contract === "plugin");
      // The one-time lines the lead is owed (a delegate's finding, one that failed or ran untracked): told with the answer, never in a delegate's hooks.
      const owed = await owedLines(core, ctx, save);
      prompt.mark();
      notice.mark();
      gap.mark();
      owed.done();
      context(name, [prompt.text, owed.text, notice.text, gap.line].filter(Boolean).join("\n\n"));
      if (name === "SessionStart" && !agentId) await sweepEnds(root, ctx);
      // The check of the PRs the plan waits on ends with this process, so the hook waits for it.
      if (name === "SessionStart" && !agentId) await core.tools.prsChecked(hookLeft(name, 2_500));
    }, forget);
    return;
  }

  if (name === "Stop") {
    const signal = hookSignal(name);
    if (event.stop_hook_active === true) {
      await withCore(event, async (core, ctx, _state, _save, root) => {
        if (!agentId) await recover(root, ctx, hookLeft(name, 2_500));
        await core.session.settle(ctx, signal);
      });
      return;
    }
    await withCore(event, async (core, ctx, _state, save, root) => {
      // A list no pass has finished reaches Kata before the plan is judged.
      const gap: { line?: string; mark(): void; hold(): void } = agentId ? { mark: () => undefined, hold: () => undefined } : await recover(root, ctx, hookLeft(name, 2_500));
      const reminder = await core.session.stop(ctx, assistantMessage(String(event.last_assistant_message ?? "")), { signal });
      // Out of time before the turn could be judged: nothing is decided, and the next Stop tries again.
      if (signal.aborted && !reminder) { gap.hold(); return; }
      // A Stop that does not block says nothing to the model: the gap is left for the next prompt.
      if (!reminder) gap.hold();
      if (reminder) {
        const inbox = await core.session.inboxDue(ctx, recipient);
        const owed = await owedLines(core, ctx, save);
        inbox.mark();
        owed.done();
        gap.mark();
        output = { decision: "block", reason: [reminder, gap.line, owed.text, inbox.text].filter(Boolean).join("\n\n"), ...(inbox.text ? { systemMessage: inbox.text } : {}) };
      }
      await save();
    });
    return;
  }

  // The chat was compacted: the model no longer holds what it was told, so the rules, plan and assignment go out again with the next prompt.
  if (name === "PostCompact") {
    await withCore(event, async () => undefined, await resetRecipient());
    return;
  }

  if (name === "SessionEnd") {
    // The end the plugin owes is recorded before the session's lock is taken, so a hook that runs out of time waiting for it has still recorded the end for a later hook to make.
    if (!agentId) {
      await markEnding(dataRoot(), rootId, hookLeft(name, 1_000));
    }
    await withCore(event, async (core, ctx, state, _save, root) => {
      root.delegates.releaseAll();
      // The subagents of this Codex process end with its session.
      const own = agentId ? undefined : hostRun("codex");
      if (own) {
        const kept = await keptStopAgents(rootId, state);
        loseHostRuns(root.delegates, state, (run, who) => !kept.has(who) && sameRun(run, own));
      }
      if (!agentId) await recover(root, ctx, hookLeft(name, 1_500));
      // The attention the plugin started ends beside the session's own end, so a slow Kata does not take that end's share of the budget. It ends the ref the start named, in the folder and generation it had.
      await Promise.all([agentId ? undefined : settleEnds({
        ...endOf(root, ctx), sessions: [rootId], limit: Infinity, polite: false, room: () => room(0, 800),
        // SessionEnd has no answer to carry a line: it waits for the next lead SessionStart. Kept as each drop is saved, so a session end that fails or runs out of time loses none.
        say: text => addNotice(dataRoot(), text),
      }), core.session.end(ctx, { resumable: true })]);
    });
  }
}

// A lead's spawn that names an item is guarded too: one that could not reserve it would start a child nobody tracks.
// With untracked spawns off a name that cannot be an item reserves nothing; input that could not be read might name one.
const reservesSpawn = () => tool === SPAWN && !agentId && (unreadable || (typeof inputOf.task_name === "string" && !!inputOf.task_name && (trackFreeSpawns() || mayNameItem(inputOf.task_name))));
// What a SubagentStop that did not get to apply its report leaves for the session's next hook.
const keepStop = (outcome?: "waiting" | "failed"): Promise<boolean> => name === "SubagentStop" && !!agentId
  ? spillStop(rootId, { agent: agentId, text: String(event.last_assistant_message || "").trim(), ...turnId ? { turn: turnId } : {}, ...typeof event.agent_transcript_path === "string" && event.agent_transcript_path ? { rollout: event.agent_transcript_path } : {} }, outcome).then(() => true, () => false)
  : Promise.resolve(false);
// The accepted list a lead's PostToolUse did not get to record goes to the session's next hook the same way.
const keepAccepted = (): Promise<boolean> => {
  const list = name === "PostToolUse" && tool === "update_plan" && !agentId && event.tool_response === PLAN_UPDATED ? planOf(inputOf.plan) : undefined;
  return list ? keepPlan(rootId, list).then(() => true, () => false) : Promise.resolve(false);
};
const guarded = () => (GUARDED_TOOLS as readonly string[]).includes(tool) || reservesSpawn() || (!!agentId && MCP_WRITES.includes(mcpVerb(tool) ?? ""));

// The answer slot: before any work starts it holds the fail-safe answer (a guarded tool refused, anything else no answer), and the work only replaces it.
// There is one deadline timer. Whatever the work is stuck on (the state file, Kata, a lock), it saves what it can, gives up the lock, and prints what stands.
const RETRY = () => reservesSpawn() ? "retry the spawn." : "retry this operation so repository and delegate guards can run.";
// The wait for the session's lock is told apart from the time the hook's own work took.
const stopped = () => `at its ${progress.stage} step after ${elapsedMs()} ms (lock wait ${progress.waited ?? (progress.stage === "lock" ? Date.now() - progress.lockFrom : 0)} ms)`;
// The spawn's answer says what was not done while the item is not reserved: no child may start on it.
const refusal = (why: string) => `${reservesSpawn() && !progress.reserved ? "Kata could not reserve the item; " : ""}${why}`;
const failSafe = () => name === "PreToolUse" && guarded()
  ? specific("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: `${refusal("Kata hook ran out of time or failed")} ${stopped()}; ${RETRY()}` })
  : undefined;
// `judged`: the command passed its checks and only the save is left, so neither a deadline there nor a save that fails refuses it.
// `unsavedFlag`: a subagent's flag the route noted is lost unless it is saved, so until the hook has run through, its call is refused, rewritten or not.
let decided = false, finished = false, judged = false, unsavedFlag = false;
const standing = () => decided ? output : unsavedFlag ? failSafe() : output ?? (judged ? undefined : failSafe());
// The save that would have recorded a subagent's tool use may be lost: it is noted for the session's next hook, as a use judged without the lock is.
const keepUse = async (): Promise<void> => { if (judged && agentId) await noteRan(rootId, agentId).catch(() => undefined); };

// Prints the standing answer and ends the process once it has been written: an empty write does not wait for earlier output, so the exit waits on the answer's own write.
async function finish(late: boolean, failure?: string): Promise<void> {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (late) {
    // The save is bounded on its own. The lock is given up once the save has finished or failed; a save still running at the bound could rename after the next hook took the
    // lock, so it is stopped (nothing is written after this) and the lock is left for that hook to reap: this process ends, and its process id is gone.
    const within = (job: Promise<unknown> | undefined, ms: number) => Promise.race([(job ?? Promise.resolve()).then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);
    // No Kata write starts from here (the save freezes too; this covers a hook that has not set its save yet): one started after the save would land in Kata without being in the saved record.
    atDeadline.stop?.();
    if (await within(atDeadline.save?.(), 150)) await within(atDeadline.release?.(), 100);
    else atDeadline.freeze?.();
    // A stop cut off before its report was applied leaves it for the session's next hook, lock-free.
    if (await keepStop()) notes.push(`kata-codex: the ${name} hook's report is kept for the session's next hook.\n`);
    await keepAccepted();
    await keepUse();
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
  if (judged) {
    await keepUse();
    notes.push(`kata-codex: the ${name} hook for ${tool} failed after its checks: ${message}\n`);
  } else if (name === "PreToolUse" && guarded()) {
    // The lock wait and the failures after it are told apart in the answer; the error's own text goes to stderr only.
    if (error instanceof LockTimeout) deny(`${refusal("Kata hook could not run")}: another Kata hook held this session's lock for ${Math.round(Date.now() - progress.lockFrom)} ms; ${RETRY()}`);
    else deny(`${refusal("Kata hook ran out of time or failed")} ${stopped()}; ${RETRY()}`);
    notes.push(`kata-codex: the ${name} hook for ${tool} failed: ${message}\n`);
  } else if (error instanceof LockTimeout) {
    // A stop's report is kept for a later hook of the session that takes it in.
    const kept = await keepStop(), keptList = await keepAccepted();
    // Say what this hook did not do, since Kata never sees it.
    notes.push(`kata-codex: skipped the ${name} hook${tool ? ` for ${tool}` : ""}${agentId ? " of a subagent" : ""}: another hook kept the session state locked for this hook's whole time budget, so Kata did not see it.${kept ? " The report is kept for the session's next hook." : ""}${keptList ? " The plan is kept for the session's next hook." : ""}${resetKept ? " The reset is kept for the session's next hook." : ""}\n`);
  } else notes.push(`${message}\n`);
}
decided = true;
await finish(false);
