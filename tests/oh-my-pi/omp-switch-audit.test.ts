import { afterEach, expect, test } from "bun:test";
import { eventually, holdNext } from "../support/kata-fixture";
import { writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execKata } from "../../core/node-host";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { v2Fixture } from "./v2-fixture";

// omp emits no shutdown for the session a `/new` or `/resume` leaves: its `session_before_switch` runs the end-of-session audit of the session's automatic parents.
const { host, show, sessionParents, throttledClose } = v2Fixture();
type Host = ReturnType<typeof host>;
const apps: Host[] = [];
const closed = new Map<Host, (string | undefined)[]>();
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

// `before`: the host's hook ahead of each Kata call the fake runs.
async function start(before?: (args: string[], opts: any) => Promise<unknown>): Promise<Host> {
  // Every close the plugin spawns itself, with the transcript session its environment names.
  const closes: (string | undefined)[] = [];
  const app = host({ transcript: true, before, execKata: (...call: Parameters<typeof execKata>) => { const [, args, options] = call; if (args[0] === "close") closes.push(options.env?.KATA_TRANSCRIPT_SESSION_ID); return execKata(...call); } });
  apps.push(app); closed.set(app, closes);
  await app.event("session_start"); await app.contractReady;
  return app;
}
// An untracked subagent's report on the session's automatic parent, which holds no child: returns the parent.
async function leaveReport(app: Host, id: string, text = "The layout is flat."): Promise<string> {
  const sid = app.sid;
  await app.call({ op: "view" });
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "started", description: "Survey the layout" });
  await app.emit("task:subagent:event", { id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } } });
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "completed", description: "Survey the layout" });
  let parent = "";
  await eventually(async () => {
    const [found] = await sessionParents(sid, true);
    parent = found?.qualified_id ?? "";
    return !!found && ((await show(parent)).comments ?? []).some((c: any) => c.body.startsWith("Report from subagent"));
  }, true);
  return parent;
}
const reports = async (parent: string) => ((await show(parent)).comments ?? []).filter((c: any) => c.body.startsWith("Report from subagent")).length;
const status = async (parent: string) => (await show(parent)).issue.status;
// Work queued behind the switch: it ends once the switch's audit and bind have.
const settled = (app: Host) => app.call({ op: "view" });

test("an untracked subagent's long report is posted whole, through the route that carries stdin", async () => {
  const app = await start();
  const text = "r".repeat(50_000);
  const parent = await leaveReport(app, "long-report-scout", text);
  expect(((await show(parent)).comments as any[]).some(c => c.body.startsWith("Report from subagent") && c.body.endsWith(text))).toBe(true);
});

test("a switch to a new session closes the leaving session's report-only parent as wontfix, as the leaving session", async () => {
  const app = await start();
  const left = app.sid;
  const parent = await leaveReport(app, "switch-scout-new");
  expect(await status(parent)).toBe("open");
  await app.switchSession("omp-switch-audit-new");
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(closed.get(app)).toEqual([left]);
  expect(await sessionParents(app.sid, true)).toEqual([]);
});

test("the audit also runs when a list reaches the new session before its session_switch", async () => {
  const app = await start();
  const left = app.sid;
  const parent = await leaveReport(app, "switch-scout-early");
  await app.switchSession("omp-switch-audit-early", { listFirst: true });
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(closed.get(app)).toEqual([left]);
});

test("a resume into a session with its own plan closes the leaving session's parent and leaves the target's alone", async () => {
  const app = await start();
  const first = app.sid!;
  const own = await app.init(["Own task", "Second"]);
  await app.switchSession("omp-switch-audit-other");
  await settled(app);
  const parent = await leaveReport(app, "switch-scout-resume");
  const other = app.sid;
  await app.switchSession(first, { resume: true });
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(closed.get(app)).toEqual([other]);
  expect(await status(own)).toBe("open");
  expect((await sessionParents(first, true)).map((p: any) => p.qualified_id)).toEqual([own]);
});

test("a switch to the session's own fork leaves its parent open", async () => {
  const app = await start();
  const parent = await leaveReport(app, "switch-scout-fork");
  await app.switchSession("omp-switch-audit-fork", { fork: true });
  await settled(app);
  expect(await status(parent)).toBe("open");
});

test("a delegate still running at the switch keeps the leaving session's parent open", async () => {
  const app = await start();
  const parent = await leaveReport(app, "switch-scout-x");
  await app.emit("task:subagent:lifecycle", { id: "switch-scout-y", agent: "scout", status: "started", description: "Survey the build" });
  await app.switchSession("omp-switch-audit-running");
  await settled(app);
  expect(await status(parent)).toBe("open");
  expect(closed.get(app)).toEqual([]);
});

