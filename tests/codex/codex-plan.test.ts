import { expect, test } from "bun:test";
import { rolloutLine, schemaOf } from "./codex-fixtures";
import { validate } from "./json-schema";
import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { codexReal, E, hook, planFixture, statusFixture, contextOf } from "./codex-host";

// The plan mirrored into real Kata, the output schemas, warnings, and what each hook sends of the rules and plan.

const real = codexReal();

test("Codex hooks mirror accepted plans and bind a real Kata task", { timeout: 30000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const lead = { session_id: "real-codex", cwd: root };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, ...lead });
  const plan = [{ step: "Count the files mirrored", status: "in_progress" }, { step: "Write the docs mirrored", status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  const mirrored = async () => (await real.run(["list", "--agent", "--all"], root, undefined, env)).stdout.split("\n").filter((line: string) => line.includes("mirrored") && !line.includes("Todo plan:"));
  expect(run(E.planPre(call)).stdout).toBe("");
  expect(await mirrored()).toEqual([]);
  const post = run(E.planPost(call));
  expect(post.status).toBe(0);
  expect(await mirrored()).toHaveLength(2);
  const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext;
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(context)![1]!;
  const taskName = ref.replace(/[^a-z0-9]/g, "_");
  run(E.spawnPre({ tool_use_id: "call-1", tool_input: { task_name: taskName, message: "gAAAAA…" } }));
  const transcript = path.join(root, "rollout.jsonl");
  writeFileSync(transcript, `${rolloutLine(`/root/${taskName}`)}\n`);
  const child = run(E.subStart({ transcript_path: transcript, agent_id: "child-real" }));
  expect(JSON.parse(child.stdout).hookSpecificOutput.additionalContext).toContain(ref);
});

test("Codex validates plan inputs and refusal wording", { timeout: 20000 }, () => {
  const f = planFixture("validation-lead");
  try {
    const pre = (plan: unknown) => f.run(E.planPre({ tool_input: { plan } }));
    for (const invalid of [null, [{ step: 1, status: "pending" }], [{ step: "Count the files", status: "done" }]]) expect(pre(invalid).stdout).toBe("");
    const omitted = JSON.parse(pre([{ step: "Count the files", status: "pending" }]).stdout).hookSpecificOutput.permissionDecisionReason;
    expect(omitted).toContain("--wontfix --message");
    f.run(E.planPost({ tool_input: { plan: [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }] } }));
    const completed = JSON.parse(pre([{ step: "Count the files", status: "completed" }, { step: "Write the docs", status: "pending" }]).stdout);
    expect(completed.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(completed.hookSpecificOutput.permissionDecisionReason).toContain("demo#ab12");
  } finally { f.close(); }
});

// The one payload that was not recorded, against the input schema Codex generates for its event.
test("the PostCompact payload the tests build is one Codex's input schema accepts", () => {
  expect(validate(schemaOf("post-compact.command.input.schema.json"), E.compact())).toEqual([]);
});

// The validator behind `hook()`'s output check must itself refuse what Codex refuses, or that check passes whatever the hook prints.
test("Codex's output schema rejects hookSpecificOutput on a Stop and an unknown field anywhere", () => {
  const stop = schemaOf("stop.command.output.schema.json");
  expect(validate(stop, { decision: "block", reason: "Open items." })).toEqual([]);
  expect(validate(stop, { decision: "block", reason: "Open items.", hookSpecificOutput: { hookEventName: "Stop", additionalContext: "x" } })).not.toEqual([]);
  expect(validate(schemaOf("post-tool-use.command.output.schema.json"), { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "x", extra: 1 } })).not.toEqual([]);
});

const warningsOf = (stdout: string): string => (stdout ? JSON.parse(stdout).systemMessage ?? "" : "");

