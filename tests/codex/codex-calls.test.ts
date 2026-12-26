import { expect, test } from "bun:test";
import { readFileSync, writeFileSync, utimesSync } from "node:fs";
import path from "node:path";
import { notifyHas } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { rolloutLine } from "./codex-fixtures";
import { codexReal, E, holdLock, hook } from "./codex-host";

// How many Kata calls each hook makes, and what a hook that needs none still does.

const real = codexReal();

async function session(name: string) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${name}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name });
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kw.path, KATA_INBOX_POLL_SECONDS: "3600" };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: name, cwd: root });
  // The calls `event` made; the verdict poll a delegate's start arms runs beside the hook and is not counted,
  // nor a `notify` flag Kata 0.24.0 refuses: the call is made again without it.
  const refused = await notifyHas({ run: real.run, cwd: root }, "--if-from") ? undefined : /^notify .*--(?:if-from|no-replace)\b/;
  const calls = (event: Record<string, unknown>) => { kw.forgetCalls(); run(event); return kw.kataCalls().filter(argv => !argv.startsWith("events ") && !refused?.test(argv)).length; };
  const make = async (title: string) => `codextest#${/OK create (\w+)/.exec((await real.run(["create", `${title} ${name}`, "--agent", "--idempotency-key", `${name}-${title}`], root, undefined, env)).stdout)![1]}`;
  const bash = async (ref: string, verb: "claim" | "show") => {
    const out = (await real.run([verb, ref, "--agent"], root, undefined, env)).stdout;
    const call = { tool_use_id: `exec-${verb}-${ref}`, tool_input: { command: `kata ${verb} ${ref}` } };
    return [calls(E.bashPre(call)), calls(E.bashPost({ ...call, tool_response: out }))];
  };
  return { root, data, env, kw, run, calls, make, bash };
}

test("each Codex hook makes only the Kata calls it needs", { timeout: 120000 }, async () => {
  const s = await session("call-counts");
  const parent = await s.make("Parent"), other = await s.make("Other");
  s.run(E.start());
  expect(await s.bash(parent, "claim")).toEqual([3, 6]);
  expect(await s.bash(other, "claim")).toEqual([3, 5]);
  const update = (status: string, id: string) => ({ tool_use_id: id, tool_input: { plan: [{ step: "Count the files", status }, { step: "Write the docs", status: "pending" }] } });
  expect([s.calls(E.planPre(update("pending", "p1"))), s.calls(E.planPost(update("pending", "p1")))]).toEqual([3, 8]);
  expect([s.calls(E.planPre(update("in_progress", "p2"))), s.calls(E.planPost(update("in_progress", "p2")))]).toEqual([3, 7]);
  const ls = { tool_input: { command: "ls" } };
  expect([s.calls(E.bashPre(ls)), s.calls(E.bashPost({ ...ls, tool_response: "a\n" }))]).toEqual([0, 0]);
  const patch = { tool_input: { command: "*** Begin Patch\n*** Add File: notes.txt\n+note\n*** End Patch" } };
  expect([s.calls(E.patchPre(patch)), s.calls(E.bashPost({ ...patch, tool_name: "apply_patch", tool_response: "Done" }))]).toEqual([0, 0]);
  expect(await s.bash(other, "show")).toEqual([4, 0]);
  const plan = JSON.parse((await real.run(["show", other, "--json"], s.root, undefined, s.env)).stdout);
  const item = plan.children.find((child: any) => child.title === "Write the docs");
  const task = `codextest_${item.short_id}`, transcript = path.join(s.root, "rollout-call-counts.jsonl");
  writeFileSync(transcript, `${rolloutLine(`/root/${task}`, { id: "child-a", parent: "call-counts" })}\n`);
  expect(s.calls(E.spawnPre({ tool_use_id: "s1", tool_input: { task_name: task, message: "x" } }))).toBe(4);
  const child = { agent_id: "child-a", transcript_path: transcript, turn_id: "t1" };
  expect(s.calls(E.subStart(child))).toBe(13);
  expect(s.calls(E.childBashPre({ ...child, tool_input: { command: "ls" } }))).toBe(0);
  expect(s.calls(E.bashPost({ ...child, tool_input: { command: "ls" }, tool_response: "a" }))).toBe(0);
  expect(s.calls(E.subStop({ agent_id: "child-a", agent_transcript_path: transcript, turn_id: "t1", last_assistant_message: "Done." }))).toBe(19);
  // The version the first hook proved stands for the executable until its file changes.
  const probes = () => { s.kw.forgetCalls(); s.run(E.prompt({ prompt: "Continue" })); return s.kw.kataCalls().filter(argv => argv.startsWith("version ")).length; };
  expect(probes()).toBe(0);
  const later = new Date(Date.now() + 60_000);
  utimesSync(s.kw.path, later, later);
  expect(probes()).toBe(1);
});

test("a command that asks Kata nothing is still guarded from the saved plan", { timeout: 60000 }, async () => {
  const s = await session("plain-guard");
  const parent = await s.make("Parent");
  s.run(E.start());
  await s.bash(parent, "claim");
  const commit = (ref: string) => ({ tool_input: { command: `git commit -m "fix ${ref}"` } });
  s.kw.forgetCalls();
  expect(s.run(E.bashPre(commit(parent))).stdout).toContain("deny");
  expect(s.run(E.bashPre({ tool_input: { command: 'git commit -m "fix the count"' } })).stdout).toBe("");
  expect(s.kw.kataCalls()).toEqual([]);
  // With the session lock held, the lead's commit and Kata read are judged from what was saved: the guard still refuses, and nothing is written or asked.
  const release = holdLock(s.data, "plain-guard");
  try {
    const file = path.join(s.data, "session", "plain-guard.json"), saved = readFileSync(file, "utf8");
    const refused = s.run(E.bashPre(commit(parent))).stdout;
    expect(refused).toContain("deny");
    expect(refused).not.toContain("held this session's lock");
    expect(s.run(E.bashPre({ tool_input: { command: `kata show ${parent}` } })).stdout).toBe("");
    expect(s.kw.kataCalls()).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(saved);
  } finally { release(); }
});
