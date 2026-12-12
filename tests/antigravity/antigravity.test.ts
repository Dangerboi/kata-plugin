import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { applyEdit, childConversation, exitCode, handle, HOOK_LIMITS, parseTask, type HookEvent } from "../../plugins/antigravity/src/hook";
import { todoRules, WORDING } from "../../plugins/antigravity/src/agy-wording";
import { EVIDENCE, MESSAGE, realKata } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/antigravity/core/limits";

// The Antigravity hook against a real Kata, fed the payloads agy 1.5.23 sent in the maintainer's capture
// (https://gist.github.com/Dangerboi/d3cd52cb662e45110595970792c35147): field names, tool names and `result` texts as captured.
const PROJECT = "agytest";
const { kata, show, cwd, scratch, sessionParents } = realKata({ prefix: "antigravity", author: "antigravity-builder", project: PROJECT, adopt: true });
const plugin = path.join(import.meta.dir, "../../plugins/antigravity");

let data = "", sequence = 0;
beforeEach(() => {
  data = mkdtempSync(path.join(scratch, "plugin-data-"));
  process.env.PLUGIN_DATA = data;
});

// A conversation as agy names it: its id, its root (the lead's id; its own for a lead) and its artifact folder.
function conversation(root?: string, omitRoot = false) {
  const id = `${root ? "child" : "lead"}-${++sequence}-${crypto.randomUUID()}`;
  const brain = path.join(scratch, "brain", id);
  mkdirSync(brain, { recursive: true });
  const transcriptPath = path.join(brain, ".system_generated/logs/transcript_full.jsonl");
  mkdirSync(path.dirname(transcriptPath), { recursive: true });
  writeFileSync(transcriptPath, JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "Finished." }) + "\n");
  const base = { artifactDirectoryPath: brain, conversationId: id, cwd, ...(omitRoot ? {} : { rootConversationId: root ?? id }), workspacePaths: [cwd], modelName: "gemini-4-hydrogen-high", transcriptPath };
  const event = (hookEventName: string, extra: HookEvent = {}) => handle({ ...base, hookEventName, ...extra });
  const tool = (name: string, args: HookEvent, id = `call_${++sequence}`) => ({
    pre: () => event("PreToolUse", { stepIdx: 2, toolCall: { args, id, name } }),
    post: (result: string, error = "") => event("PostToolUse", { error, result, stepIdx: 2, toolCall: { args, id, name } }),
  });
  return { id, brain, task: path.join(brain, "task.md"), transcriptPath, event, tool };
}

const stop = (fullyIdle = true) => ({ continuationActive: false, error: "", executionNum: 0, fullyIdle, terminationReason: "NO_TOOL_CALL" });
const writeTask = (c: ReturnType<typeof conversation>, Content: string) => c.tool("write_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Content, Overwrite: true, Path: c.task });
const editTask = (c: ReturnType<typeof conversation>, args: HookEvent) => c.tool("edit_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Path: c.task, ...args });
const savedOf = (root: string) => JSON.parse(readFileSync(path.join(data, `${root}.json`), "utf8"));
async function childrenOf(lead: string): Promise<any[]> {
  const [parent] = await sessionParents("antigravity", lead);
  return parent ? (await show(parent.short_id)).children : [];
}
const refOf = (issue: any) => `${PROJECT}#${issue.short_id}`;
const close = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--test", EVIDENCE[0].slice("test:".length), "--json"]);

// agy writes the file between its PreToolUse and PostToolUse; the tests do the same.
async function written(c: ReturnType<typeof conversation>, call: ReturnType<typeof writeTask>, content: string, result: string) {
  expect(await call.pre()).toEqual({ decision: "ask" });
  writeFileSync(c.task, content);
  expect(await call.post(result)).toEqual({});
}

test("task.md lines become phases and native statuses", () => {
  expect(parseTask("# Tasks\n\n- [ ] Count files\n- [/] Write summary\n## Docs\n- [x] Ship\nplain text")).toEqual([
    { name: "Tasks", tasks: [{ content: "Count files", status: "pending" }, { content: "Write summary", status: "in_progress" }] },
    { name: "Docs", tasks: [{ content: "Ship", status: "completed" }] },
  ]);
  expect(parseTask("- [ ] One\n- [ ] Two\n")).toEqual([{ name: "Tasks", tasks: [{ content: "One", status: "pending" }, { content: "Two", status: "pending" }] }]);
});

test("checklist phases can be reordered", async () => {
  const content = "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Ship\n";
  const reordered = "# Frontend\n- [ ] Ship\n# Backend\n- [ ] Run tests\n";
  const c = conversation();
  await c.event("SessionStart");
  await written(c, writeTask(c, content), content, "Created file.");
  expect((await childrenOf(c.id)).map(item => item.title).sort()).toEqual(["Run tests", "Ship"]);
  expect(await writeTask(c, reordered).pre()).toEqual({ decision: "ask" });
});

test("task.md rejects duplicate titles within or across headings", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const distinct = "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Ship\n";
  expect(await writeTask(c, distinct).pre()).toEqual({ decision: "ask" });
  const results = await Promise.all([
    "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Run tests\n",
    "# Backend\n- [ ] Run tests\n- [ ] Run tests\n",
  ].map(content => writeTask(c, content).pre())) as { decision: string; reason: string }[];
  expect(results.map(result => result.decision)).toEqual(["deny", "deny"]);
  for (const result of results) expect(result.reason).toContain("Run tests");
});

test("new completed items must be tracked before they are ticked", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const denied = await writeTask(c, "- [x] Ship\n").pre() as any;
  expect(denied.decision).toBe("deny");
  expect(denied.reason).toContain("[ ]");
  expect(denied.reason).toContain("kata close");
  expect(await sessionParents("antigravity", c.id)).toEqual([]);
});

test("a newer state record is not overwritten", async () => {
  const c = conversation();
  const record = '{ "version": 999, "future": [1, 2] }\n';
  const file = path.join(data, `${c.id}.json`);
  writeFileSync(file, record);
  await expect(c.tool("run_command", { CommandLine: "echo hi" }).pre()).rejects.toThrow("newer plugin");
  expect(readFileSync(file, "utf8")).toBe(record);
});

