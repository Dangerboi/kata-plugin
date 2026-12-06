import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { namedTasks } from "./core/delegates.ts";
import { NO_PROOF_REASONS, type Task } from "./core/model.ts";
import { commandSegments } from "./core/shell-lex.ts";
import { kataShell } from "./core/shell.ts";

export type TaskStatus = "open" | "working" | "done" | "blocked" | "held";
export type TaskItem = { content: string; status: TaskStatus; phase: string; ref?: string };
export type ChildState = { content: string; ref?: string; status: "assigned" | "done" | "failed" };
export type HookEvent = Record<string, any>;
export type HookResult = Record<string, any>;
export const PLUGIN_VERSION = "1.0.0";

type MirrorPlan = {
  tasks: TaskItem[];
  refs: Record<string, string>;
  settle: string[];
  reopen: string[];
  adopted: Record<string, true>;
  created: string[];
};
type SideEffectRetry = Pick<MirrorPlan, "settle" | "reopen" | "created">;

type State = {
  tasks: TaskItem[];
  refs: Record<string, string>;
  children: Record<string, ChildState>;
  /** Explicitly adopted refs are never auto-settled when removed from task.md. */
  adopted?: Record<string, true>;
  /** Refs this hook closed while removing plan items, eligible for reopening if re-added. */
  settled?: Record<string, "wontfix">;
  sentPlan?: string;
  pending?: MirrorPlan;
  retry?: SideEffectRetry;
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
  const replacePairs = (text: string, pairs: { target: string; replacement: string; scope: Record<string, any> }[]) => {
    const edits: { start: number; end: number; value: string }[] = [];
    for (const { target, replacement, scope } of pairs) {
      if (!target) continue;
    const startValue = scope.StartLine ?? scope.startLine ?? scope.start_line ?? scope.LineStart ?? scope.lineStart ?? scope.line_start;
    const endValue = scope.EndLine ?? scope.endLine ?? scope.end_line ?? scope.LineEnd ?? scope.lineEnd ?? scope.line_end;
    const range = scope.Range ?? scope.range ?? scope.lineRange ?? scope.line_range;
    const rangeStart = Array.isArray(range) ? range[0] : range && typeof range === "object" ? range.start ?? range.StartLine : undefined;
    const rangeEnd = Array.isArray(range) ? range[1] : range && typeof range === "object" ? range.end ?? range.EndLine : undefined;
    const startLine = Number(startValue ?? rangeStart);
    const endLine = Number(endValue ?? rangeEnd ?? startValue ?? rangeStart);
      let from = 0;
      let to = text.length;
      if (Number.isInteger(startLine) && startLine >= 1) {
        const lines = text.split(/(?<=\n)/);
        from = lines.slice(0, Math.min(startLine, lines.length) - 1).join("").length;
        to = lines.slice(0, Math.min(Number.isInteger(endLine) && endLine >= startLine ? endLine : startLine, lines.length)).join("").length;
      }
      const multiple = args.AllowMultiple === true || scope.AllowMultiple === true;
      let at = text.indexOf(target, from);
      let found = false;
      while (at >= from && at + target.length <= to) {
        edits.push({ start: at, end: at + target.length, value: replacement });
        found = true;
        if (!multiple) break;
        at = text.indexOf(target, at + target.length);
      }
      if (!found) throw new Error(`edit target not found: ${target}`);
    }
    edits.sort((a, b) => b.start - a.start);
    for (let index = 1; index < edits.length; index += 1) if (edits[index - 1].start < edits[index].end) throw new Error("edit ranges overlap");
    for (const edit of edits) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
    return text;
  };
  const replacementEntries = args.Edits ?? args.edits ?? args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  if (Array.isArray(replacementEntries)) {
    return replacePairs(current, replacementEntries.map((entry: Record<string, any>) => {
      const target = argString(entry, "Target", "target", "TargetContent", "OldText", "oldText", "old_string", "Original", "original") ?? "";
      const replacement = argString(entry, "Replacement", "replacement", "ReplacementContent", "NewText", "newText", "new_string", "Updated", "updated") ?? "";
      return { target, replacement, scope: { ...args, ...entry, AllowMultiple: (entry.AllowMultiple ?? args.AllowMultiple) === true } };
    }));
  }
  if (Array.isArray(args.TargetContent) && Array.isArray(args.ReplacementContent)) {
    return replacePairs(current, args.TargetContent.map((target: unknown, index: number) => {
      const replacement = args.ReplacementContent[index];
      return { target: typeof target === "string" ? target : "", replacement: typeof replacement === "string" ? replacement : "", scope: args };
    }));
  }
  if (Array.isArray(args.Target) && Array.isArray(args.Replacement)) {
    return replacePairs(current, args.Target.map((target: unknown, index: number) => {
      const replacement = args.Replacement[index];
      return { target: typeof target === "string" ? target : "", replacement: typeof replacement === "string" ? replacement : "", scope: args };
    }));
  }
  const target = argString(args, "Target", "target", "TargetContent", "oldText", "old_string") ?? "";
  const replacement = argString(args, "Replacement", "replacement", "ReplacementContent", "newText", "new_string") ?? "";
  return replacePairs(current, [{ target, replacement, scope: args }]);
}

