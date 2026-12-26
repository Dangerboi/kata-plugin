import { expect, test } from "bun:test";
import fc from "fast-check";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { Value } from "typebox/value";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import { LIMITS } from "../../plugins/pi/core/limits";
import { eventually, finishes, holdKata, holdNext, shortened, withBound } from "../support/kata-fixture";
import { PR_BLOCK } from "../support/open-pr";
import { expectRules } from "../support/rules";
import { piFixture } from "./pi-fixture";
import { OMP_KEYS, PI_KEYS } from "../support/host-keys";

// The pi plugin's hooks and todo tool: plan creation and closing, prompt sections, native adapter coexistence and attention, stop reminders and Bash hooks.
const { binary, scratch, cwd, outside, run, show, kata, issue, closesOf, host, asChild, nativeKey, globalRegistry, down, evidence, message } = piFixture();

// A git folder with a GitHub origin Kata has no project for: the plan goes to a project inferred from the origin.
const repo = (name: string) => { const dir = path.join(scratch, name); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", `https://github.com/someone/${name}.git`], { cwd: dir }); return dir; };

test("pi plans in the inferred project of an unregistered repo, or the default project with a repo label", async () => {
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
  expect(view.details.kata.parent).toBe(ref);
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

test("the tool pi registers carries core's description rules and its evidence text names the PR block", async () => {
  const app = await host();
  expectRules(app.tool.description, "never-create-claim", "never-close", "ticket-item-prefix", "delegate-names-item", "leave-open-phrase");
  expect(app.tool.description).toMatch(/an open PR[^.]*: block with a reason/);
  expect(app.tool.parameters.properties.evidence.description).toContain(PR_BLOCK);
});

const REMOVED = "Removed from the plan: its work is done and it no longer needs to be listed in this plan.";

test("a task the user appends with /todo starts a new stretch: the model's done of it says the parent stays open again", async () => {
  const parent = `pitest#${await issue("Named parent and an appended task")}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const stays = `Kata: the plan has no open task left. Parent ${parent} is not the plugin's, so it stays open`;
  await app.call({ op: "init", ref: parent, items: ["First step"] });
  expect((await app.call({ op: "done", task: "First step", message, evidence })).content[0].text).toContain(stays);
  await app.command("append Second step");
  expect((await app.call({ op: "done", task: "Second step", message, evidence })).content[0].text).toContain(stays);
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

test("a /todo done of a closed item says in its reply how it was closed", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Closed elsewhere", "Still open"]);
  const child = (await show(parent)).children.find((c: any) => c.title === "Closed elsewhere");
  await kata(["close", `pitest#${child.short_id}`, "--wontfix", "--message", "Closed outside the plan: this work is not needed any more, as agreed with its owner.", "--json"]);
  await app.call({ op: "view" });
  await app.command("done Closed elsewhere");
  expect(app.messages.at(-1)[0].content).toContain('"Closed elsewhere" is already closed as wontfix; nothing recorded');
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
  expect(parent.metadata[PI_KEYS.auto]).toBe(true);
  expect(parent.metadata[PI_KEYS.session]).toBe(app.sid);
  expect(parent.metadata[PI_KEYS.workspace]).toBe(cwd);
  expect(parent.metadata[OMP_KEYS.auto]).toBeUndefined();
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
  await kata(["meta", "set", child.short_id, OMP_KEYS.subagent, `omp-${child.short_id}`, "--json"]);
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
  const dir = repo("pi-replay-no-start");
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
  const dir = repo("pi-replay-body");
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
  const dir = repo("pi-replay-cite");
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

test("a new pi session that already holds its model and thinking entries is no resumed one: a close citing a test it never ran is told so", async () => {
  const app = await host({ entries: [{ id: "e1", type: "model_change", provider: "p", modelId: "m" }, { id: "e2", type: "thinking_level_change", thinkingLevel: "off" }] });
  await app.event("session_start", { reason: "startup" });
  await app.init(["Cited test fixture"]);
  await shellResult(app, "ls");
  await shellResult(app, `kata close pitest#9 --done --message '${message}' --test 'bun test'`);
  const view = await app.call({ op: "view" });
  expect(view.content[0].text).toContain("cites test:bun test");
});

const citedNote = async (reason: string, entries: any[] = []) => {
  const app = await host({ entries });
  await app.event("session_start", { reason });
  await app.init(["Cited test fixture"]);
  await shellResult(app, "ls");
  await shellResult(app, `kata close pitest#9 --done --message '${message}' --test 'bun test'`);
  return (await app.call({ op: "view" })).content[0].text as string;
};

test("only a pi session that starts empty owes the note: /new does, a resume, a reload and a startup that continues a conversation do not", async () => {
  const conversation = [{ id: "e1", type: "message", message: { role: "user", content: "hi" } }];
  expect(await citedNote("new")).toContain("cites test:bun test");
  expect(await citedNote("resume")).not.toContain("cites test:");
  expect(await citedNote("reload")).not.toContain("cites test:");
  expect(await citedNote("startup", conversation)).not.toContain("cites test:");
});

test("a task replayed from a local plan lists the passing runs the shell made while Kata was down", async () => {
  const dir = repo("pi-seen-replay");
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

test("pi leaves the lead's bash command as written, a bare kata included, whatever executable is configured", async () => {
  const app = await host();
  const command = "echo 'kata claim prose'; kata claim pitest#abcd --teammate author; cat <<'END'\nkata close quoted\nEND";
  const input = { command };
  const result = await app.event("tool_call", { toolName: "bash", input });
  expect(result).toBeUndefined(); expect(input.command).toBe(command);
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
const BELOW = '{"kata_api_version":1,"version":"0.1.0"}';
const tooOld = (args: string[]) => args[0] === "version" ? { code: 0, stdout: BELOW, stderr: "" } : undefined;
const warnings = (app: any) => app.notices.filter((n: any[]) => n[1] === "warning").map((n: any[]) => String(n[0]));
const SETUP = /cannot be started|below the minimum|Kata is unreachable/;

test("pi shows one startup notice with the fix when Kata cannot run, is too old or is unreachable", async () => {
  const cannot = await host({ cwd: outside, before: missing }); await cannot.event("session_start", { reason: "startup" });
  await cannot.idle();
  expect(warnings(cannot)).toHaveLength(1);
  expect(warnings(cannot)[0]).toMatch(/cannot be started/);
  expect(warnings(cannot)[0]).toContain("KATA_PI_EXECUTABLE");
  expect(warnings(cannot)[0]).toEndWith("/kata status for more.");
  const old = await host({ cwd: outside, before: tooOld }); await old.event("session_start", { reason: "startup" });
  await old.idle();
  expect(warnings(old)).toHaveLength(1);
  expect(warnings(old)[0]).toContain(`below the minimum ${MINIMUM_VERSION}`);
  expect(warnings(old)[0]).toContain("Upgrade Kata");
  const unreachable = await host({ cwd: outside, before: down }); await unreachable.event("session_start", { reason: "startup" });
  await unreachable.idle();
  expect(warnings(unreachable)).toHaveLength(1);
  expect(warnings(unreachable)[0]).toMatch(/Kata is unreachable/);
  expect(warnings(unreachable)[0]).toContain("kata doctor");
  // The first todo call after the notice does not repeat it.
  await unreachable.init(["Local pi task"]);
  expect(warnings(unreachable).filter((w: string) => /unreachable/.test(w))).toHaveLength(1);
});

test("pi's exec reports an executable it cannot spawn as exit 1 with the error text: the notice and status name the install fix, not a version problem", async () => {
  const spawnFailure = () => ({ code: 1, stdout: "", stderr: "spawn /nonexistent/kata ENOENT" });
  const app = await host({ cwd: outside, before: spawnFailure }); await app.event("session_start", { reason: "startup" });
  await app.idle();
  expect(warnings(app)).toHaveLength(1);
  expect(warnings(app)[0]).toMatch(/cannot be started/);
  expect(warnings(app)[0]).toContain(`Install Kata ${MINIMUM_VERSION} or later, or set KATA_PI_EXECUTABLE`);
  expect(warnings(app)[0]).not.toContain("versioned release");
  await app.commands.get("kata").handler("status", app.ctx);
  const status = String(app.notices.filter((n: any[]) => n[1] === "info").at(-1)?.[0]);
  expect(status).toContain(`Next: Install Kata ${MINIMUM_VERSION} or later, or set KATA_PI_EXECUTABLE`);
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
  await app.answered("list");
  await app.idle();
  expect(warnings(app).filter((w: string) => /unreachable/.test(w))).toHaveLength(1);
  expect(warnings(app).filter((w: string) => /\/kata status for more\.$/.test(w))).toEqual([]);
});

test("a release problem found while the session is being switched is told to the session now in front", async () => {
  const held = holdKata(args => args[0] === "version", () => ({ code: 0, stdout: BELOW, stderr: "" }));
  const app = await host({ cwd: outside, before: held.before });
  await app.event("session_start", { reason: "startup" });
  await held.entered;
  const next = { ...app.ctx, ui: { ...app.ctx.ui, notify: (...args: any[]) => app.notices.push(["NEW", ...args]) }, sessionManager: { ...app.ctx.sessionManager, getSessionId: () => `${app.sid}-new` } };
  await app.event("session_start", { reason: "new" }, next);
  held.release();
  await app.idle();
  const told = app.notices.filter((n: any[]) => /below the minimum/.test(String(n[0] === "NEW" ? n[1] : n[0])));
  expect(told).toHaveLength(1);
  expect(told[0]![0]).toBe("NEW");
});

test("pi shows no startup notice when Kata answers, for other session reasons, a child or a host with no UI", async () => {
  const healthy = await host({ cwd: outside }); await healthy.event("session_start", { reason: "startup" });
  await healthy.idle();
  for (const reason of ["reload", "new", "resume", "fork"]) {
    const app = await host({ cwd: outside, before: missing }); await app.event("session_start", { reason });
    await app.idle();
    expect(warnings(app).filter((w: string) => SETUP.test(w)), reason).toEqual([]);
  }
  const headless = await host({ cwd: outside, before: missing, hasUI: false }); await headless.event("session_start", { reason: "startup" });
  await headless.idle();
  expect(headless.notices).toEqual([]);
  const lead = await host({ cwd: outside }); await lead.event("session_start", { reason: "startup" });
  asChild();
  const child = await host({ cwd: outside, before: missing }); await child.event("session_start", { reason: "startup" });
  await child.idle();
  expect(warnings(child).filter((w: string) => SETUP.test(w))).toEqual([]);
  expect(healthy.notices.filter((n: any[]) => SETUP.test(String(n[0])))).toEqual([]);
  delete process.env.KATA_PI_PARENT;
});

test("a task completed in a local plan with a short message and evidence is replayed as a close with the extended text", async () => {
  const dir = repo("pi-short-replay");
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

for (const order of ["plugin-first", "native-first"] as const) test(`real native adapter preserves parent attention with ${order}`, async () => {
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

// The plugin's own attention calls: the core adds `--json` to every Kata call, which Kata's native adapter does not.
const pluginAttention = (app: any) => app.calls.filter((a: string[]) => a[1] === "attention-native" && a.includes("--json")).map((a: string[]) => [a[3], a[a.indexOf("--ref") + 1]]);
const withAttentionSwitch = async (run: () => Promise<void>) => {
  process.env.KATA_PI_ATTENTION = "on";
  try { await run(); } finally { delete process.env.KATA_PI_ATTENTION; }
};

test("with KATA_PI_ATTENTION on and no Kata adapter attending, pi starts KATA_REF's attention at session start and ends it at quit", () => withAttentionSwitch(async () => {
  const ref = await issue("Plugin-owned pi attention");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  const app = await host(); await app.event("session_start", { reason: "startup" });
  // The handler waits only so long for the start.
  await eventually(async () => (await show(ref)).issue.metadata["work.attention"], "ok");
  await app.commands.get("kata").handler("status", app.ctx);
  expect(String(app.notices.at(-1)?.[0])).toMatch(/^attention +plugin$/m);
  await app.event("session_shutdown", { reason: "quit" });
  expect(pluginAttention(app)).toEqual([["start", `pitest#${ref}`], ["end", `pitest#${ref}`]]);
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
}));

test("with KATA_PI_ATTENTION on, Kata's loaded adapter keeps KATA_REF's attention, whatever file it came from, and the plugin writes none for it", () => withAttentionSwitch(async () => {
  const ref = await issue("Adapter-owned pi attention");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const nativeCwd = realpathSync(cwd);
  const app = await host({ nativeOrder: "native-first", cwd: nativeCwd }); await app.event("session_start", { reason: "startup" });
  await app.commands.get("kata").handler("status", app.ctx);
  expect(String(app.notices.at(-1)?.[0])).toMatch(/^attention +kata adapter \(KATA_REF\); plugin \(other refs\)$/m);
  await app.event("session_shutdown", { reason: "quit" });
  expect(attentionCalls(app)).toEqual([["start", `pitest#${ref}`], ["end", `pitest#${ref}`]]);
  expect(pluginAttention(app)).toEqual([]);
}));

test("with KATA_PI_ATTENTION on and Kata's adapter loaded, the plugin attends a parent named with /todo ref, which the adapter never does", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket named by /todo ref");
  await kata(["claim", ticket, "--json"]);
  delete process.env.KATA_REF;
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const app = await host({ nativeOrder: "native-first", cwd: realpathSync(cwd) }); await app.event("session_start", { reason: "startup" });
  await app.command(`ref pitest#${ticket}`);
  await app.event("session_shutdown", { reason: "quit" });
  expect(pluginAttention(app).filter(([, ref]: string[]) => ref.endsWith(ticket))).toEqual([["start", `pitest#${ticket}`], ["end", `pitest#${ticket}`]]);
}));

test("with KATA_PI_ATTENTION on and Kata's adapter loaded, the plugin attends a ticket the session claims", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket the session claims");
  delete process.env.KATA_REF;
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const app = await host({ nativeOrder: "native-first", cwd: realpathSync(cwd) }); await app.event("session_start", { reason: "startup" });
  await kata(["claim", ticket, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim pitest#${ticket}` }, isError: false, details: { exitCode: 0 } });
  await app.event("session_shutdown", { reason: "quit" });
  expect(pluginAttention(app).filter(([, ref]: string[]) => ref.endsWith(ticket)).map(([mode]: string[]) => mode)).toEqual(["start", "end"]);
}));

for (const reason of ["reload", "fork"]) test(`with KATA_PI_ATTENTION on, a pi /${reason} ends no attention, and the next instance ends it when it quits`, () => withAttentionSwitch(async () => {
  const ticket = await issue(`Pi ticket held across ${reason}`);
  delete process.env.KATA_REF;
  globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() };
  const app = await host({ nativeOrder: "native-first", cwd: realpathSync(cwd) }); await app.event("session_start", { reason: "startup" });
  await kata(["claim", ticket, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim pitest#${ticket}` }, isError: false, details: { exitCode: 0 } });
  await app.event("session_shutdown", { reason });
  const modes = (of: any) => pluginAttention(of).filter(([, ref]: string[]) => ref.endsWith(ticket)).map(([mode]: string[]) => mode);
  expect(modes(app)).toEqual(["start"]);
  const next = await host({ nativeOrder: "native-first", cwd: realpathSync(cwd) }); await next.event("session_start", { reason });
  await next.event("session_shutdown", { reason: "quit" });
  expect(modes(next)).toEqual(["end"]);
}));

// The attention calls the plugin of `app` made for `ticket`, in order.
const ticketModes = (app: { calls: string[][] }, ticket: string) => pluginAttention(app).filter(([, ref]: string[]) => ref.endsWith(ticket)).map(([mode]: string[]) => mode);
const attentionOf = async (ticket: string) => (await show(ticket)).issue.metadata["work.attention"];
const withoutAdapter = () => { delete process.env.KATA_REF; globalRegistry[nativeKey] = { adapters: new Map(), active: new Map() }; };
const claims = async (app: { event: (name: string, event: object) => Promise<unknown> }, ticket: string) => {
  await kata(["claim", ticket, "--json"]);
  return () => app.event("tool_result", { toolName: "bash", input: { command: `kata claim pitest#${ticket}` }, isError: false, details: { exitCode: 0 } });
};
const SAVED_FORK = { reason: "fork", targetSessionFile: "/sessions/2026-12-24T00-00-00_fork.jsonl" };

for (const [form, leaving, planned] of [["/reload", { reason: "reload" }, false], ["/fork into memory", { reason: "fork" }, false], ["/fork into a saved session", SAVED_FORK, false], ["/reload with a plan the claim leaves alone", { reason: "reload" }, true]] as const) {
  test(`with KATA_PI_ATTENTION on, a pi ${form} while a claim is still being taken up keeps its attention start, and the next instance ends it`, () => withAttentionSwitch(async () => {
    const ticket = await issue(`Pi ticket claimed right before ${form}`);
    withoutAdapter();
    const slow = holdNext(args => args.includes("show") && args.some(arg => arg.endsWith(ticket)));
    const app = await host({ before: slow.before }); await app.event("session_start", { reason: "startup" });
    if (planned) await app.init(["Open work of its own"]);
    const claimed = await claims(app, ticket);
    slow.arm();
    // The result's hook gives the claim's step up after its bound; the step stays queued behind the held read.
    await claimed();
    await slow.entered;
    const left = app.event("session_shutdown", leaving);
    slow.release();
    await left;
    expect(ticketModes(app, ticket)).toEqual(["start"]);
    const next = await host(leaving.reason === "reload" ? { sid: app.sid, entries: app.entries } : { header: { parentSession: app.sid } });
    await next.event("session_start", { reason: leaving.reason });
    expect(await attentionOf(ticket)).toBe("ok");
    await next.event("session_shutdown", { reason: "quit" });
    expect(ticketModes(next, ticket).at(-1)).toBe("end");
    expect(await attentionOf(ticket)).toBe("needs-human");
  }));
}

test("with KATA_PI_ATTENTION on, a pi /reload before the first bind is done ends no attention of a ticket claimed meanwhile", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket claimed during the first bind");
  withoutAdapter();
  let binding = true;
  const slow = holdKata(() => binding);
  const app = await host({ before: slow.before }); await app.event("session_start", { reason: "startup" });
  await slow.entered;
  const claimed = await claims(app, ticket);
  await claimed();
  const left = app.event("session_shutdown", { reason: "reload" });
  binding = false; slow.release();
  await left;
  expect(ticketModes(app, ticket)).toEqual(["start"]);
  const next = await host({ sid: app.sid, entries: app.entries }); await next.event("session_start", { reason: "reload" });
  await next.event("session_shutdown", { reason: "quit" });
  // Handed over, not started again from the restored parent.
  expect(ticketModes(next, ticket)).toEqual(["end"]);
  expect(await attentionOf(ticket)).toBe("needs-human");
}));

test("with KATA_PI_ATTENTION on, a second pi /reload while the first one still binds ends no attention", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket held across two reloads");
  withoutAdapter();
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await (await claims(app, ticket))();
  await app.event("session_shutdown", { reason: "reload" });
  let binding = true;
  const slow = holdKata(() => binding);
  const second = await host({ sid: app.sid, entries: app.entries, before: slow.before }); await second.event("session_start", { reason: "reload" });
  await slow.entered;
  const left = second.event("session_shutdown", { reason: "reload" });
  binding = false; slow.release();
  await left;
  expect(ticketModes(second, ticket)).not.toContain("end");
  expect(await attentionOf(ticket)).toBe("ok");
  const third = await host({ sid: app.sid, entries: app.entries }); await third.event("session_start", { reason: "reload" });
  await third.event("session_shutdown", { reason: "quit" });
  expect(await attentionOf(ticket)).toBe("needs-human");
}));

test("with KATA_PI_ATTENTION on, a claim whose read outlives the shutdown's wait starts no attention, which nothing would end", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket whose claim comes too late");
  withoutAdapter();
  const slow = holdNext(args => args.includes("show") && args.some(arg => arg.endsWith(ticket)));
  const app = await host({ before: slow.before }); await app.event("session_start", { reason: "startup" });
  await app.init(["Open work of its own"]);
  const claimed = await claims(app, ticket);
  slow.arm();
  await claimed();
  await slow.entered;
  await shortened(LIMITS, "shutdownMs", 200, () => app.event("session_shutdown", { reason: "reload" }))();
  const next = await host({ sid: app.sid, entries: app.entries }); await next.event("session_start", { reason: "reload" });
  await next.event("session_shutdown", { reason: "quit" });
  slow.release();
  // Answered once the old instance's queue, the claim's step included, is drained.
  await app.call({ op: "view" });
  expect(ticketModes(app, ticket)).toEqual([]);
  expect(await attentionOf(ticket)).not.toBe("ok");
}));

test("with KATA_PI_ATTENTION on, a claim behind a bind that outlives the shutdown's wait starts no attention", () => withAttentionSwitch(async () => {
  const ticket = await issue("Pi ticket claimed behind a bind that comes too late");
  withoutAdapter();
  let binding = true;
  const slow = holdKata(() => binding);
  const app = await host({ before: slow.before }); await app.event("session_start", { reason: "startup" });
  await slow.entered;
  await (await claims(app, ticket))();
  await shortened(LIMITS, "shutdownMs", 200, () => app.event("session_shutdown", { reason: "reload" }))();
  binding = false; slow.release();
  await app.call({ op: "view" });
  expect(ticketModes(app, ticket)).toEqual([]);
}));

// A host whose bind and whose read of `ticket` are held: `open()` lets the bind go and leaves the read, so the shutdown's wait ends with the session made and that claim's step running.
const heldBindAndRead = (ticket: string) => {
  let binding = true;
  const bind = holdKata(() => binding), read = holdNext(args => args.includes("show") && args.some(arg => arg.endsWith(ticket)));
  return { bound: bind.entered, reading: read.entered, release: read.release, open: () => { read.arm(); binding = false; bind.release(); },
    before: async (args: string[], opts: unknown) => await bind.before(args, opts) ?? await read.before(args, opts) };
};
// The shutdown's wait ends once that read is held, whatever the time is: its timer, told by a length no other wait has, is fired here.
const SHUTDOWN_MS = 987_654;
const givesUp = (app: { event: (name: string, event: object) => Promise<unknown> }, reason: string, held: { open(): void; reading: Promise<void> }) => shortened(LIMITS, "shutdownMs", SHUTDOWN_MS, async () => {
  const real = globalThis.setTimeout, armed = Promise.withResolvers<() => void>();
  globalThis.setTimeout = Object.assign((fire: () => void, ms?: number, ...rest: unknown[]) => { if (ms === SHUTDOWN_MS) armed.resolve(fire); return real(fire, ms, ...rest); }, real);
  try {
    const left = app.event("session_shutdown", { reason });
    held.open();
    await held.reading;
    (await armed.promise)();
    await left;
  } finally { globalThis.setTimeout = real; }
})();

test("with KATA_PI_ATTENTION on, attention started during a shutdown that gives up on a later step is ended by the next instance", () => withAttentionSwitch(async () => {
  const started = await issue("Pi ticket started during the shutdown"), slow = await issue("Pi ticket whose read never comes back in time");
  withoutAdapter();
  const held = heldBindAndRead(slow);
  const app = await host({ before: held.before }); await app.event("session_start", { reason: "startup" });
  await held.bound;
  await (await claims(app, started))(); await (await claims(app, slow))();
  await givesUp(app, "fork", held);
  expect(ticketModes(app, started)).toEqual(["start"]);
  const next = await host({ header: { parentSession: app.sid } }); await next.event("session_start", { reason: "fork" });
  await next.event("session_shutdown", { reason: "quit" });
  held.release(); await app.call({ op: "view" });
  expect(await attentionOf(started)).toBe("needs-human");
  expect(ticketModes(app, slow)).toEqual([]);
}));

test("with KATA_PI_ATTENTION on, a session after a fork whose reload gave up on a step still attends what it claims", () => withAttentionSwitch(async () => {
  const slow = await issue("Pi ticket the fork never finished claiming"), later = await issue("Pi ticket claimed after the reload");
  withoutAdapter();
  const source = await host(); await source.event("session_start", { reason: "startup" });
  await source.event("session_shutdown", { reason: "fork" });
  const held = heldBindAndRead(slow);
  const fork = await host({ header: { parentSession: source.sid }, before: held.before }); await fork.event("session_start", { reason: "fork" });
  await held.bound;
  await (await claims(fork, slow))();
  await givesUp(fork, "reload", held);
  const next = await host({ sid: fork.sid, entries: fork.entries }); await next.event("session_start", { reason: "reload" });
  await (await claims(next, later))(); await next.call({ op: "view" });
  held.release();
  expect(ticketModes(next, later)).toEqual(["start"]);
  await next.event("session_shutdown", { reason: "quit" });
  expect(await attentionOf(later)).toBe("needs-human");
}));

test("with KATA_PI_ATTENTION on, a child session writes no attention", () => withAttentionSwitch(async () => {
  const ref = await issue("Pi lead whose child stays off attention");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  asChild();
  const child = await host(); await child.event("session_start", { reason: "startup" });
  await child.event("session_shutdown", { reason: "quit" });
  expect(pluginAttention(child)).toEqual([]);
  delete process.env.KATA_PI_PARENT;
  await lead.event("session_shutdown", { reason: "quit" });
}));

test("with KATA_PI_ATTENTION on, a registry the plugin cannot read is told and leaves attention to nobody", () => withAttentionSwitch(async () => {
  const ref = await issue("Unclear pi attention");
  await kata(["claim", ref, "--json"]);
  process.env.KATA_REF = `pitest#${ref}`;
  globalRegistry[nativeKey] = { adapters: "broken" };
  const app = await host(); await app.event("session_start", { reason: "startup" });
  await app.event("session_shutdown", { reason: "quit" });
  expect(app.notices.map((n: any[]) => String(n[0])).join("\n")).toContain("it is unclear whether Kata's pi hook supplies session attention");
  expect(attentionCalls(app)).toEqual([]);
}));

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

test("a block with pr: in a local plan keeps the PR on the task, writes nothing to Kata, and the replay records it", async () => {
  const dir = repo("pi-local-pr");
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
  const fresh = await host({ before: gh.before }); await fresh.event("session_start", { reason: "startup" }); await fresh.call({ op: "view" });
  // The one resume that does ask closes the task; had /tree or the new session asked, `asked` would hold more than the two asks of the two resumes.
  const again = await host({ sid: app.sid, entries: entries(), before: gh.before }); await again.event("session_start", { reason: "resume" });
  await eventually(async () => (await childOf(parent, title)).status, "closed");
  expect(gh.asked).toHaveLength(2);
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
  const next = await host({ before: gh.before }); await next.event("session_start", { reason: "startup" });
  await eventually(async () => (await childOf(parent, title)).status, "closed");
  expect(gh.asked).toEqual([PR]);
});
