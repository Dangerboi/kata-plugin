import { afterAll, expect, test } from "bun:test";
import { realKata, until } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { federationOffline } from "../support/kata-errors";
import { kataMcp } from "../support/mcp-fixture";
import { LIMITS } from "../../plugins/codex/core/limits";
import { updatePlanEnabled } from "../../plugins/codex/src/codex-config";
import { payload, rolloutLine, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { PLUGIN_VERSION } from "../../plugins/codex/core/version";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileStore } from "../../plugins/codex/core/file-session";
import { chmodSync, cpSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Every Codex payload comes from tests/codex/fixtures/0.174.0 (recorded from a live Codex), overriding only what names the test's
// own session and the tool input or reply it is about. Every hook output is checked against Codex's generated output schema in `hook()`.

const E = {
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
  compact: (over: Record<string, unknown> = {}) => { const { prompt, permission_mode, ...rest } = payload("user-prompt-submit.json"); return { ...rest, hook_event_name: "PostCompact", trigger: "auto", ...over }; },
  patchPre: (over: Record<string, unknown> = {}) => payload("pre-tool-use-apply-patch.json", over),
};

const inboxRequest = (message: string) => ({ ref: "demo#one", title: "Inbox item", from: "codex-builder", message });
const writeInbox = (root: string, ...requests: unknown[]) => writeFileSync(path.join(root, "request"), JSON.stringify({ kata_api_version: 1, requests }));
const EMPTIED = "Kata inbox: empty now; the earlier requests need no action.";
const POLLED = E.bashPost({ tool_input: { command: "true" }, tool_response: "" });

test("Codex polls the inbox across hook processes and delivers only changes", () => {
  const f = planFixture("poll-lead", false);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const out = (result: { status: number | null; stdout: string }) => { expect(result.status).toBe(0); return result.stdout; };
    const plan = E.planPost({ tool_input: { plan: [] } });
    const stop = E.stop({ last_assistant_message: "Done." });
    writeInbox(f.root, inboxRequest("First request"));
    const context = JSON.parse(out(f.idle(E.prompt({ prompt: "Continue" })))).hookSpecificOutput.additionalContext;
    expect(context).toContain("First request");
    expect(context).toContain("Kata inbox for");
    for (const wording of ["todo drop", "todo append", "/todo", "<kata_contract>"]) expect(context).not.toContain(wording);
    // A hook that is not due does not read the inbox.
    writeInbox(f.root, inboxRequest("Changed request"));
    expect(out(f.idle(POLLED))).not.toContain("Changed request");
    writeInbox(f.root, inboxRequest("First request"));
    for (const event of [POLLED, plan, stop]) expect(out(f.due(event))).not.toContain("First request");
    writeInbox(f.root, inboxRequest("Changed request"));
    expect(out(f.due(POLLED))).toContain("Changed request");
    expect(out(f.due(plan))).not.toContain("Changed request");
    writeInbox(f.root, inboxRequest("Plan request"));
    expect(out(f.due(plan))).toContain("Plan request");
    // A Stop that does not block carries nothing; the next tool result does.
    writeInbox(f.root, inboxRequest("Stop request"));
    expect(out(f.due(stop))).toBe("");
    expect(out(f.due(POLLED))).toContain("Stop request");
  } finally { f.close(); }
});

test("Codex announces an emptied inbox once, on a poll, whether a prompt or a question Stop came between", () => {
  const f = planFixture("empty-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const item = inboxRequest("Pending request");
    const prompt = E.prompt({ prompt: "Continue" });
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    writeInbox(f.root);
    expect(JSON.parse(f.due(POLLED).stdout).hookSpecificOutput.additionalContext).toContain(EMPTIED);
    expect(f.due(POLLED).stdout).toBe("");
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    // A prompt that finds the inbox empty says nothing of it: the announcement waits for a poll.
    writeInbox(f.root);
    expect(f.idle(prompt).stdout).not.toContain("empty now");
    expect(f.due(POLLED).stdout).toContain(EMPTIED);
    expect(f.due(POLLED).stdout).toBe("");
    // A Stop that asks a question blocks nothing and announces nothing.
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    writeInbox(f.root);
    f.due(E.stop({ last_assistant_message: "Should I wait?" }));
    expect(JSON.parse(f.due(POLLED).stdout).hookSpecificOutput.additionalContext).toContain(EMPTIED);
  } finally { f.close(); }
});

test("Codex keeps the delivered inbox when a due poll fails to read it", () => {
  const f = planFixture("failed-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeInbox(f.root, inboxRequest("Pending request"));
    expect(f.idle(E.prompt({ prompt: "Continue" })).stdout).toContain("Pending request");
    writeFileSync(path.join(f.root, "fail-inbox"), "");
    const failed = f.due(POLLED);
    expect(failed.status).toBe(0);
    expect(failed.stdout).not.toContain("empty now");
    // What was delivered is still remembered, so the next read that finds the inbox empty announces it.
    rmSync(path.join(f.root, "fail-inbox"));
    writeInbox(f.root);
    expect(f.due(POLLED).stdout).toContain(EMPTIED);
  } finally { f.close(); }
});

test("Codex polls and deduplicates inboxes per recipient", () => {
  const f = planFixture("recipients-lead", false);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    f.run(E.subStart({ agent_id: "child" }));
    writeInbox(f.root, inboxRequest("Lead request"));
    expect(f.idle(E.prompt()).stdout).toContain("Lead request");
    writeInbox(f.root, inboxRequest("Child request"));
    expect(f.due({ ...POLLED, agent_id: "child" }).stdout).toContain("Child request");
    writeInbox(f.root, inboxRequest("Lead request"));
    expect(f.due(POLLED).stdout).not.toContain("Lead request");
  } finally { f.close(); }
});

test("Codex delivers its session inbox and rewrites Bash with the derived address", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-derived-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, `#!/bin/sh
case "$1" in
  whoami) printf '%s\\n' '{"kata_api_version":1,"actor":"codex-builder","source":"daemon"}' ;;
  inbox) printf '%s\\n' '{"kata_api_version":1,"requests":[{"ref":"demo#one","title":"Inbox item","from":"codex-builder","message":"Derived inbox request"}]}' ;;
  version) printf '%s\\n' '{"kata_api_version":1,"version":"0.25.0"}' ;;
  status) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  list) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env: NodeJS.ProcessEnv = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_TEAMMATE: "codex-test-session" };
  delete env.KATA_INBOX_USER;
  try {
    const lead = { session_id: "derived-lead", cwd: root };
    const prompt = hook(root, env, E.prompt(lead));
    expect(prompt.status).toBe(0);
    expect(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext).toContain("Derived inbox request");
    const shell = hook(root, env, E.bashPre({ ...lead, tool_input: { command: "kata inbox" } }));
    expect(shell.status).toBe(0);
    expect(JSON.parse(shell.stdout).hookSpecificOutput.updatedInput.command).toContain("KATA_INBOX_USER='codex-builder/codex-test-session'");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Codex hook subprocess performs an actual ref denial", () => {
  const f = planFixture("ref-denial");
  try {
    const result = f.run(E.patchPre({ tool_input: { command: "*** Begin Patch\n*** Add File: note.txt\n+demo#par1\n*** End Patch" } }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#par1") });
  } finally { f.close(); }
});

// A Codex home whose config enables update_plan, so no test depends on the machine's own ~/.codex.
const CONFIGURED_HOME = mkdtempSync(path.join(os.tmpdir(), "kata-codex-home-"));
writeFileSync(path.join(CONFIGURED_HOME, "config.toml"), "[tools.update_plan]\nenabled = true\n");
afterAll(() => rmSync(CONFIGURED_HOME, { recursive: true, force: true }));

// Codex's generated output schema for each event; SessionEnd has none, so its hook must print nothing.
const OUTPUT_SCHEMA: Record<string, string | undefined> = {
  SessionStart: "session-start.command.output.schema.json", UserPromptSubmit: "user-prompt-submit.command.output.schema.json",
  PreToolUse: "pre-tool-use.command.output.schema.json", PostToolUse: "post-tool-use.command.output.schema.json",
  PostCompact: "post-compact.command.output.schema.json", SubagentStart: "subagent-start.command.output.schema.json", SubagentStop: "subagent-stop.command.output.schema.json", Stop: "stop.command.output.schema.json",
};

// Every output the hook prints must be one Codex accepts for that event.
function hook(root: string, env: NodeJS.ProcessEnv, event: Record<string, unknown>) {
  const result = spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], {
    cwd: path.resolve(import.meta.dir, "../.."), input: JSON.stringify(event), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...env },
  });
  acceptedByCodex(event, result.stdout);
  return result;
}

function acceptedByCodex(event: Record<string, unknown>, stdout: string) {
  if (!stdout) return;
  const file = OUTPUT_SCHEMA[String(event.hook_event_name)];
  expect(file, `${event.hook_event_name} takes no output`).toBeDefined();
  expect(validate(schemaOf(file!), JSON.parse(stdout)), stdout).toEqual([]);
}

// A hook running beside the test, for the scenarios in which hooks overlap or the test must act while one is held up: `done` settles with its result once it exits.
interface RunningHook { child: ChildProcess; done: Promise<{ status: number | null; stdout: string; stderr: string }> }
function startHook(env: NodeJS.ProcessEnv, event: Record<string, unknown>): RunningHook {
  const child = spawn("sh", ["plugins/codex/src/run.sh", "hook"], { cwd: path.resolve(import.meta.dir, "../.."), env: { CODEX_HOME: CONFIGURED_HOME, ...env }, stdio: ["pipe", "pipe", "pipe"] });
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
function settleAndRemove(root: string) {
  rmSync(path.join(root, "slow-show"), { force: true });
  for (let i = 0; i < 50 && spawnSync("pgrep", ["-f", root]).status === 0; i++) spawnSync("sleep", ["0.1"]);
  rmSync(root, { recursive: true, force: true });
}

// A lead session whose plan has two open items, demo#ab12 and demo#cd34, under demo#par1.
function planFixture(session: string, seed = true, titles = ["Count the files", "Write the docs"]) {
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
[ ! -f "${root}/slow-show" ] || [ "$1" != show ] || { n=0; while [ -f "${root}/slow-show" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n+1)); done; }
[ ! -f "${root}/slow-ticket" ] || [ "$1 $2" != "show demo#zz77" ] || { n=0; while [ -f "${root}/slow-ticket" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n+1)); done; }
[ ! -f "${root}/brief-show" ] || [ "$1" != show ] || sleep 0.7
[ ! -f "${root}/show-delay" ] || [ "$1" != show ] || sleep "$(cat "${root}/show-delay")"
# demo#zz99 does not exist.
[ "$1 $2" = "show demo#zz99" ] && { echo 'error: issue demo#zz99 not found' >&2; exit 4; }
[ "$1 $2 $4" = "meta set teammate" ] && printf '%s' "$5" > "${root}/teammate-\${3#demo#}"
[ "$1 $2 $4" = "meta set codex.subagent_id" ] && { for last in "$@"; do :; done; printf '%s' "$last" > "${root}/subagent-\${3#demo#}"; }
[ "$1 $2 $4" = "meta unset codex.subagent_id" ] && rm -f "${root}/subagent-\${3#demo#}"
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
  const env: NodeJS.ProcessEnv = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") };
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

test("Codex binds two same-type children by rollout agent_path and records their exit", { timeout: 20000 }, () => {
  const f = planFixture("bind-lead");
  try {
    // The lead is told how to name an item in task_name.
    const leadText = JSON.parse(f.run(E.start()).stdout).hookSpecificOutput.additionalContext;
    expect(leadText).toContain("`kata_plugin_ab12`");
    // A spawn tool without task_name leaves the issue with the lead.
    expect(leadText).toContain("Without `task_name` the delegate has no issue");
    expect(leadText).toContain("get its answer");
    expect(leadText).toContain("posted on the plan parent");
    expect(f.spawn("call-a", "demo_ab12").stdout).toBe("");
    const startA = f.start("child-a", "/root/demo_ab12");
    // A subagent hears its assignment only, not the lead's plan or update_plan rules.
    const contextA = JSON.parse(startA.stdout).hookSpecificOutput.additionalContext;
    expect(contextA).toContain("demo#ab12");
    expect(contextA).not.toContain("update_plan");
    expect(f.spawn("call-b", "demo_cd34").stdout).toBe("");
    const startB = f.start("child-b", "/root/demo_cd34");
    expect(startB.status).toBe(0);
    expect(contextOf(startB.stdout)).toContain("demo#cd34");
    // Each child runs as the teammate its item was assigned to, and the two differ.
    expect(f.teammate("ab12")).not.toBe(f.teammate("cd34"));
    const rewrite = f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.teammate("ab12")}'`);

    const before = f.log().length;
    const stop = f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." }));
    expect(stop.status).toBe(0);
    // The exit settles the child's item: Kata is asked for it again.
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(true);
  } finally { f.close(); }
});

test("Codex leaves a child untracked when its rollout can't be read or its task_name names no plan item", { timeout: 20000 }, () => {
  const f = planFixture("untracked-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "demo_ab12");
    const holds = (stdout: string) => contextOf(stdout).includes("demo#ab12");
    expect(holds(f.start("child-a").stdout)).toBe(false);

    f.spawn("call-b", "other_ab12");
    expect(holds(f.start("child-b", "/root/other_ab12").stdout)).toBe(false);

    // A nested child whose path ends in a waiting call's name is not that call's.
    expect(holds(f.start("grandchild", "/root/other_ab12/demo_ab12").stdout)).toBe(false);
    // The call keeps waiting under its exact path: the child that carries it takes it.
    expect(holds(f.start("child-c", "/root/demo_ab12").stdout)).toBe(true);

    // An untracked child's Kata commands still run as its own teammate.
    const rewrite = f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain("--teammate");
  } finally { f.close(); }
});

test("Codex preserves an untracked child notice across a later spawn and plan update", { timeout: 20000 }, () => {
  const f = planFixture("owed-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    // The hooks of this fixture never leave the notice owed, so the saved record is written the way a core that owes one writes it.
    const state = f.state();
    state.delegates.find((r: any) => r.id === "child-a").unnamed = {};
    writeFileSync(path.join(f.root, "session", "owed-lead.json"), JSON.stringify(state));
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" })).status).toBe(0);
    expect(f.spawn("call-b", "demo_cd34").status).toBe(0);
    const post = f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }] } }));
    expect(post.status).toBe(0);
    expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain("child-a ran untracked");
  } finally { f.close(); }
});

// A lead's update_plan result takes a delegate's one-time line, then waits to learn whether a ticket another delegate left is closed (`slow-ticket` holds that read) before it sets its answer.
// A hook cut off in that wait sent nothing, so the line stays owed to the next event.
const DELEGATE_LINES = [
  { name: "a finding", plant: { finding: { uid: "f1", handle: "c:abc123", ref: "demo#ab12", outcome: "completed" } }, flag: (record: any) => record.finding.told, line: "its finding is c:abc123" },
  { name: "an item a Kata task line made", plant: { madeItem: { title: "Probe the cache", phase: "Tasks" } }, flag: (record: any) => record.madeItem.told, line: 'added plan item "Probe the cache"' },
];
for (const { name, plant, flag, line } of DELEGATE_LINES) {
  const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
  const owe = (f: ReturnType<typeof planFixture>, session: string, leftTicket = false) => {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" }));
    const state = f.state();
    Object.assign(state.delegates.find((r: any) => r.id === "child-a"), plant);
    // The ticket the child left for the lead; its own run was told already.
    if (leftTicket) state.delegates.find((r: any) => r.id === "child-a").doneTickets = [{ ref: "demo#zz77", content: "Left ticket", delegateTold: true }];
    writeFileSync(path.join(f.root, "session", `${session}.json`), JSON.stringify(state));
  };
  const told = (f: ReturnType<typeof planFixture>) => flag(f.state().delegates.find((r: any) => r.id === "child-a"));

  test(`${name} a plan result took stays owed when the hook is cut off before its answer, and the next prompt tells it once`, { timeout: 60000 }, () => {
    const f = planFixture("cut-owed-lead");
    try {
      owe(f, "cut-owed-lead", true);
      writeFileSync(path.join(f.root, "slow-ticket"), "");
      const cut = hook(f.root, bounded(f.env), { ...E.planPost({ tool_input: { plan } }), session_id: "cut-owed-lead", cwd: f.root });
      expect(cut.stderr).toContain(OUT_OF_TIME);
      expect(cut.stdout).not.toContain(line);
      rmSync(path.join(f.root, "slow-ticket"));
      expect(told(f)).toBeFalsy();
      expect(contextOf(f.run(E.prompt({ prompt: "Go on" })).stdout)).toContain(line);
      expect(told(f)).toBe(true);
      expect(contextOf(f.run(E.prompt({ prompt: "And now" })).stdout)).not.toContain(line);
    } finally { f.close(); }
  });

  test(`${name} a plan result tells is not told again`, { timeout: 30000 }, () => {
    const f = planFixture("control-owed-lead");
    try {
      owe(f, "control-owed-lead");
      const post = f.run(E.planPost({ tool_input: { plan } }));
      expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain(line);
      expect(told(f)).toBe(true);
      expect(contextOf(f.run(E.prompt({ prompt: "Go on" })).stdout)).not.toContain(line);
    } finally { f.close(); }
  });
}

test("a ticket a subagent left stays owed when the plan result that took it is cut off, and the next plan result tells it once", { timeout: 60000 }, () => {
  const f = planFixture("cut-ticket-lead");
  const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
  const line = "marked ticket demo#zz77";
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" }));
    const state = f.state();
    state.delegates.find((r: any) => r.id === "child-a").doneTickets = [{ ref: "demo#zz77", content: "Left ticket", delegateTold: true }];
    writeFileSync(path.join(f.root, "session", "cut-ticket-lead.json"), JSON.stringify(state));
    const told = () => f.state().delegates.find((r: any) => r.id === "child-a").doneTickets[0].leadTold;
    writeFileSync(path.join(f.root, "slow-ticket"), "");
    const cut = hook(f.root, bounded(f.env), { ...E.planPost({ tool_input: { plan } }), session_id: "cut-ticket-lead", cwd: f.root });
    expect(cut.stderr).toContain(OUT_OF_TIME);
    rmSync(path.join(f.root, "slow-ticket"));
    expect(told()).toBeFalsy();
    const again = f.run(E.planPost({ tool_input: { plan } }));
    expect(contextOf(again.stdout)).toContain(line);
    expect(told()).toBe(true);
    expect(contextOf(f.run(E.planPost({ tool_input: { plan } })).stdout)).not.toContain(line);
  } finally { f.close(); }
});

test("Codex lets a spawn Codex rejected be retried, and refuses an item a started child holds", { timeout: 20000 }, () => {
  const f = planFixture("retry-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    // Codex rejects `Demo_ab12` (not lowercase) after PreToolUse and sends no result hook; its call waits with no child.
    f.spawn("call-a", "Demo_ab12");
    expect(f.spawn("call-b", "demo_ab12").stdout).toBe("");
    expect(contextOf(f.start("child-b", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    const again = f.spawn("call-c", "demo_ab12");
    expect(JSON.parse(again.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#ab12") });
    // A delegate's own spawn is not tracked: the child it starts binds nothing.
    f.run(E.spawnPre({ agent_id: "child-b", tool_use_id: "call-d", tool_input: { task_name: "demo_cd34", message: "gAAAAA…" } }));
    expect(contextOf(f.start("child-d", "/root/demo_cd34").stdout)).not.toContain("demo#cd34");
  } finally { f.close(); }
});

test("Codex includes a due inbox change in a blocking Stop reason", { timeout: 20000 }, () => {
  const f = planFixture("stop-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Due Stop request" }] }));
    const stop = f.due(E.stop({ last_assistant_message: "Done for now." }));
    expect(stop.status).toBe(0);
    const output = JSON.parse(stop.stdout);
    expect(output.decision).toBe("block");
    expect(output.systemMessage).toContain("Due Stop request");
    expect(output.reason).toContain("Count the files");
    expect(output.reason).toContain("Due Stop request");
  } finally { f.close(); }
});

test("Codex's Stop reminds once per turn without progress, counts the reminders since the user's last prompt, and says nothing to a question", { timeout: 20000 }, () => {
  const f = planFixture("stop-lead");
  try {
    const stop = (message = "Done for now.") => f.run(E.stop({ last_assistant_message: message }));
    const question = stop("Should I wait?");
    expect(question.status).toBe(0);
    expect(question.stdout).toBe("");
    const first = JSON.parse(stop().stdout);
    expect(first).toEqual({ decision: "block", reason: expect.stringContaining("Count the files (demo#ab12)") });
    expect(first.reason).toContain("(reminder 1/3)");
    expect(first.reason).toContain("--wontfix");
    expect(first.reason).not.toContain("block the remaining tasks");
    expect(stop().stdout).toBe("");
    // A tool result is progress: the next Stop is reminded again, as the second.
    f.run(POLLED);
    expect(JSON.parse(stop().stdout).reason).toContain("(reminder 2/3)");
    // A new prompt of the user starts the count again.
    f.run(E.prompt({ prompt: "Continue" }));
    expect(JSON.parse(stop().stdout).reason).toContain("(reminder 1/3)");
  } finally { f.close(); }
});

test("Codex does not take a failed lead `kata claim` with a text-only Bash result as a claim", { timeout: 20000 }, () => {
  const f = planFixture("claim-lead", false);
  try {
    const run = f.run;
    run(E.start());
    const call = { tool_use_id: "exec-1", tool_input: { command: "kata claim demo#zz99" } };
    run(E.bashPre(call));
    // Codex's result is the output text alone (the capture's failed `ls`), with no exit code.
    expect(run(E.bashPost({ ...call, tool_response: "error: issue demo#zz99 not found\n" })).status).toBe(0);
    expect(contextOf(run(E.start({ source: "resume" })).stdout)).not.toContain("Kata parent");
    expect(readFileSync(path.join(f.root, "log"), "utf8").split("\n").filter(line => line.includes("zz99") && !line.startsWith("show "))).toEqual([]);
  } finally { f.close(); }
});

const real = realKata({ prefix: "codex-hook", author: "codex-builder", project: "codextest" });
test("Codex hooks mirror accepted plans and bind a real Kata task", { timeout: 30000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const lead = { session_id: "real-codex", cwd: root };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, ...lead });
  const plan = [{ step: "Count the files mirrored", status: "in_progress" }, { step: "Write the docs mirrored", status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  const mirrored = async () => (await real.run(["list", "--agent", "--all"], root, undefined, env)).stdout.split("\n").filter((line: string) => line.includes("mirrored") && !line.includes("Todo plan:"));
  expect(run(E.planPre(call)).stdout).toBe("");
  expect(await mirrored()).toEqual([]);
  const post = run(E.planPost(call));
  expect(post.status).toBe(0);
  expect(await mirrored()).toHaveLength(2);
  const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext;
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(context)![1]!;
  const taskName = ref.replace(/[^a-z0-9]/g, "_");
  run(E.spawnPre({ tool_use_id: "call-1", tool_input: { task_name: taskName, message: "gAAAAA…" } }));
  const transcript = path.join(root, "rollout.jsonl");
  writeFileSync(transcript, `${rolloutLine(`/root/${taskName}`)}\n`);
  const child = run(E.subStart({ transcript_path: transcript, agent_id: "child-real" }));
  expect(JSON.parse(child.stdout).hookSpecificOutput.additionalContext).toContain(ref);
});