test("the write_file and edit_file arguments agy sends give the file they leave", () => {
  expect(applyEdit("old", { Content: "- [ ] One\n", Overwrite: true })).toBe("- [ ] One\n");
  expect(applyEdit("# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n", { Target: "- [ ] Count files", Replacement: "- [x] Count files" })).toBe("# Tasks\n\n- [x] Count files\n- [ ] Write summary\n");
  expect(applyEdit("- [ ] One\n- [ ] Two\n- [ ] Three\n", { Edits: [{ Replacement: "- [x] One", Target: "- [ ] One" }, { Replacement: "- [x] Three", Target: "- [ ] Three" }] })).toBe("- [x] One\n- [ ] Two\n- [x] Three\n");
  expect(applyEdit("a", { Target: "a", Replacement: "$&$&" })).toBe("$&$&");
  expect(applyEdit("a", { Target: "missing", Replacement: "b" })).toBeUndefined();
  expect(applyEdit("a", { Path: "/tmp/x" })).toBeUndefined();
});

test("run_command's result text gives the exit code; no such line gives none", () => {
  expect(exitCode("Command exited with code 2.\n\nCommand output:\nls: cannot access '/nonexistent-dir': No such file or directory\r\n")).toBe(2);
  expect(exitCode("Command exited with code 0.\n\nNo output from the command.")).toBe(0);
  expect(exitCode("Created file.")).toBeNull();
  expect(exitCode(undefined)).toBeNull();
});

test("invoke_subagent's result text gives the child's conversation id; anything else gives none", () => {
  const captured = "Created the following subagent:\n{\n  \"conversationId\":  \"4c90af28-e415-4937-b9d2-e369bd9eea43\",\n  \"logAbsoluteUri\":  \"file:///tmp/ag/home/.gemini/antigravity-cli/brain/4c90af28-e415-4937-b9d2-e369bd9eea43/.system_generated/logs/transcript.jsonl\",\n  \"workspaceUris\":  [\n    \"file:///tmp/ag/ws\"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.";
  expect(childConversation(captured)).toBe("4c90af28-e415-4937-b9d2-e369bd9eea43");
  expect(childConversation("Created the following subagent:\nnot json")).toBeUndefined();
  expect(childConversation("Created the following subagent:\n{\"logAbsoluteUri\": \"file:///x\"}")).toBeUndefined();
  expect(childConversation({ conversationId: "object" })).toBeUndefined();
});

// What task.md has no operation for: the todo tool's ops, and the "block" and "drop" a todo list carries.
const TODO_OPS = /\btodo (?:done|drop|rm|append|init|start)\b|\/todo\b|\bblock (?:with|the|them)\b|drop with a reason|call init again/i;

test("the plan rules and the advice of core's messages name only what a task.md file can do", () => {
  expect(todoRules()).not.toMatch(TODO_OPS);
  expect(todoRules()).toContain("close the ticket with evidence before marking its last item [x]");
  for (const [name, text] of Object.entries(WORDING.advice ?? {})) expect(text, name).not.toMatch(TODO_OPS);
});

test("only the lead is given the plan rules: a subagent's task.md is not mirrored", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  expect(injected(await lead.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).toContain("is mirrored into Kata");
  const child = conversation(lead.id);
  await child.event("SessionStart");
  expect(injected(await child.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).not.toMatch(/mirrored|task\.md/);
});

test("Stop's reminder tells agy what it can do, and leaves an item titled with a todo word as written", async () => {
  const limits = LIMITS as { boundMs: number }, previousBound = limits.boundMs;
  limits.boundMs = 10_000;
  try {
    const c = conversation();
    await c.event("SessionStart");
    const content = "- [ ] Add todo export\n- [ ] Ship omp support\n";
    await written(c, writeTask(c, content), content, "Created file.");
    const reminder = (await c.event("Stop", stop()) as any).reason as string;
    expect(reminder).toContain("Add todo export");
    expect(reminder).toContain("Ship omp support");
    expect(reminder).not.toMatch(TODO_OPS);
    expect(reminder).toContain("keep the items in task.md");
    expect(reminder).toContain("kata close <ref> --wontfix");
    expect(reminder).toContain("keep the remaining items in task.md unticked");
  } finally { limits.boundMs = previousBound; }
});

test("the packaged hook runs under plain Node, and a failing hook lets the tool run", () => {
  const run = (input: string) => spawnSync("node", ["./hook.mjs"], { cwd: plugin, input, encoding: "utf8", env: { ...process.env, PLUGIN_DATA: data } });
  const started = run(JSON.stringify({ hookEventName: "SessionStart", conversationId: "node-smoke", rootConversationId: "node-smoke", cwd }));
  expect(started.status).toBe(0);
  expect(JSON.parse(started.stdout)).toEqual({});
  // State that cannot be written (PLUGIN_DATA is a file) fails the hook: the tool call still runs.
  const file = path.join(data, "not-a-folder");
  writeFileSync(file, "");
  const pre = { hookEventName: "PreToolUse", conversationId: "node-smoke", rootConversationId: "node-smoke", cwd, toolCall: { args: { CommandLine: "echo hi" }, id: "call_1", name: "run_command" } };
  const broken = spawnSync("node", ["./hook.mjs"], { cwd: plugin, input: JSON.stringify(pre), encoding: "utf8", env: { ...process.env, PLUGIN_DATA: file } });
  expect(broken.status).toBe(0);
  expect(JSON.parse(broken.stdout)).toEqual({ decision: "ask" });
  expect(JSON.parse(run("{\"hookEventName\": \"PreToolUse\", ").stdout)).toEqual({ decision: "ask" });
});

test("a state lock left by a dead hook, or with a torn owner once it is old, is taken over", async () => {
  for (const owner of ["999999999:gone", ""]) {
    const c = conversation();
    const lock = path.join(data, `${c.id}.json.lock`);
    mkdirSync(lock);
    writeFileSync(path.join(lock, "owner"), owner);
    const old = new Date(Date.now() - 5_000);
    utimesSync(lock, old, old);
    expect(await c.tool("run_command", { CommandLine: "echo hi", WaitMsBeforeAsync: 5000, toolSummary: "echo" }).pre()).toEqual({ decision: "ask" });
    expect(existsSync(lock)).toBe(false);
  }
});

test("a tool the plugin has no objection to is answered ask, never a bare {}", async () => {
  const c = conversation();
  await c.event("SessionStart");
  expect(await c.tool("run_command", { CommandLine: "echo hi", WaitMsBeforeAsync: 5000, toolSummary: "Run echo hi command" }).pre()).toEqual({ decision: "ask" });
  expect(await c.tool("write_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "notes", UserFacing: false }, Content: "hello", Overwrite: true, Path: path.join(cwd, "notes.txt") }).pre()).toEqual({ decision: "ask" });
});

test("a task.md write creates its issues only once PostToolUse reports it, and [x] waits for a close with evidence", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n";
  const write = writeTask(c, content);
  expect(await write.pre()).toEqual({ decision: "ask" });
  // Nothing is created before agy reports the write.
  expect(await sessionParents("antigravity", c.id)).toEqual([]);
  writeFileSync(c.task, content);
  expect(await write.post("Created file.")).toEqual({});
  const children = await childrenOf(c.id);
  expect(children.map(child => [child.title, child.status]).sort()).toEqual([["Count files", "open"], ["Write summary", "open"]]);
  const count = children.find(child => child.title === "Count files");

  const mark = { Replacement: "- [x] Count files", Target: "- [ ] Count files" };
  const refused = await editTask(c, mark).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(refOf(count));
  expect(refused.reason).toContain("Then mark the task.md item [x] again.");

  await close(refOf(count));
  const done = editTask(c, mark);
  await written(c, done, content.replace("- [ ] Count files", "- [x] Count files"), "Made 1 replacement in task.md starting at line 3 (+1/-1 lines).");
  expect((await childrenOf(c.id)).map(child => [child.title, child.status]).sort()).toEqual([["Count files", "closed"], ["Write summary", "open"]]);
});

test("a task.md the shell shortened or deleted is gated against the list last mirrored", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] Keep me\n- [ ] Drop me\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const dropped = (await childrenOf(c.id)).find(child => child.title === "Drop me");
  // run_command (`sed -i`, `rm`) changes the file with no task.md hook; the next write is still gated.
  for (const shell of ["unchanged", "shortened", "deleted"] as const) {
    if (shell === "deleted") rmSync(c.task);
    else if (shell === "shortened") writeFileSync(c.task, "- [ ] Keep me\n");
    const proposed = shell === "unchanged" ? "- [ ] Keep me\n" : "- [ ] Keep me\n- [ ] Another\n";
    const refused = await writeTask(c, proposed).pre() as { decision: string; reason: string };
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain("Drop me");
    if (shell === "unchanged") expect(refused.reason).toContain("kata close <ref> --wontfix");
    expect((await show(dropped.short_id)).issue.status).toBe("open");
  }
});

