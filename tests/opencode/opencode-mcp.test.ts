import { afterAll, expect, test } from "bun:test";
import { kataMcp } from "../support/mcp-fixture";
import { openCodeKata, todos } from "./opencode-fixture";

// Kata's MCP tools seen by the OpenCode adapter, with a real `kata mcp serve` supplying the results. OpenCode runs no result observer, so a lead's
// MCP calls only teach the ref guard, as its shell calls do.
const fixture = openCodeKata("opencode-mcp");
const { cwd, issue, startLead } = fixture;
const mcp = kataMcp(fixture);
afterAll(() => mcp.stop());

const mcpTool = (verb: string, result: any) => ({ execute: () => ({ output: result.structuredContent, content: result.content?.length ? result.content : JSON.stringify(result.structuredContent) }) });
const writes = async (host: any, id: string, ref: string) => (await host.callTool(id, "write", { filePath: `${cwd}/notes.ts`, content: `// ${ref}` }, { execute: () => "ok" })).status;

test("an issue the lead looked at through MCP is a ref the guard refuses in the repository, whatever the server's name", async () => {
  for (const tool of ["kata_kata_show", "tracker_kata_show"]) {
    const { host, id } = await startLead();
    await host.callTool(id, "todowrite", todos(["Guarded item", "in_progress"]));
    const ticket = await issue(`Looked at ${tool}`);
    expect(await writes(host, id, ticket)).toBe("completed");
    const shown = await mcp.call("show", { ref: ticket });
    await host.callTool(id, tool, { ref: ticket }, mcpTool("show", shown));
    expect(await writes(host, id, ticket)).toBe("error");
  }
});

test("a created and a claimed MCP call each teach their issue; a failed call and a look-alike teach nothing", async () => {
  const { host, id } = await startLead();
  await host.callTool(id, "todowrite", todos(["Guarded item", "in_progress"]));
  const [claimed, failed, lookalike] = [await issue("Claimed"), await issue("Failed"), await issue("Look-alike")];
  const created = await mcp.call("create", { title: "Created through MCP", idempotency_key: `created-${Date.now()}` });
  expect(created.isError, JSON.stringify(created)).toBeFalsy();
  const createdRef: string = created.structuredContent.issue.ref;
  await host.callTool(id, "kata_kata_create", { title: "Created through MCP" }, mcpTool("create", created));
  await host.callTool(id, "tracker_kata_claim", { ref: claimed }, mcpTool("claim", await mcp.call("claim", { ref: claimed })));
  await host.callTool(id, "kata_kata_show", { ref: failed }, { execute: () => { throw new Error("404 issue_not_found: issue not found"); } });
  await host.callTool(id, "other_kata_show", { ref: lookalike }, { execute: () => ({ output: { ok: true }, content: "ok" }) });
  expect([await writes(host, id, createdRef), await writes(host, id, claimed), await writes(host, id, failed), await writes(host, id, lookalike)]).toEqual(["error", "error", "completed", "completed"]);
});

test("a delegate's MCP read does not teach the lead", async () => {
  const { host, id } = await startLead();
  await host.callTool(id, "todowrite", todos(["Guarded item", "in_progress"]));
  const ticket = await issue("Read by a delegate");
  const child = host.createSession({ parentID: id });
  await host.callTool(child.id, "kata_kata_show", { ref: ticket }, mcpTool("show", await mcp.call("show", { ref: ticket })));
  expect(await writes(host, id, ticket)).toBe("completed");
});
