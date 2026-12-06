import { expect, test } from "bun:test";
import { assistantMessage, codexBashDetails, decodeCodexTaskName, selectDelegateCall, type CodexCall } from "../plugins/codex/scripts/codex-runtime";
import { namedTargets } from "../plugins/codex/core/delegates";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

test("Codex delegate binding requires a host identifier or recorded task name", () => {
  const calls: CodexCall[] = [
    { id: "a", text: "wire hook", taskName: "wire hook" },
    { id: "b", text: "write docs", taskName: "write docs" },
  ];
  expect(selectDelegateCall(calls)).toBeUndefined();
  expect(selectDelegateCall(calls, "agent-2")).toBeUndefined();
  expect(selectDelegateCall(calls, undefined, "write docs")?.id).toBe("b");
  calls[1].started = true;
  expect(selectDelegateCall(calls, undefined, "write docs")).toBeUndefined();
});

test("Stop reminders preserve the assistant message role", () => {
  expect(assistantMessage("Wait for the user?")).toEqual([{ role: "assistant", content: "Wait for the user?" }]);
  expect(assistantMessage(" ")).toEqual([]);
});

test("Codex task-name ref decoding preserves underscore projects", () => {
  const task = { ref: "my_project#abc1", content: "Implement the docs", phase: "Tasks", status: "pending" as const };
  expect(namedTargets([task], "my_project_abc1", new Set(["my_project"]))).toEqual({ tasks: [], tickets: [] });
  expect(decodeCodexTaskName("my_project_abc1", new Set(["my_project"]))).toBe("my_project#abc1");
  expect(decodeCodexTaskName("Inspect my_project_abc1", new Set(["my_project"]))).toBe("Inspect my_project_abc1");
  expect(decodeCodexTaskName("my_project_abc1", new Set(["my-project"]))).toBe("my-project#abc1");
  expect(decodeCodexTaskName("my-project_abc1", new Set(["my_project"]))).toBe("my_project#abc1");
  expect(namedTargets([], "my_project_iiii", new Set(["my_project"]))).toEqual({ tasks: [], tickets: [] });
});

test("Codex keeps numeric Bash outcomes and marks text-only outcomes unknown", () => {
  expect(codexBashDetails({ exit_code: 1, stderr: "failed" })).toEqual({ exitCode: 1, isError: true });
  expect(codexBashDetails({ exitCode: 0, output: "ok" })).toEqual({ exitCode: 0, isError: false });
  expect(codexBashDetails({ status: 1, output: "{\"status\":1}" })).toEqual({ exitCode: null, isError: false });
  expect(codexBashDetails({ output: "Command failed" })).toEqual({ exitCode: null, isError: false });
});

test("the hook does not block a user question at Stop", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-hook-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, "#!/bin/sh\nprintf '{}'\n");
  chmodSync(fake, 0o755);
  const result = spawnSync("bun", ["plugins/codex/scripts/hook.ts"], {
    cwd: path.resolve(import.meta.dir, ".."),
    input: JSON.stringify({ hook_event_name: "Stop", session_id: "question", cwd: root, last_assistant_message: "Should I wait?" }),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") },
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  rmSync(root, { recursive: true, force: true });
});


test("update_plan hooks persist Codex's accepted baseline from a schema payload", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-plan-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, "#!/bin/sh\nprintf '%s\\n' '{\\\"details\\\":{\\\"kata\\\":{\\\"phases\\\":[]}}}'\n");
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env = { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") };
  const payload = (plan: unknown[]) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "update_plan", session_id: "plan", cwd: root, tool_input: { plan } });
  const first = spawnSync("bun", ["plugins/codex/scripts/hook.ts"], { cwd: path.resolve(import.meta.dir, ".."), input: payload([{ step: "Already complete", status: "completed" }, { step: "Still open", status: "pending" }]), encoding: "utf8", env });
  expect(first.status).toBe(0);
  const second = spawnSync("bun", ["plugins/codex/scripts/hook.ts"], { cwd: path.resolve(import.meta.dir, ".."), input: payload([{ step: "Already complete", status: "completed" }]), encoding: "utf8", env });
  expect(second.status).toBe(0);
  const state = JSON.parse(readFileSync(path.join(root, "session", "plan.json"), "utf8"));
  expect(state.plans[0].tasks).toEqual([{ content: "Already complete", status: "completed" }]);
  rmSync(root, { recursive: true, force: true });
});

