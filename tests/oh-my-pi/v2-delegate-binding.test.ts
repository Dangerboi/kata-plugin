import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { eventually, later, MISSING_ID } from "../support/kata-fixture";
import { siblingThrottle } from "../support/kata-errors";
import { v2Fixture } from "./v2-fixture";
import { OMP_KEYS } from "../support/host-keys";
import { touches } from "./omp-host";

const exec = promisify(execFile);
const { binary, cwd, env, scratch, outside, kata, show, issue, host, down, message, ran, closeSessions, total, commentsOf, sessionParents, closesOf } = v2Fixture();
const boundTo = async (ref: string, title: string) => (await show(ref)).children.find((c: any) => c.title === title)?.metadata?.[OMP_KEYS.subagent];
const issueBoundTo = async (ref: string) => (await show(ref)).issue.metadata?.[OMP_KEYS.subagent];
const reportsOn = async (ref: string) => ((await show(ref)).comments ?? []).map((c: any) => c.body as string).filter((body: string) => body.startsWith("Report from subagent"));
const needsReview = async (ref: string) => (await show(ref)).labels.some((l: any) => l.label === "needs-review");

// Under KATA_DEFAULT_PROJECT the lead's plan carries its repo's label, and a delegate's own items take it too.
for (const [name, ticket, away] of [["a plan task", false, false], ["a ticket", true, false], ["a plan task, bound while Kata is away", false, true]] as const)
  test(`a delegate on ${name} labels its own items with the lead's repo`, async () => {
    process.env.KATA_DEFAULT_PROJECT = "v2test";
    const id = `label-${ticket}-${away}`, dir = `${scratch}/${id}/label-repo`;
    mkdirSync(dir, { recursive: true });
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/someone/label-repo.git"]]) await exec("git", args, { cwd: dir });
    const lead = host({ cwd: dir }); await lead.event("session_start");
    const ref = await lead.init(["Labelled step"]);
    const worked = ticket ? `v2test#${await issue("Labelled ticket")}` : `v2test#${(await show(ref)).children[0].short_id}`;
    const sessionFile = `${scratch}/${id}.jsonl`;
    await lead.event("tool_call", { toolName: "task", toolCallId: id, input: { task: `Finish ${worked}` } });
    await lead.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: id, index: 0 });
    await eventually(() => issueBoundTo(worked), id);
    let broken: boolean = away;
    const delegate = host({ cwd: dir, sessionFile, agent: { kind: "sub", id, parentId: lead.ctx.agent.id }, before: () => broken ? down() : undefined });
    await delegate.event("session_start");
    broken = false;
    expect((await delegate.call({ op: "init", items: ["Delegate sub-step"] })).isError).toBeUndefined();
    const step = (await show(worked)).children.find((c: any) => c.title === "Delegate sub-step");
    expect((await show(`v2test#${step.short_id}`)).labels.map((l: any) => l.label)).toContain("label-repo");
  });

test("a delegate resumed from a state saved without a label labels its items with the lead's repo", async () => {
  process.env.KATA_DEFAULT_PROJECT = "v2test";
  const id = "label-resumed", dir = `${scratch}/${id}/label-repo`;
  mkdirSync(dir, { recursive: true });
  for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/someone/label-repo.git"]]) await exec("git", args, { cwd: dir });
  const lead = host({ cwd: dir }); await lead.event("session_start");
  const ref = await lead.init(["Resumed step"]);
  const worked = `v2test#${(await show(ref)).children[0].short_id}`;
  const sessionFile = `${scratch}/${id}.jsonl`;
  const started = { id, status: "started", sessionFile, parentToolCallId: id, index: 0 };
  await lead.event("tool_call", { toolName: "task", toolCallId: id, input: { task: `Finish ${worked}` } });
  await lead.emit("task:subagent:lifecycle", started);
  await eventually(() => issueBoundTo(worked), id);
  await lead.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile });
  await lead.event("session_shutdown");
  const entries = JSON.parse(JSON.stringify(lead.entries));
  for (const { data } of entries) for (const record of [...data?.delegates ?? [], data?.record]) if (record) { delete record.parentLabel; delete record.binding?.label; }
  const resumed = host({ cwd: dir, sid: lead.sid, entries }); await resumed.event("session_start");
  await resumed.emit("task:subagent:lifecycle", started);
  await eventually(() => issueBoundTo(worked), id);
  const delegate = host({ cwd: dir, sessionFile, agent: { kind: "sub", id, parentId: resumed.ctx.agent.id } });
  await delegate.event("session_start");
  expect((await delegate.call({ op: "init", items: ["Resumed sub-step"] })).isError).toBeUndefined();
  const step = (await show(worked)).children.find((c: any) => c.title === "Resumed sub-step");
  expect((await show(`v2test#${step.short_id}`)).labels.map((l: any) => l.label)).toContain("label-repo");
});

test("batch delegates bind named plan tasks by spawn index without duplicates", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Build alpha", "Build beta"]);
  const tasks = (await show(ref)).children;
  await app.event("tool_call", { toolName: "task", toolCallId: "batch-binding", input: { tasks: [{ task: 'Finish "Build beta"' }, { task: 'Finish "Build alpha"' }] } });
  for (const [index, id] of ["batch-beta", "batch-alpha"].entries()) await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile: `${scratch}/${id}.jsonl`, parentToolCallId: "batch-binding", index });
  expect((await show(ref)).children.map((c: any) => c.metadata?.[OMP_KEYS.subagent]).sort()).toEqual(["batch-alpha", "batch-beta"]);
  const children = (await show(ref)).children;
  expect(children).toHaveLength(2);
  for (const [title, id] of [["Build alpha", "batch-alpha"], ["Build beta", "batch-beta"]]) {
    const child = children.find((c: any) => c.title === title);
    expect(child.short_id).toBe(tasks.find((c: any) => c.title === title).short_id);
    expect(child.metadata[OMP_KEYS.subagent]).toBe(id);
  }
});

test("a delegated plan task cannot be assigned to a second subagent", async () => {
  const app = host(); await app.event("session_start"); await app.init(["One worker only"]);
  const input = { task: 'Complete "One worker only"' };
  await app.event("tool_call", { toolName: "task", toolCallId: "first-worker", input });
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "second-worker", input })).toMatchObject({ block: true });
});

test("a task prompt naming a plan item by ref binds it though the text describes another item", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  const children0 = (await show(ref)).children;
  const target = children0.find((c: any) => c.title === "Implement widget"), other = children0.find((c: any) => c.title === "Write widget tests");
  await app.event("tool_call", { toolName: "task", toolCallId: "ref-wins", input: { name: "WriteTests", task: `Write the widget tests; the work is v2test#${target.short_id}.` } });
  await app.emit("task:subagent:lifecycle", { id: "ref-wins", status: "started", sessionFile: `${scratch}/ref-wins.jsonl`, parentToolCallId: "ref-wins", index: 0 });
  await eventually(() => issueBoundTo(`v2test#${target.short_id}`), "ref-wins");
  const children = (await show(ref)).children;
  expect(children).toHaveLength(2);
  expect(children.find((c: any) => c.short_id === target.short_id).metadata[OMP_KEYS.subagent]).toBe("ref-wins");
  expect(children.find((c: any) => c.short_id === other.short_id).metadata[OMP_KEYS.subagent]).toBeUndefined();
});

