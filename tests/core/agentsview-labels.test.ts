import { expect, test } from "bun:test";
import { createLabels } from "../../core/agentsview";
import { NO_JOB } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import { eventually, finishes, planParent, settle } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { kataMcp } from "../support/mcp-fixture";

// AgentsView session labels: a delegate's own session carries its issue, the lead's carries the plan parent and the issues it
// closes itself. `agentsview` is a recorded stand-in; nothing here needs the real one.
const { PROJECT, binary, env, cwd, kata, issue, fault, agentsview, lead, taskOf, qref, refOf, ticketRef, closeByDelegate } = delegatesFixture();
const labelsNow = () => agentsview.labels;
const waitFor = (count: number) => eventually(async () => agentsview.runs.length >= count, true);

test("a delegate's own session is labelled with its issue at its first tool use, not at its assignment", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget", { archiveId: "omp:sigma-header" }), NO_JOB);
  await settle(100);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
  await a.delegates.apply({ type: "ranTool", id: "sigma" }, NO_JOB);
  await waitFor(2);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`, `omp:sigma-header kata=${ref}`]);
  expect(agentsview.runs[1]).toMatchObject({ args: ["session", "label", "omp:sigma-header", `kata=${ref}`], cwd: process.cwd(), timeout: LIMITS.agentsviewLabelMs });
  // The same label asked for again (a repeated tool use, the same id again) runs no second command.
  await a.delegates.apply({ type: "archived", id: "sigma", archiveId: "omp:sigma-header" }, NO_JOB);
  await settle(100);
  expect(agentsview.runs).toHaveLength(2);
});

test("a delegate whose archive id arrives after its first tool use is labelled once the id is known", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await refOf(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "tau" }, NO_JOB);
  await settle(100);
  expect(labelsNow().filter(l => l.includes(ref))).toEqual([]);
  await a.delegates.apply({ type: "archived", id: "tau", archiveId: "omp:tau-header" }, NO_JOB);
  await eventually(async () => labelsNow().filter(l => l.includes(ref)), [`omp:tau-header kata=${ref}`]);
});

test("a live delegate whose archive id changes is labelled under the new id", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-one" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "omega" }, NO_JOB);
  await eventually(async () => labelsNow().filter(l => l.includes(ref)), [`omp:omega-one kata=${ref}`]);
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-two" }), NO_JOB);
  await eventually(async () => labelsNow().filter(l => l.includes(ref)), [`omp:omega-one kata=${ref}`, `omp:omega-two kata=${ref}`]);
});

test("a delegate that ran no tool, and one that holds no issue, are never labelled", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget", { archiveId: "omp:upsilon-header" }), NO_JOB);
  await a.delegates.apply({ type: "exited", id: "upsilon", outcome: "aborted" }, NO_JOB);
  await a.delegates.apply(a.started("phi-scout", "Survey the unrelated build system", { archiveId: "omp:phi-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "phi-scout" }, NO_JOB);
  await settle(150);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("a follow-up run of a delegate on the issue it holds labels nothing again", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const chi = await refOf(parent, "Build the chi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget", { archiveId: "omp:chi-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "chi" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" }, NO_JOB);
  await a.view();
  await a.delegates.apply(a.started("chi", "Also handle empty input", { archiveId: "omp:chi-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "chi" }, NO_JOB);
  await settle(150);
  expect(labelsNow().filter(l => l.startsWith("omp:chi-header"))).toEqual([`omp:chi-header kata=${chi}`]);
});

test("the lead's session is labelled with its plan parent, once, and not with the plan tasks it closes", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Build the zeta widget"]);
  await eventually(async () => labelsNow(), [`omp:${a.id} kata=${parent}`]);
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the omega widget", message: "Built the omega widget and ran its fixture.", evidence: ["test:bun test fixture"] }, NO_JOB);
  expect(done.isError).toBeUndefined();
  await a.view();
  // Binding the same session again (a reload, a branch switch) asks for the same label.
  await a.core.session.start(a.ctx);
  await settle(150);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("the lead is labelled with a ticket its todo done closes, and not with one that stays open", async () => {
  const a = lead();
  const ticket = await ticketRef("Label ticket"), other = await ticketRef("Other ticket");
  const init = await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: write the parser`, `${other}: write the lexer`, `${other}: test the lexer`] }, NO_JOB);
  expect(init.isError).toBeUndefined();
  const worked = await a.core.todo.apply(a.ctx, "done", { task: `${other}: write the lexer`, message: "Wrote the lexer and ran its fixture.", evidence: ["test:bun test fixture"] }, NO_JOB);
  expect(worked.isError).toBeUndefined();
  const done = await a.core.todo.apply(a.ctx, "done", { task: `${ticket}: write the parser`, message: "Wrote the parser and ran its fixture.", evidence: ["test:bun test fixture"] }, NO_JOB);
  expect(done.isError).toBeUndefined();
  await eventually(async () => labelsNow(), [`omp:${a.id} kata=${ticket}`]);
});

