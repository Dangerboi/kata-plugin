import { afterAll, expect, test } from "bun:test";
import { realKata } from "../support/kata-fixture";
import { kataMcp } from "../support/mcp-fixture";
import { hookBudgetMs, acquire, evict, fileOf, lockOf, releaseFile, saveState, SESSION_KEEP_DAYS } from "../../plugins/codex/src/codex-runtime";
import { projectTrust, scanUpdatePlan, updatePlanEnabled } from "../../plugins/codex/src/codex-config";
import { MCP_TOOL_PATTERN } from "../../core/mcp";
import { assistantMessage, codexSpawnText, bindsOrCloses, inboxIntervalMs, PLAN_UPDATED, pendingChange, pendingPlan, planChange } from "../../plugins/codex/src/codex-runtime";
import { fixturePath, payload, rolloutLine, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { PLUGIN_VERSION } from "../../plugins/codex/src/version";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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

test("Stop reminders preserve the assistant message role", () => {
  expect(assistantMessage("Wait for the user?")).toEqual([{ role: "assistant", content: "Wait for the user?" }]);
  expect(assistantMessage(" ")).toEqual([]);
});

test("an encoded ref in task_name names its plan item by short id; any other name names nothing", () => {
  expect(codexSpawnText("demo_ab12")).toBe("demo_ab12 #ab12");
  expect(codexSpawnText("kata_plugin_ab12")).toBe("kata_plugin_ab12 #ab12");
  // `files` has letters no Kata id uses, and a bare name has no segment to read.
  expect(codexSpawnText("count_files")).toBe("count_files");
  expect(codexSpawnText("alpha")).toBe("alpha");
});

test("Codex denies guarded tools when the state lock times out", { timeout: 10000 }, () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "locked-lead", cwd: fixture.root };
    const lock = path.join(fixture.root, "session", "locked-lead.json.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, "owner"), `${process.pid}:test`);
    const result = hook(fixture.root, fixture.env, E.bashPre({ ...lead, tool_input: { command: "kata list" } }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("Kata hook unavailable"),
    });
  } finally { fixture.close(); }
});

test("Codex polls the inbox across hook processes and delivers only changes", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-poll-"));
  const fake = path.join(root, "kata");
  const request = path.join(root, "request");
  writeFileSync(fake, `#!/bin/sh
case "$1" in
  inbox) IFS= read -r line < "${request}"; printf '%s\n' "$line" ;;
  status) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  version) printf '%s\\n' '{"kata_api_version":1,"version":"0.24.0"}' ;;
  list) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_AUTHOR: "codex-builder", KATA_INBOX_USER: "codex-builder/lead" };
  const lead = { session_id: "poll-lead", cwd: root };
  const statePath = path.join(root, "session", "poll-lead.json");
  const setRequest = (message: string) => writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests: [{ ref: "demo#one", title: "Inbox item", from: "codex-builder", message }] }));
  const due = () => { const state = JSON.parse(readFileSync(statePath, "utf8")); state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000; writeFileSync(statePath, JSON.stringify(state)); };
  const run = (event: Record<string, unknown>) => { const result = hook(root, env, { ...event, ...lead }); expect(result.status).toBe(0); return result.stdout; };
  const bash = E.bashPost({ tool_input: { command: "true" }, tool_response: "" });
  const plan = E.planPost({ tool_input: { plan: [] } });
  const stop = E.stop({ last_assistant_message: "Done." });
  try {
    setRequest("First request");
    const context = JSON.parse(run(E.prompt({ prompt: "Continue" }))).hookSpecificOutput.additionalContext;
    expect(context).toContain("First request");
    expect(context).toContain("Kata inbox for");
    for (const wording of ["todo drop", "todo append", "/todo", "<kata_contract>"]) expect(context).not.toContain(wording);
    setRequest("Changed request");
    expect(run(bash)).not.toContain("Changed request");
    setRequest("First request");
    for (const event of [bash, plan, stop]) { due(); expect(run(event)).not.toContain("First request"); }
    setRequest("Changed request");
    due(); expect(run(bash)).toContain("Changed request");
    due(); expect(run(plan)).not.toContain("Changed request");
    setRequest("Plan request");
    due(); expect(run(plan)).toContain("Plan request");
    setRequest("Stop request");
    due(); expect(run(stop)).toBe("");
    due(); expect(run(bash)).toContain("Stop request");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Codex includes a pending inbox request on every prompt", () => {
  const f = planFixture("repeated-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Pending request" }] }));
    const prompt = E.prompt({ prompt: "Continue" });
    for (let i = 0; i < 2; i++) {
      const result = f.run(prompt);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toContain("Pending request");
    }
  } finally { f.close(); }
});

test("Codex announces an emptied inbox once on polls even after an empty prompt", () => {
  const f = planFixture("empty-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const request = path.join(f.root, "request");
    const setRequest = (requests: unknown[]) => writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests }));
    const item = { ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Pending request" };
    const prompt = E.prompt({ prompt: "Continue" });
    const bash = E.bashPost({ tool_input: { command: "true" }, tool_response: "" });
    const due = () => { const state = f.state(); state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000; writeFileSync(path.join(f.root, "session", "empty-inbox-lead.json"), JSON.stringify(state)); };
    setRequest([item]); expect(f.run(prompt).stdout).toContain("Pending request");
    setRequest([]); due();
    expect(JSON.parse(f.run(bash).stdout).hookSpecificOutput.additionalContext).toContain("Kata inbox: empty now; the earlier requests need no action.");
    due(); expect(f.run(bash).stdout).toBe("");
    setRequest([item]); expect(f.run(prompt).stdout).toContain("Pending request");
    const delivered = f.state().inboxes.lead.delivered;
    setRequest([]); expect(f.run(prompt).stdout).not.toContain("empty now");
    expect(f.state().inboxes.lead.delivered).toBe(delivered);
    due(); expect(f.run(bash).stdout).toContain("Kata inbox: empty now; the earlier requests need no action.");
    due(); expect(f.run(bash).stdout).toBe("");
  } finally { f.close(); }
});

test("Codex delivers an emptied inbox after a non-blocking question Stop", () => {
  const f = planFixture("question-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const request = path.join(f.root, "request");
    writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Pending request" }] }));
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toContain("Pending request");
    writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests: [] }));
    const due = () => { const state = f.state(); state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000; writeFileSync(path.join(f.root, "session", "question-inbox-lead.json"), JSON.stringify(state)); };
    due(); f.run(E.stop({ last_assistant_message: "Should I wait?" }));
    due();
    const result = f.run(E.bashPost({ tool_input: { command: "true" }, tool_response: "" }));
    expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toContain("Kata inbox: empty now; the earlier requests need no action.");
  } finally { f.close(); }
});

test("Codex preserves the delivered inbox when a due poll fails to read it", () => {
  const f = planFixture("failed-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Pending request" }] }));
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toContain("Pending request");
    const state = f.state();
    const delivered = state.inboxes.lead.delivered;
    state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000;
    writeFileSync(path.join(f.root, "session", "failed-inbox-lead.json"), JSON.stringify(state));
    writeFileSync(path.join(f.root, "fail-inbox"), "");
    const result = f.run(E.bashPost({ tool_input: { command: "true" }, tool_response: "" }));
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("Kata inbox: empty now");
    expect(f.state().inboxes.lead.delivered).toBe(delivered);
  } finally { f.close(); }
});

test("Codex polls and deduplicates inboxes per recipient", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-recipients-"));
  const fake = path.join(root, "kata"), request = path.join(root, "request");
  writeFileSync(fake, `#!/bin/sh
case "$1" in
  inbox) IFS= read -r line < "${request}"; printf '%s\n' "$line" ;;
  status) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  version) printf '%s\\n' '{"kata_api_version":1,"version":"0.24.0"}' ;;
  list) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_AUTHOR: "codex-builder", KATA_INBOX_USER: "codex-builder/lead" };
  const lead = { session_id: "recipients-lead", cwd: root };
  const setRequest = (message: string) => writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests: [{ ref: "demo#one", title: "Inbox item", from: "codex-builder", message }] }));
  const run = (event: Record<string, unknown>) => { const result = hook(root, env, { ...event, ...lead }); expect(result.status).toBe(0); return result.stdout; };
  const bash = E.bashPost({ tool_input: { command: "true" }, tool_response: "" });
  try {
    run(E.subStart({ agent_id: "child" }));
    const file = path.join(root, "session", "recipients-lead.json");
    const initial = JSON.parse(readFileSync(file, "utf8"));
    initial.inboxes.child.polledAt = Date.now() - inboxIntervalMs() - 1000;
    writeFileSync(file, JSON.stringify(initial));
    setRequest("Lead request");
    expect(run(E.prompt())).toContain("Lead request");
    setRequest("Child request");
    expect(run({ ...bash, agent_id: "child" })).toContain("Child request");
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000;
    writeFileSync(file, JSON.stringify(state));
    setRequest("Lead request");
    expect(run(bash)).not.toContain("Lead request");
  } finally { rmSync(root, { recursive: true, force: true }); }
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
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "ref-denial", cwd: fixture.root };
    mkdirSync(path.join(fixture.root, "session"), { recursive: true });
    writeFileSync(path.join(fixture.root, "session", "ref-denial.json"), JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, sessionId: "ref-denial", ownSessions: ["ref-denial"], plan: { parent: "demo#abc1", tasks: [], workspace: fixture.root } } }], plans: [], delegates: [], calls: [] }));
    const result = hook(fixture.root, fixture.env, E.patchPre({ ...lead, tool_input: { command: "*** Begin Patch\n*** Add File: note.txt\n+demo#abc1\n*** End Patch" } }));
    expect(result.status).toBe(0);
    expect(result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : {}).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#abc1") });
  } finally { fixture.close(); }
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
  if (result.stdout) {
    const file = OUTPUT_SCHEMA[String(event.hook_event_name)];
    expect(file, `${event.hook_event_name} takes no output`).toBeDefined();
    expect(validate(schemaOf(file!), JSON.parse(result.stdout)), result.stdout).toEqual([]);
  }
  return result;
}

function lifecycleFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-lifecycle-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, `#!/bin/sh
case "$1 $2" in
  projects*) printf '%s\\n' '{"projects":[{"name":"demo"}]}' ;;
  version*) printf '%s\\n' '{"kata_api_version":1,"version":"0.24.0"}' ;;
  status*) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  create*) printf '%s\\n' '{"issue":{"short_id":"parent","uid":"u-parent","title":"Parent","status":"open","metadata":{},"labels":[]},"event":{"project_name":"demo"}}' ;;
  show*) printf '%s\\n' '{"issue":{"short_id":"parent","uid":"u-parent","title":"Parent","status":"open","metadata":{},"labels":[],"owner":"codex-builder","revision":1},"children":[],"labels":[]}' ;;
  list*) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  const env = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_REF_GUARD: "on" };
  return { root, env, close: () => rmSync(root, { recursive: true, force: true }) };
}

// A lead session whose plan has two open items, demo#ab12 and demo#cd34, under demo#par1.
function planFixture(session: string, seed = true, titles = ["Count the files", "Write the docs"]) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-plan-"));
  const fake = path.join(root, "kata");
  const child = (id: string, title: string) => `{"short_id":"${id}","qualified_id":"demo#${id}","uid":"u-${id}","title":"${title}","status":"open","metadata":{"todo.phase":"Tasks"},"labels":[],"revision":1}`;
  // The teammate an assignment writes is what `show` of that item then reports.
  const item = (id: string, title: string) => `  "show demo#${id}"*) printf '{"issue":{"short_id":"${id}","qualified_id":"demo#${id}","uid":"u-${id}","title":"${title}","status":"open","owner":"codex-builder","metadata":{"todo.phase":"Tasks","teammate":"%s"},"labels":[],"revision":2},"children":[],"labels":[]}\\n' "$(cat "${root}/teammate-${id}" 2>/dev/null)" ;;`;
  writeFileSync(fake, `#!/bin/sh
echo "$@" >> "${root}/log"
[ ! -f "${root}/fail-show" ] || [ "$1" != show ] || { echo 'error: boom' >&2; exit 1; }
# demo#zz99 does not exist.
[ "$1 $2" = "show demo#zz99" ] && { echo 'error: issue demo#zz99 not found' >&2; exit 4; }
[ "$1 $2 $4" = "meta set teammate" ] && printf '%s' "$5" > "${root}/teammate-\${3#demo#}"
case "$1 $2" in
${item("ab12", titles[0])}
${item("cd34", titles[1])}
  inbox*) [ ! -f "${root}/fail-inbox" ] || exit 1; [ ! -f "${root}/request" ] || cat "${root}/request" ;;
  create*) [ ! -f "${root}/fail-create" ] || { echo "boom" >&2; exit 1; }; printf '%s\\n' '{}' ;;
  projects*) printf '%s\\n' '{"projects":[{"name":"demo"}]}' ;;
  version*) printf '%s\\n' '{"kata_api_version":1,"version":"0.24.0"}' ;;
  status*) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  show*) printf '%s\\n' '{"issue":{"short_id":"par1","qualified_id":"demo#par1","uid":"u-par1","title":"Parent","status":"open","metadata":{},"labels":[],"owner":"codex-builder","revision":1},"children":[${child("ab12", titles[0])},${child("cd34", titles[1])}],"labels":[]}' ;;
  list*) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  mkdirSync(path.join(root, "session"), { recursive: true });
  if (seed) writeFileSync(path.join(root, "session", `${session}.json`), JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, sessionId: session, ownSessions: [session], plan: { parent: "demo#par1", tasks: [], workspace: root } } }], plans: [], delegates: [], calls: [] }));
  const env: NodeJS.ProcessEnv = { ...process.env, PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") };
  const lead = { session_id: session, cwd: root };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, ...lead });
  const spawn = (id: string, taskName: string) => run(E.spawnPre({ tool_use_id: id, tool_input: { task_name: taskName, message: "gAAAAA…" } }));
  // The child's rollout, first line as Codex writes it, and its SubagentStart.
  const start = (agentId: string, agentPath?: string) => {
    const transcript = path.join(root, `rollout-${agentId}.jsonl`);
    if (agentPath) writeFileSync(transcript, `${rolloutLine(agentPath)}\n`);
    return run(E.subStart({ transcript_path: transcript, agent_id: agentId, agent_type: "default" }));
  };
  const state = () => JSON.parse(readFileSync(path.join(root, "session", `${session}.json`), "utf8"));
  const record = (agentId: string) => state().delegates.find((r: any) => r.id === agentId);
  return { root, env, run, spawn, start, state, record, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("Codex binds two same-type children by rollout agent_path and records their exit", { timeout: 20000 }, () => {
  const f = planFixture("bind-lead");
  try {
    // The lead is told how to name an item in task_name.
    expect(JSON.parse(f.run(E.start()).stdout).hookSpecificOutput.additionalContext).toContain("`kata_plugin_ab12`");
    expect(f.spawn("call-a", "demo_ab12").stdout).toBe("");
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/demo_ab12", ref: "demo#ab12" })]);
    const startA = f.start("child-a", "/root/demo_ab12");
    // A subagent hears its assignment only, not the lead's plan or update_plan rules.
    const contextA = JSON.parse(startA.stdout).hookSpecificOutput.additionalContext;
    expect(contextA).toContain("demo#ab12");
    expect(contextA).not.toContain("update_plan");
    expect(f.spawn("call-b", "demo_cd34").stdout).toBe("");
    expect(f.start("child-b", "/root/demo_cd34").status).toBe(0);
    expect(f.record("child-a")).toMatchObject({ planRef: "demo#ab12", leadSessionId: "bind-lead", agent: "default" });
    expect(f.record("child-a").state).toBe("assigned");
    expect(f.record("child-b").state).toBe("assigned");
    const rewrite = f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.record("child-a").teammate}'`);
    expect(f.record("child-b")).toMatchObject({ planRef: "demo#cd34", leadSessionId: "bind-lead" });
    expect(f.state().calls).toEqual([]);

    const stop = f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." }));
    expect(stop.status).toBe(0);
    expect(f.record("child-a")).toMatchObject({ exited: "ended" });
  } finally { f.close(); }
});