function editPayloadRecognized(args: Record<string, any>): boolean {
  if (argString(args, "content", "Content", "CodeContent") !== undefined) return true;
  const entries = args.Edits ?? args.edits ?? args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  if (Array.isArray(entries)) return true;
  if (Array.isArray(args.TargetContent) && Array.isArray(args.ReplacementContent)) return true;
  if (Array.isArray(args.Target) && Array.isArray(args.Replacement)) return true;
  return argString(args, "Target", "target", "TargetContent", "oldText", "old_string") !== undefined
    || argString(args, "Replacement", "replacement", "ReplacementContent", "newText", "new_string") !== undefined;
}

function editHasLineScope(value: Record<string, any>): boolean {
  return ["StartLine", "EndLine", "startLine", "endLine", "start_line", "end_line", "LineStart", "LineEnd", "lineStart", "lineEnd", "line_start", "line_end", "Range", "range", "lineRange", "line_range"]
    .some(name => value[name] !== undefined);
}

function ambiguousEditTarget(current: string, args: Record<string, any>): boolean {
  const targets: { value: string; scoped: boolean }[] = [];
  const entries = args.Edits ?? args.edits ?? args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry && typeof entry === "object") {
        const value = argString(entry, "Target", "target", "TargetContent", "oldText", "old_string");
        if (value) targets.push({ value, scoped: editHasLineScope(entry) || editHasLineScope(args) });
      }
    }
  } else if (Array.isArray(args.TargetContent) && Array.isArray(args.ReplacementContent)) {
    for (const value of args.TargetContent) if (typeof value === "string" && value) targets.push({ value, scoped: editHasLineScope(args) });
  } else if (Array.isArray(args.Target) && Array.isArray(args.Replacement)) {
    for (const value of args.Target) if (typeof value === "string" && value) targets.push({ value, scoped: editHasLineScope(args) });
  } else {
    const value = argString(args, "Target", "target", "TargetContent", "oldText", "old_string");
    if (value) targets.push({ value, scoped: editHasLineScope(args) });
  }
  return targets.some(({ value, scoped }) => !scoped && args.AllowMultiple !== true && current.indexOf(value) !== current.lastIndexOf(value));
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
const sharedRefsPath = () => path.join(dataRoot(), "antigravity-refs.json");

function sharedRefs(): string[] {
  try {
    const refs = JSON.parse(readFileSync(sharedRefsPath(), "utf8"));
    return Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === "string") : [];
  } catch { return []; }
}

function rememberRefs(refs: readonly string[]): void {
  const merged = [...new Set([...sharedRefs(), ...refs])];
  const target = sharedRefsPath();
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(merged));
  renameSync(temporary, target);
}

function emptyState(): State { return { tasks: [], refs: {}, children: {}, settled: {}, adopted: {} }; }

