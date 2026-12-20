import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { fileStore } from "../../core/file-session";
import { drain, handle, type HookEvent } from "../../plugins/antigravity/src/hook";
import { EVIDENCE, MESSAGE, poll, realKata, until } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { internalFailure } from "../support/kata-errors";
import { delegateKeys } from "../../core/model";
import { LIMITS } from "../../plugins/antigravity/core/limits";

// The Antigravity hook against a real Kata, fed the payloads agy 1.5.23 sent in the maintainer's capture
// (https://gist.github.com/Dangerboi/d3cd52cb662e45110595970792c35147): field names, tool names and `result` texts as captured.
const PROJECT = "agytest";
const DELEGATE = delegateKeys("antigravity");
const { kata, show, cwd, scratch, sessionParents, binary, qref, children, childRef, titles, commentsOf, ticketRef } = realKata({ prefix: "antigravity", author: "antigravity-builder", project: PROJECT, adopt: true });
const plugin = path.join(import.meta.dir, "../../plugins/antigravity");

let data = "", sequence = 0;
beforeEach(() => {
  data = mkdtempSync(path.join(scratch, "plugin-data-"));
  process.env.PLUGIN_DATA = data;
});

// The hook's clock: real time, plus what `later` has moved it on.
let skew = 0;
const clock = () => Date.now() + skew;

// A conversation as agy names it: its id, its root (the lead's id; its own for a lead) and its artifact folder.
function conversation(root?: string, omitRoot = false) {
  const id = `${root ? "child" : "lead"}-${++sequence}-${crypto.randomUUID()}`;
  const brain = path.join(scratch, "brain", id);
  mkdirSync(brain, { recursive: true });
  const transcriptPath = path.join(brain, ".system_generated/logs/transcript_full.jsonl");
  mkdirSync(path.dirname(transcriptPath), { recursive: true });
  writeFileSync(transcriptPath, JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "Finished." }) + "\n");
  const base = { artifactDirectoryPath: brain, conversationId: id, cwd, ...(omitRoot ? {} : { rootConversationId: root ?? id }), workspacePaths: [cwd], modelName: "gemini-4-hydrogen-high", transcriptPath };
  // The hook's budget for this conversation's events (undefined: the hook's own), and what runs when one of its events finds the lead's spawn still unbound.
  const limit: { budgetMs?: number; spawnPending?: () => void; spawnDrain?: (root: string, cwd: string) => void } = {};
  const event = (hookEventName: string, extra: HookEvent = {}) => handle({ ...base, hookEventName, ...extra }, { budgetMs: limit.budgetMs, now: clock, spawnPending: limit.spawnPending, spawnDrain: limit.spawnDrain ?? (() => undefined) });
  const tool = (name: string, args: HookEvent, id = `call_${++sequence}`) => ({
    pre: () => event("PreToolUse", { stepIdx: 2, toolCall: { args, id, name } }),
    post: (result: string, error = "") => event("PostToolUse", { error, result, stepIdx: 2, toolCall: { args, id, name } }),
  });
  return { id, brain, task: path.join(brain, "task.md"), transcriptPath, event, tool, limit };
}

const stop = (fullyIdle = true) => ({ continuationActive: false, error: "", executionNum: 0, fullyIdle, terminationReason: "NO_TOOL_CALL" });
type Conversation = ReturnType<typeof conversation>;
const writeTask = (c: Conversation, Content: string) => c.tool("write_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Content, Overwrite: true, Path: c.task });
const editTask = (c: Conversation, args: HookEvent) => c.tool("edit_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Path: c.task, ...args });
const close = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--test", EVIDENCE[0].slice("test:".length), "--json"]);

/** The Kata parent the conversation's plan was mirrored under. */
async function parentOf(lead: string): Promise<string | undefined> {
  const [parent] = await sessionParents("antigravity", lead);
  return parent ? qref(parent) : undefined;
}
async function childrenOf(lead: string): Promise<any[]> {
  const parent = await parentOf(lead);
  return parent ? children(parent) : [];
}
const planRef = async (lead: string, title: string): Promise<string> => childRef((await parentOf(lead))!, title);

// agy writes the file between its PreToolUse and PostToolUse; the tests do the same.
async function written(c: Conversation, call: ReturnType<typeof writeTask>, content: string, result: string) {
  expect(await call.pre()).toEqual({ decision: "ask" });
  writeFileSync(c.task, content);
  expect(await call.post(result)).toEqual({});
}
/** A lead that started and wrote `content` as its task.md. */
async function planned(content: string, rootless = false): Promise<Conversation> {
  const c = conversation(undefined, rootless);
  await c.event("SessionStart");
  await written(c, writeTask(c, content), content, "Created file.");
  return c;
}

/** The text agy answers an `invoke_subagent` call with, as captured. */
const created = (id: string) => `Created the following subagent:\n{\n  "conversationId":  "${id}",\n  "logAbsoluteUri":  "file:///tmp/ag/home/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl",\n  "workspaceUris":  [\n    "file:///tmp/ag/ws"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`;
const COUNT_FILES = 'Plan item "Count files": run ls and report how many entries there are.';
/** The lead's `invoke_subagent` call, its PreToolUse answered; `bind(child)` reports the child agy created. */
async function spawning(lead: Conversation, Prompt: string, Role = "File Counter") {
  const call = lead.tool("invoke_subagent", { Prompt, Role, TypeName: "self" });
  expect(await call.pre()).toEqual({ decision: "ask" });
  return { call, bind: (child: Conversation) => call.post(created(child.id)) };
}
const injected = (answer: any): string => answer.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
const firstTurn = (c: Conversation, invocationNum = 0) => c.event("PreInvocation", { initialNumSteps: 1, invocationNum });
const teammateOf = (routed: any): string | undefined => /--teammate '([^']+)'/.exec(routed?.overwrite?.CommandLine ?? "")?.[1];
const shell = (c: Conversation, CommandLine: string) => c.tool("run_command", { CommandLine, WaitMsBeforeAsync: 5000, toolSummary: "run" });
/** The same events as of `ms` later: a conversation idle for that long, without waiting for it. */
async function later<T>(ms: number, run: () => Promise<T>): Promise<T> {
  skew = ms;
  try { return await run(); } finally { skew = 0; }
}
/** The Stop reminder's wait for Kata runs under the hook's own bound; a slow machine must not cut it short. */
async function withBound<T>(run: () => Promise<T>): Promise<T> {
  const limits = LIMITS as { boundMs: number }, previous = limits.boundMs;
  limits.boundMs = 10_000;
  try { return await run(); } finally { limits.boundMs = previous; }
}

test("task.md lines become phases and native statuses", async () => {
  const c = await planned("# Tasks\n\n- [ ] Count files\n- [/] Write summary\n## Docs\n- [ ] Ship\nplain text\n");
  const items = await childrenOf(c.id);
  expect(items.map(item => item.title).sort()).toEqual(["Count files", "Ship", "Write summary"]);
  // `[/]` is the one in progress: claimed by the session; plain text is no item.
  expect(items.filter(item => item.owner).map(item => item.title)).toEqual(["Write summary"]);
});