test("Codex leaves a child untracked when its rollout can't be read or its task_name names no plan item", { timeout: 20000 }, () => {
  const f = planFixture("untracked-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "demo_ab12");
    expect(f.start("child-a").status).toBe(0);
    expect(f.record("child-a")).toMatchObject({ state: "untracked" });
    expect(f.record("child-a").planRef).toBeUndefined();
    // The call keeps waiting under its exact path; no other child can take it.
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/demo_ab12" })]);

    f.spawn("call-b", "other_ab12");
    expect(f.start("child-b", "/root/other_ab12").status).toBe(0);
    expect(f.record("child-b")).toMatchObject({ state: "untracked" });

    // A nested child whose path ends in a waiting call's name is not that call's.
    expect(f.start("grandchild", "/root/other_ab12/demo_ab12").status).toBe(0);
    expect(f.record("grandchild")).toMatchObject({ state: "untracked" });
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/demo_ab12" })]);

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
    expect(f.record("child-a")).toMatchObject({ state: "untracked" });
    // Model a persisted untold notice: an unmatched Codex task_name supplies no task text.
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

test("Codex lets a spawn Codex rejected be retried, and refuses an item a started child holds", { timeout: 20000 }, () => {
  const f = planFixture("retry-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    // Codex rejects `Demo_ab12` (not lowercase) after PreToolUse and sends no result hook; its call waits with no child.
    f.spawn("call-a", "Demo_ab12");
    expect(f.spawn("call-b", "demo_ab12").stdout).toBe("");
    expect(f.state().calls).toEqual([expect.objectContaining({ text: "" }), expect.objectContaining({ ref: "demo#ab12" })]);
    f.start("child-b", "/root/demo_ab12");
    expect(f.record("child-b")).toMatchObject({ planRef: "demo#ab12" });
    const again = f.spawn("call-c", "demo_ab12");
    expect(JSON.parse(again.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#ab12") });
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/Demo_ab12" })]);
    // A delegate's own spawn is not tracked.
    f.run(E.spawnPre({ agent_id: "child-b", tool_use_id: "call-d", tool_input: { task_name: "demo_cd34", message: "gAAAAA…" } }));
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/Demo_ab12" })]);
  } finally { f.close(); }
});

test("Codex includes a due inbox change in a blocking Stop reason", { timeout: 20000 }, () => {
  const f = planFixture("stop-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Due Stop request" }] }));
    const stop = f.run(E.stop({ last_assistant_message: "Done for now." }));
    expect(stop.status).toBe(0);
    const output = JSON.parse(stop.stdout);
    expect(output.decision).toBe("block");
    expect(output.systemMessage).toContain("Due Stop request");
    expect(output.reason).toContain("Count the files");
    expect(output.reason).toContain("Due Stop request");
  } finally { f.close(); }
});

test("Codex's Stop blocks once on open plan items and not again after a turn with no progress", { timeout: 20000 }, () => {
  const f = planFixture("stop-lead");
  try {
    const question = f.run(E.stop({ last_assistant_message: "Should I wait?" }));
    expect(question.status).toBe(0);
    expect(question.stdout).toBe("");
    const stop = () => f.run(E.stop({ last_assistant_message: "Done for now." }));
    const first = JSON.parse(stop().stdout);
    expect(first).toEqual({ decision: "block", reason: expect.stringContaining("Count the files (demo#ab12)") });
    expect(first.hookSpecificOutput).toBeUndefined();
    expect(first.reason).toContain("kata close --wontfix");
    expect(first.reason).not.toContain("block the remaining tasks");
    expect(stop().stdout).toBe("");
  } finally { f.close(); }
});

test("Codex leaves plan item titles as written in the prompt context and the Stop reminder", { timeout: 20000 }, () => {
  const f = planFixture("title-lead", true, ["Add todo export", "Port the omp loader"]);
  try {
    const start = JSON.parse(f.run(E.start()).stdout).hookSpecificOutput.additionalContext;
    const stop = JSON.parse(f.run(E.stop({ last_assistant_message: "Done for now." })).stdout).reason;
    for (const text of [start, stop]) {
      expect(text).toContain("Add todo export");
      expect(text).toContain("Port the omp loader");
      expect(text).not.toContain("update_plan export");
      expect(text).not.toContain("the host loader");
    }
    // Codex has no todo or omp ops to name: the advice speaks of update_plan and Kata commands.
    const advice = (text: string) => text.replaceAll("Add todo export", "").replaceAll("Port the omp loader", "");
    expect(advice(stop)).not.toMatch(/\btodo\b|\bomp\b/i);
    expect(advice(start)).not.toMatch(/\/todo\b|\bomp\b|\btodo (drop|append|done|init)\b/i);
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
    const state = JSON.parse(readFileSync(path.join(f.root, "session", "claim-lead.json"), "utf8"));
    const saved = state.entries.find((entry: any) => entry.customType === "io.kata.codex.state").data;
    expect(saved.plan.parent).toBeUndefined();
    expect(readFileSync(path.join(f.root, "log"), "utf8").split("\n").filter(line => line.includes("zz99") && !line.startsWith("show "))).toEqual([]);
  } finally { f.close(); }
});

const real = realKata({ prefix: "codex-hook", author: "codex-builder", project: "codextest" });
test("Codex hooks mirror accepted plans and bind a real Kata task", { timeout: 30000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const lead = { session_id: "real-codex", cwd: root };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, ...lead });
  const plan = [{ step: "Count the files", status: "in_progress" }, { step: "Write the docs", status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  expect(run(E.planPre(call)).stdout).toBe("");
  expect(JSON.parse(readFileSync(path.join(data, "session", "real-codex.json"), "utf8")).plans).toEqual([]);
  const post = run(E.planPost(call));
  expect(post.status).toBe(0);
  const state = JSON.parse(readFileSync(path.join(data, "session", "real-codex.json"), "utf8"));
  expect(state.plans[0].tasks).toHaveLength(2);
  const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext;
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(context)![1]!;
  expect(ref).toContain("codextest#");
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
    const duplicate = JSON.parse(pre([{ step: "same", status: "pending" }, { step: "same", status: "pending" }]).stdout);
    expect(duplicate.hookSpecificOutput.permissionDecisionReason).toContain('"same" appears more than once');
    const omitted = JSON.parse(pre([{ step: "Count the files", status: "pending" }]).stdout).hookSpecificOutput.permissionDecisionReason;
    expect(omitted).toContain("kata close --wontfix");
    expect(omitted).toContain("Rewording a step");
    expect(omitted).not.toContain("init again");
    const completed = JSON.parse(pre([{ step: "Count the files", status: "completed" }, { step: "Write the docs", status: "pending" }]).stdout);
    expect(completed.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(completed.hookSpecificOutput.permissionDecisionReason).toContain("demo#ab12");
  } finally { f.close(); }
});

// Each fixture against the input schema Codex generates for its event: a drifted recording or a wrong schema folder fails here.
const FIXTURE_INPUT: [fixture: string, schema: string][] = [
  ["session-start.json", "session-start.command.input.schema.json"], ["session-start-resume.json", "session-start.command.input.schema.json"],
  ["user-prompt-submit.json", "user-prompt-submit.command.input.schema.json"], ["stop.json", "stop.command.input.schema.json"],
  ["session-end.json", "session-end.command.input.schema.json"], ["subagent-start.json", "subagent-start.command.input.schema.json"],
  ["subagent-stop.json", "subagent-stop.command.input.schema.json"],
  ["pre-tool-use-update-plan.json", "pre-tool-use.command.input.schema.json"], ["pre-tool-use-spawn-agent.json", "pre-tool-use.command.input.schema.json"],
  ["pre-tool-use-bash.json", "pre-tool-use.command.input.schema.json"], ["pre-tool-use-bash-child.json", "pre-tool-use.command.input.schema.json"],
  ["pre-tool-use-apply-patch.json", "pre-tool-use.command.input.schema.json"], ["pre-tool-use-mcp-kata-create.json", "pre-tool-use.command.input.schema.json"],
  ["pre-tool-use-mcp-kata-search-child.json", "pre-tool-use.command.input.schema.json"],
  ["post-tool-use-update-plan.json", "post-tool-use.command.input.schema.json"], ["post-tool-use-spawn-agent.json", "post-tool-use.command.input.schema.json"],
  ["post-tool-use-bash.json", "post-tool-use.command.input.schema.json"], ["post-tool-use-bash-child.json", "post-tool-use.command.input.schema.json"],
  ["post-tool-use-apply-patch.json", "post-tool-use.command.input.schema.json"], ["post-tool-use-mcp-kata-create.json", "post-tool-use.command.input.schema.json"],
  ["post-tool-use-mcp-kata-search-child.json", "post-tool-use.command.input.schema.json"],
];

test("every recorded Codex payload matches Codex's input schema for its event", () => {
  expect(validate(schemaOf("post-compact.command.input.schema.json"), E.compact())).toEqual([]);
  for (const [fixture, schema] of FIXTURE_INPUT) expect(validate(schemaOf(schema), payload(fixture)), fixture).toEqual([]);
  const rollout = JSON.parse(readFileSync(fixturePath("child-rollout.jsonl"), "utf8").split("\n")[0]!);
  expect(rollout.payload.agent_path).toBe("/root/codextest_ad5n");
});

