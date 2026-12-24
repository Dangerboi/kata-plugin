import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexReal, E, POLLED, hook, planFixture, contextOf, orderedLead } from "./codex-host";

// The order of the plan, and steps waiting on a PR.

const real = codexReal();

test("Codex shows a reordered update_plan in its new order, at once and after a resume, without touching an issue", { timeout: 90000 }, async () => {
  const s = orderedLead(real, "order-reverse");
  expect(s.shown(s.send("Backup", "Deploy"))).toEqual(["Backup", "Deploy"]);
  s.kw.forgetCalls();
  expect(s.shown(s.send("Deploy", "Backup"))).toEqual(["Deploy", "Backup"]);
  expect(s.shown(contextOf(s.run(E.resume()).stdout))).toEqual(["Deploy", "Backup"]);
  for (const verb of ["create", "reopen", "close", "edit"]) expect(s.calls(verb)).toEqual([]);
});

test("Codex puts a step inserted between two existing ones between them in the plan", { timeout: 90000 }, async () => {
  const s = orderedLead(real, "order-insert");
  s.send("Backup", "Deploy");
  s.kw.forgetCalls();
  expect(s.shown(s.send("Backup", "Verify", "Deploy"))).toEqual(["Backup", "Verify", "Deploy"]);
  expect(s.calls("create")).toHaveLength(1);
  expect(s.shown(contextOf(s.run(E.resume()).stdout))).toEqual(["Backup", "Verify", "Deploy"]);
});

// A real-Kata lead whose plan holds the given steps (the first in progress, the rest pending), and what a PR-awaiting-merge step needs.
async function prLead(session: string, steps: string[]) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  let n = 0;
  const send = (statuses: string[]) => {
    const call = { tool_input: { plan: steps.map((step, i) => ({ step, status: statuses[i] })) }, tool_use_id: `exec-${++n}` };
    const pre = run(E.planPre(call));
    return { pre, post: pre.stdout.includes("deny") ? undefined : run(E.planPost(call)) };
  };
  const first = send(steps.map((_, i) => i === 0 ? "in_progress" : "pending"));
  const refOf = (step: string) => new RegExp(`${step} \\((codextest#[a-z0-9]+)\\)`).exec(contextOf(first.post!.stdout))![1]!;
  const show = async (ref: string) => JSON.parse((await real.run(["show", ref, "--json"], root, undefined, env)).stdout).issue;
  const setUrl = async (ref: string, url: string) => expect((await real.run(["meta", "set", ref, "work.pr_url", url], root, undefined, env)).code).toBe(0);
  const stop = () => run(E.stop({ last_assistant_message: "Waiting on review." }));
  return { run, send, refOf, show, setUrl, stop, env, start: () => run(E.start()) };
}

