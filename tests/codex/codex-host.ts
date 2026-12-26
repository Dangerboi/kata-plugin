import { expect } from "bun:test";
import { realKata, SESSION_INBOX_VARS, until } from "../support/kata-fixture";
import { assertIsolated, TEST_DEFAULTS } from "../support/isolation";
import { SCRUBBED_ENV } from "../../scripts/scrubbed-env";
import { kataWrapper, STOP_PARENT } from "../support/kata-wrapper";
import { payload, rolloutLine, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// The fake Kata, lead session and hook runners the tests/codex/codex-*.test.ts files share.
// Every Codex payload comes from tests/codex/fixtures/0.174.0 (recorded from a live Codex), overriding only what names the test's
// own session and the tool input or reply it is about. Every hook output is checked against Codex's generated output schema in `hook()`.

// A direct `bun test` is refused here, before anything is made in the temp dir: only the runner's throwaway root takes it.
assertIsolated();

const AUTHOR = "codex-builder";

/**
 * The environment a hook under test starts from, the same one `codexReal` gives a file's `process.env`, for the files that
 * have no real Kata too: the scrubbed variables gone, the test defaults, the session inbox off and the author set.
 */
export function hookEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_ENV) delete env[key];
  for (const key of SESSION_INBOX_VARS) env[key] = "0";
  return Object.assign(env, TEST_DEFAULTS, { KATA_AUTHOR: AUTHOR });
}

export type Real = ReturnType<typeof codexReal>;
/** A real Kata for a Codex test file: call it once at the top of the file, which gets its own store and daemon. */
export const codexReal = () => realKata({ prefix: "codex-hook", author: AUTHOR, project: "codextest" });
/** The qualified ref of the issue a `kata create --agent` made in codexReal's project: Kata 0.29.0 prints it so, an older one prints only the id. */
export const createdRef = (made: { stdout: string }) => `codextest#${/OK create (?:codextest#)?(\w+)(?!\S)/.exec(made.stdout)![1]}`;

export const E = {
  start: (over: Record<string, unknown> = {}) => payload("session-start.json", over),
  resume: (over: Record<string, unknown> = {}) => payload("session-start-resume.json", over),
  prompt: (over: Record<string, unknown> = {}) => payload("user-prompt-submit.json", over),
  stop: (over: Record<string, unknown> = {}) => payload("stop.json", over),
  end: (over: Record<string, unknown> = {}) => payload("session-end.json", over),
  planPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-update-plan.json", over),
  planPost: (over: Record<string, unknown> = {}) => payload("post-tool-use-update-plan.json", over),
  spawnPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-spawn-agent.json", over),
  subStart: (over: Record<string, unknown> = {}) => payload("subagent-start.json", over),
  subStop: (over: Record<string, unknown> = {}) => payload("subagent-stop.json", over),
  bashPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-bash.json", over),
  bashPost: (over: Record<string, unknown> = {}) => payload("post-tool-use-bash.json", over),
  childBashPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-bash-child.json", over),
  // PostCompact was not recorded: it is the UserPromptSubmit payload with the fields Codex's PostCompact input schema asks for instead of the prompt.
  compact: (over: Record<string, unknown> = {}) => { const { prompt: _prompt, permission_mode: _mode, ...rest } = payload("user-prompt-submit.json"); return { ...rest, hook_event_name: "PostCompact", trigger: "auto", ...over }; },
  patchPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-apply-patch.json", over),
};

export const inboxRequest = (message: string) => ({ ref: "demo#one", title: "Inbox item", from: "codex-builder", message });

export const writeInbox = (root: string, ...requests: unknown[]) => writeFileSync(path.join(root, "request"), JSON.stringify({ kata_api_version: 1, requests }));

export const POLLED = E.bashPost({ tool_input: { command: "true" }, tool_response: "" });

// A Codex home whose config enables update_plan, so no test depends on the machine's own ~/.codex. It sits in the runner's
// throwaway root, which the runner removes: a hook of this module's own would run after the first importing file only.
export const CONFIGURED_HOME = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "kata-codex-home-"));
writeFileSync(path.join(CONFIGURED_HOME, "config.toml"), "[tools.update_plan]\nenabled = true\n");

