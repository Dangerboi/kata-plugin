import { expect, test } from "bun:test";
import { createLabels } from "../../core/agentsview";
import { LIMITS } from "../../core/limits";
import { finishes, MISSING_ID, planParent } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { kataMcp } from "../support/mcp-fixture";
import { testKataMeets } from "../support/kata-version";

// AgentsView session labels: a delegate's own session carries its issue, the lead's carries the plan parent and the issues it
// closes itself. `agentsview` is a recorded stand-in; nothing here needs the real one.
const { PROJECT, binary, env, cwd, run, kata, issue, fault, agentsview, lead, taskOf, qref, childRef, ticketRef, closeByDelegate } = delegatesFixture();
const labelsNow = () => agentsview.labels;
const IDLE_MS = 5000;

test("a delegate's own session is labelled with its issue at its first tool use, not at its assignment", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget", { archiveId: "omp:sigma-header" }));
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
  await a.delegates.apply({ type: "ranTool", id: "sigma" });
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`, `omp:sigma-header kata=${ref}`]);
  expect(agentsview.runs[1]).toMatchObject({ args: ["session", "label", "omp:sigma-header", `kata=${ref}`], cwd: process.cwd(), timeout: LIMITS.agentsviewLabelMs });
  expect(agentsview.runs[1].cwd).not.toBe(cwd);
  // The same label asked for again (a repeated tool use, the same id again) runs no second command.
  await a.delegates.apply({ type: "archived", id: "sigma", archiveId: "omp:sigma-header" });
  expect(agentsview.runs).toHaveLength(2);
});

test("a delegate whose archive id arrives after its first tool use is labelled once the id is known", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  await a.delegates.apply({ type: "ranTool", id: "tau" });
  expect(labelsNow().filter(l => l.includes(ref))).toEqual([]);
  await a.delegates.apply({ type: "archived", id: "tau", archiveId: "omp:tau-header" });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().filter(l => l.includes(ref))).toEqual([`omp:tau-header kata=${ref}`]);
});

test("a live delegate whose archive id changes is labelled under the new id", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-one" }));
  await a.delegates.apply({ type: "ranTool", id: "omega" });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().filter(l => l.includes(ref))).toEqual([`omp:omega-one kata=${ref}`]);
  await a.delegates.apply(a.started("omega", "Build the omega widget", { archiveId: "omp:omega-two" }));
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().filter(l => l.includes(ref))).toEqual([`omp:omega-one kata=${ref}`, `omp:omega-two kata=${ref}`]);
});

test("a delegate that ran no tool, and one that holds no issue, are never labelled", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget", { archiveId: "omp:upsilon-header" }));
  await a.delegates.apply({ type: "exited", id: "upsilon", outcome: "aborted" });
  await a.delegates.apply(a.started("phi-scout", "Survey the unrelated build system", { archiveId: "omp:phi-header" }));
  await a.delegates.apply({ type: "ranTool", id: "phi-scout" });
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("a follow-up run of a delegate on the issue it holds labels nothing again", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const chi = await childRef(parent, "Build the chi widget");
  await a.delegates.apply(a.started("chi", "Build the chi widget", { archiveId: "omp:chi-header" }));
  await a.delegates.apply({ type: "ranTool", id: "chi" });
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" });
  await a.view();
  await a.delegates.apply(a.started("chi", "Also handle empty input", { archiveId: "omp:chi-header" }));
  await a.delegates.apply({ type: "ranTool", id: "chi" });
  expect(labelsNow().filter(l => l.startsWith("omp:chi-header"))).toEqual([`omp:chi-header kata=${chi}`]);
});

test("the lead's session is labelled with its plan parent, once, and not with the plan tasks it closes", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Build the zeta widget"]);
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the omega widget", message: "Built the omega widget and ran its fixture.", evidence: ["test:bun test fixture"] });
  expect(done.failed).toBeUndefined();
  await a.view();
  // Binding the same session again (a reload, a branch switch) asks for the same label.
  await a.core.session.start(a.ctx);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("the lead is labelled with a ticket its todo done closes, and not with one that stays open", async () => {
  const a = lead();
  const ticket = await ticketRef("Label ticket"), other = await ticketRef("Other ticket");
  const init = await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: write the parser`, `${other}: write the lexer`, `${other}: test the lexer`] });
  expect(init.failed).toBeUndefined();
  const worked = await a.core.todo.apply(a.ctx, "done", { task: `${other}: write the lexer`, message: "Wrote the lexer and ran its fixture.", evidence: ["test:bun test fixture"] });
  expect(worked.failed).toBeUndefined();
  const done = await a.core.todo.apply(a.ctx, "done", { task: `${ticket}: write the parser`, message: "Wrote the parser and ran its fixture.", evidence: ["test:bun test fixture"] });
  expect(done.failed).toBeUndefined();
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${ticket}`]);
});

test("the lead is labelled with a ticket whose close Kata held for an open child and the plugin completed later", async () => {
  const a = lead();
  const bare = await issue("Held umbrella"), ticket = `${PROJECT}#${bare}`;
  const child = `${PROJECT}#${(await kata(["create", "Held child", "--parent", bare, "--json"])).issue.short_id}`;
  const proof = { message: "Wrote it and ran its fixture.", evidence: ["test:bun test fixture"] };
  expect((await a.core.todo.apply(a.ctx, "init", { items: [`${ticket}: umbrella step`, `${child}: child step`] })).failed).toBeUndefined();
  expect((await a.core.todo.apply(a.ctx, "done", { task: `${ticket}: umbrella step`, ...proof })).failed).toBeUndefined();
  expect(labelsNow().filter(l => l.endsWith(`kata=${ticket}`))).toEqual([]);
  expect((await a.core.todo.apply(a.ctx, "done", { task: `${child}: child step`, ...proof })).failed).toBeUndefined();
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().filter(l => l.endsWith(`kata=${ticket}`))).toEqual([`omp:${a.id} kata=${ticket}`]);
});

