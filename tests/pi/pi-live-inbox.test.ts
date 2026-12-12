import { afterEach, expect, test } from "bun:test";
import { eventually, inboxChildren, settle, until } from "../support/kata-fixture";
import { piFixture } from "./pi-fixture";

const { cwd, host, issue, kata, nativeKey, globalRegistry, asChild, down } = piFixture({ adopt: true });
const apps: any[] = [];
const children = () => inboxChildren(cwd);
async function open(address: string, options: any = {}) {
  process.env.KATA_INBOX_USER = address;
  const app = await host(options); apps.push(app);
  await app.event("session_start", { reason: "startup" });
  return app;
}
afterEach(async () => {
  for (const app of apps.splice(0)) await app.event("session_shutdown", { reason: "quit" });
  expect(await until(() => children().length === 0)).toBe(true);
});

test("a trusted request wakes Pi with a custom steer message", async () => {
  const address = "pi-builder/live-main", app = await open(address);
  const ref = await issue("Live Pi request");
  expect(await until(() => children().length === 1)).toBe(true);
  await kata(["notify", ref, "--to", address, "--message", "live-ping", "--json"]);
  expect(await until(() => app.messages.length === 1)).toBe(true);
  expect(app.messages[0][0]).toMatchObject({ customType: "kata.inbox", display: true });
  expect(app.messages[0][0].content).toContain("live-ping");
  expect(app.messages[0][1]).toEqual({ triggerTurn: true, deliverAs: "steer" });
});

test("a refute of the lead's comment steers Pi with who refuted which comment", async () => {
  const address = "pi-builder/live-reply", app = await open(address);
  const target = await issue("Refuted finding"), verifier = await issue("Verifier work");
  expect(await until(() => children().length === 1)).toBe(true);
  const finding = (await kata(["comment", target, "-m", "the finding", "--json"], undefined, { KATA_TEAMMATE: "live-reply" })).comment;
  const suffix = finding.uid.toLowerCase().slice(-6);
  const answer = (await kata(["comment", verifier, "--refute", `${target}:${suffix}`, "-m", "x".repeat(60), "--json"], undefined, { KATA_TEAMMATE: "verifier-1" })).comment;
  expect(await until(() => app.messages.length === 1)).toBe(true);
  expect(app.messages[0][0].content).toContain(`pi-builder/verifier-1 refuted your comment c:${suffix} on pitest#${target}`);
  expect(app.messages[0][0].content).toContain(`(reply ${verifier}:${answer.uid.toLowerCase().slice(-6)} on pitest#${verifier})`);
  expect(app.messages[0][0].content).toContain(`kata show pitest#${target} --thread c:${suffix}`);
});

// pi clears every queue on Esc without a signal, and puts nothing on the branch for what it cleared.
const sections = () => ({ systemPromptOptions: { sections: {} as Record<string, string> } });
const carries = async (app: any, mark: string) => { const event = sections(); await app.event("before_agent_start", event); return Object.values(event.systemPromptOptions.sections).some(text => text.includes(mark)); };
const commit = (app: any, text: string) => app.entries.push({ type: "custom_message", customType: "kata.inbox", content: text });

// A turn is running between a turn start and its `agent_end`; pi reports itself busy from the start of a turn start's setup on, which is not that.
const startTurn = async (app: any) => { await carries(app, "-"); };

