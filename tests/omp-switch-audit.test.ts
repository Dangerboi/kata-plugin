import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// omp emits no shutdown for the session a `/new` or `/resume` leaves: the switch runs its end-of-session audit.
const { host, show, sessionParents } = v2Fixture();
type Host = ReturnType<typeof host>;

async function leadWithReport(id: string): Promise<{ app: Host; parent: string }> {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "started", description: "Survey the layout" });
  await app.call({ op: "view" });
  await app.emit("task:subagent:event", { id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "The layout is flat." }] } } });
  await app.emit("task:subagent:lifecycle", { id, agent: "scout", status: "completed", description: "Survey the layout" });
  const parent = await (async () => { for (let i = 0; i < 100; i++) { const [p] = await sessionParents(app.sid, true); if (p) return p.qualified_id as string; await Bun.sleep(50); } throw new Error("no automatic parent"); })();
  for (let i = 0; i < 100 && !((await show(parent)).comments ?? []).some((c: any) => c.body.startsWith("Report from subagent")); i++) await Bun.sleep(50);
  return { app, parent };
}

test("a switch to a new session closes the leaving session's report-only automatic parent as wontfix", async () => {
  const { app, parent } = await leadWithReport("switch-scout-new");
  expect((await show(parent)).issue.status).toBe("open");
  await app.switchSession("omp-switch-audit-new");
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  await app.event("session_shutdown");
});

test("a switch to the session's own fork leaves its automatic parent open", async () => {
  const { app, parent } = await leadWithReport("switch-scout-fork");
  await app.switchSession("omp-switch-audit-fork", { fork: true });
  expect((await show(parent)).issue.status).toBe("open");
  await app.event("session_shutdown");
});
