import { expect, test } from "bun:test";
import { kataWrapper } from "../support/kata-wrapper";
import { spawnSync } from "node:child_process";
import { chmodSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { until } from "../support/kata-fixture";
import { E, startHook, planFixture, contextOf, mcpCall, lockHolder, holdLock, inboxRequest, writeInbox, BUDGET_MS, bounded, stuckKata, OUT_OF_TIME, RAN_OUT, keptOut, type RunningHook } from "./codex-host";

// Hooks that reach their own deadline on a Kata that never answers.

const LOCK_WAIT_MS = BUDGET_MS - 1500;
const LOCK_HELD = /Kata hook could not run: another Kata hook held this session's lock for \d+ ms/;
const REFUSED_UNJUDGED = new RegExp(`${RAN_OUT.source}|${LOCK_HELD.source}`);
const sessionLock = (f: { root: string }, session: string) => `${path.join(f.root, "session", `${session}.json`)}.lock`;

const RULES = "update_plan list is mirrored";
const RESET_KEPT = "The reset is kept for the session's next hook.";

// A lead whose model already holds the rules and plan.
function toldLead(session: string) {
  const f = planFixture(session);
  expect(contextOf(f.run(E.start()).stdout)).toContain(RULES);
  const prompted = () => contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(prompted()).toBe("");
  return { ...f, session, prompted };
}

// A hook the lock keeps out ends at its lock wait, or, on a slow machine, at its deadline.
const ENDED_UNLOCKED = new RegExp(`${RESET_KEPT}|${OUT_OF_TIME}`);

const resets = (f: { root: string; session: string }) => readdirSync(path.join(f.root, "session", `${f.session}.reset`));

// Hooks that wait their whole time for the session's lock, which is freed only once they have ended: each leaves its reset.
async function lockedOut(f: { root: string; env: NodeJS.ProcessEnv; session: string }, ...events: Record<string, unknown>[]) {
  const release = holdLock(f.root, f.session);
  try {
    const results = await Promise.all(events.map(event => startHook(bounded(f.env), { ...event, session_id: f.session, cwd: f.root }).done));
    for (const result of results) expect(result.stderr).toMatch(ENDED_UNLOCKED);
    expect(resets(f)).toHaveLength(events.length);
  } finally { release(); }
}

// Runs a hook that waits, after it has loaded the state and before it saves, on a `.ran/` file that is a pipe; `met` changes what it finds when it goes on.
// The hook's deadline runs while this process has still to feed the pipe, so its callers are not concurrent tests: their synchronous hooks would hold the feeding up past it.
async function heldMidway(f: { root: string; session: string }, env: NodeJS.ProcessEnv, event: Record<string, unknown>, met: () => void) {
  const dir = path.join(f.root, "session", `${f.session}.ran`), gate = path.join(dir, "gate.json");
  mkdirSync(dir, { recursive: true });
  expect(spawnSync("mkfifo", [gate]).status).toBe(0);
  const hook = startHook(env, { ...event, session_id: f.session, cwd: f.root });
  // Opening to write returns once the hook has opened the pipe to read it.
  const opening = open(gate, "w");
  try {
    const pipe = await Promise.race([opening, hook.done.then(result => result.stderr)]);
    if (typeof pipe === "string") throw new Error(`the hook ended before it read the gate: ${pipe}`);
    met();
    await pipe.writeFile("{}");
    await pipe.close();
    return await hook.done;
  } finally {
    hook.child.kill("SIGKILL");
    // A reader lets an open that is still pending return.
    const reader = await open(gate, constants.O_RDONLY | constants.O_NONBLOCK);
    await (await opening).close();
    await reader.close();
    rmSync(gate);
    await hook.done;
  }
}

test.concurrent.each([
  ["resume", E.resume()],
  ["clear", E.start({ source: "clear" })],
  ["PostCompact", E.compact()],
])("a %s whose hook never gets the session lock makes the next prompt send the rules and plan again", async (label, event) => {
  const f = toldLead(`reset-locked-${label}`);
  try {
    await lockedOut(f, event);
    const next = f.prompted();
    expect(next).toContain(RULES);
    expect(next).toContain("Count the files (demo#ab12)");
    expect(f.prompted()).toBe("");
  } finally { f.close(); }
}, 60000);

test.concurrent.each([
  ["compaction", E.compact({ agent_id: "child-a" })],
  ["thread restart", E.subStart({ agent_id: "child-a" })],
])("a subagent's %s whose hook never gets the session lock makes only that subagent's assignment due again", async (label, event) => {
  const f = toldLead(`reset-child-${label.replace(" ", "-")}`);
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const childPrompted = () => contextOf(f.run(E.prompt({ agent_id: "child-a", prompt: "Continue" })).stdout);
    // The delegation itself changed the lead's plan.
    f.prompted();
    expect(childPrompted()).toBe("");
    await lockedOut(f, event);
    expect(f.prompted()).toBe("");
    expect(childPrompted()).toContain("demo#ab12");
  } finally { f.close(); }
}, 60000);

