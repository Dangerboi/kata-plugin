import { expect, test } from "bun:test";
import { realKata } from "./kata-fixture";
import { assistantMessage, codexSpawnText, inboxIntervalMs } from "../plugins/codex/scripts/codex-runtime";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

// Payload shapes below are the ones Codex 0.174.0 sends (the capture linked from PR #204's review):
// the spawn tool is `collaborationspawn_agent` with input `{task_name, message}` and result `{"task_name":"/root/<name>"}`;
// SubagentStart carries `agent_id`, `agent_type` and the child's own `transcript_path`, whose first line holds `agent_path`;
// SubagentStop carries `agent_id`, `agent_type`, `agent_transcript_path` and `last_assistant_message`.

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
    const result = hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "kata list" },
    });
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
  const run = (event: Record<string, unknown>) => { const result = hook(root, env, { ...lead, ...event }); expect(result.status).toBe(0); return result.stdout; };
  const bash = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "true" }, tool_response: "" };
  const plan = { hook_event_name: "PostToolUse", tool_name: "update_plan", tool_input: { plan: [] }, tool_response: "Plan updated" };
  const stop = { hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done." };
  try {
    setRequest("First request");
    const context = JSON.parse(run({ hook_event_name: "UserPromptSubmit", prompt: "Continue" })).hookSpecificOutput.additionalContext;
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
    const prompt = { hook_event_name: "UserPromptSubmit", prompt: "Continue" };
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
    const prompt = { hook_event_name: "UserPromptSubmit", prompt: "Continue" };
    const bash = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "true" }, tool_response: "" };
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
    expect(f.run({ hook_event_name: "UserPromptSubmit", prompt: "Continue" }).stdout).toContain("Pending request");
    writeFileSync(request, JSON.stringify({ kata_api_version: 1, requests: [] }));
    const due = () => { const state = f.state(); state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000; writeFileSync(path.join(f.root, "session", "question-inbox-lead.json"), JSON.stringify(state)); };
    due(); f.run({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Should I wait?" });
    due();
    const result = f.run({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "true" }, tool_response: "" });
    expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toContain("Kata inbox: empty now; the earlier requests need no action.");
  } finally { f.close(); }
});

test("Codex preserves the delivered inbox when a due poll fails to read it", () => {
  const f = planFixture("failed-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Pending request" }] }));
    expect(f.run({ hook_event_name: "UserPromptSubmit", prompt: "Continue" }).stdout).toContain("Pending request");
    const state = f.state();
    const delivered = state.inboxes.lead.delivered;
    state.inboxes.lead.polledAt = Date.now() - inboxIntervalMs() - 1000;
    writeFileSync(path.join(f.root, "session", "failed-inbox-lead.json"), JSON.stringify(state));
    writeFileSync(path.join(f.root, "fail-inbox"), "");
    const result = f.run({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "true" }, tool_response: "" });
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
  const run = (event: Record<string, unknown>) => { const result = hook(root, env, { ...lead, ...event }); expect(result.status).toBe(0); return result.stdout; };
  const bash = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "true" }, tool_response: "" };
  try {
    run({ hook_event_name: "SubagentStart", agent_id: "child" });
    const file = path.join(root, "session", "recipients-lead.json");
    const initial = JSON.parse(readFileSync(file, "utf8"));
    initial.inboxes.child.polledAt = Date.now() - inboxIntervalMs() - 1000;
    writeFileSync(file, JSON.stringify(initial));
    setRequest("Lead request");
    expect(run({ hook_event_name: "UserPromptSubmit" })).toContain("Lead request");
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
    const prompt = hook(root, env, { ...lead, hook_event_name: "UserPromptSubmit" });
    expect(prompt.status).toBe(0);
    expect(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext).toContain("Derived inbox request");
    const shell = hook(root, env, { ...lead, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "kata inbox" } });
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
    const result = hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Add File: note.txt\n+demo#abc1\n*** End Patch" } });
    expect(result.status).toBe(0);
    expect(result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : {}).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#abc1") });
  } finally { fixture.close(); }
});

