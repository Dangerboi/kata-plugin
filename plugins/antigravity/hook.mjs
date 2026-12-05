// hook.ts
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// core/refs.ts
var ID_CHAR = "[0-9a-hjkmnp-tv-z]";
var QUALIFIED_REF = `(?<![\\w./#-])[A-Za-z0-9_][\\w.-]*#${ID_CHAR}{4,26}(?![\\w-])`;
var QUALIFIED_REF_ONLY = new RegExp(`^${QUALIFIED_REF}$`, "i");
var SHORT_ID_ONLY = new RegExp(`^${ID_CHAR}{4,26}$`, "i");
var FULL_ID_REF = new RegExp(`(?:^|#)${ID_CHAR}{26}$`, "i");
var shortIdOf = (ref) => ref.slice(ref.lastIndexOf("#") + 1);
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var wholeRef = (id, flags) => new RegExp(`(?<![\\w./#-])${escapeRegExp(id)}(?![\\w-])`, flags);

// core/sha256.ts
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);

// core/model.ts
var OPEN = new Set(["pending", "in_progress", "blocked"]);
var WORKING = new Set(["in_progress", "blocked"]);
var NO_PROOF_REASONS = new Set(["wontfix", "duplicate", "superseded"]);
var PROOF_MIN = 40;
var LEAVE_OPEN = "leave the Kata issue open";
var PHRASE = escapeRegExp(LEAVE_OPEN).replace("issue", "issues?").replace(/ /g, "\\s+");
var SOFT = "[ \\t*_~`\"'“”‘’«»(\\[{<]+";
var HARD = "[ \\t*_~`\"'“”‘’«»(\\[{<,:\\-–—]+";
var NEGATION = `(?:\\b\\w*n['’]t|\\bnot|\\bnever|\\bcannot)(?:(?:${HARD}ever[)\\]}>]*)?(?:${SOFT}to)?|${SOFT}to${SOFT}ever[)\\]}>]*)${SOFT}`;
var LEAVE_OPEN_ASKED = new RegExp(`(?<!${NEGATION})${PHRASE}`, "i");
var LEAVE_OPEN_REFUSED = new RegExp(`(?<=${NEGATION})${PHRASE}`, "i");
var handBackAttention = (name, exited) => `Subagent ${name} ${exited} without closing its issue; review its report and verification.`;
var handBackNotice = (name, exited, ref) => `Subagent ${name} ${exited} without closing ${ref}; review it, then close or reassign it.`;
var sentenceMatcher = (build) => {
  const text = escapeRegExp(build("\x01n", "\x01e", "\x01r"));
  return new RegExp(`^${text.replace("\x01n", "(.+)").replace("\x01e", "\\w+").replace("\x01r", "\\S+")}$`);
};
var HAND_BACK_ATTENTION = sentenceMatcher(handBackAttention);
var HAND_BACK_NOTICE = sentenceMatcher(handBackNotice);
var EVIDENCE = [
  { kind: "commit", field: "sha", flag: "--commit", hint: "<sha>" },
  { kind: "test", field: "command", flag: "--test", hint: "<cmd>" },
  { kind: "pr", field: "url", flag: "--pr", hint: "<url>", note: "a merged PR only" },
  { kind: "reviewed-paths", field: "paths", flag: "--reviewed", hint: "<path>" },
  { kind: "external", field: "account", hint: "<where the work was done>" },
  { kind: "no-change-audit", field: "rationale" },
  { kind: "duplicate-of", field: "issue_ref" },
  { kind: "superseded-by", field: "issue_ref" }
];

