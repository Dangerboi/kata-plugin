import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";

const { lead, ticketRef, kata, show, fault } = delegatesFixture();
type Lead = ReturnType<typeof lead>;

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
