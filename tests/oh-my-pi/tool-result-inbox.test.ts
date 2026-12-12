import { expect, spyOn, test } from "bun:test";
import { eventually, holdKata, settle } from "../support/kata-fixture";
import { v2Fixture } from "./v2-fixture";

const { host, scratch } = v2Fixture();

// An omp delegate in the lead's process, the only session that checks its inbox on tool results.
async function delegate(id: string, options: { before?: any } = {}) {
  const lead = host(); await lead.event("session_start"); await lead.init(["Implement widget"]);
  await lead.event("tool_call", { toolName: "task", toolCallId: id, input: { name: "Widget", task: 'Complete "Implement widget"' } });
  const sessionFile = `${scratch}/${id}.jsonl`;
  lead.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: id, index: 0 });
  return { lead, worker: host({ ...options, sessionFile, agent: { kind: "sub", id, parentId: lead.ctx.agent.id } }) };
}

test("result polling coalesces a held read and skips task and nested results", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/poll-result";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  let armed = false;
  const returned = Promise.withResolvers<void>();
  const held = holdKata(args => armed && args[0] === "inbox", () => ({ code: 0, stdout: JSON.stringify({ kata_api_version: 1, requests: [
    { ref: "v2test#own", from: "v2-builder", message: "own-message" },
  ] }), stderr: "" }));
  const { worker: app } = await delegate("coalesce-result", { before: async (args: string[], opts: any) => {
    const answer = await held.before(args, opts);
    if (armed && args[0] === "inbox") returned.resolve();
    return answer;
  } });
  await app.event("before_agent_start", { systemPrompt: ["base"] });
  await settle();
  const readsBefore = app.calls.filter((args: string[]) => args[0] === "inbox").length;
  armed = true;
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], isError: false };
  try {
    expect(await app.event("tool_result", event)).toBeUndefined();
    await held.entered;
    expect(await Promise.all([app.event("tool_result", event), app.event("tool_result", event)])).toEqual([undefined, undefined]);
  } finally { held.release(); }
  await returned.promise;
  await settle();
  expect(app.calls.filter((args: string[]) => args[0] === "inbox")).toHaveLength(readsBefore + 1);
  expect(await app.event("tool_result", { ...event, toolName: "task" })).toBeUndefined();
  expect(await app.event("tool_result", { ...event, parentToolCallId: "script" })).toBeUndefined();
  let delivered: any;
  await eventually(async () => { delivered = await app.event("tool_result", event); return JSON.stringify(delivered ?? {}).includes("own-message"); }, true);
});

test("prompt delivery, invalid interval fallback, failure, and A to B to A changes", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/timed-result";
  process.env.KATA_INBOX_POLL_SECONDS = "invalid";
  let clock = 1000, text = "A-message", fail = false, reads = 0;
  const clockSpy = spyOn(performance, "now").mockImplementation(() => clock);
  const { worker: app } = await delegate("timed-result", { before: (args: string[]) => {
    if (args[0] !== "inbox") return undefined;
    reads++;
    return fail ? { code: 1, stdout: "", stderr: "offline" } : { code: 0, stdout: JSON.stringify({ kata_api_version: 1, requests: text ? [{ ref: "v2test#clock", from: "v2-builder", message: text }] : [] }), stderr: "" };
  } });
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], isError: false };
  // `until` and `eventually` time out on performance.now, which this test pins, so the waits here run on the wall clock.
  const waitFor = async (condition: () => boolean) => {
    const end = Date.now() + 5000;
    while (!condition() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
    expect(condition()).toBe(true);
  };
  const deliveredWith = async (needle: string) => {
    const end = Date.now() + 5000;
    for (;;) {
      const delivered = JSON.stringify(await app.event("tool_result", event) ?? {});
      if (delivered.includes(needle) || Date.now() > end) return expect(delivered).toContain(needle);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    const prompt = await app.event("before_agent_start", { systemPrompt: ["base"] });
    expect(JSON.stringify(prompt)).toContain("A-message");
    const first = reads;
    expect(await app.event("tool_result", event)).toBeUndefined();
    clock += 14999;
    expect(await app.event("tool_result", event)).toBeUndefined();
    await settle();
    expect(reads).toBe(first);
    fail = true; clock += 1;
    expect(await app.event("tool_result", event)).toBeUndefined();
    await waitFor(() => reads === first + 1);
    fail = false; text = "B-message"; clock += 14999;
    await settle();
    expect(await app.event("tool_result", event)).toBeUndefined();
    await settle();
    expect(reads).toBe(first + 1);
    clock += 1; await app.event("tool_result", event);
    await waitFor(() => reads === first + 2);
    await deliveredWith("B-message");
    text = "A-message"; clock += 15000; await app.event("tool_result", event);
    await waitFor(() => reads === first + 3);
    await deliveredWith("A-message");
    text = "";
    const beforeClear = reads;
    const emptyPrompt = await app.event("before_agent_start", { systemPrompt: ["base"] });
    await waitFor(() => reads > beforeClear);
    // The prompt's message announces the clear, so the next tool results stay silent.
    expect(JSON.stringify(emptyPrompt ?? {})).not.toContain("A-message");
    expect(JSON.stringify(emptyPrompt ?? {})).toContain("now empty");
    expect(await app.event("tool_result", event)).toBeUndefined();
    expect(await app.event("tool_result", event)).toBeUndefined();
  } finally { clockSpy.mockRestore(); }
});