test("several edits in one edit_file call are read as agy sends them", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] One\n- [ ] Two\n- [ ] Three\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const edits = { Edits: [{ Replacement: "- [x] One", Target: "- [ ] One" }, { Replacement: "- [x] Three", Target: "- [ ] Three" }] };
  const refused = await editTask(c, edits).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain("\"One\"");
  expect(refused.reason).toContain("\"Three\"");
  expect(refused.reason).not.toContain("\"Two\"");
});

test("the last item of an open reused ticket needs an evidence-backed close", async () => {
  const ticket = (await kata(["create", "Reused ticket", "--force-new", "--json"])).issue;
  const ref = refOf(ticket), c = conversation();
  await c.event("SessionStart");
  const content = `- [ ] ${ref}: fix it\n`;
  await written(c, writeTask(c, content), content, "Created file.");
  const titles = (await kata(["list", "--status", "all", "--json"])).issues.map((issue: any) => issue.title);
  expect(titles.filter((title: string) => /fix it|Reused ticket/.test(title))).toEqual(["Reused ticket"]);
  const edit = { Target: "- [ ]", Replacement: "- [x]" };
  const refused = await editTask(c, edit).pre() as any;
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(`kata close ${ref}`);
  await close(ref);
  expect(await editTask(c, edit).pre()).toEqual({ decision: "ask" });
});

test("an unresolved ticket notice survives until the next invocation", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = `- [ ] ${PROJECT}#abcd: missing ticket\n`;
  await written(c, writeTask(c, content), content, "Created file.");
  const first = await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }) as any;
  expect(first.injectSteps[0].systemMessage.systemMessage).toContain("missing ticket");
  expect(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 })).toEqual({});
});

test("a shell call gets the transcript pair on a close", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const routed = await c.tool("run_command", { CommandLine: "kata close agytest#abcd --done", WaitMsBeforeAsync: 5000, toolSummary: "close" }).pre() as any;
  expect(routed.decision).toBe("ask");
  expect(routed.overwrite.CommandLine).toContain("KATA_TRANSCRIPT_AGENT");
  expect(routed.overwrite.CommandLine).toContain(c.id);
});

test("a kata claim counts only when its result says it exited 0", async () => {
  // agy leaves `error` empty when a command fails: only the exit line tells a refused claim from one that landed.
  const claimThenPlan = async (code: number) => {
    const issue = (await kata(["create", `Claimed with exit ${code}`, "--force-new", "--json"])).issue, ticket = refOf(issue);
    // Both tickets are this actor's in Kata: only the exit line says which claim the session made.
    await kata(["claim", ticket, "--json"]);
    const c = conversation();
    await c.event("SessionStart");
    await c.tool("run_command", { CommandLine: `kata claim ${ticket}`, WaitMsBeforeAsync: 5000, toolSummary: "claim" })
      .post(`Command exited with code ${code}.\n\nCommand output:\n${code ? "kata: claim refused" : `OK claim ${ticket}`}\n`);
    const content = `- [ ] Work after exit ${code}\n`;
    await written(c, writeTask(c, content), content, "Created file.");
    return ((await show(issue.short_id)).children ?? []).map((child: any) => child.title);
  };
  // A refused claim (exit 4) adopts nothing: the plan gets a parent of its own.
  expect(await claimThenPlan(4)).toEqual([]);
  // A claim that exited 0 makes its ticket the plan's parent.
  expect(await claimThenPlan(0)).toEqual(["Work after exit 0"]);
});