test("a resumed Codex session asks gh about a waiting step before its hook ends, and a compaction asks nothing", { timeout: 90000 }, async () => {
  const f = await prLead("pr-check-real", ["Await the merge"]);
  f.start();
  await f.setUrl(f.refOf("Await the merge"), "https://github.com/acme/demo/pull/11");
  f.send(["completed"]);
  // A `gh` first on the hook's PATH: it logs its arguments and says the PR merged.
  const bin = path.join(real.scratch, "fake-gh-codex"), log = path.join(bin, "calls.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\necho '{"state":"MERGED"}'\n`);
  chmodSync(path.join(bin, "gh"), 0o755);
  f.env.PATH = `${bin}${path.delimiter}${f.env.PATH}`;
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  for (const source of ["compact", "clear"]) f.run(E.start({ source }));
  expect(calls()).toEqual([]);
  f.run(E.resume());
  expect(calls()).toEqual(["pr view https://github.com/acme/demo/pull/11 --json state"]);
});

test("Codex's rules say that a regular step waiting only on review or merge gets its PR URL saved first and is then sent completed, with the issue left open", () => {
  const f = planFixture("pr-rules");
  try {
    const rules = contextOf(f.run(E.start()).stdout);
    expect(rules).toContain("is open in Kata, except a regular step with work.pr_url set, below");
    expect(rules).toContain("leave the step and its issue open; run `kata meta set <ref> work.pr_url <url>` yourself. Only a regular step where just review or merge remains is the exception: after work.pr_url is set, send it completed; its issue stays open until the PR merges");
  } finally { f.close(); }
});

test("a regular Codex step with its PR URL saved and sent completed is waiting: neither Stop, before or after a new prompt, blocks on it, and its issue stays open", { timeout: 90000 }, async () => {
  const f = await prLead("pr-wait-real", ["Open the pull request"]);
  f.start();
  const ref = f.refOf("Open the pull request");
  await f.setUrl(ref, "https://github.com/acme/demo/pull/7");
  f.run(POLLED);
  // Before it is completed, the step with a URL is still named, with the hint.
  const before = JSON.parse(f.stop().stdout);
  expect(before.reason).toContain(`Open the pull request (${ref})`);
  expect(before.reason).toContain("PR URL saved; if only review or merge remains, send the step completed");
  const done = f.send(["completed"]);
  expect(done.pre.stdout).not.toContain("deny");
  expect(contextOf(done.post!.stdout)).toContain("waiting on merge of https://github.com/acme/demo/pull/7");
  f.run(POLLED);
  expect(f.stop().stdout).toBe("");
  f.run(E.prompt({ prompt: "What did the hook do?" }));
  f.run(POLLED);
  expect(f.stop().stdout).toBe("");
  const issue = await f.show(ref);
  expect(issue.status).toBe("open");
  expect(issue.metadata["work.pr_url"]).toBe("https://github.com/acme/demo/pull/7");
});

test("a Codex step with a draft PR URL beside a waiting step is still named by Stop with the hint, and the waiting step is not", { timeout: 90000 }, async () => {
  const f = await prLead("pr-draft-real", ["Ship the first part", "Ship the draft part"]);
  f.start();
  const [one, two] = [f.refOf("Ship the first part"), f.refOf("Ship the draft part")];
  await f.setUrl(one, "https://github.com/acme/demo/pull/8");
  await f.setUrl(two, "https://github.com/acme/demo/pull/9");
  f.send(["completed", "in_progress"]);
  f.run(POLLED);
  const reason = JSON.parse(f.stop().stdout).reason as string;
  expect(reason).toContain(`Ship the draft part (${two})`);
  expect(reason).toContain("PR URL saved; if only review or merge remains");
  expect(reason).not.toContain(`Ship the first part (${one})`);
  f.run(E.prompt({ prompt: "Continue" }));
  f.run(POLLED);
  expect(JSON.parse(f.stop().stdout).reason).not.toContain(`Ship the first part (${one})`);
});

test("a regular Codex step without a PR URL is refused completed until its issue is closed, and the refusal names the PR exception", { timeout: 90000 }, async () => {
  const f = await prLead("pr-none-real", ["Write the notes"]);
  f.start();
  const ref = f.refOf("Write the notes");
  const refused = f.send(["completed"]);
  expect(refused.pre.stdout).toContain(`Close it first`);
  expect(refused.pre.stdout).toContain(`only review or merge remains, first run \`kata meta set ${ref} work.pr_url <url>\``);
  expect((await f.show(ref)).status).toBe("open");
});

test("the Stop reminder lists the open steps in the order of the last update_plan", { timeout: 90000 }, () => {
  const s = orderedLead(real, "order-stop");
  s.send("Backup", "Deploy");
  s.send("Deploy", "Backup");
  const reason = JSON.parse(s.run(E.stop({ last_assistant_message: "Done for now." })).stdout).reason as string;
  expect(reason.indexOf("Deploy order-stop")).toBeGreaterThan(-1);
  expect(reason.indexOf("Deploy order-stop")).toBeLessThan(reason.indexOf("Backup order-stop"));
});
