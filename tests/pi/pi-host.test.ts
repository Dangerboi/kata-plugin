import { expect, test } from "bun:test";
import fc from "fast-check";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { Value } from "typebox/value";
import { DESCRIPTION, TODO_PARAMS } from "../../core/wording";
import { LIMITS } from "../../plugins/pi/core/limits";
import { eventually, finishes, holdKata, withBound } from "../support/kata-fixture";
import { PR_BLOCK } from "../support/open-pr";
import { siblingThrottle } from "../support/kata-errors";
import { expectRules } from "../support/rules";
import { piFixture } from "./pi-fixture";

// The pi plugin's hooks and todo tool: plan creation and closing, prompt sections, native adapter coexistence and attention, stop reminders and Bash hooks.
const { binary, scratch, cwd, outside, run, show, kata, issue, closesOf, host, asChild, nativeKey, globalRegistry, down, evidence, message } = piFixture();

test("pi plans in the inferred project of an unregistered repo, or the default project with a repo label", async () => {
  const repo = (name: string) => { const dir = path.join(scratch, name); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", `https://github.com/someone/${name}.git`], { cwd: dir }); return dir; };
  const inferred = await host({ cwd: repo("pi-port-inferred") }); await inferred.event("session_start", { reason: "startup" });
  expect(await inferred.init(["Inferred pi task"])).toMatch(/^pi-port-inferred#/);
  expect((await kata(["projects", "list", "--json"])).projects.map((p: any) => p.name)).toContain("pi-port-inferred");
  process.env.KATA_DEFAULT_PROJECT = "pitest";
  const labeled = await host({ cwd: repo("pi-port-labeled") }); await labeled.event("session_start", { reason: "startup" });
  const ref = await labeled.init(["Labeled pi task"]);
  expect(ref).toMatch(/^pitest#/);
  const labeled2 = (await kata(["list", "--project", "pitest", "--label", "pi-port-labeled", "--status", "all", "--json"])).issues;
  expect(labeled2).toHaveLength(2);
  const view = await labeled.call({ op: "view" });
  expect(view.details.phases).toBeUndefined();
});

test("pi exits before registering anything when loaded under OMP", async () => {
  const app = await host({ omp: true });
  expect(app.tool).toBeUndefined(); expect(app.handlers.size).toBe(0); expect(app.commands.size).toBe(0);
});

test("pi's tool schema accepts valid todo calls and rejects malformed ones", async () => {
  const app = await host();
  expect(Value.Check(app.tool.parameters, { op: "init", items: ["A task"] })).toBe(true);
  expect(Value.Check(app.tool.parameters, { op: "init", items: ["A task"], replace: true })).toBe(true);
  expect(Value.Check(app.tool.parameters, { op: "invented" })).toBe(false);
  expect(Value.Check(app.tool.parameters, { op: "done", evidence: "wrong" })).toBe(false);
  expect(Value.Check(app.tool.parameters, { op: "init", list: [{ phase: "Empty", items: [] }] })).toBe(false);
});

const MERGED = "pr:<url> (a merged PR only)";

test("a host with a todo tool says pr: is for a merged PR and blocks an open one; the evidence parameter says to cite the PR in the block's evidence", () => {
  expect(DESCRIPTION).toContain(MERGED);
  expect(DESCRIPTION).toMatch(/an open PR[^.]*: block with a reason/);
  expect(TODO_PARAMS.evidence).toContain(MERGED);
  expect(TODO_PARAMS.evidence).toContain(PR_BLOCK);
});

// The description is in every request, so it holds only what no refusal or result line says when it matters; Kata's general rules are the contract's.
test("the todo description stays short, leaves manual create/claim/close to the tool and the rest of Kata to the contract", () => {
  expect(DESCRIPTION.trim().split(/\s+/).length).toBeLessThan(310);
  expectRules(DESCRIPTION, "never-create-claim", "never-close", "ticket-item-prefix", "delegate-names-item", "leave-open-phrase");
  expect(DESCRIPTION).toContain("follows the contract");
});

test("an init under a named parent nobody owns says so once, and the done that closes the last task says the parent is the agent's to close", async () => {
  const parent = `pitest#${await issue("Named parent nobody owns")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const unowned = `Kata: parent ${parent} has no owner`;
  const started = (await app.call({ op: "init", ref: parent, items: ["First step", "Second step"] })).content[0].text;
  expect(started).toContain(unowned); expect(started).toContain(`kata claim ${parent}`);
  expect(started).not.toContain("no open task left");
  const first = (await app.call({ op: "done", task: "First step", message, evidence })).content[0].text;
  expect(first).not.toContain("Kata: ");
  const last = (await app.call({ op: "done", task: "Second step", message, evidence })).content[0].text;
  expect(last).toContain(`Kata: the plan has no open task left. Parent ${parent}`);
  expect(last).toContain("stays open");
  expect(last).toContain("close it yourself");
  expect(last).not.toContain(unowned);
  expect((await app.call({ op: "view" })).content[0].text).not.toContain("Kata: ");
  expect((await show(parent)).issue.status).toBe("open");
});

test("an init under a named parent the actor owns, and one under an automatic parent, add no parent line", async () => {
  const parent = `pitest#${await issue("Named parent the actor owns")}`;
  await kata(["claim", parent, "--json"]);
  const app = await host(); await app.event("session_start", { reason: "startup" });
  expect((await app.call({ op: "init", ref: parent, items: ["Owned step"] })).content[0].text).not.toContain("has no owner");
  const auto = await host(); await auto.event("session_start", { reason: "startup" });
  await auto.init(["Automatic step"]);
  expect((await auto.call({ op: "done", task: "Automatic step", message, evidence })).content[0].text).not.toContain("Kata: ");
});

test("a plan under a KATA_REF parent nobody owns says so, and the done that closes its last task says the parent stays open", async () => {
  const parent = `pitest#${await issue("KATA_REF parent nobody owns")}`;
  process.env.KATA_REF = parent;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const started = (await app.call({ op: "init", items: ["Only step"] })).content[0].text;
  expect(started).toContain(`Kata: parent ${parent} has no owner`);
  const done = (await app.call({ op: "done", task: "Only step", message, evidence })).content[0].text;
  expect(done).toContain(`Kata: the plan has no open task left. Parent ${parent}`); expect(done).toContain("stays open");
});

const REMOVED = "Removed from the plan: its work is done and it no longer needs to be listed in this plan.";

test("a plan emptied by rm under a named parent says the parent stays open", async () => {
  const parent = `pitest#${await issue("Named parent emptied by rm")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.call({ op: "init", ref: parent, items: ["Only step"] });
  const removed = (await app.call({ op: "rm", task: "Only step", message: REMOVED })).content[0].text;
  expect(removed).toContain(`Kata: the plan has no open task left. Parent ${parent}`); expect(removed).toContain("stays open");
});

test("a task the user appends with /todo starts a new stretch: the model's done of it says the parent stays open again", async () => {
  const parent = `pitest#${await issue("Named parent and an appended task")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const stays = `Kata: the plan has no open task left. Parent ${parent} is not the plugin's, so it stays open`;
  await app.call({ op: "init", ref: parent, items: ["First step"] });
  expect((await app.call({ op: "done", task: "First step", message, evidence })).content[0].text).toContain(stays);
  await app.command("append Second step");
  expect((await app.call({ op: "done", task: "Second step", message, evidence })).content[0].text).toContain(stays);
});

test("a read of the named parent that fails for another reason than an outage leaves its line unsaid for the next result", async () => {
  const parent = `pitest#${await issue("Named parent whose read fails once")}`;
  let failing = true;
  const app = await host({ before: (args: string[], opts: any) => failing && args[0] === "show" && opts.timeout === LIMITS.parentReadMs
    ? { code: 1, stdout: "", stderr: '{"error":{"kind":"internal","code":"internal_error","message":"boom","exit_code":1}}\n' } : undefined });
  await app.event("session_start", { reason: "startup" });
  const unowned = `Kata: parent ${parent} has no owner`;
  expect((await app.call({ op: "init", ref: parent, items: ["First step"] })).content[0].text).not.toContain(unowned);
  failing = false;
  expect((await app.call({ op: "append", items: ["Second step"] })).content[0].text).toContain(unowned);
});

test("a /todo done that leaves no open task does not use up the parent's line: the model's next result says it", async () => {
  const parent = `pitest#${await issue("Named parent and a command")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.call({ op: "init", ref: parent, items: ["First step", "Second step"] });
  await app.call({ op: "done", task: "First step", message, evidence });
  await app.command("done Second step");
  const next = (await app.call({ op: "rm", task: "First step", message: REMOVED })).content[0].text;
  expect(next).toContain(`Kata: the plan has no open task left. Parent ${parent}`); expect(next).toContain("stays open");
});

test("an explicit rm of a task parked on its PR's merge closes it as wontfix", async () => {
  const parent = `pitest#${await issue("Parked task removed")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.call({ op: "init", ref: parent, items: ["Ship feature", "Other"] });
  const child = (await show(parent)).children.find((c: any) => c.title === "Ship feature");
  const ref = `pitest#${child.short_id}`;
  await kata(["meta", "set", ref, "todo.status", "completed", "--json"]);
  await kata(["meta", "set", ref, "work.pr_url", "https://github.com/o/r/pull/9", "--json"]);
  const removed = await app.call({ op: "rm", task: "Ship feature", message: REMOVED });
  expect(removed.isError, removed.content[0]?.text).toBeUndefined();
  expect((await show(ref)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
});

test("a done without proof is refused with the open-PR wording: block it with the PR as evidence", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Open a PR"]);
  const refused = await app.call({ op: "done", task: "Open a PR", message: " ", evidence });
  expect(refused.isError).toBe(true);
  const text = refused.content[0].text;
  expectRules(text, "open-pr");
  expect(text).toContain(PR_BLOCK);
  expect(text).not.toContain("kata meta set");
});

test("pi plans close from real Kata evidence with a typed pi parent exactly once", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const ref = await app.init();
  const parent = (await show(ref)).issue;
  expect(parent.metadata["pi.auto_parent"]).toBe(true);
  expect(parent.metadata["pi.session_id"]).toBe(app.sid);
  expect(parent.metadata["pi.workspace"]).toBe(cwd);
  expect(parent.metadata["omp.auto_parent"]).toBeUndefined();
  expect((await app.call({ op: "done", task: "Implement pi fixture", message: " ", evidence })).isError).toBe(true);
  for (const task of ["Implement pi fixture", "Verify pi fixture"]) expect((await app.call({ op: "done", task, message, evidence })).isError).toBeUndefined();
  await app.event("agent_before_settle", { outcome: "completed", entries: [], context: { contextMessages: [] } });
  await app.event("session_shutdown", { reason: "quit" });
  await app.call({ op: "view" });
  expect((await show(ref)).issue.status).toBe("closed");
  const closes = await closesOf(ref);
  expect(closes).toHaveLength(1);
  expect(closes[0].payload.evidence).toEqual([{ type: "test", command: "bun test fixture" }]);
});

test("pi uses structured prompt sections, preserves other extensions, and caches fallback context", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  process.env.KATA_INBOX_USER = "pi-builder/lead";
  const app = await host(); await app.event("session_start", { reason: "startup" }); const ref = await app.init();
  await app.event("before_agent_start", { systemPromptOptions: { sections: {} } });
  await app.contextReady;
  const prompt = { systemPrompt: "immutable host prompt", systemPromptOptions: { sections: { authored: "keep me" } } };
  Object.defineProperty(prompt, "systemPrompt", { value: prompt.systemPrompt, writable: false });
  expect(await app.event("before_agent_start", prompt)).toBeUndefined();
  const sections = prompt.systemPromptOptions.sections as any;
  expect(sections.authored).toBe("keep me"); expect(sections.kata_todo).toContain(ref);
  const contract = JSON.parse((await run(["agent-contract-hook", "--source", "kata-agent-contract-hook"])).stdout).hookSpecificOutput.additionalContext;
  expect(sections.kata_contract).toBe(contract);
  await app.event("before_agent_start", prompt);
  expect(app.calls.filter(a => a[0] === "agent-contract-hook")).toHaveLength(1);
  expect(app.calls.filter(a => a[0] === "inbox")).toHaveLength(3);
});

test("pi hands the plan section on only when the plan changed outside the model's todo calls", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const prompt = async () => { const event: any = { systemPromptOptions: { sections: {} } }; await app.event("before_agent_start", event); return event.systemPromptOptions.sections.kata_todo as string | undefined; };
  expect(await prompt()).toBeUndefined();
  const ref = await app.init(["Hold the plan"]);
  expect(await prompt()).toBeUndefined();
  await app.call({ op: "append", items: ["Second item"] });
  expect(await prompt()).toBeUndefined();
  const child = (await show(ref)).children.find((c: any) => c.title === "Hold the plan");
  await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--json"]);
  await app.event("session_tree");
  const back = await prompt();
  expect(back).toContain("Second item");
  expect(back).toContain("[x] Hold the plan");
  await app.event("session_compact", {});
  expect(await prompt()).toContain("Second item");
});

// A delegate of another process (a pi child) closes its task there: this session's memory still holds the task as delegated.
async function delegated(app: Awaited<ReturnType<typeof host>>) {
  const ref = await app.init(["Closed by a child", "Still to do"]);
  const child = (await show(ref)).children.find((c: any) => c.title === "Closed by a child");
  await kata(["meta", "set", child.short_id, "omp.subagent_id", `omp-${child.short_id}`, "--json"]);
  await kata(["meta", "set", child.short_id, "teammate", `omp-worker-${child.short_id}`, "--json"]);
  expect((await app.call({ op: "view" })).content[0].text).toMatch(/\[\/\] Closed by a child .* — delegated/);
  return { child, ref, teammate: `omp-worker-${child.short_id}` };
}
const sectionOf = (app: Awaited<ReturnType<typeof host>>) => async () => { const event: any = { systemPromptOptions: { sections: {} } }; await app.event("before_agent_start", event); return event.systemPromptOptions.sections.kata_todo as string | undefined; };

test("pi reads the plan from Kata before it builds the plan section, so a task its delegate closed elsewhere shows as done, not delegated", async () => {
  await withBound(LIMITS, 10000, async () => {
    process.env.KATA_PI_LIVE_INBOX = "0";
    const app = await host(); await app.event("session_start", { reason: "startup" });
    const prompt = sectionOf(app);
    await prompt();
    const { child, teammate } = await delegated(app);
    expect(await prompt()).toBeUndefined();
    await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", teammate, "--json"]);
    const section = await prompt();
    expect(section).toMatch(/\[x\] Closed by a child/);
    expect(section).not.toContain("delegated");
  });
});

test("pi reads Kata for the plan section only while a task is open and delegated: an own task in progress costs no read", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Own task", "Other task"]);
  const before = app.calls.length;
  await sectionOf(app)();
  expect(app.calls.slice(before).filter(a => a[0] === "show")).toEqual([]);
});