function load(id: string): State {
  try {
    const state = JSON.parse(readFileSync(statePath(id), "utf8")) as Partial<State>;
    const pending = state.pending
      ? {
        tasks: state.pending.tasks ?? [],
        refs: state.pending.refs ?? {},
        settle: state.pending.settle ?? [],
        reopen: state.pending.reopen ?? [],
        adopted: state.pending.adopted ?? state.adopted ?? {},
        created: state.pending.created ?? [],
      }
      : undefined;
    const retry = state.retry
      ? { reopen: state.retry.reopen ?? [], settle: state.retry.settle ?? [], created: state.retry.created ?? [] }
      : undefined;
    return { ...emptyState(), ...state, tasks: state.tasks ?? [], refs: state.refs ?? {}, children: state.children ?? {}, settled: state.settled ?? {}, adopted: state.adopted ?? {}, pending, retry };
  } catch { return emptyState(); }
}

function save(id: string, state: State): void {
  const target = statePath(id);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2));
  renameSync(temporary, target);
  rememberRefs([...Object.values(state.refs), ...Object.values(state.pending?.refs ?? {})]);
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

function createIssue(item: TaskItem, cwd: string, conversationId: string, identity: string, afterRef?: string): { ref?: string; replayed?: boolean; status?: string; error?: string } {
  const encodedIdentity = Buffer.from(identity, "utf8").toString("base64url");
  const key = `antigravity:${conversationId}:${encodedIdentity}${afterRef ? `:after:${afterRef}` : ""}`;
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

function settleRemoved(ref: string, cwd: string): { error?: string; closed: boolean } {
  // A task can disappear from the artifact after another process already closed
  // its issue with evidence. Keep that proof intact instead of replacing it
  // with a wontfix close (which Kata correctly rejects for a closed issue).
  const view = kata(["show", ref, "--json"], cwd);
  try {
    const parsed = JSON.parse(view.stdout) as { issue?: { status?: unknown } };
    if (String(parsed.issue?.status ?? "").toLowerCase() === "closed") return { closed: false };
  } catch { /* fall through and let close report the read/close failure */ }
  const result = kata([
    "close", ref, "--wontfix",
    "--message",
    "Removed from the Antigravity task plan before completion; no work is requested by this plan anymore.",
  ], cwd);
  return result.code === 0
    ? { closed: true }
    : { closed: false, error: result.stderr.trim() || `kata close exited with status ${result.code}` };
}

function taskIdentity(item: TaskItem, index: number, tasks: readonly TaskItem[]): string {
  const occurrence = tasks.slice(0, index).filter(candidate => candidate.phase === item.phase && candidate.content === item.content).length;
  return `${item.phase}\u0000${item.content}\u0000${occurrence}`;
}

function identities(tasks: readonly TaskItem[]): Map<TaskItem, string> {
  return new Map(tasks.map((item, index) => [item, taskIdentity(item, index, tasks)]));
}

function mirror(state: State, proposed: string, cwd: string, conversationId: string, create = true): HookResult & { next?: MirrorPlan; createdRefs?: string[] } {
  const next = parseTask(proposed);
  const prior = state.tasks;
  // Normalize adopted refs before comparing against the previous plan. Otherwise
  // `demo#abcd: task` looks like a new item, so the old `task` is closed as
  // removed before the adoption below can reuse its open issue.
  const adoptedRefs = { ...(state.adopted ?? {}) };
  const createdRefs: string[] = [];
  for (const item of next) {
    const prefix = planRef(item.content);
    if (!prefix) continue;
    if (!verifyRef(prefix.ref, cwd)) return { decision: "deny", reason: `Kata ref ${prefix.ref} in this plan item could not be verified with kata show.` };
    item.content = prefix.content;
    item.ref = prefix.ref;
    adoptedRefs[prefix.ref] = true;
  }
  const priorIds = identities(prior);
  const nextIds = identities(next);
  const claimed = new Set<TaskItem>();
  const exactMatches = new Map<TaskItem, TaskItem>();
  for (const item of next) {
    const exact = prior.find(candidate => priorIds.get(candidate) === nextIds.get(item));
    if (exact) {
      exactMatches.set(item, exact);
      claimed.add(exact);
    }
  }
  const matched = new Map<TaskItem, TaskItem | undefined>();
  const priorFor = (item: TaskItem) => {
    if (matched.has(item)) return matched.get(item);
    const exact = exactMatches.get(item);
    if (exact) {
      matched.set(item, exact);
      return exact;
    }
    const sameContent = prior.filter(candidate => !claimed.has(candidate) && candidate.content === item.content);
    const fallback = sameContent.length === 1 ? sameContent[0] : undefined;
    if (fallback) claimed.add(fallback);
    matched.set(item, fallback);
    return fallback;
  };
  for (const item of next) {
    const old = priorFor(item) ?? prior.find(candidate => !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref) item.ref = old.ref;
    if (item.status !== "done") continue;
    if (item.ref && state.settled?.[item.ref]) {
      return { decision: "deny", reason: `Kata ref ${item.ref} was already settled by this hook and cannot be marked [x].` };
    }
    if (!(old?.status === "done" && old.ref === item.ref)) {
      const reason = closeGuard(item.ref, cwd);
      if (reason) return { decision: "deny", reason };
    }
  }
  for (const item of next) {
    const old = priorFor(item) ?? prior.find(candidate => !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref) item.ref = old.ref;
    const identity = nextIds.get(item)!;
    if (!item.ref && item.status !== "done" && create) {
      let created = createIssue(item, cwd, conversationId, identity);
      if (created.error) return { decision: "deny", reason: `Kata could not mirror '${item.content}': ${created.error}`, createdRefs };
      if (created.replayed && !state.settled?.[created.ref!]) {
        let replayStatus = created.status;
        if (!replayStatus) {
          const checked = ensureOpenRef(created.ref!, cwd, false);
          if (checked.error) return { decision: "deny", reason: `Kata could not read replayed ref ${created.ref} for '${item.content}': ${checked.error}`, createdRefs };
          replayStatus = checked.status;
        }
        if (replayStatus === "closed") {
          let latestRef = created.ref;
          let acceptedReplay = false;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const fresh = createIssue(item, cwd, conversationId, identity, latestRef);
            if (fresh.error) return { decision: "deny", reason: `Kata could not create a fresh issue for '${item.content}': ${fresh.error}`, createdRefs };
            created = fresh;
            if (!fresh.replayed) break;
            latestRef = fresh.ref;
            let freshStatus = fresh.status;
            if (!freshStatus) {
              const checked = ensureOpenRef(fresh.ref!, cwd, false);
              if (checked.error) return { decision: "deny", reason: `Kata could not read replayed ref ${fresh.ref} for '${item.content}': ${checked.error}`, createdRefs };
              freshStatus = checked.status;
            }
            if (freshStatus !== "closed") {
              acceptedReplay = true;
              break;
            }
          }
          if (created.replayed && !acceptedReplay) return { decision: "deny", reason: `Kata replayed closed ref ${latestRef} and could not create a fresh issue for '${item.content}'.`, createdRefs };
        }
      }
      item.ref = created.ref;
      if (!created.replayed && created.ref) createdRefs.push(created.ref);
    }
  }
  // Settle removed items only after every proposed item has passed validation.
  // A denied write must not close unrelated refs as a side effect.
  const settle = prior.flatMap(old => {
    if (!old.ref || old.status === "done" || adoptedRefs[old.ref]) return [];
    const retained = next.some(item => item.ref === old.ref);
    if (retained) return [];
    return [old.ref];
  });
  const reopen = next.flatMap(item => item.ref && state.settled?.[item.ref] && item.status !== "done" ? [item.ref] : []);
  const refs = Object.fromEntries(next.flatMap(item => item.ref ? [[nextIds.get(item)!, item.ref] as const] : []));
  return { next: { tasks: next, refs, settle, reopen, adopted: adoptedRefs, created: createdRefs } };
}

