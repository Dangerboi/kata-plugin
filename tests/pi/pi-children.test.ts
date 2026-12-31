import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { daemonWhoami, eventually, fakeAgentsview, finishes, later } from "../support/kata-fixture";
import { daemonUnavailable, internalFailure, siblingThrottle } from "../support/kata-errors";
import { LIMITS } from "../../plugins/pi/core/limits";
import { leadClosesLine } from "../../plugins/pi/core/delegate-text";
import { kataMcp } from "../support/mcp-fixture";
import { launchesPi } from "../../plugins/pi/src/kata";
import { piFixture } from "./pi-fixture";
import { OMP_KEYS, PI_KEYS } from "../support/host-keys";
// Child sessions: binding to a plan task or ticket, naming, reports, hand-back, models, throttled closes and automatic parents.
const fixture = piFixture();
const { cwd, home, outside, nativeKey, globalRegistry, run, kata, show, issue, closesOf, sessionParents, deleteIssue, host, asChild, evidence, message, unique } = fixture;
const mcp = kataMcp(fixture);

async function childOf(options: any = {}) {
  asChild();
  const child = await host(options); await child.event("session_start", { reason: "startup" });
  return child;
}
// A lead with no pi-subagents installed: the registration lookup finds nothing in a scratch pi folder.
const scratchAgentDir = mkdtempSync(path.join(os.tmpdir(), "pi-agent-"));
let agentDirBefore: string | undefined;
beforeAll(() => { agentDirBefore = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = scratchAgentDir; });
afterAll(() => { if (agentDirBefore === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = agentDirBefore; });
const SUBAGENT_ENV = ["KATA_HOME", "KATA_TEAMMATE", "KATA_INBOX_USER", "KATA_PI_PARENT", "KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_REF", "PI_SUBAGENT_EXTENSION_BINDINGS", "PI_SUBAGENT_RUNNER_PID", "PI_CODING_AGENT_DIR"];
async function keepingEnv(run: () => Promise<void>) {
  const saved = Object.fromEntries(SUBAGENT_ENV.map(key => [key, process.env[key]]));
  // A shared child's Kata calls run through execKata, which has the process environment only, not the fake host's.
  process.env.KATA_HOME = home;
  try { await run(); }
  finally { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}
const snapshot = () => Object.fromEntries(SUBAGENT_ENV.map(key => [key, process.env[key]]));
function leaveChild() { for (const key of ["KATA_TEAMMATE", "KATA_INBOX_USER", "KATA_PI_PARENT"]) delete process.env[key]; }

for (const nativeOrder of ["native-first", "plugin-first"] as const) test(`a pi child's prompt carries no Kata contract or lead inbox from Kata's own adapter with ${nativeOrder}`, async () => {
  const leadAddress = process.env.KATA_INBOX_USER = `pi-builder/lead-${unique()}`;
  // The lead follows its session inbox live: shut it down, or its follower outlives the test file.
  let shutdown: (() => Promise<unknown>) | undefined;
  try {
    globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
    const parent = await host({ nativeOrder, cwd: realpathSync(cwd) }); await parent.event("session_start", { reason: "startup" });
    shutdown = () => parent.event("session_shutdown", { reason: "quit" });
    await parent.init(["Delegated native work"]);
    await kata(["notify", await issue("lead inbox request"), "--to", leadAddress, "--message", "lead-only-request", "--json"]);
    asChild();
    globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
    const child = await host({ nativeOrder, cwd: realpathSync(cwd) }); await child.event("session_start", { reason: "startup" });
    const forced = "Base prompt";
    const prompt: any = { prompt: "Complete Delegated native work", systemPromptOptions: { sections: {}, forceSystemPrompt: forced } };
    await child.event("before_agent_start", prompt);
    const { sections, forceSystemPrompt } = prompt.systemPromptOptions;
    expect(sections.kata_binding).toContain(delegateRecord(child).ref);
    if (nativeOrder === "native-first") {
      expect(sections.kata_contract).toBeUndefined();
      expect(forceSystemPrompt).not.toContain("<kata_contract>");
      expect(JSON.stringify(sections.kata_inbox ?? "")).not.toContain("lead-only-request");
      expect(forceSystemPrompt).not.toContain("<kata_inbox>");
    } else {
      // Kata's adapter runs after the plugin's handler and writes what it writes: the documented limit.
      expect(sections.kata_contract).toBeDefined();
    }
  } finally { await shutdown?.(); }
});

test("pi child named binding owns its issue and closes with its teammate", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Delegated pi work", "Remaining lead work"]);
  const marker = JSON.parse(process.env.KATA_PI_PARENT!);
  process.env.KATA_REF = ref; // Stale inherited lead routing must be removed.
  const child = await childOf();
  expect(process.env.KATA_REF).toBeUndefined();
  const prompt: any = { prompt: "Complete Delegated pi work", systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  const record = delegateRecord(child);
  expect(record.teammate).not.toBe(marker.teammate);
  expect(prompt.systemPromptOptions.sections.kata_contract).toBeUndefined();
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain(record.ref);
  expect((await show(record.ref)).issue.metadata.teammate).toBe(record.teammate);
  const command = { command: `kata close '${record.ref}' --done --message '${message}' --test 'pi child regression' --teammate wrong` };
  await child.event("tool_call", {toolName:"bash", input:command});
  expect(command.command).toContain(`--teammate '${record.teammate}'`);
  expect(command.command).not.toContain("--teammate wrong");
  expect((await child.event("tool_call", {toolName:"bash", input:{command:"kata --as other list"}})).block).toBe(true);
  const unchanged = (await show(ref)).issue.metadata["work.attention"];
  await kata(["close", record.ref, "--done", "--message", message, "--test", "pi child regression", "--teammate", record.teammate, "--json"]);
  await child.event("session_shutdown", {reason:"quit"});
  expect((await show(record.ref)).issue.status).toBe("closed");
  expect((await show(ref)).issue.metadata["work.attention"]).toBe(unchanged);
  leaveChild();
  expect((await parent.call({op:"done", task:"Remaining lead work", message, evidence})).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("closed");
  expect(await closesOf(ref)).toHaveLength(1);
});

test("a pi child that leaves its issue open without a comment gets its last assistant text posted as its report, under its task's name", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Reported pi work"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Reported pi work", systemPromptOptions: { sections: {} } });
  const record = delegateRecord(child);
  expect(record.name).toBe("reported-pi-work");
  expect(record.teammate).toMatch(/^reported-pi-work-[0-9a-f]{6}$/);
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  child.entries.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Half done: the parser is written, its tests are not." }] } });
  // A run that failed on a provider error ends on an assistant message without text.
  child.entries.push({ type: "message", message: { role: "assistant", content: [], stopReason: "error" } });
  await child.event("session_shutdown", { reason: "quit" });
  const comments = (await show(record.ref)).comments.map((c: any) => [c.teammate, c.body]);
  expect(comments).toContainEqual([record.teammate, "Report from subagent reported-pi-work (it left no comment of its own):\n\nHalf done: the parser is written, its tests are not."]);
  expect(comments).toContainEqual([record.teammate, "Subagent reported-pi-work ended without closing its Kata issue. Review the work and supply evidence before closing."]);
});

for (const named of ["session", "none"]) test(`a pi child is named by ${named === "session" ? "its --name over its task" : "the end of its session id when it matched nothing"}`, async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Named pi work"]);
  const child = await childOf(named === "session" ? { sessionName: "Slug Writer" } : { sid: "01a1bfd7-4b80-77d7-9ce3-18e7ceff1c15" });
  const prompt = { prompt: named === "session" ? "Complete Named pi work" : "Survey the unrelated build system", systemPromptOptions: { sections: {} as any } };
  await child.event("before_agent_start", prompt);
  const record = delegateRecord(child);
  const name = named === "session" ? "Slug Writer" : "pi-ff1c15";
  expect(record.name).toBe(name);
  expect(record.teammate).toMatch(new RegExp(`^${name.toLowerCase().replace(" ", "-")}-[0-9a-f]{6}$`));
  expect(prompt.systemPromptOptions.sections.kata_binding).toStartWith(`You are subagent ${name}.`);
});

test("startup-spawned child establishes the lead session parent without lead work writes", async () => {
  const parent=await host(); await parent.event("session_start",{reason:"startup"});
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBeUndefined();
  const child=await childOf();
  await child.event("before_agent_start",{prompt:"Independent startup child",systemPromptOptions:{sections:{}}});
  const record=delegateRecord(child);
  expect(record.state).toBe("untracked");
  const parentRef = (await sessionParents("pi", parent.sid, true))[0].qualified_id;
  const lead=(await show(parentRef)).issue;
  expect(lead.metadata[PI_KEYS.session]).toBe(parent.sid);
  expect(lead.metadata["work.attention"]).toBeUndefined();
  expect(child.calls.filter(a=>a[0]==="meta" && a[2]===parentRef && a[3]?.startsWith("work."))).toEqual([]);
  leaveChild();
  expect(await parent.init(["Follow startup child"])).toBe(parentRef);
  expect((await show(parentRef)).children).toHaveLength(1);
});

test("retaining main KATA_REF preserves explicit binding precedence", async () => {
  const first = await issue("Pinned Pi explicit parent");
  const second = await issue("Different Pi requested parent");
  process.env.KATA_REF=first;
  const app=await host(); await app.event("session_start",{reason:"startup"});
  expect(process.env.KATA_REF).toBe(first);
  const result=await app.call({op:"init",ref:second,items:["Remain with explicit binding"]});
  expect(result.isError).toBe(true); expect(result.details.kata.parent).toBe(`pitest#${first}`);
  expect((await show(first)).children ?? []).toHaveLength(0);
  expect((await show(second)).children ?? []).toHaveLength(0);
});

test("saved child resumes its teammate, binding and sub-plan without inherited environment", async () => {
  const parent=await host(); await parent.event("session_start",{reason:"startup"}); await parent.init(["Saved delegate work"]);
  const child=await childOf();
  await child.event("before_agent_start",{prompt:"Saved delegate work",systemPromptOptions:{sections:{}}});
  const record=delegateRecord(child);
  await child.call({ op: "init", items: ["Sketch the resume cases"] });
  leaveChild();
  const resumed=await host({sid:child.sid,entries:JSON.parse(JSON.stringify(child.entries))});
  await resumed.event("session_start",{reason:"resume"});
  const event:any={prompt:"Continue saved work",systemPromptOptions:{sections:{}}};
  await resumed.event("before_agent_start",event);
  expect(event.systemPromptOptions.sections.kata_binding).toContain(record.ref);
  expect(event.systemPromptOptions.sections.kata_binding).toContain(`Your Kata inbox is pi-builder/${record.teammate};`);
  expect(process.env.KATA_TEAMMATE).toBe(record.teammate);
  expect(process.env.KATA_INBOX_USER).toBe(`pi-builder/${record.teammate}`);
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBe(record.ref);
  expect(resumed.calls.some(a=>a[0]==="create")).toBe(false);
  expect(event.systemPromptOptions.sections.kata_todo).toContain("Sketch the resume cases");
});

function delegateRecord(child: any) { return child.entries.filter((e: any) => e.customType === "io.kata.pi.delegate").at(-1)?.data; }
test("a pi main session leaves a plan task held by an omp delegate alone", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Remaining lead work", "Held by omp delegate"]);
  const held = (await show(ref)).children.find((c: any) => c.title === "Held by omp delegate");
  await kata(["meta", "set", held.short_id, OMP_KEYS.subagent, "omp-worker", "--json"]);
  await kata(["meta", "set", held.short_id, "teammate", "omp-worker-abc123", "--json"]);
  const started = await parent.call({ op: "start", task: "Held by omp delegate" });
  expect(started.isError).toBe(true);
  expect(JSON.stringify(started)).toContain("belongs to a delegate");
  const after = (await show(`pitest#${held.short_id}`)).issue;
  expect(after.metadata["todo.status"]).not.toBe("in_progress");
});