test("Codex validates plan inputs and refusal wording", { timeout: 20000 }, () => {
  const f = planFixture("validation-lead");
  try {
    const pre = (plan: unknown) => f.run(E.planPre({ tool_input: { plan } }));
    for (const invalid of [null, [{ step: 1, status: "pending" }], [{ step: "Count the files", status: "done" }]]) expect(pre(invalid).stdout).toBe("");
    const omitted = JSON.parse(pre([{ step: "Count the files", status: "pending" }]).stdout).hookSpecificOutput.permissionDecisionReason;
    expect(omitted).toContain("--wontfix --message");
    f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }] } }));
    const completed = JSON.parse(pre([{ step: "Count the files", status: "completed" }, { step: "Write the docs", status: "pending" }]).stdout);
    expect(completed.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(completed.hookSpecificOutput.permissionDecisionReason).toContain("demo#ab12");
  } finally { f.close(); }
});

// The one payload that was not recorded, against the input schema Codex generates for its event.
test("the PostCompact payload the tests build is one Codex's input schema accepts", () => {
  expect(validate(schemaOf("post-compact.command.input.schema.json"), E.compact())).toEqual([]);
});

// The validator behind `hook()`'s output check must itself refuse what Codex refuses, or that check passes whatever the hook prints.
test("Codex's output schema rejects hookSpecificOutput on a Stop and an unknown field anywhere", () => {
  const stop = schemaOf("stop.command.output.schema.json");
  expect(validate(stop, { decision: "block", reason: "Open items." })).toEqual([]);
  expect(validate(stop, { decision: "block", reason: "Open items.", hookSpecificOutput: { hookEventName: "Stop", additionalContext: "x" } })).not.toEqual([]);
  expect(validate(schemaOf("post-tool-use.command.output.schema.json"), { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "x", extra: 1 } })).not.toEqual([]);
});

// The launcher as Codex runs it, with a PATH that holds sh and sed only and an empty HOME, so no Bun is found. Its two fixed install folders (/opt/homebrew, /usr/local) point at
// nothing in the copy: a machine that keeps Bun in one of them would otherwise always find one, and no Bun-less answer could be seen there.
const CODEX_SRC = path.resolve(import.meta.dir, "../../plugins/codex/src");
function bunlessLauncher(dir: string) {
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
// A bun stand-in that reports `version` for --version and, for anything else, exits 0 printing nothing.
const shim = (file: string, version: string) => { writeFileSync(file, `#!/bin/sh\n[ "$1" = "--version" ] && echo ${version}\nexit 0\n`); chmodSync(file, 0o755); };

test("the launcher without Bun says so at SessionStart, denies guarded tools and a subagent's Kata writes, and stays silent elsewhere", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-launcher-"));
  try {
    const launcher = bunlessLauncher(dir);
    const start = launcher.hook(E.start());
    expect(start.status).toBe(0);
    const message = JSON.parse(start.stdout);
    expect(validate(schemaOf("session-start.command.output.schema.json"), message)).toEqual([]);
    expect(message.systemMessage).toContain("Bun 1.4 or later (not found)");
    const denial = (event: Record<string, unknown>) => {
      const denied = launcher.hook(event);
      expect(denied.status).toBe(0);
      const output = JSON.parse(denied.stdout);
      expect(validate(schemaOf("pre-tool-use.command.output.schema.json"), output)).toEqual([]);
      return output.hookSpecificOutput;
    };
    for (const pre of [E.bashPre(), E.patchPre(), E.planPre()]) expect(denial(pre)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/Bun 1\.4.*every Bash/i) });
    // A subagent's Kata write goes under its own teammate, which only the hook can add; the lead's call runs as it is.
    for (const verb of ["create", "comment", "notify", "close", "claim"]) {
      expect(denial(mcpCall(`mcp__kata__kata_${verb}`, COMMENT, { agent_id: "child-a" })), verb).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Bun 1.4") });
      expect(launcher.hook(mcpCall(`mcp__kata__kata_${verb}`, COMMENT)), verb).toMatchObject({ status: 0, stdout: "" });
    }
    for (const quiet of [payload("post-tool-use-bash.json"), E.spawnPre(), E.stop(), E.end(), mcpCall("mcp__kata__kata_search", { query: "x" }, { agent_id: "child-a" })]) expect(launcher.hook(quiet)).toMatchObject({ status: 0, stdout: "" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the launcher names the Bun version it found when that is older than 1.4, and runs a new enough one", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-launcher-"));
  try {
    const launcher = bunlessLauncher(dir), bun = path.join(launcher.bin, "bun");
    shim(bun, "1.3.0");
    expect(JSON.parse(launcher.hook(E.start()).stdout).systemMessage).toContain("Bun 1.4 or later (found 1.3.0)");
    shim(bun, "1.3.9");
    expect(JSON.parse(launcher.hook(E.bashPre()).stdout).hookSpecificOutput.permissionDecisionReason).toContain("found 1.3.9");
    // A stand-in 1.4 Bun is run on the hook script, with stdin passed through.
    shim(bun, "1.4.0");
    expect(launcher.hook(E.start()).stdout).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the launcher runs the first Bun that is new enough, so an old Bun on the PATH does not hide a good one in an install folder", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-order-"));
  try {
    const launcher = bunlessLauncher(dir), install = path.join(dir, "install", "bin"), data = path.join(dir, "data");
    mkdirSync(install, { recursive: true });
    shim(path.join(launcher.bin, "bun"), "1.2.0");
    symlinkSync(process.execPath, path.join(install, "bun"));
    const run = (event: Record<string, unknown>) => launcher.hook(event, { BUN_INSTALL: path.join(dir, "install"), PLUGIN_DATA: data, CODEX_HOME: CONFIGURED_HOME });
    const ran = run(E.bashPre({ cwd: dir }));
    expect(ran.status).toBe(0);
    // The hook ran (it records its event) instead of the launcher refusing for the old Bun first on the PATH.
    expect(ran.stdout).not.toContain("needs Bun");
    expect(JSON.parse(readFileSync(path.join(data, "last-hook.json"), "utf8"))).toMatchObject({ event: "PreToolUse" });
    // None new enough: the message names the first Bun seen, the PATH's.
    rmSync(path.join(install, "bun"));
    shim(path.join(install, "bun"), "1.3.0");
    expect(JSON.parse(run(E.start()).stdout).systemMessage).toContain("(found 1.2.0)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the config reading of update_plan follows the table, dotted, inline and profile forms", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-config-"));
  try {
    // What update_plan reads as for a user config of this text.
    const reading = async (text: string) => { writeFileSync(path.join(dir, "config.toml"), text); return (await updatePlanEnabled({ CODEX_HOME: dir })).enabled; };
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toEqual({ enabled: "no", file: path.join(dir, "config.toml") });
    expect(await reading("")).toBe("no");
    expect(await reading('model = "x"\n[tools]\nweb = true\n')).toBe("no");
    expect(await reading("[tools.update_plan]\nenabled = false\n")).toBe("no");
    expect(await reading("[tools.update_plan]\nenabled = true # on\n")).toBe("yes");
    expect(await reading('[a]\nx = 1\n[b]\ny = "[tools.update_plan]"\n[ tools . "update_plan" ] # plan\nenabled = true\n[c]\nenabled = false\n')).toBe("yes");
    expect(await reading("tools.update_plan.enabled = true\n")).toBe("yes");
    expect(await reading("[tools]\nupdate_plan = { enabled = true }\n")).toBe("yes");
    // `enabled = true` of another table is not update_plan's.
    expect(await reading("[features]\nenabled = true\n")).toBe("no");
    // A profile may turn it on without the config's own table saying so.
    expect(await reading("[profiles.work.tools.update_plan]\nenabled = true\n")).toBe("unknown");
    // Text inside a multiline string, in either quoting style, is not a setting.
    for (const q of ['"""', "'''"]) {
      expect(await reading(`tools.update_plan.enabled = true\ndeveloper_instructions = ${q}\n[tools.update_plan]\nenabled = false\n${q}\n`)).toBe("yes");
      expect(await reading(`tools.update_plan.enabled = false\ndeveloper_instructions = ${q}\n[tools.update_plan]\nenabled = true\n${q}\n`)).toBe("no");
      expect(await reading(`developer_instructions = ${q}\nprofiles.x.update_plan\n${q}\n[tools.update_plan]\nenabled = true\n`)).toBe("yes");
    }
    // A quote inside the string, an escaped delimiter and a comment's quotes do not end or start it early.
    expect(await reading('x = """\\"""\n[tools.update_plan]\nenabled = false\n"""\ntools.update_plan.enabled = true\n')).toBe("yes");
    expect(await reading('# """\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading('x = """a"""\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading("x = '''a'''\n[tools.update_plan]\nenabled = true\n")).toBe("yes");
    // A line of a multiline array that looks like a header is not one.
    expect(await reading("[tools.update_plan]\nlist = [\n  [1, 2],\n  [3, 4]\n]\nenabled = true\n")).toBe("yes");
    expect(await reading("[tools.update_plan]\nlist = [\n  [1, 2],\n  [3]\n]\nenabled = true\n")).toBe("yes");
    expect(await reading('[tools.update_plan]\nlist = [\n  ["x"], # row\n  ["a]b"]\n]\nenabled = true\n')).toBe("yes");
    // A multiline string may end in one or two quotes before its delimiter; the line's own brackets still close.
    expect(await reading('list = ["""a""""]\n[tools.update_plan]\nenabled = true\n')).toBe("yes");
    expect(await reading("list = ['''a''''']\n[tools.update_plan]\nenabled = true\n")).toBe("yes");
    rmSync(path.join(dir, "config.toml"));
    mkdirSync(path.join(dir, "config.toml"));
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toEqual({ enabled: "unknown", file: path.join(dir, "config.toml") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A fake Kata that answers `version --json` and `agent-hook status codex --json` (user and project scope), plus a Codex home and a data folder.
function statusFixture(over: { version?: string; contract?: boolean; attention?: boolean; end?: boolean; config?: string | null } = {}) {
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
  const env = { ...process.env, CODEX_HOME: home, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kata };
  const status = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => spawnSync("sh", ["plugins/codex/src/run.sh", "status", ...args], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...env, ...extra } }).stdout;
  return { root, home, data, env, status, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("status prints one row per check with the fix beside each failing one", () => {
  const f = statusFixture({ version: "0.23.0", contract: false, attention: false, config: "[features]\nx = 1\n" });
  try {
    const out = f.status();
    expect(out).toContain(`kata-codex ${PLUGIN_VERSION}`);
    expect(out).toMatch(/^bun +\d+\.\d+\.\d+$/m);
    expect(out).toMatch(/^kata +0\.23\.0 — below the minimum 0\.24\.0\. Upgrade Kata and retry\.$/m);
    expect(out).toMatch(/^contract hook +none — run kata agent-hook install codex$/m);
    expect(out).toMatch(/^attention hook +none — run kata agent-hook install codex$/m);
    expect(out).toContain(`no — set [tools.update_plan] enabled = true in ${path.join(f.home, "config.toml")} and restart Codex`);
    expect(out).toMatch(/^last hook +hooks never ran — trust them in \/hooks and check that bun is on PATH$/m);
    expect(out).toContain(`${f.data} (0 session files)`);
  } finally { f.close(); }
});

test("status with everything set shows the resolved state directory and the last hook after one ran", () => {
  const f = statusFixture();
  try {
    expect(hook(f.root, f.env, E.prompt({ session_id: "status-lead", cwd: f.root })).status).toBe(0);
    expect(JSON.parse(readFileSync(path.join(f.data, "last-hook.json"), "utf8"))).toMatchObject({ event: "UserPromptSubmit", at: expect.any(Number) });
    const out = f.status();
    expect(out).toMatch(/^kata +0\.26\.0$/m);
    expect(out).toMatch(/^contract hook +kata hook \(user\)$/m);
    expect(out).toMatch(/^attention hook +kata hook \(user\)$/m);
    expect(out).toMatch(/^update_plan +yes \(/m);
    expect(out).toContain(`${f.data} (1 session files)`);
    expect(out).toMatch(/^last hook +UserPromptSubmit \d+ s ago$/m);
    expect(out).not.toMatch(/never ran|required|run kata/);
  } finally { f.close(); }
});

test("status names a half-installed attention hook, the missing direction and the repair, with the switch on or off", () => {
  const f = statusFixture({ end: false });
  try {
    const row = /^attention hook +kata hook \(user\), end missing — run kata agent-hook install codex, then trust it in \/hooks$/m;
    expect(f.status()).toMatch(row);
    expect(f.status([], { KATA_CODEX_CONTRACT: "on" })).toMatch(/^attention +kata hook \(user\), end missing — run kata agent-hook install codex, then trust it in \/hooks; the plugin supplies none$/m);
  } finally { f.close(); }
});

test("status reads Kata's hook installed without the contract as attention only, with the switch or the install that adds the contract", () => {
  const f = statusFixture({ contract: false });
  try {
    const out = f.status();
    expect(out).toMatch(/^contract hook +attention only \(user\) — set KATA_CODEX_CONTRACT=on, or run kata agent-hook install codex$/m);
    expect(out).toMatch(/^attention hook +kata hook \(user\)$/m);
    // With the switch on, the rows name who supplies each feature.
    const on = f.status([], { KATA_CODEX_CONTRACT: "on" });
    expect(on).toMatch(/^contract +plugin$/m);
    expect(on).toMatch(/^attention +kata hook \(user\)$/m);
    expect(on).toMatch(/^inbox +plugin$/m);
  } finally { f.close(); }
});

// Kata's hook status as `kata agent-hook status codex --json` prints it, with the entries configured at user scope.
const hookStatus = (contract: boolean, attention: boolean, end = attention) => JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract, attention_start: attention, attention_end: end } }] });
const attentionCalls = (root: string) => existsSync(path.join(root, "attention-calls")) ? readFileSync(path.join(root, "attention-calls"), "utf8").split("\n").filter(Boolean) : [];

test("With KATA_CODEX_CONTRACT on and no Kata hook, the lead gets the contract once per context and KATA_REF's attention starts and ends under one generation", () => {
  const f = planFixture("supply-lead", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    delete f.env.KATA_SESSION_ID;
    const start = f.run(E.start());
    expect(start.status).toBe(0);
    expect(contextOf(start.stdout)).toContain("Fake contract");
    expect(JSON.parse(start.stdout).systemMessage ?? "").not.toContain("hook");
    expect(contextOf(f.idle(E.prompt({ prompt: "Continue" })).stdout)).not.toContain("Fake contract");
    // A child never gets the lead's contract, and its own start and end write no attention.
    expect(contextOf(f.start("child-a").stdout)).not.toContain("Fake contract");
    expect(f.run(E.end({ agent_id: "child-a" })).status).toBe(0);
    // A compaction leaves the model without it: the next prompt carries it again.
    f.run(E.compact());
    expect(contextOf(f.idle(E.prompt({ prompt: "Go on" })).stdout)).toContain("Fake contract");
    expect(f.run(E.end()).status).toBe(0);
    const calls = attentionCalls(f.root);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toStartWith("KATA_SESSION_ID=codex-supply-lead agent-hook attention-native codex start --session supply-lead --ref demo#par1");
    expect(calls[1]).toStartWith("KATA_SESSION_ID=codex-supply-lead agent-hook attention-native codex end --session supply-lead --ref demo#par1");
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, Kata is asked for the contract only while the lead's context lacks it, and the switch turned off stops it", () => {
  const f = planFixture("contract-due", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    f.env.KATA_CODEX_CONTRACT = "on";
    const fetches = () => f.log().filter(line => line.startsWith("agent-contract-hook")).length;
    expect(contextOf(f.run(E.start()).stdout)).toContain("Fake contract");
    const fetched = fetches();
    for (const prompt of ["one", "two", "three"]) expect(contextOf(f.idle(E.prompt({ prompt })).stdout)).not.toContain("Fake contract");
    expect(fetches()).toBe(fetched);
    // Turned off after the start decided: a reset context gets no contract from the plugin.
    f.run(E.compact());
    f.env.KATA_CODEX_CONTRACT = "off";
    expect(contextOf(f.idle(E.prompt({ prompt: "after" })).stdout)).not.toContain("Fake contract");
    expect(fetches()).toBe(fetched);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, the attention the plugin started is ended at SessionEnd whatever a later SessionStart decided, and a failed start still gets its end", () => {
  const f = planFixture("attended-lead", false);
  try {
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    // The first start fails (Kata down); a resume starts again, as Kata's own hook would.
    writeFileSync(path.join(f.root, "fail-attention"), "");
    f.run(E.start());
    rmSync(path.join(f.root, "fail-attention"));
    f.run(E.resume());
    // A later resume reads an unclear status: it is told, starts nothing, and does not cancel the end.
    writeFileSync(path.join(f.root, "hook-status"), "not json");
    const unclear = f.run(E.resume());
    expect(JSON.parse(unclear.stdout).systemMessage).toContain("it is unclear whether Kata's codex hook supplies session attention");
    f.run(E.end());
    expect(attentionCalls(f.root).map(call => call.split(" ")[4])).toEqual(["start", "start", "end"]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, a session resumed in another project's folder with a short KATA_REF starts and ends its attention on the qualified parent it kept", () => {
  const f = planFixture("kept-lead");
  const other = mkdtempSync(path.join(os.tmpdir(), "kata-codex-other-"));
  try {
    writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "par1" });
    delete f.env.KATA_SESSION_ID;
    f.run(E.start());
    f.run(E.end());
    rmSync(path.join(f.root, "attention-calls"));
    const there = (event: Record<string, unknown>) => hook(f.root, f.env, { ...event, session_id: "kept-lead", cwd: other });
    there(E.start());
    there(E.end());
    const refs = attentionCalls(f.root).map(call => call.match(/--ref (\S+)/)![1]);
    expect(refs).toEqual(["demo#par1", "demo#par1"]);
  } finally { f.close(); rmSync(other, { recursive: true, force: true }); }
});

// A lead whose attention the plugin writes: the switch on, no Kata hook, KATA_REF set and no inherited generation.
function suppliedLead(session: string) {
  const f = planFixture(session, false);
  writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
  Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
  delete f.env.KATA_SESSION_ID;
  return f;
}
const recordOf = (root: string, session: string) => { const file = path.join(root, "attention", `${session}.json`); return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined; };
// An event of another lead session than the fixture's.
const runAs = (f: { root: string; env: NodeJS.ProcessEnv }, session: string, event: Record<string, unknown>) => hook(f.root, f.env, { ...event, session_id: session, cwd: f.root });
const statusOf = (f: { root: string; env: NodeJS.ProcessEnv }) => spawnSync("sh", ["plugins/codex/src/run.sh", "status", "--data", f.root], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...f.env, CODEX_HOME: CONFIGURED_HOME } }).stdout;
const endCalls = (root: string) => attentionCalls(root).filter(call => call.split(" ")[4] === "end");
const flag = (root: string, name: string, on: boolean) => { if (on) writeFileSync(path.join(root, name), ""); else rmSync(path.join(root, name), { force: true }); };

test("an attention end Kata could not be asked stays owed, and a replayed SessionEnd makes it again until Kata takes it", () => {
  const f = suppliedLead("owed-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    expect(f.run(E.end()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "owed-end").entries).toMatchObject([{ ref: "demo#par1", generation: "codex-owed-end", ending: { attempts: 1 } }]);
    flag(f.root, "end-down", false);
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "owed-end")).toBeUndefined();
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
  } finally { f.close(); }
});

test("an attention end Kata refuses is dropped at once and said once, with the command that ends it by hand", () => {
  const f = suppliedLead("refused-end");
  try {
    f.run(E.start());
    flag(f.root, "end-refused", true);
    const refused = f.run(E.end());
    // SessionEnd has no answer to carry it: it is kept for the next lead's SessionStart, and the status script shows it meanwhile.
    expect(refused.stderr).toBe("");
    expect(statusOf(f)).toContain("attention notice");
    const told = JSON.parse(runAs(f, "refused-next", E.start()).stdout).systemMessage;
    expect(told).toContain("Kata refused to end the session attention of demo#par1 (session refused-end)");
    expect(told).toContain("kata agent-hook attention-native codex end --session 'refused-end' --ref 'demo#par1'");
    expect(recordOf(f.root, "refused-end")).toBeUndefined();
    expect(statusOf(f)).not.toContain("attention notice");
    expect(String(JSON.parse(runAs(f, "refused-third", E.start()).stdout).systemMessage ?? "")).not.toContain("refused");
    expect(endCalls(f.root)).toHaveLength(1);
  } finally { f.close(); }
});

test("an attention end is tried three times in all, then dropped and said, and a pending end older than a week is dropped without a call", () => {
  const f = suppliedLead("tries-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    expect(f.run(E.end()).stderr).toBe("");
    expect(f.run(E.end()).stderr).toBe("");
    expect(f.run(E.end()).stderr).toBe("");
    // The last attempt is shown as one that will be dropped, not retried.
    expect(recordOf(f.root, "tries-end")).toBeUndefined();
    expect(JSON.parse(runAs(f, "tries-next", E.start()).stdout).systemMessage).toContain("Kata could not be reached in 3 attempts");
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(3);
    // An end owed for more than seven days is dropped by the next lead's SessionStart, with no call.
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "week-old.json"), JSON.stringify({ version: 1, session: "week-old", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-week-old", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }] }));
    flag(f.root, "end-down", false);
    const start = runAs(f, "next-lead", E.start());
    expect(JSON.parse(start.stdout).systemMessage).toContain("Kata: the session attention of demo#par1 (session week-old) is still not ended: it was not ended in 3 attempts or 7 days");
    expect(recordOf(f.root, "week-old")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(3);
  } finally { f.close(); }
});

test("an attention end uses the ref, folder and generation the start saved, whatever KATA_REF, KATA_SESSION_ID and the event's folder say by then", () => {
  const f = suppliedLead("saved-end");
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), "kata-codex-elsewhere-"));
  try {
    f.run(E.start());
    Object.assign(f.env, { KATA_REF: "demo#zz99", KATA_SESSION_ID: "launcher-9" });
    expect(hook(f.root, f.env, { ...E.end(), session_id: "saved-end", cwd: elsewhere }).status).toBe(0);
    expect(endCalls(f.root)).toEqual(["KATA_SESSION_ID=codex-saved-end agent-hook attention-native codex end --session saved-end --ref demo#par1 --json --workspace " + f.root]);
    expect(readFileSync(path.join(f.root, "attention-cwd"), "utf8").split("\n").filter(Boolean).at(-1)).toBe(realpathSync(f.root));
  } finally { rmSync(elsewhere, { recursive: true, force: true }); f.close(); }
});

test("a start with the same ref, generation and session takes over a pending end, and the session's own end then ends it", () => {
  const f = suppliedLead("superseded-end");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.run(E.resume());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "superseded-end").entries[0].ending).toBeUndefined();
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "superseded-end")).toBeUndefined();
  } finally { f.close(); }
});

