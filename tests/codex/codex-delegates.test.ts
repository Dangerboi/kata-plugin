import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acceptedByCodex, codexReal, CONFIGURED_HOME, E, POLLED, hook, planFixture, contextOf, freeSpawnLead, bounded, OUT_OF_TIME } from "./codex-host";

// Binding a child to its plan item, what an untracked child owes, claims and the Stop reminder.

const real = codexReal();

test("Codex's lead is told an item and a repeated name come from the spawn's task_name, not a line it never wrote", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "named-real");
  const told = () => contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
  f.spawn("c1", "reader_named");
  f.start("named-1", "reader_named");
  const first = told();
  expect(first).toMatch(/added plan item "reader_named" \(codextest#[a-z0-9]+\) from its `task_name`/);
  expect(first).not.toContain("Kata task:");
  // The first child still holds the item.
  f.spawn("c2", "reader_named");
  f.start("named-2", "reader_named");
  const second = told();
  expect(second).toMatch(/`task_name` "reader_named" names codextest#[a-z0-9]+, which another agent/);
  expect(second).not.toContain("Kata task:");
});

test("Codex binds two same-type children by rollout agent_path and records their exit", { timeout: 20000 }, () => {
  const f = planFixture("bind-lead");
  try {
    // The lead is told how to name an item in task_name.
    const leadText = JSON.parse(f.run(E.start()).stdout).hookSpecificOutput.additionalContext;
    expect(leadText).toContain("`kata_plugin_ab12`");
    // A spawn tool without task_name leaves the issue with the lead.
    expect(leadText).toContain("Without `task_name` the delegate has no issue");
    expect(leadText).toContain("get its answer");
    expect(leadText).toContain("posted on the plan parent");
    expect(f.spawn("call-a", "demo_ab12").stdout).toBe("");
    const startA = f.start("child-a", "/root/demo_ab12");
    // A subagent hears its assignment only, not the lead's plan or update_plan rules.
    const contextA = JSON.parse(startA.stdout).hookSpecificOutput.additionalContext;
    expect(contextA).toContain("demo#ab12");
    expect(contextA).not.toContain("update_plan");
    expect(f.spawn("call-b", "demo_cd34").stdout).toBe("");
    const startB = f.start("child-b", "/root/demo_cd34");
    expect(startB.status).toBe(0);
    expect(contextOf(startB.stdout)).toContain("demo#cd34");
    // Each child runs as the teammate its item was assigned to, and the two differ.
    expect(f.teammate("ab12")).not.toBe(f.teammate("cd34"));
    const rewrite = f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.teammate("ab12")}'`);

    const before = f.log().length;
    const stop = f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted 3 files." }));
    expect(stop.status).toBe(0);
    // The exit settles the child's item: Kata is asked for it again.
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(true);
  } finally { f.close(); }
});

test("Codex leaves a child untracked when its rollout can't be read or its task_name names no plan item", { timeout: 20000 }, () => {
  const f = planFixture("untracked-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "demo_ab12");
    const holds = (stdout: string) => contextOf(stdout).includes("demo#ab12");
    expect(holds(f.start("child-a").stdout)).toBe(false);

    f.spawn("call-b", "other_ab12");
    expect(holds(f.start("child-b", "/root/other_ab12").stdout)).toBe(false);

    // A nested child whose path ends in a waiting call's name is not that call's.
    expect(holds(f.start("grandchild", "/root/other_ab12/demo_ab12").stdout)).toBe(false);
    // The call keeps waiting under its exact path: the child that carries it takes it.
    expect(holds(f.start("child-c", "/root/demo_ab12").stdout)).toBe(true);

    // An untracked child's Kata commands still run as its own teammate.
    const rewrite = f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    expect(JSON.parse(rewrite.stdout).hookSpecificOutput.updatedInput.command).toContain("--teammate");
  } finally { f.close(); }
});