// A compaction makes the section due, and the read that precedes it fails or runs out: no section is sent rather than the stale one.
test("a plan section whose read fails is not sent from memory, and the next prompt sends it once the read answers", async () => {
  await withBound(LIMITS, 10000, async () => {
    process.env.KATA_PI_LIVE_INBOX = "0";
    let away = false;
    const app = await host({ before: (args: string[]) => away && args[0] === "show" ? down() : undefined }); await app.event("session_start", { reason: "startup" });
    const prompt = sectionOf(app);
    await prompt();
    const { child, teammate } = await delegated(app);
    expect(await prompt()).toBeUndefined();
    await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", teammate, "--json"]);
    await app.event("session_compact", {});
    away = true;
    expect(await prompt()).toBeUndefined();
    away = false;
    const section = await prompt();
    expect(section).toMatch(/\[x\] Closed by a child/);
  });
});

test("a plan section whose read runs out is not sent from memory either", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let hold = false;
  const app = await host({ before: async (args: string[]) => { if (hold && args[0] === "show") await held; return undefined; } }); await app.event("session_start", { reason: "startup" });
  const prompt = sectionOf(app);
  await prompt();
  const { child, teammate } = await delegated(app);
  expect(await prompt()).toBeUndefined();
  await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", teammate, "--json"]);
  await app.event("session_compact", {});
  hold = true;
  expect(await prompt()).toBeUndefined();
  hold = false; release();
  await app.event("session_compact", {});
  await withBound(LIMITS, 10000, async () => expect(await prompt()).toMatch(/\[x\] Closed by a child/));
});