test("checklist phases can be reordered", async () => {
  const content = "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Ship\n";
  const c = await planned(content);
  expect((await childrenOf(c.id)).map(item => item.title).sort()).toEqual(["Run tests", "Ship"]);
  expect(await writeTask(c, "# Frontend\n- [ ] Ship\n# Backend\n- [ ] Run tests\n").pre()).toEqual({ decision: "ask" });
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

test("a newer state record is not overwritten", async () => {
  const c = conversation();
  const record = '{ "version": 999, "future": [1, 2] }\n';
  const file = path.join(data, `${c.id}.json`);
  writeFileSync(file, record);
  await expect(c.tool("run_command", { CommandLine: "echo hi" }).pre()).rejects.toThrow("newer plugin");
  expect(readFileSync(file, "utf8")).toBe(record);
});

test("an edit_file the hook cannot apply to task.md is answered ask, and $ in a replacement stays literal", async () => {
  const c = await planned("- [ ] Count files\n");
  expect(await editTask(c, { Target: "- [ ] Not in the file", Replacement: "- [ ] Other" }).pre()).toEqual({ decision: "ask" });
  expect(await editTask(c, { Path: path.join(cwd, "notes.txt"), Target: "a", Replacement: "b" }).pre()).toEqual({ decision: "ask" });
  // `$&` expanded as a replacement pattern would repeat the matched item: a duplicate title, which is refused.
  expect(await editTask(c, { Target: "- [ ] Count files", Replacement: "- [ ] Count files\n$&" }).pre()).toEqual({ decision: "ask" });
});

test("only the lead is given the plan rules: a subagent's task.md is not mirrored", async () => {
  const lead = await planned("- [ ] Count files\n");
  expect(injected(await firstTurn(lead))).toContain("is mirrored into Kata");
  const child = conversation(lead.id);
  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).not.toMatch(/mirrored|task\.md/);
});

test("Stop's reminder tells agy what it can do", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  const reminder = (await c.event("Stop", stop()) as any).reason as string;
  expect(reminder).toContain("Count files");
  expect(reminder).toContain("kata close <ref> --wontfix");
  expect(reminder).toContain("task.md");
}));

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

test("a tool the plugin has no objection to is answered ask, never a bare {}", async () => {
  const c = conversation();
  await c.event("SessionStart");
  expect(await shell(c, "echo hi").pre()).toEqual({ decision: "ask" });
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
  const statuses = async () => (await childrenOf(c.id)).map(child => [child.title, child.status]).sort();
  expect(await statuses()).toEqual([["Count files", "open"], ["Write summary", "open"]]);
  const ref = await planRef(c.id, "Count files");

  const mark = { Replacement: "- [x] Count files", Target: "- [ ] Count files" };
  const refused = await editTask(c, mark).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(ref);
  expect(refused.reason).toContain("[x] again");

  await close(ref);
  await written(c, editTask(c, mark), content.replace("- [ ] Count files", "- [x] Count files"), "Made 1 replacement in task.md starting at line 3 (+1/-1 lines).");
  expect(await statuses()).toEqual([["Count files", "closed"], ["Write summary", "open"]]);
});

test("a task.md the shell shortened or deleted is gated against the list last mirrored", async () => {
  const c = await planned("- [ ] Keep me\n- [ ] Drop me\n");
  const dropped = await planRef(c.id, "Drop me");
  // run_command (`sed -i`, `rm`) changes the file with no task.md hook; the next write is still gated.
  for (const change of ["unchanged", "shortened", "deleted"] as const) {
    if (change === "deleted") rmSync(c.task);
    else if (change === "shortened") writeFileSync(c.task, "- [ ] Keep me\n");
    const proposed = change === "unchanged" ? "- [ ] Keep me\n" : "- [ ] Keep me\n- [ ] Another\n";
    const refused = await writeTask(c, proposed).pre() as { decision: string; reason: string };
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain("Drop me");
    if (change === "unchanged") expect(refused.reason).toContain("kata close <ref> --wontfix");
    expect((await show(dropped)).issue.status).toBe("open");
  }
});

test("several edits in one edit_file call are read as agy sends them", async () => {
  const c = await planned("- [ ] One\n- [ ] Two\n- [ ] Three\n");
  const edits = { Edits: [{ Replacement: "- [x] One", Target: "- [ ] One" }, { Replacement: "- [x] Three", Target: "- [ ] Three" }] };
  const refused = await editTask(c, edits).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain("\"One\"");
  expect(refused.reason).toContain("\"Three\"");
  expect(refused.reason).not.toContain("\"Two\"");
});

test("the last item of an open reused ticket may be ticked: the ticket stays open", async () => {
  const ref = await ticketRef("Reused ticket");
  await planned(`- [ ] ${ref}: fix it\n`).then(async c => {
    const titles = (await kata(["list", "--status", "all", "--json"])).issues.map((issue: any) => issue.title);
    expect(titles.filter((title: string) => /fix it|Reused ticket/.test(title))).toEqual(["Reused ticket"]);
    expect(await editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre()).toEqual({ decision: "ask" });
  });
});

test("an unresolved ticket notice survives until the next invocation", async () => {
  const c = await planned(`- [ ] ${PROJECT}#abcd: missing ticket\n`);
  expect(injected(await firstTurn(c))).toContain("missing ticket");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("a shell call gets the transcript pair on a close", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const routed = await shell(c, "kata close agytest#abcd --done").pre() as any;
  expect(routed.decision).toBe("ask");
  expect(routed.overwrite.CommandLine).toContain("KATA_TRANSCRIPT_AGENT");
  expect(routed.overwrite.CommandLine).toContain(c.id);
});

test("a kata claim counts only when its result says it exited 0", async () => {
  // agy leaves `error` empty when a command fails: only the exit line tells a refused claim from one that landed.
  const claimThenPlan = async (code: number) => {
    const ticket = await ticketRef(`Claimed with exit ${code}`);
    // Both tickets are this actor's in Kata: only the exit line says which claim the session made.
    await kata(["claim", ticket, "--json"]);
    const c = conversation();
    await c.event("SessionStart");
    await shell(c, `kata claim ${ticket}`).post(`Command exited with code ${code}.\n\nCommand output:\n${code ? "kata: claim refused" : `OK claim ${ticket}`}\n`);
    const content = `- [ ] Work after exit ${code}\n`;
    await written(c, writeTask(c, content), content, "Created file.");
    return titles(ticket);
  };
  // A refused claim (exit 4) adopts nothing: the plan gets a parent of its own.
  expect(await claimThenPlan(4)).toEqual([]);
  // A claim that exited 0 makes its ticket the plan's parent.
  expect(await claimThenPlan(0)).toEqual(["Work after exit 0"]);
});

test("a commit message or repository file that names a plan ref is refused with a reason", async () => {
  const c = await planned("- [ ] Guard refs\n");
  const ref = await planRef(c.id, "Guard refs");
  const commit = await shell(c, `git commit -m "fix ${ref}"`).pre() as any;
  expect(commit.decision).toBe("deny");
  expect(commit.reason).toContain(ref);
  const file = await c.tool("write_file", { Content: `see ${ref}`, Overwrite: true, Path: path.join(cwd, "notes.txt") }).pre() as any;
  expect(file.decision).toBe("deny");
  expect(file.reason).toContain(ref);
});

test("a subagent is bound by its spawn result and hands back a closed assignment", async () => {
  const lead = await planned("# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  // Core binds a spawn whose text quotes the item's title or names its ref, as on every host.
  await (await spawning(lead, COUNT_FILES)).bind(child);

  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).toContain(ref);
  expect(teammateOf(await shell(child, `kata comment ${ref} --body counted`).pre())).toBeDefined();
  // A closed assignment still needs its final report handed back.
  await close(ref);
  await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  await lead.event("Stop", stop(false));
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await commentsOf(ref)).join("\n")).toContain("3 entries");
});

