import { afterAll, expect, test } from "bun:test";
import { realKata } from "./kata-fixture";
import { kataMcp } from "./mcp-fixture";
import { SESSION_KEEP_DAYS } from "../plugins/codex/scripts/codex-runtime";
import { scanUpdatePlan, updatePlanEnabled } from "../plugins/codex/scripts/codex-config";
import { MCP_TOOL_PATTERN } from "../core/mcp";
import { assistantMessage, changed, codexSpawnText, inboxIntervalMs, PLAN_UPDATED, planChange } from "../plugins/codex/scripts/codex-runtime";
import { fixturePath, payload, rolloutLine, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

// Every Codex payload comes from tests/fixtures/codex/0.174.0 (recorded from a live Codex), overriding only what names the test's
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
  SubagentStart: "subagent-start.command.output.schema.json", SubagentStop: "subagent-stop.command.output.schema.json", Stop: "stop.command.output.schema.json",
};

// Every output the hook prints must be one Codex accepts for that event.
function hook(root: string, env: NodeJS.ProcessEnv, event: Record<string, unknown>) {
  const result = spawnSync("sh", ["plugins/codex/scripts/run.sh", "hook"], {
    cwd: path.resolve(import.meta.dir, ".."), input: JSON.stringify(event), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...env },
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
  for (const [fixture, schema] of FIXTURE_INPUT) expect(validate(schemaOf(schema), payload(fixture)), fixture).toEqual([]);
  const rollout = JSON.parse(readFileSync(fixturePath("child-rollout.jsonl"), "utf8").split("\n")[0]!);
  expect(rollout.payload.source.subagent.thread_spawn.agent_path).toBe("/root/codextest_ad5n");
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
    const result = spawnSync(path.join(bin, "sh"), [path.resolve(import.meta.dir, "../plugins/codex/scripts/run.sh"), "hook"], {
      input: JSON.stringify(event), encoding: "utf8", env: { PATH: bin, HOME: path.join(dir, "home") },
    });
    return { status: result.status, stdout: result.stdout };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A dev machine that keeps Bun in one of the launcher's fixed fallback folders always has a Bun to find.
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
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toBe("no");
    mkdirSync(path.join(dir, "config.toml"));
    expect(await updatePlanEnabled({ CODEX_HOME: dir })).toBe("unknown");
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
  const status = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => spawnSync("sh", ["plugins/codex/scripts/run.sh", "status", ...args], { cwd: path.resolve(import.meta.dir, ".."), encoding: "utf8", env: { ...env, ...extra } }).stdout;
  return { root, home, data, env, status, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("status prints one row per check with the fix beside each failing one", () => {
  const f = statusFixture({ version: "0.23.0", contract: false, attention: false, config: "[features]\nx = 1\n" });
  try {
    const out = f.status();
    expect(out).toContain("kata-codex 0.1.0");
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
    writeFileSync(file, saved(path.resolve(import.meta.dir, ".."), true, [{ message: "Kata is unreachable.", at: 1 }, { message: "Said already.", at: 2, delivered: true }]));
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
  expect(changed(state, "lead", "rules", "rules")).toBe("rules");
  expect(changed(state, "lead", "rules", "rules")).toBe("");
  expect(changed(state, "child", "rules", "rules")).toBe("rules");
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
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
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
  const docs = readFileSync(path.resolve(import.meta.dir, "../docs/reference/codex.md"), "utf8");
  const root = path.resolve(import.meta.dir, "../plugins/codex");
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const names = new Set<string>();
  for (const file of ["scripts/hook.ts", "scripts/codex-runtime.ts", "scripts/codex-config.ts", "scripts/status.ts", "scripts/run.sh"]) {
    for (const match of read(file).matchAll(/process\.env\.([A-Z][A-Z_]+)|env\.([A-Z][A-Z_]+)|\$\{?(BUN_INSTALL)\b/g)) names.add(match[1] ?? match[2] ?? match[3]!);
  }
  for (const match of read("core/kata-core.ts").matchAll(/setting\("(KATA_[A-Z_]+)"\)/g)) names.add(match[1]!);
  for (const name of ["HOME", "PATH"]) names.delete(name);
  expect(docs).not.toContain("/path/to");
  expect(names.size).toBeGreaterThan(8);
  for (const name of names) expect(docs, name).toContain(`\`${name}\``);
});