test("a later lead's SessionStart retries the ends other sessions still owe, two at most each time, and the plugin's own start is not held up by them", () => {
  const f = suppliedLead("sweep-a");
  try {
    for (const id of ["sweep-a", "sweep-b", "sweep-c"]) runAs(f, id, E.start());
    flag(f.root, "end-down", true);
    for (const id of ["sweep-a", "sweep-b", "sweep-c"]) runAs(f, id, E.end());
    expect(endCalls(f.root)).toHaveLength(3);
    flag(f.root, "end-down", false);
    const start = runAs(f, "sweep-d", E.start());
    expect(start.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(5);
    expect(["sweep-a", "sweep-b", "sweep-c"].filter(id => recordOf(f.root, id))).toHaveLength(1);
    runAs(f, "sweep-e", E.start());
    expect(endCalls(f.root)).toHaveLength(6);
    expect(["sweep-a", "sweep-b", "sweep-c"].filter(id => recordOf(f.root, id))).toHaveLength(0);
  } finally { f.close(); }
});

// A session that ran its last hook `hours` ago: its state file and its entries' start are moved back, and the record file with them.
const idleFor = (root: string, session: string, hours: number, { keepState = true } = {}) => {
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

test("an attention entry of a session that exited without SessionEnd is ended once the session has been idle for 72 hours, and one idle for less is left alone", () => {
  const f = suppliedLead("idle-a");
  try {
    for (const id of ["idle-a", "idle-b", "idle-c"]) runAs(f, id, E.start());
    idleFor(f.root, "idle-a", 73);
    idleFor(f.root, "idle-b", 71);
    runAs(f, "idle-d", E.start());
    expect(endCalls(f.root)).toEqual(["KATA_SESSION_ID=codex-idle-a agent-hook attention-native codex end --session idle-a --ref demo#par1 --json --workspace " + f.root]);
    expect(recordOf(f.root, "idle-a")).toBeUndefined();
    for (const id of ["idle-b", "idle-c"]) expect(recordOf(f.root, id).entries[0].ending).toBeUndefined();
    // Idle ones are ended no matter how long ago; a later hook of the session before that keeps it live.
    idleFor(f.root, "idle-b", 80);
    runAs(f, "idle-e", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "idle-b")).toBeUndefined();
  } finally { f.close(); }
});

test("a promoted idle entry owes its end from the sweep on, so a Kata outage counts attempts from then and not from the session's last hook", () => {
  const f = suppliedLead("promoted-a");
  try {
    runAs(f, "promoted-a", E.start());
    // Idle for twenty days: ended from the sweep's time, not dropped as older than a week.
    idleFor(f.root, "promoted-a", 24 * 20);
    flag(f.root, "end-down", true);
    const before = Date.now();
    runAs(f, "promoted-b", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    const ending = recordOf(f.root, "promoted-a").entries[0].ending;
    expect(ending.attempts).toBe(1);
    expect(ending.at).toBeGreaterThanOrEqual(before - 1000);
  } finally { f.close(); }
});

test("an idle session whose state file is gone is judged by its record's own age", () => {
  const f = suppliedLead("nostate-a");
  try {
    runAs(f, "nostate-a", E.start());
    runAs(f, "nostate-b", E.start());
    idleFor(f.root, "nostate-a", 100, { keepState: false });
    idleFor(f.root, "nostate-b", 100, { keepState: false });
    // The record of b is touched, as a hook of the session would: it is not idle.
    const touched = path.join(f.root, "attention", "nostate-b.json");
    writeFileSync(touched, JSON.stringify({ ...JSON.parse(readFileSync(touched, "utf8")), entries: JSON.parse(readFileSync(touched, "utf8")).entries.map((e: object) => ({ ...e, startedAt: Date.now() })) }));
    runAs(f, "nostate-c", E.start());
    expect(recordOf(f.root, "nostate-a")).toBeUndefined();
    expect(recordOf(f.root, "nostate-b")).toBeDefined();
  } finally { f.close(); }
});

test("an entry whose start is older than 72 hours but whose session saved its state lately is not ended", () => {
  const f = suppliedLead("recent-state");
  try {
    runAs(f, "recent-state", E.start());
    idleFor(f.root, "recent-state", 100);
    const now = new Date();
    utimesSync(path.join(f.root, "session", "recent-state.json"), now, now);
    runAs(f, "recent-next", E.start());
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "recent-state").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("with the state file gone, a record changed lately keeps an old entry alive: the record's own change decides", () => {
  const f = suppliedLead("rec-mtime");
  try {
    runAs(f, "rec-mtime", E.start());
    idleFor(f.root, "rec-mtime", 100, { keepState: false });
    const now = new Date();
    utimesSync(path.join(f.root, "attention", "rec-mtime.json"), now, now);
    runAs(f, "rec-next", E.start());
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "rec-mtime").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("a session that resumes after 72 hours idle never has its own entries ended as idle", () => {
  const f = suppliedLead("own-idle");
  try {
    runAs(f, "own-idle", E.start());
    idleFor(f.root, "own-idle", 100);
    // Resumed on another ticket: the old entry is not this start's to take over, and it is not idle for a session that is running now.
    const resumed = hook(f.root, { ...f.env, KATA_REF: "demo#par2" }, { ...E.resume(), session_id: "own-idle", cwd: f.root });
    expect(resumed.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "own-idle").entries.map((e: any) => [e.ref, e.ending])).toEqual([["demo#par1", undefined], ["demo#par2", undefined]]);
  } finally { f.close(); }
});

test("a session whose state lock was taken lately is not ended as idle even though its state file is old", async () => {
  const f = suppliedLead("waking");
  try {
    runAs(f, "waking", E.start());
    idleFor(f.root, "waking", 100);
    // A hook of the session is running: it holds the state lock and writes the file only when it finishes.
    const lock = await fileStore(path.join(f.root, "session")).acquire("waking", 1000);
    try {
      runAs(f, "waking-next", E.start());
      expect(endCalls(f.root)).toHaveLength(0);
      expect(recordOf(f.root, "waking").entries[0].ending).toBeUndefined();
    } finally { await lock.release(); }
  } finally { f.close(); }
}, 20_000);

test("the status script shows an idle entry that has not been ended yet, with how long its session has been silent", () => {
  const f = suppliedLead("status-idle");
  try {
    runAs(f, "status-idle", E.start());
    idleFor(f.root, "status-idle", 100);
    const row = statusOf(f).split("\n").find(line => line.startsWith("pending end"))!;
    expect(row).toContain("demo#par1 (session status-idle, no hook for 4 days)");
    expect(row).toContain("taken as ended, and ended by a lead SessionStart (at most five records and two Kata calls per sweep, as the hook's time allows)");
    expect(row).toContain("kata agent-hook attention-native codex end --session 'status-idle' --ref 'demo#par1'");
  } finally { f.close(); }
});

test("a SessionEnd tells every end its own session drops, with no cap", () => {
  const f = suppliedLead("own-many");
  try {
    runAs(f, "own-many", E.start());
    const file = path.join(f.root, "attention", "own-many.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries = Array.from({ length: 5 }, (_, i) => ({ ref: `demo#own${i}`, cwd: f.root, generation: `codex-own-${i}`, startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }));
    writeFileSync(file, JSON.stringify(record));
    runAs(f, "own-many", E.end());
    const message = JSON.parse(runAs(f, "own-many-next", E.start()).stdout).systemMessage as string;
    expect(message.match(/is still not ended/g)).toHaveLength(5);
    expect(message).not.toContain("more session attention");
  } finally { f.close(); }
});

test("a SessionEnd that is cut off while its own session ends still keeps the command of an end it dropped", () => {
  const f = suppliedLead("end-cut");
  try {
    runAs(f, "end-cut", E.start());
    const file = path.join(f.root, "attention", "end-cut.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries = [{ ref: "demo#old9", cwd: f.root, generation: "codex-old9", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }];
    writeFileSync(file, JSON.stringify(record));
    // Kata answers the session's own end slowly: the hook runs out of its time before that end returns.
    flag(f.root, "slow-show", true);
    const ended = hook(f.root, { ...f.env, KATA_CODEX_HOOK_BUDGET_MS: "1500" }, { ...E.end(), session_id: "end-cut", cwd: f.root });
    expect(ended.status).toBe(0);
    flag(f.root, "slow-show", false);
    expect(recordOf(f.root, "end-cut")).toBeUndefined();
    const message = JSON.parse(runAs(f, "end-cut-next", E.start()).stdout).systemMessage as string;
    expect(message).toContain("KATA_SESSION_ID='codex-old9' kata agent-hook attention-native codex end --session 'end-cut' --ref 'demo#old9'");
  } finally { f.close(); }
});

test("a record that cannot be read does not stop the sweep from ending the others", () => {
  const f = suppliedLead("bad-a");
  try {
    runAs(f, "bad-a", E.start());
    idleFor(f.root, "bad-a", 100);
    writeFileSync(path.join(f.root, "attention", "bad-newer.json"), JSON.stringify({ version: 99, session: "bad-newer", entries: [] }));
    writeFileSync(path.join(f.root, "attention", "bad-garbage.json"), "{not json");
    const start = runAs(f, "bad-b", E.start());
    expect(start.status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "bad-a")).toBeUndefined();
  } finally { f.close(); }
});

test("a SessionStart locks at most five records that owe an end, oldest first, and tells of three dropped ends and how many more there were", () => {
  const f = suppliedLead("cap-a");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    // Eight records with an end owed for more than a week (dropped with no call), and a record with nothing owed.
    for (let i = 1; i <= 8; i++) writeFileSync(path.join(f.root, "attention", `cap-${i}.json`), JSON.stringify({ version: 1, session: `cap-${i}`, entries: [{ ref: "demo#par1", cwd: f.root, generation: `codex-cap-${i}`, startedAt: 1, ending: { at: Date.now() - (30 - i) * 86_400_000, attempts: 1 } }] }));
    writeFileSync(path.join(f.root, "attention", "cap-live.json"), JSON.stringify({ version: 1, session: "cap-live", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-cap-live", startedAt: Date.now() }] }));
    const message = JSON.parse(runAs(f, "cap-start", E.start()).stdout).systemMessage as string;
    // The oldest five (1 to 5) are gone, the rest wait.
    expect([1, 2, 3, 4, 5, 6, 7, 8].filter(i => recordOf(f.root, `cap-${i}`))).toEqual([6, 7, 8]);
    expect(recordOf(f.root, "cap-live")).toBeDefined();
    expect(message.match(/is still not ended/g)).toHaveLength(3);
    expect(message).toContain("and 2 more session attentions are still not ended");
    // The two dropped past the cap are not lost: the next lead's SessionStart tells each one's command, with its folder and generation.
    const later = JSON.parse(runAs(f, "cap-later", E.start()).stdout).systemMessage as string;
    for (const i of [4, 5]) expect(later).toContain(`cd '${f.root}' && KATA_SESSION_ID='codex-cap-${i}' kata agent-hook attention-native codex end --session 'cap-${i}' --ref 'demo#par1'`);
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
});

// The ending of a stale session's attention must not reach another live session of the same generation and issue: Kata keys the owner on the session too.
test("ending a stale session's attention with real Kata leaves the attention of another live session on the same ticket and generation", { timeout: 60000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-stale-owner");
  const made = await real.run(["create", "Stale owner parent", "--agent", "--idempotency-key", "stale-owner-parent"], root, undefined, real.env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  await real.run(["claim", ref], root, undefined, real.env);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary, KATA_CODEX_CONTRACT: "on", KATA_REF: ref, KATA_SESSION_ID: "shared-launch" };
  const run = (session: string, event: Record<string, unknown>, as: NodeJS.ProcessEnv = env) => hook(root, as, { ...event, session_id: session, cwd: root });
  const attention = async () => { const m = JSON.parse((await real.run(["show", ref, "--json"], root, undefined, env)).stdout).issue.metadata ?? {}; return { state: m["work.attention"], session: m["work.attention_session"] }; };
  run("stale-a", E.start());
  run("live-b", E.start());
  expect(recordOf(data, "stale-a").entries[0].generation).toBe("shared-launch");
  expect(recordOf(data, "live-b").entries[0].generation).toBe("shared-launch");
  const before = await attention();
  expect(before.state).toBe("ok");
  idleFor(data, "stale-a", 100);
  // A third lead's SessionStart (one with no ticket of its own) ends the stale one with the real `attention-native end --session stale-a`.
  const { KATA_REF: _, ...unattended } = env;
  run("sweeper-c", E.start(), unattended);
  expect(recordOf(data, "stale-a")).toBeUndefined();
  expect(recordOf(data, "live-b")).toBeDefined();
  expect(await attention()).toMatchObject({ state: "ok" });
  run("live-b", E.end());
  expect((await attention()).state).toBe("needs-human");
});

test("a record another hook holds is skipped by the retry, not waited for, and tried at the next SessionStart", async () => {
  const f = suppliedLead("busy-a");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    flag(f.root, "end-down", true);
    runAs(f, "busy-a", E.start());
    runAs(f, "busy-a", E.end());
    flag(f.root, "end-down", false);
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("busy-a", 5000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    expect(runAs(f, "busy-b", E.start()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "busy-a")).toBeDefined();
    holder.kill();
    await new Promise(resolve => holder!.once("exit", resolve));
    runAs(f, "busy-c", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "busy-a")).toBeUndefined();
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("a SessionEnd that runs out of time waiting for the session's lock has still recorded its end, which a later SessionStart makes", async () => {
  const f = suppliedLead("locked-end");
  try {
    f.run(E.start());
    const lock = await fileStore(path.join(f.root, "session")).acquire("locked-end", 1000);
    try {
      const end = f.run(E.end());
      expect(end.status).toBe(0);
      expect(end.stderr).toContain("skipped the SessionEnd hook");
    } finally { await lock.release(); }
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "locked-end").entries[0].ending).toMatchObject({ attempts: 0 });
    runAs(f, "after-lock", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "locked-end")).toBeUndefined();
  } finally { f.close(); }
}, 20_000);

test("the attention record is written before the start call, so a start that outlives its hook still gets its end", () => {
  const f = suppliedLead("cut-start");
  try {
    flag(f.root, "slow-attention", true);
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    const start = f.run(E.start());
    expect(start.status).toBe(0);
    expect(recordOf(f.root, "cut-start").entries).toMatchObject([{ ref: "demo#par1", generation: "codex-cut-start" }]);
    flag(f.root, "slow-attention", false);
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "cut-start")).toBeUndefined();
  } finally { f.close(); }
}, 20_000);

test("a resume that qualifies the ref its first start held bare does not leave the first start's end to close the new session", () => {
  const f = suppliedLead("requalify");
  try {
    f.env.KATA_REF = "par1";
    flag(f.root, "fail-attention", true);
    f.run(E.start());
    f.run(E.end());
    flag(f.root, "fail-attention", false);
    expect(endCalls(f.root)).toHaveLength(1);
    f.env.KATA_REF = "demo#par1";
    f.run(E.resume());
    // The old end goes with the new start for the same issue; nothing ends it after.
    f.run(E.prompt({ prompt: "go" }));
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "requalify").entries).toHaveLength(1);
    expect(recordOf(f.root, "requalify").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("a resume with another KATA_REF ends the first one's owed end before the new start", () => {
  const f = suppliedLead("other-ref");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.env.KATA_REF = "demo#zz99";
    f.run(E.resume());
    const calls = attentionCalls(f.root).map(call => call.split(" ")[4] + ":" + call.match(/--ref (\S+)/)![1]);
    expect(calls).toEqual(["start:demo#par1", "end:demo#par1", "end:demo#par1", "start:demo#zz99"]);
  } finally { f.close(); }
});

test("an end owed under the old generation is ended under it after KATA_SESSION_ID changed, and the new start has its own", () => {
  const f = suppliedLead("new-generation");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.env.KATA_SESSION_ID = "launcher-new";
    f.run(E.resume());
    expect(attentionCalls(f.root).map(call => call.split(" ")[0])).toEqual(["KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=launcher-new"]);
  } finally { f.close(); }
});

test("a forked session has a record of its own, and the original's owed end is not touched by it", () => {
  const f = suppliedLead("fork-parent");
  try {
    f.run(E.start());
    runAs(f, "fork-child", E.start());
    expect(recordOf(f.root, "fork-parent").entries).toHaveLength(1);
    expect(recordOf(f.root, "fork-child").entries[0].generation).toBe("codex-fork-child");
    runAs(f, "fork-child", E.end());
    expect(recordOf(f.root, "fork-parent").entries[0].ending).toBeUndefined();
    expect(recordOf(f.root, "fork-child")).toBeUndefined();
  } finally { f.close(); }
});

test("a record another hook holds through a long end call does not keep SessionEnd from marking the end owed", async () => {
  const f = suppliedLead("held-end");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    f.run(E.start());
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("held-end", 5000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    expect(f.run(E.end()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(0);
    holder.kill();
    await new Promise(resolve => holder!.once("exit", resolve));
    expect(statusOf(f)).toMatch(/^pending end +demo#par1 \(session held-end/m);
    delete f.env.KATA_CODEX_HOOK_BUDGET_MS;
    runAs(f, "held-next", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "held-end")).toBeUndefined();
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("a resumed start that cannot take its record's lock says the session runs without attention, on stderr and in status", async () => {
  const f = suppliedLead("held-start");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    f.run(E.start());
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("held-start", 8000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    const resumed = f.run(E.resume());
    expect(resumed.stderr).toContain("session held-start runs without it");
    expect(statusOf(f)).toContain("attention notice");
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("with KATA_CODEX_CONTRACT off no attention folder is made, and a record from when it was on is still swept", () => {
  const f = planFixture("off-switch", false);
  try {
    f.env.KATA_REF = "demo#par1";
    f.run(E.start());
    f.run(E.end());
    runAs(f, "off-other", E.start());
    expect(existsSync(path.join(f.root, "attention"))).toBe(false);
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "old.json"), JSON.stringify({ version: 1, session: "old", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-old", startedAt: 1, ending: { at: Date.now(), attempts: 0 } }] }));
    runAs(f, "off-third", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
  } finally { f.close(); }
});

test("a sweep gives a call no more than the hook has left, and skips it when that is too little, however high KATA_HTTP_TIMEOUT is", () => {
  const f = suppliedLead("budget-a");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    Object.assign(f.env, { KATA_HTTP_TIMEOUT: "9s", KATA_CODEX_HOOK_BUDGET_MS: "3000" });
    runAs(f, "budget-b", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "budget-a")).toBeDefined();
    delete f.env.KATA_CODEX_HOOK_BUDGET_MS;
    runAs(f, "budget-c", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
  } finally { f.close(); }
});

test("an end owed for more than a week is dropped and said at a SessionStart whatever KATA_HTTP_TIMEOUT is", () => {
  const f = suppliedLead("drop-high");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "ancient.json"), JSON.stringify({ version: 1, session: "ancient", entries: [{ ref: "demo#par1", cwd: f.root, generation: "g", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }] }));
    Object.assign(f.env, { KATA_HTTP_TIMEOUT: "9s", KATA_CODEX_HOOK_BUDGET_MS: "3000" });
    const start = f.run(E.start());
    expect(JSON.parse(start.stdout).systemMessage).toContain("(session ancient) is still not ended");
    expect(recordOf(f.root, "ancient")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
});

test("a resume that must end an older generation first still runs its own start and delivers the SessionStart context when Kata is slow", () => {
  const f = suppliedLead("slow-resume");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    writeFileSync(path.join(f.root, "slow-end"), "4");
    Object.assign(f.env, { KATA_SESSION_ID: "launcher-slow", KATA_CODEX_HOOK_BUDGET_MS: "7000" });
    const began = Date.now();
    const resumed = f.run(E.resume());
    // The capped end is killed at what the hook has left (about 1.5 s here), not run for its 4 s (about 3.2 s with the whole hook).
    expect(Date.now() - began).toBeLessThan(2_500);
    expect(contextOf(resumed.stdout)).toContain("Fake contract");
    expect(attentionCalls(f.root).filter(c => c.split(" ")[4] === "start").at(-1)).toStartWith("KATA_SESSION_ID=launcher-slow");
  } finally { f.close(); }
}, 30_000);

test("a resume whose own settle had no room never ends its old entry after the start: the next SessionStart does", () => {
  const f = suppliedLead("order-own");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    Object.assign(f.env, { KATA_REF: "demo#other1", KATA_HTTP_TIMEOUT: "9s" });
    f.run(E.resume());
    const kinds = () => attentionCalls(f.root).map(c => `${c.split(" ")[4]} ${c.match(/--ref (\S+)/)![1]}`);
    expect(kinds().slice(kinds().lastIndexOf("start demo#other1") + 1).filter(c => c.startsWith("end"))).toEqual([]);
    expect(recordOf(f.root, "order-own").entries.map((e: { ref: string }) => e.ref)).toContain("demo#par1");
    delete f.env.KATA_HTTP_TIMEOUT;
    f.run(E.resume());
    expect(kinds()).toContain("end demo#par1");
  } finally { f.close(); }
}, 30_000);

test("a bare ref resolved in another project's folder is not the issue a qualified ref of this project names", async () => {
  const dirs = ["x", "y"].map(name => { const dir = mkdtempSync(path.join(os.tmpdir(), `kata-codex-proj-${name}-`)); writeFileSync(path.join(dir, ".kata.toml"), `version = 1\n[project]\nname = "${name}"\n`); return dir; });
  try {
    const { sameIssue } = await import("../../plugins/codex/src/attention-record");
    expect(await sameIssue({ ref: "abcd", cwd: dirs[1]! }, { ref: "x#abcd", cwd: dirs[0]! })).toBe(false);
    expect(await sameIssue({ ref: "abcd", cwd: dirs[0]! }, { ref: "x#abcd", cwd: dirs[1]! })).toBe(true);
  } finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
});

test("an end that times out counts as Kata not reachable: it stays owed and is retried, not dropped as refused", () => {
  const f = suppliedLead("slow-end-lead");
  try {
    f.run(E.start());
    writeFileSync(path.join(f.root, "slow-end"), "4");
    f.run(E.end());
    expect(recordOf(f.root, "slow-end-lead").entries[0].ending).toMatchObject({ attempts: 1 });
    expect(statusOf(f)).not.toContain("attention notice");
  } finally { f.close(); }
}, 20_000);

test("a SessionEnd whose Kata version check is slow counts its end as unreachable before the hook's own deadline", () => {
  const f = suppliedLead("slow-probe");
  try {
    f.run(E.start());
    // On its last attempt: the end the bound counts as an outage is dropped at once, which a hook cut off at its deadline (the attempt saved, the call still waiting) never gets to do.
    const file = path.join(f.root, "attention", "slow-probe.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries[0].ending = { at: Date.now(), attempts: 2 };
    writeFileSync(file, JSON.stringify(record));
    writeFileSync(path.join(f.root, "slow-version"), "5");
    const ended = f.run(E.end());
    expect(ended.status).toBe(0);
    expect(recordOf(f.root, "slow-probe")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
}, 20_000);

test("a hook cut off during its end call has used the attempt and leaves the end owed", () => {
  const f = suppliedLead("cut-end");
  try {
    f.run(E.start());
    writeFileSync(path.join(f.root, "slow-end"), "4");
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    expect(f.run(E.end()).status).toBe(0);
    expect(recordOf(f.root, "cut-end").entries[0].ending).toMatchObject({ attempts: 1 });
  } finally { f.close(); }
}, 20_000);

test("the sweep takes this session's owed end first among three records competing for two slots", () => {
  const f = planFixture("rank-own", false);
  try {
    f.env.KATA_REF = "demo#par1";
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    for (const [id, at] of [["rank-a", 1], ["rank-b", 2], ["rank-own", 3]] as const) writeFileSync(path.join(f.root, "attention", `${id}.json`), JSON.stringify({ version: 1, session: id, entries: [{ ref: "demo#par1", cwd: f.root, generation: `g-${id}`, startedAt: 1, ending: { at: Date.now() - at, attempts: 0 } }] }));
    runAs(f, "rank-own", E.resume());
    const tried = attentionCalls(f.root).map(c => c.match(/--session (\S+)/)![1]);
    expect(tried).toHaveLength(2);
    expect(tried[0]).toBe("rank-own");
  } finally { f.close(); }
});

test("Kata's hook with the start at user scope and the end at project scope is complete, and the plugin writes nothing", () => {
  const f = planFixture("split-scopes", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(true, true, false));
    writeFileSync(path.join(f.root, "hook-status-project"), JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract: false, attention_start: false, attention_end: true } }] }));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    f.run(E.start());
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
    expect(existsSync(path.join(f.root, "attention"))).toBe(false);
    expect(String(JSON.parse(f.run(E.resume()).stdout).systemMessage ?? "")).not.toContain("in part");
  } finally { f.close(); }
});

test("status lists an entry at its last attempt as one that will be dropped", () => {
  const f = suppliedLead("last-attempt");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "last.json"), JSON.stringify({ version: 1, session: "last", entries: [{ ref: "demo#par1", cwd: f.root, generation: "g", startedAt: 1, ending: { at: Date.now(), attempts: 3 } }] }));
    expect(statusOf(f)).toMatch(/^pending end .*dropped at the next lead SessionStart/m);
  } finally { f.close(); }
});

test("status lists every attention end still owed with the command that ends it by hand", () => {
  const f = suppliedLead("status-owed");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    const out = spawnSync("sh", ["plugins/codex/src/run.sh", "status", "--data", f.root], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...f.env, CODEX_HOME: CONFIGURED_HOME } }).stdout;
    expect(out).toMatch(/^pending end +demo#par1 \(session status-owed, 1 of 3 attempts, .*\) — retried at a later SessionStart; to end it now: cd '.*' && KATA_SESSION_ID='codex-status-owed' kata agent-hook attention-native codex end --session 'status-owed' --ref 'demo#par1'$/m);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, an inherited KATA_SESSION_ID is the attention generation, and no KATA_REF writes no attention", () => {
  const f = planFixture("inherit-lead", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1", KATA_SESSION_ID: "launcher-7" });
    f.run(E.start());
    f.run(E.end());
    expect(attentionCalls(f.root).map(call => call.split(" ").slice(0, 4).join(" "))).toEqual(["KATA_SESSION_ID=launcher-7 agent-hook attention-native codex", "KATA_SESSION_ID=launcher-7 agent-hook attention-native codex"]);
    rmSync(path.join(f.root, "attention-calls"));
    delete f.env.KATA_REF;
    f.run(E.start({ session_id: "inherit-other" }));
    f.run(E.end({ session_id: "inherit-other" }));
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, each feature Kata's hook supplies stays Kata's, and an unclear answer is told and supplied by nobody", () => {
  // An entry Kata no longer counts (written before Kata 0.27.0) is outdated for both features.
  const outdated = JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract: false, attention_start: false, attention_end: true }, user: { entries: [{ kind: "contract", event: "SessionStart" }, { kind: "attention", event: "SessionStart" }] } }] });
  const cases = [
    { name: "attention only", status: hookStatus(false, true), contract: true, attention: false, warned: false },
    { name: "full hook", status: hookStatus(true, true), contract: false, attention: false, warned: false },
    { name: "unreadable status", status: "not json", contract: false, attention: false, warned: true },
    { name: "outdated hook", status: outdated, contract: false, attention: false, warned: true },
  ];
  for (const each of cases) {
    const f = planFixture(`split-${each.name.replace(/ /g, "-")}`, false);
    try {
      writeFileSync(path.join(f.root, "hook-status"), each.status);
      Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
      const start = f.run(E.start());
      expect(contextOf(start.stdout).includes("Fake contract"), each.name).toBe(each.contract);
      const warning = start.stdout ? String(JSON.parse(start.stdout).systemMessage ?? "") : "";
      expect(warning.includes("it is unclear whether Kata's codex hook supplies the Kata contract"), each.name).toBe(each.warned);
      expect(warning.includes("it is unclear whether Kata's codex hook supplies session attention"), each.name).toBe(each.warned);
      f.run(E.end());
      expect(attentionCalls(f.root).length > 0, each.name).toBe(each.attention);
    } finally { f.close(); }
  }
});

test("With KATA_CODEX_CONTRACT on, a Kata hook missing one attention direction is told at SessionStart and the plugin supplies neither half", () => {
  for (const [name, status] of [["start only", hookStatus(true, true, false)], ["end only", hookStatus(true, false, true)]] as const) {
    const f = planFixture(`partial-${name.replace(" ", "-")}`, false);
    try {
      writeFileSync(path.join(f.root, "hook-status"), status);
      Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
      const start = f.run(E.start());
      const warning = String(JSON.parse(start.stdout).systemMessage ?? "");
      expect(warning, name).toContain("writes session attention only in part");
      expect(warning, name).toContain(`${name === "start only" ? "end" : "start"} missing — run kata agent-hook install codex, then trust it in /hooks`);
      f.run(E.end());
      expect(attentionCalls(f.root), name).toEqual([]);
    } finally { f.close(); }
  }
});

test("With KATA_CODEX_CONTRACT off, a half-installed Kata hook is no SessionStart notice and the plugin writes no attention", () => {
  const f = planFixture("partial-off", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(true, true, false));
    f.env.KATA_REF = "demo#par1";
    const start = f.run(E.start());
    expect(String(start.stdout ? JSON.parse(start.stdout).systemMessage ?? "" : "")).not.toContain("attention");
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT off, the plugin supplies no contract and writes no attention whatever Kata's hook status says", () => {
  const f = planFixture("switch-off", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    f.env.KATA_REF = "demo#par1";
    const start = f.run(E.start());
    expect(contextOf(start.stdout)).not.toContain("Fake contract");
    expect(JSON.parse(start.stdout).systemMessage).toContain("Kata's contract hook is not set up for codex");
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("status finds the data folder Codex made for the plugin, or takes --data", () => {
  const f = statusFixture();
  try {
    const installed = path.join(f.home, "plugins", "data", "kata-codex-kata-plugin");
    mkdirSync(path.join(installed, "session"), { recursive: true });
    writeFileSync(path.join(installed, "session", "one.json"), "{}");
    writeFileSync(path.join(installed, "last-hook.json"), JSON.stringify({ event: "Stop", at: Date.now() }));
    const noEnv = { PLUGIN_DATA: "" };
    expect(f.status([], noEnv)).toContain(`${installed} (1 session files)`);
    expect(f.status([], noEnv)).toMatch(/^last hook +Stop /m);
    expect(f.status(["--data", f.data], noEnv)).toContain(`${f.data} (0 session files)`);
  } finally { f.close(); }
});

test("the lead is told once that update_plan is off, and a delegate or a second start is not", () => {
  const f = planFixture("notice-lead");
  try {
    const env = { ...f.env, CODEX_HOME: path.join(f.root, "no-codex") };
    const lead = { session_id: "notice-lead", cwd: f.root };
    const text = (event: Record<string, unknown>) => { const out = hook(f.root, env, { ...event, ...lead }).stdout; return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : ""; };
    expect(text(E.start())).toContain(`Kata: update_plan is not enabled in ${path.join(f.root, "no-codex", "config.toml")}; plans are not mirrored.`);
    expect(text(E.start())).not.toContain("update_plan is not enabled");
    expect(text(E.prompt())).not.toContain("update_plan is not enabled");
    f.start("notice-child", "/root/demo_ab12");
    expect(hook(f.root, env, { ...E.subStart({ agent_id: "notice-child2", transcript_path: "/nope" }), ...lead }).stdout).not.toContain("update_plan is not enabled");
  } finally { f.close(); }
});

const warningsOf = (stdout: string): string => (stdout ? JSON.parse(stdout).systemMessage ?? "" : "");

test("Codex says the core's warning once, in a systemMessage, however many hooks follow", { timeout: 30000 }, () => {
  const f = planFixture("warn-lead");
  try {
    writeFileSync(path.join(f.root, "fail-create"), "");
    const steps = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }, { step: "Ship it", status: "pending" }];
    const update = f.run(E.planPost({ tool_input: { plan: steps } }));
    expect(update.status).toBe(0);
    const said = warningsOf(update.stdout);
    expect(said).toContain("Kata refused the latest change to the todo list");
    const stops = [1, 2].map(() => f.run(E.stop({ last_assistant_message: "Done for now." })).stdout);
    for (const stop of stops) expect(warningsOf(stop)).not.toContain("Kata refused");
  } finally { f.close(); }
});

test("Codex warns about a personal inbox at the first start and not again", { timeout: 30000 }, () => {
  const f = planFixture("inbox-warn-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder";
    expect(warningsOf(f.run(E.start()).stdout)).toContain("KATA_INBOX_USER=codex-builder is a personal inbox");
    expect(warningsOf(f.run(E.prompt({ prompt: "Continue" })).stdout)).not.toContain("personal inbox");
  } finally { f.close(); }
});

test("Codex keeps the lead's warnings for the lead: a delegate's hooks never carry them", { timeout: 30000 }, () => {
  const f = planFixture("warn-delegate-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const state = f.state();
    state.owed = [{ message: "Lead only warning.", level: "warning", at: Date.now() }];
    writeFileSync(path.join(f.root, "session", "warn-delegate-lead.json"), JSON.stringify(state));
    for (const event of [E.subStart({ agent_id: "child-a", transcript_path: path.join(f.root, "rollout-child-a.jsonl") }), E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), E.subStop({ agent_id: "child-a", last_assistant_message: "Done." })]) {
      expect(warningsOf(f.run(event).stdout)).not.toContain("Lead only warning");
    }
    expect(warningsOf(f.run(E.prompt({ prompt: "Continue" })).stdout)).toBe("Lead only warning.");
    expect(warningsOf(f.run(E.prompt({ prompt: "Again" })).stdout)).toBe("");
  } finally { f.close(); }
});

test("status shows the folder's undelivered warnings and a local plan waiting to replay", () => {
  const f = statusFixture();
  try {
    const file = path.join(f.data, "session", "s.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const saved = (workspace: string, local: boolean, warnings: unknown[]) => JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, plan: { workspace, local, tasks: [] } } }], owed: warnings });
    writeFileSync(file, saved(path.resolve(import.meta.dir, "../.."), true, [{ message: "Kata is unreachable.", at: 1 }, { message: "Said already.", at: 2, delivered: true }]));
    const out = f.status();
    expect(out).toMatch(/^warnings +1 undelivered: Kata is unreachable\.$/m);
    expect(out).toMatch(/^local plan +waiting to replay into Kata$/m);
    writeFileSync(file, saved("/elsewhere", true, [{ message: "Not this folder.", at: 1 }]));
    expect(f.status()).not.toMatch(/^warnings|^local plan/m);
  } finally { f.close(); }
});

test("status keeps the newest readable session of the folder when other session files are broken", () => {
  const f = statusFixture();
  try {
    const dir = path.join(f.data, "session");
    mkdirSync(dir, { recursive: true });
    const saved = (workspace: string, message: string) => JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, plan: { workspace, local: true, tasks: [] } } }], owed: [{ message, at: 1 }] });
    const here = path.resolve(import.meta.dir, "../..");
    const set = (name: string, body: string, secondsAgo: number) => { const file = path.join(dir, name); writeFileSync(file, body); const at = new Date(Date.now() - secondsAgo * 1000); utimesSync(file, at, at); };
    set("older.json", saved(here, "Older match."), 30);
    set("newer.json", saved(here, "Newer match."), 20);
    set("elsewhere.json", saved("/elsewhere", "Other folder."), 5);
    expect(f.status()).toMatch(/^warnings +1 undelivered: Newer match\.$/m);
    expect(f.status()).not.toMatch(/^unreadable/m);

    set("corrupt.json", "{ secret-token", 1);
    // A file that vanished during the scan is not a problem; one that exists but cannot be read is.
    symlinkSync(path.join(dir, "gone"), path.join(dir, "vanished.json"));
    mkdirSync(path.join(dir, "folder.json"));
    const out = f.status();
    expect(out).toMatch(/^warnings +1 undelivered: Newer match\.$/m);
    expect(out).toMatch(/^local plan +waiting to replay into Kata$/m);
    expect(out).toMatch(/^unreadable +2 session files could not be read: corrupt\.json, folder\.json$/m);
    expect(out).not.toContain("vanished");
    expect(out).not.toContain("secret-token");
    expect(readFileSync(path.join(dir, "corrupt.json"), "utf8")).toBe("{ secret-token");
  } finally { f.close(); }
});