test("the lead is labelled with an issue it closes in its shell, by the qualified ref or by the bare id", async () => {
  const a = lead();
  const qualified = await ticketRef("Shell ticket"), bare = await issue("Bare ticket");
  for (const ref of [qualified, bare]) await kata(["close", ref.split("#").pop()!, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this ticket at all.", "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${qualified} --wontfix --message x`, cwd }, isError: false });
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${bare} --wontfix --message x`, cwd }, isError: false });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().sort()).toEqual([`omp:${a.id} kata=${qualified}`, `omp:${a.id} kata=${PROJECT}#${bare}`].sort());
});

// The pair the plugin sets on a close of session `id`, with Kata's recording turned on (it is off by default).
const transcript = (id: string) => ({ KATA_TRANSCRIPT_AGENT: "omp", KATA_TRANSCRIPT_SESSION_ID: id, KATA_CLOSE_TRANSCRIPT_ENABLED: "true" });

test("a close piped to another command labels the lead only once Kata shows the issue closed", async () => {
  const a = lead();
  const closed = await ticketRef("Piped ticket"), open = await ticketRef("Open ticket");
  await kata(["close", closed.split("#").pop()!, "--done", "--test", "true", "--message", "Closed by the pipe fixture; no work was done on this ticket at all.", "--json"], undefined, transcript(a.id));
  for (const ref of [closed, open]) await a.core.tools.result(a.ctx, { shell: { command: `kata close ${ref} --wontfix --message x | tail -5`, cwd }, isError: false });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${closed}`]);
});

test("a piped close labels nothing when the close that stands records another session, or none", async () => {
  const a = lead();
  const theirs = await ticketRef("Their ticket"), bare = await ticketRef("Unrecorded ticket");
  const message = "Closed by the pipe fixture; no work was done on this ticket at all.";
  // The same actor: only the recorded session tells the two apart.
  await kata(["close", theirs.split("#").pop()!, "--done", "--test", "true", "--message", message, "--json"], undefined, transcript("another-session"));
  await kata(["close", bare.split("#").pop()!, "--wontfix", "--message", message, "--json"]);
  for (const ref of [theirs, bare]) await a.core.tools.result(a.ctx, { shell: { command: `kata close ${ref} --wontfix --message x | tail -5`, cwd }, isError: false });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([]);
});

test("with recording off, a piped close is labelled by the success line it printed, and by no other output", async () => {
  const a = lead(), message = "Closed by the pipe fixture; no work was done on this ticket at all.";
  const piped = (ref: string, text: string) => a.core.tools.result(a.ctx, { shell: { command: `kata close ${ref} --wontfix --message x | tail -5`, cwd }, isError: false, content: [{ type: "text", text }] });
  const plain = await ticketRef("Plain ticket"), agent = await ticketRef("Agent ticket"), json = await ticketRef("Json ticket"), other = await ticketRef("Shown ticket");
  const close = async (ref: string, ...extra: string[]) => (await run(["close", ref.split("#").pop()!, "--wontfix", "--message", message, ...extra], cwd)).stdout;
  await close(other);
  await piped(other, (await run(["show", other.split("#").pop()!, "--json"], cwd)).stdout);
  await piped(plain, await close(plain));
  await piped(agent, await close(agent, "--agent"));
  await piped(json, await close(json, "--json"));
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().sort()).toEqual([plain, agent, json].map(ref => `omp:${a.id} kata=${ref}`).sort());
});

test("a success line proves no close beside a Kata read that could quote it, or a close of the same short id elsewhere", async () => {
  const a = lead(), ref = await ticketRef("Quoted ticket"), short = ref.split("#")[1]!;
  await kata(["close", short, "--wontfix", "--message", "Closed by the pipe fixture; no work was done on this ticket at all.", "--json"]);
  const content = [{ type: "text", text: `OK close ${short}` }];
  for (const command of [`kata show ${ref} || kata close ${ref} --wontfix --message x`, `kata close ${ref} --wontfix --message x | tail -5; kata close elsewhere#${short} --wontfix --message x | tail -5`])
    await a.core.tools.result(a.ctx, { shell: { command, cwd }, isError: false, content });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([]);
});