test("an untracked child leaves the lead's marker for the children it starts, and a grandchild gets its own teammate", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Run python3 -m unittest"]);
  const lead = JSON.parse(process.env.KATA_PI_PARENT!);
  const untracked = await childOf();
  await untracked.event("before_agent_start", { prompt: "Unrelated chores nobody planned", systemPromptOptions: { sections: {} } });
  expect(delegateRecord(untracked).state).toBe("untracked");
  expect(JSON.parse(process.env.KATA_PI_PARENT!)).toMatchObject({ sessionId: lead.sessionId, ref: lead.ref });
  const teammate = process.env.KATA_TEAMMATE;
  expect(teammate).toBeTruthy();
  // The child's marker is the one the untracked child's start left in the environment, not an argument: that is what links them.
  const grandchild = await childOf();
  await grandchild.event("before_agent_start", { prompt: "Unrelated chores nobody planned", systemPromptOptions: { sections: {} } });
  expect(process.env.KATA_TEAMMATE).not.toBe(teammate);
});

test("a child started by a custom-message run joins the plan task its message names", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Delegated custom-run work"]);
  const child = await childOf();
  const event: any = { messageType: "custom", message: { role: "custom", customType: "note", content: [{ type: "text", text: "Complete Delegated custom-run work" }], display: false, timestamp: 0 }, systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", event);
  const record = delegateRecord(child);
  expect(record.ref).toContain(ref.split("#")[0]);
  expect((await show(ref)).children.some((c: any) => c.title === "Delegated custom-run work" && c.metadata[PI_KEYS.subagent] !== undefined)).toBe(true);
  expect(event.systemPromptOptions.sections.kata_binding).toContain(record.ref);
});

test("a child started from a stale parent ref works its plan task in the project the parent moved to", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Investigate an independent question"]);
  expect(ref).toMatch(/^pitest#/);
  await kata(["projects", "create", "pimoved", "--json"]);
  await kata(["move", ref, "pimoved", "--json"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Investigate an independent question", systemPromptOptions: { sections: {} } });
  const record = delegateRecord(child);
  expect(record.ref).toMatch(/^pimoved#/);
  expect((await show(ref)).children.map((c: any) => c.short_id)).toContain(record.ref.split("#")[1]);
});

test("a child that never runs a tool leaves no issue and restores its plan task", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Implement idle fixture", "Write idle fixture tests"]);
  const bound = await childOf();
  await bound.event("before_agent_start", { prompt: "Write idle fixture tests", systemPromptOptions: { sections: {} } });
  await bound.event("session_shutdown");
  const task = (await show(ref)).children.find((c: any) => c.title === "Write idle fixture tests");
  expect(task.status).toBe("open");
  expect(task.metadata[PI_KEYS.subagent]).toBeUndefined();
  expect(task.metadata.teammate).toBe("pi");
  expect(task.metadata["todo.status"]).toBe("pending");
  expect(task.metadata["work.attention"]).toBeUndefined();
  expect(((await show(`pitest#${task.short_id}`)).labels ?? []).map((l: { label: string }) => l.label)).toEqual(["kata-plan"]);
});

test("a child that matches no plan task or ticket is untracked: no issue, the untracked context, its kata calls rewritten with its teammate", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Implement probe fixture"]);
  const probe = await childOf();
  const prompt: any = { prompt: "Reply with exactly: SUBAGENT-OK", systemPromptOptions: { sections: {} } };
  await probe.event("before_agent_start", prompt);
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain("you have no Kata issue");
  const rewritten = await probe.event("tool_call", { toolName: "bash", input: { command: "kata list" } });
  expect(rewritten?.block).toBeUndefined();
  expect(probe.calls.some(a => a[0] === "create")).toBe(false);
  const todo = await probe.call({ op: "view" });
  expect(todo.isError).toBe(true);
  expect(todo.content[0].text).toContain("no Kata issue");
  await probe.event("session_shutdown");
  expect((await show(ref)).children.map((c: any) => c.title)).toEqual(["Implement probe fixture"]);
  expect((await show(ref)).children.some((c: any) => c.metadata?.[PI_KEYS.subagent])).toBe(false);
});

async function endWithReport(child: any, text: string) {
  child.entries.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
}
const reportsOn = async (ref: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.body.startsWith("Report from subagent")).map((c: any) => [c.teammate, c.body]);

test("a child naming two plan items gets its report on each, closes neither, and leaves no report on the parent", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Build the left widget", "Build the right widget"]);
  const child = await childOf();
  const prompt: any = { prompt: 'Do "Build the left widget" and "Build the right widget"', systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain("you have no Kata issue");
  const record = delegateRecord(child);
  await endWithReport(child, "Both widgets are sketched; neither is tested.");
  const tasks = (await show(ref)).children;
  expect(tasks.map((c: any) => c.status)).toEqual(["open", "open"]);
  for (const task of tasks) expect((await reportsOn(`pitest#${task.short_id}`)).map(([teammate, body]: string[]) => [teammate, body.endsWith("Both widgets are sketched; neither is tested.")])).toEqual([[record.teammate, true]]);
  expect(await reportsOn(ref)).toEqual([]);
});

test("a child refused a plan task another delegate holds leaves its report as a comment on that task alone", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Held conflict task"]);
  const held = (await show(ref)).children[0];
  await kata(["meta", "set", held.short_id, OMP_KEYS.subagent, "omp-worker", "--json"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Held conflict task", systemPromptOptions: { sections: {} } });
  const record = delegateRecord(child);
  await endWithReport(child, "I could not take the held task.");
  expect(await reportsOn(ref)).toEqual([]);
  expect((await reportsOn(`pitest#${held.short_id}`)).map(([teammate, body]: string[]) => [teammate, body.includes("already taken"), body.endsWith("I could not take the held task.")])).toEqual([[record.teammate, true, true]]);
  expect((await show(`pitest#${held.short_id}`)).issue.metadata[OMP_KEYS.subagent]).toBe("omp-worker");
});

test("a launch blocked or aborted before it ran frees its item for a retry", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Blocked launch task"]);
  const launch = (toolCallId: string) => parent.event("tool_call", { toolName: "subagent", toolCallId, input: { agent: "worker", task: 'Do "Blocked launch task"' } });
  expect((await launch("first"))?.block).toBeUndefined();
  expect((await launch("second"))?.reason).toContain("already delegated");
  // Another extension blocked the first: its execution ends with no `tool_result`.
  await parent.event("tool_execution_end", { toolName: "subagent", toolCallId: "first", isError: true });
  expect((await launch("third"))?.block).toBeUndefined();
});

test("a lead with no plan gets an automatic parent for its untracked child's report, which holds it as a comment and closes as wontfix when the lead ends", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  await endWithReport(child, "The build system is plain make.");
  const [made] = await sessionParents("pi", parent.sid, true);
  expect((await show(made.qualified_id)).children ?? []).toEqual([]);
  expect((await reportsOn(made.qualified_id)).map(([, body]: string[]) => body.endsWith("The build system is plain make."))).toEqual([true]);
  expect((await show(made.qualified_id)).issue.metadata.teammate).toBeUndefined();
  await parent.event("session_shutdown", { reason: "quit" });
  expect((await show(made.qualified_id)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
});

test("a child that worked but left its plan task open hands it back for review", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Write handback fixture tests"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Write handback fixture tests", systemPromptOptions: { sections: {} } });
  await child.event("tool_call", { toolName: "bash", input: { command: "ls" } });
  await child.event("session_shutdown");
  leaveChild();
  const task = (await show(ref)).children.find((c: any) => c.title === "Write handback fixture tests");
  const view = await show(`pitest#${task.short_id}`);
  expect(view.labels.some((l: any) => l.label === "needs-review")).toBe(true);
  expect(view.issue.metadata.teammate).toBe("pi");
  expect(view.issue.metadata["todo.status"]).toBe("pending");
  expect((await kata(["inbox", "--for", "pi-builder/pi", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(true);
  expect((await parent.call({ op: "done", task: "Write handback fixture tests", message, evidence })).isError).toBeUndefined();
  const closed = await show(`pitest#${task.short_id}`);
  expect(closed.issue.status).toBe("closed");
  expect(closed.labels.some((l: any) => l.label === "needs-review")).toBe(false);
});

test("a child's hand-back notice goes to the lead's session inbox, which its marker carries, and the lead's plan marks the task", async () => {
  process.env.KATA_INBOX_USER = "pi-builder/lead";
  let shutdown: (() => Promise<unknown>) | undefined;
  try {
    const parent = await host(); await parent.event("session_start", { reason: "startup" });
    shutdown = () => parent.event("session_shutdown", { reason: "quit" });
    const ref = await parent.init(["Write inbox handback tests"]);
    expect(JSON.parse(process.env.KATA_PI_PARENT!).inbox).toBe("pi-builder/lead");
    const child = await childOf();
    delete process.env.KATA_INBOX_USER;
    await child.event("before_agent_start", { prompt: "Write inbox handback tests", systemPromptOptions: { sections: {} } });
    await child.event("tool_call", { toolName: "bash", input: { command: "ls" } });
    await child.event("session_shutdown");
    leaveChild();
    const task = (await show(ref)).children.find((c: any) => c.title === "Write inbox handback tests");
    expect((await kata(["inbox", "--for", "pi-builder/lead", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(true);
    expect((await kata(["inbox", "--for", "pi-builder", "--json"])).requests.some((r: any) => r.ref.endsWith(task.short_id))).toBe(false);
    const view = await parent.call({ op: "view" });
    expect(JSON.stringify(view)).toMatch(/Write inbox handback tests.*handed back by [^:]+: review its report/);
  } finally { delete process.env.KATA_INBOX_USER; await shutdown?.(); }
});

test("a child's closed plan task stays closed and returns to the lead, released from pi's key and omp's, while a third host's delegate keeps its key", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Write shared hold tests"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Write shared hold tests", systemPromptOptions: { sections: {} } });
  await child.event("tool_call", { toolName: "bash", input: { command: "ls" } });
  const task = (await show(ref)).children.find((c: any) => c.title === "Write shared hold tests"), taskRef = `pitest#${task.short_id}`;
  await kata(["meta", "set", taskRef, OMP_KEYS.subagent, "omp-worker", "--json"]);
  await kata(["meta", "set", taskRef, "claude-code.subagent_id", "cc-agent", "--json"]);
  await kata(["close", taskRef, "--done", "--message", message, "--evidence", evidence[0], "--teammate", delegateRecord(child).teammate, "--json"]);
  await child.event("session_shutdown");
  leaveChild();
  const view = await show(taskRef), metadata = view.issue.metadata;
  expect(view.issue.status).toBe("closed");
  expect(view.labels.some((l: any) => l.label === "needs-review")).toBe(false);
  expect(metadata[PI_KEYS.archive]).toBe(`pi:${child.sid}`);
  expect(metadata[PI_KEYS.subagent]).toBeUndefined();
  expect(metadata[OMP_KEYS.subagent]).toBeUndefined();
  expect(metadata["claude-code.subagent_id"]).toBe("cc-agent");
  expect(metadata.teammate).toBe("pi");
  expect(metadata["todo.status"]).toBe("completed");
});

test("children run on the parent's model and thinking level unless given their own", async () => {
  const zai = { provider: "zai", id: "glm-5.3" };
  const parent = await host({ model: zai, thinking: "high" }); await parent.event("session_start", { reason: "startup" });
  await parent.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(JSON.parse(process.env.KATA_PI_PARENT!)).toMatchObject({ provider: "zai", model: "glm-5.3", thinking: "high" });
  const registry = { find: (provider: string, id: string) => provider === "zai" && id === "glm-5.3" ? zai : undefined };
  const child = await childOf({ model: { provider: "openai-codex", id: "gpt-6" }, modelRegistry: registry });
  expect(child.models).toEqual([zai]);
  expect(child.thinking).toEqual(["high"]);
  leaveChild();
  const argv = process.argv; process.argv = [...argv, "--model", "openai-codex/gpt-6"];
  try {
    process.env.KATA_PI_PARENT = JSON.stringify({ pid: process.pid, sessionId: parent.sid, workspace: cwd, teammate: "", provider: "zai", model: "glm-5.3" });
    const flagged = await childOf({ modelRegistry: registry });
    expect(flagged.models).toEqual([]);
    // A flag after `--` is part of the prompt.
    process.argv = [...argv, "--", "--model"];
    process.env.KATA_PI_PARENT = JSON.stringify({ pid: process.pid, sessionId: parent.sid, workspace: cwd, teammate: "", provider: "zai", model: "glm-5.3" });
    expect((await childOf({ modelRegistry: registry })).models).toEqual([zai]);
  } finally { process.argv = argv; }
});

test("the lead creates its parent only for commands that launch pi", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.event("tool_call", { toolName: "bash", input: { command: "find . -name '*.py'" } });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(app.calls.some(a => a[0] === "create")).toBe(false);
  await app.event("tool_call", { toolName: "bash", input: { command: "nohup env KATA_TEAMMATE=testwriter pi -p --no-session 'write tests' &" } });
  expect(app.calls.filter(a => a[0] === "create")).toHaveLength(1);
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toMatch(/^pitest#/);
});

test("a child keeps a teammate the lead chose for it, and its inbox is <token-actor>/<teammate> when the daemon names another actor", async () => {
  // Token identity mode: the daemon ignores the client's actor, and `kata status <ref>` reports the token's actor.
  const status = (args: string[]) => args[0] === "status" ? { code: 0, stdout: JSON.stringify({ actor: "token-actor" }), stderr: "" } : undefined;
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Token actor fixture"]);
  process.env.KATA_TEAMMATE = "tokenmate";
  const child = await childOf({ before: status });
  await child.event("before_agent_start", { prompt: "Token actor fixture", systemPromptOptions: { sections: {} } });
  expect(delegateRecord(child).teammate).toBe("tokenmate");
  expect(process.env.KATA_INBOX_USER).toBe("token-actor/tokenmate");
});

test("only commands that run pi count as child launches", () => {
  for (const command of ["pi -p x", "nohup env KATA_TEAMMATE=testwriter pi -p --no-session 'w' &", "./pi -p x", "/opt/homebrew/bin/pi -p", "cd w && pi -p y", "timeout 60 pi -p x", "env -u FOO timeout -s KILL 5 pi -p x"]) expect(launchesPi(command)).toBe(true);
  for (const command of ["bash -c \"pi -p x\"", "sh -c 'pi -p y'", "zsh -lc 'pi -p z'"]) expect(launchesPi(command)).toBe(true);
  for (const command of ["grep pi file", "rg pi plugins/", "which pi", "echo pi", "ls pi-dir", "pip install x", "grep -rn \"pi config\" .", "echo 'pi now'"]) expect(launchesPi(command)).toBe(false);
});

test("a child reload keeps its binding", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Write reload fixture tests"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Write reload fixture tests", systemPromptOptions: { sections: {} } });
  await child.event("session_shutdown", { reason: "reload" });
  const task = (await show(ref)).children.find((c: any) => c.title === "Write reload fixture tests");
  expect(task.metadata[PI_KEYS.subagent]).toBe(child.sid);
  expect(task.metadata.teammate).toBe(delegateRecord(child).teammate);
});

test("a pi child started before the resumed lead plans makes a new automatic parent and does not join the closed one", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const old = await lead.init(["Closed before the resume"]);
  expect((await lead.call({ op: "done", task: "Closed before the resume", message, evidence })).isError).toBeUndefined();
  expect((await show(old)).issue.status).toBe("closed");
  // Closed again by hand: a parent somebody closed, which a resume leaves closed.
  await kata(["reopen", old, "--json"]);
  await kata(["close", old, "--wontfix", "--message", "Closed by hand in this test so that the parent counts as closed by a person.", "--json"]);
  leaveChild();
  const resumed = await host({ sid: lead.sid, entries: JSON.parse(JSON.stringify(lead.entries)) });
  await resumed.event("session_start", { reason: "resume" });
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBeUndefined();
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Reply with exactly: SUBAGENT-OK", systemPromptOptions: { sections: {} } });
  const { ref } = JSON.parse(process.env.KATA_PI_PARENT!);
  expect(ref).toBeTruthy();
  expect(ref).not.toBe(old);
  expect((await show(ref)).issue.status).toBe("open");
  expect((await show(old)).issue.status).toBe("closed");
  expect((await sessionParents("pi", lead.sid, true)).map((p: any) => p.qualified_id).sort()).toEqual([old, ref].sort());
});

