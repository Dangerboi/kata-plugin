import { expect, test } from "bun:test";
import { assistantMessage, selectDelegateCall, type CodexCall } from "../plugins/codex/scripts/codex-runtime";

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