const contextOf = (stdout: string): string => stdout ? JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? "" : "";

test("Codex sends the rules and plan once, then only what changed", { timeout: 30000 }, () => {
  const f = planFixture("told-lead");
  try {
    const first = contextOf(f.run(E.start()).stdout);
    expect(first).toContain("Your update_plan list is mirrored into Kata");
    expect(first).toContain("Count the files (demo#ab12)");
    // The first prompt of the same session holds nothing new.
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    expect(f.run(E.prompt({ prompt: "Again" })).stdout).toBe("");
    expect(f.run(E.start()).stdout).toBe("");
  } finally { f.close(); }
});

test("Codex sends the rules and plan again after a context reset, and not after a fresh start", { timeout: 30000 }, () => {
  const f = planFixture("reset-lead");
  try {
    f.run(E.start());
    for (const source of ["resume", "clear", "compact"]) {
      const again = contextOf(f.run(E.start({ source })).stdout);
      expect(again, source).toContain("Your update_plan list is mirrored into Kata");
      expect(again, source).toContain("Count the files (demo#ab12)");
      expect(f.run(E.prompt({ prompt: "Continue" })).stdout, source).toBe("");
    }
    expect(f.run(E.resume()).stdout).not.toBe("");
    expect(f.run(E.start({ source: "startup" })).stdout).toBe("");
  } finally { f.close(); }
});

test("Codex's subagent holds its assignment from SubagentStart and hears it again only when its thread restarts", { timeout: 30000 }, () => {
  const f = planFixture("told-delegate-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    expect(contextOf(f.start("child-a", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go on" })).stdout).toBe("");
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go on" })).stdout).toBe("");
    expect(contextOf(f.run(E.subStart({ agent_id: "child-a", turn_id: "turn-restarted", transcript_path: path.join(f.root, "rollout-child-a.jsonl") })).stdout)).toContain("demo#ab12");
  } finally { f.close(); }
});

