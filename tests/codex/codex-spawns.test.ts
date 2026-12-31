import { expect, test } from "bun:test";
import { rolloutLine } from "./codex-fixtures";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexReal, E, hook, planFixture, contextOf, freeSpawnLead, mcpCall } from "./codex-host";
import { leadClosesLine } from "../../plugins/codex/core/delegate-text";

// Free-form spawns, the items they get and their reports.

const real = codexReal();

test("a Codex spawn with a free-form task_name gets its own plan item, in the Codex subagents phase", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "free-real");
  expect(f.spawn("c1", "reader_one").stdout).toBe("");
  const context = contextOf(f.start("reader-1", "reader_one").stdout);
  const [line] = await f.issues("reader_one");
  expect(line).toBeDefined();
  const ref = /issue=(codextest#[a-z0-9]+)/.exec(line!)![1]!;
  expect(context).toContain(`Your Kata issue is ${ref}`);
  expect(context).toContain("--teammate");
  expect(JSON.parse(await f.show(ref)).issue.metadata["todo.phase"]).toBe("Codex subagents");
  // The plan's own items stay where they were.
  expect(await f.issues("reader_one")).toHaveLength(1);
  f.run(E.childBashPre({ agent_id: "reader-1", tool_input: { command: "ls" } }));
  expect(f.run(E.subStop({ agent_id: "reader-1", last_assistant_message: "Read the reader files." })).status).toBe(0);
  expect(f.run(E.stop()).status).toBe(0);
  expect(JSON.parse(await f.show(ref)).comments.map((c: any) => c.body as string).some((body: string) => body.startsWith("Report from subagent") && body.includes("Read the reader files."))).toBe(true);
  // A second spawn of the same name reuses the open item instead of making another.
  f.spawn("c2", "reader_one");
  expect(contextOf(f.start("reader-2", "reader_one").stdout)).toContain(`Your Kata issue is ${ref}`);
  expect(await f.issues("reader_one")).toHaveLength(1);
});

test("a Codex spawn named by an item's encoded ref, a step's or a ticket item's, binds that item and makes no second one", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "encoded-real");
  const ref = f.refOf("Write the docs encoded-real");
  const name = ref.replace(/[^a-z0-9]/g, "_");
  f.spawn("c1", name);
  expect(contextOf(f.start("docs-1", name).stdout)).toContain(`Your Kata issue is ${ref}`);
  expect(await f.issues(name)).toEqual([]);
  expect(await f.issues("Write the docs encoded-real")).toHaveLength(1);

  const short = JSON.parse((await real.run(["create", "Lexer ticket", "--json"], f.root, undefined, f.env)).stdout).issue.short_id;
  const ticket = `codextest#${short}`;
  const call = { tool_input: { plan: [{ step: `${ticket}: Fix the lexer`, status: "pending" }] }, tool_use_id: "exec-2" };
  f.run(E.planPre(call)); f.run(E.planPost(call));
  const ticketName = ticket.replace(/[^a-z0-9]/g, "_");
  expect(f.spawn("c2", ticketName).stdout).toBe("");
  expect(contextOf(f.start("lexer-1", ticketName).stdout)).toContain(`Your Kata issue is ${ticket}`);
  expect(await f.issues(ticketName)).toEqual([]);
});

