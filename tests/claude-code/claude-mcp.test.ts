import { afterAll, expect, test } from "bun:test";
import { claudeKata, PROJECT } from "./claude-fixture";
import { eventually, MESSAGE, settle } from "../support/kata-fixture";
import { kataMcp } from "../support/mcp-fixture";

// Kata's MCP tools seen by the Claude Code mod, with a real `kata mcp serve` supplying the results.
const fixture = claudeKata("claude-mcp");
const { host, show, issue, expiry } = fixture;
const mcp = kataMcp(fixture);
afterAll(() => mcp.stop());
const call = (h: any, tool: string, input: object, result: unknown, extra: object = {}) => h.fire("tool.call", { tool, tool_use_id: crypto.randomUUID(), ...input, ...extra }, () => result);
const childTitles = async (ref: string) => ((await show(ref)).children ?? []).map((child: any) => child.title);

test("an MCP claim, whichever way its result reaches the hook, becomes the plan's parent", async () => {
  const forms: [string, (structured: unknown) => unknown][] = [
    ["a result object", structured => ({ result: structured })],
    ["structured content beside text", structured => ({ result: { content: [{ type: "text", text: "" }], structuredContent: structured } })],
    ["JSON text", structured => ({ result: JSON.stringify(structured) })],
  ];
  for (const [name, form] of forms) {
    const h = host();
    await h.start();
    const ref = await issue(`MCP parent ${name}`);
    const claimed = await mcp.call("claim", { ref, ttl_seconds: 120 });
    expect(claimed.isError, JSON.stringify(claimed)).toBeFalsy();
    await call(h, "mcp__kata__kata_claim", { ref }, form(claimed.structuredContent));
    await h.todo({ op: "init", items: ["MCP child"] });
    expect(await childTitles(ref), name).toContain("MCP child");
    expect(await expiry(ref), name).toBeNull();
  }
});

test("an MCP claim of a planned ticket loses its TTL, nested in Code Mode or under another server's name", async () => {
  for (const tool of ["mcp__kata__kata_claim", "mcp__tracker__kata_claim"]) {
    const h = host();
    await h.start();
    const ticket = await issue(`MCP ticket ${tool}`);
    const init = await h.todo({ op: "init", items: [`${PROJECT}#${ticket}: write the greeting`, "Other step"] });
    expect(init.isError, String(init.result)).toBeFalsy();
    const claimed = await mcp.call("claim", { ref: ticket, ttl_seconds: 120 });
    expect(await expiry(ticket)).not.toBeNull();
    await call(h, tool, { ref: ticket }, { result: claimed.structuredContent });
    await eventually(() => expiry(ticket), null);
  }
});

test("a failed MCP claim, a delegate's and a look-alike's change nothing", async () => {
  const h = host();
  await h.start();
  const ticket = await issue("MCP untouched");
  await h.todo({ op: "init", items: [`${PROJECT}#${ticket}: write the greeting`, "Other step"] });
  const claimed = await mcp.call("claim", { ref: ticket, ttl_seconds: 120 });
  await call(h, "mcp__kata__kata_claim", { ref: ticket }, { isError: true, result: "404 issue_not_found: issue not found" });
  await call(h, "mcp__kata__kata_claim", { ref: ticket }, { result: claimed.structuredContent }, { agentId: "agent-sub" });
  await call(h, "mcp__other__kata_claim", { ref: ticket }, { result: { ok: true } });
  await settle(400);
  expect(await expiry(ticket)).not.toBeNull();
});

test("an MCP claim made before the session is bound is lost, as a shell claim is, and breaks nothing", async () => {
  const h = host();
  const ref = await issue("MCP before bind");
  const claimed = await mcp.call("claim", { ref, ttl_seconds: 120 });
  await call(h, "mcp__kata__kata_claim", { ref }, { result: claimed.structuredContent });
  await h.start();
  const init = await h.todo({ op: "init", items: ["Not under the early claim"] });
  expect(init.isError, String(init.result)).toBeFalsy();
  expect(await childTitles(ref)).not.toContain("Not under the early claim");
  expect(await expiry(ref)).not.toBeNull();
});

test("an MCP close of the lead tidies the issue once; a repeated close changes nothing and tidies nothing", async () => {
  const shows: string[][] = [];
  const h = host({ before: (argv: string[]) => { if (argv.includes("show")) shows.push(argv); return undefined; } });
  await h.start();
  const ticket = await issue("MCP close ticket");
  const init = await h.todo({ op: "init", items: [`${PROJECT}#${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, String(init.result)).toBeFalsy();
  const close = { ref: ticket, reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "bun test fixture" }] };
  const first = await mcp.call("close", close);
  expect(first.isError, JSON.stringify(first)).toBeFalsy();
  shows.length = 0;
  await call(h, "mcp__kata__kata_close", close, { result: first.structuredContent });
  await eventually(async () => shows.length > 0, true);
  const repeated = await mcp.call("close", close);
  expect(repeated.structuredContent.changed).toBe(false);
  await settle(400);
  shows.length = 0;
  await call(h, "mcp__kata__kata_close", close, { result: repeated.structuredContent });
  await settle(400);
  expect(shows).toEqual([]);
});

test("an MCP create of the lead teaches its issue: a commit message naming the new bare id is refused after it, not before, and a stranger's id never", async () => {
  const h = host();
  await h.start();
  const made = await mcp.call("create", { title: "Created through MCP", idempotency_key: `claude-mcp-create-${Date.now()}` });
  expect(made.isError, JSON.stringify(made)).toBeFalsy();
  const id = made.structuredContent.issue.ref as string;
  const commit = (ref: string) => h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command: `git commit -m "fix ${ref}"` }, () => ({ result: "ok" }));
  expect((await commit(id)).deny).toBeUndefined();
  await call(h, "mcp__kata__kata_create", { title: "Created through MCP", idempotency_key: "k" }, { result: made.structuredContent });
  expect((await commit(id)).deny).toContain(id);
  expect((await commit("zzzz")).deny).toBeUndefined();
});