test("a commit message or repository file that names a plan ref is refused with a reason", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] Guard refs\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const ref = refOf((await childrenOf(c.id))[0]);
  const commit = await c.tool("run_command", { CommandLine: `git commit -m "fix ${ref}"`, WaitMsBeforeAsync: 5000, toolSummary: "commit" }).pre() as any;
  expect(commit.decision).toBe("deny");
  expect(commit.reason).toContain(ref);
  const file = await c.tool("write_file", { Content: `see ${ref}`, Overwrite: true, Path: path.join(cwd, "notes.txt") }).pre() as any;
  expect(file.decision).toBe("deny");
  expect(file.reason).toContain(ref);
});

test("a subagent is bound by its spawn result and hands back a closed assignment", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id)).find(child => child.title === "Count files"));

  const child = conversation(lead.id);
  // Core binds a spawn whose text quotes the item's title or names its ref, as on every host.
  const spawn = lead.tool("invoke_subagent", { Prompt: "Plan item \"Count files\": run ls and report how many entries there are.", Role: "File Counter", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  await spawn.post(`Created the following subagent:\n{\n  "conversationId":  "${child.id}",\n  "logAbsoluteUri":  "file:///tmp/ag/home/.gemini/antigravity-cli/brain/${child.id}/.system_generated/logs/transcript.jsonl",\n  "workspaceUris":  [\n    "file:///tmp/ag/ws"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`);
  const record = savedOf(lead.id).delegates.find((r: any) => r.id === child.id);
  expect(record).toMatchObject({ sessionId: child.id, leadSessionId: lead.id, planRef: ref });

  await child.event("SessionStart");
  const injected = await child.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }) as any;
  expect(injected.injectSteps[0].systemMessage.systemMessage).toContain(ref);
  const routed = await child.tool("run_command", { CommandLine: `kata comment ${ref} --body counted`, WaitMsBeforeAsync: 5000, toolSummary: "comment" }).pre() as any;
  expect(routed.overwrite.CommandLine).toContain(`--teammate '${record.teammate}'`);
  // A closed assignment still needs its final report handed back.
  await close(ref);
  await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  await lead.event("Stop", stop(false));
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect(savedOf(lead.id).delegates.find((r: any) => r.id === child.id)).toMatchObject({ state: "settled", report: "3 entries", exited: "ended" });
  expect((await show(ref)).comments.map((comment: any) => comment.body).join("\n")).toContain("3 entries");
});

test("a subagent's long final message is posted whole as its report", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id)).find(child => child.title === "Count files"));
  const child = conversation(lead.id);
  const spawn = lead.tool("invoke_subagent", { Prompt: "Plan item \"Count files\": run ls and report how many entries there are.", Role: "File Counter", TypeName: "self" });
  await spawn.pre();
  await spawn.post(`Created the following subagent:\n{\n  "conversationId":  "${child.id}",\n  "logAbsoluteUri":  "file:///tmp/ag/home/.gemini/antigravity-cli/brain/${child.id}/.system_generated/logs/transcript.jsonl",\n  "workspaceUris":  [\n    "file:///tmp/ag/ws"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`);
  await child.event("SessionStart");
  await close(ref);
  const text = "r".repeat(50_000);
  await child.tool("send_message", { Message: text, Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  await lead.event("Stop", stop(false));
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await show(ref)).comments.some((comment: any) => comment.body.includes(text))).toBe(true);
});

test("an untracked child uses its delegate record teammate", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const child = conversation(lead.id);
  const spawn = lead.tool("invoke_subagent", { Prompt: "Research the topic", Role: "researcher", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  await spawn.post(`Created the following subagent:\n{ "conversationId": "${child.id}" }`);
  const record = savedOf(lead.id).delegates.find((r: any) => r.id === child.id);
  expect(record).toMatchObject({ state: "untracked" });
  const routed = await child.tool("run_command", { CommandLine: "kata show X" }).pre() as any;
  expect(routed.overwrite.CommandLine).toContain(`--teammate '${record.teammate}'`);
});

test("a bound child without rootConversationId reaches its delegate", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id))[0]);
  const child = conversation(lead.id, true);
  const spawn = lead.tool("invoke_subagent", { Prompt: 'Plan item "Count files": run ls', Role: "File Counter", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  await spawn.post(`Created the following subagent:\n{ "conversationId": "${child.id}" }`);
  const record = savedOf(lead.id).delegates.find((r: any) => r.id === child.id);
  await child.event("SessionStart");
  const injected = await child.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }) as any;
  expect(injected.injectSteps[0].systemMessage.systemMessage).toContain(ref);
  const routed = await child.tool("run_command", { CommandLine: `kata comment ${ref} --body counted` }).pre() as any;
  expect(routed.overwrite.CommandLine).toContain(`--teammate '${record.teammate}'`);
  await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post("Message sent.");
  await child.event("Stop", stop());
  expect(savedOf(lead.id).delegates.find((r: any) => r.id === child.id)).toMatchObject({ report: "3 entries", exited: "ended" });
});

test("a child event waits for the lead's pending spawn to bind its exact id", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id))[0]);
  const child = conversation(lead.id);
  const spawn = lead.tool("invoke_subagent", { Prompt: 'Plan item "Count files": run ls', Role: "File Counter", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  const pendingId = Object.keys(savedOf(lead.id).spawns)[0];
  expect(pendingId).toBeDefined();
  let observed!: () => void, returned = false, reads = 0;
  const checked = new Promise<void>(resolve => { observed = resolve; });
  const realNow = Date.now;
  const clock = spyOn(Date, "now").mockImplementation(() => {
    if (++reads === 3) observed();
    return realNow();
  });
  const first = child.tool("run_command", { CommandLine: `kata comment ${ref} --body counted`, WaitMsBeforeAsync: 5000, toolSummary: "comment" }).pre().finally(() => { returned = true; });
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([checked, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Child did not check the pending spawn')), 2000); })]);
    } finally { if (timer) clearTimeout(timer); }
    expect(savedOf(lead.id).spawns[pendingId]).toBeDefined();
    expect(returned).toBe(false);
  } finally {
    clock.mockRestore();
    await spawn.post(`Created the following subagent:\n{\n  "conversationId": "${child.id}"\n}\nThe subagent will send you a message when it has completed its task or requires guidance.`);
    await first;
  }
  const result = await first as any;
  const record = savedOf(lead.id).delegates.find((r: any) => r.id === child.id);
  expect(record.planRef).toBe(ref);
  expect(result.overwrite.CommandLine).toContain(`--teammate '${record.teammate}'`);
});

