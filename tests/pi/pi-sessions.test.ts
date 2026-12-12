import { expect, test } from "bun:test";
import { execCommand } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/exec.js";
import { eventually, holdKata, shortened, until } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/pi/core/limits";
import { piFixture } from "./pi-fixture";

// Close transcripts and ownership of tasks across leads, reloads and forks.
const { home, events, show, text, closesOf, host, evidence, message } = piFixture();

// KATA_HOME is the one routing variable the fixture does not scrub, so a test that reaches the store through pi's real exec sets it and puts it back.
const withKataHome = async (body: () => Promise<void>) => {
  const previousHome = process.env.KATA_HOME; process.env.KATA_HOME = home;
  try { await body(); } finally { if (previousHome === undefined) delete process.env.KATA_HOME; else process.env.KATA_HOME = previousHome; }
};
const realExec = (file: string, args: string[], opts: { cwd: string }) => execCommand(file, args, opts.cwd, opts);

test("pi sets its transcript identity on start, a child replaces the inherited one, a shutdown leaves the next session's", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  expect([process.env.KATA_TRANSCRIPT_AGENT, process.env.KATA_TRANSCRIPT_SESSION_ID]).toEqual(["pi", lead.sid]);
  const child = await host(); await child.event("session_start", { reason: "startup" });
  expect(process.env.KATA_TRANSCRIPT_SESSION_ID).toBe(child.sid);
  await lead.event("session_shutdown", { reason: "new" });
  expect([process.env.KATA_TRANSCRIPT_AGENT, process.env.KATA_TRANSCRIPT_SESSION_ID]).toEqual(["pi", child.sid]);
});

test("pi leaves the close transcript switch to Kata's config at session start and keeps a value the user set", async () => {
  await (await host()).event("session_start", { reason: "startup" });
  expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBeUndefined();
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "false";
  await (await host()).event("session_start", { reason: "startup" });
  expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBe("false");
});

test("pi keeps an empty KATA_CLOSE_TRANSCRIPT_ENABLED as '' and a close through its real exec records no session, so Kata's config decides", async () => {
  const exec = realExec;
  await withKataHome(async () => {
    process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "";
    const app = await host({ exec });
    await app.event("session_start", { reason: "startup" });
    expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBe("");
    const ref = await app.init(["Empty switch transcript task"]);
    const done = await app.call({ op: "done", task: "Empty switch transcript task", message, evidence });
    expect(done.isError, done.content?.[0]?.text).toBeUndefined();
    const child = (await show(ref)).children[0];
    const closes = await closesOf(child.short_id);
    expect(closes).toHaveLength(1);
    expect(closes[0].payload.transcript).toBeUndefined();
  });
});

test("a close driven through pi's real exec records the pi session when close transcripts are on", async () => {
  const exec = realExec;
  await withKataHome(async () => {
    process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
    const app = await host({ exec });
    await app.event("session_start", { reason: "startup" });
    await app.init(["Real exec transcript task"]);
    const done = await app.call({ op: "done", task: "Real exec transcript task", message, evidence });
    expect(done.isError, done.content?.[0]?.text).toBeUndefined();
    const closes = (await events()).filter((e: any) => e.type === "issue.closed" && e.payload?.transcript?.session_id === app.sid);
    expect(closes.length).toBeGreaterThan(0);
    expect(closes[0].payload.transcript).toMatchObject({ agent: "pi", session_id: app.sid });
  });
});

// The held call outlasts the shutdown bound, which is shortened: the old instance gives up waiting, as it does at the shipped bound.
test("a slow shutdown of the old instance does not delete the next session's transcript identity", shortened(LIMITS, "shutdownMs", 4000, async () => {
  let slow = false, resumed = 0;
  const held = holdKata(() => slow, () => { resumed++; });
  const lead = await host({ before: held.before });
  await lead.event("session_start", { reason: "startup" }); await lead.init(["Slow shutdown task"]);
  slow = true;
  const shutdown = lead.event("session_shutdown", { reason: "new" });
  await held.entered;
  const next = await host(); await next.event("session_start", { reason: "new" });
  await shutdown;
  held.release(); slow = false;
  expect(await until(() => resumed > 0)).toBe(true);
  await lead.call({ op: "view" }); // drain the background hook
  expect([process.env.KATA_TRANSCRIPT_AGENT, process.env.KATA_TRANSCRIPT_SESSION_ID]).toEqual(["pi", next.sid]);
}));


