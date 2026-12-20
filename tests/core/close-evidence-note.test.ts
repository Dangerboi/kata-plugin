import { expect, test } from "bun:test";
import { delegateContext } from "../../core/delegate-context";
import { MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// The note a done close earns when it cites a test command the plugin never saw its actor run, and the docs-only evidence order, at the host seam: tool results and guard calls in, notes and refusals out.
const { lead } = delegatesFixture();
type Lead = ReturnType<typeof lead>;
type Ctx = Lead["ctx"];

const ran = (a: Lead, command: string, ctx: Ctx = a.ctx, options: { isError?: boolean } = {}) =>
  a.core.tools.result(ctx, { shell: { command }, isError: options.isError ?? false, content: [{ type: "text", text: "" }], details: { exitCode: options.isError ? 1 : 0 } } as any);
const close = (test: string, prefix = "") => `${prefix}kata close demo#9 --done --message '${MESSAGE}' --test '${test}'`;
const told = async (a: Lead) => (await a.core.todo.apply(a.ctx, "view", {})).text;
const bareDone = (a: Lead) => a.core.todo.apply(a.ctx, "done", { task: "Task A", message: MESSAGE, evidence: [] });
const started = async () => { const a = lead(); await a.plan(["Task A"]); await ran(a, "ls"); return a; };

test("the lead is told, never refused, when a close cites a test it did not run, and the note names what it did run", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, "bun tests/run.ts ./tests/core/x.test.ts");
  await ran(a, close("bun tests/run.ts   ./tests/core/x.test.ts"));
  expect(await told(a)).not.toContain("cites test:");
  await ran(a, close("bun test --coverage"));
  const text = await told(a);
  expect(text).toContain("cites test:bun test --coverage");
  expect(text).toContain("bun tests/run.ts ./tests/core/x.test.ts");
});

for (const earlier of ['echo "bun test"', 'grep -r "bun test" docs', "bun test || true", "bun test | tee log", "bun test; true", "kata close demo#9 --done --message 'x' --test 'bun test'"]) {
  test(`${earlier} is no run of bun test`, async () => {
    const a = await started();
    await ran(a, earlier);
    await ran(a, close("bun test"));
    expect(await told(a)).toContain("cites test:bun test");
  });
}

test("only a link the exit proves counts: bun test && close is silent, bun test; close is noted", async () => {
  const a = await started();
  await ran(a, `bun test && ${close("bun test")}`);
  expect(await told(a)).not.toContain("cites test:");
  const b = await started();
  await ran(b, `bun test; ${close("bun test")}`);
  expect(await told(b)).toContain("cites test:bun test");
});

for (const prefix of ["FOO=1 ", "env FOO=1 ", "time ", "command "]) {
  test(`a close written with the prefix "${prefix}" does not count its own text as run`, async () => {
    const a = await started();
    await ran(a, close("bun test", prefix));
    expect(await told(a)).toContain("cites test:bun test");
  });
}

test("a failed close is not noted, and a failed command was never run", async () => {
  const a = await started();
  await ran(a, "bun test", a.ctx, { isError: true });
  await ran(a, close("bun test"), a.ctx, { isError: true });
  expect(await told(a)).not.toContain("cites test:");
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("an actor with nothing recorded gets no note", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ran(a, close("bun test"));
  expect(await told(a)).not.toContain("cites test:");
});

test("a record that dropped old commands says nothing, and neither does a resumed session", async () => {
  const control = await started();
  for (let i = 0; i < 5; i++) await ran(control, `echo ${i}`);
  await ran(control, close("bun test"));
  expect(await told(control)).toContain("cites test:bun test");
  const a = await started();
  for (let i = 0; i < 205; i++) await ran(a, `echo ${i}`);
  await ran(a, close("bun test"));
  expect(await told(a)).not.toContain("cites test:");
  const first = lead();
  await first.plan(["Task A"]);
  const resumed = lead({ entries: first.entries, id: first.id });
  await resumed.view();
  await ran(resumed, "ls");
  await ran(resumed, close("bun test"));
  expect(await told(resumed)).not.toContain("cites test:");
});

test("a resumed lead says nothing, a subagent that starts after the resume is recorded whole, and an actor dropped for room is the only one that falls silent", async () => {
  const first = lead();
  await first.plan(["Build the zeta widget"]);
  const resumed = lead({ entries: first.entries, id: first.id });
  await resumed.view();
  await ran(resumed, "ls");
  await ran(resumed, close("bun test"));
  expect(await told(resumed)).not.toContain("cites test:");
  await resumed.delegates.apply(resumed.started("zeta", "Build the zeta widget"));
  const agent = (id: string) => ({ cwd: resumed.ctx.cwd, agent: { kind: "sub", id }, sessionManager: { getSessionId: () => id } }) as Ctx;
  await ran(resumed, "ls", agent("zeta"));
  await ran(resumed, close("bun test"), agent("zeta"));
  expect(resumed.core.tools.inbox(agent("zeta"))).toContain("cites test:bun test");
  await ran(resumed, "ls", agent("early"));
  for (let i = 0; i < 70; i++) await ran(resumed, "ls", agent(`filler-${i}`));
  await ran(resumed, close("bun test --fresh"), agent("filler-69"));
  expect(resumed.core.tools.inbox(agent("filler-69"))).toContain("cites test:bun test --fresh");
  await ran(resumed, "ls", agent("early"));
  await ran(resumed, close("bun test --early"), agent("early"));
  expect(resumed.core.tools.inbox(agent("early")) ?? "").not.toContain("cites test:");
});

test("a variable-prefixed command is recorded once, so the limit covers its distinct commands", async () => {
  const a = await started();
  for (let i = 0; i < 150; i++) await ran(a, `FOO=1 echo ${i}`);
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("writes stop being collected once they are unknown", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await a.core.tools.refGuard(a.ctx, { shell: { command: "tee out.txt" } });
  for (let i = 0; i < 150; i++) await a.core.tools.refGuard(a.ctx, { changes: [{ file: `docs/n${i}.md`, text: "w" }] });
  expect((await bareDone(a)).text).not.toContain("only docs or data");
});

test("a new session clears the notes a delegate was owed", async () => {
  const a = lead();
  await a.plan(["Build the zeta widget"]);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  const sub = { cwd: a.ctx.cwd, agent: { kind: "sub", id: "zeta" }, sessionManager: { getSessionId: () => "zeta" } } as Ctx;
  await ran(a, "ls", sub);
  await ran(a, close("bun test"), sub);
  expect(a.core.tools.inbox(sub)).toContain("cites test:bun test");
  await ran(a, close("bun test --again"), sub);
  const other = { ...a.ctx, sessionManager: { ...a.ctx.sessionManager, getSessionId: () => `${a.id}-next`, getBranch: () => [] } };
  await a.core.todo.apply(other, "view", {});
  expect(a.core.tools.inbox(sub) ?? "").not.toContain("cites test:");
});

test("an MCP close with a test the lead never ran is told to the lead too, without saying the close stands", async () => {
  const a = await started();
  const input = { ref: "demo#9", reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "wc -l x" }] };
  a.core.tools.advise(a.ctx, { mcp: { tool: "mcp__kata_close", input } });
  const text = await told(a);
  expect(text).toContain("cites test:wc -l x");
  expect(text).not.toContain("close stands");
});

