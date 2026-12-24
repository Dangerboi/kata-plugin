import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { deliveryText } from "../../core/inbox";
import { promptReplay } from "../../plugins/oh-my-pi/src/prompt-replay";
import { eventually, holdKata } from "../support/kata-fixture";
import { expectRules } from "../support/rules";
import { daemonUnavailable } from "../support/kata-errors";
import { PR_URL } from "../support/open-pr";
import type { TodoPhase } from "./omp-native-todo";

type Status = TodoPhase["tasks"][number]["status"];

const { host, issue, kata, run } = v2Fixture();
const prompt = (app: ReturnType<typeof host>) => app.event("before_agent_start", { systemPrompt: ["base"] });
const commit = (app: ReturnType<typeof host>, result: any) => {
  if (result?.message) app.ctx.sessionManager.getBranch().push({ type: "custom_message", ...result.message });
};

// A list change the model's own todo result did not carry (the user's /todo, an RPC set_todos): the plan the model last read is then behind.
const outside = (app: ReturnType<typeof host>, items: [string, Status][]) => app.edit([{ name: "Tasks", tasks: items.map(([content, status]) => ({ content, status })) }]);

test("plan updates leave the system prompt stable and are delivered from committed branch state", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Implement fixture", "Verify fixture"]);
  await outside(app, [["Implement fixture", "pending"], ["Verify fixture", "pending"], ["Extra fixture", "pending"]]);
  const first = await prompt(app);
  expect(first.message.content).toContain("Current plan");
  expect(first.message.attribution).toBe("agent");
  expect(first.systemPrompt.join("\n")).not.toContain("Current plan");
  expect(first.systemPrompt.join("\n")).toContain("mirrored into Kata");
  expect(first.systemPrompt.join("\n")).toContain("`kata comment <ref> --body-stdin <<'EOF'`");
  expect(first.systemPrompt.join("\n")).not.toContain("--body '");
  // A discarded hook result must not count as delivered.
  expect((await prompt(app)).message).toEqual(first.message);
  commit(app, first);
  expect((await prompt(app)).message).toBeUndefined();
  await outside(app, [["Implement fixture", "pending"], ["Verify fixture", "pending"], ["Extra fixture", "pending"], ["Later fixture", "pending"]]);
  const next = await prompt(app);
  expect(next.systemPrompt).toEqual(first.systemPrompt);
  expect(next.message.content).toContain("Current plan");
  expect(next.message.content).not.toEqual(first.message.content);
  commit(app, next);
  expect((await prompt(app)).message).toBeUndefined();
  app.ctx.sessionManager.getBranch().push({ type: "compaction" });
  expect((await prompt(app)).message.content).toEqual(next.message.content);
  await app.event("session_shutdown");
});

test("a resumed session whose plan Kata cannot read yet keeps the plan the model was told, and a clear is announced only once known", async () => {
  const a = host(); await a.event("session_start"); await a.contractReady;
  await a.init(["Resumed plan item", "Verify resumed plan"]);
  await outside(a, [["Resumed plan item", "pending"], ["Verify resumed plan", "pending"], ["Extra resumed item", "pending"]]);
  const told = await prompt(a); expect(told.message.content).toContain("Resumed plan item"); commit(a, told);
  const entries = structuredClone(a.ctx.sessionManager.getBranch());
  await a.event("session_shutdown");

  let down = true;
  const resumed = host({ sid: a.sid, entries: structuredClone(entries), before: () => down ? daemonUnavailable() : undefined });
  await resumed.event("session_start");
  try {
    expect((await prompt(resumed))?.message?.content ?? "").not.toContain("cleared");
    down = false;
    expect((await prompt(resumed))?.message?.content ?? "").not.toContain("cleared");
    await resumed.backend("native");
    expect((await prompt(resumed))?.message?.content).toContain("plan has been cleared");
  } finally { await resumed.event("session_shutdown"); }
});