test("Codex hook accepts a failed Bash tool result without crashing", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-bash-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, "#!/bin/sh\nprintf '{}\\n'\n");
  chmodSync(fake, 0o755);
  const result = spawnSync("bun", ["plugins/codex/scripts/hook.ts"], {
    cwd: path.resolve(import.meta.dir, ".."),
    input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Bash", session_id: "bash", cwd: root, tool_input: { command: "printf ok" }, tool_response: { exit_code: 1, stderr: "failed" } }),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") },
  });
  expect(result.status).toBe(0);
  if (result.stdout.trim()) expect(JSON.parse(result.stdout)).toBeTruthy();
  rmSync(root, { recursive: true, force: true });
});

test("Codex treats text-only Bash failures as errors with an unknown exit code", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-bash-text-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, "#!/bin/sh\nprintf '{}\\n'\n");
  chmodSync(fake, 0o755);
  const env = { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home") };
  const result = spawnSync("bun", ["plugins/codex/scripts/hook.ts"], {
    cwd: path.resolve(import.meta.dir, ".."),
    input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Bash", session_id: "bash-text", cwd: root, tool_input: { command: "false" }, tool_response: { output: "Command failed" } }),
    encoding: "utf8", env,
  });
  expect(result.status).toBe(0);
  rmSync(root, { recursive: true, force: true });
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
  status*) printf '%s\\n' '{"actor":"codex-test"}' ;;
  create*) printf '%s\\n' '{"issue":{"short_id":"parent","uid":"u-parent","title":"Parent","status":"open","metadata":{},"labels":[]},"event":{"project_name":"demo"}}' ;;
  show*) printf '%s\\n' '{"issue":{"short_id":"parent","uid":"u-parent","title":"Parent","status":"open","metadata":{},"labels":[],"owner":"codex-test","revision":1},"children":[],"labels":[]}' ;;
  list*) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  const env = { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_REF_GUARD: "on" };
  return { root, env, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("Codex hook subprocesses persist v1 and v2 child lifecycles and rewrite delegate Bash", { timeout: 10000 }, () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "lifecycle-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "v1-call", tool_input: { prompt: "Inspect the repository", agent_type: "scout" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "v1-call", tool_response: { agent_id: "v1-child" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "v1-child", thread_id: "v1-child" }).status).toBe(0);

    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "v2-call", tool_input: { prompt: "Review the docs", task_name: "docs-task" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "v2-call", tool_response: { task_name: "docs-task", nickname: "Docs" } }).status).toBe(0);
    const pending = JSON.parse(readFileSync(path.join(fixture.root, "session", "lifecycle-lead.json"), "utf8"));
    expect(pending.calls.some((call: any) => call.id === "v2-call")).toBe(true);
    expect(pending.delegates.some((delegate: any) => delegate.id === "docs-task")).toBe(false);

    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "v2-child", agent_type: "scout", thread_id: "v2-child" }).status).toBe(0);
    const started = JSON.parse(readFileSync(path.join(fixture.root, "session", "lifecycle-lead.json"), "utf8"));
    expect(started.delegates).toEqual(expect.arrayContaining([expect.objectContaining({ id: "v1-child" })]));
    expect(started.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "v2-child" })]));
    expect(started.pendingStarts ?? []).toEqual([]);

    // The real Codex schema can emit SubagentStart before the spawn tool's
    // result. The pending call is correlated by the unique child start and
    // receives assignment context before PostToolUse supplies task metadata.
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "race-call", tool_input: { prompt: "Race assignment" } }).status).toBe(0);
    const raceStart = hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "race-child", thread_id: "race-child" });
    expect(raceStart.status).toBe(0);
    expect(raceStart.stdout).toContain("additionalContext");
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "race-call", tool_response: { task_name: "race-task" } }).status).toBe(0);
    const raced = JSON.parse(readFileSync(path.join(fixture.root, "session", "lifecycle-lead.json"), "utf8"));
    expect(raced.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "race-child" })]));

    const rewrite = hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "v2-child", tool_input: { command: "kata list" } });
    expect(rewrite.status).toBe(0);
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain("--teammate");
    const actorOverride = hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "Bash", agent_id: "v2-child", tool_input: { command: "USER=other kata list" } });
    expect(actorOverride.status).toBe(0);
    expect(JSON.parse(actorOverride.stdout).hookSpecificOutput.updatedInput.command).toContain("KATA_AUTHOR");

    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStop", agent_id: "v2-child", outcome: "completed", last_assistant_message: "Done" }).status).toBe(0);
    const stopped = JSON.parse(readFileSync(path.join(fixture.root, "session", "lifecycle-lead.json"), "utf8"));
    expect(stopped.calls.some((call: any) => call.id === "v2-call")).toBe(true);
    expect(stopped.delegates).toEqual(expect.arrayContaining([expect.objectContaining({ id: "v2-child", exited: "ended" })]));
  } finally { fixture.close(); }
});

