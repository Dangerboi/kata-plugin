import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { eventually, MESSAGE, settle } from "../support/kata-fixture";
import { kataMcp } from "../support/mcp-fixture";
import { v2Fixture } from "./v2-fixture";

// Kata's MCP tools seen by the omp adapter, with a real `kata mcp serve` supplying the results: the agent's claim and close through MCP count like the shell's.
const fixture = v2Fixture();
const { issue, expiry, host, show, kata, unique, cwd, scratch } = fixture;
const mcp = kataMcp(fixture);
afterAll(() => mcp.stop());
const fenced = (value: unknown) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
const begin = async (options: any = {}) => { const app = host(options); await app.event("session_start"); return app; };
const planned = async (app: Awaited<ReturnType<typeof begin>>) => {
  const ticket = await issue("MCP ticket");
  const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  return ticket;
};
const claimWithTtl = async (ticket: string) => {
  const result = await mcp.call("claim", { ref: ticket, ttl_seconds: 120 });
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  expect(await expiry(ticket)).not.toBeNull();
  return result;
};

const forms: [string, (ticket: string, result: any) => object][] = [
  ["a direct tool with the structure in its text", (ticket, result) => ({ toolName: "mcp__kata_claim", input: { ref: ticket }, isError: false, content: [{ type: "text", text: JSON.stringify(result.structuredContent) }] })],
  ["a direct tool with only structured content", (ticket, result) => ({ toolName: "mcp__kata_claim", input: { ref: ticket }, isError: false, content: [], structuredContent: result.structuredContent })],
  ["another server's name", (ticket, result) => ({ toolName: "mcp__kata_mcp_kata_claim", input: { ref: ticket }, isError: false, content: [{ type: "text", text: JSON.stringify(result.structuredContent) }] })],
  ["the bash form with the ref and a flag", (ticket, result) => ({ toolName: "bash", input: { command: `mcp__kata_claim ${ticket} --ttl-seconds 120` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: fenced(result.structuredContent) }] })],
  ["the bash form with -j JSON", (ticket, result) => ({ toolName: "bash", input: { command: `mcp__kata_claim -j '{"ref":"${ticket}","ttl_seconds":120}'` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: fenced(result.structuredContent) }] })],
  ["the bash form with @file", (ticket, result) => { writeFileSync(path.join(scratch, "claim.json"), JSON.stringify({ ref: ticket })); return { toolName: "bash", input: { command: `mcp__kata_claim @${path.join(scratch, "claim.json")}` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: fenced(result.structuredContent) }] }; }],
  ["the bash form behind an assignment", (ticket, result) => ({ toolName: "bash", input: { command: `FOO=1 mcp__kata_claim ${ticket} --ttl-seconds 120` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: fenced(result.structuredContent) }] })],
  ["the bash form behind time", (ticket, result) => ({ toolName: "bash", input: { command: `time mcp__kata_claim ${ticket} --ttl-seconds 120` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: fenced(result.structuredContent) }] })],
];
for (const [name, event] of forms) {
  test(`an MCP claim of a planned ticket loses its TTL: ${name}`, async () => {
    const app = await begin();
    const ticket = await planned(app);
    const result = await claimWithTtl(ticket);
    await app.event("tool_result", event(ticket, result));
    await eventually(() => expiry(ticket), null);
  });
}