test("a task prompt naming a plan item by short id binds it without a new issue", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget"]);
  const named = (await show(ref)).children[0];
  await app.event("tool_call", { toolName: "task", toolCallId: "short-id", input: { task: `read issue ${named.short_id} and write the tests` } });
  await app.emit("task:subagent:lifecycle", { id: "short-id", status: "started", sessionFile: `${scratch}/short-id.jsonl`, parentToolCallId: "short-id", index: 0 });
  const children = (await show(ref)).children;
  expect(children).toHaveLength(1);
  expect(children[0].metadata[OMP_KEYS.subagent]).toBe("short-id");
});

test("a plan item another writer owns is never bound by a task naming it", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write foreign tests"]);
  const foreign = (await show(ref)).children.find((c: any) => c.title === "Write foreign tests");
  await kata(["claim", foreign.short_id, "--as", "someone-else", "--force", "--json"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "foreign", input: { task: `Work on v2test#${foreign.short_id}` } });
  await app.emit("task:subagent:lifecycle", { id: "foreign", status: "started", sessionFile: `${scratch}/foreign.jsonl`, parentToolCallId: "foreign", index: 0 });
  const after = (await show(`v2test#${foreign.short_id}`)).issue;
  expect(after.owner).toBe("someone-else");
  expect(after.metadata[OMP_KEYS.subagent]).toBeUndefined();
});

for (const planned of [true, false]) test(`a task prompt naming a ticket outside the plan binds it${planned ? "" : " in a session with no plan"} and creates no issue`, async () => {
  const app = host(); await app.event("session_start");
  const parent = planned ? await app.init(["Implement widget"]) : undefined;
  const ticket = await issue("Existing work");
  await app.event("tool_call", { toolName: "task", toolCallId: `ticket-${planned}`, input: { name: "Anything", task: `Finish v2test#${ticket}: make the change and close it.` } });
  await app.emit("task:subagent:lifecycle", { id: `ticket-${planned}`, status: "started", sessionFile: `${scratch}/ticket-${planned}.jsonl`, parentToolCallId: `ticket-${planned}`, index: 0 });
  await eventually(() => issueBoundTo(`v2test#${ticket}`), `ticket-${planned}`);
  const bound = (await show(`v2test#${ticket}`)).issue;
  expect(bound.metadata[OMP_KEYS.subagent]).toBe(`ticket-${planned}`);
  expect(bound.owner).toBe("v2-builder");
  const owned = await sessionParents(app.sid);
  expect(owned.filter((i: any) => i.title.startsWith("Subagent"))).toHaveLength(0);
  if (parent) expect((await show(parent)).children).toHaveLength(1);
  else expect(owned.filter((i: any) => i.short_id !== ticket)).toHaveLength(0);
});

test("a task prompt naming several tickets or plan items is blocked", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write gadget docs"]);
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  const plan = (await show(ref)).children.map((c: any) => `v2test#${c.short_id}`);
  const blocked = async (text: string, id: string) => expect(await app.event("tool_call", { toolName: "task", toolCallId: id, input: { task: text } })).toMatchObject({ block: true, reason: expect.stringMatching(/one ticket per task/i) });
  await blocked(`Do v2test#${a} and v2test#${b}`, "two-tickets");
  await blocked(`Do v2test#${a} then ${plan[0]}`, "ticket-and-item");
  await blocked(`Do ${plan[0]} and ${plan[1]}`, "two-items");
  await blocked('Do "Implement widget" and "Write gadget docs"', "two-titles");
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "one-ticket", input: { task: `Do v2test#${a} only` } })).toBeUndefined();
});

test("a task prompt working one quoted plan item and citing a ticket is allowed; unmarked refs stay blocked with advice", async () => {
  const app = host(); await app.event("session_start");
  await app.init(["Implement widget", "Write gadget docs"]);
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "one-plus-context", input: { task: `Do "Implement widget". Background only: v2test#${a}.` } })).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "marked", input: { task: `task: v2test#${a}; see v2test#${b}` } })).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "unmarked", input: { task: `Do v2test#${a} and v2test#${b}` } })).toMatchObject({ block: true, reason: expect.stringMatching(/"task: <ref>"/) });
});

test("a task prompt naming an unusable ticket is blocked", async () => {
  const app = host(); await app.event("session_start"); await app.init(["Implement widget"]);
  const blocked = async (text: string, id: string) => expect(await app.event("tool_call", { toolName: "task", toolCallId: id, input: { task: text } })).toMatchObject({ block: true });
  await blocked(`task: v2test#${MISSING_ID}`, "unresolvable");
  const closed = await issue("Closed work"); await kata(["close", closed, "--done", "--message", message, "--test", "closed-fixture", "--json"]);
  await blocked(`Do v2test#${closed} now`, "closed");
  const foreign = await issue("Foreign work"); await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  await blocked(`Do v2test#${foreign} now`, "foreign");
});

test("a task prompt naming a ticket while Kata is unusable is not blocked", async () => {
  let broken = false;
  const app = host({ before: () => broken ? down() : undefined }); await app.event("session_start"); await app.init(["Implement widget"]);
  const named = await issue("Named while Kata is down");
  broken = true;
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "kata-down", input: { task: `Do v2test#${named} now` } })).toBeUndefined();
});

test("a file anchor is plain text in a task prompt; a missing ref is context unless marked as the task", async () => {
  const app = host(); await app.event("session_start"); await app.init(["Implement widget"]);
  const spawn = (text: string, id: string) => app.event("tool_call", { toolName: "task", toolCallId: id, input: { task: text } });
  expect(await spawn("Fix the link in README.md#tasks", "one-anchor")).toBeUndefined();
  expect(await spawn("Fix README.md#tasks and CHANGELOG.md#added", "two-anchors")).toBeUndefined();
  expect(await spawn("See ghostproject#zzzz for background", "unregistered-project")).toBeUndefined();
  expect(await spawn(`Do v2test#${MISSING_ID} and README.md#tasks`, "registered-missing")).toBeUndefined();
  expect(await spawn(`task: v2test#${MISSING_ID}\nFix README.md#tasks`, "registered-missing-marked")).toMatchObject({ block: true });
});

