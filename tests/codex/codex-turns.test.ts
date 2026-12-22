import { expect, test } from "bun:test";
import { readdirSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { E, planFixture, record, stopOf, commentsWith, spillDir, childPre } from "./codex-host";

// Stops that arrive late or repeat across turns of one child.

test("a stop of an earlier turn that arrives during the next turn is ignored", { timeout: 60000 }, () => {
  const f = planFixture("late-stop-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.start("child-a", "/root/other_ab12", "turn-2");
    expect(record(f, "child-a")).toMatchObject({ followUp: true });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a finished tracked child that starts again is assigned its item again and posts its next report", { timeout: 60000 }, () => {
  const f = planFixture("tracked-again-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    f.start("child-a", "/root/demo_ab12", "turn-2");
    expect(record(f, "child-a")).toMatchObject({ state: "assigned", followUp: true, planRef: "demo#ab12" });
    f.run(childPre("child-a", transcript, "turn-2"));
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(record(f, "child-a")).toMatchObject({ exited: "ended", report: "second turn report" });
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a stop of turn 1 that reaches the hook after turn 2's start posts its report and does not end turn 2", { timeout: 60000 }, () => {
  const f = planFixture("race-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    const all = f.log().join("\n");
    expect(all).toContain("first turn report");
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(f.state().turns["child-a"]).toMatchObject({ start: "turn-2", starts: ["turn-1", "turn-2"], stops: ["turn-1", "turn-2"] });
  } finally { f.close(); }
});

test("a spilled stop of turn 1 taken in after turn 2's start holds its report and leaves turn 2 to end by its own stop", { timeout: 60000 }, () => {
  const f = planFixture("spill-race-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    // Turn 1's stop found the lock held and was spilled; turn 2's start won the lock.
    const dir = spillDir(f, "spill-race-lead");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "child-a-turn-1.json"), JSON.stringify({ agent: "child-a", turn: "turn-1", text: "first turn report" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a").exited).toBeUndefined();
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 finished posts its report without resuming the record, and a re-delivered stop of turn 2 posts nothing more", { timeout: 60000 }, () => {
  const f = planFixture("late-older-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    expect(f.state().turns["child-a"].start).toBe("turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    // The late report is posted again by nothing: the same stop twice is one.
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 ended with no report posts on the plan parent once, and a re-delivered stop posts nothing more", { timeout: 60000 }, () => {
  const f = planFixture("late-empty-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    expect(record(f, "child-a").reportedOn).toBeUndefined();
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(f.log().join("\n")).toMatch(/comment demo#par1[^]*first turn report/);
    expect(record(f, "child-a").reportedOn).toMatchObject({ ref: "demo#par1" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
  } finally { f.close(); }
});

test("a late stop of turn 1 with no plan parent to post on is kept, and posted once when the next hook finds one", { timeout: 60000 }, () => {
  const f = planFixture("late-noparent-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    expect(record(f, "child-a")).toMatchObject({ state: "recorded" });
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    rmSync(path.join(f.root, "fail-show"));
    expect(commentsWith(f, "first turn report")).toHaveLength(0);
    expect(readdirSync(spillDir(f, "late-noparent-lead"))).toHaveLength(1);
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    expect(readdirSync(spillDir(f, "late-noparent-lead"))).toHaveLength(0);
  } finally { f.close(); }
});

test("a live late stop that cannot post is kept and its hook still saves: a spill it applied first is marked and not applied again", { timeout: 60000 }, () => {
  const f = planFixture("late-save-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.spawn("call-b", "other_cd34");
    f.start("child-b", "/root/other_cd34", "turn-1");
    f.start("child-b", "/root/other_cd34", "turn-2");
    f.run(stopOf("child-b", "turn-2", ""));
    f.start("child-a", "/root/other_ab12", "turn-2");
    const dir = spillDir(f, "late-save-lead");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "child-a-turn-2.json"), JSON.stringify({ agent: "child-a", turn: "turn-2", text: "a's own report" }));
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-b", "turn-1", "b's late report"));
    expect(f.state().turns["child-a"].stops).toEqual(["turn-2"]);
    expect(f.state().spilled).toEqual(["child-a-turn-2.json"]);
    expect(readdirSync(dir)).toEqual(["child-b-turn-1.json"]);
  } finally { f.close(); }
});

test("a kept stop whose post keeps failing is dropped after 5 failed tries with a notice to the lead, and one that only waits for the plan parent is not counted", { timeout: 120000 }, () => {
  const f = planFixture("late-bound-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", ""));
    f.run(E.prompt({ prompt: "Continue" }));
    const dir = spillDir(f, "late-bound-lead");
    // Waiting for a plan parent: any number of tries, none counted.
    writeFileSync(path.join(f.root, "fail-show"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    for (let i = 0; i < 6; i++) f.run(E.prompt({ prompt: "Continue" }));
    expect(readdirSync(dir)).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8")).attempts ?? 0).toBe(0);
    rmSync(path.join(f.root, "fail-show"));
    // A post that fails is counted.
    writeFileSync(path.join(f.root, "fail-comment"), "");
    for (let i = 0; i < 4; i++) f.run(E.prompt({ prompt: "Continue" }));
    expect(JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8")).attempts).toBe(4);
    const last = f.run(E.prompt({ prompt: "Continue" }));
    expect(last.stdout).toContain("dropped the kept report of subagent");
    expect(last.stdout).toContain("child-a");
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a live late stop whose post failed is kept as one failed try, and the same stop kept again keeps its first time and tries", { timeout: 60000 }, () => {
  const f = planFixture("late-count-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    f.spawn("call-a", "other_ab12");
    f.start("child-a", "/root/other_ab12", "turn-1");
    f.start("child-a", "/root/other_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    const dir = spillDir(f, "late-count-lead");
    const kept = () => JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8"));
    writeFileSync(path.join(f.root, "fail-comment"), "");
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    const first = kept();
    expect(first.attempts).toBe(1);
    Bun.sleepSync(20);
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    // The hook takes the kept one in first (one failed try), then its own stop fails again (another).
    expect(kept()).toMatchObject({ at: first.at, attempts: 3 });
    // Once Kata takes the comment the kept stop is posted and its file goes.
    rmSync(path.join(f.root, "fail-comment"));
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(readdirSync(dir)).toHaveLength(0);
  } finally { f.close(); }
});

test("a late stop of turn 1 after turn 2 finished on a tracked child comments on its item and leaves the record as it was", { timeout: 60000 }, () => {
  const f = planFixture("late-tracked-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    f.start("child-a", "/root/demo_ab12", "turn-1");
    f.run(childPre("child-a", transcript, "turn-1"));
    f.start("child-a", "/root/demo_ab12", "turn-2");
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    f.run(stopOf("child-a", "turn-1", "first turn report"));
    expect(record(f, "child-a")).toMatchObject({ state: "handed-back" });
    expect(f.state().turns["child-a"].start).toBe("turn-2");
    expect(commentsWith(f, "first turn report")).toHaveLength(1);
    f.run(stopOf("child-a", "turn-2", "second turn report"));
    expect(commentsWith(f, "second turn report")).toHaveLength(1);
  } finally { f.close(); }
});
