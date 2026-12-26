import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daemonUnavailable } from "../support/kata-errors";
import { until } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { codexReal, createdRef, E, contextOf, cutPlan, hook, replayed, startHook } from "./codex-host";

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
  // The cut-off hook's last save is the only record of the steps it made.
  expect(s.state().interrupted?.tried, "the cut-off hook missed its 150 ms to save what it made").toHaveProperty([s.steps[2]!]);
  s.kw.forgetCalls();
  if (prompted) expect(s.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
  const call = s.plan(Object.fromEntries(closing.map(child => [child.title, "completed"])));
  expect(s.run(E.planPre(call)).stdout).toBe("");
  replayed(s, E.planPost(call));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of closing) expect(after.find(c => c.title === child.title)!.status).toBe("closed");
}

test("a prompt after a cut-off update_plan never reopens a step closed since, and the next whole list is accepted", { timeout: 240000 }, () => closedAfterCut("cut-closed", true));

test("a whole list sent right after a cut-off update_plan never reopens a step closed since", { timeout: 240000 }, () => closedAfterCut("cut-closed-bare", false));

// What the lead's next prompt, or a resume, does for the steps a cut-off update_plan left without an issue: it makes them, from the saved record, and shows each one's ref.
async function recoveredBy(session: string, event: () => Record<string, unknown>) {
  const s = await cutPlan(real, session);
  s.kw.forgetCalls();
  const context = replayed(s, event());
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of after) expect(context).toContain(`${child.title} (${child.ref})`);
  expect(context).not.toContain("did not take");
  // Nothing is made again, by the next prompt or by a whole list that repeats the one accepted.
  s.kw.forgetCalls();
  s.run(E.prompt({ prompt: "Continue" }));
  const call = s.plan();
  expect(s.run(E.planPre(call)).stdout).toBe("");
  s.run(E.planPost(call));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
}

