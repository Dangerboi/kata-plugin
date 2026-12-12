import { expect, test } from "bun:test";
import { eventually, MESSAGE } from "../support/kata-fixture";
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

test("an MCP claim names the plan's parent when the plan has none", async () => {
  const app = await started();
  const parent = await issue("MCP parent");
  const result = await mcp.call("claim", { ref: parent });
  await app.event("tool_result", { toolName: "mcp__kata__kata_claim", input: { ref: parent }, isError: false, content: [], structuredContent: result.structuredContent });
  await eventually(async () => {
    const view = await app.call({ op: "view" });
    return view.details?.kata?.parent;
  }, `pitest#${parent}`);
});

test("a failed MCP claim, and one of a look-alike tool, change nothing", async () => {
  const app = await started();
  const ticket = await planned(app);
  const result = await mcp.call("claim", { ref: ticket, ttl_seconds: 120 });
  await app.event("tool_result", { toolName: "mcp__kata__kata_claim", input: { ref: ticket }, isError: true, content: [{ type: "text", text: "404 issue_not_found: issue not found" }], structuredContent: result.structuredContent });
  await app.event("tool_result", { toolName: "mcp__other__kata_claim", input: { ref: ticket }, isError: false, content: [], structuredContent: { ok: true } });
  expect(await expiry(ticket)).not.toBeNull();
  // The same result of Kata's own tool is what the two above lacked.
  await app.event("tool_result", { toolName: "mcp__kata__kata_claim", input: { ref: ticket }, isError: false, content: [], structuredContent: result.structuredContent });
  expect(await expiry(ticket)).toBeNull();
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
