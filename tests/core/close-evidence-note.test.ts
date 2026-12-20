import { expect, test } from "bun:test";
import { delegateContext } from "../../core/delegate-context";
import { MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// The note a done close earns when it cites a test command the plugin never saw its actor run: the record per actor, the close it reads, and who is told.
const { lead, kata } = delegatesFixture();
type Lead = ReturnType<typeof lead>;

const ran = (a: Lead, command: string, ctx: Lead["ctx"] = a.ctx, options: { isError?: boolean } = {}) =>
  a.core.tools.result(ctx, { shell: { command }, isError: options.isError ?? false, content: [{ type: "text", text: "" }], details: { exitCode: options.isError ? 1 : 0 } } as any);
const closes = (a: Lead, command: string, ctx: Lead["ctx"] = a.ctx) => a.core.tools.refGuard(ctx, { shell: { command } });
const close = (test: string, ref = "demo#9") => `kata close ${ref} --done --message '${MESSAGE}' --test '${test}'`;
const told = async (a: Lead) => (await a.core.todo.apply(a.ctx, "view", {})).text;

test("the lead is told, never refused, when a close cites a test it did not run, and the note names what it did run", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, "bun tests/run.ts ./tests/core/x.test.ts");
  expect(await closes(a, close("bun tests/run.ts ./tests/core/x.test.ts"))).toBeUndefined();
  expect(await told(a)).not.toContain("cites test:");
  expect(await closes(a, close("bun test --coverage"))).toBeUndefined();
  const text = await told(a);
  expect(text).toContain("cites test:bun test --coverage");
  expect(text).toContain("bun tests/run.ts ./tests/core/x.test.ts");
});

test("a command that failed was never run, and a test earlier in the closing command's own chain was", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await ran(a, "bun test", a.ctx, { isError: true });
  await closes(a, `bun lint && ${close("bun lint")}`);
  expect(await told(a)).not.toContain("cites test:bun lint");
  await closes(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test,");
});

test("an actor with nothing recorded gets no note", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await closes(a, close("bun test"));
  expect(await told(a)).not.toContain("cites test:");
});

test("a delegate is judged by its own runs, not the lead's, and told with its next tool result", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  const sub = { ...a.ctx, agent: { kind: "sub", id: "agent-7" } };
  await ran(a, "bun test lead-only");
  await ran(a, "wc -l notes.md", sub);
  expect(await closes(a, close("bun test lead-only"), sub)).toBeUndefined();
  const note = a.core.tools.inbox(sub);
  expect(note).toContain("cites test:bun test lead-only");
  expect(note).toContain("wc -l notes.md");
  expect(a.core.tools.inbox(sub) ?? "").not.toContain("cites test:");
  expect(await told(a)).not.toContain("cites test:");
  await closes(a, close("wc -l notes.md"), sub);
  expect(a.core.tools.inbox(sub) ?? "").not.toContain("cites test:");
});

test("an MCP close with a test the lead never ran is told to the lead too", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, "ls");
  const input = { ref: "demo#9", reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "wc -l x" }] };
  a.core.tools.advise(a.ctx, { mcp: { tool: "mcp__kata_close", input } });
  expect(await told(a)).toContain("cites test:wc -l x");
});

test("work that wrote only docs or data is told to cite external or reviewed evidence first; none written leaves the order alone", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await closes(a, close("bun test"));
  expect(await told(a)).not.toContain("touched only docs");
  await a.core.tools.refGuard(a.ctx, { changes: [{ file: "docs/guide.md", text: "words" }] });
  await closes(a, close("bun lint"));
  const text = await told(a);
  expect(text).toContain("cites test:bun lint");
  expect(text).toContain("only docs or data");
  expect(text).toContain("--reviewed");
});

test("a refused done after docs-only edits names external and reviewed evidence before a test", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  const code = await a.core.todo.apply(a.ctx, "done", { task: "Task A", message: MESSAGE, evidence: [] });
  expect(code.failed).toBeTruthy();
  expect(code.text).not.toContain("only docs or data");
  await a.core.tools.refGuard(a.ctx, { changes: [{ file: "docs/guide.md", text: "words" }] });
  const docs = await a.core.todo.apply(a.ctx, "done", { task: "Task A", message: MESSAGE, evidence: [] });
  expect(docs.failed).toBeTruthy();
  expect(docs.text).toContain("only docs or data");
  expect(docs.text).toMatch(/external:[^.]*--reviewed[^.]*before a test/);
});

test("a delegate's brief tells it to leave its issue open when its report lists work that remains", () => {
  const brief = delegateContext("kata", "Writer", "demo#9", "mate", { workspace: "/w", parent: "demo#1" } as any);
  expect(brief).toMatch(/report lists work that remains, leave the issue open for the lead/);
});

void kata;