function hook(root: string, env: NodeJS.ProcessEnv, event: Record<string, unknown>) {
  return spawnSync("bun", ["plugins/codex/scripts/hook.ts"], {
    cwd: path.resolve(import.meta.dir, ".."), input: JSON.stringify(event), encoding: "utf8", env,
  });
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
  const run = (event: Record<string, unknown>) => hook(root, env, { ...lead, ...event });
  const spawn = (id: string, taskName: string) => run({ hook_event_name: "PreToolUse", tool_name: "collaborationspawn_agent", tool_use_id: id, tool_input: { task_name: taskName, message: "gAAAAA…" } });
  // The child's rollout, first line as Codex writes it, and its SubagentStart.
  const start = (agentId: string, agentPath?: string) => {
    const transcript = path.join(root, `rollout-${agentId}.jsonl`);
    if (agentPath) writeFileSync(transcript, `${JSON.stringify({ type: "session_meta", payload: { id: agentId, source: { subagent: { thread_spawn: { agent_path: agentPath, agent_nickname: "Heisenberg" } } } } })}\n`);
    return run({ hook_event_name: "SubagentStart", transcript_path: transcript, agent_id: agentId, agent_type: "default" });
  };
  const state = () => JSON.parse(readFileSync(path.join(root, "session", `${session}.json`), "utf8"));
  const record = (agentId: string) => state().delegates.find((r: any) => r.id === agentId);
  return { root, env, run, spawn, start, state, record, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("Codex binds two same-type children by rollout agent_path and records their exit", { timeout: 20000 }, () => {
  const f = planFixture("bind-lead");
  try {
    // The lead is told how to name an item in task_name.
    expect(JSON.parse(f.run({ hook_event_name: "SessionStart", source: "startup" }).stdout).hookSpecificOutput.additionalContext).toContain("`kata_plugin_ab12`");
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
    const rewrite = f.run({ hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "child-a", agent_type: "default", tool_use_id: "exec-1", tool_input: { command: "kata list" } });
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.record("child-a").teammate}'`);
    expect(f.record("child-b")).toMatchObject({ planRef: "demo#cd34", leadSessionId: "bind-lead" });
    expect(f.state().calls).toEqual([]);

    const stop = f.run({ hook_event_name: "SubagentStop", transcript_path: "/tmp/lead.jsonl", agent_transcript_path: "/tmp/child-a.jsonl", stop_hook_active: false, agent_id: "child-a", agent_type: "default", last_assistant_message: "Counted 3 files." });
    expect(stop.status).toBe(0);
    expect(f.record("child-a")).toMatchObject({ exited: "ended" });
  } finally { f.close(); }
});

test("Codex leaves a child untracked when its rollout can't be read or its task_name names no plan item", { timeout: 20000 }, () => {
  const f = planFixture("untracked-lead");
  try {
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
    const rewrite = f.run({ hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "child-a", agent_type: "default", tool_use_id: "exec-1", tool_input: { command: "kata list" } });
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain("--teammate");
  } finally { f.close(); }
});

test("Codex preserves an untracked child notice across a later spawn and plan update", { timeout: 20000 }, () => {
  const f = planFixture("owed-lead");
  try {
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    expect(f.record("child-a")).toMatchObject({ state: "untracked" });
    // Model a persisted untold notice: an unmatched Codex task_name supplies no task text.
    const state = f.state();
    state.delegates.find((r: any) => r.id === "child-a").unnamed = {};
    writeFileSync(path.join(f.root, "session", "owed-lead.json"), JSON.stringify(state));
    expect(f.run({ hook_event_name: "SubagentStop", agent_id: "child-a", agent_type: "default", agent_transcript_path: "/tmp/child-a.jsonl", last_assistant_message: "" }).status).toBe(0);
    expect(f.spawn("call-b", "demo_cd34").status).toBe(0);
    const post = f.run({ hook_event_name: "PostToolUse", tool_name: "update_plan", tool_use_id: "plan-1", tool_input: { plan: [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }] }, tool_response: "Plan updated" });
    expect(post.status).toBe(0);
    expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain("child-a ran untracked");
  } finally { f.close(); }
});

