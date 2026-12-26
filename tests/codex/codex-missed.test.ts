import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { E, startHook, planFixture, contextOf, lockHolder, bounded, stuckKata, OUT_OF_TIME, RAN_OUT, spawnCall, RESERVE_DENIED, record, stopOf, commentsWith, underLock, childPre, type RunningHook } from "./codex-host";

// Spawn reservations and children whose start was missed or replayed.

// On its own: beside concurrent tests, their synchronous hooks count against this one's time limit.
test("a spawn that names an item is denied while another hook holds the session lock, and a retry once it is free reserves the item", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-locked-lead"), kata = stuckKata(f);
  let holder: RunningHook | undefined;
  try {
    holder = await lockHolder(f, kata, "spawn-locked-lead");
    const denied = await startHook(bounded(f.env), { ...spawnCall("call-a"), session_id: "spawn-locked-lead", cwd: f.root }).done;
    expect(denied.status).toBe(0);
    const output = JSON.parse(denied.stdout).hookSpecificOutput;
    expect(output.permissionDecision).toBe("deny");
    expect(output.permissionDecisionReason).toMatch(RESERVE_DENIED);
    // The lock wait ran out, or, on a slow machine, the deadline came while the hook still waited for it.
    expect(output.permissionDecisionReason).toMatch(/lock for \d+ ms|at its lock step after/);
    holder.child.kill("SIGKILL");
    await holder.done;
    expect(f.spawn("call-a", "demo_ab12").stdout).toBe("");
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; kata.releaseCalls(); f.close(); }
});

test.concurrent("a spawn that names an item is denied when the hook runs out of time before it could reserve", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-stall-lead");
  try {
    const file = path.join(f.root, "session", "spawn-stall-lead.json");
    rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const denied = await startHook(bounded(f.env), { ...spawnCall("call-a"), session_id: "spawn-stall-lead", cwd: f.root }).done;
    expect(JSON.parse(denied.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RESERVE_DENIED) });
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecisionReason).toMatch(RAN_OUT);
  } finally { f.close(); }
});

// A child whose SubagentStart found the lock held for the hook's whole wait.
async function missedStart(f: ReturnType<typeof planFixture>, kata: ReturnType<typeof stuckKata>, session: string, children: [id: string, transcript: string][]) {
  const holder = await lockHolder(f, kata, session);
  try {
    const hooks = await Promise.all(children.map(([agentId, transcript]) => startHook(bounded(f.env), { ...E.subStart({ transcript_path: transcript, agent_id: agentId, agent_type: "default" }), session_id: session, cwd: f.root }).done));
    for (const missed of hooks) expect(missed.stderr).toContain("skipped the SubagentStart hook");
  } finally { holder.child.kill("SIGKILL"); await holder.done; }
  for (const [agentId] of children) expect(f.state().delegates.some((record: any) => record.id === agentId)).toBe(false);
}

test.concurrent("a child whose start was missed is bound to its reserved item at its next event, and its report reaches that item", { timeout: 90000 }, async () => {
  const f = planFixture("missed-start-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    await missedStart(f, kata, "missed-start-lead", [["child-a", transcript]]);
    // The spawn's reservation is still waiting for the child, and the recovery takes it.
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    const next = f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
    expect(JSON.parse(next.stdout).hookSpecificOutput.updatedInput.command).toContain(`--teammate '${f.teammate("ab12")}'`);
    const before = f.log().length;
    f.run(E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, last_assistant_message: "Counted 3 files." }));
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(true);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a child whose start was missed and whose reservation is gone gets the item its task_name names", { timeout: 90000 }, async () => {
  const f = planFixture("missed-nores-lead"), kata = stuckKata(f);
  try {
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    await missedStart(f, kata, "missed-nores-lead", [["child-a", transcript]]);
    expect(f.state().pending ?? []).toEqual([]);
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
    expect(f.teammate("ab12")).toBe(record(f, "child-a").teammate);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a child whose start was missed and whose rollout does not prove its binding runs untracked, and the lead is told", { timeout: 120000 }, async () => {
  const f = planFixture("missed-unproved-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    // One rollout names another session as the parent, the other a grandchild's path.
    const foreign = f.rollout("child-a", "/root/demo_ab12", "another-session");
    const nested = f.rollout("child-b", "/root/demo_ab12/demo_cd34");
    await missedStart(f, kata, "missed-unproved-lead", [["child-a", foreign], ["child-b", nested]]);
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: foreign, tool_input: { command: "kata list" } }));
    f.run(E.childBashPre({ agent_id: "child-b", transcript_path: nested, tool_input: { command: "kata list" } }));
    for (const id of ["child-a", "child-b"]) expect(record(f, id)).toMatchObject({ state: "untracked" });
    expect(record(f, "child-a").planRef).toBeUndefined();
    // The reservation stays for the child that is the spawn's own.
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    const lead = JSON.parse(f.idle(E.prompt({ prompt: "Continue" })).stdout);
    expect(lead.systemMessage).toContain("child-a");
    expect(lead.systemMessage).toContain("child-b");
    expect(lead.systemMessage).toContain("untracked");
  } finally { kata.releaseCalls(); f.close(); }
});