test("Codex preserves an untracked child notice across a later spawn and plan update", { timeout: 20000 }, () => {
  const f = planFixture("owed-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    expect(f.spawn("call-a", "other_ab12").status).toBe(0);
    expect(f.start("child-a", "/root/other_ab12").status).toBe(0);
    // The hooks of this fixture never leave the notice owed, so the saved record is written the way a core that owes one writes it.
    const state = f.state();
    state.delegates.find((r: any) => r.id === "child-a").unnamed = {};
    writeFileSync(path.join(f.root, "session", "owed-lead.json"), JSON.stringify(state));
    expect(f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" })).status).toBe(0);
    expect(f.spawn("call-b", "demo_cd34").status).toBe(0);
    const post = f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }] } }));
    expect(post.status).toBe(0);
    const told = JSON.parse(post.stdout).hookSpecificOutput.additionalContext;
    expect(told).toContain("child-a ran untracked");
    expect(told).toContain("`task_name`");
    expect(told).not.toContain("Kata task:");
  } finally { f.close(); }
});

// A lead's update_plan result takes a delegate's one-time line, then waits to learn whether a ticket another delegate left is closed (`slow-ticket` holds that read) before it sets its answer.
// A hook cut off in that wait sent nothing, so the line stays owed to the next event.
const DELEGATE_LINES = [
  { name: "a finding", plant: { finding: { uid: "f1", handle: "c:abc123", ref: "demo#ab12", outcome: "completed" } }, flag: (record: any) => record.finding.told, line: "its finding is c:abc123" },
  { name: "an item a Kata task line made", plant: { madeItem: { title: "Probe the cache", phase: "Tasks" } }, flag: (record: any) => record.madeItem.told, line: 'added plan item "Probe the cache"' },
];

for (const { name, plant, flag, line } of DELEGATE_LINES) {
  const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
  const owe = (f: ReturnType<typeof planFixture>, session: string, leftTicket = false) => {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" }));
    const state = f.state();
    Object.assign(state.delegates.find((r: any) => r.id === "child-a"), plant);
    // The ticket the child left for the lead; its own run was told already.
    if (leftTicket) state.delegates.find((r: any) => r.id === "child-a").doneTickets = [{ ref: "demo#zz77", content: "Left ticket", delegateTold: true }];
    writeFileSync(path.join(f.root, "session", `${session}.json`), JSON.stringify(state));
  };
  const told = (f: ReturnType<typeof planFixture>) => flag(f.state().delegates.find((r: any) => r.id === "child-a"));

  test(`${name} a plan result took stays owed when the hook is cut off before its answer, and the next prompt tells it once`, { timeout: 60000 }, () => {
    const f = planFixture("cut-owed-lead");
    try {
      owe(f, "cut-owed-lead", true);
      writeFileSync(path.join(f.root, "slow-ticket"), "");
      const cut = hook(f.root, bounded(f.env), { ...E.planPost({ tool_input: { plan } }), session_id: "cut-owed-lead", cwd: f.root });
      expect(cut.stderr).toContain(OUT_OF_TIME);
      expect(cut.stdout).not.toContain(line);
      rmSync(path.join(f.root, "slow-ticket"));
      expect(told(f)).toBeFalsy();
      expect(contextOf(f.run(E.prompt({ prompt: "Go on" })).stdout)).toContain(line);
      expect(told(f)).toBe(true);
      expect(contextOf(f.run(E.prompt({ prompt: "And now" })).stdout)).not.toContain(line);
    } finally { f.close(); }
  });

  test(`${name} a plan result tells is not told again`, { timeout: 30000 }, () => {
    const f = planFixture("control-owed-lead");
    try {
      owe(f, "control-owed-lead");
      const post = f.run(E.planPost({ tool_input: { plan } }));
      expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain(line);
      expect(told(f)).toBe(true);
      expect(contextOf(f.run(E.prompt({ prompt: "Go on" })).stdout)).not.toContain(line);
    } finally { f.close(); }
  });
}