test("the lead is labelled with a ticket whose close Kata held for an open child and the plugin completed later", async () => {
  const a = lead();
  const bare = await issue("Held umbrella"), ticket = `${PROJECT}#${bare}`;
  const child = `${PROJECT}#${(await kata(["create", "Held child", "--parent", bare, "--json"])).issue.short_id}`;
  const proof = { message: "Wrote it and ran its fixture.", evidence: ["test:bun test fixture"] };
  expect((await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: umbrella step`, `${child}: child step`] }, NO_JOB)).isError).toBeUndefined();
  expect((await a.core.todo.apply(a.ctx, "done", { task: `${ticket}: umbrella step`, ...proof }, NO_JOB)).isError).toBeUndefined();
  expect(labelsNow().filter(l => l.endsWith(`kata=${ticket}`))).toEqual([]);
  expect((await a.core.todo.apply(a.ctx, "done", { task: `${child}: child step`, ...proof }, NO_JOB)).isError).toBeUndefined();
  await eventually(async () => labelsNow().filter(l => l.endsWith(`kata=${ticket}`)), [`omp:${a.id} kata=${ticket}`]);
});

test("the lead is labelled with an issue it closes in its shell, by the qualified ref or by the bare id", async () => {
  const a = lead();
  const qualified = await ticketRef("Shell ticket"), bare = await issue("Bare ticket");
  for (const ref of [qualified, bare]) await kata(["close", ref.split("#").pop()!, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this ticket at all.", "--json"]);
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata close ${qualified} --wontfix --message x`, cwd }, isError: false });
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata close ${bare} --wontfix --message x`, cwd }, isError: false });
  await eventually(async () => labelsNow().sort(), [`omp:${a.id} kata=${qualified}`, `omp:${a.id} kata=${PROJECT}#${bare}`].sort());
});

test("the lead is labelled with an issue it closes through MCP, once: a failed or a repeated MCP close labels nothing more", async () => {
  const a = lead(), mcp = kataMcp({ binary, cwd, env });
  try {
    const ticket = await ticketRef("MCP ticket");
    const close = { ref: ticket.split("#").pop()!, reason: "done", message: "Closed through MCP by the label fixture with enough words.", evidence: [{ type: "test", command: "bun test fixture" }] };
    const failed = await mcp.call("close", { ...close, ref: "zzzz" });
    expect(failed.isError).toBe(true);
    await a.core.tools.result(a.ctx, { toolName: "mcp__kata__kata_close", input: close, isError: true, content: [{ type: "text", text: "404 issue_not_found: issue not found" }] });
    await settle(150);
    expect(labelsNow()).toEqual([]);
    const closed = await mcp.call("close", close);
    expect(closed.isError, JSON.stringify(closed)).toBeFalsy();
    await a.core.tools.result(a.ctx, { toolName: "mcp__kata__kata_close", input: close, isError: false, structuredContent: closed.structuredContent });
    await eventually(async () => labelsNow(), [`omp:${a.id} kata=${ticket}`]);
    const repeated = await mcp.call("close", close);
    expect(repeated.structuredContent.changed).toBe(false);
    await a.core.tools.result(a.ctx, { toolName: "mcp__kata__kata_close", input: close, isError: false, structuredContent: repeated.structuredContent });
    await settle(150);
    expect(labelsNow()).toEqual([`omp:${a.id} kata=${ticket}`]);
  } finally { mcp.stop(); }
});