test("a replay after an outage starts no task that a local block, drop or rm left unstarted", async () => {
  const dir = path.join(scratch, "pi-replay-no-start"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-replay-no-start.git"], { cwd: dir });
  let offline = true;
  const app = await host({ cwd: dir, before: () => offline ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  await app.init(["First", "Second", "Third"]);
  await app.call({ op: "done", task: "First", message, evidence });
  await app.call({ op: "block", task: "Second", reason: "Waiting for a reply" });
  offline = false;
  await app.call({ op: "append", items: ["Online again"] });
  const parent = (await kata(["list", "--project", "pi-replay-no-start", "--status", "all", "--json"])).issues.find((i: any) => !["First", "Second", "Third", "Online again"].includes(i.title));
  const children = (await show(`pi-replay-no-start#${parent.short_id}`)).children;
  expect(children.find((c: any) => c.title === "Third").metadata["todo.status"]).not.toBe("in_progress");
  expect(children.filter((c: any) => c.metadata["todo.status"] === "in_progress")).toEqual([]);
});

test("a child replayed from a local plan has no body", async () => {
  const dir = path.join(scratch, "pi-replay-body"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-replay-body.git"], { cwd: dir });
  let offline = true;
  const app = await host({ cwd: dir, before: () => offline ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  await app.init(["Replayed body"]);
  offline = false;
  await app.call({ op: "append", items: ["Online body"] });
  const parent = (await kata(["list", "--project", "pi-replay-body", "--status", "all", "--json"])).issues.find((i: any) => !["Replayed body", "Online body"].includes(i.title));
  const ref = `pi-replay-body#${parent.short_id}`;
  const child = (await show(ref)).children.find((c: any) => c.title === "Replayed body");
  expect(child.body ?? "").toBe("");
});

test("a refused init leaves no cited ticket for a later replayed local item to skip", async () => {
  const dir = path.join(scratch, "pi-replay-cite"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-replay-cite.git"], { cwd: dir });
  let offline = true, probeDown = false;
  const app = await host({ cwd: dir, before: (args: string[]) => offline || (probeDown && args[0] === "list" && args.includes("--limit")) ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  const ticket = `pitest#${await issue("Ticket a replayed item cites")}`;
  const item = `Review the gaps (${ticket})`;
  await app.init([item]);
  // Kata answers this call except its replay probe, so the call refuses after it read the ticket it cites.
  offline = false; probeDown = true;
  expect((await app.call({ op: "init", items: [`${ticket}: take it`] })).isError).toBe(true);
  probeDown = false;
  await app.call({ op: "append", items: ["Online again"] });
  const parent = (await kata(["list", "--project", "pi-replay-cite", "--status", "all", "--json"])).issues.find((i: any) => ![item, "Online again"].includes(i.title));
  const child = (await show(`pi-replay-cite#${parent.short_id}`)).children.find((c: any) => c.title === item);
  expect(JSON.stringify((await show(`pi-replay-cite#${child.short_id}`)).links ?? [])).toContain(ticket.split("#")[1]);
});

for (const [scope, workspace, enabled, expected] of [
  ["user", "", true, true], ["project", cwd, true, true],
  ["project", path.dirname(cwd), true, true], ["project", cwd + "-sibling", true, false],
  ["project", outside, true, false], ["project", cwd, false, false],
] as const) test(`native adapter coexistence: ${scope} ${workspace} contract=${enabled}`, async () => {
  globalRegistry[nativeKey].adapters.set("native", { options: { scope, workspace, contract: enabled } });
  const app = await host(); await app.event("session_start", { reason: "startup" }); await app.init(["Native coexistence task"]);
  const prompt = { systemPromptOptions: { sections: { kata_contract: "native contract", kata_inbox: "native inbox" } } };
  await app.event("before_agent_start", prompt);
  expect(app.calls.some(a => a[0] === "agent-contract-hook")).toBe(!expected);
  if (expected) expect(prompt.systemPromptOptions.sections).toMatchObject({ kata_contract: "native contract", kata_inbox: "native inbox" });
  expect((prompt.systemPromptOptions.sections as any).kata_todo).toContain("Native coexistence task");
});

test("native adapter loaded after our factory still prevents duplicate contract fetching", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  globalRegistry[nativeKey].adapters.set("late", { options: { scope: "user", contract: true } });
  await app.event("before_agent_start", { systemPromptOptions: { sections: {} } });
  expect(app.calls.some(a => a[0] === "agent-contract-hook" || a[0] === "inbox")).toBe(false);
});

const shellResult = (app: any, command: string, text = "ok", extra: Record<string, unknown> = {}) =>
  app.event("tool_result", { toolName: "bash", input: { command }, isError: false, content: [{ type: "text", text }], ...extra });
const seenLine = (refused: any) => (refused.content[0].text as string).split("\n").find(line => line.startsWith("Kata: seen since"));

test("a task replayed from a local plan lists the passing runs the shell made while Kata was down", async () => {
  const dir = path.join(scratch, "pi-seen-replay"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-seen-replay.git"], { cwd: dir });
  let offline = true;
  const app = await host({ cwd: dir, before: () => offline ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  await app.init(["Replayed started", "Replayed idle"]);
  await app.call({ op: "start", task: "Replayed started" });
  await shellResult(app, "bun test");
  offline = false;
  await app.call({ op: "append", items: ["Online again"] });
  for (const task of ["Replayed started", "Replayed idle"]) {
    const refused = await app.call({ op: "done", task, message: "Committed the change after checking the fixture end to end.", evidence: [] });
    expect(refused.isError, task).toBe(true);
    expect(seenLine(refused), task).toStartWith("Kata: seen since");
    expect(seenLine(refused), task).toContain("test:bun test (exit 0)");
  }
});

test("a shell result that comes in under another session's id is not recorded for the current session", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Stray task"]);
  await app.call({ op: "start", task: "Stray task" });
  const stale = { ...app.ctx, sessionManager: { ...app.ctx.sessionManager, getSessionId: () => "an-earlier-session" } };
  await app.event("tool_result", { toolName: "bash", input: { command: "bun test" }, isError: false, content: [{ type: "text", text: "ok" }] }, stale);
  const refused = await app.call({ op: "done", task: "Stray task", message: "Committed the change after checking the fixture end to end.", evidence: [] });
  expect(refused.isError).toBe(true);
  expect(seenLine(refused)).toBeUndefined();
});

test("a refused done names the commit git printed and not a failed run, in the shapes git prints it", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Commit task"]);
  await app.call({ op: "start", task: "Commit task" });
  await shellResult(app, "git commit -m x", "[main abc1234] x\n 1 file changed");
  await shellResult(app, "git commit -m x", "[main (root-commit) def5678] x");
  await shellResult(app, "git commit -m x", "[detached HEAD 0123abc] x");
  await shellResult(app, "git commit -m x", "[INFO] hook ran\n 1 file changed");
  await shellResult(app, "git commit -m x", "fatal: nothing to commit", { isError: true });
  await shellResult(app, "bun test", "failed", { isError: true });
  const refused = await app.call({ op: "done", task: "Commit task", message: "Committed the change after checking the fixture end to end.", evidence: [] });
  expect(refused.isError).toBe(true);
  expect(seenLine(refused)).toStartWith("Kata: seen since");
  expect(seenLine(refused)).toMatch(/: commit:0123abc, commit:def5678, commit:abc1234\./);
});

test("a commit whose [branch sha] line the output lost lists nothing", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Quiet commit"]);
  await app.call({ op: "start", task: "Quiet commit" });
  await shellResult(app, "git commit --quiet -m x", "");
  expect(seenLine(await app.call({ op: "done", task: "Quiet commit", message, evidence: [] }))).toBeUndefined();
});

test("a resumed session starts with no record of the shell's runs", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Record task"]);
  await app.call({ op: "start", task: "Record task" });
  await shellResult(app, "pnpm test");
  expect(seenLine(await app.call({ op: "done", task: "Record task", message, evidence: [] }))).toContain("test:pnpm test (exit 0)");
  const resumed = await host({ cwd: outside, before: down, sid: app.sid, entries: JSON.parse(JSON.stringify(app.entries)) });
  await resumed.event("session_start", { reason: "resume" });
  expect(seenLine(await resumed.call({ op: "done", task: "Record task", message, evidence: [] }))).toBeUndefined();
});

test("a /tree move keeps the record of the shell's runs, and a session of the same process that starts new has none", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.init(["Carried task"]);
  await app.call({ op: "start", task: "Carried task" });
  await shellResult(app, "pnpm test");
  await app.event("session_tree");
  expect(seenLine(await app.call({ op: "done", task: "Carried task", message, evidence: [] }))).toContain("test:pnpm test (exit 0)");
  const fresh = { ...app.ctx, sessionManager: { ...app.ctx.sessionManager, getSessionId: () => `${app.sid}-new`, getHeader: () => undefined } };
  await app.event("session_start", { reason: "new" }, fresh);
  const inFresh = (params: any) => app.tool.execute("fixture", params, undefined, undefined, fresh);
  await inFresh({ op: "init", items: ["Fresh task"] });
  await inFresh({ op: "start", task: "Fresh task" });
  expect(seenLine(await inFresh({ op: "done", task: "Fresh task", message, evidence: [] }))).toBeUndefined();
});

test("pi never performs session attention or registers OMP lifecycle handlers", async () => {
  const ref = await issue("Explicit pi parent");
  await kata(["claim", ref, "--json"]); process.env.KATA_REF = ref;
  const app = await host();
  for (const reason of ["startup", "reload", "new", "resume", "fork"]) {
    await app.event("session_start", { reason }); await app.event("session_shutdown", { reason });
  }
  await app.event("session_shutdown", { reason: "quit" }); await app.call({ op: "view" });
  expect(app.calls.some(a => a[0] === "meta" && a[3]?.startsWith("work."))).toBe(false);
  expect(app.calls.some(a => a[0] === "agent-hook")).toBe(false);
  for (const name of ["session_stop", "session_switch", "session_branch", "before_subagent_spawn"]) expect(app.handlers.has(name)).toBe(false);
});

test("pi leaves native attention baselines and the main ref to the native adapter", async () => {
  const ref = await issue("Native-owned pi attention");
  await fc.assert(fc.asyncProperty(
    fc.constantFrom("startup", "reload", "new", "resume", "fork"),
    fc.constantFrom("user", "project"),
    fc.constantFrom("absent", "live", "ended"),
    async (reason, scope, previous) => {
      process.env.KATA_REF = ref;
      delete process.env.KATA_PI_PARENT;
      const active = new Map();
      const baseline = { id: "native-session", ref, ended: previous === "ended" };
      if (previous !== "absent") active.set(cwd, baseline);
      globalRegistry[nativeKey] = { adapters: new Map([["native", { options: { scope, workspace: cwd, attention: true, executable: binary } }]]), active };
      const app = await host(); await app.event("session_start", { reason });
      expect(process.env.KATA_REF).toBe(ref);
      expect(active.size).toBe(previous === "absent" ? 0 : 1);
      expect(active.get(cwd)).toBe(previous === "absent" ? undefined : baseline);
      expect(baseline).toEqual({ id: "native-session", ref, ended: previous === "ended" });
      await app.event("session_shutdown", { reason: "quit" });
    },
  ), { numRuns: 12, seed: 251025, examples: [["startup", "user", "absent"]] });
});

test("pi resumes matching session state and reconciles after tree navigation", async () => {
  const app = await host(); const ref = await app.init(["Task across resume"]);
  const resumed = await host({ sid: app.sid, entries: app.entries });
  await resumed.event("session_start", { reason: "resume" });
  expect((await resumed.call({ op: "view" })).details.kata.parent).toBe(ref);
  const child = (await show(ref)).children[0];
  await kata(["close", child.short_id, "--done", "--message", message, "--test", "external pi verifier", "--json"]);
  await resumed.event("session_tree"); await resumed.call({ op: "view" });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("pi /todo is a registered command: a view goes to the person through notify, a change keeps the custom message", async () => {
  const app = await host({ hasUI: false, mode: "print" }); const ref = await app.init(["Command task"]);
  await app.command("");
  expect(app.messages).toEqual([]);
  expect(String(app.notices.at(-1)[0])).toContain(ref);
  await app.command("done Command task"); expect((await show(ref)).issue.status).toBe("closed");
  expect(app.messages).toHaveLength(1);
  expect(app.messages[0][0]).toMatchObject({ customType: "kata.todo.command", display: true });
  expect(app.widgets).toEqual([]);
});

test("a /todo that changes the plan counts as delivery: the next prompt repeats nothing until the plan changes again", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const prompt = async () => { const event: any = { systemPromptOptions: { sections: {} } }; await app.event("before_agent_start", event); return event.systemPromptOptions.sections.kata_todo as string | undefined; };
  expect(await prompt()).toBeUndefined();
  const ref = await app.init(["First step"]);
  expect(await prompt()).toBeUndefined();
  await app.command("append Added by the person");
  expect(app.messages).toHaveLength(1);
  expect(await prompt()).toBeUndefined();
  await app.command("");
  expect(app.messages).toHaveLength(1);
  expect(await prompt()).toBeUndefined();
  const child = (await show(ref)).children.find((c: any) => c.title === "First step");
  await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--json"]);
  await app.event("session_tree");
  expect(await prompt()).toContain("Added by the person");
});

test("a refused /todo op marks nothing held and hides no later change", async () => {
  process.env.KATA_PI_LIVE_INBOX = "0";
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const prompt = async () => { const event: any = { systemPromptOptions: { sections: {} } }; await app.event("before_agent_start", event); return event.systemPromptOptions.sections.kata_todo as string | undefined; };
  expect(await prompt()).toBeUndefined();
  const ref = await app.init(["First step", "Second step"]);
  expect(await prompt()).toBeUndefined();
  const child = (await show(ref)).children.find((c: any) => c.title === "First step");
  await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--json"]);
  await app.event("session_tree");
  await app.command("done No such task");
  expect(app.messages).toEqual([]);
  expect(await prompt()).toContain("Second step");
});

test("pi stop reminder appends a hidden message, preserves entries, and has a finite progress budget", async () => {
  const app = await host(); await app.init(["Finish pending work"]);
  const entries = [{ type: "custom", customType: "authored", data: "keep" }];
  const event = { outcome: "completed", entries, context: { contextMessages: [{ role: "assistant", content: [{ type: "text", text: "Implemented part of it." }] }] } };
  const first = await app.event("agent_before_settle", event);
  expect(first.continue).toBe(true); expect(first.entries[0]).toEqual(entries[0]); expect(entries).toHaveLength(1);
  expect(first.entries[1]).toMatchObject({ type: "custom_message", customType: "kata.todo.reminder", display: false });
  expect(first.entries[1].content).toContain("Finish pending work");
  expect(await app.event("agent_before_settle", event)).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    await app.event("tool_result", { toolName: "read", isError: false });
    expect(!!await app.event("agent_before_settle", event)).toBe(i < 2);
  }
});

for (const mode of ["question", "aborted", "error", "blocked"]) test(`pi stop reminder respects ${mode}`, async () => {
  const app = await host(); await app.init(["Respect the stop boundary"]);
  if (mode === "blocked") await app.call({ op: "block", reason: "Waiting for user input" });
  const result = await app.event("agent_before_settle", { outcome: mode === "error" || mode === "aborted" ? mode : "completed", entries: [], context: { contextMessages: [{ role: "assistant", content: mode === "question" ? "What should I do?" : "Stopping here." }] } });
  expect(result).toBeUndefined();
});

test("pi mutates Bash input in place to use the selected executable without changing identity or quoted data", async () => {
  const app = await host();
  const input = { command: "echo 'kata claim prose'; kata claim pitest#abcd --teammate author; cat <<'END'\nkata close quoted\nEND" };
  const result = await app.event("tool_call", { toolName: "bash", input });
  expect(result).toBeUndefined(); expect(input.command).toContain(`'${binary}' claim pitest#abcd --teammate author`);
  expect(input.command).toContain("echo 'kata claim prose'"); expect(input.command).toContain("\nkata close quoted\n");
});

test("pi refuses a write or commit that names a ref of the plan until KATA_REF_GUARD is off", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const ref = await app.init(["Guarded pi task"]);
  const write = (content: string, file = path.join(cwd, "notes.ts")) => app.event("tool_call", { toolName: "write", input: { path: file, content } });
  const refused = await write(`// tracked as ${ref}`);
  expect(refused).toMatchObject({ block: true });
  expect(refused.reason).toContain(ref);
  expect(refused.reason).toContain("where Kata refs do not resolve");
  expect(refused.reason).not.toContain("KATA_REF_GUARD");
  expect(await app.event("tool_call", { toolName: "edit", input: { path: path.join(cwd, "a.ts"), edits: [{ oldText: "x", newText: `// ${ref}` }] } })).toMatchObject({ block: true });
  expect(await app.event("tool_call", { toolName: "bash", input: { command: `git commit -m "fix ${ref}"` } })).toMatchObject({ block: true });
  expect(await write("// tracked as README.md#tasks")).toBeUndefined();
  expect(await write(ref, path.join(outside, "notes.ts"))).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "bash", input: { command: `kata comment ${ref} -m "note ${ref}"` } })).toBeUndefined();
  // A claim of a shell variable names nothing: the literal word is no ref.
  await app.event("tool_result", { toolName: "bash", isError: false, input: { command: 'kata claim "$ref"' }, content: [] });
  expect(await write("echo $ref; echo ${ref}")).toBeUndefined();
  process.env.KATA_REF_GUARD = "0";
  expect(await write(`// tracked as ${ref}`)).toBeUndefined();
});

test("pi's ref guard is off for KATA_REF_GUARD false and no, in any case", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const ref = await app.init(["Guard spelling task"]);
  const write = () => app.event("tool_call", { toolName: "write", input: { path: path.join(cwd, "notes.ts"), content: `// ${ref}` } });
  try {
    for (const value of ["false", "no", " No ", "FALSE"]) { process.env.KATA_REF_GUARD = value; expect(await write(), value).toBeUndefined(); }
    process.env.KATA_REF_GUARD = "maybe";
    expect(await write()).toMatchObject({ block: true });
  } finally { delete process.env.KATA_REF_GUARD; }
});

test("pi adopts a successful Bash claim using isError without OMP exitCode details", async () => {
  const ref = await issue("Pi adopted parent");
  await kata(["claim", ref, "--json"]);
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref}` }, isError: false, details: {} });
  expect((await app.call({ op: "view" })).details.kata.parent).toBe(`pitest#${ref}`);
});