// Codex's generated output schema for each event; SessionEnd has none, so its hook must print nothing.
export const OUTPUT_SCHEMA: Record<string, string | undefined> = {
  SessionStart: "session-start.command.output.schema.json", UserPromptSubmit: "user-prompt-submit.command.output.schema.json",
  PreToolUse: "pre-tool-use.command.output.schema.json", PostToolUse: "post-tool-use.command.output.schema.json",
  PostCompact: "post-compact.command.output.schema.json", SubagentStart: "subagent-start.command.output.schema.json", SubagentStop: "subagent-stop.command.output.schema.json", Stop: "stop.command.output.schema.json",
};

// Every output the hook prints must be one Codex accepts for that event.
export function hook(root: string, env: NodeJS.ProcessEnv, event: Record<string, unknown>) {
  const result = spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], {
    cwd: path.resolve(import.meta.dir, "../.."), input: JSON.stringify(event), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...env },
  });
  acceptedByCodex(event, result.stdout);
  return result;
}

export function acceptedByCodex(event: Record<string, unknown>, stdout: string) {
  if (!stdout) return;
  const file = OUTPUT_SCHEMA[String(event.hook_event_name)];
  expect(file, `${String(event.hook_event_name)} takes no output`).toBeDefined();
  expect(validate(schemaOf(file!), JSON.parse(stdout)), stdout).toEqual([]);
}

// A hook running beside the test, for the scenarios in which hooks overlap or the test must act while one is held up: `done` settles with its result once it exits.
export interface RunningHook { child: ChildProcess; done: Promise<{ status: number | null; stdout: string; stderr: string }> }