test("a prompt after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 240000 }, () => recoveredBy("cut-prompt", () => E.prompt({ prompt: "Continue" })));

test("a resume after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 240000 }, () => recoveredBy("cut-resume", () => E.resume()));

test("a prompt while Kata is out of reach recovers nothing and says nothing of the steps left out; the first one after it does", { timeout: 240000 }, async () => {
  const s = await cutPlan(real, "cut-down");
  s.kw.kataDown();
  const during = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(during).not.toContain("did not take");
  expect(s.state().interrupted.list).toBeDefined();
  s.kw.kataDown(false);
  const after = replayed(s, E.prompt({ prompt: "Continue" }));
  expect(after).toContain(`${s.steps[6]} (`);
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});

test("a step whose create failed in an outage, then landed in a hook that was cut off, and was closed since, is not made again", { timeout: 240000 }, async () => {
  const session = "three-faults", root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: session });
  // Once `hang` exists, a create lands and its answer is then held past the hook's budget.
  const hang = path.join(real.scratch, "three-hang"), script = path.join(real.scratch, "three-faults-hang.sh");
  writeFileSync(script, `#!/bin/sh\n"${kw.path}" "$@"\ncode=$?\nn=0\nwhile [ "$1" = create ] && [ -e "${hang}" ] && [ $n -lt 40 ] && kill -0 $PPID 2>/dev/null; do sleep 0.2; n=$((n+1)); done\nexit $code\n`);
  chmodSync(script, 0o755);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: script };
  const run = (event: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}) => hook(root, { ...env, ...extra }, { ...event, session_id: session, cwd: root });
  const parent = createdRef(await real.run(["create", `Parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env));
  const claimed = await real.run(["claim", parent], root, undefined, real.env);
  const claim = { tool_use_id: "three-claim", tool_input: { command: `kata claim ${parent}` } };
  run(E.start());
  run(E.bashPre(claim));
  run(E.bashPost({ ...claim, tool_response: claimed.stdout }));
  const children = async (): Promise<any[]> => JSON.parse((await real.run(["show", parent, "--json"], root, undefined, real.env)).stdout).children ?? [];
  const step = `Count the files ${session}`, call = { tool_use_id: "three-plan", tool_input: { plan: [{ step, status: "pending" }] } };
  kw.refuse("create *");
  run(E.planPre(call));
  run(E.planPost(call));
  kw.refuse(undefined);
  expect(await children()).toEqual([]);
  writeFileSync(hang, "");
  run(E.prompt({ prompt: "Continue" }), { KATA_CODEX_HOOK_BUDGET_MS: "6500" });
  rmSync(hang);
  const [made] = await children();
  expect(made.title).toBe(step);
  const ref = `codextest#${made.short_id}`;
  expect((await real.run(["claim", ref], root, undefined, real.env)).code).toBe(0);
  expect((await real.run(["close", ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], root, undefined, real.env)).code).toBe(0);
  kw.forgetCalls();
  run(E.prompt({ prompt: "Continue" }));
  expect(kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
  expect((await children()).map(child => child.title)).toEqual([step]);
});

// A lead with a claimed parent whose Kata is a script around the real one: while `lost` exists a create lands and is answered as unreachable, while `held` exists it is held past the hook's budget and never sent.
async function createFaults(session: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: session });
  const lost = path.join(real.scratch, `${session}-lost`), held = path.join(real.scratch, `${session}-held`), script = path.join(real.scratch, `${session}-faults.sh`);
  writeFileSync(script, `#!/bin/sh
n=0
while [ "$1" = create ] && [ -e "${held}" ] && [ $n -lt 60 ]; do kill -0 $PPID 2>/dev/null || exit 1; sleep 0.2; n=$((n+1)); done
[ "$1" = create ] && [ -e "${lost}" ] || exec "${kw.path}" "$@"
"${kw.path}" "$@" >/dev/null
printf '%s' '${daemonUnavailable().stderr.trim()}' >&2
exit 7
`);
  chmodSync(script, 0o755);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: script };
  const run = (event: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}) => hook(root, { ...env, ...extra }, { ...event, session_id: session, cwd: root });
  const parent = createdRef(await real.run(["create", `Parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env));
  const claimed = await real.run(["claim", parent], root, undefined, real.env);
  const claim = { tool_use_id: `${session}-claim`, tool_input: { command: `kata claim ${parent}` } };
  run(E.start());
  run(E.bashPre(claim));
  run(E.bashPost({ ...claim, tool_response: claimed.stdout }));
  let n = 0;
  const send = (status: string) => {
    const call = { tool_use_id: `${session}-plan-${++n}`, tool_input: { plan: [{ step: `Run tests ${session}`, status }] } };
    run(E.planPre(call));
    run(E.planPost(call));
  };
  const children = async (): Promise<any[]> => JSON.parse((await real.run(["show", parent, "--json"], root, undefined, real.env)).stdout).children ?? [];
  const close = async (child: any) => {
    const ref = `codextest#${child.short_id}`;
    expect((await real.run(["claim", ref], root, undefined, real.env)).code).toBe(0);
    expect((await real.run(["close", ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], root, undefined, real.env)).code).toBe(0);
  };
  return { run, send, children, close, lost, held, kw };
}

test("a create that landed but was answered as unreachable, and was closed since, is found and not made again", { timeout: 240000 }, async () => {
  const s = await createFaults("answer-lost");
  writeFileSync(s.lost, "");
  s.send("pending");
  rmSync(s.lost);
  const [made] = await s.children();
  await s.close(made);
  s.kw.forgetCalls();
  s.run(E.prompt({ prompt: "Continue" }));
  expect(await s.children()).toHaveLength(1);
});

test("a new plan's step that repeats a finished one, owed after an outage and cut off before its create, still gets an issue of its own", { timeout: 240000 }, async () => {
  const s = await createFaults("repeated-owed");
  s.send("pending");
  await s.close((await s.children())[0]);
  s.send("completed");
  s.kw.refuse("create *");
  s.send("pending");
  s.kw.refuse(undefined);
  expect(await s.children()).toHaveLength(1);
  writeFileSync(s.held, "");
  s.run(E.prompt({ prompt: "Continue" }), { KATA_CODEX_HOOK_BUDGET_MS: "6500" });
  rmSync(s.held);
  s.run(E.prompt({ prompt: "Continue" }));
  expect((await s.children()).map(child => child.status).sort()).toEqual(["closed", "open"]);
});

// A lead (with `claimed`, of a parent it claimed; else of the automatic one its first list makes) whose Kata is a script that can hold one call: `before` it is sent, which it then
// never is, or `after` it landed. A held call ends with the hook that made it.
async function heldLead(session: string, claimed = true) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name: session });
  const hold = path.join(real.scratch, `${session}-hold`), reached = path.join(real.scratch, `${session}-reached`), script = path.join(real.scratch, `${session}-held.sh`);
  writeFileSync(script, `#!/bin/sh
held() { : > "${reached}"; n=0; while [ $n -lt 200 ] && kill -0 $PPID 2>/dev/null; do sleep 0.2; n=$((n+1)); done; }
when= verb= skip=0
[ -e "${hold}" ] && read -r when verb skip < "${hold}"
if [ "$1" = "$verb" ] && [ "$skip" -gt 0 ]; then echo "$when $verb $((skip-1))" > "${hold}"; when=; fi
[ "$1" = "$verb" ] && [ "$when" = before ] && { held; exit 1; }
"${kw.path}" "$@"
code=$?
[ "$1" = "$verb" ] && [ "$when" = after ] && held
exit $code
`);
  chmodSync(script, 0o755);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: script };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const stateFile = path.join(data, "session", `${session}.json`), lock = `${stateFile}.lock`;
  run(E.start());
  if (claimed) {
    const parent = createdRef(await real.run(["create", `Parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env));
    const claim = { tool_use_id: `${session}-claim`, tool_input: { command: `kata claim ${parent}` } };
    const took = await real.run(["claim", parent], root, undefined, real.env);
    run(E.bashPre(claim));
    run(E.bashPost({ ...claim, tool_response: took.stdout }));
  }
  const step = (title: string) => `${title} ${session}`;
  let n = 0;
  const call = (steps: Record<string, string>) => ({ tool_use_id: `${session}-plan-${++n}`, tool_input: { plan: Object.entries(steps).map(([title, status]) => ({ step: step(title), status })) } });
  const send = (steps: Record<string, string>) => {
    const sent = call(steps);
    expect(run(E.planPre(sent)).stdout).toBe("");
    run(E.planPost(sent));
  };
  // Sends the list and cuts its PostToolUse off at the held call (`at`: the script's `when verb skip`): the hook is killed there (`kill`), or left to reach its
  // deadline with the lock's owner file turned into a pipe nobody writes to (`miss`), so that the save it then makes cannot return. Returns the state file as that left it.
  const cut = async (steps: Record<string, string>, at: string, how: "miss" | "kill") => {
    const sent = call(steps);
    expect(run(E.planPre(sent)).stdout).toBe("");
    rmSync(reached, { force: true });
    writeFileSync(hold, `${at}\n`);
    const running = startHook(env, { ...E.planPost(sent), session_id: session, cwd: root });
    try {
      let ended = false;
      void running.done.then(() => { ended = true; });
      await until(() => existsSync(reached) || ended, 30_000);
      expect(existsSync(reached), "the hook ended before the call to hold: this machine is too slow for the hook's budget").toBe(true);
      if (how === "kill") running.child.kill("SIGKILL");
      else {
        const owner = path.join(lock, "owner");
        rmSync(owner);
        expect(spawnSync("mkfifo", [owner]).status).toBe(0);
      }
      const result = await running.done;
      if (how === "miss") expect(result.stderr).toContain("ran out of time");
    } finally {
      running.child.kill("SIGKILL");
      await running.done;
      rmSync(hold, { force: true });
      // The next hook would hang reading a pipe left as the owner.
      if (how === "miss") rmSync(lock, { recursive: true, force: true });
    }
    kw.forgetCalls();
    return JSON.parse(readFileSync(stateFile, "utf8"));
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  // Every step of this session in Kata, whatever its parent.
  const children = async (): Promise<{ ref: string; title: string; status: string }[]> =>
    (JSON.parse((await real.run(["list", "--status", "all", "--limit", "500", "--json"], root, undefined, real.env)).stdout).issues as any[])
      .filter(c => ["Count", "Sort", "Sum"].some(title => c.title === step(title)))
      .map(c => ({ ref: `codextest#${c.short_id}`, title: c.title as string, status: c.status as string }))
      .sort((a, b) => a.title.localeCompare(b.title) || a.status.localeCompare(b.status));
  const shown = async () => (await children()).map(child => `${child.title} ${child.status}`);
  const close = async (title: string) => {
    const child = (await children()).find(c => c.title === step(title) && c.status === "open")!;
    expect((await real.run(["claim", child.ref], root, undefined, real.env)).code).toBe(0);
    expect((await real.run(["close", child.ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], root, undefined, real.env)).code).toBe(0);
    kw.forgetCalls();
  };
  const made = () => kw.kataCalls().filter(argv => argv.startsWith("create"));
  const reopened = () => kw.kataCalls().filter(argv => argv.startsWith("reopen"));
  return { run, send, cut, close, shown, step, state, made, reopened };
}

// A step whose create landed in a hook whose record of it was not saved, closed since, then met by the next prompt or by the list sent whole again.
async function closedUnrecorded(session: string, how: "miss" | "kill", next: "prompt" | "list") {
  const s = await heldLead(session);
  s.send({ Count: "pending" });
  const list = { Count: "pending", Sort: "pending", Sum: "pending" };
  const saved = await s.cut(list, "after create 0", how);
  await s.close("Sort");
  if (next === "prompt") replayed(s, E.prompt({ prompt: "Continue" }));
  else s.send(list);
  expect(s.reopened()).toEqual([]);
  expect(s.made()).toHaveLength(1);
  expect(await s.shown()).toEqual([`${s.step("Count")} open`, `${s.step("Sort")} closed`, `${s.step("Sum")} open`]);
  // The record was the one saved before the create went out.
  expect(saved.interrupted.landed).not.toHaveProperty([s.step("Sort")]);
  expect(saved.interrupted.sent[s.step("Sort")]).toEqual([]);
}

test("a step whose create landed with the last save missed, and was closed since, is left closed by the next prompt", { timeout: 240000 }, () => closedUnrecorded("unsaved-prompt", "miss", "prompt"));

test("a step whose create landed with the last save missed, and was closed since, is left closed by the whole list sent again", { timeout: 240000 }, () => closedUnrecorded("unsaved-list", "miss", "list"));

test("a step whose create landed in a hook that was killed, and was closed since, is left closed by the next prompt", { timeout: 240000 }, () => closedUnrecorded("unsaved-killed", "kill", "prompt"));

test("a step of the first plan's automatic parent, landed with the last save missed and closed since, is not made again", { timeout: 240000 }, async () => {
  const s = await heldLead("unsaved-first", false);
  const list = { Count: "pending", Sort: "pending" };
  // The first create is the automatic parent's.
  await s.cut(list, "after create 1", "miss");
  await s.close("Count");
  replayed(s, E.prompt({ prompt: "Continue" }));
  expect(s.reopened()).toEqual([]);
  expect(await s.shown()).toEqual([`${s.step("Count")} closed`, `${s.step("Sort")} open`]);
});

// A new plan's step that repeats a finished one, cut off with the last save missed. Its creates: one replays the finished issue, one is refused for looking like it, and the third makes the new one.
async function repeatCut(session: string, at: string) {
  const s = await heldLead(session);
  s.send({ Count: "pending" });
  await s.close("Count");
  s.send({ Count: "completed" });
  const saved = await s.cut({ Count: "pending" }, at, "miss");
  expect(saved.interrupted.tried).toHaveProperty([s.step("Count")]);
  return s;
}

test("a new plan's repeat cut off before its create was sent still gets an issue of its own", { timeout: 240000 }, async () => {
  const s = await repeatCut("repeat-unsent", "before create 1");
  replayed(s, E.prompt({ prompt: "Continue" }));
  expect(s.reopened()).toEqual([]);
  expect(await s.shown()).toEqual([`${s.step("Count")} closed`, `${s.step("Count")} open`]);
});

test("a new plan's repeat that landed with the last save missed, and was closed since, is not made a third time", { timeout: 240000 }, async () => {
  const s = await repeatCut("repeat-landed", "after create 2");
  await s.close("Count");
  replayed(s, E.prompt({ prompt: "Continue" }));
  expect(s.made()).toEqual([]);
  expect(s.reopened()).toEqual([]);
  expect(await s.shown()).toEqual([`${s.step("Count")} closed`, `${s.step("Count")} closed`]);
});
