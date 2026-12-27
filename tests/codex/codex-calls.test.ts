import { expect, test } from "bun:test";
import { readFileSync, utimesSync } from "node:fs";
import path from "node:path";
import { kataWrapper } from "../support/kata-wrapper";
import { codexReal, createdRef, E, holdLock, hook } from "./codex-host";

// What a hook that needs no Kata call still does.

const real = codexReal();

test("a command that asks Kata nothing makes no Kata call and is still guarded from the saved plan", { timeout: 60000 }, async () => {
  const name = "plain-guard", root = real.cwd, data = path.join(real.scratch, `plugin-${name}`);
  const kw = kataWrapper(real.scratch, { target: real.binary, name });
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kw.path, KATA_INBOX_POLL_SECONDS: "3600" };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: name, cwd: root });
  const parent = createdRef(await real.run(["create", `Parent ${name}`, "--agent", "--idempotency-key", `${name}-parent`], root, undefined, env));
  run(E.start());
  const claimed = (await real.run(["claim", parent, "--agent"], root, undefined, env)).stdout;
  const claim = { tool_use_id: "exec-claim", tool_input: { command: `kata claim ${parent}` } };
  run(E.bashPre(claim));
  run(E.bashPost({ ...claim, tool_response: claimed }));
  const commit = (ref: string) => ({ tool_input: { command: `git commit -m "fix ${ref}"` } });
  kw.forgetCalls();
  const ls = { tool_input: { command: "ls" } };
  run(E.bashPre(ls));
  run(E.bashPost({ ...ls, tool_response: "a\n" }));
  const patch = { tool_input: { command: "*** Begin Patch\n*** Add File: notes.txt\n+note\n*** End Patch" } };
  run(E.patchPre(patch));
  run(E.bashPost({ ...patch, tool_name: "apply_patch", tool_response: "Done" }));
  expect(run(E.bashPre(commit(parent))).stdout).toContain("deny");
  expect(run(E.bashPre({ tool_input: { command: 'git commit -m "fix the count"' } })).stdout).toBe("");
  expect(kw.kataCalls()).toEqual([]);
  // With the session lock held, the lead's commit and Kata read are judged from what was saved: the guard still refuses, and nothing is written or asked.
  const release = holdLock(data, name);
  try {
    const file = path.join(data, "session", `${name}.json`), saved = readFileSync(file, "utf8");
    const refused = run(E.bashPre(commit(parent))).stdout;
    expect(refused).toContain("deny");
    expect(refused).not.toContain("held this session's lock");
    expect(run(E.bashPre({ tool_input: { command: `kata show ${parent}` } })).stdout).toBe("");
    expect(kw.kataCalls()).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(saved);
  } finally { release(); }
  // The version the first hook proved stands for the executable until its file changes.
  const probes = () => { kw.forgetCalls(); run(E.prompt({ prompt: "Continue" })); return kw.kataCalls().filter(argv => argv.startsWith("version ")).length; };
  expect(probes()).toBe(0);
  const later = new Date(Date.now() + 60_000);
  utimesSync(kw.path, later, later);
  expect(probes()).toBe(1);
});