export function startHook(env: NodeJS.ProcessEnv, event: Record<string, unknown>, shArgs = ["plugins/codex/src/run.sh", "hook"]): RunningHook {
  const child = spawn("sh", shArgs, { cwd: path.resolve(import.meta.dir, "../.."), env: { CODEX_HOME: CONFIGURED_HOME, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.end(JSON.stringify(event));
  const { promise: exited, resolve } = Promise.withResolvers<number | null>();
  child.on("close", resolve);
  const done = (async () => { const status = await exited; acceptedByCodex(event, stdout); return { status, stdout, stderr }; })();
  return { child, done };
}

// A hook that answered within its budget leaves the fake's slow `kata show` polling; releasing the flag ends it, and waiting for it keeps it from outliving the file.
export function settleAndRemove(root: string) {
  rmSync(path.join(root, "slow-show"), { force: true });
  for (let i = 0; i < 50 && spawnSync("pgrep", ["-f", root]).status === 0; i++) spawnSync("sleep", ["0.1"]);
  rmSync(root, { recursive: true, force: true });
}

// A lead session whose plan has two open items, demo#ab12 and demo#cd34, under demo#par1.
export function planFixture(session: string, seed = true, titles = ["Count the files", "Write the docs"]) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-plan-"));
  const fake = path.join(root, "kata");
  const child = (id: string, title: string) => `{"short_id":"${id}","qualified_id":"demo#${id}","uid":"u-${id}","title":"${title}","status":"open","metadata":{"todo.phase":"Tasks"},"labels":[],"revision":1}`;
  // The teammate an assignment writes is what `show` of that item then reports.
  const item = (id: string, title: string) => `  "show demo#${id}"*) printf '{"issue":{"short_id":"${id}","qualified_id":"demo#${id}","uid":"u-${id}","title":"${title}","status":"open","owner":"codex-builder","metadata":{"todo.phase":"Tasks","teammate":"%s"%s},"labels":[],"revision":2},"children":[],"labels":[]}\\n' "$(cat "${root}/teammate-${id}" 2>/dev/null)" "$(sub=$(cat "${root}/subagent-${id}" 2>/dev/null); [ -z "$sub" ] || printf ',"codex.subagent_id":"%s"' "$sub")" ;;`;
  writeFileSync(fake, `#!/bin/sh
echo "$@" >> "${root}/log"
[ ! -f "${root}/daemon-down" ] || { printf '%s\\n' '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"selected daemon is unavailable while connecting","exit_code":7}}' >&2; exit 7; }
[ ! -f "${root}/fail-show" ] || [ "$1" != show ] || { echo 'error: boom' >&2; exit 1; }
[ ! -f "${root}/fail-comment" ] || [ "$1" != comment ] || { echo 'error: boom' >&2; exit 1; }
[ ! -f "${root}/slow-comment" ] || [ "$1" != comment ] || { n=0; while [ -f "${root}/slow-comment" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n+1)); done; }
[ ! -f "${root}/slow-show" ] || [ "$1" != show ] || { n=0; while [ -f "${root}/slow-show" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n+1)); done; }
[ ! -f "${root}/slow-ticket" ] || [ "$1 $2" != "show demo#zz77" ] || { n=0; while [ -f "${root}/slow-ticket" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n+1)); done; }
[ ! -f "${root}/brief-show" ] || [ "$1" != show ] || sleep 0.7
[ ! -f "${root}/show-delay" ] || [ "$1" != show ] || sleep "$(cat "${root}/show-delay")"
# demo#zz99 does not exist.
[ "$1 $2" = "show demo#zz99" ] && { echo 'error: issue demo#zz99 not found' >&2; exit 4; }
[ "$1 $2 $4" = "meta set teammate" ] && printf '%s' "$5" > "${root}/teammate-\${3#demo#}"
[ "$1 $2 $4" = "meta set codex.subagent_id" ] && { for last in "$@"; do :; done; printf '%s' "$last" > "${root}/subagent-\${3#demo#}"; }
[ "$1 $2 $4" = "meta unset codex.subagent_id" ] && rm -f "${root}/subagent-\${3#demo#}"
[ ! -f "${root}/release-teammate" ] || [ "$1 $2 $4" != "meta unset teammate" ] || : > "${root}/teammate-\${3#demo#}"
case "$1 $2" in
${item("ab12", titles[0])}
${item("cd34", titles[1])}
  inbox*) [ ! -f "${root}/fail-inbox" ] || exit 1; [ ! -f "${root}/request" ] || cat "${root}/request" ;;
  # Kata's hook status, when the test wrote one; the attention calls with the generation they ran under; the contract.
  "agent-hook status") f="${root}/hook-status"; case "$*" in *"--scope project"*) [ ! -f "${root}/hook-status-project" ] || f="${root}/hook-status-project" ;; esac; if [ -f "$f" ]; then cat "$f"; else printf '%s\\n' '{}'; fi ;;
  "agent-hook attention-native") echo "KATA_SESSION_ID=$KATA_SESSION_ID $*" >> "${root}/attention-calls"; pwd >> "${root}/attention-cwd"
    [ ! -f "${root}/slow-attention" ] || [ "$4" != start ] || sleep 2
    [ ! -f "${root}/slow-end" ] || [ "$4" != end ] || exec sleep "$(cat "${root}/slow-end")"
    [ ! -f "${root}/fail-attention" ] || { echo 'error: daemon unavailable' >&2; exit 1; }
    # An end Kata cannot be asked (exit 7), or refuses (exit 4, the issue is not found).
    [ ! -f "${root}/end-down" ] || [ "$4" != end ] || { printf '%s\\n' '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"selected daemon is unavailable while connecting","exit_code":7}}' >&2; exit 7; }
    [ ! -f "${root}/end-refused" ] || [ "$4" != end ] || { echo 'error: issue not found' >&2; exit 4; } ;;
  "agent-contract-hook --source") printf '%s\\n' '{"hookSpecificOutput":{"additionalContext":"<kata_contract>Fake contract</kata_contract>"}}' ;;
  create*) [ ! -f "${root}/fail-create" ] || { echo "boom" >&2; exit 1; }; printf '%s\\n' '{}' ;;
  projects*) printf '%s\\n' '{"projects":[{"name":"demo"}]}' ;;
  version*) [ ! -f "${root}/slow-version" ] || exec sleep "$(cat "${root}/slow-version")"; [ ! -f "${root}/fail-version" ] || exit 1; printf '{"kata_api_version":1,"version":"%s"}\\n' "$(cat "${root}/version" 2>/dev/null || echo 0.24.0)" ;;
  status*) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  show*) printf '%s\\n' '{"issue":{"short_id":"par1","qualified_id":"demo#par1","uid":"u-par1","title":"Parent","status":"open","metadata":{},"labels":[],"owner":"codex-builder","revision":1},"children":[${child("ab12", titles[0])},${child("cd34", titles[1])}],"labels":[]}' ;;
  list*) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  mkdirSync(path.join(root, "session"), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...hookEnv(), PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") };
  const lead = { session_id: session, cwd: root };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, ...lead });
  // The same hook with the inbox poll never due (a poll an hour apart) or always due (`0` checks on every result).
  const polling = (seconds: string) => (event: Record<string, unknown>) => hook(root, { ...env, KATA_INBOX_POLL_SECONDS: seconds }, { ...event, ...lead });
  const idle = polling("3600"), due = polling("0");
  // The lead's plan parent is the one a shell `kata claim` of it adopts.
  if (seed) {
    const claim = { tool_use_id: "seed-claim", tool_input: { command: "kata claim demo#par1" } };
    run(E.bashPre(claim));
    run(E.bashPost({ ...claim, tool_response: "OK claim par1\n" }));
  }
  const spawn = (id: string, taskName: string) => run(E.spawnPre({ tool_use_id: id, tool_input: { task_name: taskName, message: "gAAAAA…" } }));
  // The child's rollout, first line as Codex writes it, and its SubagentStart.
  // The rollout names the child and the lead, as Codex's does; `parent` overrides the lead's id.
  const rollout = (agentId: string, agentPath: string, parent = session) => {
    const transcript = path.join(root, `rollout-${agentId}.jsonl`);
    writeFileSync(transcript, `${rolloutLine(agentPath, { id: agentId, parent })}\n`);
    return transcript;
  };
  const start = (agentId: string, agentPath?: string, turn?: string) => {
    const transcript = agentPath ? rollout(agentId, agentPath) : path.join(root, `rollout-${agentId}.jsonl`);
    return run(E.subStart({ transcript_path: transcript, agent_id: agentId, agent_type: "default", ...turn ? { turn_id: turn } : {} }));
  };
  const stateFile = path.join(root, "session", `${session}.json`);
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  // What the fake Kata was asked, and the teammate an item's assignment set.
  const log = () => readFileSync(path.join(root, "log"), "utf8").split("\n").filter(Boolean);
  const teammate = (id: string) => readFileSync(path.join(root, `teammate-${id}`), "utf8");
  return { root, env, run, idle, due, spawn, start, rollout, stateFile, state, log, teammate, close: () => settleAndRemove(root) };
}

// The launcher as Codex runs it, with a PATH that holds sh and sed only and an empty HOME, so no Bun is found. Its two fixed install folders (/opt/homebrew, /usr/local) point at
// nothing in the copy: a machine that keeps Bun in one of them would otherwise always find one, and no Bun-less answer could be seen there.
export const CODEX_SRC = path.resolve(import.meta.dir, "../../plugins/codex/src");

export function bunlessLauncher(dir: string) {
  const bin = path.join(dir, "bin"), src = path.join(dir, "src");
  mkdirSync(bin, { recursive: true });
  mkdirSync(src);
  for (const tool of ["sh", "sed", "cat", "dirname"]) symlinkSync(Bun.which(tool)!, path.join(bin, tool));
  for (const script of ["hook.ts", "status.ts"]) symlinkSync(path.join(CODEX_SRC, script), path.join(src, script));
  const original = readFileSync(path.join(CODEX_SRC, "run.sh"), "utf8");
  const text = original.replaceAll("/opt/homebrew/bin/bun", "/nonexistent/bun").replaceAll("/usr/local/bin/bun", "/nonexistent/bun");
  expect(text).not.toBe(original);
  writeFileSync(path.join(src, "run.sh"), text);
  const script = path.join(src, "run.sh");
  const hook = (event: Record<string, unknown>, env: Record<string, string> = {}) => spawnSync(path.join(bin, "sh"), [script, "hook"], {
    input: JSON.stringify(event), encoding: "utf8", env: { PATH: bin, HOME: path.join(dir, "home"), ...env },
  });
  return { bin, script, hook, env: { PATH: bin, HOME: path.join(dir, "home") } };
}

// A fake Kata that answers `version --json` and `agent-hook status codex --json` (user and project scope), plus a Codex home and a data folder.
export function statusFixture(over: { version?: string; contract?: boolean; attention?: boolean; end?: boolean; config?: string | null } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-status-"));
  const kata = path.join(root, "kata"), home = path.join(root, "codex"), data = path.join(root, "data");
  const configured = JSON.stringify({ contract: over.contract ?? true, attention_start: over.attention ?? true, attention_end: over.end ?? over.attention ?? true });
  writeFileSync(kata, `#!/bin/sh
case "$1" in
  version) printf '%s\\n' '{"kata_api_version":1,"version":"${over.version ?? "0.26.0"}"}' ;;
  agent-hook) printf '%s\\n' '{"harnesses":[{"harness":"codex","configured":${configured}}]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(kata, 0o755);
  mkdirSync(home, { recursive: true });
  if (over.config !== null) writeFileSync(path.join(home, "config.toml"), over.config ?? "[tools.update_plan]\nenabled = true\n");
  const env = { ...hookEnv(), CODEX_HOME: home, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kata };
  const status = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => spawnSync("sh", ["plugins/codex/src/run.sh", "status", ...args], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...env, ...extra } }).stdout;
  return { root, home, data, env, status, close: () => rmSync(root, { recursive: true, force: true }) };
}

