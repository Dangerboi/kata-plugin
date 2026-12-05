import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { namedTasks } from "./core/delegates.ts";
import { NO_PROOF_REASONS, type Task } from "./core/model.ts";

export type TaskStatus = "open" | "working" | "done" | "blocked" | "held";
export type TaskItem = { content: string; status: TaskStatus; phase: string; ref?: string };
export type ChildState = { content: string; ref?: string; status: "assigned" | "done" | "failed" };
export type HookEvent = Record<string, any>;
export type HookResult = Record<string, any>;
export const PLUGIN_VERSION = "1.0.0";

type State = {
  tasks: TaskItem[];
  refs: Record<string, string>;
  children: Record<string, ChildState>;
  /** Explicitly adopted refs are never auto-settled when removed from task.md. */
  adopted?: Record<string, true>;
  /** Refs this hook closed while removing plan items, eligible for reopening if re-added. */
  settled?: Record<string, "wontfix">;
  sentPlan?: string;
  pending?: { tasks: TaskItem[]; refs: Record<string, string> };
};

const lineRe = /^(\s*)(?:[-*+]\s+)?\[([ x\/!~])\]\s+(.*)$/i;

export function parseTask(text: string): TaskItem[] {
  let phase = "Plan";
  const out: TaskItem[] = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) { phase = heading[1]; continue; }
    const match = lineRe.exec(line);
    if (!match) continue;
    const marker = match[2].toLowerCase();
    const status: TaskStatus = marker === "x" ? "done" : marker === "/" ? "working" : marker === "!" ? "blocked" : marker === "~" ? "held" : "open";
    out.push({ content: match[3].trim(), status, phase });
  }
  return out;
}

function artifactRoot(event: HookEvent): string | undefined {
  return typeof event.artifactDirectoryPath === "string" && event.artifactDirectoryPath ? path.resolve(event.artifactDirectoryPath) : undefined;
}

function argString(args: Record<string, any>, ...names: string[]): string | undefined {
  for (const name of names) if (typeof args[name] === "string") return args[name];
  return undefined;
}

export function taskFile(event: HookEvent): string | undefined {
  const root = artifactRoot(event);
  const file = argString(event.toolCall?.args ?? {}, "Path", "path", "file_path", "TargetFile", "target");
  if (!root || !file) return undefined;
  const absolute = path.resolve(root, file);
  return path.basename(absolute) === "task.md" && (absolute === path.join(root, "task.md") || absolute.startsWith(`${root}${path.sep}`)) ? absolute : undefined;
}

export function applyEdit(current: string, args: Record<string, any>): string {
  const whole = argString(args, "content", "Content", "CodeContent");
  if (whole !== undefined) return whole;
  const replacementEntries = args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  if (Array.isArray(replacementEntries)) {
    return replacementEntries.reduce((text: string, entry: Record<string, any>) => {
      const target = argString(entry, "Target", "target", "TargetContent") ?? "";
      const replacement = argString(entry, "Replacement", "replacement", "ReplacementContent") ?? "";
      return target ? (args.AllowMultiple === true ? text.replaceAll(target, replacement) : text.replace(target, () => replacement)) : text;
    }, current);
  }
  if (Array.isArray(args.TargetContent) && Array.isArray(args.ReplacementContent)) {
    return args.TargetContent.reduce((text: string, target: unknown, index: number) => {
      const replacement = args.ReplacementContent[index];
      return typeof target === "string" && typeof replacement === "string" ? (args.AllowMultiple === true ? text.replaceAll(target, replacement) : text.replace(target, () => replacement)) : text;
    }, current);
  }
  const target = argString(args, "Target", "target", "TargetContent") ?? "";
  const replacement = argString(args, "Replacement", "replacement", "ReplacementContent") ?? "";
  return target ? (args.AllowMultiple === true ? current.replaceAll(target, replacement) : current.replace(target, () => replacement)) : current;
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const token = (value: string) => new RegExp(`(?<![\\w./#-])${escaped(value)}(?![\\w-])`, "i");

export function refGuard(text: string, refs: readonly string[]): string | undefined {
  const hit = refs.find(ref => ref && token(ref).test(text));
  return hit ? `This repository content names Kata ref ${hit}. Keep tracker refs out of files and commits.` : undefined;
}

const dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.TMPDIR || "/tmp", "kata-antigravity");
const statePath = (id: string) => {
  mkdirSync(dataRoot(), { recursive: true });
  return path.join(dataRoot(), `${id.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
};

function emptyState(): State { return { tasks: [], refs: {}, children: {}, settled: {}, adopted: {} }; }

function load(id: string): State {
  try {
    const state = JSON.parse(readFileSync(statePath(id), "utf8")) as Partial<State>;
    return { ...emptyState(), ...state, tasks: state.tasks ?? [], refs: state.refs ?? {}, children: state.children ?? {}, settled: state.settled ?? {}, adopted: state.adopted ?? {} };
  } catch { return emptyState(); }
}

function save(id: string, state: State): void {
  const target = statePath(id);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2));
  renameSync(temporary, target);
}

function kata(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.env.KATA_EXECUTABLE || "kata", args, {
    cwd, encoding: "utf8", timeout: 25_000,
    env: { ...process.env, KATA_TRANSCRIPT_AGENT: "antigravity" }
  });
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function issueRef(output: string): string | undefined {
  const qualified = /\b[A-Za-z0-9_][A-Za-z0-9_.-]*#[A-Za-z0-9]{4,26}\b/;
  try {
    const parsed = JSON.parse(output) as any;
    const project = parsed?.data?.project || parsed?.project || parsed?.issue?.project || parsed?.issue?.project_name || parsed?.event?.project_name || parsed?.original_event?.project_name || parsed?.data?.alias;
    const values: unknown[] = [parsed?.data?.qualified_id, parsed?.qualified_id, parsed?.issue?.qualified_id, parsed?.data?.ref, parsed?.ref, parsed?.data?.id, parsed?.id, parsed?.issue?.id, parsed?.data?.short_id, parsed?.issue?.short_id];
    for (const value of values) {
      if (typeof value !== "string") continue;
      if (qualified.test(value)) return value.match(qualified)?.[0];
      if (project && /^[A-Za-z0-9]{4,26}$/.test(value)) return `${project}#${value}`;
    }
  } catch { /* create may return a qualified plain-text ref */ }
  return output.match(qualified)?.[0];
}