test("inbox updates and clearing are sent once, and branch changes replay them", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/prompt-test";
  process.env.KATA_OMP_LIVE_INBOX = "0";
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Inbox plan fixture", "Verify inbox fixture"]);
  await outside(app, [["Inbox plan fixture", "pending"], ["Verify inbox fixture", "pending"], ["Extra inbox fixture", "pending"]]);
  const initialPlan = await prompt(app); commit(app, initialPlan);
  const ref = await issue(), other = await issue();
  await kata(["notify", ref, "--to", "v2-builder/prompt-test", "--message", "prompt-inbox-fixture", "--json"]);
  await kata(["notify", other, "--to", "v2-builder/prompt-test", "--message", "second-inbox-fixture", "--json"]);
  await prompt(app);
  const first = await prompt(app);
  expect(first.message.content).toContain("prompt-inbox-fixture");
  expect(first.message.content).toContain("second-inbox-fixture");
  expect(first.message.content).not.toContain("Current plan");
  expect(first.systemPrompt.join("\n")).not.toContain("prompt-inbox-fixture");
  commit(app, first);
  expect((await prompt(app)).message).toBeUndefined();
  await outside(app, [["Inbox plan fixture", "pending"], ["Verify inbox fixture", "pending"], ["Extra inbox fixture", "pending"], ["Later inbox fixture", "pending"]]);
  const changedPlan = await prompt(app);
  expect(changedPlan.message.content).toContain("Current plan");
  expect(changedPlan.message.content).not.toContain("prompt-inbox-fixture");
  commit(app, changedPlan);
  expect((await prompt(app)).message).toBeUndefined();
  await kata(["notify", ref, "--to", "v2-builder/prompt-test", "--clear", "--json"]);
  await prompt(app);
  const partial = await prompt(app);
  expect(partial.message.content).not.toContain("prompt-inbox-fixture");
  expect(partial.message.content).toContain("second-inbox-fixture");
  commit(app, partial);
  await kata(["notify", other, "--to", "v2-builder/prompt-test", "--clear", "--json"]);
  await prompt(app);
  const cleared = await prompt(app);
  expect(cleared.message.content).toContain("inbox is now empty");
  expect(cleared.message.content).not.toContain("Current plan");
  commit(app, cleared);
  expect((await prompt(app)).message).toBeUndefined();
  app.ctx.sessionManager.getBranch().pop();
  expect((await prompt(app)).message.content).toContain("inbox is now empty");
  commit(app, cleared);
  await app.backend("native");
  const planCleared = await prompt(app);
  expect(planCleared.message.content).toContain("plan has been cleared");
  commit(app, planCleared);
  expect((await prompt(app)).message).toBeUndefined();
  await app.event("session_shutdown");
});