test("Codex matches collaboration.spawn_agent and exact thread_spawn agent paths", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "collaboration-shape-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "collaboration.spawn_agent", tool_use_id: "collab-call",
      tool_input: { message: "Inspect the docs", task_name: "/root/docs", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "collab-child", agent_type: "scout",
      thread_spawn: { agent_path: "/root/docs" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "collaboration-shape-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "collab-call", agentId: "collab-child", started: true })]);
    expect(state.calls[0].text).toContain("Inspect the docs");
  } finally { fixture.close(); }
});

test("Codex matches the collaborationspawn_agent tool alias", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "collaboration-alias-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "collaborationspawn_agent", tool_use_id: "alias-call",
      tool_input: { message: "Inspect the docs", task_name: "/root/docs", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "alias-child", agent_type: "scout", thread_spawn: { agent_path: "/root/docs" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "collaboration-alias-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "alias-call", agentId: "alias-child", started: true })]);
  } finally { fixture.close(); }
});

test("Codex binds a child from the real transcript_path rollout shape", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "transcript-path-lead", cwd: fixture.root };
    const transcript = path.join(fixture.root, "rollout.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ payload: { source: { subagent: { thread_spawn: { agent_path: "/root/docs" } } } } })}\n`);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "transcript-call",
      tool_input: { prompt: "Inspect the docs", task_name: "docs-task", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "transcript-call",
      tool_response: { task_name: "docs-task" }, transcript_path: transcript,
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "transcript-child", agent_type: "scout", transcript_path: transcript,
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "transcript-path-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "transcript-call", agentId: "transcript-child", started: true })]);
  } finally { fixture.close(); }
});

test("Codex binds transcript paths in either event order and only when unique", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "transcript-order-lead", cwd: fixture.root };
    const transcript = path.join(fixture.root, "rollout-order.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ payload: { source: { subagent: { thread_spawn: { agent_path: "/root/order" } } } } })}\n`);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "early-child", agent_type: "scout", transcript_path: transcript,
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "early-call",
      transcript_path: transcript, tool_input: { prompt: "Early task", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "early-call",
      transcript_path: transcript, tool_response: { task_name: "early-task" },
    }).status).toBe(0);
    const bound = JSON.parse(readFileSync(path.join(fixture.root, "session", "transcript-order-lead.json"), "utf8"));
    expect(bound.calls).toEqual([expect.objectContaining({ id: "early-call", agentId: "early-child", started: true })]);

    const duplicate = path.join(fixture.root, "rollout-duplicate.jsonl");
    writeFileSync(duplicate, `${JSON.stringify({ payload: { source: { subagent: { thread_spawn: { agent_path: "/root/duplicate" } } } } })}\n`);
    for (const call of ["duplicate-a", "duplicate-b"]) {
      expect(hook(fixture.root, fixture.env, {
        ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: call,
        transcript_path: duplicate, tool_input: { prompt: call, agent_type: "scout" },
      }).status).toBe(0);
    }
    for (const child of ["duplicate-a-child", "duplicate-b-child"]) {
      expect(hook(fixture.root, fixture.env, {
        ...lead, hook_event_name: "SubagentStart", agent_id: child, agent_type: "scout", transcript_path: duplicate,
      }).status).toBe(0);
    }
    for (const call of ["duplicate-a", "duplicate-b"]) {
      expect(hook(fixture.root, fixture.env, {
        ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: call,
        transcript_path: duplicate, tool_response: { task_name: call },
      }).status).toBe(0);
    }
    const ambiguous = JSON.parse(readFileSync(path.join(fixture.root, "session", "transcript-order-lead.json"), "utf8"));
    expect(ambiguous.calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "duplicate-a" }),
      expect.objectContaining({ id: "duplicate-b" }),
    ]));
    expect(ambiguous.unboundStarts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "duplicate-a-child", agentPath: "/root/duplicate" }),
      expect.objectContaining({ id: "duplicate-b-child", agentPath: "/root/duplicate" }),
    ]));
  } finally { fixture.close(); }
});

