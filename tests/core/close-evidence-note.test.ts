import { expect, test } from "bun:test";
import path from "node:path";
import { createActorRecord, provenRuns } from "../../core/actor-record";
import { citedEvidence, citedTests } from "../../core/cited-tests";
import { kataShell } from "../../core/shell";
import { LIMITS } from "../../core/limits";
import { delegateContext } from "../../core/delegate-context";
import { MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// The note a done close earns when it cites a test command the plugin never saw its actor run, and the docs-only evidence order, at the host seam: tool results and guard calls in, notes and refusals out.
const { lead } = delegatesFixture();
const LS = { text: "ls", key: "ls" };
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

// A host says at each session start whether it continues an earlier session; the core does not guess from the saved entries (a host may keep none of the conversation).
const noteAfterStart = async (start: { resumed?: boolean } | undefined, early = false) => {
  const a = lead(undefined, undefined, undefined, undefined, undefined, {});
  if (early) await a.view();
  await a.core.session.start(a.ctx, start);
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await ran(a, close("bun test"));
  return told(a);
};

test("a start that says it is a resume, or says nothing, stays silent about a test it cannot know; a fresh one is noted", async () => {
  expect(await noteAfterStart({ resumed: false })).toContain("cites test:bun test");
  expect(await noteAfterStart({ resumed: true })).not.toContain("cites test:");
  expect(await noteAfterStart(undefined)).not.toContain("cites test:");
});

test("a session a mirrored list entered before its start event is completed by a start that says it is fresh, once the lead has run nothing", async () => {
  expect(await noteAfterStart({ resumed: false }, true)).toContain("cites test:bun test");
  expect(await noteAfterStart({ resumed: true }, true)).not.toContain("cites test:");
  const a = lead(undefined, undefined, undefined, undefined, undefined, {});
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await a.core.session.start(a.ctx, { resumed: false });
  await ran(a, close("bun test"));
  expect(await told(a)).not.toContain("cites test:");
});

test("a start that follows one that said nothing corrects it when it says fresh", async () => {
  const a = lead(undefined, undefined, undefined, undefined, undefined, {});
  await a.core.session.start(a.ctx);
  await a.core.session.start(a.ctx, { resumed: false });
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("a delegate that outlives the lead's new session is recorded incomplete: what it ran before the switch is not forgotten", async () => {
  const a = lead(undefined, undefined, undefined, undefined, undefined, { resumed: false });
  await a.plan(["Build the zeta widget"]);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  const sub = { cwd: a.ctx.cwd, agent: { kind: "sub", id: "zeta" }, sessionManager: { getSessionId: () => "zeta" } } as Ctx;
  await ran(a, "bun test", sub);
  const other = { ...a.ctx, sessionManager: { ...a.ctx.sessionManager, getSessionId: () => `${a.id}-next`, getBranch: () => [] } };
  await a.core.todo.apply(other, "view", {});
  await ran(a, "ls", sub);
  await ran(a, close("bun test"), sub);
  expect(a.core.tools.inbox(sub) ?? "").not.toContain("cites test:");
});

test("session.fresh completes a session left unknown without a new start, and only that session", async () => {
  const a = lead(undefined, undefined, undefined, undefined, undefined, {});
  await a.view();
  await a.core.session.fresh({ ...a.ctx, sessionManager: { ...a.ctx.sessionManager, getSessionId: () => "other" } });
  await a.core.session.fresh(a.ctx);
  await a.plan(["Task A"]);
  await ran(a, "ls");
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("a reset over the lost-set cap forgets actors with no record before a live delegate", () => {
  const record = createActorRecord();
  for (let i = 0; i < 5 * LIMITS.ranActorsMax; i++) record.record(`gone-${i}`, [LS]);
  record.reset(false);
  record.record("live", [LS]);
  record.reset(false);
  record.record("live", [{ text: "bun test", key: "bun\0test" }]);
  expect(record.known("live")).toBe(false);
});

test("the actor dropped for room is the least recently used one, never the lead that keeps working", async () => {
  const a = await started();
  const agent = (id: string) => ({ cwd: a.ctx.cwd, agent: { kind: "sub", id }, sessionManager: { getSessionId: () => id } }) as Ctx;
  for (let i = 0; i < 63; i++) await ran(a, "ls", agent(`filler-${i}`));
  await ran(a, "ls");
  await ran(a, "ls", agent("one-more"));
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("a variable-prefixed command is recorded once, so the limit covers its distinct commands", async () => {
  const a = await started();
  for (let i = 0; i < 150; i++) await ran(a, `FOO=1 echo ${i}`);
  await ran(a, close("bun test"));
  expect(await told(a)).toContain("cites test:bun test");
});

test("writes stop being collected once they are unknown", () => {
  const record = createActorRecord();
  for (let i = 0; i < LIMITS.ranPathsMax + 50; i++) record.wrote("a", [`docs/n${i}.md`]);
  expect(record.heldWrites("a")).toBe(0);
  record.wrote("a", ["docs/last.md"]);
  expect(record.heldWrites("a")).toBe(0);
  expect(record.docsOnly("a")).toBe(false);
  record.wrote("b", ["docs/one.md"]);
  record.wroteUnknown("b");
  record.wrote("b", ["docs/two.md"]);
  expect(record.heldWrites("b")).toBe(0);
  expect(record.docsOnly("b")).toBe(false);
});

test("a new session keeps the notes a delegate that outlives it was owed", async () => {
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
  expect(a.core.tools.inbox(sub) ?? "").toContain("cites test:bun test --again");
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

// What one passing shell command lets a later close cite, on the record alone: the cited command is noted unless the record holds it.
const shell = kataShell({ basename: path.basename, executable: "kata", vars: [] });
const citing = (command: string, cited: string, cwd?: string) => {
  const record = createActorRecord();
  record.record("", provenRuns(shell, command, cwd));
  const [close] = citedTests(shell, { shell: { command: `kata close demo#9 --done --message '${MESSAGE}' --test "${cited.replace(/"/g, '\\"')}"` } });
  return !record.ran("", close!.tests[0]!);
};

test("a test in a subshell, quoted or continued its own way, counts as run only when the shell's exit proves it", () => {
  for (const [command, cited, noted] of [
    ["(cd pkg && bun test)", "cd pkg && bun test", false],
    ["(cd pkg && bun test) && echo ok", "bun test", false],
    ["cd a && (cd pkg && (bun test))", "bun test", false],
    ["(bun test) 2>&1", "bun test", false],
    ["(\n  bun test\n)", "bun test", false],
    ["bun test \\\n  --grep \"two words\"", "bun test --grep 'two words'", false],
    ["(bun test) | tee log", "bun test", true],
    ["(bun test | tee log)", "bun test", true],
    ["(bun test) || true", "bun test", true],
    ["(bun test; true)", "bun test", true],
    ["(bun test); true", "bun test", true],
    ["(bun test) &", "bun test", true],
    ["(bun test &)", "bun test", true],
    ["! (bun test)", "bun test", true],
    ["true || (bun test)", "bun test", true],
    ["(true || (bun test))", "bun test", true],
    ["f() (bun test)", "bun test", true],
    ["x=(bun test)", "bun test", true],
    ["echo $(bun test)", "bun test", true],
    ["bun test --grep two words", "bun test --grep 'two words'", true],
  ] as const) expect(citing(command, cited), command).toBe(noted);
});

test("a run in one folder does not prove a cite that names another, and an unknown folder says nothing", () => {
  for (const [command, cited, noted, cwd] of [
    ["cd client && bun test", "cd server && bun test", true],
    ["cd /r/client && bun test", "cd server && bun test", true],
    ["bun test", "cd server && bun test", true, "/r/client"],
    ["(cd server && bun test)", "cd server && bun test", false],
    ["cd /r/server && bun test", "cd server && bun test", false],
    ["cd server && bun test", "cd /r/server && bun test", false],
    ["bun test", "cd server && bun test", false],
    ["bun test", "cd server && bun test", false, "/r/server"],
    ["cd client && bun test", "bun test", false],
    ["cd \"$D\" && bun test", "cd server && bun test", false],
    ["cd client && bun test", "cd ../server && bun test", false],
    ["cd C:/repo/pkg && bun test", "cd C:/repo/pkg && bun test", false, "C:/repo"],
  ] as const) expect(citing(command, cited, cwd), `${command} / ${cited}`).toBe(noted);
});

test("a shell result's subshell run and folder reach the note the close earns", async () => {
  const a = await started();
  await ran(a, "(cd client && bun test)");
  await ran(a, close("cd client && bun test"));
  expect(await told(a)).not.toContain("cites test:");
  await ran(a, close("cd server && bun test"));
  expect(await told(a)).toContain("cites test:cd server && bun test");
});

test("a passing command too long to keep leaves the record silent about every test", async () => {
  const a = await started();
  await ran(a, `bun test ${"x".repeat(LIMITS.ranTextMax)}`);
  await ran(a, close(`bun test ${"x".repeat(LIMITS.ranTextMax)}`));
  await ran(a, close("bun test --never"));
  expect(await told(a)).not.toContain("cites test:");
});

test("a todo done that cites a test nobody ran says so in its own result, to the lead and to a subagent", async () => {
  const a = lead();
  await a.plan(["Task A", "Build the zeta widget"]);
  await ran(a, "ls");
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Task A", message: MESSAGE, evidence: ["test:bun test"] });
  expect(done.failed).toBeUndefined();
  expect(done.text).toContain("cites test:bun test");
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  const sub = { cwd: a.ctx.cwd, agent: { kind: "sub", id: "zeta" }, sessionManager: { getSessionId: () => "zeta" } } as Ctx;
  await ran(a, "ls", sub);
  // A delegate closes its assigned issue with `kata close`; its `todo done` is for the steps of its own plan.
  const mine = a.core.delegate("zeta");
  expect((await mine.todo.apply(sub, "init", { items: ["Zeta sub step"] })).failed).toBeUndefined();
  const own = await mine.todo.apply(sub, "done", { task: "Zeta sub step", message: MESSAGE, evidence: ["test:bun test --sub"] });
  expect(own.failed).toBeUndefined();
  expect(own.text).toContain("cites test:bun test --sub");
});

test("a todo done's test that the shell would expand says nothing of the command it was", () => {
  expect(citedEvidence("demo#9", ["test:bun test $(ls a)", "test:bun test `ls a`"])).toEqual([]);
});