test("a ticket a subagent left stays owed when the plan result that took it is cut off, and the next plan result tells it once", { timeout: 60000 }, () => {
  const f = planFixture("cut-ticket-lead");
  const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
  const line = "marked ticket demo#zz77";
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "" }));
    const state = f.state();
    state.delegates.find((r: any) => r.id === "child-a").doneTickets = [{ ref: "demo#zz77", content: "Left ticket", delegateTold: true }];
    writeFileSync(path.join(f.root, "session", "cut-ticket-lead.json"), JSON.stringify(state));
    const told = () => f.state().delegates.find((r: any) => r.id === "child-a").doneTickets[0].leadTold;
    writeFileSync(path.join(f.root, "slow-ticket"), "");
    const cut = hook(f.root, bounded(f.env), { ...E.planPost({ tool_input: { plan } }), session_id: "cut-ticket-lead", cwd: f.root });
    expect(cut.stderr).toContain(OUT_OF_TIME);
    rmSync(path.join(f.root, "slow-ticket"));
    expect(told()).toBeFalsy();
    const again = f.run(E.planPost({ tool_input: { plan } }));
    expect(contextOf(again.stdout)).toContain(line);
    expect(told()).toBe(true);
    expect(contextOf(f.run(E.planPost({ tool_input: { plan } })).stdout)).not.toContain(line);
  } finally { f.close(); }
});

