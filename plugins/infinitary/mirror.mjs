// src/main.ts
import { setTimeout as delay } from "node:timers/promises";

// ../../core/limits.ts
var OMP_HANDLER_BUDGET_MS = 30000;
var DELEGATE_PROMPT_MS = 3000;
var REF_GUARD_MS = 2000;
var FILE_HOOK_MS = { antigravity: 20000, codex: 8000, codexEnd: 2500 };
var FILE_HOOK_SETTLE_MS = 1e4;
var LIMITS = {
  boundMs: 250,
  pinWaitMs: 2500,
  savedClaimTries: 3,
  savedClaimMinMs: 500,
  savedKeepMinMs: 1500,
  fileHookAntigravityMs: FILE_HOOK_MS.antigravity,
  fileHookCodexMs: FILE_HOOK_MS.codex,
  fileHookCodexEndMs: FILE_HOOK_MS.codexEnd,
  fileLockMaxAgeMs: Math.max(...Object.values(FILE_HOOK_MS)) + FILE_HOOK_SETTLE_MS,
  fileStartWaitAntigravityMs: 2000,
  fileStartWaitCodexMs: 1500,
  fileStartWaitHermesMs: 2000,
  shutdownMs: 1e4,
  cleanupMs: 15000,
  hubRetryMs: 15000,
  hubRetryMaxMs: 300000,
  switchAuditStartMs: 2000,
  switchAuditMs: 25000,
  delegateShutdownMs: 3000,
  delegatePromptMs: DELEGATE_PROMPT_MS,
  contractReadMs: 1000,
  contractFetchMs: 1e4,
  delegateBindMs: OMP_HANDLER_BUDGET_MS - DELEGATE_PROMPT_MS - 3000,
  turnSettleMs: 15000,
  sessionReadyMs: 5000,
  planReadyMs: 1e4,
  agentSettleMs: 1000,
  attentionStartMs: 1e4,
  attentionStartHookMs: 3000,
  attentionEndHookMs: 1500,
  daemonLocateMs: 1500,
  whoamiMs: 1500,
  deriveRetryMs: 60000,
  httpWaitCapMs: 1e4,
  claimDropMarginMs: 15000,
  todoGuardMs: 1e4,
  todoApplyMs: 9000,
  refGuardMs: REF_GUARD_MS,
  workerRefsMs: REF_GUARD_MS / 2,
  workerRecordMs: 3000,
  workerAnswerMs: 30000,
  messageFileBytes: 1 << 20,
  parentReadMs: 3000,
  probeMs: 15000,
  gitUserMs: 1000,
  agentHookMs: 3000,
  tuiCheckMs: 30000,
  tuiStatusMs: 25000,
  tuiInstallMs: 25000,
  tuiRetryMs: 250,
  resumeWaitMs: 1e4,
  resubscribeMs: 1000,
  inboxPollMs: 15000,
  followedInboxPollMs: 120000,
  toldNoticeKeys: 200,
  attentionMessage: 400,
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
  ownReplyMs: 30 * 60000,
  mcpRefusalMs: 10 * 60000,
  agentsviewLabelMs: 5000,
  parkedPrSweepMs: 60000,
  parkedPrViewMs: 1e4,
  parkedPrMax: 10,
  reportChars: 160000,
  workflowItemsPerRun: 250,
  timerMarginMs: 100,
  seenItemsMax: 100,
  seenShown: 3,
  seenTextMax: 160,
  ranMax: 200,
  ranPathsMax: 100,
  ranTextMax: 400,
  ranActorsMax: 64,
  appliedListsKept: 16,
  cardsKept: 40,
  retimeMs: 5000,
  claimMs: 18000,
  retimeMinS: 60,
  retimeMaxS: 24 * 60 * 60
};

// ../../core/platform.ts
var messageOf = (error) => error?.message ?? String(error);
var TRANSCRIPT_ENV = ["KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_CLOSE_TRANSCRIPT_ENABLED"];
var [AGENT, SESSION, ENABLED] = TRANSCRIPT_ENV;

// ../../core/refs.ts
var ID_CHAR = "[0-9a-hjkmnp-tv-z]";
var LETTERS = "\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Armenian}\\p{Script=Georgian}\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Hangul}\\p{N}_";
var NOT_BEFORE = `(?<![${LETTERS}./#-]\\p{M}{0,8})`;
var NOT_AFTER = `(?![${LETTERS}\\p{M}-])`;
var QUALIFIED_REF = `${NOT_BEFORE}[${LETTERS}]\\p{M}{0,8}(?:[${LETTERS}]\\p{M}{0,8}|[.-])*#${ID_CHAR}{4,26}${NOT_AFTER}`;
var QUALIFIED_REF_ONLY = new RegExp(`^${QUALIFIED_REF}$`, "iu");
var SHORT_ID_ONLY = new RegExp(`^${ID_CHAR}{4,26}$`, "i");
var FULL_ID_REF = new RegExp(`(?:^|#)${ID_CHAR}{26}$`, "i");
var projectOf = (ref) => ref.split("#")[0];
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ../../core/kata-cli.ts
class KataError extends Error {
  info;
  constructor(message, info) {
    super(message);
    this.info = info;
  }
  get code() {
    return this.info.code;
  }
  get unusable() {
    return Boolean(this.info.notRun || this.info.killed || this.info.code === "daemon_unavailable" || this.info.exit === 7);
  }
}

class KataAbandoned extends KataError {
  constructor(message = "kata call not started: the host's cleanup deadline has passed") {
    super(message, { exit: -1, code: "abandoned", notRun: true });
  }
}