// core/limits.ts
var OMP_HANDLER_BUDGET_MS = 30000;
var DELEGATE_PROMPT_MS = 3000;
var LIMITS = {
  boundMs: 250,
  shutdownMs: 1e4,
  switchAuditStartMs: 2000,
  switchAuditMs: 25000,
  delegateShutdownMs: 3000,
  delegatePromptMs: DELEGATE_PROMPT_MS,
  contractReadMs: 1000,
  contractFetchMs: 1e4,
  delegateBindMs: OMP_HANDLER_BUDGET_MS - DELEGATE_PROMPT_MS - 3000,
  turnSettleMs: 15000,
  agentSettleMs: 1000,
  attentionStartMs: 1e4,
  attentionStartHookMs: 3000,
  attentionEndHookMs: 1500,
  daemonLocateMs: 1500,
  httpWaitCapMs: 1e4,
  claimDropMarginMs: 15000,
  todoGuardMs: 1e4,
  todoApplyMs: 9000,
  refGuardMs: 2000,
  messageFileBytes: 1 << 20,
  parentReadMs: 3000,
  probeMs: 15000,
  gitUserMs: 1000,
  agentHookMs: 3000,
  inboxPollMs: 15000,
  followedInboxPollMs: 120000,
  toldNoticeKeys: 200,
  replyLookups: 8,
  verdictLookups: 8,
  verdictPage: 500,
  verdictAttempts: 3,
  verdictRetries: 3,
  maxReminders: 3,
  kataCallMs: 120000,
  versionProbeMs: 3000,
  projectCreateMs: 20000,
  retryMs: 60000,
  retryMaxMs: 15 * 60000,
  streamBackoffMinMs: 1000,
  streamBackoffMaxMs: 30000,
  streamHealthyMs: 30000,
  ticketSearchMs: 400,
  ticketStaleMs: 30000,
  ticketRetryMs: 5000,
  ticketListMs: 5000,
  agentsviewLabelMs: 5000,
  parkedPrSweepMs: 60000,
  parkedPrViewMs: 1e4,
  parkedPrMax: 10,
  seenItemsMax: 100,
  seenShown: 3,
  seenTextMax: 160,
  appliedListsKept: 16,
  retimeMs: 5000,
  retimeMinS: 60,
  retimeMaxS: 24 * 60 * 60
};

// core/platform.ts
var TRANSCRIPT_ENV = ["KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_CLOSE_TRANSCRIPT_ENABLED"];
var [AGENT, SESSION, ENABLED] = TRANSCRIPT_ENV;

// core/kata-cli.ts
var MINIMUM = [0, 24, 0];
var MINIMUM_VERSION = MINIMUM.join(".");
var READS = new Set(["show", "list", "status", "version", "agent-contract-hook", "inbox", "events", "audit"]);
var writes = globalThis[Symbol.for("kata.plugin.writes")] ??= { count: 0 };