test("a refused done after docs-only edits names external and reviewed evidence before a test, and a shell write takes the hint back", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  expect((await bareDone(a)).text).not.toContain("only docs or data");
  await a.core.tools.refGuard(a.ctx, { changes: [{ file: "docs/guide.md", text: "words" }] });
  const docs = await bareDone(a);
  expect(docs.failed).toBeTruthy();
  expect(docs.text).toMatch(/external:[^.]*--reviewed[^.]*before a test/);
  for (const command of ["echo x > src/a.ts", "sed -i s/a/b/ src/a.ts", "tee out.txt", "git apply fix.patch", "mv a b", "cp a b", "./build.sh"]) {
    const b = lead();
    await b.plan(["Task A"]);
    await b.core.tools.refGuard(b.ctx, { changes: [{ file: "docs/guide.md", text: "words" }] });
    await b.core.tools.refGuard(b.ctx, { shell: { command } });
    expect((await bareDone(b)).text, command).not.toContain("only docs or data");
  }
  const c = lead();
  await c.plan(["Task A"]);
  await c.core.tools.refGuard(c.ctx, { changes: [{ file: "docs/guide.md", text: "words" }] });
  await c.core.tools.refGuard(c.ctx, { shell: { command: "git diff --stat && grep -r x docs" } });
  expect((await bareDone(c)).text).toContain("only docs or data");
});

test("a subagent's refused done reads the writes recorded under its own id, and says to leave the issue open when work remains", async () => {
  const a = lead();
  await a.plan(["Build the zeta widget", "Lead step"]);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  const sub = { cwd: a.ctx.cwd, agent: { kind: "sub", id: "zeta" }, sessionManager: { getSessionId: () => "zeta" } } as Ctx;
  const own = a.core.delegate("zeta");
  expect((await own.todo.apply(sub, "init", { items: ["Zeta sub step"] })).failed).toBeUndefined();
  const done = () => own.todo.apply(sub, "done", { task: "Zeta sub step", message: MESSAGE, evidence: [] });
  const first = await done();
  expect(first.failed).toBeTruthy();
  expect(first.text).not.toContain("only docs or data");
  expect(first.text).toContain("leave the issue open for the lead");
  await a.core.tools.refGuard(sub, { changes: [{ file: "docs/notes.md", text: "words" }] });
  expect((await done()).text).toMatch(/external:[^.]*--reviewed[^.]*before a test/);
  await a.core.tools.refGuard(sub, { shell: { command: "cat a.md > b.ts" } });
  expect((await done()).text).not.toContain("only docs or data");
  // The lead's own record is not the subagent's.
  expect((await bareDone(a)).text).not.toContain("only docs or data");
});

test("the guard never rejects, whatever the call it records", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await expect(a.core.tools.refGuard(a.ctx, { changes: [{ patch: null }] } as any)).resolves.toBeUndefined();
  await expect(a.core.tools.refGuard(a.ctx, { shell: { command: null } } as any)).resolves.toBeUndefined();
});

test("a delegate's brief tells it to leave its issue open when its report lists work that remains", () => {
  const brief = delegateContext("kata", "Writer", "demo#9", "mate", { workspace: "/w", parent: "demo#1" } as any);
  expect(brief).toMatch(/report lists work that remains, leave the issue open for the lead/);
});
