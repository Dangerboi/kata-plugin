import { expect, test } from "bun:test";
import { until } from "../support/kata-fixture";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { E, inboxRequest, writeInbox, POLLED, CONFIGURED_HOME, startHook, planFixture, contextOf, bounded, stuckKata, OUT_OF_TIME, spawnCall, record, underLock, spillDir, childPre, holdLock, mcpCall } from "./codex-host";

const LOCK_DENIED = /another Kata hook held this session's lock/;
const reasonOf = (stdout: string): string => stdout ? JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason ?? "" : "";
const commandOf = (stdout: string): string => JSON.parse(stdout).hookSpecificOutput.updatedInput.command;

// Many hooks contending for one session lock, and what a cut or failed lock leaves.

test("a spawn whose input cannot be read is refused like the other guarded tools", { timeout: 30000 }, () => {
  const f = planFixture("unreadable-spawn-lead");
  try {
    const result = spawnSync("sh", ["plugins/codex/src/run.sh", "hook"], { cwd: path.resolve(import.meta.dir, "../.."), input: '{"hook_event_name":"PreToolUse","tool_name":"collaborationspawn_agent","tool_input":{"task_name":', encoding: "utf8", env: { CODEX_HOME: CONFIGURED_HOME, ...f.env } });
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  } finally { f.close(); }
});