// core/shell-lex.ts
var FD_TEXT = String.raw`\d+|\{[A-Za-z_]\w*\}`;
var FD = new RegExp(`^(?:${FD_TEXT})$`);
var REDIRECT_PARTS = new RegExp(`^(${FD_TEXT})?([<>][<>|&]*)([^]*)$`);
var RESERVED = new Set(["if", "then", "elif", "do", "else", "while", "until", "!", "{"]);
var PREFIXES = new Set(["command", "env", "time", "nohup", "exec", "timeout"]);
var KEYWORD_MAX = Math.max(...[...RESERVED, ...PREFIXES, "/usr/bin/env"].map((word) => word.length));
var PREFIX_VALUES = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "--env0-from"]),
  exec: new Set(["-a"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"])
};

// core/inbox.ts
var encoder = new TextEncoder;
var INBOX_BUDGET = 8 * 1024;
var projectHeads = new Map;
var workspaceProjects = new Map;

// core/wording.ts
var EVIDENCE_FORMS = EVIDENCE.filter((e) => e.hint).map((e) => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
var TEST_FLAG = "--test '<command>'";
var CLOSE_EVIDENCE_FLAGS = (() => {
  const others = EVIDENCE.filter((e) => e.flag && e.kind !== "test");
  const flags = [...others.filter((e) => !e.note), ...others.filter((e) => e.note)].map((e) => e.note ? `${e.flag} for ${e.note}` : e.flag);
  return `${TEST_FLAG} (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
})();
var TODO_WORDING = {
  tool: "todo",
  refresh: "Use todo op=view to refresh.",
  plan: "Use todo op=init.",
  planFirst: "Call todo op=init first.",
  leftOut: "To replace them, call init again with replace: true.",
  retryTakeover: "repeat the call with takeover: true",
  takeOverFirst: "todo start with takeover: true",
  feedsClaims: true,
  planUnder: (ticket) => `todo init with ref ${ticket}`,
  bind: (ref) => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${ref}\``
};
var NATIVE_WORDING = {
  ...TODO_WORDING,
  leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
  retryTakeover: "ask the user to run /todo takeover with the task's text",
  takeOverFirst: "ask the user to run /todo takeover with the task's text",
  planUnder: (ticket) => `create each one with kata create --parent ${ticket}`,
  list: "omp's todo list",
  bind: (ref) => `the bare \`kata claim ${ref}\` or the user's \`/todo ref ${ref}\``
};
var RULES = {
  summary: "Track multi-step work as a todo list stored in Kata.",
  evidence: `${EVIDENCE_FORMS}, docbank:<node-id|/absolute/path> (Docbank file)`,
  proof: `a \`message\` of ${PROOF_MIN}+ characters: what changed and how it was verified`,
  hold: (hold) => `Unverified work, an open PR, or a wait on someone or something: ${hold}.`,
  parent: (named) => `${named} the Kata issue the plan serves (search for it first). KATA_REF, if set, wins; else the session's parent or a new one.`,
  contract: (item, by = "The tool creates, claims and closes its issues", never = "`kata create`, `kata claim` or `kata close`", quickstart = true) => `${by}: never run ${never} for ${item}, despite the Kata contract. Everything else in Kata follows the contract${quickstart ? "; with none in your prompt, read it with `kata quickstart --format contract`" : ""}.`,
  ticketItem: (last) => `Ticket item: always start it with \`<project>#<short_id>: <action>\`; a bare id is plain text. ${last} on a ticket's last open item closes the ticket.`,
  delegate: (host) => `Delegate: put the work in the ${host.list} and name its item in ${host.where} by its exact ${host.title} in quotes or its ref, else the ${host.agent} is untracked. A bound ${host.agent} closes its own issue unless ${host.where} says "${LEAVE_OPEN}".`,
  refusal: "A refusal says what to do next: follow it.",
  openPr: (hold) => `An unmerged PR is not evidence: ${hold}; run \`kata meta set <ref> work.pr_url <url>\` yourself.`,
  openPrBlock: (hold) => `A PR that is not merged yet is not evidence: ${hold}, with \`evidence: ["pr:<url>"]\`; the plugin records it and closes the task once a resumed session finds the PR merged.`,
  takeover: (repeat, how = " with `takeover: true`") => `If that session crashed or was killed (or the user says so), ${repeat}${how}; never take over work another session may still be doing.`,
  ticketClose: "once its work is reviewed and merged into the base branch"
};
var OPEN_PR_BLOCK = RULES.openPrBlock("block the task instead of marking it done");
var TODO_PARAMS = {
  list: "phases for init",
  task: "verbatim task content or Kata ref",
  items: "tasks for flat init or append",
  reason: "blocker note for block",
  ref: "existing Kata issue the plan serves (init)",
  replace: "init: replace a plan that still has open tasks (they close as wontfix)",
  takeover: "start/done/drop/rm/block/unblock: take over tasks a crashed or killed session started",
  message: "done: the proof; drop/rm: reason; init without ref: title for the automatic parent",
  body: "init without ref: body for the automatic parent; append of one item: body for that task",
  evidence: `required for done: ${RULES.evidence}. ${OPEN_PR_BLOCK}`
};
var DESCRIPTION = `${RULES.summary} Name a task by its text or ref, no generated IDs; lost it: view. init and done start the next pending plain task.
Init before work with 3+ steps or several requests, and ${RULES.parent("pass `ref` for")}
- done closes the task's issue. It needs \`evidence\` (${RULES.evidence}) and ${RULES.proof}. ${RULES.hold("block with a reason; none if delegated")}
- drop/rm close the issue as wontfix (ticket item: a comment only).
- ${RULES.contract("a plan item")}
- ${RULES.ticketItem("done")}
- ${RULES.delegate({ list: "plan", where: "the delegate's task text", title: "title", agent: "delegate" })}
${RULES.refusal}`;

// core/delegates.ts
function namesTitle(text, title) {
  const phrase = escapeRegExp(title.trim());
  if (text.trim().toLowerCase() === title.trim().toLowerCase())
    return true;
  if (new RegExp(`["'\`“‘]\\s*${phrase}\\s*["'\`”’]`, "i").test(text))
    return true;
  return title.trim().split(/\s+/).length >= 3 && new RegExp(`(?<![\\w])${phrase}(?![\\w])`, "i").test(text);
}
function namedTasks(tasks, text, parent) {
  const titled = (title) => namesTitle(text, title);
  const cited = (ref) => wholeRef(ref).test(text);
  const named = tasks.filter((t) => OPEN.has(t.status) && (titled(t.content) || cited(t.ref) || !!t.ticket && t.ticket !== parent && cited(t.ticket) || new RegExp(`(?:\\b(?:issue|kata|ref|task)\\b\\s*[:=]?\\s*|(?<![\\w.-])#)${escapeRegExp(shortIdOf(t.ref))}(?![\\w-])`, "i").test(text)));
  const byTitle = named.filter((t) => titled(t.content));
  return named.filter((t) => !byTitle.some((other) => other !== t && other.content.length > t.content.length && other.content.toLowerCase().includes(t.content.toLowerCase())));
}
var TEAMMATE_LENGTH = 64;
var TEAMMATE = new RegExp(`^[a-z0-9][a-z0-9._-]{0,${TEAMMATE_LENGTH - 1}}$`);
var FINAL = new Set(["handed-back", "settled", "recorded"]);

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
  const whole = argString(args, "content", "Content", "CodeContent");
  if (whole !== undefined)
    return whole;
  const replacementEntries = args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  if (Array.isArray(replacementEntries)) {
    return replacementEntries.reduce((text, entry) => {
      const target = argString(entry, "Target", "target", "TargetContent") ?? "";
      const replacement = argString(entry, "Replacement", "replacement", "ReplacementContent") ?? "";
      return target ? args.AllowMultiple === true ? text.replaceAll(target, replacement) : text.replace(target, () => replacement) : text;
    }, current);
  }
  if (Array.isArray(args.TargetContent) && Array.isArray(args.ReplacementContent)) {
    return args.TargetContent.reduce((text, target, index) => {
      const replacement = args.ReplacementContent[index];
      return typeof target === "string" && typeof replacement === "string" ? args.AllowMultiple === true ? text.replaceAll(target, replacement) : text.replace(target, () => replacement) : text;
    }, current);
  }
  const target = argString(args, "Target", "target", "TargetContent") ?? "";
  const replacement = argString(args, "Replacement", "replacement", "ReplacementContent") ?? "";
  return target ? args.AllowMultiple === true ? current.replaceAll(target, replacement) : current.replace(target, () => replacement) : current;
}
var escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var token = (value) => new RegExp(`(?<![\\w./#-])${escaped(value)}(?![\\w-])`, "i");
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
    return { error: `Kata ref ${ref} could not be read before opening the task.` };
  if (status !== "closed" || !allowReopen)
    return { status };
  const reopened = kata(["reopen", ref, "--json"], cwd);
  return reopened.code === 0 ? { status: "open" } : { error: reopened.stderr.trim() || `kata reopen exited with status ${reopened.code}`, status };
}
function createIssue(item, cwd, conversationId, fresh = false) {
  const key = `antigravity:${conversationId}:${item.content}${fresh ? `:fresh:${Date.now()}:${Math.random().toString(36).slice(2)}` : ""}`;
  const result = kata(["create", "--json", "--force-new", "--priority", "none", "--body", "Antigravity task", "--idempotency-key", key, "--", item.content], cwd);
  if (result.code !== 0)
    return { error: result.stderr.trim() || `kata create exited with status ${result.code}` };
  const ref = issueRef(result.stdout);
  let replayed = false;
  let status;
  try {
    const parsed = JSON.parse(result.stdout);
    replayed = Boolean(parsed.original_event);
    if (typeof parsed.issue?.status === "string")
      status = parsed.issue.status.toLowerCase();
  } catch {}
  return ref ? { ref, replayed, status } : { error: "Kata create returned no issue ref." };
}
function closeGuard(ref, cwd) {
  if (!ref)
    return "A completed task must have a verified Kata ref before it can be marked [x].";
  const view = kata(["show", ref, "--json"], cwd);
  let status;
  let closedReason;
  try {
    const parsed = JSON.parse(view.stdout);
    if (typeof parsed.issue?.status === "string")
      status = parsed.issue.status.toLowerCase();
    if (typeof parsed.issue?.closed_reason === "string")
      closedReason = parsed.issue.closed_reason.toLowerCase();
  } catch {}
  if (view.code !== 0 || status !== "closed" || NO_PROOF_REASONS.has(closedReason ?? "")) {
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
    let createdNow = false;
    if (!item.ref && item.status !== "done") {
      createdNow = true;
      let created = createIssue(item, cwd, conversationId);
      if (created.error)
        return { decision: "deny", reason: `Kata could not mirror '${item.content}': ${created.error}` };
      if (created.replayed && !state.settled?.[created.ref]) {
        let replayStatus = created.status;
        if (!replayStatus) {
          const checked = ensureOpenRef(created.ref, cwd, false);
          if (checked.error)
            return { decision: "deny", reason: `Kata could not read replayed ref ${created.ref} for '${item.content}': ${checked.error}` };
          replayStatus = checked.status;
        }
        if (replayStatus === "closed") {
          const fresh = createIssue(item, cwd, conversationId, true);
          if (fresh.error)
            return { decision: "deny", reason: `Kata could not create a fresh issue for '${item.content}': ${fresh.error}` };
          if (fresh.replayed)
            return { decision: "deny", reason: `Kata replayed closed ref ${created.ref} and could not create a fresh issue for '${item.content}'.` };
          created = fresh;
        }
      }
      item.ref = created.ref;
    }
    if (item.ref && item.status !== "done") {
      const hookSettled = Boolean(state.settled?.[item.ref]);
      if (hookSettled) {
        const result = ensureOpenRef(item.ref, cwd, hookSettled);
        if (result.error)
          return { decision: "deny", reason: `Kata could not reopen ${item.ref} for '${item.content}': ${result.error}` };
      }
      if (hookSettled)
        delete state.settled?.[item.ref];
    }
    if (item.status === "done" && old?.status !== "done") {}
  }
  for (const old of prior) {
    if (!old.ref || old.status === "done" || adoptedRefs[old.ref] || next.some((item) => item.content === old.content || item.ref === old.ref))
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
  const writeTool = ["write_file", "write_to_file"].includes(String(event.toolCall?.name));
  const entries = args.Replacements ?? args.replacements ?? args.ReplacementContents ?? args.ReplacementChunks;
  const replacements = Array.isArray(entries) ? entries.map((entry) => argString(entry, "Replacement", "replacement", "ReplacementContent", "newText", "new_string") ?? "").join(`
`) : undefined;
  const parallel = Array.isArray(args.ReplacementContent) ? args.ReplacementContent.filter((value) => typeof value === "string").join(`
`) : undefined;
  return {
    file: argString(args, "Path", "path", "file_path", "TargetFile", "target"),
    text: writeTool ? argString(args, "content", "Content", "CodeContent") : replacements ?? parallel ?? argString(args, "Replacement", "replacement", "ReplacementContent", "newText", "new_string")
  };
}
var isWriteTool = (name) => name === "write_file" || name === "write_to_file";
var isEditTool = (name) => name === "edit_file" || name === "replace_file_content" || name === "multi_replace_file_content";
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
  const tasks = state.tasks.map((item, index) => ({
    ref: item.ref ?? `antigravity#${index.toString(36).padStart(4, "0")}`,
    content: item.content,
    phase: item.phase,
    status: item.status === "open" ? "pending" : item.status === "working" ? "in_progress" : item.status === "blocked" ? "blocked" : "completed"
  }));
  for (const text of prompts) {
    const found = [...new Set([
      ...namedTasks(tasks, text)
    ])].filter((task) => task.status === "pending" || task.status === "in_progress");
    if (found.length > 1)
      return { ambiguous: found.map((task) => state.tasks[tasks.indexOf(task)]) };
    if (found.length === 1)
      return { task: state.tasks[tasks.indexOf(found[0])] };
  }
  return {};
}
function bindDelegate(state, event) {
  const args = event.toolCall?.args ?? {};
  const { values, array } = delegateArgs(args);
  const callId = event.toolCall?.id;
  if (typeof callId !== "string")
    return {};
  const matches = values.map((value, index) => ({ value, match: matchingTaskValue(state, value), key: array ? `${callId}:${index}` : callId }));
  const ambiguous = matches.find((binding) => binding.match.ambiguous?.length);
  if (ambiguous) {
    const names = ambiguous.match.ambiguous.map((task) => `"${task.content}"`).join(", ");
    return { decision: "deny", reason: `Subagent prompt names more than one Kata task (${names}). Name one task per subagent and split the work across tasks.` };
  }
  const bindings = matches.map((binding) => ({ ...binding, task: binding.match.task })).filter((binding) => binding.task);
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
      const task = matchingTaskValue(state, value).task;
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
    const segments = command.split(/[;&|\n]+/);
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
    if (!canceled && !event.continuationActive && event.fullyIdle !== false) {
      for (const child of Object.values(state.children))
        if (child.status === "assigned")
          child.status = "done";
      save(id, state);
    }
    const childOpen = Object.values(state.children).some((child) => child.status === "assigned");
    if (!canceled && !event.continuationActive && event.fullyIdle !== false && (childOpen || state.tasks.some((item) => item.status === "open" || item.status === "working"))) {
      return { decision: "continue", reason: childOpen ? "A Kata subagent assignment is still active. Continue until it reports back." : "The Kata plan still has open tasks. Continue until each is closed with evidence, then mark task.md items [x]." };
    }
  }
  return {};
}
function injectKataEnv(command, id) {
  const env = `KATA_TRANSCRIPT_AGENT=antigravity KATA_TRANSCRIPT_SESSION_ID=${shellQuote(id)}`;
  return command.replace(/(^|[;&|\n]\s*)(kata(?:\s+--teammate\s+'[^']*')?\s+close\b)/gim, `$1${env} $2`);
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