test("a local plan survives extension recreation through session entries", async () => {
  const app = host({ cwd: outside, before: down }); await app.event("session_start");
  expect((await app.call({ op: "init", items: ["Durable local first", "Durable local second"] })).isError).toBeUndefined();
  const entries = JSON.parse(JSON.stringify(app.entries));
  const promptOf = async (a: ReturnType<typeof host>) => {
    const result = await a.event("before_agent_start", { systemPrompt: ["base"] });
    return [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n");
  };
  const resumed = host({ cwd: outside, before: down, sid: app.sid, entries }); await resumed.event("session_start");
  const prompt = await promptOf(resumed);
  expect(prompt).toContain("Durable local first");
  expect(prompt).toContain("Durable local second");
  const other = host({ cwd: outside, before: down, entries }); await other.event("session_start");
  expect(await promptOf(other)).not.toContain("Durable local first");
});

test("queued close survives extension recreation and retries only after its deadline", async () => {
  const app = host({ before: (a: string[]) => a[0] === "close" ? siblingThrottle() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Durable queued close"]);
  const task = `v2test#${(await show(parent)).children[0].short_id}`;
  // Drop asks the mirror to close the still-open task, so the throttle queues a task close with a deadline.
  expect((await app.call({ op: "drop", task: "Durable queued close" })).isError).toBeUndefined();
  const entries = JSON.parse(JSON.stringify(app.entries));
  expect((await show(task)).issue.status).toBe("open");
  const resumed = host({ sid: app.sid, entries }); await resumed.event("session_start");
  // The view queues behind the restart's bind and drain, so no close sent before the deadline is missed here.
  await resumed.call({ op: "view" });
  expect(resumed.calls.some(a => a[0] === "close" && a.includes(task))).toBe(false);
  // Past the deadline, wait for the retried close to land while the clock still counts the deadline as passed.
  await later(async () => { const restarted = host({ sid: app.sid, entries }); await restarted.event("session_start"); await restarted.call({ op: "view" }); await eventually(async () => (await show(task)).issue.status, "closed"); });
  expect((await show(task)).issue.status).toBe("closed");
  expect(await closesOf(task)).toHaveLength(1);
});

// The 2026-10-19 eval: omp sent todo init and the tests delegation in one batch.
const evalPlan = ["Implement word_count and top_words in textstats", "Write unittest suite covering word_count, top_words, and empty input", "Run the suite with python3 -m unittest", "Commit the work"];
test("a delegation spawned in the same batch as todo init binds its plan task", async () => {
  const app = host(); await app.event("session_start");
  const hook = app.event("tool_call", { toolName: "task", toolCallId: "eval-batch", input: { context: "Add word_count and top_words to textstats.",
    tasks: [{ name: "WriteTests", agent: "task", task: `Do "${evalPlan[1]}" in tests/ per the contract above` }] } });
  const ref = await app.init(evalPlan);
  await hook;
  await app.emit("task:subagent:lifecycle", { id: "WriteTests", agent: "task", status: "started", sessionFile: `${scratch}/eval-batch.jsonl`, parentToolCallId: "eval-batch", index: 0 });
  expect(await boundTo(ref, evalPlan[1])).toEqual("WriteTests");
  let children = (await show(ref)).children;
  expect(children).toHaveLength(4);
  expect(children.find((c: any) => c.title === evalPlan[1]).metadata[OMP_KEYS.subagent]).toBe("WriteTests");
  expect(children.find((c: any) => c.title === evalPlan[0]).metadata[OMP_KEYS.subagent]).toBeUndefined();
  // The delegated task never occupies the lead's slot: the lead finishes its own task and starts the next one itself.
  expect((await app.done(evalPlan[0])).isError).toBeUndefined();
  expect((await app.call({ op: "start", task: evalPlan[2] })).isError).toBeUndefined();
  children = (await show(ref)).children;
  expect(children.find((c: any) => c.title === evalPlan[2]).metadata["todo.status"]).toBe("in_progress");
  expect(children.find((c: any) => c.title === evalPlan[1]).metadata[OMP_KEYS.subagent]).toBe("WriteTests");
});

test("an unrelated delegation never takes the lead's active task and creates nothing", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "probe", input: { agent: "scout", task: "Reply with exactly: SUBAGENT-OK" } });
  const sessionFile = `${scratch}/probe-agent.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "probe-agent", status: "started", sessionFile, parentToolCallId: "probe", index: 0 });
  expect((await show(ref)).children.find((c: any) => c.title === "Implement widget").metadata?.["todo.status"]).toEqual("in_progress");
  let children = (await show(ref)).children;
  expect(children).toHaveLength(2);
  expect(children.some((c: any) => c.metadata?.[OMP_KEYS.subagent])).toBe(false);
  expect(children.find((c: any) => c.title === "Implement widget").metadata["todo.status"]).toBe("in_progress");
  const settled = app.calls.length;
  await app.emit("task:subagent:lifecycle", { id: "probe-agent", status: "completed", sessionFile });
  expect(app.calls.slice(settled).some(a => ["comment", "label", "notify", "create"].includes(a[0]))).toBe(false);
  children = (await show(ref)).children;
  expect(children).toHaveLength(2);
  for (const child of children) expect((await show(`v2test#${child.short_id}`)).labels.some((l: any) => l.label === "needs-review")).toBe(false);
  expect((await show(ref)).labels.some((l: any) => l.label === "needs-review")).toBe(false);
  expect((await kata(["inbox", "--for", "v2-builder", "--json"])).requests.some((r: any) => [ref, ...children.map((c: any) => `v2test#${c.short_id}`)].includes(r.ref))).toBe(false);
  // Only the plan's own items keep the automatic parent open.
  expect((await app.done("Implement widget")).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("open");
  expect((await app.done("Write widget tests")).isError).toBeUndefined();
  // The automatic parent closes when the turn settles, not on the lead's native done.
  await app.event("session_stop");
  await eventually(async () => (await show(ref)).issue.status, "closed");
});

test("an untracked scout's run is recorded as a report comment on the plan parent, with no issue of its own", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "survey", input: { tasks: [{ name: "Survey", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const sessionFile = `${scratch}/survey.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "started", sessionFile, parentToolCallId: "survey", index: 0 });
  await app.emit("task:subagent:event", { id: "Survey", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Top level: core, docs, plugins." }] } } });
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "completed", sessionFile });
  expect((await reportsOn(ref)).length).toEqual(1);
  expect(await reportsOn(ref)).toEqual(["Report from subagent Survey:\n\nTop level: core, docs, plugins."]);
  expect((await show(ref)).children.map((c: any) => c.title)).toEqual(["Implement gadget"]);
});

test("the lead's next todo result names the finding of a scout that settled, once; a view carries it and uses it up", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget", "Write gadget docs"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "survey-finding", input: { tasks: [{ name: "Survey", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const sessionFile = `${scratch}/survey-finding.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "started", sessionFile, parentToolCallId: "survey-finding", index: 0 });
  await app.emit("task:subagent:event", { id: "Survey", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Top level: core, docs, plugins." }] } } });
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "completed", sessionFile });
  expect((await reportsOn(ref)).length).toEqual(1);
  const report = ((await show(ref)).comments as any[]).find(c => c.body.startsWith("Report from subagent"));
  const textOf = (result: any) => result.content.map((c: any) => c.text).join("\n");
  const line = `Kata: Survey reported on ${ref}; its finding is ${ref}:${report.handle.replace("c:", "")}`;
  // The report is in Kata before the settle has read back its handle: the finding is known once that read answered.
  await eventually(async () => textOf(await app.call({ op: "view" })).split("\n").includes(line), true);
  expect(textOf(await app.call({ op: "view" }))).not.toContain("its finding is");
  expect(textOf(await app.call({ op: "start", task: "Implement gadget" }))).not.toContain("its finding is");
  expect(textOf(await app.call({ op: "start", task: "Write gadget docs" }))).not.toContain("its finding is");
});

test("the lead's next todo result says a scout whose task named nothing ran untracked and which item it resembles, once; a view carries it and uses it up", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget", "Write gadget docs"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "survey-untracked", input: { tasks: [{ name: "Survey", agent: "scout", task: "Please write the docs for gadget usage, nothing else." }] } });
  const sessionFile = `${scratch}/survey-untracked.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "started", sessionFile, parentToolCallId: "survey-untracked", index: 0 });
  await app.emit("task:subagent:event", { id: "Survey", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Docs outlined." }] } } });
  await app.emit("task:subagent:lifecycle", { id: "Survey", agent: "scout", status: "completed", sessionFile });
  expect((await reportsOn(ref)).length).toEqual(1);
  const textOf = (result: any) => result.content.map((c: any) => c.text).join("\n");
  const told = textOf(await app.call({ op: "view" })).split("\n").filter((line: string) => line.includes("ran untracked"));
  expect(told).toEqual([expect.stringMatching(/^Kata: subagent Survey ran untracked\b.*"Write gadget docs" \(\S+#\w+\)/)]);
  expect(textOf(await app.call({ op: "view" }))).not.toContain("ran untracked");
  expect(textOf(await app.call({ op: "start", task: "Write gadget docs" }))).not.toContain("ran untracked");
});

test("a cancelled subagent lifecycle ends its delegate as aborted, like a cancelled job", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget"]);
  const target = (await show(ref)).children[0], key = `v2test#${target.short_id}`;
  await app.event("tool_call", { toolName: "task", toolCallId: "cancelled", input: { name: "Widget", task: `Implement the widget; the work is ${key}.` } });
  const sessionFile = `${scratch}/cancelled.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "cancelled", status: "started", sessionFile, parentToolCallId: "cancelled", index: 0 });
  expect(await issueBoundTo(key)).toEqual("cancelled");
  expect((await show(key)).issue.metadata[OMP_KEYS.subagent]).toBe("cancelled");
  await app.emit("task:subagent:lifecycle", { id: "cancelled", status: "cancelled", sessionFile });
  expect(await issueBoundTo(key)).toEqual(undefined);
  // The delegate never ran a tool, so its assignment is rolled back.
  expect((await show(key)).issue.metadata[OMP_KEYS.subagent]).toBeUndefined();
});

// A delegate of an unrelated spawn: the lead's plan has no item for it.
async function untrackedDelegate(id: string, options: any = {}) {
  const lead = host(); await lead.event("session_start");
  const ref = await lead.init(["Implement widget", "Write widget tests"]);
  const sessionFile = `${scratch}/${id}.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id, agent: "scout", status: "started", sessionFile, description: "Survey the repository layout" });
  const worker = host({ sessionFile, agent: { kind: "sub", id, parentId: lead.ctx.agent.id }, ...options });
  return { lead, ref, worker };
}

