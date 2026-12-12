import { expect, test } from "bun:test";
import { daemonWhoami, eventually } from "../support/kata-fixture";
import { v2Fixture } from "./v2-fixture";

// An omp delegate runs in the lead's process but reads its own session inbox, <actor>/<teammate>, never the lead's.
const { scratch, kata, issue, host } = v2Fixture();

async function team(ids: string[], options: Parameters<typeof host>[0] = {}) {
  const lead = host(options); await lead.event("session_start"); await lead.init(["Implement widget"]);
  const workers: { id: string; sessionFile: string }[] = [];
  for (const id of ids) {
    const sessionFile = `${scratch}/${id}.jsonl`;
    await lead.emit("task:subagent:lifecycle", { id, agent: "scout", status: "started", sessionFile, description: `Survey ${id}` });
    workers.push({ id, sessionFile });
  }
  await lead.call({ op: "view" });
  return { lead, workers: workers.map(w => host({ sessionFile: w.sessionFile, agent: { kind: "sub", id: w.id, parentId: lead.ctx.agent.id } })) };
}
const prompt = async (app: ReturnType<typeof host>) => await app.event("before_agent_start", { systemPrompt: ["base"] }).then((result: any) => [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n"));
const turn = async (app: ReturnType<typeof host>) => { await prompt(app); return prompt(app); };
const addressOf = (text: string) => /Your Kata inbox is (\S+?);/.exec(text)?.[1];
const notify = async (ref: string, to: string, text: string) => { await kata(["notify", ref, "--to", to, "--message", text, "--json"]); };

test("a delegate's inbox holds what was sent to its own address, not the lead's or a sibling's", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-box";
  const { lead, workers: [a, b] } = await team(["inbox-a", "inbox-b"]);
  await lead.contractReady;
  const ref = await issue();
  const addressA = addressOf(await prompt(a)), addressB = addressOf(await prompt(b));
  expect(addressA).toMatch(/^v2-builder\/.+/);
  expect(addressB).toMatch(/^v2-builder\/.+/);
  expect(addressA).not.toBe(addressB);
  expect(addressA).not.toBe("v2-builder/lead-box");
  await notify(ref, addressA!, "for-delegate-a-6021");
  await notify(ref, "v2-builder/lead-box", "for-the-lead-6022");
  const [seenA, seenB, seenLead] = [await turn(a), await turn(b), await turn(lead)];
  expect(seenA).toContain("<kata_inbox>");
  expect(seenA).toContain("for-delegate-a-6021");
  expect(seenA).not.toContain("for-the-lead-6022");
  expect(seenB).not.toContain("for-delegate-a-6021");
  expect(seenB).not.toContain("for-the-lead-6022");
  expect(seenLead).toContain("for-the-lead-6022");
  expect(seenLead).not.toContain("for-delegate-a-6021");
  const reads = a.calls.filter(c => c[0] === "inbox");
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(c => c[2] === addressA)).toBe(true);
  await kata(["notify", ref, "--to", addressA!, "--clear", "--json"]);
  await kata(["notify", ref, "--to", "v2-builder/lead-box", "--clear", "--json"]);
});

test("a lead and a delegate preparing their prompts together each get their own inbox", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-race";
  const { lead, workers: [worker] } = await team(["race-a"]);
  await lead.contractReady;
  const ref = await issue();
  const address = addressOf(await prompt(worker))!;
  await notify(ref, address, "delegate-race-7031");
  await notify(ref, "v2-builder/lead-race", "lead-race-7032");
  for (let round = 0; round < 3; round++) {
    const [fromLead, fromWorker] = await Promise.all([prompt(lead), prompt(worker)]);
    // The first round only starts the reads: a request sent before a turn is shown by the next one.
    if (round === 0) continue;
    expect(fromLead).toContain("lead-race-7032");
    expect(fromLead).not.toContain("delegate-race-7031");
    expect(fromWorker).toContain("delegate-race-7031");
    expect(fromWorker).not.toContain("lead-race-7032");
  }
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
  await kata(["notify", ref, "--to", "v2-builder/lead-race", "--clear", "--json"]);
});

for (const [name, setting] of [["unset", undefined], ["a bare actor", "v2-builder"]] as const) test(`with KATA_INBOX_USER ${name}, a delegate has no inbox and is told of none`, async () => {
  if (setting) process.env.KATA_INBOX_USER = setting;
  const { workers: [worker] } = await team(["no-inbox"]);
  const ref = await issue();
  await notify(ref, "v2-builder", "person-only-8041");
  const seen = await turn(worker);
  expect(seen).toContain("you have no Kata issue");
  expect(seen).not.toContain("Your Kata inbox");
  expect(seen).not.toContain("<kata_inbox>");
  expect(worker.calls.filter(c => c[0] === "inbox")).toEqual([]);
  await kata(["notify", ref, "--to", "v2-builder", "--clear", "--json"]);
});