test.concurrent("with untracked spawns off, a spawn whose name cannot be an item is not refused when the lock is held", { timeout: 60000 }, async () => {
  const f = planFixture("free-spawn-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    const free = await underLock(f, kata, "free-spawn-lead", spawnCall("call-a", "scratchwork"));
    expect(free.stdout).toBe("");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("with untracked spawns off, a spawn whose name ends in a short id is still refused when the lock is held", { timeout: 60000 }, async () => {
  const f = planFixture("named-spawn-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    const named = await underLock(f, kata, "named-spawn-lead", spawnCall("call-b", "demo_ab12"));
    expect(JSON.parse(named.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a stop cut off at its deadline after it got the lock leaves its report for the next hook", { timeout: 90000 }, async () => {
  const f = planFixture("cut-stop-lead"), kata = stuckKata(f);
  try {
    // Its start was missed and no reservation survives, so the stop reads the plan to decide its item, which Kata does not answer.
    const transcript = f.rollout("child-a", "/root/demo_ab12");
    const cut = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "turn-1", last_assistant_message: "Counted." }), session_id: "cut-stop-lead", cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    kata.releaseCalls();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ exited: "ended", report: "Counted.", planRef: "demo#ab12" });
    expect(readdirSync(spillDir(f, "cut-stop-lead"))).toHaveLength(0);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("ten spawn, start, tool and stop sequences at once under a slow Kata bind each child to its own item or refuse its spawn, and lose no report", { timeout: 170000 }, async () => {
  const f = planFixture("ten-lead");
  try {
    f.env.KATA_CODEX_DELEGATES = "off";
    writeFileSync(path.join(f.root, "show-delay"), "0.15");
    const names = ["demo_ab12", "demo_cd34", ...Array.from({ length: 8 }, (_, i) => `other_zz${i}x`)];
    const lead = { session_id: "ten-lead", cwd: f.root };
    const one = async (name: string, i: number) => {
      const id = `child-${i}`, transcript = f.rollout(id, `/root/${name}`);
      const run = (event: Record<string, unknown>) => startHook(f.env, { ...event, ...lead }).done;
      const spawned = await run(spawnCall(`call-${i}`, name));
      if (spawned.stdout.includes('"deny"')) return { id, name, denied: true };
      await run(E.subStart({ transcript_path: transcript, agent_id: id, agent_type: "default", turn_id: `t-${i}` }));
      await run(childPre(id, transcript, `t-${i}`));
      await run(E.subStop({ agent_id: id, agent_transcript_path: transcript, turn_id: `t-${i}`, last_assistant_message: `report ${i}` }));
      return { id, name, denied: false };
    };
    const results = await Promise.all(names.map(one));
    rmSync(path.join(f.root, "show-delay"));
    // Whatever the contention cost, the later hooks settle it: a prompt takes in what a stop left, and nothing is waiting afterwards.
    f.run(E.prompt({ prompt: "Continue" }));
    f.run(E.prompt({ prompt: "Continue" }));
    expect(existsSync(spillDir(f, "ten-lead")) ? readdirSync(spillDir(f, "ten-lead")) : []).toEqual([]);
    for (const { id, name, denied } of results) {
      if (denied) { expect(record(f, id)).toBeUndefined(); continue; }
      const r = record(f, id);
      expect(r, id).toBeDefined();
      // Each child of an item's name is bound to that item, never to another and never left untracked.
      if (name === "demo_ab12") expect(r.planRef, id).toBe("demo#ab12");
      if (name === "demo_cd34") expect(r.planRef, id).toBe("demo#cd34");
      expect(r.exited, id).toBeDefined();
    }
  } finally { f.close(); }
});

test("a hook waits for the session lock while another hook holds it, then runs", { timeout: 60000 }, async () => {
  const f = planFixture("busy-lead"), kata = stuckKata(f);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeInbox(f.root, inboxRequest("Waited request"));
    // The first hook takes the session lock, then waits on Kata.
    const holder = startHook({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }, { ...E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } }), session_id: "busy-lead", cwd: f.root });
    expect(await until(() => kata.kataCalls().length > 0)).toBe(true);
    // No signal says a hook is waiting for the lock, so a short wait shows it has not run on past the holder.
    let released = false;
    const waiter = startHook(f.env, { ...E.prompt({ prompt: "Continue" }), session_id: "busy-lead", cwd: f.root }).done.then(result => ({ result, afterRelease: released }));
    expect(await Promise.race([waiter, Bun.sleep(1500).then(() => "still waiting")])).toBe("still waiting");
    released = true;
    kata.releaseCalls();
    const { result, afterRelease } = await waiter;
    expect(afterRelease).toBe(true);
    expect(result.stderr).not.toContain("skipped");
    expect(contextOf(result.stdout)).toContain("Waited request");
    await holder.done;
  } finally { kata.releaseCalls(); f.close(); }
});

test("a lock that cannot be made for a real reason fails at once with that reason, not as a timeout", { timeout: 30000 }, () => {
  const f = planFixture("denied-lead");
  try {
    // The session folder is a file: neither a lock nor a state can be made in it.
    const dir = path.join(f.root, "session");
    rmSync(dir, { recursive: true });
    writeFileSync(dir, "");
    const result = f.run(POLLED);
    expect(result.stderr).toMatch(/ENOTDIR|EEXIST/);
    expect(result.stderr).not.toContain("Timed out");
  } finally { f.close(); }
});

test("an update_plan Codex accepted survives a lock it never got: the session's next hook takes it in before anything, and once", { timeout: 60000 }, async () => {
  const f = planFixture("kept-plan-lead"), kata = stuckKata(f);
  try {
    const plan = (status: string) => ({ tool_input: { plan: [{ step: "Count the files", status }, { step: "Write the docs", status: "pending" }] } });
    const tasks = (status: string) => [{ name: "Tasks", tasks: [{ content: "Count the files", status }, { content: "Write the docs", status: "pending" }] }];
    const kept = await underLock(f, kata, "kept-plan-lead", E.planPost(plan("in_progress")));
    expect(kept.stderr).toContain("The plan is kept for the session's next hook.");
    const dir = path.join(f.root, "session", "kept-plan-lead.plan");
    const [name] = readdirSync(dir), spilled = readFileSync(path.join(dir, name!), "utf8");
    f.run(E.bashPre({ tool_input: { command: "ls" } }));
    expect(f.state().plans).toEqual(tasks("in_progress"));
    expect(f.state().interrupted.list).toEqual(tasks("in_progress"));
    expect(readdirSync(dir)).toEqual([]);
    // The same file back (a hook cut off before it removed it) changes nothing once a later list is recorded.
    f.run(E.planPost(plan("pending")));
    writeFileSync(path.join(dir, name!), spilled);
    f.run(E.bashPre({ tool_input: { command: "ls" } }));
    expect(f.state().plans).toEqual(tasks("pending"));
    expect(readdirSync(dir)).toEqual([]);
  } finally { kata.releaseCalls(); f.close(); }
});

// No time decides this: a hook that queued for the held lock would be refused at its deadline instead of answering.
test("running children's read-only tool calls are answered from the saved state while another hook holds the session lock", { timeout: 60000 }, async () => {
  const f = planFixture("fan-out-lead");
  try {
    const lead = { session_id: "fan-out-lead", cwd: f.root };
    const children = [["child-a", "demo_ab12"], ["child-b", "demo_cd34"]].map(([id, name]) => {
      f.spawn(`call-${id}`, name!);
      f.start(id!, `/root/${name}`, `t-${id}`);
      const use = (command: string) => E.childBashPre({ agent_id: id, transcript_path: f.rollout(id!, `/root/${name}`), turn_id: `t-${id}`, tool_input: { command } });
      // The first use is recorded, under the lock.
      f.run(use("ls"));
      return use;
    });
    const release = holdLock(f.root, "fan-out-lead");
    try {
      const saved = readFileSync(f.stateFile, "utf8"), asked = f.log().length;
      const answer = (event: Record<string, unknown>) => startHook(bounded(f.env), { ...event, ...lead }).done;
      const read = mcpCall("mcp__kata__kata_show", { ref: "demo#ab12" }, { agent_id: "child-a", transcript_path: f.rollout("child-a", "/root/demo_ab12"), turn_id: "t-child-a" });
      const plain = await Promise.all([...children.flatMap(use => [answer(use("ls")), answer(use("cd /x/kata-plugin && ls"))]), answer(read)]);
      for (const result of plain) expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
      // The guard still judges them, on the same saved state.
      const guarded = await answer(children[0]!('git commit -m "demo#ab12"'));
      expect(reasonOf(guarded.stdout)).not.toBe("");
      expect(reasonOf(guarded.stdout)).not.toMatch(LOCK_DENIED);
      expect(readFileSync(f.stateFile, "utf8")).toBe(saved);
      expect(f.log()).toHaveLength(asked);
      // A Kata read runs under the child's own teammate, as it would with the lock.
      const shown = await answer(children[0]!("kata show demo#ab12"));
      expect(commandOf(shown.stdout)).toContain(`--teammate '${f.teammate("ab12")}'`);
      expect(readFileSync(f.stateFile, "utf8")).toBe(saved);
      // A write, and a command whose Kata calls cannot all be read, still wait for the lock.
      const held = await Promise.all(["kata comment demo#ab12 --body done", "bash -c 'kata close demo#ab12'", "eval \"$STEP\"", "$TOOL show demo#ab12", "kata show \"demo#ab12", "echo \"$(kata claim demo#ab12)\""].map(command => answer(children[0]!(command))));
      for (const result of held) expect(reasonOf(result.stdout)).toMatch(LOCK_DENIED);
    } finally { release(); }
  } finally { f.close(); }
});

test("a lead's read-only call is judged from the saved state while another hook holds the session lock, and nothing is saved", { timeout: 60000 }, async () => {
  const f = planFixture("busy-read-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "t-1");
    const release = holdLock(f.root, "busy-read-lead");
    try {
      const saved = readFileSync(f.stateFile, "utf8"), asked = f.log().length;
      const answer = (event: Record<string, unknown>) => startHook(bounded(f.env), { ...event, session_id: "busy-read-lead", cwd: f.root }).done;
      const bash = (command: string) => answer(E.bashPre({ tool_input: { command } }));
      const patch = E.patchPre({ tool_input: { command: "*** Begin Patch\n*** Add File: notes.txt\n+note\n*** End Patch" } });
      // The lead's Kata MCP calls are never rewritten, so their PreToolUse waits for no lock either.
      const plain = await Promise.all([bash("ls"), bash("kata show demo#ab12"), answer(patch), answer(mcpCall("mcp__kata__kata_claim", { ref: "demo#ab12" }))]);
      for (const result of plain) expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
      const guarded = await bash('git commit -m "demo#ab12"');
      expect(reasonOf(guarded.stdout)).not.toBe("");
      expect(reasonOf(guarded.stdout)).not.toMatch(LOCK_DENIED);
      const held = await Promise.all([bash("kata claim demo#ab12"), bash("kata close demo#ab12 --done --message x"), answer(E.planPre({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } })), answer(spawnCall("call-b", "demo_cd34"))]);
      for (const result of held) expect(reasonOf(result.stdout)).toMatch(LOCK_DENIED);
      expect(readFileSync(f.stateFile, "utf8")).toBe(saved);
      // Which Kata runs and where its events stand is all that is asked; the plan is neither read nor written.
      expect(f.log().slice(asked).filter(line => !/^(version|events) /.test(line))).toEqual([]);
    } finally { release(); }
  } finally { f.close(); }
});

