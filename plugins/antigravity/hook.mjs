// hook.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// core/refs.ts
var ID_CHAR = "[0-9a-hjkmnp-tv-z]";
var QUALIFIED_REF = `(?<![\\w./#-])[A-Za-z0-9_][\\w.-]*#${ID_CHAR}{4,26}(?![\\w-])`;
var QUALIFIED_REF_ONLY = new RegExp(`^${QUALIFIED_REF}$`, "i");
var SHORT_ID_ONLY = new RegExp(`^${ID_CHAR}{4,26}$`, "i");
var FULL_ID_REF = new RegExp(`(?:^|#)${ID_CHAR}{26}$`, "i");
var projectOf = (ref) => ref.split("#")[0];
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
function transcriptEnv(env, agent, sessionId) {
  const enabled = env.get(ENABLED);
  return { [AGENT]: agent, [SESSION]: sessionId, ...enabled === undefined ? {} : { [ENABLED]: enabled } };
}
function closeEnv(env, args, agent, sessionId) {
  if (args[0] !== "close")
    return;
  return sessionId ? transcriptEnv(env, agent, sessionId) : { [ENABLED]: "false" };
}

// core/kata-cli.ts
var MINIMUM = [0, 24, 0];
var MINIMUM_VERSION = MINIMUM.join(".");
var READS = new Set(["show", "list", "status", "version", "agent-contract-hook", "inbox", "events", "audit"]);
var writes = globalThis[Symbol.for("kata.plugin.writes")] ??= { count: 0 };

