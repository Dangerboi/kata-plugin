import { expect, test } from "bun:test";
import { kataMcp } from "../support/mcp-fixture";
import { LIMITS } from "../../plugins/codex/core/limits";
import { payload } from "./codex-fixtures";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexReal, E, hook, planFixture, contextOf, mcpCall, COMMENT, RAN_OUT, askVersionAgain } from "./codex-host";

// Kata MCP calls of the lead and its delegates.

const real = codexReal();

test("a delegate's Kata MCP comment goes under its teammate, and the lead's call is left alone", { timeout: 30000 }, () => {
  const f = planFixture("mcp-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const rewritten = f.run(mcpCall("mcp__kata__kata_comment", COMMENT, { agent_id: "child-a" }));
    expect(JSON.parse(rewritten.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...COMMENT, teammate } });
    // Another teammate is overwritten; the right one is left alone; the fake Kata is 0.24.0, which takes none on close.
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate: "someone" }, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(teammate);
    expect(f.run(mcpCall("mcp__kata__kata_comment", { ...COMMENT, teammate }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_create", { title: "New", idempotency_key: "k-2" }, { agent_id: "child-a" })).stdout).toContain(teammate);
  } finally { f.close(); }
});

test("a delegate's Kata MCP close, claim and other writes go under its teammate from Kata 0.27, by the version the state keeps when a hook never asks Kata", { timeout: 40000 }, () => {
  const f = planFixture("mcp-since-lead");
  try {
    writeFileSync(path.join(f.root, "version"), "0.27.0\n");
    askVersionAgain(f.root);
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const writes = [["claim", { ref: "demo#ab12" }], ["close", { ref: "demo#ab12", reason: "done", message: "x" }], ["set_label", { ref: "demo#ab12", label: "bug", present: true }]] as const;
    const through = () => writes.map(([verb, input]) => f.run(mcpCall(`mcp__kata__kata_${verb}`, input, { agent_id: "child-a" })).stdout);
    for (const [index, out] of through().entries()) expect(JSON.parse(out).hookSpecificOutput, writes[index][0]).toMatchObject({ permissionDecision: "allow", updatedInput: { ...writes[index][1], teammate } });
    expect(f.state().mcp.version).toBe("0.27.0");
    // A hook whose Kata does not answer the version probe still has the saved one.
    writeFileSync(path.join(f.root, "fail-version"), "");
    askVersionAgain(f.root);
    for (const [index, out] of through().entries()) expect(JSON.parse(out).hookSpecificOutput.updatedInput.teammate, writes[index][0]).toBe(teammate);
  } finally { f.close(); }
});

test("a server that refuses a teammate on close is left alone for the extended writes across hook processes until the refusal expires, and keeps it on create", { timeout: 40000 }, () => {
  const f = planFixture("mcp-noextended-lead");
  try {
    writeFileSync(path.join(f.root, "version"), "0.27.0\n");
    askVersionAgain(f.root);
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const close = { ref: "demo#ab12", reason: "done", message: "x" };
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    const refusal = { content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }], isError: true };
    expect(f.run(E.bashPost({ tool_name: "mcp__old__kata_close", tool_input: close, tool_response: refusal })).status).toBe(0);
    expect(f.state().mcp.noExtended).toEqual({ mcp__old__: expect.any(Number) });
    const refusedAt = f.state().mcp.noExtended.mcp__old__;
    expect(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).toBe("");
    expect(f.run(mcpCall("mcp__old__kata_claim", { ref: "demo#ab12" }, { agent_id: "child-a" })).stdout).toBe("");
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_create", { title: "New", idempotency_key: "k-4" }, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
    // The refusal time each hook process saves is the one it restored, so the window runs from the refusal, and one older than the window lets the next close carry the teammate again.
    const saved = f.state();
    expect(saved.mcp.noExtended.mcp__old__).toBe(refusedAt);
    writeFileSync(f.stateFile, JSON.stringify({ ...saved, mcp: { ...saved.mcp, noExtended: { mcp__old__: Date.now() - LIMITS.mcpRefusalMs - 1 } } }));
    expect(JSON.parse(f.run(mcpCall("mcp__old__kata_close", close, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
  } finally { f.close(); }
});

test("a server whose kata_create answers with another shape is not taught as Kata's, across hook processes", { timeout: 30000 }, () => {
  const f = planFixture("mcp-foreign-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const create = { title: "New", idempotency_key: "k-3" };
    const post = (tool: string, response: unknown) => f.run(E.bashPost({ tool_name: tool, tool_input: create, tool_response: response }));
    // The look-alike answers with text; Kata's own server answers with the recorded shape.
    expect(post("mcp__other__kata_create", { content: [{ type: "text", text: "created" }] }).status).toBe(0);
    expect(f.run(mcpCall("mcp__other__kata_create", create, { agent_id: "child-a" })).stdout).toBe("");
    const recorded = payload("post-tool-use-mcp-kata-create.json").tool_response;
    expect(post("mcp__kata__kata_create", recorded).status).toBe(0);
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_create", create, { agent_id: "child-a" })).stdout).hookSpecificOutput.updatedInput.teammate).toBe(f.teammate("ab12"));
  } finally { f.close(); }
});

test("a lead's Kata MCP claim binds the plan parent like a shell claim", { timeout: 40000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-mcp-claim");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "mcp-claim", cwd: root });
  const made = await real.run(["create", "MCP claimed parent", "--agent", "--idempotency-key", "mcp-claim-parent"], root, undefined, env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  // Kata's own answer to the claim, as Codex hands it to the hook.
  const mcp = kataMcp(real);
  try {
    const claimed = await mcp.call("claim", { ref, ttl_seconds: 120 });
    expect(claimed.isError, JSON.stringify(claimed)).toBeFalsy();
    run(E.start());
    run(mcpCall("mcp__kata__kata_claim", { ref }, { tool_use_id: "exec-claim" }));
    expect(run(E.bashPost({ tool_name: "mcp__kata__kata_claim", tool_use_id: "exec-claim", tool_input: { ref }, tool_response: { content: claimed.content, structuredContent: claimed.structuredContent } })).status).toBe(0);
  } finally { mcp.stop(); }
  expect(contextOf(hook(root, env, { ...E.start({ source: "resume" }), session_id: "mcp-claim", cwd: root }).stdout)).toContain(`Kata parent ${ref}`);
});

test("every Codex tool hook matches Kata's MCP tools by the shared name rule", () => {
  const hooks = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../plugins/codex/hooks/hooks.json"), "utf8")).hooks;
  for (const event of ["PreToolUse", "PostToolUse"]) {
    const matcher = new RegExp(hooks[event][0].matcher);
    for (const tool of ["mcp__kata__kata_create", "mcp__kata__kata_comment", "mcp__kata_prod__kata_notify", "mcp__other__kata_close", "mcp__kata__kata_set_label", "mcp__kata__kata_edit_comment"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(true);
    for (const tool of ["mcp__kata__kata_skills", "mcp__kata__kata_bridge_bind", "mcp__kata__kata_label", "mcp__fs__read_file", "collaborationlist_agents"]) expect(matcher.test(tool), `${event} ${tool}`).toBe(false);
  }
  // The tools the hook refuses or rewrites for a subagent (and the launcher refuses without Bun) are all reached by PreToolUse.
  const pre = new RegExp(hooks.PreToolUse[0].matcher);
  for (const tool of ["Bash", "apply_patch", "update_plan", ...["create", "comment", "notify", "close", "claim", "edit", "set_metadata", "unassign"].map(verb => `mcp__kata__kata_${verb}`)]) expect(pre.test(tool), tool).toBe(true);
});

test("a subagent's Kata MCP write is refused when the hook cannot judge it, and the lead's call is not", { timeout: 30000 }, () => {
  const f = planFixture("closed-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // The state's name holds a folder, so the saved state cannot be read and the hook fails.
    const file = path.join(f.root, "session", "closed-lead.json");
    rmSync(file);
    mkdirSync(file);
    for (const verb of ["create", "comment", "notify", "close", "claim"]) {
      const denied = JSON.parse(f.run(mcpCall(`mcp__kata__kata_${verb}`, { ref: "demo#ab12" }, { agent_id: "child-a" })).stdout).hookSpecificOutput;
      expect(denied, verb).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RAN_OUT) });
    }
    expect(f.run(mcpCall("mcp__kata__kata_comment", COMMENT)).stdout).toBe("");
    expect(f.run(mcpCall("mcp__kata__kata_search", { query: "x" }, { agent_id: "child-a" })).stdout).toBe("");
  } finally { f.close(); }
});

test("a delegate's Kata MCP notify goes under its teammate and its close is left alone; a text-only claim reply binds nothing", { timeout: 40000 }, () => {
  const f = planFixture("mcp-more-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const teammate = f.teammate("ab12");
    const notify = { ref: "demo#ab12", message: "Ready.", to: "codex-builder/lead" };
    expect(JSON.parse(f.run(mcpCall("mcp__kata__kata_notify", notify, { agent_id: "child-a" })).stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "allow", updatedInput: { ...notify, teammate } });
    expect(f.run(mcpCall("mcp__kata__kata_close", { ref: "demo#ab12", reason: "done", message: "x" }, { agent_id: "child-a" })).stdout).toBe("");
    // A text reply is never a claim's structure: it binds nothing.
    const claim = { ref: "demo#zz99" };
    expect(f.run(E.bashPost({ tool_name: "mcp__kata__kata_claim", tool_input: claim, tool_response: "ERR claim not_found: issue not found" })).status).toBe(0);
    expect(contextOf(f.run(E.start({ source: "resume" })).stdout)).toContain("Kata parent demo#par1");
  } finally { f.close(); }
});

test("a lead's Kata MCP close is seen like a shell close: the closed issue is read back to be tidied", { timeout: 40000 }, () => {
  const f = planFixture("mcp-close-lead");
  try {
    const shows = () => readFileSync(path.join(f.root, "log"), "utf8").split("\n").filter(line => /(^| )show demo#ab12/.test(line)).length;
    f.run(E.start());
    const before = shows();
    const closed = { content: [], structuredContent: { changed: true, issue: { qualified_ref: "demo#ab12", ref: "ab12", status: "closed", title: "Count the files" }, project: { name: "demo" } } };
    const input = { ref: "demo#ab12", reason: "done", message: "Counted the files and checked the total here.", evidence: [{ type: "test", command: "true" }] };
    f.run(mcpCall("mcp__kata__kata_close", input, { tool_use_id: "close-1" }));
    expect(f.run(E.bashPost({ tool_name: "mcp__kata__kata_close", tool_use_id: "close-1", tool_input: input, tool_response: closed })).status).toBe(0);
    expect(shows()).toBeGreaterThan(before);
  } finally { f.close(); }
});