// Kata's hook status as `kata agent-hook status codex --json` prints it, with the entries configured at user scope.
export const hookStatus = (contract: boolean, attention: boolean, end = attention) => JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract, attention_start: attention, attention_end: end } }] });

export const attentionCalls = (root: string) => existsSync(path.join(root, "attention-calls")) ? readFileSync(path.join(root, "attention-calls"), "utf8").split("\n").filter(Boolean) : [];

// A lead whose attention the plugin writes: the switch on, no Kata hook, KATA_REF set and no inherited generation.
export function suppliedLead(session: string) {
  const f = planFixture(session, false);
  writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
  Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
  delete f.env.KATA_SESSION_ID;
  return f;
}

export const recordOf = (root: string, session: string) => { const file = path.join(root, "attention", `${session}.json`); return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined; };

// An event of another lead session than the fixture's.
export const runAs = (f: { root: string; env: NodeJS.ProcessEnv }, session: string, event: Record<string, unknown>) => hook(f.root, f.env, { ...event, session_id: session, cwd: f.root });

export const statusOf = (f: { root: string; env: NodeJS.ProcessEnv }) => spawnSync("sh", ["plugins/codex/src/run.sh", "status", "--data", f.root], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...f.env, CODEX_HOME: CONFIGURED_HOME } }).stdout;