test("unknown inbox reads preserve the snapshot until an authoritative empty result", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/review95";
  process.env.KATA_OMP_LIVE_INBOX = "0";
  const a = host(); await a.event("session_start"); await a.contractReady;
  await a.init(["Pending inbox plan", "Verify pending inbox"]);
  const ref = await issue("pending request");
  await kata(["notify", ref, "--to", "v2-builder/review95", "--message", "pending request", "--json"]);
  await prompt(a); const prior = await prompt(a);
  expect(prior.message.content).toContain("pending request"); commit(a, prior);
  const entries = structuredClone(a.ctx.sessionManager.getBranch());
  await a.event("session_shutdown");

  let failing = true;
  const failed = host({ sid: a.sid, entries: structuredClone(entries), before: (args: string[]) => args[0] === "inbox" && failing ? { code: 1, stdout: "", stderr: "offline" } : undefined });
  await failed.event("session_start");
  try {
    expect((await prompt(failed))?.message?.content ?? "").not.toContain("inbox is now empty");
    await kata(["notify", ref, "--to", "v2-builder/review95", "--clear", "--json"]);
    failing = false;
    await prompt(failed); const clear = await prompt(failed);
    expect(clear?.message?.content).toContain("inbox is now empty");
    commit(failed, clear);
    expect((await prompt(failed))?.message).toBeUndefined();
  } finally { await failed.event("session_shutdown"); }

  delete process.env.KATA_INBOX_USER;
  const removed = host({ sid: a.sid, entries: structuredClone(entries) });
  await removed.event("session_start");
  // An inbox switched off withdraws nothing: the request the model was told still stands.
  try { expect((await prompt(removed))?.message?.content ?? "").not.toContain("inbox is now empty"); }
  finally { await removed.event("session_shutdown"); }

  process.env.KATA_INBOX_USER = "v2-builder/review95";
  await kata(["notify", ref, "--to", "v2-builder/review95", "--message", "pending request", "--json"]);
  const readFinished = Promise.withResolvers<void>();
  const held = holdKata(args => args[0] === "inbox", async (args, opts) => {
    const result = await run(args, opts.cwd, opts.timeout, undefined, opts.input);
    readFinished.resolve();
    return result;
  });
  const resumed = host({ sid: a.sid, entries: [...structuredClone(entries), { type: "compaction" }], before: held.before });
  await resumed.event("session_start");
  try {
    await held.entered;
    await resumed.backend("native");
    const update = await prompt(resumed);
    expect(update.message.content).toContain("pending request");
    expect(update.message.content).toContain("plan has been cleared");
    expect(update.message.content).not.toContain("inbox is now empty");
    commit(resumed, update);
    await kata(["notify", ref, "--to", "v2-builder/review95", "--clear", "--json"]);
    held.release(); await readFinished.promise;
    await eventually(async () => (await prompt(resumed))?.message?.content?.includes("inbox is now empty") ?? false, true);
  } finally { held.release(); await resumed.event("session_shutdown"); }
});

test("reset boundary replays the plan and inbox once", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/r4-reset";
  process.env.KATA_OMP_LIVE_INBOX = "0";
  const app = host(); await app.event("session_start"); await app.contractReady;
  try {
    await app.init(["keep first", "keep second"]);
    await outside(app, [["keep first", "pending"], ["keep second", "pending"], ["keep third", "pending"]]);
    const ref = await issue("reset request");
    await kata(["notify", ref, "--to", "v2-builder/r4-reset", "--message", "reset request", "--json"]);
    await prompt(app); const before = await prompt(app);
    expect(before.message.content).toContain("Current plan");
    expect(before.message.content).toContain("reset request");
    commit(app, before);
    app.ctx.sessionManager.getBranch().push({ type: "reset_boundary" });
    const after = await prompt(app);
    expect(after.message.content).toContain("Current plan");
    expect(after.message.content).toContain("reset request");
    commit(app, after);
    expect((await prompt(app)).message).toBeUndefined();
  } finally { await app.event("session_shutdown"); }
});