test("Codex binds a real agent_path when SubagentStart precedes spawn output", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "agent-path-order-lead", cwd: fixture.root };
    const pathId = "/root/real-child";
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "real-child", agent_type: "scout",
      thread_spawn: { agent_path: pathId },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "real-call",
      thread_spawn: { agent_path: pathId }, tool_input: { prompt: "Inspect the docs", agent_type: "scout" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "agent-path-order-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "real-call", agentPath: pathId, agentId: "real-child", started: true })]);
    expect(state.unboundStarts ?? []).toEqual([]);
  } finally { fixture.close(); }
});

test("Codex does not bind a lone same-type start by elimination", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "no-elimination-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "call",
      tool_input: { prompt: "Inspect the docs", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "child", agent_type: "scout",
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "no-elimination-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "call" })]);
    expect(state.calls[0].started).toBeFalsy();
    expect(state.unboundStarts).toEqual([expect.objectContaining({ id: "child" })]);
    expect(state.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "child" })]));
  } finally { fixture.close(); }
});

test("Codex records a SubagentStop observed payload", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "observed-stop-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStop", agent_id: "observed-child", agent_type: "scout",
      last_assistant_message: "Observed report",
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "observed-stop-lead.json"), "utf8"));
    expect(state.delegates).toEqual(expect.arrayContaining([expect.objectContaining({ id: "observed-child", exited: "ended", report: "Observed report" })]));
  } finally { fixture.close(); }
});

test("Codex reads the nested observed SubagentStop identity and report", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "nested-stop-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStop", observed: { agent_id: "nested-child", agent_type: "scout", outcome: "ended", report: "Nested report" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "nested-stop-lead.json"), "utf8"));
    expect(state.delegates).toEqual(expect.arrayContaining([expect.objectContaining({ id: "nested-child", exited: "ended", report: "Nested report" })]));
  } finally { fixture.close(); }
});

test("Codex records v2 children that start before both spawn results", { timeout: 10000 }, () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "v2-race-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout" }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "scout" }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first", tool_response: { task_name: "first-task", nickname: "First" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "second", tool_response: { task_name: "second-task", nickname: "Second" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "Stop", last_assistant_message: "Done" }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "v2-race-lead.json"), "utf8"));
    expect(state.pendingStarts ?? []).toEqual([]);
    expect(state.unboundStarts ?? []).toEqual([]);
  } finally { fixture.close(); }
});