test("a resumed lead whose bind Kata refused has its first child launch refused and the retry bound to the stored parent, with no automatic parent made", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const stored = await lead.init(["Implement refused-bind fixture"]);
  leaveChild();
  let failures = 2;
  const failing = (args: string[]) => args[0] === "show" && failures-- > 0 ? internalFailure("transient bind failure") : undefined;
  const resumed = await host({ sid: lead.sid, entries: JSON.parse(JSON.stringify(lead.entries)), before: failing });
  await resumed.event("session_start", { reason: "resume" });
  const launch = { toolName: "bash", input: { command: "pi -p 'write tests'" } };
  const first = await resumed.event("tool_call", { ...launch, input: { ...launch.input } });
  expect(first.block).toBe(true);
  expect(first.reason).toContain("retry the launch");
  expect((await sessionParents("pi", lead.sid, true)).map((p: any) => p.qualified_id)).toEqual([stored]);
  const second = await resumed.event("tool_call", { ...launch, input: { ...launch.input } });
  expect(second?.block).toBeUndefined();
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBe(stored);
  expect((await sessionParents("pi", lead.sid, true)).map((p: any) => p.qualified_id)).toEqual([stored]);
});

test("a resumed lead whose Kata keeps failing is refused once and then launches", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Implement failing-bind fixture"]);
  leaveChild();
  const failing = (args: string[]) => args[0] === "show" ? internalFailure("transient bind failure") : undefined;
  const resumed = await host({ sid: lead.sid, entries: JSON.parse(JSON.stringify(lead.entries)), before: failing });
  await resumed.event("session_start", { reason: "resume" });
  const launch = { toolName: "bash", input: { command: "pi -p 'write tests'" } };
  expect((await resumed.event("tool_call", { ...launch, input: { ...launch.input } })).block).toBe(true);
  expect((await resumed.event("tool_call", { ...launch, input: { ...launch.input } }))?.block).toBeUndefined();
});

test("a fresh lead whose automatic-parent lookup fails, and a launch that starts no agent, are not refused", async () => {
  const failing = (args: string[]) => args[0] === "list" ? internalFailure("transient list failure") : undefined;
  const fresh = await host({ before: failing });
  await fresh.event("session_start", { reason: "startup" });
  const launch = await fresh.event("tool_call", { toolName: "bash", input: { command: "pi -p 'write tests'" } });
  expect(launch?.block).toBeUndefined();
});

test("a child keeps a throttled close across its next prompt and closes when the throttle lifts", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Write throttle fixture tests"]);
  let throttle = true;
  const child = await childOf({ before: (a: string[]) => a[0] === "close" && throttle ? siblingThrottle() : undefined });
  await child.event("before_agent_start", { prompt: "Write throttle fixture tests", systemPromptOptions: { sections: {} } });
  const ref = await child.init(["Sketch the throttle cases"]);
  expect((await child.call({ op: "done", message, evidence })).isError).toBeUndefined();
  const sub = (await show(ref)).children[0];
  expect(sub.status).toBe("open");
  await child.event("before_agent_start", { prompt: "Carry on", systemPromptOptions: { sections: {} } });
  throttle = false;
  await later(() => child.call({ op: "view" }));
  expect((await show(ref)).children[0].status).toBe("closed");
});

test("Pi child recovers an automatic parent from a replay create envelope", async () => {
  const sessionId = `replay-lead-${unique()}`;
  process.env.KATA_PI_PARENT = JSON.stringify({ pid: process.pid + 1, sessionId, workspace: cwd, teammate: "lead" });
  const child = await host({ before: async (args: string[], opts: any) => {
    if (args[0] !== "create" || !args.includes("pi-session")) return;
    // Execute the real idempotent create twice: the second response carries original_event.
    const first = await run(args, opts.cwd); expect(first.code).toBe(0);
    return run(args, opts.cwd);
  } });
  await child.event("session_start", { reason: "startup" });
  const prompt: any = { prompt: "An independent replay child task", systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  expect(delegateRecord(child)).toBeDefined();
  const parents = await sessionParents("pi", sessionId, true);
  expect(parents).toHaveLength(1);
  expect(parents[0].metadata[PI_KEYS.auto]).toBe(true);
});

test("Pi child creates a new automatic parent when the lead's was deleted before the child started", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const old = await lead.init(["Lead work before an early child"]);
  await deleteIssue(old);
  process.env.KATA_PI_PARENT = JSON.stringify({ pid: process.pid + 1, sessionId: lead.sid, workspace: cwd, teammate: "lead" });
  const child = await host();
  await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "An independent early child task", systemPromptOptions: { sections: {} } });
  expect(delegateRecord(child)).toBeDefined();
  const parents = await sessionParents("pi", lead.sid, true);
  expect(parents).toHaveLength(1);
  expect(parents[0].qualified_id).not.toBe(old);
  expect(parents[0].metadata[PI_KEYS.auto]).toBe(true);
});

test("a pi child's follow-up report, refused as a reply and then posted plain, lands inside the shutdown bound while each Kata call is slow", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Write bound fixture tests"]);
  const marker = process.env.KATA_PI_PARENT!;
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Write bound fixture tests", systemPromptOptions: { sections: {} } });
  await child.event("tool_call", { toolName: "bash", input: { command: "ls" } });
  const record = delegateRecord(child);
  await endWithReport(child, "First pass.");
  asChild(marker);
  const comments: string[][] = [];
  const resumed = await host({ sid: child.sid, entries: JSON.parse(JSON.stringify(child.entries)), before: async (args: string[]) => {
    if (args[0] !== "comment") return undefined;
    comments.push(args);
    await Bun.sleep(400);
    return undefined;
  } });
  await resumed.event("session_start", { reason: "resume" });
  await resumed.event("before_agent_start", { prompt: "One more thing", systemPromptOptions: { sections: {} } });
  await resumed.event("tool_call", { toolName: "bash", input: { command: "ls" } });
  resumed.entries.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Second pass." }] } });
  const began = performance.now();
  await resumed.event("session_shutdown", { reason: "quit" });
  leaveChild();
  // A slow machine takes the whole bound and returns just after it: the marks still to be written are cut off then, the report has landed.
  expect(performance.now() - began).toBeLessThan(LIMITS.delegateShutdownMs + 2_000);
  const report = comments.filter(args => args.some(a => a.includes("Second pass.")));
  expect(report.map(args => args.includes("--reply"))).toEqual([true, false]);
  expect(((await show(record.ref)).comments as any[]).filter(c => c.body.includes("Second pass."))).toHaveLength(1);
});

