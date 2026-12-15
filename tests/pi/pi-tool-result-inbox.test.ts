import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { eventually, inboxChildren, until } from "../support/kata-fixture";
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
  const teammate = process.env.KATA_TEAMMATE;
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain(`Your Kata inbox is pi-builder/${teammate};`);
  const ref = await pi.issue("Pi result request");
  await pi.kata(["notify", ref, "--to", `pi-builder/${teammate}`, "--message", "pi-mid-run-96", "--json"]);
  let delivered: any;
  await eventually(async () => {
    delivered = await child.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false });
    return JSON.stringify(delivered ?? {}).includes("pi-mid-run-96");
  }, true);
  expect(delivered.content[0].text).toBe("original");
  expect(delivered.content[1].text).toContain("<kata_inbox>");
  await pi.kata(["notify", ref, "--to", `pi-builder/${teammate}`, "--clear", "--json"]);
  let cleared: any;
  await eventually(async () => {
    cleared = await child.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false });
    return JSON.stringify(cleared ?? {}).includes("Kata inbox: empty now");
  }, true);
  const notice = cleared.content.find((c: any) => c.text.includes("Kata inbox: empty now"));
  expect(notice.text).toContain("Kata inbox: empty now; the earlier requests need no action");
  expect(cleared.content.indexOf(notice)).toBeGreaterThan(0);
  expect(cleared.content[0].text).toBe("original");
});

test("a native pi main gets nothing on tool results: Kata's adapter owns its inbox", async () => {
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  await pi.text(["agent-hook", "install", "pi", "--scope", "project", "--contract-only", "--executable", pi.binary]);
  const structuredContent = { answer: 42 };
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], structuredContent, isError: false };
  try {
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
      expect(await app.event("tool_result", event)).toBeUndefined();
      expect(app.calls.filter((args: string[]) => args[0] === "inbox")).toHaveLength(reads);
    }
  } finally {
    await pi.text(["agent-hook", "install", "pi", "--scope", "project", "--executable", pi.binary]);
  }
});

test("a child that fell back to main mode reads none of the lead's inbox: not per prompt, not by /kata inbox, and not after a session switch", async () => {
  const address = process.env.KATA_INBOX_USER = `pi-builder/fallback-all-${pi.unique()}`;
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  pi.asChild(JSON.stringify({ pid: process.pid, sessionId: "parent", workspace: pi.cwd, teammate: "" }));
  let failed = false;
  const app = await pi.host({ before: (args: string[]) => {
    if (!failed && args[0] === "list") { failed = true; return pi.down(); }
  } });
  await app.event("session_start", { reason: "startup" });
  expect(failed).toBe(true);
  const ref = await pi.issue("Fallback child all paths");
  await pi.kata(["notify", ref, "--to", address, "--message", "for-the-lead-5520", "--json"]);
  const sections: any = {};
  await app.event("before_agent_start", { prompt: "work", systemPromptOptions: { sections } });
  expect(JSON.stringify(sections)).not.toContain("for-the-lead-5520");
  const notices: string[] = [];
  app.ctx.ui.notify = (text: string) => notices.push(String(text));
  await app.commands.get("kata").handler("inbox", app.ctx);
  expect(notices.join("\n")).not.toContain("for-the-lead-5520");
  const reads = (host: any) => host.calls.filter((a: string[]) => a[0] === "inbox").length;
  const readsBefore = reads(app);
  for (let i = 0; i < 6; i++) await app.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false });
  expect(reads(app)).toBe(readsBefore);

  // /new, /resume or /fork rebuild the extension in this process.
  const next = await pi.host();
  await next.event("session_start", { reason: "new" });
  const after: any = {};
  await next.event("before_agent_start", { prompt: "work", systemPromptOptions: { sections: after } });
  const nextBefore = reads(next);
  for (let i = 0; i < 4; i++) await next.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false });
  expect(reads(next)).toBe(nextBefore);
  expect(JSON.stringify(after)).not.toContain("for-the-lead-5520");
  expect(next.messages).toEqual([]);
  // The main-mode start may have begun a follower before the fallback made this a child: the core kills it once its spawn
  // resolves (late under load) and the process then exits. None may be left once that has happened.
  expect(await until(() => inboxChildren(pi.cwd).length === 0)).toBe(true);
});
