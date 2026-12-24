import { expect, test } from "bun:test";
import { until } from "../support/kata-fixture";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { E, inboxRequest, writeInbox, POLLED, CONFIGURED_HOME, startHook, planFixture, contextOf, bounded, stuckKata, OUT_OF_TIME, RAN_OUT, spawnCall, record, underLock, spillDir, childPre, holdLock, mcpCall } from "./codex-host";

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
    const tasks = (status: string) => [{ name: "Tasks", unnamed: true, tasks: [{ content: "Count the files", status }, { content: "Write the docs", status: "pending" }] }];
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
      const plain = await Promise.all([...children.flatMap(use => [answer(use("ls")), answer(use("cd /x/kata-plugin && ls"))]), answer(read), answer(children[0]!("source .venv/bin/activate && ls"))]);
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
      const held = await Promise.all(["kata comment demo#ab12 --body done", "bash -c 'kata close demo#ab12'", "eval \"kata close demo#ab12\"", "K=kata; $K show demo#ab12", "kata show \"demo#ab12", "echo \"$(kata claim demo#ab12)\""].map(command => answer(children[0]!(command))));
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
      // What a read-only call's result would record is left, and the hook says nothing of it.
      const results = await Promise.all(["ls", "kata show demo#ab12"].map(command => answer(E.bashPost({ tool_input: { command }, tool_response: "" }))));
      for (const result of results) expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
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

// The scenario of a fan-out with one binding delayed: the others go on, the unbound one stays refused, and each assignment is made once.
test("one subagent whose start could not get the lock stays refused while its siblings' reads run, and every one runs once the lock is free", { timeout: 90000 }, async () => {
  const f = planFixture("delayed-bind-lead");
  try {
    const lead = { session_id: "delayed-bind-lead", cwd: f.root };
    f.spawn("call-a", "demo_ab12");
    f.spawn("call-b", "demo_cd34");
    f.start("child-a", "/root/demo_ab12", "t-a");
    f.start("child-c", undefined, "t-c");
    const transcripts = { "child-a": f.rollout("child-a", "/root/demo_ab12"), "child-b": f.rollout("child-b", "/root/demo_cd34"), "child-c": path.join(f.root, "rollout-child-c.jsonl") };
    const answer = (event: Record<string, unknown>) => startHook(bounded(f.env), { ...event, ...lead }).done;
    const use = (id: keyof typeof transcripts, command: string) => answer(E.childBashPre({ agent_id: id, transcript_path: transcripts[id], turn_id: `t-${id.slice(-1)}`, tool_input: { command } }));
    const release = holdLock(f.root, "delayed-bind-lead");
    try {
      const missed = await answer(E.subStart({ transcript_path: transcripts["child-b"], agent_id: "child-b", agent_type: "default", turn_id: "t-b" }));
      expect(missed.stderr).toContain("skipped the SubagentStart hook");
      for (const result of await Promise.all([use("child-a", "ls"), use("child-c", "ls")])) expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
      for (const result of await Promise.all([use("child-a", "kata show demo#ab12"), use("child-c", "kata list")])) expect(reasonOf(result.stdout)).toBe("");
      expect(reasonOf((await use("child-b", "kata show demo#cd34")).stdout)).toMatch(LOCK_DENIED);
    } finally { release(); }
    for (const result of [await use("child-b", "kata show demo#cd34"), await use("child-a", "ls"), await use("child-c", "ls"), await use("child-b", "ls")]) expect(reasonOf(result.stdout)).toBe("");
    f.run(E.prompt({ prompt: "Continue" }));
    expect(record(f, "child-a")).toMatchObject({ planRef: "demo#ab12", ranTool: true });
    expect(record(f, "child-b")).toMatchObject({ planRef: "demo#cd34", ranTool: true });
    for (const ref of ["demo#ab12", "demo#cd34"]) expect(f.log().filter(line => line.startsWith(`meta set ${ref} teammate `)), ref).toHaveLength(1);
  } finally { f.close(); }
});