test("pi keeps an unreachable Kata local and failures quiet with bounded hooks", async () => {
  const app = await host({ cwd: outside, before: down }); await app.event("session_start", { reason: "startup" });
  await app.init(["Local pi task"]);
  expect((await app.call({ op: "done" })).isError).toBeUndefined();
  const prompt = { systemPromptOptions: { sections: {} } };
  await app.event("before_agent_start", prompt);
  expect(prompt.systemPromptOptions.sections).toEqual({});
  expect(app.calls.some(a => ["create", "claim", "meta", "close"].includes(a[0]))).toBe(false);
  // Kata does not answer until the test lets it: the hooks must return on their own bound, not on Kata's answer.
  const held = holdKata(() => true, () => ({ code: 1, stdout: "", stderr: "offline" }));
  const slow = await host({ before: held.before });
  try {
    expect(await finishes((async () => { await slow.event("session_start", { reason: "startup" }); await slow.event("before_agent_start", { systemPromptOptions: { sections: {} } }); })())).toBe(true);
    expect(held.held).toBeGreaterThan(0);
    expect(slow.notices).toEqual([]);
  } finally { held.release(); }
});

const missing = () => { throw Object.assign(new Error("spawn kata ENOENT"), { code: "ENOENT" }); };
const tooOld = (args: string[]) => args[0] === "version" ? { code: 0, stdout: '{"kata_api_version":1,"version":"0.23.9"}', stderr: "" } : undefined;
const warnings = (app: any) => app.notices.filter((n: any[]) => n[1] === "warning").map((n: any[]) => String(n[0]));
const SETUP = /cannot be started|below the minimum|Kata is unreachable/;

