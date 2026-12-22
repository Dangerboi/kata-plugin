import { expect, test } from "bun:test";
import { LIMITS } from "../../plugins/codex/core/limits";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexReal, E, planFixture, contextOf, freeSpawnLead, BUDGET_MS } from "./codex-host";

// What the lead is owed, and a child's report at SubagentStop and SessionEnd.

const real = codexReal();

test("the lead is told what it is owed once, in its next prompt, and in a blocking Stop reason, never in a subagent's hooks", { timeout: 90000 }, async () => {
  const f = await freeSpawnLead(real, "owed-real");
  // A spawn whose name makes a plan item: the lead is owed the line that says so, which only an update_plan result used to carry.
  f.spawn("c1", "reader_owed");
  f.start("owed-1", "reader_owed");
  expect(f.run(E.prompt({ agent_id: "owed-1", prompt: "Go" })).stdout).not.toContain("added plan item");
  const prompt = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(prompt).toContain('added plan item "reader_owed"');
  expect(contextOf(f.run(E.prompt({ prompt: "Again" })).stdout)).not.toContain("added plan item");
  // The same line comes with a Stop that blocks first.
  f.spawn("c2", "reader_stop");
  f.start("owed-2", "reader_stop");
  const stop = JSON.parse(f.run(E.stop({ last_assistant_message: "Done for now." })).stdout);
  expect(stop.decision).toBe("block");
  expect(stop.reason).toContain('added plan item "reader_stop"');
  expect(contextOf(f.run(E.prompt({ prompt: "Once more" })).stdout)).not.toContain("added plan item");
});

test("an untracked child's final report lands on the plan parent from its own SubagentStop", { timeout: 20000 }, () => {
  const f = planFixture("report-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    expect(f.log().slice(before).join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

test("a tracked child that fired no tool hook still has its first report posted once on its item, then the item rolled back", { timeout: 30000 }, () => {
  const f = planFixture("quiet-tools-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    const stop = () => f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "The screenshot shows a clipped header." }));
    expect(stop().status).toBe(0);
    expect(stop().status).toBe(0);
    const calls = f.log().slice(before).join("\n");
    expect(calls.split("comment demo#ab12 ").filter(part => part.includes("clipped header"))).toHaveLength(1);
    expect(calls.indexOf("meta unset demo#ab12 codex.subagent_id")).toBeGreaterThan(calls.indexOf("clipped header"));
  } finally { f.close(); }
});

test("a tracked child that ran a shell command still hands its item back with the report, as before", { timeout: 30000 }, () => {
  const f = planFixture("shell-control-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." })).status).toBe(0);
    const calls = f.log().slice(before); 
    expect(calls.join("\n").split("comment demo#ab12 ").filter(part => part.includes("Counted 3 files."))).toHaveLength(1);
    expect(calls.some(line => line.startsWith("label add demo#ab12 needs-review"))).toBe(true);
  } finally { f.close(); }
});

test("a tracked child that fired no tool hook and returned no text leaves no comment", { timeout: 30000 }, () => {
  const f = planFixture("empty-stop-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "  " })).status).toBe(0);
    expect(f.log().slice(before).some(line => line.startsWith("comment "))).toBe(false);
  } finally { f.close(); }
});

test("a SubagentStop saves the child's exit within its budget when Kata is too slow for the lead's bind", { timeout: 30000 }, () => {
  const f = planFixture("slow-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    // The stop's wait for the bind ends 2.5 s before the hook's budget; the hook must be back within the budget itself, not a fixed figure beside Codex's 8 s.
    f.env.KATA_CODEX_HOOK_BUDGET_MS = String(BUDGET_MS);
    // Every `kata show` hangs: the bind's read of the plan parent never answers.
    writeFileSync(path.join(f.root, "slow-show"), "");
    const started = Date.now();
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
    rmSync(path.join(f.root, "slow-show"));
    const saved = f.state();
    // The exit and its report are saved.
    expect(saved.delegates.find((record: any) => record.id === "child-a")).toMatchObject({ exited: "ended", report: "alpha printed" });
    // The lead's next event settles the exit and posts the report that waited.
    f.run(E.prompt({ prompt: "Go on" }));
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

test("a tracked child's SubagentStop does not bind the lead's session", { timeout: 20000 }, () => {
  const f = planFixture("tracked-lead");
  try {
    expect(f.spawn("call-a", "demo_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/demo_ab12").status).toBe(0);
    const before = f.log().length;
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." })).status).toBe(0);
    const calls = f.log().slice(before);
    expect(calls.some(line => line.startsWith("show demo#ab12 "))).toBe(true);
    expect(calls.some(line => line.startsWith("show demo#par1 "))).toBe(false);
  } finally { f.close(); }
});

test("a SubagentStop whose lead bind failed makes no second plan parent and posts its report after the next bind", { timeout: 30000 }, () => {
  const f = planFixture("failed-bind-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    const before = f.log().length;
    // Every `kata show` fails: the lead's bind ends half rebuilt.
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    expect(f.log().slice(before).filter(line => line.startsWith("create"))).toEqual([]);
    f.run(E.prompt({ prompt: "Go on" }));
    const calls = f.log().slice(before);
    expect(calls.filter(line => line.startsWith("create"))).toEqual([]);
    expect(calls.join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

// A child's stop that finds Kata down leaves its report waiting; the lead's session then ends with no event after it.
function waitingReport(name: string) {
  const f = planFixture(name);
  f.env.KATA_CODEX_DELEGATES = "off";
  expect(f.spawn("call-a", "other_ab12").status).toBe(0);
  expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
  writeFileSync(path.join(f.root, "fail-show"), "");
  expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "alpha printed" })).status).toBe(0);
  rmSync(path.join(f.root, "fail-show"));
  expect(f.log().join("\n")).not.toContain("alpha printed");
  return f;
}

test("SessionEnd with a report waiting posts it within its budget when Kata answers slowly", { timeout: 30000 }, () => {
  const f = waitingReport("end-owed");
  try {
    // Kata answers, but slower than the bind's old zero wait.
    writeFileSync(path.join(f.root, "brief-show"), "");
    expect(f.run(E.end()).status).toBe(0);
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});

// The end's own work queues behind the bind its start began, so a slow Kata holds SessionEnd to its deadline timer, which prints and exits within the budget: the end is bounded, not quick.
test("SessionEnd with nothing waiting and a slow Kata still ends within its budget", { timeout: 30000 }, () => {
  const f = planFixture("end-nothing-owed");
  try {
    writeFileSync(path.join(f.root, "slow-show"), "");
    const started = Date.now();
    expect(f.run(E.end()).status).toBe(0);
    expect(Date.now() - started).toBeLessThan(LIMITS.fileHookCodexEndMs);
  } finally { f.close(); }
});

test("a report that the whole SessionEnd bound could not post stays saved for the lead's next event", { timeout: 30000 }, () => {
  const f = waitingReport("end-owed-down");
  try {
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.run(E.end()).status).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    expect(f.log().join("\n")).not.toContain("alpha printed");
    expect(f.state().delegates.find((record: any) => record.id === "child-a")).toMatchObject({ report: "alpha printed" });
    f.run(E.prompt({ prompt: "Go on" }));
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*alpha printed/);
  } finally { f.close(); }
});