test("an aside steered while a turn ran is told once it is on the branch at the next turn start", async () => {
  const address = "pi-builder/live-steer", app = await open(address);
  expect(await until(() => children().length === 1)).toBe(true);
  await startTurn(app);
  app.ctx.isIdle = () => false;
  const ref = await issue("Steered request");
  await kata(["notify", ref, "--to", address, "--message", "steer-kept-4401", "--json"]);
  expect(await until(() => app.messages.length === 1)).toBe(true);
  commit(app, app.messages[0][0].content);
  expect(await carries(app, "steer-kept-4401")).toBe(false);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("an aside steered while a turn ran and cleared by Esc is back in the section at the next turn start", async () => {
  const address = "pi-builder/live-esc", app = await open(address);
  expect(await until(() => children().length === 1)).toBe(true);
  await startTurn(app);
  app.ctx.isIdle = () => false;
  const ref = await issue("Cleared request");
  await kata(["notify", ref, "--to", address, "--message", "steer-cleared-4402", "--json"]);
  expect(await until(() => app.messages.length === 1)).toBe(true);
  // pi cleared its queue: nothing reached the branch, so the very next turn start gives the aside up.
  expect(await carries(app, "steer-cleared-4402")).toBe(true);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("an aside that arrives while a turn starts is not judged by that turn start: it is queued into the run that is starting", async () => {
  const address = "pi-builder/live-setup", app = await open(address);
  expect(await until(() => children().length === 1)).toBe(true);
  // No turn runs yet, but pi already reports itself busy: the turn start's handlers are running.
  app.ctx.isIdle = () => false;
  const ref = await issue("Setup request");
  await kata(["notify", ref, "--to", address, "--message", "setup-aside-4404", "--json"]);
  expect(await until(() => app.messages.length === 1)).toBe(true);
  // That turn start finds nothing on the branch yet (the run commits the message after the handlers): the model must not read the request twice.
  expect(await carries(app, "setup-aside-4404")).toBe(false);
  commit(app, app.messages[0][0].content);
  expect(await carries(app, "setup-aside-4404")).toBe(false);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

for (const event of ["session_compact", "session_tree"]) test(`a ${event} drops the asides still waiting: the request is in the next turn start's section`, async () => {
  const address = `pi-builder/live-forget-${event}`, app = await open(address);
  expect(await until(() => children().length === 1)).toBe(true);
  const ref = await issue("Forgotten request");
  await kata(["notify", ref, "--to", address, "--message", `forget-${event}-4403`, "--json"]);
  expect(await until(() => app.messages.length === 1)).toBe(true);
  await app.event(event, {});
  expect(await carries(app, `forget-${event}-4403`)).toBe(true);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("shutdown stops the follower", async () => {
  const app = await open("pi-builder/live-shutdown");
  expect(await until(() => children().length === 1)).toBe(true);
  await app.event("session_shutdown", { reason: "quit" });
  expect(await until(() => children().length === 0)).toBe(true);
});

for (const mode of ["print", "json", "rpc", "opt-out"]) test(`${mode} ${mode === "rpc" ? "starts a follower" : "keeps per-prompt reads"}`, async () => {
  if (mode === "opt-out") process.env.KATA_PI_LIVE_INBOX = "0";
  const options = mode === "opt-out" ? {} : { mode, ...(mode === "rpc" ? {} : { hasUI: false }) };
  const app = await open(`pi-builder/live-${mode}`, options);
  if (mode === "rpc") expect(await until(() => children().length === 1)).toBe(true);
  else {
    await app.event("before_agent_start", { systemPromptOptions: { sections: {} } });
    expect(await until(() => app.calls.some((a: string[]) => a[0] === "inbox"))).toBe(true);
    await settle();
    expect(children()).toHaveLength(0);
  }
});

for (const value of ["false", "off", " OFF ", "no", " No "]) test(`KATA_PI_LIVE_INBOX=${JSON.stringify(value)} keeps per-prompt reads`, async () => {
  process.env.KATA_PI_LIVE_INBOX = value;
  const app = await open("pi-builder/live-off-values");
  await app.event("before_agent_start", { systemPromptOptions: { sections: {} } });
  expect(await until(() => app.calls.some((a: string[]) => a[0] === "inbox"))).toBe(true);
  await settle();
  expect(children()).toHaveLength(0);
});

for (const value of ["1", "true", "on", " ON ", "yes"]) test(`KATA_PI_LIVE_INBOX=${JSON.stringify(value)} keeps live delivery`, async () => {
  process.env.KATA_PI_LIVE_INBOX = value;
  await open(`pi-builder/live-on-${value.trim()}`);
  expect(await until(() => children().length === 1)).toBe(true);
});

test("a native contract active at startup prevents a follower", async () => {
  globalRegistry[nativeKey].adapters.set("native", { options: { scope: "user", contract: true } });
  await open("pi-builder/live-native-first");
  await settle();
  expect(children()).toHaveLength(0);
});

test("a child that cannot reach its parent workspace falls back to a main session without live delivery", async () => {
  asChild(JSON.stringify({ pid: process.pid, sessionId: "parent", workspace: cwd, teammate: "" }));
  let failed = false;
  const address = "pi-builder/live-fallback";
  const app = await open(address, { before: (args: string[]) => {
    if (!failed && args[0] === "list") { failed = true; return down(); }
  } });
  expect(failed).toBe(true);
  const ref = await issue("Fallback child delivery");
  await kata(["notify", ref, "--to", address, "--message", "for the lead only", "--json"]);
  await settle();
  expect(children()).toHaveLength(0);
  expect(app.messages).toEqual([]);
});

test("a late native adapter suppresses delivery and stops the follower at the next prompt", async () => {
  const address = "pi-builder/live-native-delivery", app = await open(address);
  expect(await until(() => children().length === 1)).toBe(true);
  const ref = await issue("Native delivery suppression");
  let checks = 0;
  globalRegistry[nativeKey].adapters.set("native", { options: { scope: "user", get contract() { checks++; return true; } } });
  await kata(["notify", ref, "--to", address, "--message", "suppressed", "--json"]);
  expect(await until(() => checks > 0)).toBe(true);
  expect(app.messages).toEqual([]);
  expect(children()).toHaveLength(1);
  await app.event("before_agent_start", { systemPromptOptions: { sections: {} } });
  expect(await until(() => children().length === 0)).toBe(true);
});

test("a main session whose live follower runs is never polled on its tool results", async () => {
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  let failing = true;
  const address = "pi-builder/live-no-poll", app = await open(address, { before: (args: string[]) => args[0] === "inbox" && failing ? down() : undefined });
  expect(await until(() => children().length === 1)).toBe(true);
  const ref = await issue("Live main, no polling");
  await kata(["notify", ref, "--to", address, "--message", "poll-ping-5301", "--json"]);
  failing = false;
  for (let i = 0; i < 6; i++) {
    expect(await app.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false })).toBeUndefined();
    await settle();
  }
});