test("an untracked delegate's todo is omp's own: it keeps its list and makes no Kata calls", async () => {
  const { worker } = await untrackedDelegate("untracked-native");
  const result = await worker.call({ op: "init", list: [{ phase: "Scout", items: ["Read the tree"] }] });
  expect(result.isError).toBeUndefined();
  expect(worker.list()).toEqual([{ name: "Scout", tasks: [{ content: "Read the tree", status: "in_progress" }] }]);
  expect(worker.calls.some(a => ["create", "meta", "claim", "close", "comment"].includes(a[0]))).toBe(false);
});

test("another lead's spawn keeps a running untracked delegate's identity", async () => {
  const { worker } = await untrackedDelegate("untracked-survives");
  const other = host(); await other.event("session_start"); await other.init(["Unrelated plan"]);
  await other.emit("task:subagent:lifecycle", { id: "other-child", agent: "scout", status: "started", sessionFile: `${scratch}/other-child.jsonl`, description: "Unrelated work" });
  await worker.event("session_start");
  const prompt = ((await worker.event("before_agent_start", { systemPrompt: ["base"] }))?.systemPrompt ?? []).join("\n");
  expect(prompt).toContain("you have no Kata issue");
});

test("an untracked delegate's system prompt has the note, not an issue binding", async () => {
  const { worker } = await untrackedDelegate("untracked-prompt");
  process.env.KATA_REF = "v2test#inherited"; // a tern-kata Pane hands the lead's ref to its subagents
  await worker.event("session_start");
  const prompt = (await worker.event("before_agent_start", { systemPrompt: ["base"] })).systemPrompt.join("\n");
  expect(prompt).toContain("<kata_binding>");
  expect(prompt).toContain("you have no Kata issue");
  expect(prompt).toContain("inherited KATA_REF");
  expect(prompt).not.toContain("Your Kata issue is");
  expect(prompt).not.toContain("close '");
});

test("a spawn in a session with no plan creates nothing", async () => {
  const app = host(); await app.event("session_start");
  const before = await total();
  await app.event("tool_call", { toolName: "task", toolCallId: "no-plan", input: { agent: "scout", task: "Survey the repository layout" } });
  await app.emit("task:subagent:lifecycle", { id: "no-plan", status: "started", sessionFile: `${scratch}/no-plan.jsonl`, parentToolCallId: "no-plan", index: 0 });
  expect(await sessionParents(app.sid)).toEqual([]);
  expect(await total()).toBe(before);
});