class KataFrozen extends KataAbandoned {
  constructor() {
    super("kata write not started: the host has saved its state and is ending");
  }
}
var isUnusable = (error) => error instanceof KataError && error.unusable;
var isKataCode = (error, code) => error instanceof KataError && error.code === code;
var reasonOf = (error, max = 200) => messageOf(error).replace(/\s+/g, " ").trim().slice(0, max);
var MINIMUM = [0, 24, 0];
var INIT_NAMES_FROM = "0.27.0";
var MINIMUM_VERSION = MINIMUM.join(".");
var FIX_UPGRADE = "Upgrade Kata and retry.";
var FIX_INSTALL = "Install a versioned release (Homebrew, release archive or kata update), or check out a release tag in a clone and run make install.";
function meetsMinimum(version, minimum = MINIMUM_VERSION) {
  const release = version.replace(/^(v?\d+\.\d+\.\d+)-(?:\d+-g[0-9a-f]{4,}(?:-dirty)?|dirty)$/, "$1");
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(release);
  if (!match)
    return;
  const order = minimum.split(".").map(Number).map((least, i) => Number(match[i + 1]) - least).find((diff) => diff !== 0) ?? 0;
  return order > 0 || order === 0 && !match[4];
}
var READS = new Set(["show", "list", "status", "version", "agent-contract-hook", "inbox", "events", "audit", "whoami"]);
var isRead = (args) => READS.has(args[0]) || args[0] === "projects" && args[1] === "list" || args[0] === "agent-hook" && args[1] === "status";
var writes = globalThis[Symbol.for("kata.plugin.writes")] ??= { count: 0 };
var NO_JOB = {};
function createKata(env) {
  let registered;
  let frozen = false, refused = 0, started = 0;
  async function operation(from, fn) {
    if (from.reads?.open)
      return fn(from);
    const store = { open: true, seen: new Map };
    try {
      return await fn({ ...from, reads: store });
    } finally {
      store.open = false;
      store.seen.clear();
    }
  }
  function argv(args, cwd, workspace = true, bare = false) {
    const plain = args[0] === "agent-contract-hook" || args[0] === "version";
    const teammate = bare ? undefined : env.teammate();
    const at = args.indexOf("--"), end = at < 0 ? args.length : at;
    const flags = [...plain || args.slice(0, end).includes("--json") ? [] : ["--json"], ...teammate !== undefined && !plain ? ["--teammate", teammate] : [], ...workspace ? ["--workspace", env.path.resolve(cwd)] : []];
    return [...args.slice(0, end), ...flags, ...args.slice(end)];
  }
  async function invoke(job, input, cwd, { timeout = LIMITS.kataCallMs, workspace = true, env: childEnv, input: stdin, bare } = {}) {
    const args = argv(input, cwd, workspace, bare);
    if (!isRead(args)) {
      if (frozen) {
        refused++;
        throw new KataFrozen;
      }
      started++;
      writes.count++;
      try {
        return await call(job, args, cwd, timeout, childEnv, stdin);
      } finally {
        writes.count++;
      }
    }
    const store = args[0] === "show" ? job.reads : undefined;
    if (!store?.open)
      return call(job, args, cwd, timeout, childEnv, stdin);
    const key = args.join("\x00");
    const seen = store.seen.get(key);
    if (seen && seen.writes === writes.count)
      return seen.out;
    const out = call(job, args, cwd, timeout, childEnv, stdin);
    store.seen.set(key, { writes: writes.count, out });
    out.catch(() => {
      if (store.seen.get(key)?.out === out)
        store.seen.delete(key);
    });
    return out;
  }
  async function call(job, args, cwd, timeout, childEnv, input) {
    if (env.abandoned?.())
      throw new KataAbandoned;
    let result;
    try {
      result = await env.exec(env.executable, args, { cwd, timeout, ctx: job.ctx ?? env.ctx(), env: childEnv, ...input === undefined ? {} : { input } });
    } catch (error) {
      if (error?.code !== "ENOENT")
        throw error;
      throw new KataError(`kata ${args[0]} could not run: ${messageOf(error)}`, { exit: -1, notRun: true });
    }
    if (result.code !== 0 || result.killed) {
      const envelope = [result.stdout, result.stderr].map((text) => {
        try {
          return JSON.parse((text ?? "").trim().split(`
`).pop() ?? "").error;
        } catch {
          return;
        }
      }).find((e) => e && typeof e === "object");
      const detail = envelope?.message ?? (result.stderr || result.stdout || "").trim().split(`
`).slice(-3).join(" ");
      const notRun = !result.killed && !envelope && (!detail || /^spawn .*\b(ENOENT|EACCES|ENOTDIR)\b/.test(detail));
      if (envelope?.code === "project_not_initialized")
        registered = undefined;
      throw new KataError(`kata ${args[0]} ${result.killed ? `timed out after ${timeout}ms` : notRun ? "could not run" : "failed"}${detail ? `: ${detail}` : ""}`, { exit: result.code, code: envelope?.code, data: envelope?.data && typeof envelope.data === "object" ? envelope.data : undefined, killed: result.killed, notRun, detail: detail || undefined });
    }
    return result.stdout;
  }
  let compatible;
  let release;
  const minimum = env.minimum ?? MINIMUM_VERSION;
  async function run(job, args, cwd, options) {
    await (compatible ??= (async () => {
      let version, output = "";
      try {
        output = await invoke(job, ["version", "--json"], cwd, { timeout: LIMITS.versionProbeMs, workspace: false });
      } catch (error) {
        if (!(error instanceof KataError) || isUnusable(error))
          throw error;
      }
      try {
        const identity = JSON.parse(output);
        if (identity?.kata_api_version === 1)
          version = identity.version;
      } catch {}
      const meets = typeof version === "string" ? meetsMinimum(version, minimum) : undefined;
      release = { version: typeof version === "string" ? version : undefined, meets, minimum };
      if (meets === undefined) {
        throw new KataError(`kata-plugin requires Kata >=${minimum}, but this Kata reports version ${JSON.stringify(version ?? "unknown")}, which does not prove its release. ${FIX_INSTALL}`, { exit: 1, code: "unsupported_version" });
      }
      if (!meets) {
        throw new KataError(`kata-plugin requires Kata >=${minimum} (found ${version}). ${FIX_UPGRADE}`, { exit: 1, code: "unsupported_version" });
      }
    })().catch((error) => {
      compatible = undefined;
      throw error;
    }));
    return invoke(job, args, cwd, options);
  }
  const show = async (job, ref, cwd, options) => JSON.parse(await run(job, ["show", ref], cwd, options));
  function projects(job, cwd, fresh = false) {
    if (fresh || registered?.id !== env.session())
      registered = undefined;
    const entry = registered ??= {
      id: env.session(),
      list: run(job, ["projects", "list"], cwd).then((out) => JSON.parse(out).projects.map((p) => ({ id: p.id, name: p.name }))).catch((error) => {
        if (registered === entry)
          registered = undefined;
        throw error;
      })
    };
    return entry.list;
  }
  async function qualify(job, issue, cwd, ref) {
    const asked = ref?.includes("#") ? projectOf(ref) : undefined;
    const known = await projects(job, cwd);
    const stale = asked !== undefined && !known.some((p) => p.name === asked);
    const project = (stale ? undefined : known.find((p) => p.id === issue.project_id)) ?? (await projects(job, cwd, true)).find((p) => p.id === issue.project_id);
    if (!project)
      throw new Error("Kata issue project could not be pinned.");
    return `${project.name}#${issue.short_id}`;
  }
  return {
    argv,
    run,
    show,
    projects,
    qualify,
    release: () => release,
    minimum,
    operation,
    fresh: (job) => ({ ...job, reads: undefined }),
    freeze() {
      frozen = true;
    },
    refused: () => refused,
    started: () => started,
    projectNames: (job, cwd) => projects(job, cwd).then((list) => new Set(list.map((p) => p.name)), (error) => {
      env.debug(error);
      return new Set;
    }),
    pin: async (job, ref, cwd) => qualify(job, (await show(job, ref, cwd)).issue, cwd, ref),
    async initName(job, cwd, identity) {
      const version = release?.version;
      if (!version || !meetsMinimum(version, INIT_NAMES_FROM))
        return;
      const parts = identity.split("/");
      const candidates = [identity.split(/[/:]/).at(-1), ...parts.length > 2 ? [parts.slice(1).join("-")] : [], ...parts.length > 1 ? [parts.join("-")] : []];
      try {
        const held = await projects(job, cwd, true);
        for (const name of candidates) {
          if (!name.trim() || !/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]+$/u.test(name))
            return;
          const project = held.find((p) => p.name === name);
          if (!project)
            return name;
          const shown = JSON.parse(await run(job, ["projects", "show", String(project.id), "--json"], cwd, { timeout: LIMITS.projectCreateMs, workspace: false }));
          if (!Array.isArray(shown.aliases) || shown.aliases.length === 0)
            return name;
        }
      } catch (error) {
        env.debug(error);
      }
      return;
    },
    async createProject(job, name, cwd) {
      registered = undefined;
      await run(job, ["projects", "create", name], cwd, { timeout: LIMITS.projectCreateMs, workspace: false });
    }
  };
}

