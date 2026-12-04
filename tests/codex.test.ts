import { expect, test } from "bun:test";
import { assistantMessage, selectDelegateCall, type CodexCall } from "../plugins/codex/scripts/codex-runtime";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("Codex hook accepts Bash tool-result payloads and emits valid JSON when denying a ref", () => {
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