test("a one-shot child whose start Kata could not check, and that names nothing, keeps todo and still leaves its report on the parent", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Lead outage report work"]);
  // Kata goes away between the child's start reading its parent and the check reading it again.
  let down = false, reads = 0;
  const tools = ["read", "bash", "todo"];
  const child = await childOf({ activeTools: tools, before: (a: string[]) => down && a[0] === "show" && a.includes(ref) && ++reads > 1 ? daemonUnavailable() : undefined });
  down = true;
  await child.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  expect(child.activeCalls).toEqual([]);
  expect(child.activeTools()).toEqual(tools);
  // The outage left it undecided, not untracked: its exit is what records it.
  down = false;
  await endWithReport(child, "The build system is plain make.");
  expect((await reportsOn(ref)).map(([, body]: string[]) => body.endsWith("The build system is plain make."))).toEqual([true]);
});

test("AgentsView labels: a pi lead carries its plan parent as pi:<id> and its child the task it works, from the child's first tool use", async () => {
  const av = fakeAgentsview();
  process.env.KATA_AGENTSVIEW_LABELS = "on";
  const parent = await host({ agentsview: av }); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Label the pi parent", "Label the pi child task"]);
  await eventually(async () => av.labels, [`pi:${parent.sid} kata=${ref}`]);
  asChild();
  const child = await host({ agentsview: av }); await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Label the pi child task", systemPromptOptions: { sections: {} } });
  await child.event("tool_call", { toolName: "bash", input: { command: "ls" } });
  const task = (await show(ref)).children.find((c: any) => c.title === "Label the pi child task");
  await eventually(async () => av.labels.filter(l => l.startsWith(`pi:${child.sid} `)), [`pi:${child.sid} kata=pitest#${task.short_id}`]);
});

test("a pi child's Kata MCP create and comment run under its teammate, also nested in Code Mode, as do its claim, close and other issue writes; the lead's calls and reads are untouched", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated mcp work"]);
  const lead = { title: "From the lead", idempotency_key: "k0" };
  await parent.event("tool_call", { toolName: "mcp__kata__kata_create", input: lead });
  expect(lead).toEqual({ title: "From the lead", idempotency_key: "k0" });
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Delegated mcp work", systemPromptOptions: { sections: {} } });
  const { teammate, ref } = delegateRecord(child);
  const create: any = { title: "Found a bug", idempotency_key: "k1", teammate: "somebody-else", project: "omptest" };
  await child.event("tool_call", { toolName: "mcp__kata__kata_create", input: create });
  expect(create).toEqual({ title: "Found a bug", idempotency_key: "k1", teammate, project: "omptest" });
  const nested: any = { ref, body: "progress", idempotency_key: "k2", reply_to: "c:1", kind: "note" };
  await child.event("tool_call", { toolName: "mcp__kata__kata_comment", parentToolCallId: "outer", input: nested });
  expect(nested).toEqual({ ref, body: "progress", idempotency_key: "k2", reply_to: "c:1", kind: "note", teammate });
  const notify: any = { ref, to: "boss", message: "done", teammate: "somebody-else" };
  await child.event("tool_call", { toolName: "mcp__kata__kata_notify", parentToolCallId: "outer", input: notify });
  expect(notify).toEqual({ ref, to: "boss", message: "done", teammate });
  const clear: any = { ref, to: "boss", clear: true };
  await child.event("tool_call", { toolName: "mcp__kata__kata_notify", input: clear });
  expect(clear).toEqual({ ref, to: "boss", clear: true });
  for (const [toolName, fields] of [["mcp__kata__kata_claim", {}], ["mcp__kata__kata_close", { reason: "done", message: "m" }], ["mcp__kata__kata_set_label", { label: "bug", present: true }]] as const) {
    const input: any = { ref, idempotency_key: "k3", ...fields };
    await child.event("tool_call", { toolName, input });
    expect(input).toEqual({ ref, idempotency_key: "k3", ...fields, teammate });
  }
  const read: any = { ref };
  await child.event("tool_call", { toolName: "mcp__kata__kata_show", input: read });
  expect(read).toEqual({ ref });
});

test("a pi child's create or comment is left as written when the tool pi lists for it lacks Kata's schema, another server's look-alike; an unlisted tool is judged by name and input, and the list is read only for a candidate", async () => {
  const schema = (required: string[], extra: string[]) => ({ type: "object", required, properties: Object.fromEntries([...required, ...extra].map(key => [key, {}])) });
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated schema work"]);
  const child = await childOf({ tools: [
    { name: "mcp__kata__kata_create", parameters: schema(["title", "idempotency_key"], ["teammate"]) },
    { name: "mcp__kata__kata_notify", parameters: schema(["ref"], ["to", "message", "teammate"]) },
    { name: "mcp__other__kata_notify", parameters: schema(["ref"], ["to", "message"]) },
    { name: "mcp__other__kata_create", parameters: schema(["title", "idempotency_key"], []) },
  ] });
  await child.event("before_agent_start", { prompt: "Complete Delegated schema work", systemPromptOptions: { sections: {} } });
  const { teammate } = delegateRecord(child);
  const kata: any = { title: "Found a bug", idempotency_key: "k1" };
  await child.event("tool_call", { toolName: "mcp__kata__kata_create", input: kata });
  expect(kata).toEqual({ title: "Found a bug", idempotency_key: "k1", teammate });
  const widget: any = { title: "Widget", idempotency_key: "k2" };
  await child.event("tool_call", { toolName: "mcp__other__kata_create", input: widget });
  expect(widget).toEqual({ title: "Widget", idempotency_key: "k2" });
  const sent: any = { ref: "ab12", to: "boss", message: "m" }, otherSent: any = { ...sent };
  await child.event("tool_call", { toolName: "mcp__kata__kata_notify", input: sent });
  expect(sent).toEqual({ ref: "ab12", to: "boss", message: "m", teammate });
  await child.event("tool_call", { toolName: "mcp__other__kata_notify", input: otherSent });
  expect(otherSent).toEqual({ ref: "ab12", to: "boss", message: "m" });
  const unlisted: any = { title: "Widget", idempotency_key: "k3" };
  await child.event("tool_call", { toolName: "mcp__unlisted__kata_create", input: unlisted });
  expect(unlisted).toEqual({ title: "Widget", idempotency_key: "k3", teammate });
});

test("a pi child with no delegate record yet is blocked from a Kata MCP write, as from a shell command", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Unrecorded mcp work"]);
  const child = await childOf();
  const input = { title: "Too early", idempotency_key: "k1" };
  const out = await child.event("tool_call", { toolName: "mcp__kata__kata_create", input });
  expect(out.block).toBe(true);
  expect(out.reason).toContain("Kata child binding is unavailable");
  expect(input).toEqual({ title: "Too early", idempotency_key: "k1" });
  const notify = { ref: "ab12", to: "boss", message: "m" };
  const sent = await child.event("tool_call", { toolName: "mcp__kata__kata_notify", input: notify });
  expect(sent.block).toBe(true);
  expect(sent.reason).toContain("Kata child binding is unavailable");
  expect(notify).toEqual({ ref: "ab12", to: "boss", message: "m" });
  const close = { ref: "ab12", reason: "done", message: "m" };
  const closed = await child.event("tool_call", { toolName: "mcp__kata__kata_close", input: close });
  expect(closed.block).toBe(true);
  expect(closed.reason).toContain("Kata child binding is unavailable");
  expect(close).toEqual({ ref: "ab12", reason: "done", message: "m" });
});

test("a child's own plan under its assigned issue is labelled and phase-linked like the lead's, raises no look-alike line, and its shell create is left as written", async () => {
  await kata(["create", "Tune the child cache", "--force-new", "--json"]);
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Write child plan fixture tests"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Write child plan fixture tests", systemPromptOptions: { sections: {} } });
  const made = await child.call({ op: "init", list: [{ phase: "First", items: ["Child plan first"] }, { phase: "Second", items: ["Tune the child cache"] }] });
  expect(made.isError, made.content[0].text).toBeUndefined();
  const ref = delegateRecord(child).ref as string;
  const kids = (await show(ref)).children as any[];
  const first = kids.find(c => c.title === "Child plan first"), second = kids.find(c => c.title === "Tune the child cache");
  for (const kid of [first, second]) expect((await show(kid.qualified_id)).labels.map((l: any) => l.label)).toContain("kata-plan");
  expect(second.blocked_by.map((b: any) => b.qualified_id)).toEqual([first.qualified_id]);
  const shown = (r: any) => r.content[0].text as string;
  expect(shown(made) + shown(await child.call({ op: "view" })) + shown(await parent.call({ op: "view" }))).not.toContain("looks like open issue");
  const command = { command: `kata create 'Tune the child cache' --parent ${ref}` };
  await child.event("tool_call", { toolName: "bash", input: command });
  expect(command.command).not.toContain("--force-new");
  expect(command.command).not.toContain("--idempotency-key");
});

test("a pi child's own items take the lead's repo label under KATA_DEFAULT_PROJECT", async () => {
  process.env.KATA_DEFAULT_PROJECT = "pitest";
  const dir = path.join(outside, "pi-child-label");
  mkdirSync(dir);
  for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/someone/pi-child-label.git"]]) execFileSync("git", args, { cwd: dir });
  const parent = await host({ cwd: dir }); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated labelled work"]);
  const child = await childOf({ cwd: dir });
  await child.event("before_agent_start", { prompt: "Complete Delegated labelled work", systemPromptOptions: { sections: {} } });
  const made = await child.call({ op: "init", items: ["Child labelled step"] });
  expect(made.isError, made.content[0].text).toBeUndefined();
  const step = ((await show(delegateRecord(child).ref)).children as any[]).find(c => c.title === "Child labelled step");
  expect((await show(step.qualified_id)).labels.map((l: any) => l.label)).toContain("pi-child-label");
});

for (const sessionName of ["Lead named session", undefined]) test(`a pi child titles the parent it makes for a lead ${sessionName ? "from the lead's session name" : "with no name so that its delegates may title it"}, never as its own plan`, async () => {
  const lead = await host({ sessionName }); await lead.event("session_start", { reason: "startup" });
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBeUndefined();
  const child = await childOf({ sessionName: "Child own name" });
  await child.event("before_agent_start", { prompt: "Survey the child only request", systemPromptOptions: { sections: {} } });
  const parents = await sessionParents("pi", lead.sid, true);
  expect(parents).toHaveLength(1);
  // Only a fallback title is open to one from the delegates that run under it, this child the first.
  if (sessionName) expect(parents[0].title).toBe(sessionName);
  expect(parents[0].title).not.toBe("Child own name");
  expect((await show(parents[0].qualified_id)).issue.metadata["pi.parent_title_from_delegates"] !== undefined).toBe(!sessionName);
});

test("a child's automatic parent is adopted when the default priority changed between the lead's create and the child's", async () => {
  const config = path.join(home, "config.toml");
  const sessionId = `priority-lead-${unique()}`;
  process.env.KATA_PI_PARENT = JSON.stringify({ pid: process.pid + 1, sessionId, workspace: cwd, teammate: "lead" });
  writeFileSync(config, "[create]\ndefault_priority = 2\n");
  try {
    let first = true;
    const child = await host({ before: async (args: string[], opts: any) => {
      if (args[0] !== "create" || !args.includes("pi-session") || !first) return;
      first = false;
      const made = await run(args, opts.cwd); expect(made.code).toBe(0);
      writeFileSync(config, "[create]\ndefault_priority = 3\n");
    } });
    await child.event("session_start", { reason: "startup" });
    await child.event("before_agent_start", { prompt: "An independent priority child task", systemPromptOptions: { sections: {} } });
    expect(delegateRecord(child)).toBeDefined();
    const parents = await sessionParents("pi", sessionId, true);
    expect(parents).toHaveLength(1);
    expect((await show(parents[0].qualified_id)).issue.priority).toBe(2);
  } finally { writeFileSync(config, ""); }
});

