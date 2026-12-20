import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { MESSAGE } from "../support/kata-fixture";

// A lead's note for a close that cites a test it never ran is owed only when the host says the session starts empty: omp's `session_start` names no reason, so the entries decide, and a switch names its reason.
const { host, unique } = v2Fixture();

const citing = async (app: ReturnType<typeof host>) => {
  await app.init([`Cited test ${unique()}`]);
  await app.event("tool_result", { toolName: "bash", input: { command: "ls" }, isError: false, content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } });
  await app.event("tool_result", { toolName: "bash", input: { command: `kata close v2test#9 --done --message '${MESSAGE}' --test 'bun test'` }, isError: false, content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } });
  const next = await app.call({ op: "append", items: [`Another step ${unique()}`] });
  return next.content.map((c: any) => c.text).join("\n");
};

test("an omp session that starts empty owes the note; one that starts with a conversation does not", async () => {
  const fresh = host({ entries: [{ id: "e1", type: "model_change", provider: "p", modelId: "m" }] });
  await fresh.event("session_start");
  expect(await citing(fresh)).toContain("cites test:bun test");
  const continued = host({ entries: [{ id: "e1", type: "message", message: { role: "user", content: "hi" } }] });
  await continued.event("session_start");
  expect(await citing(continued)).not.toContain("cites test:");
});

test("after a switch, /new owes the note and a resume does not", async () => {
  const first = host(); await first.event("session_start");
  await first.switchSession(`${first.sid}-new`);
  expect(await citing(first)).toContain("cites test:bun test");
  const second = host(); await second.event("session_start");
  await second.switchSession(`${second.sid}-resumed`, { resume: true });
  expect(await citing(second)).not.toContain("cites test:");
});
