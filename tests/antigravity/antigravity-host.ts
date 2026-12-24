// The fake agy conversations, the real Kata and the helpers the tests/antigravity/antigravity*.test.ts files share.
// The payloads are the ones agy 1.5.23 sent in the maintainer's capture
// (https://gist.github.com/Dangerboi/d3cd52cb662e45110595970792c35147): field names, tool names and `result` texts as captured.

import { afterAll, beforeEach, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handle, type HookEvent } from "../../plugins/antigravity/src/hook";
import { EVIDENCE, MESSAGE, realKata, until } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { internalFailure } from "../support/kata-errors";
import { delegateKeys } from "../../core/model";
import { LIMITS } from "../../plugins/antigravity/core/limits";

export const PROJECT = "agytest";
export const DELEGATE = delegateKeys("antigravity");
export const plugin = path.join(import.meta.dir, "../../plugins/antigravity");

export let data = "";
let sequence = 0;

// The hook's clock: real time, plus what `later` has moved it on.
let skew = 0;
const clock = () => Date.now() + skew;

export const stop = (fullyIdle = true) => ({ continuationActive: false, error: "", executionNum: 0, fullyIdle, terminationReason: "NO_TOOL_CALL" });
// A conversation as agy names it: its id, its root (the lead's id; its own for a lead) and its artifact folder.
function newConversation(cwd: string, scratch: string, root: string | undefined, omitRoot: boolean) {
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
export type Conversation = ReturnType<typeof newConversation>;
export const writeTask = (c: Conversation, Content: string) => c.tool("write_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Content, Overwrite: true, Path: c.task });
export const editTask = (c: Conversation, args: HookEvent) => c.tool("edit_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Path: c.task, ...args });

/** The text agy answers an `invoke_subagent` call with, as captured. */
export const created = (id: string) => `Created the following subagent:\n{\n  "conversationId":  "${id}",\n  "logAbsoluteUri":  "file:///tmp/ag/home/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl",\n  "workspaceUris":  [\n    "file:///tmp/ag/ws"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`;
export const COUNT_FILES = 'Plan item "Count files": run ls and report how many entries there are.';

export const injected = (answer: any): string => answer.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
export const firstTurn = (c: Conversation, invocationNum = 0) => c.event("PreInvocation", { initialNumSteps: 1, invocationNum });
export const teammateOf = (routed: any): string | undefined => /--teammate '([^']+)'/.exec(routed?.overwrite?.CommandLine ?? "")?.[1];
export const shell = (c: Conversation, CommandLine: string) => c.tool("run_command", { CommandLine, WaitMsBeforeAsync: 5000, toolSummary: "run" });
/** The same events as of `ms` later: a conversation idle for that long, without waiting for it. */
export async function later<T>(ms: number, run: () => Promise<T>): Promise<T> {
  skew = ms;
  try { return await run(); } finally { skew = 0; }
}
/** The Stop reminder's wait for Kata runs under the hook's own bound; a slow machine must not cut it short. */
export async function withBound<T>(run: () => Promise<T>): Promise<T> {
  const limits = LIMITS as { boundMs: number }, previous = limits.boundMs;
  limits.boundMs = 10_000;
  try { return await run(); } finally { limits.boundMs = previous; }
}

export const occurrences = (text: string, part: string) => text.split(part).length - 1;

/** A real Kata and the conversations that run against it. Call it once at the top of a test file, which gets its own store, daemon and plugin data folders. */
export function antigravityHost() {
  const { kata, run, show, cwd, scratch, sessionParents, binary, qref, children, childRef, titles, commentsOf, ticketRef } = realKata({ prefix: "antigravity", author: "antigravity-builder", project: PROJECT, adopt: true });

  beforeEach(() => {
    data = mkdtempSync(path.join(scratch, "plugin-data-"));
    process.env.PLUGIN_DATA = data;
  });

  const conversation = (root?: string, omitRoot = false) => newConversation(cwd, scratch, root, omitRoot);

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

  /** The lead's `invoke_subagent` call, its PreToolUse answered; `bind(child)` reports the child agy created. */
  async function spawning(lead: Conversation, Prompt: string, Role = "File Counter") {
    const call = lead.tool("invoke_subagent", { Prompt, Role, TypeName: "self" });
    expect(await call.pre()).toEqual({ decision: "ask" });
    return { call, bind: (child: Conversation) => call.post(created(child.id)) };
  }

  // Every wrapper a test made: a call one holds is released after the file, so nothing outlives it.
  const wrappers: ReturnType<typeof kataWrapper>[] = [];
  afterAll(() => { for (const wrapper of wrappers) wrapper.reset(); });
  const wrapKata = (name: string) => { const wrapper = kataWrapper(scratch, { target: binary, name }); wrappers.push(wrapper); return wrapper; };

  async function withKata<T>(file: string, run: () => Promise<T>): Promise<T> {
    process.env.KATA_EXECUTABLE = file;
    try { return await run(); } finally { delete process.env.KATA_EXECUTABLE; }
  }

  // A fake `kata` subcommand that hangs holds its calls until the test releases it (`releaseCalls`, which lets the held and any later call through to the real Kata), so it ends
  // as soon as the test is done with it: nothing outlives the test file.
  const hung = (name: string, verb: string) => { const wrapper = wrapKata(name); wrapper.holdCalls(verb); return wrapper; };
  const lockOf = (c: Conversation) => path.join(data, `${c.id}.json.lock`);

  // Releases every fake call the test hung (the core may start more past the first) and waits for the state lock to be free.
  const endHungWork = (wrapper: ReturnType<typeof kataWrapper>, lock: string): Promise<boolean> => until(() => { wrapper.releaseCalls(); return !existsSync(lock); }, 10_000);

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

  return { cwd, scratch, kata, run, show, sessionParents, qref, childRef, titles, commentsOf, ticketRef, conversation, close, parentOf, childrenOf, planRef, written, planned, spawning, wrapKata, withKata, hung, lockOf, endHungWork, savedOf, reported, stoppedDown };
}