test("a rootless lead binds its pending spawn without waiting on itself", async () => {
  const lead = conversation(undefined, true);
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const child = conversation(lead.id, true);
  const spawn = lead.tool("invoke_subagent", { Prompt: 'Plan item "Count files": run ls', Role: "File Counter", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      spawn.post(`Created the following subagent:\n{ "conversationId": "${child.id}" }`),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Rootless lead did not bind its child in time")), 2000); }),
    ]);
    expect(answer).toEqual({});
    expect(savedOf(lead.id).delegates.some((record: any) => record.id === child.id)).toBe(true);
  } finally { if (timer) clearTimeout(timer); }
});

test("a rootless child waits for a pending spawn and routes its first command", async () => {
  const unrelated = conversation(undefined, true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      unrelated.tool("run_command", { CommandLine: "echo hi", WaitMsBeforeAsync: 5000, toolSummary: "echo" }).pre(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Unrelated rootless event did not answer")), 2000); }),
    ]);
    expect(answer).toEqual({ decision: "ask" });
  } finally { if (timer) clearTimeout(timer); }

  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id))[0]);
  const child = conversation(lead.id, true);
  const spawn = lead.tool("invoke_subagent", { Prompt: 'Plan item "Count files": run ls', Role: "File Counter", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });

  let observed!: () => void, reads = 0;
  const checked = new Promise<void>(resolve => { observed = resolve; });
  const realNow = Date.now;
  const clock = spyOn(Date, "now").mockImplementation(() => {
    if (++reads === 3) observed();
    return realNow();
  });
  const first = child.tool("run_command", { CommandLine: `kata comment ${ref} --body counted`, WaitMsBeforeAsync: 5000, toolSummary: "comment" }).pre();
  try {
    // Either the child checks for a pending spawn or the buggy hook returns early.
    await Promise.race([checked, first]);
  } finally {
    clock.mockRestore();
    await spawn.post(`Created the following subagent:\n{ "conversationId": "${child.id}" }`);
  }
  const result = await first as any;
  const record = savedOf(lead.id).delegates.find((r: any) => r.id === child.id);
  expect(record.planRef).toBe(ref);
  expect(result.overwrite?.CommandLine).toContain(`--teammate '${record.teammate}'`);
});

// Its next turn (PreInvocation) and its next tool call (PreToolUse) each resume it on their own.
test("a subagent resumes its item on its next turn or tool call and its final report hands it back", async () => {
  for (const wake of ["turn", "tool"] as const) {
    const lead = conversation();
    await lead.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(lead, writeTask(lead, content), content, "Created file.");
    const ref = refOf((await childrenOf(lead.id))[0]);
    const child = conversation(lead.id);
    const spawn = lead.tool("invoke_subagent", { Prompt: "Plan item \"Count files\": run ls and report how many entries there are.", Role: "File Counter", TypeName: "self" });
    expect(await spawn.pre()).toEqual({ decision: "ask" });
    await spawn.post(`Created the following subagent:\n{\n  "conversationId":  "${child.id}"\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`);
    await child.event("SessionStart");
    await child.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 });
    // The child asks for guidance and goes idle; the lead's turn ends before it answers.
    await child.tool("send_message", { Message: "Which folder should I count?", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop(false));
    // The lead's answer wakes the child: its next turn and tool call resume the item.
    if (wake === "turn") await child.event("PreInvocation", { initialNumSteps: 4, invocationNum: 1 });
    else expect(await child.tool("run_command", { CommandLine: "ls", WaitMsBeforeAsync: 5000, toolSummary: "ls" }).pre()).toEqual({ decision: "ask" });
    // Core resumes the record on its item, as for a woken teammate on any host: the question is no longer its report.
    expect(savedOf(lead.id).delegates.find((r: any) => r.id === child.id)).toMatchObject({ state: "started", ref, followUp: true });
    await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop());
    expect(savedOf(lead.id).delegates.find((r: any) => r.id === child.id)).toMatchObject({ state: "settled", report: "3 entries" });
    const comments = (await show(ref)).comments.map((comment: any) => comment.body).join("\n");
    expect(comments).toContain("3 entries");
    expect(comments).not.toContain("Which folder");
  }
});

test("two subagents started in parallel each bind to their own item", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Alpha\n- [ ] Beta\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const refs = Object.fromEntries((await childrenOf(lead.id)).map(child => [child.title, refOf(child)]));
  const alpha = conversation(lead.id), beta = conversation(lead.id);
  const created = (id: string) => `Created the following subagent:\n{\n  "conversationId":  "${id}",\n  "workspaceUris":  [\n    "file:///tmp/ag/ws"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`;
  const first = lead.tool("invoke_subagent", { Prompt: "Run: echo alpha for \"Alpha\"\nReturn the exact output of the command.", Role: "Alpha Runner", TypeName: "self" });
  expect(await first.pre()).toEqual({ decision: "ask" });
  const second = lead.tool("invoke_subagent", { Prompt: "Run: echo beta for \"Beta\"\nReturn the exact output of the command.", Role: "Beta Runner", TypeName: "self" });
  expect(await second.pre()).toEqual({ decision: "ask" });
  await first.post(created(alpha.id));
  await second.post(created(beta.id));
  const records = savedOf(lead.id).delegates;
  expect(records.find((r: any) => r.id === alpha.id)?.planRef).toBe(refs.Alpha);
  expect(records.find((r: any) => r.id === beta.id)?.planRef).toBe(refs.Beta);
});

test("a pending spawn refuses a second subagent for the same item", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Alpha\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id))[0]);
  const alpha = conversation(lead.id);
  const first = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "First", TypeName: "self" });
  const second = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "Second", TypeName: "self" });
  expect(await first.pre()).toEqual({ decision: "ask" });
  const refused = await second.pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(`Plan task ${ref} is already delegated.`);
  await first.post(`Created the following subagent:\n{ "conversationId": "${alpha.id}" }`);
  const records = savedOf(lead.id).delegates.filter((r: any) => r.planRef === ref);
  expect(records).toHaveLength(1);
  expect(records[0].id).toBe(alpha.id);
});

