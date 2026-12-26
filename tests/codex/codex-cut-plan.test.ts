import { expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daemonUnavailable } from "../support/kata-errors";
import { kataWrapper } from "../support/kata-wrapper";
import { codexReal, createdRef, E, contextOf, cutPlan, hook } from "./codex-host";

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
  s.kw.forgetCalls();
  if (prompted) expect(s.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
  const call = s.plan(Object.fromEntries(closing.map(child => [child.title, "completed"])));
  expect(s.run(E.planPre(call)).stdout).toBe("");
  expect(s.run(E.planPost(call)).status).toBe(0);
  // A slow machine can cut the pass off before it has made every step; each later prompt goes on with it.
  for (let tries = 0; tries < 5 && s.state().interrupted; tries++) expect(s.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("reopen"))).toEqual([]);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of closing) expect(after.find(c => c.title === child.title)!.status).toBe("closed");
}

test("a prompt after a cut-off update_plan never reopens a step closed since, and the next whole list is accepted", { timeout: 120000 }, () => closedAfterCut("cut-closed", true));

test("a whole list sent right after a cut-off update_plan never reopens a step closed since", { timeout: 120000 }, () => closedAfterCut("cut-closed-bare", false));

// What the lead's next prompt, or a resume, does for the steps a cut-off update_plan left without an issue: it makes them, from the saved record, and shows each one's ref.
async function recoveredBy(session: string, event: () => Record<string, unknown>) {
  const s = await cutPlan(real, session);
  s.kw.forgetCalls();
  const context = contextOf(s.run(event()).stdout);
  const after = await s.children();
  expect(after.map(child => child.title).sort()).toEqual([...s.steps].sort());
  for (const child of after) expect(context).toContain(`${child.title} (${child.ref})`);
  expect(context).not.toContain("did not take");
  expect(s.state().interrupted).toBeUndefined();
  // Nothing is made again, by the next prompt or by a whole list that repeats the one accepted.
  s.kw.forgetCalls();
  s.run(E.prompt({ prompt: "Continue" }));
  const call = s.plan();
  expect(s.run(E.planPre(call)).stdout).toBe("");
  s.run(E.planPost(call));
  expect(s.kw.kataCalls().filter(argv => argv.startsWith("create"))).toEqual([]);
}

test("a prompt after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-prompt", () => E.prompt({ prompt: "Continue" })));

test("a resume after a cut-off update_plan makes the steps it left out, once, and shows their refs", { timeout: 120000 }, () => recoveredBy("cut-resume", () => E.resume()));

test("a prompt while Kata is out of reach recovers nothing and says nothing of the steps left out; the first one after it does", { timeout: 120000 }, async () => {
  const s = await cutPlan(real, "cut-down");
  s.kw.kataDown();
  const during = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(during).not.toContain("did not take");
  expect(s.state().interrupted.list).toBeDefined();
  s.kw.kataDown(false);
  const after = contextOf(s.run(E.prompt({ prompt: "Continue" })).stdout);
  expect(after).toContain(`${s.steps[6]} (`);
  expect((await s.children()).map(child => child.title).sort()).toEqual([...s.steps].sort());
});

test("a step whose create failed in an outage, then landed in a hook that was cut off, and was closed since, is not made again", { timeout: 120000 }, async () => {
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

test("a create that landed but was answered as unreachable, and was closed since, is found and not made again", { timeout: 120000 }, async () => {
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

test("a new plan's step that repeats a finished one, owed after an outage and cut off before its create, still gets an issue of its own", { timeout: 120000 }, async () => {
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