test("pi shows one startup notice with the fix when Kata cannot run, is too old or is unreachable", async () => {
  const cannot = await host({ cwd: outside, before: missing }); await cannot.event("session_start", { reason: "startup" });
  await eventually(async () => warnings(cannot).length, 1);
  expect(warnings(cannot)[0]).toMatch(/cannot be started/);
  expect(warnings(cannot)[0]).toContain("KATA_PI_EXECUTABLE");
  expect(warnings(cannot)[0]).toEndWith("/kata status for more.");
  const old = await host({ cwd: outside, before: tooOld }); await old.event("session_start", { reason: "startup" });
  await eventually(async () => warnings(old).length, 1);
  expect(warnings(old)[0]).toMatch(/below the minimum 0\.24\.0/);
  expect(warnings(old)[0]).toContain("Upgrade Kata");
  const unreachable = await host({ cwd: outside, before: down }); await unreachable.event("session_start", { reason: "startup" });
  await eventually(async () => warnings(unreachable).length, 1);
  expect(warnings(unreachable)[0]).toMatch(/Kata is unreachable/);
  expect(warnings(unreachable)[0]).toContain("kata doctor");
  // The first todo call after the notice does not repeat it.
  await unreachable.init(["Local pi task"]);
  expect(warnings(unreachable).filter((w: string) => /unreachable/.test(w))).toHaveLength(1);
});