test("a spawn agy never ran stops reserving its item at the lead's next turn or stop", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Alpha\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const first = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "First", TypeName: "self" });
  expect(await first.pre()).toEqual({ decision: "ask" });
  await lead.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 });
  expect(savedOf(lead.id).spawns).toEqual({});
  const retry = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "Second", TypeName: "self" });
  expect(await retry.pre()).toEqual({ decision: "ask" });
  await lead.event("Stop", stop());
  expect(savedOf(lead.id).spawns).toEqual({});
});

test("an older pending spawn still refuses a second subagent for the same item", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Alpha\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const ref = refOf((await childrenOf(lead.id))[0]);
  const first = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "First", TypeName: "self" });
  expect(await first.pre()).toEqual({ decision: "ask" });
  const state = savedOf(lead.id);
  for (const spawn of Object.values(state.spawns) as { at: number }[]) spawn.at = Date.now() - 4_000;
  writeFileSync(path.join(data, `${lead.id}.json`), JSON.stringify(state));
  const second = lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: "Second", TypeName: "self" });
  const refused = await second.pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(`Plan task ${ref} is already delegated.`);
});

test("a subagent that names no plan item runs untracked, and one whose result does not parse is left alone", async () => {
  const lead = conversation();
  await lead.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(lead, writeTask(lead, content), content, "Created file.");
  const child = conversation(lead.id);
  const spawn = lead.tool("invoke_subagent", { Prompt: "Run: echo alpha", Role: "Alpha Runner", TypeName: "self" });
  expect(await spawn.pre()).toEqual({ decision: "ask" });
  await spawn.post(`Created the following subagent:\n{ "conversationId": "${child.id}" }`);
  expect(savedOf(lead.id).delegates.find((r: any) => r.id === child.id)).toMatchObject({ state: "untracked" });
  // The capture's own prompt names the item without quotes: core does not bind it either.
  const loose = conversation(lead.id), unquoted = lead.tool("invoke_subagent", { Prompt: "Plan item Count files: run ls and report how many entries there are.", Role: "File Counter", TypeName: "self" });
  expect(await unquoted.pre()).toEqual({ decision: "ask" });
  await unquoted.post(`Created the following subagent:\n{\n  "conversationId":  "${loose.id}"\n}\nThe subagent will send you a message when it has completed its task or requires guidance.`);
  expect(savedOf(lead.id).delegates.find((r: any) => r.id === loose.id)).toMatchObject({ state: "untracked" });

  const other = lead.tool("invoke_subagent", { Prompt: "Plan item Count files", Role: "Counter", TypeName: "self" });
  expect(await other.pre()).toEqual({ decision: "ask" });
  await other.post("Created the following subagent: something agy never sent");
  expect(savedOf(lead.id).delegates.map((r: any) => r.id).sort()).toEqual([child.id, loose.id].sort());
});

// A `kata` that runs `body` for the Kata subcommand `first` (and the ones after it) and is the real one otherwise.
function wrapKata(name: string, first: string, body: string): string {
  const file = path.join(scratch, name);
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = ${first} ]; then\n${body}\nfi\nexec kata "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}
async function withKata<T>(file: string, run: () => Promise<T>): Promise<T> {
  process.env.KATA_EXECUTABLE = file;
  try { return await run(); } finally { delete process.env.KATA_EXECUTABLE; }
}

test("a Kata that is too slow to check a ticket item is no refusal: the tick is answered ask", async () => {
  const ticket = (await kata(["create", "Slow ticket", "--force-new", "--json"])).issue;
  const ref = refOf(ticket), c = conversation();
  await c.event("SessionStart");
  const content = `- [ ] ${ref}: fix it\n`;
  await written(c, writeTask(c, content), content, "Created file.");
  const edit = { Target: "- [ ]", Replacement: "- [x]" };
  const limits = LIMITS as { antigravityShowMs: number }, previous = limits.antigravityShowMs;
  limits.antigravityShowMs = 300;
  try {
    const started = Date.now();
    const answer = await withKata(wrapKata("slow-show.sh", "show", "sleep 1"), () => editTask(c, edit).pre());
    expect(answer).toEqual({ decision: "ask" });
    expect(Date.now() - started).toBeLessThan(15_000);
  } finally { limits.antigravityShowMs = previous; }
  // With Kata answering, the same tick is refused.
  expect(((await editTask(c, edit).pre()) as any).decision).toBe("deny");
});

const hookStatus = (contract: boolean) => `printf '{"harnesses":[{"harness":"antigravity","configured":{"contract":${contract}}}]}'\nexit 0`;
const MISSING = "Kata's contract hook for Antigravity is missing: none — run kata agent-hook install antigravity.";
const injected = (answer: any): string => answer.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
const edited = (id: string, change: (state: any) => void) => {
  const file = path.join(data, `${id}.json`), state = JSON.parse(readFileSync(file, "utf8"));
  change(state);
  writeFileSync(file, JSON.stringify(state));
};

test("the lead is told once, at its first event, that Kata's contract hook is missing, after the rest of the step", async () => {
  const missing = conversation();
  await withKata(wrapKata("hook-missing.sh", "agent-hook", hookStatus(false)), async () => {
    // A resumed conversation has no SessionStart: the first event of any kind checks.
    await missing.tool("run_command", { CommandLine: "echo hi" }).pre();
    const content = "- [ ] Count files\n";
    await written(missing, writeTask(missing, content), content, "Created file.");
    const first = injected(await missing.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }));
    expect(first).toContain("Count files");
    expect(first.endsWith(MISSING)).toBe(true);
    expect(injected(await missing.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 }))).not.toContain("contract hook");
  });
  const installed = conversation();
  await withKata(wrapKata("hook-installed.sh", "agent-hook", hookStatus(true)), async () => {
    await installed.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(installed, writeTask(installed, content), content, "Created file.");
    expect(injected(await installed.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).not.toContain("contract hook");
  });
});

test("Kata's hook installed without the contract counts as missing, and the notice names the install that adds it", async () => {
  const c = conversation();
  const attentionOnly = `printf '{"harnesses":[{"harness":"antigravity","configured":{"contract":false,"attention_start":true,"attention_end":false}}]}'\nexit 0`;
  await withKata(wrapKata("hook-attention-only.sh", "agent-hook", attentionOnly), async () => {
    await c.event("SessionStart");
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 })))
      .toContain("Kata's contract hook for Antigravity is missing: attention only (user) — run kata agent-hook install antigravity.");
  });
});