function planRef(content: string): { ref: string; content: string } | undefined {
  const match = /^\s*([A-Za-z0-9_][A-Za-z0-9_.-]*#[A-Za-z0-9]{4,26})\s*:\s*(.+?)\s*$/u.exec(content);
  return match ? { ref: match[1], content: match[2] } : undefined;
}

function verifyRef(ref: string, cwd: string): boolean {
  const result = kata(["show", ref, "--json"], cwd);
  if (result.code !== 0) return false;
  try {
    const parsed = JSON.parse(result.stdout) as { issue?: unknown };
    return Boolean(parsed.issue && typeof parsed.issue === "object");
  } catch { return false; }
}

function ensureOpenRef(ref: string, cwd: string, allowReopen: boolean): { error?: string; status?: string } {
  const view = kata(["show", ref, "--json"], cwd);
  let status: string | undefined;
  try {
    const parsed = JSON.parse(view.stdout) as { issue?: { status?: unknown } };
    if (typeof parsed.issue?.status === "string") status = parsed.issue.status.toLowerCase();
  } catch { /* fail closed below */ }
  if (view.code !== 0 || !status) return { error: `Kata ref ${ref} could not be read before opening the task.` };
  if (status !== "closed" || !allowReopen) return { status };
  const reopened = kata(["reopen", ref, "--json"], cwd);
  return reopened.code === 0
    ? { status: "open" }
    : { error: reopened.stderr.trim() || `kata reopen exited with status ${reopened.code}`, status };
}

function createIssue(item: TaskItem, cwd: string, conversationId: string, fresh = false): { ref?: string; replayed?: boolean; status?: string; error?: string } {
  const key = `antigravity:${conversationId}:${item.content}${fresh ? `:fresh:${Date.now()}:${Math.random().toString(36).slice(2)}` : ""}`;
  const result = kata(["create", "--json", "--force-new", "--priority", "none", "--body", "Antigravity task", "--idempotency-key", key, "--", item.content], cwd);
  if (result.code !== 0) return { error: result.stderr.trim() || `kata create exited with status ${result.code}` };
  const ref = issueRef(result.stdout);
  let replayed = false;
  let status: string | undefined;
  try {
    const parsed = JSON.parse(result.stdout) as { original_event?: unknown; issue?: { status?: unknown } };
    replayed = Boolean(parsed.original_event);
    if (typeof parsed.issue?.status === "string") status = parsed.issue.status.toLowerCase();
  } catch { /* issueRef reports the plain-text form below */ }
  return ref ? { ref, replayed, status } : { error: "Kata create returned no issue ref." };
}

function closeGuard(ref: string | undefined, cwd: string): string | undefined {
  if (!ref) return "A completed task must have a verified Kata ref before it can be marked [x].";
  const view = kata(["show", ref, "--json"], cwd);
  let status: string | undefined;
  let closedReason: string | undefined;
  try {
    const parsed = JSON.parse(view.stdout) as { issue?: { status?: unknown; closed_reason?: unknown } };
    if (typeof parsed.issue?.status === "string") status = parsed.issue.status.toLowerCase();
    if (typeof parsed.issue?.closed_reason === "string") closedReason = parsed.issue.closed_reason.toLowerCase();
  } catch { /* fail closed below */ }
  if (view.code !== 0 || status !== "closed" || NO_PROOF_REASONS.has(closedReason ?? "")) {
    return `Close ${ref} with evidence first, then mark this item [x]. Run: kata close ${ref} --done --message \"describe the result\" --test \"command\"`;
  }
  return undefined;
}

function settleRemoved(ref: string, cwd: string): string | undefined {
  // A task can disappear from the artifact after another process already closed
  // its issue with evidence. Keep that proof intact instead of replacing it
  // with a wontfix close (which Kata correctly rejects for a closed issue).
  const view = kata(["show", ref, "--json"], cwd);
  try {
    const parsed = JSON.parse(view.stdout) as { issue?: { status?: unknown } };
    if (parsed.issue?.status === "closed") return undefined;
  } catch { /* fall through and let close report the read/close failure */ }
  const result = kata([
    "close", ref, "--wontfix",
    "--message",
    "Removed from the Antigravity task plan before completion; no work is requested by this plan anymore.",
  ], cwd);
  return result.code === 0 ? undefined : result.stderr.trim() || `kata close exited with status ${result.code}`;
}

function mirror(state: State, proposed: string, cwd: string, conversationId: string): HookResult & { next?: { tasks: TaskItem[]; refs: Record<string, string> } } {
  const next = parseTask(proposed);
  const prior = state.pending?.tasks ?? state.tasks;
  // Normalize adopted refs before comparing against the previous plan. Otherwise
  // `demo#abcd: task` looks like a new item, so the old `task` is closed as
  // removed before the adoption below can reuse its open issue.
  const adoptedRefs = { ...(state.adopted ?? {}) };
  for (const item of next) {
    const prefix = planRef(item.content);
    if (!prefix) continue;
    if (!verifyRef(prefix.ref, cwd)) return { decision: "deny", reason: `Kata ref ${prefix.ref} in this plan item could not be verified with kata show.` };
    item.content = prefix.content;
    item.ref = prefix.ref;
    adoptedRefs[prefix.ref] = true;
  }
  for (const item of next) {
    const old = prior.find(candidate => candidate.content === item.content || (!!item.ref && candidate.ref === item.ref));
    if (!item.ref && old?.ref) item.ref = old.ref;
    if (item.status !== "done") continue;
    if (item.ref && state.settled?.[item.ref]) {
      // Read the ref so callers receive a normal Kata interaction record while
      // ensuring a previously wontfix-settled item cannot be marked complete.
      kata(["show", item.ref, "--json"], cwd);
      return { decision: "deny", reason: `Kata ref ${item.ref} was already settled by this hook and cannot be marked [x].` };
    }
    if (old?.status !== "done") {
      const reason = closeGuard(item.ref, cwd);
      if (reason) return { decision: "deny", reason };
    }
  }
  for (const item of next) {
    const old = prior.find(candidate => candidate.content === item.content || (!!item.ref && candidate.ref === item.ref));
    if (!item.ref && old?.ref) item.ref = old.ref;
    let createdNow = false;
    if (!item.ref && item.status !== "done") {
      createdNow = true;
      let created = createIssue(item, cwd, conversationId);
      if (created.error) return { decision: "deny", reason: `Kata could not mirror '${item.content}': ${created.error}` };
      if (created.replayed && !state.settled?.[created.ref!]) {
        let replayStatus = created.status;
        if (!replayStatus) {
          const checked = ensureOpenRef(created.ref!, cwd, false);
          if (checked.error) return { decision: "deny", reason: `Kata could not read replayed ref ${created.ref} for '${item.content}': ${checked.error}` };
          replayStatus = checked.status;
        }
        if (replayStatus === "closed") {
          const fresh = createIssue(item, cwd, conversationId, true);
          if (fresh.error) return { decision: "deny", reason: `Kata could not create a fresh issue for '${item.content}': ${fresh.error}` };
          if (fresh.replayed) return { decision: "deny", reason: `Kata replayed closed ref ${created.ref} and could not create a fresh issue for '${item.content}'.` };
          created = fresh;
        }
      }
      item.ref = created.ref;
    }
    if (item.ref && item.status !== "done") {
      const hookSettled = Boolean(state.settled?.[item.ref]);
      // Idempotent create replays can return an issue that was already closed
      // by an earlier attempt. That evidence must remain closed rather than
      // being reopened as a fresh plan item. Reopening is reserved for refs
      // this hook itself settled when a prior plan removed them.
      if (hookSettled) {
        const result = ensureOpenRef(item.ref, cwd, hookSettled);
        if (result.error) return { decision: "deny", reason: `Kata could not reopen ${item.ref} for '${item.content}': ${result.error}` };
      }
      if (hookSettled) delete state.settled?.[item.ref];
    }
    if (item.status === "done" && old?.status !== "done") {
      // Completion was validated in the side-effect-free preflight above.
    }
  }
  // Settle removed items only after every proposed item has passed validation.
  // A denied write must not close unrelated refs as a side effect.
  for (const old of prior) {
    if (!old.ref || old.status === "done" || adoptedRefs[old.ref] || next.some(item => item.content === old.content || item.ref === old.ref)) continue;
    const error = settleRemoved(old.ref, cwd);
    if (error) return { decision: "deny", reason: `Kata could not settle removed task ${old.ref}: ${error}` };
    state.settled ??= {};
    state.settled[old.ref] = "wontfix";
  }
  state.adopted = adoptedRefs;
  const refs = Object.fromEntries(next.flatMap(item => item.ref ? [[item.content, item.ref] as const] : []));
  return { next: { tasks: next, refs } };
}

function commandText(event: HookEvent): string { return String(argString(event.toolCall?.args ?? {}, "CommandLine", "command") ?? ""); }

function inWorkspace(event: HookEvent, file: string): boolean {
  const cwd = typeof event.cwd === "string" ? event.cwd : process.cwd();
  const absolute = path.resolve(cwd, file);
  const roots = (Array.isArray(event.workspacePaths) ? event.workspacePaths : [cwd])
    .filter((root): root is string => typeof root === "string").map(root => path.resolve(root));
  return roots.some(root => absolute === root || absolute.startsWith(`${root}${path.sep}`));
}

function writeContent(event: HookEvent): { file?: string; text?: string } {
  const args = event.toolCall?.args ?? {};
  const writeTool = ["write_file", "write_to_file"].includes(String(event.toolCall?.name));
  const entries = args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  const replacements = Array.isArray(entries)
    ? entries.map((entry: Record<string, any>) => argString(entry, "Replacement", "replacement", "ReplacementContent", "newText", "new_string") ?? "").join("\n")
    : undefined;
  const parallel = Array.isArray(args.ReplacementContent)
    ? args.ReplacementContent.filter((value: unknown): value is string => typeof value === "string").join("\n")
    : undefined;
  return {
    file: argString(args, "Path", "path", "file_path", "TargetFile", "target"),
    text: writeTool
      ? argString(args, "content", "Content", "CodeContent")
      : replacements ?? parallel ?? argString(args, "Replacement", "replacement", "ReplacementContent", "newText", "new_string")
  };
}

const isWriteTool = (name: string) => name === "write_file" || name === "write_to_file";
const isEditTool = (name: string) => name === "edit_file" || name === "replace_file_content" || name === "multi_replace_file_content";

function gitMessageGuard(command: string, refs: readonly string[]): string | undefined {
  if (!/\bgit(?:\s+[^;&|]*)?\s+(?:commit|merge|tag|notes)\b/i.test(command)) return undefined;
  return refGuard(command, refs);
}

function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

function delegateArgs(args: Record<string, any>): { values: Record<string, any>[]; array: boolean } {
  if (Array.isArray(args.Subagents)) return { values: args.Subagents.filter(value => value && typeof value === "object"), array: true };
  if (Array.isArray(args.subagents)) return { values: args.subagents.filter(value => value && typeof value === "object"), array: true };
  return { values: [args], array: false };
}

function matchingTaskValue(state: State, value: Record<string, any>): { task?: TaskItem; ambiguous?: TaskItem[] } {
  const prompts = [value.Prompt, value.prompt, value.description, value.Description].filter((text): text is string => typeof text === "string");
  const tasks: Task[] = state.tasks.map((item, index) => ({
    ref: item.ref ?? `antigravity#${index.toString(36).padStart(4, "0")}`,
    content: item.content,
    phase: item.phase,
    status: (item.status === "open" ? "pending" : item.status === "working" ? "in_progress" : item.status === "blocked" ? "blocked" : "completed") as Task["status"],
  }));
  for (const text of prompts) {
    const found = [...new Set([
      ...namedTasks(tasks, text),
    ])].filter(task => task.status === "pending" || task.status === "in_progress");
    if (found.length > 1) return { ambiguous: found.map(task => state.tasks[tasks.indexOf(task)]) };
    if (found.length === 1) return { task: state.tasks[tasks.indexOf(found[0])] };
  }
  return {};
}

function bindDelegate(state: State, event: HookEvent): HookResult {
  const args = event.toolCall?.args ?? {};
  const { values, array } = delegateArgs(args);
  const callId = event.toolCall?.id;
  if (typeof callId !== "string") return {};
  const matches = values.map((value, index) => ({ value, match: matchingTaskValue(state, value), key: array ? `${callId}:${index}` : callId }));
  const ambiguous = matches.find(binding => binding.match.ambiguous?.length);
  if (ambiguous) {
    const names = ambiguous.match.ambiguous!.map(task => `"${task.content}"`).join(", ");
    return { decision: "deny", reason: `Subagent prompt names more than one Kata task (${names}). Name one task per subagent and split the work across tasks.` };
  }
  const bindings = matches.map(binding => ({ ...binding, task: binding.match.task })).filter(binding => binding.task);
  if (!bindings.length) return {};
  const assigned = Object.entries(state.children).filter(([key, child]) => child.status === "assigned" && key !== callId && !key.startsWith(`${callId}:`));
  for (const { task, key } of bindings) {
    const duplicate = assigned.find(([, child]) => (task!.ref && child.ref === task!.ref) || (!task!.ref && !child.ref && child.content === task!.content));
    if (duplicate) {
      return { decision: "deny", reason: `Kata task '${task!.content}' is already assigned to another subagent.` };
    }
  }
  for (let index = 0; index < bindings.length; index += 1) {
    for (let priorIndex = 0; priorIndex < index; priorIndex += 1) {
      const current = bindings[index].task!;
      const previous = bindings[priorIndex].task!;
      if ((current.ref && current.ref === previous.ref) || (!current.ref && !previous.ref && current.content === previous.content)) {
        return { decision: "deny", reason: `Kata task '${current.content}' was assigned more than once in this subagent call.` };
      }
    }
  }
  for (const { task, key } of bindings) state.children[key] = { content: task!.content, ref: task!.ref, status: "assigned" };
  const suffixFor = (task: TaskItem) => `\n\nKata assignment: ${task.ref || task.content}. Close it with evidence before reporting done.`;
  if (array) {
    const key = Array.isArray(args.Subagents) ? "Subagents" : "subagents";
    return { overwrite: { [key]: values.map(value => {
      const task = matchingTaskValue(state, value).task;
      if (!task) return value;
      const promptKey = Object.prototype.hasOwnProperty.call(value, "Prompt") ? "Prompt" : "prompt";
      return { ...value, [promptKey]: `${String(value[promptKey] ?? "")}${suffixFor(task)}` };
    }) } };
  }
  const task = bindings[0].task!;
  const key = Object.prototype.hasOwnProperty.call(args, "Prompt") ? "Prompt" : "prompt";
  return { overwrite: { [key]: `${String(args[key] ?? "")}${suffixFor(task)}` } };
}

export function handle(event: HookEvent): HookResult {
  const id = String(event.conversationId || "default");
  const state = load(id);
  const cwd = typeof event.cwd === "string" ? event.cwd : Array.isArray(event.workspacePaths) && typeof event.workspacePaths[0] === "string" ? event.workspacePaths[0] : process.cwd();
  const name = String(event.toolCall?.name ?? "");
  if (event.hookEventName === "PreToolUse" && name === "run_command") {
    const command = commandText(event);
    const refs = Object.values(state.refs);
    const segments = command.split(/[;&|\n]+/);
    const identityAssignment = segments.some(segment => /^(?:(?:export|env)\s+|[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:KATA_AUTHOR|KATA_TEAMMATE|KATA_INBOX_USER|KATA_TRANSCRIPT_AGENT|KATA_TRANSCRIPT_SESSION_ID)\s*=/i.test(segment.trimStart()));
    const identityOverride = segments.some(segment => /\bkata\b/i.test(segment)) && (identityAssignment || segments.some(segment => /\bkata\b/i.test(segment) && /--as(?:=|\s)/i.test(segment)));
    if (identityOverride) return { decision: "deny", reason: "Kata identity and transcript overrides are controlled by the Antigravity hook." };
    const guard = gitMessageGuard(command, refs);
    if (guard) return { decision: "deny", reason: guard };
    let routed = command;
    if (/\bkata(?:\s+--teammate\s+'[^']*')?\s+close\b/i.test(routed) && !/\bKATA_TRANSCRIPT_AGENT=/.test(routed)) {
      routed = injectKataEnv(routed, id);
    }
    if (routed === command) return {};
    const key = typeof event.toolCall?.args?.CommandLine === "string" ? "CommandLine" : "command";
    return { overwrite: { [key]: routed } };
  }

  if (event.hookEventName === "PreToolUse" && name === "invoke_subagent") {
    const result = bindDelegate(state, event);
    save(id, state);
    return result;
  }

  const file = taskFile(event);
  const write = writeContent(event);
  if (event.hookEventName === "PreToolUse" && !file && write.file && inWorkspace(event, write.file) && write.text) {
    const guard = refGuard(write.text, Object.values(state.refs));
    if (guard) return { decision: "deny", reason: guard };
  }

  if (file && (isWriteTool(name) || isEditTool(name))) {
    if (event.hookEventName === "PostToolUse") {
      if (!event.error && state.pending) {
        state.tasks = state.pending.tasks;
        state.refs = state.pending.refs;
      }
      delete state.pending;
      save(id, state);
      return {};
    }
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    const proposed = applyEdit(current, event.toolCall?.args || {});
    const result = mirror(state, proposed, cwd, id);
    if (event.hookEventName === "PreToolUse") {
      if (result.next) state.pending = result.next;
      save(id, state);
      const { next: _next, ...publicResult } = result;
      return publicResult;
    }
    return result.decision ? result : {};
  }

  if (event.hookEventName === "PreInvocation") {
    const marker = (status: TaskStatus) => status === "done" ? "x" : status === "working" ? "/" : status === "blocked" ? "!" : status === "held" ? "~" : " ";
    const plan = state.tasks.map(item => `[${marker(item.status)}] ${item.ref ? `${item.ref}: ` : ""}${item.content}`).join("\n");
    if (plan && state.sentPlan !== plan) {
      state.sentPlan = plan;
      save(id, state);
      return { injectSteps: [{ systemMessage: { systemMessage: `Current Kata plan (refs are prefixes):\n${plan}` } }] };
    }
    return {};
  }

  if (event.hookEventName === "PostToolUse" && name === "invoke_subagent") {
    const callId = typeof event.toolCall?.id === "string" ? event.toolCall.id : undefined;
    const keys = callId ? Object.keys(state.children).filter(key => key === callId || key.startsWith(`${callId}:`)) : [];
    if (event.error) for (const key of keys) delete state.children[key];
    else for (const key of keys) {
      state.children[key].status = "done";
    }
    save(id, state);
    return {};
  }

  if (event.hookEventName === "Stop") {
    const canceled = String(event.terminationReason ?? "").toUpperCase() === "USER_CANCELED";
    if (!canceled && !event.continuationActive && event.fullyIdle !== false) {
      for (const child of Object.values(state.children)) if (child.status === "assigned") child.status = "done";
      save(id, state);
    }
    const childOpen = Object.values(state.children).some(child => child.status === "assigned");
    if (!canceled && !event.continuationActive && event.fullyIdle !== false && (childOpen || state.tasks.some(item => item.status === "open" || item.status === "working"))) {
      return { decision: "continue", reason: childOpen ? "A Kata subagent assignment is still active. Continue until it reports back." : "The Kata plan still has open tasks. Continue until each is closed with evidence, then mark task.md items [x]." };
    }
  }
  return {};
}

function injectKataEnv(command: string, id: string): string {
  const env = `KATA_TRANSCRIPT_AGENT=antigravity KATA_TRANSCRIPT_SESSION_ID=${shellQuote(id)}`;
  return command.replace(/(^|[;&|\n]\s*)(kata(?:\s+--teammate\s+'[^']*')?\s+close\b)/gim, `$1${env} $2`);
}

const realPath = (value: string) => { try { return realpathSync(value); } catch { return path.resolve(value); } };
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    try { process.stdout.write(JSON.stringify(handle(JSON.parse(input)))); }
    catch { process.stdout.write("{}"); }
  });
}
