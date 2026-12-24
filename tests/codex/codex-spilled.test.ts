import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { E, startHook, planFixture, lockHolder, bounded, stuckKata, OUT_OF_TIME, RAN_OUT, spawnCall, RESERVE_DENIED, record, stopOf, commentsWith, underLock, spillDir, childPre } from "./codex-host";

// Stops that could not get the session lock and are taken in by a later hook.

test.concurrent("a SubagentStop that cannot get the lock keeps its report, and the session's next hook posts it once and removes the file", { timeout: 90000 }, async () => {
  const f = planFixture("missed-stop-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.run(E.subStart({ transcript_path: transcript, agent_id: "child-a", agent_type: "default" }));
    f.run(E.childBashPre({ agent_id: "child-a", transcript_path: transcript, tool_input: { command: "kata list" } }));
    const stop = E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, last_assistant_message: "Counted 3 files." });
    const holder = await lockHolder(f, kata, "missed-stop-lead");
    try {
      const missed = await startHook(bounded(f.env), { ...stop, session_id: "missed-stop-lead", cwd: f.root }).done;
      expect(missed.stderr).toContain("report is kept");
    } finally { holder.child.kill("SIGKILL"); await holder.done; }
    const dir = path.join(f.root, "session", "missed-stop-lead.missed");
    expect(readdirSync(dir)).toHaveLength(1);
    // The stop was not seen: the child's record still runs.
    expect(record(f, "child-a")).toMatchObject({ state: "assigned" });
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(0);
    // The child ran a tool and closed nothing: its report is posted and the item is handed back, as for any stop.
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back", exited: "ended", report: "Counted 3 files." });
    // The stop that was replayed afterwards changes nothing.
    f.run(stop);
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back", exited: "ended", report: "Counted 3 files." });
    expect(f.state().delegates).toHaveLength(1);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a finished child whose next start was missed is resumed at its next event, and that turn's stop posts its report", { timeout: 90000 }, async () => {
  const f = planFixture("missed-turn2-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    const transcript = f.rollout("child-a", "/root/other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    const missed = await underLock(f, kata, "missed-turn2-lead", E.subStart({ transcript_path: transcript, agent_id: "child-a", turn_id: "turn-2", agent_type: "default" }));
    expect(missed.stderr).toContain("skipped the SubagentStart hook");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(f.state().turns["child-a"]).toMatchObject({ start: "turn-2", starts: ["turn-1", "turn-2"], stops: ["turn-1", "turn-2"] });
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a stop with an empty report that cannot get the lock still lands its exit at the next hook", { timeout: 90000 }, async () => {
  const f = planFixture("missed-empty-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    const missed = await underLock(f, kata, "missed-empty-lead", stopOf("child-a", "turn-1", ""));
    expect(missed.stderr).toContain("report is kept");
    expect(readdirSync(spillDir(f, "missed-empty-lead"))).toHaveLength(1);
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(spillDir(f, "missed-empty-lead"))).toHaveLength(0);
    // Nothing was done and nothing said: the item goes back, and the record is finished.
    expect(record(f, "child-a")?.exited ?? "settled").not.toBeUndefined();
    expect(f.state().turns["child-a"].stops).toEqual(["turn-1"]);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("spilled stops of two turns with the same text are two files, are both taken in, a write in progress is left alone, and a second read posts nothing again", { timeout: 120000 }, async () => {
  const f = planFixture("missed-two-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    const holder = await lockHolder(f, kata, "missed-two-lead");
    try {
      for (const turn of ["turn-1", "turn-2"]) {
        const result = await startHook(bounded(f.env), { ...stopOf("child-a", turn, "Same words."), session_id: "missed-two-lead", cwd: f.root }).done;
        expect(result.stderr).toContain("report is kept");
      }
    } finally { holder.child.kill("SIGKILL"); await holder.done; }
    const dir = spillDir(f, "missed-two-lead");
    expect(readdirSync(dir).sort()).toEqual(["child-a-turn-1.json", "child-a-turn-2.json"]);
    writeFileSync(path.join(dir, "child-a-turn-3.json.1234.tmp"), "{ half");
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toEqual(["child-a-turn-3.json.1234.tmp"]);
    expect(f.state().turns["child-a"].stops).toContain("turn-2");
    const posted = commentsWith(f, "Same words.").length;
    expect(posted).toBeGreaterThan(0);
    // A file a cut-off hook left behind after it saved is removed and posts nothing: its name is in the state.
    const state = f.state();
    state.spilled = ["child-a-turn-9.json"];
    writeFileSync(f.stateFile, JSON.stringify(state));
    writeFileSync(path.join(dir, "child-a-turn-9.json"), JSON.stringify({ agent: "child-a", turn: "turn-9", text: "Never posted." }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "Never posted.")).toHaveLength(0);
    expect(readdirSync(dir)).toEqual(["child-a-turn-3.json.1234.tmp"]);
    expect(commentsWith(f, "Same words.")).toHaveLength(posted);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a guarded Bash does not take in a spilled stop or wait for it, and the next prompt does", { timeout: 90000 }, async () => {
  const f = planFixture("missed-guard-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    await underLock(f, kata, "missed-guard-lead", stopOf("child-a", "turn-1", "Counted."));
    const dir = spillDir(f, "missed-guard-lead");
    const before = f.log().length;
    f.run(E.bashPre({ tool_input: { command: "true" } }));
    f.run(E.bashPost({ tool_input: { command: "true" }, tool_response: "" }));
    expect(readdirSync(dir)).toHaveLength(1);
    expect(record(f, "child-a").exited).toBeUndefined();
    expect(f.log().slice(before).some(line => line.startsWith("show demo#ab12 "))).toBe(false);
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(0);
    expect(record(f, "child-a").exited).toBe("ended");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a spawn cut off after its reservation does not say it could not reserve, and a stage other than load is named", { timeout: 60000 }, async () => {
  const f = planFixture("spawn-stage-lead"), kata = stuckKata(f);
  try {
    const denied = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...spawnCall("call-a"), session_id: "spawn-stage-lead", cwd: f.root }).done;
    const reason = JSON.parse(denied.stdout).hookSpecificOutput.permissionDecisionReason;
    expect(reason).toMatch(RESERVE_DENIED);
    expect(RAN_OUT.exec(reason)?.groups?.stage).toMatch(/^(spawn reserve|session start|inbox)$/);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a spilled stop whose hook was cut off while its exit waited on Kata is taken in again, and its report is posted once", { timeout: 90000 }, async () => {
  const f = planFixture("cut-wake-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    await underLock(f, kata, "cut-wake-lead", E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-1", last_assistant_message: "first turn report" }));
    expect(readdirSync(spillDir(f, "cut-wake-lead"))).toHaveLength(1);
    // The next hook takes it in, and Kata stops answering while its exit settles: the hook is cut off.
    const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.prompt({ prompt: "Continue" }), session_id: "cut-wake-lead", cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    // The file is not marked taken in until its exit went through.
    expect(f.state().spilled ?? []).toEqual([]);
    kata.releaseCalls();
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(spillDir(f, "cut-wake-lead"))).toHaveLength(0);
  } finally { kata.releaseCalls(); f.close(); }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a kept stop that cannot be read now stays for a later hook, which posts it", { timeout: 90000 }, async () => {
  const f = planFixture("missed-unreadable-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    await underLock(f, kata, "missed-unreadable-lead", stopOf("child-a", "turn-1", "Kept words."));
    const dir = spillDir(f, "missed-unreadable-lead"), file = path.join(dir, "child-a-turn-1.json");
    chmodSync(file, 0o000);
    try {
      f.run(E.prompt({ prompt: "Continue" }));
      expect(readdirSync(dir)).toEqual(["child-a-turn-1.json"]);
    } finally { chmodSync(file, 0o644); }
    f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toEqual([]);
    expect(record(f, "child-a")).toMatchObject({ report: "Kept words." });
  } finally { kata.releaseCalls(); f.close(); }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder of kept stops that cannot be listed keeps the names already taken in", { timeout: 90000 }, () => {
  const f = planFixture("missed-unlisted-lead");
  try {
    f.run(E.prompt({ prompt: "Continue" }));
    writeFileSync(f.stateFile, JSON.stringify({ ...f.state(), spilled: ["child-a-turn-1.json"] }));
    const dir = spillDir(f, "missed-unlisted-lead");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o000);
    try { f.run(E.prompt({ prompt: "Continue" })); }
    finally { chmodSync(dir, 0o755); }
    expect(f.state().spilled).toEqual(["child-a-turn-1.json"]);
  } finally { f.close(); }
});
