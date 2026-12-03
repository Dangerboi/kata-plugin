import { afterEach, expect, test } from "bun:test";
import { eventually } from "./kata-fixture";
import { execKata } from "../core/node-host";
import { v2Fixture } from "./v2-fixture";

// omp emits no shutdown for the session a `/new` or `/resume` leaves, so the switch ends it: the end-of-session audit of its automatic parents.
const { host, show, sessionParents } = v2Fixture();
type Host = ReturnType<typeof host>;
const apps: Host[] = [];
const closed = new Map<Host, (string | undefined)[]>();
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

async function start(): Promise<Host> {
  // Every close the plugin spawns itself, with the transcript session its environment names.
  const closes: (string | undefined)[] = [];
  const app = host({ transcript: true, execKata: (...call: Parameters<typeof execKata>) => { const [, args, options] = call; if (args[0] === "close") closes.push(options.env?.KATA_TRANSCRIPT_SESSION_ID); return execKata(...call); } });
  apps.push(app); closed.set(app, closes);
  await app.event("session_start"); await app.contractReady;
  return app;
}
// An untracked subagent's report on the session's automatic parent, which holds no child: returns the parent.
async function leaveReport(app: Host, id: string): Promise<string> {
  const sid = app.sid;
  await app.call({ op: "view" });
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "started", description: "Survey the layout" });
  await app.emit("task:subagent:event", { id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "The layout is flat." }] } } });
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "completed", description: "Survey the layout" });
  let parent = "";
  await eventually(async () => {
    const [found] = await sessionParents(sid, true);
    parent = found?.qualified_id ?? "";
    return !!found && ((await show(parent)).comments ?? []).some((c: any) => c.body.startsWith("Report from subagent"));
  }, true);
  return parent;
}
const status = async (parent: string) => (await show(parent)).issue.status;
// Work queued behind the switch: it ends once the switch's audit and bind have.
const settled = (app: Host) => app.call({ op: "view" });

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
  const parent = await leaveReport(app, "switch-scout-early");
  await app.switchSession("omp-switch-audit-early", { listFirst: true });
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
});

test("a resume into a session with its own plan closes the leaving session's parent and leaves the target's alone", async () => {
  const app = await start();
  const first = app.sid!;
  const own = await app.init(["Own task", "Second"]);
  await app.switchSession("omp-switch-audit-other");
  await settled(app);
  const parent = await leaveReport(app, "switch-scout-resume");
  await app.switchSession(first);
  await settled(app);
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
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
