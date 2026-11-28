import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// The omp adapter against a real Kata: what it does with an issue it holds whose claim has an expiry, or has already expired.
const { kata, show, issue, host } = v2Fixture();
const begin = async (options: any = {}) => { const app = host(options); await app.event("session_start"); return app; };
const adopt = (app: Awaited<ReturnType<typeof begin>>, ref: string) => app.event("input", { text: `/todo ref ${ref}`, source: "interactive" });
const expiry = async (ref: string) => (await show(ref)).issue.assignment_expires_on ?? null;

test("a parent claimed with a TTL loses it when the session adopts the parent", async () => {
  const app = await begin();
  const parent = await issue("Timed parent");
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  expect(await expiry(parent)).not.toBeNull();
  await adopt(app, `v2test#${parent}`);
  expect((await show(parent)).issue.owner).toBe("v2-builder");
  expect(await expiry(parent)).toBeNull();
});

test("a ticket claimed with a TTL loses it when an item starts it", async () => {
  const app = await begin();
  const ticket = await issue("Timed ticket");
  await kata(["claim", ticket, "--ttl", "1m", "--json"]);
  expect(await expiry(ticket)).not.toBeNull();
  const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const started = (await show(ticket)).issue;
  expect(started.owner).toBe("v2-builder");
  expect(started.metadata["todo.status"]).toBe("in_progress");
  expect(started.assignment_expires_on ?? null).toBeNull();
});

test("an issue the session holds without a TTL gets no assign", async () => {
  const calls: string[][] = [];
  const app = await begin({ before: (args: string[]) => { calls.push(args); return undefined; } });
  const parent = await issue("Untimed parent"), ticket = await issue("Untimed ticket");
  await kata(["claim", parent, "--json"]); await kata(["claim", ticket, "--json"]);
  await adopt(app, `v2test#${parent}`);
  const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
});

