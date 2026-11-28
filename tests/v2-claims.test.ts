import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// The omp adapter against a real Kata: what it does with an issue it holds whose claim has an expiry, or has already expired.
const { kata, show, issue, host, sweptClaim, expiry } = v2Fixture();
const begin = async (options: any = {}) => { const app = host(options); await app.event("session_start"); return app; };
type App = Awaited<ReturnType<typeof begin>>;
const adopt = (app: App, ref: string) => app.event("input", { text: `/todo ref ${ref}`, source: "interactive" });
const claimHook = (app: App, command: string) => app.event("tool_result", { toolName: "bash", input: { command }, isError: false, details: { exitCode: 0 } });
// The plugin's clock 50 s later: of a 1 m claim, 10 s are left, inside the 15 s margin.
const LATER = 50_000;
// A claim due within the margin is left to lapse: `act` claims a new issue with a minute's TTL and drives the plugin. `later()` moves the
// plugin's clock on at once; `atLookup` moves it when the plugin asks who the actor is, the call between its read of the claim and its `assign`.
async function leftToLapse(title: string, act: (app: App, ref: string, later: () => void) => Promise<void>, atLookup = false) {
  const calls: string[][] = [];
  const now = Date.now;
  const later = () => { Date.now = () => now() + LATER; };
  const app = await begin({ before: (args: string[]) => { calls.push(args); if (atLookup && args[0] === "status") later(); return undefined; } });
  const ref = await issue(title);
  try { await act(app, ref, later); } finally { Date.now = now; }
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
  expect(await expiry(ref)).not.toBeNull();
  return calls;
}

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
  await sweptClaim(first);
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
  await sweptClaim(parent);
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${parent} --ttl 1m` }, isError: false, details: { exitCode: 0 } });
  const after = (await show(parent)).issue;
  expect(after.owner).toBe("v2-builder");
  expect(after.assignment_expires_on ?? null).toBeNull();
  expect(after.metadata["work.attention"]).toBe("ok");
  // Kata 0.23 writes no such mark, and its attention start leaves a hand-written message in place.
  if (!(await kata(["version", "--json"])).version.startsWith("v0.23.")) expect(after.metadata["work.attention_msg"]).toBeUndefined();
});

test("a claim due within the margin gets no assign and is left to lapse", async () => {
  await leftToLapse("Due parent", async (app, parent, later) => {
    await kata(["claim", parent, "--ttl", "1m", "--json"]);
    later();
    await adopt(app, `v2test#${parent}`);
  });
});

test("a claim that comes due while the actor is looked up gets no assign", async () => {
  const calls = await leftToLapse("Due while looked up", async (app, parent) => {
    await kata(["claim", parent, "--ttl", "1m", "--json"]);
    await adopt(app, `v2test#${parent}`);
  }, true);
  expect(calls.filter(args => args[0] === "status").length).toBeGreaterThan(0);
});

test("a ticket claim due within the margin is left alone when an item starts it", async () => {
  await leftToLapse("Due ticket", async (app, ticket, later) => {
    await kata(["claim", ticket, "--ttl", "1m", "--json"]);
    later();
    const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
    expect(init.isError, init.content[0].text).toBeUndefined();
  });
});

test("a planned ticket's claim due within the margin is left alone when the agent claims it", async () => {
  await leftToLapse("Due claimed ticket", async (app, ticket, later) => {
    const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
    expect(init.isError, init.content[0].text).toBeUndefined();
    await kata(["claim", ticket, "--ttl", "1m", "--json"]);
    later();
    await claimHook(app, `kata claim v2test#${ticket} --ttl 1m`);
  });
});