test("a session bound through pi-subagents' extension bindings is a child and writes no process environment", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Bound pi work"]);
  const marker = JSON.parse(process.env.KATA_PI_PARENT!);
  process.env.PI_SUBAGENT_EXTENSION_BINDINGS = JSON.stringify({ "kata-pi/1": marker, "other/1": {} });
  const child = await host({ sid: `pi-bound-${unique()}` });
  delete process.env.PI_SUBAGENT_EXTENSION_BINDINGS;
  const before = snapshot();
  await child.event("session_start", { reason: "startup" });
  const prompt: any = { prompt: "Complete Bound pi work", systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  const record = delegateRecord(child);
  expect(record.teammate).not.toBe(marker.teammate);
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain(record.ref);
  expect((await show(record.ref)).issue.metadata.teammate).toBe(record.teammate);
  expect((await show(record.ref)).issue.metadata[PI_KEYS.subagent]).toBe(child.sid);
  expect(snapshot()).toEqual(before);
  const command = { command: `kata comment '${record.ref}' --body x` };
  await child.event("tool_call", { toolName: "bash", input: command });
  expect(command.command).toContain(`--teammate '${record.teammate}'`);
  const closing = { command: `kata close '${record.ref}' --done --message '${message}' --test 'bound child' ` };
  await child.event("tool_call", { toolName: "bash", input: closing });
  expect(closing.command).toContain(`KATA_TRANSCRIPT_SESSION_ID='${child.sid}'`);
}));

test("two sessions in one runner process each keep their own child identity", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Runner first work", "Runner second work"]);
  process.env.PI_SUBAGENT_RUNNER_PID = String(process.pid);
  asChild();
  const first = await host({ sid: `pi-runner-a-${unique()}` }), second = await host({ sid: `pi-runner-b-${unique()}` });
  const before = snapshot();
  for (const child of [first, second]) await child.event("session_start", { reason: "startup" });
  await first.event("before_agent_start", { prompt: "Complete Runner first work", systemPromptOptions: { sections: {} } });
  await second.event("before_agent_start", { prompt: "Complete Runner second work", systemPromptOptions: { sections: {} } });
  const [a, b] = [delegateRecord(first), delegateRecord(second)];
  expect(a.ref).toBeDefined(); expect(b.ref).toBeDefined();
  expect(a.ref).not.toBe(b.ref);
  expect(a.teammate).not.toBe(b.teammate);
  expect(snapshot()).toEqual(before);
  for (const [child, record] of [[first, a], [second, b]] as const) {
    const command = { command: `kata comment '${record.ref}' --body x` };
    await child.event("tool_call", { toolName: "bash", input: command });
    expect(command.command).toContain(`--teammate '${record.teammate}'`);
  }
}));

test("a lead hands pi-subagents children its marker in the call's options, in args.options when the fields sit in args", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Spawned pi work"]);
  const flat: any = { agent: "worker", task: "Complete Spawned pi work" };
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "call-1", input: flat }))?.block).toBeUndefined();
  const marker = flat.options.extensionBindings["kata-pi/1"];
  expect(marker.sessionId).toBe(lead.sid);
  // pi-subagents refuses a binding that is not plain JSON, an undefined field included.
  expect(Object.values(marker).includes(undefined)).toBe(false);
  expect(marker.ref).toBe(JSON.parse(process.env.KATA_PI_PARENT!).ref);
  expect(marker.ref).toBeDefined();
  await lead.event("tool_result", { toolName: "subagent", toolCallId: "call-1", input: flat, content: [{ type: "text", text: "done" }] });
  const nested: any = { args: { agent: "worker", task: "Complete Spawned pi work" } };
  await lead.event("tool_call", { toolName: "subagent", toolCallId: "call-2", input: nested });
  expect(nested.args.options.extensionBindings["kata-pi/1"].sessionId).toBe(lead.sid);
  expect(nested.options).toBeUndefined();
  const status: any = { action: "status" };
  await lead.event("tool_call", { toolName: "subagent", toolCallId: "call-3", input: status });
  expect(status).toEqual({ action: "status" });
});

test("a `subagent_workflow` call of a lead gets the plan parent made first and no binding, and one that only validates is left alone", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const validate: any = { script: "return 1", validate: true };
  await lead.event("tool_call", { toolName: "subagent_workflow", toolCallId: "flow-0", input: validate });
  expect(validate).toEqual({ script: "return 1", validate: true });
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBeUndefined();
  const flow: any = { script: "return 1" };
  expect((await lead.event("tool_call", { toolName: "subagent_workflow", toolCallId: "flow-1", input: flow }))?.block).toBeUndefined();
  expect(flow).toEqual({ script: "return 1" });
  expect(JSON.parse(process.env.KATA_PI_PARENT!).ref).toBeDefined();
}));

test("a child that shares its process hands its own marker to the children of its `subagent_workflow` call", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Shared workflow work"]);
  process.env.PI_SUBAGENT_EXTENSION_BINDINGS = JSON.stringify({ "kata-pi/1": JSON.parse(process.env.KATA_PI_PARENT!) });
  const child = await host({ sid: `pi-flow-${unique()}` });
  delete process.env.PI_SUBAGENT_EXTENSION_BINDINGS;
  await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Complete Shared workflow work", systemPromptOptions: { sections: {} } });
  const flow: any = { script: "return 1", options: { label: "Nested" } };
  await child.event("tool_call", { toolName: "subagent_workflow", toolCallId: "flow-2", input: flow });
  expect(flow.options.label).toBe("Nested");
  expect(flow.options.extensionBindings["kata-pi/1"].ref).toBe(delegateRecord(child).ref);
}));

test("a child pi-subagents hosts in the lead's process with no binding is the lead's child and writes nothing to the lead's marker", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Hosted workflow work"]);
  // `--session ./work.jsonl` on a new file: the name holds no session id.
  lead.ctx.sessionManager.getSessionFile = () => "/sessions/work.jsonl";
  await lead.event("tool_call", { toolName: "subagent_workflow", toolCallId: "hosted-0", input: { script: "return 1" } });
  const exported = process.env.KATA_PI_PARENT!;
  const child = await host({ sid: `pi-hosted-${unique()}`, header: { parentSession: "/sessions/work.jsonl" } });
  await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Complete Hosted workflow work", systemPromptOptions: { sections: {} } });
  expect(delegateRecord(child).ref).toBeDefined();
  await child.event("tool_call", { toolName: "bash", input: { command: "true" } });
  expect(process.env.KATA_PI_PARENT).toBe(exported);
  expect(process.env.KATA_TEAMMATE).toBeUndefined();
}));

test("the lead's own later sessions in its process stay main sessions", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const parentSession = `/sessions/2026-01-01_${lead.sid}.jsonl`;
  lead.ctx.sessionManager.getSessionFile = () => parentSession;
  await lead.init(["Kept main work"]);
  const marker = process.env.KATA_PI_PARENT!;
  // As an older plugin, or a lead with no session file, writes it.
  const { sessionFile, ...unnamed } = JSON.parse(marker);
  expect(sessionFile).toBe(parentSession);
  for (const [reason, header, inherited] of [["new", { parentSession }, marker], ["startup", undefined, marker], ["startup", { parentSession }, JSON.stringify(unnamed)]] as const) {
    process.env.KATA_PI_PARENT = inherited;
    const next = await host({ sid: `pi-next-${unique()}`, header });
    await next.event("session_start", { reason });
    // Only a main session answers /kata; a child is told it is for the main session.
    await next.commands.get("kata").handler("status", next.ctx);
    expect(next.notices.at(-1)?.[0]).toContain("workspace");
    await next.event("session_shutdown", { reason: "quit" });
  }
}));

test("a child that shares its process stays on the model pi-subagents gave it, hosted or bound", () => keepingEnv(async () => {
  const zai = { provider: "zai", id: "glm-5.3" }, registry = { find: () => zai }, other = { provider: "openai-codex", id: "gpt-6" };
  const lead = await host({ model: zai, thinking: "high" }); await lead.event("session_start", { reason: "startup" });
  const parentSession = `/sessions/2026-01-01_${lead.sid}.jsonl`;
  lead.ctx.sessionManager.getSessionFile = () => parentSession;
  await lead.event("tool_call", { toolName: "subagent_workflow", toolCallId: "model-0", input: { script: "return 1" } });
  const hosted = await host({ sid: `pi-model-${unique()}`, header: { parentSession }, model: other, modelRegistry: registry });
  await hosted.event("session_start", { reason: "startup" });
  process.env.PI_SUBAGENT_EXTENSION_BINDINGS = JSON.stringify({ "kata-pi/1": JSON.parse(process.env.KATA_PI_PARENT!) });
  const bound = await host({ sid: `pi-model-${unique()}`, model: other, modelRegistry: registry });
  delete process.env.PI_SUBAGENT_EXTENSION_BINDINGS;
  await bound.event("session_start", { reason: "startup" });
  for (const child of [hosted, bound]) expect([child.models, child.thinking]).toEqual([[], []]);
}));

test("with attention on, a main session that ends leaves the other one of its process its attention marker", () => keepingEnv(async () => {
  const ref = await issue("Shared process attention");
  await kata(["claim", ref, "--json"]);
  const before = process.env.KATA_ATTENTION_HOST;
  delete process.env.KATA_ATTENTION_HOST;
  process.env.KATA_PI_ATTENTION = "on";
  process.env.KATA_REF = `pitest#${ref}`;
  try {
    const first = await host(); await first.event("session_start", { reason: "startup" });
    await eventually(async () => !!process.env.KATA_ATTENTION_HOST, true);
    const mine = process.env.KATA_ATTENTION_HOST;
    const second = await host(); await second.event("session_start", { reason: "startup" });
    await eventually(async () => process.env.KATA_ATTENTION_HOST !== undefined, true);
    await second.event("session_shutdown", { reason: "quit" });
    expect(process.env.KATA_ATTENTION_HOST).toBe(mine);
    await first.event("session_shutdown", { reason: "quit" });
  } finally {
    delete process.env.KATA_PI_ATTENTION;
    if (before === undefined) delete process.env.KATA_ATTENTION_HOST; else process.env.KATA_ATTENTION_HOST = before;
  }
}));

test("a `subagent` call's `tasks` are reserved as the call: two on one item are refused, and its own launches pass", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Listed task one", "Listed task two"]);
  const twice: any = { tasks: [{ agent: "a", task: "Complete Listed task one" }, { agent: "b", task: "Complete Listed task one" }] };
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "t-1", input: twice }))?.block).toBe(true);
  const two: any = { tasks: [{ agent: "a", task: "Complete Listed task one" }, { agent: "b", task: "Complete Listed task two" }] };
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "t-2", input: two }))?.block).toBeUndefined();
  expect((await lead.event("tool_call", { toolName: "subagent_launch", toolCallId: "t-3", parentToolCallId: "t-2", input: { agent: "a", task: "Complete Listed task one" } }))?.block).toBeUndefined();
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "t-4", input: { agent: "a", task: "Complete Listed task two" } }))?.block).toBe(true);
  expect((await lead.event("tool_call", { toolName: "subagent_launch", toolCallId: "t-5", input: { agent: "a", task: "Complete Listed task one" } }))?.block).toBe(true);
  leaveChild();
}));

test("a pi-subagents label that is a plan item's title reserves nothing: the child matches its task alone", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Labelled subagent task"]);
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "label-1", input: { agent: "worker", task: "Look around.", label: "Labelled subagent task" } }))?.block).toBeUndefined();
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "label-2", input: { agent: "worker", task: "Complete Labelled subagent task" } }))?.block).toBeUndefined();
});

