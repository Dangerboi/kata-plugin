import { expect, test } from "bun:test";
import { assistantMessage, selectDelegateCall, type CodexCall } from "../plugins/codex/scripts/codex-runtime";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