// On its own: a hook skips an inbox read that a loaded machine makes slow.
test("a kept reset makes a delivered inbox request due again, for the lead and for a subagent", async () => {
  const f = toldLead("reset-inbox-lead");
  try {
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeInbox(f.root, inboxRequest("Pending request"));
    f.spawn("call-a", "demo_ab12");
    const started = contextOf(f.start("child-a", "/root/demo_ab12").stdout);
    const childPrompted = () => contextOf(f.run(E.prompt({ agent_id: "child-a", prompt: "Continue" })).stdout);
    // A hook leaves out an inbox read that runs past its wait, so the request may take more than one.
    const requested = (prompted: () => string, text = prompted()) => {
      for (let more = 0; more < 5 && !text.includes("Pending request"); more++) text = prompted();
      return text;
    };
    expect(requested(f.prompted)).toContain("Pending request");
    expect(f.prompted()).toBe("");
    expect(requested(childPrompted, started)).toContain("Pending request");
    expect(childPrompted()).toBe("");
    await lockedOut(f, E.compact(), E.compact({ agent_id: "child-a" }));
    // The reset applies at the first prompt, whether or not its inbox read is in time.
    const lead = f.prompted(), child = childPrompted();
    expect(lead).toContain(RULES);
    expect(child).toContain("demo#ab12");
    expect(requested(f.prompted, lead)).toContain("Pending request");
    expect(requested(childPrompted, child)).toContain("Pending request");
  } finally { f.close(); }
}, 240000);

test.concurrent("a reset hook cut off before it has read the state leaves the reset for the next prompt", { timeout: 60000 }, async () => {
  const f = toldLead("reset-stall-lead");
  try {
    const saved = readFileSync(f.stateFile);
    // A named pipe nobody writes to: reading it never returns.
    rmSync(f.stateFile);
    expect(spawnSync("mkfifo", [f.stateFile]).status).toBe(0);
    const resume = await startHook(bounded(f.env), { ...E.resume(), session_id: f.session, cwd: f.root }).done;
    expect(resume.stderr).toContain(OUT_OF_TIME);
    rmSync(f.stateFile);
    writeFileSync(f.stateFile, saved);
    expect(f.prompted()).toContain(RULES);
  } finally { f.close(); }
});

test.concurrent("a kept reset is applied once when the hook that applied and sent it is then cut off", { timeout: 60000 }, async () => {
  const f = toldLead("reset-sent-lead");
  try {
    await lockedOut(f, E.resume());
    // A startup resets nothing itself. After its answer is set, its sweep of owed attention ends stalls on another session's record.
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    expect(spawnSync("mkfifo", [path.join(f.root, "attention", "other-lead.json")]).status).toBe(0);
    // The whole budget: the startup must have its answer set before the stall cuts it off.
    const cut = await startHook(f.env, { ...E.start(), session_id: f.session, cwd: f.root }).done;
    expect(cut.stderr).toContain(OUT_OF_TIME);
    expect(contextOf(cut.stdout)).toContain(RULES);
    expect(resets(f)).toEqual([]);
    // A cut-off hook has 150 ms to record what it sent. On a loaded machine that can miss, which leaves its lock behind, and the next prompt repeats it once.
    if (!f.state().ledger?.told?.lead?.rules) {
      expect(existsSync(sessionLock(f, f.session)), "the save landed without what was sent").toBe(true);
      expect(f.prompted()).toContain(RULES);
    }
    expect(f.prompted()).toBe("");
  } finally { f.close(); }
});

