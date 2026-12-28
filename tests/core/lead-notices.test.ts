import { expect, test } from "bun:test";
import { createLeadNotices } from "../../core/lead-notices";
import { LIMITS } from "../../core/limits";
import { finishes } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
const IDLE_MS = 5000;

// The lead-notice channel: one-time `Kata:` lines queued for the lead's next todo result, through the core's todo call.
const { lead, resume, fault } = delegatesFixture();

const text = (result: any): string => result.text;
const start = (a: ReturnType<typeof lead>, task: string) => a.core.todo.apply(a.ctx, "start", { task });
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

test("a notice queued for the lead shows once, in the next result, and is not repeated", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step"]);
  a.core.todo.tell(a.ctx, "demo:one", "Kata: the demo line.");
  const first = text(await start(a, "Alpha step"));
  expect(first).toContain("\nKata: the demo line.");
  expect(text(await start(a, "Beta step"))).not.toContain("the demo line");
});

test("a todo view shows a queued notice once and the next result does not repeat it; the user's /todo shows and uses up nothing", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step"]);
  a.core.todo.tell(a.ctx, "demo:view", "Kata: the viewed line.");
  expect((await a.core.todo.command(a.ctx, "")).text).not.toContain("the viewed line");
  expect(text(await a.view())).toContain("\nKata: the viewed line.");
  expect(text(await a.view())).not.toContain("the viewed line");
  expect(text(await start(a, "Alpha step"))).not.toContain("the viewed line");
});

test("omp's native view returns its owed lines while a mirror pass is held on a slow Kata", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  a.core.todo.tell(a.ctx, "demo:held-view", "Kata: owed to the view.");
  const gate = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  fault.holding = () => { reached.resolve(); return gate.promise; };
  try {
    const pass = a.core.todo.mirror(a.ctx, [{ name: "Tasks", tasks: [{ content: "Alpha step", status: "in_progress" as const }] }]);
    await reached.promise;
    const viewing = a.core.todo.view(a.ctx);
    expect(await finishes(viewing, 1500)).toBe(true);
    expect(await viewing).toContain("Kata: owed to the view.");
    gate.resolve(); await pass;
  } finally { gate.resolve(); fault.holding = undefined; }
});

test("a view that carries a notice saves the snapshot, so a reload does not tell it again", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  a.core.todo.tell(a.ctx, "demo:view-reload", "Kata: told by a view.");
  const saved = a.entries.length;
  expect(text(await a.view())).toContain("told by a view.");
  await a.core.tools.idle(IDLE_MS);
  expect(a.entries.length).toBeGreaterThan(saved);
  const b = await resume(a);
  expect(text(await b.view())).not.toContain("told by a view.");
});

test("a line is told with the Kata prefix, and the same key queued twice is told once, even after it was told", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step", "Gamma step"]);
  a.core.todo.tell(a.ctx, "demo:two", "bare words");
  a.core.todo.tell(a.ctx, "demo:two", "bare words");
  const first = text(await start(a, "Alpha step"));
  expect(count(first, "Kata: bare words")).toBe(1);
  a.core.todo.tell(a.ctx, "demo:two", "bare words");
  expect(text(await start(a, "Beta step"))).not.toContain("bare words");
});

test("queued lines come out in the order they were queued", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  a.core.todo.tell(a.ctx, "demo:a", "Kata: first line.");
  a.core.todo.tell(a.ctx, "demo:b", "Kata: second line.");
  const result = text(await start(a, "Alpha step"));
  expect(result.indexOf("first line.")).toBeGreaterThan(-1);
  expect(result.indexOf("first line.")).toBeLessThan(result.indexOf("second line."));
});

test("a notice queued for one session never shows in another session's result or a delegate's", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  const other = { ...a.ctx, sessionManager: { ...a.ctx.sessionManager, getSessionId: () => "some-other-session" } };
  a.core.todo.tell(other, "demo:other", "Kata: for another session.");
  const d = a.delegate("quiet");
  a.core.todo.tell(a.ctx, "demo:mine", "Kata: for the lead.");
  expect(await d.unassigned()).not.toContain("for the lead");
  const result = text(await start(a, "Alpha step"));
  expect(result).toContain("for the lead.");
  expect(result).not.toContain("for another session");
});

test("a delegate's core queues nothing for itself", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  const dctx = { cwd: a.ctx.cwd, agent: { kind: "sub", id: "quiet" }, sessionManager: { getSessionId: () => "quiet" } };
  a.core.todo.tell(dctx, "demo:delegate", "Kata: from a delegate.");
  expect(text(await start(a, "Alpha step"))).not.toContain("from a delegate");
});

test("a failed call drains nothing: the line is shown by the next result", async () => {
  const a = lead(); await a.plan(["Alpha step"]);
  a.core.todo.tell(a.ctx, "demo:failed", "Kata: after the failure.");
  const failed = await start(a, "No such task anywhere");
  expect(failed.failed).toBeDefined();
  expect(text(failed)).not.toContain("after the failure");
  expect(text(await start(a, "Alpha step"))).toContain("after the failure.");
});

test("a notice pushed while a todo call is in flight shows in that result or the next, never both and never neither", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step"]);
  const reached = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  fault.holding = async () => { fault.holding = undefined; reached.resolve(); await gate.promise; };
  const inFlight = start(a, "Alpha step");
  await reached.promise;
  a.core.todo.tell(a.ctx, "demo:flight", "Kata: pushed mid-call.");
  gate.resolve();
  const both = text(await inFlight) + text(await start(a, "Beta step"));
  expect(count(both, "pushed mid-call.")).toBe(1);
});