test("a Codex child on a ticket may not close it, in its shell or over MCP, and one on a plan task may in its shell", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "lead-closes");
  const short = JSON.parse((await real.run(["create", "Ticket the lead closes", "--json"], f.root, undefined, f.env)).stdout).issue.short_id;
  const ticket = `codextest#${short}`, task = f.refOf("Count the files lead-closes");
  const bound = (agent: string, ref: string, call: string) => {
    const name = ref.replace(/[^a-z0-9]/g, "_");
    f.spawn(call, name);
    expect(contextOf(f.start(agent, name).stdout)).toContain(`Your Kata issue is ${ref}`);
  };
  bound("on-task", task, "c2");
  const plan = { tool_input: { plan: [{ step: `${ticket}: Fix the lexer`, status: "pending" }] }, tool_use_id: "exec-2" };
  f.run(E.planPre(plan)); f.run(E.planPost(plan));
  bound("on-ticket", ticket, "c1");
  const close = (agent: string, ref: string) => f.run(E.bashPre({ agent_id: agent, tool_input: { command: `kata close ${ref} --done --message 'Counted the files and checked the total by hand here.' --test true` } }));
  const denied = { permissionDecision: "deny", permissionDecisionReason: leadClosesLine(ticket) };
  for (const answer of [close("on-ticket", ticket), f.run(mcpCall("mcp__kata__kata_close", { ref: ticket, reason: "done", message: "x" }, { agent_id: "on-ticket" }))]) {
    expect(JSON.parse(answer.stdout || "{}").hookSpecificOutput).toMatchObject(denied);
  }
  expect(JSON.parse(await f.show(ticket)).issue.status).toBe("open");

  const own = close("on-task", task);
  expect(own.status).toBe(0);
  expect(own.stdout).not.toContain('"deny"');
});

test("KATA_CODEX_DELEGATES=off leaves a free-form spawn untracked, as before", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "off-real");
  f.env.KATA_CODEX_DELEGATES = "off";
  f.spawn("c1", "reader_off");
  expect(contextOf(f.start("off-1", "reader_off").stdout)).not.toContain("Your Kata issue");
  expect(await f.issues("reader_off")).toEqual([]);
});

test("a free-form spawn with no plan parent gets the item the core makes for a Kata task line", { timeout: 60000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-noparent");
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: "noparent-real", cwd: root });
  run(E.start());
  run(E.spawnPre({ tool_use_id: "c1", tool_input: { task_name: "reader_alone", message: "gAAAAA…" } }));
  const transcript = path.join(root, "rollout-noparent.jsonl");
  writeFileSync(transcript, `${rolloutLine("/root/reader_alone")}\n`);
  const context = contextOf(run(E.subStart({ agent_id: "alone-1", transcript_path: transcript })).stdout);
  expect(context).toContain("Your Kata issue is codextest#");
  const listed = (await real.run(["list", "--agent", "--all"], root, undefined, env)).stdout;
  expect(listed).toContain("title=reader_alone");
});

test("a spawn made while Kata cannot give the plan makes no item of its own", { timeout: 30000 }, () => {
  const f = planFixture("blind-lead");
  try {
    f.spawn("call-0", "reader_zero");
    expect(f.state().pending).toEqual([expect.objectContaining({ call: "/root/reader_zero", texts: ["Kata task: reader_zero"] })]);
    writeFileSync(path.join(f.root, "fail-show"), "");
    expect(f.spawn("call-b", "reader_blind").status).toBe(0);
    expect(f.state().pending.find((call: any) => call.call === "/root/reader_blind")).toMatchObject({ texts: [""] });
  } finally { f.close(); }
});

test("a second spawn of a free-form name while the first child holds the item gets no item and is told the lead tracks it", { timeout: 60000 }, async () => {
  const f = await freeSpawnLead(real, "dup-real");
  f.spawn("c1", "reader_dup");
  f.start("dup-1", "reader_dup");
  expect(f.spawn("c2", "reader_dup").stdout).toBe("");
  expect(contextOf(f.start("dup-2", "reader_dup").stdout)).toContain("you have no Kata issue");
  expect(await f.issues("reader_dup")).toHaveLength(1);
});