test("a child's next tool call retries a ticket assignment that failed at its start, though the child's own core never started the lead's session", async () => {
  const ref = await ticketRef("Retried ticket");
  const lead = await planned(`- [ ] ${ref}: count files\n`);
  const child = conversation(lead.id);
  const refusing = wrapKata("refuse-assign");
  refusing.refuse("meta set * antigravity.subagent_id*", internalFailure("Kata is busy"));
  try {
    await withKata(refusing.path, async () => {
      await (await spawning(lead, `Work "${ref}: count files" and report back.`)).bind(child);
      await child.event("SessionStart");
    });
  } finally { refusing.refuse(undefined); }
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
  await shell(child, "ls").pre();
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeDefined();
});

// The core decides the `--body-stdin` switch; this is the one check that a report too long for an argument reaches Kata through the hook's exec.
test("a subagent's long final message is posted whole as its report", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  await (await spawning(lead, COUNT_FILES)).bind(child);
  await child.event("SessionStart");
  await close(ref);
  const text = "r".repeat(50_000);
  await child.tool("send_message", { Message: text, Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  await lead.event("Stop", stop(false));
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await commentsOf(ref)).some(body => body.includes(text))).toBe(true);
});

test("an untracked child uses its delegate record teammate", async () => {
  const lead = await planned("- [ ] Count files\n");
  const first = conversation(lead.id), second = conversation(lead.id);
  await (await spawning(lead, "Research the topic", "researcher")).bind(first);
  await (await spawning(lead, "Survey the code", "surveyor")).bind(second);
  const teammates = [await shell(first, "kata show X").pre(), await shell(first, "kata show Y").pre(), await shell(second, "kata show X").pre()].map(teammateOf);
  expect(teammates[0]).toBeDefined();
  expect(teammates[1]).toBe(teammates[0]);
  expect(teammates[2]).not.toBe(teammates[0]);
  // An untracked child is shown no assignment.
  expect(injected(await firstTurn(first))).not.toContain("Count files");
});

test("a bound child without rootConversationId reaches its delegate", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  await (await spawning(lead, 'Plan item "Count files": run ls')).bind(child);
  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).toContain(ref);
  expect(teammateOf(await shell(child, `kata comment ${ref} --body counted`).pre())).toBeDefined();
  await close(ref);
  await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post("Message sent.");
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await commentsOf(ref)).join("\n")).toContain("3 entries");
});

// An event of a child waits for the lead's PostToolUse to bind it; had it answered at once, nothing would route its command to the item.
// Resolves once the child's event has found the spawn unbound; `answer` is the event, begun after `waitingFor(child)`.
const WAITING = Symbol("still waiting");
const waitingFor = (child: Conversation) => new Promise<void>(resolve => { child.limit.spawnPending = resolve; });
const stillWaiting = async (answer: Promise<unknown>, found: Promise<void>) => { await found; return await Promise.race([answer, Promise.resolve(WAITING)]) === WAITING; };

test("a child event waits for the lead's pending spawn to bind its exact id", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  const found = waitingFor(child);
  const first = shell(child, `kata comment ${ref} --body counted`).pre();
  expect(await stillWaiting(first, found)).toBe(true);
  await spawn.bind(child);
  expect(teammateOf(await first)).toBeDefined();
  expect(injected(await firstTurn(child))).toContain(ref);
});

test("a rootless lead binds its pending spawn without waiting on itself", async () => {
  const lead = await planned("- [ ] Count files\n", true);
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  expect(await spawn.bind(child)).toEqual({});
  expect(injected(await firstTurn(child))).toContain(ref);
});

test("a rootless child waits for a pending spawn and routes its first command", async () => {
  // With no spawn pending, an unrelated rootless conversation is answered at once.
  const unrelated = conversation(undefined, true);
  expect(await shell(unrelated, "echo hi").pre()).toEqual({ decision: "ask" });

  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  const found = waitingFor(child);
  const first = shell(child, `kata comment ${ref} --body counted`).pre();
  expect(await stillWaiting(first, found)).toBe(true);
  await spawn.bind(child);
  expect(teammateOf(await first)).toBeDefined();
  expect(injected(await firstTurn(child))).toContain(ref);
});

// Its next turn (PreInvocation) and its next tool call (PreToolUse) each resume it on their own.
test("a subagent resumes its item on its next turn or tool call and its final report hands it back", async () => {
  for (const wake of ["turn", "tool"] as const) {
    const lead = await planned("- [ ] Count files\n");
    const ref = await planRef(lead.id, "Count files");
    const child = conversation(lead.id);
    await (await spawning(lead, COUNT_FILES)).bind(child);
    await child.event("SessionStart");
    await firstTurn(child);
    // The child asks for guidance and goes idle; the lead's turn ends before it answers.
    await child.tool("send_message", { Message: "Which folder should I count?", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop(false));
    // The lead's answer wakes the child: its next turn and tool call resume the item.
    if (wake === "turn") await firstTurn(child, 1);
    else expect(await shell(child, "ls").pre()).toEqual({ decision: "ask" });
    await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop());
    const comments = (await commentsOf(ref)).join("\n");
    expect(comments).toContain("3 entries");
    // The question was its first report: posted once when the item went back, not again with the final one.
    expect(comments.split("Which folder should I count?")).toHaveLength(2);
  }
});

test("two subagents started in parallel each bind to their own item", async () => {
  const lead = await planned("- [ ] Alpha\n- [ ] Beta\n");
  const alphaRef = await planRef(lead.id, "Alpha"), betaRef = await planRef(lead.id, "Beta");
  const alpha = conversation(lead.id), beta = conversation(lead.id);
  const first = await spawning(lead, "Run: echo alpha for \"Alpha\"\nReturn the exact output of the command.", "Alpha Runner");
  const second = await spawning(lead, "Run: echo beta for \"Beta\"\nReturn the exact output of the command.", "Beta Runner");
  await first.bind(alpha);
  await second.bind(beta);
  const [forAlpha, forBeta] = [injected(await firstTurn(alpha)), injected(await firstTurn(beta))];
  expect(forAlpha).toContain(alphaRef);
  expect(forAlpha).not.toContain(betaRef);
  expect(forBeta).toContain(betaRef);
  expect(forBeta).not.toContain(alphaRef);
});

test("a pending spawn refuses a second subagent for the same item, however long it has been pending", async () => {
  const lead = await planned("- [ ] Alpha\n");
  const ref = await planRef(lead.id, "Alpha");
  const alpha = conversation(lead.id);
  const first = await spawning(lead, 'Run "Alpha"', "First");
  const refusedAs = async (role: string) => {
    const refused = await lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: role, TypeName: "self" }).pre() as { decision: string; reason: string };
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain(ref);
    expect(refused.reason).toContain("already delegated");
  };
  await refusedAs("Second");
  await later(4_000, () => refusedAs("Third"));
  await first.bind(alpha);
  expect(injected(await firstTurn(alpha))).toContain(ref);
});