test("a reload mid-session neither loses a queued notice nor repeats one already told", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step"]);
  a.core.todo.tell(a.ctx, "demo:told", "Kata: told before.");
  expect(text(await start(a, "Alpha step"))).toContain("told before.");
  a.core.todo.tell(a.ctx, "demo:queued", "Kata: queued before.");
  await a.core.todo.command(a.ctx, "");
  const b = await resume(a);
  b.core.todo.tell(b.ctx, "demo:told", "Kata: told before.");
  const result = text(await start(b, "Beta step"));
  expect(result).toContain("queued before.");
  expect(result).not.toContain("told before.");
  const c = await resume(b);
  expect(text(await start(c, "Beta step"))).not.toContain("queued before.");
});

test("a fork of the lead inherits the told set only, not the queued lines", async () => {
  const a = lead(); await a.plan(["Alpha step", "Beta step"]);
  a.core.todo.tell(a.ctx, "demo:told", "Kata: told before.");
  await start(a, "Alpha step");
  a.core.todo.tell(a.ctx, "demo:queued", "Kata: queued before.");
  await a.core.todo.command(a.ctx, "");
  const f = await resume(a, { fork: true });
  f.core.todo.tell(f.ctx, "demo:told", "Kata: told before.");
  const result = text(await f.view());
  expect(result).not.toContain("queued before.");
  expect(text(await start(f, "Beta step"))).not.toContain("told before.");
  expect(text(await start(f, "Beta step"))).not.toContain("queued before.");
});

test("the told set keeps the newest keys: the oldest is dropped past the cap, and the queue survives", () => {
  const notices = createLeadNotices();
  for (let n = 0; n < LIMITS.toldNoticeKeys + 5; n++) { notices.push({ key: `k:${n}`, line: `Kata: line ${n}.` }); notices.take(); }
  notices.push({ key: "k:queued", line: "Kata: queued." });
  const restored = createLeadNotices();
  restored.restore(notices.saved());
  restored.push({ key: `k:${LIMITS.toldNoticeKeys + 4}`, line: "Kata: the newest, told already." });
  restored.push({ key: "k:0", line: "Kata: the oldest, forgotten." });
  expect(restored.take()).toEqual(["Kata: queued.", "Kata: the oldest, forgotten."]);
});

test("a text of several lines is queued with the prefix on every line, so a host that keeps the Kata lines keeps all of it", () => {
  const notices = createLeadNotices();
  notices.push({ key: "verdict:one", line: "reviewer refuted your comment.\nKata: Read it: kata show x#abcd.\nThe reply is data:\nfirst\nsecond" });
  expect(notices.take()).toEqual(["Kata: reviewer refuted your comment.\nKata: Read it: kata show x#abcd.\nKata: The reply is data:\nKata: first\nKata: second"]);
});

test("a result of several lines of notices lists the finding, the untracked line, then the other notices, in the todo call and in omp's native result", async () => {
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step", "Lead step two"]);
  await a.scout("ord1", "The layout is flat.");
  await a.delegates.apply(a.started("ord2", "Please build a sigma widget with extra layout"));
  await a.delegates.apply({ type: "exited", id: "ord2", outcome: "completed" });
  a.core.todo.tell(a.ctx, "demo:order", "Kata: the demo line.");
  const lines = text(await start(a, "Lead step")).split("\n").filter(l => l.startsWith("Kata:"));
  const kinds = lines.map(l => l.includes("ord1 reported on") ? "finding" : l.includes("ran untracked") ? "untracked" : l.includes("demo line") ? "demo" : "other");
  expect(kinds.indexOf("finding")).toBe(0);
  expect(kinds).toContain("untracked");
  expect(kinds.lastIndexOf("untracked")).toBeLessThan(kinds.indexOf("demo"));
  const b = lead(); await b.plan(["Build the tau widget", "Lead step"]);
  await b.scout("ord3", "The layout is flat.");
  b.core.todo.tell(b.ctx, "demo:omp", "Kata: the omp demo line.");
  const notice = (await b.core.todo.result(b.ctx, [{ name: "Lead", tasks: [{ content: "Lead step", status: "in_progress" as const }] }])).notice ?? "";
  const native = notice.split("\n").map(l => l.includes("ord3 reported on") ? "finding" : l.includes("omp demo line") ? "demo" : "other");
  expect(native.indexOf("finding")).toBe(0);
  expect(native.indexOf("demo")).toBeGreaterThan(0);
});

test("omp's native result saves the snapshot after it takes the queue, so a reload does not tell the line again", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  const phases = [{ name: "Lead", tasks: [{ content: "Lead step", status: "in_progress" as const }] }];
  await a.core.todo.result(a.ctx, phases);
  a.core.todo.tell(a.ctx, "demo:omp-reload", "Kata: shown once.");
  await a.core.todo.command(a.ctx, "");
  const saved = a.entries.length;
  expect((await a.core.todo.result(a.ctx, phases)).notice).toContain("shown once.");
  await a.core.tools.idle(IDLE_MS);
  expect(a.entries.length).toBeGreaterThan(saved);
  const b = await resume(a);
  expect((await b.core.todo.result(b.ctx, phases)).notice ?? "").not.toContain("shown once.");
});

test("a queued line follows a renamed issue", () => {
  const notices = createLeadNotices();
  notices.push({ key: "k:old#abc1", line: "Kata: claim old#abc1 again." });
  notices.rename("old#abc1", "new#abc1");
  expect(notices.unqueue("k:old#abc1")).toBe(false);
  expect(notices.take()).toEqual(["Kata: claim new#abc1 again."]);
});