test("an MCP claim names the plan's parent when the plan has none, by the ref the result qualifies", async () => {
  const app = await begin();
  const parent = await issue("MCP parent");
  const result = await mcp.call("claim", { ref: parent, ttl_seconds: 120 });
  await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: parent }, isError: false, content: [], structuredContent: result.structuredContent });
  await eventually(() => expiry(parent), null);
  const init = await app.call({ op: "init", items: ["Child of the claimed parent"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect((await show(parent)).children.map((child: any) => child.title)).toContain("Child of the claimed parent");
});

test("a failed MCP claim, a failed bash form and a look-alike tool change nothing", async () => {
  const app = await begin();
  const ticket = await planned(app);
  const result = await claimWithTtl(ticket);
  const content = [{ type: "text", text: fenced(result.structuredContent) }];
  await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: ticket }, isError: true, content: [{ type: "text", text: "404 issue_not_found: issue not found" }], structuredContent: result.structuredContent });
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 1 }, content });
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 2 }, content });
  await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: ticket }, isError: false, content: [{ type: "text", text: JSON.stringify({ ok: true }) }] });
  await app.event("tool_result", { toolName: "bash", input: { command: `env FOO=1 mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 0 }, content });
  await settle(400);
  expect(await expiry(ticket)).not.toBeNull();
});

test("an MCP claim with no TTL named still becomes the plan's parent", async () => {
  const app = await begin();
  const parent = await issue("MCP default TTL parent");
  const result = await mcp.call("claim", { ref: parent });
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: parent }, isError: false, content: [], structuredContent: result.structuredContent });
  const init = await app.call({ op: "init", items: ["Child of the default-TTL parent"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect((await show(parent)).children.map((child: any) => child.title)).toContain("Child of the default-TTL parent");
});

test("an MCP claim by a lead with KATA_TEAMMATE set is not adopted as the plan's parent", async () => {
  const parent = await issue("MCP teammate parent");
  const result = await mcp.call("claim", { ref: parent, ttl_seconds: 120 });
  const was = process.env.KATA_TEAMMATE;
  process.env.KATA_TEAMMATE = "someone";
  try {
    const app = await begin();
    await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: parent }, isError: false, content: [], structuredContent: result.structuredContent });
    await app.call({ op: "init", items: ["Not a child of the teammate's claim"] });
    expect(((await show(parent)).children ?? []).map((child: any) => child.title)).not.toContain("Not a child of the teammate's claim");
  } finally { if (was === undefined) delete process.env.KATA_TEAMMATE; else process.env.KATA_TEAMMATE = was; }
});

test("an MCP claim of another project's issue is adopted by the ref its result qualifies", async () => {
  const app = await begin();
  const foreign = `mcpother${unique()}`;
  await kata(["projects", "create", foreign, "--json"]);
  const parent = await issue("Foreign MCP parent", { project: foreign });
  const qualified = `${foreign}#${parent}`;
  // The MCP server is scoped to the workspace's project, so the result is the shape it gives, built from the real foreign issue.
  await kata(["claim", qualified, "--ttl", "2h", "--json"]);
  const { issue: row } = await show(qualified);
  await app.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: qualified }, isError: false, content: [], structuredContent: { issue: { ...row, ref: parent, qualified_ref: qualified }, project: { name: foreign }, changed: true } });
  const init = await app.call({ op: "init", items: ["Child of the foreign parent"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(((await show(qualified)).children ?? []).map((child: any) => child.title)).toContain("Child of the foreign parent");
});

test("an MCP claim by a delegate is not the lead's", async () => {
  const lead = await begin();
  const ticket = await planned(lead);
  const result = await claimWithTtl(ticket);
  const delegate = host({ sessionFile: `${scratch}/delegate-claim.jsonl`, agent: { kind: "sub", id: "delegate-claim", parentId: lead.ctx.agent.id } });
  await delegate.event("tool_result", { toolName: "mcp__kata_claim", input: { ref: ticket }, isError: false, content: [], structuredContent: result.structuredContent });
  await settle(400);
  expect(await expiry(ticket)).not.toBeNull();
});

test("two MCP claims in one bash command are each observed, and a shell claim beside them once", async () => {
  const app = await begin();
  const first = await planned(app), second = await issue("Second MCP ticket");
  const added = await app.call({ op: "append", items: [`v2test#${second}: second step`] });
  expect(added.isError, added.content[0].text).toBeUndefined();
  const one = await claimWithTtl(first), two = await claimWithTtl(second);
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${first} --ttl-seconds 120 && mcp__kata_claim ${second} --ttl-seconds 120` }, isError: false, details: { exitCode: 0 }, content: [{ type: "text", text: `${fenced(one.structuredContent)}\n${fenced(two.structuredContent)}` }] });
  await eventually(() => Promise.all([expiry(first), expiry(second)]), [null, null]);
});

test("an MCP close tidies the issue once; a repeated close changes nothing and tidies nothing", async () => {
  const shows: string[][] = [];
  const app = await begin({ before: (args: string[]) => { if (args[0] === "show") shows.push(args); return undefined; } });
  const ticket = await planned(app);
  const close = { ref: ticket, reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "bun test fixture" }] };
  const first = await mcp.call("close", close);
  expect(first.isError, JSON.stringify(first)).toBeFalsy();
  const send = (result: any) => app.event("tool_result", { toolName: "mcp__kata_close", input: close, isError: false, content: [], structuredContent: result.structuredContent });
  shows.length = 0;
  await send(first);
  await eventually(async () => shows.length > 0, true);
  const repeated = await mcp.call("close", close);
  expect(repeated.structuredContent.changed).toBe(false);
  await settle(400);
  shows.length = 0;
  await send(repeated);
  await settle(400);
  expect(shows).toEqual([]);
});

// omp 19.4 bash results list each builtin call it ran (`details.toolCommands`), so the plugin reads the calls from there instead of the command text.
const ran = (tool: string, args: object, exitCode = 0) => ({ tool, mode: "execute", exitCode, args });

test("a bash result's tool-command record names an MCP claim the command text hides", async () => {
  const app = await begin();
  const ticket = await planned(app);
  const result = await claimWithTtl(ticket);
  await app.event("tool_result", { toolName: "bash", input: { command: `eval "mcp__kata_claim ${ticket} --ttl-seconds 120"` }, isError: false, details: { exitCode: 0, toolCommands: [ran("mcp__kata_claim", { ref: ticket, ttl_seconds: 120 })] }, content: [{ type: "text", text: fenced(result.structuredContent) }] });
  await eventually(() => expiry(ticket), null);
});

test("a bash result's tool-command record outranks the command text: a failed or help-only call changes nothing", async () => {
  const app = await begin();
  const ticket = await planned(app);
  const result = await claimWithTtl(ticket);
  const content = [{ type: "text", text: fenced(result.structuredContent) }];
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 0, toolCommands: [ran("mcp__kata_claim", { ref: ticket }, 1)] }, content });
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 0, toolCommands: [{ tool: "mcp__kata_claim", mode: "help", exitCode: 0 }] }, content });
  await app.event("tool_result", { toolName: "bash", input: { command: `mcp__kata_claim ${ticket}` }, isError: false, details: { exitCode: 0, toolCommands: [ran("mcp__other_search", { query: "x" })] }, content });
  await settle(400);
  expect(await expiry(ticket)).not.toBeNull();
});