test.concurrent("a reset kept while another hook holds the lock is left to a later hook", { timeout: 60000 }, async () => {
  const f = toldLead("reset-busy-lead");
  // Its first call stops the hook that made it (SIGSTOP), so that hook stays where it is, holding the lock, until the test continues it.
  const kata = path.join(f.root, "stop-once.sh"), stopped = path.join(f.root, "stopped");
  writeFileSync(kata, `#!/bin/sh\n[ -e "${stopped}" ] || { kill -STOP "$PPID"; : > "${stopped}"; }\nexec "${path.join(f.root, "kata")}" "$@"\n`);
  chmodSync(kata, 0o755);
  let holder: RunningHook | undefined;
  try {
    await lockedOut(f, E.compact());
    holder = startHook({ ...f.env, KATA_CODEX_EXECUTABLE: kata }, { ...E.prompt(), session_id: f.session, cwd: f.root });
    await until(() => existsSync(stopped), 30_000);
    // The holder has taken the first reset in and removed its file.
    expect(resets(f)).toEqual([]);
    const late = await startHook(bounded(f.env), { ...E.compact(), session_id: f.session, cwd: f.root }).done;
    expect(late.stderr).toMatch(ENDED_UNLOCKED);
    const kept = resets(f);
    expect(kept).toHaveLength(1);
    holder.child.kill("SIGCONT");
    await holder.done;
    expect(resets(f)).toEqual(kept);
    expect(f.prompted()).toContain(RULES);
    expect(f.prompted()).toBe("");
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; f.close(); }
});

test.concurrent("a reset hook whose lock wait runs out says the reset is kept", { timeout: 60000 }, async () => {
  const f = toldLead("reset-said-lead");
  const release = holdLock(f.root, f.session);
  try {
    // With the whole budget, the lock wait ends well before the deadline does.
    const result = await startHook(f.env, { ...E.compact(), session_id: f.session, cwd: f.root }).done;
    expect(result.stderr).toContain(RESET_KEPT);
  } finally { release(); f.close(); }
});

test("a kept reset whose save fails stays, and the hooks that met it go on", { timeout: 60000 }, async () => {
  const f = toldLead("reset-unsaved-lead");
  try {
    await lockedOut(f, E.compact());
    const saved = readFileSync(f.stateFile);
    // The state becomes a folder once the hook has read it, so nothing can be renamed onto it.
    const breaks = () => { rmSync(f.stateFile); mkdirSync(f.stateFile); };
    const mend = () => { rmSync(f.stateFile, { recursive: true }); writeFileSync(f.stateFile, saved); };
    const guarded = await heldMidway(f, f.env, E.bashPre({ tool_input: { command: "kata comment demo#ab12 --body x" } }), breaks);
    expect(guarded.stdout).not.toContain("deny");
    expect(guarded.stderr).toContain("failed after its checks");
    expect(resets(f)).toHaveLength(1);
    mend();
    const prompt = await heldMidway(f, f.env, E.prompt({ prompt: "Continue" }), breaks);
    expect(contextOf(prompt.stdout)).toContain(RULES);
    for (const result of [guarded, prompt]) expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(resets(f)).toHaveLength(1);
    mend();
  } finally { f.close(); }
});

test("a hook cut off between reading a kept reset and saving it leaves the reset", { timeout: 60000 }, async () => {
  const f = toldLead("reset-unfinished-lead");
  try {
    await lockedOut(f, E.compact());
    // The lock's owner file becomes a pipe nobody writes to: the save, which reads it, never returns.
    const owner = path.join(sessionLock(f, f.session), "owner");
    const cut = await heldMidway(f, f.env, E.prompt({ prompt: "Continue" }), () => { rmSync(owner); expect(spawnSync("mkfifo", [owner]).status).toBe(0); });
    expect(cut.stderr).toContain(OUT_OF_TIME);
    // It was in its save: the new state is written aside, and the owner check before the rename never returned.
    expect(readdirSync(path.join(f.root, "session")).filter(name => name.startsWith(`${f.session}.json.`) && name.endsWith(".tmp"))).toHaveLength(1);
    expect(resets(f)).toHaveLength(1);
    // A later hook would hang reading that owner too.
    rmSync(sessionLock(f, f.session), { recursive: true });
    expect(f.prompted()).toContain(RULES);
  } finally { f.close(); }
});

test("a hook that started before a reset leaves it for a later one", { timeout: 60000 }, async () => {
  const f = toldLead("reset-older-lead");
  try {
    // Written as a resume's hook writes it, while the older prompt's hook holds the lock and has not read the resets yet.
    const dir = path.join(f.root, "session", `${f.session}.reset`);
    const older = await heldMidway(f, f.env, E.prompt({ prompt: "Continue" }), () => {
      const at = Date.now();
      mkdirSync(dir);
      writeFileSync(path.join(dir, `${at}-1.json`), JSON.stringify({ at, recipient: "lead" }));
    });
    // One cut off by its deadline would leave the reset too.
    expect(older.stderr).not.toContain(OUT_OF_TIME);
    expect(contextOf(older.stdout)).toBe("");
    expect(resets(f)).toHaveLength(1);
    expect(f.prompted()).toContain(RULES);
    expect(resets(f)).toEqual([]);
  } finally { f.close(); }
});