test("a child's first command is judged without the lock another hook holds, and the next hook with it records that the child ran", { timeout: 60000 }, async () => {
  const f = planFixture("first-use-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "t-1");
    const use = childPre("child-a", f.rollout("child-a", "/root/demo_ab12"), "t-1");
    const release = holdLock(f.root, "first-use-lead");
    try {
      // `childPre` runs `kata list`, a read.
      const result = await startHook(bounded(f.env), { ...use, session_id: "first-use-lead", cwd: f.root }).done;
      expect(result).toMatchObject({ status: 0, stderr: "" });
      expect(commandOf(result.stdout)).toContain("--teammate");
    } finally { release(); }
    expect(record(f, "child-a").ranTool).toBeUndefined();
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a").ranTool).toBe(true);
    expect(readdirSync(path.join(f.root, "session", "first-use-lead.ran"))).toEqual([]);
  } finally { f.close(); }
});

test("a recorded plan time later than now, left by a clock since set back, does not stop a newer list", { timeout: 30000 }, () => {
  const f = planFixture("clock-lead");
  try {
    f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } }));
    writeFileSync(f.stateFile, JSON.stringify({ ...f.state(), planAt: Date.now() + 3_600_000 }));
    f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "in_progress" }] } }));
    expect(f.state().plans[0].tasks[0].status).toBe("in_progress");
  } finally { f.close(); }
});