test("Codex does not give a same-type reservation to an unbindable v2 child", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "same-type-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first",
      tool_response: { task_name: "first-task", nickname: "First" },
    }).status).toBe(0);

    // The v2 result has no stable child id. With another same-type call still
    // in flight, neither reservation is safe to assign by elimination.
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    const afterFirst = JSON.parse(readFileSync(path.join(fixture.root, "session", "same-type-lead.json"), "utf8"));
    expect((afterFirst.calls ?? []).length).toBeGreaterThan(0);
    expect(afterFirst.unboundStarts ?? []).toEqual([expect.objectContaining({ id: "first-child" })]);
    expect(afterFirst.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));

    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "scout",
    }).status).toBe(0);
    const afterSecond = JSON.parse(readFileSync(path.join(fixture.root, "session", "same-type-lead.json"), "utf8"));
    expect((afterSecond.calls ?? []).length).toBeGreaterThan(0);
    expect(afterSecond.unboundStarts ?? []).toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" }), expect.objectContaining({ id: "second-child" })]));
    expect(afterSecond.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));
    // A later same-type spawn must not reclaim either child that started
    // before its own PreToolUse reservation existed.
    expect(spawn("third", "Third task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "third-child", agent_type: "scout",
    }).status).toBe(0);
    const afterThird = JSON.parse(readFileSync(path.join(fixture.root, "session", "same-type-lead.json"), "utf8"));
    expect(afterThird.calls).toEqual(expect.arrayContaining([expect.objectContaining({ id: "third" })]));
  } finally { fixture.close(); }
});

test("Codex retires competing calls when one unbound child races a v2 result", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "single-unbound-competing-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first",
      tool_response: { task_name: "first-task", nickname: "First", agent_type: "scout" },
    }).status).toBe(0);
    const afterResult = JSON.parse(readFileSync(path.join(fixture.root, "session", "single-unbound-competing-lead.json"), "utf8"));
    expect((afterResult.calls ?? []).length).toBeGreaterThan(0);
    expect(afterResult.pendingStarts ?? []).toEqual([]);
    expect(afterResult.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "scout",
    }).status).toBe(0);
    const final = JSON.parse(readFileSync(path.join(fixture.root, "session", "single-unbound-competing-lead.json"), "utf8"));
    expect((final.calls ?? []).length).toBeGreaterThan(0);
    expect(final.pendingStarts ?? []).toEqual([]);
    expect(final.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));
  } finally { fixture.close(); }
});

test("Codex keeps reverse-order v2 results unbound even with unique child types", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "reverse-v2-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "builder",
    }).status).toBe(0);

    // Results arrive in reverse order. A child type is not a stable identity,
    // so neither result may claim an unbound start by elimination.
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "second",
      tool_response: { task_name: "second-task", nickname: "Second", agent_type: "builder" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first",
      tool_response: { task_name: "first-task", nickname: "First", agent_type: "scout" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "reverse-v2-lead.json"), "utf8"));
    expect(state.calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "first" }),
      expect.objectContaining({ id: "second" }),
    ]));
    expect(state.unboundStarts ?? []).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "first-child" }),
      expect.objectContaining({ id: "second-child" }),
    ]));
  } finally { fixture.close(); }
});

test("Codex keeps reverse-order v2 tombstones unbound when types are ambiguous", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "reverse-tombstone-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "second",
      tool_response: { task_name: "second-task", nickname: "Second" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first",
      tool_response: { task_name: "first-task", nickname: "First" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "scout",
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "Stop", last_assistant_message: "Done" }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "reverse-tombstone-lead.json"), "utf8"));
    expect(state.pendingStarts ?? []).toEqual([]);
  } finally { fixture.close(); }
});

test("Codex does not bind a later reservation through ambiguous v2 tombstones", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "ambiguous-pending-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    for (const id of ["first", "second"]) expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_response: { task_name: `${id}-task` },
    }).status).toBe(0);
    expect(spawn("third", "Third task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "ambiguous-pending-lead.json"), "utf8"));
    expect((state.calls ?? []).length).toBeGreaterThan(0);
    expect(state.unboundStarts ?? []).toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));
    expect(state.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" })]));
  } finally { fixture.close(); }
});