test("a pi reload, or a fork into a saved session, keeps the tasks its session holds; quitting releases them", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Held across reload", "Later reload task"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Held across reload");
  // A fork into a saved session hands the tasks over later, so the source keeps them until then.
  for (const event of [{ reason: "reload" }, { reason: "fork", targetSessionFile: "/sessions/2026-11-13T00-00-00_fork.jsonl" }]) {
    await app.event("session_shutdown", event);
    expect((await show(task.qualified_id)).issue.metadata["todo.session"]).toBe(app.sid);
  }
  await app.event("session_shutdown", { reason: "quit" });
  expect((await show(task.qualified_id)).issue.metadata["todo.session"]).toBeUndefined();
});

test("a pi /fork inherits the tasks its source held; quitting the fork releases them", async () => {
  const source = await host(); await source.event("session_start", { reason: "startup" });
  const parent = await source.init(["Handed to the fork", "Later fork task"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Handed to the fork");
  await source.event("session_shutdown", { reason: "fork", targetSessionFile: "/sessions/2026-11-13T00-00-00_fork.jsonl" });
  process.env.KATA_REF = parent;
  const fork = await host({ header: { parentSession: source.sid } }); await fork.event("session_start", { reason: "fork" });
  await eventually(async () => (await show(task.qualified_id)).issue.metadata["todo.session"], fork.sid);
  await fork.event("session_shutdown", { reason: "quit" });
  expect((await show(task.qualified_id)).issue.metadata["todo.session"]).toBeUndefined();
});

test("a pi fork in a new instance of a source whose automatic parent is closed leaves it closed and starts a new parent", async () => {
  delete process.env.KATA_REF;
  const source = await host(); await source.event("session_start", { reason: "startup" });
  const parent = await source.init(["Finished before the fork"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Finished before the fork");
  await text(["close", task.qualified_id, "--done", "--message", message, ...evidence.flatMap(e => ["--evidence", e])]);
  await text(["close", parent, "--done", "--message", message, ...evidence.flatMap(e => ["--evidence", e])]);
  const fork = await host({ header: { parentSession: source.sid }, entries: structuredClone(source.entries) }); await fork.event("session_start", { reason: "fork" });
  const next = await fork.init(["Next plan of the fork"]);
  expect(next).not.toBe(parent);
  expect((await show(parent)).issue.status).toBe("closed");
  await fork.event("session_shutdown", { reason: "quit" });
});

test("a pi fork into an in-memory session releases the source's tasks, since no header names the source", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Released for an in-memory fork", "Later in-memory task"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Released for an in-memory fork");
  await app.event("session_shutdown", { reason: "fork" });
  expect((await show(task.qualified_id)).issue.metadata["todo.session"]).toBeUndefined();
});

test("a pi fork that starts before its source's shutdown finished still inherits the source's tasks", async () => {
  let slow = false;
  const held = holdKata(() => slow);
  const source = await host({ before: held.before }); await source.event("session_start", { reason: "startup" });
  const parent = await source.init(["Inherited despite a slow shutdown", "Later slow task"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Inherited despite a slow shutdown");
  slow = true;
  const shutdown = source.event("session_shutdown", { reason: "fork", targetSessionFile: "/sessions/2026-11-13T00-00-00_slow.jsonl" });
  await Promise.race([held.entered, shutdown]);
  process.env.KATA_REF = parent;
  const fork = await host({ header: { parentSession: source.sid } }); await fork.event("session_start", { reason: "fork" });
  slow = false; held.release();
  await shutdown;
  await eventually(async () => (await show(task.qualified_id)).issue.metadata["todo.session"], fork.sid);
  await fork.event("session_shutdown", { reason: "quit" });
});

test("a pi fork that finds nothing left by its source still inherits the tasks the source holds in its plan", async () => {
  const source = await host(); await source.event("session_start", { reason: "startup" });
  const parent = await source.init(["Inherited without a hand-off", "Later fallback task"]);
  const task = (await show(parent)).children.find((c: any) => c.title === "Inherited without a hand-off");
  // The source's shutdown never ran, so no hand-off was left: the fork reads the tasks from the plan it binds.
  process.env.KATA_REF = parent;
  const fork = await host({ header: { parentSession: source.sid } }); await fork.event("session_start", { reason: "fork" });
  await eventually(async () => (await show(task.qualified_id)).issue.metadata["todo.session"], fork.sid);
  await fork.event("session_shutdown", { reason: "quit" });
});