test("Codex says the core's warning once, in a systemMessage, however many hooks follow", { timeout: 30000 }, () => {
  const f = planFixture("warn-lead");
  try {
    writeFileSync(path.join(f.root, "fail-create"), "");
    const steps = [{ step: "Count the files", status: "pending" }, { step: "Write the docs", status: "pending" }, { step: "Ship it", status: "pending" }];
    const update = f.run(E.planPost({ tool_input: { plan: steps } }));
    expect(update.status).toBe(0);
    const said = warningsOf(update.stdout);
    expect(said).toContain("Kata refused the latest change to the todo list");
    const stops = [1, 2].map(() => f.run(E.stop({ last_assistant_message: "Done for now." })).stdout);
    for (const stop of stops) expect(warningsOf(stop)).not.toContain("Kata refused");
  } finally { f.close(); }
});

test("Codex warns about a personal inbox at the first start and not again", { timeout: 30000 }, () => {
  const f = planFixture("inbox-warn-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder";
    expect(warningsOf(f.run(E.start()).stdout)).toContain("KATA_INBOX_USER=codex-builder is a personal inbox");
    expect(warningsOf(f.run(E.prompt({ prompt: "Continue" })).stdout)).not.toContain("personal inbox");
  } finally { f.close(); }
});

test("Codex keeps the lead's warnings for the lead: a delegate's hooks never carry them", { timeout: 30000 }, () => {
  const f = planFixture("warn-delegate-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    f.start("child-a", "/root/demo_ab12");
    const state = f.state();
    state.owed = [{ message: "Lead only warning.", level: "warning", at: Date.now() }];
    writeFileSync(path.join(f.root, "session", "warn-delegate-lead.json"), JSON.stringify(state));
    for (const event of [E.subStart({ agent_id: "child-a", transcript_path: path.join(f.root, "rollout-child-a.jsonl") }), E.childBashPre({ agent_id: "child-a", tool_input: { command: "kata list" } }), E.subStop({ agent_id: "child-a", last_assistant_message: "Done." })]) {
      expect(warningsOf(f.run(event).stdout)).not.toContain("Lead only warning");
    }
    expect(warningsOf(f.run(E.prompt({ prompt: "Continue" })).stdout)).toBe("Lead only warning.");
    expect(warningsOf(f.run(E.prompt({ prompt: "Again" })).stdout)).toBe("");
  } finally { f.close(); }
});