test.concurrent.each([
  // PostCompact answers nothing, so the next prompt shows it; the other two send what is due themselves.
  ["PostCompact", E.compact(), E.prompt({ prompt: "Continue" }), RULES],
  ["resume", E.resume(), undefined, RULES],
  ["subagent restart", E.subStart({ agent_id: "child-a" }), undefined, "demo#ab12"],
])("a %s whose reset cannot be written forgets it itself", async (label, event, next, due) => {
  const f = toldLead(`reset-unwritable-${label.replace(" ", "-")}`);
  try {
    f.spawn("call-a", "demo_ab12");
    const started = f.start("child-a", "/root/demo_ab12");
    // Only this row ends on the assignment being sent again.
    if (label === "subagent restart") expect(contextOf(started.stdout)).toContain("demo#ab12");
    f.run(E.prompt({ prompt: "Continue" }));
    const folder = path.join(f.root, "session", `${f.session}.reset`);
    rmSync(folder, { recursive: true, force: true });
    writeFileSync(folder, "");
    const own = contextOf(f.run(event).stdout);
    expect(next ? contextOf(f.run(next).stdout) : own).toContain(due);
  } finally { f.close(); }
}, 60000);

test.concurrent("a kept reset whose time is later than now, left by a clock since set back, is applied by the next prompt", { timeout: 60000 }, () => {
  const f = toldLead("reset-clock-lead");
  try {
    const at = Date.now() + 3_600_000, dir = path.join(f.root, "session", `${f.session}.reset`);
    mkdirSync(dir);
    writeFileSync(path.join(dir, `${at}-1.json`), JSON.stringify({ at, recipient: "lead" }));
    expect(f.prompted()).toContain(RULES);
    expect(resets(f)).toEqual([]);
  } finally { f.close(); }
});

test("a kept reset stays when its save finds the lock taken by another", { timeout: 60000 }, async () => {
  const f = toldLead("reset-lost-lock-lead");
  try {
    await lockedOut(f, E.compact());
    // The lock's owner becomes another live one, so the save answers false and writes nothing.
    const owner = path.join(sessionLock(f, f.session), "owner");
    const hook = await heldMidway(f, f.env, E.prompt({ prompt: "Continue" }), () => writeFileSync(owner, `${process.pid}:${Date.now()}:other`));
    expect(contextOf(hook.stdout)).toContain(RULES);
    expect(hook.stderr).not.toContain(OUT_OF_TIME);
    expect(resets(f)).toHaveLength(1);
    rmSync(sessionLock(f, f.session), { recursive: true });
    expect(f.prompted()).toContain(RULES);
  } finally { f.close(); }
});

test.concurrent("several kept resets, or one followed by a reset hook that gets the lock, send the rules and plan once", { timeout: 60000 }, async () => {
  const f = toldLead("reset-twice-lead");
  try {
    await lockedOut(f, E.compact(), E.start({ source: "compact" }));
    expect(f.prompted()).toContain(RULES);
    expect(f.prompted()).toBe("");
    await lockedOut(f, E.compact());
    expect(contextOf(f.run(E.start({ source: "compact" })).stdout)).toContain(RULES);
    expect(f.prompted()).toBe("");
  } finally { f.close(); }
});