test("a lead refuses a pi-subagents call whose task names a plan item an earlier running call holds, and lets it through once released", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Held subagent task", "Free subagent task"]);
  // An earlier call that is still running holds its task.
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "held-1", input: { agent: "worker", task: "Complete Held subagent task" } }))?.block).toBeUndefined();
  const refused = await lead.event("tool_call", { toolName: "subagent", toolCallId: "held-0", input: { agent: "worker", task: "Complete Held subagent task" } });
  expect(refused.block).toBe(true);
  expect(refused.reason).toContain("already delegated");
  // A pi child's Kata task line makes no item, so the refusal does not offer one.
  expect(refused.reason).toContain("Wait for the agent that holds it, or name another open item.");
  expect(refused.reason).not.toContain("Kata task:");
  const parallel: any = { workflow: "parallel", args: { tasks: [{ agent: "a", task: "Complete Free subagent task" }, { agent: "b", task: "Complete Held subagent task" }] } };
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "held-2", input: parallel })).block).toBe(true);
  expect(parallel.options.extensionBindings["kata-pi/1"].sessionId).toBe(lead.sid);
  const free = { agent: "worker", task: "Complete Free subagent task" };
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "free-1", input: free }))?.block).toBeUndefined();
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "free-2", input: { ...free } })).block).toBe(true);
  await lead.event("tool_result", { toolName: "subagent", toolCallId: "free-1", input: free, content: [{ type: "text", text: "done" }] });
  expect((await lead.event("tool_call", { toolName: "subagent", toolCallId: "free-3", input: { ...free } }))?.block).toBeUndefined();
});

function requiredChildFolder(body: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pi-rce-"));
  const pkg = path.join(dir, "npm", "node_modules", "pi-subagents");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(dir, "npm", "package.json"), "{}");
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "pi-subagents", type: "module", exports: { "./required-child-extensions": "./rce.mjs" } }));
  writeFileSync(path.join(pkg, "rce.mjs"), body);
  return dir;
}

test("a lead registers kata-pi as a required pi-subagents child extension and disposes it at shutdown", () => keepingEnv(async () => {
  const state = globalThis as any;
  state.__kataRce = { calls: [], disposed: 0 };
  process.env.PI_CODING_AGENT_DIR = requiredChildFolder(`export function registerRequiredChildExtensions(input) { globalThis.__kataRce.calls.push(input); return { dispose() { globalThis.__kataRce.disposed++; } }; }`);
  try {
    const lead = await host(); await lead.event("session_start", { reason: "startup" });
    expect(state.__kataRce.calls).toEqual([{ sessionId: lead.sid, extensions: [{ id: "kata-pi", path: path.join(import.meta.dir, "../../plugins/pi/src/kata.ts") }] }]);
    expect(state.__kataRce.disposed).toBe(0);
    await lead.event("session_shutdown", { reason: "quit" });
    expect(state.__kataRce.disposed).toBe(1);
  } finally { delete state.__kataRce; }
}));

test("a lead warns once when pi-subagents refuses the registration", () => keepingEnv(async () => {
  process.env.PI_CODING_AGENT_DIR = requiredChildFolder(`export function registerRequiredChildExtensions() { throw new Error("another extension registered"); }`);
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const warnings = lead.notices.filter((n: any[]) => n[1] === "warning");
  expect(warnings).toHaveLength(1);
  expect(warnings[0][0]).toContain("pi-subagents");
  expect(warnings[0][0]).toContain("another extension registered");
}));

test("a subagent management call makes no automatic parent; a spawning call does", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.event("tool_call", { toolName: "subagent", toolCallId: "m-1", input: { action: "status" } });
  expect(await sessionParents("pi", lead.sid, true)).toHaveLength(0);
  await lead.event("tool_call", { toolName: "subagent", toolCallId: "m-2", input: { agent: "worker", task: "Survey the build" } });
  expect(await sessionParents("pi", lead.sid, true)).toHaveLength(1);
  leaveChild();
}));

test("a runner-shared child's bash commands carry its own identity and marker, not the lead's", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Runner env work"]);
  const leadPair = [process.env.KATA_TRANSCRIPT_SESSION_ID, process.env.KATA_TEAMMATE];
  process.env.PI_SUBAGENT_RUNNER_PID = String(process.pid);
  asChild();
  const child = await host({ sid: `pi-env-${unique()}` }); await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Complete Runner env work", systemPromptOptions: { sections: {} } });
  const { teammate } = delegateRecord(child);
  const run = { command: "sh -c 'env'" };
  await child.event("tool_call", { toolName: "bash", input: run });
  expect(run.command).toContain(`export KATA_TEAMMATE='${teammate}'; `);
  expect(run.command).toContain(`export KATA_TRANSCRIPT_SESSION_ID='${child.sid}'; `);
  expect(run.command).toContain("unset KATA_REF; ");
  expect(run.command).toContain("unset PI_SUBAGENT_EXTENSION_BINDINGS; ");
  // The lead's session id stays in the exported marker, which names the folder a child's own child saves its end to.
  expect(run.command).not.toContain(`KATA_TRANSCRIPT_SESSION_ID='${leadPair[0]}'`);
  expect(run.command).not.toContain(`KATA_TEAMMATE='${leadPair[1]}'`);
  expect([process.env.KATA_TRANSCRIPT_SESSION_ID, process.env.KATA_TEAMMATE]).toEqual(leadPair);
  const launch = { command: "pi -p 'x'" };
  await child.event("tool_call", { toolName: "bash", input: launch });
  expect(launch.command).toStartWith("unset PI_SUBAGENT_EXTENSION_BINDINGS; ");
  expect(launch.command).toContain("export KATA_PI_PARENT=");
}));

test("a pi lead with no KATA_INBOX_USER hands its children its derived session address, and the switch off leaves none", async () => {
  delete process.env.KATA_PI_SESSION_INBOX;
  let shutdown: (() => Promise<unknown>) | undefined;
  try {
    const parent = await host({ before: (args: string[]) => args[0] === "whoami" ? { code: 0, stdout: daemonWhoami("pi-builder"), stderr: "" } : undefined }); await parent.event("session_start", { reason: "startup" });
    shutdown = () => parent.event("session_shutdown", { reason: "quit" });
    await parent.init(["Implement derived inbox"]);
    await eventually(async () => /^[^/]+\/pi-[a-z0-9._-]+-[a-z0-9]{1,6}$/.test(JSON.parse(process.env.KATA_PI_PARENT!).inbox ?? ""), true);
  } finally { await shutdown?.(); process.env.KATA_PI_SESSION_INBOX = "0"; }
  const off = await host(); await off.event("session_start", { reason: "startup" });
  try {
    await off.init(["Implement no derived inbox"]);
    expect(JSON.parse(process.env.KATA_PI_PARENT!).inbox).toBeUndefined();
  } finally { await off.event("session_shutdown", { reason: "quit" }); }
});

test("todo stays out of a child's tool list when the list left it out, and returns only where the plugin removed it", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement omitted fixture"]);
  const marker = process.env.KATA_PI_PARENT!;
  const omitted = ["read", "bash"];
  const assigned = await childOf({ activeTools: omitted });
  await assigned.event("before_agent_start", { prompt: "Implement omitted fixture", systemPromptOptions: { sections: {} } });
  expect(assigned.activeCalls).toEqual([]);
  expect(assigned.activeTools()).toEqual(omitted);
  await assigned.event("session_shutdown");
  leaveChild();
  // Untracked at its first run, then resumed with a record that has become assigned: the tool is not taken away again.
  asChild(marker);
  const first = await host({ activeTools: ["read", "bash", "todo"] }); await first.event("session_start", { reason: "startup" });
  await first.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  expect(first.activeTools()).toEqual(["read", "bash"]);
  const record = delegateRecord(first);
  Object.assign(record, { state: "started", text: "Implement omitted fixture" });
  await first.event("session_start", { reason: "resume" });
  await first.event("before_agent_start", { prompt: "Implement omitted fixture", systemPromptOptions: { sections: {} } });
  expect(delegateRecord(first).state).toBe("assigned");
  expect(first.activeTools()).toEqual(["read", "bash", "todo"]);
  await first.event("session_shutdown");
});

test("a fresh core whose bind throws still rejects a child launch", async () => {
  const fresh = await host({ before: () => internalFailure("bind failure") });
  await expect(fresh.event("tool_call", { toolName: "bash", input: { command: "pi -p 'write tests'" } })).rejects.toThrow();
});

test("a re-entered bind that fails makes one Kata attempt per launch", async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Implement attempt-count fixture"]);
  leaveChild();
  // The parent audit reads the parent twice in a row, and only the first read's stack names it.
  let shows = 0, audits = false, fail: (() => unknown) | undefined;
  const counting = (args: string[]) => {
    if (args[0] !== "show") return undefined;
    if (new Error().stack?.includes("auditAutoParents")) audits = true;
    else if (audits) audits = false;
    else shows++;
    return fail?.() as undefined;
  };
  const resumed = await host({ sid: lead.sid, entries: JSON.parse(JSON.stringify(lead.entries)), before: counting });
  fail = () => internalFailure("bind failure");
  await resumed.event("session_start", { reason: "resume" });
  fail = () => daemonUnavailable();
  const before = shows;
  await resumed.event("tool_call", { toolName: "bash", input: { command: "pi -p 'write tests'" } }).catch(() => undefined);
  expect(shows - before).toBe(1);
});

test("pi invocations that start no agent are not child launches", () => {
  for (const command of ["pi install npm:foo", "pi auth login", "pi mcp list", "pi --list-models", "pi -p x --export out.html", "pi --export s.jsonl out.html", "pi -p --help", "pi --model x --version", "pi --help"]) expect(launchesPi(command)).toBe(false);
  for (const command of ["pi -p --model x 'hi'", "pi 'hello'", "pi", "pi -p -- --help", "pi -- --version"]) expect(launchesPi(command)).toBe(true);
});

test("a pi child whose join failed joins at its next tool call", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Joined after the outage"]);
  let failing = false;
  asChild();
  const child = await host({ before: (args: string[]) => failing && args[0] === "show" ? daemonUnavailable() : undefined });
  await child.event("session_start", { reason: "startup" });
  failing = true;
  await child.event("before_agent_start", { prompt: "Complete Joined after the outage", systemPromptOptions: { sections: {} } });
  // Work that needs no Kata goes on while the join keeps failing.
  expect((await child.event("tool_call", { toolName: "bash", input: { command: "ls" } }))?.block).toBeUndefined();
  expect((await child.event("tool_call", { toolName: "bash", input: { command: "kata list" } })).block).toBe(true);
  failing = false;
  expect((await child.event("tool_call", { toolName: "bash", input: { command: "ls" } }))?.block).toBeUndefined();
  const record = delegateRecord(child);
  const result = await child.event("tool_result", { toolName: "bash", content: [{ type: "text", text: "ok" }], isError: false });
  expect(result.content.at(-1).text).toContain(record.ref);
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
});

test("a pi child that ends while Kata is unreachable saves its report, and the lead records it once", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Ended during the outage"]);
  let failing = false;
  asChild();
  const child = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Complete Ended during the outage", systemPromptOptions: { sections: {} } });
  const { ref } = delegateRecord(child);
  child.entries.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Saved across the outage." }] } });
  failing = true;
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
  const dir = path.join(scratchAgentDir, "kata-ends", parent.sid);
  const [name] = readdirSync(dir);
  const saved = readFileSync(path.join(dir, name!), "utf8");
  const reports = async () => (await show(ref)).comments.filter((c: any) => c.body.includes("Saved across the outage."));
  const ended = () => parent.event("tool_result", { toolName: "subagent", toolCallId: "call", content: [], isError: false });
  await ended();
  await eventually(async () => (await reports()).length, 1);
  expect(readdirSync(dir)).toEqual([]);
  // The same end found again, as by a lead that could not remove it.
  writeFileSync(path.join(dir, name!), saved);
  await ended();
  await parent.event("session_shutdown", { reason: "quit" });
  expect(await reports()).toHaveLength(1);
});