test("a lead with no saved state, or with one that needs Kata, waits for the lock even for a read", { timeout: 60000 }, async () => {
  const f = planFixture("needs-kata-lead");
  try {
    const ask = (session: string) => startHook(bounded(f.env), { ...E.bashPre({ tool_input: { command: "ls" } }), session_id: session, cwd: f.root }).done;
    // A claim the plan has still to qualify.
    const state = f.state(), saved = state.entries.find((entry: any) => entry.customType === "io.kata.codex.state");
    saved.data.unqualified = [{ ref: "ab12", workspace: f.root }];
    writeFileSync(f.stateFile, JSON.stringify(state));
    const releases = [holdLock(f.root, "needs-kata-lead"), holdLock(f.root, "stateless-lead")];
    try {
      for (const result of await Promise.all([ask("needs-kata-lead"), ask("stateless-lead")])) expect(reasonOf(result.stdout)).toMatch(LOCK_DENIED);
    } finally { for (const release of releases) release(); }
  } finally { f.close(); }
});

test("while Kata does not answer and the lock is held, commands without Kata run and a subagent's Kata read is refused at the deadline", { timeout: 60000 }, async () => {
  const f = planFixture("outage-lead"), kata = stuckKata(f);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "t-1");
    const env = bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path });
    // The release is asked once and kept for the executable.
    kata.releaseCalls();
    await startHook(env, { ...E.prompt({ prompt: "Continue" }), session_id: "outage-lead", cwd: f.root }).done;
    kata.holdCalls();
    const release = holdLock(f.root, "outage-lead");
    try {
      const use = childPre("child-a", f.rollout("child-a", "/root/demo_ab12"), "t-1");
      const events = [{ ...use, tool_input: { command: "ls" } }, E.bashPre({ tool_input: { command: "ls" } })];
      const plain = await Promise.all(events.map(event => startHook(env, { ...event, session_id: "outage-lead", cwd: f.root }).done));
      for (const result of plain) expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
      // The subagent's `kata list` needs no lock either, but its rewrite asks Kata for the actor: the deadline ends first.
      const read = await startHook(env, { ...use, session_id: "outage-lead", cwd: f.root }).done;
      expect(reasonOf(read.stdout).match(RAN_OUT)?.groups?.stage).toBe("shell route");
    } finally { release(); }
  } finally { kata.releaseCalls(); f.close(); }
});

test("a subagent's patch, results and Kata MCP reads take no lock, and its MCP write does", { timeout: 60000 }, async () => {
  const f = planFixture("child-calls-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "t-1");
    const child = { agent_id: "child-a", transcript_path: f.rollout("child-a", "/root/demo_ab12"), turn_id: "t-1" };
    const env = { ...f.env, KATA_INBOX_POLL_SECONDS: "3600" }, lead = { session_id: "child-calls-lead", cwd: f.root };
    const answer = (event: Record<string, unknown>) => startHook(bounded(env), { ...event, ...lead }).done;
    const result = (tool: string, tool_response: unknown) => E.bashPost({ ...child, tool_name: tool, tool_input: tool === "Bash" ? { command: "kata show demo#ab12" } : { ref: "demo#ab12" }, tool_response });
    const said = { content: [], structuredContent: { comment: { body: "Noted." }, issue: { ref: "ab12", qualified_ref: "demo#ab12" }, project: { name: "demo" } } };
    const shown = { content: [], structuredContent: { issue: { ref: "ab12", qualified_ref: "demo#ab12" }, project: { name: "demo" } } };
    // The first result polls the inbox and records what the server answers with, under the lock.
    await answer(result("mcp__kata__kata_comment", said));
    expect(f.state().mcp.kata).toEqual(["mcp__kata__"]);
    // Another server's answer is something new of it: it is saved.
    await answer(result("mcp__other__kata_comment", { content: [], structuredContent: {} }));
    expect(f.state().mcp.foreign).toEqual(["mcp__other__"]);
    const release = holdLock(f.root, "child-calls-lead");
    try {
      const patch = E.patchPre({ ...child, tool_input: { command: "*** Begin Patch\n*** Add File: notes.txt\n+note\n*** End Patch" } });
      const reads = ["list", "search", "next"].map(verb => mcpCall(`mcp__kata__kata_${verb}`, { query: "x" }, child));
      for (const plain of await Promise.all([patch, ...reads, result("Bash", ""), result("mcp__kata__kata_show", shown)].map(answer))) expect(plain).toMatchObject({ status: 0, stdout: "", stderr: "" });
      const write = await answer(mcpCall("mcp__kata__kata_comment", { ref: "demo#ab12", body: "Done.", idempotency_key: "k-1" }, child));
      expect(reasonOf(write.stdout)).toMatch(LOCK_DENIED);
    } finally { release(); }
  } finally { f.close(); }
});