test("a paused ticket item whose claim expired is claimed again, back to ok with no expiry message", async () => {
  const app = await begin();
  const [first, second] = [await issue("Expiring ticket"), await issue("Next ticket")];
  const init = await app.call({ op: "init", items: [`v2test#${first}: write the greeting`, `v2test#${second}: bump the version`] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  // The sweep's state, written by hand so the test does not wait for it.
  await kata(["unassign", first, "--json"]);
  await kata(["meta", "set", first, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", first, "work.attention_msg", "claim expired without hand-off", "--json"]);
  const started = await app.call({ op: "start", task: `v2test#${second}: bump the version` });
  expect(started.isError, started.content[0].text).toBeUndefined();
  const paused = (await show(first)).issue;
  expect(paused.metadata["todo.status"]).toBe("pending");
  expect(paused.owner).toBe("v2-builder");
  expect(paused.metadata["work.attention"]).toBe("ok");
  expect(paused.metadata["work.attention_msg"]).toBeUndefined();
});

test("a write that lands between the plugin's read and its assign stops the start; the stale ok is not used", async () => {
  const ticket = await issue("Raced ticket");
  let raced = false;
  const app = await begin({ before: async (args: string[]) => {
    if (args[0] !== "assign" || raced) return undefined;
    raced = true;
    await kata(["meta", "set", ticket, "work.attention", "needs-human", "--json"]);
    return undefined;
  } });
  await kata(["claim", ticket, "--ttl", "1m", "--json"]);
  // The plugin reads attention `ok`; the write that follows leaves it `needs-human` by the time `assign` runs.
  await kata(["meta", "set", ticket, "work.attention", "ok", "--json"]);
  await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
  expect(raced).toBe(true);
  const after = (await show(ticket)).issue;
  expect(after.metadata["work.attention"]).toBe("needs-human");
  expect(after.metadata["todo.status"]).not.toBe("in_progress");
});

test("the agent's own kata claim --ttl on the KATA_REF parent or a planned ticket ends with no expiry", async () => {
  const parent = `v2test#${await issue("Configured parent")}`, ticket = `v2test#${await issue("Planned ticket")}`;
  await kata(["claim", parent, "--json"]);
  process.env.KATA_REF = parent;
  const app = await begin();
  const init = await app.call({ op: "init", items: [`${ticket}: write the greeting`] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  for (const ref of [parent, ticket]) {
    await kata(["claim", ref, "--ttl", "1m", "--json"]);
    expect(await expiry(ref)).not.toBeNull();
    await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref} --ttl 1m` }, isError: false, details: { exitCode: 0 } });
    expect(await expiry(ref)).toBeNull();
  }
});

test("a parent named with /todo ref that nobody owns is adopted when the agent claims it, and its expired claim is recovered", async () => {
  const parent = `v2test#${await issue("Named parent")}`;
  const app = await begin();
  await app.init(["Implement fixture"]);
  await adopt(app, parent);
  expect((await show(parent)).issue.owner).toBeUndefined();
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  await kata(["meta", "set", parent, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", parent, "work.attention_msg", "claim expired without hand-off", "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${parent} --ttl 1m` }, isError: false, details: { exitCode: 0 } });
  const after = (await show(parent)).issue;
  expect(after.owner).toBe("v2-builder");
  expect(after.assignment_expires_on ?? null).toBeNull();
  expect(after.metadata["work.attention"]).toBe("ok");
  // Kata 0.23 writes no such mark, and its attention start leaves a hand-written message in place.
  if (!(await kata(["version", "--json"])).version.startsWith("v0.23.")) expect(after.metadata["work.attention_msg"]).toBeUndefined();
});

test("a claim due within the margin gets no assign and is left to lapse", async () => {
  const calls: string[][] = [];
  const app = await begin({ before: (args: string[]) => { calls.push(args); return undefined; } });
  const parent = await issue("Due parent");
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  // 50 s later by the plugin's clock: 10 s of the minute are left, inside the 15 s margin.
  const now = Date.now;
  Date.now = () => now() + 50_000;
  try { await adopt(app, `v2test#${parent}`); } finally { Date.now = now; }
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
  expect(await expiry(parent)).not.toBeNull();
});

test("a claim that comes due while the actor is looked up gets no assign", async () => {
  const calls: string[][] = [];
  const now = Date.now;
  // The actor lookup is the `status` call: while it runs the plugin's clock moves 50 s on, so the 1 m claim read as outside the margin is inside it afterwards.
  const app = await begin({ before: (args: string[]) => { calls.push(args); if (args[0] === "status") Date.now = () => now() + 50_000; return undefined; } });
  const parent = await issue("Due while looked up");
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  try { await adopt(app, `v2test#${parent}`); } finally { Date.now = now; }
  expect(calls.filter(args => args[0] === "status").length).toBeGreaterThan(0);
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
  expect(await expiry(parent)).not.toBeNull();
});

test("the agent's kata claim of a planned ticket whose claim lapsed recovers it", async () => {
  const app = await begin();
  const ticket = `v2test#${await issue("Lapsed ticket")}`;
  const init = await app.call({ op: "init", items: [`${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await kata(["unassign", ticket, "--json"]);
  await kata(["meta", "set", ticket, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ticket, "work.attention_msg", "claim expired without hand-off", "--json"]);
  await kata(["claim", ticket, "--ttl", "1m", "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ticket} --ttl 1m` }, isError: false, details: { exitCode: 0 } });
  const after = (await show(ticket)).issue;
  expect(after.metadata["work.attention"]).toBe("ok");
  expect(after.metadata["work.attention_msg"]).toBeUndefined();
  expect(await expiry(ticket)).toBeNull();
});

test("a KATA_REF parent the actor claimed with a TTL loses it when the session binds to it", async () => {
  const parent = `v2test#${await issue("Bound parent")}`;
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  expect(await expiry(parent)).not.toBeNull();
  process.env.KATA_REF = parent;
  await begin();
  expect(await expiry(parent)).toBeNull();
});