test("a lead's prompt sends no plan section when a ticket of a delegated plan could not be read", async () => {
  const ticket = `pitest#${await issue("Unreadable at a prompt")}`;
  let failing = false;
  const parent = await host({ before: (args: string[]) => failing && args[0] === "show" && args.includes(ticket) ? daemonUnavailable() : undefined });
  await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated beside a ticket", `${ticket}: follow it`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Delegated beside a ticket", systemPromptOptions: { sections: {} } });
  leaveChild();
  await parent.call({ op: "view" });
  failing = true;
  const sections: any = {};
  await parent.event("before_agent_start", { prompt: "work", systemPromptOptions: { sections } });
  expect(sections.kata_todo).toBeUndefined();
});

const endsFolder = (lead: string) => path.join(scratchAgentDir, "kata-ends", lead);
const leadReads = (parent: any) => parent.event("tool_result", { toolName: "subagent", toolCallId: "call", content: [], isError: false });
const said = (child: any, text: string) => child.entries.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });

test("a child that never joined leaves its end on disk, and the lead posts it on the plan parent", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Never joined"]);
  let failing = false;
  asChild();
  const child = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await child.event("session_start", { reason: "startup" });
  failing = true;
  await child.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  said(child, "Said without ever joining.");
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(1);
  await leadReads(parent);
  await eventually(async () => (await reportsOn(ref)).length, 1);
  // A second end of the same child is a file of its own.
  failing = true;
  await child.event("session_shutdown", { reason: "quit" });
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(2);
});

test("a lead shutting down records the end of a child whose process still runs", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Implement pid fixture"]);
  let failing = false;
  asChild();
  const child = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await child.event("session_start", { reason: "startup" });
  await child.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  said(child, "Saved while still exiting.");
  failing = true;
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
  const [name] = readdirSync(endsFolder(parent.sid)), file = path.join(endsFolder(parent.sid), name!);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid: process.ppid }));
  await parent.event("session_shutdown", { reason: "quit" });
  expect((await reportsOn(ref)).map(([, body]: string[]) => body.endsWith("Saved while still exiting."))).toEqual([true]);
});

test("a lead removes the ends no lead read for a month", async () => {
  const stale = endsFolder(`gone-${unique()}`), file = path.join(stale, "old.json");
  mkdirSync(stale, { recursive: true });
  writeFileSync(file, "{");
  const earlier = new Date(Date.now() - 40 * 86_400_000);
  utimesSync(file, earlier, earlier);
  utimesSync(stale, earlier, earlier);
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  expect(existsSync(stale)).toBe(false);
});

test("a child that only cites another person's ticket reports on the plan parent, not on that ticket", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Implement citing fixture"]);
  const ticket = await issue("A colleague's ticket");
  await kata(["claim", ticket, "--as", "someone-else", "--json"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: `Survey how pitest#${ticket} was done`, systemPromptOptions: { sections: {} } });
  await endWithReport(child, "It was done with a shim.");
  expect(await reportsOn(`pitest#${ticket}`)).toEqual([]);
  expect((await reportsOn(ref)).map(([, body]: string[]) => body.endsWith("It was done with a shim."))).toEqual([true]);
});

test("a tool call waits only briefly for a join that Kata does not answer", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Hung join"]);
  const gate = Promise.withResolvers<void>();
  let failing = false, hanging = false;
  asChild();
  const child = await host({ before: (args: string[]) => args[0] !== "show" ? undefined : hanging ? gate.promise.then(daemonUnavailable) : failing ? daemonUnavailable() : undefined });
  await child.event("session_start", { reason: "startup" });
  failing = true;
  await child.event("before_agent_start", { prompt: "Complete Hung join", systemPromptOptions: { sections: {} } });
  hanging = true;
  const limits = LIMITS as unknown as Record<string, number>, wait = limits.unmarkWaitMs!;
  limits.unmarkWaitMs = 50;
  try { expect(await finishes(child.event("tool_call", { toolName: "bash", input: { command: "ls" } }), 5_000)).toBe(true); }
  finally { limits.unmarkWaitMs = wait; gate.resolve(); leaveChild(); }
});

test("a child's own child saves its end where the root lead reads it", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Implement nested fixture"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Implement nested fixture", systemPromptOptions: { sections: {} } });
  let failing = false;
  asChild();
  const grandchild = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await grandchild.event("session_start", { reason: "startup" });
  await grandchild.event("before_agent_start", { prompt: "Survey the unrelated build system", systemPromptOptions: { sections: {} } });
  said(grandchild, "Nested words.");
  failing = true;
  await grandchild.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(1);
  await leadReads(parent);
  const task = (await show(ref)).children.find((c: any) => c.title === "Implement nested fixture");
  await eventually(async () => (await reportsOn(`pitest#${task.short_id}`)).filter(([, body]: string[]) => body.endsWith("Nested words.")).length, 1);
});

test("a ticket Kata refuses to show does not hide the plan from the lead's prompts", async () => {
  const ticket = `pitest#${await issue("Refused at a prompt")}`;
  let refusing = false;
  const parent = await host({ before: (args: string[]) => refusing && args[0] === "show" && args.includes(ticket) ? internalFailure("ticket refused") : undefined });
  await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated beside a refused ticket", `${ticket}: follow it`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Delegated beside a refused ticket", systemPromptOptions: { sections: {} } });
  leaveChild();
  await parent.call({ op: "view" });
  refusing = true;
  const sections: any = {};
  await parent.event("before_agent_start", { prompt: "work", systemPromptOptions: { sections } });
  expect(sections.kata_todo).toBeDefined();
  await parent.commands.get("kata").handler("refresh", parent.ctx);
  expect(parent.notices.at(-1)).toEqual([`Kata plan refreshed. Kata would not show ${ticket}.`, "info"]);
});

test("a continued child that cannot join keeps the file of its new end, though its earlier run is settled", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement continued fixture"]);
  const marker = process.env.KATA_PI_PARENT!;
  const first = await childOf();
  await first.event("before_agent_start", { prompt: "Complete Implement continued fixture", systemPromptOptions: { sections: {} } });
  const { ref: task } = delegateRecord(first);
  said(first, "First run words.");
  await first.event("session_shutdown", { reason: "quit" });
  leaveChild();
  await leadReads(parent);
  let failing = true;
  asChild(marker);
  const next = await host({ sid: first.sid, entries: first.entries, before: () => failing ? daemonUnavailable() : undefined });
  await next.event("session_start", { reason: "resume" });
  await next.event("before_agent_start", { prompt: "Carry on", systemPromptOptions: { sections: {} } });
  said(next, "Second run words.");
  await next.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(1);
  failing = false;
  await leadReads(parent);
  await eventually(async () => (await show(task)).comments.filter((c: any) => c.body.includes("Second run words.")).length, 1);
});

test("a join still in flight when the child ends assigns nothing", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = await parent.init(["Claimed at shutdown"]);
  const gate = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  let holding = false;
  asChild();
  const child = await host({ before: (args: string[]) => holding && args[0] === "show" ? (asked.resolve(), gate.promise) : undefined });
  await child.event("session_start", { reason: "startup" });
  holding = true;
  const joining = child.event("before_agent_start", { prompt: "Complete Claimed at shutdown", systemPromptOptions: { sections: {} } });
  await asked.promise;
  const ending = child.event("session_shutdown", { reason: "quit" });
  holding = false;
  gate.resolve();
  await Promise.all([joining, ending]);
  leaveChild();
  const task = (await show(ref)).children.find((c: any) => c.title === "Claimed at shutdown");
  expect((await show(`pitest#${task.short_id}`)).issue.metadata[PI_KEYS.subagent]).toBeUndefined();
});

test("a prompt that arrives while a join that fails is running is joined with its own text", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Second prompt's item"]);
  const gate = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  let holding = false;
  asChild();
  const child = await host({ before: (args: string[]) => holding && args[0] === "show" ? (holding = false, asked.resolve(), gate.promise.then(daemonUnavailable)) : undefined });
  await child.event("session_start", { reason: "startup" });
  holding = true;
  const first = child.event("before_agent_start", { prompt: "Look around first", systemPromptOptions: { sections: {} } });
  await asked.promise;
  const prompt: any = { prompt: `Complete "Second prompt's item"`, systemPromptOptions: { sections: {} } };
  const second = child.event("before_agent_start", prompt);
  gate.resolve();
  await Promise.all([first, second]);
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain(delegateRecord(child).ref);
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
});

test("a session that fell back to main in a shared process hands its children the folder of the lead it belongs to", () => keepingEnv(async () => {
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  await lead.init(["Shared fallback work"]);
  const { ref: _ref, ...marker } = JSON.parse(process.env.KATA_PI_PARENT!);
  process.env.PI_SUBAGENT_EXTENSION_BINDINGS = JSON.stringify({ "kata-pi/1": { ...marker, workspace: outside } });
  // Kata does not answer from the child's workspace, so it falls back to a main session.
  const child = await host({ sid: `pi-fallen-${unique()}`, before: (_args: string[], opts: any) => opts?.cwd === outside ? daemonUnavailable() : undefined });
  delete process.env.PI_SUBAGENT_EXTENSION_BINDINGS;
  await child.event("session_start", { reason: "startup" });
  const call: any = { agent: "worker", task: "Look around" };
  await child.event("tool_call", { toolName: "subagent", toolCallId: "nested", input: call });
  expect(call.options.extensionBindings["kata-pi/1"].ends).toBe(lead.sid);
}));

test("a finished child that is opened again and left without a prompt saves no end", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement reopened fixture"]);
  const marker = process.env.KATA_PI_PARENT!;
  const first = await childOf();
  await first.event("before_agent_start", { prompt: "Complete Implement reopened fixture", systemPromptOptions: { sections: {} } });
  said(first, "Only run words.");
  await first.event("session_shutdown", { reason: "quit" });
  leaveChild();
  await leadReads(parent);
  asChild(marker);
  const opened = await host({ sid: first.sid, entries: first.entries });
  await opened.event("session_start", { reason: "resume" });
  await opened.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(0);
});

test("a child that reloads and quits while Kata is away still leaves its end", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement reloaded fixture"]);
  const marker = process.env.KATA_PI_PARENT!;
  let failing = false;
  asChild(marker);
  const first = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await first.event("session_start", { reason: "startup" });
  await first.event("before_agent_start", { prompt: "Complete Implement reloaded fixture", systemPromptOptions: { sections: {} } });
  const { ref: task } = delegateRecord(first);
  said(first, "Run words before the reload.");
  await first.event("session_shutdown", { reason: "reload" });
  const next = await host({ sid: first.sid, entries: first.entries, before: () => failing ? daemonUnavailable() : undefined });
  await next.event("session_start", { reason: "reload" });
  failing = true;
  await next.event("session_shutdown", { reason: "quit" });
  leaveChild();
  failing = false;
  await leadReads(parent);
  await eventually(async () => (await show(task)).comments.filter((c: any) => c.body.includes("Run words before the reload.")).length, 1);
});

test("a long report a child posted with a later run's is not posted again by the lead", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement long fixture"]);
  const marker = process.env.KATA_PI_PARENT!;
  let failing = false;
  asChild(marker);
  const first = await host({ before: () => failing ? daemonUnavailable() : undefined });
  await first.event("session_start", { reason: "startup" });
  await first.event("before_agent_start", { prompt: "Complete Implement long fixture", systemPromptOptions: { sections: {} } });
  const { ref: task } = delegateRecord(first);
  said(first, `Long first run. ${"x".repeat(LIMITS.reportChars)}`);
  failing = true;
  await first.event("session_shutdown", { reason: "quit" });
  failing = false;
  const next = await host({ sid: first.sid, entries: first.entries });
  await next.event("session_start", { reason: "resume" });
  await next.event("before_agent_start", { prompt: "Carry on", systemPromptOptions: { sections: {} } });
  said(next, "Second run words.");
  await next.event("session_shutdown", { reason: "quit" });
  leaveChild();
  expect(readdirSync(endsFolder(parent.sid))).toHaveLength(0);
  await leadReads(parent);
  expect((await show(task)).comments.filter((c: any) => c.body.includes("Long first run."))).toHaveLength(1);
});