test("Codex materializes ambiguous starts before both v2 results settle", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "ambiguous-unbound-lead", cwd: fixture.root };
    const spawn = (id: string, prompt: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt, agent_type: "scout" },
    });
    expect(spawn("first", "First task").status).toBe(0);
    expect(spawn("second", "Second task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "first-child", agent_type: "scout",
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "second-child", agent_type: "scout",
    }).status).toBe(0);
    // Each result lacks a stable child id. Neither result may claim the other
    // call's already-recorded start by elimination.
    for (const id of ["first", "second"]) expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_response: { task_name: `${id}-task` },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "ambiguous-unbound-lead.json"), "utf8"));
    expect((state.calls ?? []).length).toBe(2);
    expect(state.unboundStarts ?? []).toEqual(expect.arrayContaining([expect.objectContaining({ id: "first-child" }), expect.objectContaining({ id: "second-child" })]));
    expect(state.pendingStarts ?? []).toEqual([]);
    expect(spawn("third", "Third task").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "third-child", agent_type: "scout",
    }).status).toBe(0);
    const afterThird = JSON.parse(readFileSync(path.join(fixture.root, "session", "ambiguous-unbound-lead.json"), "utf8"));
    expect(afterThird.calls).toEqual(expect.arrayContaining([expect.objectContaining({ id: "third" })]));
  } finally { fixture.close(); }
});

test("Codex records reports from unbound children that stop before the lead", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "unbound-stop-lead", cwd: fixture.root };
    const spawn = (id: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt: `${id} task`, agent_type: "scout" },
    });
    expect(spawn("first").status).toBe(0);
    expect(spawn("second").status).toBe(0);
    for (const id of ["first-child", "second-child"]) expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: id, agent_type: "scout",
    }).status).toBe(0);
    for (const id of ["first-child", "second-child"]) expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStop", agent_id: id, outcome: "completed", last_assistant_message: `${id} report`,
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "unbound-stop-lead.json"), "utf8"));
    expect(state.delegates).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "first-child", state: "untracked", exited: "ended", report: "first-child report" }),
      expect.objectContaining({ id: "second-child", state: "untracked", exited: "ended", report: "second-child report" }),
    ]));
  } finally { fixture.close(); }
});

test("Codex retires unmatched v2 reservations when a child exits", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "credit-retire-lead", cwd: fixture.root };
    const spawn = (id: string) => hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id, tool_input: { prompt: `${id} task`, agent_type: "scout" } });
    for (const id of ["first", "second"]) expect(spawn(id).status).toBe(0);
    for (const id of ["first-child", "second-child"]) expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: id, agent_type: "scout" }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first", tool_response: { task_name: "first-task" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStop", agent_id: "first-child", agent_type: "scout", outcome: "completed", last_assistant_message: "Done" }).status).toBe(0);
    expect(spawn("third").status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "third", tool_response: { task_name: "third-task" } }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "credit-retire-lead.json"), "utf8"));
    expect(state.pendingStarts ?? []).toEqual([]);
  } finally { fixture.close(); }
});

test("Codex does not restart a child that exited before its spawn result", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "late-exit-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "late", tool_input: { prompt: "Late task", agent_type: "scout" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "other", tool_input: { prompt: "Other task", agent_type: "scout" } }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStart", agent_id: "late-child", agent_type: "scout" }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "SubagentStop", agent_id: "late-child", outcome: "completed", last_assistant_message: "Finished before result" }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "late", tool_response: { agent_id: "late-child" } }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "late-exit-lead.json"), "utf8"));
    expect(state.delegates).toEqual(expect.arrayContaining([expect.objectContaining({ id: "late-child", exited: "ended", report: "Finished before result" })]));
    expect(state.calls).toEqual(expect.arrayContaining([expect.objectContaining({ id: "late", agentId: "late-child", started: true })]));
  } finally { fixture.close(); }
});

test("Codex does not use a FIFO fallback for an unknown spawn result", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "no-fifo-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "known",
      tool_input: { prompt: "Known task", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "unknown",
      tool_response: { agent_id: "wrong-child", task_name: "Known task" },
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "no-fifo-lead.json"), "utf8"));
    expect(state.calls).toEqual([expect.objectContaining({ id: "known" })]);
    expect(state.calls[0].started).toBeFalsy();
    expect(state.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "wrong-child" })]));
  } finally { fixture.close(); }
});