export const endCalls = (root: string) => attentionCalls(root).filter(call => call.split(" ")[4] === "end");

// The hooks keep a proved Kata release for its executable until the file changes: a test that changes what the fake answers `version` touches it.
export const askVersionAgain = (root: string) => { const later = new Date(Date.now() + 60_000); utimesSync(path.join(root, "kata"), later, later); };

export const flag = (root: string, name: string, on: boolean) => { if (on) writeFileSync(path.join(root, name), ""); else rmSync(path.join(root, name), { force: true }); };

// A session that ran its last hook `hours` ago: its state file and its entries' start are moved back, and the record file with them.
export const idleFor = (root: string, session: string, hours: number, { keepState = true } = {}) => {
  const then = Date.now() - hours * 3_600_000, when = new Date(then);
  const file = path.join(root, "attention", `${session}.json`);
  const record = JSON.parse(readFileSync(file, "utf8"));
  for (const entry of record.entries) entry.startedAt = then;
  writeFileSync(file, JSON.stringify(record));
  utimesSync(file, when, when);
  const state = path.join(root, "session", `${session}.json`);
  if (!keepState) rmSync(state, { force: true });
  else if (existsSync(state)) utimesSync(state, when, when);
};

export const contextOf = (stdout: string): string => stdout ? JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? "" : "";