const refusesBody = (words: string) => (args: string[]) => args[0] === "comment" && args.some(a => a.includes(words)) ? { code: 3, stdout: "", stderr: JSON.stringify({ error: { code: "validation", message: "this body is refused" } }) } : undefined;
// A run of a child that says `text` and quits. `down`: Kata is away once the run has begun; `refuse`: what Kata refuses it.
async function childRun(marker: string, first: any, text: string, { down, refuse, entries = first?.entries }: { down?: true; refuse?: (args: string[]) => any; entries?: any[] } = {}) {
  let failing = false;
  asChild(marker);
  const child = await host({ ...(first ? { sid: first.sid, entries } : {}), before: (args: string[]) => failing ? daemonUnavailable() : refuse?.(args) });
  await child.event("session_start", { reason: first ? "resume" : "startup" });
  await child.event("before_agent_start", { prompt: first ? "Carry on" : "Complete Implement handed fixture", systemPromptOptions: { sections: {} } });
  said(child, text);
  failing = !!down;
  await child.event("session_shutdown", { reason: "quit" });
  leaveChild();
  return child;
}
async function handingLead(entries?: any[]) {
  const parent = await host(entries ? { entries } : {}); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Implement handed fixture"]);
  return { parent, marker: process.env.KATA_PI_PARENT! };
}
const endFiles = (lead: string) => readdirSync(endsFolder(lead)).filter(name => name.endsWith(".json")).map(name => JSON.parse(readFileSync(path.join(endsFolder(lead), name), "utf8")));

test("a lead takes up the end a child left when a `subagent_wait` or `subagent_status` result arrives", async () => {
  const { parent, marker } = await handingLead();
  for (const toolName of ["subagent_wait", "subagent_status"]) {
    await childRun(marker, undefined, "Waited words.", { down: true });
    expect(endFiles(parent.sid)).toHaveLength(1);
    await parent.event("tool_result", { toolName, toolCallId: toolName, input: {}, content: [{ type: "text", text: "done" }] });
    await eventually(async () => readdirSync(endsFolder(parent.sid)).length, 0);
  }
});

test("an owed answer keeps its end file though an earlier one in the same words landed", async () => {
  const { parent, marker } = await handingLead();
  const first = await childRun(marker, undefined, "Done.");
  const { ref: task } = delegateRecord(first);
  await childRun(marker, first, "Done.", { down: true });
  await childRun(marker, first, "Third run words.", { refuse: args => args[0] === "comment" && args.some(a => a.endsWith("Done.")) ? daemonUnavailable() : undefined });
  expect(endFiles(parent.sid).map(file => file.end.report)).toEqual(["Done."]);
  await leadReads(parent);
  await eventually(async () => (await show(task)).comments.filter((c: any) => c.body.endsWith("Done.")).length, 2);
});

test("a lead that ends as soon as it has read a child's notice of a refused answer still tells it", async () => {
  const atSave: { entries: any[]; files: number }[] = [];
  const entries: any[] = [];
  let lead = "";
  entries.push = (...added: any[]) => {
    const length = Array.prototype.push.apply(entries, added);
    // A finished delegate's record is saved in an entry of its own.
    if (!atSave.length && added.some(entry => entry.data?.record?.earlier?.some((e: any) => e.refused?.includes("this body is refused")))) atSave.push({ entries: structuredClone([...entries]), files: endFiles(lead).length });
    return length;
  };
  const { parent, marker } = await handingLead(entries);
  lead = parent.sid;
  const first = await childRun(marker, undefined, "Refused run words.", { down: true });
  const { ref: task } = delegateRecord(first);
  await childRun(marker, first, "Second run words.", { refuse: refusesBody("Refused run words.") });
  await leadReads(parent);
  const live = [await parent.call({ op: "view" }), await parent.call({ op: "view" })].map(r => r.content[0].text).join("\n");
  expect(live).toContain("this body is refused");
  expect(live).toContain("Refused run words.");
  expect((await show(task)).comments.filter((c: any) => c.body.includes("Refused run words."))).toHaveLength(0);
  // The notice's file was still there when the words were saved, and is gone now.
  expect(atSave[0]?.files).toBe(1);
  expect(endFiles(lead)).toEqual([]);
  const resumed = await host({ sid: lead, entries: atSave[0]!.entries });
  await resumed.event("session_start", { reason: "resume" });
  const told = [await resumed.call({ op: "view" }), await resumed.call({ op: "view" })].map(r => r.content[0].text).join("\n");
  expect(told).toContain("this body is refused");
  expect(told).toContain("Refused run words.");
});

test("a child gives up a refused answer only once its notice is written and the older file is gone", async () => {
  const { parent, marker } = await handingLead();
  const first = await childRun(marker, undefined, "Refused run words.", { down: true });
  const saves: { owes: boolean; files: any[] }[] = [];
  const entries: any[] = [...first.entries];
  entries.push = (...added: any[]) => {
    for (const entry of added) if (entry.customType === "io.kata.pi.delegate") saves.push({ owes: !!entry.data.earlier?.some((e: any) => e.refused), files: endFiles(parent.sid) });
    return Array.prototype.push.apply(entries, added);
  };
  await childRun(marker, first, "Second run words.", { refuse: refusesBody("Refused run words."), entries });
  const gaveUp = saves.findIndex((save, i) => !save.owes && !!saves[i - 1]?.owes);
  expect(gaveUp).toBeGreaterThan(0);
  expect(saves[gaveUp]!.files.map(file => [file.end.recorded, file.record.earlier?.map((e: any) => e.text)])).toEqual([[true, ["Refused run words."]]]);
});

const mcpClose = (ref: string) => ({ ref, reason: "done", message, evidence: [{ type: "test", command: "bun test fixture" }] });

test("a pi child on a ticket is blocked from closing it, over MCP and in bash", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = `pitest#${await issue("Ticket the lead closes")}`;
  await parent.init([`${ref}: do the delegated part`]);
  const child = await childOf();
  const prompt: any = { prompt: `Work on ${ref}.`, systemPromptOptions: { sections: {} } };
  await child.event("before_agent_start", prompt);
  expect(prompt.systemPromptOptions.sections.kata_binding).toContain(ref);
  const input = mcpClose(ref);
  const answer = await child.event("tool_call", { toolName: "mcp__kata__kata_close", input });
  if (!answer?.block) await mcp.call("close", input);
  expect(answer).toEqual({ block: true, reason: leadClosesLine(ref) });
  const command = `kata close '${ref}' --done --message '${message}' --test 'pi child regression'`;
  expect(await child.event("tool_call", { toolName: "bash", input: { command } })).toEqual({ block: true, reason: expect.stringContaining(leadClosesLine(ref)) });
  expect((await show(ref)).issue.status).toBe("open");
  leaveChild();
});

for (const end of ["done", "drop"] as const) test(`a pi child can start and ${end} its own ticket's item in its list, and the ticket stays open and its own`, async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = `pitest#${await issue("Ticket on the child's list")}`, item = `${ref}: do it`;
  await parent.init([`${ref}: do the delegated part`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: `Work on ${ref}.`, systemPromptOptions: { sections: {} } });
  await child.init([item]);
  expect((await child.call({ op: "view" })).content[0].text).not.toContain("delegated to");
  const started = await child.call({ op: "start", task: item });
  expect(started.isError, started.content[0].text).toBeFalsy();
  const before = (await show(ref)).issue;
  const ended = await child.call(end === "done" ? { op: "done", task: item, message, evidence } : { op: "drop", task: item, reason: message });
  expect(ended.isError, ended.content[0].text).toBeFalsy();
  const after = (await show(ref)).issue;
  expect(after.status).toBe("open");
  expect(after.metadata[PI_KEYS.subagent]).toBe(before.metadata[PI_KEYS.subagent]);
  expect(after.metadata["todo.status"]).toBe(end === "done" ? "in_progress" : "pending");
  expect(after.owner).toBe(before.owner);
  leaveChild();
});

test("a pi child that finishes its ticket's blocked item leaves no block on the ticket", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = `pitest#${await issue("Ticket blocked for a while")}`, item = `${ref}: do it`;
  await parent.init([`${ref}: do the delegated part`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: `Work on ${ref}.`, systemPromptOptions: { sections: {} } });
  await child.init([item]);
  await child.call({ op: "start", task: item });
  await child.call({ op: "block", task: item, reason: "Which folder is meant?" });
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("blocked");
  const ended = await child.call({ op: "done", task: item, message, evidence });
  expect(ended.isError, ended.content[0].text).toBeFalsy();
  const { issue: after } = await show(ref);
  expect(after.status).toBe("open");
  expect(after.metadata["todo.status"]).toBe("in_progress");
  expect(["needs-human", "stuck"]).not.toContain(after.metadata["work.attention"]);
  leaveChild();
});

for (const last of ["the PR's", "the other"]) test(`a pi child that finishes its ticket's blocked items leaves a ticket with a PR blocked for the lead (${last} block came last)`, async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = `pitest#${await issue("Ticket with a PR in review")}`, plain = `${ref}: ask about it`, waits = `${ref}: open the PR`;
  await parent.init([`${ref}: do the delegated part`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: `Work on ${ref}.`, systemPromptOptions: { sections: {} } });
  await child.init([plain, waits]);
  const blocks = [{ task: plain, reason: "Which folder is meant?" }, { task: waits, evidence: ["pr:https://github.com/example/repo/pull/7"] }];
  for (const block of last === "the PR's" ? blocks : blocks.toReversed()) await child.call({ op: "block", ...block });
  const { metadata: before } = (await show(ref)).issue;
  expect(before["work.pr_url"]).toContain("pull/7");
  for (const task of [waits, plain]) {
    const ended = await child.call({ op: "done", task, message, evidence });
    expect(ended.isError, ended.content[0].text).toBeFalsy();
  }
  const { issue: after } = await show(ref);
  expect(after.status).toBe("open");
  for (const key of ["todo.status", "todo.wait", "work.pr_url", "work.attention"]) expect(after.metadata[key]).toEqual(before[key]);
  expect(after.metadata["todo.status"]).toBe("blocked");
  leaveChild();
});

test("a pi child told it may close its ticket closes it with the last item of its list", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  const ref = `pitest#${await issue("Ticket the child may close")}`, item = `${ref}: do it`;
  await parent.init([`${ref}: do the delegated part`]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: `Work on ${ref}. Don't leave the Kata issue open.`, systemPromptOptions: { sections: {} } });
  await child.init([item]);
  const ended = await child.call({ op: "done", task: item, message, evidence });
  expect(ended.isError, ended.content[0].text).toBeFalsy();
  expect((await show(ref)).issue.status).toBe("closed");
  leaveChild();
});

test("a pi child on a plan task closes its own issue over MCP", async () => {
  const parent = await host(); await parent.event("session_start", { reason: "startup" });
  await parent.init(["Delegated MCP work"]);
  const child = await childOf();
  await child.event("before_agent_start", { prompt: "Complete Delegated MCP work", systemPromptOptions: { sections: {} } });
  const { ref } = delegateRecord(child);
  const input = mcpClose(ref);
  expect((await child.event("tool_call", { toolName: "mcp__kata__kata_close", input }))?.block).toBeUndefined();
  const closed = await mcp.call("close", input);
  expect(closed.isError, JSON.stringify(closed)).toBeFalsy();
  expect((await show(ref)).issue.status).toBe("closed");
  leaveChild();
});
