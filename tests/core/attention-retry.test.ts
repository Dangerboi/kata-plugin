import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { testKataMeets } from "../support/kata-version";
import { delegatesFixture } from "./delegates-fixture";

const { lead, ticketRef, kata, show, fault, heldByAnotherDelegate } = delegatesFixture();
type Lead = ReturnType<typeof lead>;

/** A lead with a plan of its own, a ticket it owns outside it, and the attention starts Kata was asked for on that ticket. */
async function openLead(title: string, claim: string[] = []) {
  // With a plan made, the claim is kept and not adopted as its parent, so no saved claim is left for a later hook to finish.
  const a = lead();
  await a.core.session.start(a.ctx);
  await a.plan(["Own step"]);
  const ref = await ticketRef(title);
  await kata(["claim", ref, ...claim, "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const starts: string[][] = [];
  fault.refuse = args => { if (args[0] === "agent-hook" && args[3] === "start" && args.includes(ref)) starts.push(args); return undefined; };
  return { a, ref, starts };
}

/** `openLead` whose claim's attention start met an outage. */
async function lostClaim(title: string) {
  const it = await openLead(title);
  fault.unreachable = args => args[0] === "agent-hook" && args[3] === "start";
  await it.a.core.tools.result(it.a.ctx, { shell: { command: `kata claim ${it.ref}` }, content: "", isError: false, details: { exitCode: 0 } });
  await it.a.core.tools.idle(5000);
  fault.unreachable = undefined;
  expect((await show(it.ref)).issue.metadata?.["work.attention"]).toBeUndefined();
  it.starts.length = 0;
  return it;
}

for (const [next, run] of [
  ["prompt", (a: Lead) => a.core.session.beforePrompt(a.ctx, { contract: false, inbox: false })],
  ["todo call", (a: Lead) => a.view()],
] as const) test(`a claim whose attention start met an outage gets it at the next ${next}`, async () => {
  // With a plan made, the claim is kept and not adopted as its parent, so no saved claim is left for a later hook to finish.
  const a = lead();
  await a.core.session.start(a.ctx);
  await a.plan(["Own step"]);
  const ref = await ticketRef(`Retried at the next ${next}`);
  await kata(["claim", ref, "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  let refused = 0;
  fault.unreachable = args => {
    const start = args[0] === "agent-hook" && args[3] === "start";
    if (start) refused++;
    return start;
  };
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref}` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(refused).toBe(1);
  expect((await show(ref)).issue.metadata?.["work.attention"]).toBeUndefined();
  fault.unreachable = undefined;
  await run(a);
  await a.core.tools.idle(5000);
  expect((await show(ref)).issue.metadata?.["work.attention"]).toBe("ok");
});

// Each makes the ticket no longer the lead's to start, and answers how to give it back.
const ownership: [string, (ref: string) => Promise<() => Promise<unknown>>, dropped: boolean][] = [
  ["closed", async ref => { await kata(["close", ref, "--wontfix", "--message", "Closed by hand in this test, so the owed start finds the ticket closed.", "--json"]); return () => kata(["reopen", ref, "--json"]); }, true],
  ["released", async ref => { await kata(["unassign", ref, "--json"]); return () => kata(["claim", ref, "--json"]); }, true],
  ["taken over", async ref => { await kata(["claim", ref, "--as", "someone-else", "--force", "--json"]); return () => kata(["claim", ref, "--force", "--json"]); }, true],
  ["delegated", async ref => {
    const before = Object.keys((await show(ref)).issue.metadata ?? {});
    await heldByAnotherDelegate(ref, "holder");
    return async () => {
      for (const key of Object.keys((await show(ref)).issue.metadata ?? {})) if (!before.includes(key)) await kata(["meta", "unset", ref, key, "--json"]);
      await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
    };
  }, false],
  ["closed under a dead subagent's marks", async ref => {
    const before = Object.keys((await show(ref)).issue.metadata ?? {});
    await heldByAnotherDelegate(ref, "holder");
    await kata(["close", ref, "--wontfix", "--message", "Closed by hand in this test, so the owed start finds the ticket closed.", "--json"]);
    return async () => {
      await kata(["reopen", ref, "--json"]);
      for (const key of Object.keys((await show(ref)).issue.metadata ?? {})) if (!before.includes(key)) await kata(["meta", "unset", ref, key, "--json"]);
      await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
    };
  }, true],
];
for (const [form, take, dropped] of ownership) test(`an owed start of a ticket that was ${form} is not sent, and is ${dropped ? "dropped" : "kept"}`, async () => {
  const { a, ref, starts } = await lostClaim(`Owed, then ${form}`);
  const back = await take(ref);
  await a.view();
  expect(starts).toEqual([]);
  await back();
  // Past the wait a hold leaves.
  fault.skew = LIMITS.attentionRetryMs;
  await a.view();
  expect(starts).toHaveLength(dropped ? 0 : 1);
});

test("a claim whose expiry write met an outage gets its attention start later", async () => {
  const { a, ref, starts } = await openLead("Expiry write lost", ["--ttl", "1h"]);
  fault.unreachable = args => args[0] === "assign";
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref}` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(starts).toEqual([]);
  fault.unreachable = undefined;
  await a.view();
  expect(starts).toHaveLength(1);
  expect((await show(ref)).issue.assignment_expires_on ?? null).toBeNull();
});

for (const command of ["claim", "meta set"] as const) test(`a ${command} whose first ownership read met an outage gets its attention start later`, async () => {
  const { a, ref, starts } = await openLead(`First read lost, ${command}`);
  if (command === "meta set") await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
  fault.unreachable = args => args[0] === "show" && args.includes(ref);
  await a.core.tools.result(a.ctx, { shell: { command: command === "claim" ? `kata claim ${ref}` : `kata meta set ${ref} work.attention ok` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(starts).toEqual([]);
  fault.unreachable = undefined;
  await a.view();
  expect(starts).toHaveLength(1);
});

test("a claim by bare id whose pin meets an outage gets its attention start later", async () => {
  const { a, ref, starts } = await openLead("Pin lost");
  const short = ref.split("#")[1]!;
  fault.unreachable = args => args[0] === "show" && args.includes(short);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${short}` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(starts).toEqual([]);
  fault.unreachable = undefined;
  await a.view();
  expect(starts).toHaveLength(1);
});

test("a session's first claim whose ownership read meets an outage gets its attention start later", async () => {
  const a = lead();
  await a.core.session.start(a.ctx);
  const ref = await ticketRef("First claim lost");
  await kata(["claim", ref, "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  const starts: string[][] = [];
  fault.refuse = args => { if (args[0] === "agent-hook" && args[3] === "start" && args.includes(ref)) starts.push(args); return undefined; };
  fault.unreachable = args => args[0] === "show" && args.includes(ref);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref}` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(starts).toEqual([]);
  fault.unreachable = undefined;
  await a.view();
  expect(starts).toHaveLength(1);
});

for (const form of ["a ticket item of the plan", "another ticket under KATA_REF"] as const) test(`a claim of ${form} whose pin met an outage gets no attention start later`, async () => {
  const fixed = form === "another ticket under KATA_REF";
  if (fixed) process.env.KATA_REF = await ticketRef("The fixed parent");
  try {
    const a = lead();
    await a.core.session.start(a.ctx);
    const ref = await ticketRef(`Pin lost, ${form}`);
    await a.plan(fixed ? ["Own step"] : ["Own step", `${ref}: wire it`]);
    await kata(["claim", ref, "--json"]);
    await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
    const starts: string[][] = [];
    fault.refuse = args => { if (args[0] === "agent-hook" && args[3] === "start" && args.includes(ref)) starts.push(args); return undefined; };
    const short = ref.split("#")[1]!;
    fault.unreachable = args => args[0] === "show" && args.includes(short);
    await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${short}` }, content: "", isError: false, details: { exitCode: 0 } });
    await a.core.tools.idle(5000);
    fault.unreachable = undefined;
    await a.view();
    expect(starts).toEqual([]);
  } finally { if (fixed) delete process.env.KATA_REF; }
});

// Kata before 0.27.0 gives no hint to claim a ticket.
test.if(testKataMeets("0.27.0"))("`meta set work.attention ok` on a ticket the lead was told to claim starts its attention with Kata up", async () => {
  const a = lead();
  await a.core.session.start(a.ctx);
  await a.plan(["Own step"]);
  const ref = await ticketRef("Hinted, then set ok");
  await kata(["claim", ref, "--as", "someone-else", "--json"]);
  await expect(a.delegates.check([`Work ${ref}: do the work`], "hinting-call", undefined)).rejects.toThrow(/kata claim/);
  await kata(["claim", ref, "--force", "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
  const starts: string[][] = [];
  fault.refuse = args => { if (args[0] === "agent-hook" && args[3] === "start" && args.includes(ref)) starts.push(args); return undefined; };
  await a.core.tools.result(a.ctx, { shell: { command: `kata meta set ${ref} work.attention ok` }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(starts).toHaveLength(1);
});