test("Codex's output schema rejects hookSpecificOutput on a Stop and an unknown field anywhere", () => {
  const stop = schemaOf("stop.command.output.schema.json");
  expect(validate(stop, { decision: "block", reason: "Open items." })).toEqual([]);
  expect(validate(stop, { decision: "block", reason: "Open items.", hookSpecificOutput: { hookEventName: "Stop", additionalContext: "x" } })).not.toEqual([]);
  expect(validate(schemaOf("post-tool-use.command.output.schema.json"), { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "x", extra: 1 } })).not.toEqual([]);
});

test("an accepted update_plan carries the response string the mirror waits for", () => {
  expect(payload("post-tool-use-update-plan.json").tool_response).toBe(PLAN_UPDATED);
});

// The launcher with a PATH that holds sh and sed only, and an empty HOME, so no Bun is found; `version` makes a stand-in `bun` that reports it.
function launcher(event: Record<string, unknown>, version?: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-launcher-"));
  try {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    for (const tool of ["sh", "sed", "cat", "dirname"]) symlinkSync(Bun.which(tool)!, path.join(bin, tool));
    if (version) {
      writeFileSync(path.join(bin, "bun"), `#!/bin/sh\n[ "$1" = "--version" ] && echo ${version}\nexit 0\n`);
      chmodSync(path.join(bin, "bun"), 0o755);
    }
    const result = spawnSync(path.join(bin, "sh"), [path.resolve(import.meta.dir, "../../plugins/codex/src/run.sh"), "hook"], {
      input: JSON.stringify(event), encoding: "utf8", env: { PATH: bin, HOME: path.join(dir, "home") },
    });
    return { status: result.status, stdout: result.stdout };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A dev machine that keeps Bun in one of the launcher's fixed fallback folders always has a Bun to find.
// The hook plans for 8 s (hookBudgetMs) and ends itself at its deadline whatever Kata is doing; the wall time a test sees adds Bun's start and the machine's load, so it is
// judged against the budget plus a generous margin. The slow-Kata wrappers sleep far longer than this, so a hook that waited for Kata would still fail.
const HOOK_WALL_MS = hookBudgetMs("PostToolUse") + 3_000;
const noFallbackBun = !["/opt/homebrew/bin/bun", "/usr/local/bin/bun"].some(file => existsSync(file));

test.skipIf(!noFallbackBun)("the launcher without Bun says so at SessionStart, denies guarded tools, and stays silent elsewhere", () => {
  const start = launcher(E.start());
  expect(start.status).toBe(0);
  const message = JSON.parse(start.stdout);
  expect(validate(schemaOf("session-start.command.output.schema.json"), message)).toEqual([]);
  expect(message.systemMessage).toContain("Bun 1.4 or later (not found)");
  for (const pre of [E.bashPre(), E.patchPre(), E.planPre()]) {
    const denied = launcher(pre);
    expect(denied.status).toBe(0);
    const output = JSON.parse(denied.stdout);
    expect(validate(schemaOf("pre-tool-use.command.output.schema.json"), output)).toEqual([]);
    expect(output.hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/Bun 1\.4.*every Bash/i) });
  }
  for (const quiet of [payload("post-tool-use-bash.json"), E.spawnPre(), E.stop(), E.end()]) expect(launcher(quiet)).toEqual({ status: 0, stdout: "" });
});

test.skipIf(!noFallbackBun)("the launcher names the Bun version it found when that is older than 1.4, and runs a new enough one", () => {
  expect(JSON.parse(launcher(E.start(), "1.3.0").stdout).systemMessage).toContain("Bun 1.4 or later (found 1.3.0)");
  expect(JSON.parse(launcher(E.bashPre(), "1.3.9").stdout).hookSpecificOutput.permissionDecisionReason).toContain("found 1.3.9");
  // A stand-in 1.4 Bun is run on the hook script, with stdin passed through.
  expect(launcher(E.start(), "1.4.0").stdout).toBe("");
});

// A bun stand-in that reports `version` for --version and, for anything else, exits 0 printing nothing.
const shim = (file: string, version: string) => { writeFileSync(file, `#!/bin/sh\n[ "$1" = "--version" ] && echo ${version}\nexit 0\n`); chmodSync(file, 0o755); };