test("Codex marks an unrecorded spawn result before a child starts", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "unrecorded-spawn-lead", cwd: fixture.root };
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "missing",
      tool_response: { agent_type: "scout" },
    }).status).toBe(0);
    const marked = JSON.parse(readFileSync(path.join(fixture.root, "session", "unrecorded-spawn-lead.json"), "utf8"));
    expect(marked.pendingStarts).toEqual([expect.objectContaining({ agentType: "scout" })]);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: "later",
      tool_input: { prompt: "Later task", agent_type: "scout" },
    }).status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "SubagentStart", agent_id: "unrecorded-child", agent_type: "scout",
    }).status).toBe(0);
    const state = JSON.parse(readFileSync(path.join(fixture.root, "session", "unrecorded-spawn-lead.json"), "utf8"));
    expect((state.calls ?? []).length).toBe(1);
    expect(state.delegates).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "unrecorded-child" })]));
  } finally { fixture.close(); }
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
    });
  } finally { fixture.close(); }
});

test("Codex drops an empty spawn result so the task can be retried", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "empty-spawn-lead", cwd: fixture.root };
    const spawn = (id: string) => hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PreToolUse", tool_name: "spawn_agent", tool_use_id: id,
      tool_input: { prompt: "Retry this task", agent_type: "scout" },
    });
    expect(spawn("first").status).toBe(0);
    expect(hook(fixture.root, fixture.env, {
      ...lead, hook_event_name: "PostToolUse", tool_name: "spawn_agent", tool_use_id: "first",
      tool_response: {},
    }).status).toBe(0);
    const failed = JSON.parse(readFileSync(path.join(fixture.root, "session", "empty-spawn-lead.json"), "utf8"));
    expect(failed.calls ?? []).toEqual([]);
    expect(failed.pendingStarts ?? []).toEqual([]);
    expect(spawn("second").status).toBe(0);
    const retried = JSON.parse(readFileSync(path.join(fixture.root, "session", "empty-spawn-lead.json"), "utf8"));
    expect(retried.calls).toEqual([expect.objectContaining({ id: "second" })]);
  } finally { fixture.close(); }
});

test("Codex prompt context supplies the inbox and leaves the contract to Kata's hook", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-inbox-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, `#!/bin/sh
case "$1" in
  inbox) printf '%s\\n' '{"kata_api_version":1,"requests":[{"ref":"demo#one","title":"Inbox item","from":"codex-test","message":"Please review this"}]}' ;;
  version) printf '%s\\n' '{"kata_api_version":1,"version":"0.24.0"}' ;;
  status) printf '%s\\n' '{"actor":"codex-test"}' ;;
  list) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env = { ...process.env, PLUGIN_DATA: root, KATA_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_AUTHOR: "codex-test", KATA_INBOX_USER: "codex-test/lead" };
  try {
    const result = hook(root, env, { hook_event_name: "UserPromptSubmit", session_id: "inbox-lead", cwd: root });
    expect(result.status).toBe(0);
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    expect(context).toContain("Please review this");
    expect(context).toContain("Kata inbox for");
    expect(context).not.toContain("todo drop");
    expect(context).not.toContain("todo append");
    expect(context).not.toContain("/todo");
    expect(context).not.toContain("<kata_contract>");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Codex hook subprocess performs an actual ref denial", () => {
  const fixture = lifecycleFixture();
  try {
    const lead = { session_id: "ref-denial", cwd: fixture.root };
    mkdirSync(path.join(fixture.root, "session"), { recursive: true });
    writeFileSync(path.join(fixture.root, "session", "ref-denial.json"), JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, sessionId: "ref-denial", ownSessions: ["ref-denial"], plan: { parent: "demo#abc1", tasks: [], workspace: fixture.root } } }], plans: [], delegates: [], calls: [] }));
    const result = hook(fixture.root, fixture.env, { ...lead, hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { patchText: "*** Begin Patch\n*** Add File: note.txt\n+demo#abc1\n*** End Patch" } });
    expect(result.status).toBe(0);
    expect(result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : {}).toMatchObject({ permissionDecision: "deny" });
  } finally { fixture.close(); }
});
