import { expect, test } from "bun:test";
import { federationOffline } from "../support/kata-errors";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexReal, E, hook, contextOf, OUT_OF_TIME, cutPlan, orderedLead } from "./codex-host";

// A cut-off update_plan: which hooks replay it, what the lead is told and the order it keeps.

const real = codexReal();

// A hook whose pass took every step but was cut before the entries were saved leaves the entries as they were: the record it saves has no sign that it finished, so the hooks after it replay it.
test("a hook of any kind after a cut update_plan leaves the record, even one a cut after the pass wrote as finished, so the next list reopens nothing", { timeout: 120000 }, async () => {
  const s = await cutPlan(real, "cut-after-pass");
  const file = path.join(s.data, "session", "cut-after-pass.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...saved, interrupted: { ...saved.interrupted, done: true } }));
  s.run(E.bashPre({ tool_use_id: "exec-any", tool_input: { command: "kata list" } }));
  s.run(E.stop({ last_assistant_message: "Done for now." }));
  expect(s.state().interrupted).toBeDefined();
  const closed = s.landed[1]!;
  expect((await real.run(["claim", closed.ref], s.root, undefined, real.env)).code).toBe(0);
  expect((await real.run(["close", closed.ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], s.root, undefined, real.env)).code).toBe(0);
  s.kw.forgetCalls();
  const call = s.plan({ [closed.title]: "completed" });
  expect(s.run(E.planPre(call)).stdout).toBe("");
  expect(s.run(E.planPost(call)).status).toBe(0);
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  expect((await s.children()).find(child => child.title === closed.title)!.status).toBe("closed");
});

test("the lead is told once, across hook processes, which steps of a cut-off update_plan still have no issue", { timeout: 120000 }, async () => {
  const s = await cutPlan(real, "cut-told");
  // The hub does not answer the creates the replay needs: the daemon is up, so the steps stay without issues and are named.
  s.kw.refuse("create*", federationOffline());
  const missing = s.steps.filter(step => !s.landed.some(child => child.title === step));
  const told = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(told).toContain("did not take");
  for (const step of missing) expect(told).toContain(`"${step}"`);
  for (const child of s.landed) expect(told.split("did not take")[1]).not.toContain(`"${child.title}"`);
  expect(s.state().interrupted.told).toBeDefined();
  expect(contextOf(s.run(E.prompt({ prompt: "Continue again" })).stdout)).not.toContain("did not take");
  s.kw.refuse(undefined);
  const after = contextOf(s.run(E.prompt({ prompt: "Once more" })).stdout);
  expect(after).not.toContain("did not take");
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});

test("a delegate's start and prompt recover nothing: the replay belongs to the lead's events", { timeout: 120000 }, async () => {
  const s = await cutPlan(real, "cut-delegate");
  s.kw.forgetCalls();
  s.run(E.subStart({ agent_id: "child-x", transcript_path: "/nope" }));
  s.run(E.prompt({ prompt: "Delegate prompt", agent_id: "child-x" }));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
  expect((await s.children()).length).toBeLessThan(s.steps.length);
});

test("an update_plan that only reordered the list and was cut off is replayed with its order on the next prompt", { timeout: 120000 }, async () => {
  const s = orderedLead(real, "order-cut");
  s.send("Backup", "Deploy");
  const kw = s.kw;
  // Every Kata call is held past the hook's budget: the reorder is accepted, and its hook is cut before it mirrors anything.
  kw.holdCalls();
  const call = { tool_input: { plan: [{ step: "Deploy order-cut", status: "pending" }, { step: "Backup order-cut", status: "pending" }] }, tool_use_id: "exec-order-cut-reorder" };
  const cut = hook(real.cwd, { ...s.env, KATA_CODEX_HOOK_BUDGET_MS: "3000" }, { ...E.planPost(call), session_id: "order-cut", cwd: real.cwd });
  kw.releaseCalls();
  expect(cut.stderr).toContain(OUT_OF_TIME);
  const next = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(s.shown(next)).toEqual(["Deploy", "Backup"]);
  // The parent and the two steps are the only issues ever made.
  expect(s.calls("create")).toHaveLength(3);
  for (const verb of ["reopen", "close", "edit"]) expect(s.calls(verb)).toEqual([]);
});