test.concurrent("a Stop with work pending ends at the hook's deadline and keeps what it changed, however slow Kata is", { timeout: 60000 }, async () => {
  const f = planFixture("budget-lead"), kata = stuckKata(f);
  try {
    // A delegate that has ended, whose item is still to be handed back: the Stop would wait for that for as long as the core allows.
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    f.run(E.subStop({ agent_id: "child-a", last_assistant_message: "Counted." }));
    const state = f.state();
    // A spawn Codex rejected long ago: the Stop drops it, and that must be saved even when the rest does not finish.
    state.pending = [{ call: "/root/old", texts: [""], at: Date.now() - 10 * 60_000 }];
    writeFileSync(path.join(f.root, "session", "budget-lead.json"), JSON.stringify(state));
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.stop({ last_assistant_message: "Done for now." }), session_id: "budget-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(f.state().pending ?? []).toEqual([]);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("an accepted update_plan whose Kata never answers ends at the deadline, says so, keeps the plan it saw and leaves no lock", { timeout: 60000 }, async () => {
  const f = planFixture("slow-plan-lead"), kata = stuckKata(f);
  try {
    const plan = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }];
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.planPost({ tool_input: { plan } }), session_id: "slow-plan-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(OUT_OF_TIME);
    expect(f.state().plans[0].tasks.map((task: any) => task.content)).toEqual(["Count the files", "Write the docs"]);
    expect(existsSync(sessionLock(f, "slow-plan-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a lead's claim whose Kata never answers still lets the hook process end at its deadline, with no lock left", { timeout: 60000 }, async () => {
  const f = planFixture("exit-lead", false), kata = stuckKata(f);
  try {
    const call = { tool_use_id: "exec-claim", tool_input: { command: "kata claim demo#par1" } };
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ ...call, tool_response: "OK claim par1\n" }), session_id: "exit-lead", cwd: f.root }).done;
    expect(kata.kataCalls().length).toBeGreaterThan(0);
    expect(result.status).toBe(0);
    expect(existsSync(sessionLock(f, "exit-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a result with three piped bare claims on a slow Kata waits once for their refs and answers within the hook's budget", { timeout: 60000 }, async () => {
  const f = planFixture("pin-budget-lead", false), kata = kataWrapper(f.root, { target: path.join(f.root, "kata"), name: "slowpin" });
  kata.slow(4000, ["show"]);
  try {
    const command = "kata claim par1 | tail -1; kata claim par2 | tail -1; kata claim par3 | tail -1";
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "pin-budget", tool_input: { command }, tool_response: "OK claim par1\nOK claim par2\nOK claim par3\n" }), session_id: "pin-budget-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "pin-budget-lead"))).toBe(false);
  } finally { kata.reset(); f.close(); }
});

test.concurrent("a seeded lead's bare claim on a stuck Kata answers before the hook's deadline: the result wait, the idle wait and the kept claim's pin wait share it", { timeout: 60000 }, async () => {
  const f = planFixture("pin-kept-lead", true), kata = stuckKata(f);
  try {
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "pin-kept", tool_input: { command: "kata claim par9" }, tool_response: "OK claim par9\n" }), session_id: "pin-kept-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "pin-kept-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a result with an adopting claim and a bare claim on a stuck Kata answers before the hook's deadline", { timeout: 60000 }, async () => {
  const f = planFixture("adopt-pin-lead", true), kata = stuckKata(f);
  try {
    const command = "kata claim demo#par9; kata claim par8 | tail -1";
    const result = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.bashPost({ tool_use_id: "adopt-pin", tool_input: { command }, tool_response: "OK claim demo#par9\nOK claim par8\n" }), session_id: "adopt-pin-lead", cwd: f.root }).done;
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain(OUT_OF_TIME);
    expect(existsSync(sessionLock(f, "adopt-pin-lead"))).toBe(false);
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a hook that runs out of time refuses a guarded tool it could not judge, and not one it does not guard", { timeout: 60000 }, async () => {
  const f = planFixture("late-lead"), kata = stuckKata(f);
  let holder: RunningHook | undefined;
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    holder = await lockHolder(f, kata, "late-lead");
    // The lock is free only near the end of the hooks' wait for it, and Kata then takes the rest of the budget: they are cut off before they decided.
    const late = (event: Record<string, unknown>) => startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...event, session_id: "late-lead", cwd: f.root }).done;
    const hooks = Promise.all([
      late(E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata comment demo#ab12 --body x" } })),
      late(E.planPre({ tool_input: { plan: [{ step: "Count the files", status: "pending" }] } })),
      late(mcpCall("mcp__kata__kata_search", { query: "x" })),
    ]);
    // No signal marks the moment the hooks have waited for most of their budget, so the holder is let go after real time.
    await Bun.sleep(LOCK_WAIT_MS - 300);
    holder.child.kill("SIGKILL");
    const [child, plan, search] = await hooks;
    for (const result of [child, plan]) expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(REFUSED_UNJUDGED) });
    // A refusal at the deadline tells the wait for the lock apart from the rest.
    for (const result of [child, plan]) expect(Number(/(?:\(lock wait|session's lock for) (\d+) ms/.exec(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason)?.[1])).toBeGreaterThan(1000);
    // A tool the hook does not guard (the lead's MCP read) is let through.
    expect(search.stdout).toBe("");
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; kata.releaseCalls(); f.close(); }
});

test.concurrent("a guarded tool is refused at the deadline when the hook's own work stalls on the state file", { timeout: 60000 }, async () => {
  const f = planFixture("stall-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    // A named pipe nobody writes to: reading the session's state never returns.
    const file = path.join(f.root, "session", "stall-lead.json");
    rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    // A read, which takes no lock: its stall is in reading the state, not in waiting for the lock.
    const guarded = await startHook(bounded(f.env), { ...E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), session_id: "stall-lead", cwd: f.root }).done;
    expect(guarded.status).toBe(0);
    expect(JSON.parse(guarded.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(RAN_OUT) });
    expect(RAN_OUT.exec(JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecisionReason)?.groups?.stage).toBe("load");
    expect(JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecisionReason).toContain("(lock wait 0 ms)");
    expect(existsSync(sessionLock(f, "stall-lead"))).toBe(false);
  } finally { f.close(); }
});