// A real-Kata lead with a two-item plan, and the calls a spawn makes: its PreToolUse and its child's rollout and SubagentStart.
export async function freeSpawnLead(real: Real, session: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const plan = [{ step: `Count the files ${session}`, status: "in_progress" }, { step: `Write the docs ${session}`, status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  run(E.start()); run(E.planPre(call));
  const planText = contextOf(run(E.planPost(call)).stdout);
  const spawn = (id: string, name: string) => run(E.spawnPre({ tool_use_id: id, tool_input: { task_name: name, message: "gAAAAA…" } }));
  const start = (agent: string, name: string) => {
    const transcript = path.join(root, `rollout-${session}-${agent}.jsonl`);
    writeFileSync(transcript, `${rolloutLine(`/root/${name}`)}\n`);
    return run(E.subStart({ agent_id: agent, transcript_path: transcript }));
  };
  const issues = async (title: string) => (await real.run(["list", "--agent", "--all"], root, undefined, env)).stdout.split("\n").filter((line: string) => line.includes(`title=${title}`) || line.includes(`title="${title}"`));
  const show = async (ref: string) => (await real.run(["show", ref, "--json"], root, undefined, env)).stdout;
  const refOf = (title: string, text = planText) => new RegExp(`${title} \\((codextest#[a-z0-9]+)\\)`).exec(text)![1]!;
  return { root, env, run, spawn, start, issues, show, planText, refOf, state: () => JSON.parse(readFileSync(path.join(data, "session", `${session}.json`), "utf8")) };
}

// Kata's MCP tools as Codex 0.174.0 reports them (the recorded payloads): `mcp__kata__kata_<verb>`, the result `{content, structuredContent}`.
export const mcpCall = (tool: string, input: Record<string, unknown>, over: Record<string, unknown> = {}) => E.bashPre({ tool_name: tool, tool_input: input, ...over });

export const COMMENT = { ref: "demo#ab12", body: "Progress.", idempotency_key: "k-1" };

// A hook that takes the session lock, calls Kata, and is stopped by that call: a live process that holds the lock until the test kills it. The stuck Kata stops it,
// not this process, which hooks run synchronously by other tests can block past the holder's own deadline.
export async function lockHolder(f: { root: string; env: NodeJS.ProcessEnv }, kata: { path: string; kataCalls(): string[] }, session: string): Promise<RunningHook> {
  const before = kata.kataCalls().length;
  // `$$` names the hook's own process: this shell, run.sh and Bun each exec the next.
  const holder = startHook({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }, { ...E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } }), session_id: session, cwd: f.root },
    ["-c", `export ${STOP_PARENT}=$$; exec sh plugins/codex/src/run.sh hook`]);
  const called = () => kata.kataCalls().length > before;
  await until(() => called() || holder.child.exitCode !== null, 30_000);
  const stopped = called();
  // No caller gets a holder that came too late, so none could end it once its Kata call stops it.
  if (!stopped) holder.child.kill("SIGKILL");
  expect(stopped, stopped ? "" : `the holder made no Kata call: ${(await holder.done).stderr}`).toBe(true);
  return holder;
}

// The session lock as a live holder leaves it (this test process), made by hand: held until the returned call removes it.
export function holdLock(root: string, session: string): () => void {
  const lock = path.join(root, "session", `${session}.json.lock`);
  mkdirSync(lock, { recursive: true });
  writeFileSync(path.join(lock, "owner"), `${process.pid}:${Date.now()}:test`);
  return () => rmSync(lock, { recursive: true, force: true });
}

// A Kata that never answers: each call waits until the test lets it go, so a hook that ends anyway ended at its own deadline (no wall-clock bound is asserted: a hook that
// waited for Kata would never exit and the test would time out). The hook stops itself `BUDGET_MS` after it starts (`KATA_CODEX_HOOK_BUDGET_MS` shortens the default 8 s), the one wait these tests pay for; they run side by side.
export const BUDGET_MS = 4500;

export const bounded = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, KATA_CODEX_HOOK_BUDGET_MS: String(BUDGET_MS) });

export function stuckKata(f: { root: string }) {
  const kata = kataWrapper(f.root, { target: path.join(f.root, "kata"), name: "stuck", stopsParent: true });
  kata.holdCalls();
  return kata;
}

export const OUT_OF_TIME = "ran out of time";

// The lock kept a hook out: its lock wait ran out and it says `said`, or, on a slow machine, its deadline came while it still waited. A refusal at the deadline names that step and
// a wait, which counts from the hook's start; a hook that refuses nothing only says it ran out of time, wherever it was.
export function keptOut(result: { stdout: string; stderr: string }, said: RegExp) {
  const reason: string | undefined = result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecisionReason : undefined;
  if (said.test(reason ?? result.stderr)) return;
  expect(result.stderr).toContain(OUT_OF_TIME);
  if (reason !== undefined) expect(reason).toMatch(/at its lock step after \d+ ms \(lock wait [1-9]\d* ms\)/);
}

// A guarded tool the hook could not judge in its time is refused; which sentence says so depends on whether the lock wait or the deadline ended first.
export const RAN_OUT = /Kata hook ran out of time or failed at its (?<stage>[a-z ]+) step after \d+ ms/;

export const spawnCall = (name: string, taskName = "demo_ab12") => E.spawnPre({ tool_use_id: name, tool_input: { task_name: taskName, message: "gAAAAA…" } });

export const RESERVE_DENIED = /^Kata could not reserve the item; .*retry the spawn\./;

export const record = (f: ReturnType<typeof planFixture>, id: string) => f.state().delegates.find((r: any) => r.id === id);