// A Kata that first does `break` to the session's files, then answers as the fixture's does: the hook's save meets what is left.
function breakingKata(f: ReturnType<typeof planFixture>, breaks: string): NodeJS.ProcessEnv {
  const file = path.join(f.root, "breaking-kata.sh");
  writeFileSync(file, `#!/bin/sh\n${breaks}\nexec "${path.join(f.root, "kata")}" "$@"\n`);
  chmodSync(file, 0o755);
  return bounded({ ...f.env, KATA_CODEX_EXECUTABLE: file });
}

test("a command that passed its checks runs when the save fails, and a subagent's first use is still noted", { timeout: 60000 }, async () => {
  const f = planFixture("failed-save-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12", "t-1");
    // The state becomes a folder once the hook has read it, so nothing can be renamed onto it.
    const env = breakingKata(f, `[ -d "${f.stateFile}" ] || { rm -f "${f.stateFile}"; mkdir "${f.stateFile}"; }`);
    const write = E.childBashPre({ agent_id: "child-a", transcript_path: f.rollout("child-a", "/root/demo_ab12"), turn_id: "t-1", tool_input: { command: "kata comment demo#ab12 --body x" } });
    const result = await startHook(env, { ...write, session_id: "failed-save-lead", cwd: f.root }).done;
    expect(statSync(f.stateFile).isDirectory()).toBe(true);
    expect(commandOf(result.stdout)).toContain("--teammate");
    expect(result.stderr).toContain("failed after its checks");
    expect(existsSync(path.join(f.root, "session", "failed-save-lead.ran", "child-a.json"))).toBe(true);
  } finally { f.close(); }
});

test("a subagent's attention flag that is not saved at the deadline keeps its call refused, though the command was rewritten", { timeout: 60000 }, async () => {
  for (const [session, command, decision] of [["stalled-plain-lead", "kata comment demo#ab12 --body x", "allow"], ["stalled-flag-lead", "kata meta set demo#ab12 work.attention stuck", "deny"]]) {
    const f = planFixture(session!);
    try {
      f.spawn("call-a", "demo_ab12");
      f.start("child-a", "/root/demo_ab12", "t-1");
      // Its first use is recorded already, so the hook below saves only at its end.
      f.run(E.childBashPre({ agent_id: "child-a", tool_input: { command: "ls" } }));
      f.run(E.prompt({ prompt: "Continue" }));
      // The lock's owner file becomes a pipe nobody writes to: the save, which reads it, never returns.
      const owner = path.join(`${f.stateFile}.lock`, "owner");
      const env = breakingKata(f, `[ -p "${owner}" ] || { rm -f "${owner}"; mkfifo "${owner}"; }`);
      const use = E.childBashPre({ agent_id: "child-a", transcript_path: f.rollout("child-a", "/root/demo_ab12"), turn_id: "t-1", tool_input: { command } });
      const result = await startHook(env, { ...use, session_id: session, cwd: f.root }).done;
      expect(result.stderr, command).toContain(OUT_OF_TIME);
      expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, command).toBe(decision);
    } finally { f.close(); }
  }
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