// src/mirror.ts
import { existsSync } from "node:fs";
import path2 from "node:path";

// ../../core/delegate-record.ts
var FINAL = new Set(["handed-back", "settled", "recorded"]);

// ../../core/delegate-text.ts
var LEAVE_OPEN = "leave the Kata issue open";
var PHRASE = escapeRegExp(LEAVE_OPEN).replace("issue", "issues?").replace(/ /g, "\\s+");
var SOFT = "[ \\t*_~`\"'“”‘’«»(\\[{<]+";
var HARD = "[ \\t*_~`\"'“”‘’«»(\\[{<,:\\-–—]+";
var NEGATION = `(?:\\b\\w*n['’]t|\\bnot|\\bnever|\\bcannot)(?:(?:${HARD}ever[)\\]}>]*)?(?:${SOFT}to)?|${SOFT}to${SOFT}ever[)\\]}>]*)${SOFT}`;
var LEAVE_OPEN_ASKED = new RegExp(`(?<!${NEGATION})${PHRASE}`, "i");
var LEAVE_OPEN_REFUSED = new RegExp(`(?<=${NEGATION})${PHRASE}`, "i");
var NAME_CAP = 200;
var handBackAttention = (name, exited) => `Subagent ${name.slice(0, NAME_CAP)} ${exited} without closing its issue; review its report and verification.`;
var handBackNotice = (name, exited, ref) => `Subagent ${name} ${exited} without closing ${ref}; review it, then close or reassign it.`;
var sentenceMatcher = (build) => {
  const text = escapeRegExp(build("\x01n", "\x01e", "\x01r"));
  return new RegExp(`^${text.replace("\x01n", "(.+)").replace("\x01e", "\\w+").replace("\x01r", "\\S+")}$`);
};
var HAND_BACK_ATTENTION = sentenceMatcher(handBackAttention);
var HAND_BACK_NOTICE = sentenceMatcher(handBackNotice);

// ../../core/sha256.ts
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
var rotr = (x, n) => x >>> n | x << 32 - n;
function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const padded = new Uint8Array(data.length + 9 + 63 >> 6 << 6);
  padded.set(data);
  padded[data.length] = 128;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(data.length / 536870912));
  view.setUint32(padded.length - 4, data.length << 3 >>> 0);
  const h = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225]);
  const w = new Uint32Array(64);
  for (let block = 0;block < padded.length; block += 64) {
    for (let i = 0;i < 16; i++)
      w[i] = view.getUint32(block + i * 4);
    for (let i = 16;i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ a >>> 3) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ b >>> 10) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0;i < 64; i++) {
      const t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + (e & f ^ ~e & g) + K[i] + w[i] | 0;
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + (a & b ^ a & c ^ b & c) | 0;
      hh = g;
      g = f;
      f = e;
      e = d + t1 | 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return Array.from(h, (word) => word.toString(16).padStart(8, "0")).join("");
}