test("the launcher runs the first Bun that is new enough, so an old Bun on the PATH does not hide a good one in an install folder", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-order-"));
  try {
    const bin = path.join(dir, "bin"), install = path.join(dir, "install", "bin"), data = path.join(dir, "data");
    mkdirSync(bin);
    mkdirSync(install, { recursive: true });
    for (const tool of ["sh", "sed", "cat", "dirname"]) symlinkSync(Bun.which(tool)!, path.join(bin, tool));
    shim(path.join(bin, "bun"), "1.2.0");
    symlinkSync(process.execPath, path.join(install, "bun"));
    const run = (event: Record<string, unknown>) => spawnSync(path.join(bin, "sh"), [path.resolve(import.meta.dir, "../../plugins/codex/src/run.sh"), "hook"], {
      input: JSON.stringify(event), encoding: "utf8", env: { PATH: bin, HOME: path.join(dir, "home"), BUN_INSTALL: path.join(dir, "install"), PLUGIN_DATA: data, CODEX_HOME: CONFIGURED_HOME },
    });
    const denied = run(E.bashPre({ cwd: dir }));
    expect(denied.status).toBe(0);
    // The hook ran (it records its event) instead of the launcher refusing for the old Bun first on the PATH.
    expect(denied.stdout).not.toContain("needs Bun");
    expect(JSON.parse(readFileSync(path.join(data, "last-hook.json"), "utf8"))).toMatchObject({ event: "PreToolUse" });
    // None new enough: the message names the first Bun seen, the PATH's.
    if (noFallbackBun) {
      rmSync(path.join(install, "bun"));
      shim(path.join(install, "bun"), "1.3.0");
      expect(JSON.parse(run(E.start()).stdout).systemMessage).toContain("(found 1.2.0)");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the config scanner reads update_plan from the table, dotted, inline and profile forms", async () => {
  expect(scanUpdatePlan("")).toBe("no");
  expect(scanUpdatePlan('model = "x"\n[tools]\nweb = true\n')).toBe("no");
  expect(scanUpdatePlan("[tools.update_plan]\nenabled = false\n")).toBe("no");
  expect(scanUpdatePlan("[tools.update_plan]\nenabled = true # on\n")).toBe("yes");
  expect(scanUpdatePlan('[a]\nx = 1\n[b]\ny = "[tools.update_plan]"\n[ tools . "update_plan" ] # plan\nenabled = true\n[c]\nenabled = false\n')).toBe("yes");
  expect(scanUpdatePlan("tools.update_plan.enabled = true\n")).toBe("yes");
  expect(scanUpdatePlan("[tools]\nupdate_plan = { enabled = true }\n")).toBe("yes");
  // `enabled = true` of another table is not update_plan's.
  expect(scanUpdatePlan("[features]\nenabled = true\n")).toBe("no");
  // A profile may turn it on without the config's own table saying so.
  expect(scanUpdatePlan("[profiles.work.tools.update_plan]\nenabled = true\n")).toBe("unknown");
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-config-"));
  try {
    expect((await updatePlanEnabled({ CODEX_HOME: dir })).enabled).toBe("no");
    mkdirSync(path.join(dir, "config.toml"));
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toEqual({ enabled: "unknown", file: path.join(dir, "config.toml") });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A fake Kata that answers `version --json` and `agent-hook status codex --json` (user and project scope), plus a Codex home and a data folder.
function statusFixture(over: { version?: string; contract?: boolean; attention?: boolean; config?: string | null } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-status-"));
  const kata = path.join(root, "kata"), home = path.join(root, "codex"), data = path.join(root, "data");
  const configured = JSON.stringify({ contract: over.contract ?? true, attention_start: over.attention ?? true, attention_end: over.attention ?? true });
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
    expect(out).toMatch(/^kata +0\.23\.0 — Kata 0\.24\.0 or later is required: upgrade Kata$/m);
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

test("status reads Kata's hook installed without the contract as attention only, with the install that adds the contract", () => {
  const f = statusFixture({ contract: false });
  try {
    const out = f.status();
    expect(out).toMatch(/^contract hook +attention only \(user\) — run kata agent-hook install codex$/m);
    expect(out).toMatch(/^attention hook +kata hook \(user\)$/m);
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
    expect(f.state().warnings).toEqual([expect.objectContaining({ delivered: true })]);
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
    state.warnings = [{ message: "Lead only warning.", level: "warning", at: Date.now() }];
    writeFileSync(path.join(f.root, "session", "warn-delegate-lead.json"), JSON.stringify(state));
    for (const event of [E.subStart({ agent_id: "child-a", transcript_path: path.join(f.root, "rollout-child-a.jsonl") }), E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), E.subStop({ agent_id: "child-a", last_assistant_message: "Done." })]) {
      expect(warningsOf(f.run(event).stdout)).not.toContain("Lead only warning");
    }
    expect(f.state().warnings[0].delivered).toBeUndefined();
    expect(warningsOf(f.run(E.prompt({ prompt: "Continue" })).stdout)).toBe("Lead only warning.");
    expect(f.state().warnings[0].delivered).toBe(true);
  } finally { f.close(); }
});

test("status shows the folder's undelivered warnings and a local plan waiting to replay", () => {
  const f = statusFixture();
  try {
    const file = path.join(f.data, "session", "s.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const saved = (workspace: string, local: boolean, warnings: unknown[]) => JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, plan: { workspace, local, tasks: [] } } }], warnings });
    writeFileSync(file, saved(path.resolve(import.meta.dir, "../.."), true, [{ message: "Kata is unreachable.", at: 1 }, { message: "Said already.", at: 2, delivered: true }]));
    const out = f.status();
    expect(out).toMatch(/^warnings +1 undelivered: Kata is unreachable\.$/m);
    expect(out).toMatch(/^local plan +waiting to replay into Kata$/m);
    writeFileSync(file, saved("/elsewhere", true, [{ message: "Not this folder.", at: 1 }]));
    expect(f.status()).not.toMatch(/^warnings|^local plan/m);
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
    expect(contextOf(f.run(E.subStart({ agent_id: "child-a", transcript_path: path.join(f.root, "rollout-child-a.jsonl") })).stdout)).toContain("demo#ab12");
  } finally { f.close(); }
});

test("a plan the core reports empty clears what the model holds once; one it has not read yet changes nothing", () => {
  const state: any = { entries: [], plans: [], delegates: [], calls: [] };
  expect(planChange(state, "lead", "Current plan (refs in parentheses):\nTasks:\n  [ ] A (demo#ab12)")).toContain("demo#ab12");
  expect(planChange(state, "lead", undefined)).toBe("");
  expect(planChange(state, "lead", "")).toBe("The current Kata plan has been cleared; earlier plan messages no longer apply.");
  expect(planChange(state, "lead", "")).toBe("");
  expect(planChange(state, "child", "")).toBe("");
  const send = (recipient: string) => { const pending = pendingChange(state, recipient, "rules", "rules"); pending.mark(); return pending.text; };
  expect(send("lead")).toBe("rules");
  expect(send("lead")).toBe("");
  expect(send("child")).toBe("rules");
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
  expect(f.run(E.subStop({ agent_id: "reader-1", last_assistant_message: "Read the reader files." })).status).toBe(0);
  expect(f.state().delegates.find((record: any) => record.id === "reader-1")).toMatchObject({ report: "Read the reader files.", exited: "ended" });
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
  f.start("off-1", "reader_off");
  expect(await f.issues("reader_off")).toEqual([]);
  expect(f.state().delegates.find((record: any) => record.id === "off-1")).toMatchObject({ state: "untracked" });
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
    const teammate = f.record("child-a").teammate;
    const rewritten = f.run(mcpCall("mcp__kata__kata_comment", COMMENT, { agent_id: "child-a" }));
    expect(JSON.parse(rewritten.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...COMMENT, teammate } });
    // Another teammate is overwritten; the right one is left alone; kata_claim and kata_close take none.
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate: "someone" }, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(teammate);
    expect(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_create", { title: "New", idempotency_key: "k-2" }, { agent_id: "child-a" })).stdout).toContain(teammate);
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
    expect(f.state().mcp).toEqual({ kata: [], foreign: ["mcp__other__"] });
    expect(f.run(mcpCall("mcp__other__kata_create", create, { agent_id: "child-a" })).stdout).toBe("");
    const recorded = payload("post-tool-use-mcp-kata-create.json").tool_response;
    expect(post("mcp__kata__kata_create", recorded).status).toBe(0);
    expect(f.state().mcp).toEqual({ kata: ["mcp__kata__"], foreign: ["mcp__other__"] });
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_create", create, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.record("child-a").teammate);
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
  const entries = JSON.parse(readFileSync(path.join(data, "session", "mcp-claim.json"), "utf8")).entries;
  const bound = entries.find((entry: any) => entry.customType === "io.kata.codex.parent")?.data;
  expect(bound).toMatchObject({ parent: ref });
});

test("every Codex tool hook matches Kata's MCP tools by the shared name rule", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of ["PreToolUse", "PostToolUse"]) {
    const matcher = new RegExp(hooks[event][0].matcher);
    for (const tool of ["mcp__kata__kata_create", "mcp__kata__kata_comment", "mcp__kata_prod__kata_notify", "mcp__other__kata_close"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(true);
    for (const tool of ["mcp__kata__kata_skills", "mcp__kata__kata_set_label", "mcp__fs__read_file", "collaborationlist_agents"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(false);
  }
  expect(hooks.PreToolUse[0].matcher.endsWith(`|${MCP_TOOL_PATTERN}`)).toBe(true);
  expect(hooks.PostToolUse[0].matcher.endsWith(`|${MCP_TOOL_PATTERN}`)).toBe(true);
});

test("a lead's SessionStart removes session files and lock folders older than the keep limit, never a recent one or its own", () => {
  const f = planFixture("prune-lead");
  try {
    const dir = path.join(f.root, "session"), old = (Date.now() - (SESSION_KEEP_DAYS + 1) * 86_400_000) / 1000;
    const age = (name: string, mtime: number) => { utimesSync(path.join(dir, name), mtime, mtime); };
    writeFileSync(path.join(dir, "old.json"), "{}");
    mkdirSync(path.join(dir, "old.json.lock"));
    writeFileSync(path.join(dir, "recent.json"), "{}");
    writeFileSync(path.join(dir, "prune-lead.json"), readFileSync(path.join(dir, "prune-lead.json")));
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

test("the reference's Settings table names every variable the plugin reads", () => {
  const docs = readFileSync(path.resolve(import.meta.dir, "../../docs/reference/codex.md"), "utf8");
  const root = path.resolve(import.meta.dir, "../../plugins/codex");
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const names = new Set<string>();
  for (const file of ["src/hook.ts", "src/codex-runtime.ts", "src/codex-config.ts", "src/status.ts", "src/run.sh"]) {
    for (const match of read(file).matchAll(/process\.env\.([A-Z][A-Z_]+)|env\.([A-Z][A-Z_]+)|\$\{?(BUN_INSTALL)\b/g)) names.add(match[1] ?? match[2] ?? match[3]!);
  }
  for (const match of read("core/kata-core.ts").matchAll(/setting\("(KATA_[A-Z_]+)"\)/g)) names.add(match[1]!);
  for (const name of ["HOME", "PATH"]) names.delete(name);
  expect(docs).not.toContain("/path/to");
  expect(names.size).toBeGreaterThan(8);
  for (const name of names) expect(docs, name).toContain(`\`${name}\``);
});

// ---------------------------------------------------------------------------------------------------------------------
// Adoption, time budget, locks, fail-closed, reminders, project config, compaction, MCP.

// A Kata that takes `ms` more per call: the real binary, or a fake, behind a wrapper.
// `only`: the Kata commands that are slow (others answer at once), as when reads are cached but writes queue behind a busy daemon.
function slowKata(dir: string, target: string, ms: number, only?: string[]): string {
  const wrapper = path.join(dir, `slow-${ms}-${only?.join("") ?? "all"}-${path.basename(target)}`);
  // The wait is a loop of short sleeps that ends the moment the process that started the wrapper (the hook) is gone, so a slow fake never outlives its test.
  const wait = `n=0; while [ $n -lt ${Math.ceil(ms / 200)} ]; do kill -0 $PPID 2>/dev/null || exit 1; sleep 0.2; n=$((n+1)); done`;
  const slow = only ? `case "$1" in ${only.join("|")}) ${wait} ;; esac` : wait;
  writeFileSync(wrapper, `#!/bin/sh\n${slow}\nexec "${target}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}
const parentOf = (data: string, session: string) => JSON.parse(readFileSync(path.join(data, "session", `${session}.json`), "utf8")).entries.find((entry: any) => entry.customType === "io.kata.codex.parent")?.data;

async function claimedByShell(session: string, wrapMs: number) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const binary = wrapMs ? slowKata(real.scratch, real.binary, wrapMs) : real.binary;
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
  return { ref, parent: parentOf(data, session) };
}

test("a lead's shell kata claim is adopted before its hook ends", { timeout: 60000 }, async () => {
  const { ref, parent } = await claimedByShell("shell-claim", 0);
  expect(parent).toMatchObject({ parent: ref });
});

test("a lead's shell kata claim is adopted before its hook ends when Kata is slow", { timeout: 120000 }, async () => {
  const { ref, parent } = await claimedByShell("shell-claim-slow", 300);
  expect(parent).toMatchObject({ parent: ref });
});

test("a child's Kata MCP results do not wait for the session to start, and the lead's claim and close do", () => {
  const post = (tool: string, over: Record<string, unknown> = {}) => E.bashPost({ tool_name: tool, tool_input: {}, ...over });
  expect(bindsOrCloses(post("mcp__kata__kata_claim"))).toBe(true);
  expect(bindsOrCloses(post("mcp__kata__kata_close"))).toBe(true);
  expect(bindsOrCloses(post("Bash", { tool_input: { command: "kata claim demo#ab12 --ttl-seconds 60" } }))).toBe(true);
  expect(bindsOrCloses(post("Bash", { tool_input: { command: "kata close demo#ab12 --done" } }))).toBe(true);
  for (const quiet of [post("mcp__kata__kata_search"), post("mcp__kata__kata_list"), post("mcp__kata__kata_claim", { agent_id: "child" }), post("Bash", { tool_input: { command: "ls" } }), post("Bash", { tool_input: { command: "git close" } }), E.bashPre({ tool_input: { command: "kata claim x" } })]) expect(bindsOrCloses(quiet)).toBe(false);
});

test("a Stop with work pending ends inside the hook's time budget and keeps what it changed, however slow Kata is", { timeout: 60000 }, () => {
  const f = planFixture("budget-lead");
  try {
    // A delegate that has ended, whose item is still to be handed back: the Stop would wait for that for as long as the core allows.
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted." }));
    const state = f.state();
    // A spawn Codex rejected long ago: the Stop drops it, and that must be saved even when the rest does not finish.
    state.calls = [{ agentPath: "/root/old", text: "", at: Date.now() - 10 * 60_000 }];
    writeFileSync(path.join(f.root, "session", "budget-lead.json"), JSON.stringify(state));
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 4_000, ["meta", "comment", "close", "claim", "assign", "unassign"]) };
    const started = Date.now();
    const result = hook(f.root, env, { ...E.stop({ last_assistant_message: "Done for now." }), session_id: "budget-lead", cwd: f.root });
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.status).toBe(0);
    expect(f.state().calls).toEqual([]);
    expect(f.record("child-a")).toMatchObject({ exited: "ended" });
  } finally { f.close(); }
});

test("a hook whose Kata hangs ends inside the time budget, says so, and leaves no lock behind", { timeout: 90000 }, () => {
  const f = planFixture("hung-lead");
  try {
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 25_000) };
    const started = Date.now();
    const result = hook(f.root, env, { ...E.spawnPre({ tool_use_id: "call-h", tool_input: { task_name: "demo_ab12", message: "gAAAAA…" } }), session_id: "hung-lead", cwd: f.root });
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("ran out of time");
    expect(existsSync(`${path.join(f.root, "session", "hung-lead.json")}.lock`)).toBe(false);
  } finally { f.close(); }
});

test("an accepted update_plan keeps the plan it saw in the state even when Kata is too slow to finish", { timeout: 60000 }, () => {
  const f = planFixture("slow-plan-lead");
  try {
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 6_000) };
    const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
    const started = Date.now();
    const result = hook(f.root, env, { ...E.planPost({ tool_input: { plan } }), session_id: "slow-plan-lead", cwd: f.root });
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.status).toBe(0);
    expect(f.state().plans[0].tasks.map((task: any) => task.content)).toEqual(["Count the files", "Write the docs"]);
  } finally { f.close(); }
});

test("a spawn made just before a Stop still binds its child, and one made long before does not", { timeout: 30000 }, () => {
  const f = planFixture("calls-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.run(E.stop({ last_assistant_message: "Done for now." }));
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/demo_ab12" })]);
    f.start("child-a", "/root/demo_ab12");
    expect(f.record("child-a")).toMatchObject({ planRef: "demo#ab12" });
    f.spawn("call-b", "demo_cd34");
    const state = f.state();
    state.calls[0].at = Date.now() - 5 * 60_000;
    writeFileSync(path.join(f.root, "session", "calls-lead.json"), JSON.stringify(state));
    f.run(E.stop({ last_assistant_message: "Done again." }));
    expect(f.state().calls).toEqual([]);
  } finally { f.close(); }
});

// A lock held by a live process (this one) for `ms`, then removed by a process of its own, since the hook runs while this test waits.
function holdLock(file: string, ms: number, owner = `${process.pid}:${Date.now()}:test`) {
  const lock = `${file}.lock`;
  mkdirSync(lock, { recursive: true });
  writeFileSync(path.join(lock, "owner"), owner);
  if (ms > 0) spawn("sh", ["-c", `sleep ${ms / 1000}; rm -rf '${lock}'`], { stdio: "ignore", detached: true }).unref();
  return lock;
}

test("a hook waits for the session lock as long as its budget allows, and says what it skipped when it cannot", { timeout: 60000 }, () => {
  const f = planFixture("busy-lead");
  try {
    const file = path.join(f.root, "session", "busy-lead.json");
    // Held for longer than a 5 s wait, released inside the budget: the hook runs.
    holdLock(file, 5_400);
    const waited = hook(f.root, f.env, { ...E.bashPost({ tool_input: { command: "true" }, tool_response: "" }), session_id: "busy-lead", cwd: f.root });
    expect(waited.status).toBe(0);
    expect(waited.stderr).not.toContain("skipped");
    expect(existsSync(`${file}.lock`)).toBe(false);
    // Held for good by a live process: it gives up with one line naming what it skipped.
    holdLock(file, 0);
    const skipped = hook(f.root, f.env, { ...E.bashPost({ tool_input: { command: "true" }, tool_response: "" }), session_id: "busy-lead", cwd: f.root });
    expect(skipped.status).toBe(0);
    expect(skipped.stderr.trim().split("\n")).toEqual([expect.stringMatching(/^kata-codex: skipped the PostToolUse hook for Bash: another hook kept the session state locked/)]);
  } finally { f.close(); }
});

test("a lock whose owner is gone, or that is older than any hook runs, is reaped; a young live one is not", async () => {
  const f = planFixture("reap-lead");
  try {
    const data = process.env.PLUGIN_DATA;
    process.env.PLUGIN_DATA = f.root;
    const file = fileOf("reap-lead");
    try {
      // The owner's process id is long gone.
      holdLock(file, 0, "2147483646:" + Date.now() + ":dead");
      expect(await acquire("reap-lead", 1_000)).toBeTruthy();
      await releaseFile("reap-lead", readFileSync(path.join(lockOf("reap-lead"), "owner"), "utf8"));
      expect(existsSync(lockOf("reap-lead"))).toBe(false);
      // A live process id that was reused: only the lock's age says it is stale.
      holdLock(file, 0, `${process.pid}:${Date.now() - 60_000}:reused`);
      expect(await acquire("reap-lead", 1_000)).toBeTruthy();
      rmSync(lockOf("reap-lead"), { recursive: true, force: true });
      // A young lock of a live process keeps its place.
      holdLock(file, 0);
      await expect(acquire("reap-lead", 200)).rejects.toThrow("Timed out acquiring Codex state lock");
      expect(readFileSync(path.join(lockOf("reap-lead"), "owner"), "utf8")).toContain(`${process.pid}:`);
    } finally { if (data === undefined) delete process.env.PLUGIN_DATA; else process.env.PLUGIN_DATA = data; }
  } finally { f.close(); }
});

test("a lock is never visible without its owner, and holders under contention never overlap", async () => {
  const f = planFixture("atomic-lead");
  const data = process.env.PLUGIN_DATA;
  process.env.PLUGIN_DATA = f.root;
  try {
    const counter = path.join(f.root, "counter");
    writeFileSync(counter, "0");
    let ownerless = 0, running = true;
    const watch = (async () => { while (running) { const lock = lockOf("atomic-lead"); if (existsSync(lock) && !existsSync(path.join(lock, "owner"))) ownerless++; await new Promise(resolve => setTimeout(resolve, 0)); } })();
    await Promise.all(Array.from({ length: 12 }, async () => {
      const token = await acquire("atomic-lead", 20_000);
      const seen = Number(readFileSync(counter, "utf8"));
      await new Promise(resolve => setTimeout(resolve, 5));
      writeFileSync(counter, String(seen + 1));
      await releaseFile("atomic-lead", token);
    }));
    running = false;
    await watch;
    expect(Number(readFileSync(counter, "utf8"))).toBe(12);
    expect(ownerless).toBe(0);
    expect(readdirSync(path.join(f.root, "session")).filter(name => /lock|\.new$|reaped|released/.test(name))).toEqual([]);
  } finally { if (data === undefined) delete process.env.PLUGIN_DATA; else process.env.PLUGIN_DATA = data; f.close(); }
});

test.skipIf(process.getuid?.() === 0)("a lock that cannot be made for a real reason fails at once with that reason, not as a timeout", { timeout: 30000 }, () => {
  const f = planFixture("denied-lead");
  try {
    const dir = path.join(f.root, "session");
    chmodSync(dir, 0o500);
    const started = Date.now();
    const result = hook(f.root, f.env, { ...E.bashPost({ tool_input: { command: "true" }, tool_response: "" }), session_id: "denied-lead", cwd: f.root });
    chmodSync(dir, 0o700);
    // The reason is what proves it failed at once (stderr below); the time only rules out a wait for the lock's budget.
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.stderr).toContain("EACCES");
    expect(result.stderr).not.toContain("Timed out");
  } finally { chmodSync(path.join(f.root, "session"), 0o700); f.close(); }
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

test.skipIf(process.getuid?.() === 0)("a saved state that cannot be read is an error, never an empty session that overwrites it", { timeout: 30000 }, () => {
  const f = planFixture("unreadable-lead");
  try {
    const file = path.join(f.root, "session", "unreadable-lead.json");
    const before = readFileSync(file, "utf8");
    chmodSync(file, 0o000);
    const result = f.run(E.prompt({ prompt: "Continue" }));
    chmodSync(file, 0o600);
    expect(result.stderr).toContain("EACCES");
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally { f.close(); }
});

// A launcher run: `args` after the script, stdin left open (a hook's stdin is closed; a status run's may never be).
function runSh(args: string[], env: Record<string, string>, stdin: "close" | "open", ms = 8_000): Promise<{ code: number | null; stdout: string; hung: boolean }> {
  return new Promise(resolve => {
    const child = spawn("sh", [path.resolve(import.meta.dir, "../../plugins/codex/src/run.sh"), ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ code: null, stdout, hung: true }); }, ms);
    child.on("exit", code => { clearTimeout(timer); resolve({ code, stdout, hung: false }); });
    if (stdin === "close") child.stdin.end();
  });
}

test("the launcher's status run without Bun prints the Bun message and exits though its stdin never closes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-status-sh-"));
  try {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    for (const tool of ["sh", "sed", "cat", "dirname"]) symlinkSync(Bun.which(tool)!, path.join(bin, tool));
    const result = await runSh(["status"], { PATH: bin, HOME: path.join(dir, "home") }, "open");
    expect(result.hung).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("kata-codex needs Bun 1.4 or later (not found)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a subagent's Kata MCP write is refused when the hook cannot judge it, and the lead's call is not", { timeout: 30000 }, () => {
  const f = planFixture("closed-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // The saved state cannot be read, so the hook fails.
    if (process.getuid?.() !== 0) {
      const file = path.join(f.root, "session", "closed-lead.json");
      chmodSync(file, 0o000);
      try {
        for (const verb of ["create", "comment", "notify", "close", "claim"]) {
          const denied = JSON.parse(f.run(mcpCall(`mcp__kata__kata_${verb}`, { ref: "demo#ab12" }, { agent_id: "child-a" })).stdout).hookSpecificOutput;
          expect(denied, verb).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Kata hook unavailable") });
        }
        expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
        expect(f.run(mcpCall("mcp__kata__kata_search", { query: "x" }, { agent_id: "child-a" })).stdout).toBe("");
      } finally { chmodSync(file, 0o600); }
    }
    // The launcher without Bun is the same hook failing before it starts.
    const dir = path.join(f.root, "nobun");
    mkdirSync(path.join(dir, "bin"), { recursive: true });
    for (const tool of ["sh", "sed", "cat", "dirname"]) symlinkSync(Bun.which(tool)!, path.join(dir, "bin", tool));
    const launch = (event: Record<string, unknown>) => spawnSync(path.join(dir, "bin", "sh"), [path.resolve(import.meta.dir, "../../plugins/codex/src/run.sh"), "hook"], { input: JSON.stringify(event), encoding: "utf8", env: { PATH: path.join(dir, "bin"), HOME: path.join(dir, "home") } }).stdout;
    if (noFallbackBun) {
      expect(JSON.parse(launch(mcpCall("mcp__kata__kata_comment", COMMENT, { agent_id: "child-a" }))).hookSpecificOutput.permissionDecision).toBe("deny");
      expect(launch(mcpCall("mcp__kata__kata_comment", COMMENT))).toBe("");
    }
  } finally { f.close(); }
});

test("a spawn made while Kata cannot give the plan makes no item of its own", { timeout: 30000 }, () => {
  const f = planFixture("blind-lead");
  try {
    f.spawn("call-0", "reader_zero");
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/reader_zero", text: "Kata task: reader_zero" })]);
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.spawn("call-b", "reader_blind").status).toBe(0);
    expect(f.state().calls.find((call: any) => call.agentPath === "/root/reader_blind")).toMatchObject({ text: "" });
  } finally { f.close(); }
});

test("the Stop reminder counts the session's reminders since the user's last prompt, whatever progress lies between them", { timeout: 40000 }, () => {
  const f = planFixture("count-lead");
  try {
    const stop = () => JSON.parse(f.run(E.stop({ last_assistant_message: "Done for now." })).stdout).reason as string;
    expect(stop()).toContain("(reminder 1/3)");
    // The model carries on: a tool result is progress, and the next Stop is reminded again as the second.
    f.run(E.bashPost({ tool_input: { command: "true" }, tool_response: "" }));
    expect(stop()).toContain("(reminder 2/3)");
    // A new prompt of the user starts the count again.
    f.run(E.prompt({ prompt: "Continue" }));
    expect(stop()).toContain("(reminder 1/3)");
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

test("a delegate's Kata MCP notify goes under its teammate and its close is left alone; a failed or text-only reply teaches and adopts nothing", { timeout: 40000 }, () => {
  const f = planFixture("mcp-more-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.record("child-a").teammate;
    const notify = { ref: "demo#ab12", message: "Ready.", to: "codex-builder/lead" };
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_notify", notify, { agent_id: "child-a" })).stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...notify, teammate } });
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    const create = { title: "New", idempotency_key: "k-9" };
    const post = (tool: string, response: unknown, input: Record<string, unknown> = create) => f.run(E.bashPost({ tool_name: tool, tool_input: input, tool_response: response }));
    for (const response of [{ content: [{ type: "text", text: "created" }], isError: true }, "created", "Error: boom"]) {
      expect(post("mcp__kata__kata_create", response).status).toBe(0);
      expect(f.state().mcp?.kata ?? []).toEqual([]);
    }
    // A text reply is never a claim's structure: it binds nothing.
    expect(post("mcp__kata__kata_claim", "ERR claim not_found: issue not found", { ref: "demo#zz99" }).status).toBe(0);
    const bound = JSON.parse(readFileSync(path.join(f.root, "session", "mcp-more-lead.json"), "utf8")).entries.find((entry: any) => entry.customType === "io.kata.codex.parent")?.data;
    expect(bound?.parent).toBe("demo#par1");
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
  expect(f.state().delegates.find((record: any) => record.id === "dup-2")).toMatchObject({ state: "untracked" });
  expect(await f.issues("reader_dup")).toHaveLength(1);
});

test("a hook that runs out of time refuses a guarded tool it could not judge, and not one it does not guard", { timeout: 120000 }, () => {
  const f = planFixture("late-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const file = path.join(f.root, "session", "late-lead.json");
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 25_000) };
    // The lock is free only near the end of the hook's wait for it, and Kata then takes the rest of the budget: the hook is cut off before it decided.
    const late = (event: Record<string, unknown>) => { holdLock(file, 6_200); return hook(f.root, env, { ...event, session_id: "late-lead", cwd: f.root }); };
    const decisions = [
      late(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } })),
      late(E.planPre({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } })),
    ].map(result => JSON.parse(result.stdout).hookSpecificOutput);
    for (const output of decisions) expect(output).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("ran out of time") });
    // A tool the hook does not guard (the lead's MCP read) is let through.
    expect(late(mcpCall("mcp__kata__kata_search", { query: "x" })).stdout).toBe("");
  } finally { f.close(); }
});

test("a text reply from a Kata MCP tool does not make its server foreign, so a later delegate write still gets its teammate", { timeout: 40000 }, () => {
  const f = planFixture("text-reply-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const create = { title: "New", idempotency_key: "k-5" };
    for (const tool of ["mcp__kata__kata_create", "mcp__kata__kata_comment"]) f.run(E.bashPost({ tool_name: tool, tool_input: tool.endsWith("create") ? create : COMMENT, tool_response: "ERR unavailable: try again" }));
    expect(f.state().mcp?.foreign ?? []).toEqual([]);
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_create", create, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.record("child-a").teammate);
    // A refusal in plain text that says `teammate` is not a property still shows another server's tool.
    f.run(E.bashPost({ tool_name: "mcp__other__kata_create", tool_input: create, tool_response: "Error: unexpected additional property teammate" }));
    expect(f.state().mcp?.foreign).toEqual(["mcp__other__"]);
    expect(f.run(mcpCall("mcp__other__kata_create", create, { agent_id: "child-a" })).stdout).toBe("");
  } finally { f.close(); }
});

test("a lead's claim whose Kata is slow still lets the hook process end inside the budget", { timeout: 60000 }, () => {
  const f = planFixture("exit-lead");
  try {
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 30_000) };
    const call = { tool_use_id: "exec-claim", tool_input: { command: "kata claim demo#par1" } };
    const started = Date.now();
    const result = hook(f.root, env, { ...E.bashPost({ ...call, tool_response: "OK claim ok\n" }), session_id: "exit-lead", cwd: f.root });
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.status).toBe(0);
    expect(existsSync(`${path.join(f.root, "session", "exit-lead.json")}.lock`)).toBe(false);
  } finally { f.close(); }
});

test("a reaper that moved away a lock it had not judged puts it back", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kata-codex-evict-"));
  try {
    const lock = path.join(dir, "s.json.lock");
    mkdirSync(lock);
    writeFileSync(path.join(lock, "owner"), `${process.pid}:${Date.now()}:live`);
    await evict(lock, "999:1:stale-judged-earlier");
    expect(readFileSync(path.join(lock, "owner"), "utf8")).toContain(":live");
    expect(readdirSync(dir)).toEqual(["s.json.lock"]);
    // The lock it did judge is removed.
    await evict(lock, readFileSync(path.join(lock, "owner"), "utf8"));
    expect(readdirSync(dir)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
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

test("the user's project trust is read by exact path from the table, dotted and inline spellings, and a later entry replaces an earlier one", () => {
  expect(projectTrust('[projects."/a b"]\ntrust_level = "trusted"\n[projects.\'/c\']\ntrust_level = "untrusted"\n')).toEqual(new Map([["/a b", "trusted"], ["/c", "untrusted"]]));
  expect(projectTrust('[projects]\n"/d" = { trust_level = "trusted" }\n"/e".trust_level = "trusted"\n')).toEqual(new Map([["/d", "trusted"], ["/e", "trusted"]]));
  expect(projectTrust('projects."/f".trust_level = "trusted"\n[other]\ntrust_level = "trusted"\n')).toEqual(new Map([["/f", "trusted"]]));
  expect(projectTrust('[projects."/g"]\ntrust_level = "trusted"\ntrust_level = "untrusted"\n')).toEqual(new Map([["/g", "untrusted"]]));
  expect(projectTrust("")).toEqual(new Map());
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
    const rootLayer = layer(app, off), subLayer = layer(sub, on);
    writeFileSync(user, trusting(sub));
    expect(await updatePlanEnabled(env, sub)).toEqual({ enabled: "yes", file: subLayer });
    writeFileSync(user, trusting(sub, `[projects."${app}"]\ntrust_level = "untrusted"\n`));
    expect((await updatePlanEnabled(env, sub)).file).toBe(subLayer);
    expect(rootLayer).toBeTruthy();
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
    writeFileSync(user, trusting(main));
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
    writeFileSync(user, trusting(apart));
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
    writeFileSync(user, trusting(viaLink));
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
    writeFileSync(user, trusting(main));
    expect((await updatePlanEnabled(env, linked)).enabled).toBe("no");
    // A checkout that only claims to be a worktree of it is not.
    const fake = path.join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(path.join(fake, ".git"), `gitdir: ${path.join(main, ".git")}\n`);
    layer(fake, on);
    expect((await updatePlanEnabled(env, fake)).enabled).toBe("no");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a guarded tool is refused at the deadline when the hook's own work stalls on the state file", { timeout: 60000 }, () => {
  const f = planFixture("stall-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // A named pipe nobody writes to: reading the session's state never returns.
    const file = path.join(f.root, "session", "stall-lead.json");
    const saved = readFileSync(file, "utf8");
    rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const started = Date.now();
    const result = hook(f.root, f.env, { ...E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), session_id: "stall-lead", cwd: f.root });
    expect(Date.now() - started).toBeLessThan(HOOK_WALL_MS);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("ran out of time") });
    // An event that guards nothing prints nothing.
    const quiet = hook(f.root, f.env, { ...E.stop({ last_assistant_message: "Done." }), session_id: "stall-lead", cwd: f.root });
    expect(quiet.stdout).toBe("");
    expect(existsSync(`${file}.lock`)).toBe(false);
    rmSync(file);
    writeFileSync(file, saved);
  } finally { f.close(); }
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

test("a state write is dropped once another hook holds the lock, and lands while this hook still does", async () => {
  const f = planFixture("token-lead");
  const data = process.env.PLUGIN_DATA;
  process.env.PLUGIN_DATA = f.root;
  try {
    const state = (marker: string) => ({ entries: [], plans: [], delegates: [], calls: [], told: { lead: { rules: marker } } });
    const token = await acquire("token-lead", 1_000);
    await saveState("token-lead", state("mine") as any, token);
    expect(JSON.parse(readFileSync(fileOf("token-lead"), "utf8")).told.lead.rules).toBe("mine");
    // Another hook took the lock (this one's was reaped): this hook's later write must not land.
    writeFileSync(path.join(lockOf("token-lead"), "owner"), `${process.pid}:${Date.now()}:another`);
    await saveState("token-lead", state("stale") as any, token);
    expect(JSON.parse(readFileSync(fileOf("token-lead"), "utf8")).told.lead.rules).toBe("mine");
    expect(readdirSync(path.join(f.root, "session")).filter(name => name.endsWith(".tmp"))).toEqual([]);
  } finally { if (data === undefined) delete process.env.PLUGIN_DATA; else process.env.PLUGIN_DATA = data; f.close(); }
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

test("what a prompt would send stays due until its mark is applied, and an empty plan clears once", () => {
  const state: any = { entries: [], plans: [], delegates: [], calls: [] };
  const rules = pendingChange(state, "lead", "rules", "the rules"), plan = pendingPlan(state, "lead", "Current plan\n[ ] A (demo#ab12)");
  expect([rules.text, plan.text]).toEqual(["the rules", "Current plan\n[ ] A (demo#ab12)"]);
  // A hook cut off before it marked: a second look finds all of it still due.
  expect(pendingChange(state, "lead", "rules", "the rules").text).toBe("the rules");
  expect(pendingPlan(state, "lead", "Current plan\n[ ] A (demo#ab12)").text).toContain("demo#ab12");
  rules.mark();
  plan.mark();
  expect(pendingChange(state, "lead", "rules", "the rules").text).toBe("");
  expect(pendingPlan(state, "lead", "Current plan\n[ ] A (demo#ab12)").text).toBe("");
  // A known empty plan clears what the model holds, once.
  expect(pendingPlan(state, "lead", "").text).toContain("has been cleared");
});

test("a reset SessionStart that is cut off still leaves the rules and plan due for the next prompt", { timeout: 90000 }, () => {
  const f = planFixture("reset-cut-lead");
  try {
    expect(contextOf(f.run(E.start()).stdout)).toContain("update_plan list is mirrored");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    // The resume's hook gets the lock only near its deadline, and Kata then takes the rest: it is cut off before it can send anything.
    const file = path.join(f.root, "session", "reset-cut-lead.json");
    holdLock(file, 6_200);
    const env = { ...f.env, KATA_CODEX_EXECUTABLE: slowKata(f.root, path.join(f.root, "kata"), 25_000) };
    const cut = hook(f.root, env, { ...E.resume(), session_id: "reset-cut-lead", cwd: f.root });
    expect(cut.stderr).toContain("ran out of time");
    const next = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
    expect(next).toContain("update_plan list is mirrored");
    expect(next).toContain("Count the files (demo#ab12)");
  } finally { f.close(); }
});