test("a spawn agy never ran stops reserving its item at the lead's next turn or stop", async () => {
  const lead = await planned("- [ ] Alpha\n");
  await spawning(lead, 'Run "Alpha"', "First");
  await firstTurn(lead, 1);
  await spawning(lead, 'Run "Alpha"', "Second");
  await lead.event("Stop", stop());
  await spawning(lead, 'Run "Alpha"', "Third");
});

test("a subagent that names no plan item runs untracked, and one whose result does not parse is left alone", async () => {
  const lead = await planned("- [ ] Count files\n");
  const child = conversation(lead.id);
  await (await spawning(lead, "Run: echo alpha", "Alpha Runner")).bind(child);
  expect(injected(await firstTurn(child))).not.toContain("Count files");
  // The capture's own prompt names the item without quotes: core does not bind it either.
  const loose = conversation(lead.id);
  await (await spawning(lead, "Plan item Count files: run ls and report how many entries there are.")).bind(loose);
  expect(injected(await firstTurn(loose))).not.toContain("Count files");

  // A result with no conversation id, or none of agy's, gives no child: the item's quoted title is not bound either.
  const unparsed = [`Created the following subagent:\n{ "logAbsoluteUri": "file:///x" }`, "Created the following subagent:\nnot json", "Created the following subagent: something agy never sent"];
  for (const result of unparsed) {
    const call = lead.tool("invoke_subagent", { Prompt: "Plan item Count files", Role: "Counter", TypeName: "self" });
    expect(await call.pre()).toEqual({ decision: "ask" });
    expect(await call.post(result)).toEqual({});
  }
  const stray = conversation(lead.id);
  expect(injected(await firstTurn(stray))).not.toContain("Count files");
});

// Every wrapper a test made: a call one holds is released after the file, so nothing outlives it.
const wrappers: ReturnType<typeof kataWrapper>[] = [];
afterAll(() => { for (const wrapper of wrappers) wrapper.reset(); });
const wrapKata = (name: string) => { const wrapper = kataWrapper(scratch, { target: binary, name }); wrappers.push(wrapper); return wrapper; };
/** A `kata` that answers every `agent-hook` call with `stdout` and is the real one otherwise. */
function hookKata(name: string, stdout: string) {
  const wrapper = wrapKata(name);
  wrapper.answer("agent-hook*", stdout);
  return wrapper;
}
const hookReads = (wrapper: ReturnType<typeof kataWrapper>) => wrapper.kataCalls().filter(call => call.startsWith("agent-hook")).length;
async function withKata<T>(file: string, run: () => Promise<T>): Promise<T> {
  process.env.KATA_EXECUTABLE = file;
  try { return await run(); } finally { delete process.env.KATA_EXECUTABLE; }
}

const hookStatus = (contract: boolean) => JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract } }] });
const MISSING = "contract hook is not set up for antigravity";
const INSTALL = "kata agent-hook install antigravity";
const expectMissing = (text: string) => { expect(text).toContain(MISSING); expect(text).toContain(INSTALL); };

test("the lead is told once, at its first event, that Kata's contract hook is missing, after the rest of the step", async () => {
  const missing = conversation();
  await withKata(hookKata("hook-missing", hookStatus(false)).path, async () => {
    // A resumed conversation has no SessionStart: the first event of any kind checks.
    await shell(missing, "echo hi").pre();
    const content = "- [ ] Count files\n";
    await written(missing, writeTask(missing, content), content, "Created file.");
    const first = injected(await firstTurn(missing));
    expect(first).toContain("Count files");
    expectMissing(first);
    expect(injected(await firstTurn(missing, 1))).not.toContain(MISSING);
  });
  const installed = conversation();
  await withKata(hookKata("hook-installed", hookStatus(true)).path, async () => {
    await installed.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(installed, writeTask(installed, content), content, "Created file.");
    expect(injected(await firstTurn(installed))).not.toContain(MISSING);
  });
});

test("Kata's hook installed without the contract counts as missing, and the notice names the install that adds it", async () => {
  const c = conversation();
  const attentionOnly = JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: true, attention_end: false } }] });
  await withKata(hookKata("hook-attention-only", attentionOnly).path, async () => {
    await c.event("SessionStart");
    expectMissing(injected(await firstTurn(c)));
  });
});

test("a status Kata could not give is no missing hook and is read again later", async () => {
  const c = conversation();
  const broken = hookKata("hook-broken", "not json\n");
  await withKata(broken.path, async () => {
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    expect(injected(await firstTurn(c))).not.toContain(MISSING);
    // Not read again at once, so a broken status costs one read a minute, not one per event.
    const reads = hookReads(broken);
    expect(reads).toBeGreaterThan(0);
    await firstTurn(c, 1);
    expect(hookReads(broken)).toBe(reads);
  });
  await withKata(hookKata("hook-missing-later", hookStatus(false)).path, () => later(120_000, async () => {
    await shell(c, "echo hi").pre();
    expectMissing(injected(await firstTurn(c, 2)));
  }));
});

test("a notice already given is not repeated after an idle gap", async () => {
  const c = conversation();
  await withKata(hookKata("hook-repeat-missing", hookStatus(false)).path, async () => {
    await c.event("SessionStart");
    expect(injected(await firstTurn(c))).toContain(MISSING);
    await later(11 * 60_000, async () => {
      await shell(c, "echo hi").pre();
      expect(injected(await firstTurn(c, 1))).not.toContain(MISSING);
    });
  });
});

test("a Kata that cannot be started is told to the lead at its first event, once", async () => {
  const c = conversation();
  await withKata(path.join(scratch, "no-such-kata"), async () => {
    await c.event("SessionStart");
    expect(injected(await firstTurn(c))).toContain("Kata cannot be started");
    expect(injected(await firstTurn(c, 1))).not.toContain("Kata cannot be started");
  });
});

test("a conversation resumed after a long idle reads Kata's hook again", async () => {
  const c = conversation();
  await withKata(hookKata("hook-resume-ok", hookStatus(true)).path, () => c.event("SessionStart"));
  await withKata(hookKata("hook-resume-gone", hookStatus(false)).path, async () => {
    // Soon after: the earlier read stands.
    expect(injected(await firstTurn(c))).not.toContain(MISSING);
    await later(11 * 60_000, async () => {
      await shell(c, "echo hi").pre();
      expect(injected(await firstTurn(c, 1))).toContain(MISSING);
    });
  });
});

// The switch that has the plugin supply what Kata's hook does not, with KATA_REF set for the attention it starts.
async function withSwitch<T>(ref: string, run: () => Promise<T>): Promise<T> {
  const saved = process.env.KATA_REF;
  process.env.KATA_ANTIGRAVITY_CONTRACT = "on";
  process.env.KATA_REF = ref;
  try { return await run(); } finally {
    delete process.env.KATA_ANTIGRAVITY_CONTRACT;
    if (saved === undefined) delete process.env.KATA_REF; else process.env.KATA_REF = saved;
  }
}
const statusOf = (contract: boolean, attention: boolean) => JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract, attention_start: attention, attention_end: false } }] });
const attentionCalls = (wrapper: ReturnType<typeof kataWrapper>) => wrapper.kataCalls().filter(call => call.startsWith("agent-hook attention-native antigravity"));
const CONTRACT = "Use kata for requested changes";