// ../../core/model.ts
var NO_PROOF_REASONS = new Set(["wontfix", "duplicate", "superseded"]);
var PROOF_MIN = 40;
var squeeze = (text) => text.replace(/\s+/g, " ").trim();
function proofMessage(change) {
  const said = squeeze(change.message || "");
  if (said.length >= PROOF_MIN)
    return change.message;
  const cited = (change.evidence ?? []).filter((e) => e.trim()).map(squeeze);
  return cited.length ? `${said}; verified by ${cited.join(", ")}` : said;
}
function teammateOf(issue) {
  const teammate = issue.metadata?.teammate;
  return typeof teammate === "string" ? teammate : "";
}
function ownedBy(issue, guard) {
  return (issue.owner ?? "") === guard.owner && guard.teammates.includes(teammateOf(issue));
}
var META = { phase: "todo.phase", status: "todo.status", removed: "todo.removed", attention: "work.attention", attentionMsg: "work.attention_msg", prUrl: "work.pr_url", teammate: "teammate" };
var NEEDS_REVIEW = "needs-review";
var reviewLabelArgs = (ref, on = true) => ["label", on ? "add" : "rm", ref, NEEDS_REVIEW];
var hasLabel = (issue, label) => (issue.labels ?? []).some((l) => (typeof l === "string" ? l : l?.label) === label);
var EVIDENCE = [
  { kind: "commit", field: "sha", flag: "--commit", hint: "<sha>" },
  { kind: "test", field: "command", flag: "--test", hint: "<cmd>" },
  { kind: "pr", field: "url", flag: "--pr", hint: "<url>", note: "a merged PR only" },
  { kind: "reviewed-paths", field: "paths", flag: "--reviewed", hint: "<path>" },
  { kind: "external", field: "account", hint: "<where the work was done>" },
  { kind: "confirmed", field: "comment", hint: "c:<claim>", note: "for verify.required" },
  { kind: "no-change-audit", field: "rationale" },
  { kind: "duplicate-of", field: "issue_ref" },
  { kind: "superseded-by", field: "issue_ref" }
];
var CLOSE_EVIDENCE = {
  "done": new Set(["commit", "pr", "test", "reviewed-paths", "external", "confirmed", "attachment", "file"]),
  "audit-no-change": new Set(["no-change-audit", "reviewed-paths", "file"])
};
var OTHER_FLAG_EVIDENCE = { "--confirmed": "confirmed", "--refuted": "refuted", "--file": "file", "--docbank": "attachment", "--duplicate-of": "duplicate-of", "--superseded-by": "superseded-by" };
var EVIDENCE_BY_FLAG = { ...Object.fromEntries(EVIDENCE.flatMap((spec) => spec.flag ? [[spec.flag, spec.kind]] : [])), ...OTHER_FLAG_EVIDENCE };
var evidenceArgs = (values) => [...new Set(values)].flatMap((value) => ["--evidence", value]);
var AUDIT_NO_CHANGE = "--audit-no-change";
var doneCloseArgs = (ref, revision, message, evidence, extra = {}) => ["close", ref, evidence.some((e) => e.startsWith("no-change-audit:")) ? AUDIT_NO_CHANGE : "--done", "--if-match", String(revision), ...extra.key ? ["--idempotency-key", extra.key] : [], "--message", message, ...extra.comment ? ["--comment", extra.comment] : [], ...evidenceArgs(evidence)];
function slug(text, keepCase = false) {
  const value = (keepCase ? text ?? "" : (text ?? "").toLowerCase()).replace(keepCase ? /[^A-Za-z0-9._-]+/g : /[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 64).replace(/[-._]+$/, "");
  return value || undefined;
}
function digest(...parts) {
  return sha256Hex(parts.join("\x00")).slice(0, 24);
}

// ../../core/status.ts
var OPEN = new Set(["pending", "in_progress", "blocked"]);
var WORKING = new Set(["in_progress", "blocked"]);

// ../../core/wording.ts
var EVIDENCE_FORMS = EVIDENCE.filter((e) => e.hint).map((e) => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
var TEST_FLAG = "--test '<command>'";
var CLOSE_EVIDENCE_FLAGS = (() => {
  const others = EVIDENCE.filter((e) => e.flag && e.kind !== "test");
  const flags = [...others.filter((e) => !e.note), ...others.filter((e) => e.note)].map((e) => e.note ? `${e.flag} for ${e.note}` : e.flag);
  return `${TEST_FLAG} (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
})();
var NO_TEST_EVIDENCE = "--evidence external:<where the work was done> or --reviewed <path>";
var NO_TEST_FLAGS = `${NO_TEST_EVIDENCE} (--test '<command>' only for a command you ran)`;
var TODO_ADVICE = {
  dropFirst: "Call todo drop for them first, in an earlier call, then init again; or keep them in the list.",
  appendFirst: "Keep them in the list; or call todo append for them and then todo drop, in earlier calls, then init again.",
  doneAgain: "Then call todo done again.",
  unresolved: "Fix it with todo rm and append (name an open ticket of yours), or drop the ref to make it a plan task.",
  reminderNext: "Continue, or update the plan: done with evidence, block with a reason when waiting, or drop with a reason.",
  reminderStop: "If the user asked you to stop or pause, block the remaining tasks with that reason and stop.",
  tasks: "todo tasks",
  nextCall: "todo call"
};
var OWN_ITEM = `give this work its own item with a "Kata task: <title>" line`;
var OWN_LIST_WORDING = {
  ownItem: OWN_ITEM,
  feedsClaims: true,
  planUnder: (ticket) => `create each one with kata create --parent ${ticket}`
};
var TODO_WORDING = {
  tool: "todo",
  refresh: "Use todo op=view to refresh.",
  plan: "Use todo op=init.",
  planFirst: "Call todo op=init first.",
  leftOut: "To replace them, call init again with replace: true.",
  retryTakeover: "repeat the call with takeover: true",
  takeOverFirst: "todo start with takeover: true",
  ownItem: OWN_ITEM,
  list: "the todo list",
  feedsClaims: true,
  planUnder: (ticket) => `todo init with ref ${ticket}`,
  bind: (ref) => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${ref}\``,
  planIn: (folder) => `call todo op=init with workspace: "${folder}" (replace: true closes this plan's open tasks as replaced)`,
  advice: TODO_ADVICE,
  todoRules: () => ""
};
var NATIVE_WORDING = {
  ...TODO_WORDING,
  leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
  retryTakeover: "ask the user to run /todo takeover with the task's text",
  takeOverFirst: "ask the user to run /todo takeover with the task's text",
  planUnder: OWN_LIST_WORDING.planUnder,
  list: "omp's todo list",
  bind: (ref) => `the bare \`kata claim ${ref}\` or the user's \`/todo ref ${ref}\``,
  planIn: (folder) => `start the next session in ${folder}, or before a session's first plan ask the user to run /todo workspace ${folder}`,
  todoRules: (lead) => listRules({
    list: "todo list",
    item: "task",
    done: "done",
    tick: "call todo done",
    hold: "leave the task and its issue open",
    holdNote: (lead) => lead ? " With work.pr_url set, todo done is accepted and the task stays open until the PR merges; close it then." : "",
    drop: "todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.",
    sessionTitle: "With no parent named, the plugin makes one titled after the session's name (`Todo plan: <phases>` when it has none): make one by hand only when the work needs a body or must sit under an existing issue.",
    parent: `before the first init, run \`kata claim <ref>\` (${CLAIM_SHAPE}) or ask the user to run \`/todo ref <ref>\` for`,
    delegate: () => RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" }),
    clearDelegated: "Once a delegate has closed its issue, run todo done on its task to clear it from omp's list; the plan shows it done."
  }, lead)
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
  workspace: "init: another repo's folder the work is in; the plan goes in its Kata project",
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
var closeStart = (ref) => `kata close ${ref} --done --message`;
var closeCommand = (ref, noTest = false) => `${closeStart(ref)} '<what changed and how it was verified, ${PROOF_MIN}+ characters>' ${noTest ? NO_TEST_FLAGS : CLOSE_EVIDENCE_FLAGS}`;
var CLAIM_SHAPE = "last in its chain, or with only `&&` commands after it, so commands before it are fine, as in `kata show <ref> && kata claim <ref>`, but not behind a `|`, `||` or `!`, which stops the plugin from reading the claim";
var PLUGIN_ADDS = "The plugin sets KATA_AUTHOR, the KATA_*TRANSCRIPT* variables, --teammate, --workspace and --project on your Kata commands as needed";
var REWRITTEN_NOTE = `Kata: this command was rewritten before it ran. ${PLUGIN_ADDS}; you did not set those.`;
var PLUGIN_SETS = `${PLUGIN_ADDS}.`;
function listRules(w, lead) {
  const delegate = w.delegate?.(lead);
  const ticket = w.ticket?.(lead) ?? (lead ? `is different: mark it ${w.done} once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.` : `works the same for the ticket you were assigned: its last open item needs the ticket closed first. For another ticket, mark the item ${w.done} once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report.`);
  return [
    w.intro?.(lead) ?? `Your ${w.list} is mirrored into Kata: each ${w.item} is a Kata issue under one parent issue.`,
    `- Close before ${w.done}: run ${closeCommand("<ref>")}, then ${w.tick} (refused while the ${w.item} is open in Kata${w.closeNote?.(lead) ?? ""}).${delegate ? ` A subagent closes the ${w.item} you delegated to it${w.delegateNote ?? ""}.` : ""} An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${ticket}`,
    `- ${RULES.openPr(w.hold)}${w.holdNote?.(lead) ?? ""}`,
    `- ${w.drop}`,
    `- ${RULES.contract(`a ${w.item}`, "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}${lead ? ` New work goes in the ${w.list} first. Create and claim by hand only a ticket${w.parent ? " or the issue the plan serves (Plan parent, below)" : ""}.${w.sessionTitle ? ` ${w.sessionTitle}` : ""}` : ""}`,
    ...lead && w.parent ? [`- Plan parent: ${RULES.parent(w.parent)}`] : [],
    ...delegate ? [`- ${delegate}`] : [],
    ...lead && w.clearDelegated ? [`- ${w.clearDelegated}`] : [],
    `- There is no blocked status. To record a wait, run \`kata comment <ref> --body-stdin <<'EOF'\`, then what you wait for, then a line holding only \`EOF\`; leave the ${w.item} as it is.`,
    RULES.refusal
  ].join(`
`);
}
var PROMPT_TAGS = { contract: "kata_contract", inbox: "kata_inbox", assignment: "kata_binding", todo: "kata_todo" };
var PROMPT_SECTIONS = Object.keys(PROMPT_TAGS);

// ../../core/settings.ts
var HOSTS = ["claude", "omp", "opencode", "pi", "dsh", "codex", "antigravity", "hermes"];
var everyHost = (extra = {}) => Object.fromEntries(HOSTS.map((host) => [host, extra[host] ?? {}]));
var EITHER_OFF = "the option's default says nothing, so either source turning it off wins";
var STORED_ONLY = "omp stores only what the user set, so a variable set at launch beats it (tern-kata's KATA_OMP_LIVE_INBOX=0, #97)";
var JSON_TRUE = "a JSON true is the default and says nothing, so either source turning it off wins";
var HERMES_VARIABLE = "a KATA_* variable set for one launch overrides the profile's plugins.entries.kata.settings (#364)";
var OPT_IN = "Kata's own hook supplies the contract there unless the user opts in to the plugin supplying what that hook does not (#449)";
var hermesSwitch = (name, variable) => ({ name, kind: "switch", scope: "host", default: true, hosts: { hermes: { option: name, vars: [variable], order: "variable", reason: HERMES_VARIABLE } } });
var SETTINGS = [
  { name: "ref", env: "KATA_REF", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "ref" }, dsh: { option: "ref" } }) },
  { name: "teammate", env: "KATA_TEAMMATE", kind: "text", scope: "shared", default: "", kataReads: true, hosts: everyHost({ opencode: { option: "teammate" }, dsh: { option: "teammate" } }) },
  { name: "author", env: "KATA_AUTHOR", kind: "text", scope: "shared", default: "", kataReads: true, hosts: everyHost({ opencode: { option: "author" }, dsh: { option: "author" } }) },
  { name: "defaultProject", env: "KATA_DEFAULT_PROJECT", kind: "text", scope: "shared", default: "", hosts: everyHost({ opencode: { option: "defaultProject" }, dsh: { option: "defaultProject" }, omp: { option: "defaultProject", order: "variable", reason: STORED_ONLY } }) },
  { name: "contractSource", env: "KATA_CONTRACT_SOURCE", kind: "text", scope: "shared", default: "", hosts: { claude: { option: "contractSource" }, omp: { option: "contractSource", order: "variable", reason: STORED_ONLY }, pi: {}, dsh: {}, antigravity: {}, hermes: {} } },
  { name: "refGuard", env: "KATA_REF_GUARD", kind: "switch", scope: "shared", default: true, accepts: ["block"], hosts: everyHost({
    claude: { option: "refGuard", order: "either-off", reason: "plugin.json gives the boolean a default of true, which cannot be told from a choice, so either source turning it off wins" },
    omp: { option: "refGuard", order: "variable", reason: STORED_ONLY },
    opencode: { option: "refGuard", order: "either-off", reason: JSON_TRUE },
    dsh: { option: "refGuard", order: "either-off", reason: JSON_TRUE }
  }) },
  { name: "agentsviewLabels", env: "KATA_AGENTSVIEW_LABELS", kind: "switch", scope: "shared", default: true, hosts: everyHost() },
  { name: "inboxUser", env: "KATA_INBOX_USER", kind: "text", scope: "shared", default: "", hosts: everyHost() },
  { name: "inboxPollSeconds", env: "KATA_INBOX_POLL_SECONDS", kind: "text", scope: "shared", default: String(LIMITS.inboxPollMs / 1000), hosts: everyHost() },
  { name: "closeTranscript", env: "KATA_CLOSE_TRANSCRIPT_ENABLED", kind: "text", scope: "shared", default: "", hosts: everyHost() },
  { name: "httpTimeout", env: "KATA_HTTP_TIMEOUT", kind: "text", scope: "shared", default: "", hosts: everyHost() },
  { name: "executable", kind: "text", scope: "host", default: "kata", hosts: {
    claude: { option: "kataExecutable", vars: ["KATA_CLAUDE_EXECUTABLE"] },
    omp: { vars: ["KATA_OMP_EXECUTABLE"] },
    opencode: { option: "executable", vars: ["KATA_OPENCODE_EXECUTABLE"] },
    pi: { vars: ["KATA_PI_EXECUTABLE", "KATA_OMP_EXECUTABLE"], reason: "pi also loads omp's variable so one setting serves both" },
    dsh: { option: "executable", vars: ["KATA_DSH_EXECUTABLE"] },
    codex: { vars: ["KATA_CODEX_EXECUTABLE"] },
    antigravity: { vars: ["KATA_EXECUTABLE"] },
    hermes: { option: "executable", vars: ["KATA_HERMES_EXECUTABLE"], order: "variable", reason: HERMES_VARIABLE }
  } },
  { name: "debugFile", kind: "text", scope: "host", default: "", hosts: {
    codex: { vars: ["KATA_CODEX_DEBUG"] },
    antigravity: { vars: ["KATA_ANTIGRAVITY_DEBUG"] },
    claude: { option: "debugFile", vars: ["KATA_CLAUDE_DEBUG"], reason: "`$.fs` has no append, so each line rewrites the file; the 1,000,000-character cap bounds that" },
    omp: { vars: ["KATA_OMP_DEBUG"] },
    opencode: { option: "debugFile", vars: ["KATA_OPENCODE_DEBUG"] },
    pi: { vars: ["KATA_PI_DEBUG", "KATA_OMP_DEBUG"], reason: "pi also loads omp's variable so one setting serves both" },
    dsh: { option: "debugFile", vars: ["KATA_DSH_DEBUG"] },
    hermes: { option: "debugFile", vars: ["KATA_HERMES_DEBUG"], order: "variable", reason: HERMES_VARIABLE }
  } },
  { name: "liveInbox", kind: "switch", scope: "host", default: true, hosts: {
    claude: { option: "liveInbox", vars: ["KATA_CLAUDE_LIVE_INBOX"], order: "either-off", reason: EITHER_OFF },
    omp: { option: "liveInbox", vars: ["KATA_OMP_LIVE_INBOX"], order: "variable", reason: STORED_ONLY },
    pi: { vars: ["KATA_PI_LIVE_INBOX"] },
    dsh: { option: "liveInbox", vars: ["KATA_DSH_LIVE_INBOX"] }
  } },
  { name: "delegateEffort", kind: "text", scope: "host", default: "off", hosts: { omp: { option: "delegateEffort", vars: ["KATA_OMP_DELEGATE_EFFORT"], order: "variable", reason: STORED_ONLY } } },
  { name: "sessionInbox", kind: "switch", scope: "host", default: true, hosts: {
    claude: { option: "sessionInbox", vars: ["KATA_CLAUDE_SESSION_INBOX"], order: "either-off", reason: EITHER_OFF },
    omp: { option: "sessionInbox", vars: ["KATA_OMP_SESSION_INBOX"], order: "variable", reason: STORED_ONLY },
    pi: { vars: ["KATA_PI_SESSION_INBOX"] }
  } },
  { name: "refLinks", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "refLinks", vars: ["KATA_CLAUDE_REF_LINKS"], order: "either-off", reason: EITHER_OFF } } },
  { name: "workflowItems", kind: "switch", scope: "host", default: true, hosts: { claude: { option: "workflowItems", vars: ["KATA_CLAUDE_WORKFLOW_ITEMS"], order: "either-off", reason: EITHER_OFF } } },
  { name: "contract", kind: "switch", scope: "host", default: true, hosts: {
    claude: { option: "contract", default: false, reason: "Kata's hook owns the contract there (#152)" },
    dsh: { option: "contract", reason: "dsh has no hook installer; the plugin supplies the contract" },
    codex: { vars: ["KATA_CODEX_CONTRACT"], default: false, reason: OPT_IN },
    opencode: { option: "contract", vars: ["KATA_OPENCODE_CONTRACT"], default: false, reason: OPT_IN },
    antigravity: { vars: ["KATA_ANTIGRAVITY_CONTRACT"], default: false, reason: OPT_IN }
  } },
  { name: "attention", kind: "switch", scope: "host", default: false, hosts: { pi: { vars: ["KATA_PI_ATTENTION"] } } },
  { name: "delegates", kind: "switch", scope: "host", default: true, hosts: { codex: { vars: ["KATA_CODEX_DELEGATES"], reason: "Codex encrypts a spawn's message, so a spawn naming no item cannot be matched" } } },
  hermesSwitch("tracking", "KATA_HERMES_TRACKING"),
  { name: "node", kind: "text", scope: "host", default: "", hosts: { hermes: { option: "node" } } },
  hermesSwitch("cron", "KATA_HERMES_CRON"),
  hermesSwitch("gateway", "KATA_HERMES_GATEWAY"),
  hermesSwitch("kanban", "KATA_HERMES_KANBAN")
];
var byEnv = new Map(SETTINGS.flatMap((setting) => setting.env ? [[setting.env, setting]] : []));