test("pi's exec reports an executable it cannot spawn as exit 1 with the error text: the notice and status name the install fix, not a version problem", async () => {
  const spawnFailure = () => ({ code: 1, stdout: "", stderr: "spawn /nonexistent/kata ENOENT" });
  const app = await host({ cwd: outside, before: spawnFailure }); await app.event("session_start", { reason: "startup" });
  await eventually(async () => warnings(app).length, 1);
  expect(warnings(app)[0]).toMatch(/cannot be started/);
  expect(warnings(app)[0]).toContain("Install Kata 0.24.0 or later, or set KATA_PI_EXECUTABLE");
  expect(warnings(app)[0]).not.toContain("versioned release");
  await app.commands.get("kata").handler("status", app.ctx);
  const status = String(app.notices.filter((n: any[]) => n[1] === "info").at(-1)?.[0]);
  expect(status).toMatch(/\nNext: Install Kata 0\.24\.0 or later, or set KATA_PI_EXECUTABLE/);
  expect(status).not.toContain("versioned release");
});

test("a session switched while the startup check waits for Kata gets no startup notice from the old session, and one outage warning in all", async () => {
  const held = holdKata(args => args[0] === "list", down);
  const app = await host({ cwd: outside, before: held.before });
  await app.event("session_start", { reason: "startup" });
  await held.entered;
  const next = { ...app.ctx, sessionManager: { ...app.ctx.sessionManager, getSessionId: () => `${app.sid}-new` } };
  await app.event("session_start", { reason: "new" }, next);
  const planned = app.tool.execute("fixture", { op: "init", items: ["Local pi task"] }, undefined, undefined, next);
  held.release();
  await planned;
  await Bun.sleep(200);
  expect(warnings(app).filter((w: string) => /unreachable/.test(w))).toHaveLength(1);
  expect(warnings(app).filter((w: string) => /\/kata status for more\.$/.test(w))).toEqual([]);
});

test("a release problem found while the session is being switched is told to the session now in front", async () => {
  const held = holdKata(args => args[0] === "version", () => ({ code: 0, stdout: '{"kata_api_version":1,"version":"0.23.9"}', stderr: "" }));
  const app = await host({ cwd: outside, before: held.before });
  await app.event("session_start", { reason: "startup" });
  await held.entered;
  const next = { ...app.ctx, ui: { ...app.ctx.ui, notify: (...args: any[]) => app.notices.push(["NEW", ...args]) }, sessionManager: { ...app.ctx.sessionManager, getSessionId: () => `${app.sid}-new` } };
  await app.event("session_start", { reason: "new" }, next);
  held.release();
  await eventually(async () => app.notices.filter((n: any[]) => /below the minimum/.test(String(n[0] === "NEW" ? n[1] : n[0]))).length, 1);
  await Bun.sleep(150);
  const told = app.notices.filter((n: any[]) => /below the minimum/.test(String(n[0] === "NEW" ? n[1] : n[0])));
  expect(told).toHaveLength(1);
  expect(told[0]![0]).toBe("NEW");
});

test("pi shows no startup notice when Kata answers, for other session reasons, a child or a host with no UI", async () => {
  const healthy = await host({ cwd: outside }); await healthy.event("session_start", { reason: "startup" });
  await eventually(async () => healthy.calls.some(a => a[0] === "list"), true);
  await Bun.sleep(50);
  for (const reason of ["reload", "new", "resume", "fork"]) {
    const app = await host({ cwd: outside, before: missing }); await app.event("session_start", { reason });
    await Bun.sleep(50);
    expect(warnings(app).filter((w: string) => SETUP.test(w)), reason).toEqual([]);
  }
  const headless = await host({ cwd: outside, before: missing, hasUI: false }); await headless.event("session_start", { reason: "startup" });
  await Bun.sleep(50);
  expect(headless.notices).toEqual([]);
  const lead = await host({ cwd: outside }); await lead.event("session_start", { reason: "startup" });
  asChild();
  const child = await host({ cwd: outside, before: missing }); await child.event("session_start", { reason: "startup" });
  await Bun.sleep(50);
  expect(warnings(child).filter((w: string) => SETUP.test(w))).toEqual([]);
  expect(healthy.notices.filter((n: any[]) => SETUP.test(String(n[0])))).toEqual([]);
  delete process.env.KATA_PI_PARENT;
});