function createPendingTasks(plan: MirrorPlan, cwd: string, conversationId: string, settled?: State["settled"]): string | undefined {
  for (const [index, item] of plan.tasks.entries()) {
    if (item.ref || item.status === "done") continue;
    const identity = taskIdentity(item, index, plan.tasks);
    let created = createIssue(item, cwd, conversationId, identity);
    if (created.error || !created.ref) return created.error || `Kata create returned no issue ref for '${item.content}'.`;
    if (created.replayed && !settled?.[created.ref]) {
      let replayStatus = created.status;
      if (!replayStatus) {
        const checked = ensureOpenRef(created.ref, cwd, false);
        if (checked.error) return `Kata could not read replayed ref ${created.ref} for '${item.content}': ${checked.error}`;
        replayStatus = checked.status;
      }
      if (replayStatus === "closed") {
        let latestRef = created.ref;
        let acceptedReplay = false;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const fresh = createIssue(item, cwd, conversationId, identity, latestRef);
          if (fresh.error || !fresh.ref) return fresh.error || `Kata create returned no issue ref for '${item.content}'.`;
          created = fresh;
          if (!fresh.replayed) break;
          latestRef = fresh.ref;
          let freshStatus = fresh.status;
          if (!freshStatus) {
            const checked = ensureOpenRef(fresh.ref, cwd, false);
            if (checked.error) return `Kata could not read replayed ref ${fresh.ref} for '${item.content}': ${checked.error}`;
            freshStatus = checked.status;
          }
          if (freshStatus !== "closed") {
            acceptedReplay = true;
            break;
          }
        }
        if (created.replayed && !acceptedReplay) return `Kata replayed closed ref ${latestRef} and could not create a fresh issue for '${item.content}'.`;
      }
    }
    const ref = created.ref!;
    item.ref = ref;
    plan.refs[identity] = ref;
    if (!created.replayed) plan.created.push(ref);
  }
  return undefined;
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
  const entries = args.Edits ?? args.edits ?? args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  const replacements = Array.isArray(entries)
    ? entries.map((entry: Record<string, any>) => argString(entry, "Replacement", "replacement", "ReplacementContent", "newText", "new_string") ?? "").join("\n")
    : undefined;
  const parallel = Array.isArray(args.ReplacementContent)
    ? args.ReplacementContent.filter((value: unknown): value is string => typeof value === "string").join("\n")
    : undefined;
  const parallelReplacement = Array.isArray(args.Replacement)
    ? args.Replacement.filter((value: unknown): value is string => typeof value === "string").join("\n")
    : undefined;
  return {
    file: argString(args, "Path", "path", "file_path", "TargetFile", "target"),
    text: writeTool
      ? argString(args, "content", "Content", "CodeContent")
      : replacements ?? parallel ?? parallelReplacement ?? argString(args, "Replacement", "replacement", "ReplacementContent", "newText", "new_string")
  };
}