// Each hook is a process of its own: the list hooks read the reservation the spawn hook saved.
test("a saved spawn reservation refuses a list that closes its item, and a list that starts it writes nothing to it", { timeout: 30000 }, () => {
  const f = planFixture("reserved-list");
  try {
    const list = (status: string) => ({ tool_input: { plan: [{ step: "Count the files", status }, { step: "Write the docs", status: "pending" }] } });
    // A list the lead held before: a new item cannot be sent completed.
    expect(f.run(E.planPost(list("pending"))).status).toBe(0);
    f.spawn("c1", "demo_ab12");
    const refused = f.run(E.planPre(list("completed")));
    expect(JSON.parse(refused.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining('A subagent is being started on "Count the files" (demo#ab12).') });
    expect(f.run(E.planPre(list("in_progress"))).stdout).toBe("");
    const before = f.log().length;
    expect(f.run(E.planPost(list("in_progress"))).status).toBe(0);
    expect(f.log().slice(before).filter(line => /^(claim|meta set|meta unset) demo#ab12\b/.test(line))).toEqual([]);
  } finally { f.close(); }
});

test("a cut-off list is replayed against the saved reservation", { timeout: 60000 }, () => {
  const f = planFixture("reserved-replay");
  try {
    const list = (status: string) => ({ tool_input: { plan: [{ step: "Count the files", status }, { step: "Write the docs", status: "pending" }] } });
    expect(f.run(E.planPost(list("pending"))).status).toBe(0);
    f.spawn("c1", "demo_ab12");
    // The hook that starts the item is cut before it mirrors anything.
    writeFileSync(path.join(f.root, "slow-show"), "");
    hook(f.root, { ...f.env, KATA_CODEX_HOOK_BUDGET_MS: "3000" }, { ...E.planPost(list("in_progress")), session_id: "reserved-replay", cwd: f.root });
    rmSync(path.join(f.root, "slow-show"));
    const before = f.log().length;
    expect(f.run(E.prompt({ prompt: "Continue" })).status).toBe(0);
    expect(f.log().slice(before).filter(line => /^(claim|meta set|meta unset) demo#ab12\b/.test(line))).toEqual([]);
  } finally { f.close(); }
});

// Each hook is a process of its own, so what one skipped is read by a later one from the saved state.
test("a start skipped for a reservation is written by a later hook once the spawn is gone", { timeout: 60000 }, () => {
  const f = planFixture("skipped-start");
  try {
    const list = (status: string) => ({ tool_input: { plan: [{ step: "Count the files", status }, { step: "Write the docs", status: "pending" }] } });
    const starts = (from: number) => f.log().slice(from).filter(line => /^(claim demo#ab12|meta set demo#ab12 todo\.(status|session))\b/.test(line));
    expect(f.run(E.planPost(list("pending"))).status).toBe(0);
    f.spawn("c1", "demo_ab12");
    expect(f.run(E.planPost(list("in_progress"))).status).toBe(0);
    expect(starts(0)).toEqual([]);
    // Codex rejected the spawn: its reservation ages out, and the lead sends the same list again.
    const saved = f.state();
    writeFileSync(f.stateFile, JSON.stringify({ ...saved, pending: saved.pending.map((call: any) => ({ ...call, at: 0 })) }));
    const from = f.log().length;
    expect(f.run(E.planPost(list("in_progress"))).status).toBe(0);
    expect(starts(from)).not.toEqual([]);
  } finally { f.close(); }
});

test("a start skipped for a reservation is not written after its subagent handed the item back", { timeout: 60000 }, async () => {
  const session = "skipped-taken", f = await freeSpawnLead(real, session);
  const docs = `Write the docs ${session}`, ref = f.refOf(docs), name = ref.replace(/[^a-z0-9]/g, "_");
  const list = { tool_input: { plan: [{ step: `Count the files ${session}`, status: "pending" }, { step: docs, status: "in_progress" }] } };
  const item = async () => JSON.parse(await f.show(ref));
  f.spawn("c1", name);
  expect(f.run(E.planPost(list)).status).toBe(0);
  expect((await item()).issue.metadata["todo.status"]).not.toBe("in_progress");
  f.start("worker-1", name);
  f.run(E.childBashPre({ agent_id: "worker-1", tool_input: { command: "ls" } }));
  expect(f.run(E.subStop({ agent_id: "worker-1", last_assistant_message: "Stopped part way." })).status).toBe(0);
  expect(f.run(E.stop()).status).toBe(0);
  const back = await item();
  expect(back.labels.map((l: any) => l.label)).toContain("needs-review");
  expect(back.issue.metadata["todo.status"]).toBe("pending");
  expect(f.run(E.planPost(list)).status).toBe(0);
  expect((await item()).issue.metadata["todo.status"]).toBe("pending");
});