test("a task completed in a local plan with a short message and evidence is replayed as a close with the extended text", async () => {
  const dir = path.join(scratch, "pi-short-replay"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-short-replay.git"], { cwd: dir });
  let offline = true;
  const app = await host({ cwd: dir, before: () => offline ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  await app.init(["Written offline", "Also offline"]);
  expect((await app.call({ op: "done", task: "Written offline", message: "Fixed it", evidence: ["test:bun test"] })).isError).toBeUndefined();
  offline = false;
  await app.call({ op: "append", items: ["Online again"] });
  const parent = (await kata(["list", "--project", "pi-short-replay", "--status", "all", "--json"])).issues.find((i: any) => i.title !== "Written offline" && i.title !== "Also offline" && i.title !== "Online again");
  const child = (await show(`pi-short-replay#${parent.short_id}`)).children.find((c: any) => c.title === "Written offline");
  expect(child.status).toBe("closed");
  expect((await kata(["events", "--project", "pi-short-replay", "--json"])).events.find((e: any) => e.type === "issue.closed" && e.issue_short_id === child.short_id).payload.message).toBe(`Fixed it; verified by test:bun test (task: Written offline; pi-short-replay#${child.short_id})`);
});

test("a done with a short message in pi records the message, evidence and title once, and 40 characters or more is sent as written", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Update README link", "Long message"]);
  const kids = (await show(parent)).children;
  const id = (title: string) => kids.find((c: any) => c.title === title).short_id;
  expect((await app.call({ op: "done", task: "Update README link", message: "Fixed link", evidence: ["test:bun test"] })).isError).toBeUndefined();
  expect((await app.call({ op: "done", task: "Long message", message, evidence })).isError).toBeUndefined();
  expect((await closesOf(id("Update README link")))[0].payload.message).toBe(`Fixed link; verified by test:bun test (task: Update README link; ${parent.split("#")[0]}#${id("Update README link")})`);
  expect((await closesOf(id("Long message")))[0].payload.message).toStartWith(`${message} (task: Long message;`);
});

for (const order of ["plugin-first", "native-first"]) test(`real native adapter preserves parent attention with ${order}`, async () => {
  const ref = await issue("Real native ordering parent");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  globalRegistry[nativeKey] = {adapters:new Map(), active:new Map()};
  const nativeCwd = realpathSync(cwd);
  const app = await host({nativeOrder:order, cwd:nativeCwd}); await app.event("session_start", {reason:"startup"});
  expect(globalRegistry[nativeKey].active.get(nativeCwd).ref).toBe(`pitest#${ref}`);
  expect(process.env.KATA_REF).toBe(`pitest#${ref}`);
  expect(globalRegistry[nativeKey].active.get(nativeCwd).startAttempted).toBe(true);
  const baseline = (await show(ref)).issue.metadata;
  expect(baseline["work.attention"]).toBe("ok");
  asChild();
  globalRegistry[nativeKey]={adapters:new Map(),active:new Map()};
  const child=await host({nativeOrder:order, cwd:nativeCwd}); await child.event("session_start",{reason:"startup"});
  expect(globalRegistry[nativeKey].active.get(nativeCwd).ref).toBe("");
  await child.event("session_shutdown",{reason:"quit"});
  expect((await show(ref)).issue.metadata).toEqual(baseline);
  expect(child.calls.filter(a => a[1] === "attention-native")).toEqual([]);
});

const attentionCalls = (app: any) => app.calls.filter((a: string[]) => a[1] === "attention-native").map((a: string[]) => [a[3], a[a.indexOf("--ref") + 1]]);
test("real native adapter sends no attention end for a session without KATA_REF when the plugin loads first", async () => {
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const nativeCwd = realpathSync(cwd);
  const app = await host({ nativeOrder: "plugin-first", cwd: nativeCwd }); await app.event("session_start", { reason: "startup" });
  expect(globalRegistry[nativeKey].active.get(nativeCwd).ref).toBe("");
  await app.event("session_shutdown", { reason: "quit" });
  expect(attentionCalls(app)).toEqual([]);
});

test("real native adapter starts and ends attention once each on the lead's issue with KATA_REF", async () => {
  const ref = await issue("Real native attention lead");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const nativeCwd = realpathSync(cwd);
  const app = await host({ nativeOrder: "plugin-first", cwd: nativeCwd }); await app.event("session_start", { reason: "startup" });
  await app.event("session_shutdown", { reason: "quit" });
  expect(attentionCalls(app)).toEqual([["start", `pitest#${ref}`], ["end", `pitest#${ref}`]]);
});

test("pi learns lone issue output", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const call = (command: string) => app.event("tool_call", { toolName: "bash", input: { command } });
  await app.event("tool_result", { toolName: "bash", input: { command: "kata next --agent" }, content: [{ type: "text", text: "OK next issue=z7x2" }] });
  expect(await call('git commit -m "fix z7x2"')).toMatchObject({ block: true });
});

// A block that cites a PR parks the task on it; a resumed session closes it once gh reports the PR merged.
const PR = "https://github.com/o/r/pull/9";
const piGh = (states: Record<string, string>) => {
  const asked: string[] = [];
  const before = (args: string[]) => {
    if (args[0] !== "pr") return undefined;
    asked.push(args[2]);
    const state = states[args[2]] ?? "OPEN";
    if (state === "missing") throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    return { code: 0, stdout: JSON.stringify({ state }), stderr: "", killed: false };
  };
  return { asked, states, before };
};
const childOf = async (parent: string, title: string) => (await show(parent)).children.find((c: any) => c.title === title);
const parkedSession = async (title = "Waiting on review") => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init([title]);
  const blocked = await app.call({ op: "block", task: title, reason: "review", evidence: [`pr:${PR}`] });
  expect(blocked.isError, blocked.content?.[0]?.text).toBeUndefined();
  return { app, parent, title, entries: () => JSON.parse(JSON.stringify(app.entries)) };
};