test("with KATA_ANTIGRAVITY_CONTRACT on and no Kata hook, the lead's SessionStart carries the contract once and starts KATA_REF's attention, and a child gets neither", async () => {
  const ref = await ticketRef("Plugin-attended agy lead", { body: "Attended by the plugin." });
  const lead = conversation(), child = conversation(lead.id);
  const fake = hookKata("supply-none", statusOf(false, false));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    expect(injected(await lead.event("SessionStart"))).toContain(CONTRACT);
    const first = injected(await firstTurn(lead));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain(MISSING);
    expect(await child.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(child))).not.toContain(CONTRACT);
  }));
  const calls = attentionCalls(fake);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toStartWith(`agent-hook attention-native antigravity start --session ${lead.id} --ref ${ref}`);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a rootless child whose spawn bind was missed, a rootless child with nothing pending and a rootless lead get no contract or attention; the missing-hook line shows only where Kata's hook lacks it", async () => {
  const ref = await ticketRef("Unbound agy child", { body: "The bind never landed." });
  const lead = conversation();
  const fake = hookKata("supply-unbound", statusOf(false, false));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    // The lead's spawn is pending and older than the wait when the rootless child starts.
    await spawning(lead, "Count files");
    const missed = conversation(lead.id, true);
    await later(4_000, async () => {
      expect(await missed.event("SessionStart")).toEqual({});
      expect(injected(await firstTurn(missed))).not.toContain(CONTRACT);
    });
    const idle = conversation(undefined, true);
    expect(await idle.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(idle))).not.toContain(CONTRACT);
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(rootless))).not.toContain(CONTRACT);
  }));
  expect(attentionCalls(fake)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a rootless lead is told of a missing Kata hook and not where Kata's hook supplies both", async () => {
  const ref = await ticketRef("Rootless agy lead", { body: "No rootConversationId." });
  const absent = hookKata("supply-rootless-none", statusOf(false, false));
  await withSwitch(ref, () => withKata(absent.path, async () => {
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    const first = injected(await firstTurn(rootless));
    expect(first).not.toContain(CONTRACT);
    expect(first).toContain(MISSING);
  }));
  expect(attentionCalls(absent)).toEqual([]);
  const installed = hookKata("supply-rootless-full", statusOf(true, true));
  await withSwitch(ref, () => withKata(installed.path, async () => {
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    const first = injected(await firstTurn(rootless));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain(MISSING);
  }));
  expect(attentionCalls(installed)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, Kata's attention-only hook keeps attention and the plugin supplies the contract; an unclear status gets neither and is told", async () => {
  const ref = await ticketRef("Split agy lead", { body: "Attention by Kata's hook." });
  const split = conversation();
  const attentionOnly = hookKata("supply-split", statusOf(false, true));
  await withSwitch(ref, () => withKata(attentionOnly.path, async () => {
    expect(injected(await split.event("SessionStart"))).toContain(CONTRACT);
    expect(injected(await firstTurn(split))).not.toContain(MISSING);
  }));
  expect(attentionCalls(attentionOnly)).toEqual([]);
  const unclear = conversation();
  const broken = hookKata("supply-unclear", "not json\n");
  await withSwitch(ref, () => withKata(broken.path, async () => {
    expect(injected(await unclear.event("SessionStart"))).not.toContain(CONTRACT);
    const first = injected(await firstTurn(unclear));
    expect(first).not.toContain(CONTRACT);
    expect(first).toContain("it is unclear whether Kata's antigravity hook supplies the Kata contract");
    expect(first).toContain("it is unclear whether Kata's antigravity hook supplies session attention");
  }));
  expect(attentionCalls(broken)).toEqual([]);
  const full = conversation();
  const installed = hookKata("supply-full", statusOf(true, true));
  await withSwitch(ref, () => withKata(installed.path, async () => {
    expect(injected(await full.event("SessionStart"))).not.toContain(CONTRACT);
    const first = injected(await firstTurn(full));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain("it is unclear");
  }));
  expect(attentionCalls(installed)).toEqual([]);
  // An entry Kata no longer counts (written before Kata 0.27.0) is as unclear as an unreadable status.
  const stale = conversation();
  const outdated = hookKata("supply-outdated", JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: false, attention_end: false }, user: { entries: [{ kind: "contract", event: "SessionStart" }, { kind: "attention", event: "SessionStart" }] } }] }));
  await withSwitch(ref, () => withKata(outdated.path, async () => {
    expect(injected(await stale.event("SessionStart"))).not.toContain(CONTRACT);
    expect(injected(await firstTurn(stale))).toContain("it is unclear whether Kata's antigravity hook supplies the Kata contract");
  }));
  expect(attentionCalls(outdated)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a Kata hook that has only an end entry reads as none for Antigravity, so the plugin starts the attention", async () => {
  const ref = await ticketRef("End-only agy lead", { body: "Only an end entry." });
  const lead = conversation();
  const fake = hookKata("supply-end-only", JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: false, attention_end: true } }] }));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    await lead.event("SessionStart");
  }));
  const calls = attentionCalls(fake);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toStartWith(`agent-hook attention-native antigravity start --session ${lead.id} --ref ${ref}`);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a contract that failed at SessionStart is still due, and the switch turned off stops it", async () => {
  const ref = await ticketRef("Contract retry agy lead", { body: "The contract fails first." });
  const c = conversation();
  const failing = hookKata("supply-contract-fails", statusOf(false, false));
  failing.answer("agent-contract-hook*", "not json\n");
  await withSwitch(ref, () => withKata(failing.path, async () => {
    expect(injected(await c.event("SessionStart"))).toContain("quickstart --format contract");
  }));
  const working = hookKata("supply-contract-works", statusOf(false, false));
  await withKata(working.path, async () => {
    process.env.KATA_ANTIGRAVITY_CONTRACT = "off";
    try { expect(injected(await firstTurn(c))).not.toContain(CONTRACT); } finally { delete process.env.KATA_ANTIGRAVITY_CONTRACT; }
    expect(working.kataCalls().filter(call => call.startsWith("agent-contract-hook"))).toEqual([]);
  });
  await withSwitch(ref, () => withKata(working.path, async () => {
    expect(injected(await firstTurn(c, 1))).toContain(CONTRACT);
    expect(injected(await firstTurn(c, 2))).not.toContain(CONTRACT);
  }));
});

test("the plan rules are injected once; a changed plan injects only the plan", async () => {
  const c = await planned("- [ ] Count files\n");
  expect(injected(await firstTurn(c))).toContain("is mirrored into Kata");
  const two = "- [ ] Count files\n- [ ] Write summary\n";
  await written(c, writeTask(c, two), two, "Created file.");
  const second = injected(await firstTurn(c, 1));
  expect(second).toContain("Write summary");
  expect(second).not.toContain("is mirrored into Kata");
});