// ../../core/shell-lex.ts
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
var GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

// ../../core/inbox.ts
var encoder = new TextEncoder;
var INBOX_BUDGET = 8 * 1024;
var projectHeads = new Map;
var workspaceProjects = new Map;

// ../../core/delegates.ts
var TEAMMATE_LENGTH = 64;
var SALT_LENGTH = 6;
var TEAMMATE = new RegExp(`^[a-z0-9][a-z0-9._-]{0,${TEAMMATE_LENGTH - 1}}$`);
function teammateFor(id, salt, name) {
  const base = (name || id).toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "") || "agent";
  return `${base.slice(0, TEAMMATE_LENGTH - 1 - SALT_LENGTH)}-${digest(salt ? `${salt}:${id}` : id).slice(0, SALT_LENGTH)}`;
}
var REPORT_LIMIT = LIMITS.reportChars;
var CUT_NOTE = `

(cut at ${REPORT_LIMIT} characters)`;

// ../../core/node-host.ts
import { execFile, spawn } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { constants } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
var nodePlatform = {
  env: { get: (name) => process.env[name], set(name, value) {
    if (value === undefined)
      delete process.env[name];
    else
      process.env[name] = value;
  } },
  cwd: () => process.cwd(),
  path,
  pid: process.pid,
  setTimer(fire, ms) {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: (handle) => clearTimeout(handle),
  realpath: async (file) => realpathSync(file),
  appendFile: appendFileSync,
  readFile: (file) => readFile(file, "utf8"),
  async readRegularFile(file, maxBytes) {
    const before = await stat(file);
    if (!before.isFile())
      return "";
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino)
        return "";
      const chunks = [];
      let length = 0;
      while (length <= maxBytes) {
        const chunk = Buffer.alloc(Math.min(65536, maxBytes + 1 - length)), { bytesRead } = await handle.read(chunk, 0, chunk.length, length);
        if (!bytesRead)
          break;
        chunks.push(chunk.subarray(0, bytesRead));
        length += bytesRead;
      }
      return length > maxBytes ? "" : Buffer.concat(chunks).toString("utf8");
    } finally {
      await handle.close();
    }
  },
  home: homedir()
};
var MAX_OUTPUT = 256 * 1024 * 1024;
function execKata(file, args, options) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd: options.cwd, timeout: options.timeout, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT, env: { ...process.env, ...options.env } }, (error, stdout, stderr) => {
      if (!error)
        return resolve({ code: 0, stdout, stderr, killed: false });
      const failure = error;
      if (failure.code === "ENOENT")
        return reject(error);
      resolve({ code: typeof failure.code === "number" ? failure.code : 1, stdout, stderr, killed: failure.name === "AbortError" || !!failure.killed });
    });
    if (options.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    }
  });
}
var GUARDED = `const { execFileSync } = require("node:child_process");
${teammateOf}
${ownedBy}
const [file, guard, args] = process.argv.slice(1).map((value, index) => index ? JSON.parse(value) : value);
delete process.env.BUN_BE_BUN;
try {
	const { issue } = JSON.parse(execFileSync(file, guard.show, { encoding: "utf8", timeout: 5000, maxBuffer: ${MAX_OUTPUT} }));
	if (ownedBy(issue, guard)) execFileSync(file, args, { stdio: "ignore", timeout: 5000 });
} catch {}`;
var followers = globalThis[Symbol.for("kata.followers.v1")] ??= (() => {
  const all = new Set;
  process.once("exit", () => {
    for (const child of all)
      child.kill("SIGKILL");
  });
  return all;
})();

