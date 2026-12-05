// hook.ts
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// core/antigravity-delegate.ts
var escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function matchDelegateTask(tasks, prompt) {
  const eligible = tasks.filter((task) => task.status === "open" || task.status === "working");
  for (const task of eligible) {
    if (prompt.trim().toLowerCase() === task.content.trim().toLowerCase())
      return task;
    if (task.ref && new RegExp(`(?<![\\w#-])${escaped(task.ref)}(?![\\w-])`, "i").test(prompt))
      return task;
    if (['"', "'", "`"].some((quote) => new RegExp(`${quote}${escaped(task.content)}${quote}`, "i").test(prompt)))
      return task;
  }
  return;
}

// hook.ts
var PLUGIN_VERSION = "1.0.0";
var lineRe = /^(\s*)(?:[-*+]\s+)?\[([ x\/!~])\]\s+(.*)$/i;
function parseTask(text) {
  let phase = "Plan";
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      phase = heading[1];
      continue;
    }
    const match = lineRe.exec(line);
    if (!match)
      continue;
    const marker = match[2].toLowerCase();
    const status = marker === "x" ? "done" : marker === "/" ? "working" : marker === "!" ? "blocked" : marker === "~" ? "held" : "open";
    out.push({ content: match[3].trim(), status, phase });
  }
  return out;
}
function artifactRoot(event) {
  return typeof event.artifactDirectoryPath === "string" && event.artifactDirectoryPath ? path.resolve(event.artifactDirectoryPath) : undefined;
}
function argString(args, ...names) {
  for (const name of names)
    if (typeof args[name] === "string")
      return args[name];
  return;
}
function taskFile(event) {
  const root = artifactRoot(event);
  const file = argString(event.toolCall?.args ?? {}, "Path", "path", "file_path", "TargetFile", "target");
  if (!root || !file)
    return;
  const absolute = path.resolve(root, file);
  return path.basename(absolute) === "task.md" && (absolute === path.join(root, "task.md") || absolute.startsWith(`${root}${path.sep}`)) ? absolute : undefined;
}
function applyEdit(current, args) {
  const whole = argString(args, "content", "Content");
  if (whole !== undefined)
    return whole;
  const target = argString(args, "Target", "target") ?? "";
  const replacement = argString(args, "Replacement", "replacement") ?? "";
  return target ? current.replace(target, () => replacement) : current;
}
var escaped2 = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var token = (value) => new RegExp(`(?<![\\w./#-])${escaped2(value)}(?![\\w-])`, "i");
function refGuard(text, refs) {
  const hit = refs.find((ref) => ref && token(ref).test(text));
  return hit ? `This repository content names Kata ref ${hit}. Keep tracker refs out of files and commits.` : undefined;
}
var dataRoot = () => process.env.PLUGIN_DATA || path.join(process.env.TMPDIR || "/tmp", "kata-antigravity");
var statePath = (id) => {
  mkdirSync(dataRoot(), { recursive: true });
  return path.join(dataRoot(), `${id.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
};
function emptyState() {
  return { tasks: [], refs: {}, children: {}, settled: {}, adopted: {} };
}
function load(id) {
  try {
    const state = JSON.parse(readFileSync(statePath(id), "utf8"));
    return { ...emptyState(), ...state, tasks: state.tasks ?? [], refs: state.refs ?? {}, children: state.children ?? {}, settled: state.settled ?? {}, adopted: state.adopted ?? {} };
  } catch {
    return emptyState();
  }
}
function save(id, state) {
  const target = statePath(id);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2));
  renameSync(temporary, target);
}
function kata(args, cwd) {
  const result = spawnSync(process.env.KATA_EXECUTABLE || "kata", args, {
    cwd,
    encoding: "utf8",
    timeout: 25000,
    env: { ...process.env, KATA_TRANSCRIPT_AGENT: "antigravity" }
  });
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}
function issueRef(output) {
  const qualified = /\b[A-Za-z0-9_][A-Za-z0-9_.-]*#[A-Za-z0-9]{4,26}\b/;
  try {
    const parsed = JSON.parse(output);
    const project = parsed?.data?.project || parsed?.project || parsed?.issue?.project || parsed?.issue?.project_name || parsed?.event?.project_name || parsed?.original_event?.project_name || parsed?.data?.alias;
    const values = [parsed?.data?.qualified_id, parsed?.qualified_id, parsed?.issue?.qualified_id, parsed?.data?.ref, parsed?.ref, parsed?.data?.id, parsed?.id, parsed?.issue?.id, parsed?.data?.short_id, parsed?.issue?.short_id];
    for (const value of values) {
      if (typeof value !== "string")
        continue;
      if (qualified.test(value))
        return value.match(qualified)?.[0];
      if (project && /^[A-Za-z0-9]{4,26}$/.test(value))
        return `${project}#${value}`;
    }
  } catch {}
  return output.match(qualified)?.[0];
}
function planRef(content) {
  const match = /^\s*([A-Za-z0-9_][A-Za-z0-9_.-]*#[A-Za-z0-9]{4,26})\s*:\s*(.+?)\s*$/u.exec(content);
  return match ? { ref: match[1], content: match[2] } : undefined;
}
function verifyRef(ref, cwd) {
  const result = kata(["show", ref, "--json"], cwd);
  if (result.code !== 0)
    return false;
  try {
    const parsed = JSON.parse(result.stdout);
    return Boolean(parsed.issue && typeof parsed.issue === "object");
  } catch {
    return false;
  }
}
function ensureOpenRef(ref, cwd, allowReopen) {
  const view = kata(["show", ref, "--json"], cwd);
  let status;
  try {
    const parsed = JSON.parse(view.stdout);
    if (typeof parsed.issue?.status === "string")
      status = parsed.issue.status.toLowerCase();
  } catch {}
  if (view.code !== 0 || !status)
    return `Kata ref ${ref} could not be read before opening the task.`;
  if (status !== "closed" || !allowReopen)
    return;
  const reopened = kata(["reopen", ref, "--json"], cwd);
  return reopened.code === 0 ? undefined : reopened.stderr.trim() || `kata reopen exited with status ${reopened.code}`;
}
function createIssue(item, cwd, conversationId) {
  const result = kata(["create", "--json", "--force-new", "--priority", "none", "--body", "Antigravity task", "--idempotency-key", `antigravity:${conversationId}:${item.content}`, "--", item.content], cwd);
  if (result.code !== 0)
    return { error: result.stderr.trim() || `kata create exited with status ${result.code}` };
  const ref = issueRef(result.stdout);
  let replayed = false;
  try {
    replayed = Boolean(JSON.parse(result.stdout).original_event);
  } catch {}
  return ref ? { ref, replayed } : { error: "Kata create returned no issue ref." };
}
function closeGuard(ref, cwd) {
  if (!ref)
    return "A completed task must have a verified Kata ref before it can be marked [x].";
  const view = kata(["show", ref, "--json"], cwd);
  let status;
  try {
    const parsed = JSON.parse(view.stdout);
    if (typeof parsed.issue?.status === "string")
      status = parsed.issue.status.toLowerCase();
  } catch {}
  if (view.code !== 0 || status !== "closed") {
    return `Close ${ref} with evidence first, then mark this item [x]. Run: kata close ${ref} --done --message "describe the result" --test "command"`;
  }
  return;
}
function settleRemoved(ref, cwd) {
  const view = kata(["show", ref, "--json"], cwd);
  try {
    const parsed = JSON.parse(view.stdout);
    if (parsed.issue?.status === "closed")
      return;
  } catch {}
  const result = kata([
    "close",
    ref,
    "--wontfix",
    "--message",
    "Removed from the Antigravity task plan before completion; no work is requested by this plan anymore."
  ], cwd);
  return result.code === 0 ? undefined : result.stderr.trim() || `kata close exited with status ${result.code}`;
}
function mirror(state, proposed, cwd, conversationId) {
  const next = parseTask(proposed);
  const prior = state.pending?.tasks ?? state.tasks;
  const adoptedRefs = { ...state.adopted ?? {} };
  for (const item of next) {
    const prefix = planRef(item.content);
    if (!prefix)
      continue;
    if (!verifyRef(prefix.ref, cwd))
      return { decision: "deny", reason: `Kata ref ${prefix.ref} in this plan item could not be verified with kata show.` };
    item.content = prefix.content;
    item.ref = prefix.ref;
    adoptedRefs[prefix.ref] = true;
  }
  for (const item of next) {
    const old = prior.find((candidate) => candidate.content === item.content || !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref)
      item.ref = old.ref;
    if (item.status !== "done")
      continue;
    if (item.ref && state.settled?.[item.ref]) {
      kata(["show", item.ref, "--json"], cwd);
      return { decision: "deny", reason: `Kata ref ${item.ref} was already settled by this hook and cannot be marked [x].` };
    }
    if (old?.status !== "done") {
      const reason = closeGuard(item.ref, cwd);
      if (reason)
        return { decision: "deny", reason };
    }
  }
  for (const item of next) {
    const old = prior.find((candidate) => candidate.content === item.content || !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref)
      item.ref = old.ref;
    let replayedCreate = false;
    if (!item.ref && item.status !== "done") {
      const created = createIssue(item, cwd, conversationId);
      if (created.error)
        return { decision: "deny", reason: `Kata could not mirror '${item.content}': ${created.error}` };
      item.ref = created.ref;
      replayedCreate = Boolean(created.replayed);
    }
    if (item.ref && item.status !== "done") {
      const hookSettled = Boolean(state.settled?.[item.ref]);
      const error = replayedCreate && !hookSettled ? ensureOpenRef(item.ref, cwd, false) : ensureOpenRef(item.ref, cwd, hookSettled);
      if (replayedCreate && !hookSettled) {
        const view = kata(["show", item.ref, "--json"], cwd);
        let status;
        try {
          const parsed = JSON.parse(view.stdout);
          if (typeof parsed.issue?.status === "string")
            status = parsed.issue.status.toLowerCase();
        } catch {}
        if (view.code === 0 && status === "closed") {
          return { decision: "deny", reason: `Kata replayed closed ref ${item.ref} cannot be reopened for '${item.content}'.` };
        }
      }
      if (error)
        return { decision: "deny", reason: `Kata could not reopen ${item.ref} for '${item.content}': ${error}` };
      if (hookSettled)
        delete state.settled?.[item.ref];
    }
    if (item.status === "done" && old?.status !== "done") {}
  }
  for (const old of prior) {
    if (!old.ref || old.status === "done" || state.adopted?.[old.ref] || next.some((item) => item.content === old.content || item.ref === old.ref))
      continue;
    const error = settleRemoved(old.ref, cwd);
    if (error)
      return { decision: "deny", reason: `Kata could not settle removed task ${old.ref}: ${error}` };
    state.settled ??= {};
    state.settled[old.ref] = "wontfix";
  }
  state.adopted = adoptedRefs;
  const refs = Object.fromEntries(next.flatMap((item) => item.ref ? [[item.content, item.ref]] : []));
  return { next: { tasks: next, refs } };
}
function commandText(event) {
  return String(argString(event.toolCall?.args ?? {}, "CommandLine", "command") ?? "");
}
function inWorkspace(event, file) {
  const cwd = typeof event.cwd === "string" ? event.cwd : process.cwd();
  const absolute = path.resolve(cwd, file);
  const roots = (Array.isArray(event.workspacePaths) ? event.workspacePaths : [cwd]).filter((root) => typeof root === "string").map((root) => path.resolve(root));
  return roots.some((root) => absolute === root || absolute.startsWith(`${root}${path.sep}`));
}
function writeContent(event) {
  const args = event.toolCall?.args ?? {};
  return {
    file: argString(args, "Path", "path", "file_path", "TargetFile", "target"),
    text: event.toolCall?.name === "write_file" ? argString(args, "content", "Content") : argString(args, "Replacement", "replacement", "newText", "new_string")
  };
}
function gitMessageGuard(command, refs) {
  if (!/\bgit(?:\s+[^;&|]*)?\s+(?:commit|merge|tag|notes)\b/i.test(command))
    return;
  return refGuard(command, refs);
}
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
function delegateArgs(args) {
  if (Array.isArray(args.Subagents))
    return { values: args.Subagents.filter((value) => value && typeof value === "object"), array: true };
  if (Array.isArray(args.subagents))
    return { values: args.subagents.filter((value) => value && typeof value === "object"), array: true };
  return { values: [args], array: false };
}
function matchingTaskValue(state, value) {
  const prompts = [value.Prompt, value.prompt, value.description, value.Description].filter((text) => typeof text === "string");
  const tasks = state.tasks.map((item) => ({ ref: item.ref, content: item.content, status: item.status }));
  for (const text of prompts) {
    const found = matchDelegateTask(tasks, text);
    if (found)
      return state.tasks[tasks.indexOf(found)];
  }
  return;
}
function bindDelegate(state, event) {
  const args = event.toolCall?.args ?? {};
  const { values, array } = delegateArgs(args);
  const callId = event.toolCall?.id;
  if (typeof callId !== "string")
    return {};
  const bindings = values.map((value, index) => ({ value, task: matchingTaskValue(state, value), key: array ? `${callId}:${index}` : callId })).filter((binding) => binding.task);
  if (!bindings.length)
    return {};
  const assigned = Object.entries(state.children).filter(([key, child]) => child.status === "assigned" && key !== callId && !key.startsWith(`${callId}:`));
  for (const { task, key } of bindings) {
    const duplicate = assigned.find(([, child]) => task.ref && child.ref === task.ref || !task.ref && !child.ref && child.content === task.content);
    if (duplicate) {
      return { decision: "deny", reason: `Kata task '${task.content}' is already assigned to another subagent.` };
    }
  }
  for (let index = 0;index < bindings.length; index += 1) {
    for (let priorIndex = 0;priorIndex < index; priorIndex += 1) {
      const current = bindings[index].task;
      const previous = bindings[priorIndex].task;
      if (current.ref && current.ref === previous.ref || !current.ref && !previous.ref && current.content === previous.content) {
        return { decision: "deny", reason: `Kata task '${current.content}' was assigned more than once in this subagent call.` };
      }
    }
  }
  for (const { task, key } of bindings)
    state.children[key] = { content: task.content, ref: task.ref, status: "assigned" };
  const suffixFor = (task) => `

Kata assignment: ${task.ref || task.content}. Close it with evidence before reporting done.`;
  if (array) {
    const key = Array.isArray(args.Subagents) ? "Subagents" : "subagents";
    return { overwrite: { [key]: values.map((value) => {
      const task = matchingTaskValue(state, value);
      if (!task)
        return value;
      const promptKey = Object.prototype.hasOwnProperty.call(value, "Prompt") ? "Prompt" : "prompt";
      return { ...value, [promptKey]: `${String(value[promptKey] ?? "")}${suffixFor(task)}` };
    }) } };
  }
  const task = bindings[0].task;
  const key = Object.prototype.hasOwnProperty.call(args, "Prompt") ? "Prompt" : "prompt";
  return { overwrite: { [key]: `${String(args[key] ?? "")}${suffixFor(task)}` } };
}
function handle(event) {
  const id = String(event.conversationId || "default");
  const state = load(id);
  const cwd = typeof event.cwd === "string" ? event.cwd : Array.isArray(event.workspacePaths) && typeof event.workspacePaths[0] === "string" ? event.workspacePaths[0] : process.cwd();
  const name = String(event.toolCall?.name ?? "");
  if (event.hookEventName === "PreToolUse" && name === "run_command") {
    const command = commandText(event);
    const refs = Object.values(state.refs);
    const segments = command.split(/[;&|]+/);
    const identityAssignment = segments.some((segment) => /^(?:(?:export|env)\s+|[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:KATA_AUTHOR|KATA_TEAMMATE|KATA_INBOX_USER|KATA_TRANSCRIPT_AGENT|KATA_TRANSCRIPT_SESSION_ID)\s*=/i.test(segment.trimStart()));
    const identityOverride = segments.some((segment) => /\bkata\b/i.test(segment)) && (identityAssignment || segments.some((segment) => /\bkata\b/i.test(segment) && /--as(?:=|\s)/i.test(segment)));
    if (identityOverride)
      return { decision: "deny", reason: "Kata identity and transcript overrides are controlled by the Antigravity hook." };
    const guard = gitMessageGuard(command, refs);
    if (guard)
      return { decision: "deny", reason: guard };
    let routed = command;
    if (/\bkata(?:\s+--teammate\s+'[^']*')?\s+close\b/i.test(routed) && !/\bKATA_TRANSCRIPT_AGENT=/.test(routed)) {
      routed = injectKataEnv(routed, id);
    }
    if (routed === command)
      return {};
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
    if (guard)
      return { decision: "deny", reason: guard };
  }
  if (file && (name === "write_file" || name === "edit_file")) {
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
      if (result.next)
        state.pending = result.next;
      save(id, state);
      const { next: _next, ...publicResult } = result;
      return publicResult;
    }
    return result.decision ? result : {};
  }
  if (event.hookEventName === "PreInvocation") {
    const marker = (status) => status === "done" ? "x" : status === "working" ? "/" : status === "blocked" ? "!" : status === "held" ? "~" : " ";
    const plan = state.tasks.map((item) => `[${marker(item.status)}] ${item.ref ? `${item.ref}: ` : ""}${item.content}`).join(`
`);
    if (plan && state.sentPlan !== plan) {
      state.sentPlan = plan;
      save(id, state);
      return { injectSteps: [{ systemMessage: { systemMessage: `Current Kata plan (refs are prefixes):
${plan}` } }] };
    }
    return {};
  }
  if (event.hookEventName === "PostToolUse" && name === "invoke_subagent") {
    const callId = typeof event.toolCall?.id === "string" ? event.toolCall.id : undefined;
    const keys = callId ? Object.keys(state.children).filter((key) => key === callId || key.startsWith(`${callId}:`)) : [];
    if (event.error)
      for (const key of keys)
        delete state.children[key];
    else
      for (const key of keys) {
        state.children[key].status = "done";
      }
    save(id, state);
    return {};
  }
  if (event.hookEventName === "Stop") {
    const canceled = String(event.terminationReason ?? "").toUpperCase() === "USER_CANCELED";
    const childOpen = Object.values(state.children).some((child) => child.status === "assigned");
    if (!canceled && !event.continuationActive && event.fullyIdle !== false && (childOpen || state.tasks.some((item) => item.status === "open" || item.status === "working"))) {
      return { decision: "continue", reason: childOpen ? "A Kata subagent assignment is still active. Continue until it reports back." : "The Kata plan still has open tasks. Continue until each is closed with evidence, then mark task.md items [x]." };
    }
  }
  return {};
}
function injectKataEnv(command, id) {
  const env = `KATA_TRANSCRIPT_AGENT=antigravity KATA_TRANSCRIPT_SESSION_ID=${shellQuote(id)}`;
  return command.replace(/(^|[;&|]\s*)(kata(?:\s+--teammate\s+'[^']*')?\s+close\b)/i, `$1${env} $2`);
}
var realPath = (value) => {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
};
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => input += chunk);
  process.stdin.on("end", () => {
    try {
      process.stdout.write(JSON.stringify(handle(JSON.parse(input))));
    } catch {
      process.stdout.write("{}");
    }
  });
}
export {
  PLUGIN_VERSION,
  applyEdit,
  handle,
  parseTask,
  refGuard,
  taskFile
};