test("Codex carries the rendered plan after an accepted update_plan, and again after a close made in Kata", { timeout: 40000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-told");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "told-real", cwd: root });
  const plan = [{ step: "Count the files", status: "in_progress" }, { step: "Write the docs", status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  run(E.start());
  run(E.planPre(call));
  const post = contextOf(run(E.planPost(call)).stdout);
  // The same rendered section a prompt carries, refs included, and no raw JSON.
  expect(post).toContain("Current plan (refs in parentheses):");
  expect(post).not.toContain('"phases"');
  const ref = /Count the files \((codextest#[a-z0-9]+)\)/.exec(post)![1]!;
  expect(run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
  const closed = await real.run(["close", ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], root, undefined, env);
  expect(closed.code).toBe(0);
  const command = `kata close ${ref} --done --message 'x'`;
  run(E.bashPre({ tool_use_id: "exec-2", tool_input: { command } }));
  run(E.bashPost({ tool_use_id: "exec-2", tool_input: { command }, tool_response: closed.stdout }));
  expect(contextOf(run(E.prompt({ prompt: "Continue" })).stdout)).toContain(`[x] Count the files (${ref})`);
  expect(run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
});

// A real-Kata lead with a two-item plan, and the calls a spawn makes: its PreToolUse and its child's rollout and SubagentStart.
async function freeSpawnLead(session: string) {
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

test("a Codex spawn with a free-form task_name gets its own plan item, in the Codex subagents phase", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead("free-real");
  expect(f.spawn("c1", "reader_one").stdout).toBe("");
  const context = contextOf(f.start("reader-1", "reader_one").stdout);
  const [line] = await f.issues("reader_one");
  expect(line).toBeDefined();
  const ref = /issue=(codextest#[a-z0-9]+)/.exec(line!)![1]!;
  expect(context).toContain(`Your Kata issue is ${ref}`);
  expect(context).toContain("--teammate");
  expect(JSON.parse(await f.show(ref)).issue.metadata["todo.phase"]).toBe("Codex subagents");
  // The plan's own items stay where they were.
  expect(await f.issues("reader_one")).toHaveLength(1);
  f.run(E.childBashPre({ agent_id: "reader-1", tool_input: { command: "ls" } }));
  expect(f.run(E.subStop({ agent_id: "reader-1", last_assistant_message: "Read the reader files." })).status).toBe(0);
  expect(f.run(E.stop()).status).toBe(0);
  expect(JSON.parse(await f.show(ref)).comments.map((c: any) => c.body as string).some((body: string) => body.startsWith("Report from subagent") && body.includes("Read the reader files."))).toBe(true);
  // A second spawn of the same name reuses the open item instead of making another.
  f.spawn("c2", "reader_one");
  expect(contextOf(f.start("reader-2", "reader_one").stdout)).toContain(`Your Kata issue is ${ref}`);
  expect(await f.issues("reader_one")).toHaveLength(1);
});

test("a Codex child's long last message is posted whole as its report", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead("long-report-real");
  f.spawn("c1", "reader_long");
  f.start("reader-long", "reader_long");
  const [line] = await f.issues("reader_long");
  const ref = /issue=(codextest#[a-z0-9]+)/.exec(line!)![1]!;
  const text = "r".repeat(50_000);
  f.run(E.childBashPre({ agent_id: "reader-long", tool_input: { command: "ls" } }));
  expect(f.run(E.subStop({ agent_id: "reader-long", last_assistant_message: text })).status).toBe(0);
  expect(f.run(E.stop()).status).toBe(0);
  const bodies = JSON.parse(await f.show(ref)).comments.map((c: any) => c.body as string);
  expect(bodies.some((body: string) => body.startsWith("Report from subagent") && body.includes(text))).toBe(true);
});

test("a Codex spawn named by an item's encoded ref binds that item and makes no second one", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead("encoded-real");
  const ref = f.refOf("Write the docs encoded-real");
  const name = ref.replace(/[^a-z0-9]/g, "_");
  f.spawn("c1", name);
  expect(contextOf(f.start("docs-1", name).stdout)).toContain(`Your Kata issue is ${ref}`);
  expect(await f.issues(name)).toEqual([]);
  expect(await f.issues("Write the docs encoded-real")).toHaveLength(1);

});

test("KATA_CODEX_DELEGATES=off leaves a free-form spawn untracked, as before", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead("off-real");
  f.env.KATA_CODEX_DELEGATES = "off";
  f.spawn("c1", "reader_off");
  expect(contextOf(f.start("off-1", "reader_off").stdout)).not.toContain("Your Kata issue");
  expect(await f.issues("reader_off")).toEqual([]);
});

test("a free-form spawn with no plan parent gets the item the core makes for a Kata task line", { timeout: 60000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-noparent");
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "noparent-real", cwd: root });
  run(E.start());
  run(E.spawnPre({ tool_use_id: "c1", tool_input: { task_name: "reader_alone", message: "gAAAAA…" } }));
  const transcript = path.join(root, "rollout-noparent.jsonl");
  writeFileSync(transcript, `${rolloutLine("/root/reader_alone")}\n`);
  const context = contextOf(run(E.subStart({ agent_id: "alone-1", transcript_path: transcript })).stdout);
  expect(context).toContain("Your Kata issue is codextest#");
  const listed = (await real.run(["list", "--agent", "--all"], root, undefined, env)).stdout;
  expect(listed).toContain("title=reader_alone");
});

// Kata's MCP tools as Codex 0.174.0 reports them (the recorded payloads): `mcp__kata__kata_<verb>`, the result `{content, structuredContent}`.
const mcpCall = (tool: string, input: Record<string, unknown>, over: Record<string, unknown> = {}) => E.bashPre({ tool_name: tool, tool_input: input, ...over });
const COMMENT = { ref: "demo#ab12", body: "Progress.", idempotency_key: "k-1" };

test("a delegate's Kata MCP comment goes under its teammate, and the lead's call is left alone", { timeout: 30000 }, () => {
  const f = planFixture("mcp-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const rewritten = f.run(mcpCall("mcp__kata__kata_comment", COMMENT, { agent_id: "child-a" }));
    expect(JSON.parse(rewritten.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...COMMENT, teammate } });
    // Another teammate is overwritten; the right one is left alone; the fake Kata is 0.24.0, which takes none on close.
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate: "someone" }, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(teammate);
    expect(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_create", { title: "New", idempotency_key: "k-2" }, { agent_id: "child-a" })).stdout).toContain(teammate);
  } finally { f.close(); }
});

test("a delegate's Kata MCP close, claim and other writes go under its teammate from Kata 0.27, by the version the state keeps when a hook never asks Kata", { timeout: 40000 }, () => {
  const f = planFixture("mcp-since-lead");
  try {
    writeFileSync(path.join(f.root, "version"), "0.27.0\n");
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const writes = [["claim", { ref: "demo#ab12" }], ["close", { ref: "demo#ab12", reason: "done", message: "x" }], ["set_label", { ref: "demo#ab12", label: "bug", present: true }]] as const;
    const through = () => writes.map(([verb, input]) => f.run(mcpCall(`mcp__kata__kata_${verb}`, input, { agent_id: "child-a" })).stdout);
    for (const [index, out] of through().entries()) expect(JSON.parse(out).hookSpecificOutput, writes[index][0]).toMatchObject({ permissionDecision: "allow", updatedInput: { ...writes[index][1], teammate } });
    expect(f.state().mcp.version).toBe("0.27.0");
    // A hook whose Kata does not answer the version probe still has the saved one.
    writeFileSync(path.join(f.root, "fail-version"), "");
    for (const [index, out] of through().entries()) expect(JSON.parse(out).hookSpecificOutput.updatedInput.teammate, writes[index][0]).toBe(teammate);
  } finally { f.close(); }
});

test("a server that refuses a teammate on close is left alone for the extended writes across hook processes until the refusal expires, and keeps it on create", { timeout: 40000 }, () => {
  const f = planFixture("mcp-noextended-lead");
  try {
    writeFileSync(path.join(f.root, "version"), "0.27.0\n");
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const close = { ref: "demo#ab12", reason: "done", message: "x" };
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    const refusal = { content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }], isError: true };
    expect(f.run(E.bashPost({ tool_name: "mcp__old__kata_close", tool_input: close, tool_response: refusal })).status).toBe(0);
    expect(f.state().mcp.noExtended).toEqual({ mcp__old__: expect.any(Number) });
    const refusedAt = f.state().mcp.noExtended.mcp__old__;
    expect(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__old__kata_claim", { ref: "demo#ab12" }, { agent_id: "child-a" })).stdout).toBe("");
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_create", { title: "New", idempotency_key: "k-4" }, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    // The refusal time each hook process saves is the one it restored, so the window runs from the refusal, and one older than the window lets the next close carry the teammate again.
    const saved = f.state();
    expect(saved.mcp.noExtended.mcp__old__).toBe(refusedAt);
    writeFileSync(f.stateFile, JSON.stringify({ ...saved, mcp: { ...saved.mcp, noExtended: { mcp__old__: Date.now() - LIMITS.mcpRefusalMs - 1 } } }));
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
  } finally { f.close(); }
});

test("a server whose kata_create answers with another shape is not taught as Kata's, across hook processes", { timeout: 30000 }, () => {
  const f = planFixture("mcp-foreign-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const create = { title: "New", idempotency_key: "k-3" };
    const post = (tool: string, response: unknown) => f.run(E.bashPost({ tool_name: tool, tool_input: create, tool_response: response }));
    // The look-alike answers with text; Kata's own server answers with the recorded shape.
    expect(post("mcp__other__kata_create", { content: [{ type: "text", text: "created" }] }).status).toBe(0);
    expect(f.run(mcpCall("mcp__other__kata_create", create, { agent_id: "child-a" })).stdout).toBe("");
    const recorded = payload("post-tool-use-mcp-kata-create.json").tool_response;
    expect(post("mcp__kata__kata_create", recorded).status).toBe(0);
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_create", create, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
  } finally { f.close(); }
});

test("a lead's Kata MCP claim binds the plan parent like a shell claim", { timeout: 40000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-mcp-claim");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "mcp-claim", cwd: root });
  const made = await real.run(["create", "MCP claimed parent", "--agent", "--idempotency-key", "mcp-claim-parent"], root, undefined, env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  // Kata's own answer to the claim, as Codex hands it to the hook.
  const mcp = kataMcp(real);
  try {
    const claimed = await mcp.call("claim", { ref, ttl_seconds: 120 });
    expect(claimed.isError, JSON.stringify(claimed)).toBeFalsy();
    run(E.start());
    run(mcpCall("mcp__kata__kata_claim", { ref }, { tool_use_id: "exec-claim" }));
    expect(run(E.bashPost({ tool_name: "mcp__kata__kata_claim", tool_use_id: "exec-claim", tool_input: { ref }, tool_response: { content: claimed.content, structuredContent: claimed.structuredContent } })).status).toBe(0);
  } finally { mcp.stop(); }
  expect(contextOf(hook(root, env, { ...E.start({ source: "resume" }), session_id: "mcp-claim", cwd: root }).stdout)).toContain(`Kata parent ${ref}`);
});

test("every Codex tool hook matches Kata's MCP tools by the shared name rule", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of ["PreToolUse", "PostToolUse"]) {
    const matcher = new RegExp(hooks[event][0].matcher);
    for (const tool of ["mcp__kata__kata_create", "mcp__kata__kata_comment", "mcp__kata_prod__kata_notify", "mcp__other__kata_close", "mcp__kata__kata_set_label", "mcp__kata__kata_edit_comment"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(true);
    for (const tool of ["mcp__kata__kata_skills", "mcp__kata__kata_bridge_bind", "mcp__kata__kata_label", "mcp__fs__read_file", "collaborationlist_agents"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(false);
  }
  // The tools the hook refuses or rewrites for a subagent (and the launcher refuses without Bun) are all reached by PreToolUse.
  const pre = new RegExp(hooks.PreToolUse[0].matcher);
  for (const tool of ["Bash", "apply_patch", "update_plan", ...["create", "comment", "notify", "close", "claim", "edit", "set_metadata", "unassign"].map(verb => `mcp__kata__kata_${verb}`)]) expect(pre.test(tool), tool).toBe(true);
});

test("hooks.json's timeouts leave room for the hook's own budgets", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of Object.keys(hooks)) {
    const budget = event === "SessionEnd" ? LIMITS.fileHookCodexEndMs : LIMITS.fileHookCodexMs;
    expect(budget, event).toBeLessThan(hooks[event][0].hooks[0].timeout * 1000);
  }
});

test("a lead's SessionStart removes session files and lock folders older than the keep limit, never a recent one or its own", () => {
  const f = planFixture("prune-lead");
  try {
    const dir = path.join(f.root, "session"), old = (Date.now() - 365 * 86_400_000) / 1000;
    const age = (name: string, mtime: number) => { utimesSync(path.join(dir, name), mtime, mtime); };
    writeFileSync(path.join(dir, "old.json"), "{}");
    mkdirSync(path.join(dir, "old.json.lock"));
    writeFileSync(path.join(dir, "recent.json"), "{}");
    for (const name of ["old.json", "old.json.lock", "prune-lead.json"]) age(name, old);
    expect(f.run(E.start()).status).toBe(0);
    expect(existsSync(path.join(dir, "old.json"))).toBe(false);
    expect(existsSync(path.join(dir, "old.json.lock"))).toBe(false);
    expect(existsSync(path.join(dir, "recent.json"))).toBe(true);
    expect(existsSync(path.join(dir, "prune-lead.json"))).toBe(true);
    // A delegate's start prunes nothing.
    writeFileSync(path.join(dir, "old2.json"), "{}");
    age("old2.json", old);
    f.run(E.subStart({ agent_id: "child-x", transcript_path: "/nope" }));
    expect(existsSync(path.join(dir, "old2.json"))).toBe(true);
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------------------------------------------------
// Adoption, time budget, locks, fail-closed, reminders, project config, compaction, MCP.

async function claimedByShell(session: string, wrapMs: number) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const slowed = kataWrapper(real.scratch, { target: real.binary, name: `slow-${wrapMs}` });
  if (wrapMs) slowed.slow(wrapMs, ["show"]);
  const binary = wrapMs ? slowed.path : real.binary;
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const made = await real.run(["create", `Shell claimed parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  const claimed = await real.run(["claim", ref], root, undefined, real.env);
  expect(claimed.code).toBe(0);
  run(E.start());
  const call = { tool_use_id: "exec-claim", tool_input: { command: `kata claim ${ref}` } };
  run(E.bashPre(call));
  expect(run(E.bashPost({ ...call, tool_response: claimed.stdout })).status).toBe(0);
  return { ref, adopted: contextOf(run(E.start({ source: "resume" })).stdout) };
}

test("a lead's shell kata claim is adopted before its hook ends", { timeout: 60000 }, async () => {
  const { ref, adopted } = await claimedByShell("shell-claim", 0);
  expect(adopted).toContain(`Kata parent ${ref}`);
});

test("a lead's shell kata claim is adopted before its hook ends when Kata is slow", { timeout: 120000 }, async () => {
  const { ref, adopted } = await claimedByShell("shell-claim-slow", 150);
  expect(adopted).toContain(`Kata parent ${ref}`);
});

// A hook that takes the session lock, waits on Kata, and is then stopped: a live process that holds the lock until the test kills it.
async function lockHolder(f: { root: string; env: NodeJS.ProcessEnv }, kata: { path: string; kataCalls(): string[] }, session: string): Promise<RunningHook> {
  const holder = startHook({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }, { ...E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } }), session_id: session, cwd: f.root });
  expect(await until(() => kata.kataCalls().length > 0)).toBe(true);
  process.kill(holder.child.pid!, "SIGSTOP");
  return holder;
}

// A Kata that never answers: each call waits until the test lets it go, so a hook that ends anyway ended at its own deadline (no wall-clock bound is asserted: a hook that
// waited for Kata would never exit and the test would time out). The hook stops itself `BUDGET_MS` after it starts (`KATA_CODEX_HOOK_BUDGET_MS` shortens the default 8 s), the one wait these tests pay for; they run side by side.
const BUDGET_MS = 4500;
const LOCK_WAIT_MS = BUDGET_MS - 1500;
const bounded = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, KATA_CODEX_HOOK_BUDGET_MS: String(BUDGET_MS) });
function stuckKata(f: { root: string }) {
  const kata = kataWrapper(f.root, { target: path.join(f.root, "kata"), name: "stuck" });
  kata.holdCalls();
  return kata;
}
const OUT_OF_TIME = "ran out of time";
// A guarded tool the hook could not judge in its time is refused; which sentence says so depends on whether the lock wait or the deadline ended first.
const RAN_OUT = /Kata hook ran out of time or failed at its (?<stage>[a-z ]+) step after \d+ ms/;
const LOCK_HELD = /Kata hook could not run: another Kata hook held this session's lock for \d+ ms/;
const REFUSED_UNJUDGED = new RegExp(`${RAN_OUT.source}|${LOCK_HELD.source}`);
const sessionLock = (f: { root: string }, session: string) => `${path.join(f.root, "session", `${session}.json`)}.lock`;

test.concurrent("a Stop with work pending ends at the hook's deadline and keeps what it changed, however slow Kata is", { timeout: 60000 }, async () => {
  const f = planFixture("budget-lead"), kata = stuckKata(f);
  try {
    // A delegate that has ended, whose item is still to be handed back: the Stop would wait for that for as long as the core allows.
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted." }));
    const state = f.state();
    // A spawn Codex rejected long ago: the Stop drops it, and that must be saved even when the rest does not finish.
    state.pending = [{ call: "/root/old", texts: [""], at: Date.now() - 10 * 60_000 }];
    writeFileSync(path.join(f.root, "session", "budget-lead.json"), JSON.stringify(state));
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.stop({ last_assistant_message: "Done for now." }), session_id: "budget-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(f.state().pending ?? []).toEqual([]);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("an accepted update_plan whose Kata never answers ends at the deadline, says so, keeps the plan it saw and leaves no lock", { timeout: 60000 }, async () => {
  const f = planFixture("slow-plan-lead"), kata = stuckKata(f);
  try {
    const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.planPost({ tool_input: { plan } }), session_id: "slow-plan-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(OUT_OF_TIME);
    expect(f.state().plans[0].tasks.map((task: any) => task.content)).toEqual(["Count the files", "Write the docs"]);
    expect(existsSync(sessionLock(f, "slow-plan-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a lead's claim whose Kata never answers still lets the hook process end at its deadline, with no lock left", { timeout: 60000 }, async () => {
  const f = planFixture("exit-lead", false), kata = stuckKata(f);
  try {
    const call = { tool_use_id: "exec-claim", tool_input: { command: "kata claim demo#par1" } };
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ ...call, tool_response: "OK claim par1\n" }), session_id: "exit-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(existsSync(sessionLock(f, "exit-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a result with three piped bare claims on a slow Kata waits once for their refs and answers within the hook's budget", { timeout: 60000 }, async () => {
  const f = planFixture("pin-budget-lead", false), kata = kataWrapper(f.root, { target: path.join(f.root, "kata"), name: "slowpin" });
  kata.slow(4000, ["show"]);
  try {
    const command = "kata claim par1 | tail -1; kata claim par2 | tail -1; kata claim par3 | tail -1";
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "pin-budget", tool_input: { command }, tool_response: "OK claim par1\nOK claim par2\nOK claim par3\n" }), session_id: "pin-budget-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "pin-budget-lead"))).toBe(false);
  } finally { kata.reset(); f.close(); }
});

test.concurrent("a seeded lead's bare claim on a stuck Kata answers before the hook's deadline: the result wait, the idle wait and the kept claim's pin wait share it", { timeout: 60000 }, async () => {
  const f = planFixture("pin-kept-lead", true), kata = stuckKata(f);
  try {
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "pin-kept", tool_input: { command: "kata claim par9" }, tool_response: "OK claim par9\n" }), session_id: "pin-kept-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "pin-kept-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a result with an adopting claim and a bare claim on a stuck Kata answers before the hook's deadline", { timeout: 60000 }, async () => {
  const f = planFixture("adopt-pin-lead", true), kata = stuckKata(f);
  try {
    const command = "kata claim demo#par9; kata claim par8 | tail -1";
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "adopt-pin", tool_input: { command }, tool_response: "OK claim demo#par9\nOK claim par8\n" }), session_id: "adopt-pin-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "adopt-pin-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a hook that runs out of time refuses a guarded tool it could not judge, and not one it does not guard", { timeout: 60000 }, async () => {
  const f = planFixture("late-lead"), kata = stuckKata(f);
  let holder: RunningHook | undefined;
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    holder = await lockHolder(f, kata, "late-lead");
    // The lock is free only near the end of the hooks' wait for it, and Kata then takes the rest of the budget: they are cut off before they decided.
    const late = (event: Record<string, unknown>) => startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...event, session_id: "late-lead", cwd: f.root }).done;
    const hooks = Promise.all([
      late(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } })),
      late(E.planPre({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } })),
      late(mcpCall("mcp__kata__kata_search", { query: "x" })),
    ]);
    // No signal marks the moment the hooks have waited for most of their budget, so the holder is let go after real time.
    await Bun.sleep(LOCK_WAIT_MS - 300);
    holder.child.kill("SIGKILL");
    const [child, plan, search] = await hooks;
    for (const result of [child, plan]) expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(REFUSED_UNJUDGED) });
    // A tool the hook does not guard (the lead's MCP read) is let through.
    expect(search.stdout).toBe("");
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; kata.releaseCalls(); f.close(); }
});

test.concurrent("a guarded tool is refused at the deadline when the hook's own work stalls on the state file", { timeout: 60000 }, async () => {
  const f = planFixture("stall-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // A named pipe nobody writes to: reading the session's state never returns.
    const file = path.join(f.root, "session", "stall-lead.json");
    rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const guarded = await startHook(bounded(f.env), { ...E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), session_id: "stall-lead", cwd: f.root }).done;
    expect(guarded.status).toBe(0);
    expect(JSON.parse(guarded.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RAN_OUT) });
    expect(RAN_OUT.exec(JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecisionReason)?.groups?.stage).toBe("load");
    expect(existsSync(sessionLock(f, "stall-lead"))).toBe(false);
  } finally { f.close(); }
});

test.concurrent("a reset SessionStart that is cut off still leaves the rules and plan due for the next prompt", { timeout: 60000 }, async () => {
  const f = planFixture("reset-cut-lead"), kata = stuckKata(f);
  let holder: RunningHook | undefined;
  try {
    expect(contextOf(f.run(E.start()).stdout)).toContain("update_plan list is mirrored");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    holder = await lockHolder(f, kata, "reset-cut-lead");
    // The resume's hook gets the lock only near its deadline, and Kata then takes the rest: it is cut off before it can send anything.
    const resume = startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.resume(), session_id: "reset-cut-lead", cwd: f.root }).done;
    await Bun.sleep(LOCK_WAIT_MS - 300);
    holder.child.kill("SIGKILL");
    expect((await resume).stderr).toContain(OUT_OF_TIME);
    const next = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
    expect(next).toContain("update_plan list is mirrored");
    expect(next).toContain("Count the files (demo#ab12)");
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; kata.releaseCalls(); f.close(); }
});

test.concurrent("a hook that cannot get the session lock in its budget says what it skipped, and refuses a guarded tool by naming the lock", { timeout: 60000 }, async () => {
  const f = planFixture("locked-lead"), kata = stuckKata(f);
  // A holder that is alive and stopped keeps the lock for good: it can neither finish nor give it up at its own deadline.
  const holder = await lockHolder(f, kata, "locked-lead");
  try {
    const lead = { session_id: "locked-lead", cwd: f.root };
    const other = { session_id: "other-lead", cwd: f.root };
    const guardedBash = { ...E.bashPre({ tool_input: { command: "true" } }) };
    const [skipped, guarded, control] = await Promise.all([startHook(bounded(f.env), { ...POLLED, ...lead }).done, startHook(bounded(f.env), { ...guardedBash, ...lead }).done, startHook(bounded(f.env), { ...guardedBash, ...other }).done]);
    expect(skipped.status).toBe(0);
    expect(skipped.stderr.trim().split("\n")).toEqual([expect.stringMatching(/^kata-codex: skipped the PostToolUse hook for Bash: another hook kept the session state locked/)]);
    const reason = JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecisionReason;
    expect(JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(reason).toMatch(LOCK_HELD);
    // The wait ran for the lock's share of the budget, and the answer says how long; no command, path or exception text is in it.
    expect(Number(/for (\d+) ms/.exec(reason)![1])).toBeGreaterThanOrEqual(LOCK_WAIT_MS - 1500);
    expect(reason).not.toContain("Timed out");
    expect(reason).not.toContain("locked-lead");
    // The raw error is on stderr only.
    expect(guarded.stderr).toContain("Timed out acquiring the state lock");
    // Another session in the same data folder is not held up by it.
    expect(control.stdout).not.toContain("deny");
    // Once the holder is gone, the same call goes through.
    holder.child.kill("SIGKILL");
    await holder.done;
    const retry = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: path.join(f.root, "kata") }), { ...guardedBash, ...lead }).done;
    expect(retry.stdout).not.toContain("deny");
  } finally { holder.child.kill("SIGKILL"); await holder.done; kata.releaseCalls(); f.close(); }
});

const spawnCall = (name: string, taskName = "demo_ab12") => E.spawnPre({ tool_use_id: name, tool_input: { task_name: taskName, message: "gAAAAA…" } });
const RESERVE_DENIED = /^Kata could not reserve the item; .*retry the spawn\./;

test.concurrent("a spawn that names an item is denied while another hook holds the session lock, and a retry once it is free reserves the item", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-locked-lead"), kata = stuckKata(f);
  const holder = await lockHolder(f, kata, "spawn-locked-lead");
  try {
    const denied = await startHook(bounded(f.env), { ...spawnCall("call-a"), session_id: "spawn-locked-lead", cwd: f.root }).done;
    expect(denied.status).toBe(0);
    const output = JSON.parse(denied.stdout).hookSpecificOutput;
    expect(output.permissionDecision).toBe("deny");
    expect(output.permissionDecisionReason).toMatch(RESERVE_DENIED);
    expect(output.permissionDecisionReason).toMatch(/lock for \d+ ms/);
    holder.child.kill("SIGKILL");
    await holder.done;
    expect(f.spawn("call-a", "demo_ab12").stdout).toBe("");
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
  } finally { holder.child.kill("SIGKILL"); await holder.done; kata.releaseCalls(); f.close(); }
});

test.concurrent("a spawn that names an item is denied when the hook runs out of time before it could reserve", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-stall-lead");
  try {
    const file = path.join(f.root, "session", "spawn-stall-lead.json");
    rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const denied = await startHook(bounded(f.env), { ...spawnCall("call-a"), session_id: "spawn-stall-lead", cwd: f.root }).done;
    expect(JSON.parse(denied.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RESERVE_DENIED) });
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecisionReason).toMatch(RAN_OUT);
  } finally { f.close(); }
});

// A child whose SubagentStart found the lock held for the hook's whole wait.
async function missedStart(f: ReturnType<typeof planFixture>, kata: ReturnType<typeof stuckKata>, session: string, children: [id: string, transcript: string][]) {
  const holder = await lockHolder(f, kata, session);
  try {
    const hooks = await Promise.all(children.map(([agentId, transcript]) => startHook(bounded(f.env), { ...E.subStart({ transcript_path: transcript, agent_id: agentId, agent_type: "default" }), session_id: session, cwd: f.root }).done));
    for (const missed of hooks) expect(missed.stderr).toContain("skipped the SubagentStart hook");
  } finally { holder.child.kill("SIGKILL"); await holder.done; }
  for (const [agentId] of children) expect(f.state().delegates.some((record: any) => record.id === agentId)).toBe(false);
}
const record = (f: ReturnType<typeof planFixture>, id: string) => f.state().delegates.find((r: any) => r.id === id);

test.concurrent("a child whose start was missed is bound to its reserved item at its next event, and its report reaches that item", { timeout: 90000 }, async () => {
  const f = planFixture("missed-start-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    await missedStart(f, kata, "missed-start-lead", [["child-a", transcript]]);
    // The spawn's reservation is still waiting for the child, and the recovery takes it.
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    const next = f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
    expect(JSON.parse(next.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.teammate("ab12")}'`);
    const before = f.log().length;
    f.run(E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, last_assistant_message: "Counted 3 files." }));
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(true);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a child whose start was missed and whose reservation is gone gets the item its task_name names", { timeout: 90000 }, async () => {
  const f = planFixture("missed-nores-lead"), kata = stuckKata(f);
  try {
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    await missedStart(f, kata, "missed-nores-lead", [["child-a", transcript]]);
    expect(f.state().pending ?? []).toEqual([]);
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
    expect(f.teammate("ab12")).toBe(record(f, "child-a").teammate);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a child whose start was missed and whose rollout does not prove its binding runs untracked, and the lead is told", { timeout: 120000 }, async () => {
  const f = planFixture("missed-unproved-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    // One rollout names another session as the parent, the other a grandchild's path.
    const foreign = f.rollout("child-a", "/root/demo_ab12", "another-session");
    const nested = f.rollout("child-b", "/root/demo_ab12/demo_cd34");
    await missedStart(f, kata, "missed-unproved-lead", [["child-a", foreign], ["child-b", nested]]);
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: foreign, tool_input: { command: "kata list" } }));
    f.run(E.childBashPre({ agent_id: "child-b", transcript_path: nested, tool_input: { command: "kata list" } }));
    for (const id of ["child-a", "child-b"]) expect(record(f, id)).toMatchObject({ state: "untracked" });
    expect(record(f, "child-a").planRef).toBeUndefined();
    // The reservation stays for the child that is the spawn's own.
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    const lead = JSON.parse(f.idle(E.prompt({ prompt: "Continue" })).stdout);
    expect(lead.systemMessage).toContain("child-a");
    expect(lead.systemMessage).toContain("child-b");
    expect(lead.systemMessage).toContain("untracked");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a SubagentStop that cannot get the lock keeps its report, and the session's next hook posts it once and removes the file", { timeout: 90000 }, async () => {
  const f = planFixture("missed-stop-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.run(E.subStart({ transcript_path: transcript, agent_id: "child-a", agent_type: "default" }));
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    const stop = E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, last_assistant_message: "Counted 3 files." });
    const holder = await lockHolder(f, kata, "missed-stop-lead");
    try {
      const missed = await startHook(bounded(f.env), { ...stop, session_id: "missed-stop-lead", cwd: f.root }).done;
      expect(missed.stderr).toContain("report is kept");
    } finally { holder.child.kill("SIGKILL"); await holder.done; }
    const dir = path.join(f.root, "session", "missed-stop-lead.missed");
    expect(readdirSync(dir)).toHaveLength(1);
    // The stop was not seen: the child's record still runs.
    expect(record(f, "child-a")).toMatchObject({ state: "assigned" });
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(0);
    // The child ran a tool and closed nothing: its report is posted and the item is handed back, as for any stop.
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back", exited: "ended", report: "Counted 3 files." });
    // The stop that was replayed afterwards changes nothing.
    f.run(stop);
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back", exited: "ended", report: "Counted 3 files." });
    expect(f.state().delegates).toHaveLength(1);
  } finally { kata.releaseCalls(); f.close(); }
});

// Each turn of a subagent has a turn_id of its own; its start and its stop carry the same one.
const stopOf = (agentId: string, turn: string, report: string) => E.subStop({ agent_id: agentId, turn_id: turn, last_assistant_message: report });
// How many comments the fake Kata was asked to post with `text` in their body (a body runs over several lines of its log).
const commentsWith = (f: ReturnType<typeof planFixture>, text: string) => f.log().join("\n").split(/^comment /m).filter(call => call.includes(text));