// src/mirror.ts
var TASK = "infinitary.task";
var active = (task) => task.status === "open" || task.status === "active";
async function axi(...args) {
  const result = await execKata("infinitary-axi", [...args, "--json"], { cwd: process.cwd(), timeout: 65000 });
  if (result.code || result.killed)
    throw new Error(result.stderr || result.stdout || "infinitary-axi timed out");
  return JSON.parse(result.stdout);
}
async function read(channel, ...args) {
  return (await axi("api", channel, ...args)).value;
}
async function nameTeammate(run, ref, task, issue) {
  if (!task.assignee)
    return issue;
  const previous = teammateOf(issue);
  const name = teammateFor(task.id, undefined, task.assignee);
  if (previous === name || (previous || issue.owner) && !previous.endsWith(name.slice(name.lastIndexOf("-"))))
    return issue;
  return JSON.parse(await run("meta", "set", ref, META.teammate, name, "--if-match", String(issue.revision))).issue;
}
function closeText(text) {
  const limit = 8000;
  return text.length > limit ? text.slice(0, limit) + `

(cut at ` + limit + " characters)" : text;
}
var stopsPass = (error) => isUnusable(error) || isKataCode(error, "sibling_throttle") || isKataCode(error, "revision_conflict");
function closePlan(closing, issues, mirrored) {
  const children = new Map([...closing.keys()].map((id) => [id, new Set]));
  function link(parent, child) {
    const ref = issues.get(child)?.parent?.qualified_id;
    if (!ref || mirrored.has(ref))
      children.get(parent)?.add(child);
  }
  for (const [id, issue] of issues) {
    const parent = issue.parent && mirrored.get(issue.parent.qualified_id);
    if (parent)
      children.get(parent)?.add(id);
  }
  for (const task of closing.values()) {
    if (task.parentId)
      link(task.parentId, task.id);
    for (const part of task.parts ?? [])
      link(task.id, part.id);
  }
  function descendants(id) {
    const found = new Set(children.get(id));
    for (const child of found) {
      for (const next of children.get(child) ?? [])
        found.add(next);
    }
    return found;
  }
  const pending = new Set(closing.keys());
  const order = [];
  function visit(id) {
    if (!pending.delete(id))
      return;
    for (const child of children.get(id)) {
      if (!pending.has(child))
        continue;
      const held = issues.get(child).parent?.qualified_id === issues.get(id).qualified_id;
      if (held || !descendants(child).has(id))
        visit(child);
    }
    order.push(closing.get(id));
  }
  for (const id of pending)
    visit(id);
  return { order, descendants };
}
var reported = {
  copy: new Map,
  link: new Map,
  detail: new Map,
  close: new Map
};
async function mirror() {
  const cwd = process.cwd();
  const kata = createKata({
    exec: execKata,
    path: path2,
    executable: "kata",
    teammate: () => {
      return;
    },
    ctx: () => {
      return;
    },
    session: () => {
      return;
    },
    debug: () => {}
  });
  const run = (...args) => kata.run(NO_JOB, args, cwd, { workspace: false });
  const board = await read("inf:tasks:board");
  const repos = await read("inf:repos:list");
  const rows = JSON.parse(await run("list", "--all", "--status", "all", "--meta", TASK)).issues;
  const issues = new Map;
  for (const issue of rows) {
    const id = issue.metadata?.[TASK];
    if (typeof id === "string")
      issues.set(id, issue);
  }
  const tasks = board.tasks.filter((t) => t.kind === "work" && !t.reviewOf);
  const running = new Set(board.tasks.filter(active).map((t) => t.id));
  const detail = (id) => read("inf:tasks:detail", id, "--string");
  const deferred = new Set;
  async function create(task) {
    const project = board.projects.find((p) => p.id === task.projectId);
    const folder = repos.find((r) => r.name === (task.repo ?? project.repo)?.name)?.path;
    const input = (await detail(task.id)).goal ?? "";
    const args = [
      "--force-new",
      "--idempotency-key",
      "infinitary-" + task.id,
      "--label",
      "infinitary",
      "--meta",
      TASK + "=" + task.id,
      "--body-stdin",
      "--",
      task.title
    ];
    if (folder && existsSync(folder)) {
      const bound = await kata.run(NO_JOB, ["create", ...args], folder, { input, env: { KATA_DEFAULT_PROJECT: "" } }).catch((error) => {
        if (!isKataCode(error, "project_not_initialized"))
          throw error;
      });
      if (bound !== undefined)
        return JSON.parse(bound).issue;
    }
    const fallback = process.env.KATA_DEFAULT_PROJECT;
    const name = fallback || project.name.replaceAll("#", "-");
    if (!fallback)
      await kata.createProject(NO_JOB, name, cwd);
    const label = fallback ? ["--label", slug("project " + (slug(project.name) ?? project.id))] : [];
    return JSON.parse(await kata.run(NO_JOB, ["create", "--project", name, ...label, ...args], cwd, { workspace: false, input })).issue;
  }
  async function eachTask(reasons, list, action) {
    const ids = new Set(list.map((task) => task.id));
    for (const id of reasons.keys())
      if (!ids.has(id))
        reasons.delete(id);
    for (const task of list) {
      try {
        await action(task);
        reasons.delete(task.id);
      } catch (error) {
        if (stopsPass(error))
          throw error;
        const reason = reasonOf(error);
        if (reasons.get(task.id) !== reason)
          console.error(task.key, reason);
        reasons.set(task.id, reason);
        if (reason.startsWith('error: "Unknown task '))
          deferred.delete(task.id);
        else
          deferred.add(task.id);
      }
    }
  }
  await eachTask(reported.copy, tasks, async (task) => {
    const issue = issues.get(task.id);
    if (!issue) {
      const created = await create(task);
      created.qualified_id = await kata.qualify(NO_JOB, created, cwd);
      issues.set(task.id, created);
      console.log("Created", task.key, created.uid);
    } else if (active(task) && issue.status === "closed") {
      await run("reopen", issue.qualified_id);
      Object.assign(issue, (await kata.show(NO_JOB, issue.qualified_id, cwd)).issue);
    }
  });
  const refOf = (id) => issues.get(id)?.qualified_id;
  const mirrored = new Map([...issues].map(([id, issue]) => [issue.qualified_id, id]));
  const onBoard = new Set(board.tasks.map((t) => refOf(t.id)));
  await eachTask(reported.link, tasks, async (task) => {
    const issue = issues.get(task.id);
    if (!issue)
      return;
    const parent = task.parentId && refOf(task.parentId);
    const currentParent = issue.parent?.qualified_id;
    const waits = new Set(board.links.filter((l) => l.type === "blocks" && l.toId === task.id).map((l) => refOf(l.fromId)));
    const blockers = new Set(issue.blocked_by?.map((link) => link.qualified_id));
    const edits = task.title === issue.title ? [] : ["--title", task.title];
    if (parent && parent !== currentParent && (!currentParent || onBoard.has(currentParent)))
      edits.push("--parent", parent);
    else if (!task.parentId && currentParent && onBoard.has(currentParent))
      edits.push("--remove-parent", currentParent);
    for (const ref of blockers)
      if (ref && onBoard.has(ref) && !waits.has(ref))
        edits.push("--remove-blocked-by", ref);
    for (const ref of waits)
      if (ref && !blockers.has(ref))
        edits.push("--blocked-by", ref);
    const reply = edits.length ? JSON.parse(await run("edit", issue.qualified_id, ...edits)) : { issue };
    if (reply.changes?.parent_set || reply.changes?.parent_removed)
      issue.parent = reply.changes.parent_set;
    const current = reply.issue;
    if (issue.status === "closed" || !task.assignee)
      return;
    const name = teammateOf(await nameTeammate(run, issue.qualified_id, task, current));
    if (current.owner)
      return;
    await run("claim", issue.qualified_id, "--if-unowned", "--teammate", name);
    console.log("Claimed", task.key, name);
  });
  const closing = new Map;
  await eachTask(reported.detail, [...issues].map(([key, issue]) => ({ id: key, key, issue })), async ({ key, issue }) => {
    if (issue.status === "closed" || hasLabel(issue, NEEDS_REVIEW) || running.has(key))
      return;
    const task = await detail(key);
    if (!active(task))
      closing.set(key, task);
  });
  const { order, descendants } = closePlan(closing, issues, mirrored);
  await eachTask(reported.close, order, async (task) => {
    for (const child of descendants(task.id))
      if (deferred.has(child) || running.has(child) && issues.has(child))
        return;
    const ref = issues.get(task.id).qualified_id;
    const shown = (await kata.show(NO_JOB, ref, cwd)).issue;
    if (shown.status === "closed" || hasLabel(shown, NEEDS_REVIEW))
      return;
    const issue = await nameTeammate(run, ref, task, shown);
    async function review(why) {
      const input = "Infinitary task " + task.key + ": " + why;
      await kata.run(NO_JOB, ["comment", ref, "--idempotency-key", "infinitary-review-" + digest(ref, why), "--body-stdin"], cwd, { workspace: false, input });
      await run(...reviewLabelArgs(ref));
      console.log("Needs review", task.key, why);
    }
    const note = task.closing?.note?.trim();
    if (task.closedReason === "failed")
      return review(note ? "Failed: " + note : "Task failed.");
    let args;
    if (task.status === "dropped") {
      const reason = [task.closedReason, note, task.replacedBy && "replaced by " + task.replacedBy].filter(Boolean).join(", ");
      args = [
        "close",
        ref,
        "--wontfix",
        "--if-match",
        String(issue.revision),
        "--message",
        "Infinitary dropped task " + task.key + ". Work on this task was discontinued for the recorded reason: " + closeText(reason)
      ];
    } else {
      const evidence = (task.delivery?.pullRequests ?? []).flatMap((pr) => pr.merged && pr.url ? ["pr:" + pr.url] : []);
      const noteIsResult = task.closedReason === "finished" && (task.firstmate || task.children.total > 0 && !task.assignee);
      const result = task.closedReason !== "superseded" && (task.outcome?.trim() || noteIsResult && note);
      if (!result && !evidence.length)
        return review("No merged pull request or result was recorded.");
      if (!evidence.length)
        evidence.push("external:Infinitary task " + task.key);
      const message = proofMessage({ message: "Infinitary completed task " + task.key + ": " + closeText(result || task.title), evidence });
      args = doneCloseArgs(ref, issue.revision, message, evidence);
    }
    const teammate = teammateOf(issue);
    try {
      if (issue.owner)
        await run("claim", ref);
      await run(...args, ...teammate ? ["--teammate", teammate] : []);
      console.log("Closed", task.key, ref);
    } catch (error) {
      if (stopsPass(error))
        throw error;
      await review(reasonOf(error));
    }
  });
}

// src/main.ts
if (process.argv.length > 2) {
  console.error("The mirror takes no options. See docs/reference/infinitary.md.");
  process.exit(1);
}
var lastError;
for (;; ) {
  try {
    const { cursor } = await axi("watch", "--only", "tasks", "--for", "0");
    await mirror();
    await delay(LIMITS.resubscribeMs);
    await axi("watch", "--only", "tasks", "--after", String(cursor), "--for", "50");
    lastError = undefined;
  } catch (error) {
    const reason = reasonOf(error);
    if (lastError !== reason)
      console.error(reason);
    lastError = reason;
    await delay(LIMITS.retryMs);
  }
}