// core/shell-lex.ts
function quote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
var ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
var assignedName = (word) => word.slice(0, word.indexOf("=")).replace(/\+$/, "");
var FD_TEXT = String.raw`\d+|\{[A-Za-z_]\w*\}`;
var FD = new RegExp(`^(?:${FD_TEXT})$`);
var REDIRECT_PARTS = new RegExp(`^(${FD_TEXT})?([<>][<>|&]*)([^]*)$`);
var isRedirect = (word) => {
  const parts = REDIRECT_PARTS.exec(word);
  return !!parts && !parts[3];
};
var LITERAL_START = /^\$?["'\\]/;
var literalStart = (text) => LITERAL_START.test(text.replace(/\\\n/g, ""));
var ANSI_ESCAPES = { a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", n: `
`, r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
function ansiEscape(text, at) {
  const next = text[at + 1] ?? "";
  if (next in ANSI_ESCAPES)
    return [ANSI_ESCAPES[next], at + 2];
  if (next === "c") {
    const control = text.codePointAt(at + 2);
    if (control === undefined || control === 39)
      return ["\\c", at + 2];
    if (control === 92) {
      const literal = text[at + 3] ?? "";
      return ["\x1C" + (literal === "\\" ? "" : literal), at + 4];
    }
    const bytes = new TextEncoder().encode(String.fromCodePoint(control)), first = control === 63 ? 127 : bytes[0] & 31;
    return [first ? String.fromCharCode(first, ...bytes.slice(1)) : "\x00", at + 2 + (control > 65535 ? 2 : 1)];
  }
  const coded = (pattern) => pattern.exec(text.slice(at + 1, at + 10));
  const hex = next === "x" ? coded(/^x([0-9a-fA-F]{1,2})/) : next === "u" ? coded(/^u([0-9a-fA-F]{1,4})/) : next === "U" ? coded(/^U([0-9a-fA-F]{1,8})/) : null;
  if (hex) {
    const code = parseInt(hex[1], 16);
    return code <= 1114111 ? [String.fromCodePoint(code), at + 1 + hex[0].length] : ["\\" + next, at + 2];
  }
  const octal = coded(/^[0-7]{1,3}/);
  if (octal)
    return [String.fromCharCode(parseInt(octal[0], 8) & 255), at + 1 + octal[0].length];
  return ["\\" + next, at + 2];
}
var RESERVED = new Set(["if", "then", "elif", "do", "else", "while", "until", "!", "{"]);
var PREFIXES = new Set(["command", "env", "time", "nohup", "exec", "timeout"]);
var KEYWORD_MAX = Math.max(...[...RESERVED, ...PREFIXES, "/usr/bin/env"].map((word) => word.length));
var PREFIX_VALUES = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "--env0-from"]),
  exec: new Set(["-a"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"])
};
function commandContext(words) {
  let at = 0;
  const assignments = new Map, directories = [];
  let chainStart, envSlot, afterEnv = false;
  while (at < words.length) {
    const word = words[at].value;
    if (ASSIGNMENT.test(word)) {
      assignments.set(assignedName(word), words[at++]);
      continue;
    }
    const short = word.length <= KEYWORD_MAX;
    if (short && RESERVED.has(word)) {
      at++;
      continue;
    }
    if (afterEnv) {
      envSlot = words[at].start;
      afterEnv = false;
    }
    if (!(short && PREFIXES.has(word)) && word !== "/usr/bin/env") {
      const slot = envSlot ?? chainStart;
      return { index: at, assignments: [...assignments.values()], directories, inject: slot !== undefined ? { at: slot, raw: true } : { at: words[at].start, raw: false } };
    }
    const prefix = word === "/usr/bin/env" ? "env" : word;
    if (prefix !== "time")
      chainStart ??= words[at].start;
    if (prefix === "env")
      afterEnv = true;
    let directory;
    at++;
    while (at < words.length && words[at].value.startsWith("-") && (words[at].value !== "-" || prefix === "env")) {
      const option = words[at++].value;
      if (option === "--")
        break;
      if (option === "-") {
        assignments.clear();
        continue;
      }
      if (option.startsWith("--")) {
        const [flag, ...parts] = option.split("="), attached = parts.length ? parts.join("=") : undefined;
        if (prefix === "env" && flag === "--split-string")
          return;
        if (prefix === "env" && (flag === "--ignore-environment" || flag === "--env0-from"))
          assignments.clear();
        if (PREFIX_VALUES[prefix]?.has(flag)) {
          const value = attached ?? words[at++]?.value;
          if (value === undefined)
            return;
          if (prefix === "env" && flag === "--unset")
            assignments.delete(value);
          if (prefix === "env" && flag === "--chdir")
            directory = value;
        }
        continue;
      }
      for (let n = 1;n < option.length; n++) {
        const flag = `-${option[n]}`;
        if (prefix === "command" && (flag === "-v" || flag === "-V") || prefix === "env" && (flag === "-S" || flag === "-P") || prefix === "exec" && flag === "-c")
          return;
        if (prefix === "env" && flag === "-i")
          assignments.clear();
        if (PREFIX_VALUES[prefix]?.has(flag)) {
          const value = option.slice(n + 1) || words[at++]?.value;
          if (value === undefined)
            return;
          if (prefix === "env" && flag === "-u")
            assignments.delete(value);
          if (prefix === "env" && flag === "-C")
            directory = value;
          break;
        }
      }
    }
    if (directory !== undefined)
      directories.push(directory);
    if (prefix === "timeout")
      at++;
  }
  return;
}
var NO_BODIES = [];
var stdinFd = (fd) => fd === "" || fd === "0";
var addBody = (segment, body) => {
  if (segment.bodies === NO_BODIES)
    segment.bodies = [];
  segment.bodies.push(body);
};
var NO_WORDS = [];
var addWord = (segment, word) => {
  if (segment.words === NO_WORDS)
    segment.words = [];
  segment.words.push(word);
};
function commandSegments(command) {
  const segments = [{ words: NO_WORDS, bodies: NO_BODIES, end: "", depth: 0 }];
  let cur = segments[0], lastSplit = "";
  let depth = 0;
  const open = (fresh) => {
    cur = { words: NO_WORDS, bodies: NO_BODIES, end: "", depth, fresh };
    segments.push(cur);
  };
  const split = (operator) => {
    if (operator !== `
`)
      cur.unsafe = true;
    cur.end = operator;
    lastSplit = operator;
    open(operator === "(");
  };
  const arithmetic = [];
  const frames = [], rootCases = [];
  const started = new Set;
  const NO_CASES = [];
  const caseStack = () => {
    const frame = frames.at(-1);
    return frame ? frame.cases ?? NO_CASES : rootCases;
  };
  const openCases = () => {
    const frame = frames.at(-1);
    return frame ? frame.cases ??= [] : rootCases;
  };
  const caseWord = (value) => {
    const cases = caseStack(), first = !started.has(cur);
    if (!RESERVED.has(value))
      started.add(cur);
    if (first && value === "case")
      openCases().push("head");
    else if (value === "esac" && (first || cases.at(-1) === "pattern"))
      cases.pop();
    else if (!first && value === "in" && cases.at(-1) === "head")
      cases[cases.length - 1] = "pattern";
  };
  let matches;
  const matchOf = (open) => {
    if (!matches) {
      matches = new Int32Array(command.length).fill(-1);
      const stack = [];
      for (let n = 0;n < command.length; n++) {
        if (command[n] === "(")
          stack.push(n);
        else if (command[n] === ")") {
          const from = stack.pop();
          if (from !== undefined)
            matches[from] = n;
        }
      }
    }
    return matches[open];
  };
  let lastWord, joinable;
  const pieces = new Map;
  const append = (word, at, end) => {
    let state = pieces.get(word);
    if (!state) {
      const made = { parts: [word.value], raw: word.value === command.slice(word.start, at), end: at };
      state = made;
      pieces.set(word, made);
      Object.defineProperty(word, "value", {
        enumerable: true,
        configurable: true,
        get: () => made.joined ??= made.raw ? command.slice(word.start, made.end) : made.parts.join(""),
        set: (text) => {
          made.parts = [text];
          made.joined = text;
          made.raw = false;
        }
      });
    }
    if (state.end !== at)
      state.raw = false;
    state.parts.push(command.slice(at, end));
    state.end = end;
    state.joined = undefined;
  };
  const close = (frame, end) => {
    cur.unsafe = true;
    cur.end = ")";
    cur = frame.owner;
    const word = frame.word;
    append(word, frame.at, end);
    word.end = end;
    lastWord = joinable = word;
  };
  const wordAt = (at) => {
    if (lastWord?.end === at)
      return lastWord;
    const word = { value: "", start: at, end: at };
    if (awaitingTarget === cur)
      awaitingTarget = undefined;
    else {
      addWord(cur, word);
      started.add(cur);
    }
    return word;
  };
  let i = 0, backtick = false, heredoc, dashed = false, owner, wantDelimiter = false, wantDash = false, hereString = false, heredocQuoted = false, hereFd = "", heredocFd = "", stringFd = "";
  const continued = (at) => command.slice(at, at + 2) === "\\\n" ? 2 : 0;
  const resume = new Map;
  let awaitingTarget, processAt = -1, pending;
  const addRedirect = (fd, op, target, literal) => (cur.redirects ??= []).push({ fd, op, target, literal });
  const pendingHereStrings = new Set;
  const stringFds = new Map;
  const readWord = () => {
    const arith = arithmetic.at(-1);
    const resumed = joinable?.end === i ? joinable : undefined;
    joinable = undefined;
    const start = resumed?.start ?? i;
    const live = !arith || !!arith.substAt;
    const resuming = resumed && resume.get(resumed);
    if (resumed)
      resume.delete(resumed);
    let value = resumed?.value ?? "", quote = resuming?.inQuote ? '"' : "", redirectAt = -1, dollarAt = -1, ansi = false, stopped = false, redirection = false, quoted = false, brace = resuming?.brace ?? 0;
    while (i < command.length) {
      const char = command[i];
      if (quote !== "'" && continued(i)) {
        i += 2;
        continue;
      }
      if (!quote && (char === "&" || char === "|") && redirectAt === i - 1) {
        value += char;
        i++;
        continue;
      }
      if (!quote && (/[\s()`]/.test(char) || char === "<" && command[i + 1] === "<" && live || ";&|".includes(char) && live))
        break;
      if (char === "\\" && (quote !== "'" || ansi)) {
        if (ansi) {
          const [text, next] = ansiEscape(command, i);
          i = next;
          if (text === "\x00") {
            while (i < command.length && command[i] !== "'")
              i += command[i] === "\\" ? 2 : 1;
          } else
            value += text;
        } else {
          value += command[i + 1] || "";
          i += 2;
        }
        continue;
      }
      if (char === quote) {
        quote = "";
        ansi = false;
        i++;
        continue;
      }
      if (!quote && (char === "'" || char === '"')) {
        quote = char;
        quoted = true;
        const expanded = dollarAt >= 0 && dollarAt === i - 1;
        ansi = char === "'" && expanded;
        if (expanded)
          value = value.slice(0, -1);
        i++;
        continue;
      }
      if (!quote && char === "$" && command[i + 1] === "{") {
        brace++;
        value += "${";
        i += 2;
        dollarAt = -1;
        continue;
      }
      if (!quote && char === "$") {
        if (command[i + 1] === "$" && command[i + 2] !== "(") {
          value += "$$";
          i += 2;
          dollarAt = -1;
          continue;
        }
        dollarAt = i;
      }
      if (quote !== "'" && (char === "`" || char === "$" && command[i + 1] === "("))
        cur.unsafe = true;
      if (quote === '"' && !wantDelimiter && (char === "`" || char === "$" && command[i + 1] === "(")) {
        if (char === "$") {
          value += char;
          i++;
        }
        stopped = true;
        break;
      }
      if (!quote && char === "}" && brace)
        brace--;
      if (!quote && (char === "<" || char === ">")) {
        const redirecting = live && !brace;
        if (redirecting && redirectAt < 0 && (value !== "" || quoted) && !FD.test(command.slice(start, i)))
          break;
        redirectAt = i;
        cur.unsafe = true;
        if (redirecting)
          redirection = true;
      }
      value += char;
      i++;
    }
    if (wantDelimiter) {
      heredoc = value;
      heredocFd = hereFd;
      hereFd = "";
      dashed = wantDash;
      heredocQuoted = /['"\\]/.test(command.slice(start, i));
      owner = cur;
      wantDelimiter = false;
      return;
    }
    if (hereString || resumed && pendingHereStrings.has(resumed)) {
      hereString = false;
      const word = resumed ?? { value, start, end: i };
      if (resumed) {
        resumed.value = value;
        resumed.end = i;
      }
      const fd = stringFds.get(word) ?? stringFd;
      if (stopped) {
        pendingHereStrings.add(word);
        stringFds.set(word, fd);
        resume.set(word, { inQuote: true, brace });
        lastWord = word;
      } else {
        pendingHereStrings.delete(word);
        stringFds.delete(word);
        if (stdinFd(fd))
          addBody(cur, value);
      }
      return;
    }
    if (resumed) {
      resumed.value = value;
      resumed.end = i;
      lastWord = resumed;
    } else if (redirection || live && value !== "" && command[i] === "<" && command[i + 1] === "<" && FD.test(command.slice(start, i))) {
      lastWord = { value, start, end: i };
      if (command[i] === "<" && command[i + 1] === "<" && FD.test(value))
        hereFd = value;
      const waiting = awaitingTarget === cur, substituting = command[i] === "(" && /[<>]$/.test(value);
      if (substituting)
        processAt = i;
      if (substituting && !waiting && isRedirect(value)) {
        caseWord(value);
        addWord(cur, lastWord);
      } else {
        cur.holdsRedirection = true;
        if (substituting)
          awaitingTarget = undefined;
        else if (command[i] !== "`" && isRedirect(value)) {
          awaitingTarget = cur;
          const [, fd, op] = REDIRECT_PARTS.exec(value);
          pending = { fd: fd ?? "", op };
        } else if (command[i] !== "`") {
          const attached = REDIRECT_PARTS.exec(value);
          if (attached?.[3])
            addRedirect(attached[1] ?? "", attached[2], attached[3], literalStart(REDIRECT_PARTS.exec(command.slice(start, i))?.[3] ?? ""));
        }
      }
    } else if (awaitingTarget === cur) {
      awaitingTarget = undefined;
      lastWord = { value, start, end: i };
      if (pending)
        addRedirect(pending.fd, pending.op, value, LITERAL_START.test(command.slice(start, start + 2)));
    } else {
      caseWord(value);
      lastWord = { value, start, end: i };
      if (LITERAL_START.test(command.slice(start, start + 2)))
        lastWord.literal = true;
      addWord(cur, lastWord);
    }
    if (stopped || brace)
      resume.set(lastWord, { inQuote: stopped, brace });
  };
  while (i < command.length) {
    if (joinable && joinable.end !== i)
      joinable = undefined;
    if (joinable && resume.get(joinable)?.inQuote) {
      readWord();
      continue;
    }
    if (command[i] === `
` && heredoc) {
      const lines = [];
      let lineStart = i + 1, terminated = false;
      while (lineStart <= command.length) {
        const lineEnd = command.indexOf(`
`, lineStart), stop = lineEnd < 0 ? command.length : lineEnd;
        const line = command.slice(lineStart, stop), text = dashed ? line.replace(/^\t+/, "") : line;
        if (text === heredoc) {
          terminated = true;
          i = lineEnd < 0 ? command.length : lineEnd;
          break;
        }
        if (lineEnd < 0)
          break;
        lines.push(text);
        lineStart = lineEnd + 1;
      }
      if (!terminated) {
        cur.end = "<<";
        break;
      }
      const body = lines.join(`
`);
      if (stdinFd(heredocFd))
        addBody(owner, body);
      if (!heredocQuoted && /`|\$\(/.test(body))
        owner.unsafe = true;
      if (i >= command.length)
        break;
      heredoc = undefined;
    }
    if (continued(i)) {
      i += 2;
      continue;
    }
    if (/\s/.test(command[i])) {
      if (command[i] === `
` && (cur.words.length || cur.holdsRedirection || lastSplit === ")"))
        split(`
`);
      i++;
      continue;
    }
    if (command[i] === "#" && joinable?.end !== i) {
      const end = command.indexOf(`
`, i);
      if (end < 0)
        break;
      i = end;
      continue;
    }
    const arith = arithmetic.at(-1), live = !arith || !!arith.substAt;
    if (command[i] === "`") {
      backtick = !backtick;
      if (backtick) {
        depth++;
        if (arith && !arith.substAt)
          arith.substAt = depth;
        frames.push({ kind: "backtick", owner: cur, word: wordAt(i), at: i });
        cur.unsafe = true;
        open(true);
      } else {
        depth = Math.max(0, depth - 1);
        if (arith?.substAt && depth < arith.substAt)
          arith.substAt = 0;
        if (frames.at(-1)?.kind === "backtick")
          close(frames.pop(), i + 1);
        else
          split(")");
      }
      i++;
      continue;
    }
    if (i === arith?.end) {
      i += 2;
      arithmetic.pop();
      if (arith.frame) {
        depth = Math.max(0, depth - 1);
        close(arith.frame, i);
      }
      continue;
    }
    if (live && command.slice(i, i + 2) === "((") {
      const match = matchOf(i + 1), at = match < 0 ? command.length : match;
      if (command.slice(at, at + 2) === "))") {
        if (command[i - 1] === "$" && lastWord?.end === i) {
          depth++;
          const frame = { kind: "paren", owner: cur, word: lastWord, at: i };
          cur.unsafe = true;
          open(true);
          arithmetic.push({ end: at, substAt: 0, frame });
        } else
          arithmetic.push({ end: at, substAt: 0 });
        i += 2;
        continue;
      }
    }
    if (live && command[i] === "&" && command[i + 1] === ">") {
      i++;
      continue;
    }
    if (";&|()".includes(command[i]) && (!arith || arith.substAt || "()".includes(command[i]))) {
      const char = command[i], cases = caseStack();
      let operator = char === "&" && command[i + 1] === "&" || char === "|" && "|&".includes(command[i + 1] || "\x00") ? char + command[i + 1] : char;
      if (char === ";" && cases.at(-1) === "body" && ";&".includes(command[i + 1] || "\x00")) {
        operator = command.slice(i, i + (command.slice(i, i + 3) === ";;&" ? 3 : 2));
        cases[cases.length - 1] = "pattern";
      }
      const nested = char === "(" && (command[i - 1] === "$" && lastWord?.end === i || processAt === i);
      if (char === "(" && cases.at(-1) === "pattern" && !nested) {
        i++;
        continue;
      }
      if (char === "(") {
        depth++;
        if (arith && !arith.substAt && command[i - 1] === "$")
          arith.substAt = depth;
        if (nested) {
          frames.push({ kind: "paren", owner: cur, word: lastWord, at: i });
          cur.unsafe = true;
          open(true);
          i++;
          continue;
        }
        frames.push({ kind: "group", owner: cur, at: i });
      }
      if (char === ")" && cases.at(-1) === "pattern") {
        cases[cases.length - 1] = "body";
        split(")");
        i++;
        continue;
      }
      if (char === ")") {
        depth = Math.max(0, depth - 1);
        if (arith?.substAt && depth < arith.substAt)
          arith.substAt = 0;
        const top = frames.at(-1);
        if (top && top.kind !== "backtick") {
          frames.pop();
          if (top.word) {
            close(top, i + 1);
            i++;
            continue;
          }
        }
      }
      split(operator);
      i += operator.length;
      continue;
    }
    if (live && command.slice(i, i + 3) === "<<<") {
      cur.unsafe = true;
      cur.holdsRedirection = true;
      i += 3;
      hereString = true;
      stringFd = hereFd;
      hereFd = "";
      continue;
    }
    if (live && command.slice(i, i + 2) === "<<") {
      cur.holdsRedirection = true;
      wantDash = command[i + 2] === "-";
      i += wantDash ? 3 : 2;
      wantDelimiter = true;
      continue;
    }
    readWord();
  }
  return segments;
}
var foldDir = (base, dir) => dir.startsWith("/") || dir.startsWith("~") ? dir : base === null ? null : !base ? dir : `${base.replace(/\/+$/, "")}/${dir}`;
function cdFolder(base, operands) {
  let at = 0;
  while (operands[at] && /^-[PLe@]+$/.test(operands[at].value))
    at++;
  const literal = operands[at]?.value === "--";
  if (literal)
    at++;
  const target = operands[at]?.value;
  if (target === undefined || target === "-" || operands.some((word) => /[$`*?[]/.test(word.value)))
    return null;
  return target.startsWith("-") && !literal ? base : foldDir(base, target);
}
var detached = (end) => ["|", "|&", "&"].includes(end);
var exits = (segment) => {
  const context = commandContext(segment.words), program = context && segment.words[context.index]?.value;
  return (program === "exit" || program === "return") && !detached(segment.end);
};
function links(segments) {
  const next = new Int32Array(segments.length).fill(-1), previous = new Int32Array(segments.length).fill(-1), closer = new Map;
  const last = [], open = [];
  for (const [index, segment] of segments.entries()) {
    const { depth } = segment;
    last.length = Math.min(last.length, depth + 1);
    const before = last[depth];
    if (before !== undefined) {
      next[before] = index;
      previous[index] = before;
    }
    last[depth] = index;
    if (segment.fresh)
      open[depth] = undefined;
    if (segment.words[0]?.value === "}") {
      const from = open[depth]?.pop();
      if (from !== undefined)
        closer.set(from, index);
    }
    for (let n = 0;segment.words[n]?.value === "{"; n++)
      (open[depth] ??= []).push(index);
  }
  return { next, previous, closer };
}
function segmentFolders(segments, callFolder) {
  const folders = [callFolder], ends = [""], starts = [callFolder], groups = [];
  const conditional = [], afterCd = [];
  let linked;
  const failureExits = (index) => {
    const { next, previous, closer } = linked ??= links(segments);
    for (let at = next[index], from = index;at >= 0; at = next[from]) {
      let last = at, ends = segments[at];
      if (segments[at].words[0]?.value === "{") {
        const close = closer.get(at);
        if (close === undefined || previous[close] < 0)
          return false;
        last = close;
        ends = segments[previous[close]];
      }
      if (!exits(ends) || detached(segments[last].end))
        return false;
      if (segments[last].end !== "||")
        return true;
      from = last;
    }
    return false;
  };
  let previous;
  return segments.map((segment, index) => {
    const { depth } = segment;
    folders.length = Math.min(folders.length, segment.fresh ? depth : depth + 1);
    if (segment.fresh) {
      ends[depth] = "";
      groups[depth] = undefined;
      conditional[depth] = false;
      afterCd[depth] = false;
    }
    while (folders.length <= depth)
      folders.push(folders.at(-1));
    const before = ends[depth] ?? "";
    ends[depth] = segment.end;
    const pipedIn = ["|", "|&"].includes(before), chained = ["&&", "||"].includes(before);
    if (conditional[depth] && (before === "||" || !chained && !pipedIn)) {
      folders[depth] = null;
      conditional[depth] = false;
    }
    const dir = folders[depth];
    if (!pipedIn && !chained)
      starts[depth] = dir;
    let opened = 0;
    for (;segment.words[opened]?.value === "{"; opened++) {
      (groups[depth] ??= []).push({ saved: dir, start: starts[depth], piped: pipedIn, conditional: chained, outerConditional: conditional[depth] });
      conditional[depth] = false;
      afterCd[depth] = false;
    }
    const context = commandContext(segment.words);
    const program = context && segment.words[context.index]?.value;
    if (context && (!pipedIn || opened) && !detached(segment.end)) {
      if (program === "cd") {
        folders[depth] = before === "||" || segment.end === "||" && !failureExits(index) ? null : cdFolder(dir, segment.words.slice(context.index + 1));
        if (before === "&&" && !afterCd[depth] && !opened)
          conditional[depth] = true;
      } else if (program === "pushd" || program === "popd")
        folders[depth] = null;
    }
    afterCd[depth] = program === "cd";
    const group = segment.words[0]?.value === "}" ? groups[depth]?.pop() : undefined;
    if (group) {
      starts[depth] = group.start;
      conditional[depth] = group.outerConditional;
      afterCd[depth] = false;
    }
    if (segment.end === "&") {
      folders[depth] = starts[depth];
      conditional[depth] = false;
    }
    if (group && segment.end !== "&" && (group.piped || ["|", "|&"].includes(segment.end)))
      folders[depth] = group.saved;
    else if (group?.conditional && segment.end !== "&" && folders[depth] !== group.saved) {
      if (segment.end === "||")
        folders[depth] = null;
      else
        conditional[depth] = true;
    }
    if (previous && previous.dir === dir && previous.before === before)
      return previous;
    return previous = { dir, before };
  });
}
function loneCommand(command) {
  const segments = commandSegments(command);
  return segments.filter((segment) => segment.words.length).length === 1 && segments.every((segment) => !segment.unsafe);
}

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
  bind: (ref) => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${ref}\``,
  planIn: (folder) => `call todo op=init with workspace: "${folder}" (replace: true closes this plan's open tasks as replaced)`
};
var NATIVE_WORDING = {
  ...TODO_WORDING,
  leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
  retryTakeover: "ask the user to run /todo takeover with the task's text",
  takeOverFirst: "ask the user to run /todo takeover with the task's text",
  planUnder: (ticket) => `create each one with kata create --parent ${ticket}`,
  list: "omp's todo list",
  bind: (ref) => `the bare \`kata claim ${ref}\` or the user's \`/todo ref ${ref}\``,
  planIn: (folder) => `start the next session in ${folder}, or before a session's first plan ask the user to run /todo workspace ${folder}`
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

// core/mcp.ts
var MCP_VERBS = ["claim", "close", "create", "show", "search", "list", "next", "comment"];
var VERB_NAME = /(?:^|[^a-z0-9])kata_([a-z]+)$/i;
function kataTool(tool) {
  const match = VERB_NAME.exec(tool), word = match?.[1].toLowerCase();
  const verb = MCP_VERBS.find((known) => known === word);
  return match && verb ? { prefix: tool.slice(0, tool.length - match[1].length - "kata_".length), verb } : undefined;
}
var mcpVerb = (tool) => kataTool(tool)?.verb;

// core/shell.ts
var VALUE_OPTIONS = new Set(["--body", "--body-file", "--message", "-m", "--comment", "--evidence", "--test", "--commit", "--pr", "--reviewed", "--reason", "--idempotency-key", "--parent", "--related", "--blocked-by", "--blocks", "--meta", "--owner", "--label", "--priority", "--if-match", "--if-value", "--if-from", "--workspace", "--project", "--teammate", "--as", "--for", "--format", "--daemon", "--title", "--ttl", "--since", "--kind", "--thread", "--until", "--reply", "--refute", "--supersede", "--re", "--to", "--repeat", "--timezone", "--confirm", "--expect-owner", "--docbank", "--duplicate-of", "--superseded-by", "--refs-from", "--poll-interval", "--timeout", "--connector", "--external", "--use", "--adopt", "--version", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "-o", "--output"]);
function shellOptions(words) {
  const options = new Map, occurrences = new Map, args = [];
  for (let i = 0;i < words.length; i++) {
    const word = words[i];
    if (word.value === "--") {
      args.push(...words.slice(i + 1).map((w) => w.value));
      break;
    }
    const flag = word.value.split("=")[0];
    if (word.value.startsWith("-")) {
      if (VALUE_OPTIONS.has(flag) && !word.value.includes("=") && words[i + 1])
        options.set(flag, [word, words[++i]]);
      else
        options.set(flag, [word]);
      occurrences.set(flag, [...occurrences.get(flag) || [], options.get(flag)]);
    } else
      args.push(word.value);
  }
  const value = (key) => {
    const pair = options.get(key);
    return pair?.[1]?.value ?? pair?.[0]?.value.slice(key.length + 1);
  };
  return { options, occurrences, args, value };
}
var REF_AFTER = Object.fromEntries([
  ..."assign unassign claim close comment delete edit notify deadline schedule purge restore reopen status show".split(" ").map((key) => [key, "one"]),
  ["wait", "all"],
  ["move", "move"],
  ["comment edit", "one"],
  ..."add rm".split(" ").map((op) => [`label ${op}`, "one"]),
  ..."get set unset".split(" ").map((op) => [`meta ${op}`, "one"]),
  ..."bind show reconcile pause resume resolve-field resolve-comment unbind".split(" ").map((op) => [`bridge ${op}`, "one"]),
  ..."acquire renew release force-release steal".split(" ").map((op) => [`federation lease ${op}`, "one"]),
  ..."link add get rm ls".split(" ").map((op) => [`docbank attachments ${op}`, "one"])
]);
var REF_OPTIONS = ["--parent", "--related", "--blocked-by", "--blocks", "--remove-parent", "--remove-related", "--remove-blocked-by", "--remove-blocks", "--issue", "--duplicate-of", "--superseded-by"];
function callRefs(words) {
  const refs = new Set;
  const add = (value, qualifiedOnly = false) => {
    for (const part of value.split(",")) {
      const ref = part.trim();
      if (QUALIFIED_REF_ONLY.test(ref) || !qualifiedOnly && SHORT_ID_ONLY.test(ref))
        refs.add(ref);
    }
  };
  for (const word of words)
    add(word.value.replace(/^--[^=]+=([^]*)$/, "$1"), true);
  const parsed = shellOptions(words);
  for (const option of REF_OPTIONS)
    for (const pair of parsed.occurrences.get(option) ?? [])
      add(pair[1]?.value ?? pair[0].value.slice(option.length + 1));
  const key = Object.keys(REF_AFTER).sort((a, b) => b.length - a.length).find((key) => key.split(" ").every((part, index) => parsed.args[index] === part));
  if (key) {
    const operands = parsed.args.slice(key.split(" ").length), arity = REF_AFTER[key];
    for (const value of arity === "one" ? operands.slice(0, 1) : arity === "move" ? operands.slice(0, -1) : operands)
      add(value);
  }
  return [...refs];
}
function splice(command, edits) {
  const cuts = edits.filter((edit) => edit.end > edit.start);
  const kept = edits.filter((edit) => !cuts.some((cut) => cut !== edit && cut.start <= edit.start && edit.start < cut.end && edit.end <= cut.end));
  for (const edit of kept.sort((a, b) => b.start - a.start))
    command = command.slice(0, edit.start) + edit.value + command.slice(edit.end);
  return command;
}
function provenSegments(command, callFolder) {
  const segments = commandSegments(command);
  const places = segmentFolders(segments, callFolder);
  const suffix = [];
  let next;
  for (let index = segments.length - 1;index >= 0; index--) {
    const part = segments[index];
    if (part.depth > 0)
      continue;
    if (next === undefined && !part.words.length && !part.holdsRedirection && ["", ";", `
`].includes(part.end))
      continue;
    next = part.end === "(" ? next ?? true : next === undefined ? ["", ";", `
`].includes(part.end) : part.end === "&&" && next;
    suffix[index] = next;
  }
  const found = [];
  for (let index = 0;index < segments.length; index++) {
    const { words, depth } = segments[index];
    const context = commandContext(words);
    if (!context)
      continue;
    const { dir, before } = places[index];
    const proven = !depth && !["||", "|", "|&"].includes(before) && !words.slice(0, context.index).some((w) => w.value === "!") && suffix[index];
    found.push({ words, context, proven: !!proven, dir });
  }
  return found;
}
var IDENTITY_VARS = new Set(["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"]);
var FOLDER_COMMANDS = new Set(["init", "doctor"]);
var OWN_STORE = new Set(["KATA_HOME", "KATA_SERVER", "KATA_DSN"]);
var PROGRAM_PREFIXES = new Set(["env", "/usr/bin/env", "nohup", "exec", "timeout"]);
var SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
var ACTOR_VARS = new Set(["KATA_AUTHOR", "USER"]);
var plainValue = (word, name) => word.value.startsWith(`${name}=`) ? word.value.slice(name.length + 1) : undefined;
var PRINTERS = new Set(["which", "realpath", "readlink", "echo"]);
var MAX_NESTING = 32;
var MAX_PROGRAM = 256;
function closesAtEnd(source) {
  const text = /^(["']).*\1$/s.test(source) ? source.slice(1, -1) : source;
  if (!text.startsWith("${"))
    return false;
  let depth = 0, parens = 0;
  for (let n = 0;n < text.length; n++) {
    const char = text[n];
    if (char === "\\")
      n++;
    else if (char === "'") {
      n = text.indexOf("'", n + 1);
      if (n < 0)
        return false;
    } else if (char === '"') {
      for (n++;n < text.length && text[n] !== '"'; n++)
        if (text[n] === "\\")
          n++;
    } else if (char === "$" && text[n + 1] === "(") {
      parens++;
      n++;
    } else if (parens) {
      if (char === "(")
        parens++;
      else if (char === ")")
        parens--;
    } else if (char === "$" && text[n + 1] === "{") {
      depth++;
      n++;
    } else if (char === "}" && --depth === 0)
      return n === text.length - 1;
  }
  return false;
}
function substitutionLayout(segments) {
  const children = new Map, lastWords = new Map, next = new Int32Array(segments.length).fill(-1);
  const latest = [], start = [], tail = [], pending = [];
  segments.forEach(({ depth, fresh, end, words }, at) => {
    while (pending.length && segments[pending[pending.length - 1]].depth > depth)
      pending.pop();
    if (pending.length && segments[pending[pending.length - 1]].depth === depth)
      next[pending.pop()] = at;
    pending.push(at);
    if (fresh && depth > 0) {
      start[depth] = at;
      delete tail[depth];
      const owner = latest[depth - 1];
      if (owner !== undefined) {
        const list = children.get(owner);
        if (list)
          list.push(at);
        else
          children.set(owner, [at]);
      }
    }
    if (words.length)
      tail[depth] = at;
    if (end === ")" && depth > 0 && start[depth] !== undefined && tail[depth] !== undefined)
      lastWords.set(start[depth], tail[depth]);
    latest[depth] = at;
  });
  return { children, lastWords, next };
}
function kataShell({ basename, executable, vars }) {
  const isKata = (word) => word.endsWith("kata") && basename(word) === "kata" || word === executable || vars.some((name) => word === `$${name}` || word === `\${${name}}`);
  function commands(command, callFolder) {
    const found = [];
    for (const { words: segment, context, proven, dir } of provenSegments(command, callFolder)) {
      const word = segment[context.index];
      if (word && isKata(word.value))
        found.push({ executable: word, words: segment.slice(context.index + 1), assignments: context.assignments, directories: context.directories, inject: context.inject, proven, dir });
    }
    return found;
  }
  function folders(command, cwd) {
    return commands(command, cwd).flatMap((invocation) => {
      const folder = folderOf(invocation, shellOptions(invocation.words), cwd);
      return folder ? [folder] : [];
    });
  }
  function call(command, cwd) {
    const calls = commands(command, cwd).map((invocation) => {
      const parsed = shellOptions(invocation.words), [kind, first, second, third, fourth] = parsed.args;
      const attention = kind === "meta" && first === "set" && third === "work.attention" && fourth === "ok";
      return {
        kind,
        refs: callRefs(invocation.words),
        project: parsed.value("--project"),
        proven: invocation.proven,
        as: parsed.options.has("--as"),
        target: kind === "claim" ? first : attention ? second : undefined,
        closes: kind === "close" ? first : undefined,
        folder: folderOf(invocation, parsed, cwd)
      };
    });
    return { calls, lone: loneCommand(command) };
  }
  function variableCommand(command) {
    const set = new Map, segments = commandSegments(command), { children, lastWords, next } = substitutionLayout(segments), cursor = new Int32Array(segments.length);
    const closeAt = (first, ticks) => {
      const end = segments[lastWords.get(first) ?? -1]?.words.at(-1)?.end;
      return end === undefined ? -1 : command.indexOf(ticks ? "`" : ")", end);
    };
    const printsKata = (first, level) => {
      let at = first, filter = false;
      for (;; ) {
        const { words, end } = segments[at];
        const program = words[0] && words[0].end - words[0].start <= MAX_PROGRAM ? basename(words[0].value) : undefined;
        if (!program)
          return false;
        if (filter) {
          if (program !== "head" && program !== "tail")
            return false;
        } else {
          const flags = [];
          let n = 1;
          while (words[n] && (program === "echo" ? /^-[neE]+$/ : /^-/).test(words[n].value)) {
            flags.push(words[n++].value);
            if (flags.at(-1) === "--")
              break;
          }
          const listed = program === "command" ? flags.includes("-v") : program === "type" ? flags.some((flag) => /^-a*[pP][apP]*$/.test(flag)) : PRINTERS.has(program);
          if (!listed || !words[n] || !namesKata(words[n].value, at, words[n], level + 1))
            return false;
        }
        if (end === "|")
          filter = true;
        else if (end === "||")
          filter = false;
        else
          return end === "" || end === ")" || end === `
` && next[at] >= 0 && segments[next[at]].words.length === 0 && segments[next[at]].end === ")";
        at = next[at];
        if (at < 0)
          return false;
      }
    };
    const bodyOf = (at, word) => {
      const list = children.get(at);
      if (!list)
        return;
      let n = cursor[at];
      while (n < list.length && (segments[list[n]].words[0]?.start ?? -1) < word.start)
        n++;
      cursor[at] = n;
      const start = n < list.length ? segments[list[n]].words[0]?.start : undefined;
      return start !== undefined && start < word.end ? list[n] : undefined;
    };
    const namesKata = (text, at, word, level = 0) => {
      if (text === undefined || level > MAX_NESTING)
        return false;
      const defaults = /\$\{\w+:?[-=]/y;
      let pos = text.length - text.trimStart().length, opens = 0;
      for (;; ) {
        defaults.lastIndex = pos;
        if (!defaults.test(text))
          break;
        pos = defaults.lastIndex;
        opens++;
      }
      if (text.startsWith("$(", pos) || text[pos] === "`") {
        const ticks = text[pos] === "`", body = bodyOf(at, word);
        if (body === undefined || !printsKata(body, level))
          return false;
        let close = closeAt(body, ticks);
        if (close < 0)
          return false;
        const quotes = () => {
          while (command[close + 1] === '"' || command[close + 1] === "'")
            close++;
        };
        quotes();
        for (let n = 0;n < opens; n++) {
          if (command[++close] !== "}")
            return false;
          quotes();
        }
        return close + 1 >= word.end || /\s/.test(command[close + 1]);
      }
      let end = pos, depth = 0, first = -1;
      for (;end < text.length; end++) {
        const char = text[end];
        if (char === "$" && text[end + 1] === "{") {
          depth++;
          end++;
        } else if (char === "}") {
          if (depth)
            depth--;
          else if (opens)
            break;
        } else if (depth === 0 && first < 0 && /\s/.test(char)) {
          first = end;
          if (!opens)
            break;
        }
      }
      if (!isKata(text.slice(pos, first < 0 ? end : first)))
        return false;
      if (!opens)
        return true;
      for (let n = 0;n < opens; n++)
        if (text[end + n] !== "}")
          return false;
      return text[end + opens] === undefined || /\s/.test(text[end + opens]);
    };
    for (let at = 0;at < segments.length; at++) {
      const { words, end } = segments[at];
      const context = commandContext(words);
      const setter = SETTERS.has(words[0]?.value);
      if (context && !setter) {
        const word = words[context.index], plain = /^\$(?:(\w+)|\{(\w+)(?:\[[@*0-9]+\])?\})$/.exec(word.value);
        const name = plain ? plain[1] ?? plain[2] : /^\$\{(\w+):?[-=]/.exec(word.value)?.[1];
        if (name && (plain ? set.get(name) : closesAtEnd(command.slice(word.start, word.end)) && (set.get(name) || namesKata(word.value, at, word))))
          return name;
        continue;
      }
      for (const word of words)
        if (ASSIGNMENT.test(word.value))
          set.set(assignedName(word.value), namesKata(word.value.slice(word.value.indexOf("=") + 1), at, word));
      const last = words.at(-1)?.value, element = segments[at + 1]?.words[0];
      if (end === "(" && last && /^[A-Za-z_]\w*=$/.test(last))
        set.set(assignedName(last), segments[at + 1]?.fresh === true && element !== undefined && namesKata(element.value, at + 1, element));
    }
    return;
  }
  function builtinVerb(words, index) {
    const name = words[index].value;
    return /^mcp__/.test(name) && !words.slice(0, index).some((word) => PROGRAM_PREFIXES.has(word.value)) ? mcpVerb(name) : undefined;
  }
  function mcpCommands(command) {
    const found = [];
    for (const { words, context, proven } of provenSegments(command)) {
      const verb = builtinVerb(words, context.index);
      if (!verb)
        continue;
      const rest = words.slice(context.index + 1), parsed = shellOptions(rest), named = [...parsed.args.filter((arg) => !arg.startsWith("@")), parsed.value("--ref") ?? ""];
      for (const word of rest) {
        try {
          const input = JSON.parse(word.value);
          if (typeof input?.ref === "string")
            named.push(input.ref);
        } catch {}
      }
      found.push({ verb, words: verb === "create" || verb === "next" ? [] : named.filter(Boolean), proven });
    }
    return found;
  }
  function mcpDelegate(command, teammate) {
    const edits = [];
    for (const { words, context } of provenSegments(command)) {
      const word = words[context.index], verb = builtinVerb(words, context.index);
      if (verb !== "create" && verb !== "comment")
        continue;
      const pin = teammateEdits(command, shellOptions(words.slice(context.index + 1)), teammate);
      edits.push(...pin.edits);
      if (pin.flag)
        edits.push({ start: word.end, end: word.end, value: pin.flag });
    }
    return splice(command, edits);
  }
  function prefixEdit(invocation, vars) {
    const assignments = Object.entries(vars).map(([name, value]) => `${name}=${quote(value)}`).join(" ");
    if (!assignments)
      return [];
    const { at, raw } = invocation.inject;
    return [{ start: at, end: at, value: `${raw ? assignments : `env ${assignments}`} ` }];
  }
  function owedPair(invocation, args, transcript) {
    const pair = transcript && closeEnv(transcript.env, args, transcript.agent, transcript.id);
    if (!pair)
      return;
    const set = new Map(invocation.assignments.map((word) => [assignedName(word.value), word.value.slice(word.value.indexOf("=") + 1)]));
    return Object.entries(pair).every(([name, value]) => set.get(name) === value) ? undefined : pair;
  }
  function withTranscript(command, transcript, extraEnv = {}) {
    return splice(command, commands(command).flatMap((invocation) => prefixEdit(invocation, { ...owedPair(invocation, shellOptions(invocation.words).args, transcript), ...extraEnv })));
  }
  function identityAssignment(command, pinned = {}) {
    const identity = (word) => {
      if (!ASSIGNMENT.test(word.value))
        return;
      const name = assignedName(word.value);
      return IDENTITY_VARS.has(name) && (pinned[name] === undefined || plainValue(word, name) !== pinned[name]) ? name : undefined;
    };
    for (const invocation of commands(command)) {
      for (const word of invocation.assignments) {
        const name = identity(word);
        if (name)
          return name;
      }
    }
    for (const segment of commandSegments(command)) {
      const words = segment.words.filter((word) => !RESERVED.has(word.value));
      const first = words.findIndex((word) => !ASSIGNMENT.test(word.value));
      const set = first < 0 ? words : SETTERS.has(words[first].value) ? words.slice(first + 1) : [];
      for (const word of set) {
        const name = identity(word);
        if (name)
          return name;
      }
    }
    return;
  }
  function folderOf(invocation, parsed, cwd) {
    return invocation.dir === null ? undefined : [invocation.dir || cwd, ...invocation.directories, parsed.value("--workspace") || "."];
  }
  function pinsToPlan(invocation, parsed, binding, where, inited) {
    const folder = where && folderOf(invocation, parsed, where.cwd), key = folder && where.resolve(folder);
    if (key && parsed.args[0] === "init")
      inited.add(key);
    if (FOLDER_COMMANDS.has(parsed.args[0]) || parsed.options.has("--daemon"))
      return false;
    if (invocation.assignments.some((word) => OWN_STORE.has(assignedName(word.value))))
      return false;
    if (key && [...inited].some((made) => where.within(key, made)))
      return false;
    const project = folder && where.projectAt(folder);
    return !project || project === projectOf(binding.parent) || project === where.workspaceProject;
  }
  function teammateEdits(command, parsed, teammate) {
    const own = parsed.occurrences.get("--teammate") ?? [], edits = [];
    if (own.length === 1 && parsed.value("--teammate") === teammate)
      return { edits, flag: "" };
    for (const previous of own) {
      let start = previous[0].start, end = previous[0].end;
      for (const word of previous.slice(1)) {
        if (command.slice(end, word.start).trim()) {
          edits.push({ start, end, value: "" });
          start = word.start;
        }
        end = word.end;
      }
      edits.push({ start, end, value: "" });
    }
    return { edits, flag: ` --teammate ${quote(teammate)}` };
  }
  function delegateEdits(command, teammate, binding, transcript, extraEnv, where) {
    const assigned = identityAssignment(command, extraEnv);
    if (assigned)
      throw new Error(`Kata subagents keep the current actor, and the plugin sets your identity. Do not assign ${assigned}; KATA_AUTHOR, KATA_TEAMMATE and KATA_INBOX_USER are not permitted.`);
    const edits = [], inited = new Set;
    for (const invocation of commands(command, where?.cwd)) {
      const parsed = shellOptions(invocation.words);
      if (parsed.options.has("--as"))
        throw new Error("Kata subagents keep the current actor. Use your assigned --teammate; --as is not permitted.");
      const pin = teammateEdits(command, parsed, teammate);
      edits.push(...pin.edits);
      let flags = pin.flag;
      if (binding && pinsToPlan(invocation, parsed, binding, where, inited)) {
        if (!parsed.options.has("--workspace"))
          flags += ` --workspace ${quote(binding.workspace)}`;
        if (!parsed.options.has("--project"))
          flags += ` --project ${quote(projectOf(binding.parent))}`;
      }
      if (flags)
        edits.push({ start: invocation.executable.end, end: invocation.executable.end, value: flags });
      const owed = Object.fromEntries(Object.entries(extraEnv).filter(([name, value]) => !invocation.assignments.some((word) => plainValue(word, name) === value)));
      edits.push(...prefixEdit(invocation, { ...owedPair(invocation, parsed.args, transcript), ...owed }));
    }
    return edits;
  }
  return {
    commands,
    variableCommand,
    call,
    folders,
    withTranscript,
    identityAssignment,
    mcpCommands,
    mcpDelegate,
    delegate: (command, teammate, binding, transcript, extraEnv = {}, where) => splice(command, delegateEdits(command, teammate, binding, transcript, extraEnv, where)),
    useExecutable: (command) => executable === "kata" ? command : splice(command, commands(command).filter((invocation) => invocation.executable.value === "kata").map((invocation) => ({ start: invocation.executable.start, end: invocation.executable.end, value: quote(executable) })))
  };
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
  const file = argString(event.toolCall?.args ?? {}, "Path");
  if (!root || !file)
    return;
  const absolute = path.resolve(root, file);
  return path.basename(absolute) === "task.md" && (absolute === path.join(root, "task.md") || absolute.startsWith(`${root}${path.sep}`)) ? absolute : undefined;
}
function applyEdit(current, args) {
  const whole = argString(args, "Content");
  if (whole !== undefined)
    return whole;
  const replacePairs = (text, pairs) => {
    const edits = [];
    for (const { target, replacement, scope } of pairs) {
      if (!target)
        continue;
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
        if (!multiple)
          break;
        at = text.indexOf(target, at + target.length);
      }
      if (!found)
        throw new Error(`edit target not found: ${target}`);
    }
    edits.sort((a, b) => b.start - a.start);
    for (let index = 1;index < edits.length; index += 1)
      if (edits[index - 1].start < edits[index].end)
        throw new Error("edit ranges overlap");
    for (const edit of edits)
      text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
    return text;
  };
  const replacementEntries = args.Edits;
  if (Array.isArray(replacementEntries)) {
    return replacePairs(current, replacementEntries.map((entry) => {
      const target = argString(entry, "Target") ?? "";
      const replacement = argString(entry, "Replacement") ?? "";
      return { target, replacement, scope: { ...args, ...entry, AllowMultiple: (entry.AllowMultiple ?? args.AllowMultiple) === true } };
    }));
  }
  const target = argString(args, "Target") ?? "";
  const replacement = argString(args, "Replacement") ?? "";
  return replacePairs(current, [{ target, replacement, scope: args }]);
}
function editPayloadRecognized(args) {
  if (argString(args, "Content") !== undefined)
    return true;
  const entries = args.Edits;
  if (Array.isArray(entries))
    return true;
  return argString(args, "Target") !== undefined || argString(args, "Replacement") !== undefined;
}
function editHasLineScope(value) {
  return value.StartLine !== undefined || value.EndLine !== undefined;
}
function ambiguousEditTarget(current, args) {
  const targets = [];
  const entries = args.Edits;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry && typeof entry === "object") {
        const value = argString(entry, "Target");
        if (value)
          targets.push({ value, scoped: editHasLineScope(entry) || editHasLineScope(args), multiple: (entry.AllowMultiple ?? args.AllowMultiple) === true });
      }
    }
  } else {
    const value = argString(args, "Target");
    if (value)
      targets.push({ value, scoped: editHasLineScope(args), multiple: args.AllowMultiple === true });
  }
  return targets.some(({ value, scoped, multiple }) => !scoped && !multiple && current.indexOf(value) !== current.lastIndexOf(value));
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
var sharedRefsPath = () => path.join(dataRoot(), "antigravity-refs.json");
function sharedRefs() {
  try {
    const refs = JSON.parse(readFileSync(sharedRefsPath(), "utf8"));
    return Array.isArray(refs) ? refs.filter((ref) => typeof ref === "string") : [];
  } catch {
    return [];
  }
}
function rememberRefs(refs) {
  const merged = [...new Set([...sharedRefs(), ...refs])];
  const target = sharedRefsPath();
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(merged));
  renameSync(temporary, target);
}
function emptyState() {
  return { tasks: [], refs: {}, children: {}, settled: {}, adopted: {} };
}
function load(id) {
  try {
    const state = JSON.parse(readFileSync(statePath(id), "utf8"));
    const pending = state.pending ? {
      tasks: state.pending.tasks ?? [],
      refs: state.pending.refs ?? {},
      settle: state.pending.settle ?? [],
      reopen: state.pending.reopen ?? [],
      adopted: state.pending.adopted ?? state.adopted ?? {},
      created: state.pending.created ?? []
    } : undefined;
    const retry = state.retry ? { reopen: state.retry.reopen ?? [], settle: state.retry.settle ?? [], created: state.retry.created ?? [] } : undefined;
    return { ...emptyState(), ...state, tasks: state.tasks ?? [], refs: state.refs ?? {}, children: state.children ?? {}, settled: state.settled ?? {}, adopted: state.adopted ?? {}, pending, retry };
  } catch {
    return emptyState();
  }
}
function withStateLock(run) {
  const lock = path.join(dataRoot(), ".state.lock");
  const owner = `${process.pid}.${Math.random().toString(36).slice(2)}`;
  const ownerFile = path.join(lock, "owner");
  mkdirSync(dataRoot(), { recursive: true });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let acquired = false;
  for (let attempt = 0;attempt < 100; attempt += 1) {
    try {
      mkdirSync(lock);
      writeFileSync(ownerFile, owner, { flag: "wx" });
      acquired = true;
      break;
    } catch {
      try {
        if (readFileSync(ownerFile, "utf8") === owner)
          rmSync(lock, { recursive: true, force: true });
      } catch {}
      try {
        const stale = Date.now() - statSync(lock).mtimeMs > 5000;
        let ownerAlive = false;
        try {
          const lockOwner = readFileSync(ownerFile, "utf8").trim().split(".", 1)[0];
          const pid = Number(lockOwner);
          if (Number.isInteger(pid) && pid > 0) {
            process.kill(pid, 0);
            ownerAlive = true;
          }
        } catch {}
        if (stale && !ownerAlive) {
          const stale = `${lock}.${owner}.stale`;
          try {
            renameSync(lock, stale);
            rmSync(stale, { recursive: true, force: true });
          } catch {}
        }
      } catch {}
      Atomics.wait(wait, 0, 0, 2);
    }
  }
  if (!acquired)
    throw new Error("Timed out waiting for the Antigravity state lock.");
  try {
    return run();
  } finally {
    try {
      if (readFileSync(ownerFile, "utf8") === owner)
        rmSync(lock, { recursive: true, force: true });
    } catch {}
  }
}
function saveUnlocked(id, state) {
  try {
    const current = JSON.parse(readFileSync(statePath(id), "utf8"));
    for (const [key, child] of Object.entries(current.children ?? {})) {
      const next = state.children[key];
      if (child.status === "done" && next?.status === "assigned" && child.conversationId === next.conversationId)
        state.children[key] = child;
    }
  } catch {}
  const target = statePath(id);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2));
  renameSync(temporary, target);
  rememberRefs([...Object.values(state.refs), ...Object.values(state.pending?.refs ?? {})]);
}
function save(id, state) {
  withStateLock(() => saveUnlocked(id, state));
}
function conversationIds(value, out = []) {
  if (typeof value === "string") {
    const created = /Created the following subagent:\s*(.*)$/is.exec(value);
    if (created) {
      const payload = created[1].trim();
      if (payload.startsWith("{") || payload.startsWith("[")) {
        try {
          conversationIds(JSON.parse(payload), out);
        } catch {}
      }
      const jsonId = /["']conversation[_-]?id["']\s*:\s*["']([^"']+)["']/i.exec(payload);
      if (jsonId?.[1])
        out.push(jsonId[1]);
      else {
        const plain = /^[`'\"]?([A-Za-z0-9][^\s`'\",;}]*)/.exec(payload);
        if (plain?.[1])
          out.push(plain[1]);
      }
    }
    return [...new Set(out)];
  }
  if (!value || typeof value !== "object")
    return out;
  if (Array.isArray(value)) {
    for (const item of value)
      conversationIds(item, out);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if ((key === "conversationId" || key === "conversation_id") && typeof child === "string" && child)
      out.push(child);
    else if (child && typeof child === "object")
      conversationIds(child, out);
  }
  return [...new Set(out)];
}
function releaseChildConversation(conversationId, event) {
  const args = event?.toolCall?.args ?? {};
  const recipient = argString(args, "Recipient", "recipient", "To", "to");
  const root = argString(event ?? {}, "rootConversationId", "root_conversation_id", "parentConversationId", "parent_conversation_id") ?? argString(args, "RootConversationId", "rootConversationId", "RootConversation", "root");
  return withStateLock(() => {
    let released = false;
    let files = [];
    try {
      files = readdirSync(dataRoot()).filter((file) => file.endsWith(".json") && file !== "antigravity-refs.json");
    } catch {
      return false;
    }
    for (const file of files) {
      const parentId = file.slice(0, -".json".length);
      if (event?.toolCall?.name === "send_message" && recipient !== parentId && root !== parentId)
        continue;
      const state = load(parentId);
      let changed = false;
      for (const child of Object.values(state.children)) {
        if (child.status === "assigned" && child.conversationId === conversationId) {
          child.status = "done";
          changed = released = true;
        }
      }
      if (changed)
        saveUnlocked(parentId, state);
    }
    return released;
  });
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
function createIssue(item, cwd, conversationId, identity, afterRef) {
  const encodedIdentity = Buffer.from(identity, "utf8").toString("base64url");
  const key = `antigravity:${conversationId}:${encodedIdentity}${afterRef ? `:after:${afterRef}` : ""}`;
  const result = kata(["create", "--json", "--force-new", "--priority", "none", "--body", "Antigravity task", "--idempotency-key", key, "--", item.content], cwd);
  if (result.code !== 0) {
    try {
      const parsed = JSON.parse(result.stdout || result.stderr);
      const error = parsed.error;
      const code = error?.code ?? parsed.code;
      const uid = error?.data?.uid ?? parsed.data?.uid;
      if (code === "idempotency_deleted" && typeof uid === "string") {
        return { deleted: uid, error: String(error?.message ?? (result.stderr.trim() || "Kata idempotency key refers to a deleted issue.")) };
      }
    } catch {}
    return { error: result.stderr.trim() || `kata create exited with status ${result.code}` };
  }
  const ref = issueRef(result.stdout);
  let replayed = false;
  let status;
  try {
    const parsed = JSON.parse(result.stdout);
    replayed = Boolean(parsed.original_event);
    const value = parsed.issue?.status ?? parsed.data?.issue?.status ?? parsed.data?.status;
    if (typeof value === "string")
      status = value.toLowerCase();
  } catch {}
  return ref ? { ref, replayed, status } : { error: "Kata create returned no issue ref." };
}
function createOpenIssue(item, cwd, conversationId, identity) {
  let after;
  for (let attempt = 0;attempt < 8; attempt += 1) {
    const created = createIssue(item, cwd, conversationId, identity, after);
    if (created.deleted) {
      after = `deleted:${created.deleted}`;
      continue;
    }
    if (created.error || !created.ref)
      return { error: created.error || `Kata create returned no issue ref for '${item.content}'.` };
    let status = created.status;
    if (created.replayed) {
      const checked = ensureOpenRef(created.ref, cwd, false);
      if (!checked.error)
        status = checked.status;
      else if (!status)
        return { error: checked.error };
    }
    if (status !== "closed")
      return { ref: created.ref, replayed: created.replayed };
    after = created.ref;
  }
  return { error: `Kata replayed closed refs for '${item.content}' and could not create a fresh open issue.` };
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
    if (String(parsed.issue?.status ?? "").toLowerCase() === "closed")
      return { closed: false };
  } catch {}
  const result = kata([
    "close",
    ref,
    "--wontfix",
    "--message",
    "Removed from the Antigravity task plan before completion; no work is requested by this plan anymore."
  ], cwd);
  return result.code === 0 ? { closed: true } : { closed: false, error: result.stderr.trim() || `kata close exited with status ${result.code}` };
}
function taskIdentity(item, index, tasks) {
  const occurrence = tasks.slice(0, index).filter((candidate) => candidate.phase === item.phase && candidate.content === item.content).length;
  return `${item.phase}\x00${item.content}\x00${occurrence}`;
}
function identities(tasks) {
  return new Map(tasks.map((item, index) => [item, taskIdentity(item, index, tasks)]));
}
function mirror(state, proposed, cwd) {
  const next = parseTask(proposed);
  const prior = state.tasks;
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
  const priorIds = identities(prior);
  const nextIds = identities(next);
  const claimed = new Set;
  const exactMatches = new Map;
  for (const item of next) {
    const exact = prior.find((candidate) => priorIds.get(candidate) === nextIds.get(item));
    if (exact) {
      exactMatches.set(item, exact);
      claimed.add(exact);
    }
  }
  const matched = new Map;
  const priorFor = (item) => {
    if (matched.has(item))
      return matched.get(item);
    const exact = exactMatches.get(item);
    if (exact) {
      matched.set(item, exact);
      return exact;
    }
    const sameContent = prior.filter((candidate) => !claimed.has(candidate) && candidate.content === item.content);
    const fallback = sameContent.length === 1 ? sameContent[0] : undefined;
    if (fallback)
      claimed.add(fallback);
    matched.set(item, fallback);
    return fallback;
  };
  for (const item of next) {
    const old = priorFor(item) ?? prior.find((candidate) => !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref)
      item.ref = old.ref;
    if (item.status !== "done")
      continue;
    if (item.ref && state.settled?.[item.ref]) {
      return { decision: "deny", reason: `Kata ref ${item.ref} was already settled by this hook and cannot be marked [x].` };
    }
    if (!(old?.status === "done" && old.ref === item.ref)) {
      const reason = closeGuard(item.ref, cwd);
      if (reason)
        return { decision: "deny", reason };
    }
  }
  for (const item of next) {
    const old = priorFor(item) ?? prior.find((candidate) => !!item.ref && candidate.ref === item.ref);
    if (!item.ref && old?.ref)
      item.ref = old.ref;
  }
  const settle = prior.flatMap((old) => {
    if (!old.ref || old.status === "done" || adoptedRefs[old.ref])
      return [];
    const retained = next.some((item) => item.ref === old.ref);
    if (retained)
      return [];
    return [old.ref];
  });
  const reopen = next.flatMap((item) => item.ref && state.settled?.[item.ref] && item.status !== "done" ? [item.ref] : []);
  const refs = Object.fromEntries(next.flatMap((item) => item.ref ? [[nextIds.get(item), item.ref]] : []));
  return { next: { tasks: next, refs, settle, reopen, adopted: adoptedRefs, created: [] } };
}
function createPendingTasks(plan, cwd, conversationId, settled) {
  for (const [index, item] of plan.tasks.entries()) {
    if (item.ref || item.status === "done")
      continue;
    const identity = taskIdentity(item, index, plan.tasks);
    const created = createOpenIssue(item, cwd, conversationId, identity);
    if (created.error || !created.ref)
      return created.error || `Kata create returned no issue ref for '${item.content}'.`;
    const ref = created.ref;
    item.ref = ref;
    plan.refs[identity] = ref;
    if (!created.replayed)
      plan.created.push(ref);
  }
  return;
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
  const writeTool = event.toolCall?.name === "write_file";
  const entries = args.Edits;
  const replacements = Array.isArray(entries) ? entries.map((entry) => argString(entry, "Replacement") ?? "").join(`
`) : undefined;
  return {
    file: argString(args, "Path"),
    text: writeTool ? argString(args, "Content") : replacements ?? argString(args, "Replacement")
  };
}
var isWriteTool = (name) => name === "write_file";
var isEditTool = (name) => name === "edit_file";
function postWriteSucceeded(event) {
  if (event.error)
    return false;
  const result = event.result;
  if (result === false)
    return false;
  if (!result || typeof result !== "object")
    return true;
  if (result.success === false || result.ok === false || result.isError === true || result.failed === true)
    return false;
  if (typeof result.status === "string" && /^(?:error|failed|failure|denied)$/i.test(result.status))
    return false;
  return !result.error;
}
function gitMessageGuard(command, refs) {
  for (const segment of commandSegments(command)) {
    const text = [...segment.words.map((word) => word.value), ...segment.bodies].join(`
`);
    if (/\bgit(?:\s+[^;&|]*)?\s+(?:commit|merge|tag|notes)\b/i.test(text)) {
      const guard = refGuard(text, refs);
      if (guard)
        return guard;
    }
  }
  return;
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
    return { decision: "ask", overwrite: { [key]: values.map((value) => {
      const task = matchingTaskValue(state, value).task;
      if (!task)
        return value;
      const promptKey = Object.prototype.hasOwnProperty.call(value, "Prompt") ? "Prompt" : "prompt";
      return { ...value, [promptKey]: `${String(value[promptKey] ?? "")}${suffixFor(task)}` };
    }) } };
  }
  const task = bindings[0].task;
  const key = Object.prototype.hasOwnProperty.call(args, "Prompt") ? "Prompt" : "prompt";
  return { decision: "ask", overwrite: { [key]: `${String(args[key] ?? "")}${suffixFor(task)}` } };
}
function handle(event) {
  const ask = () => ({ decision: "ask" });
  const id = String(event.conversationId || "default");
  const state = load(id);
  const cwd = typeof event.cwd === "string" ? event.cwd : Array.isArray(event.workspacePaths) && typeof event.workspacePaths[0] === "string" ? event.workspacePaths[0] : process.cwd();
  const name = String(event.toolCall?.name ?? "");
  if (name === "send_message")
    releaseChildConversation(id, event);
  if (event.hookEventName === "PreToolUse" && name === "run_command") {
    const command = commandText(event);
    const refs = [...new Set([...Object.values(state.refs), ...sharedRefs()])];
    const shell = kataShell({ basename: (file) => path.basename(file), executable: process.env.KATA_EXECUTABLE || "kata", vars: [] });
    const transcriptOverride = [...command.matchAll(/\b(KATA_TRANSCRIPT_AGENT|KATA_TRANSCRIPT_SESSION_ID)=([^\s;&|]+)/gi)].some((match) => match[1].toUpperCase() === "KATA_TRANSCRIPT_AGENT" ? match[2].replace(/^['\"]|['\"]$/g, "") !== "antigravity" : match[2].replace(/^['\"]|['\"]$/g, "") !== id);
    const identityOverride = /\bkata\b/i.test(command) && (Boolean(shell.identityAssignment(command)) || transcriptOverride || /\bKATA_(?:ACTOR|USER|SESSION_ID)=/i.test(command) || /\bkata\b[\s\S]*--(?:as|teammate)(?:=|\s)/i.test(command));
    if (identityOverride)
      return { decision: "deny", reason: "Kata identity and transcript overrides are controlled by the Antigravity hook." };
    const guard = gitMessageGuard(command, refs);
    if (guard)
      return { decision: "deny", reason: guard };
    const transcript = { env: { get: (name) => process.env[name] }, agent: "antigravity", id };
    const routed = shell.withTranscript(command, transcript).replaceAll("env KATA_TRANSCRIPT_AGENT='antigravity'", "KATA_TRANSCRIPT_AGENT=antigravity").replaceAll("KATA_TRANSCRIPT_AGENT='antigravity'", "KATA_TRANSCRIPT_AGENT=antigravity");
    if (routed === command)
      return ask();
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
    if (guard)
      return { decision: "deny", reason: guard };
  }
  if (file && (isWriteTool(name) || isEditTool(name))) {
    if (event.hookEventName === "PostToolUse") {
      const writeSucceeded = postWriteSucceeded(event);
      if (writeSucceeded && (state.pending || state.retry)) {
        const pending = state.pending;
        if (pending) {
          const createError = createPendingTasks(pending, cwd, id, state.settled);
          if (createError) {
            save(id, state);
            return { decision: "deny", reason: createError };
          }
        }
        const retry = {
          reopen: [...state.retry?.reopen ?? [], ...pending?.reopen ?? []],
          settle: [...state.retry?.settle ?? [], ...state.retry?.created ?? [], ...pending?.settle ?? [], ...pending?.created ?? []],
          created: []
        };
        if (pending) {
          state.tasks = pending.tasks;
          state.refs = pending.refs;
          state.adopted = pending.adopted;
          delete state.pending;
        }
        const activeRefs = new Set(state.tasks.flatMap((item) => item.ref ? [item.ref] : []));
        retry.settle = retry.settle.filter((ref) => !activeRefs.has(ref));
        state.retry = retry;
        save(id, state);
        let retryError;
        for (const ref of [...retry.reopen]) {
          const result = ensureOpenRef(ref, cwd, true);
          if (result.error) {
            retryError ??= `Kata could not reopen ${ref}: ${result.error}`;
            continue;
          }
          delete state.settled?.[ref];
          retry.reopen = retry.reopen.filter((candidate) => candidate !== ref);
          save(id, state);
        }
        for (const ref of [...retry.settle]) {
          const result = settleRemoved(ref, cwd);
          if (result.error) {
            retryError ??= `Kata could not settle removed task ${ref}: ${result.error}`;
            continue;
          }
          if (result.closed) {
            state.settled ??= {};
            state.settled[ref] = "wontfix";
          }
          retry.settle = retry.settle.filter((candidate) => candidate !== ref);
          save(id, state);
        }
        if (retryError) {
          save(id, state);
          return { decision: "deny", reason: retryError };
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
    let proposed;
    try {
      proposed = applyEdit(current, event.toolCall?.args || {});
    } catch {
      return { decision: "deny", reason: "Antigravity edit target was not found in task.md or its ranges overlap." };
    }
    const result = mirror(state, proposed, cwd);
    if (event.hookEventName === "PreToolUse") {
      if (result.next) {
        if (state.pending?.created?.length) {
          state.retry ??= { reopen: [], settle: [], created: [] };
          const nextRefs = new Set(result.next.tasks.flatMap((item) => item.ref ? [item.ref] : []));
          state.retry.created.push(...state.pending.created.filter((ref) => !nextRefs.has(ref)));
        }
        state.pending = result.next;
      }
      save(id, state);
      const { next: _next, ...publicResult } = result;
      return Object.keys(publicResult).length ? publicResult : ask();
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
    return ask();
  }
  if (event.hookEventName === "PostToolUse" && name === "invoke_subagent") {
    const callId = typeof event.toolCall?.id === "string" ? event.toolCall.id : undefined;
    const keys = callId ? Object.keys(state.children).filter((key) => key === callId || key.startsWith(`${callId}:`)) : [];
    if (event.error) {
      for (const key of keys)
        delete state.children[key];
    } else if (keys.length) {
      const ids = conversationIds(event.result);
      if (!ids.length)
        for (const key of keys)
          state.children[key].status = "done";
      else
        keys.forEach((key) => {
          const entry = key.startsWith(`${callId}:`) ? Number(key.slice(`${callId}:`.length)) : 0;
          if (Number.isInteger(entry) && ids[entry])
            state.children[key].conversationId = ids[entry];
          else
            state.children[key].status = "done";
        });
    }
    save(id, state);
    return ask();
  }
  if (event.hookEventName === "Stop") {
    releaseChildConversation(id);
    const canceled = String(event.terminationReason ?? "").toUpperCase() === "USER_CANCELED";
    if (!canceled && !event.continuationActive && event.fullyIdle !== false) {
      for (const child of Object.values(state.children))
        if (child.status === "assigned")
          child.status = "done";
      save(id, state);
    }
    if (!canceled && !event.continuationActive && event.fullyIdle !== false && state.tasks.some((item) => item.status === "open" || item.status === "working")) {
      return { decision: "continue", reason: "The Kata plan still has open tasks. Continue until each is closed with evidence, then mark task.md items [x]." };
    }
  }
  return ask();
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
      process.stdout.write(JSON.stringify({ decision: "ask" }));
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