test("while the plan is local, a delegate matching a local item is not untracked", async () => {
  const lead = host({ cwd: outside, before: down }); await lead.event("session_start");
  expect((await lead.call({ op: "init", items: ["Draft the local notes", "Review the local notes"] })).isError).toBeUndefined();
  const sessionFile = `${scratch}/local-match.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "local-match", status: "started", sessionFile, description: "Draft the local notes" });
  const worker = host({ cwd: outside, sessionFile, agent: { kind: "sub", id: "local-match", parentId: lead.ctx.agent.id } });
  const prompt = ((await worker.event("before_agent_start", { systemPrompt: ["base"] }))?.systemPrompt ?? []).join("\n");
  expect(prompt).not.toContain("you have no Kata issue");
  expect((await worker.call({ op: "view" })).isError).toBeUndefined();
});

test("a finished delegate that leaves its plan task open hands it back for review", async () => {
  process.env.KATA_TEAMMATE = "lead-mate";
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "handback", input: { name: "WriteTests", task: 'Complete "Write widget tests"' } });
  const sessionFile = `${scratch}/handback.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "handback", status: "started", sessionFile, parentToolCallId: "handback", index: 0 });
  expect(await boundTo(ref, "Write widget tests")).toEqual("handback");
  const task = (await show(ref)).children.find((c: any) => c.title === "Write widget tests");
  expect(task.metadata[OMP_KEYS.subagent]).toBe("handback");
  expect((await app.call({ op: "done", task: "Write widget tests" })).isError).toBe(true);
  await ran(app, "handback", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "handback", status: "completed", sessionFile });
  await eventually(async () => needsReview(`v2test#${(await show(ref)).children.find((c: any) => c.title === "Write widget tests").short_id}`), true);
  const settled = await show(`v2test#${task.short_id}`);
  expect(settled.labels.some((l: any) => l.label === "needs-review")).toBe(true);
  expect(settled.issue.metadata.teammate).toBe("lead-mate");
  expect(settled.issue.metadata["todo.status"]).toBe("pending");
  expect((await kata(["inbox", "--for", "v2-builder/lead-mate", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(true);
  expect((await app.done("Write widget tests")).isError).toBeUndefined();
  const closed = await show(`v2test#${task.short_id}`);
  expect(closed.issue.status).toBe("closed");
  expect(closed.labels.some((l: any) => l.label === "needs-review")).toBe(false);
});

test("a delegate whose batch context says to leave the Kata issue open is handed back with its comment alone", async () => {
  process.env.KATA_TEAMMATE = "lead-mate";
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "quiet-back", input: { tasks: [{ name: "WriteTests", task: 'Complete "Write widget tests"' }], context: "I close the issues myself: leave the Kata issue open." } });
  const sessionFile = `${scratch}/quiet-back.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "quiet-back", status: "started", sessionFile, parentToolCallId: "quiet-back", index: 0 });
  expect(await boundTo(ref, "Write widget tests")).toEqual("quiet-back");
  await ran(app, "quiet-back", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "quiet-back", status: "completed", sessionFile });
  expect(await boundTo(ref, "Write widget tests")).toEqual(undefined);
  const task = (await show(ref)).children.find((c: any) => c.title === "Write widget tests");
  expect(task.metadata.teammate).toBe("lead-mate");
  expect(await needsReview(`v2test#${task.short_id}`)).toBe(false);
  expect(task.metadata["work.attention"]).not.toBe("needs-human");
  expect((await kata(["inbox", "--for", "v2-builder/lead-mate", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(false);
});

test("a delegate whose batch context names a comment handle is told to answer it with a typed reply", async () => {
  process.env.KATA_TEAMMATE = "lead-mate";
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  const brief = async (id: string, context: string) => {
    await app.event("tool_call", { toolName: "task", toolCallId: id, input: { tasks: [{ name: "WriteTests", task: 'Complete "Write widget tests"' }], context } });
    const sessionFile = `${scratch}/${id}.jsonl`;
    await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: id, index: 0 });
    expect(await boundTo(ref, "Write widget tests")).toEqual(id);
    const worker = host({ sessionFile, agent: { kind: "sub", id, parentId: app.ctx.agent.id } });
    await worker.event("session_start");
    return ((await worker.event("before_agent_start", { systemPrompt: ["base"] }))?.systemPrompt ?? []).join("\n");
  };
  expect(await brief("ctx-handle", "Check comment kata-plugin#xvfk:52q392 first.")).toContain("--confirm|--refute <handle>");
});

test("a delegate whose assignment failed is handed back when it exits, and the automatic parent closes", async () => {
  process.env.KATA_TEAMMATE = "lead-mate";
  const app = host({ before: (args: string[]) => touches(args, OMP_KEYS.subagent) ? { code: 1, stdout: "", stderr: "delegation service permission denied" } : undefined });
  await app.event("session_start");
  const ref = await app.init(["Delegated plan task", "Lead step"]);
  const sessionFile = `${scratch}/binding-failed.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "binding-failed", status: "started", sessionFile, description: "Delegated plan task" });
  await app.emit("task:subagent:lifecycle", { id: "binding-failed", status: "completed", sessionFile });
  await eventually(async () => needsReview(`v2test#${(await show(ref)).children.find((c: any) => c.title === "Delegated plan task").short_id}`), true);
  const task = (await show(ref)).children.find((c: any) => c.title === "Delegated plan task");
  const settled = await show(`v2test#${task.short_id}`);
  expect(settled.labels.some((l: any) => l.label === "needs-review")).toBe(true);
  expect(settled.issue.metadata.teammate).toBe("lead-mate");
  expect((await kata(["inbox", "--for", "v2-builder/lead-mate", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(true);
  expect((await app.done("Delegated plan task")).isError).toBeUndefined();
  expect((await app.done("Lead step")).isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(ref)).issue.status, "closed");
});

// The rewritten close runs where the lead's pair is exported, as it does in the lead's process; `midCall` runs once, while the delegate's
// close event is in flight.
async function delegateStepCloseSessions(name: string, midCall?: (delegate: ReturnType<typeof host>) => void) {
  const lead = host({ sid: `${name}-lead`, transcript: true });
  await lead.event("session_start");
  const ref = await lead.init([`Delegated ${name} task`, `Lead ${name} step`]);
  const sessionFile = `${scratch}/delegate-${name}.jsonl`, id = `${name}.Delegate`;
  writeFileSync(sessionFile, `{"type":"session","version":3,"id":"${name}-delegate"}\n`);
  await lead.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, description: `Delegated ${name} task` });
  const assigned = (await show(ref)).children.find((c: any) => c.metadata?.[OMP_KEYS.subagent] === id);
  const delegate: ReturnType<typeof host> = host({ sessionFile, agent: { kind: "sub", id, parentId: lead.ctx.agent.id }, transcript: true });
  await delegate.event("session_start");
  expect((await delegate.call({ op: "init", items: [`Delegate ${name} step`] })).isError).toBeUndefined();
  const step = (await show(`v2test#${assigned.short_id}`)).children.find((c: any) => c.title === `Delegate ${name} step`);
  midCall?.(delegate);
  const rewritten = await delegate.event("tool_call", { toolName: "bash", input: { command: `kata close v2test#${step.short_id} --done --message '${message}' --test '${name} fixture'` } });
  const leadEnv = { ...env, KATA_TRANSCRIPT_AGENT: "omp", KATA_TRANSCRIPT_SESSION_ID: `${name}-lead`, KATA_CLOSE_TRANSCRIPT_ENABLED: "true" };
  await exec("/bin/sh", ["-c", rewritten.input.command.replace(/^(env [^\n]*? )?kata /, (_: string, prefix?: string) => `${prefix ?? ""}'${binary}' `)], { env: leadEnv, cwd });
  expect((await show(`v2test#${step.short_id}`)).issue.status).toBe("closed");
  return await closeSessions(step.short_id);
}

test("a delegate's bash call is pinned from the session's folder: omp's bash input has no cwd or workdir to read", async () => {
  const lead = host({ sid: "folder-lead" });
  await lead.event("session_start");
  await lead.init(["Delegated folder task"]);
  const sessionFile = `${scratch}/delegate-folder.jsonl`, id = "folder.Delegate";
  writeFileSync(sessionFile, `{"type":"session","version":3,"id":"folder-delegate"}\n`);
  await lead.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, description: "Delegated folder task" });
  const delegate = host({ sessionFile, agent: { kind: "sub", id, parentId: lead.ctx.agent.id } });
  await delegate.event("session_start");
  const other = `${scratch}/other-project`;
  mkdirSync(other);
  writeFileSync(`${other}/.kata.toml`, 'version = 1\n[project]\nname = "elsewhere"\n');
  const routed = async (input: object) => (await delegate.event("tool_call", { toolName: "bash", input: { command: "kata list", ...input } })).input.command as string;
  for (const input of [{}, { cwd: other }, { workdir: other }]) expect(await routed(input), JSON.stringify(input)).toContain("--project 'v2test'");
});

test("an assigned delegate's shell close of its own step records the delegate's session, not the lead's", async () => {
  expect(await delegateStepCloseSessions("transcript")).toEqual(["transcript-delegate"]);
});

test("a delegate's shell close keeps the delegate's session when another identity reaches its handlers mid-call", async () => {
  // omp's advisor runs as its own sub identity inside the session it advises.
  const advisor = (delegate: ReturnType<typeof host>) => { void delegate.event("tool_call", { toolName: "read", input: { path: "README.md" } }, { ...delegate.ctx, agent: { kind: "sub", id: "Advisor" } }); };
  expect(await delegateStepCloseSessions("swap", advisor)).toEqual(["swap-delegate"]);
});

test("delegate teammates differ across sessions that reuse an agent name", async () => {
  const teammates: string[] = [];
  for (const n of [1, 2]) {
    const app = host(); await app.event("session_start"); const ref = await app.init([`Reused agent name ${n}`]);
    await app.emit("task:subagent:lifecycle", { id: "WriteTests", status: "started", sessionFile: `${scratch}/reused-name-${n}.jsonl`, description: `Reused agent name ${n}` });
    teammates.push((await show(ref)).children.find((c: any) => c.metadata?.[OMP_KEYS.subagent] === "WriteTests").metadata.teammate);
  }
  expect(teammates[0]).not.toBe(teammates[1]);
});

test("adopting an explicit parent retires an empty automatic parent", async () => {
  const app = host({ before: (args: string[]) => args[0] === "create" && args.includes("--parent") ? { code: 1, stdout: "", stderr: "child create refused" } : undefined });
  await app.event("session_start");
  const auto = await app.init(["Never created"]);
  expect(auto).toMatch(/^v2test#/);
  const explicit = await issue(); await kata(["claim", explicit, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${explicit}` }, isError: false, details: { exitCode: 0 } });
  // The hook waits only a bounded time for the adoption, so a slow runner finishes it after the event returns.
  await eventually(async () => (await show(auto)).issue.status, "closed");
  const retired = await show(auto);
  expect(retired.issue.status).toBe("closed");
  expect(retired.issue.closed_reason).toBe("superseded");
  expect((await show(explicit)).children ?? []).toHaveLength(0);
});

test("a claim made before the plan has a task replaces the parent the plugin made for a subagent's run", async () => {
  const lead = host(); await lead.event("session_start");
  await lead.event("tool_call", { toolName: "task", toolCallId: "explore", input: { tasks: [{ name: "Explore", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const sessionFile = `${scratch}/explore.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "Explore", agent: "scout", status: "started", sessionFile, parentToolCallId: "explore", index: 0 });
  await lead.emit("task:subagent:event", { id: "Explore", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Top level: core, docs." }] } } });
  await lead.emit("task:subagent:lifecycle", { id: "Explore", agent: "scout", status: "completed", sessionFile });
  expect((await sessionParents(lead.sid)).length).toEqual(1);
  const explicit = await issue(); await kata(["claim", explicit, "--json"]);
  await lead.event("tool_result", { toolName: "bash", input: { command: `kata claim ${explicit}` }, isError: false, details: { exitCode: 0 } });
  const init = await lead.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await eventually(async () => (await show(explicit)).children?.map((c: any) => c.title), ["Write parser"]);
});

test("a handed-back plan task can be delegated again", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget", "Write gadget tests"]);
  for (const [n, state] of [[1, "completed"], [2, "started"]] as const) {
    const id = `regadget-${n}`, sessionFile = `${scratch}/${id}.jsonl`;
    expect(await app.event("tool_call", { toolName: "task", toolCallId: id, input: { name: "WriteTests", task: 'Complete "Write gadget tests"' } })).toBeUndefined();
    await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: id, index: 0 });
    expect(await boundTo(ref, "Write gadget tests")).toEqual(id);
    if (state === "completed") await app.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile });
  }
  const children = (await show(ref)).children;
  expect(children).toHaveLength(2);
  expect(children.find((c: any) => c.title === "Write gadget tests").metadata[OMP_KEYS.subagent]).toBe("regadget-2");
});