test("the agent's kata claim of a planned ticket whose claim lapsed recovers it", async () => {
  const app = await begin();
  const ticket = `v2test#${await issue("Lapsed ticket")}`;
  const init = await app.call({ op: "init", items: [`${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await sweptClaim(ticket);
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

// How many times the plugin reads `ref` while the session binds to it; `held` is the claim the parent starts with.
async function bindReads(held: string[]) {
  const parent = `v2test#${await issue("Held parent")}`;
  await kata(["claim", parent, ...held, "--json"]);
  let reads = 0;
  process.env.KATA_REF = parent;
  await begin({ before: (args: string[]) => { if (args[0] === "show" && args.includes(parent)) reads++; return undefined; } });
  return { parent, reads };
}

test("adopting a KATA_REF parent another actor holds with a TTL costs no read beyond one it holds without", async () => {
  const bare = await bindReads(["--as", "someone-else"]);
  const timed = await bindReads(["--as", "someone-else", "--ttl", "1h"]);
  expect((await show(timed.parent)).issue.owner).toBe("someone-else");
  expect(await expiry(timed.parent)).not.toBeNull();
  expect(timed.reads).toBe(bare.reads);
});

// `arm(ref, change)` makes `change` run once, as the plugin starts its `nth` read of `ref` from then on: the read its TTL drop checks the claim on.
function trap(nth = 2) {
  let target: { ref: string; change: () => Promise<unknown> } | undefined, reads = 0, changed = false;
  const before = async (args: string[]) => {
    if (target && args[0] === "show" && args.some(a => a.endsWith(target!.ref)) && ++reads === nth && !changed) { changed = true; await target.change(); }
    return undefined;
  };
  return { before, fired: () => changed, arm: (ref: string, change: () => Promise<unknown>) => { target = { ref, change }; reads = 0; changed = false; } };
}

// The ticket changes after the plugin's first read of it and before the read its TTL drop checks the claim on.
async function startAfterChange(change: (ticket: string) => Promise<unknown>) {
  const ticket = await issue("Changed ticket");
  await kata(["claim", ticket, "--ttl", "1h", "--json"]);
  const hook = trap();
  hook.arm(ticket, () => change(ticket));
  const app = await begin({ before: hook.before });
  const result = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`] });
  expect(hook.fired()).toBe(true);
  return { app, ticket, result, after: (await show(ticket)).issue };
}

// omp's own list takes the call; the refusal reaches the user as the mirror's warning.
const refusals = (app: App) => app.mirrorFailures().map(args => String(args[0]));

test("a ticket item's start is refused, writing nothing, when another teammate's marker lands while the ticket's TTL is dropped", async () => {
  const { app, after } = await startAfterChange(t => kata(["meta", "set", t, "teammate", "other-mate", "--json"]));
  expect(refusals(app)).toEqual([expect.stringContaining("changed while its claim expiry was being dropped")]);
  expect(after.metadata.teammate).toBe("other-mate");
  expect(after.metadata["todo.status"]).not.toBe("in_progress");
  expect(after.assignment_expires_on).toBeTruthy();
});

test("a plan task's start is refused, writing nothing, when its issue changes while its TTL is dropped", async () => {
  const hook = trap();
  const app = await begin({ before: hook.before });
  const parent = await app.init(["Implement fixture", "Verify fixture"]);
  const task = (await show(parent)).children.find((c: { title: string }) => c.title === "Verify fixture").short_id;
  await kata(["claim", task, "--ttl", "1h", "--json"]);
  hook.arm(task, () => kata(["meta", "set", task, "marker", "x", "--json"]));
  const started = await app.call({ op: "start", task: "Verify fixture" });
  expect(hook.fired()).toBe(true);
  expect(started.isError).toBeUndefined();
  expect(refusals(app)).toEqual([expect.stringContaining("changed while its claim expiry was being dropped")]);
  const after = (await show(task)).issue;
  expect(after.metadata["todo.status"]).not.toBe("in_progress");
  expect(after.assignment_expires_on).toBeTruthy();
});

test("an automatic parent's reopen is refused, writing nothing, when the parent changes while its TTL is dropped", async () => {
  // The restart reads the parent for its plan before the reopen reads it, and the reopen reads it once more to check the claim: the fourth read.
  const hook = trap(4);
  const app = await begin({ before: hook.before });
  const parent = await app.init(["Implement fixture", "Verify fixture"]);
  expect((await app.call({ op: "drop", task: "Implement fixture" })).isError).toBeUndefined();
  const dropped = (await show(parent)).children.find((c: { title: string }) => c.title === "Implement fixture").short_id;
  await kata(["claim", parent, "--ttl", "1h", "--json"]);
  hook.arm(parent, () => kata(["meta", "set", parent, "marker", "x", "--json"]));
  const started = await app.call({ op: "start", task: "Implement fixture" });
  expect(hook.fired()).toBe(true);
  expect(started.isError).toBeUndefined();
  expect(refusals(app)).toEqual([expect.stringContaining("changed while its claim expiry was being dropped")]);
  const after = (await show(parent)).issue;
  expect(after.metadata.marker).toBe("x");
  expect(after.assignment_expires_on).toBeTruthy();
  expect((await show(dropped)).issue.status).toBe("closed");
});

test("the agent's kata claim of a swept KATA_REF parent recovers it: ok, no expiry message, no TTL", async () => {
  const parent = `v2test#${await issue("Swept configured parent")}`;
  await kata(["claim", parent, "--json"]);
  process.env.KATA_REF = parent;
  const app = await begin();
  await sweptClaim(parent);
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  await claimHook(app, `kata claim ${parent} --ttl 1m`);
  const after = (await show(parent)).issue;
  expect(after.owner).toBe("v2-builder");
  expect(after.metadata["work.attention"]).toBe("ok");
  expect(after.metadata["work.attention_msg"]).toBeUndefined();
  expect(await expiry(parent)).toBeNull();
});

test("the automatic parent loses a TTL the agent put on it with kata claim --ttl at the next todo call", async () => {
  const app = await begin();
  const parent = await app.init(["Implement fixture"]);
  await kata(["claim", parent, "--ttl", "1m", "--json"]);
  expect(await expiry(parent)).not.toBeNull();
  const next = await app.call({ op: "init", items: ["Implement fixture", "Another step"] });
  expect(next.isError, next.content[0].text).toBeUndefined();
  expect((await show(parent)).issue.owner).toBe("v2-builder");
  expect(await expiry(parent)).toBeNull();
});

test("the agent's kata claim --ttl of a planned ticket by its bare short id drops the TTL", async () => {
  const app = await begin();
  const ticket = await issue("Bare id ticket");
  const init = await app.call({ op: "init", items: [`v2test#${ticket}: write the greeting`, "Other step"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await kata(["claim", ticket, "--ttl", "2m", "--json"]);
  expect(await expiry(ticket)).not.toBeNull();
  await claimHook(app, `kata claim ${ticket} --ttl 2m`);
  expect(await expiry(ticket)).toBeNull();
});

test("when the attention start on a swept parent the agent claims fails, the plugin still recovers the mark", async () => {
  const starts: string[][] = [];
  const app = await begin({ before: (args: string[]) => {
    if (args[0] !== "agent-hook" || args[1] !== "attention-native" || args[3] !== "start") return undefined;
    starts.push(args);
    return { code: 1, stdout: "", stderr: "attention failed" };
  } });
  const parent = `v2test#${await issue("Swept parent, attention down")}`;
  await app.init(["Implement fixture"]);
  await adopt(app, parent);
  await sweptClaim(parent);
  await kata(["claim", parent, "--json"]);
  const before = starts.length;
  await claimHook(app, `kata claim ${parent}`);
  expect(starts.length).toBeGreaterThan(before);
  const after = (await show(parent)).issue;
  expect(after.owner).toBe("v2-builder");
  expect(after.metadata["work.attention"]).toBe("ok");
  expect(after.metadata["work.attention_msg"]).toBeUndefined();
});