test("status shows the folder's undelivered warnings and a local plan waiting to replay", () => {
  const f = statusFixture();
  try {
    const file = path.join(f.data, "session", "s.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const saved = (workspace: string, local: boolean, warnings: unknown[]) => JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, plan: { workspace, local, tasks: [] } } }], owed: warnings });
    writeFileSync(file, saved(path.resolve(import.meta.dir, "../.."), true, [{ message: "Kata is unreachable.", at: 1 }, { message: "Said already.", at: 2, delivered: true }]));
    const out = f.status();
    expect(out).toMatch(/^warnings +1 undelivered: Kata is unreachable\.$/m);
    expect(out).toMatch(/^local plan +waiting to replay into Kata$/m);
    writeFileSync(file, saved("/elsewhere", true, [{ message: "Not this folder.", at: 1 }]));
    expect(f.status()).not.toMatch(/^warnings|^local plan/m);
  } finally { f.close(); }
});

test("status keeps the newest readable session of the folder when other session files are broken", () => {
  const f = statusFixture();
  try {
    const dir = path.join(f.data, "session");
    mkdirSync(dir, { recursive: true });
    const saved = (workspace: string, message: string) => JSON.stringify({ entries: [{ type: "custom", customType: "io.kata.codex.state", data: { version: 1, plan: { workspace, local: true, tasks: [] } } }], owed: [{ message, at: 1 }] });
    const here = path.resolve(import.meta.dir, "../..");
    const set = (name: string, body: string, secondsAgo: number) => { const file = path.join(dir, name); writeFileSync(file, body); const at = new Date(Date.now() - secondsAgo * 1000); utimesSync(file, at, at); };
    set("older.json", saved(here, "Older match."), 30);
    set("newer.json", saved(here, "Newer match."), 20);
    set("elsewhere.json", saved("/elsewhere", "Other folder."), 5);
    expect(f.status()).toMatch(/^warnings +1 undelivered: Newer match\.$/m);
    expect(f.status()).not.toMatch(/^unreadable/m);

    set("corrupt.json", "{ secret-token", 1);
    // A file that vanished during the scan is not a problem; one that exists but cannot be read is.
    symlinkSync(path.join(dir, "gone"), path.join(dir, "vanished.json"));
    mkdirSync(path.join(dir, "folder.json"));
    const out = f.status();
    expect(out).toMatch(/^warnings +1 undelivered: Newer match\.$/m);
    expect(out).toMatch(/^local plan +waiting to replay into Kata$/m);
    expect(out).toMatch(/^unreadable +2 session files could not be read: corrupt\.json, folder\.json$/m);
    expect(out).not.toContain("vanished");
    expect(out).not.toContain("secret-token");
    expect(readFileSync(path.join(dir, "corrupt.json"), "utf8")).toBe("{ secret-token");
  } finally { f.close(); }
});

test("Codex sends the rules and plan once, then only what changed", { timeout: 30000 }, () => {
  const f = planFixture("told-lead");
  try {
    const first = contextOf(f.run(E.start()).stdout);
    expect(first).toContain("Your update_plan list is mirrored into Kata");
    expect(first).toContain("Count the files (demo#ab12)");
    // The first prompt of the same session holds nothing new.
    expect(f.run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
    expect(f.run(E.prompt({ prompt: "Again" })).stdout).toBe("");
    expect(f.run(E.start()).stdout).toBe("");
  } finally { f.close(); }
});

test("Codex sends the rules and plan again after a context reset, and not after a fresh start", { timeout: 30000 }, () => {
  const f = planFixture("reset-lead");
  try {
    f.run(E.start());
    for (const source of ["resume", "clear", "compact"]) {
      const again = contextOf(f.run(E.start({ source })).stdout);
      expect(again, source).toContain("Your update_plan list is mirrored into Kata");
      expect(again, source).toContain("Count the files (demo#ab12)");
      expect(f.run(E.prompt({ prompt: "Continue" })).stdout, source).toBe("");
    }
    expect(f.run(E.resume()).stdout).not.toBe("");
    expect(f.run(E.start({ source: "startup" })).stdout).toBe("");
  } finally { f.close(); }
});

test("Codex's subagent holds its assignment from SubagentStart and hears it again only when its thread restarts", { timeout: 30000 }, () => {
  const f = planFixture("told-delegate-lead");
  try {
    f.spawn("call-a", "demo_ab12");
    expect(contextOf(f.start("child-a", "/root/demo_ab12").stdout)).toContain("demo#ab12");
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go on" })).stdout).toBe("");
    expect(f.run(E.prompt({ agent_id: "child-a", prompt: "Go on" })).stdout).toBe("");
    expect(contextOf(f.run(E.subStart({ agent_id: "child-a", turn_id: "turn-restarted", transcript_path: path.join(f.root, "rollout-child-a.jsonl") })).stdout)).toContain("demo#ab12");
  } finally { f.close(); }
});

test("Codex carries the rendered plan after an accepted update_plan, and again after a close made in Kata", { timeout: 40000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-told");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "told-real", cwd: root });
  const plan = [{ step: "Count the files", status: "in_progress" }, { step: "Write the docs", status: "pending" }];
  const call = { tool_input: { plan }, tool_use_id: "exec-1" };
  run(E.start());
  run(E.planPre(call));
  const post = contextOf(run(E.planPost(call)).stdout);
  // The same rendered section a prompt carries, refs included, and no raw JSON.
  expect(post).toContain("Current plan (refs in parentheses):");
  expect(post).not.toContain('"phases"');
  const ref = /Count the files \((codextest#[a-z0-9]+)\)/.exec(post)![1]!;
  expect(run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
  const closed = await real.run(["close", ref, "--done", "--message", "Counted the files and checked the total by hand here.", "--test", "true"], root, undefined, env);
  expect(closed.code).toBe(0);
  const command = `kata close ${ref} --done --message 'x'`;
  run(E.bashPre({ tool_use_id: "exec-2", tool_input: { command } }));
  run(E.bashPost({ tool_use_id: "exec-2", tool_input: { command }, tool_response: closed.stdout }));
  expect(contextOf(run(E.prompt({ prompt: "Continue" })).stdout)).toContain(`[x] Count the files (${ref})`);
  expect(run(E.prompt({ prompt: "Continue" })).stdout).toBe("");
});

// `saved`: the list reaches Kata from the file a hook kept it in, as an earlier version wrote it, with no word on its phase.
for (const saved of [false, true]) test(`a Codex list${saved ? " an earlier version saved" : ""}, which names no phases, leaves a plan it takes over in the phases it has and puts a new step in the last`, { timeout: 60000 }, async () => {
  const root = real.cwd, session = saved ? "phased-saved" : "phased-real", data = path.join(real.scratch, `plugin-${session}`);
  const base = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const json = async (...args: string[]) => JSON.parse((await real.run([...args, "--json"], root, undefined, base)).stdout);
  const made = async (...args: string[]) => `codextest#${(await json("create", ...args, "--force-new")).issue.short_id}`;
  const parent = await made("Phased elsewhere");
  const steps = { [`Sketch the ${session} design`]: "Design", [`Raise the ${session} build`]: "Build" }, added = `Polish the ${session} build`;
  const refs: string[] = [];
  for (const [title, phase] of Object.entries(steps)) {
    const ref = await made(title, "--parent", parent);
    await json("meta", "set", ref, "todo.phase", phase);
    refs.push(ref);
  }
  // The item of a subagent's spawn has a phase of its own, last in the plan, which is none for a step.
  const spawned = `Check the ${session} parts`, phases = [...Object.values(steps), "Codex subagents"];
  const spawn = await made(spawned, "--parent", parent);
  await json("meta", "set", spawn, "todo.phase", "Codex subagents");
  await json("close", spawn, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]));
  await json("meta", "set", parent, "todo.phases", JSON.stringify(phases));
  const env = { ...base, KATA_REF: parent };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const plan = [...Object.keys(steps), added].map((step, i) => ({ step, status: i ? "pending" : "in_progress" }));
  run(E.start());
  if (saved) {
    const dir = path.join(data, "session", `${session}.plan`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "1.json"), JSON.stringify({ at: Date.now(), list: [{ name: "Tasks", tasks: plan.map(item => ({ content: item.step, status: item.status })) }] }));
    run(E.prompt({ prompt: "Continue" }));
  } else {
    const call = { tool_input: { plan }, tool_use_id: "exec-1" };
    expect(run(E.planPre(call)).stdout).toBe("");
    run(E.planPost(call));
  }
  // The list was mirrored into this parent: the step it starts is started there.
  expect((await json("show", refs[0]!)).issue.metadata["todo.status"]).toBe("in_progress");
  const children = (await json("show", parent)).children as { title: string; metadata: Record<string, string> }[];
  expect(Object.fromEntries(children.map(child => [child.title, child.metadata["todo.phase"]]))).toEqual({ ...steps, [spawned]: "Codex subagents", [added]: "Build" });
  expect(JSON.parse((await json("show", parent)).issue.metadata["todo.phases"])).toEqual(phases);
});

test("a forked Codex session, and a fork of that fork, work on the source's plan: a finished step sent again is not refused or made again", { timeout: 90000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-fork");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (session: string, event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const issues = async () => (await real.run(["list", "--status", "all", "--agent", "--all"], root, undefined, env)).stdout.split("\n").filter((line: string) => line.includes("before the fork") && !line.includes("Todo plan:"));
  const post = (session: string, plan: { step: string; status: string }[]) => {
    const call = { tool_input: { plan }, tool_use_id: `exec-${session}-${plan.length}` };
    expect(run(session, E.planPre(call)).stdout).toBe("");
    return contextOf(run(session, E.planPost(call)).stdout);
  };
  const step = "Count the files before the fork";
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(post("fork-source", [{ step, status: "in_progress" }]))![1]!;
  expect((await real.run(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e])], root, undefined, env)).code).toBe(0);
  post("fork-source", [{ step, status: "completed" }]);
  const recorded = readFileSync(path.join(import.meta.dir, "fixtures/0.179.0/fork-rollout.jsonl"), "utf8").split("\n")[0]!;
  let source = "fork-source";
  const plan = [{ step, status: "completed" }];
  for (const fork of ["fork-one", "fork-two"]) {
    const first = JSON.parse(recorded);
    first.payload.id = first.payload.session_id = fork;
    first.payload.forked_from_id = source;
    const transcript = path.join(root, `${fork}.jsonl`);
    writeFileSync(transcript, `${JSON.stringify(first)}\n`);
    run(fork, E.start({ source: "fork", transcript_path: transcript }));
    plan.push({ step: `Added by ${fork} before the fork`, status: "pending" });
    post(fork, plan);
    source = fork;
  }
  expect((await issues()).filter(line => line.includes(step))).toHaveLength(1);
});