test("after a hand-back, the lead closes its own active task and the handed-back one stays open", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Write widget tests", "Implement widget"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "bare-done", input: { task: 'Complete "Write widget tests"' } });
  const sessionFile = `${scratch}/bare-done.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "bare-done", status: "started", sessionFile, parentToolCallId: "bare-done", index: 0 });
  expect(await boundTo(ref, "Write widget tests")).toEqual("bare-done");
  expect((await app.call({ op: "start", task: "Implement widget" })).isError).toBeUndefined();
  await ran(app, "bare-done", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "bare-done", status: "completed", sessionFile });
  expect((await app.done("Implement widget")).isError).toBeUndefined();
  const children = (await show(ref)).children;
  expect(children.find((c: any) => c.title === "Implement widget").status).toBe("closed");
  expect(children.find((c: any) => c.title === "Write widget tests").status).toBe("open");
});

test("a task call that never spawns releases its plan task", async () => {
  const app = host(); await app.event("session_start"); await app.init(["Write gizmo tests"]);
  const input = { task: 'Complete "Write gizmo tests"' };
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "denied", input })).toBeUndefined();
  await app.event("tool_result", { toolName: "task", toolCallId: "denied", isError: true, input });
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "retry", input })).toBeUndefined();
});

test("a task call another extension refuses after its check releases its plan task", async () => {
  const app = host(); await app.event("session_start"); await app.init(["Write blocked tests"]);
  const input = { task: 'Complete "Write blocked tests"' };
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "refused", input })).toBeUndefined();
  // omp emits no `tool_result` for a call a later `tool_call` handler blocked, only the end of its execution.
  await app.event("tool_execution_end", { toolName: "task", toolCallId: "refused", isError: true, result: { content: [{ type: "text", text: "Blocked." }] } });
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "retry", input })).toBeUndefined();
});

const spawnCall = (app: ReturnType<typeof host>, id: string, title: string) => app.event("tool_call", { toolName: "task", toolCallId: id, input: { task: `Complete "${title}"` } });
// omp emits no `tool_result` for a call a `tool_call` handler blocked, only the end of its execution.
const refusedSpawn = (app: ReturnType<typeof host>, id: string) => app.event("tool_execution_end", { toolName: "task", toolCallId: id, isError: true, result: { content: [{ type: "text", text: "Blocked." }] } });

test("a mixed task call keeps what its background spawns reserved past the end of its execution", async () => {
  let running: any[] = [];
  const app = host({ snapshot: () => ({ running, recent: [] }) }); await app.event("session_start"); await app.init(["Write mixed tests"]);
  const input = { task: 'Complete "Write mixed tests"' }, details = { async: { state: "running", jobId: "mixed-job", type: "task" }, progress: [{ id: "mixed-job" }] };
  running = [{ id: "mixed-job", agentId: "mixed-job", type: "task", status: "running" }];
  await spawnCall(app, "mixed", "Write mixed tests");
  await app.event("tool_result", { toolName: "task", toolCallId: "mixed", isError: true, input, content: [], details });
  await app.event("tool_execution_end", { toolName: "task", toolCallId: "mixed", isError: true, result: { content: [], details } });
  expect(await spawnCall(app, "mixed-again", "Write mixed tests")).toMatchObject({ block: true, reason: expect.stringMatching(/already delegated/) });
});

test("the lead's done, drop and rm of a reserved item are refused", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's own step", "Reserved for omp"]);
  await spawnCall(app, "reserving", "Reserved for omp");
  for (const op of ["done", "drop", "rm"]) {
    const refused = await app.call({ op, task: "Reserved for omp" });
    expect(refused.isError, op).toBe(true);
    expect(refused.content[0]!.text, op).toContain('A subagent is being started on "Reserved for omp"');
  }
  expect((await show(ref)).children.find((c: any) => c.title === "Reserved for omp").status).toBe("open");
});

test("a start skipped for a reservation is written once the spawn has failed", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's first step", "Started for a spawn"]);
  const status = async () => (await show(ref)).children.find((c: any) => c.title === "Started for a spawn").metadata["todo.status"];
  await spawnCall(app, "refused-later", "Started for a spawn");
  expect((await app.call({ op: "start", task: "Started for a spawn" })).isError).toBeUndefined();
  expect(await status()).not.toBe("in_progress");
  await refusedSpawn(app, "refused-later");
  // A second spawn takes the item up before the next list: the start stays owed until that one fails too.
  await spawnCall(app, "refused-again", "Started for a spawn");
  await app.call({ op: "append", phase: "Later", items: ["Noted meanwhile"] });
  expect(await status()).not.toBe("in_progress");
  await refusedSpawn(app, "refused-again");
  await app.call({ op: "append", phase: "Later", items: ["Noted after"] });
  expect(await status()).toBe("in_progress");
});

test("a start skipped for a reservation is not written after its subagent worked the item and handed it back", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's first step", "Handed back"]);
  const item = async () => (await show(ref)).children.find((c: any) => c.title === "Handed back");
  const labels = async () => (await show(`v2test#${(await item()).short_id}`)).labels.map((l: any) => l.label);
  await spawnCall(app, "back", "Handed back");
  await app.call({ op: "start", task: "Handed back" });
  const sessionFile = `${scratch}/back.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "back", status: "started", sessionFile, parentToolCallId: "back", index: 0 });
  await eventually(() => boundTo(ref, "Handed back"), "back");
  await ran(app, "back", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "back", status: "failed", sessionFile });
  await app.event("session_stop", { messages: [] });
  await eventually(async () => (await labels()).includes("needs-review"), true);
  await app.call({ op: "append", phase: "Later", items: ["Noted meanwhile"] });
  expect((await item()).metadata["todo.status"]).toBe("pending");
  // That hand-back says nothing of a start skipped after it: with a new spawn gone before its subagent, the start is written.
  await app.call({ op: "start", task: "Lead's first step" });
  await spawnCall(app, "back-again", "Handed back");
  await app.call({ op: "start", task: "Handed back" });
  await refusedSpawn(app, "back-again");
  await app.call({ op: "append", phase: "Later", items: ["Noted after"] });
  expect((await item()).metadata["todo.status"]).toBe("in_progress");
});

test("a start skipped for a reservation is still written after a /tree past a move of the plan", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's first step", "Moved while skipped"]);
  await spawnCall(app, "moving", "Moved while skipped");
  await app.call({ op: "start", task: "Moved while skipped" });
  const skipped = structuredClone(app.entries), target = "v2skipmoved";
  await kata(["projects", "create", target, "--json"]);
  await kata(["move", ref, target, "--json"]);
  const moved = `${target}#${ref.split("#")[1]}`;
  await app.call({ op: "append", phase: "Later", items: ["Noted after the move"] });
  app.entries.splice(0, app.entries.length, ...skipped);
  await app.event("session_tree");
  await refusedSpawn(app, "moving");
  await app.call({ op: "append", phase: "Later", items: ["Noted after the tree"] });
  expect((await show(moved)).children.find((c: any) => c.title === "Moved while skipped").metadata["todo.status"]).toBe("in_progress");
});