// A fake `kata` subcommand that hangs holds its calls until the test releases it (`releaseCalls`, which lets the held and any later call through to the real Kata), so it ends
// as soon as the test is done with it: nothing outlives the test file.
const hung = (name: string, verb: string) => { const wrapper = wrapKata(name); wrapper.holdCalls(verb); return wrapper; };
const lockOf = (c: Conversation) => path.join(data, `${c.id}.json.lock`);

// Releases every fake call the test hung (the core may start more past the first) and waits for the state lock to be free.
const endHungWork = (wrapper: ReturnType<typeof kataWrapper>, lock: string): Promise<boolean> => until(() => { wrapper.releaseCalls(); return !existsSync(lock); }, 10_000);

// The event's work holds its state lock until it has answered or been cut off: a lock still held when the answer comes means the budget's timer answered, a free one that the work did.
test("a Kata that never answers a ticket tick still gets an answer from the hook's own wait, and the lock is free once its work ends", async () => {
  const ref = await ticketRef("Hung ticket");
  const c = await planned(`- [ ] ${ref}: fix it\n`);
  const hold = hung("hung-show", "show");
  try {
    expect(await withKata(hold.path, () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre())).toEqual({ decision: "ask" });
    expect(existsSync(lockOf(c))).toBe(false);
  } finally { hold.releaseCalls(); }
  expect(await endHungWork(hold, lockOf(c))).toBe(true);
}, 40_000);

test("the budget's own timer answers a PreToolUse ask, never {}, when nothing else has", async () => {
  const ref = await ticketRef("Budget ticket");
  const c = await planned(`- [ ] ${ref}: fix it\n`);
  const hold = hung("budget-show", "show");
  // The core's own wait for Kata is above the budget, so only the budget can end it.
  c.limit.budgetMs = 2_500;
  try {
    expect(await withKata(hold.path, () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre())).toEqual({ decision: "ask" });
    expect(existsSync(lockOf(c))).toBe(true);
  } finally { hold.releaseCalls(); }
  expect(await endHungWork(hold, lockOf(c))).toBe(true);
}, 40_000);

test("an event the budget answered for saves nothing; one that answered for itself saves", async () => {
  const c = await planned("- [ ] Count files\n");
  c.limit.budgetMs = 1;
  // agy got `{}` at once; the work that built the step goes on to its end, and its step is not recorded as given.
  expect(await firstTurn(c)).toEqual({});
  c.limit.budgetMs = undefined;
  // The next event waits for that work's lock, then gives the step itself.
  expect(injected(await firstTurn(c, 1))).toContain("Count files");
  expect(await firstTurn(c, 2)).toEqual({});
});

test("a lock that cannot be removed after the work answered does not turn its answer into a failure", async () => {
  const c = await planned("- [ ] Count files\n");
  const remove = spyOn(fsp, "rm").mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
  const errors = spyOn(process.stderr, "write").mockImplementation(() => true);
  let answer: any;
  try { answer = await firstTurn(c); }
  finally { remove.mockRestore(); errors.mockRestore(); rmSync(lockOf(c), { recursive: true, force: true }); }
  expect(injected(answer)).toContain("Count files");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("a queued core job that hangs past the budget does not hold the next event", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const hold = hung("queued-create", "create");
  c.limit.budgetMs = 3_000;
  const content = "- [ ] Count files\n";
  try {
    // The mirror's `kata create` hangs: agy still gets its answer.
    await withKata(hold.path, async () => {
      writeFileSync(c.task, content);
      expect(await writeTask(c, content).post("Created file.")).toEqual({});
    });
  } finally { c.limit.budgetMs = undefined; hold.releaseCalls(); }
  await endHungWork(hold, lockOf(c));
  // The hung job was ended: the next event is not held by it and gives its step.
  expect(injected(await firstTurn(c))).toContain("is mirrored into Kata");
}, 40_000);

test("PreInvocation injects the plan once, as agy's injectSteps array", async () => {
  const c = await planned("- [ ] Count files\n");
  const first = await firstTurn(c) as any;
  expect(Array.isArray(first.injectSteps)).toBe(true);
  expect(injected(first)).toContain("Count files");
  expect(injected(first)).toContain("task.md");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("Stop reminds the lead of open tasks a few times, and not while subagents still run", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  expect(await c.event("Stop", stop(false))).toEqual({});
  const first = await c.event("Stop", stop()) as any;
  expect(first.decision).toBe("continue");
  expect(first.reason).toContain("Count files");
  // A reminder waits for work done since the last one: a turn of text alone gets none.
  expect(await c.event("Stop", stop())).toEqual({});
  const answers = [first];
  for (let i = 0; i < 4; i++) {
    await c.tool("run_command", { CommandLine: "echo progress" }).post("Command exited with code 0.");
    answers.push(await c.event("Stop", stop()));
  }
  const reminders = answers.filter((answer: any) => answer.decision === "continue");
  expect(reminders).toHaveLength(3);
  expect(answers.slice(3)).toEqual([{}, {}]);
  expect((reminders[1] as any).reason).toContain("reminder 2/3");
  expect((reminders[2] as any).reason).toContain("reminder 3/3");
}));

test("a tool call the PostToolUse hook is sent for is progress after a reminder, whichever tool it is", () => withBound(async () => {
  const hooks = JSON.parse(readFileSync(path.join(plugin, "hooks.json"), "utf8"));
  const sent = new RegExp(`^(?:${hooks.PostToolUse.PostToolUse[0].matcher})$`);
  const c = await planned("- [ ] Count files\n");
  expect(((await c.event("Stop", stop())) as any).decision).toBe("continue");
  expect(sent.test("send_message")).toBe(true);
  await c.tool("send_message", { Message: "hello" }).post("sent");
  expect(((await c.event("Stop", stop())) as any).decision).toBe("continue");
}));

test("Stop respects the last assistant question and settles when the transcript is missing", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  expect((await c.event("Stop", stop()) as any).decision).toBe("continue");
  writeFileSync(c.transcriptPath, [
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "Earlier answer." },
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "Which folder?" },
    { source: "SYSTEM", type: "GENERIC", content: "Not the assistant." },
  ].map(row => JSON.stringify(row)).join("\n"));
  expect(await c.event("Stop", stop())).toEqual({});
  rmSync(c.transcriptPath);
  expect(await c.event("Stop", stop())).toEqual({});
}));