test("pi's block with pr: writes the PR and a review wait; a malformed pr: is refused whole and a block without one is the stuck block it was", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Park it", "Plain wait", "Refused"]);
  expect((await app.call({ op: "block", task: "Park it", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
  expect((await app.call({ op: "block", task: "Plain wait", reason: "waiting" })).isError).toBeUndefined();
  for (const bad of [["pr:not-a-url"], [`pr:${PR}`, `pr:${PR}0`]]) {
    const refused = await app.call({ op: "block", task: "Refused", reason: "review", evidence: bad });
    expect(refused.isError).toBe(true);
  }
  const parked = (await childOf(parent, "Park it")).metadata, plain = (await childOf(parent, "Plain wait")).metadata, refused = (await childOf(parent, "Refused")).metadata;
  expect(parked).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "work.attention_msg": `Waiting on review of ${PR}: review`, "todo.status": "blocked" });
  expect(plain).toMatchObject({ "work.attention": "stuck", "todo.status": "blocked" });
  expect(plain["work.pr_url"]).toBeUndefined();
  expect(refused["todo.status"]).not.toBe("blocked");
});

test("a block with pr: in a local plan keeps the PR on the task, writes nothing to Kata, and the replay records it", async () => {
  const dir = path.join(scratch, "pi-local-pr"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-local-pr.git"], { cwd: dir });
  let offline = true;
  const app = await host({ cwd: dir, before: () => offline ? down() : undefined }); await app.event("session_start", { reason: "startup" });
  await app.init(["Parked offline"]);
  expect((await app.call({ op: "block", task: "Parked offline", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
  offline = false;
  await app.call({ op: "append", items: ["Online again"] });
  const parent = (await kata(["list", "--project", "pi-local-pr", "--status", "all", "--json"])).issues.find((i: any) => !["Parked offline", "Online again"].includes(i.title));
  const child = (await show(`pi-local-pr#${parent.short_id}`)).children.find((c: any) => c.title === "Parked offline");
  expect(child.metadata).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "todo.status": "blocked" });
});

test("a resumed pi session closes the parked task once gh says the PR merged; /tree and a new session do not ask gh", async () => {
  const { app, parent, title, entries } = await parkedSession();
  await app.event("session_shutdown", { reason: "quit" });
  const gh = piGh({ [PR]: "OPEN" });
  const resumed = await host({ sid: app.sid, entries: entries(), before: gh.before }); await resumed.event("session_start", { reason: "resume" });
  await finishes(resumed.call({ op: "view" }));
  await eventually(async () => gh.asked.length, 1);
  expect((await childOf(parent, title)).status).toBe("open");
  gh.states[PR] = "MERGED";
  await resumed.event("session_tree"); await resumed.call({ op: "view" });
  await Bun.sleep(300);
  expect(gh.asked).toHaveLength(1);
  expect((await childOf(parent, title)).status).toBe("open");
  const fresh = await host({ before: gh.before }); await fresh.event("session_start", { reason: "startup" }); await fresh.call({ op: "view" });
  await Bun.sleep(300);
  expect(gh.asked).toHaveLength(1);
  const again = await host({ sid: app.sid, entries: entries(), before: gh.before }); await again.event("session_start", { reason: "resume" });
  await eventually(async () => (await childOf(parent, title)).status, "closed");
  const closed = await childOf(parent, title);
  const close = (await closesOf(closed.short_id))[0];
  expect(close.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
  expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
  await eventually(async () => (await childOf(parent, title)).metadata["todo.status"], "completed");
  const told = await again.call({ op: "append", items: ["Next"] });
  expect(told.content[0].text).toContain(`Kata: PR ${PR} is merged; the plugin closed`);
});

test("a session that ends gracefully releases its parked task, so a new lead on the same parent may close it once the PR merged", async () => {
  const { app, parent, title } = await parkedSession("Released at the end");
  await app.event("session_shutdown", { reason: "quit" });
  expect((await childOf(parent, title)).metadata["todo.session"]).toBeUndefined();
  const gh = piGh({ [PR]: "MERGED" });
  process.env.KATA_REF = parent;
  try {
    const next = await host({ before: gh.before }); await next.event("session_start", { reason: "startup" });
    await eventually(async () => (await childOf(parent, title)).status, "closed");
    expect(gh.asked).toEqual([PR]);
  } finally { delete process.env.KATA_REF; }
});

test("a fork shares the parked PRs of its source and closes the merged one; the task another session holds is left", async () => {
  const { app, parent, title, entries } = await parkedSession("Held after a crash");
  const task = await childOf(parent, title);
  await run(["meta", "set", task.short_id, "todo.session", JSON.stringify("crashed-session"), "--json-value"], cwd);
  const gh = piGh({ [PR]: "MERGED" });
  const resumed = await host({ sid: app.sid, entries: entries(), before: gh.before }); await resumed.event("session_start", { reason: "resume" });
  await resumed.call({ op: "view" });
  await Bun.sleep(300);
  expect(gh.asked).toEqual([]);
  expect((await childOf(parent, title)).status).toBe("open");
  await run(["meta", "unset", task.short_id, "todo.session"], cwd);
  const fork = await host({ header: { parentSession: app.sid }, entries: entries(), before: gh.before }); await fork.event("session_start", { reason: "fork" });
  await eventually(async () => (await childOf(parent, title)).status, "closed");
  expect(gh.asked).toEqual([PR]);
});

test("the sweep that closes the automatic parent's last parked task lets the parent audit close it with the PR as evidence", async () => {
  const { app, parent, entries } = await parkedSession("Only task");
  await app.event("session_shutdown", { reason: "quit" });
  const gh = piGh({ [PR]: "MERGED" });
  const resumed = await host({ sid: app.sid, entries: entries(), before: gh.before }); await resumed.event("session_start", { reason: "resume" });
  await eventually(async () => (await show(parent)).issue.status, "closed");
  const close = (await closesOf(parent.split("#")[1]))[0];
  expect(close.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
});

test("a close the sweep makes that hits Kata's close limit is deferred like a done, and the lead is told it is delayed", async () => {
  const { app, parent, title, entries } = await parkedSession("Throttled close");
  await app.event("session_shutdown", { reason: "quit" });
  const gh = piGh({ [PR]: "MERGED" });
  const resumed = await host({ sid: app.sid, entries: entries(), before: (args: string[]) => args[0] === "close" ? siblingThrottle() : gh.before(args) });
  await resumed.event("session_start", { reason: "resume" });
  await eventually(async () => gh.asked.length, 1);
  await Bun.sleep(300);
  expect((await childOf(parent, title)).status).toBe("open");
  const told = await resumed.call({ op: "append", items: ["Meanwhile"] });
  expect(told.content[0].text).toContain(`Kata: PR ${PR} is merged`);
  expect(told.content[0].text).toContain("delayed by Kata's close limit");
});

test("the sweep's gh call runs outside the job queue: a todo call is answered while gh is still thinking", async () => {
  const { app, parent, title, entries } = await parkedSession("Slow gh");
  await app.event("session_shutdown", { reason: "quit" });
  const gate = Promise.withResolvers<void>(), asked: string[] = [];
  const resumed = await host({ sid: app.sid, entries: entries(), before: async (args: string[]) => { if (args[0] !== "pr") return undefined; asked.push(args[2]); await gate.promise; return { code: 0, stdout: '{"state":"MERGED"}', stderr: "", killed: false }; } });
  await resumed.event("session_start", { reason: "resume" });
  await eventually(async () => asked.length, 1);
  expect(await finishes(resumed.call({ op: "view" }))).toBe(true);
  expect((await childOf(parent, title)).status).toBe("open");
  gate.resolve();
  await eventually(async () => (await childOf(parent, title)).status, "closed");
});