test("Codex lets a spawn Codex rejected be retried, and refuses an item a started child holds", { timeout: 20000 }, () => {
  const f = planFixture("retry-lead");
  try {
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
    f.run({ hook_event_name: "PreToolUse", tool_name: "collaborationspawn_agent", agent_id: "child-b", agent_type: "default", tool_use_id: "call-d", tool_input: { task_name: "demo_cd34", message: "gAAAAA…" } });
    expect(f.state().calls).toEqual([expect.objectContaining({ agentPath: "/root/Demo_ab12" })]);
  } finally { f.close(); }
});

test("Codex includes a due inbox change in a blocking Stop reason", { timeout: 20000 }, () => {
  const f = planFixture("stop-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Due Stop request" }] }));
    const stop = f.run({ hook_event_name: "Stop", transcript_path: "/tmp/lead.jsonl", stop_hook_active: false, last_assistant_message: "Done for now." });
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
    const question = f.run({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Should I wait?" });
    expect(question.status).toBe(0);
    expect(question.stdout).toBe("");
    const stop = () => f.run({ hook_event_name: "Stop", transcript_path: "/tmp/lead.jsonl", stop_hook_active: false, last_assistant_message: "Done for now." });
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
    const start = JSON.parse(f.run({ hook_event_name: "SessionStart", source: "startup" }).stdout).hookSpecificOutput.additionalContext;
    const stop = JSON.parse(f.run({ hook_event_name: "Stop", transcript_path: "/tmp/lead.jsonl", stop_hook_active: false, last_assistant_message: "Done for now." }).stdout).reason;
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
    run({ hook_event_name: "SessionStart", source: "startup" });
    const call = { tool_name: "Bash", tool_use_id: "exec-1", tool_input: { command: "kata claim demo#zz99" } };
    run({ hook_event_name: "PreToolUse", ...call });
    // Codex's result is the output text alone (the capture's failed `ls`), with no exit code.
    expect(run({ hook_event_name: "PostToolUse", ...call, tool_response: "error: issue demo#zz99 not found\n" }).status).toBe(0);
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
  const run = (event: Record<string, unknown>) => hook(root, env, { ...lead, ...event });
  const plan = [{ step: "Count the files", status: "in_progress" }, { step: "Write the docs", status: "pending" }];
  const payload = { tool_name: "update_plan", tool_input: { plan }, tool_use_id: "exec-1" };
  expect(run({ ...payload, hook_event_name: "PreToolUse" }).stdout).toBe("");
  expect(JSON.parse(readFileSync(path.join(data, "session", "real-codex.json"), "utf8")).plans).toEqual([]);
  const post = run({ ...payload, hook_event_name: "PostToolUse", tool_response: "Plan updated" });
  expect(post.status).toBe(0);
  const state = JSON.parse(readFileSync(path.join(data, "session", "real-codex.json"), "utf8"));
  expect(state.plans[0].tasks).toHaveLength(2);
  const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext;
  const ref = JSON.parse(context.split("Current Kata plan:\n")[1]).phases[0].tasks[0].ref;
  expect(ref).toContain("codextest#");
  const taskName = ref.replace(/[^a-z0-9]/g, "_");
  run({ hook_event_name: "PreToolUse", tool_name: "collaborationspawn_agent", tool_use_id: "call-1", tool_input: { task_name: taskName, message: "gAAAAA…" } });
  const transcript = path.join(root, "rollout.jsonl");
  writeFileSync(transcript, JSON.stringify({ payload: { source: { subagent: { thread_spawn: { agent_path: `/root/${taskName}` } } } } }) + "\n");
  const child = run({ hook_event_name: "SubagentStart", transcript_path: transcript, agent_id: "child-real", agent_type: "default" });
  expect(JSON.parse(child.stdout).hookSpecificOutput.additionalContext).toContain(ref);
});

test("Codex validates plan inputs and refusal wording", { timeout: 20000 }, () => {
  const f = planFixture("validation-lead");
  try {
    const pre = (plan: unknown) => f.run({ hook_event_name: "PreToolUse", tool_name: "update_plan", tool_use_id: "plan-1", tool_input: { plan } });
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