test("a delegate that closes its own issue labels its own session; the lead is not labelled with it", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the eta widget");
  await a.delegates.apply(a.started("eta", "Build the eta widget", { archiveId: "omp:eta-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "eta" }, NO_JOB);
  await closeByDelegate(ref, "mate-eta");
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" }, NO_JOB);
  await a.view();
  await settle(150);
  expect(labelsNow().sort()).toEqual([`omp:${a.id} kata=${parent}`, `omp:eta-header kata=${ref}`].sort());
});

test("a plugin-made close of the automatic parent labels nothing more", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget"]);
  await a.core.todo.apply(a.ctx, "done", { task: "Build the theta widget", message: "Built the theta widget and ran its fixture.", evidence: ["test:bun test fixture"] }, NO_JOB);
  await a.view();
  expect((await kata(["show", parent, "--json"])).issue.status).toBe("closed");
  await settle(150);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("the off switch stops every label command; a spelling it cannot read leaves labelling on", async () => {
  for (const [value, runs] of [["off", 0], ["0", 0], ["false", 0], ["no", 0], ["maybe", 1]] as const) {
    agentsview.runs.length = 0;
    process.env.KATA_AGENTSVIEW_LABELS = value;
    try {
      const a = lead(); await a.plan([`Build the ${value} widget`, "Lead step"]);
      await settle(150);
      expect(agentsview.runs).toHaveLength(runs);
    } finally { delete process.env.KATA_AGENTSVIEW_LABELS; }
  }
});

test("a missing agentsview is tried once for the process and never mentioned to the model", async () => {
  agentsview.behavior = "missing";
  const a = lead(); const parent = await a.plan(["Build the iota widget", "Lead step"]);
  await waitFor(1);
  await a.delegates.apply(a.started("iota", "Build the iota widget", { archiveId: "omp:iota-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "iota" }, NO_JOB);
  const view = await a.view();
  await settle(150);
  expect(agentsview.runs).toHaveLength(1);
  expect(JSON.stringify(view)).not.toMatch(/agentsview|ENOENT/i);
  expect(parent).toBeTruthy();
});

test("a label command that exits 1 is ignored and not retried", async () => {
  agentsview.behavior = "exit1";
  const a = lead(); const parent = await a.plan(["Build the kappa widget", "Lead step"]);
  await waitFor(1);
  const ref = await refOf(parent, "Build the kappa widget");
  await a.delegates.apply(a.started("kappa", "Build the kappa widget", { archiveId: "omp:kappa-header" }), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "kappa" }, NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "kappa" }, NO_JOB);
  await waitFor(2);
  await settle(100);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`, `omp:kappa-header kata=${ref}`]);
});

test("a label command that hangs holds back neither the plan call nor the delegate's tool use, and runs under the label timeout", async () => {
  agentsview.behavior = "hang";
  try {
    const a = lead();
    expect(await finishes(a.plan(["Build the lambda widget", "Lead step"]))).toBe(true);
    await waitFor(1);
    expect(agentsview.runs[0].timeout).toBe(LIMITS.agentsviewLabelMs);
    const task = await taskOf(planParent(await a.view()), "Build the lambda widget");
    await a.delegates.apply(a.started("lambda", "Build the lambda widget", { archiveId: "omp:lambda-header" }), NO_JOB);
    expect(await finishes(a.delegates.apply({ type: "ranTool", id: "lambda" }, NO_JOB))).toBe(true);
    expect(qref(task)).toContain(PROJECT);
  } finally { agentsview.release(); }
});

test("a Kata outage does not stop the label of a delegate that already holds its issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget", "Lead step"]);
  const ref = await refOf(parent, "Build the mu widget");
  await a.delegates.apply(a.started("mu", "Build the mu widget", { archiveId: "omp:mu-header" }), NO_JOB);
  fault.unreachable = () => true;
  await a.delegates.apply({ type: "ranTool", id: "mu" }, NO_JOB);
  await eventually(async () => labelsNow().filter(l => l.startsWith("omp:mu-header")), [`omp:mu-header kata=${ref}`]);
});

test("a label over AgentsView's 200 bytes and a bare ref are never run", () => {
  const runs: string[][] = [];
  const labels = createLabels({ run: async (_file, args) => { runs.push(args); return { code: 0, stdout: "" }; }, enabled: () => true, debug: () => {}, cwd: () => cwd });
  labels.request("omp:x", `${"p".repeat(200)}#abcd`);
  labels.request("omp:x", "abcd");
  labels.request("", "proj#abcd");
  labels.request("omp:x", "proj#abcd");
  expect(runs).toEqual([["session", "label", "omp:x", "kata=proj#abcd"]]);
});

test("a label runs from a neutral folder: a plan folder that is gone is not read as agentsview missing", async () => {
  const folders: string[] = [];
  const labels = createLabels({
    run: async (_file, args, opts) => { folders.push(opts.cwd); if (opts.cwd === "/gone") throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }); return { code: 0, stdout: "" }; },
    enabled: () => true, debug: () => {}, cwd: () => "/neutral",
  });
  labels.request("omp:x", "proj#abcd");
  labels.request("omp:y", "proj#efgh");
  await settle(50);
  expect(folders).toEqual(["/neutral", "/neutral"]);
  const gone = createLabels({
    run: async (_file, args, opts) => { folders.push(args[2]); throw Object.assign(new Error("spawn agentsview ENOENT"), { code: "ENOENT" }); },
    enabled: () => true, debug: () => {}, cwd: () => "/neutral",
  });
  gone.request("omp:a", "proj#abcd"); await settle(50); gone.request("omp:b", "proj#abcd"); await settle(50);
  expect(folders.slice(2)).toEqual(["omp:a"]);
});

test("the lead is not labelled with a plan task it closes in its shell, by the qualified ref or by the bare id", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu widget", "Build the xi widget"]);
  const [nu, xi] = [await refOf(parent, "Build the nu widget"), await refOf(parent, "Build the xi widget")];
  for (const ref of [nu, xi]) await kata(["close", ref.split("#").pop()!, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this task at all.", "--json"]);
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata close ${nu} --wontfix --message x`, cwd }, isError: false });
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata close ${xi.split("#").pop()} --wontfix --message x`, cwd }, isError: false });
  await settle(200);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("a label killed at the time limit or failed is asked again; one that succeeded, and a session past 64 labels, are not", async () => {
  const outcomes: ({ code: number; killed?: boolean } | "throw")[] = [{ code: 0, killed: true }, { code: 1 }, "throw", { code: 0 }];
  let runs = 0;
  const labels = createLabels({
    run: async () => { runs++; const o = outcomes.shift() ?? { code: 0 }; if (o === "throw") throw new Error("boom"); return { stdout: "", ...o }; },
    enabled: () => true, debug: () => {}, cwd: () => "/neutral",
  });
  for (let i = 1; i <= 4; i++) { labels.request("omp:x", "proj#abcd"); await settle(20); }
  expect(runs).toBe(4);
  labels.request("omp:x", "proj#abcd"); await settle(20);
  expect(runs).toBe(4);
  for (let i = 0; i < 70; i++) { labels.request("omp:x", `proj#n${i}`); await settle(1); }
  expect(runs).toBe(67);
});