test("a second turn of an untracked child that started again posts its second report, once, and a replay of either turn changes nothing", { timeout: 60000 }, () => {
  const f = planFixture("resumed-report-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    const first = f.state().delegates.find((r: any) => r.id === "child-a");
    // The same turn's start again resumes nothing.
    f.start("child-a", "/root/other_ab12", "turn-1");
    expect(f.state().delegates.find((r: any) => r.id === "child-a").followUp).toBeUndefined();
    // A new turn resumes the record under the same teammate and parent.
    f.start("child-a", "/root/other_ab12", "turn-2");
    expect(f.state().delegates.find((r: any) => r.id === "child-a")).toMatchObject({ followUp: true, teammate: first.teammate, reportedOn: first.reportedOn });
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    // A stop of the same turn that Codex delivers again posts nothing.
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a child that ended with nothing to resume starts over when it starts again, and its next report is posted", { timeout: 60000 }, () => {
  const f = planFixture("restarted-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    // No report: the record ends with no issue and no parent comment to resume.
    f.run(stopOf("child-a", "turn-1", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(f.state().delegates.find((r: any) => r.id === "child-a")).toMatchObject({ state: "recorded" });
    f.start("child-a", undefined, "turn-2");
    f.run(stopOf("child-a", "turn-2", "late report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "late report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a replayed start of a turn sends the child its assignment again and starts nothing", { timeout: 30000 }, () => {
  const f = planFixture("replayed-start-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    expect(contextOf(f.start("child-a", "/root/demo_ab12", "turn-1").stdout)).toContain("demo#ab12");
    const again = f.start("child-a", "/root/demo_ab12", "turn-1");
    expect(contextOf(again.stdout)).toContain("demo#ab12");
    expect(f.state().delegates).toHaveLength(1);
  } finally { f.close(); }
});

test.concurrent("a child whose start ran out of time before its item was assigned is assigned at its next event", { timeout: 60000 }, async () => {
  const f = planFixture("retry-assign-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    // The hook's deadline counts from its process start, and it takes the start only after its wait for the session's bind: on a loaded machine the deadline can come first.
    // Such a hook saved no record, which is not the case under test, so the same start is sent again.
    for (let tries = 0; tries < 3 && !record(f, "child-a"); tries++) {
      const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-1", agent_type: "default" }), session_id: "retry-assign-lead", cwd: f.root }).done;
      expect(cut.stderr).toContain(OUT_OF_TIME);
    }
    expect(record(f, "child-a")).toMatchObject({ state: "started" });
    kata.releaseCalls();
    f.run(childPre("child-a", transcript, "turn-1"));
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", planRef: "demo#ab12" });
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a finished child with nothing to resume whose next start was missed starts over at its next event", { timeout: 90000 }, async () => {
  const f = planFixture("missed-fresh-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    const transcript = f.rollout("child-a", "/root/other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    await underLock(f, kata, "missed-fresh-lead", E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-2", agent_type: "default" }));
    f.run(E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-2", last_assistant_message: "late report" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "late report")).toHaveLength(1);
  } finally { kata.releaseCalls(); f.close(); }
});

test("a spawn made just before a Stop still binds its child, and one made long before does not", { timeout: 30000 }, () => {
  const f = planFixture("calls-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.run(E.stop({ last_assistant_message: "Done for now." }));
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/demo_ab12" })]);
    expect(contextOf(f.start("child-a", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    f.spawn("call-b", "demo_cd34");
    const state = f.state();
    state.pending[0].at = Date.now() - 5 * 60_000;
    writeFileSync(path.join(f.root, "session", "calls-lead.json"), JSON.stringify(state));
    f.run(E.stop({ last_assistant_message: "Done again." }));
    expect(f.state().pending ?? []).toEqual([]);
  } finally { f.close(); }
});

test("a re-spawn of the same task_name gets a fresh minute for its child to bind, however old the first spawn's saved call was", { timeout: 30000 }, () => {
  const f = planFixture("respawn-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "demo_ab12");
    const state = f.state();
    state.pending[0].at = Date.now() - 55_000;
    writeFileSync(path.join(f.root, "session", "respawn-lead.json"), JSON.stringify(state));
    f.spawn("call-b", "demo_ab12");
    expect(Date.now() - f.state().pending[0].at).toBeLessThan(20_000);
  } finally { f.close(); }
});