test("a Codex session resumed after its finished plan closed puts the next step under the same parent", { timeout: 90000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-resume-parent");
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "resume-parent", cwd: root });
  const post = (plan: { step: string; status: string }[]) => {
    const call = { tool_input: { plan }, tool_use_id: `exec-resume-${plan.length}` };
    run(E.planPre(call));
    return contextOf(run(E.planPost(call)).stdout);
  };
  const step = "Count the files before the resume";
  run(E.start());
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(post([{ step, status: "in_progress" }]))![1]!;
  expect((await real.run(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e])], root, undefined, env)).code).toBe(0);
  post([{ step, status: "completed" }]);
  run(E.end());
  run(E.resume());
  post([{ step, status: "completed" }, { step: "Added after the resume", status: "pending" }]);
  const parents = (await real.run(["list", "--status", "all", "--agent", "--all"], root, undefined, env)).stdout.split("\n").filter((line: string) => line.includes(`Todo plan: ${step}`));
  expect(parents).toHaveLength(1);
});

test("a killed Codex session's step is refused with the command that frees it, and the next list goes through once it is run", { timeout: 90000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-killed");
  const base = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const made = await real.run(["create", "Parent of a killed session", "--agent", "--idempotency-key", "killed-parent"], root, undefined, base);
  const env = { ...base, KATA_REF: `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}` };
  const run = (session: string, event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  let n = 0;
  const send = (session: string, status: string) => {
    const call = { tool_input: { plan: [{ step: "Count the files of a killed session", status }] }, tool_use_id: `exec-killed-${++n}` };
    const pre = run(session, E.planPre(call)).stdout;
    return { pre, told: pre || run(session, E.planPost(call)).stdout };
  };
  run("killed", E.start());
  // No SessionEnd: the session died holding its step.
  const ref = /\((codextest#[a-z0-9]+)\)/.exec(send("killed", "pending").told)![1]!;
  const holder = async () => JSON.parse((await real.run(["show", ref, "--json"], root, undefined, env)).stdout).issue.metadata["todo.session"];
  run("heir", E.start());
  expect(send("heir", "in_progress").told).toContain(`kata meta unset ${ref} todo.session`);
  expect(await holder()).toBe("killed");
  expect((await real.run(["meta", "unset", ref, "todo.session"], root, undefined, env)).code).toBe(0);
  expect(send("heir", "in_progress").pre).toBe("");
  expect(await holder()).toBe("heir");
});