test("a personal inbox, an unrecorded advisor and the main session do not poll on results", async () => {
  process.env.KATA_INBOX_USER = "v2-builder";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const { worker: personal } = await delegate("personal-result");
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], isError: false };
  expect(await personal.event("tool_result", event)).toBeUndefined();
  await settle();
  expect(personal.calls.filter((a: string[]) => a[0] === "inbox")).toHaveLength(0);

  process.env.KATA_INBOX_USER = "v2-builder/advisor-result";
  let message = "lead-first";
  const lead = host({ before: (args: string[]) => args[0] === "inbox" ?
    { code: 0, stdout: JSON.stringify({ kata_api_version: 1, requests: [{ ref: "v2test#advisor", from: "v2-builder", message }] }), stderr: "" } : undefined });
  await lead.event("session_start");
  expect(JSON.stringify(await lead.event("before_agent_start", { systemPrompt: ["base"] }))).toContain("lead-first");
  message = "lead-changed";
  const reads = lead.calls.filter((a: string[]) => a[0] === "inbox").length;
  await lead.event("tool_result", event);
  await settle();
  const advisor = { ...lead.ctx, agent: { kind: "sub", id: "Advisor" } };
  expect(await lead.event("tool_result", event, advisor)).toBeUndefined();
  expect(await lead.event("tool_result", event)).toBeUndefined();
  expect(lead.calls.filter((a: string[]) => a[0] === "inbox")).toHaveLength(reads);
});

test("a reply notice row names the comment it answers, with one lookup per notice however often the inbox is read", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/reply-row";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const re = "01M8VDAEA424J9CDFC01Q452Q392";
  let extra = false;
  const comment = { uid: re, issue_short_id: "cq8s", project_name: "v2test", project_uid: "p1", reply: { handle: "xvfk:qnb1mp", issue_short_id: "xvfk", project_uid: "p1" } };
  const answer = (stdout: string) => ({ code: 0, stdout, stderr: "" });
  const lead = host({ before: (args: string[]) => {
    if (args[0] === "show" && args[1] === "v2test#cq8s") return answer(JSON.stringify({ kata_api_version: 1, comments: [comment] }));
    if (args[0] !== "inbox") return undefined;
    const requests: object[] = [{ ref: "v2test#cq8s", title: "t", from: "v2-builder", teammate: "verifier-1", message: "latest: refute c:52q392 by v2-builder/verifier-1", re, kind: "refute" }];
    if (extra) requests.push({ ref: "v2test#other", title: "t", from: "v2-builder", message: "second" });
    return answer(JSON.stringify({ kata_api_version: 1, requests }));
  } });
  await lead.event("session_start");
  const facts = "v2-builder/verifier-1 refuted your comment c:qnb1mp on v2test#xvfk (reply cq8s:52q392 on v2test#cq8s).";
  expect(JSON.stringify(await lead.event("before_agent_start", { systemPrompt: ["base"] }))).toContain(`${facts} Read it: kata show v2test#xvfk --thread c:qnb1mp`);
  extra = true;
  expect(JSON.stringify(await lead.event("before_agent_start", { systemPrompt: ["base"] }))).toContain("second");
  expect(lead.calls.filter((a: string[]) => a[0] === "show" && a[1] === "v2test#cq8s")).toHaveLength(1);
});

test("a reply notice whose lookup fails keeps its plain row and the read command, costs one show per inbox read, and names the target once Kata answers", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/reply-down";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const re = "01M8VDAEA424J9CDFC01Q452Q392";
  let offline = true;
  const comment = { uid: re, issue_short_id: "cq8s", project_name: "v2test", project_uid: "p1", reply: { handle: "xvfk:qnb1mp", issue_short_id: "xvfk", project_uid: "p1" } };
  const lead = host({ before: (args: string[]) => {
    if (args[0] === "show" && args[1] === "v2test#cq8s") return offline ? { code: 1, stdout: "", stderr: "offline" } : { code: 0, stdout: JSON.stringify({ kata_api_version: 1, comments: [comment] }), stderr: "" };
    if (args[0] !== "inbox") return undefined;
    return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, requests: [{ ref: "v2test#cq8s", title: "t", from: "v2-builder", message: "latest: refute c:52q392 by v2-builder", re, kind: "refute" }] }), stderr: "" };
  } });
  const shows = () => lead.calls.filter((a: string[]) => a[0] === "show" && a[1] === "v2test#cq8s").length;
  const reads = () => lead.calls.filter((a: string[]) => a[0] === "inbox").length;
  await lead.event("session_start");
  expect(JSON.stringify(await lead.event("before_agent_start", { systemPrompt: ["base"] }))).toContain(`latest: refute c:52q392 by v2-builder Read it: kata show v2test#cq8s --thread ${re}`);
  await lead.event("before_agent_start", { systemPrompt: ["base"] });
  // A failing lookup is asked again by the next read, and never more than once per read.
  expect(shows()).toBe(reads());
  expect(shows()).toBeGreaterThan(1);
  offline = false;
  const notice = JSON.stringify(await lead.event("before_agent_start", { systemPrompt: ["base"] }));
  expect(notice).toContain("refuted");
  expect(notice).toContain("c:qnb1mp on v2test#xvfk");
  const answered = shows();
  await lead.event("before_agent_start", { systemPrompt: ["base"] });
  expect(shows()).toBe(answered);
});