test("an untracked child's final report lands on the plan parent from its own Stop, with no retry from the lead's next event", async () => {
  const debugFile = path.join(data, "debug.log");
  process.env.KATA_ANTIGRAVITY_DEBUG = debugFile;
  try {
    const lead = await planned("- [ ] Count files\n");
    const parent = (await parentOf(lead.id))!;
    const child = conversation(lead.id);
    await (await spawning(lead, "Run: echo alpha", "Alpha Runner")).bind(child);
    await child.event("SessionStart");
    await child.tool("send_message", { Message: "alpha printed", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    expect((await commentsOf(parent)).join("\n")).toContain("alpha printed");
    expect(existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "").not.toContain("no plan parent");
  } finally { delete process.env.KATA_ANTIGRAVITY_DEBUG; }
});

/** The saved state of a lead's conversation, as the next hook process finds it. */
const savedOf = (lead: Conversation): { entries: { customType: string; data: unknown }[]; delegates: { id: string; exited?: string }[] } => JSON.parse(readFileSync(path.join(data, `${lead.id}.json`), "utf8"));
/** An untracked child (its prompt names no plan item) that has sent its report and is about to stop. */
async function reported(text: string) {
  const lead = await planned("- [ ] Count files\n");
  const child = conversation(lead.id);
  await (await spawning(lead, "Run: echo alpha", "Alpha Runner")).bind(child);
  await child.event("SessionStart");
  await child.tool("send_message", { Message: text, Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  return { lead, child };
}

test("a child's Stop saves its exit and answers within its budget when Kata is too slow for the lead's bind", async () => {
	const { lead, child } = await reported("alpha printed");
	// Every `kata show` hangs: the bind's read of the plan parent never answers.
  const hold = hung("stop-bind", "show");
  child.limit.budgetMs = 6_000;
  const started = Date.now();
  try {
    expect(await withKata(hold.path, () => child.event("Stop", stop()))).toEqual({});
    expect(Date.now() - started).toBeLessThan(6_000);
    // The exit is saved.
    expect(savedOf(lead).delegates.find(record => record.id === child.id)?.exited).toBe("ended");
    expect(existsSync(lockOf(lead))).toBe(false);
  } finally { child.limit.budgetMs = undefined; }
  expect(await endHungWork(hold, lockOf(lead))).toBe(true);
}, 40_000);

test("a tracked child's Stop does not bind the lead's session; an untracked child's does", async () => {
  const lead = await planned("- [ ] Count files\n");
  const parent = (await parentOf(lead.id))!;
  const child = conversation(lead.id);
  await (await spawning(lead, COUNT_FILES)).bind(child);
  await child.event("SessionStart");
  await child.tool("send_message", { Message: "five", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  const watch = wrapKata("stop-tracked");
  await withKata(watch.path, () => child.event("Stop", stop()));
  expect(watch.kataCalls().length).toBeGreaterThan(0);
  expect(watch.kataCalls().filter(call => call.includes(parent))).toEqual([]);
  const { lead: other, child: untracked } = await reported("alpha printed");
  watch.forgetCalls();
  await withKata(watch.path, () => untracked.event("Stop", stop()));
  const otherParent = (await parentOf(other.id))!;
  expect(watch.kataCalls().filter(call => call.startsWith(`show ${otherParent}`)).length).toBeGreaterThan(0);
});

/** An untracked child whose Stop finds the lead's bind refused: its exit is saved, its report waits, and `drains` lists the detached drains it asked for. */
async function stoppedDown(text = "alpha printed") {
  const { lead, child } = await reported(text);
  const drains: [string, string][] = [];
  child.limit.spawnDrain = (root, dir) => { drains.push([root, dir]); };
  const down = wrapKata("stop-down");
  down.refuse("show *", internalFailure("show failed"));
  await withKata(down.path, () => child.event("Stop", stop()));
  const parent = (await parentOf(lead.id))!;
  expect((await commentsOf(parent)).join("\n")).not.toContain(text);
  return { lead, child, drains, parent };
}
const occurrences = (text: string, part: string) => text.split(part).length - 1;

test("a child's Stop that could not bind the lead hands the report to a detached drain, which posts it", async () => {
  const { lead, drains, parent } = await stoppedDown();
  expect(drains).toEqual([[lead.id, cwd]]);
  await drain(lead.id, cwd);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
  expect(existsSync(lockOf(lead))).toBe(false);
});

test("a detached drain and the lead's own event together post the report once", async () => {
  const { lead, parent } = await stoppedDown();
  await Promise.all([drain(lead.id, cwd), firstTurn(lead)]);
  await drain(lead.id, cwd);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
});

test("a detached drain that finds Kata down leaves the report saved for the lead's next event", async () => {
  const { lead, parent } = await stoppedDown();
  const down = wrapKata("drain-down");
  down.refuse("show *", internalFailure("show failed"));
  await withKata(down.path, () => drain(lead.id, cwd));
  expect((await commentsOf(parent)).join("\n")).not.toContain("alpha printed");
  expect(existsSync(lockOf(lead))).toBe(false);
  await firstTurn(lead);
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
});

test("a detached drain whose bind hangs lets go of the session lock well before a lead event gives up waiting for it", async () => {
  const { lead } = await stoppedDown();
  const hold = hung("drain-hung", "show");
  const began = Date.now();
  let freed: number | undefined;
  try {
    const run = withKata(hold.path, () => drain(lead.id, cwd));
    // The lock appears with the drain's attempt and goes again between its attempts.
    let seen = false;
    await until(() => {
      const held = existsSync(lockOf(lead));
      if (held) seen = true;
      else if (seen) freed = Date.now() - began;
      return freed !== undefined;
    }, 20_000);
    hold.releaseCalls();
    await run;
  } finally { hold.releaseCalls(); }
  expect(freed).toBeDefined();
  // A lead event waits 16 s for the lock; the drain's first hold ends in about 10.
  expect(freed!).toBeLessThan(12_000);
}, 60_000);

test("the session lock is free for a lead event's poll between one drain's last attempt and the next drain's first", async () => {
  const { lead } = await stoppedDown();
  // Kata is slow: every attempt of both drains holds the lock for its whole hold.
  const hold = hung("drain-two", "show");
  const runs: Promise<void>[] = [];
  // Each free stretch of the lock as a waiter polling every 25 ms (as a lead event does) sees it: [length ms] after each hold.
  const gaps: number[] = [];
  let held = false, freeSince = 0;
  try {
    runs.push(withKata(hold.path, () => drain(lead.id, cwd)));
    // The second child's Stop comes during the first drain's second attempt: it waits for the first to end and still has time for an attempt of its own.
    setTimeout(() => runs.push(withKata(hold.path, () => drain(lead.id, cwd))), 10_000);
    // The first drain makes three attempts and the second one: four holds, so three gaps.
    await until(() => {
      const now = existsSync(lockOf(lead));
      if (now && !held) { if (freeSince) gaps.push(Date.now() - freeSince); }
      else if (!now && held) freeSince = Date.now();
      held = now;
      return gaps.length === 3;
    }, 60_000);
  } finally { hold.releaseCalls(); }
  await Promise.all(runs);
  // Every gap, the boundary between the drains included: a lead event waits 16 s, and the holds either side take up to 10 s each.
  expect(gaps).toHaveLength(3);
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(300);
}, 120_000);

test("a lock its owner died holding does not keep a drain from posting the report", async () => {
  const { lead, parent } = await stoppedDown();
  const owner = Bun.spawn(["sleep", "300"]);
  try {
    const lock = lockOf(lead);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, "owner"), `${owner.pid}:${Date.now()}:dead`);
    owner.kill("SIGKILL");
    await owner.exited;
    await drain(lead.id, cwd);
  } finally { owner.kill("SIGKILL"); await owner.exited; }
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
  expect(existsSync(lockOf(lead))).toBe(false);
}, 60_000);

test("a waiting lead event takes the lock a third party lets go just before the drain looks", async () => {
  const files = fileStore(data);
  // One round: the waiter has announced (its marker is there) before the third party lets go, a little before the drain's first look, which comes about DRAIN_PAUSE_MS after it starts.
  // Returns the longest stall of this process's event loop from the waiter's marker appearing to the end of the round (the drain's lock attempt included): a waiter's marker only keeps a drain
  // off while the waiter polled within WAITER_FRESH_MS, so a round in which the process stood still that long in that window (a loaded machine) says nothing about the waiter, and is run again.
  // Stalls before the marker appeared cannot stale it and do not excuse a round.
  // Mirrors WAITER_FRESH_MS (250, core/file-session.ts) minus the waiter's poll interval.
  const STALE_STALL_MS = 225;
  const round = async (lead_ms: number) => {
    const { lead } = await stoppedDown();
    const hold = hung(`drain-race-${lead_ms}`, "show");
    const markerStart = `${path.basename(lockOf(lead))}.waiter-`;
    let third: Awaited<ReturnType<typeof files.acquire>> | undefined, waiter: Awaited<ReturnType<typeof files.acquire>> | undefined;
    let run: Promise<void> | undefined, last = Date.now(), stall = 0;
    const watch = setInterval(() => { const at = Date.now(); stall = Math.max(stall, at - last - 5); last = at; }, 5);
    try {
      third = await files.acquire(lead.id, 1_000);
      const started = Date.now();
      run = withKata(hold.path, () => drain(lead.id, cwd));
      const waiting = files.acquire(lead.id, 2_500);
      waiting.catch(() => undefined);
      expect(await poll(async () => (await fsp.readdir(data)).some(name => name.startsWith(markerStart)), Boolean, 1_000)).toBe(true);
      stall = 0;
      last = Date.now();
      await new Promise(resolve => setTimeout(resolve, Math.max(0, started + 500 - lead_ms - Date.now())));
      await third.release();
      waiter = await waiting.catch(error => { if (stall < STALE_STALL_MS) throw error; return undefined; });
    } finally {
      clearInterval(watch);
      hold.releaseCalls();
      await third?.release();
      await waiter?.release();
      await run?.catch(() => undefined);
    }
    return { stall, took: !!waiter };
  };
  for (const lead_ms of [5, 15, 25, 35, 45, 55]) {
    let result = await round(lead_ms);
    for (let again = 0; !result.took && again < 3; again++) result = await round(lead_ms);
    expect(result.took).toBe(true);
  }
}, 120_000);

test("a drain does not take the session lock while a waiter's marker stays fresh, and posts once the marker stops", async () => {
  const { lead, parent } = await stoppedDown();
  const marker = path.join(data, `${lead.id}.json.lock.waiter-${process.pid}-slow`);
  // A waiter polling at 80 ms, well inside the 250 ms freshness; the lock itself is free.
  const beat = () => { const temporary = path.join(data, `.beat-${process.pid}.tmp`); writeFileSync(temporary, String(Date.now())); renameSync(temporary, marker); };
  beat();
  const timer = setInterval(beat, 80);
  let run: Promise<void> | undefined;
  try {
    run = drain(lead.id, cwd);
    await new Promise(resolve => setTimeout(resolve, 2_200));
    expect(existsSync(lockOf(lead))).toBe(false);
    expect((await commentsOf(parent)).join("\n")).not.toContain("alpha printed");
  } finally { clearInterval(timer); rmSync(marker, { force: true }); await run; }
  expect(occurrences((await commentsOf(parent)).join("\n"), "alpha printed")).toBe(1);
}, 60_000);

test("a drain attempt whose bind outruns its wait starts no Kata call once it let go of the session lock, and one already running finishes alone", async () => {
  const { lead } = await stoppedDown();
  const hold = hung("drain-outrun", "show");
  let run: Promise<void> | undefined;
  try {
    run = withKata(hold.path, () => drain(lead.id, cwd));
    let seen = false;
    await until(() => { const held = existsSync(lockOf(lead)); if (held) seen = true; return seen && !held; }, 20_000);
    const calls = hold.kataCalls().length;
    hold.releaseCalls();
    // The held call finishes while the lock is free; the next attempt takes the lock again after a 500 ms pause. What the old attempt did after its call finished, it did before that: the log is read in between.
    let between = -1;
    const resumed = await until(() => {
      const held = existsSync(lockOf(lead));
      if (!held && hold.landedCalls().length) between = hold.kataCalls().length;
      return held && between >= 0;
    }, 20_000);
    expect(resumed).toBe(true);
    expect(between).toBe(calls);
  } finally { hold.releaseCalls(); }
  await run;
}, 60_000);

test("a child's Stop whose report posted, or a drain with nothing owed, starts no bind", async () => {
  const { lead, child } = await reported("alpha printed");
  const drains: string[] = [];
  child.limit.spawnDrain = root => { drains.push(root); };
  await child.event("Stop", stop());
  expect(drains).toEqual([]);
  const watch = wrapKata("drain-idle");
  await withKata(watch.path, () => drain(lead.id, cwd));
  expect(watch.kataCalls()).toEqual([]);
});

test("a second claim that the plan keeps its parent against is told with the claim's result, once", async () => {
  const [first, second] = [await ticketRef("Plan parent"), await ticketRef("Second claim")];
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const c = conversation();
  await c.event("SessionStart");
  const claim = (ref: string, code = 0) => shell(c, `kata claim ${ref}`).post(`Command exited with code ${code}.\n\nCommand output:\n${code ? "ERR claim already_claimed" : `OK claim ${ref}`}\n`);
  const next = async () => injected(await firstTurn(c, 1));
  await claim(first);
  const content = "- [ ] Step under first\n";
  await written(c, writeTask(c, content), content, "Created file.");
  await claim(first);
  expect(await next()).not.toContain("still adds");
  await claim(second);
  const told = await next();
  expect(told).toContain(second);
  expect(told).toContain(first);
  expect(told).toContain("fresh session");
  await claim(second);
  expect(await next()).not.toContain("still adds");
  await claim(await ticketRef("Refused claim"), 4);
  expect(await next()).not.toContain("still adds");
});

test("a bare-id claim whose pin outlasts its hook is told by the next tool hook of any command, once, at the lead's next invocation", async () => {
  const [first, second] = [await ticketRef("Late plan parent"), await ticketRef("Late bare claim")];
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const c = conversation();
  await c.event("SessionStart");
  const out = (text: string) => `Command exited with code 0.\n\nCommand output:\n${text}\n`;
  await shell(c, `kata claim ${first}`).post(out(`OK claim ${first}`));
  const content = "- [ ] Step under first\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const next = async () => injected(await firstTurn(c, 1));
  const kataSlow = wrapKata("late-bare");
  kataSlow.slow(3200, ["show"]);
  const bare = second.split("#")[1]!;
  await withKata(kataSlow.path, () => shell(c, `kata claim ${bare}`).post(out(`OK claim ${bare}`)));
  kataSlow.slow(undefined);
  expect(await next()).not.toContain("still adds");
  await withKata(kataSlow.path, () => shell(c, "echo done").post(out("done")));
  const told = await next();
  expect(told).toContain(second);
  expect(told).toContain("still adds");
  await withKata(kataSlow.path, () => shell(c, "echo again").post(out("again")));
  expect(await next()).not.toContain("still adds");
});