const isWriteTool = (name: string) => name === "write_file" || name === "write_to_file";
const isEditTool = (name: string) => name === "edit_file" || name === "replace_file_content" || name === "multi_replace_file_content";

function gitMessageGuard(command: string, refs: readonly string[]): string | undefined {
  for (const segment of commandSegments(command)) {
    const text = [...segment.words.map(word => word.value), ...segment.bodies].join("\n");
    if (/\bgit(?:\s+[^;&|]*)?\s+(?:commit|merge|tag|notes)\b/i.test(text)) {
      const guard = refGuard(text, refs);
      if (guard) return guard;
    }
  }
  return undefined;
}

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
    return { decision: "ask", overwrite: { [key]: values.map(value => {
      const task = matchingTaskValue(state, value).task;
      if (!task) return value;
      const promptKey = Object.prototype.hasOwnProperty.call(value, "Prompt") ? "Prompt" : "prompt";
      return { ...value, [promptKey]: `${String(value[promptKey] ?? "")}${suffixFor(task)}` };
    }) } };
  }
  const task = bindings[0].task!;
  const key = Object.prototype.hasOwnProperty.call(args, "Prompt") ? "Prompt" : "prompt";
  return { decision: "ask", overwrite: { [key]: `${String(args[key] ?? "")}${suffixFor(task)}` } };
}