test("a status Kata could not give is no missing hook and is read again later", async () => {
  const c = conversation();
  await withKata(wrapKata("hook-broken.sh", "agent-hook", "echo not json\nexit 0"), async () => {
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).not.toContain("contract hook");
    expect(savedOf(c.id).hookRead).toBeUndefined();
    // Not read again at once, so a broken status costs one read a minute, not one per event.
    const tried = savedOf(c.id).hookTried;
    await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 });
    expect(savedOf(c.id).hookTried).toBe(tried);
  });
  edited(c.id, state => { state.hookTried -= 120_000; });
  await withKata(wrapKata("hook-missing-later.sh", "agent-hook", hookStatus(false)), async () => {
    await c.tool("run_command", { CommandLine: "echo hi" }).pre();
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 2 }))).toContain(MISSING);
  });
});

test("a notice already given is not repeated after an idle gap unless the hook came back and went again", async () => {
  const c = conversation();
  await withKata(wrapKata("hook-repeat-missing.sh", "agent-hook", hookStatus(false)), async () => {
    await c.event("SessionStart");
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).toContain(MISSING);
    edited(c.id, state => { state.seen -= 11 * 60_000; });
    await c.tool("run_command", { CommandLine: "echo hi" }).pre();
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 }))).not.toContain(MISSING);
  });
  await withKata(wrapKata("hook-repeat-back.sh", "agent-hook", hookStatus(true)), async () => {
    edited(c.id, state => { state.seen -= 11 * 60_000; });
    await c.tool("run_command", { CommandLine: "echo hi" }).pre();
  });
  await withKata(wrapKata("hook-repeat-gone.sh", "agent-hook", hookStatus(false)), async () => {
    edited(c.id, state => { state.seen -= 11 * 60_000; });
    await c.tool("run_command", { CommandLine: "echo hi" }).pre();
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 2 }))).toContain(MISSING);
  });
});

test("a conversation resumed after a long idle reads Kata's hook again", async () => {
  const c = conversation();
  await withKata(wrapKata("hook-resume-ok.sh", "agent-hook", hookStatus(true)), async () => {
    await c.event("SessionStart");
    expect(savedOf(c.id).hookRead).toBeDefined();
  });
  await withKata(wrapKata("hook-resume-gone.sh", "agent-hook", hookStatus(false)), async () => {
    // Soon after: the earlier read stands.
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).not.toContain("contract hook");
    edited(c.id, state => { state.seen -= 11 * 60_000; });
    await c.tool("run_command", { CommandLine: "echo hi" }).pre();
    expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 }))).toContain(MISSING);
  });
});

test("the plan rules are injected once; a changed plan injects only the plan", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const one = "- [ ] Count files\n";
  await written(c, writeTask(c, one), one, "Created file.");
  const first = injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }));
  expect(first).toContain("is mirrored into Kata");
  const two = "- [ ] Count files\n- [ ] Write summary\n";
  await written(c, writeTask(c, two), two, "Created file.");
  const second = injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 }));
  expect(second).toContain("Write summary");
  expect(second).not.toContain("is mirrored into Kata");
});

// A fake `kata` subcommand that hangs polls for a release file instead of sleeping for a set time, so it ends as soon as the test
// releases it (and any call the core starts later finds the file and fails at once): nothing outlives the test file.
const released: string[] = [];
const hangUntil = (release: string) => { released.push(release); return `n=0\nwhile [ ! -e ${release} ] && [ $n -lt 200 ]; do n=$((n+1)); sleep 0.2; done\nexit 1`; };
const endHung = (release: string) => { writeFileSync(release, ""); };
afterAll(() => { for (const release of released) endHung(release); });

// Releases every fake `show` the test hung (a core job may start one after the first) and waits for the state lock to be free.
async function endHungWork(hold: string, lock: string): Promise<boolean> {
  for (let tries = 0; existsSync(lock) && tries < 100; tries++) { endHung(hold); await new Promise(resolve => setTimeout(resolve, 100)); }
  const released = !existsSync(lock);
  // Work the core queued past the lock may start one more; it finds the release and fails at once.
  for (let tries = 0; tries < 30; tries++) { endHung(hold); await new Promise(resolve => setTimeout(resolve, 100)); }
  return released;
}
// The lock of an event that is running now: it appears, then goes (the event ended and saved, or was dropped).
async function lockCycle(lock: string): Promise<boolean> {
  let appeared = false;
  for (let tries = 0; tries < 500 && !(appeared && !existsSync(lock)); tries++) { appeared ||= existsSync(lock); await new Promise(resolve => setTimeout(resolve, 10)); }
  return appeared && !existsSync(lock);
}

test("a Kata that never answers a ticket tick still gets an answer inside agy's hook limit, and the lock is free once its work ends", async () => {
  const ticket = (await kata(["create", "Hung ticket", "--force-new", "--json"])).issue;
  const ref = refOf(ticket), c = conversation();
  await c.event("SessionStart");
  const content = `- [ ] ${ref}: fix it\n`;
  await written(c, writeTask(c, content), content, "Created file.");
  // The fake hangs until the test releases it.
  const hold = path.join(scratch, "hung-show.release");
  const started = Date.now();
  try {
    const answer = await withKata(wrapKata("hung-show.sh", "show", hangUntil(hold)), () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre());
    expect(answer).toEqual({ decision: "ask" });
    expect(Date.now() - started).toBeLessThan(25_000);
  } finally { endHung(hold); }
  expect(await endHungWork(hold, path.join(data, `${c.id}.json.lock`))).toBe(true);
}, 40_000);