test.concurrent("a reset SessionStart that is cut off still leaves the rules and plan due for the next prompt", { timeout: 60000 }, async () => {
  const f = planFixture("reset-cut-lead"), kata = stuckKata(f);
  try {
    expect(contextOf(f.run(E.start()).stdout)).toContain("update_plan list is mirrored");
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    // Kata takes all of the resume's time: its hook is cut off before it can send anything.
    const resume = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: kata.path }), { ...E.resume(), session_id: "reset-cut-lead", cwd: f.root }).done;
    expect(resume.stderr).toContain(OUT_OF_TIME);
    expect(contextOf(resume.stdout)).not.toContain("update_plan list is mirrored");
    const next = contextOf(f.run(E.prompt({ prompt: "Continue" })).stdout);
    expect(next).toContain("update_plan list is mirrored");
    expect(next).toContain("Count the files (demo#ab12)");
  } finally { kata.releaseCalls(); f.close(); }
});

test.concurrent("a hook that cannot get the session lock in its budget says what it skipped, and refuses a guarded tool by naming the lock", { timeout: 60000 }, async () => {
  const f = planFixture("locked-lead"), kata = stuckKata(f);
  let holder: RunningHook | undefined;
  try {
    // A holder that is alive and stopped keeps the lock for good: it can neither finish nor give it up at its own deadline.
    holder = await lockHolder(f, kata, "locked-lead");
    const lead = { session_id: "locked-lead", cwd: f.root };
    const other = { session_id: "other-lead", cwd: f.root };
    const guardedBash = { ...E.bashPre({ tool_input: { command: "kata comment demo#ab12 --body x" } }) };
    // A result that may have written to Kata; a read-only one is left without a word.
    const wrote = E.bashPost({ tool_input: { command: "kata comment demo#ab12 --body x" }, tool_response: "" });
    const [skipped, guarded, control] = await Promise.all([startHook(bounded(f.env), { ...wrote, ...lead }).done, startHook(bounded(f.env), { ...guardedBash, ...lead }).done, startHook(bounded(f.env), { ...guardedBash, ...other }).done]);
    expect(skipped.status).toBe(0);
    expect(skipped.stderr.trim().split("\n")).toHaveLength(1);
    keptOut(skipped, /^kata-codex: skipped the PostToolUse hook for Bash: another hook kept the session state locked/);
    const reason = JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecisionReason;
    expect(JSON.parse(guarded.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    keptOut(guarded, LOCK_HELD);
    // The wait ran for the lock's share of the budget, and the answer says how long; no command, path or exception text is in it.
    expect(Number(/(?:\(lock wait|session's lock for) (\d+) ms/.exec(reason)![1])).toBeGreaterThanOrEqual(LOCK_WAIT_MS - 1500);
    expect(reason).not.toContain("Timed out");
    expect(reason).not.toContain("locked-lead");
    // The raw error is on stderr only; a deadline has none.
    if (LOCK_HELD.test(reason)) expect(guarded.stderr).toContain("Timed out acquiring the state lock");
    // Another session in the same data folder is not held up by it.
    expect(control.stdout).not.toContain("deny");
    // Once the holder is gone, the same call goes through.
    holder.child.kill("SIGKILL");
    await holder.done;
    const retry = await startHook(bounded({ ...f.env, KATA_CODEX_EXECUTABLE: path.join(f.root, "kata") }), { ...guardedBash, ...lead }).done;
    expect(retry.stdout).not.toContain("deny");
  } finally { holder?.child.kill("SIGKILL"); await holder?.done; kata.releaseCalls(); f.close(); }
});