test("Codex lets a spawn Codex rejected be retried, and refuses an item a started child holds", { timeout: 20000 }, () => {
  const f = planFixture("retry-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    // Codex rejects `Demo_ab12` (not lowercase) after PreToolUse and sends no result hook; its call waits with no child.
    f.spawn("call-a", "Demo_ab12");
    expect(f.spawn("call-b", "demo_ab12").stdout).toBe("");
    expect(contextOf(f.start("child-b", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    const again = f.spawn("call-c", "demo_ab12");
    expect(JSON.parse(again.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#ab12") });
    // A delegate's own spawn is not tracked: the child it starts binds nothing.
    f.run(E.spawnPre({ agent_id: "child-b", tool_use_id: "call-d", tool_input: { task_name: "demo_cd34", message: "gAAAAA…" } }));
    expect(contextOf(f.start("child-d", "/root/demo_cd34").stdout)).not.toContain("demo#cd34");
  } finally { f.close(); }
});

test("Codex includes a due inbox change in a blocking Stop reason", { timeout: 20000 }, () => {
  const f = planFixture("stop-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeFileSync(path.join(f.root, "request"), JSON.stringify({ kata_api_version: 1, requests: [{ ref: "codextest#one", title: "Inbox item", from: "codex-builder", message: "Due Stop request" }] }));
    const stop = f.due(E.stop({ last_assistant_message: "Done for now." }));
    expect(stop.status).toBe(0);
    const output = JSON.parse(stop.stdout);
    expect(output.decision).toBe("block");
    expect(output.systemMessage).toContain("Due Stop request");
    expect(output.reason).toContain("Count the files");
    expect(output.reason).toContain("Due Stop request");
  } finally { f.close(); }
});

test("Codex's Stop reminds once per turn without progress, counts the reminders since the user's last prompt, and says nothing to a question", { timeout: 20000 }, () => {
  const f = planFixture("stop-lead");
  try {
    const stop = (message = "Done for now.") => f.run(E.stop({ last_assistant_message: message }));
    const question = stop("Should I wait?");
    expect(question.status).toBe(0);
    expect(question.stdout).toBe("");
    const first = JSON.parse(stop().stdout);
    expect(first).toEqual({ decision: "block", reason: expect.stringContaining("Count the files (demo#ab12)") });
    expect(first.reason).toContain("(reminder 1/3)");
    expect(first.reason).toContain("--wontfix");
    expect(first.reason).not.toContain("block the remaining tasks");
    expect(stop().stdout).toBe("");
    // A tool result is progress: the next Stop is reminded again, as the second.
    f.run(POLLED);
    expect(JSON.parse(stop().stdout).reason).toContain("(reminder 2/3)");
    // A new prompt of the user starts the count again.
    f.run(E.prompt({ prompt: "Continue" }));
    expect(JSON.parse(stop().stdout).reason).toContain("(reminder 1/3)");
  } finally { f.close(); }
});

test("Codex does not take a failed lead `kata claim` with a text-only Bash result as a claim", { timeout: 20000 }, () => {
  const f = planFixture("claim-lead", false);
  try {
    const run = f.run;
    run(E.start());
    const call = { tool_use_id: "exec-1", tool_input: { command: "kata claim demo#zz99" } };
    run(E.bashPre(call));
    // Codex's result is the output text alone (the capture's failed `ls`), with no exit code.
    expect(run(E.bashPost({ ...call, tool_response: "error: issue demo#zz99 not found\n" })).status).toBe(0);
    expect(contextOf(run(E.start({ source: "resume" })).stdout)).not.toContain("Kata parent");
    expect(readFileSync(path.join(f.root, "log"), "utf8").split("\n").filter(line => line.includes("zz99") && !line.startsWith("show "))).toEqual([]);
  } finally { f.close(); }
});

// A hook runs under `sh` under the Codex process `pid`; a Codex process not listed in `alive` has ended.
type Under = { pid?: number; alive?: number[]; host?: string; ns?: string; start?: string; ended?: true };
function hooked(session: string) {
  const f = planFixture(session);
  f.env.KATA_CODEX_DELEGATES = "off";
  writeFileSync(path.join(f.root, "release-teammate"), "");
  const table = path.join(f.root, "processes.json"), repo = path.resolve(import.meta.dir, "../..");
  const under = ({ pid, alive = pid ? [pid] : [], host = "here", ns = "pid:[1]", start = "1", ended }: Under, event: Record<string, unknown>) => {
    const procs: Record<number, object> = { 90: { ppid: pid ?? 1, command: "sh", start: "1" } };
    for (const each of alive) procs[each] = { ppid: 1, command: "codex", start, ended };
    writeFileSync(table, JSON.stringify({ host, ns, parent: 90, procs }));
    const full = { ...event, session_id: session, cwd: f.root };
    const result = spawnSync(process.execPath, ["--preload", path.join(import.meta.dir, "fake-processes.ts"), "plugins/codex/src/hook.ts"], {
      cwd: repo, input: JSON.stringify(full), encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env, KATA_TEST_PROCESSES: table },
    });
    expect(result.status, result.stderr).toBe(0);
    acceptedByCodex(full, result.stdout);
    return result;
  };
  const spawnUnder = (who: Under, call: string) => under(who, E.spawnPre({ tool_use_id: call, tool_input: { task_name: "demo_ab12", message: "gAAAAA…" } }));
  // A child of the Codex process 500 takes demo#ab12.
  const startUnder = (who: Under, { work = true } = {}) => {
    spawnUnder(who, "call-a");
    under(who, E.subStart({ agent_id: "child-a", agent_type: "default", transcript_path: f.rollout("child-a", "/root/demo_ab12") }));
    // A run that used a tool is handed back for review; one that never did only frees its item.
    if (!work) return;
    under(who, E.bashPre({ agent_id: "child-a", tool_use_id: "work", tool_input: { command: "ls" } }));
    under(who, E.bashPost({ agent_id: "child-a", tool_use_id: "work", tool_input: { command: "ls" }, tool_response: "" }));
  };
  const reviewed = () => f.log().some(line => line.includes("needs-review") && line.includes("demo#ab12"));
  const refused = (stdout: string) => stdout.includes('"deny"') && stdout.includes("demo#ab12");
  const REPORT = "Counted 3 files.";
  const stop = () => E.subStop({ agent_id: "child-a", last_assistant_message: REPORT });
  // What a SubagentStop that could not get the lock leaves behind.
  const keepStop = () => {
    const dir = path.join(f.root, "session", `${session}.missed`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "child-a.json"), JSON.stringify({ agent: "child-a", turn: stop().turn_id, text: REPORT }));
  };
  const reports = () => f.log().filter(line => line.includes(REPORT)).length;
  return { f, under, spawnUnder, startUnder, reviewed, refused, stop, keepStop, reports };
}
const FIRST: Under = { pid: 500 };

test("Codex hands back the item of a subagent whose process is a zombie", { timeout: 60000 }, () => {
  const h = hooked("zombie-lead");
  try {
    h.startUnder(FIRST);
    h.under({ pid: 500, ended: true }, E.resume());
    expect(h.reviewed()).toBe(true);
  } finally { h.f.close(); }
});

test("Codex only frees the item of a dead process's subagent that never used a tool", { timeout: 60000 }, () => {
  const h = hooked("idle-lead");
  try {
    h.startUnder(FIRST, { work: false });
    h.under({ pid: 600 }, E.resume());
    expect(h.reviewed()).toBe(false);
    expect(h.refused(h.spawnUnder({ pid: 600 }, "call-b").stdout)).toBe(false);
  } finally { h.f.close(); }
});

test("Codex judges no subagent recorded in another pid namespace", { timeout: 60000 }, () => {
  const h = hooked("container-lead");
  try {
    h.startUnder(FIRST);
    const elsewhere = { pid: 600, ns: "pid:[2]" };
    h.under(elsewhere, E.resume());
    expect(h.reviewed()).toBe(false);
    expect(h.refused(h.spawnUnder(elsewhere, "call-b").stdout)).toBe(true);
  } finally { h.f.close(); }
});

test("Codex leaves a subagent with a kept stop to that stop when its session ends, and posts the report", { timeout: 60000 }, () => {
  const h = hooked("kept-end-lead");
  try {
    h.startUnder(FIRST);
    h.keepStop();
    h.under(FIRST, E.end());
    expect(h.reviewed()).toBe(false);
    h.under(FIRST, E.resume());
    expect(h.reports()).toBe(1);
    expect(h.reviewed()).toBe(true);
  } finally { h.f.close(); }
});

test("Codex does not free at a spawn the item of a subagent whose kept stop is still to apply", { timeout: 60000 }, () => {
  const h = hooked("kept-spawn-lead");
  try {
    h.startUnder(FIRST);
    h.keepStop();
    expect(h.refused(h.spawnUnder({ pid: 600 }, "call-b").stdout)).toBe(true);
    h.under({ pid: 600 }, E.prompt({ prompt: "Go on" }));
    expect(h.reports()).toBe(1);
  } finally { h.f.close(); }
});

test("Codex posts once the report of a stop that arrives after its run was judged lost and handed back", { timeout: 60000 }, () => {
  const h = hooked("late-stop-lead");
  try {
    h.startUnder(FIRST);
    h.under(FIRST, E.end());
    expect(h.reviewed()).toBe(true);
    expect(h.reports()).toBe(0);
    h.under(FIRST, h.stop());
    h.under(FIRST, h.stop());
    h.under(FIRST, E.resume());
    expect(h.reports()).toBe(1);
  } finally { h.f.close(); }
});

test("Codex posts the report of a stop that arrives before the lost run could be handed back", { timeout: 60000 }, () => {
  const h = hooked("unsettled-stop-lead");
  try {
    // With no tool run, the settle of a lost run posts nothing of its own.
    h.startUnder(FIRST, { work: false });
    writeFileSync(path.join(h.f.root, "fail-show"), "");
    h.under(FIRST, E.end());
    rmSync(path.join(h.f.root, "fail-show"));
    h.under(FIRST, h.stop());
    h.under(FIRST, E.resume());
    expect(h.reports()).toBe(1);
  } finally { h.f.close(); }
});

test("Codex keeps no run record of a subagent that finished", { timeout: 60000 }, () => {
  const h = hooked("finished-lead");
  try {
    h.startUnder(FIRST);
    h.under(FIRST, h.stop());
    h.under(FIRST, E.prompt({ prompt: "Go on" }));
    expect(h.f.state().runs ?? {}).toEqual({});
  } finally { h.f.close(); }
});

test("Codex answers a prompt without waiting out a hung hand back of a lost subagent", { timeout: 60000 }, () => {
  const h = hooked("slow-back-lead");
  try {
    h.startUnder(FIRST);
    // The exit note stays unanswered for 8 s; the whole hook budget is 8 s too.
    writeFileSync(path.join(h.f.root, "slow-comment"), "");
    const started = performance.now();
    const answered = h.under({ pid: 600 }, E.prompt({ prompt: "Go on" }));
    // Waiting for the hand back to the hook's signal takes 6.8 s alone.
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(answered.stderr).not.toContain(OUT_OF_TIME);
  } finally { rmSync(path.join(h.f.root, "slow-comment"), { force: true }); h.f.close(); }
});

for (const { name, later } of [
  { name: "a Codex process that was killed", later: { pid: 600 } },
  { name: "a pid that now names a later process", later: { pid: 500, start: "9" } },
]) test(`Codex hands back the item of a subagent of ${name} at the resume`, { timeout: 60000 }, () => {
  const h = hooked("dead-lead");
  try {
    h.startUnder(FIRST);
    h.under(later, E.resume());
    expect(h.reviewed()).toBe(true);
    expect(h.refused(h.spawnUnder(later, "call-b").stdout)).toBe(false);
  } finally { h.f.close(); }
});

test("Codex frees the item of a dead process's subagent at the spawn that asks for it", { timeout: 60000 }, () => {
  const h = hooked("dead-spawn-lead");
  try {
    h.startUnder(FIRST);
    expect(h.refused(h.spawnUnder({ pid: 600 }, "call-b").stdout)).toBe(false);
    expect(h.reviewed()).toBe(true);
  } finally { h.f.close(); }
});

test("Codex keeps the item held in a second window, whose session end frees nothing", { timeout: 60000 }, () => {
  const h = hooked("second-lead");
  try {
    h.startUnder(FIRST);
    const second = { pid: 600, alive: [500, 600] };
    h.under(second, E.resume());
    h.under(second, E.end());
    h.under(second, E.resume());
    expect(h.reviewed()).toBe(false);
    expect(h.refused(h.spawnUnder(second, "call-b").stdout)).toBe(true);
  } finally { h.f.close(); }
});

test("Codex hands back the subagents of a session that ends, though its process goes on", { timeout: 60000 }, () => {
  const h = hooked("ended-lead");
  try {
    h.startUnder(FIRST);
    h.under(FIRST, E.end());
    h.under(FIRST, E.resume());
    expect(h.reviewed()).toBe(true);
    expect(h.refused(h.spawnUnder(FIRST, "call-b").stdout)).toBe(false);
  } finally { h.f.close(); }
});

test("Codex keeps the item held when no Codex process was recorded, or one of another machine", { timeout: 60000 }, () => {
  for (const [session, started] of [["unrecorded-lead", {}], ["remote-lead", { pid: 500, host: "other" }]] as [string, Under][]) {
    const h = hooked(session);
    try {
      h.startUnder(started);
      h.under({ pid: 600 }, E.resume());
      expect(h.reviewed()).toBe(false);
      expect(h.refused(h.spawnUnder({ pid: 600 }, "call-b").stdout)).toBe(true);
    } finally { h.f.close(); }
  }
});

test("Codex judges a subagent by the process its latest event ran under", { timeout: 60000 }, () => {
  const h = hooked("moved-lead");
  try {
    h.startUnder(FIRST);
    // A read, judged without the lock: the process it ran under is noted for the prompt's hook to take in.
    h.under({ pid: 600 }, E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }));
    h.under({ pid: 600 }, E.prompt({ prompt: "Go on" }));
    expect(h.reviewed()).toBe(false);
  } finally { h.f.close(); }
});