test("the budget's own timer answers a PreToolUse ask, never {}, when nothing else has", async () => {
  const ticket = (await kata(["create", "Budget ticket", "--force-new", "--json"])).issue;
  const ref = refOf(ticket), c = conversation();
  await c.event("SessionStart");
  const content = `- [ ] ${ref}: fix it\n`;
  await written(c, writeTask(c, content), content, "Created file.");
  const hold = path.join(scratch, "budget-show.release");
  const limits = LIMITS as { antigravityShowMs: number }, shown = limits.antigravityShowMs, budget = HOOK_LIMITS.budgetMs;
  // The show's own bound is above the budget, so only the budget can end the wait.
  limits.antigravityShowMs = 60_000;
  HOOK_LIMITS.budgetMs = 2_500;
  try {
    const started = Date.now();
    const answer = await withKata(wrapKata("budget-show.sh", "show", hangUntil(hold)), () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre());
    expect(answer).toEqual({ decision: "ask" });
    expect(Date.now() - started).toBeLessThan(6_000);
  } finally { limits.antigravityShowMs = shown; HOOK_LIMITS.budgetMs = budget; endHung(hold); }
  await endHungWork(hold, path.join(data, `${c.id}.json.lock`));
}, 40_000);

test("an event the budget answered for saves nothing; one that answered for itself saves", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const budget = HOOK_LIMITS.budgetMs, before = savedOf(c.id);
  HOOK_LIMITS.budgetMs = 1;
  try {
    // agy got `{}` at once; the work that built the step goes on, and its lock is taken and released.
    const lock = path.join(data, `${c.id}.json.lock`);
    const answered = c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 });
    expect(await answered).toEqual({});
    expect(await lockCycle(lock)).toBe(true);
  } finally { HOOK_LIMITS.budgetMs = budget; }
  const after = savedOf(c.id);
  expect(after.told).toEqual({});
  expect(after.seen).toBe(before.seen);
  expect(after.entries).toEqual(before.entries);
  expect(after.reminders).toBe(before.reminders);
  // Answered by the work: the step is given and recorded.
  expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 }))).toContain("Count files");
  expect(Object.keys(savedOf(c.id).told).length).toBeGreaterThan(0);
});

test("a lock that cannot be removed after the work answered does not turn its answer into a failure", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const remove = spyOn(fsp, "rm").mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
  const errors = spyOn(process.stderr, "write").mockImplementation(() => true);
  let answer: any;
  try { answer = await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }); }
  finally { remove.mockRestore(); errors.mockRestore(); rmSync(path.join(data, `${c.id}.json.lock`), { recursive: true, force: true }); }
  expect(injected(answer)).toContain("Count files");
  expect(Object.keys(savedOf(c.id).told).length).toBeGreaterThan(0);
});

test("a queued core job that hangs past the budget is cut off before the answer, and the next event is not held by it", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const hold = path.join(scratch, "queued-create.release");
  const budget = HOOK_LIMITS.budgetMs;
  HOOK_LIMITS.budgetMs = 3_000;
  const content = "- [ ] Count files\n";
  const started = Date.now();
  try {
    // The mirror's `kata create` hangs: the event's own function waits for it or the drain does, and either is cut off before the budget.
    await withKata(wrapKata("queued-create.sh", "create", hangUntil(hold)), async () => {
      writeFileSync(c.task, content);
      await writeTask(c, content).post("Created file.");
    });
    expect(Date.now() - started).toBeLessThan(4_000);
  } finally { HOOK_LIMITS.budgetMs = budget; endHung(hold); }
  await endHungWork(hold, path.join(data, `${c.id}.json.lock`));
  // The hung job was ended: the next event is not held by it and gives its step.
  expect(injected(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }))).toContain("is mirrored into Kata");
}, 40_000);

test("PreInvocation injects the plan once, as agy's injectSteps array", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "- [ ] Count files\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const first = await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 0 }) as any;
  expect(Array.isArray(first.injectSteps)).toBe(true);
  expect(first.injectSteps[0].systemMessage.systemMessage).toContain("Count files");
  expect(first.injectSteps[0].systemMessage.systemMessage).toContain("task.md");
  expect(first.injectSteps[0].systemMessage.systemMessage).not.toMatch(/\btodo (?:done|drop|rm|append|init|start)\b|\/todo\b/);
  expect(await c.event("PreInvocation", { initialNumSteps: 1, invocationNum: 1 })).toEqual({});
});

test("Stop reminds the lead of open tasks a few times, and not while subagents still run", async () => {
  const limits = LIMITS as { boundMs: number }, previousBound = limits.boundMs;
  limits.boundMs = 10_000;
  try {
    const c = conversation();
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    expect(await c.event("Stop", stop(false))).toEqual({});
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(await c.event("Stop", stop()));
    const reminders = answers.filter((answer: any) => answer.decision === "continue");
    expect(reminders).toHaveLength(LIMITS.maxReminders);
    expect(answers.slice(LIMITS.maxReminders)).toEqual([{}, {}]);
    expect((reminders[0] as any).reason).toContain("Count files");
    expect((reminders[1] as any).reason).toContain("reminder 2/3");
    expect((reminders[2] as any).reason).toContain("reminder 3/3");
  } finally { limits.boundMs = previousBound; }
});

test("Stop limits reminders across lead tool calls", async () => {
  const limits = LIMITS as { boundMs: number }, previousBound = limits.boundMs;
  limits.boundMs = 10_000;
  try {
    const c = conversation();
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    const answers = [];
    for (let i = 0; i < 5; i++) {
      if (i > 0) await c.tool("run_command", { CommandLine: "echo progress" }).post("Command exited with code 0.");
      answers.push(await c.event("Stop", stop()));
    }
    expect(answers.filter((answer: any) => answer.decision === "continue")).toHaveLength(LIMITS.maxReminders);
    expect(answers.slice(LIMITS.maxReminders)).toEqual([{}, {}]);
  } finally { limits.boundMs = previousBound; }
});

test("Stop respects the last assistant question and settles when the transcript is missing", async () => {
  const limits = LIMITS as { boundMs: number }, previousBound = limits.boundMs;
  limits.boundMs = 10_000;
  try {
    const c = conversation();
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    expect((await c.event("Stop", stop()) as any).decision).toBe("continue");
    writeFileSync(c.transcriptPath, [
      { source: "MODEL", type: "PLANNER_RESPONSE", content: "Earlier answer." },
      { source: "MODEL", type: "PLANNER_RESPONSE", content: "Which folder?" },
      { source: "SYSTEM", type: "GENERIC", content: "Not the assistant." },
    ].map(row => JSON.stringify(row)).join("\n"));
    expect(await c.event("Stop", stop())).toEqual({});
    rmSync(c.transcriptPath);
    expect(await c.event("Stop", stop())).toEqual({});
  } finally { limits.boundMs = previousBound; }
});