// Kata 0.24.0 does not record the teammate of a close.
test.skipIf(!testKataMeets("0.28.0"))("a close under the lead's transcript but a subagent's teammate does not label the lead", async () => {
  const a = lead(), ref = await ticketRef("Subagent ticket");
  await kata(["close", ref.split("#").pop()!, "--done", "--test", "true", "--message", "Closed by the pipe fixture; no work was done on this ticket at all.", "--teammate", "mate-zeta", "--json"], undefined, transcript(a.id));
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${ref} --wontfix --message x | tail -5`, cwd }, isError: false });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([]);
});

test("a piped close in a project the ref grammar cannot read is labelled too", async () => {
  const a = lead(), name = "delegates+test";
  await kata(["projects", "create", name, "--json"]);
  const ref = `${name}#${(await kata(["create", "Plus ticket", "--project", name, "--json"])).issue.short_id}`;
  await kata(["close", ref, "--done", "--test", "true", "--message", "Closed by the pipe fixture; no work was done on this ticket at all.", "--json"], undefined, transcript(a.id));
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${ref} --wontfix --message x | tail -5`, cwd }, isError: false });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${ref}`]);
});

test("the lead is labelled with an issue it closes through MCP, once: a failed or a repeated MCP close labels nothing more", async () => {
  const a = lead(), mcp = kataMcp({ binary, cwd, env });
  try {
    const ticket = await ticketRef("MCP ticket");
    const close = { ref: ticket.split("#").pop()!, reason: "done", message: "Closed through MCP by the label fixture with enough words.", evidence: [{ type: "test", command: "bun test fixture" }] };
    const failed = await mcp.call("close", { ...close, ref: MISSING_ID });
    expect(failed.isError).toBe(true);
    await a.core.tools.result(a.ctx, { mcp: "mcp__kata__kata_close", isError: true, content: [{ type: "text", text: "404 issue_not_found: issue not found" }] });
    expect(labelsNow()).toEqual([]);
    const closed = await mcp.call("close", close);
    expect(closed.isError, JSON.stringify(closed)).toBeFalsy();
    await a.core.tools.result(a.ctx, { mcp: "mcp__kata__kata_close", isError: false, structuredContent: closed.structuredContent });
    await a.core.tools.idle(IDLE_MS);
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${ticket}`]);
    const repeated = await mcp.call("close", close);
    expect(repeated.structuredContent.changed).toBe(false);
    await a.core.tools.result(a.ctx, { mcp: "mcp__kata__kata_close", isError: false, structuredContent: repeated.structuredContent });
    expect(labelsNow()).toEqual([`omp:${a.id} kata=${ticket}`]);
  } finally { mcp.stop(); }
});

test("a delegate that closes its own issue labels its own session; the lead is not labelled with it", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the eta widget");
  await a.delegates.apply(a.started("eta", "Build the eta widget", { archiveId: "omp:eta-header" }));
  await a.delegates.apply({ type: "ranTool", id: "eta" });
  await closeByDelegate(ref, "mate-eta");
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" });
  await a.view();
  expect(labelsNow().sort()).toEqual([`omp:${a.id} kata=${parent}`, `omp:eta-header kata=${ref}`].sort());
});

test("a plugin-made close of the automatic parent labels nothing more", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget"]);
  await a.core.todo.apply(a.ctx, "done", { task: "Build the theta widget", message: "Built the theta widget and ran its fixture.", evidence: ["test:bun test fixture"] });
  await a.view();
  expect((await kata(["show", parent, "--json"])).issue.status).toBe("closed");
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("the off switch stops every label command; a spelling it cannot read leaves labelling on", async () => {
  for (const [value, runs] of [["off", 0], ["0", 0], ["false", 0], ["no", 0], ["maybe", 1]] as const) {
    agentsview.runs.length = 0;
    process.env.KATA_AGENTSVIEW_LABELS = value;
    try {
      const a = lead(); await a.plan([`Build the ${value} widget`, "Lead step"]);
        expect(agentsview.runs).toHaveLength(runs);
    } finally { delete process.env.KATA_AGENTSVIEW_LABELS; }
  }
});

test("a missing agentsview is tried once for the process and never mentioned to the model", async () => {
  agentsview.behavior = "missing";
  const a = lead(); await a.plan(["Build the iota widget", "Lead step"]);
  await a.delegates.apply(a.started("iota", "Build the iota widget", { archiveId: "omp:iota-header" }));
  await a.delegates.apply({ type: "ranTool", id: "iota" });
  const view = await a.view();
  expect(agentsview.runs).toHaveLength(1);
  expect(JSON.stringify(view)).not.toMatch(/agentsview|ENOENT/i);
});

test("a label command that exits 1 is ignored and not retried", async () => {
  agentsview.behavior = "exit1";
  const a = lead(); const parent = await a.plan(["Build the kappa widget", "Lead step"]);
  const ref = await childRef(parent, "Build the kappa widget");
  await a.delegates.apply(a.started("kappa", "Build the kappa widget", { archiveId: "omp:kappa-header" }));
  await a.delegates.apply({ type: "ranTool", id: "kappa" });
  await a.delegates.apply({ type: "ranTool", id: "kappa" });
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`, `omp:kappa-header kata=${ref}`]);
});