export function handle(event: HookEvent): HookResult {
  const ask = (): HookResult => ({ decision: "ask" });
  const id = String(event.conversationId || "default");
  const state = load(id);
  const cwd = typeof event.cwd === "string" ? event.cwd : Array.isArray(event.workspacePaths) && typeof event.workspacePaths[0] === "string" ? event.workspacePaths[0] : process.cwd();
  const name = String(event.toolCall?.name ?? "");
  if (event.hookEventName === "PreToolUse" && name === "run_command") {
    const command = commandText(event);
    const refs = [...new Set([...Object.values(state.refs), ...sharedRefs()])];
    const shell = kataShell({ basename: file => path.basename(file), executable: process.env.KATA_EXECUTABLE || "kata", vars: [] });
    const transcriptOverride = [...command.matchAll(/\b(KATA_TRANSCRIPT_AGENT|KATA_TRANSCRIPT_SESSION_ID)=([^\s;&|]+)/gi)]
      .some(match => match[1].toUpperCase() === "KATA_TRANSCRIPT_AGENT" ? match[2].replace(/^['\"]|['\"]$/g, "") !== "antigravity" : match[2].replace(/^['\"]|['\"]$/g, "") !== id);
    const identityOverride = /\bkata\b/i.test(command) && (transcriptOverride || /\bKATA_(?:AUTHOR|TEAMMATE|ACTOR|USER|INBOX_USER|SESSION_ID)=/i.test(command) || /\bkata\b[\s\S]*--(?:as|teammate)(?:=|\s)/i.test(command));
    if (identityOverride) return { decision: "deny", reason: "Kata identity and transcript overrides are controlled by the Antigravity hook." };
    const guard = gitMessageGuard(command, refs);
    if (guard) return { decision: "deny", reason: guard };
    const transcript = { env: { get: (name: string) => process.env[name] }, agent: "antigravity", id };
    const routed = shell.withTranscript(command, transcript)
      .replaceAll("env KATA_TRANSCRIPT_AGENT='antigravity'", "KATA_TRANSCRIPT_AGENT=antigravity")
      .replaceAll("KATA_TRANSCRIPT_AGENT='antigravity'", "KATA_TRANSCRIPT_AGENT=antigravity");
    if (routed === command) return ask();
    const key = typeof event.toolCall?.args?.CommandLine === "string" ? "CommandLine" : "command";
    return { decision: "ask", overwrite: { [key]: routed } };
  }

  if (event.hookEventName === "PreToolUse" && name === "invoke_subagent") {
    const result = bindDelegate(state, event);
    save(id, state);
    return Object.keys(result).length ? result : ask();
  }

  const file = taskFile(event);
  const write = writeContent(event);
  if (event.hookEventName === "PreToolUse" && !file && write.file && inWorkspace(event, write.file) && write.text) {
    const guard = refGuard(write.text, [...new Set([...Object.values(state.refs), ...sharedRefs()])]);
    if (guard) return { decision: "deny", reason: guard };
  }

  if (file && (isWriteTool(name) || isEditTool(name))) {
    if (event.hookEventName === "PostToolUse") {
      const writeSucceeded = !event.error;
      if (writeSucceeded && (state.pending || state.retry)) {
        const pending = state.pending;
        if (pending) {
          const createError = createPendingTasks(pending, cwd, id, state.settled);
          if (createError) {
            save(id, state);
            return { decision: "deny", reason: createError };
          }
        }
        const retry: SideEffectRetry = {
          reopen: [...(state.retry?.reopen ?? []), ...(pending?.reopen ?? [])],
          settle: [...(state.retry?.settle ?? []), ...(state.retry?.created ?? []), ...(pending?.settle ?? []), ...(pending?.created ?? [])],
          created: [],
        };
        if (pending) {
          state.tasks = pending.tasks;
          state.refs = pending.refs;
          state.adopted = pending.adopted;
          delete state.pending;
        }
        const activeRefs = new Set(state.tasks.flatMap(item => item.ref ? [item.ref] : []));
        retry.settle = retry.settle.filter(ref => !activeRefs.has(ref));
        state.retry = retry;
        save(id, state);
        for (const ref of [...retry.reopen]) {
          const result = ensureOpenRef(ref, cwd, true);
          if (result.error) {
            save(id, state);
            return { decision: "deny", reason: `Kata could not reopen ${ref}: ${result.error}` };
          }
          delete state.settled?.[ref];
          retry.reopen.shift();
          save(id, state);
        }
        for (const ref of [...retry.settle]) {
          const result = settleRemoved(ref, cwd);
          if (result.error) {
            save(id, state);
            return { decision: "deny", reason: `Kata could not settle removed task ${ref}: ${result.error}` };
          }
          if (result.closed) {
            state.settled ??= {};
            state.settled[ref] = "wontfix";
          }
          retry.settle.shift();
          save(id, state);
        }
        delete state.retry;
        save(id, state);
      }
      if (event.error && state.pending?.created?.length) {
        state.retry ??= { reopen: [], settle: [], created: [] };
        state.retry.created.push(...state.pending.created);
      }
      delete state.pending;
      save(id, state);
      return ask();
    }
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (event.hookEventName === "PreToolUse" && isEditTool(name) && !editPayloadRecognized(event.toolCall?.args || {})) {
      return { decision: "deny", reason: "Antigravity edit payload could not be interpreted for task.md." };
    }
    if (event.hookEventName === "PreToolUse" && isEditTool(name) && ambiguousEditTarget(current, event.toolCall?.args || {})) {
      return { decision: "deny", reason: "Antigravity edit target occurs more than once in task.md. Scope the edit to a line range." };
    }
    let proposed: string;
    try {
      proposed = applyEdit(current, event.toolCall?.args || {});
    } catch {
      return { decision: "deny", reason: "Antigravity edit target was not found in task.md or its ranges overlap." };
    }
    const result = mirror(state, proposed, cwd, id, false);
    if (event.hookEventName === "PreToolUse") {
      if (result.createdRefs?.length) {
        state.retry ??= { reopen: [], settle: [], created: [] };
        state.retry.created.push(...result.createdRefs);
      }
      if (result.next) {
        if (state.pending?.created?.length) {
          state.retry ??= { reopen: [], settle: [], created: [] };
          const nextRefs = new Set(result.next.tasks.flatMap(item => item.ref ? [item.ref] : []));
          state.retry.created.push(...state.pending.created.filter(ref => !nextRefs.has(ref)));
        }
        state.pending = result.next;
      }
      save(id, state);
      const { next: _next, createdRefs: _createdRefs, ...publicResult } = result;
      return Object.keys(publicResult).length ? publicResult : ask();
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
    return ask();
  }

  if (event.hookEventName === "PostToolUse" && name === "invoke_subagent") {
    const callId = typeof event.toolCall?.id === "string" ? event.toolCall.id : undefined;
    const keys = callId ? Object.keys(state.children).filter(key => key === callId || key.startsWith(`${callId}:`)) : [];
    if (event.error) for (const key of keys) delete state.children[key];
    save(id, state);
    return ask();
  }

  if (event.hookEventName === "Stop") {
    const canceled = String(event.terminationReason ?? "").toUpperCase() === "USER_CANCELED";
    if (!canceled && !event.continuationActive && event.fullyIdle !== false) {
      for (const child of Object.values(state.children)) if (child.status === "assigned") child.status = "done";
      save(id, state);
    }
    if (!canceled && !event.continuationActive && event.fullyIdle !== false && state.tasks.some(item => item.status === "open" || item.status === "working")) {
      return { decision: "continue", reason: "The Kata plan still has open tasks. Continue until each is closed with evidence, then mark task.md items [x]." };
    }
  }
  return ask();
}

const realPath = (value: string) => { try { return realpathSync(value); } catch { return path.resolve(value); } };
if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    try { process.stdout.write(JSON.stringify(handle(JSON.parse(input)))); }
    catch { process.stdout.write(JSON.stringify({ decision: "ask" })); }
  });
}