test("an assigned delegate's note names its inbox and it reads that address", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-assigned";
  const lead = host(); await lead.event("session_start");
  await lead.init(["Implement widget", "Write widget tests"]);
  await lead.event("tool_call", { toolName: "task", toolCallId: "assigned-box", input: { name: "Widget", task: 'Complete "Write widget tests"' } });
  const sessionFile = `${scratch}/assigned-box.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "assigned-box", status: "started", sessionFile, parentToolCallId: "assigned-box", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "assigned-box", parentId: lead.ctx.agent.id } });
  const first = await prompt(worker);
  const teammate = /your teammate is ([^.\s]+)\./.exec(first)?.[1];
  expect(teammate).toBeTruthy();
  expect(addressOf(first)).toBe(`v2-builder/${teammate}`);
  const ref = await issue();
  await notify(ref, `v2-builder/${teammate}`, "assigned-ping-9051");
  await prompt(worker);
  const delivered = await worker.event("before_agent_start", { systemPrompt: ["base"] });
  expect(delivered.message?.content).toContain("assigned-ping-9051");
  expect(delivered.systemPrompt.join("\n")).not.toContain("assigned-ping-9051");
  await kata(["notify", ref, "--to", `v2-builder/${teammate}`, "--clear", "--json"]);
});

test("a sub-agent context with no delegate record reads no inbox, not even the lead's", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-stray";
  const lead = host(); await lead.event("session_start"); await lead.contractReady;
  const ref = await issue();
  await notify(ref, "v2-builder/lead-stray", "for-the-lead-stray-9061");
  const stray = host({ agent: { kind: "sub", id: "stray-advisor", parentId: lead.ctx.agent.id } });
  const seen = await turn(stray);
  expect(seen).not.toContain("<kata_inbox>");
  expect(seen).not.toContain("for-the-lead-stray-9061");
  expect(stray.calls.filter(c => c[0] === "inbox")).toEqual([]);
  expect(await turn(lead)).toContain("for-the-lead-stray-9061");
  await kata(["notify", ref, "--to", "v2-builder/lead-stray", "--clear", "--json"]);
});

test("omp's advisor shares the lead's session and shows none of the lead's inbox", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-advisor";
  const lead = host(); await lead.event("session_start"); await lead.contractReady;
  const ref = await issue();
  await notify(ref, "v2-builder/lead-advisor", "lead-only-advisor-9071");
  expect(await turn(lead)).toContain("lead-only-advisor-9071");
  // The advisor runs as its own sub identity inside the session it advises, with no delegate record.
  const advisor = { ...lead.ctx, agent: { kind: "sub", id: "Advisor" } };
  const result = await lead.event("before_agent_start", { systemPrompt: ["base"] }, advisor);
  const seen = [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n");
  expect(seen).not.toContain("<kata_inbox>");
  expect(seen).not.toContain("lead-only-advisor-9071");
  await kata(["notify", ref, "--to", "v2-builder/lead-advisor", "--clear", "--json"]);
});

test("a revived delegate polls and receives its own inbox without a prompt hook", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-revive";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const lead = host(); await lead.event("session_start");
  await lead.init(["Implement widget"]);
  await lead.event("tool_call", { toolName: "task", toolCallId: "revived-result", input: { name: "Widget", task: 'Complete "Implement widget"' } });
  const sessionFile = `${scratch}/revived-result.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "revived-result", status: "started", sessionFile, parentToolCallId: "revived-result", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "revived-result", parentId: lead.ctx.agent.id } });
  const first = await prompt(worker);
  expect(first).toContain("Your Kata issue is");
  const readsBefore = worker.calls.filter((args: string[]) => args[0] === "inbox").length;
  expect(readsBefore).toBeGreaterThan(0);
  expect(await worker.event("before_agent_start", { reason: "revive", systemPrompt: ["base"] })).toBeUndefined();
  const event = { toolName: "read", content: [{ type: "text", text: "original" }], isError: false };
  await worker.event("tool_result", event);
  await eventually(async () => worker.calls.filter((args: string[]) => args[0] === "inbox").length > readsBefore, true);
  const address = worker.calls.filter((args: string[]) => args[0] === "inbox").at(-1)![2]!;
  expect(address).toMatch(/^v2-builder\//);
  const ref = await issue("revived notification");
  await notify(ref, address, "revived-ping");
  let delivered: any;
  await eventually(async () => { delivered = await worker.event("tool_result", event); return JSON.stringify(delivered ?? {}).includes("revived-ping"); }, true);
  expect(delivered.content[0].text).toBe("original");
  expect(delivered.content[1].text).toContain("<kata_inbox>");
});