// Each turn of a subagent has a turn_id of its own; its start and its stop carry the same one.
export const stopOf = (agentId: string, turn: string, report: string) => E.subStop({ agent_id: agentId, turn_id: turn, last_assistant_message: report });

// How many comments the fake Kata was asked to post with `text` in their body (a body runs over several lines of its log).
export const commentsWith = (f: ReturnType<typeof planFixture>, text: string) => f.log().join("\n").split(/^comment /m).filter(call => call.includes(text));

// One hook under a lock another process holds for its whole wait: the hook's result, with the holder gone after.
export async function underLock(f: ReturnType<typeof planFixture>, kata: ReturnType<typeof stuckKata>, session: string, event: Record<string, unknown>) {
  const holder = await lockHolder(f, kata, session);
  try { return await startHook(bounded(f.env), { ...event, session_id: session, cwd: f.root }).done; }
  finally { holder.child.kill("SIGKILL"); await holder.done; }
}

export const spillDir = (f: ReturnType<typeof planFixture>, session: string) => path.join(f.root, "session", `${session}.missed`);

export const childPre = (agentId: string, transcript: string, turn?: string) => E.childBashPre({ agent_id: agentId, transcript_path: transcript, tool_input: { command: "kata list" }, ...turn ? { turn_id: turn } : {} });

// A second claim made after the plan has its first step.
export async function claimedTwice(real: Real, session: string, { wrapMs = 0, fixed = false, wrapped = false }: { wrapMs?: number; fixed?: boolean; wrapped?: boolean } = {}) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const slowed = kataWrapper(real.scratch, { target: real.binary, name: `slow-${session}` });
  if (wrapMs) slowed.slow(wrapMs);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: wrapMs || wrapped ? slowed.path : real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const issue = async (title: string) => createdRef(await real.run(["create", `${title} ${session}`, "--agent", "--idempotency-key", `${session}-${title}`], root, undefined, env));
  const [first, second] = [await issue("First"), await issue("Second")];
  let n = 0;
  const claim = async (ref: string, answer?: string, bare = false, ttl = false) => {
    const claimed = await real.run(["claim", ref, ...ttl ? ["--ttl", "1h"] : []], root, undefined, env);
    expect(claimed.code).toBe(0);
    const call = { tool_use_id: `exec-claim-${++n}`, tool_input: { command: `kata claim ${bare ? ref.split("#")[1] : ref}${ttl ? " --ttl 1h" : ""}` } };
    run(E.bashPre(call));
    return contextOf(run(E.bashPost({ ...call, tool_response: answer ?? claimed.stdout })).stdout);
  };
  const plan = (...steps: string[]) => {
    const call = { tool_input: { plan: steps.map(step => ({ step, status: "pending" })) }, tool_use_id: `exec-plan-${++n}` };
    run(E.planPre(call));
    return contextOf(run(E.planPost(call)).stdout);
  };
  const children = async (ref: string) => (await real.run(["show", ref, "--agent"], root, undefined, env)).stdout;
  if (fixed) env.KATA_REF = first;
  run(E.start());
  return { first, second, claim, plan, children, run, env, root, slowed };
}

