import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { eventually, settle } from "./kata-fixture";
import { piFixture } from "./pi-fixture";
const pi = piFixture();

test("pi child receives its own inbox on a tool result", async () => {
  process.env.KATA_INBOX_USER = "pi-builder/lead-result";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const parent = await pi.host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Pi result child"]);
  pi.asChild();
  const child = await pi.host(); await child.event("session_start", { reason: "startup" });
  const prompt: any = { prompt: "Pi result child", systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  const record = child.entries.filter((e: any) => e.customType === "io.kata.pi.delegate").at(-1)?.data;
  expect(record?.teammate).toBeTruthy();
  const ref = await pi.issue("Pi result request");
  await pi.kata(["notify", ref, "--to", `pi-builder/${record.teammate}`, "--message", "pi-mid-run-96", "--json"]);
  let delivered: any;
  await eventually(async () => {
    delivered = await child.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false });
    return JSON.stringify(delivered ?? {}).includes("pi-mid-run-96");
  }, true);
  expect(delivered.content[0].text).toBe("original");
  expect(delivered.content[1].text).toContain("<kata_inbox>");
});

test("a native pi main gets nothing on tool results: Kata's adapter owns its inbox", async () => {
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  await pi.text(["agent-hook", "install", "pi", "--scope", "project", "--contract-only", "--executable", pi.binary]);
  const structuredContent = { answer: 42 };
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], structuredContent, isError: false };
  for (const order of ["native-first", "plugin-first"] as const) {
    const address = process.env.KATA_INBOX_USER = `pi-builder/native-${pi.unique()}`;
    pi.globalRegistry[pi.nativeKey] = { adapters: new Map(), active: new Map() };
    const app = await pi.host({ nativeOrder: order, cwd: realpathSync(pi.cwd) });
    await app.event("session_start", { reason: "startup" });
    const ref = await pi.issue("native request");
    await app.event("before_agent_start", { prompt: "work", systemPromptOptions: { sections: {} } });
    const reads = app.calls.filter((args: string[]) => args[0] === "inbox").length;
    await pi.kata(["notify", ref, "--to", address, "--message", "mid-run-native", "--json"]);
    expect(await app.event("tool_result", event)).toBeUndefined();
    await settle();
    expect(await app.event("tool_result", event)).toBeUndefined();
    expect(app.calls.filter((args: string[]) => args[0] === "inbox")).toHaveLength(reads);
  }
});

test("a child that fell back to main mode never reads the lead's inbox on a tool result", async () => {
  const address = process.env.KATA_INBOX_USER = `pi-builder/fallback-${pi.unique()}`;
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  pi.asChild(JSON.stringify({ pid: process.pid, sessionId: "parent", workspace: pi.cwd, teammate: "" }));
  let failed = false;
  const app = await pi.host({ before: (args: string[]) => {
    if (!failed && args[0] === "list") { failed = true; return pi.down(); }
  } });
  await app.event("session_start", { reason: "startup" });
  expect(failed).toBe(true);
  const ref = await pi.issue("Fallback child request");
  await pi.kata(["notify", ref, "--to", address, "--message", "for-the-lead-7731", "--json"]);
  for (let i = 0; i < 6; i++) {
    expect(await app.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false })).toBeUndefined();
    await settle();
  }
});