// omp commits a hook's message to the branch; the fake host keeps the branch in `entries`.
const committing = async (app: ReturnType<typeof host>) => {
  const result: any = await app.event("before_agent_start", { systemPrompt: ["base"] });
  if (result?.message) app.entries.push({ type: "custom_message", customType: result.message.customType, content: result.message.content, details: result.message.details });
  return result?.message?.content ?? "";
};
const resultText = async (app: ReturnType<typeof host>) => JSON.stringify((await app.event("tool_result", { toolName: "read", content: [{ type: "text", text: "original" }], isError: false }))?.content ?? []);

test("a request a delegate saw on a tool result is not sent again by its next prompt, and the clear is announced once", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-agree";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const { lead, workers: [worker] } = await team(["agree-a"]);
  await lead.contractReady;
  const address = addressOf(await prompt(worker))!;
  const ref = await issue();
  await notify(ref, address, "agree-ping-5101");
  await eventually(async () => (await resultText(worker)).includes("agree-ping-5101"), true);
  expect(await committing(worker)).not.toContain("agree-ping-5101");
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
  await eventually(async () => (await resultText(worker)).includes("empty now"), true);
  expect(await committing(worker)).not.toContain("empty");
});

test("a clear a delegate's prompt announced is not announced again on its tool results", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-clear";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  const { lead, workers: [worker] } = await team(["clear-a"]);
  await lead.contractReady;
  const address = addressOf(await prompt(worker))!;
  const ref = await issue();
  await notify(ref, address, "clear-ping-5201");
  await eventually(async () => (await committing(worker)).includes("clear-ping-5201"), true);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
  await eventually(async () => (await committing(worker)).includes("now empty"), true);
  // The inbox poll is ordered: a request sent after the clear shows up on a later result, so every result read up to it has been checked.
  await notify(ref, address, "clear-after-5202");
  const seen: string[] = [];
  await eventually(async () => { const text = await resultText(worker); seen.push(text); return text.includes("clear-after-5202"); }, true);
  expect(seen.some(text => text.includes("empty now"))).toBe(false);
  await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("a delegate whose comment is refuted reads who refuted which comment in its own inbox, in the lead's wording", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead-box";
  const { lead, workers: [a] } = await team(["inbox-reply"]);
  await lead.contractReady;
  const address = addressOf(await prompt(a))!, teammate = address.split("/")[1]!;
  const target = await issue(), verifier = await issue();
  const finding = (await kata(["comment", target, "-m", "the delegate's finding", "--json"], undefined, { KATA_TEAMMATE: teammate })).comment;
  const suffix = finding.uid.toLowerCase().slice(-6);
  const answer = (await kata(["comment", verifier, "--refute", `${target}:${suffix}`, "-m", "x".repeat(60), "--json"], undefined, { KATA_TEAMMATE: "verifier-1" })).comment;
  const seen = await turn(a);
  expect(seen).toContain(`v2-builder/verifier-1 refuted your comment c:${suffix} on `);
  expect(seen).toContain(`(reply ${verifier.split("#").pop()}:${answer.uid.toLowerCase().slice(-6)} on `);
  expect(seen).toContain(`--thread c:${suffix}`);
  await kata(["notify", target, "--to", address, "--clear", "--json"]);
});

test("with KATA_OMP_SESSION_INBOX unset and no KATA_INBOX_USER a delegate still gets an inbox address", async () => {
  delete process.env.KATA_OMP_SESSION_INBOX;
  delete process.env.KATA_INBOX_USER;
  const { lead, workers: [worker] } = await team(["derived-a"], { before: (args: string[]) => args[0] === "whoami" ? { code: 0, stdout: daemonWhoami("v2-builder"), stderr: "" } : undefined });
  await lead.contractReady;
  expect(addressOf(await prompt(worker))).toMatch(/^v2-builder\/.+/);
});

test("with KATA_OMP_SESSION_INBOX=0 and a daemon-named actor a delegate gets no inbox address", async () => {
  delete process.env.KATA_INBOX_USER;
  process.env.KATA_OMP_SESSION_INBOX = "0";
  const { lead, workers: [worker] } = await team(["derived-off"], { before: (args: string[]) => args[0] === "whoami" ? { code: 0, stdout: daemonWhoami("v2-builder"), stderr: "" } : undefined });
  await lead.contractReady;
  expect(addressOf(await prompt(worker))).toBeUndefined();
});