// A real-Kata lead whose accepted update_plan of seven steps was cut off at the hook's deadline: the second `kata create` of that hook runs, then holds its answer until the hook has
// ended, so the hook ends with one new step recorded and the next made in Kata but not recorded. A machine too slow to make those two steps within the hook's budget fails the check
// that the hold was reached. `calls` are the Kata calls of every hook since.
export async function cutPlan(real: Real, session: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: `cut-${session}` });
  const delay = path.join(real.scratch, `delay-${session}`), made = path.join(real.scratch, `made-${session}`), afterScript = path.join(real.scratch, `after-${session}.sh`);
  // While `delay` exists each create is counted in `made`, and from the second on it is held: until the test removes `delay`, at most 30 s.
  writeFileSync(afterScript, `#!/bin/sh\n"${kw.path}" "$@"\ncode=$?\nif [ "$1" = create ] && [ -e "${delay}" ]; then\n  echo >> "${made}"\n  n=0; while [ -e "${delay}" ] && [ "$(wc -l < "${made}")" -ge 2 ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done\nfi\nexit $code\n`);
  chmodSync(afterScript, 0o755);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: afterScript };
  const run = (event: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}) => hook(root, { ...env, ...extra }, { ...event, session_id: session, cwd: root });
  const parent = createdRef(await real.run(["create", `Cut parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env));
  const claimed = await real.run(["claim", parent], root, undefined, real.env);
  expect(claimed.code).toBe(0);
  const steps = Array.from({ length: 7 }, (_, at) => `Cut step ${at} ${session}`);
  const plan = (statuses: Record<string, string> = {}) => ({ tool_input: { plan: steps.map(step => ({ step, status: statuses[step] ?? "pending" })) }, tool_use_id: `exec-${session}-${Math.random()}` });
  const children = async (): Promise<{ ref: string; title: string; status: string }[]> =>
    JSON.parse((await real.run(["show", parent, "--json"], root, undefined, real.env)).stdout).children.map((c: any) => ({ ref: `codextest#${c.short_id}`, title: c.title as string, status: c.status as string })).sort((a: any, b: any) => a.title.localeCompare(b.title));
  const claim = { tool_use_id: `exec-claim-${session}`, tool_input: { command: `kata claim ${parent}` } };
  run(E.start());
  run(E.bashPre(claim));
  run(E.bashPost({ ...claim, tool_response: claimed.stdout }));
  const first = { tool_input: { plan: [{ step: steps[0], status: "pending" }] }, tool_use_id: `exec-first-${session}` };
  run(E.planPre(first));
  run(E.planPost(first));
  expect((await children()).map(child => child.title)).toEqual([steps[0]]);
  writeFileSync(delay, "");
  const call = plan();
  run(E.planPre(call));
  try { expect(run(E.planPost(call)).status).toBe(0); }
  finally { rmSync(delay); }
  const creates = existsSync(made) ? readFileSync(made, "utf8").split("\n").length - 1 : 0;
  expect(creates, "the hook ended before its second create was held: this machine is too slow for the hook's budget").toBe(2);
  const landed = await children();
  expect(landed.map(child => child.title)).toEqual(steps.slice(0, 3));
  return { run, steps, plan, parent, children, landed, kw, root, data, state: () => JSON.parse(readFileSync(path.join(data, "session", `${session}.json`), "utf8")) };
}

// What a replay waits at most: the hook's 8 s budget less the 2.5 s it keeps for the rest. A hook whose replay ran out of it ends in time and says nothing of it.
const REPLAY_WAIT_MS = 5500;

// Runs the hook of `event`, then, while the hook before was cut off by a slow machine with the list unfinished, another prompt, at most five: the list must be finished then.
// A hook that ended before the replay's wait could have run out, and left the list unfinished, fails. Returns what the hooks told the model.
export function replayed(s: { run(event: Record<string, unknown>): SpawnSyncReturns<string>; state(): { interrupted?: unknown } }, event: Record<string, unknown>): string {
  const told: string[] = [];
  for (let more = 0; ; more++) {
    const from = Date.now(), result = s.run(more ? E.prompt({ prompt: "Continue" }) : event);
    expect(result.status).toBe(0);
    told.push(contextOf(result.stdout));
    const cut = result.stderr.includes(OUT_OF_TIME) || Date.now() - from >= REPLAY_WAIT_MS;
    if (more === 5 || !cut || !s.state().interrupted) break;
    console.warn(`The replay was cut off after ${Date.now() - from} ms; prompt ${more + 1} of 5 goes on with it.`);
  }
  expect(s.state().interrupted).toBeUndefined();
  return told.join("\n\n");
}

// A real-Kata lead (its own automatic parent) whose update_plan lists go through the hooks: the plan text each result and each resume carries, and the Kata calls the lists made.
export function orderedLead(real: Real, session: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: `order-${session}` });
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kw.path };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  let n = 0;
  const send = (...steps: string[]) => {
    const call = { tool_input: { plan: steps.map(step => ({ step: `${step} ${session}`, status: "pending" })) }, tool_use_id: `exec-${session}-${++n}` };
    expect(run(E.planPre(call)).stdout).toBe("");
    return contextOf(run(E.planPost(call)).stdout);
  };
  // The steps of a plan text in the order it shows them.
  const shown = (text: string) => [...text.matchAll(new RegExp(`\\] (\\w+) ${session}`, "g"))].map(match => match[1]);
  run(E.start());
  return { run, send, shown, kw, env, calls: (verb: string) => kw.kataCalls().filter(argv => argv.startsWith(`${verb} `)) };
}