test("a session that started while Kata was down sends the plan with refs once Kata is back and the model saves a list", async () => {
  let down = true;
  const app = host({ before: () => down ? daemonUnavailable() : undefined });
  await app.event("session_start");
  try {
    expect((await prompt(app))?.message?.content ?? "").not.toContain("Current plan");
    down = false;
    const parent = await app.init(["Late plan item", "Verify late plan"]);
    expect(parent).toMatch(/#/);
    await outside(app, [["Late plan item", "pending"], ["Verify late plan", "pending"], ["Extra late item", "pending"]]);
    const sent = await prompt(app);
    expect(sent.message.content).toContain("Current plan (refs in parentheses)");
    expect(sent.message.content).toMatch(/Late plan item \(\S+#\w+\)/);
    commit(app, sent);
    await outside(app, [["Late plan item", "pending"], ["Verify late plan", "pending"], ["Extra late item", "pending"], ["Later item", "pending"]]);
    const next = await prompt(app);
    expect(next.message.content).toContain("Current plan");
    expect(next.message.content).not.toEqual(sent.message.content);
  } finally { await app.event("session_shutdown"); }
});

test("a session that started while Kata was down sends a plan of only ticket items once Kata is back and the model saves the list", async () => {
  let down = true;
  const ticket = await issue("Ticket only plan");
  const app = host({ before: () => down ? daemonUnavailable() : undefined });
  await app.event("session_start");
  try {
    expect((await prompt(app))?.message?.content ?? "").not.toContain("Current plan");
    down = false;
    await app.init([`v2test#${ticket}: Ticket only plan item`]);
    await outside(app, [[`v2test#${ticket}: Ticket only plan item`, "pending"], ["Extra ticket plan item", "pending"]]);
    const sent = await prompt(app);
    expect(sent.message.content).toContain("Current plan (refs in parentheses)");
    expect(sent.message.content).toContain(`v2test#${ticket}`);
  } finally { await app.event("session_shutdown"); }
});

test("a resumed plan of only ticket items is not sent from saved statuses while Kata stays down, and is sent once Kata answers", async () => {
  const ticket = await issue("Resumed ticket only plan");
  const a = host(); await a.event("session_start");
  await a.init([`v2test#${ticket}: Resumed ticket item`]);
  const entries = structuredClone(a.ctx.sessionManager.getBranch());
  await a.event("session_shutdown");

  let down = true;
  const resumed = host({ sid: a.sid, entries, before: () => down ? daemonUnavailable() : undefined });
  await resumed.event("session_start");
  try {
    expect((await prompt(resumed))?.message?.content ?? "").not.toContain("Current plan");
    await resumed.event("session_stop", { signal: undefined });
    expect((await prompt(resumed))?.message?.content ?? "").not.toContain("Current plan");
    down = false;
    await resumed.event("session_stop", { signal: undefined });
    const sent = await prompt(resumed);
    expect(sent.message.content).toContain("Current plan (refs in parentheses)");
    expect(sent.message.content).toContain(`v2test#${ticket}`);
  } finally { await resumed.event("session_shutdown"); }
});

test("a per-prompt inbox read in a schema this plugin cannot read changes nothing, and the same requests in schema 1 reach the prompt", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/schema-read";
  process.env.KATA_OMP_LIVE_INBOX = "0";
  let version: number | undefined;
  const app = host({ before: (args: string[]) => args[0] === "inbox"
    ? { code: 0, stdout: JSON.stringify({ ...version ? { kata_api_version: version } : {}, requests: [{ ref: "v2test#schema", from: "v2-builder", message: "schema-request-7731" }] }), stderr: "" } : undefined });
  await app.event("session_start"); await app.contractReady;
  try {
    await prompt(app);
    expect((await prompt(app))?.message?.content ?? "").not.toContain("schema-request-7731");
    version = 1;
    await prompt(app);
    expect((await prompt(app))?.message?.content).toContain("schema-request-7731");
  } finally { await app.event("session_shutdown"); }
});

test("omp's system prompt carries the merged-only rule and the work.pr_url instruction, and leaves create and claim to the plugin and the rest of Kata to the contract", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Open a PR"]);
  const text = (await prompt(app)).systemPrompt.join("\n");
  expectRules(text, "open-pr");
  expect(text).toContain(PR_URL);
  expectRules(text, "never-create-claim");
  expect(text).toContain("follows the contract");
});

test("omp's prompt shows a reordered todo list in its new order", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Backup fixture", "Deploy fixture"]);
  await outside(app, [["Deploy fixture", "pending"], ["Backup fixture", "pending"]]);
  const text: string = (await prompt(app)).message.content;
  expect(text.indexOf("Deploy fixture")).toBeGreaterThan(-1);
  expect(text.indexOf("Deploy fixture")).toBeLessThan(text.indexOf("Backup fixture"));
  await app.event("session_shutdown");
});

