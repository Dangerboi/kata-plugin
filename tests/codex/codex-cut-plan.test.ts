import { expect, test } from "bun:test";
import { codexReal, E, contextOf, cutPlan } from "./codex-host";

// A cut-off update_plan: the next prompt, resume or list recovers it without reopening closed steps.

const real = codexReal();

// The cut-off plan, the steps it made closed in Kata (the first one after the plan's own, and the last, whose create may have landed with no pass left to record it), and then the whole list sent again.
async function closedAfterCut(session: string, prompted: boolean) {
  const s = await cutPlan(real, session);
  const closing = [...new Set([s.landed[1]!, s.landed[s.landed.length - 1]!])];
  for (const child of closing) {
    expect((await real.run(["claim", child.ref], s.root, undefined, real.env)).code).toBe(0);
    const done = await real.run(["close", child.ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], s.root, undefined, real.env);
    expect(done.code).toBe(0);
  }
  s.kw.forgetCalls();
  if (prompted) expect(s.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
  const call = s.plan(Object.fromEntries(closing.map(child => [child.title, "completed"])));
  expect(s.run(E.planPre(call)).stdout).toBe("");
  expect(s.run(E.planPost(call)).status).toBe(0);
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of closing) expect(after.find(c => c.title === child.title)!.status).toBe("closed");
}

test("a prompt after a cut-off update_plan never reopens a step closed since, and the next whole list is accepted", { timeout: 120000 }, () => closedAfterCut("cut-closed", true));

test("a whole list sent right after a cut-off update_plan never reopens a step closed since", { timeout: 120000 }, () => closedAfterCut("cut-closed-bare", false));

// What the lead's next prompt, or a resume, does for the steps a cut-off update_plan left without an issue: it makes them, from the saved record, and shows each one's ref.
async function recoveredBy(session: string, event: () => Record<string, unknown>) {
  const s = await cutPlan(real, session);
  s.kw.forgetCalls();
  const context = contextOf(s.run(event()).stdout);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of after) expect(context).toContain(`${child.title} (${child.ref})`);
  expect(context).not.toContain("did not take");
  expect(s.state().interrupted).toBeUndefined();
  // Nothing is made again, by the next prompt or by a whole list that repeats the one accepted.
  s.kw.forgetCalls();
  s.run(E.prompt({ prompt: "Continue" }));
  const call = s.plan();
  expect(s.run(E.planPre(call)).stdout).toBe("");
  s.run(E.planPost(call));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
}

test("a prompt after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-prompt", () => E.prompt({ prompt: "Continue" })));

test("a resume after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-resume", () => E.resume()));

test("a prompt while Kata is out of reach recovers nothing and says nothing of the steps left out; the first one after it does", { timeout: 120000 }, async () => {
  const s = await cutPlan(real, "cut-down");
  s.kw.kataDown();
  const during = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(during).not.toContain("did not take");
  expect(s.state().interrupted.list).toBeDefined();
  s.kw.kataDown(false);
  const after = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(after).toContain(`${s.steps[6]} (`);
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});