test("a label command that hangs holds back neither the plan call nor the delegate's tool use, and runs under the label timeout", async () => {
  agentsview.behavior = "hang";
  try {
    const a = lead();
    expect(await finishes(a.plan(["Build the lambda widget", "Lead step"]))).toBe(true);
    expect(agentsview.runs[0].timeout).toBe(LIMITS.agentsviewLabelMs);
    const task = await taskOf(planParent(await a.view()), "Build the lambda widget");
    await a.delegates.apply(a.started("lambda", "Build the lambda widget", { archiveId: "omp:lambda-header" }));
    expect(await finishes(a.delegates.apply({ type: "ranTool", id: "lambda" }))).toBe(true);
    expect(qref(task)).toContain(PROJECT);
  } finally { agentsview.release(); }
});

test("a Kata outage does not stop the label of a delegate that already holds its issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget", "Lead step"]);
  const ref = await childRef(parent, "Build the mu widget");
  await a.delegates.apply(a.started("mu", "Build the mu widget", { archiveId: "omp:mu-header" }));
  fault.unreachable = () => true;
  await a.delegates.apply({ type: "ranTool", id: "mu" });
  await a.core.tools.idle(IDLE_MS);
  expect(labelsNow().filter(l => l.startsWith("omp:mu-header"))).toEqual([`omp:mu-header kata=${ref}`]);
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

test("the lead is not labelled with a plan task it closes in its shell, by the qualified ref or by the bare id", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu widget", "Build the xi widget"]);
  const [nu, xi] = [await childRef(parent, "Build the nu widget"), await childRef(parent, "Build the xi widget")];
  for (const ref of [nu, xi]) await kata(["close", ref.split("#").pop()!, "--wontfix", "--message", "Closed by the shell fixture; no work was done on this task at all.", "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${nu} --wontfix --message x`, cwd }, isError: false });
  await a.core.tools.result(a.ctx, { shell: { command: `kata close ${xi.split("#").pop()} --wontfix --message x`, cwd }, isError: false });
  expect(labelsNow()).toEqual([`omp:${a.id} kata=${parent}`]);
});

test("a label killed at the time limit or failed is asked again; one that succeeded is not, and a session stops being asked at its cap", async () => {
  const outcomes: ({ code: number; killed?: boolean } | "throw")[] = [{ code: 0, killed: true }, { code: 1 }, "throw", { code: 0 }];
  let runs = 0;
  const labels = createLabels({
    run: async () => { runs++; const o = outcomes.shift() ?? { code: 0 }; if (o === "throw") throw new Error("boom"); return { stdout: "", ...o }; },
    enabled: () => true, debug: () => {}, cwd: () => "/neutral",
  });
  for (let i = 1; i <= 4; i++) { labels.request("omp:x", "proj#abcd"); await labels.idle(); }
  expect(runs).toBe(4);
  labels.request("omp:x", "proj#abcd"); await labels.idle();
  expect(runs).toBe(4);
  const attempts = 300;
  for (let i = 0; i < attempts; i++) { labels.request("omp:x", `proj#n${i}`); await labels.idle(); }
  const capped = runs;
  expect(capped).toBeLessThan(attempts);
  labels.request("omp:x", "proj#more"); await labels.idle();
  labels.request("omp:other", "proj#more"); await labels.idle();
  expect(runs).toBe(capped + 1);
});
