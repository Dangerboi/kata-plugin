import { expect, test } from "bun:test";
import { MESSAGE } from "../support/kata-fixture";
import { kataMcp } from "../support/mcp-fixture";
import { piFixture } from "./pi-fixture";

// Kata's MCP tools seen by the pi adapter, with a real `kata mcp serve` supplying the results.
const fixture = piFixture();
const { issue, expiry, host, show } = fixture;
const mcp = kataMcp(fixture);
const started = async (options: any = {}) => { const app = await host(options); await app.event("session_start", { reason: "startup" }); return app; };
const planned = async (app: Awaited<ReturnType<typeof started>>) => {
  const ticket = await issue("MCP ticket");
  const init = await app.call({ op: "init", items: [`pitest#${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  return ticket;
};

test("an MCP claim whose result has only structured content loses its TTL on a planned ticket, direct or nested in Code Mode", async () => {
  for (const nested of [false, true]) {
    const app = await started();
    const ticket = await planned(app);
    const result = await mcp.call("claim", { ref: ticket, ttl_seconds: 120 });
    expect(await expiry(ticket)).not.toBeNull();
    await app.event("tool_result", { toolName: "mcp__kata__kata_claim", input: { ref: ticket }, isError: false, content: [], structuredContent: result.structuredContent, ...(nested ? { parentToolCallId: "codemode-1" } : {}) });
    expect(await expiry(ticket)).toBeNull();
  }
});

test("a nested MCP close is a close: the plan task of the closed ticket is marked completed", async () => {
  const app = await started();
  const ticket = await planned(app);
  expect((await app.call({ op: "start", task: "write the greeting" })).isError).toBeUndefined();
  expect((await show(ticket)).issue.metadata["todo.status"]).toBe("in_progress");
  const close = { ref: ticket, reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "bun test fixture" }] };
  const result = await mcp.call("close", close);
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  await app.event("tool_result", { toolName: "mcp__kata__kata_close", input: close, isError: false, content: [], structuredContent: result.structuredContent, parentToolCallId: "codemode-2" });
  expect((await show(ticket)).issue.metadata["todo.status"]).toBe("completed");
});