test("the pass after a reserved item's subagent started says nothing of the start it skipped", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's first step", "Taken by its subagent"]);
  await spawnCall(app, "taking", "Taken by its subagent");
  await app.call({ op: "start", task: "Taken by its subagent" });
  await app.emit("task:subagent:lifecycle", { id: "taking", status: "started", sessionFile: `${scratch}/taking.jsonl`, parentToolCallId: "taking", index: 0 });
  await eventually(() => boundTo(ref, "Taken by its subagent"), "taking");
  const after = await app.call({ op: "append", phase: "Later", items: ["Noted meanwhile"] });
  expect(after.isError).toBeUndefined();
  expect(after.content.map((c: any) => c.text).join("\n")).not.toMatch(/Kata: .*(could not|delegated|being started)/);
});

test("a person's edit that leaves out a reserved item does not mark it left out", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Lead's first step", "Edited away"]);
  await spawnCall(app, "edited", "Edited away");
  const list = app.list();
  list[0]!.tasks = list[0]!.tasks.filter((t: any) => t.content !== "Edited away");
  await app.edit(list);
  expect((await show(ref)).children.find((c: any) => c.title === "Edited away").metadata["todo.left_out"]).toBeUndefined();
});

// The lead's plan task a task call named, bound to a delegate whose start is reported after the call returned.
async function lateStart(app: ReturnType<typeof host>, ref: string, id: string, expected: string | undefined) {
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile: `${scratch}/${id}.jsonl`, parentToolCallId: id, index: 0 });
  if (expected !== undefined) await eventually(() => boundTo(ref, "Write sprocket tests"), expected);
  return boundTo(ref, "Write sprocket tests");
}

test("a synchronous task call that settled without a start leaves no assignment for a later start", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["Write sprocket tests"]);
  const input = { task: 'Complete "Write sprocket tests"' };
  await app.event("tool_call", { toolName: "task", toolCallId: "sync-gone", input });
  await app.event("tool_result", { toolName: "task", toolCallId: "sync-gone", isError: false, input, details: { results: [] } });
  expect(await lateStart(app, ref, "sync-gone", undefined)).toBeUndefined();
});