test("a second turn of an untracked child that started again posts its second report, once, and a replay of either turn changes nothing", { timeout: 60000 }, () => {
  const f = planFixture("resumed-report-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    const first = f.state().delegates.find((r: any) => r.id === "child-a");
    // The same turn's start again resumes nothing.
    f.start("child-a", "/root/other_ab12", "turn-1");
    expect(f.state().delegates.find((r: any) => r.id === "child-a").followUp).toBeUndefined();
    // A new turn resumes the record under the same teammate and parent.
    f.start("child-a", "/root/other_ab12", "turn-2");
    expect(f.state().delegates.find((r: any) => r.id === "child-a")).toMatchObject({ followUp: true, teammate: first.teammate, reportedOn: first.reportedOn });
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    // A stop of the same turn that Codex delivers again posts nothing.
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a child that ended with nothing to resume starts over when it starts again, and its next report is posted", { timeout: 60000 }, () => {
  const f = planFixture("restarted-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    // No report: the record ends with no issue and no parent comment to resume.
    f.run(stopOf("child-a", "turn-1", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(f.state().delegates.find((r: any) => r.id === "child-a")).toMatchObject({ state: "recorded" });
    f.start("child-a", undefined, "turn-2");
    f.run(stopOf("child-a", "turn-2", "late report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "late report")).toHaveLength(1);
  } finally { f.close(); }
});


// One hook under a lock another process holds for its whole wait: the hook's result, with the holder gone after.
async function underLock(f: ReturnType<typeof planFixture>, kata: ReturnType<typeof stuckKata>, session: string, event: Record<string, unknown>) {
  const holder = await lockHolder(f, kata, session);
  try { return await startHook(bounded(f.env), { ...event, session_id: session, cwd: f.root }).done; }
  finally { holder.child.kill("SIGKILL"); await holder.done; }
}
const spillDir = (f: ReturnType<typeof planFixture>, session: string) => path.join(f.root, "session", `${session}.missed`);
const childPre = (agentId: string, transcript: string, turn?: string) => E.childBashPre({ agent_id: agentId, transcript_path: transcript, tool_input: { command: "kata list" }, ...turn ? { turn_id: turn } : {} });

test.concurrent("a finished child whose next start was missed is resumed at its next event, and that turn's stop posts its report", { timeout: 90000 }, async () => {
  const f = planFixture("missed-turn2-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    const transcript = f.rollout("child-a", "/root/other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    const missed = await underLock(f, kata, "missed-turn2-lead", E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-2", agent_type: "default" }));
    expect(missed.stderr).toContain("skipped the SubagentStart hook");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(f.state().turns["child-a"]).toMatchObject({ start: "turn-2", starts: ["turn-1", "turn-2"], stops: ["turn-1", "turn-2"] });
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a stop with an empty report that cannot get the lock still lands its exit at the next hook", { timeout: 90000 }, async () => {
  const f = planFixture("missed-empty-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    const missed = await underLock(f, kata, "missed-empty-lead", stopOf("child-a", "turn-1", ""));
    expect(missed.stderr).toContain("report is kept");
    expect(readdirSync(spillDir(f, "missed-empty-lead"))).toHaveLength(1);
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(spillDir(f, "missed-empty-lead"))).toHaveLength(0);
    // Nothing was done and nothing said: the item goes back, and the record is finished.
    expect(record(f, "child-a")?.exited ?? "settled").not.toBeUndefined();
    expect(f.state().turns["child-a"].stops).toEqual(["turn-1"]);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("spilled stops of two turns with the same text are two files, are both taken in, a write in progress is left alone, and a second read posts nothing again", { timeout: 120000 }, async () => {
  const f = planFixture("missed-two-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    const holder = await lockHolder(f, kata, "missed-two-lead");
    try {
      for (const turn of ["turn-1", "turn-2"]) {
        const result = await startHook(bounded(f.env), { ...stopOf("child-a", turn, "Same words."), session_id: "missed-two-lead", cwd: f.root }).done;
        expect(result.stderr).toContain("report is kept");
      }
    } finally { holder.child.kill("SIGKILL"); await holder.done; }
    const dir = spillDir(f, "missed-two-lead");
    expect(readdirSync(dir).sort()).toEqual(["child-a-turn-1.json", "child-a-turn-2.json"]);
    writeFileSync(path.join(dir, "child-a-turn-3.json.1234.tmp"), "{ half");
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toEqual(["child-a-turn-3.json.1234.tmp"]);
    expect(f.state().turns["child-a"].stops).toContain("turn-2");
    const posted = commentsWith(f, "Same words.").length;
    expect(posted).toBeGreaterThan(0);
    // A file a cut-off hook left behind after it saved is removed and posts nothing: its name is in the state.
    const state = f.state();
    state.spilled = ["child-a-turn-9.json"];
    writeFileSync(f.stateFile, JSON.stringify(state));
    writeFileSync(path.join(dir, "child-a-turn-9.json"), JSON.stringify({ agent: "child-a", turn: "turn-9", text: "Never posted." }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "Never posted.")).toHaveLength(0);
    expect(readdirSync(dir)).toEqual(["child-a-turn-3.json.1234.tmp"]);
    expect(commentsWith(f, "Same words.")).toHaveLength(posted);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a guarded Bash does not take in a spilled stop or wait for it, and the next prompt does", { timeout: 90000 }, async () => {
  const f = planFixture("missed-guard-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    await underLock(f, kata, "missed-guard-lead", stopOf("child-a", "turn-1", "Counted."));
    const dir = spillDir(f, "missed-guard-lead");
    const before = f.log().length;
    f.run(E.bashPre({ tool_input: { command: "true" } }));
    f.run(E.bashPost({ tool_input: { command: "true" }, tool_response: "" }));
    expect(readdirSync(dir)).toHaveLength(1);
    expect(record(f, "child-a").exited).toBeUndefined();
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(false);
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(0);
    expect(record(f, "child-a").exited).toBe("ended");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a spawn cut off after its reservation does not say it could not reserve, and a stage other than load is named", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-stage-lead"), kata = stuckKata(f);
  try {
    const denied = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...spawnCall("call-a"), session_id: "spawn-stage-lead", cwd: f.root }).done;
    const reason = JSON.parse(denied.stdout).hookSpecificOutput.permissionDecisionReason;
    expect(reason).toMatch(RESERVE_DENIED);
    expect(RAN_OUT.exec(reason)?.groups?.stage).toMatch(/^(spawn reserve|session start|inbox)$/);
  } finally { kata.releaseCalls(); f.close(); }
});

test("a replayed start of a turn sends the child its assignment again and starts nothing", { timeout: 30000 }, () => {
  const f = planFixture("replayed-start-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    expect(contextOf(f.start("child-a", "/root/demo_ab12", "turn-1").stdout)).toContain("demo#ab12");
    const again = f.start("child-a", "/root/demo_ab12", "turn-1");
    expect(contextOf(again.stdout)).toContain("demo#ab12");
    expect(f.state().delegates).toHaveLength(1);
  } finally { f.close(); }
});

test("a stop of an earlier turn that arrives during the next turn is ignored", { timeout: 60000 }, () => {
  const f = planFixture("late-stop-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.start("child-a", "/root/other_ab12", "turn-2");
    expect(record(f, "child-a")).toMatchObject({ followUp: true });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a finished tracked child that starts again is assigned its item again and posts its next report", { timeout: 60000 }, () => {
  const f = planFixture("tracked-again-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    f.start("child-a", "/root/demo_ab12", "turn-2");
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", followUp: true, planRef: "demo#ab12" });
    f.run(childPre("child-a", transcript, "turn-2"));
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(record(f, "child-a")).toMatchObject({ exited: "ended", report: "second turn report" });
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test.concurrent("a child whose start ran out of time before its item was assigned is assigned at its next event", { timeout: 60000 }, async () => {
  const f = planFixture("retry-assign-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-1", agent_type: "default" }), session_id: "retry-assign-lead", cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    expect(record(f, "child-a")).toMatchObject({ state: "started" });
    kata.releaseCalls();
    f.run(childPre("child-a", transcript, "turn-1"));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
  } finally { kata.releaseCalls(); f.close(); }
});

test("a spawn whose input cannot be read is refused like the other guarded tools", { timeout: 30000 }, () => {
  const f = planFixture("unreadable-spawn-lead");
  try {
    const result = spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], { cwd: path.resolve(import.meta.dir, "../.."), input: '{"hook_event_name":"PreToolUse","tool_name":"collaborationspawn_agent","tool_input":{"task_name":', encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  } finally { f.close(); }
});

test.concurrent("with untracked spawns off, a spawn whose name cannot be an item is not refused when the lock is held", { timeout: 60000 }, async () => {
  const f = planFixture("free-spawn-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    const free = await underLock(f, kata, "free-spawn-lead", spawnCall("call-a", "scratchwork"));
    expect(free.stdout).toBe("");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("with untracked spawns off, a spawn whose name ends in a short id is still refused when the lock is held", { timeout: 60000 }, async () => {
  const f = planFixture("named-spawn-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    const named = await underLock(f, kata, "named-spawn-lead", spawnCall("call-b", "demo_ab12"));
    expect(JSON.parse(named.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  } finally { kata.releaseCalls(); f.close(); }
});


test.concurrent("a spilled stop whose hook was cut off while its exit waited on Kata is taken in again, and its report is posted once", { timeout: 90000 }, async () => {
  const f = planFixture("cut-wake-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    await underLock(f, kata, "cut-wake-lead", E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-1", last_assistant_message: "first turn report" }));
    expect(readdirSync(spillDir(f, "cut-wake-lead"))).toHaveLength(1);
    // The next hook takes it in, and Kata stops answering while its exit settles: the hook is cut off.
    const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.prompt({ prompt: "Continue" }), session_id: "cut-wake-lead", cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    // The file is not marked taken in until its exit went through.
    expect(f.state().spilled ?? []).toEqual([]);
    kata.releaseCalls();
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(spillDir(f, "cut-wake-lead"))).toHaveLength(0);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a finished child with nothing to resume whose next start was missed starts over at its next event", { timeout: 90000 }, async () => {
  const f = planFixture("missed-fresh-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    const transcript = f.rollout("child-a", "/root/other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    await underLock(f, kata, "missed-fresh-lead", E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-2", agent_type: "default" }));
    f.run(E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-2", last_assistant_message: "late report" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "late report")).toHaveLength(1);
  } finally { kata.releaseCalls(); f.close(); }
});

test("a stop of turn 1 that reaches the hook after turn 2's start posts its report and does not end turn 2", { timeout: 60000 }, () => {
  const f = planFixture("race-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    const all = f.log().join("\n");
    expect(all).toContain("first turn report");
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(f.state().turns["child-a"]).toMatchObject({ start: "turn-2", starts: ["turn-1", "turn-2"], stops: ["turn-1", "turn-2"] });
  } finally { f.close(); }
});

test("a spilled stop of turn 1 taken in after turn 2's start holds its report and leaves turn 2 to end by its own stop", { timeout: 60000 }, () => {
  const f = planFixture("spill-race-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    // Turn 1's stop found the lock held and was spilled; turn 2's start won the lock.
    const dir = spillDir(f, "spill-race-lead");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "child-a-turn-1.json"), JSON.stringify({ agent: "child-a", turn: "turn-1", text: "first turn report" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 finished posts its report without resuming the record, and a re-delivered stop of turn 2 posts nothing more", { timeout: 60000 }, () => {
  const f = planFixture("late-older-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    expect(f.state().turns["child-a"].start).toBe("turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    // The late report is posted again by nothing: the same stop twice is one.
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 ended with no report posts on the plan parent once, and a re-delivered stop posts nothing more", { timeout: 60000 }, () => {
  const f = planFixture("late-empty-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    expect(record(f, "child-a").reportedOn).toBeUndefined();
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*first turn report/);
    expect(record(f, "child-a").reportedOn).toMatchObject({ ref: "demo#par1" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a late stop of turn 1 with no plan parent to post on is kept, and posted once when the next hook finds one", { timeout: 60000 }, () => {
  const f = planFixture("late-noparent-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    rmSync(path.join(f.root, "fail-show"));
    expect(commentsWith(f, "first turn report")).toHaveLength(0);
    expect(readdirSync(spillDir(f, "late-noparent-lead"))).toHaveLength(1);
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(spillDir(f, "late-noparent-lead"))).toHaveLength(0);
  } finally { f.close(); }
});

test("a live late stop that cannot post is kept and its hook still saves: a spill it applied first is marked and not applied again", { timeout: 60000 }, () => {
  const f = planFixture("late-save-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.spawn("call-b", "other_cd34");
    f.start("child-b", "/root/other_cd34", "turn-1");
    f.start("child-b", "/root/other_cd34", "turn-2");
    f.run(stopOf("child-b", "turn-2", ""));
    f.start("child-a", "/root/other_ab12", "turn-2");
    const dir = spillDir(f, "late-save-lead");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "child-a-turn-2.json"), JSON.stringify({ agent: "child-a", turn: "turn-2", text: "a's own report" }));
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-b", "turn-1", "b's late report"));
    expect(f.state().turns["child-a"].stops).toEqual(["turn-2"]);
    expect(f.state().spilled).toEqual(["child-a-turn-2.json"]);
    expect(readdirSync(dir)).toEqual(["child-b-turn-1.json"]);
  } finally { f.close(); }
});

test("a kept stop whose post keeps failing is dropped after 5 failed tries with a notice to the lead, and one that only waits for the plan parent is not counted", { timeout: 120000 }, () => {
  const f = planFixture("late-bound-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    const dir = spillDir(f, "late-bound-lead");
    // Waiting for a plan parent: any number of tries, none counted.
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    for (let i = 0; i < 6; i++) f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8")).attempts ?? 0).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    // A post that fails is counted.
    writeFileSync(path.join(f.root, "fail-comment"), "");
    for (let i = 0; i < 4; i++) f.run(E.prompt({ prompt: "Continue" }));
    expect(JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8")).attempts).toBe(4);
    const last = f.run(E.prompt({ prompt: "Continue" }));
    expect(last.stdout).toContain("dropped the kept report of subagent");
    expect(last.stdout).toContain("child-a");
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a live late stop whose post failed is kept as one failed try, and the same stop kept again keeps its first time and tries", { timeout: 60000 }, () => {
  const f = planFixture("late-count-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    const dir = spillDir(f, "late-count-lead");
    const kept = () => JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8"));
    writeFileSync(path.join(f.root, "fail-comment"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    const first = kept();
    expect(first.attempts).toBe(1);
    Bun.sleepSync(20);
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    // The hook takes the kept one in first (one failed try), then its own stop fails again (another).
    expect(kept()).toMatchObject({ at: first.at, attempts: 3 });
    // Once Kata takes the comment the kept stop is posted and its file goes.
    rmSync(path.join(f.root, "fail-comment"));
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 finished on a tracked child comments on its item and leaves the record as it was", { timeout: 60000 }, () => {
  const f = planFixture("late-tracked-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    f.start("child-a", "/root/demo_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    expect(f.state().turns["child-a"].start).toBe("turn-2");
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test.concurrent("a stop cut off at its deadline after it got the lock leaves its report for the next hook", { timeout: 90000 }, async () => {
  const f = planFixture("cut-stop-lead"), kata = stuckKata(f);
  try {
    // Its start was missed and no reservation survives, so the stop reads the plan to decide its item, which Kata does not answer.
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-1", last_assistant_message: "Counted." }), session_id: "cut-stop-lead", cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    kata.releaseCalls();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ exited: "ended", report: "Counted.", planRef: "demo#ab12" });
    expect(readdirSync(spillDir(f, "cut-stop-lead"))).toHaveLength(0);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("ten spawn, start, tool and stop sequences at once under a slow Kata bind each child to its own item or refuse its spawn, and lose no report", { timeout: 170000 }, async () => {
  const f = planFixture("ten-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    writeFileSync(path.join(f.root, "show-delay"), "0.15");
    const names = ["demo_ab12", "demo_cd34", ...Array.from({ length: 8 }, (_, i) => `other_zz${i}x`)];
    const lead = { session_id: "ten-lead", cwd: f.root };
    const one = async (name: string, i: number) => {
      const id = `child-${i}`, transcript = f.rollout(id, `/root/${name}`);
      const run = (event: Record<string, unknown>) => startHook(f.env, { ...event, ...lead }).done;
      const spawned = await run(spawnCall(`call-${i}`, name));
      if (spawned.stdout.includes('"deny"')) return { id, name, denied: true };
      await run(E.subStart({ transcript_path: transcript, agent_id: id, agent_type: "default", turn_id: `t-${i}` }));
      await run(childPre(id, transcript, `t-${i}`));
      await run(E.subStop({ agent_id: id, agent_transcript_path: transcript, turn_id: `t-${i}`, last_assistant_message: `report ${i}` }));
      return { id, name, denied: false };
    };
    const results = await Promise.all(names.map(one));
    rmSync(path.join(f.root, "show-delay"));
    // Whatever the contention cost, the later hooks settle it: a prompt takes in what a stop left, and nothing is waiting afterwards.
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(existsSync(spillDir(f, "ten-lead")) ? readdirSync(spillDir(f, "ten-lead")) : []).toEqual([]);
    for (const { id, name, denied } of results) {
      if (denied) { expect(record(f, id)).toBeUndefined(); continue; }
      const r = record(f, id);
      expect(r, id).toBeDefined();
      // Each child of an item's name is bound to that item, never to another and never left untracked.
      if (name === "demo_ab12") expect(r.planRef, id).toBe("demo#ab12");
      if (name === "demo_cd34") expect(r.planRef, id).toBe("demo#cd34");
      expect(r.exited, id).toBeDefined();
    }
  } finally { f.close(); }
});

test("a spawn made just before a Stop still binds its child, and one made long before does not", { timeout: 30000 }, () => {
  const f = planFixture("calls-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.run(E.stop({ last_assistant_message: "Done for now." }));
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    expect(contextOf(f.start("child-a", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    f.spawn("call-b", "demo_cd34");
    const state = f.state();
    state.pending[0].at = Date.now() - 5 * 60_000;
    writeFileSync(path.join(f.root, "session", "calls-lead.json"), JSON.stringify(state));
    f.run(E.stop({ last_assistant_message: "Done again." }));
    expect(f.state().pending ?? []).toEqual([]);
  } finally { f.close(); }
});

test("a re-spawn of the same task_name gets a fresh minute for its child to bind, however old the first spawn's saved call was", { timeout: 30000 }, () => {
  const f = planFixture("respawn-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "demo_ab12");
    const state = f.state();
    state.pending[0].at = Date.now() - 55_000;
    writeFileSync(path.join(f.root, "session", "respawn-lead.json"), JSON.stringify(state));
    f.spawn("call-b", "demo_ab12");
    expect(Date.now() - f.state().pending[0].at).toBeLessThan(20_000);
  } finally { f.close(); }
});

test("a hook waits for the session lock while another hook holds it, then runs", { timeout: 60000 }, async () => {
  const f = planFixture("busy-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeInbox(f.root, inboxRequest("Waited request"));
    // The first hook takes the session lock, then waits on Kata.
    const holder = startHook({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }, { ...E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } }), session_id: "busy-lead", cwd: f.root });
    expect(await until(() => kata.kataCalls().length > 0)).toBe(true);
    // No signal says a hook is waiting for the lock, so a short wait shows it has not run on past the holder.
    let released = false;
    const waiter = startHook(f.env, { ...E.prompt({ prompt: "Continue" }), session_id: "busy-lead", cwd: f.root }).done.then(result => ({ result, afterRelease: released }));
    expect(await Promise.race([waiter, Bun.sleep(1500).then(() => "still waiting")])).toBe("still waiting");
    released = true;
    kata.releaseCalls();
    const { result, afterRelease } = await waiter;
    expect(afterRelease).toBe(true);
    expect(result.stderr).not.toContain("skipped");
    expect(contextOf(result.stdout)).toContain("Waited request");
    await holder.done;
  } finally { kata.releaseCalls(); f.close(); }
});

test("a lock that cannot be made for a real reason fails at once with that reason, not as a timeout", { timeout: 30000 }, () => {
  const f = planFixture("denied-lead");
  try {
    // The session folder is a file: neither a lock nor a state can be made in it.
    const dir = path.join(f.root, "session");
    rmSync(dir, { recursive: true });
    writeFileSync(dir, "");
    const result = f.run(POLLED);
    expect(result.stderr).toMatch(/ENOTDIR|EEXIST/);
    expect(result.stderr).not.toContain("Timed out");
  } finally { f.close(); }
});

test("a session started while Kata cannot be run tells the user so in the hook's system message, once", { timeout: 30000 }, () => {
  const f = planFixture("outage-lead", false);
  try {
    f.env.KATA_CODEX_EXECUTABLE = path.join(f.root, "no-such-kata");
    const first = f.run(E.start());
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout).systemMessage).toContain("Kata cannot be started");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).not.toContain("Kata cannot be started");
  } finally { f.close(); }
});

// The warning's command is run as the user would paste it, from a plugin folder whose path holds spaces.
const spacedPlugin = (f: { root: string; env: NodeJS.ProcessEnv }, why: string) => {
  const plugin = path.join(f.root, "plugin folder", "kata codex");
  mkdirSync(path.dirname(plugin), { recursive: true });
  cpSync(path.resolve(import.meta.dir, "../../plugins/codex"), plugin, { recursive: true });
  const run = spawnSync("sh", [path.join(plugin, "src/run.sh"), "hook"], { cwd: f.root, input: JSON.stringify({ ...E.start(), session_id: "spaced-lead", cwd: f.root }), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
  const message: string = JSON.parse(run.stdout).systemMessage;
  expect(message).not.toContain("/kata status");
  expect(message).toContain(why);
  expect(message).toEndWith(`For more, run sh '${realpathSync(plugin)}/src/run.sh' status --data '${f.root}'`);
  const command = message.slice(message.indexOf("For more, run ") + "For more, run ".length);
  expect(command).toContain(` --data '${f.root}'`);
  // Run as pasted: no PLUGIN_DATA, and a newer data folder of another install in the Codex home, which must not be picked.
  const home = path.join(f.root, "codex-home");
  mkdirSync(path.join(home, "plugins", "data", "kata-codex-other"), { recursive: true });
  const { PLUGIN_DATA: _dropped, ...pasted } = process.env;
  const status = spawnSync("sh", ["-c", command], { cwd: f.root, encoding: "utf8", env: { ...pasted, CODEX_HOME: home, KATA_CODEX_EXECUTABLE: f.env.KATA_CODEX_EXECUTABLE } });
  expect(status.stdout).toMatch(new RegExp(`^state +${f.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m"));
  expect(status.stdout).toContain(`kata-codex ${PLUGIN_VERSION}`);
};

test("the startup warning for a missing contract hook names a status command that runs from a plugin path with spaces", { timeout: 30000 }, () => {
  const f = planFixture("spaced-hook", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    spacedPlugin(f, "contract hook is not set up");
  } finally { f.close(); }
});

test("the startup warning for an unreachable daemon names a status command that runs from a plugin path with spaces", { timeout: 30000 }, () => {
  const f = planFixture("spaced-down", false);
  try {
    writeFileSync(path.join(f.root, "daemon-down"), "");
    spacedPlugin(f, "Kata is unreachable");
  } finally { f.close(); }
});

test("without PLUGIN_DATA the startup warning's status command names the data folder the hook writes", { timeout: 30000 }, () => {
  const f = planFixture("unset-data", false);
  try {
    writeFileSync(path.join(f.root, "daemon-down"), "");
    const state = path.join(f.root, "xdg state");
    f.env.PLUGIN_DATA = "";
    f.env.XDG_STATE_HOME = state;
    const result = f.run(E.start());
    expect(JSON.parse(result.stdout).systemMessage).toEndWith(` status --data '${path.join(state, "kata-codex")}'`);
  } finally { f.close(); }
});

test("a saved state that is not valid is moved aside, not overwritten, and the session starts again", { timeout: 30000 }, () => {
  const f = planFixture("corrupt-lead", false);
  try {
    const file = path.join(f.root, "session", "corrupt-lead.json");
    writeFileSync(file, '{"entries": [');
    const result = f.run(E.prompt({ prompt: "Continue" }));
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("moved to");
    const kept = readdirSync(path.join(f.root, "session")).filter(name => name.startsWith("corrupt-lead.json.corrupt-"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(f.root, "session", kept[0]!), "utf8")).toBe('{"entries": [');
    expect(() => JSON.parse(readFileSync(file, "utf8"))).not.toThrow();
  } finally { f.close(); }
});

test("a saved state that cannot be read is an error, never an empty session that overwrites it", { timeout: 30000 }, () => {
  const f = planFixture("unreadable-lead");
  try {
    // The state's name holds a folder, which cannot be read whoever runs the test.
    const file = path.join(f.root, "session", "unreadable-lead.json");
    rmSync(file);
    mkdirSync(file);
    const result = f.run(E.prompt({ prompt: "Continue" }));
    expect(result.stderr).toContain("EISDIR");
    expect(readdirSync(file)).toEqual([]);
  } finally { f.close(); }
});

test("the launcher's status run without Bun prints the Bun message and exits though its stdin never closes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-status-sh-"));
  const launcher = bunlessLauncher(dir);
  // A hook's stdin is closed; a status run's may never be, and a launcher that read it would never exit (the test would time out).
  const child = spawn(path.join(launcher.bin, "sh"), [launcher.script, "status"], { env: launcher.env, stdio: ["pipe", "pipe", "ignore"] });
  try {
    let stdout = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    const { promise: exited, resolve } = Promise.withResolvers<number | null>();
    child.on("exit", resolve);
    expect(await exited).toBe(0);
    expect(stdout).toContain("kata-codex needs Bun 1.4 or later (not found)");
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

test("a subagent's Kata MCP write is refused when the hook cannot judge it, and the lead's call is not", { timeout: 30000 }, () => {
  const f = planFixture("closed-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // The state's name holds a folder, so the saved state cannot be read and the hook fails.
    const file = path.join(f.root, "session", "closed-lead.json");
    rmSync(file);
    mkdirSync(file);
    for (const verb of ["create", "comment", "notify", "close", "claim"]) {
      const denied = JSON.parse(f.run(mcpCall(`mcp__kata__kata_${verb}`, { ref: "demo#ab12" }, { agent_id: "child-a" })).stdout).hookSpecificOutput;
      expect(denied, verb).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RAN_OUT) });
    }
    expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_search", { query: "x" }, { agent_id: "child-a" })).stdout).toBe("");
  } finally { f.close(); }
});

test("a spawn made while Kata cannot give the plan makes no item of its own", { timeout: 30000 }, () => {
  const f = planFixture("blind-lead");
  try {
    f.spawn("call-0", "reader_zero");
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/reader_zero", texts: ["Kata task: reader_zero"] })]);
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.spawn("call-b", "reader_blind").status).toBe(0);
    expect(f.state().pending.find((call: any) => call.call === "/root/reader_blind")).toMatchObject({ texts: [""] });
  } finally { f.close(); }
});

// A folder Codex takes for a repository: its `.git` holds a HEAD.
const gitRepo = (folder: string) => { mkdirSync(path.join(folder, ".git"), { recursive: true }); writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n"); };
const trusting = (folder: string, rest = "") => `${rest}[projects."${folder}"]\ntrust_level = "trusted"\n`;

test("the update_plan notice stays quiet when a trusted project's own config enables it, names the file that decided, and ignores an untrusted project", { timeout: 60000 }, () => {
  const f = planFixture("project-config-lead");
  try {
    const home = path.join(f.root, "codex-home"), userConfig = path.join(home, "config.toml");
    mkdirSync(home);
    const env = { ...f.env, CODEX_HOME: home };
    const notice = (cwd: string, session: string) => contextOf(hook(f.root, env, { ...E.start(), session_id: session, cwd }).stdout);
    const sub = path.join(f.root, "pkg", "deep"), project = path.join(f.root, ".codex", "config.toml");
    mkdirSync(sub, { recursive: true });
    gitRepo(f.root);
    mkdirSync(path.join(f.root, ".codex"));
    writeFileSync(project, "[tools.update_plan]\nenabled = true\n");
    // Not trusted: Codex skips the project's layers, so its `enabled = true` does not count and the user's config is the file to change.
    expect(notice(sub, "pc-1")).toContain(`update_plan is not enabled in ${userConfig};`);
    writeFileSync(userConfig, trusting(f.root));
    expect(notice(sub, "pc-2")).not.toContain("update_plan is not enabled");
    // The project says no: it is the file to change.
    writeFileSync(project, "[tools.update_plan]\nenabled = false\n");
    expect(notice(sub, "pc-3")).toContain(`update_plan is not enabled in ${project};`);
    rmSync(path.join(f.root, ".codex"), { recursive: true });
    expect(notice(sub, "pc-4")).toContain(`update_plan is not enabled in ${userConfig};`);
  } finally { f.close(); }
});

test("a trust example inside a multiline string of the user config does not trust the project", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-layers-"));
  try {
    mkdirSync(path.join(dir, ".codex"));
    mkdirSync(path.join(dir, "home"));
    gitRepo(dir);
    const env = { CODEX_HOME: path.join(dir, "home") }, user = path.join(dir, "home", "config.toml");
    writeFileSync(path.join(dir, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
    for (const q of ['"""', "'''"]) {
      writeFileSync(user, `developer_instructions = ${q}\n${trusting(dir)}${q}\n`);
      expect(await updatePlanEnabled(env, dir)).toEqual({ enabled: "no", file: user });
    }
    writeFileSync(user, trusting(dir));
    expect(await updatePlanEnabled(env, dir)).toEqual({ enabled: "yes", file: path.join(dir, ".codex", "config.toml") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a project config that enables update_plan reads as yes and one that cannot be read as unknown", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-layers-"));
  try {
    const sub = path.join(dir, "a", "b");
    mkdirSync(sub, { recursive: true });
    gitRepo(dir);
    mkdirSync(path.join(dir, "a", ".codex"));
    mkdirSync(path.join(dir, "home"));
    const env = { CODEX_HOME: path.join(dir, "home") }, user = path.join(dir, "home", "config.toml"), layer = path.join(dir, "a", ".codex", "config.toml");
    writeFileSync(user, trusting(dir));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
    writeFileSync(layer, "[tools.update_plan]\nenabled = true\n");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: layer });
    writeFileSync(layer, "[profiles.x.tools.update_plan]\nenabled = true\n");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "unknown", file: layer });
    // Untrusted: the layer is not read at all.
    writeFileSync(user, 'model = "x"\n');
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
    writeFileSync(layer, "[tools.update_plan]\nenabled = true\n");
    writeFileSync(user, `[projects."${dir}"]\ntrust_level = "untrusted"\n`);
    expect((await updatePlanEnabled(env, sub)).enabled).toBe("no");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("after a compaction the rules, plan and assignment go out again, for the lead and for a subagent alone", { timeout: 40000 }, () => {
  const f = planFixture("compact-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    expect(contextOf(f.run(E.start()).stdout)).toContain("update_plan list is mirrored");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    const compacted = f.run(E.compact());
    expect(compacted.status).toBe(0);
    expect(compacted.stdout).toBe("");
    const again = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
    expect(again).toContain("update_plan list is mirrored");
    expect(again).toContain("Count the files (demo#ab12)");
    // A subagent's compaction resets only its own context.
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go" })).stdout).toBe("");
    expect(f.run(E.compact({ agent_id: "child-a", agent_type: "default" })).stdout).toBe("");
    expect(contextOf(f.run(E.prompt({ agent_id: "child-a", prompt: "Go" })).stdout)).toContain("demo#ab12");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
  } finally { f.close(); }
});

test("only the hooks that can carry context get a context limit, and a compaction hook is registered", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "SubagentStart"]) expect(hooks[event][0].hooks[0].additionalContextLimit, event).toBeGreaterThan(2500);
  for (const event of ["PreToolUse", "Stop", "SubagentStop", "SessionEnd", "PostCompact"]) expect(hooks[event][0].hooks[0].additionalContextLimit, event).toBeUndefined();
  expect(hooks.PostCompact[0].hooks[0].command).toBe('sh "$PLUGIN_ROOT/src/run.sh" hook');
});

test("a delegate's Kata MCP notify goes under its teammate and its close is left alone; a text-only claim reply binds nothing", { timeout: 40000 }, () => {
  const f = planFixture("mcp-more-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const notify = { ref: "demo#ab12", message: "Ready.", to: "codex-builder/lead" };
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_notify", notify, { agent_id: "child-a" })).stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...notify, teammate } });
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    // A text reply is never a claim's structure: it binds nothing.
    const claim = { ref: "demo#zz99" };
    expect(f.run(E.bashPost({ tool_name: "mcp__kata__kata_claim", tool_input: claim, tool_response: "ERR claim not_found: issue not found" })).status).toBe(0);
    expect(contextOf(f.run(E.start({ source: "resume" })).stdout)).toContain("Kata parent demo#par1");
  } finally { f.close(); }
});

test("a lead's Kata MCP close is seen like a shell close: the closed issue is read back to be tidied", { timeout: 40000 }, () => {
  const f = planFixture("mcp-close-lead");
  try {
    const shows = () => readFileSync(path.join(f.root, "log"), "utf8").split("\n").filter(line => /(^| )show demo#ab12/.test(line)).length;
    f.run(E.start());
    const before = shows();
    const closed = { content: [], structuredContent: { changed: true, issue: { qualified_ref: "demo#ab12", ref: "ab12", status: "closed", title: "Count the files" }, project: { name: "demo" } } };
    const input = { ref: "demo#ab12", reason: "done", message: "Counted the files and checked the total here.", evidence: [{ type: "test", command: "true" }] };
    f.run(mcpCall("mcp__kata__kata_close", input, { tool_use_id: "close-1" }));
    expect(f.run(E.bashPost({ tool_name: "mcp__kata__kata_close", tool_use_id: "close-1", tool_input: input, tool_response: closed })).status).toBe(0);
    expect(shows()).toBeGreaterThan(before);
  } finally { f.close(); }
});

test("a second spawn of a free-form name while the first child holds the item gets no item and is told the lead tracks it", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead("dup-real");
  f.spawn("c1", "reader_dup");
  f.start("dup-1", "reader_dup");
  expect(f.spawn("c2", "reader_dup").stdout).toBe("");
  expect(contextOf(f.start("dup-2", "reader_dup").stdout)).toContain("you have no Kata issue");
  expect(await f.issues("reader_dup")).toHaveLength(1);
});

test("the nearest config layer that sets update_plan wins over outer layers and the user's, in a trusted project", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-precedence-"));
  try {
    const sub = path.join(dir, "a", "b");
    mkdirSync(sub, { recursive: true });
    gitRepo(dir);
    mkdirSync(path.join(dir, ".codex"));
    mkdirSync(path.join(dir, "a", "b", ".codex"));
    mkdirSync(path.join(dir, "home"));
    const env = { CODEX_HOME: path.join(dir, "home") };
    const on = "[tools.update_plan]\nenabled = true\n", off = "[tools.update_plan]\nenabled = false\n";
    const user = path.join(dir, "home", "config.toml"), outer = path.join(dir, ".codex", "config.toml"), inner = path.join(dir, "a", "b", ".codex", "config.toml");
    // The trust table sits in the user config after the setting, as `codex` writes it.
    writeFileSync(user, trusting(dir, on + "\n"));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: user });
    writeFileSync(outer, off);
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: outer });
    writeFileSync(inner, on);
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: inner });
    writeFileSync(user, trusting(dir, off + "\n"));
    writeFileSync(outer, "");
    writeFileSync(inner, "");
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "no", file: user });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the user's project trust is read by exact path from the table, dotted and inline spellings, and a later entry replaces an earlier one", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-spelling-"));
  try {
    // Whether a repository whose own layer enables update_plan counts that layer under this user config.
    const trusted = async (name: string, config: (folder: string) => string) => {
      const folder = path.join(dir, name), home = path.join(dir, `home of ${name}`);
      gitRepo(folder);
      mkdirSync(path.join(folder, ".codex"));
      writeFileSync(path.join(folder, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
      mkdirSync(home);
      writeFileSync(path.join(home, "config.toml"), config(folder));
      return (await updatePlanEnabled({ CODEX_HOME: home }, folder)).enabled === "yes";
    };
    expect(await trusted("a b", folder => `[projects."${folder}"]\ntrust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("c", folder => `[projects.'${folder}']\ntrust_level = "untrusted"\n`)).toBe(false);
    expect(await trusted("d", folder => `[projects]\n"${folder}" = { trust_level = "trusted" }\n`)).toBe(true);
    expect(await trusted("e", folder => `[projects]\n"${folder}".trust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("f", folder => `projects."${folder}".trust_level = "trusted"\n`)).toBe(true);
    expect(await trusted("g", () => `[other]\ntrust_level = "trusted"\n`)).toBe(false);
    expect(await trusted("h", folder => `[projects."${folder}"]\ntrust_level = "trusted"\ntrust_level = "untrusted"\n`)).toBe(false);
    expect(await trusted("i", () => "")).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Codex's project trust is exact: a trusted parent does not trust a project, a trusted subfolder loads only its own layer, and a linked worktree follows its main repository", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-"));
  try {
    const on = "[tools.update_plan]\nenabled = true\n", off = "[tools.update_plan]\nenabled = false\n";
    const env = { CODEX_HOME: path.join(dir, "home") };
    mkdirSync(env.CODEX_HOME);
    const user = path.join(env.CODEX_HOME, "config.toml");
    const layer = (folder: string, text: string) => { mkdirSync(path.join(folder, ".codex"), { recursive: true }); writeFileSync(path.join(folder, ".codex", "config.toml"), text); return path.join(folder, ".codex", "config.toml"); };
    // A trusted parent folder is not a trusted project.
    const app = path.join(dir, "Code", "app");
    gitRepo(app);
    layer(app, on);
    writeFileSync(user, trusting(path.join(dir, "Code")));
    expect(await updatePlanEnabled(env, app)).toEqual({ enabled: "no", file: user });
    writeFileSync(user, trusting(app));
    expect((await updatePlanEnabled(env, app)).enabled).toBe("yes");
    // A trusted subfolder under a root that is not trusted loads its own layer only.
    const sub = path.join(app, "pkg");
    layer(app, off);
    const subLayer = layer(sub, on);
    writeFileSync(user, trusting(sub));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: subLayer });
    writeFileSync(user, trusting(sub, `[projects."${app}"]\ntrust_level = "untrusted"\n`));
    expect((await updatePlanEnabled(env, sub)).file).toBe(subLayer);
    // A linked worktree of a trusted repository loads its layers; the worktree's own path need not be listed.
    const main = path.join(dir, "main"), tree = path.join(dir, "tree");
    mkdirSync(main);
    const git = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" }).status).toBe(0);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", tree);
    const treeLayer = layer(tree, on);
    writeFileSync(user, 'model = "x"\n');
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "no", file: user });
    // Git writes the physical main path into the worktree's pointer (a tmp folder can be an alias, as /tmp is on macOS), so the entry names the physical path.
    writeFileSync(user, trusting(realpathSync(main)));
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "yes", file: treeLayer });
    // A worktree of a repository whose git folder lives apart (`--separate-git-dir`, its `.git` a file): the main checkout's file is read to find it.
    const apart = path.join(dir, "apart"), apartTree = path.join(dir, "apart-tree");
    mkdirSync(apart);
    expect(spawnSync("git", ["init", "-q", `--separate-git-dir=${path.join(apart, ".gitdata")}`, apart], { encoding: "utf8" }).status).toBe(0);
    const inApart = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: apart, encoding: "utf8" }).status).toBe(0);
    inApart("commit", "-q", "--allow-empty", "-m", "x");
    inApart("worktree", "add", "-q", apartTree);
    const apartLayer = layer(apartTree, on);
    expect((await updatePlanEnabled(env, apartTree)).enabled).toBe("no");
    writeFileSync(user, trusting(realpathSync(apart)));
    expect(await updatePlanEnabled(env, apartTree)).toEqual({ enabled: "yes", file: apartLayer });
    // The main checkout's `.git` file may name its git folder through a link: Codex follows it.
    const viaLink = path.join(dir, "via-link"), viaLinkTree = path.join(dir, "via-link-tree");
    mkdirSync(viaLink);
    expect(spawnSync("git", ["init", "-q", `--separate-git-dir=${path.join(viaLink, ".gitdata")}`, viaLink], { encoding: "utf8" }).status).toBe(0);
    const inLink = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: viaLink, encoding: "utf8" }).status).toBe(0);
    inLink("commit", "-q", "--allow-empty", "-m", "x");
    inLink("worktree", "add", "-q", viaLinkTree);
    symlinkSync(path.join(viaLink, ".gitdata"), path.join(viaLink, "gitlink"));
    writeFileSync(path.join(viaLink, ".git"), "gitdir: gitlink\n");
    const viaLinkLayer = layer(viaLinkTree, on);
    writeFileSync(user, trusting(realpathSync(viaLink)));
    expect(await updatePlanEnabled(env, viaLinkTree)).toEqual({ enabled: "yes", file: viaLinkLayer });
    // A `.git` folder without a HEAD is no project root: the outer repository is, and the layers run down from it.
    const outer = path.join(dir, "outer"), inner = path.join(outer, "app");
    mkdirSync(path.join(outer, ".git"), { recursive: true });
    writeFileSync(path.join(outer, ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(path.join(inner, ".git"), { recursive: true });
    const outerLayer = layer(outer, on);
    writeFileSync(user, trusting(outer));
    expect(await updatePlanEnabled(env, inner)).toEqual({ enabled: "yes", file: outerLayer });
    // A `.git` file that is a link is refused, as a worktree's pointer.
    const linked = path.join(dir, "linked");
    mkdirSync(linked);
    symlinkSync(path.join(tree, ".git"), path.join(linked, ".git"));
    layer(linked, on);
    writeFileSync(user, trusting(realpathSync(main)));
    expect((await updatePlanEnabled(env, linked)).enabled).toBe("no");
    // A checkout that only claims to be a worktree of it is not.
    const fake = path.join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(path.join(fake, ".git"), `gitdir: ${path.join(main, ".git")}\n`);
    layer(fake, on);
    expect((await updatePlanEnabled(env, fake)).enabled).toBe("no");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the plugin's own exact-path match: an alias spelling of the main checkout trusts nothing (this pins the plugin, not Codex)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-trust-alias-"));
  try {
    const env = { CODEX_HOME: path.join(dir, "home") };
    mkdirSync(env.CODEX_HOME);
    const user = path.join(env.CODEX_HOME, "config.toml");
    const main = path.join(dir, "main"), tree = path.join(dir, "tree");
    mkdirSync(main);
    const git = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, encoding: "utf8" }).status).toBe(0);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", tree);
    mkdirSync(path.join(tree, ".codex"));
    writeFileSync(path.join(tree, ".codex", "config.toml"), "[tools.update_plan]\nenabled = true\n");
    const alias = path.join(dir, "main-alias");
    symlinkSync(main, alias);
    writeFileSync(user, trusting(alias));
    expect(await updatePlanEnabled(env, tree)).toEqual({ enabled: "no", file: user });
    writeFileSync(user, trusting(realpathSync(main)));
    expect((await updatePlanEnabled(env, tree)).enabled).toBe("yes");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an answer larger than a pipe buffer arrives whole", { timeout: 40000 }, () => {
  const marker = "END-OF-TITLE";
  const f = planFixture("large-lead", true, ["A".repeat(150_000) + marker, "Write the docs"]);
  try {
    const result = f.run(E.start());
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(150_000);
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext as string;
    expect(context).toContain(marker);
  } finally { f.close(); }
});

test("input that is not JSON still refuses a guarded tool it can name, and does nothing for the rest", { timeout: 30000 }, () => {
  const f = planFixture("garbled-lead");
  try {
    const run = (text: string) => spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], { cwd: path.resolve(import.meta.dir, "../.."), input: text, encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
    const denied = run('{"hook_event_name":"PreToolUse","session_id":"x","tool_name":"Bash","tool_input":{"command":"kata li');
    expect(denied.status).toBe(0);
    expect(validate(schemaOf("pre-tool-use.command.output.schema.json"), JSON.parse(denied.stdout))).toEqual([]);
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(denied.stderr).toContain("could not be read as JSON");
    const quiet = run('{"hook_event_name":"Stop","last_assistant_message":"Do');
    expect(quiet).toMatchObject({ status: 0, stdout: "" });
    expect(run("not json at all")).toMatchObject({ status: 0, stdout: "" });
  } finally { f.close(); }
});

test("the lead is told what it is owed once, in its next prompt, and in a blocking Stop reason, never in a subagent's hooks", { timeout: 90000 }, async () => {
  const f = await freeSpawnLead("owed-real");
  // A spawn whose name makes a plan item: the lead is owed the line that says so, which only an update_plan result used to carry.
  f.spawn("c1", "reader_owed");
  f.start("owed-1", "reader_owed");
  expect(f.run(E.prompt({ agent_id: "owed-1", prompt: "Go" })).stdout).not.toContain("added plan item");
  const prompt = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(prompt).toContain('added plan item "reader_owed"');
  expect(contextOf(f.run(E.prompt({ prompt: "Again" })).stdout)).not.toContain("added plan item");
  // The same line comes with a Stop that blocks first.
  f.spawn("c2", "reader_stop");
  f.start("owed-2", "reader_stop");
  const stop = JSON.parse(f.run(E.stop({ last_assistant_message: "Done for now." })).stdout);
  expect(stop.decision).toBe("block");
  expect(stop.reason).toContain('added plan item "reader_stop"');
  expect(contextOf(f.run(E.prompt({ prompt: "Once more" })).stdout)).not.toContain("added plan item");
});


test("an untracked child's final report lands on the plan parent from its own SubagentStop", { timeout: 20000 }, () => {
  const f = planFixture("report-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    expect(f.log().slice(before).join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

test("a tracked child that fired no tool hook still has its first report posted once on its item, then the item rolled back", { timeout: 30000 }, () => {
  const f = planFixture("quiet-tools-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    const stop = () => f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "The screenshot shows a clipped header." }));
    expect(stop().status).toBe(0);
    expect(stop().status).toBe(0);
    const calls = f.log().slice(before).join("\n");
    expect(calls.split("comment demo#ab12 ").filter(part => part.includes("clipped header"))).toHaveLength(1);
    expect(calls.indexOf("meta unset demo#ab12 codex.subagent_id")).toBeGreaterThan(calls.indexOf("clipped header"));
  } finally { f.close(); }
});

test("a tracked child that ran a shell command still hands its item back with the report, as before", { timeout: 30000 }, () => {
  const f = planFixture("shell-control-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." })).status).toBe(0);
    const calls = f.log().slice(before); 
    expect(calls.join("\n").split("comment demo#ab12 ").filter(part => part.includes("Counted 3 files."))).toHaveLength(1);
    expect(calls.some(line => line.startsWith("label add demo#ab12 needs-review"))).toBe(true);
  } finally { f.close(); }
});

test("a tracked child that fired no tool hook and returned no text leaves no comment", { timeout: 30000 }, () => {
  const f = planFixture("empty-stop-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "  " })).status).toBe(0);
    expect(f.log().slice(before).some(line => line.startsWith("comment "))).toBe(false);
  } finally { f.close(); }
});

test("a SubagentStop saves the child's exit within its budget when Kata is too slow for the lead's bind", { timeout: 30000 }, () => {
  const f = planFixture("slow-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    // The stop's wait for the bind ends 2.5 s before the hook's budget; the hook must be back within the budget itself, not a fixed figure beside Codex's 8 s.
    f.env.KATA_CODEX_HOOK_BUDGET_MS = String(BUDGET_MS);
    // Every `kata show` hangs: the bind's read of the plan parent never answers.
    writeFileSync(path.join(f.root, "slow-show"), "");
    const started = Date.now();
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
    rmSync(path.join(f.root, "slow-show"));
    const saved = f.state();
    // The exit and its report are saved.
    expect(saved.delegates.find((record: any) => record.id === "child-a")).toMatchObject({ exited: "ended", report: "alpha printed" });
    // The lead's next event settles the exit and posts the report that waited.
    f.run(E.prompt({ prompt: "Go on" }));
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

test("a tracked child's SubagentStop does not bind the lead's session", { timeout: 20000 }, () => {
  const f = planFixture("tracked-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." })).status).toBe(0);
    const calls = f.log().slice(before);
    expect(calls.some(line => line.startsWith("show demo#ab12 "))).toBe(true);
    expect(calls.some(line => line.startsWith("show demo#par1 "))).toBe(false);
  } finally { f.close(); }
});

test("a SubagentStop whose lead bind failed makes no second plan parent and posts its report after the next bind", { timeout: 30000 }, () => {
  const f = planFixture("failed-bind-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    const before = f.log().length;
    // Every `kata show` fails: the lead's bind ends half rebuilt.
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    expect(f.log().slice(before).filter(line => line.startsWith("create"))).toEqual([]);
    f.run(E.prompt({ prompt: "Go on" }));
    const calls = f.log().slice(before);
    expect(calls.filter(line => line.startsWith("create"))).toEqual([]);
    expect(calls.join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

// A child's stop that finds Kata down leaves its report waiting; the lead's session then ends with no event after it.
function waitingReport(name: string) {
  const f = planFixture(name);
  f.env.KATA_CODEX_DELEGATES = "off";
  expect(f.spawn("call-a", "other_ab12").status).toBe(0);
  expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
  writeFileSync(path.join(f.root, "fail-show"), "");
  expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
  rmSync(path.join(f.root, "fail-show"));
  expect(f.log().join("\n")).not.toContain("alpha printed");
  return f;
}

test("SessionEnd with a report waiting posts it within its budget when Kata answers slowly", { timeout: 30000 }, () => {
  const f = waitingReport("end-owed");
  try {
    // Kata answers, but slower than the bind's old zero wait.
    writeFileSync(path.join(f.root, "brief-show"), "");
    expect(f.run(E.end()).status).toBe(0);
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

// The end's own work queues behind the bind its start began, so a slow Kata holds SessionEnd to its deadline timer, which prints and exits within the budget: the end is bounded, not quick.
test("SessionEnd with nothing waiting and a slow Kata still ends within its budget", { timeout: 30000 }, () => {
  const f = planFixture("end-nothing-owed");
  try {
    writeFileSync(path.join(f.root, "slow-show"), "");
    const started = Date.now();
    expect(f.run(E.end()).status).toBe(0);
    expect(Date.now() - started).toBeLessThan(LIMITS.fileHookCodexEndMs);
  } finally { f.close(); }
});

test("a report that the whole SessionEnd bound could not post stays saved for the lead's next event", { timeout: 30000 }, () => {
  const f = waitingReport("end-owed-down");
  try {
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.run(E.end()).status).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    expect(f.log().join("\n")).not.toContain("alpha printed");
    expect(f.state().delegates.find((record: any) => record.id === "child-a")).toMatchObject({ report: "alpha printed" });
    f.run(E.prompt({ prompt: "Go on" }));
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

// A second claim made after the plan has its first step.
async function claimedTwice(session: string, { wrapMs = 0, fixed = false, wrapped = false }: { wrapMs?: number; fixed?: boolean; wrapped?: boolean } = {}) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const slowed = kataWrapper(real.scratch, { target: real.binary, name: `slow-${session}` });
  if (wrapMs) slowed.slow(wrapMs);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: wrapMs || wrapped ? slowed.path : real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const issue = async (title: string) => `codextest#${/OK create (\w+)/.exec((await real.run(["create", `${title} ${session}`, "--agent", "--idempotency-key", `${session}-${title}`], root, undefined, env)).stdout)![1]}`;
  const [first, second] = [await issue("First"), await issue("Second")];
  let n = 0;
  const claim = async (ref: string, answer?: string, bare = false, ttl = false) => {
    const claimed = await real.run(["claim", ref, ...ttl ? ["--ttl", "1h"] : []], root, undefined, env);
    expect(claimed.code).toBe(0);
    const call = { tool_use_id: `exec-claim-${++n}`, tool_input: { command: `kata claim ${bare ? ref.split("#")[1] : ref}` } };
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

test("Codex says where new steps go when a second claim keeps the first plan parent, once, before the next plan write", { timeout: 90000 }, async () => {
  const s = await claimedTwice("keep-parent");
  expect(await s.claim(s.first)).not.toContain("still adds steps");
  expect(s.plan(`Step under first`)).toContain(s.first);
  const told = await s.claim(s.second);
  expect(told).toContain(s.first);
  expect(told).toContain(s.second);
  expect(told).toContain("update_plan");
  expect(told).toContain("fresh session");
  // The steps stay where they are, and the notice is not repeated.
  const next = s.plan("Step under first", `Step added later`);
  expect(next).not.toContain("still adds steps");
  expect(next).not.toContain(`${s.second} is not the plan parent`);
  expect(await s.claim(s.second)).not.toContain("still adds steps");
  expect(await s.children(s.second)).not.toContain("Step added later");
});

test("Codex stays quiet about a repeat claim of the plan parent and about a second claim that failed", { timeout: 90000 }, async () => {
  const s = await claimedTwice("quiet-claims");
  await s.claim(s.first);
  s.plan("Step under first");
  expect(await s.claim(s.first)).not.toContain("still adds steps");
  expect(await s.claim(s.second, `ERR claim conflict: ${s.second} is claimed by someone else\n`)).not.toContain("still adds steps");
  expect(s.plan("Step under first", "Step added later")).not.toContain(s.second);
});

test("Codex tells a repeat claim of a kept second issue once even when Kata is slow, across hook processes", { timeout: 120000 }, async () => {
  const s = await claimedTwice("slow-kept", { wrapMs: 400 });
  await s.claim(s.first);
  s.plan("Step under first");
  expect(await s.claim(s.second)).toContain("still adds");
  expect(await s.claim(s.second)).not.toContain("still adds");
});

test("Codex says KATA_REF keeps the plan parent when a second issue is claimed, once", { timeout: 90000 }, async () => {
  const s = await claimedTwice("fixed-ref", { fixed: true });
  s.plan("Step under first");
  const told = await s.claim(s.second);
  expect(told).toContain("KATA_REF");
  expect(told).toContain(s.first);
  expect(told).toContain(s.second);
  expect(await s.claim(s.second)).not.toContain("KATA_REF");
});

test("Codex tells a kept claim of a bare id once, under its qualified ref, from a later hook (not the claim's), after keeping it, when Kata answers the pin slowly", { timeout: 120000 }, async () => {
  const s = await claimedTwice("slow-bare", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  const expiry = async () => JSON.parse((await real.run(["show", s.second, "--json"], real.cwd, undefined, real.env)).stdout).issue.assignment_expires_on ?? null;
  // The pin of the bare id outlasts the claim hook's wait: the hook ends with the claim unqualified, saved, and its keep step (expiry dropped) not run.
  s.slowed.slow(3200, ["show"]);
  const claimHook = await s.claim(s.second, undefined, true, true);
  expect(claimHook).not.toContain("still adds");
  expect(await expiry()).not.toBeNull();
  // The next hook's Kata is slow too, but inside the pin wait; the claim hook's own 250 ms bound would not have waited for it.
  s.slowed.slow(400, ["show"]);
  const call = { tool_use_id: "exec-later", tool_input: { command: "echo done" } };
  s.run(E.bashPre(call));
  const later = contextOf(s.run(E.bashPost({ ...call, tool_response: "done\n" })).stdout);
  s.slowed.slow(undefined);
  expect(later).toContain("still adds");
  expect(later).toContain(s.second);
  expect(await expiry()).toBeNull();
  expect(await s.claim(s.second)).not.toContain("still adds");
});

test("Codex keeps a saved bare-id claim, and its tell, for a later hook when the hook that qualified it ran out of time keeping it", { timeout: 120000 }, async () => {
  const s = await claimedTwice("keep-exhausted", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  const expiry = async () => JSON.parse((await real.run(["show", s.second, "--json"], real.cwd, undefined, real.env)).stdout).issue.assignment_expires_on ?? null;
  s.slowed.slow(3200, ["show"]);
  await s.claim(s.second, undefined, true, true);
  // Qualifying the claim fits in this hook; keeping it (several reads and writes) does not.
  s.slowed.slow(4000, ["assign"]);
  const call = { tool_use_id: "exec-slow", tool_input: { command: "echo slow" } };
  s.run(E.bashPre(call));
  const slowHook = contextOf(s.run(E.bashPost({ ...call, tool_response: "slow\n" })).stdout);
  s.slowed.slow(undefined);
  expect(slowHook).not.toContain("still adds");
  expect(await expiry()).not.toBeNull();
  // The next hook finds the claim and the tell still owed.
  const again = { tool_use_id: "exec-fast", tool_input: { command: "echo fast" } };
  s.run(E.bashPre(again));
  const fastHook = contextOf(s.run(E.bashPost({ ...again, tool_response: "fast\n" })).stdout);
  expect(fastHook).toContain("still adds");
  expect(fastHook).toContain(s.second);
  expect(await expiry()).toBeNull();
});

test("Codex drops a saved bare-id claim whose issue Kata no longer has, instead of asking again in every hook", { timeout: 120000 }, async () => {
  const s = await claimedTwice("gone-bare", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  s.slowed.slow(3200, ["show"]);
  await s.claim(s.second, undefined, true);
  s.slowed.slow(undefined);
  expect((await real.run(["delete", s.second, "--force", "--confirm", `DELETE ${s.second}`, "--json"], real.cwd, undefined, real.env)).code).toBe(0);
  const shortId = s.second.split("#")[1]!, shows = () => s.slowed.kataCalls().filter(call => call.startsWith("show") && call.includes(shortId)).length;
  const hookOnce = (id: string) => { const call = { tool_use_id: id, tool_input: { command: "echo done" } }; s.run(E.bashPre(call)); s.run(E.bashPost({ ...call, tool_response: "done\n" })); };
  hookOnce("exec-gone-1");
  const afterFirst = shows();
  hookOnce("exec-gone-2");
  hookOnce("exec-gone-3");
  expect(shows()).toBe(afterFirst);
});

// A real-Kata lead whose accepted update_plan of seven steps was cut off at the hook's deadline: each `kata create` runs, then holds its answer for 1.45 s, so the hook ends with some of
// the steps made in Kata and the process that made the next one gone. `calls` are the Kata calls of every hook since.
async function cutPlan(session: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: `cut-${session}` });
  const delay = path.join(real.scratch, `delay-${session}`), afterScript = path.join(real.scratch, `after-${session}.sh`);
  writeFileSync(afterScript, `#!/bin/sh\n"${kw.path}" "$@"\ncode=$?\n[ "$1" != create ] || [ ! -e "${delay}" ] || sleep 1.45\nexit $code\n`);
  chmodSync(afterScript, 0o755);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: afterScript };
  const run = (event: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}) => hook(root, { ...env, ...extra }, { ...event, session_id: session, cwd: root });
  const parent = `codextest#${/OK create (\w+)/.exec((await real.run(["create", `Cut parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env)).stdout)![1]}`;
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
  const cut = run(E.planPost(call), { KATA_CODEX_HOOK_BUDGET_MS: "4500" });
  expect(cut.status).toBe(0);
  rmSync(delay);
  const landed = await children();
  expect(landed.length).toBeGreaterThan(1);
  expect(landed.length).toBeLessThan(steps.length);
  return { run, steps, plan, parent, children, landed, kw, root, data, state: () => JSON.parse(readFileSync(path.join(data, "session", `${session}.json`), "utf8")) };
}

// The cut-off plan, the steps it made closed in Kata (the first one after the plan's own, and the last, whose create may have landed with no pass left to record it), and then the whole list sent again.
async function closedAfterCut(session: string, prompted: boolean) {
  const s = await cutPlan(session);
  const closing = [...new Set([s.landed[1]!, s.landed[s.landed.length - 1]!])];
  for (const child of closing) {
    expect((await real.run(["claim", child.ref], s.root, undefined, real.env)).code).toBe(0);
    const done = await real.run(["close", child.ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], s.root, undefined, real.env);
    expect(done.code).toBe(0);
  }
  s.kw.forgetCalls();
  if (prompted) expect(s.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
  const call = s.plan(Object.fromEntries(closing.map(child => [child.title, "completed"])));
  expect(s.run(E.planPre(call)).stdout).toBe("");
  expect(s.run(E.planPost(call)).status).toBe(0);
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of closing) expect(after.find(c => c.title === child.title)!.status).toBe("closed");
}

test("a prompt after a cut-off update_plan never reopens a step closed since, and the next whole list is accepted", { timeout: 120000 }, () => closedAfterCut("cut-closed", true));
test("a whole list sent right after a cut-off update_plan never reopens a step closed since", { timeout: 120000 }, () => closedAfterCut("cut-closed-bare", false));

// What the lead's next prompt, or a resume, does for the steps a cut-off update_plan left without an issue: it makes them, from the saved record, and shows each one's ref.
async function recoveredBy(session: string, event: () => Record<string, unknown>) {
  const s = await cutPlan(session);
  s.kw.forgetCalls();
  const context = contextOf(s.run(event()).stdout);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of after) expect(context).toContain(`${child.title} (${child.ref})`);
  expect(context).not.toContain("did not take");
  expect(s.state().interrupted).toBeUndefined();
  // Nothing is made again, by the next prompt or by a whole list that repeats the one accepted.
  s.kw.forgetCalls();
  s.run(E.prompt({ prompt: "Continue" }));
  const call = s.plan();
  expect(s.run(E.planPre(call)).stdout).toBe("");
  s.run(E.planPost(call));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
}

test("a prompt after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-prompt", () => E.prompt({ prompt: "Continue" })));
test("a resume after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-resume", () => E.resume()));

test("a prompt while Kata is out of reach recovers nothing and says nothing of the steps left out; the first one after it does", { timeout: 120000 }, async () => {
  const s = await cutPlan("cut-down");
  s.kw.kataDown();
  const during = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(during).not.toContain("did not take");
  expect(s.state().interrupted.list).toBeDefined();
  s.kw.kataDown(false);
  const after = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(after).toContain(`${s.steps[6]} (`);
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});

// A real-Kata lead (its own automatic parent) whose update_plan lists go through the hooks: the plan text each result and each resume carries, and the Kata calls the lists made.
function orderedLead(session: string) {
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

test("Codex shows a reordered update_plan in its new order, at once and after a resume, without touching an issue", { timeout: 90000 }, async () => {
  const s = orderedLead("order-reverse");
  expect(s.shown(s.send("Backup", "Deploy"))).toEqual(["Backup", "Deploy"]);
  s.kw.forgetCalls();
  expect(s.shown(s.send("Deploy", "Backup"))).toEqual(["Deploy", "Backup"]);
  expect(s.shown(contextOf(s.run(E.resume()).stdout))).toEqual(["Deploy", "Backup"]);
  for (const verb of ["create", "reopen", "close", "edit"]) expect(s.calls(verb)).toEqual([]);
});

test("Codex puts a step inserted between two existing ones between them in the plan", { timeout: 90000 }, async () => {
  const s = orderedLead("order-insert");
  s.send("Backup", "Deploy");
  s.kw.forgetCalls();
  expect(s.shown(s.send("Backup", "Verify", "Deploy"))).toEqual(["Backup", "Verify", "Deploy"]);
  expect(s.calls("create")).toHaveLength(1);
  expect(s.shown(contextOf(s.run(E.resume()).stdout))).toEqual(["Backup", "Verify", "Deploy"]);
});

// A real-Kata lead whose plan holds the given steps (the first in progress, the rest pending), and what a PR-awaiting-merge step needs.
async function prLead(session: string, steps: string[]) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  let n = 0;
  const send = (statuses: string[]) => {
    const call = { tool_input: { plan: steps.map((step, i) => ({ step, status: statuses[i] })) }, tool_use_id: `exec-${++n}` };
    const pre = run(E.planPre(call));
    return { pre, post: pre.stdout.includes("deny") ? undefined : run(E.planPost(call)) };
  };
  const first = send(steps.map((_, i) => i === 0 ? "in_progress" : "pending"));
  const refOf = (step: string) => new RegExp(`${step} \\((codextest#[a-z0-9]+)\\)`).exec(contextOf(first.post!.stdout))![1]!;
  const show = async (ref: string) => JSON.parse((await real.run(["show", ref, "--json"], root, undefined, env)).stdout).issue;
  const setUrl = async (ref: string, url: string) => expect((await real.run(["meta", "set", ref, "work.pr_url", url], root, undefined, env)).code).toBe(0);
  const stop = () => run(E.stop({ last_assistant_message: "Waiting on review." }));
  return { run, send, refOf, show, setUrl, stop, start: () => run(E.start()) };
}

test("Codex's rules say that a regular step waiting only on review or merge gets its PR URL saved first and is then sent completed, with the issue left open", () => {
  const f = planFixture("pr-rules");
  try {
    const rules = contextOf(f.run(E.start()).stdout);
    expect(rules).toContain("is open in Kata, except a regular step with work.pr_url set, below");
    expect(rules).toContain("leave the step and its issue open; run `kata meta set <ref> work.pr_url <url>` yourself. Only a regular step where just review or merge remains is the exception: after work.pr_url is set, send it completed; its issue stays open until the PR merges");
  } finally { f.close(); }
});

test("a regular Codex step with its PR URL saved and sent completed is waiting: neither Stop, before or after a new prompt, blocks on it, and its issue stays open", { timeout: 90000 }, async () => {
  const f = await prLead("pr-wait-real", ["Open the pull request"]);
  f.start();
  const ref = f.refOf("Open the pull request");
  await f.setUrl(ref, "https://github.com/acme/demo/pull/7");
  f.run(POLLED);
  // Before it is completed, the step with a URL is still named, with the hint.
  const before = JSON.parse(f.stop().stdout);
  expect(before.reason).toContain(`Open the pull request (${ref})`);
  expect(before.reason).toContain("PR URL saved; if only review or merge remains, send the step completed");
  const done = f.send(["completed"]);
  expect(done.pre.stdout).not.toContain("deny");
  expect(contextOf(done.post!.stdout)).toContain("waiting on merge of https://github.com/acme/demo/pull/7");
  f.run(POLLED);
  expect(f.stop().stdout).toBe("");
  f.run(E.prompt({ prompt: "What did the hook do?" }));
  f.run(POLLED);
  expect(f.stop().stdout).toBe("");
  const issue = await f.show(ref);
  expect(issue.status).toBe("open");
  expect(issue.metadata["work.pr_url"]).toBe("https://github.com/acme/demo/pull/7");
});

test("a Codex step with a draft PR URL beside a waiting step is still named by Stop with the hint, and the waiting step is not", { timeout: 90000 }, async () => {
  const f = await prLead("pr-draft-real", ["Ship the first part", "Ship the draft part"]);
  f.start();
  const [one, two] = [f.refOf("Ship the first part"), f.refOf("Ship the draft part")];
  await f.setUrl(one, "https://github.com/acme/demo/pull/8");
  await f.setUrl(two, "https://github.com/acme/demo/pull/9");
  f.send(["completed", "in_progress"]);
  f.run(POLLED);
  const reason = JSON.parse(f.stop().stdout).reason as string;
  expect(reason).toContain(`Ship the draft part (${two})`);
  expect(reason).toContain("PR URL saved; if only review or merge remains");
  expect(reason).not.toContain(`Ship the first part (${one})`);
  f.run(E.prompt({ prompt: "Continue" }));
  f.run(POLLED);
  expect(JSON.parse(f.stop().stdout).reason).not.toContain(`Ship the first part (${one})`);
});

test("a regular Codex step without a PR URL is refused completed until its issue is closed, and the refusal names the PR exception", { timeout: 90000 }, async () => {
  const f = await prLead("pr-none-real", ["Write the notes"]);
  f.start();
  const ref = f.refOf("Write the notes");
  const refused = f.send(["completed"]);
  expect(refused.pre.stdout).toContain(`Close it first`);
  expect(refused.pre.stdout).toContain(`only review or merge remains, first run \`kata meta set ${ref} work.pr_url <url>\``);
  expect((await f.show(ref)).status).toBe("open");
});

// A hook whose pass took every step but was cut before the entries were saved leaves the entries as they were: the record it saves has no sign that it finished, so the hooks after it replay it.
test("a hook of any kind after a cut update_plan leaves the record, even one a cut after the pass wrote as finished, so the next list reopens nothing", { timeout: 120000 }, async () => {
  const s = await cutPlan("cut-after-pass");
  const file = path.join(s.data, "session", "cut-after-pass.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...saved, interrupted: { ...saved.interrupted, done: true } }));
  s.run(E.bashPre({ tool_use_id: "exec-any", tool_input: { command: "kata list" } }));
  s.run(E.stop({ last_assistant_message: "Done for now." }));
  expect(s.state().interrupted).toBeDefined();
  const closed = s.landed[1]!;
  expect((await real.run(["claim", closed.ref], s.root, undefined, real.env)).code).toBe(0);
  expect((await real.run(["close", closed.ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], s.root, undefined, real.env)).code).toBe(0);
  s.kw.forgetCalls();
  const call = s.plan({ [closed.title]: "completed" });
  expect(s.run(E.planPre(call)).stdout).toBe("");
  expect(s.run(E.planPost(call)).status).toBe(0);
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  expect((await s.children()).find(child => child.title === closed.title)!.status).toBe("closed");
});

test("the lead is told once, across hook processes, which steps of a cut-off update_plan still have no issue", { timeout: 120000 }, async () => {
  const s = await cutPlan("cut-told");
  // The hub does not answer the creates the replay needs: the daemon is up, so the steps stay without issues and are named.
  s.kw.refuse("create*", federationOffline());
  const missing = s.steps.filter(step => !s.landed.some(child => child.title === step));
  const told = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(told).toContain("did not take");
  for (const step of missing) expect(told).toContain(`"${step}"`);
  for (const child of s.landed) expect(told.split("did not take")[1]).not.toContain(`"${child.title}"`);
  expect(s.state().interrupted.told).toBeDefined();
  expect(contextOf(s.run(E.prompt({ prompt: "Continue again" })).stdout)).not.toContain("did not take");
  s.kw.refuse(undefined);
  const after = contextOf(s.run(E.prompt({ prompt: "Once more" })).stdout);
  expect(after).not.toContain("did not take");
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});

test("a delegate's start and prompt recover nothing: the replay belongs to the lead's events", { timeout: 120000 }, async () => {
  const s = await cutPlan("cut-delegate");
  s.kw.forgetCalls();
  s.run(E.subStart({ agent_id: "child-x", transcript_path: "/nope" }));
  s.run(E.prompt({ prompt: "Delegate prompt", agent_id: "child-x" }));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
  expect((await s.children()).length).toBeLessThan(s.steps.length);
});

test("an update_plan that only reordered the list and was cut off is replayed with its order on the next prompt", { timeout: 120000 }, async () => {
  const s = orderedLead("order-cut");
  s.send("Backup", "Deploy");
  const kw = s.kw;
  // Every Kata call is held past the hook's budget: the reorder is accepted, and its hook is cut before it mirrors anything.
  kw.holdCalls();
  const call = { tool_input: { plan: [{ step: "Deploy order-cut", status: "pending" }, { step: "Backup order-cut", status: "pending" }] }, tool_use_id: "exec-order-cut-reorder" };
  const cut = hook(real.cwd, { ...s.env, KATA_CODEX_HOOK_BUDGET_MS: "3000" }, { ...E.planPost(call), session_id: "order-cut", cwd: real.cwd });
  kw.releaseCalls();
  expect(cut.stderr).toContain(OUT_OF_TIME);
  const next = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(s.shown(next)).toEqual(["Deploy", "Backup"]);
  // The parent and the two steps are the only issues ever made.
  expect(s.calls("create")).toHaveLength(3);
  for (const verb of ["reopen", "close", "edit"]) expect(s.calls(verb)).toEqual([]);
});

test("the Stop reminder lists the open steps in the order of the last update_plan", { timeout: 90000 }, () => {
  const s = orderedLead("order-stop");
  s.send("Backup", "Deploy");
  s.send("Deploy", "Backup");
  const reason = JSON.parse(s.run(E.stop({ last_assistant_message: "Done for now." })).stdout).reason as string;
  expect(reason.indexOf("Deploy order-stop")).toBeGreaterThan(-1);
  expect(reason.indexOf("Deploy order-stop")).toBeLessThan(reason.indexOf("Backup order-stop"));
});