test("a turn with nothing to tell still records the inbox address, so a later move is not told as emptied", () => {
  const branch: any[] = [{ type: "custom_message", customType: "kata-prompt", details: { inbox: "request-a", plan: "" } }];
  const replay = promptReplay({ delivered: () => {} }, (customType, data) => branch.push({ type: "custom", customType, data }));
  const turn = (inbox: string, inboxAt: string) => replay.build({ systemPrompt: ["base"] }, { sessionManager: { getBranch: () => branch } }, { inbox, inboxAt }, false)?.message;
  expect(turn("request-a", "me/a")).toBeUndefined();
  expect(turn("", "me/b")).toBeUndefined();
  // Requests that stood as separate messages at the old address are not withdrawn at the new one, on any later turn.
  branch.push({ type: "custom", customType: "kata-prompt", data: { inbox: "", plan: "", apart: true, at: "me/a" } });
  expect(turn("", "me/b")).toBeUndefined();
  expect(turn("", "me/b")).toBeUndefined();
});

test("an inbox switched off and on again still withdraws what the model was told before", () => {
  const branch: any[] = [{ type: "custom_message", customType: "kata-prompt", details: { inbox: "request-a", plan: "", apart: true, at: "me/a" } }];
  const replay = promptReplay({ delivered: () => {} }, (customType, data) => branch.push({ type: "custom", customType, data }));
  const turn = (inbox: string, inboxAt: string) => replay.build({ systemPrompt: ["base"] }, { sessionManager: { getBranch: () => branch } }, { inbox, inboxAt }, false)?.message;
  expect(turn("", "")).toBeUndefined();
  expect(turn("", "me/a")?.content).toContain("No request delivered to you as a separate message stands either");
});

test("once the last request delivered as a separate message clears, the model is told none stands", () => {
  const branch: any[] = [];
  const replay = promptReplay({ delivered: () => {} }, () => {});
  const turn = (sections: { inbox: string; inboxTold?: true }) => {
    const message = replay.build({ systemPrompt: ["base"] }, { sessionManager: { getBranch: () => branch } }, sections, false)?.message;
    if (message) branch.push({ type: "custom_message", ...message });
    return message?.content;
  };
  turn({ inbox: "request-a" });
  expect(turn({ inbox: "", inboxTold: true })).toContain("separate messages still stand");
  const cleared = turn({ inbox: "" });
  expect(cleared).toContain("separate message");
  expect(cleared).not.toContain("still stand");
  expect(turn({ inbox: "" })).toBeUndefined();
});

test("a request delivered as a message of its own is told withdrawn although no earlier prompt said it stands", () => {
  const delivered = { type: "message", message: { role: "user", content: [{ type: "text", text: deliveryText("kp#ab12", "alice/lead", { from: "alice", message: "stop" } as never) }] } };
  for (const seenStanding of [true, false]) {
    const branch: any[] = [];
    const replay = promptReplay({ delivered: () => {} }, () => {});
    const turn = (sections: { inbox: string; inboxTold?: true }) => {
      const message = replay.build({ systemPrompt: ["base"] }, { sessionManager: { getBranch: () => branch } }, sections, false)?.message;
      if (message) branch.push({ type: "custom_message", ...message });
      return message?.content;
    };
    expect(turn({ inbox: "" })).toBeUndefined();
    branch.push(delivered);
    if (seenStanding) expect(turn({ inbox: "", inboxTold: true })).toBeUndefined();
    expect(turn({ inbox: "" }), `seen standing: ${seenStanding}`).toContain("separate message");
    expect(turn({ inbox: "" })).toBeUndefined();
  }
});

test("a contract already in the prompt is not added again when only its surrounding whitespace differs", () => {
  const replay = promptReplay({ delivered: () => {} }, () => {});
  const built = replay.build({ systemPrompt: ["<other>\nthe whole contract\n</other>"] }, { sessionManager: { getBranch: () => [] } }, { contract: "the whole contract\n\n" }, false);
  expect(built?.systemPrompt).toBeUndefined();
});