test("a background task call keeps its assignment for a late start until its jobs stop running", async () => {
  let running: any[] = [];
  const app = host({ snapshot: () => ({ running, recent: [] }) }); await app.event("session_start"); const ref = await app.init(["Write sprocket tests", "Write sprocket docs"]);
  const input = { task: 'Complete "Write sprocket tests"' };
  const details = { async: { state: "running", jobId: "job-1", type: "task" }, progress: [{ id: "late-1" }] };
  running = [{ id: "job-1", agentId: "late-1", type: "task", status: "running" }];
  await app.event("tool_call", { toolName: "task", toolCallId: "late-1", input });
  await app.event("tool_result", { toolName: "task", toolCallId: "late-1", isError: false, input, details });
  expect(await lateStart(app, ref, "late-1", "late-1")).toBe("late-1");

  const second = { task: 'Complete "Write sprocket docs"' };
  await app.event("tool_call", { toolName: "task", toolCallId: "late-2", input: second });
  running = [{ id: "job-2", agentId: "late-2", type: "task", status: "running" }];
  await app.event("tool_result", { toolName: "task", toolCallId: "late-2", isError: false, input: second, details: { async: { jobId: "job-2" }, progress: [{ id: "late-2" }] } });
  running = [];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } }); // any event reads the snapshot
  await app.emit("task:subagent:lifecycle", { id: "late-2", status: "started", sessionFile: `${scratch}/late-2.jsonl`, parentToolCallId: "late-2", index: 0 });
  expect((await show(ref)).children.find((c: any) => c.title === "Write sprocket docs").metadata[OMP_KEYS.subagent]).toBeUndefined();
});

// omp reports every later turn of the same agent (a revival, its answer to a message) as `started` again, with the same
// id and session file.
const assistantText = (id: string, text: string) => ({ id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } } });

test("a later turn of a delegate that closed its plan task posts its report neither on that task nor on the plan parent", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement widget", "Write widget tests"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "wake-bound", input: { name: "WriteTests", task: 'Complete "Write widget tests"' } });
  const lifecycle = { id: "wake-bound", sessionFile: `${scratch}/wake-bound.jsonl`, parentToolCallId: "wake-bound", index: 0 };
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  expect(await boundTo(ref, "Write widget tests")).toEqual("wake-bound");
  // The assignment's last write: a close before it would fail the assignment.
  expect((await show(ref)).children.find((c: any) => c.title === "Write widget tests").metadata["work.attention"]).toEqual("ok");
  const task = (await show(ref)).children.find((c: any) => c.title === "Write widget tests"), taskRef = `v2test#${task.short_id}`;
  await kata(["close", taskRef, "--done", "--message", message, "--test", "wake fixture", "--teammate", task.metadata.teammate, "--json"]);
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  await app.event("session_stop");
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  await app.emit("task:subagent:event", assistantText("wake-bound", "The tests also cover empty input."));
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  const children = (await show(ref)).children;
  expect(await reportsOn(ref)).toEqual([]);
  expect((await commentsOf(taskRef)).includes("Report from subagent wake-bound (after a follow-up):\n\nThe tests also cover empty input.")).toBe(false);
  expect(children.find((c: any) => c.short_id === task.short_id).status).toBe("closed");
});

test("a later turn of an untracked delegate adds its report to the plan parent its first run used", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "wake-scout", input: { tasks: [{ name: "Scout", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const lifecycle = { id: "Scout", agent: "scout", sessionFile: `${scratch}/wake-scout.jsonl`, parentToolCallId: "wake-scout", index: 0 };
  for (const [round, text] of ["Top level: core, docs, plugins.", "Also scripts and tests."].entries()) {
    await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
    await app.emit("task:subagent:event", assistantText("Scout", text));
    await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
    expect((await reportsOn(ref)).length).toEqual(round + 1);
  }
  expect(await reportsOn(ref)).toEqual(["Report from subagent Scout:\n\nTop level: core, docs, plugins.", "Report from subagent Scout (after a follow-up):\n\nAlso scripts and tests."]);
  expect((await show(ref)).children.map((c: any) => c.title)).toEqual(["Implement gadget"]);
});

test("a background task call keeps the ticket its spawn named reserved after its result, and its late start binds it", async () => {
  let running: any[] = [];
  const app = host({ snapshot: () => ({ running, recent: [] }) }); await app.event("session_start"); await app.init(["Implement widget"]);
  const ticket = await issue("Late ticket"), input = { task: `Finish v2test#${ticket}: make the change and close it.` };
  running = [{ id: "late-ticket", agentId: "late-ticket", type: "task", status: "running" }];
  await app.event("tool_call", { toolName: "task", toolCallId: "late-ticket", input });
  await app.event("tool_result", { toolName: "task", toolCallId: "late-ticket", isError: false, input, details: { async: { state: "running", jobId: "late-ticket", type: "task" }, progress: [{ id: "late-ticket" }] } });
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "late-ticket-again", input })).toMatchObject({ block: true, reason: expect.stringMatching(/already delegated.*"Kata task: <title>"/) });
  await app.emit("task:subagent:lifecycle", { id: "late-ticket", status: "started", sessionFile: `${scratch}/late-ticket.jsonl`, parentToolCallId: "late-ticket", index: 0 });
  await eventually(() => issueBoundTo(`v2test#${ticket}`), "late-ticket");
  expect((await show(`v2test#${ticket}`)).issue.metadata[OMP_KEYS.subagent]).toBe("late-ticket");
});

test("a plan task a delegate holds still blocks the next phase's new task, and the delegate's close frees the dependants", async () => {
  const app = host(); await app.event("session_start");
  await app.call({ op: "init", list: [{ phase: "A", items: ["Delegated blocker"] }, { phase: "B", items: ["Held dependant"] }] });
  const [parent] = await sessionParents(app.sid);
  const blocker = (await show(parent.qualified_id)).children.find((c: any) => c.title === "Delegated blocker");
  const ref = `v2test#${blocker.short_id}`;
  await app.event("tool_call", { toolName: "task", toolCallId: "blocker-spawn", input: { name: "Worker", task: 'Complete "Delegated blocker"' } });
  const sessionFile = `${scratch}/blocker-spawn.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "blocker-spawn", status: "started", sessionFile, parentToolCallId: "blocker-spawn", index: 0 });
  expect(await issueBoundTo(ref)).toEqual("blocker-spawn");
  expect((await app.call({ op: "append", phase: "B", items: ["Late dependant"] })).isError).toBeUndefined();
  const late = (await show(parent.qualified_id)).children.find((c: any) => c.title === "Late dependant");
  expect(late.blocked_by.map((b: any) => b.qualified_id)).toEqual([ref]);
  const ready = async () => (await kata(["ready", "--limit", "0", "--json"])).issues.map((i: any) => i.title) as string[];
  expect(await ready()).not.toContain("Late dependant");
  await kata(["close", ref, "--done", "--message", message, "--test", "delegate verification", "--json"]);
  expect(await ready()).toEqual(expect.arrayContaining(["Held dependant", "Late dependant"]));
});