test("a switch that another extension cancels leaves the session going on with its parent closed, and the next report is commented on that closed parent", async () => {
  const app = await start();
  const sid = app.sid;
  const parent = await leaveReport(app, "switch-scout-cancelled");
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  await app.call({ op: "view" });
  await app.emit("task:subagent:lifecycle", { id: "switch-scout-after", agent: "scout", status: "started", description: "Survey the tests" });
  await app.emit("task:subagent:event", { id: "switch-scout-after", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "The tests are flat." }] } } });
  await app.emit("task:subagent:lifecycle", { id: "switch-scout-after", agent: "scout", status: "completed", description: "Survey the tests" });
  await eventually(async () => await reports(parent), 2);
  expect((await sessionParents(sid, true)).map((p: any) => [p.qualified_id, p.status])).toEqual([[parent, "closed"]]);
});

test("a switch with a task close held back by Kata's limit releases the other tasks it holds", async () => {
  const { app, lift } = throttledClose();
  apps.push(app);
  await app.event("session_start"); await app.contractReady;
  const parent = await app.init(["Held task", "Dropped task"]);
  await app.call({ op: "start", task: "Held task" });
  await app.call({ op: "drop", task: "Dropped task" });
  const held = (await show(parent)).children.find((c: any) => c.title === "Held task");
  const dropped = (await show(parent)).children.find((c: any) => c.title === "Dropped task");
  expect(held.metadata["todo.session"]).toBe(app.sid);
  await app.switchSession("omp-switch-audit-throttle");
  await settled(app);
  // The switch's bind waits only so long; the release of the session's marks completes in the queue after it.
  await eventually(async () => (await show(parent)).children.find((c: any) => c.uid === held.uid).metadata["todo.session"], undefined);
  const after = (await show(parent)).children;
  expect(after.find((c: any) => c.uid === dropped.uid).status).toBe("open");
  lift();
});

test("a close of the leaving session that runs after omp stopped waiting for it still carries that session", async () => {
  const slow = holdNext(args => args[0] === "show");
  const app = await start(slow.before);
  const left = app.sid;
  const parent = await leaveReport(app, "switch-scout-slow");
  const limits = LIMITS as { shutdownMs: number }, waited = limits.shutdownMs;
  limits.shutdownMs = 200;
  slow.arm();
  try {
    const switching = app.switchSession("omp-switch-audit-slow");
    await slow.entered;
    await Bun.sleep(600);
    slow.release();
    await switching;
  } finally { limits.shutdownMs = waited; }
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(closed.get(app)).toEqual([left]);
});

test("a resume of the session itself audits nothing", async () => {
  const app = await start();
  const parent = await leaveReport(app, "switch-scout-itself");
  await app.switchSession(app.sid!, { resume: true });
  await settled(app);
  expect(await status(parent)).toBe("open");
  expect(closed.get(app)).toEqual([]);
});

test("a resume into the session's own earlier fork audits nothing", async () => {
  const app = await start();
  const current = app.ctx.sessionManager.getSessionFile();
  const parent = await leaveReport(app, "switch-scout-own-fork");
  writeFileSync(`${dirname(current)}/omp-switch-audit-own-fork.jsonl`, `${JSON.stringify({ type: "session", version: 3, id: "omp-switch-audit-own-fork", parentSession: current })}\n`);
  await app.switchSession("omp-switch-audit-own-fork", { resume: true });
  await settled(app);
  expect(await status(parent)).toBe("open");
  expect(closed.get(app)).toEqual([]);
});

test("a switch behind the session's queued work gives the audit up after the start wait and leaves the parent open", async () => {
  const hold = holdNext();
  const app = await start(hold.before);
  const parent = await leaveReport(app, "switch-scout-giveup");
  const limits = LIMITS as { switchAuditStartMs: number };
  const waited = limits.switchAuditStartMs;
  limits.switchAuditStartMs = 300;
  hold.arm();
  // A second subagent's report is being posted: its Kata calls hold the session's queue.
  await app.emit("task:subagent:lifecycle", { id: "switch-scout-giveup-2", agent: "scout", status: "started", description: "Survey the tests" });
  await app.emit("task:subagent:event", { id: "switch-scout-giveup-2", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "The tests are flat." }] } } });
  await app.emit("task:subagent:lifecycle", { id: "switch-scout-giveup-2", agent: "scout", status: "completed", description: "Survey the tests" });
  await hold.entered;
  try {
    const began = performance.now();
    await app.switchSession("omp-switch-audit-giveup");
    expect(performance.now() - began).toBeLessThan(300 + 5000);
  } finally { limits.switchAuditStartMs = waited; hold.release(); }
  await settled(app);
  expect(await status(parent)).toBe("open");
  expect(closed.get(app)).toEqual([]);
});

test("a resume into a fork whose header names the session by id audits nothing", async () => {
  const app = await start();
  const current = app.ctx.sessionManager.getSessionFile();
  const parent = await leaveReport(app, "switch-scout-fork-by-id");
  writeFileSync(`${dirname(current)}/omp-switch-audit-fork-id.jsonl`, `${JSON.stringify({ type: "session", version: 3, id: "omp-switch-audit-fork-id", parentSession: app.sid })}\n`);
  await app.switchSession("omp-switch-audit-fork-id", { resume: true });
  await settled(app);
  expect(await status(parent)).toBe("open");
  expect(closed.get(app)).toEqual([]);
});
